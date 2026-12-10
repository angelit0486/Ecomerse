import { describe, expect, it } from "vitest";

import {
  barWidths,
  monthLabel,
  monthlyRows,
  profitMonthlySchema,
  type ProfitMonthly,
} from "./monthly";

const m = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** Reporte mínimo de `profit_report` (las claves netas toman sus valores por defecto). */
function report(over: Record<string, unknown> = {}) {
  return {
    from: "2026-11-01",
    to: "2026-11-30",
    orders: 0,
    cancelled_orders: 0,
    revenue: 0,
    revenue_without_cost: 0,
    cost: 0,
    other_refunds: 0,
    profit: 0,
    units_without_cost: 0,
    units_current_cost: 0,
    shipping_charged: 0,
    tax: 0,
    products: [],
    order_rows: [],
    ...over,
  };
}

function data(): ProfitMonthly {
  return profitMonthlySchema.parse({
    timezone: "America/Mexico_City",
    months: [
      {
        month: "2026-10",
        from: "2026-10-01",
        to: "2026-10-31",
        in_progress: false,
        report: report(),
      },
      {
        month: "2026-11",
        from: "2026-11-01",
        to: "2026-11-30",
        in_progress: false,
        report: report({
          orders: 4,
          revenue: 40000,
          profit: 16000,
          payment_fees: 1000,
          net_profit: 15000,
        }),
      },
      {
        month: "2026-12",
        from: "2026-12-01",
        to: "2026-12-10",
        in_progress: true,
        report: report({
          orders: 2,
          revenue: 20000,
          profit: -2000,
          payment_fees: 500,
          net_profit: -2500,
          orders_without_shipping_cost: 1,
        }),
      },
    ],
  });
}

describe("monthLabel", () => {
  it("mes y año en español, sin «de»", () => {
    expect(monthLabel("2026-12")).toBe("diciembre 2026");
    expect(monthLabel("2027-01")).toBe("enero 2027");
  });
});

describe("profitMonthlySchema", () => {
  it("acepta un reporte viejo sin claves netas y rechaza un mes mal formado", () => {
    expect(data().months[0]!.report.net_profit).toBe(0);
    expect(() =>
      profitMonthlySchema.parse({
        timezone: "UTC",
        months: [{ month: "2026-1", from: "", to: "", in_progress: false, report: report() }],
      }),
    ).toThrow();
  });
});

describe("monthlyRows", () => {
  const rows = monthlyRows(data(), m);

  it("una fila por mes, del más antiguo al más reciente", () => {
    expect(rows.map((r) => r.label)).toEqual(["octubre 2026", "noviembre 2026", "diciembre 2026"]);
    expect(rows[1]).toMatchObject({
      orders: 4,
      revenue: "$400.00",
      profit: "$160.00",
      fees: "$10.00",
      net: "$150.00",
      netProfit: 15000,
      incomplete: false,
    });
  });

  it("el primer mes no se compara; sin pedidos en el anterior lo dice", () => {
    expect(rows[0]!.vsPrevious).toBeNull();
    expect(rows[1]!.vsPrevious).toEqual({
      kind: "no_previous",
      text: "Sin datos en el periodo anterior",
    });
  });

  it("compara con compareProfit y marca el mes en curso con sus días", () => {
    expect(rows[2]).toMatchObject({
      inProgress: true,
      days: 10,
      incomplete: true,
      netProfit: -2500,
    });
    expect(rows[2]!.vsPrevious).toMatchObject({ kind: "percent", direction: "down" });
    expect(rows[2]!.vsPrevious!.text).toBe("↓ −116.7 % vs. periodo anterior");
  });
});

describe("barWidths", () => {
  it("porcentaje del mayor valor absoluto", () => {
    expect(barWidths([5000, -10000, 2500, 0])).toEqual([50, 100, 25, 0]);
  });
  it("todo en 0 → todas en 0; vacío → vacío", () => {
    expect(barWidths([0, 0])).toEqual([0, 0]);
    expect(barWidths([])).toEqual([]);
  });
});
