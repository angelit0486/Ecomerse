import { z } from "zod";

import type { Sql } from "@/server/db/role-clients";
import type { JobHandler } from "@/server/jobs/types";
import { errorFields } from "@/server/observability/errors";
import {
  recordHeartbeat,
  type HeartbeatTask,
  type RunCounters,
} from "@/server/observability/heartbeat";
import type { Logger } from "@/server/observability/logger";

/**
 * ADR-060: limpieza diaria de datos (`data.retention`, que encola
 * system.enqueue_maintenance). La base decide qué se borra y con qué plazo
 * (system.purge_retention): trabajos de la cola, filas crudas de importación,
 * correos de más de 12 meses y carritos abandonados sin pedido. Nunca pedidos,
 * pagos ni auditoría (regla 9). Aquí solo se repite por lotes mientras quede
 * trabajo, con tope de lotes y respetando el tiempo de la ejecución.
 */
export const MAX_RETENTION_BATCHES = 10;
/** MM-011: tamaño de lote de system.purge_webhook_deliveries y tope de lotes por corrida. */
export const WEBHOOK_PURGE_BATCH = 1_000;
export const MAX_WEBHOOK_PURGE_BATCHES = 20;
/** Margen antes del fin de la ejecución para no empezar un lote que no cabe. */
const DEADLINE_MARGIN_MS = 5_000;

const resultSchema = z.object({
  jobs: z.number(),
  import_jobs: z.number(),
  import_rows: z.number(),
  notifications: z.number(),
  carts: z.number(),
  more: z.boolean(),
});
export type RetentionResult = z.infer<typeof resultSchema>;

/** MM-012 A.3: lote de system.reconcile_plan_features y tope de lotes por corrida. */
export const PLAN_RECONCILE_BATCH = 500;
export const MAX_PLAN_RECONCILE_BATCHES = 20;
/** MM-013 A.1: lote de system.webhook_deliveries_resume y tope de lotes por corrida. */
export const WEBHOOK_RESUME_BATCH = 500;
export const MAX_WEBHOOK_RESUME_BATCHES = 20;

type TaskOutcome = { ok: true; count: number } | { ok: false; count: number; code: string };

/**
 * MM-012 A.3: las tres tareas del job diario son independientes. Cada una corre
 * en su propio try/catch aunque otra falle, deja su latido (system.ops_heartbeats)
 * y una línea de contadores con el mismo formato.
 */
export function createRetentionHandlers(deps: { db: Sql }): Array<[string, JobHandler]> {
  const task = async (
    log: Logger,
    name: HeartbeatTask | "webhooks.resume",
    fn: () => Promise<{ count: number; skipped?: number }>,
  ): Promise<TaskOutcome> => {
    const started = Date.now();
    let outcome: TaskOutcome;
    let skipped = 0;
    try {
      const r = await fn();
      skipped = r.skipped ?? 0;
      outcome = { ok: true, count: r.count };
    } catch (error) {
      outcome = { ok: false, count: 0, code: errorFields(error).error_code };
    }
    // El reencolado no tiene latido propio: la lista de tareas de
    // system.ops_heartbeats es fija (MM-012) y su salud ya la mide webhooks.overdue.
    if (name !== "webhooks.resume") {
      await recordHeartbeat(deps.db, name, {
        ok: outcome.ok,
        count: outcome.count,
        errorCode: outcome.ok ? null : outcome.code,
      });
    }
    const counters: RunCounters = {
      task: name,
      processed: outcome.count,
      failed: outcome.ok ? 0 : 1,
      skipped,
      duration_ms: Date.now() - started,
    };
    if (outcome.ok) log.info("maintenance.task.completed", counters);
    else log.warn("maintenance.task.failed", { ...counters, error_code: outcome.code });
    return outcome;
  };

  const run: JobHandler = async (_job, { log, deadline }) => {
    // MM-013 A.3 / MM-015 A.4: antes de cada lote se revisa el plazo, salvo el
    // primero de toda la corrida (así siempre se avanza algo). Una tarea que ya no
    // cabe no empieza: lo que quede lo toma la corrida siguiente. El margen
    // (DEADLINE_MARGIN_MS) cubre un lote: cada función trabaja por lotes acotados
    // (1,000 entregas, 500 tiendas o entregas, o un lote de purge_retention).
    let anyBatch = false;
    const outOfTime = () => {
      if (!anyBatch) {
        anyBatch = true;
        return false;
      }
      return Date.now() > deadline - DEADLINE_MARGIN_MS;
    };
    const total = { jobs: 0, import_jobs: 0, import_rows: 0, notifications: 0, carts: 0 };
    let batches = 0;
    let more = true;
    let retentionError: unknown = null;
    const retention = await task(log, "data.retention", async () => {
      try {
        while (more && batches < MAX_RETENTION_BATCHES) {
          if (outOfTime()) break;
          const [row] = await deps.db<{ r: unknown }[]>`select system.purge_retention() as r`;
          const result = resultSchema.parse(row?.r);
          for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += result[key];
          more = result.more;
          batches += 1;
        }
      } catch (error) {
        retentionError = error;
        throw error;
      }
      return { count: Object.values(total).reduce((a, b) => a + b, 0), skipped: more ? 1 : 0 };
    });

    // MM-009/MM-011: entregas de webhooks entregadas o muertas de más de 90 días. La
    // función borra lotes de hasta 1,000: se repite mientras salga un lote lleno, con
    // tope de lotes, y un fallo suyo no impide lo demás (solo se registra el código).
    let purged = 0;
    const hooks = await task(log, "webhooks.purge", async () => {
      for (let i = 0; i < MAX_WEBHOOK_PURGE_BATCHES; i += 1) {
        if (outOfTime()) return { count: purged, skipped: 1 };
        const [r] = await deps.db<{ n: number }[]>`select system.purge_webhook_deliveries() as n`;
        const n = r?.n ?? 0;
        purged += n;
        if (n < WEBHOOK_PURGE_BATCH) break;
      }
      return { count: purged };
    });
    if (!hooks.ok) log.warn("Purga de entregas de webhooks falló", { code: hooks.code });

    // MM-010/MM-012: apaga las funciones que la organización ya no tiene en su plan
    // (nunca enciende nada), por lotes hasta vaciarse, aunque lo anterior falle.
    let planOff = 0;
    const plans = await task(log, "plan_features.reconcile", async () => {
      for (let i = 0; i < MAX_PLAN_RECONCILE_BATCHES; i += 1) {
        if (outOfTime()) return { count: planOff, skipped: 1 };
        const [r] = await deps.db<{ n: number }[]>`
          select system.reconcile_plan_features(${PLAN_RECONCILE_BATCH}) as n`;
        const n = r?.n ?? 0;
        planOff += n;
        if (n < PLAN_RECONCILE_BATCH) break;
      }
      return { count: planOff };
    });
    if (!plans.ok) log.warn("Ajuste de funciones por plan falló", { code: plans.code });

    // MM-013 A.1: entregas de webhook detenidas (pendientes vencidas sin job, por
    // ejemplo tras pausar el destino o apagar `public_api` sin clave de cifrado)
    // vuelven a la cola, una vez cada una, por lotes hasta vaciarse.
    let resumed = 0;
    const resume = await task(log, "webhooks.resume", async () => {
      for (let i = 0; i < MAX_WEBHOOK_RESUME_BATCHES; i += 1) {
        if (outOfTime()) return { count: resumed, skipped: 1 };
        const [r] = await deps.db<{ n: number }[]>`
          select system.webhook_deliveries_resume(${WEBHOOK_RESUME_BATCH}) as n`;
        const n = r?.n ?? 0;
        resumed += n;
        if (n < WEBHOOK_RESUME_BATCH) break;
      }
      return { count: resumed };
    });
    if (!resume.ok) log.warn("Reencolado de entregas detenidas falló", { code: resume.code });

    // Lo que quede lo toma la corrida de mañana (o la siguiente ejecución del día).
    log.info("Retención de datos aplicada", {
      ...total,
      webhook_deliveries: hooks.ok ? purged : purged || null,
      plan_features_off: plans.ok ? planOff : planOff || null,
      webhook_deliveries_resumed: resume.ok ? resumed : resumed || null,
      batches,
      pending: more,
    });
    // La limpieza principal conserva su contrato: si falló, el job se reintenta
    // (las otras dos tareas ya corrieron y son idempotentes).
    if (!retention.ok) throw retentionError;
  };
  return [["data.retention", run]];
}
