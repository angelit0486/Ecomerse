import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { generateApiKey, hashApiKey, parseBearer } = await import("./keys");
const { authenticateApiKey } = await import("./auth");
const { apiError, apiErrorCode } = await import("./errors");
const { handleApiRequest, listRoute, parsePage, requestIpHash } = await import("./handler");

const KEY = generateApiKey();
const IP = "a".repeat(64);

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

type Behaviour = "ok" | "revoked" | "scope" | "flag_off" | "rate" | "missing" | "not_found";

/** Registro de lo que la ruta pidió a la base, en orden. */
function db(behaviour: Behaviour, calls: string[] = [], opts: { ipBlocked?: boolean } = {}) {
  return fakeDb((sql, values) => {
    if (sql.includes("api_auth_guard")) {
      calls.push("guard");
      return [{ ok: !opts.ipBlocked }];
    }
    if (sql.includes("api_auth_fail")) {
      calls.push("fail");
      return [{ ok: true }];
    }
    if (sql.includes("api_key_lookup")) {
      calls.push("lookup");
      if (behaviour === "missing") return [];
      return values[0] === KEY.prefix ? [{ key_id: "k1", key_hash: KEY.hash }] : [];
    }
    if (sql.includes("api_key_take")) {
      calls.push(`take:${String(values[1])}`);
      if (behaviour === "revoked" || behaviour === "flag_off") return [{ r: "unauthorized" }];
      if (behaviour === "scope") return [{ r: "forbidden" }];
      if (behaviour === "rate") return [{ r: "rate_limited" }];
      return [{ r: "ok" }];
    }
    calls.push("data");
    if (behaviour === "not_found") return dbError("not_found");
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
    const res = await orders(req(`Bearer ${KEY.key}`), { db: db("ok"), ipHash: IP });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.data[0].total).toBe(12_345);
    expect(body.fn).toBe("api_orders");
  });
  it("sin llave: 401", async () => {
    expect((await orders(req(), { db: db("ok"), ipHash: IP })).status).toBe(401);
  });
  it("llave desconocida: 401", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("missing"), ipHash: IP })).status).toBe(
      401,
    );
  });
  it("revocada o interruptor apagado: 401", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("revoked"), ipHash: IP })).status).toBe(
      401,
    );
    expect(
      (await orders(req(`Bearer ${KEY.key}`), { db: db("flag_off"), ipHash: IP })).status,
    ).toBe(401);
  });
  it("alcance insuficiente: 403", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("scope"), ipHash: IP })).status).toBe(
      403,
    );
  });
  it("límite de uso: 429", async () => {
    expect((await orders(req(`Bearer ${KEY.key}`), { db: db("rate"), ipHash: IP })).status).toBe(
      429,
    );
  });
  it("parámetros inválidos: 400 (después de autenticar)", async () => {
    expect(
      (await orders(req(`Bearer ${KEY.key}`, "?limit=500"), { db: db("ok"), ipHash: IP })).status,
    ).toBe(400);
    expect((await orders(req(undefined, "?limit=500"), { db: db("ok"), ipHash: IP })).status).toBe(
      401,
    );
  });
  it("error inesperado: 500 sin detalles", async () => {
    const broken = fakeDb(() => new Error("password=secreto"));
    const res = await handleApiRequest(req(`Bearer ${KEY.key}`), "orders:read", async () => 1, {
      db: broken,
      ipHash: IP,
    });
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("secreto");
  });
});

describe("límites (MM-009)", () => {
  const orders = listRoute("api_orders");
  it("orden: IP → búsqueda → cuota de la llave con su alcance → datos", async () => {
    const calls: string[] = [];
    expect(
      (await orders(req(`Bearer ${KEY.key}`), { db: db("ok", calls), ipHash: IP })).status,
    ).toBe(200);
    expect(calls).toEqual(["guard", "lookup", "take:orders:read", "data"]);
  });
  it("la cuota se toma antes de los datos: un not_found también la consumió", async () => {
    const calls: string[] = [];
    const res = await orders(req(`Bearer ${KEY.key}`), { db: db("not_found", calls), ipHash: IP });
    expect(res.status).toBe(404);
    expect(calls).toEqual(["guard", "lookup", "take:orders:read", "data"]);
  });
  it("cuota agotada: 429 con retry-after y sin tocar los datos", async () => {
    const calls: string[] = [];
    const res = await orders(req(`Bearer ${KEY.key}`), { db: db("rate", calls), ipHash: IP });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(calls).not.toContain("data");
  });
  it("llave falsa: suma un fallo a la IP", async () => {
    const calls: string[] = [];
    const res = await orders(req(`Bearer ${generateApiKey().key}`), {
      db: db("ok", calls),
      ipHash: IP,
    });
    expect(res.status).toBe(401);
    expect(calls).toEqual(["guard", "lookup", "fail"]);
  });
  it("IP bloqueada: 429 uniforme sin buscar ninguna llave", async () => {
    const calls: string[] = [];
    const res = await orders(req(`Bearer ${KEY.key}`), {
      db: db("ok", calls, { ipBlocked: true }),
      ipHash: IP,
    });
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(await res.json()).toMatchObject({ ok: false, error: { code: "rate_limited" } });
    expect(calls).toEqual(["guard"]);
  });
  it("el alcance lo pone la ruta", async () => {
    const calls: string[] = [];
    await listRoute("api_inventory")(req(`Bearer ${KEY.key}`), { db: db("ok", calls), ipHash: IP });
    expect(calls).toContain("take:inventory:read");
  });
  it("hash de IP como el pago: sha256 de secreto:ip, primera de x-forwarded-for", () => {
    const h = (v: Record<string, string>) => requestIpHash(new Headers(v), "s".repeat(32));
    expect(h({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })).toMatch(/^[0-9a-f]{64}$/);
    expect(h({ "x-forwarded-for": "203.0.113.7, 10.0.0.1" })).toBe(
      h({ "x-real-ip": "203.0.113.7" }),
    );
    expect(h({ "x-real-ip": "203.0.113.8" })).not.toBe(h({ "x-real-ip": "203.0.113.7" }));
    expect(h({})).toBe(h({ "x-forwarded-for": "" }));
  });
  it("prefiere x-vercel-forwarded-for sobre x-forwarded-for y x-real-ip", () => {
    const h = (v: Record<string, string>) => requestIpHash(new Headers(v), "s".repeat(32));
    const vercel = h({ "x-vercel-forwarded-for": "198.51.100.4" });
    // Un x-forwarded-for fijado por el cliente no cambia el cubo si Vercel dio la IP.
    expect(
      h({
        "x-vercel-forwarded-for": "198.51.100.4",
        "x-forwarded-for": "203.0.113.7",
        "x-real-ip": "203.0.113.8",
      }),
    ).toBe(vercel);
    expect(h({ "x-vercel-forwarded-for": "198.51.100.4, 10.0.0.1" })).toBe(vercel);
    // Vacío: cae a x-forwarded-for, luego a x-real-ip, luego a "unknown".
    expect(h({ "x-vercel-forwarded-for": "", "x-forwarded-for": "203.0.113.7" })).toBe(
      h({ "x-real-ip": "203.0.113.7" }),
    );
    expect(h({ "x-real-ip": "203.0.113.8" })).not.toBe(h({}));
    expect(h({})).toBe(
      createHash("sha256")
        .update(`${"s".repeat(32)}:unknown`)
        .digest("hex"),
    );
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

describe("correlación (MM-014 A.4)", () => {
  it("todo lo que corre en la solicitud lleva su request_id como correlation_id", async () => {
    const { currentCorrelation } = await import("@/server/observability/correlation");
    let seen: unknown;
    const res = await handleApiRequest(
      new Request("https://app.example/api/v1/orders", {
        headers: {
          authorization: `Bearer ${KEY.key}`,
          "x-request-id": "0190a0d0-0000-7000-8000-00000000c014",
        },
      }),
      "orders:read",
      async () => {
        seen = currentCorrelation();
        return { data: [] };
      },
      { db: db("ok"), ipHash: IP },
    );
    expect(res.status).toBe(200);
    expect(seen).toEqual({ correlation_id: "0190a0d0-0000-7000-8000-00000000c014" });
    expect(currentCorrelation()).toBeUndefined();
  });
});
