import { z } from "zod";

/**
 * Utilidad neta en Inicio y productos que pierden dinero (MM-015 B). Las cifras
 * las calcula la base sobre `app.profit_order_rows` y `app.profit_line_rows`
 * (la misma cuenta que Rentabilidad); aquí solo se validan y se describen.
 */
const cents = z.number().int();

export const dashboardProfitSchema = z.object({
  from: z.string(),
  to: z.string(),
  orders: z.number().int(),
  /** Pedidos con todos sus costos: los únicos que suman en la utilidad neta. */
  net_orders: z.number().int(),
  orders_excluded: z.number().int(),
  net_profit: cents,
  real_fees_enabled: z.boolean().default(false),
  payments_with_actual_fee: z.number().int().default(0),
  payments_with_estimated_fee: z.number().int().default(0),
});
export type DashboardProfit = z.infer<typeof dashboardProfitSchema>;

export const productsAtRiskSchema = z.object({
  from: z.string(),
  to: z.string(),
  low_margin_bps: z.number().int(),
  products: z.array(
    z.object({
      product_id: z.string(),
      title: z.string(),
      units: z.number().int(),
      revenue: cents,
      cost: cents,
      profit: cents,
      margin_bps: z.number().int().nullable(),
    }),
  ),
  products_at_risk: z.number().int(),
  products_without_cost: z.number().int(),
  without_cost: z
    .array(z.object({ product_id: z.string(), title: z.string(), units: z.number().int() }))
    .default([]),
});
export type ProductsAtRisk = z.infer<typeof productsAtRiskSchema>;

/** «2 pedidos quedan fuera: les falta algún costo.» (null si no hay). */
export function excludedOrdersNote(d: Pick<DashboardProfit, "orders_excluded">): string | null {
  const n = d.orders_excluded;
  if (n <= 0) return null;
  return n === 1
    ? "1 pedido queda fuera: le falta algún costo."
    : `${n} pedidos quedan fuera: les falta algún costo.`;
}

/** De dónde sale la comisión restada: real, estimada o una mezcla. */
export function feeKindNote(
  d: Pick<
    DashboardProfit,
    "real_fees_enabled" | "payments_with_actual_fee" | "payments_with_estimated_fee"
  >,
): string {
  const real = d.real_fees_enabled ? d.payments_with_actual_fee : 0;
  const total = real + d.payments_with_estimated_fee;
  if (total === 0 || real === 0) return "Comisión de pago estimada.";
  if (real === total) return "Comisión de pago real.";
  return `Comisión real en ${real} de ${total} pagos; el resto, estimada.`;
}

/** Margen con un decimal desde puntos base («−20 %», «5 %»). */
export function marginBpsLabel(bps: number | null): string {
  if (bps === null) return "—";
  const value = Math.round(bps / 10) / 10;
  const abs = Math.abs(value).toLocaleString("es-MX", { maximumFractionDigits: 1 });
  return `${value < 0 ? "−" : ""}${abs} %`;
}

/** «Margen menor a 10 %» con el umbral que devuelve la base. */
export function lowMarginLabel(bps: number): string {
  return `Margen menor a ${marginBpsLabel(bps)}`;
}

/** «3 productos sin costo capturado» (null si no hay). */
export function withoutCostLabel(n: number): string | null {
  if (n <= 0) return null;
  return n === 1 ? "1 producto sin costo capturado" : `${n} productos sin costo capturado`;
}
