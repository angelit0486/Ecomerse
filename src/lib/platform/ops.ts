import { z } from "zod";

/**
 * Resumen operativo de la plataforma (MM-012 B4, `public.platform_ops_snapshot`).
 * Solo agregados: nunca ids de tienda, pedido ni cliente.
 */
const count = z.coerce.number().int().nonnegative().catch(0);
const seconds = z.coerce.number().int().nonnegative().nullable().catch(null);

export const opsCheckSchema = z.object({
  check: z.string(),
  status: z.enum(["ok", "degraded", "fail"]),
  detail_code: z.string(),
});
export type OpsCheck = z.infer<typeof opsCheckSchema>;

export const opsHeartbeatSchema = z.object({
  task: z.string(),
  runs: count,
  failures: count,
  last_count: count.nullable().catch(null),
  last_error_code: z.string().nullable().catch(null),
  last_run_seconds: seconds,
  last_ok_seconds: seconds,
});
export type OpsHeartbeat = z.infer<typeof opsHeartbeatSchema>;

export const opsSnapshotSchema = z.object({
  generated_at: z.string(),
  checks: z.array(opsCheckSchema).catch([]),
  jobs: z.object({
    by_status: z.object({ pending: count, failed: count, running: count, dead_24h: count }),
    by_type: z.record(z.string(), count).catch({}),
    oldest_overdue_seconds: seconds,
  }),
  webhook_deliveries: z.object({
    pending: count,
    failed: count,
    dead: count,
    oldest_overdue_seconds: seconds,
  }),
  payment_events: z.object({
    unprocessed: count,
    processing_failed: count,
    oldest_unprocessed_seconds: seconds,
  }),
  payments: z.object({
    pending_over_30m: count,
    payments_without_real_fee: count,
    // MM-014 A.6: sin filtrar por el interruptor (respuesta vieja: 0).
    succeeded_payments_30d_without_real_fee: count,
  }),
  heartbeats: z.array(opsHeartbeatSchema).catch([]),
});
export type OpsSnapshot = z.infer<typeof opsSnapshotSchema>;

/** Nombre de cada chequeo en español (los nombres internos no se muestran solos). */
export const OPS_CHECK_LABELS: Record<string, string> = {
  "jobs.overdue": "Cola de trabajos al día",
  "jobs.dead": "Trabajos fallidos en 24 h",
  "jobs.runner": "Ejecutor de trabajos",
  "webhooks.overdue": "Entregas de webhooks",
  "payments.events": "Avisos de pago",
  "payments.pending": "Pagos pendientes",
  "heartbeat.data.retention": "Limpieza diaria de datos",
  "heartbeat.plan_features.reconcile": "Ajuste diario de funciones por plan",
  "heartbeat.webhooks.purge": "Purga diaria de entregas",
};

/** Qué significa cada código y qué hacer (sin pasos destructivos). */
export const OPS_DETAIL_TEXT: Record<string, string> = {
  ok: "En orden.",
  jobs_overdue_15m: "Hay trabajos que debieron correr hace más de 15 minutos. Revisa Trabajos.",
  jobs_overdue_60m:
    "Hay trabajos atrasados más de una hora: la cola está detenida. Revisa el ejecutor.",
  jobs_dead_24h:
    "Algún trabajo falló sin remedio en las últimas 24 h. Revísalo y reintenta en Trabajos.",
  runner_stale_10m: "El ejecutor no ha corrido en 10 minutos y hay trabajos esperando.",
  deliveries_overdue_30m: "Hay entregas de webhooks atrasadas más de 30 minutos.",
  events_processing_failed: "Algún aviso de pago falló al procesarse. El proveedor lo reintentará.",
  events_unprocessed_1h: "Hay avisos de pago sin procesar desde hace más de una hora.",
  payments_pending_2h:
    "Hay pagos con referencia del proveedor pendientes desde hace más de 2 horas.",
  heartbeat_pending: "Todavía no le toca su primera corrida (menos de 36 h desde la instalación).",
  heartbeat_missing: "Esta tarea aún no ha dejado ningún latido.",
  heartbeat_missing_72h:
    "Esta tarea no ha dejado ningún latido en más de 72 horas desde la instalación.",
  heartbeat_stale_36h: "La tarea diaria no ha terminado bien en 36 horas.",
  heartbeat_stale_72h: "La tarea diaria no ha terminado bien en 72 horas.",
};

export const OPS_TASK_LABELS: Record<string, string> = {
  "data.retention": "Limpieza diaria de datos",
  "plan_features.reconcile": "Ajuste de funciones por plan",
  "webhooks.purge": "Purga de entregas de webhooks",
  "payments.reconcile": "Conciliación de pagos",
  "webhooks.deliver": "Entrega de webhooks",
  "jobs.runner": "Ejecutor de trabajos",
};

/**
 * Rótulos de los códigos que deja un latido (MM-016 A.3). `jobs_retried` llega
 * con un latido sano: es un aviso, no un error. Un código desconocido se muestra
 * tal cual.
 */
export const HEARTBEAT_CODE_LABELS: Record<string, string> = {
  jobs_retried: "hubo reintentos (normal)",
  jobs_dead: "dejó trabajos muertos",
};
const INFORMATIONAL_HEARTBEAT_CODES = new Set(["jobs_retried"]);

/**
 * Nota del código de un latido: «Aviso: …» si el código es informativo y la
 * última corrida terminó bien; «código: …» en cualquier otro caso.
 */
export function heartbeatCodeNote(
  h: Pick<OpsHeartbeat, "last_error_code" | "last_run_seconds" | "last_ok_seconds">,
): string | null {
  const code = h.last_error_code;
  if (!code) return null;
  const text = HEARTBEAT_CODE_LABELS[code] ?? code;
  // «Reciente»: el último éxito es la última corrida (mismo instante, con margen).
  const lastRunOk =
    h.last_ok_seconds !== null &&
    h.last_run_seconds !== null &&
    h.last_ok_seconds <= h.last_run_seconds + 60;
  return INFORMATIONAL_HEARTBEAT_CODES.has(code) && lastRunOk
    ? `Aviso: ${text}`
    : `código: ${text}`;
}

export function opsCheckLabel(check: string): string {
  return OPS_CHECK_LABELS[check] ?? check;
}

export function opsDetailText(code: string): string {
  return OPS_DETAIL_TEXT[code] ?? `Código ${code}.`;
}

/** «hace 5 min», «hace 3 h», «hace 2 días»; null → «nunca». */
export function agoText(secondsAgo: number | null): string {
  if (secondsAgo === null) return "nunca";
  if (secondsAgo < 60) return "hace menos de un minuto";
  if (secondsAgo < 3_600) return `hace ${Math.floor(secondsAgo / 60)} min`;
  if (secondsAgo < 172_800) return `hace ${Math.floor(secondsAgo / 3_600)} h`;
  return `hace ${Math.floor(secondsAgo / 86_400)} días`;
}
