import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { generateApiKey, hashApiKey, parseBearer } = await import("./keys");
const { authenticateApiKey } = await import("./auth");
const { apiError, apiErrorCode } = await import("./errors");
const { handleApiRequest, listRoute, parsePage } = await import("./handler");

const KEY = generateApiKey();

/** Doble mínimo de postgres.js: plantillas etiquetadas + `db(ident)`. */
function fakeDb(handler: (sql: string, values: unknown[]) => unknown[] | Error) {
  const fn = (first: unknown, ...values: unknown[]) => {
    if (typeof first === "string") return { ident: first };
    const sql = (first as string[]).join("?");
    const out = handler(
      sql,
      values.map((v) =>
        v && typeof v === "object" && "ident" in v ? (v as { ident: string }).ident : v,
      ),
    );
    return out instanceof Error ? Promise.reject(out) : Promise.resolve(out);
  };
  return fn as never;
}

const dbError = (message: string) => Object.assign(new Error(message), { code: "P0001", message });

function db(behaviour: "ok" | "revoked" | "scope" | "flag_off" | "rate" | "missing") {
  return fakeDb((sql, values) => {
    if (sql.includes("api_key_lookup")) {
      if (behaviour === "missing") return [];
      return values[0] === KEY.prefix ? [{ key_id: "k1", key_hash: KEY.hash }] : [];
    }
    if (behaviour === "revoked" || behaviour === "flag_off") return dbError("unauthorized");
    if (behaviour === "scope") return dbError("forbidden");
    if (behaviour === "rate") return dbError("rate_limited");
    return [{ result: { data: [{ id: "o1", total: 12_345 }], next_cursor: null, fn: values[0] } }];
  });
}

const req = (auth?: string, query = "") =>
  new Request(`https://app.example/api/v1/orders${query}`, {
    headers: auth ? { authorization: auth } : {},
  });

describe("llaves", () => {
  it("forma, prefijo visible y sha256", () => {
    expect(KEY.key).toMatch(/^pruva_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);
    expect(KEY.key.startsWith(`${KEY.prefix}_`)).toBe(true);
    expect(KEY.hash).toBe(hashApiKey(KEY.key));
    expect(KEY.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(generateApiKey().key).not.toBe(KEY.key);
  });
  it("lee solo `Bearer <llave>` con la forma correcta", () => {
    expect(parseBearer(`Bearer ${KEY.key}`)).toEqual({ key: KEY.key, prefix: KEY.prefix });
    expect(parseBearer(null)).toBeNull();
    expect(parseBearer(KEY.key)).toBeNull();
    expect(parseBearer("Bearer otra-cosa")).toBeNull();
    expect(parseBearer(`Basic ${KEY.key}`)).toBeNull();
  });
});

describe("autenticación", () => {
  const lookup = async (p: string) =>
    p === KEY.prefix ? { key_id: "k1", key_hash: KEY.hash } : null;
  it("llave válida", async () => {
    expect(await authenticateApiKey(`Bearer ${KEY.key}`, lookup)).toEqual({
      ok: true,
      keyId: "k1",
    });
  });
  it("mismo prefijo con otro secreto: rechazada", async () => {
    const forged = `${KEY.prefix}_${"A".repeat(43)}`;
    expect(await authenticateApiKey(`Bearer ${forged}`, lookup)).toEqual({ ok: false });
  });
  it("prefijo inexistente o sin cabecera: rechazada", async () => {
    expect(await authenticateApiKey(`Bearer ${generateApiKey().key}`, lookup)).toEqual({
      ok: false,
    });
    expect(await authenticateApiKey(null, lookup)).toEqual({ ok: false });
  });
});

describe("errores uniformes", () => {
  it("mapea los errores de la base y oculta el resto", () => {
    expect(apiErrorCode(dbError("unauthorized"))).toBe("unauthorized");
    expect(apiErrorCode(dbError("forbidden"))).toBe("forbidden");
    expect(apiErrorCode(dbError("rate_limited"))).toBe("rate_limited");
    expect(apiErrorCode(dbError("not_found"))).toBe("not_found");
    expect(apiErrorCode(dbError("internal_detail"))).toBe("internal");
    expect(apiErrorCode(new Error("connection refused 10.0.0.1"))).toBe("internal");
  });
  it("formato { ok:false, error:{ code, message, request_id } } sin detalles", async () => {
    const res = apiError("rate_limited", "rid");
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(await res.json()).toEqual({
      ok: false,
      error: { code: "rate_limited", message: expect.any(String), request_id: "rid" },
    });
  });
});

describe("rutas v1", () => {
  const orders = listRoute("api_orders");
  it("llave válida: 200 con datos en centavos", async () => {
    const res = await orders(req(`Bearer ${KEY.key}`), { db: db("ok") });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data[0].total).toBe(12_345);
    expect(body.fn).toBe("api_orders");
  });
  it("sin llave: 401", async () => {
    expect((await orders(req(), { db: db("ok") })).status).toBe(401);
  });
  it("llave desconocida: 401", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("missing") })).status).toBe(401);
  });
  it("revocada o interruptor apagado: 401", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("revoked") })).status).toBe(401);
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("flag_off") })).status).toBe(401);
  });
  it("alcance insuficiente: 403", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("scope") })).status).toBe(403);
  });
  it("límite de uso: 429", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("rate") })).status).toBe(429);
  });
  it("parámetros inválidos: 400 (después de autenticar)", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`, "?limit=500"), { db: db("ok") })).status).toBe(
      400,
    );
    expect((await orders(req(undefined, "?limit=500"), { db: db("ok") })).status).toBe(401);
  });
  it("error inesperado: 500 sin detalles", async () => {
    const broken = fakeDb(() => new Error("password=secreto"));
    const res = await handleApiRequest(req(`Bearer ${KEY.key}`), async () => 1, { db: broken });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secreto");
  });
});

describe("paginación", () => {
  it("acepta cursor uuid y límite 1..100", () => {
    const u = (q: string) => new URL(`https://x/api/v1/orders${q}`);
    expect(parsePage(u(""))).toEqual({ cursor: null, limit: 50 });
    expect(parsePage(u("?limit=100&cursor=0191f3a0-0000-7000-8000-000000000001"))).toEqual({
      cursor: "0191f3a0-0000-7000-8000-000000000001",
      limit: 100,
    });
    expect(parsePage(u("?limit=0"))).toBeNull();
    expect(parsePage(u("?limit=abc"))).toBeNull();
    expect(parsePage(u("?cursor=1"))).toBeNull();
  });
});
