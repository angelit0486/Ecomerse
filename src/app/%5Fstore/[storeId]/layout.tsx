import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense, type ReactNode } from "react";

import { freeShippingReach } from "@/lib/checkout/shipping";
import { formatMoney } from "@/lib/money/format";
import { elementCss, resolveTheme, themeCss } from "@/lib/theme/resolve-theme";
import { LOOK_CUTOFF, LOOK_FONTS, lookCss, lookStoreName, storeLook } from "@/lib/theme/looks";
import { navBarItems } from "@/lib/theme/nav-bar";
import { DISPLAY_HEADINGS, PERSONALITY_CSS, personalityAttributes } from "@/lib/theme/personality";
import { ThemeSettingsV2 } from "@/lib/theme/schema";
import { getCart, paymentMethods } from "@/server/storefront/cart";
import {
  getCategoryThumbs,
  getDiscoverySummary,
  getMenus,
  getPolicyLinks,
  getShippingPromo,
  mediaUrl,
} from "@/server/storefront/catalog";
import { smallMediaUrl } from "@/server/storefront/media-variants";
import { getStorefront } from "@/server/storefront/context";
import { storeFlags } from "@/server/storefront/flags";
import { storefrontSchemaStatus } from "@/server/storefront/schema";
import { iconVersion } from "@/server/storefront/icons";
import type { StorePublic } from "@/server/storefront/store-public";

import { fontVariableClasses } from "./_components/fonts";
import { CheckoutChrome } from "./_components/checkout-chrome";
import { DeliveryCountdown } from "./_components/delivery-countdown";
import {
  AnnouncementBar,
  CheckoutFooter,
  CheckoutHeader,
  StoreFooter,
  StoreHeader,
} from "./_components/header";
import { NavBar } from "./_components/nav-bar";
import { CartToast } from "./_components/quick-add";
import { CartSheet } from "./_components/cart-sheet";
import { VisitBeacon } from "./_components/visit-beacon";

/**
 * Marco del storefront (F5-T03): tema de la tienda como variables CSS (lista
 * blanca de valores, nunca CSS del comerciante), header, footer y barra de
 * vista previa. La tienda llega verificada por la firma del proxy.
 */
type Props = { children: ReactNode; params: Promise<{ storeId: string }> };

/**
 * Tiempo máximo de cada página de la tienda. Sin esto Vercel espera 300 s: si la
 * conexión con la base se atora un momento, el comprador se quedaba 5 minutos
 * viendo la página cargar (13 casos en 7 días, auditoría 2026-11-24). Con 30 s el
 * error llega pronto y reintentar funciona. El pago y el pago simulado conservan
 * su propio límite de 60 s (corren la cola de correos al terminar).
 */
export const maxDuration = 30;

// Derivados fijos de la paleta (no editables): superficies, bordes y radios.
const BASE_CSS = [
  "--sf-surface:color-mix(in srgb,var(--sf-fg) 5%,var(--sf-bg))",
  "--sf-border:color-mix(in srgb,var(--sf-fg) 15%,var(--sf-bg))",
  "--sf-border-strong:color-mix(in srgb,var(--sf-fg) 55%,var(--sf-bg))",
  // Rediseño A+B: tarjetas y paneles (hero, bloques de objetivo) más redondos que
  // los controles; con radio «none» todo sigue recto.
  "--sf-radius-card:min(calc(var(--sf-radius)*1.5),14px)",
  "--sf-radius-panel:min(calc(var(--sf-radius)*2.5),22px)",
  "--sf-radius-control:min(var(--sf-radius),8px)",
  "--sf-radius-btn:var(--sf-radius)",
  "font-family:var(--sf-font-body),system-ui,sans-serif",
].join(";");

// Títulos con la fuente de títulos del tema (lista curada, D-F9-01), solo de
// 20 px para arriba (h1 y títulos text-xl o mayores): una condensada a 14–16 px
// se lee peor, así que «Resumen», «Ingredientes» o «Contacto» van con la de
// texto (revisión de conversión, B1). `.sf-text-font` la excluye siempre.
const HEADING_CSS = `.sf-root ${DISPLAY_HEADINGS}{font-family:var(--sf-font-heading),system-ui,sans-serif}`;

// Opciones de listado del tema v2 (ADR-034), como atributos de la raíz: una
// columna en el celular y tarjetas sin marca. Reglas fijas, sin valores de la tienda.
const LISTING_CSS =
  "@media (max-width:639px){.sf-root[data-cols='1'] .sf-grid{grid-template-columns:minmax(0,1fr)}}.sf-root[data-brand='off'] .sf-card-brand{display:none}";

/**
 * Favicon, ícono de Apple y manifiesto de la tienda (§20.2, D-F9-06). La
 * plantilla del título lleva el nombre de la tienda: las páginas con título fijo
 * (carrito, checkout, cuenta) nunca muestran el nombre de la plataforma (white-label).
 */
export async function generateMetadata({ params }: Props): Promise<Metadata> {
  if (!(await storefrontSchemaStatus()).ok) return MAINTENANCE_METADATA;
  const { store } = await getStorefront((await params).storeId);
  const v = iconVersion(store);
  return {
    // `absolute`: sin la plantilla raíz «%s · PRUVA», ni siquiera en el 404 (auditoría UX-08).
    title: { absolute: store.name, template: `%s · ${store.name}` },
    icons: {
      icon: [{ url: `/icon.svg?v=${v}`, type: "image/svg+xml" }],
      apple: [{ url: `/apple-touch-icon.png?v=${v}`, sizes: "180x180" }],
    },
    manifest: `/manifest.webmanifest?v=${v}`,
  };
}

const MAINTENANCE_METADATA: Metadata = {
  title: { absolute: "Tienda en mantenimiento" },
  robots: { index: false, follow: false },
};

/**
 * Faltan migraciones en la base: en lugar de una pantalla rota, un aviso sin
 * datos de la tienda (no se consulta nada más de la base).
 */
function Maintenance() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
      <h1 className="text-2xl font-bold text-balance">Tienda en mantenimiento</h1>
      <p className="text-base">
        Estamos actualizando la tienda. Vuelve a intentarlo en unos minutos.
      </p>
    </main>
  );
}

type FooterProps = Omit<Parameters<typeof StoreFooter>[0], "policies" | "providers">;

/**
 * Pie de la tienda (y el del checkout): políticas y métodos de pago son adornos;
 * si una lectura falla, el pie sale sin ella en lugar de tumbar la página.
 */
async function Footer(props: FooterProps) {
  const [policies, methods] = await Promise.all([
    getPolicyLinks(props.store.id).catch(() => []),
    paymentMethods(props.store.id).catch(() => []),
  ]);
  return (
    <CheckoutChrome
      checkout={<CheckoutFooter store={props.store} policies={policies} />}
      regular={
        <StoreFooter {...props} policies={policies} providers={methods.map((m) => m.provider)} />
      }
    />
  );
}

type CartSheetProps = Parameters<typeof CartSheet>[0];

/** Carrito lateral (solo con un look) con el envío gratis real de la tienda. */
async function LookCartSheet({
  store,
  cutoff,
  serverNow,
}: { store: StorePublic } & Omit<CartSheetProps, "shippingNote">) {
  const promo = await getShippingPromo(store.id).catch(() => null);
  return (
    <CartSheet
      shippingNote={
        promo
          ? `Envío gratis ${freeShippingReach(promo, (c) => formatMoney(c, store.currency, store.locale), store.country)}`
          : null
      }
      cutoff={cutoff}
      serverNow={serverNow}
    />
  );
}

export default async function StoreLayout({ children, params }: Props) {
  const { storeId } = await params;
  if (!(await storefrontSchemaStatus()).ok) return <Maintenance />;
  const { store, preview } = await getStorefront(storeId);
  // Las fotos vienen del almacenamiento (otro dominio): abrir la conexión desde
  // el principio adelanta la imagen principal (LCP) en el celular.
  const mediaOrigin = new URL(mediaUrl("")).origin;
  // Solo lo que se dibuja ARRIBA del contenido (encabezado, menú, barra de
  // categorías, contador del carrito) detiene el layout: un respaldo de otra altura
  // movería la página. El pie (políticas y métodos de pago) y el envío gratis del
  // carrito lateral llegan después en su propio <Suspense> (MM-003, BL-18), así el
  // contenido (y su esqueleto) no esperan esas lecturas.
  const [menus, nonce, cart, discovery, categoryThumbs, flags] = await Promise.all([
    getMenus(store.id),
    headers().then((h) => h.get("x-nonce") ?? undefined),
    // Sin caché: depende de la cookie del comprador (§44.7).
    getCart(store.id).catch(() => null),
    getDiscoverySummary(store.id),
    getCategoryThumbs(store.id),
    storeFlags(store.id),
  ]);
  // Foto de cada categoría por enlace (misión Panel, Paso A): menú y barra.
  const thumbs = Object.fromEntries(
    Object.entries(categoryThumbs).map(([path, image]) => [
      `/categoria/${path}`,
      // Se ven de 28 px: la copia de 320 px, no el original.
      smallMediaUrl(image.path, image.width),
    ]),
  );
  // «Marcas» con al menos dos (una sola no ayuda a explorar) y «Ofertas» con
  // descuentos reales (super prompt §5 y §8).
  const discoveryLinks = [
    ...(discovery.brands >= 2 ? [{ label: "Marcas", href: "/marcas" }] : []),
    ...(discovery.offers > 0 ? [{ label: "Ofertas", href: "/ofertas" }] : []),
  ];
  const theme = resolveTheme(store.theme?.settings);
  // Se vuelve a validar al mostrar (F9-DESIGN §13 H2): un valor fuera del esquema
  // no llega a la página.
  const parsed = ThemeSettingsV2.safeParse(store.theme?.settings ?? {});
  const settings = parsed.success ? parsed.data : {};
  // Barra de categorías (misión Panel, Paso D): elegida en Apariencia o automática.
  const navConfig = settings.header?.nav_bar;
  const navSticky = navConfig?.sticky === true;
  const navBar = (
    <NavBar
      items={navBarItems({
        config: navConfig,
        quickLinks: settings.header?.quick_links,
        menu: menus.main,
        discovery: discoveryLinks,
      })}
      thumbs={navConfig?.style === "photos" ? thumbs : {}}
      config={navConfig ?? {}}
      scrollFix={flags.has("storefront_nav_scroll_fix")}
    />
  );
  // Tema de presentación (looks.ts): solo con una clave de tema conocida; con
  // cualquier otra (hoy todas valen «base») la tienda se ve exactamente igual.
  const look = storeLook(store.theme?.key);
  // Hora de este request (la página es dinámica: nonce de CSP): la cuenta regresiva
  // sale del servidor ya con su texto final y no mueve la página al hidratar.
  // eslint-disable-next-line react-hooks/purity -- componente de servidor: se dibuja una vez por request
  const renderedAt = Date.now();
  const fonts = fontVariableClasses([
    theme.fonts.heading,
    theme.fonts.body,
    ...(look ? LOOK_FONTS[look] : []),
  ]);
  // Con look, sus colores mandan: los colores por elemento de Apariencia no se
  // mezclan con los del look (se conservan guardados y vuelven al quitarlo).
  const lookRules = look ? lookCss(look) : "";
  // Con look, el nombre se dibuja con letras normales (ver lookStoreName).
  const shownStore = look ? { ...store, name: lookStoreName(store.name) } : store;
  const elementRules = look ? "" : elementCss(theme);

  return (
    <div
      className={`sf-root relative ${fonts} flex min-h-dvh flex-col bg-[var(--sf-bg)] text-[var(--sf-fg)]`}
      data-cols={settings.listing?.columns_mobile === 1 ? "1" : undefined}
      data-brand={settings.listing?.show_brand === false ? "off" : undefined}
      data-mobile-inputs={flags.has("mobile_input_size") ? "" : undefined}
      data-look={look ?? undefined}
      // Tema v5 (ADR-063): personalidad como atributos con valores de la lista blanca,
      // solo con su interruptor (apagarlo devuelve la tienda a como se veía).
      {...(flags.has("theme_personality")
        ? personalityAttributes(settings.personality, {
            cardColors: Boolean(theme.elements.cards),
          })
        : {})}
    >
      <style
        nonce={nonce}
      >{`.sf-root{${themeCss(theme)};${BASE_CSS}}${HEADING_CSS}${LISTING_CSS}${PERSONALITY_CSS}${elementRules}${lookRules}`}</style>
      {/* React lo sube al <head>. */}
      <link rel="preconnect" href={mediaOrigin} />
      {preview ? (
        // Compacto en el celular (una fila de 44 px): el aviso no tapa la tienda.
        <div
          role="status"
          className="flex items-center justify-between gap-3 bg-[var(--sf-fg)] px-4 text-[0.8125rem] text-[var(--sf-bg)] sm:justify-center sm:py-1 sm:text-sm"
        >
          <p className="min-w-0 truncate sm:whitespace-normal">
            <span className="sm:hidden">
              {store.status === "active" ? "Vista previa del borrador" : "Vista previa privada"}
            </span>
            <span className="hidden sm:inline">
              {store.status === "active"
                ? "Vista previa del borrador: tus clientes ven la versión publicada."
                : "Vista previa: solo tú puedes ver esta tienda. Los compradores aún no tienen acceso."}
            </span>
          </p>
          <form method="post" action="/_preview/salir" className="shrink-0">
            <button
              type="submit"
              className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2"
            >
              Salir de la vista previa
            </button>
          </form>
        </div>
      ) : null}
      <a
        href="#contenido"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:bg-[var(--sf-bg)] focus:p-2"
      >
        Saltar al contenido
      </a>
      <CheckoutChrome
        checkout={<CheckoutHeader store={shownStore} />}
        regular={
          <>
            <AnnouncementBar announcement={theme.announcement} />
            {/* Cuenta regresiva al corte de envío: solo si el look la define. */}
            {look && LOOK_CUTOFF[look] ? (
              <DeliveryCountdown config={LOOK_CUTOFF[look]} serverNow={renderedAt} />
            ) : null}
            <StoreHeader
              store={shownStore}
              menu={menus.main}
              discovery={discoveryLinks}
              cartCount={cart?.item_count ?? 0}
              logoPosition={theme.logoPosition}
              whatsapp={settings.contact?.whatsapp}
              thumbs={thumbs}
              below={navSticky ? navBar : null}
              nameWithLogo={look !== null}
            />
            {navSticky ? null : navBar}
          </>
        }
      />
      <main id="contenido" className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:py-8">
        {children}
      </main>
      {/* Debajo del contenido: mientras llega no mueve nada de lo que ya se ve. */}
      <Suspense fallback={<div aria-hidden="true" className="min-h-40" />}>
        <Footer
          store={shownStore}
          menu={menus.footer}
          settings={settings}
          discovery={discoveryLinks}
        />
      </Suspense>
      {/* Botón flotante de WhatsApp solo si la tienda lo configuró (las tres tiendas
          de referencia lo tienen; pulido visual). Sube cuando hay barra de compra. */}
      {/* En un <aside> con nombre: todo el contenido queda dentro de una región
          (axe «region»), y el lector de pantalla lo lista como «Contacto por WhatsApp». */}
      {settings.contact?.whatsapp ? (
        <aside aria-label="Contacto por WhatsApp">
          <a
            href={`https://wa.me/${settings.contact.whatsapp.slice(1)}`}
            target="_blank"
            rel="noopener noreferrer"
            className="sf-whatsapp fixed bottom-4 right-4 z-20 inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#25d366] text-[#0b141a] shadow-lg"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" className="h-7 w-7" fill="currentColor">
              <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8s-.4-.1-.6.1-.7.8-.8 1-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.4a.5.5 0 0 0 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.6 2.6 0 0 0 1.7-1.2 2.1 2.1 0 0 0 .2-1.2c-.1-.1-.3-.2-.5-.3Z" />
            </svg>
            <span className="sr-only">Abrir chat de WhatsApp con la tienda</span>
          </a>
        </aside>
      ) : null}
      {/* Con un look, al agregar se abre el carrito lateral; si no, el aviso flotante. */}
      {look ? (
        // El carrito lateral está cerrado al cargar: mientras llega el envío gratis
        // se monta sin la nota, para que «Agregar» lo abra desde el primer momento.
        <Suspense
          fallback={
            <CartSheet shippingNote={null} cutoff={LOOK_CUTOFF[look]} serverNow={renderedAt} />
          }
        >
          <LookCartSheet store={store} cutoff={LOOK_CUTOFF[look]} serverNow={renderedAt} />
        </Suspense>
      ) : (
        <CartToast />
      )}
      {/* Visitantes de la tienda (panel → Inicio): un aviso al día, sin cookies. */}
      {preview ? null : <VisitBeacon storeId={store.id} />}
    </div>
  );
}
