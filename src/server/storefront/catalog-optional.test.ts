import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as CacheModule from "./cache";

/**
 * MM-002 (BL-01 y BL-02): las calificaciones y el botón «Agregar» de las
 * tarjetas son adornos. Si su lectura falla, la tienda sigue sin ellos; y los
 * ids viajan como literal `{…}` (no como arreglo JS) para no depender de los
 * tipos que postgres.js lee al conectar.
 */
const warn = vi.fn();
vi.mock("@/server/observability/logger", () => ({
  log: { warn: (...a: unknown[]) => warn(...a), info: vi.fn(), error: vi.fn() },
}));
vi.mock("./cache", async () => {
  const actual = await vi.importActual<typeof CacheModule>("./cache");
  // Fuera de Next no hay caché incremental: la lectura se ejecuta directamente.
  return { ...actual, cachedRead: (_name: string, read: unknown) => read };
});
vi.mock("./preview-mode", () => ({ isStorePreview: async () => false }));

let reply: () => Promise<{ value: unknown }[]>;
const queries: { text: string; values: unknown[] }[] = [];
vi.mock("@/server/db/role-clients", () => ({
  gatewayDb:
    () =>
    (strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push({ text: strings.join("$"), values });
      return reply();
    },
}));

const { getCardVariants, getRatingSummaries } = await import("./catalog");

const STORE = "0190a0d0-0000-7000-8000-000000000001";
const P1 = "0190a0d0-0000-7000-8000-0000000000a1";
const P2 = "0190a0d0-0000-7000-8000-0000000000a2";

const statementTimeout = Object.assign(new Error("canceling statement due to statement timeout"), {
  code: "57014",
});

beforeEach(() => {
  warn.mockReset();
  queries.length = 0;
});

describe("getRatingSummaries", () => {
  it("pasa los ids como literal de arreglo, ordenados y sin repetir", async () => {
    reply = async () => [{ value: { [P1]: { average: 4.5, count: 2 } } }];
    await expect(getRatingSummaries(STORE, [P2, P1, P2, "no-uuid"])).resolves.toEqual({
      [P1]: { average: 4.5, count: 2 },
    });
    expect(queries).toHaveLength(1);
    expect(queries[0]!.text).toContain("storefront.rating_summaries");
    expect(queries[0]!.values).toEqual([STORE, `{${P1},${P2}}`]);
    expect(queries[0]!.values.some((v) => Array.isArray(v))).toBe(false);
  });

  it("si la lectura falla, devuelve {} y la página sigue", async () => {
    reply = () => Promise.reject(statementTimeout);
    await expect(getRatingSummaries(STORE, [P1])).resolves.toEqual({});
    expect(warn).toHaveBeenCalledWith("storefront.optional_read_failed", {
      read: "rating_summaries",
      code: "57014",
    });
  });

  it("sin ids válidos no consulta la base", async () => {
    await expect(getRatingSummaries(STORE, ["x"])).resolves.toEqual({});
    expect(queries).toHaveLength(0);
  });
});

describe("getCardVariants", () => {
  it("pasa los ids como literal de arreglo", async () => {
    reply = async () => [{ value: { [P1]: null } }];
    await expect(getCardVariants(STORE, [P1])).resolves.toEqual({ [P1]: null });
    expect(queries[0]!.values).toEqual([STORE, `{${P1}}`]);
  });

  it("si la lectura falla (p. ej. 22P02), devuelve {} y la página sigue", async () => {
    reply = () =>
      Promise.reject(Object.assign(new Error("malformed array literal"), { code: "22P02" }));
    await expect(getCardVariants(STORE, [P1, P2])).resolves.toEqual({});
    expect(warn).toHaveBeenCalledWith("storefront.optional_read_failed", {
      read: "card_variants",
      code: "22P02",
    });
  });
});
