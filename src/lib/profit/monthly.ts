import { z } from "zod";

import { compareProfit, hasIncompleteCosts, type ProfitDelta } from "./compare";
import { profitReportSchema, type ProfitReport } from "./report";

/**
 * Utilidad mes a mes (MM-016 B2). Los números los da `public.profit_monthly()`,
 * que llama a `profit_report` una vez por mes: aquí solo se validan y se
 * describen. La comparación reutiliza `compareProfit` (MM-014).
 */
export const profitMonthlySchema = z.object({
  timezone: z.string(),
  months: z.array(
    z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
      from: z.string(),
      to: z.string(),
      in_progress: z.boolean(),
      report: profitReportSchema,
    }),
  ),
});
export type ProfitMonthly = z.infer<typeof profitMonthlySchema>;

const MONTH_FORMAT = new Intl.DateTimeFormat("es-MX", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

/** «2026-12» → «diciembre 2026». */
export function monthLabel(month: string): string {
  return MONTH_FORMAT.format(new Date(`${month}-01T00:00:00Z`)).replace(" de ", " ");
}

export interface MonthlyRow {
  month: string;
  label: string;
  inProgress: boolean;
  /** Días que lleva el mes en curso (del día 1 a hoy, en la zona de la tienda). */
  days: number;
  orders: number;
  revenue: string;
  profit: string;
  fees: string;
  netProfit: number;
  net: string;
  incomplete: boolean;
  /** Contra el mes anterior; `null` en el primer mes (no hay con qué comparar). */
  vsPrevious: ProfitDelta | null;
}

function dayCount(from: string, to: string): number {
  const ms =
    Date.parse(`${to.slice(0, 10)}T00:00:00Z`) - Date.parse(`${from.slice(0, 10)}T00:00:00Z`);
  return Math.round(ms / 86_400_000) + 1;
}

/** Una fila por mes, del más antiguo al más reciente. */
export function monthlyRows(data: ProfitMonthly, money: (cents: number) => string): MonthlyRow[] {
  return data.months.map((m, i) => {
    const r: ProfitReport = m.report;
    const prev = i > 0 ? data.months[i - 1]!.report : null;
    return {
      month: m.month,
      label: monthLabel(m.month),
      inProgress: m.in_progress,
      days: dayCount(m.from, m.to),
      orders: r.orders,
      revenue: money(r.revenue),
      profit: money(r.profit),
      fees: money(r.payment_fees),
      netProfit: r.net_profit,
      net: money(r.net_profit),
      incomplete: hasIncompleteCosts(r),
      vsPrevious: prev ? compareProfit(r.net_profit, prev.net_profit, prev.orders, money) : null,
    };
  });
}

/**
 * Ancho de cada barra (0–100) respecto del mayor valor absoluto. Todo en 0 →
 * todas en 0. Con enteros: el ancho se redondea a la unidad.
 */
export function barWidths(values: number[]): number[] {
  const max = values.reduce((a, v) => Math.max(a, Math.abs(v)), 0);
  if (max === 0) return values.map(() => 0);
  return values.map((v) => Math.round((Math.abs(v) * 100) / max));
}

export const MONTHLY_INCOMPLETE_NOTE = "Utilidad neta con pedidos de costos completos";
export const MONTHLY_EMPTY = "Aún no hay pedidos pagados";
