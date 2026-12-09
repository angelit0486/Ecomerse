import "server-only";

import type { Sql } from "@/server/db/role-clients";
import { workerDb } from "@/server/db/role-clients";
import { log } from "@/server/observability/logger";
import { requestIdFrom } from "@/server/observability/request-id";

import { authenticateApiKey } from "./auth";
import { apiError, apiErrorCode } from "./errors";

/**
 * Ruta de la API pública v1 (MM-007): autentica la llave, valida la consulta y
 * llama a la función `system.api_*`, que vuelve a exigir revocación, alcance,
 * interruptor y límite de uso con el id de la llave. La tienda sale de la
 * llave: ninguna ruta recibe `store_id`.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** `?cursor=<uuid>&limit=1..100`; null si algo no es válido. */
export function parsePage(url: URL): { cursor: string | null; limit: number } | null {
  const cursor = url.searchParams.get("cursor");
  const rawLimit = url.searchParams.get("limit");
  if (cursor !== null && !isUuid(cursor)) return null;
  let limit = 50;
  if (rawLimit !== null) {
    if (!/^\d{1,3}$/.test(rawLimit)) return null;
    limit = Number(rawLimit);
    if (limit < 1 || limit > 100) return null;
  }
  return { cursor, limit };
}

/** Parámetros inválidos: se responde 400 después de autenticar. */
export class ApiBadRequest extends Error {}

export interface ApiRouteDeps {
  db?: Sql;
}

export async function handleApiRequest(
  request: Request,
  run: (db: Sql, keyId: string) => Promise<unknown>,
  deps: ApiRouteDeps = {},
): Promise<Response> {
  const requestId = requestIdFrom(request.headers);
  try {
    const db = deps.db ?? workerDb();
    const auth = await authenticateApiKey(request.headers.get("authorization"), async (prefix) => {
      const rows = await db<{ key_id: string; key_hash: string }[]>`
        select key_id, key_hash from system.api_key_lookup(${prefix})`;
      return rows[0] ?? null;
    });
    if (!auth.ok) return apiError("unauthorized", requestId);
    const data = await run(db, auth.keyId);
    return Response.json(
      { ok: true, ...(data as Record<string, unknown>) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    const code = error instanceof ApiBadRequest ? "bad_request" : apiErrorCode(error);
    // Solo nombre y código: el mensaje de un error de conexión puede llevar datos internos.
    if (code === "internal")
      log.error("public_api.error", {
        request_id: requestId,
        name: error instanceof Error ? error.name : typeof error,
        code: (error as { code?: unknown } | null)?.code ?? null,
      });
    return apiError(code, requestId);
  }
}

/** Lista paginada de `system.<fn>(key, cursor, limit)`. */
export function listRoute(fn: "api_orders" | "api_products" | "api_inventory") {
  return (request: Request, deps?: ApiRouteDeps) =>
    handleApiRequest(
      request,
      async (db, keyId) => {
        const page = parsePage(new URL(request.url));
        if (!page) throw new ApiBadRequest();
        const [row] = await db<{ result: unknown }[]>`
          select system.${db(fn)}(${keyId}::uuid, ${page.cursor}::uuid, ${page.limit}) as result`;
        return row?.result;
      },
      deps,
    );
}
