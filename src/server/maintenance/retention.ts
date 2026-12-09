import { z } from "zod";

import type { Sql } from "@/server/db/role-clients";
import type { JobHandler } from "@/server/jobs/types";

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

export function createRetentionHandlers(deps: { db: Sql }): Array<[string, JobHandler]> {
  const run: JobHandler = async (_job, { log, deadline }) => {
    const total = { jobs: 0, import_jobs: 0, import_rows: 0, notifications: 0, carts: 0 };
    let batches = 0;
    let more = true;
    while (more && batches < MAX_RETENTION_BATCHES) {
      if (batches > 0 && Date.now() > deadline - DEADLINE_MARGIN_MS) break;
      const [row] = await deps.db<{ r: unknown }[]>`select system.purge_retention() as r`;
      const result = resultSchema.parse(row?.r);
      for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += result[key];
      more = result.more;
      batches += 1;
    }
    // MM-009/MM-011: entregas de webhooks entregadas o muertas de más de 90 días. La
    // función borra lotes de hasta 1,000: se repite mientras salga un lote lleno, con
    // tope de lotes, y un fallo suyo no impide lo demás (solo se registra el código).
    let webhookDeliveries: number | null = 0;
    try {
      for (let i = 0; i < MAX_WEBHOOK_PURGE_BATCHES; i += 1) {
        const [r] = await deps.db<{ n: number }[]>`select system.purge_webhook_deliveries() as n`;
        const n = r?.n ?? 0;
        webhookDeliveries += n;
        if (n < WEBHOOK_PURGE_BATCH) break;
      }
    } catch (error) {
      log.warn("Purga de entregas de webhooks falló", {
        code: (error as { code?: string } | null)?.code ?? "unknown",
      });
      webhookDeliveries = webhookDeliveries || null;
    }
    // MM-010: apaga las funciones que la organización ya no tiene en su plan (nunca
    // enciende nada). Va aparte: si falla, la limpieza de arriba ya quedó hecha.
    let planFeaturesOff: number | null = null;
    try {
      const [r] = await deps.db<{ n: number }[]>`select system.reconcile_plan_features(500) as n`;
      planFeaturesOff = r?.n ?? 0;
    } catch (error) {
      log.warn("Ajuste de funciones por plan falló", {
        code: (error as { code?: string } | null)?.code ?? "unknown",
      });
    }
    // Lo que quede lo toma la corrida de mañana (o la siguiente ejecución del día).
    log.info("Retención de datos aplicada", {
      ...total,
      webhook_deliveries: webhookDeliveries,
      plan_features_off: planFeaturesOff,
      batches,
      pending: more,
    });
  };
  return [["data.retention", run]];
}
