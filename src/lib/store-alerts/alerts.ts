import { z } from "zod";

import { formatMoney } from "@/lib/money/format";
import { channelLabel } from "@/lib/profit/channel";

/**
 * Alertas accionables de Inicio (Orden 10, O10-02). La base cuenta
 * (`public.store_alerts`) con el mismo criterio que el filtro «Pendientes» de
 * la lista de productos; aquí se decide qué decirle a la dueña, qué tan urgente
 * es y a qué lista llevarla. Solo productos publicados (estado activo).
 */
/**
 * Rentabilidad de los últimos 30 días frente a los 30 anteriores (MM-014 B2).
 * La base solo la manda con Rentabilidad encendida y permiso de ver costos;
 * cuenta solo pedidos con todos sus costos capturados (la base de la neta).
 */
export const profitAlertSchema = z.object({
  from: z.string(),
  to: z.string(),
  net_profit: z.number().int(),
  orders: z.number().int().nonnegative(),
  previous_net_profit: z.number().int(),
  previous_orders: z.number().int().nonnegative(),
  negative: z.boolean(),
  drop: z
    .object({ pct: z.number().int().nonnegative(), worst_channel: z.string().nullable() })
    .nullable(),
});
export type ProfitAlertData = z.infer<typeof profitAlertSchema>;

export const storeAlertsSchema = z.object({
  out_of_stock: z.number().int().nonnegative().nullable(),
  low_stock: z.number().int().nonnegative().nullable(),
  without_photo: z.number().int().nonnegative(),
  without_category: z.number().int().nonnegative(),
  // Aditiva (MM-014): una respuesta anterior, sin la clave, sigue validando.
  profit: profitAlertSchema.nullable().default(null),
});
export type StoreAlertCounts = z.infer<typeof storeAlertsSchema>;

export type AlertLevel = "alta" | "media" | "baja";

export interface StoreAlert {
  key:
    | "agotados"
    | "sin_foto"
    | "pocas_existencias"
    | "sin_categoria"
    | "utilidad_negativa"
    | "utilidad_baja";
  level: AlertLevel;
  /** Productos afectados; las alertas de rentabilidad no cuentan productos. */
  count: number | null;
  title: string;
  description: string;
  action: string;
  /** Lista de productos filtrada, o Rentabilidad, relativa al panel de la tienda. */
  href: string;
  /** Texto del enlace cuando no es la lista de productos. */
  linkLabel?: string;
}

const LEVEL_ORDER: Record<AlertLevel, number> = { alta: 0, media: 1, baja: 2 };

export const LEVEL_LABEL: Record<AlertLevel, string> = {
  alta: "Urgente",
  media: "Importante",
  baja: "Cuando puedas",
};

const products = (n: number) =>
  n === 1 ? "1 producto publicado" : `${n.toLocaleString("es-MX")} productos publicados`;

/** «el panel», «la tienda en línea»…: el canal dentro de una frase. */
function channelPhrase(channel: string): string {
  const label = channelLabel(channel);
  return label === channel ? `el canal «${channel}»` : `«${label}»`;
}

/**
 * Alertas de rentabilidad (MM-014 B2). Los umbrales viven en la base
 * (`public.store_alerts`); aquí solo se redactan. Enlazan a Rentabilidad con
 * los mismos 30 días (`rango=30` termina hoy en la zona de la tienda).
 */
export function buildProfitAlerts(
  profit: ProfitAlertData | null,
  base: string,
  currency: string,
): StoreAlert[] {
  if (!profit) return [];
  const href = `${base}/rentabilidad?rango=30`;
  const linkLabel = "Ver rentabilidad de los últimos 30 días";
  const alerts: StoreAlert[] = [];
  // MM-016 A.2: la base solo marca «negative» con al menos 3 pedidos completos.
  if (profit.negative) {
    alerts.push({
      key: "utilidad_negativa",
      level: "alta",
      count: null,
      title: "Utilidad neta negativa",
      description: `En los últimos 30 días tu utilidad neta es de ${formatMoney(profit.net_profit, currency)}: estás perdiendo dinero en los ${profit.orders} pedidos con todos sus costos capturados.`,
      action: "Revisa costos, comisiones y envío de los pedidos con pérdida.",
      href,
      linkLabel,
    });
  }
  if (profit.drop) {
    const worst = profit.drop.worst_channel
      ? ` La mayor caída está en ${channelPhrase(profit.drop.worst_channel)}.`
      : "";
    alerts.push({
      key: "utilidad_baja",
      level: "media",
      count: null,
      title: "Utilidad neta a la baja",
      description: `Tu utilidad neta bajó ${profit.drop.pct} % frente al mes anterior (${formatMoney(profit.net_profit, currency)} contra ${formatMoney(profit.previous_net_profit, currency)}).${worst}`,
      action: "Compara precios, costos y canales con el periodo anterior.",
      href,
      linkLabel,
    });
  }
  return alerts;
}

/** Alertas con algo que atender (conteo > 0), de la más urgente a la menos. */
export function buildStoreAlerts(
  counts: Omit<StoreAlertCounts, "profit"> & { profit?: ProfitAlertData | null },
  base: string,
  currency = "MXN",
): StoreAlert[] {
  const list = (issue: StoreAlert["key"]) => `${base}/productos?estado=active&pendiente=${issue}`;
  const alerts: StoreAlert[] = [];
  if (counts.out_of_stock) {
    alerts.push({
      key: "agotados",
      level: "alta",
      count: counts.out_of_stock,
      title: "Presentaciones agotadas",
      description: `${products(counts.out_of_stock)} con al menos una talla, color o presentación sin existencias: tus clientes no la pueden comprar.`,
      action: "Surte o ajusta existencias, o permite vender sin existencias.",
      href: list("agotados"),
    });
  }
  if (counts.without_photo) {
    alerts.push({
      key: "sin_foto",
      level: "media",
      count: counts.without_photo,
      title: "Sin foto",
      description: `${products(counts.without_photo)} se ven en tu tienda sin imagen: se venden menos.`,
      action: "Sube sus fotos (puedes subirlas todas juntas en Importar → Imágenes).",
      href: list("sin_foto"),
    });
  }
  if (counts.low_stock) {
    alerts.push({
      key: "pocas_existencias",
      level: "media",
      count: counts.low_stock,
      title: "Pocas existencias",
      description: `${products(counts.low_stock)} en su mínimo de existencias o por debajo.`,
      action: "Pide a tu proveedor antes de que se agoten.",
      href: list("pocas_existencias"),
    });
  }
  if (counts.without_category) {
    alerts.push({
      key: "sin_categoria",
      level: "baja",
      count: counts.without_category,
      title: "Sin categoría",
      description: `${products(counts.without_category)} no aparecen al navegar tu tienda por categorías.`,
      action: "Asígnales categoría (en la lista puedes elegir varios y hacerlo en bloque).",
      href: list("sin_categoria"),
    });
  }
  alerts.push(...buildProfitAlerts(counts.profit ?? null, base, currency));
  return alerts.sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]);
}
