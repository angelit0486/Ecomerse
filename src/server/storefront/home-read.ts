import "server-only";

import { log } from "@/server/observability/logger";

/**
 * Lectura del inicio dentro del `<Suspense>` de la portada (MM-004, cierre de
 * MM-002). El esqueleto ya salió con 200, así que un fallo aquí no puede cambiar
 * el código HTTP: lo registra con su tienda y lo vuelve a lanzar, para que el
 * límite de error de la tienda (`error.tsx`) muestre «Esta página tardó en cargar»
 * con «Reintentar» en lugar de una portada vacía. Adelantar la lectura antes del
 * `<Suspense>` para responder 500 retrasaría el esqueleto, que es justo lo que se
 * quiere evitar (BL-18).
 */
export async function readHomeOrReport<T>(storeId: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    log.error("storefront.home_failed", {
      store_id: storeId,
      ...(typeof code === "string" ? { code } : {}),
    });
    throw error;
  }
}
