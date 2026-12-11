import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const revalidateTag = vi.fn();
vi.mock("next/cache", () => ({
  revalidateTag: (...args: unknown[]) => revalidateTag(...args),
  unstable_cache: (read: unknown) => read,
}));

const afterSpy = vi.fn();
vi.mock("next/server", () => ({ after: (fn: unknown) => afterSpy(fn) }));

const warn = vi.fn();
vi.mock("@/server/observability/logger", () => ({
  log: { warn: (...a: unknown[]) => warn(...a) },
}));

const {
  ESSENTIAL_READ_BUDGET_MS,
  PAGE_DATA_BUDGET_MS,
  StorefrontSlowError,
  essentialRead,
  cachedRead,
  invalidateCompliance,
  invalidateStore,
  optionalRead,
  storeTag,
  withConnectionRetry,
} = await import("./cache");

/**
 * Hallazgo del ensayo (Orden 10, mensaje 4): la cola corre también después de
 * responder una acción del panel. En ese momento Next puede negarse a invalidar
 * la caché («can't be called during render»), y el trabajo, que ya había
 * terminado, se marcaba como fallido y se repetía un minuto después.
 */
describe("invalidateStore", () => {
  beforeEach(() => {
    revalidateTag.mockReset();
    warn.mockReset();
  });

  it("invalida la etiqueta de la tienda", () => {
    invalidateStore("tienda-1");
    expect(revalidateTag).toHaveBeenCalledWith(storeTag("tienda-1"), { expire: 0 });
  });

  it("si Next no deja invalidar, no tumba el trabajo: avisa y sigue (el TTL de 60 s es la red)", () => {
    revalidateTag.mockImplementation(() => {
      throw new Error(
        'Route "/admin/[storeHandle]/configuracion": `revalidateTag` can\'t be called during render.',
      );
    });
    expect(() => invalidateStore("tienda-1")).not.toThrow();
    expect(() => invalidateCompliance()).not.toThrow();
    expect(warn).toHaveBeenCalledWith(
      "storefront.cache_invalidation_skipped",
      expect.objectContaining({ tag: storeTag("tienda-1") }),
    );
  });
});

/**
 * Registros de producción (2026-11-22 a 26): lecturas de milisegundos fallaban
 * con `CONNECT_TIMEOUT` al conectar con el pooler; la caché seguía mostrando la
 * copia vieja (precio que «tardaba») o salía la página de error.
 */
describe("withConnectionRetry", () => {
  const failWith = (code: string) => Object.assign(new Error(`write ${code}`), { code });

  beforeEach(() => warn.mockReset());

  it("si la conexión no entra, reintenta una vez y devuelve el dato", async () => {
    const read = vi.fn().mockRejectedValueOnce(failWith("CONNECT_TIMEOUT")).mockResolvedValue("ok");
    await expect(withConnectionRetry("card_variants", read)).resolves.toBe("ok");
    expect(read).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith("storefront.read_retry", {
      read: "card_variants",
      code: "CONNECT_TIMEOUT",
    });
  });

  it("un error de la consulta (statement timeout) no se repite: duplicaría la carga", async () => {
    const timeout = Object.assign(new Error("canceling statement due to statement timeout"), {
      code: "57014",
    });
    const read = vi.fn().mockRejectedValue(timeout);
    await expect(withConnectionRetry("card_variants", read)).rejects.toBe(timeout);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("solo un reintento: si la segunda conexión tampoco entra, el error sube", async () => {
    const read = vi.fn().mockRejectedValue(failWith("CONNECT_TIMEOUT"));
    await expect(withConnectionRetry("list_products", read)).rejects.toMatchObject({
      code: "CONNECT_TIMEOUT",
    });
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("las lecturas en caché usan el reintento", async () => {
    const read = vi.fn().mockRejectedValueOnce(failWith("ECONNRESET")).mockResolvedValue(42);
    const cached = cachedRead("get_store_public", read);
    await expect(cached("tienda-1")).resolves.toBe(42);
    expect(read).toHaveBeenCalledTimes(2);
  });
});

/**
 * Base lenta en producción (2026-11-27 a 12-04): una lectura opcional no debe
 * retener ni tumbar la página de la tienda.
 */
describe("optionalRead", () => {
  beforeEach(() => {
    warn.mockReset();
    vi.useRealTimers();
  });

  it("devuelve el dato cuando llega a tiempo, sin avisar", async () => {
    await expect(optionalRead("x", async () => [1, 2], [])).resolves.toEqual([1, 2]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("si la lectura falla (p. ej. statement timeout), usa el respaldo y avisa con el código", async () => {
    const error = Object.assign(new Error("canceling statement due to statement timeout"), {
      code: "57014",
    });
    await expect(
      optionalRead("rating_summaries", () => Promise.reject(error), {}),
    ).resolves.toEqual({});
    expect(warn).toHaveBeenCalledWith("storefront.optional_read_failed", {
      read: "rating_summaries",
      code: "57014",
    });
  });

  it("si tarda más que el presupuesto, no espera: usa el respaldo", async () => {
    vi.useFakeTimers();
    const slow = new Promise<string[]>((resolve) => setTimeout(() => resolve(["tarde"]), 10_000));
    const result = optionalRead("list_facets", () => slow, [], 2500);
    await vi.advanceTimersByTimeAsync(2500);
    await expect(result).resolves.toEqual([]);
    expect(warn).toHaveBeenCalledWith("storefront.optional_read_slow", {
      read: "list_facets",
      budget_ms: 2500,
    });
    await vi.advanceTimersByTimeAsync(10_000);
    vi.useRealTimers();
  });
});

/**
 * Cuelgues de la tienda (registros de Vercel, 2026-10-29 a 12-11): con la base en
 * frío, una página esperaba 30 s antes de mostrar el error. Las lecturas
 * esenciales ahora tienen plazo y la consulta sigue en segundo plano.
 */
describe("essentialRead", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    warn.mockReset();
    afterSpy.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("una lectura rápida (o en caché) sale igual que antes", async () => {
    await expect(essentialRead("get_category", async () => "ok")).resolves.toBe("ok");
    expect(warn).not.toHaveBeenCalled();
  });

  it("si tarda más del plazo, lanza StorefrontSlowError y deja la consulta viva con after()", async () => {
    let finish: (v: string) => void = () => {};
    const slow = new Promise<string>((resolve) => (finish = resolve));
    const result = essentialRead("get_category", () => slow).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(ESSENTIAL_READ_BUDGET_MS);
    const error = await result;
    expect(error).toBeInstanceOf(StorefrontSlowError);
    expect((error as InstanceType<typeof StorefrontSlowError>).read).toBe("get_category");
    expect(warn).toHaveBeenCalledWith("storefront.essential_read_slow", {
      read: "get_category",
      budget_ms: ESSENTIAL_READ_BUDGET_MS,
    });
    expect(afterSpy).toHaveBeenCalledTimes(1);
    finish("tarde");
  });

  it("un error de la consulta se propaga sin cambiar (no se disfraza de lentitud)", async () => {
    const boom = Object.assign(new Error("statement timeout"), { code: "57014" });
    await expect(essentialRead("get_product", () => Promise.reject(boom))).rejects.toBe(boom);
    expect(afterSpy).not.toHaveBeenCalled();
  });

  it("una lectura que falla después del plazo no deja un rechazo sin manejar", async () => {
    let fail: (e: Error) => void = () => {};
    const slow = new Promise<string>((_, reject) => (fail = reject));
    const result = essentialRead("get_home", () => slow).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(ESSENTIAL_READ_BUDGET_MS);
    expect(await result).toBeInstanceOf(StorefrontSlowError);
    fail(new Error("tarde"));
    await vi.advanceTimersByTimeAsync(0);
  });

  it("el plazo se acorta con lo que la página ya esperó, sin bajar de 1 s", async () => {
    const start = Date.now();
    const never = () => new Promise<string>(() => {});
    const late = essentialRead(
      "get_store_public",
      never,
      () => start + PAGE_DATA_BUDGET_MS - 2000,
    ).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await late).toBeInstanceOf(StorefrontSlowError);
    expect(warn).toHaveBeenLastCalledWith("storefront.essential_read_slow", {
      read: "get_store_public",
      budget_ms: 2000,
    });
    const spent = essentialRead(
      "get_category",
      never,
      () => start + PAGE_DATA_BUDGET_MS + 5000,
    ).catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await spent).toBeInstanceOf(StorefrontSlowError);
    expect(warn).toHaveBeenLastCalledWith("storefront.essential_read_slow", {
      read: "get_category",
      budget_ms: 1000,
    });
  });

  it("cachedRead pasa por el plazo", async () => {
    const read = cachedRead("get_brand", async (storeId: string) => `marca de ${storeId}`);
    await expect(read("tienda-1")).resolves.toBe("marca de tienda-1");
  });
});
