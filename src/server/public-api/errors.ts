import { isDbErrorLike } from "@/server/db/errors";

/**
 * Errores de la API pública: siempre el mismo formato y sin detalles internos.
 * La base levanta `unauthorized`, `forbidden`, `rate_limited` o `not_found`;
 * todo lo demás es `internal`.
 */
export type ApiErrorCode =
  "unauthorized" | "forbidden" | "not_found" | "rate_limited" | "bad_request" | "internal";

const STATUS: Record<ApiErrorCode, number> = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  rate_limited: 429,
  bad_request: 400,
  internal: 500,
};

const MESSAGES: Record<ApiErrorCode, string> = {
  unauthorized: "Llave de API ausente, inválida o revocada.",
  forbidden: "La llave no tiene el alcance para este recurso.",
  not_found: "No existe.",
  rate_limited: "Demasiadas solicitudes con esta llave. Espera un minuto.",
  bad_request: "Parámetros inválidos.",
  internal: "Ocurrió un error inesperado.",
};

export function apiErrorCode(error: unknown): ApiErrorCode {
  if (isDbErrorLike(error) && error.code === "P0001") {
    const m = error.message ?? "";
    if (m === "unauthorized" || m === "forbidden" || m === "rate_limited" || m === "not_found")
      return m;
  }
  return "internal";
}

export function apiError(code: ApiErrorCode, requestId: string): Response {
  return Response.json(
    { ok: false, error: { code, message: MESSAGES[code], request_id: requestId } },
    {
      status: STATUS[code],
      headers: {
        "cache-control": "no-store",
        ...(code === "unauthorized" ? { "www-authenticate": 'Bearer realm="pruva"' } : {}),
        ...(code === "rate_limited" ? { "retry-after": "60" } : {}),
      },
    },
  );
}
