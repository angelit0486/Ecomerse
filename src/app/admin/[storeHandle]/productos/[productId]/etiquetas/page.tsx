import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { barcodeBars, barcodeRects, QUIET_MODULES, type BarcodeKind } from "@/lib/labels/barcode";
import {
  expandLabels,
  LABEL_PRESETS,
  LABEL_USABLE_MM,
  type LabelFit,
  parseCopies,
  parsePreset,
  type LabelPreset,
} from "@/lib/labels/sheet";
import { formatMoney } from "@/lib/money/format";
import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { getProduct, type ProductDetail } from "@/server/catalog/queries";
import { log } from "@/server/observability/logger";
import { createSupabaseServerClient } from "@/server/supabase/server";

import { PrintButton } from "./print-button";

export const metadata: Metadata = { title: "Etiquetas" };

type Props = {
  params: Promise<{ storeHandle: string; productId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

// Tamaño físico de cada etiqueta por formato (MM-018 B2). Sin `style` en línea:
// la CSP con nonce lo bloquea, así que el tamaño va en clases de Tailwind.
const SHEET_CLASS: Record<LabelPreset, string> = {
  "rollo-50x25": "grid grid-cols-1 gap-2 print:gap-0",
  "hoja-a4-3x8": "grid grid-cols-3 gap-2 w-[210mm] print:gap-0",
};
const LABEL_CLASS: Record<LabelPreset, string> = {
  "rollo-50x25": "h-[25mm] w-[50mm] p-[1.5mm] text-[7pt]",
  "hoja-a4-3x8": "h-[37mm] w-[70mm] p-[2.5mm] text-[8pt]",
};

function one(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

function variantName(v: ProductDetail["variants"][number]): string {
  return Object.values(v.options).join(" / ");
}

// Tamaño real en mm con el ancho de módulo de `labelFit` (MM-019 A.1): el
// código no se estira ni se encoge con el largo del valor.
function BarcodeSvg({ code, kind, fit }: { code: string; kind: BarcodeKind; fit: LabelFit }) {
  const bars = barcodeBars(code) ?? [];
  const quiet = QUIET_MODULES[kind];
  const width = bars.length + quiet * 2;
  return (
    <svg
      role="img"
      aria-label={`Código de barras ${code}`}
      viewBox={`0 0 ${width} 40`}
      width={`${fit.widthMm}mm`}
      height="9mm"
      shapeRendering="crispEdges"
      className="mx-auto block"
    >
      <rect x={0} y={0} width={width} height={40} fill="#ffffff" />
      {barcodeRects(bars, 1).map((r) => (
        <rect key={r.x} x={r.x + quiet} y={0} width={r.width} height={40} fill="#000000" />
      ))}
    </svg>
  );
}

export default async function ProductLabelsPage({ params, searchParams }: Props) {
  const { storeHandle, productId } = await params;
  const ctx = await getStoreContextForPage(storeHandle);
  if (!hasPermission(ctx, "products.read") || !/^[0-9a-f-]{36}$/.test(productId)) notFound();
  const sp = await searchParams;
  const preset = parsePreset(one(sp.preset));
  const copies = parseCopies(one(sp.copias));

  const base = `/admin/${ctx.store.handle}/productos/${productId}`;
  let product: ProductDetail | null;
  try {
    const supabase = await createSupabaseServerClient();
    // Sin costos: las etiquetas no los muestran.
    product = await getProduct(supabase, ctx.store.id, productId, false);
  } catch (error) {
    log.warn("labels.product_read_failed", {
      code: (error as { code?: string } | null)?.code ?? "unknown",
    });
    return (
      <section className="space-y-4">
        <Link href={base} className="inline-flex min-h-11 items-center text-sm underline">
          ← Volver al producto
        </Link>
        <h1 className="text-xl font-semibold">Etiquetas</h1>
        <p role="alert" className="rounded-md border border-danger px-3 py-2 text-sm">
          No se pudo leer el producto. Recarga la página en unos minutos.
        </p>
      </section>
    );
  }
  if (!product || product.deleted_at) notFound();

  const items = product.variants.map((v) => ({
    variantId: v.id,
    barcode: v.barcode,
    name: variantName(v),
    sku: v.sku,
    price: v.price,
  }));
  const result = expandLabels(items, copies, LABEL_USABLE_MM[preset]);
  const withoutCode = result.withoutCode;
  const tooLong = result.tooLong;
  const hasAnyCode = items.length > withoutCode.length;
  const printable = result.ok && result.labels.length > 0;

  return (
    <section className="space-y-6 print:space-y-0">
      <header className="space-y-2 print:hidden">
        <Link href={base} className="inline-flex min-h-11 items-center text-sm underline">
          ← Volver al producto
        </Link>
        <h1 className="text-xl font-semibold">Etiquetas de {product.title}</h1>
      </header>

      {!hasAnyCode ? (
        <p className="text-sm print:hidden">
          Este producto no tiene códigos de barras.{" "}
          <Link href={base} className="underline">
            Agrégalos en la ficha.
          </Link>
        </p>
      ) : (
        <>
          <form method="get" className="flex flex-wrap items-end gap-3 print:hidden">
            <label className="flex flex-col gap-1 text-sm">
              Formato
              <select
                name="preset"
                defaultValue={preset}
                className="min-h-11 rounded-md border border-control bg-surface px-2"
              >
                {(Object.keys(LABEL_PRESETS) as LabelPreset[]).map((key) => (
                  <option key={key} value={key}>
                    {LABEL_PRESETS[key].label}
                  </option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-sm">
              Copias por presentación
              <input
                type="number"
                name="copias"
                min={1}
                max={50}
                defaultValue={copies}
                className="min-h-11 w-24 rounded-md border border-control bg-surface px-2"
              />
            </label>
            <button
              type="submit"
              className="inline-flex min-h-11 items-center rounded-md border border-control px-4 text-sm"
            >
              Actualizar
            </button>
            {printable ? <PrintButton /> : null}
          </form>

          {result.ok && !printable ? (
            <p role="status" className="text-sm">
              Ningún código de este producto cabe legible en este formato.
            </p>
          ) : result.ok ? (
            <>
              <p className="text-sm text-fg-muted print:hidden">
                {result.labels.length === 1 ? "1 etiqueta" : `${result.labels.length} etiquetas`} ·{" "}
                {LABEL_PRESETS[preset].label}
              </p>
              {/* Al imprimir solo se ve la hoja (data-print-root, globals.css), como las notas de empaque. */}
              <ol aria-label="Etiquetas" data-print-root className={SHEET_CLASS[preset]}>
                {result.labels.map((label, i) => (
                  <li
                    key={`${label.variantId}-${i}`}
                    data-label=""
                    className={`${LABEL_CLASS[preset]} flex break-inside-avoid flex-col justify-between overflow-hidden rounded-sm border border-border bg-white text-black print:rounded-none print:border-dashed`}
                  >
                    <div className="min-w-0 leading-tight">
                      <p className="truncate font-semibold">{product.title}</p>
                      {label.name ? <p className="truncate">{label.name}</p> : null}
                      <p className="flex justify-between gap-1">
                        <span className="truncate">{label.sku ? `SKU ${label.sku}` : ""}</span>
                        <span className="shrink-0 font-semibold">
                          {formatMoney(label.price, ctx.store.currency)}
                        </span>
                      </p>
                    </div>
                    <div>
                      {label.fit ? (
                        <BarcodeSvg code={label.barcode} kind={label.kind} fit={label.fit} />
                      ) : null}
                      <p className="text-center font-mono tracking-wider">{label.barcode}</p>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <p role="alert" className="rounded-md border border-danger px-3 py-2 text-sm">
              {result.error}. Baja las copias o imprime en varias tandas.
            </p>
          )}
        </>
      )}

      {tooLong.length > 0 ? (
        <div className="space-y-1 text-sm print:hidden">
          <h2 className="font-medium">
            {tooLong.length === 1
              ? "1 presentación con código demasiado largo para este formato"
              : `${tooLong.length} presentaciones con código demasiado largo para este formato`}{" "}
            (prueba la hoja A4 o un código más corto)
          </h2>
          <ul className="list-disc pl-5">
            {tooLong.map((v) => (
              <li key={v.variantId}>
                {v.name || product.title}: {v.barcode}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {withoutCode.length > 0 && hasAnyCode ? (
        <div className="space-y-1 text-sm print:hidden">
          <h2 className="font-medium">
            {withoutCode.length === 1
              ? "1 presentación sin código de barras"
              : `${withoutCode.length} presentaciones sin código de barras`}
          </h2>
          <ul className="list-disc pl-5">
            {withoutCode.map((v) => (
              <li key={v.variantId}>
                {v.name || product.title}
                {v.sku ? ` (SKU ${v.sku})` : ""}
              </li>
            ))}
          </ul>
          <Link href={base} className="underline">
            Agrega el código en la ficha del producto
          </Link>
        </div>
      ) : null}
    </section>
  );
}
