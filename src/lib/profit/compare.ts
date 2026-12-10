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

/**
 * Porcentaje con un decimal calculado con enteros («+12.5 %», MM-016 A.5): las
 * décimas salen de una división entera con `BigInt` y redondeo de la mitad
 * hacia afuera del cero, sin coma flotante aunque el anterior pase de 10^12
 * centavos. Si la variación no es 0 pero no llega a 0.1 %, se dice así.
 */
function percentLabel(delta: number, previous: number): { value: number; label: string } {
  const num = BigInt(Math.abs(Math.trunc(delta))) * 1000n;
  const den = BigInt(Math.trunc(previous));
  let tenths = num / den;
  if ((num % den) * 2n >= den) tenths += 1n;
  const sign = delta > 0 ? "+" : "−";
  if (tenths === 0n) {
    return { value: 0, label: `menos de 0.1 %` };
  }
  const whole = tenths / 10n;
  const frac = tenths % 10n;
  const wholeText = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const abs = frac === 0n ? wholeText : `${wholeText}.${frac}`;
  const value = ((delta < 0 ? -1 : 1) * Number(tenths)) / 10;
  return { value, label: `${sign}${abs} %` };
}

/**
 * Variación de un total contra el periodo anterior. `previousOrders` es cuántos
 * pedidos tuvo el anterior: sin pedidos no hay con qué comparar.
 */
export const DEFAULT_COMPARE_LABEL = "periodo anterior";

export function compareProfit(
  current: number,
  previous: number,
  previousOrders: number,
  money: (cents: number) => string,
  label: string = DEFAULT_COMPARE_LABEL,
): ProfitDelta {
  // Con el rótulo por defecto el texto no cambia («el periodo anterior»); uno
  // propio ya trae su artículo («los mismos 10 días del mes anterior», MM-017 A.4).
  const ref = label === DEFAULT_COMPARE_LABEL ? `el ${label}` : label;
  if (previousOrders <= 0) return { kind: "no_previous", text: `Sin datos en ${ref}` };
  const delta = current - previous;
  const direction = delta > 0 ? "up" : delta < 0 ? "down" : "flat";
  if (direction === "flat") {
    return {
      kind: "money",
      direction,
      delta,
      percent: null,
      text: `= igual que ${ref}`,
    };
  }
  if (previous <= 0) {
    const sign = delta > 0 ? "+" : "−";
    return {
      kind: "money",
      direction,
      delta,
      percent: null,
      text: `${ARROW[direction]} ${sign}${money(Math.abs(delta))} vs. ${label}`,
    };
  }
  const p = percentLabel(delta, previous);
  return {
    kind: "percent",
    direction,
    delta,
    percent: p.value,
    text: `${ARROW[direction]} ${p.label} vs. ${label}`,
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
