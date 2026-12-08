import { Skeleton } from "@/ui/primitives/skeleton";

/**
 * Esqueleto de carga de la tienda (MM-002, UX-01). Con la base lenta el
 * comprador veía la página anterior congelada hasta 30 s; ahora ve al instante
 * la forma del contenido dentro del encabezado y el pie de su tienda. Usa los
 * colores del tema (`--sf-border` en lugar del gris del panel) y ocupa al menos
 * una pantalla, así el pie empieza fuera de la vista y no salta (sin CLS).
 *
 * Solo va en segmentos donde ninguna página responde 404 ni redirige: dentro de
 * un límite de carga la respuesta ya salió con 200 y `notFound()` no puede
 * cambiarlo (lo atrapó `tests/stack/storefront-routing.test.ts`).
 */
export function StorefrontSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-dvh flex-col gap-5 [--color-border:var(--sf-border)] sm:gap-8"
    >
      <span className="sr-only">Cargando la tienda…</span>
      <Skeleton className="h-9 w-2/3 max-w-md sm:h-11" />
      <ul className="sf-grid grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <li key={i} className="flex flex-col gap-2">
            <Skeleton className="aspect-square w-full rounded-[var(--sf-radius-card)]" />
            <Skeleton className="h-4 w-4/5" />
            <Skeleton className="h-5 w-2/5" />
          </li>
        ))}
      </ul>
    </div>
  );
}
