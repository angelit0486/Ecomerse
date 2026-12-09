import type { Metadata } from "next";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";

import { GOAL_KEY } from "@/lib/catalog/attributes";
import { lookStoreName, storeLook } from "@/lib/theme/looks";
import { ThemeSettingsV2 } from "@/lib/theme/schema";
import {
  getCategoryThumbs,
  getGoalCovers,
  getHome,
  getShippingPromo,
  listFacets,
  mediaUrl,
} from "@/server/storefront/catalog";
import { getStorefront } from "@/server/storefront/context";
import { storeFlags } from "@/server/storefront/flags";
import { readHomeOrReport } from "@/server/storefront/home-read";
import { getHomePreview } from "@/server/storefront/preview-reads";
import { canonicalUrl, pageMetadata } from "@/server/storefront/seo";

import { GoalTiles, type GoalTile } from "./_components/goal-chips";
import { HomeSections, SectionHeading, ViewAll } from "./_components/home-sections";
import { JsonLd } from "./_components/json-ld";
import { TrustBar } from "./_components/trust-bar";
import { ProductGrid } from "./_components/rated-product-grid";
import { StorefrontSkeleton } from "./_components/storefront-skeleton";

/**
 * Inicio de la tienda (§20.2, F9-T02): las secciones que configuró la tienda
 * (del borrador en la vista previa) o, sin ellas, la plantilla del tema.
 */
type Props = { params: Promise<{ storeId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { store, preview } = await getStorefront((await params).storeId);
  return pageMetadata({
    store,
    preview,
    path: "/",
    title: store.name,
  });
}

/**
 * MM-002 (UX-01): el esqueleto sale al instante y el inicio llega después. Aquí
 * no hay 404 propio (tienda inexistente o suspendida la resuelve el layout, fuera
 * de este límite), así que el código HTTP no cambia. Si el inicio falla, se
 * registra y se muestra el aviso de error de la tienda (`readHomeOrReport`, MM-004).
 */
export default function StoreHomePage({ params }: Props) {
  return (
    <Suspense fallback={<StorefrontSkeleton />}>
      <StoreHome params={params} />
    </Suspense>
  );
}

async function StoreHome({ params }: Props) {
  const { store, preview } = await getStorefront((await params).storeId);
  const [home, facets, shipping] = await Promise.all([
    readHomeOrReport(store.id, () => (preview ? getHomePreview(store.id) : getHome(store.id))),
    listFacets(store.id, {}),
    getShippingPromo(store.id),
  ]);
  const parsed = ThemeSettingsV2.safeParse(store.theme?.settings ?? {});
  const settings = parsed.success ? parsed.data : {};
  const trust = (
    <TrustBar
      shipping={shipping}
      payments={settings.footer?.payment_methods ?? []}
      whatsapp={settings.contact?.whatsapp}
      store={store}
    />
  );
  // Objetivos con productos publicados (revisión de conversión, M9), con su conteo
  // real y la foto de su producto más vendido (bloques de color, rediseño A+B).
  const goalValues = (facets.find((f) => f.key === GOAL_KEY)?.values ?? [])
    .filter((v) => v.count > 0)
    .slice(0, 8);
  const [covers, thumbs] = await Promise.all([
    getGoalCovers(
      store.id,
      goalValues.map((v) => v.key),
    ),
    getCategoryThumbs(store.id),
  ]);
  // Si hay una categoría con el mismo nombre que el objetivo («Energía»), se usa
  // la foto que subió la tienda (misión Panel, Paso A); si no, la del producto.
  const goals: GoalTile[] = goalValues.map(({ key, label, count }) => ({
    key,
    label,
    count,
    image:
      (Object.hasOwn(thumbs, key) ? thumbs[key] : null) ??
      (Object.hasOwn(covers, key) ? covers[key] : null) ??
      null,
  }));
  // Con look, el nombre visible usa letras normales (ver lookStoreName).
  const shownName = storeLook(store.theme?.key) ? lookStoreName(store.name) : store.name;
  const sections = home.sections ?? [];
  const categories = home.categories ?? [];
  const featured = home.featured ?? [];
  return (
    <div>
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@graph": [
            {
              "@type": "OnlineStore",
              name: store.name,
              url: canonicalUrl(store, "/"),
              ...(store.logo ? { logo: mediaUrl(store.logo.path) } : {}),
            },
            {
              "@type": "WebSite",
              name: store.name,
              url: canonicalUrl(store, "/"),
              potentialAction: {
                "@type": "SearchAction",
                target: `${canonicalUrl(store, "/buscar")}?q={search_term_string}`,
                "query-input": "required name=search_term_string",
              },
            },
          ],
        }}
      />
      {home.sections ? (
        <HomeSections
          sections={sections}
          store={store}
          storeName={shownName}
          goals={goals}
          trust={trust}
          contact={settings.contact ?? {}}
          flags={await storeFlags(store.id)}
        />
      ) : (
        <TemplateHome
          store={{ ...store, name: shownName }}
          categories={categories}
          featured={featured}
          goals={goals}
          trust={trust}
        />
      )}
    </div>
  );
}

/** Plantilla del tema (§20.2): el nombre, los objetivos, las categorías raíz y las novedades. */
function TemplateHome({
  store,
  categories,
  featured,
  goals,
  trust,
}: {
  goals: GoalTile[];
  trust: ReactNode;
  store: { id: string; name: string; currency: string; locale: string };
  categories: NonNullable<Awaited<ReturnType<typeof getHome>>["categories"]>;
  featured: NonNullable<Awaited<ReturnType<typeof getHome>>["featured"]>;
}) {
  return (
    <div className="flex flex-col gap-[var(--sf-section-gap)] sm:gap-[var(--sf-section-gap-lg)]">
      <div className="space-y-8">
        <h1 className="text-3xl font-extrabold tracking-tight sm:text-5xl">{store.name}</h1>
        <GoalTiles goals={goals} />
        {trust}
      </div>
      {categories.length > 0 ? (
        <section aria-labelledby="sf-categorias" className="space-y-4">
          <SectionHeading id="sf-categorias" title="Categorías" />
          <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
            {categories.map((category) => (
              <li key={category.path}>
                <Link
                  prefetch={false}
                  href={`/categoria/${category.path}`}
                  className="flex h-full flex-col gap-2 rounded-[var(--sf-radius-card)] border border-[var(--sf-border)] p-3 font-semibold hover:border-[var(--sf-primary)]"
                >
                  {category.image ? (
                    // eslint-disable-next-line @next/next/no-img-element -- imagen re-codificada
                    <img
                      src={mediaUrl(category.image.path)}
                      alt=""
                      width={category.image.width ?? 320}
                      height={category.image.height ?? 320}
                      loading="lazy"
                      className="aspect-square w-full rounded-[var(--sf-radius-control)] object-cover"
                    />
                  ) : null}
                  <span>{category.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section aria-labelledby="sf-novedades" className="space-y-4">
        <SectionHeading
          id="sf-novedades"
          title="Novedades"
          action={<ViewAll href="/productos" title="Novedades" />}
        />
        {featured.length > 0 ? (
          <ProductGrid products={featured} store={store} eager={4} />
        ) : (
          <p className="rounded-[var(--sf-radius-card)] bg-[var(--sf-surface)] p-6 text-center">
            Muy pronto encontrarás aquí nuestros productos.
          </p>
        )}
      </section>
    </div>
  );
}
