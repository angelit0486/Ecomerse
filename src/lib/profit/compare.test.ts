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
