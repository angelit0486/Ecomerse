import { z } from "zod";

/**
 * Estado de integraciones (MM-017 B2). Lógica pura sobre lo que devuelve
 * `public.integrations_status`: valida la respuesta y decide, por integración,
 * un nivel con título, detalle y enlace en español. Cada nivel lleva palabra y
 * símbolo (no solo color).
 */

/** Un aviso sin procesar más viejo que esto pide atención (1 hora). */
export const STALE_EVENT_SECONDS = 3600;
/** Cuentas de pagos que lee la base (las primeras por fecha de alta). */
export const MAX_PAYMENT_ACCOUNTS = 10;

export const LEVEL_SYMBOL = { ok: "✓", atencion: "!", error: "✕", apagada: "○" } as const;
export const LEVEL_WORD = {
  ok: "Funcionando",
  atencion: "Atención",
  error: "Con error",
  apagada: "Apagada",
} as const;

export type StatusLevel = keyof typeof LEVEL_SYMBOL;

export interface IntegrationStatus {
  level: StatusLevel;
  title: string;
  detail: string;
  href: string;
}

const ts = z.string().nullable();
const count = z.coerce.number().int().nonnegative();

export const paymentAccountStatusSchema = z.object({
  id: z.string(),
  provider: z.string(),
  mode: z.string(),
  status: z.string(),
  display_name: z.string(),
  last_event_at: ts.default(null),
  events_unprocessed: count.default(0),
  events_failed: count.default(0),
  oldest_unprocessed_seconds: z.coerce.number().nullable().default(null),
});
export type PaymentAccountStatus = z.infer<typeof paymentAccountStatusSchema>;

export const apiStatusSchema = z.object({
  keys_active: count,
  keys_revoked: count,
  keys_never_used: count,
  last_key_used_at: ts.default(null),
  endpoints_active: count,
  endpoints_inactive: count,
  deliveries_7d: z.object({
    delivered: count,
    pending: count,
    failed: count,
    dead: count,
  }),
  deliveries_overdue: count,
  last_delivered_at: ts.default(null),
});
export type ApiStatus = z.infer<typeof apiStatusSchema>;

export const integrationsStatusSchema = z.object({
  payments: z
    .object({ accounts: z.array(paymentAccountStatusSchema) })
    .nullable()
    .optional(),
  api: apiStatusSchema.nullable().optional(),
});
export type IntegrationsStatus = z.infer<typeof integrationsStatusSchema>;

const PROVIDER_LABEL: Record<string, string> = {
  mercadopago: "Mercado Pago",
  stripe: "Stripe",
  manual: "Pago manual",
  fake: "Pasarela de prueba",
};

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** Nombre visible de la cuenta: el suyo, o el del proveedor. */
export function paymentAccountName(a: Pick<PaymentAccountStatus, "display_name" | "provider">) {
  return a.display_name.trim() || PROVIDER_LABEL[a.provider] || a.provider;
}

/** Nivel de una cuenta de pagos. `when` da formato a una fecha ISO. */
export function paymentAccountLevel(
  a: PaymentAccountStatus,
  base: string,
  when: (iso: string) => string,
): IntegrationStatus {
  const href = `${base}/ajustes/pagos`;
  const name = paymentAccountName(a);
  if (a.status === "disabled") {
    return { level: "apagada", title: `${name}: Apagada`, detail: "La cuenta no cobra.", href };
  }
  if (a.status === "error") {
    return {
      level: "error",
      title: `${name}: Con error`,
      detail: "Revisa la conexión de la cuenta en Pagos.",
      href,
    };
  }
  if (a.status === "pending") {
    return {
      level: "atencion",
      title: `${name}: Pendiente de conectar`,
      detail: "Termina de conectar la cuenta para poder cobrar con ella.",
      href,
    };
  }
  // MM-018 A.2: una cuenta manual o de prueba activa no es una integración que
  // reciba avisos; las reglas de avisos solo aplican a proveedores reales.
  if (a.status === "active" && a.provider === "manual") {
    return {
      level: "ok",
      title: "Pago manual: Activo",
      detail: "Cobros que confirmas tú; no recibe avisos.",
      href,
    };
  }
  if (a.status === "active" && a.provider === "fake") {
    return {
      level: "apagada",
      title: "Pasarela de prueba",
      detail: "Solo para pruebas; no cobra.",
      href,
    };
  }
  if (a.events_failed > 0) {
    return {
      level: "atencion",
      title: `${name}: Atención`,
      detail: `${plural(a.events_failed, "aviso con error", "avisos con error")}.`,
      href,
    };
  }
  if ((a.oldest_unprocessed_seconds ?? 0) > STALE_EVENT_SECONDS) {
    return {
      level: "atencion",
      title: `${name}: Atención`,
      detail: "Hay avisos sin procesar desde hace más de 1 hora.",
      href,
    };
  }
  return {
    level: "ok",
    title: `${name}: Funcionando`,
    detail: a.last_event_at
      ? `Último aviso recibido: ${when(a.last_event_at)}.`
      : "Aún sin avisos.",
    href,
  };
}

/** Nivel de la API pública y sus webhooks. */
export function apiLevel(
  api: ApiStatus,
  base: string,
  when: (iso: string) => string,
): IntegrationStatus {
  const href = `${base}/ajustes/integraciones`;
  if (api.keys_active === 0) {
    return {
      level: "apagada",
      title: "API pública: Sin llaves",
      detail: "No hay llaves activas: ninguna herramienta externa puede leer la tienda.",
      href,
    };
  }
  const stuck = api.deliveries_7d.dead + api.deliveries_overdue;
  if (api.deliveries_7d.dead > 0 || api.deliveries_overdue > 0) {
    return {
      level: "atencion",
      title: "API pública: Atención",
      detail: `${plural(stuck, "entrega detenida o fallida", "entregas detenidas o fallidas")}.`,
      href,
    };
  }
  const key = api.last_key_used_at ? when(api.last_key_used_at) : "—";
  const delivery = api.last_delivered_at ? when(api.last_delivered_at) : "—";
  return {
    level: "ok",
    title: "API pública: Funcionando",
    detail: `Última llave usada: ${key}. Última entrega: ${delivery}.`,
    href,
  };
}

/** Todas las integraciones visibles, en el orden de la página. */
export function integrationLevels(
  status: IntegrationsStatus,
  base: string,
  when: (iso: string) => string,
): IntegrationStatus[] {
  const out: IntegrationStatus[] = [];
  for (const a of status.payments?.accounts ?? []) out.push(paymentAccountLevel(a, base, when));
  if (status.api) out.push(apiLevel(status.api, base, when));
  return out;
}

export const STATUS_EMPTY = "Aún no hay integraciones conectadas";
export const STATUS_ERROR = "No se pudo cargar el estado de las integraciones";
