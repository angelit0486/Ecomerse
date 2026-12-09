import type { Sql } from "@/server/db/role-clients";

import { errorFields } from "./errors";
import type { Logger } from "./logger";

/**
 * Alertas sin proveedor (MM-012 B4). `system.ops_alerts_evaluate` corre como
 * mucho cada 15 minutos (lo decide la base), registra `ops.check_failed` o
 * `ops.check_recovered` en los eventos de seguridad, deduplicado por chequeo y
 * hora, y devuelve lo que registró. Aquí se repite en el log con un nombre fijo
 * para que el propietario conecte su drenaje de logs. Nunca lanza.
 */
export async function evaluateOpsAlerts(db: Sql, log: Logger): Promise<number> {
  try {
    const rows = await db<
      { check_name: string; event: string; severity: string; detail_code: string }[]
    >`select check_name, event, severity, detail_code from system.ops_alerts_evaluate(false)`;
    for (const r of rows) {
      const fields = { check: r.check_name, severity: r.severity, error_code: r.detail_code };
      if (r.event === "ops.check_failed") log.error("ops.check_failed", fields);
      else log.info("ops.check_recovered", fields);
    }
    return rows.length;
  } catch (error) {
    log.warn("ops.alerts_failed", errorFields(error));
    return 0;
  }
}
