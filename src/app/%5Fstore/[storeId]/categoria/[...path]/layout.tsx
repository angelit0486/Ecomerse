import { notFound } from "next/navigation";
import type { ReactNode } from "react";

import { getCategory } from "@/server/storefront/catalog";
import { getStorefront } from "@/server/storefront/context";

/**
 * Layout de existencia (MM-003, BL-18): igual que en la ficha, decide el 404 antes
 * del `loading.tsx` de `(contenido)/`. Repite la validación de la página (segmentos
 * que son slugs, como mucho 8) y usa las mismas lecturas con `react.cache`.
 */
type Props = { children: ReactNode; params: Promise<{ storeId: string; path: string[] }> };

export default async function CategoryExistsLayout({ children, params }: Props) {
  const { storeId, path } = await params;
  const { store } = await getStorefront(storeId);
  if (path.length > 8 || !path.every((s) => /^[a-z0-9-]{1,120}$/.test(s))) notFound();
  if (!(await getCategory(store.id, path.join("/")))) notFound();
  return children;
}
