import "server-only";

import { revalidateTag, unstable_cache } from "next/cache";
import { after } from "next/server";
import { cache } from "react";

import { log } from "@/server/observability/logger";

/**
 * Caché de las lecturas públicas por tags (GATE0 §21.4, D-F5-04). Las páginas
 * del storefront siguen siendo dinámicas (nonce de CSP por request); lo que se
 * cachea son los datos, con el storeId en la clave y en el tag: una tienda nunca
 * recibe datos de otra. Las mutaciones del panel invalidan `store:{id}`; el TTL
 * es la red de seguridad (p. ej. disponibilidad tras una venta).
 */
export const STOREFRONT_TTL_SECONDS = 60;

export function storeTag(storeId: string): string {
  return `store:${storeId}`;
}

/**
 * Errores de *conexión* (no de la consulta): la lectura nunca llegó a correr.
 * En producción, a ratos una conexión nueva al pooler (Supavisor) no responde a
 * tiempo aunque la base esté sana (registros de Vercel, 2026-11-22 a 26); una
 * segunda conexión casi siempre entra. Un error de la consulta (p. ej.
 * `statement timeout`, 57014) no se repite: duplicaría la carga.
 */
const CONNECTION_ERRORS = new Set([
  "CONNECT_TIMEOUT",
  "CONNECTION_CLOSED",
  "CONNECTION_ENDED",
  "CONNECTION_DESTROYED",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
]);

function isConnectionError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && CONNECTION_ERRORS.has(code);
}

/**
 * Una lectura pública (solo lee: repetirla es seguro) con un reintento si falló
 * la conexión. Sin esto, un tropiezo dejaba la copia vieja en caché (el precio
 * «tardaba» en cambiar) o mostraba la página de error.
 */
export async function withConnectionRetry<R>(name: string, read: () => Promise<R>): Promise<R> {
  try {
    return await read();
  } catch (error) {
    if (!isConnectionError(error)) throw error;
    log.warn("storefront.read_retry", { read: name, code: (error as { code: string }).code });
    return read();
  }
}

/** Lo que espera una lectura opcional antes de mostrar la página sin ese dato. */
export const OPTIONAL_READ_BUDGET_MS = 2500;

/**
 * Lectura que la página puede omitir (calificaciones, filtros, relacionados,
 * promo de envío…). En producción la base a veces tarda o corta por
 * statement_timeout (registros de Vercel y Supabase, 2026-11-27 a 12-04: 85
 * páginas de tienda pasaron de 30 s). Si falla o tarda más que el presupuesto,
 * se usa `fallback` y la página sale sin ese adorno en lugar de esperar o
 * romperse. La consulta sigue en segundo plano y llena la caché para la próxima
 * visita. Nunca para datos que deciden precio, existencias o la página misma.
 */
export async function optionalRead<R>(
  name: string,
  read: () => Promise<R>,
  fallback: R,
  budgetMs = OPTIONAL_READ_BUDGET_MS,
): Promise<R> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), budgetMs);
  });
  const attempt = read().then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  try {
    const result = await Promise.race([attempt, late]);
    if (result === "late") {
      log.warn("storefront.optional_read_slow", { read: name, budget_ms: budgetMs });
      return fallback;
    }
    if ("error" in result) {
      const code = (result.error as { code?: unknown } | null)?.code;
      log.warn("storefront.optional_read_failed", {
        read: name,
        code: typeof code === "string" ? code : undefined,
      });
      return fallback;
    }
    return result.value;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Plazo de las lecturas esenciales (tienda, categoría, ficha, listado…). En
 * producción, con la base en frío, una página de la tienda llegó a esperar los
 * 30 s del límite de Vercel antes de mostrar el error (registros de Vercel,
 * 2026-10-29 a 12-11: 222 veces). Con este plazo el comprador ve en segundos la
 * página «Esta página tardó en cargar», que se reintenta sola, y la consulta
 * sigue en segundo plano (`after()`) para dejar la caché llena: el reintento
 * casi siempre sale de la caché. Una lectura que ya está en caché responde en
 * milisegundos y nunca toca el plazo.
 */
export const ESSENTIAL_READ_BUDGET_MS = 8000;

/** Lo más que una página de la tienda espera, sumando sus lecturas en serie. */
export const PAGE_DATA_BUDGET_MS = 12000;

/** Aunque el presupuesto de la página se haya gastado, una lectura en caché alcanza a salir. */
const MIN_READ_BUDGET_MS = 1000;

/** Inicio del request (memoizado por request en componentes de servidor). */
const requestStart = cache(() => ({ at: Date.now() }));

/** La lectura no respondió dentro del plazo; la página muestra el aviso y reintenta. */
export class StorefrontSlowError extends Error {
  readonly code = "storefront_slow";
  constructor(readonly read: string) {
    super("La tienda tardó en responder.");
    this.name = "StorefrontSlowError";
  }
}

function keepAlive(work: Promise<unknown>): void {
  try {
    after(() => work);
  } catch {
    // Fuera de un request (pruebas, scripts): no hay a quién mantener vivo.
  }
}

/**
 * Corre una lectura esencial con plazo. Si tarda más, lanza StorefrontSlowError
 * sin cancelar la consulta: termina en segundo plano y llena la caché. Un error
 * de la lectura se propaga igual que antes.
 */
export async function essentialRead<R>(
  name: string,
  read: () => Promise<R>,
  now: () => number = Date.now,
): Promise<R> {
  const elapsed = now() - requestStart().at;
  const budgetMs = Math.max(
    MIN_READ_BUDGET_MS,
    Math.min(ESSENTIAL_READ_BUDGET_MS, PAGE_DATA_BUDGET_MS - elapsed),
  );
  const attempt = read();
  // Si la lectura falla después del plazo, nadie la espera: sin rechazo sin manejar.
  attempt.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), budgetMs);
  });
  try {
    const result = await Promise.race([attempt.then((value) => ({ value })), late]);
    if (result === "late") {
      keepAlive(attempt);
      log.warn("storefront.essential_read_slow", { read: name, budget_ms: budgetMs });
      throw new StorefrontSlowError(name);
    }
    return result.value;
  } finally {
    clearTimeout(timer);
  }
}

/** Envuelve una lectura pública cuyo primer argumento es el storeId. */
export function cachedRead<A extends [string, ...unknown[]], R>(
  name: string,
  read: (...args: A) => Promise<R>,
  extraTags: readonly string[] = [],
): (...args: A) => Promise<R> {
  const resilient = (...args: A) => withConnectionRetry(name, () => read(...args));
  return (...args: A) =>
    essentialRead(name, () =>
      unstable_cache(resilient, ["storefront", name, args[0]], {
        tags: [storeTag(args[0]), ...extraTags],
        revalidate: STOREFRONT_TTL_SECONDS,
      })(...args),
    );
}

/**
 * Invalidar es de mejor esfuerzo. La cola también corre después de responder
 * una acción o al mirar una página (`after()`), y ahí Next puede negarse
 * («can't be called during render»). Un trabajo que ya terminó su parte no debe
 * fallar ni repetirse por eso (hallazgo del ensayo, Orden 10, mensaje 4): el TTL
 * de 60 s sigue siendo la red de seguridad.
 */
function revalidate(tag: string): void {
  try {
    revalidateTag(tag, { expire: 0 });
  } catch (error) {
    log.warn("storefront.cache_invalidation_skipped", {
      tag,
      error: error instanceof Error ? error.message.slice(0, 200) : String(error),
    });
  }
}

/** Invalida todo lo cacheado de una tienda (catálogo, contenido, tema, inventario). */
export function invalidateStore(storeId: string): void {
  revalidate(storeTag(storeId));
}

/** Las leyendas salen de las reglas de la plataforma: un cambio llega a todas las tiendas. */
export const COMPLIANCE_TAG = "storefront:compliance";

export function invalidateCompliance(): void {
  revalidate(COMPLIANCE_TAG);
}
