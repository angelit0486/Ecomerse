import { z } from "zod";

import { bpsLabel } from "./report";

/**
 * Margen de seguridad (MM-006). La base (`public.safety_margin_report`) decide
 * qué productos quedan bajo el margen mínimo; aquí solo se valida la respuesta
 * y se describe en español. Dinero en centavos y márgenes en puntos base.
 */
export const SAFETY_MARGIN_MAX_BPS = 9000;

const money = z.coerce.number().int();

export const safetyMarginItemSchema = z.object({
  id: z.string(),
  product_id: z.string(),
  variant_id: z.string(),
  product_title: z.string(),
  product_status: z.string(),
  sku: z.string().nullable(),
  reason: z.enum(["cost_up", "below_min_margin"]),
  action: z.enum(["paused", "warned"]),
  unit_cost: money,
  price: money,
  price_net: money,
  margin_bps: z.number().int(),
  min_margin_bps: z.number().int(),
  paused_at: z.string(),
});

export const safetyMarginReportSchema = z.object({
  configured: z.boolean(),
  min_margin_bps: z.number().int().nullable(),
  auto_pause: z.boolean(),
  items: z.array(safetyMarginItemSchema),
  variants_without_cost: z.number().int(),
});

export type SafetyMarginReport = z.infer<typeof safetyMarginReportSchema>;
export type SafetyMarginItem = z.infer<typeof safetyMarginItemSchema>;

export const SAFETY_REASON_LABELS: Record<SafetyMarginItem["reason"], string> = {
  cost_up: "Subió el costo",
  below_min_margin: "Margen bajo el mínimo",
};

export const SAFETY_ACTION_LABELS: Record<SafetyMarginItem["action"], string> = {
  paused: "Pausado",
  warned: "Solo aviso",
};

/** «15 %», «−20 %»: el margen puede ser negativo (vende con pérdida). */
export function signedBpsLabel(bps: number): string {
  return bps < 0 ? `−${bpsLabel(-bps)}` : bpsLabel(bps);
}

/** Aviso de variantes que no se revisan porque no tienen costo capturado. */
export function withoutCostNote(count: number): string | null {
  if (count <= 0) return null;
  return count === 1
    ? "1 variante a la venta no tiene costo capturado y no se revisa (no inventamos costos)."
    : `${count} variantes a la venta no tienen costo capturado y no se revisan (no inventamos costos).`;
}
