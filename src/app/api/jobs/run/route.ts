import { errorFields } from "@/server/observability/errors";
import { workerDb } from "@/server/db/role-clients";
import { serverEnv } from "@/server/env";
import { AppError, errorResponse } from "@/server/errors";
import { authorizeJobRunner } from "@/server/jobs/authorize";
import { runQueuedJobs } from "@/server/jobs/run-now";
import { log } from "@/server/observability/logger";
import { requestIdFrom } from "@/server/observability/request-id";
import { readBodyLimited } from "@/server/security/body";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** El disparo firmado trae un cuerpo mínimo; más que esto no es del runner (se corta antes de autenticar). */
const MAX_BODY_BYTES = 8_192;

/**
 * Runner de la cola de jobs (GATE0 §28.4). Invocado por Vercel Cron según vercel.json (hoy, una vez al día)
 * (GET + Bearer) o por pg_cron + pg_net (POST firmado con HMAC).
 */
async function handle(request: Request): Promise<Response> {
  const requestId = requestIdFrom(request.headers);
  const reqLog = log.child({ request_id: requestId, route: "jobs.run" });

  try {
    const env = serverEnv();
    const rawBody = request.method === "POST" ? await readBodyLimited(request, MAX_BODY_BYTES) : "";
    if (rawBody === null) {
      return Response.json({ ok: false, error: "payload_too_large" }, { status: 413 });
    }
    const auth = authorizeJobRunner({
      authorization: request.headers.get("authorization"),
      timestamp: request.headers.get("x-jobs-timestamp"),
      signature: request.headers.get("x-jobs-signature"),
      rawBody,
      cronSecret: env.CRON_SECRET,
      hmacSecret: env.JOBS_HMAC_SECRET,
      nowSeconds: Math.floor(Date.now() / 1000),
    });

    if (!auth.ok) {
      reqLog.warn("Invocación no autorizada del runner de jobs");
      return errorResponse(new AppError("unauthenticated"), requestId);
    }

    const db = workerDb();
    // Mantenimiento periódico (purga diaria de medios): idempotente por día.
    await db`select system.enqueue_maintenance()`;
    const result = await runQueuedJobs(reqLog);

    reqLog.info("Runner de jobs completado", { method: auth.method, ...result });
    return Response.json({ ok: true, data: result }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    reqLog.error("Fallo del runner de jobs", errorFields(error));
    return errorResponse(error, requestId);
  }
}

export const GET = handle;
export const POST = handle;
