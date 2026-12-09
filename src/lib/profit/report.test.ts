import { describe, expect, it } from "vitest";

import {
  feeSourceNote,
  bpsLabel,
  bpsToInput,
  coveredPctLabel,
  marginLabel,
  minusDays,
  missingCostNote,
  missingProductCostNote,
  missingShippingNote,
  netBasisLabel,
  netProfitView,
  orderCostLabel,
  parsePercentToBps,
  profitCoverage,
  profitNotes,
  profitReportSchema,
  revenueWithCost,
  shippingCostSchema,
  type ProfitReport,
} from "./report";

// Reporte con la forma anterior a MM-005 (sin claves de utilidad neta): se
// valida con el esquema, que rellena los valores por defecto.
const base: ProfitReport = profitReportSchema.parse({
  from: "2026-03-10",
  to: "2026-03-10",
  orders: 5,
  cancelled_orders: 0,
  revenue: 61000,
  revenue_without_cost: 5000,
  cost: 29999,
  other_refunds: 2000,
  profit: 24001,
  units_without_cost: 0,
  units_current_cost: 0,
  shipping_charged: 0,
  tax: 3000,
  products: [],
  order_rows: [],
});

describe("reporte de rentabilidad", () => {
  it("el margen sale con un decimal y sin flotantes", () => {
    expect(marginLabel(24001, 56000)).toBe("42.9 %");
    expect(marginLabel(1, 3)).toBe("33.3 %");
    expect(marginLabel(-500, 10000)).toBe("−5.0 %");
    expect(marginLabel(0, 10000)).toBe("0.0 %");
  });

  it("sin venta o sin costo no se inventa el margen", () => {
    expect(marginLabel(null, 10000)).toBe("—");
    expect(marginLabel(100, 0)).toBe("—");
  });

  it("la utilidad se compara con la venta que tiene costo", () => {
    expect(revenueWithCost(base)).toBe(56000);
  });

  it("los avisos solo aparecen si aplican (comisión y envío ya se descuentan)", () => {
    expect(profitNotes(base)).toEqual([]);
    const notes = profitNotes({
      ...base,
      units_without_cost: 2,
      units_current_cost: 1,
      cancelled_orders: 1,
    });
    expect(notes).toHaveLength(3);
    expect(notes[0]).toContain("2 unidades vendidas no tienen costo");
    expect(notes[1]).toContain("1 unidad se vendió antes");
    expect(notes[2]).toBe("1 pedido cancelado no se cuenta.");
  });

  it("valida lo que devuelve la base (centavos enteros, utilidad opcional por fila)", () => {
    const parsed = profitReportSchema.parse({
      ...base,
      timezone: "America/Mexico_City",
      products: [
        { product_id: null, title: "Vela", units: 1, revenue: 5000, cost: null, profit: null },
      ],
      order_rows: [
        {
          order_id: "0191f3a0-0000-7000-8000-000000000001",
          number: "#1001",
          paid_at: "2026-03-10T18:00:00+00:00",
          revenue: 5000,
          cost: 0,
          other_refunds: 0,
          profit: null,
        },
      ],
    });
    expect(parsed.products[0]!.profit).toBeNull();
    expect(profitReportSchema.safeParse({ ...base, profit: 10.5 }).success).toBe(false);
  });

  it("cobertura completa: toda la venta tiene costo", () => {
    expect(profitCoverage({ ...base, revenue_without_cost: 0 })).toEqual({
      state: "full",
      coveredPct: 100,
    });
  });

  it("cobertura nula: hay venta pero ninguna con costo", () => {
    expect(
      profitCoverage({ ...base, revenue: 61000, revenue_without_cost: 61000, cost: 0 }),
    ).toEqual({ state: "none", coveredPct: 0 });
  });

  it("cobertura parcial: porcentaje entero redondeado hacia abajo", () => {
    // 56000 / 61000 = 91.8 % → 91
    expect(profitCoverage(base)).toEqual({ state: "partial", coveredPct: 91 });
    // 62 / 100 exacto
    expect(profitCoverage({ ...base, revenue: 10000, revenue_without_cost: 3800 })).toEqual({
      state: "partial",
      coveredPct: 62,
    });
    // 99.99 % no se redondea a 100: sigue siendo parcial
    expect(profitCoverage({ ...base, revenue: 10000, revenue_without_cost: 1 })).toEqual({
      state: "partial",
      coveredPct: 99,
    });
    // menos del 1 % queda en 0, y la etiqueta no dice «0 %»
    const tiny = profitCoverage({ ...base, revenue: 10000, revenue_without_cost: 9999 });
    expect(tiny).toEqual({ state: "partial", coveredPct: 0 });
    expect(coveredPctLabel(tiny.coveredPct)).toBe("menos del 1 %");
    expect(coveredPctLabel(62)).toBe("62 %");
  });

  it("venta en cero: sin división entre cero", () => {
    expect(
      profitCoverage({ ...base, orders: 0, revenue: 0, revenue_without_cost: 0, cost: 0 }),
    ).toEqual({ state: "full", coveredPct: 100 });
  });

  it("columna Costo por pedido: sin costo, incompleto o el monto", () => {
    expect(orderCostLabel({ cost: 0, profit: null })).toBe("Sin costo");
    expect(orderCostLabel({ cost: 1200, profit: null })).toBe("Incompleto");
    expect(orderCostLabel({ cost: 0, profit: 5000 })).toBeNull();
    expect(orderCostLabel({ cost: 1200, profit: 3800 })).toBeNull();
  });

  it("el aviso de unidades sin costo se puede sacar de la lista", () => {
    const r = { ...base, units_without_cost: 3 };
    expect(missingCostNote(r)).toContain("3 unidades vendidas no tienen costo");
    expect(missingCostNote(base)).toBeNull();
    expect(profitNotes(r, { includeMissingCost: false })).toEqual(profitNotes(base));
  });

  it("resta días de calendario", () => {
    expect(minusDays("2026-03-01", 1)).toBe("2026-02-28");
    expect(minusDays("2026-03-10", 6)).toBe("2026-03-04");
  });
});

describe("utilidad neta (MM-005)", () => {
  it("un reporte anterior, sin las claves nuevas, valida con valores por defecto", () => {
    expect(base.payment_fees).toBe(0);
    expect(base.shipping_cost).toBe(0);
    expect(base.orders_without_shipping_cost).toBe(0);
    expect(base.net_profit_complete).toBe(false);
    expect(base.payment_fee_configured).toBe(false);
    const row = profitReportSchema.parse({
      ...base,
      order_rows: [
        {
          order_id: "o1",
          number: "#1",
          paid_at: "2026-03-10",
          revenue: 1,
          cost: 0,
          other_refunds: 0,
          profit: 1,
        },
      ],
    }).order_rows[0]!;
    expect(row.net_profit).toBeNull();
    expect(row.shipping_cost).toBeNull();
    expect(row.payment_fee).toBe(0);
  });

  it("rechaza comisiones o envíos con decimales (centavos enteros)", () => {
    expect(profitReportSchema.safeParse({ ...base, payment_fees: 10.5 }).success).toBe(false);
    expect(profitReportSchema.safeParse({ ...base, net_profit: 0.1 }).success).toBe(false);
  });

  it("avisa los pedidos sin costo de envío, en singular y plural", () => {
    expect(missingShippingNote(base)).toBeNull();
    expect(missingShippingNote({ ...base, orders_without_shipping_cost: 1 })).toMatch(
      /^Falta 1 pedido sin costo de envío/,
    );
    expect(missingShippingNote({ ...base, orders_without_shipping_cost: 4 })).toMatch(
      /^Faltan 4 pedidos sin costo de envío/,
    );
  });

  it("porcentaje escrito → puntos base, sin flotantes", () => {
    expect(parsePercentToBps("3.6")).toBe(360);
    expect(parsePercentToBps("3,6")).toBe(360);
    expect(parsePercentToBps(" 3.49 % ")).toBe(349);
    expect(parsePercentToBps("0.25")).toBe(25);
    expect(parsePercentToBps("0")).toBe(0);
    expect(parsePercentToBps("30")).toBe(3000);
    expect(parsePercentToBps("30.01")).toBeNull();
    expect(parsePercentToBps("-1")).toBeNull();
    expect(parsePercentToBps("3.605")).toBeNull();
    expect(parsePercentToBps("abc")).toBeNull();
    expect(parsePercentToBps("")).toBeNull();
  });

  it("puntos base → texto", () => {
    expect(bpsToInput(360)).toBe("3.6");
    expect(bpsToInput(25)).toBe("0.25");
    expect(bpsToInput(300)).toBe("3");
    expect(bpsLabel(349)).toBe("3.49 %");
  });

  it("costo de envío de un pedido: null es «sin capturar»", () => {
    const parsed = shippingCostSchema.parse({
      order_id: "o1",
      shipping_cost: null,
      requires_shipping: true,
    });
    expect(parsed.shipping_cost).toBeNull();
    expect(
      shippingCostSchema.safeParse({ order_id: "o1", shipping_cost: 1.5, requires_shipping: true })
        .success,
    ).toBe(false);
  });
});

describe("comisión real del procesador (MM-008)", () => {
  it("un reporte anterior sin las claves nuevas valida como «todo estimado»", () => {
    expect(base.payment_fees_actual).toBe(0);
    expect(base.payments_with_actual_fee).toBe(0);
    expect(base.payments_with_estimated_fee).toBe(0);
    const old = profitReportSchema.parse({
      ...base,
      order_rows: [
        {
          order_id: "o1",
          number: "#1",
          paid_at: "2026-03-10",
          revenue: 1,
          cost: 0,
          other_refunds: 0,
          profit: 1,
        },
      ],
    });
    expect(old.order_rows[0]!.payment_fee_actual).toBeNull();
    expect(feeSourceNote(base)).toBeNull();
  });

  it("valida enteros: una comisión con centavos fraccionarios no pasa", () => {
    expect(profitReportSchema.safeParse({ ...base, payment_fees_actual: 1.5 }).success).toBe(false);
  });

  it("textos", () => {
    const r = (actual: number, estimated: number) =>
      feeSourceNote({
        ...base,
        payments_with_actual_fee: actual,
        payments_with_estimated_fee: estimated,
      });
    expect(r(2, 1)).toBe("2 de 3 pagos con comisión real; el resto, estimada.");
    expect(r(0, 3)).toBe("0 de 3 pagos con comisión real; el resto, estimada.");
    expect(r(1, 0)).toBe("El pago tiene la comisión real del procesador.");
    expect(r(4, 0)).toBe("Los 4 pagos tienen la comisión real del procesador.");
    expect(r(0, 0)).toBeNull();
  });
});

describe("base de la utilidad neta (MM-007)", () => {
  it("un reporte anterior sin base usa los totales del periodo", () => {
    const v = netProfitView(base);
    expect(v.partial).toBe(false);
    expect(v.orders).toBe(base.orders);
    expect(base.net_profit_basis).toBeNull();
    expect(base.orders_without_product_cost).toBe(0);
  });

  it("con base: las tarjetas cuadran con la neta (números de pgTAP 159)", () => {
    const r = profitReportSchema.parse({
      ...base,
      orders: 3,
      profit: 11621,
      payment_fees: 3058,
      shipping_charged_net: 20000,
      shipping_cost: 12000,
      net_profit: 6503,
      net_profit_basis: {
        orders: 2,
        profit: 5621,
        payment_fees: 2118,
        shipping_cost: 12000,
        shipping_charged_net: 15000,
      },
    });
    const v = netProfitView(r);
    expect(v.partial).toBe(true);
    expect(v.profit - v.paymentFees - v.shippingCost + v.shippingChargedNet).toBe(r.net_profit);
    // Con los totales de todo el periodo NO cuadraba (el defecto de MM-005).
    expect(r.profit - r.payment_fees - r.shipping_cost + r.shipping_charged_net).not.toBe(
      r.net_profit,
    );
  });

  it("textos", () => {
    expect(netBasisLabel(1)).toBe("Del 1 pedido incluido en la utilidad neta.");
    expect(netBasisLabel(2)).toBe("De los 2 pedidos incluidos en la utilidad neta.");
    expect(missingProductCostNote(base)).toBeNull();
    expect(
      missingProductCostNote(profitReportSchema.parse({ ...base, orders_without_product_cost: 2 })),
    ).toMatch(/^2 pedidos tienen productos sin costo/);
  });
});
