import { describe, expect, it } from "vitest";

import {
  dashboardProfitSchema,
  excludedOrdersNote,
  feeKindNote,
  lowMarginLabel,
  marginBpsLabel,
  productsAtRiskSchema,
  withoutCostLabel,
} from "./dashboard";

const fees = {
  real_fees_enabled: true,
  payments_with_actual_fee: 0,
  payments_with_estimated_fee: 0,
};

describe("dashboardProfitSchema", () => {
  it("acepta la respuesta de la base y rellena los campos de comisión real", () => {
    const d = dashboardProfitSchema.parse({
      from: "2026-11-10",
      to: "2026-12-09",
      timezone: "America/Mexico_City",
      orders: 5,
      net_orders: 3,
      orders_excluded: 2,
      net_profit: 6500,
    });
    expect(d.real_fees_enabled).toBe(false);
    expect(d.payments_with_actual_fee).toBe(0);
    expect(d.net_profit).toBe(6500);
  });

  it("rechaza montos con decimales", () => {
    expect(() =>
      dashboardProfitSchema.parse({
        from: "a",
        to: "b",
        orders: 1,
        net_orders: 1,
        orders_excluded: 0,
        net_profit: 10.5,
      }),
    ).toThrow();
  });
});

describe("productsAtRiskSchema", () => {
  it("una respuesta sin la lista de productos sin costo sigue validando", () => {
    const r = productsAtRiskSchema.parse({
      from: "a",
      to: "b",
      low_margin_bps: 1000,
      products: [],
      products_at_risk: 0,
      products_without_cost: 0,
    });
    expect(r.without_cost).toEqual([]);
  });
});

describe("textos", () => {
  it("pedidos excluidos", () => {
    expect(excludedOrdersNote({ orders_excluded: 0 })).toBeNull();
    expect(excludedOrdersNote({ orders_excluded: 1 })).toBe(
      "1 pedido queda fuera: le falta algún costo.",
    );
    expect(excludedOrdersNote({ orders_excluded: 3 })).toBe(
      "3 pedidos quedan fuera: les falta algún costo.",
    );
  });

  it("comisión real, estimada o mezcla", () => {
    expect(feeKindNote(fees)).toBe("Comisión de pago estimada.");
    expect(feeKindNote({ ...fees, payments_with_estimated_fee: 2 })).toBe(
      "Comisión de pago estimada.",
    );
    expect(feeKindNote({ ...fees, payments_with_actual_fee: 2 })).toBe("Comisión de pago real.");
    expect(
      feeKindNote({ ...fees, payments_with_actual_fee: 1, payments_with_estimated_fee: 3 }),
    ).toBe("Comisión real en 1 de 4 pagos; el resto, estimada.");
    // Sin el interruptor, aunque la base trajera reales, se dice estimada.
    expect(feeKindNote({ ...fees, real_fees_enabled: false, payments_with_actual_fee: 2 })).toBe(
      "Comisión de pago estimada.",
    );
  });

  it("margen desde puntos base", () => {
    expect(marginBpsLabel(-2000)).toBe("−20 %");
    expect(marginBpsLabel(500)).toBe("5 %");
    expect(marginBpsLabel(1234)).toBe("12.3 %");
    expect(marginBpsLabel(null)).toBe("—");
    expect(lowMarginLabel(1000)).toBe("Margen menor a 10 %");
  });

  it("productos sin costo", () => {
    expect(withoutCostLabel(0)).toBeNull();
    expect(withoutCostLabel(1)).toBe("1 producto sin costo capturado");
    expect(withoutCostLabel(4)).toBe("4 productos sin costo capturado");
  });
});
