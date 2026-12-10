import { describe, expect, it } from "vitest";

import {
  barWidths,
  monthLabel,
  monthlyRows,
  partialPreviousLabel,
  partialPreviousRange,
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

describe("MM-017 A.4: mes en curso contra los mismos días del mes anterior", () => {
  it("mismos días cuando el mes anterior los tiene", () => {
    expect(partialPreviousRange("2026-12-01", "2026-12-10")).toEqual({
      from: "2026-11-01",
      to: "2026-11-10",
      days: 10,
    });
    expect(partialPreviousRange("2026-01-01", "2026-01-15")).toEqual({
      from: "2025-12-01",
      to: "2025-12-15",
      days: 15,
    });
  });

  it("mes anterior más corto: se corta en su último día (31 → 28)", () => {
    expect(partialPreviousRange("2027-03-01", "2027-03-31")).toEqual({
      from: "2027-02-01",
      to: "2027-02-28",
      days: 28,
    });
    expect(partialPreviousRange("2028-03-01", "2028-03-30")).toMatchObject({
      to: "2028-02-29",
      days: 29,
    });
  });

  it("rótulo con los días comparados", () => {
    expect(partialPreviousLabel(10)).toBe("los mismos 10 días del mes anterior");
    expect(partialPreviousLabel(1)).toBe("el primer día del mes anterior");
  });

  it("compara el mes en curso con el parcial y no con el mes completo", () => {
    const rows = monthlyRows(data(), m, { days: 10, report: { net_profit: 5000, orders: 2 } });
    expect(rows[2]!.vsPrevious!.text).toBe("↓ −150 % vs. los mismos 10 días del mes anterior");
    expect(rows[2]!.previousUnavailable).toBe(false);
    // Los meses cerrados siguen contra el mes anterior completo.
    expect(rows[1]!.vsPrevious!.text).toBe("Sin datos en el periodo anterior");
  });

  it("sin pedidos en esos días del mes anterior: lo dice", () => {
    const rows = monthlyRows(data(), m, { days: 10, report: { net_profit: 0, orders: 0 } });
    expect(rows[2]!.vsPrevious).toEqual({
      kind: "no_previous",
      text: "Sin datos en los mismos 10 días del mes anterior",
    });
  });

  it("si la lectura falló: sin comparación y marcado", () => {
    const rows = monthlyRows(data(), m, { days: 10, report: null });
    expect(rows[2]!.vsPrevious).toBeNull();
    expect(rows[2]!.previousUnavailable).toBe(true);
    expect(rows[1]!.previousUnavailable).toBe(false);
  });
});

describe("MM-017 A.5: un mes sin pedidos no se compara", () => {
  it("sin «↓ −100 %» en el mes vacío y «Sin datos» en el siguiente", () => {
    const d = profitMonthlySchema.parse({
      timezone: "UTC",
      months: [
        {
          month: "2026-09",
          from: "2026-09-01",
          to: "2026-09-30",
          in_progress: false,
          report: report({ orders: 3, net_profit: 9000 }),
        },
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
          report: report({ orders: 1, net_profit: 3000 }),
        },
      ],
    });
    const rows = monthlyRows(d, m);
    expect(rows[1]!.vsPrevious).toBeNull();
    expect(rows[2]!.vsPrevious!.text).toBe("Sin datos en el periodo anterior");
  });
});
