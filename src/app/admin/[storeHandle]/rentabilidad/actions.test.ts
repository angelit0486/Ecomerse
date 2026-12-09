import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as ActionState from "../_shared/action-state";

const mocks = vi.hoisted(() => ({
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  fail: null as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/db/rpc", () => ({
  callRpc: async (_: unknown, fn: string, args: Record<string, unknown>) => {
    if (mocks.fail) throw mocks.fail;
    mocks.calls.push({ fn, args });
    return null;
  },
}));
vi.mock("../_shared/action-state", async (importOriginal) => {
  const real = await importOriginal<typeof ActionState>();
  return {
    ...real,
    storeClient: async () => ({ supabase: {}, storeId: "s1", ctx: {} }),
    failureFrom: () => () => ({ error: "falló" }),
  };
});

const { saveProfitFee, saveShippingCost } = await import("./actions");

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};
const ORDER = "0191f3a0-0000-7000-8000-000000000001";

beforeEach(() => {
  mocks.calls = [];
  mocks.fail = null;
});

describe("comisión del medio de pago", () => {
  it("guarda porcentaje en puntos base y monto fijo en centavos", async () => {
    const r = await saveProfitFee("tienda", {}, form({ fee_percent: "3.6", fee_fixed: "4" }));
    expect(r).toEqual({ ok: true, message: "Comisión guardada." });
    expect(mocks.calls).toEqual([
      {
        fn: "profit_set_payment_fee",
        args: { p_store_id: "s1", p_fee_bps: 360, p_fee_fixed: 400 },
      },
    ]);
  });

  it("monto fijo vacío = 0", async () => {
    await saveProfitFee("tienda", {}, form({ fee_percent: "2.99", fee_fixed: "" }));
    expect(mocks.calls[0]!.args).toMatchObject({ p_fee_bps: 299, p_fee_fixed: 0 });
  });

  it.each([
    [{ fee_percent: "31", fee_fixed: "0" }, "fee_percent"],
    [{ fee_percent: "tres", fee_fixed: "0" }, "fee_percent"],
    [{ fee_percent: "3", fee_fixed: "-4" }, "fee_fixed"],
    [{ fee_percent: "3", fee_fixed: "10000.01" }, "fee_fixed"],
  ])("rechaza %o sin llamar a la base", async (entries, field) => {
    const r = await saveProfitFee("tienda", {}, form(entries));
    expect(r.fields?.[field]).toBeTruthy();
    expect(r.values).toMatchObject(entries);
    expect(mocks.calls).toHaveLength(0);
  });

  it("un error de la base (permiso, interruptor) se devuelve como error del formulario", async () => {
    mocks.fail = new Error("forbidden");
    const r = await saveProfitFee("tienda", {}, form({ fee_percent: "3", fee_fixed: "0" }));
    expect(r.error).toBe("falló");
    expect(r.ok).toBeUndefined();
  });
});

describe("costo real del envío", () => {
  it("guarda el costo en centavos", async () => {
    const r = await saveShippingCost("tienda", ORDER, {}, form({ shipping_cost: "189.50" }));
    expect(r.ok).toBe(true);
    expect(mocks.calls).toEqual([
      {
        fn: "profit_set_shipping_cost",
        args: { p_store_id: "s1", p_order_id: ORDER, p_cost: 18950 },
      },
    ]);
  });

  it("$0 es un costo válido (envío propio sin costo)", async () => {
    await saveShippingCost("tienda", ORDER, {}, form({ shipping_cost: "0" }));
    expect(mocks.calls[0]!.args.p_cost).toBe(0);
  });

  it.each(["", "-1", "1,000,000.01", "abc", "1.234"])(
    "rechaza «%s» sin llamar a la base",
    async (value) => {
      const r = await saveShippingCost("tienda", ORDER, {}, form({ shipping_cost: value }));
      expect(r.fields?.shipping_cost).toBeTruthy();
      expect(mocks.calls).toHaveLength(0);
    },
  );

  it("pedido no válido", async () => {
    const r = await saveShippingCost("tienda", "no-es-uuid", {}, form({ shipping_cost: "10" }));
    expect(r.error).toBe("Pedido no válido.");
    expect(mocks.calls).toHaveLength(0);
  });
});
