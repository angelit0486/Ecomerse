import { describe, expect, it } from "vitest";

import { formatMoney } from "@/lib/money/format";

import { compareProfit, hasIncompleteCosts, previousProfitPeriod } from "./compare";

const m = (cents: number) => formatMoney(cents, "MXN");
const ok = {
  units_without_cost: 0,
  orders_without_shipping_cost: 0,
  orders_without_product_cost: 0,
};

describe("previousProfitPeriod (MM-014 B1)", () => {
  it("los mismos N días justo antes", () => {
    expect(previousProfitPeriod({ from: "2026-12-01", to: "2026-12-30" })).toEqual({
      from: "2026-11-01",
      to: "2026-11-30",
    });
    expect(previousProfitPeriod({ from: "2026-12-10", to: "2026-12-16" })).toEqual({
      from: "2026-12-03",
      to: "2026-12-09",
    });
  });

  it("acepta fechas con hora (las corta al día)", () => {
    expect(
      previousProfitPeriod({ from: "2026-03-01T00:00:00", to: "2026-03-01T00:00:00" }),
    ).toEqual({ from: "2026-02-28", to: "2026-02-28" });
  });

  it("366 días se comparan; 367 ya no", () => {
    expect(previousProfitPeriod({ from: "2025-01-01", to: "2026-01-01" })).not.toBeNull();
    expect(previousProfitPeriod({ from: "2025-01-01", to: "2026-01-02" })).toBeNull();
  });
});

describe("compareProfit", () => {
  it("anterior positivo: porcentaje con flecha y texto", () => {
    expect(compareProfit(11200, 10000, 4, m)).toMatchObject({
      kind: "percent",
      direction: "up",
      percent: 12,
      text: "↑ +12 % vs. periodo anterior",
    });
    expect(compareProfit(9200, 10000, 4, m)).toMatchObject({
      direction: "down",
      percent: -8,
      text: "↓ −8 % vs. periodo anterior",
    });
  });

  it("un decimal calculado con enteros", () => {
    expect(compareProfit(10125, 10000, 1, m).text).toBe("↑ +1.3 % vs. periodo anterior");
  });

  it("MM-016 A.5: décimas con enteros y redondeo de la mitad hacia afuera", () => {
    // ±0.04 %: no llega a una décima, pero no es «0 %».
    expect(compareProfit(10004, 10000, 1, m)).toMatchObject({
      kind: "percent",
      percent: 0,
      text: "↑ menos de 0.1 % vs. periodo anterior",
    });
    expect(compareProfit(9996, 10000, 1, m).text).toBe("↓ menos de 0.1 % vs. periodo anterior");
    // ±0.05 %: la mitad se redondea hacia afuera del cero.
    expect(compareProfit(10005, 10000, 1, m)).toMatchObject({
      percent: 0.1,
      text: "↑ +0.1 % vs. periodo anterior",
    });
    expect(compareProfit(9995, 10000, 1, m)).toMatchObject({
      percent: -0.1,
      text: "↓ −0.1 % vs. periodo anterior",
    });
    // ±12.34 % → 12.3 %.
    expect(compareProfit(11234, 10000, 1, m).text).toBe("↑ +12.3 % vs. periodo anterior");
    expect(compareProfit(8766, 10000, 1, m).text).toBe("↓ −12.3 % vs. periodo anterior");
    // Nunca «↓ 0 %».
    expect(compareProfit(9999, 10000, 1, m).text).not.toMatch(/0 %/);
  });

  it("MM-016 A.5: anterior de más de 10^12 centavos sin coma flotante", () => {
    const prev = 2_000_000_000_000;
    expect(compareProfit(prev + 1, prev, 1, m).text).toBe("↑ menos de 0.1 % vs. periodo anterior");
    expect(compareProfit(prev + 1_000_000_000, prev, 1, m).text).toBe(
      "↑ +0.1 % vs. periodo anterior",
    );
    expect(compareProfit(prev * 26, prev, 1, m)).toMatchObject({
      percent: 2500,
      text: "↑ +2,500 % vs. periodo anterior",
    });
  });

  it("MM-016 A.5: igual y anterior 0 o negativo siguen igual", () => {
    expect(compareProfit(10000, 10000, 2, m).text).toBe("= igual que el periodo anterior");
    expect(compareProfit(500, 0, 2, m)).toMatchObject({ kind: "money", percent: null });
    expect(compareProfit(-500, -100, 2, m)).toMatchObject({ kind: "money", percent: null });
  });

  it("anterior en 0: diferencia en dinero, nunca «+∞ %»", () => {
    const r = compareProfit(5000, 0, 3, m);
    expect(r).toMatchObject({ kind: "money", percent: null });
    expect(r.text).toBe(`↑ +${m(5000)} vs. periodo anterior`);
  });

  it("anterior negativo: diferencia en dinero, sin porcentaje engañoso", () => {
    const r = compareProfit(-1000, -4000, 3, m);
    expect(r).toMatchObject({ kind: "money", direction: "up", delta: 3000, percent: null });
    expect(r.text).toBe(`↑ +${m(3000)} vs. periodo anterior`);
    expect(compareProfit(-6000, -4000, 3, m).text).toBe(`↓ −${m(2000)} vs. periodo anterior`);
  });

  it("sin pedidos en el anterior: lo dice", () => {
    expect(compareProfit(5000, 0, 0, m)).toEqual({
      kind: "no_previous",
      text: "Sin datos en el periodo anterior",
    });
  });

  it("igual: sin flecha hacia arriba ni abajo", () => {
    expect(compareProfit(7000, 7000, 2, m)).toMatchObject({
      direction: "flat",
      text: "= igual que el periodo anterior",
    });
  });
});

describe("hasIncompleteCosts", () => {
  it("cualquier periodo con costos faltantes lleva la nota", () => {
    expect(hasIncompleteCosts(ok, ok)).toBe(false);
    expect(hasIncompleteCosts(ok, { ...ok, units_without_cost: 1 })).toBe(true);
    expect(hasIncompleteCosts({ ...ok, orders_without_shipping_cost: 2 }, ok)).toBe(true);
    expect(hasIncompleteCosts(ok, { ...ok, orders_without_product_cost: 1 })).toBe(true);
  });
});

describe("MM-017 A.4: rótulo de la comparación", () => {
  it("sin rótulo, el texto es idéntico al de antes", () => {
    expect(compareProfit(11200, 10000, 4, m).text).toBe("↑ +12 % vs. periodo anterior");
    expect(compareProfit(10000, 10000, 2, m).text).toBe("= igual que el periodo anterior");
    expect(compareProfit(1, 1, 0, m).text).toBe("Sin datos en el periodo anterior");
    expect(compareProfit(500, 0, 2, m).text).toBe(
      compareProfit(500, 0, 2, m, "periodo anterior").text,
    );
  });

  it("con rótulo propio, en todos los casos", () => {
    const l = "los mismos 10 días del mes anterior";
    expect(compareProfit(11200, 10000, 4, m, l).text).toBe(`↑ +12 % vs. ${l}`);
    expect(compareProfit(10000, 10000, 2, m, l).text).toBe(`= igual que ${l}`);
    expect(compareProfit(1, 1, 0, m, l).text).toBe(`Sin datos en ${l}`);
    expect(compareProfit(500, 0, 2, m, l).text).toBe(`↑ +${m(500)} vs. ${l}`);
  });
});
