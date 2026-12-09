import type { Sql } from "@/server/db/role-clients";

/**
 * Latido de una tarea periódica (MM-012 B2) en `system.ops_heartbeats`, que lee
 * `system.ops_health`. Nunca lanza: si la base falla, la operación sigue igual
 * (la observabilidad no cambia el resultado de un pago, una entrega ni un job).
 */
export const HEARTBEAT_TASKS = [
  "data.retention",
  "plan_features.reconcile",
  "webhooks.purge",
  "payments.reconcile",
  "webhooks.deliver",
  "jobs.runner",
] as const;
export type HeartbeatTask = (typeof HEARTBEAT_TASKS)[number];

export interface HeartbeatResult {
  ok: boolean;
  count?: number | null;
  errorCode?: string | null;
}

export async function recordHeartbeat(
  db: Sql,
  task: HeartbeatTask,
  result: HeartbeatResult,
): Promise<void> {
  try {
    const count =
      typeof result.count === "number" && Number.isFinite(result.count)
        ? Math.max(0, Math.min(2_147_483_647, Math.trunc(result.count)))
        : null;
    await db`select system.ops_heartbeat(${task}, ${result.ok}, ${result.errorCode ?? null}, ${count})`;
  } catch {
    // Sin latido no pasa nada: ops_health lo marcará viejo si sigue fallando.
  }
}

/**
 * Latido del ejecutor de jobs (MM-014 A.3): una corrida que dejó jobs muertos
 * no fue «ok» (`jobs_dead`); una que solo reintentó sí lo fue, pero lo dice
 * (`jobs_retried`) para no confundirla con una corrida limpia.
 */
export function runnerHeartbeat(result: {
  claimed: number;
  retried: number;
  dead: number;
}): HeartbeatResult {
  if (result.dead > 0) return { ok: false, errorCode: "jobs_dead", count: result.claimed };
  if (result.retried > 0) return { ok: true, errorCode: "jobs_retried", count: result.claimed };
  return { ok: true, count: result.claimed };
}

/** Una línea al final de cada corrida, igual en todas las tareas (MM-012 B2). */
export type RunCounters = {
  task: string;
  processed: number;
  failed: number;
  skipped: number;
  duration_ms: number;
};
