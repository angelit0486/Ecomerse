import { z } from "zod";

import { centsDecimal, type CsvValue, toCsv } from "@/lib/csv";

import { channelLabel, channelRowSchema } from "./channel";

/**
 * Descarga del reporte de utilidad en CSV (MM-013 B2). Los números los calcula
 * `public.profit_export_rows()` sobre `app.profit_order_rows()`, la misma cuenta
 * que la pantalla; aquí solo se validan y se escriben. Sin datos del cliente.
 */
export const PROFIT_EXPORT_VIEWS = ["pedidos", "canales"] as const;
export type ProfitExportView = (typeof PROFIT_EXPORT_VIEWS)[number];

export function isProfitExportView(value: unknown): value is ProfitExportView {
  return (PROFIT_EXPORT_VIEWS as readonly unknown[]).includes(value);
}

const cents = z.number().int();

export const profitOrderExportRowSchema = z.object({
  number: z.string(),
  paid_at: z.string(),
  channel: z.string(),
  revenue: cents,
  cost: cents,
  other_refunds: cents,
  payment_fee: cents,
  payment_fee_is_actual: z.boolean(),
  shipping_charged_net: cents,
  shipping_cost: cents.nullable(),
  // null: el pedido tiene unidades sin costo (o sin costo de envío, para la neta).
  profit: cents.nullable(),
  net_profit: cents.nullable(),
  complete: z.boolean(),
});
export type ProfitOrderExportRow = z.infer<typeof profitOrderExportRowSchema>;

export const profitExportSchema = z.discriminatedUnion("view", [
  z.object({
    view: z.literal("pedidos"),
    from: z.string(),
    to: z.string(),
    rows: z.array(profitOrderExportRowSchema),
  }),
  z.object({
    view: z.literal("canales"),
    from: z.string(),
    to: z.string(),
    rows: z.array(channelRowSchema),
  }),
]);
export type ProfitExport = z.infer<typeof profitExportSchema>;

const money = (value: number | null): CsvValue => (value === null ? "" : centsDecimal(value));

export const ORDER_HEADERS = [
  "Pedido",
  "Fecha",
  "Canal",
  "Ingresos",
  "Costo de producto",
  "Reembolsos",
  "Comisión de pago",
  "Comisión real",
  "Envío cobrado sin impuesto",
  "Costo de envío",
  "Utilidad",
  "Utilidad neta",
  "Costos completos",
] as const;

export const CHANNEL_HEADERS = [
  "Canal",
  "Pedidos",
  "Ingresos",
  "Utilidad (pedidos completos)",
  "Comisiones",
  "Costo de envío",
  "Envío cobrado sin impuesto",
  "Utilidad neta",
  "Pedidos en la utilidad neta",
  "Pedidos fuera",
] as const;

/** CSV del reporte (BOM UTF-8, CRLF y protección contra fórmulas, `src/lib/csv.ts`). */
export function profitCsv(data: ProfitExport): string {
  if (data.view === "canales") {
    return toCsv(
      CHANNEL_HEADERS,
      data.rows.map((r) => [
        r.channel === "total" ? "Total" : channelLabel(r.channel),
        r.orders,
        money(r.revenue),
        money(r.profit),
        money(r.payment_fees),
        money(r.shipping_cost),
        money(r.shipping_charged_net),
        money(r.net_profit),
        r.net_orders,
        r.orders_excluded,
      ]),
    );
  }
  return toCsv(
    ORDER_HEADERS,
    data.rows.map((r) => [
      r.number,
      r.paid_at,
      channelLabel(r.channel),
      money(r.revenue),
      money(r.cost),
      money(r.other_refunds),
      money(r.payment_fee),
      r.payment_fee_is_actual,
      money(r.shipping_charged_net),
      money(r.shipping_cost),
      money(r.profit),
      money(r.net_profit),
      r.complete,
    ]),
  );
}

/** Nombre del archivo: tienda, vista y rango (solo caracteres seguros). */
export function profitCsvFilename(
  handle: string,
  data: Pick<ProfitExport, "view" | "from" | "to">,
) {
  const safe = handle.replace(/[^a-z0-9-]/gi, "");
  const view = data.view === "canales" ? "utilidad-por-canal" : "utilidad-por-pedido";
  return `${safe}-${view}-${data.from}-a-${data.to}.csv`;
}

/** Enlace de descarga para el rango que se ve en pantalla. */
export function profitCsvHref(base: string, view: ProfitExportView, from: string, to: string) {
  const q = new URLSearchParams({ desde: from.slice(0, 10), hasta: to.slice(0, 10), vista: view });
  return `${base}/rentabilidad/exportar?${q.toString()}`;
}

/** Texto del aviso cuando la descarga no se pudo generar (`?csv=` en la página). */
export function profitCsvErrorMessage(code: string | undefined): string | null {
  if (code === "muchas") {
    return "El periodo tiene más de 20,000 pedidos. Elige un periodo más corto para descargarlo.";
  }
  if (code === "rango") {
    return "El periodo de la descarga no es válido: elige hasta 366 días.";
  }
  if (code === "error") return "No se pudo generar el archivo. Intenta de nuevo.";
  return null;
}
