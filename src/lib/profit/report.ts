import { z } from "zod";

/**
 * Reporte de rentabilidad (interruptor `profit_report`). Los números los calcula
 * `public.profit_report()` en centavos; aquí solo se validan y se describen.
 */
const cents = z.number().int();

export const profitReportSchema = z.object({
  from: z.string(),
  to: z.string(),
  orders: z.number().int(),
  cancelled_orders: z.number().int(),
  revenue: cents,
  revenue_without_cost: cents,
  cost: cents,
  other_refunds: cents,
  profit: cents,
  units_without_cost: z.number().int(),
  units_current_cost: z.number().int(),
  shipping_charged: cents,
  tax: cents,
  // Utilidad neta (MM-005). Con valores por defecto: un reporte de una base
  // anterior (sin estas claves) sigue validando y se ve como «sin capturar».
  payment_fee_configured: z.boolean().default(false),
  payment_fee_bps: z.number().int().default(0),
  payment_fee_fixed: cents.default(0),
  payment_fees: cents.default(0),
  shipping_charged_net: cents.default(0),
  shipping_cost: cents.default(0),
  orders_without_shipping_cost: z.number().int().default(0),
  net_profit: cents.default(0),
  net_profit_complete: z.boolean().default(false),
  // MM-007: totales del MISMO conjunto de pedidos que `net_profit` (los que
  // tienen todos sus costos). Un reporte anterior no los trae: null.
  orders_without_product_cost: z.number().int().default(0),
  net_profit_basis: z
    .object({
      orders: z.number().int(),
      profit: cents,
      payment_fees: cents,
      shipping_cost: cents,
      shipping_charged_net: cents,
    })
    .nullable()
    .default(null),
  // MM-008: comisión real del procesador (interruptor `real_payment_fees`).
  // `payment_fees` sigue siendo el total usado (real + estimada); un reporte
  // anterior no trae estas claves y se ve como «todo estimado».
  payment_fees_actual: cents.default(0),
  payments_with_actual_fee: z.number().int().default(0),
  payments_with_estimated_fee: z.number().int().default(0),
  products: z.array(
    z.object({
      product_id: z.string().nullable(),
      title: z.string(),
      units: z.number().int(),
      revenue: cents,
      cost: cents.nullable(),
      profit: cents.nullable(),
    }),
  ),
  order_rows: z.array(
    z.object({
      order_id: z.string(),
      number: z.string(),
      paid_at: z.string(),
      revenue: cents,
      cost: cents,
      other_refunds: cents,
      profit: cents.nullable(),
      payment_fee: cents.default(0),
      payment_fee_actual: cents.nullable().default(null),
      shipping_cost: cents.nullable().default(null),
      net_profit: cents.nullable().default(null),
    }),
  ),
});
export type ProfitReport = z.infer<typeof profitReportSchema>;
/** Lo que puede llegar de la base: un reporte anterior a MM-005 no trae las claves netas. */
export type ProfitReportInput = z.input<typeof profitReportSchema>;

export const PROFIT_RANGES: Record<string, { days: number; label: string }> = {
  "7": { days: 7, label: "7 días" },
  "30": { days: 30, label: "30 días" },
  "90": { days: 90, label: "90 días" },
};

/** Día ISO `n` días antes (fechas de calendario, sin zona horaria). */
export function minusDays(iso: string, n: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

/** Margen en porcentaje con un decimal («43.5 %»); sin venta no hay margen. */
export function marginLabel(profit: number | null, revenue: number): string {
  if (profit === null || revenue <= 0) return "—";
  // Décimas de punto con enteros: sin sorpresas de coma flotante.
  const tenths = Math.round((profit * 1000) / revenue);
  const sign = tenths < 0 ? "−" : "";
  const abs = Math.abs(tenths);
  return `${sign}${Math.trunc(abs / 10)}.${abs % 10} %`;
}

/** Venta que sí entra en la utilidad (la que tiene costo capturado). */
export function revenueWithCost(r: ProfitReport): number {
  return r.revenue - r.revenue_without_cost;
}

export interface ProfitCoverage {
  /**
   * none: hay venta sin costo y ninguna con costo (la utilidad no se puede calcular).
   * partial: la utilidad cubre solo parte de la venta. full: toda la venta tiene costo.
   */
  state: "none" | "partial" | "full";
  /** Venta con costo ÷ venta total, en entero 0–100 redondeado hacia abajo. */
  coveredPct: number;
}

/**
 * Qué parte de la venta entra en la utilidad. `profit_report()` solo resta el
 * costo de la venta que lo tiene (`revenue_without_cost` queda fuera), así que
 * sin costos la utilidad sale $0 o negativa por reembolsos: no es un resultado.
 * Se decide por venta, no por unidades: unidades sin costo y sin venta (regalos
 * al 100 %) no cambian la utilidad calculada y se siguen avisando en las notas.
 */
export function profitCoverage(r: ProfitReport): ProfitCoverage {
  if (r.revenue_without_cost <= 0) return { state: "full", coveredPct: 100 };
  const withCost = revenueWithCost(r);
  if (withCost <= 0) return { state: "none", coveredPct: 0 };
  // revenue > revenue_without_cost > 0: sin división entre cero; enteros, sin flotantes.
  return { state: "partial", coveredPct: Math.floor((withCost * 100) / r.revenue) };
}

/** «62 %»; si lo cubierto no llega al 1 %, no se dice «0 %». */
export function coveredPctLabel(pct: number): string {
  return pct < 1 ? "menos del 1 %" : `${pct} %`;
}

/**
 * Columna Costo de «Por pedido». La base deja `profit` en null cuando alguna
 * unidad conservada del pedido no tiene costo, y `cost` suma solo las que sí:
 * con 0 no hay costo capturado; con más de 0, es parcial. Límite: un pedido que
 * mezcla unidades sin costo con otras de costo capturado en $0 se ve «Sin costo».
 */
export function orderCostLabel(row: { cost: number; profit: number | null }): string | null {
  if (row.profit !== null) return null;
  return row.cost === 0 ? "Sin costo" : "Incompleto";
}

/** Aviso de unidades vendidas sin costo capturado (null si no hay). */
export function missingCostNote(r: ProfitReport): string | null {
  if (r.units_without_cost <= 0) return null;
  return r.units_without_cost === 1
    ? "1 unidad vendida no tiene costo capturado: su venta no entra en la utilidad. Captura el costo en el producto."
    : `${r.units_without_cost} unidades vendidas no tienen costo capturado: su venta no entra en la utilidad. Captura el costo en cada producto.`;
}

/**
 * Avisos sobre qué tan completo es el número, del más importante al menos.
 * Con `includeMissingCost: false` se omite el de unidades sin costo (la página
 * lo muestra destacado arriba de las tarjetas).
 */
export function profitNotes(
  r: ProfitReport,
  { includeMissingCost = true }: { includeMissingCost?: boolean } = {},
): string[] {
  const notes: string[] = [];
  const missing = missingCostNote(r);
  if (includeMissingCost && missing) notes.push(missing);
  if (r.units_current_cost > 0) {
    notes.push(
      r.units_current_cost === 1
        ? "1 unidad se vendió antes de que guardáramos el costo de cada venta: usa el costo de hoy."
        : `${r.units_current_cost} unidades se vendieron antes de que guardáramos el costo de cada venta: usan el costo de hoy.`,
    );
  }
  if (r.cancelled_orders > 0) {
    notes.push(
      r.cancelled_orders === 1
        ? "1 pedido cancelado no se cuenta."
        : `${r.cancelled_orders} pedidos cancelados no se cuentan.`,
    );
  }
  return notes;
}

/**
 * Origen de la comisión (MM-008, solo con `real_payment_fees`): cuántos pagos
 * traen la comisión que cobró el procesador y cuántos usan la estimada. Sin
 * pagos en el periodo no hay nada que decir (null).
 */
export function feeSourceNote(r: ProfitReport): string | null {
  const real = r.payments_with_actual_fee;
  const total = real + r.payments_with_estimated_fee;
  if (total <= 0) return null;
  if (real === total) {
    return total === 1
      ? "El pago tiene la comisión real del procesador."
      : `Los ${total} pagos tienen la comisión real del procesador.`;
  }
  return `${real} de ${total} pagos con comisión real; el resto, estimada.`;
}

/** Aviso de pedidos sin costo de envío capturado (null si no falta ninguno). */
export function missingShippingNote(r: ProfitReport): string | null {
  const n = r.orders_without_shipping_cost;
  if (n <= 0) return null;
  return n === 1
    ? "Falta 1 pedido sin costo de envío: no entra en la utilidad neta. Captúralo en el detalle del pedido."
    : `Faltan ${n} pedidos sin costo de envío: no entran en la utilidad neta. Captúralos en el detalle de cada pedido.`;
}

/**
 * Lo que muestran las tarjetas de la utilidad neta: los totales del mismo
 * conjunto de pedidos que la neta (MM-007), para que
 * utilidad − comisiones − envío + envío cobrado = utilidad neta. `partial`
 * dice si ese conjunto deja fuera pedidos del periodo.
 */
export function netProfitView(r: ProfitReport): {
  orders: number;
  profit: number;
  paymentFees: number;
  shippingCost: number;
  shippingChargedNet: number;
  partial: boolean;
} {
  const b = r.net_profit_basis;
  if (!b) {
    // Base anterior a MM-007: solo están los totales de todo el periodo.
    return {
      orders: r.orders,
      profit: r.profit,
      paymentFees: r.payment_fees,
      shippingCost: r.shipping_cost,
      shippingChargedNet: r.shipping_charged_net,
      partial: false,
    };
  }
  return {
    orders: b.orders,
    profit: b.profit,
    paymentFees: b.payment_fees,
    shippingCost: b.shipping_cost,
    shippingChargedNet: b.shipping_charged_net,
    partial: b.orders < r.orders,
  };
}

/** «de los 2 pedidos incluidos en la utilidad neta» (texto de las tarjetas). */
export function netBasisLabel(orders: number): string {
  return orders === 1
    ? "Del 1 pedido incluido en la utilidad neta."
    : `De los ${orders} pedidos incluidos en la utilidad neta.`;
}

/** Aviso de pedidos con unidades sin costo de producto (no entran en la neta). */
export function missingProductCostNote(r: ProfitReport): string | null {
  const n = r.orders_without_product_cost;
  if (n <= 0) return null;
  return n === 1
    ? "1 pedido tiene productos sin costo capturado: no entra en la utilidad neta."
    : `${n} pedidos tienen productos sin costo capturado: no entran en la utilidad neta.`;
}

/** Respuesta de `public.profit_order_shipping_cost()`: null = sin capturar (nunca 0 inventado). */
export const shippingCostSchema = z.object({
  order_id: z.string(),
  shipping_cost: cents.nullable(),
  requires_shipping: z.boolean(),
});

/** Límites de captura; los mismos que valida `public.profit_set_*` (MM-005). */
export const PAYMENT_FEE_FIXED_MAX = 1_000_000;
export const SHIPPING_COST_MAX = 100_000_000;

/** Puntos base → texto para el input («3.6», «0.25», «3»), sin flotantes. */
export function bpsToInput(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const frac = String(bps % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

/** «3.6 %». */
export function bpsLabel(bps: number): string {
  return `${bpsToInput(bps)} %`;
}

/**
 * Porcentaje escrito por la persona («3.6», «3,6», «0.25») → puntos base
 * (360, 360, 25). null si no es un número válido entre 0 y `maxBps` (30 % por
 * defecto) con hasta dos decimales. Se analiza como texto: sin flotantes.
 */
export function parsePercentToBps(input: string, maxBps = 3000): number | null {
  const m = /^\s*(\d{1,2})(?:[.,](\d{1,2}))?\s*%?\s*$/.exec(input);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
  return bps <= maxBps ? bps : null;
}
