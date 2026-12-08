import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { StorefrontSkeleton } from "./storefront-skeleton";

const { default: OffersLoading } = await import("../ofertas/loading");
const { default: SearchLoading } = await import("../buscar/loading");
const { default: BrandsLoading } = await import("../marcas/loading");

describe("esqueleto de carga de la tienda (MM-002, UX-01)", () => {
  const html = renderToStaticMarkup(<StorefrontSkeleton />);

  it("anuncia la carga a lectores de pantalla, en español", () => {
    expect(html).toContain('role="status"');
    expect(html).toContain("Cargando la tienda…");
  });

  it("dibuja la forma del listado con los colores del tema y ocupa una pantalla", () => {
    expect(html.match(/aria-hidden="true"/g)?.length).toBe(1 + 8 * 3);
    expect(html).toContain("[--color-border:var(--sf-border)]");
    expect(html).toContain("min-h-dvh");
    expect(html).toContain("sf-grid");
  });

  it("ofertas, búsqueda y marcas lo usan como estado de carga", () => {
    for (const Loading of [OffersLoading, SearchLoading, BrandsLoading]) {
      expect(renderToStaticMarkup(<Loading />)).toBe(html);
    }
  });
});
