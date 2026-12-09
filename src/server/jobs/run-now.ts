import { errorFields } from "@/server/observability/errors";
import { recordHeartbeat, runnerHeartbeat } from "@/server/observability/heartbeat";
import { evaluateOpsAlerts } from "@/server/observability/ops-alerts";
import "server-only";

import { after } from "next/server";

import { workerDb } from "@/server/db/role-clients";
import { log as rootLog, type Logger } from "@/server/observability/logger";

import { maintenanceThrottle } from "./maintenance-throttle";
import { jobRegistry } from "./registry";
import { runJobs, type RunJobsResult } from "./runner";
import { createPostgresJobStore } from "./store";

/**
 * Una pasada del runner (GATE0 §28.4) con los límites de /api/jobs/run
 * (maxDuration = 60). La usan el cron y el arranque inmediato tras una acción.
 */
export async function runQueuedJobs(log: Logger): Promise<RunJobsResult> {
  const workerId = `${process.env.VERCEL_REGION ?? "local"}:${crypto.randomUUID()}`;
  const started = Date.now();
  const result = await runJobs({
    store: createPostgresJobStore(workerDb()),
    registry: jobRegistry,
    workerId,
    log: log.child({ worker_id: workerId }),
    deadlineMs: 45_000,
    // Los handlers largos (importación) se ajustan a este límite.
    hardDeadlineMs: 55_000,
    // Un job por reclamo: el plazo se comprueba antes de cada uno y un medio
    // pesado (≤ 15 s con el timeout de sharp) no arrastra a otros (Gate F3).
    batchSize: 1,
  });
  // MM-012 B2/B4: latido del runner, línea de contadores y alertas (como mucho
  // cada 15 min, lo decide la base). Nada de esto cambia el resultado.
  const db = workerDb();
  log.info("jobs.run.completed", {
    task: "jobs.runner",
    processed: result.succeeded,
    failed: result.retried + result.dead,
    skipped: result.deferred,
    duration_ms: Date.now() - started,
  });
  await recordHeartbeat(db, "jobs.runner", runnerHeartbeat(result));
  await evaluateOpsAlerts(db, log);
  return result;
}

/**
 * Procesa la cola en cuanto termina la respuesta de una acción que acaba de
 * encolar trabajo (imagen subida, importación). Sin esto, en un plan con cron
 * diario la imagen o la importación esperan hasta la siguiente pasada. El
 * reclamo de jobs es atómico, así que varias pasadas a la vez no duplican nada.
 */
const maintenanceDue = maintenanceThrottle();

export function processQueueSoon(reason: string): void {
  after(async () => {
    const log = rootLog.child({ route: "jobs.run_now", reason });
    // Sin depender solo del cron (que puede ser diario o no estar activo):
    // vencer pedidos sin pagar y conciliar pagos también avanza con la actividad.
    if (maintenanceDue(Date.now())) {
      await workerDb()`select system.enqueue_maintenance()`.catch((error: unknown) =>
        log.warn("No se pudo encolar el mantenimiento", errorFields(error)),
      );
    }
    try {
      const result = await runQueuedJobs(log);
      log.info("Cola procesada tras la acción", { ...result });
    } catch (error) {
      // El cron sigue como respaldo: el trabajo queda en la cola.
      log.warn("No se pudo procesar la cola tras la acción", errorFields(error));
    }
  });
}

const RESUME_EVERY_MS = 10_000;
let lastResume = 0;

/**
 * Para pantallas que esperan trabajo en cola (importación «Importando», foto
 * «Procesando»): retoma la cola si lleva parada, como mucho una vez cada 10 s
 * por instancia. Así lo encolado antes de este cambio, o cuyo arranque
 * inmediato se perdió, termina sin depender del cron.
 */
export function resumeQueue(reason: string): void {
  const now = Date.now();
  if (now - lastResume < RESUME_EVERY_MS) return;
  lastResume = now;
  processQueueSoon(reason);
}
