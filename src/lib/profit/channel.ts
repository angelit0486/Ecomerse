import { z } from "zod";

export { netBasisLabel } from "./report";

/**
 * Utilidad por canal de venta (interruptor `profit_by_channel`, MM-009). Los
 * números los calcula `public.profit_by_channel()` en centavos con la misma
 * cuenta que la utilidad neta; aquí solo se validan y se describen.
 *
 * `orders`, `revenue` y `units_without_cost` cuentan todos los pedidos del
 * canal; `profit`, `payment_fees`, `shipping_cost`, `shipping_charged_net` y
 * `net_profit` son los de la base de la utilidad neta (`net_orders`).
 */
const cents = z.number().int();
const count = z.number().int().default(0);

export const channelRowSchema = z.object({
  channel: z.string(),
  orders: count,
  revenue: cents.default(0),
  profit: cents.default(0),
  payment_fees: cents.default(0),
  shipping_cost: cents.default(0),
  shipping_charged_net: cents.default(0),
  net_profit: cents.default(0),
  net_orders: count,
  orders_excluded: count,
  units_without_cost: count,
});
export type ChannelRow = z.infer<typeof channelRowSchema>;

export const profitByChannelSchema = z.object({
  from: z.string(),
  to: z.string(),
  channels: z.array(channelRowSchema).default([]),
  // Sin renglón total (respuesta vieja o vacía): ceros, nunca undefined.
  total: z.preprocess((v) => v ?? { channel: "total" }, channelRowSchema),
});
export type ProfitByChannel = z.infer<typeof profitByChannelSchema>;

const CHANNEL_LABELS: Record<string, string> = {
  storefront: "Tienda en línea",
  admin: "Capturado en el panel",
  api: "Integración",
};

/** Etiqueta en español; un canal que aún no conocemos se muestra tal cual. */
export function channelLabel(channel: string): string {
  return CHANNEL_LABELS[channel] ?? channel;
}

/** Aviso de pedidos que no entran en la utilidad neta (null si no falta ninguno). */
export function excludedOrdersNote(total: ChannelRow): string | null {
  const n = total.orders_excluded;
  if (n <= 0) return null;
  return n === 1
    ? "Solo suma pedidos con todos sus costos capturados: 1 pedido queda fuera."
    : `Solo suma pedidos con todos sus costos capturados: ${n} pedidos quedan fuera.`;
}
