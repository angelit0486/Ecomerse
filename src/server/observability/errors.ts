/**
 * Campos de error para logs (MM-012 B3): solo el nombre y el código. Nunca el
 * mensaje, la pila ni el objeto: pueden llevar llaves, correos, cuerpos de
 * solicitud o datos del cliente.
 */
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,40}$/;
const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;

export function errorFields(error: unknown): { error_name: string; error_code: string } {
  const e = error as { name?: unknown; code?: unknown; httpStatus?: unknown } | null;
  const name = e && typeof e.name === "string" && SAFE_NAME.test(e.name) ? e.name : "Error";
  const raw =
    e && (typeof e.code === "string" || typeof e.code === "number")
      ? String(e.code)
      : e && typeof e.httpStatus === "number"
        ? `http_${e.httpStatus}`
        : "unknown";
  return { error_name: name, error_code: SAFE_CODE.test(raw) ? raw : "unknown" };
}
