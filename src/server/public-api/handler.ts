import "server-only";

import { createHash } from "node:crypto";

import type { Sql } from "@/server/db/role-clients";
import { workerDb } from "@/server/db/role-clients";
import { serverEnv } from "@/server/env";
import { log } from "@/server/observability/logger";
import { withCorrelation } from "@/server/observability/correlation";
import { requestIdFrom } from "@/server/observability/request-id";

import { authenticateApiKey } from "./auth";
import { apiError, apiErrorCode, type ApiErrorCode } from "./errors";

/**
 * Ruta de la API pública v1 (MM-007, límites de MM-009):
 *   1. `system.api_auth_guard(ip)`: si esa IP ya acumuló 60 autenticaciones
 *      fallidas en el minuto, 429 sin buscar ninguna llave.
 *   2. Busca la llave y compara el hash en tiempo constante; si falla, suma un
 *      fallo a la IP (`system.api_auth_fail`) y responde 401.
 *   3. `system.api_key_take(llave, alcance)`: revocación, interruptor, alcance y
 *      cuota de 120/min en su propia sentencia (queda confirmada aunque la
 *      consulta de datos dé `not_found` o falle).
 *   4. La función `system.api_*` revalida la llave y saca de ella la tienda:
 *      ninguna ruta recibe `store_id`.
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

export type ApiScope = "orders:read" | "products:read" | "inventory:read";

export interface ApiRouteDeps {
  db?: Sql;
  /** Hash de la IP del cliente (pruebas); por defecto, el mismo que usa el pago. */
  ipHash?: string;
}

const firstHop = (value: string | null) => (value ?? "").split(",")[0]?.trim() ?? "";

/**
 * Hash de la IP como en el pago (`clientIpHash`): sha256 de
 * `ORDER_LINK_SECRET:ip`, nunca la IP en claro. Supone el proxy de Vercel
 * delante (docs/operacion/api-publica.md): prefiere `x-vercel-forwarded-for`,
 * que el cliente no puede fijar, y cae a `x-forwarded-for`/`x-real-ip`. Sin IP
 * resoluble, "unknown": todas esas solicitudes comparten un cubo.
 */
export function requestIpHash(headers: Headers, secret: string): string {
  const ip =
    firstHop(headers.get("x-vercel-forwarded-for")) ||
    firstHop(headers.get("x-forwarded-for")) ||
    headers.get("x-real-ip") ||
    "unknown";
  return createHash("sha256").update(`${secret}:${ip}`).digest("hex");
}

const TAKE_RESULTS = new Set<ApiErrorCode>(["unauthorized", "forbidden", "rate_limited"]);

export async function handleApiRequest(
  request: Request,
  scope: ApiScope,
  run: (db: Sql, keyId: string) => Promise<unknown>,
  deps: ApiRouteDeps = {},
): Promise<Response> {
  const requestId = requestIdFrom(request.headers);
  // MM-014 A.4: todas las líneas de esta solicitud llevan su request_id como
  // correlation_id. La respuesta y su encabezado no cambian.
  return withCorrelation(requestId, () => serveApiRequest(request, scope, run, deps, requestId));
}

async function serveApiRequest(
  request: Request,
  scope: ApiScope,
  run: (db: Sql, keyId: string) => Promise<unknown>,
  deps: ApiRouteDeps,
  requestId: string,
): Promise<Response> {
  try {
    const db = deps.db ?? workerDb();
    const ipHash = deps.ipHash ?? requestIpHash(request.headers, serverEnv().ORDER_LINK_SECRET);
    const [guard] = await db<{ ok: boolean }[]>`select system.api_auth_guard(${ipHash}) as ok`;
    if (!guard?.ok) return apiError("rate_limited", requestId);
    const auth = await authenticateApiKey(request.headers.get("authorization"), async (prefix) => {
      const rows = await db<{ key_id: string; key_hash: string }[]>`
        select key_id, key_hash from system.api_key_lookup(${prefix})`;
      return rows[0] ?? null;
    });
    if (!auth.ok) {
      await db`select system.api_auth_fail(${ipHash})`;
      return apiError("unauthorized", requestId);
    }
    const [take] = await db<{ r: string }[]>`
      select system.api_key_take(${auth.keyId}::uuid, ${scope}) as r`;
    if (take?.r !== "ok") {
      const code = take?.r as ApiErrorCode | undefined;
      return apiError(code && TAKE_RESULTS.has(code) ? code : "internal", requestId);
    }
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
const LIST_SCOPE = {
  api_orders: "orders:read",
  api_products: "products:read",
  api_inventory: "inventory:read",
} as const satisfies Record<string, ApiScope>;

export function listRoute(fn: keyof typeof LIST_SCOPE) {
  return (request: Request, deps?: ApiRouteDeps) =>
    handleApiRequest(
      request,
      LIST_SCOPE[fn],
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
