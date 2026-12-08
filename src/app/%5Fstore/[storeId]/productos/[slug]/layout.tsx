import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { getProduct } from "@/server/storefront/catalog";
import { getStorefront } from "@/server/storefront/context";

/**
 * Layout de existencia (MM-003, BL-18). Solo decide si el producto existe: así el
 * 404 se resuelve antes del `loading.tsx` de `(contenido)/`, que queda debajo de
 * este layout. Con el esqueleto por encima, la respuesta ya habría salido con 200
 * y un producto inexistente sería un «404 suave». `getStorefront` y `getProduct`
 * usan `react.cache`: la página repite la misma lectura sin otra consulta.
 */
type Props = { children: ReactNode; params: Promise<{ storeId: string; slug: string }> };

export default async function ProductExistsLayout({ children, params }: Props) {
  const { storeId, slug } = await params;
  const { store } = await getStorefront(storeId);
  if (!(await getProduct(store.id, slug))) notFound();
  return children;
}
