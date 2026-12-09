import { beforeEach, describe, expect, it, vi } from "vitest";

const error = vi.fn();
vi.mock("server-only", () => ({}));
vi.mock("@/server/observability/logger", () => ({ log: { error, warn: vi.fn(), info: vi.fn() } }));

const { readHomeOrReport } = await import("./home-read");

const STORE = "0190a0d0-0000-7000-8000-0000000000a1";

beforeEach(() => error.mockClear());

describe("readHomeOrReport", () => {
  it("devuelve el inicio sin registrar nada cuando la lectura funciona", async () => {
    await expect(readHomeOrReport(STORE, async () => ({ sections: [] }))).resolves.toEqual({
      sections: [],
    });
    expect(error).not.toHaveBeenCalled();
  });

  it("si falla, lo registra con la tienda y el código, y vuelve a lanzar el mismo error", async () => {
    const failure = Object.assign(new Error("canceling statement due to statement timeout"), {
      code: "57014",
    });
    await expect(
      readHomeOrReport(STORE, async () => {
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(error).toHaveBeenCalledWith("storefront.home_failed", {
      store_id: STORE,
      code: "57014",
    });
    // Nunca el mensaje interno en el registro.
    expect(JSON.stringify(error.mock.calls)).not.toContain("canceling");
  });
});
