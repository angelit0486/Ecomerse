import { previousPeriod, type Period } from "@/lib/dashboard/home-insights";
import { daysBetween } from "@/lib/time/zoned-day";

import type { ProfitReport } from "./report";

/**
 * Rentabilidad comparada con el periodo anterior (MM-014 B1). Lógica pura: la
 * página carga los dos reportes (la misma cuenta, `app.profit_order_rows`) y
 * aquí se decide qué decir. Sin porcentajes engañosos: si el valor anterior es
 * 0 o negativo, se da la diferencia en dinero.
 */

/** Días máximos de un periodo que todavía se puede comparar (como el reporte). */
export const MAX_COMPARE_DAYS = 366;

/**
 * Los mismos N días justo antes del rango, o `null` si el rango es de más de
 * 366 días (el periodo anterior pasaría del máximo que acepta el reporte).
 */
export function previousProfitPeriod(range: Period): Period | null {
  const days = daysBetween(range.from.slice(0, 10), range.to.slice(0, 10)) + 1;
  if (!Number.isFinite(days) || days < 1 || days > MAX_COMPARE_DAYS) return null;
  return previousPeriod({ from: range.from.slice(0, 10), to: range.to.slice(0, 10) });
}

export type ProfitDelta =
  | { kind: "no_previous"; text: string }
  | {
      kind: "percent" | "money";
      direction: "up" | "down" | "flat";
      delta: number;
      percent: number | null;
      text: string;
    };

const ARROW = { up: "↑", down: "↓", flat: "=" } as const;

/** Porcentaje con un decimal calculado con enteros («+12.5 %»). */
function percentLabel(delta: number, previous: number): { value: number; label: string } {
  const tenths = Math.round((delta * 1000) / previous);
  const value = tenths / 10;
  const abs = Math.abs(value).toLocaleString("es-MX", { maximumFractionDigits: 1 });
  return { value, label: `${value > 0 ? "+" : value < 0 ? "−" : ""}${abs} %` };
}

/**
 * Variación de un total contra el periodo anterior. `previousOrders` es cuántos
 * pedidos tuvo el anterior: sin pedidos no hay con qué comparar.
 */
export function compareProfit(
  current: number,
  previous: number,
  previousOrders: number,
  money: (cents: number) => string,
): ProfitDelta {
  if (previousOrders <= 0) return { kind: "no_previous", text: "Sin datos en el periodo anterior" };
  const delta = current - previous;
  const direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
  if (direction === "flat") {
    return {
      kind: "money",
      direction,
      delta,
      percent: null,
      text: "= igual que el periodo anterior",
    };
  }
  if (previous <= 0) {
    const sign = delta > 0 ? "+" : "−";
    return {
      kind: "money",
      direction,
      delta,
      percent: null,
      text: `${ARROW[direction]} ${sign}${money(Math.abs(delta))} vs. periodo anterior`,
    };
  }
  const p = percentLabel(delta, previous);
  return {
    kind: "percent",
    direction,
    delta,
    percent: p.value,
    text: `${ARROW[direction]} ${p.label} vs. periodo anterior`,
  };
}

/** Pedidos con costos incompletos en alguno de los dos periodos. */
export function hasIncompleteCosts(
  ...reports: Pick<
    ProfitReport,
    "units_without_cost" | "orders_without_shipping_cost" | "orders_without_product_cost"
  >[]
): boolean {
  return reports.some(
    (r) =>
      r.units_without_cost > 0 ||
      r.orders_without_shipping_cost > 0 ||
      r.orders_without_product_cost > 0,
  );
}

export const INCOMPLETE_COMPARE_NOTE = "Comparación con pedidos de costos completos";
export const NO_COMPARE_RANGE_NOTE =
  "El periodo es de más de 366 días: no se compara con el anterior.";
