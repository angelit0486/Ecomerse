import { workerDb } from "@/server/db/role-clients";
import { errorFields } from "@/server/observability/errors";
import { log } from "@/server/observability/logger";
import { requestIdFrom } from "@/server/observability/request-id";

const TIMEOUT_MS = 3_000;
/** Si el job listo más antiguo espera más de esto, la cola está atascada. */
const MAX_QUEUE_LAG_SECONDS = 300;

interface HealthCheck {
  db: boolean;
  oldest_ready_seconds: number;
  running_jobs: number;
  dead_jobs: number;
}

/** Cuánto se reutiliza el último resultado: el endpoint es público (auditoría 2026-11-17, hallazgo 4). */
export const READY_CACHE_MS = 5_000;

export type Status = "ok" | "degraded";
export type CheckStatus = "ok" | "degraded" | "fail";

/**
 * Lo único que sale en la respuesta pública: el estado global y el de cada
 * chequeo por nombre. Nunca conteos, ids, tiendas ni códigos de detalle
 * (MM-012 B4); el detalle va al log y a /platform/salud.
 */
export interface Readiness {
  status: Status;
  checks: { database: CheckStatus; queue: CheckStatus; ops: CheckStatus };
}

const RANK: Record<CheckStatus, number> = { ok: 0, degraded: 1, fail: 2 };

/**
 * Por instancia: el último resultado y la comprobación en curso. Llamadas
 * seguidas o simultáneas (monitores, o alguien martillando la URL) comparten
 * UNA comprobación a la base cada 5 s en lugar de una por llamada.
 */
let last: { value: Readiness; at: number } | null = null;
let pending: Promise<Readiness> | null = null;

function withTimeout<T>(query: Promise<T>): { run: Promise<T>; clear: () => void } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("health_check timeout")), TIMEOUT_MS);
  });
  return { run: Promise.race([query, timeout]), clear: () => clearTimeout(timer) };
}

async function checkCore(
  requestId: string,
): Promise<Pick<Readiness["checks"], "database" | "queue">> {
  const t = withTimeout(
    Promise.resolve(workerDb()<{ health: HealthCheck }[]>`select system.health_check() as health`),
  );
  try {
    const [row] = await t.run;
    const health = row?.health;
    const database: CheckStatus = health?.db ? "ok" : "fail";
    const queue: CheckStatus =
      health && health.oldest_ready_seconds <= MAX_QUEUE_LAG_SECONDS ? "ok" : "fail";
    log.info("Health readiness", { request_id: requestId, ...health });
    return { database, queue };
  } catch (error) {
    log.error("Health readiness falló", { request_id: requestId, ...errorFields(error) });
    return { database: "fail", queue: "fail" };
  } finally {
    t.clear();
  }
}

/** Chequeo `ops` (system.ops_health): el peor de sus estados. Si falla la consulta, degraded. */
async function checkOps(requestId: string): Promise<CheckStatus> {
  const t = withTimeout(
    Promise.resolve(
      workerDb()<{ check: string; status: CheckStatus; detail_code: string }[]>`
        select "check", status, detail_code from system.ops_health()`,
    ),
  );
  try {
    const rows = await t.run;
    let worst: CheckStatus = "ok";
    for (const r of rows) if (RANK[r.status] > RANK[worst]) worst = r.status;
    const failing = rows.filter((r) => r.status !== "ok");
    if (failing.length > 0) {
      log.warn("Health readiness: operación", {
        request_id: requestId,
        status: worst,
        checks: failing.map((r) => `${r.check}:${r.status}:${r.detail_code}`),
      });
    }
    return worst;
  } catch (error) {
    log.warn("Health readiness: operación sin datos", {
      request_id: requestId,
      ...errorFields(error),
    });
    return "degraded";
  } finally {
    t.clear();
  }
}

async function check(requestId: string): Promise<Readiness> {
  const [core, ops] = await Promise.all([checkCore(requestId), checkOps(requestId)]);
  // Igual que antes: base o cola mal → degraded (503). `ops` en fail también da
  // 503; `ops` en degraded no cambia el estado global (200), pero se ve en checks.
  const status: Status =
    core.database === "ok" && core.queue === "ok" && ops !== "fail" ? "ok" : "degraded";
  return { status, checks: { ...core, ops } };
}

/** Solo para pruebas: olvida el resultado guardado. */
export function resetReadinessCache(): void {
  last = null;
  pending = null;
}

/**
 * Readiness (GATE0 §35): base de datos alcanzable con el rol system_worker y cola
 * sin atascos, más el chequeo `ops` (MM-012); el detalle va al log.
 */
export async function readinessStatus(request: Request): Promise<Readiness> {
  if (last && Date.now() - last.at < READY_CACHE_MS) return last.value;
  pending ??= check(requestIdFrom(request.headers)).then((value) => {
    last = { value, at: Date.now() };
    pending = null;
    return value;
  });
  return pending;
}
