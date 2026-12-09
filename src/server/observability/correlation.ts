import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Identificador de correlación (MM-012 B3): une las líneas de log de un mismo
 * camino (aviso de pago → job → entrega de webhook) sin guardar datos del
 * cliente. Reglas de qué id se usa: docs/operacion/observabilidad.md.
 *
 * El logger lo agrega solo a cada línea mientras haya contexto. Fuera de un
 * `withCorrelation` no hay contexto y las líneas salen sin él.
 */
export interface CorrelationContext {
  correlation_id: string;
  /** Evento de origen cuando un job nace de otro (p. ej. el pago que lo encoló). */
  origin_event_id?: string;
}

const storage = new AsyncLocalStorage<CorrelationContext>();

/** Solo ids opacos: uuid, ids de proveedor (`evt_…`, numéricos) o request_id. */
const SAFE_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

export function safeCorrelationId(value: unknown): string | null {
  return typeof value === "string" && SAFE_ID.test(value) ? value : null;
}

export function withCorrelation<T>(
  id: string | null | undefined,
  fn: () => T,
  extra: { origin_event_id?: string | null } = {},
): T {
  const correlationId = safeCorrelationId(id);
  if (!correlationId) return fn();
  // MM-014 A.4: sin origen explícito, un contexto anidado hereda el de afuera
  // (la entrega de un webhook conserva el job que la reclamó).
  const parent = storage.getStore();
  const inherited =
    parent && parent.correlation_id !== correlationId
      ? parent.correlation_id
      : parent?.origin_event_id;
  const origin = safeCorrelationId(extra.origin_event_id) ?? safeCorrelationId(inherited);
  return storage.run(
    { correlation_id: correlationId, ...(origin ? { origin_event_id: origin } : {}) },
    fn,
  );
}

export function currentCorrelation(): CorrelationContext | undefined {
  return storage.getStore();
}
