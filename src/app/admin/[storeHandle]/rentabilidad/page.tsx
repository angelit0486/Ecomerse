import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { centsToInput, formatMoney } from "@/lib/money/format";
import {
  compareProfit,
  hasIncompleteCosts,
  INCOMPLETE_COMPARE_NOTE,
  NO_COMPARE_RANGE_NOTE,
  previousProfitPeriod,
  type ProfitDelta,
} from "@/lib/profit/compare";
import { productsAtRiskSchema, type ProductsAtRisk } from "@/lib/profit/dashboard";
import { profitCsvErrorMessage, profitCsvHref } from "@/lib/profit/export";
import {
  bpsLabel,
  bpsToInput,
  coveredPctLabel,
  marginLabel,
  minusDays,
  missingCostNote,
  missingProductCostNote,
  feeSourceNote,
  missingShippingNote,
  netBasisLabel,
  netProfitView,
  orderCostLabel,
  PROFIT_RANGES,
  profitCoverage,
  profitNotes,
  profitReportSchema,
  type ProfitReport,
  revenueWithCost,
} from "@/lib/profit/report";
import {
  SAFETY_ACTION_LABELS,
  SAFETY_REASON_LABELS,
  type SafetyMarginReport,
  safetyMarginReportSchema,
  signedBpsLabel,
  withoutCostNote,
} from "@/lib/profit/safety-margin";
import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { callRpc } from "@/server/db/rpc";
import { createSupabaseServerClient } from "@/server/supabase/server";

import { panelFlagEnabled } from "../_shared/panel-flags";
import {
  PaymentFeeForm,
  ReactivatedNotice,
  ReactivateProductButton,
  SafetyMarginForm,
} from "./profit-forms";
import { ProductsAtRiskSection } from "./products-at-risk";

export const metadata: Metadata = { title: "Rentabilidad" };

const dayLabel = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/**
 * Reporte de rentabilidad (interruptor profit_report): cuánto dejó lo vendido
 * después del costo. Todo el cálculo vive en `public.profit_report()`.
 */
export default async function ProfitPage({
  params,
  searchParams,
}: {
  params: Promise<{ storeHandle: string }>;
  searchParams: Promise<{ rango?: string; csv?: string }>;
}) {
  const [{ storeHandle }, sp] = await Promise.all([params, searchParams]);
  const ctx = await getStoreContextForPage(storeHandle);
  if (!hasPermission(ctx, "analytics.read") || !hasPermission(ctx, "products.cost.read")) {
    notFound();
  }
  const supabase = await createSupabaseServerClient();
  if (!(await panelFlagEnabled(supabase, ctx.store.id, "profit_report"))) notFound();

  const rangeKey = sp.rango && PROFIT_RANGES[sp.rango] ? sp.rango : "30";
  const load = async (from: string | null, to: string | null) =>
    profitReportSchema.parse(
      await callRpc(supabase, "profit_report", {
        p_store_id: ctx.store.id,
        p_from: from,
        p_to: to,
      }),
    );
  // Sin fechas: la base calcula «hoy» en la zona horaria de la tienda (30 días).
  const today = await load(null, null);
  const report =
    rangeKey === "30"
      ? today
      : await load(minusDays(today.to, PROFIT_RANGES[rangeKey]!.days - 1), today.to);

  const m = (cents: number) => formatMoney(cents, ctx.store.currency);
  // MM-014 B1: el mismo número de días justo antes, con la misma cuenta. Si la
  // lectura falla se dice, nunca se compara contra un cero inventado.
  const prevRange = previousProfitPeriod(report);
  let previous: ProfitReport | null | "error" = null;
  if (prevRange) {
    try {
      previous = await load(prevRange.from, prevRange.to);
    } catch {
      previous = "error";
    }
  }
  const prev = previous !== null && previous !== "error" ? previous : null;
  const compareNote =
    prevRange === null
      ? NO_COMPARE_RANGE_NOTE
      : previous === "error"
        ? "No se pudo cargar el periodo anterior para comparar."
        : null;
  const vs = (current: number, before: (r: ProfitReport) => number): ProfitDelta | null =>
    prev ? compareProfit(current, before(prev), prev.orders, m) : null;
  const incompleteCompare = prev ? hasIncompleteCosts(report, prev) : false;
  const base = `/admin/${ctx.store.handle}`;
  const csvError = profitCsvErrorMessage(sp.csv);
  const withCost = revenueWithCost(report);
  const canOrders = hasPermission(ctx, "orders.read");
  const canEditProducts =
    hasPermission(ctx, "products.read") && hasPermission(ctx, "products.update");
  const coverage = profitCoverage(report);
  const missingNote = missingCostNote(report);
  const shippingNote = missingShippingNote(report);
  const productCostNote = missingProductCostNote(report);
  const net = netProfitView(report);
  // MM-008: con la comisión real, la tarjeta dice cuántos pagos son reales.
  const realFees = await panelFlagEnabled(supabase, ctx.store.id, "real_payment_fees");
  const feeSource = realFees ? feeSourceNote(report) : null;
  const allFeesReal =
    realFees && report.payments_with_estimated_fee === 0 && report.payments_with_actual_fee > 0;
  // La comisión es un ajuste de la tienda (store.update); el reporte ya exige ver costos.
  const canEditFee = hasPermission(ctx, "store.update");
  const feeForm = canEditFee ? (
    <PaymentFeeForm
      storeHandle={ctx.store.handle}
      percent={bpsToInput(report.payment_fee_bps)}
      fixed={centsToInput(report.payment_fee_fixed)}
    />
  ) : null;
  // Margen de seguridad (MM-006): solo con su interruptor. Si la lectura falla se
  // dice, nunca se esconde la sección ni se muestra una lista vacía engañosa.
  let safety: { report: SafetyMarginReport } | { error: true } | null = null;
  if (await panelFlagEnabled(supabase, ctx.store.id, "safety_margin")) {
    try {
      safety = {
        report: safetyMarginReportSchema.parse(
          await callRpc(supabase, "safety_margin_report", { p_store_id: ctx.store.id }),
        ),
      };
    } catch {
      safety = { error: true };
    }
  }
  const canReactivate = hasPermission(ctx, "products.publish");
  // MM-015 B2: productos con pérdida o margen bajo del mismo rango. Si falla, la
  // sección lo dice; el reporte de arriba sigue.
  let atRisk: ProductsAtRisk | "error";
  try {
    atRisk = productsAtRiskSchema.parse(
      await callRpc(supabase, "profit_products_at_risk", {
        p_store_id: ctx.store.id,
        p_from: report.from,
        p_to: report.to,
      }),
    );
  } catch {
    atRisk = "error";
  }
  // MM-009: la utilidad por canal vive en su propia página, solo con su interruptor.
  const byChannel = await panelFlagEnabled(supabase, ctx.store.id, "profit_by_channel");
  // Sin costo completo, el aviso va arriba de las tarjetas y no en la lista gris del final.
  const notes = profitNotes(report, { includeMissingCost: coverage.state === "full" });
  const productsLink = canEditProducts ? (
    <Link href={`${base}/productos`} className="font-medium underline">
      Ir a tus productos para capturar el costo
    </Link>
  ) : null;

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-xl font-semibold">Rentabilidad</h1>
          <p className="text-sm text-fg-muted">
            Pedidos pagados del {dayLabel(report.from)} al {dayLabel(report.to)}.
          </p>
          <p className="text-sm">
            <Link href={`${base}/rentabilidad/mensual`} className="font-medium underline">
              Ver mes a mes
            </Link>
          </p>
          {byChannel && (
            <p className="text-sm">
              <Link
                href={`${base}/rentabilidad/canales${rangeKey === "30" ? "" : `?rango=${rangeKey}`}`}
                className="font-medium underline"
              >
                Ver utilidad por canal
              </Link>
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <nav aria-label="Periodo" className="flex gap-1 text-sm">
            {Object.entries(PROFIT_RANGES).map(([key, r]) => (
              <Link
                key={key}
                href={`${base}/rentabilidad?rango=${key}`}
                aria-current={key === rangeKey ? "page" : undefined}
                className={`inline-flex min-h-11 items-center rounded-md border px-3 py-1 md:min-h-0 ${key === rangeKey ? "border-fg font-medium" : "border-border"}`}
              >
                {r.label}
              </Link>
            ))}
          </nav>
          {/* MM-013: la descarga usa el mismo rango que se ve en pantalla. */}
          <a
            href={profitCsvHref(base, "pedidos", report.from, report.to)}
            className="inline-flex min-h-11 items-center rounded-md border border-border px-3 py-1 text-sm font-medium md:min-h-0"
          >
            Descargar CSV
          </a>
        </div>
      </header>
      {compareNote && report.orders > 0 && (
        <p className="text-[13px] text-fg-muted">{compareNote}</p>
      )}
      {csvError && (
        <p role="alert" className="rounded-md border border-fg p-4 text-sm">
          {csvError}
        </p>
      )}

      {report.orders === 0 ? (
        <p role="status" className="rounded-md border border-border p-4 text-sm">
          No hay pedidos pagados en este periodo.
        </p>
      ) : (
        <>
          {coverage.state === "none" ? (
            <div role="status" className="space-y-2 rounded-md border border-fg p-4 text-sm">
              <p className="font-semibold">Todavía no se puede calcular tu utilidad.</p>
              <p>
                Ningún producto vendido en este periodo tiene su costo capturado. Cuando captures
                cuánto te cuesta cada producto, aquí verás cuánto ganas.
              </p>
              {productsLink && <p>{productsLink}</p>}
            </div>
          ) : coverage.state === "partial" && missingNote ? (
            <div role="status" className="space-y-2 rounded-md border border-fg p-4 text-sm">
              <p>{missingNote}</p>
              {productsLink && <p>{productsLink}</p>}
            </div>
          ) : null}

          <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {coverage.state !== "none" && (
              <>
                <div className="rounded-md border border-fg p-4">
                  <dt className="text-[13px] text-fg-muted">Utilidad</dt>
                  <dd className="mt-1 text-xl font-semibold tabular-nums">{m(report.profit)}</dd>
                  <CompareLine
                    delta={vs(report.profit, (r) => r.profit)}
                    note={incompleteCompare ? INCOMPLETE_COMPARE_NOTE : null}
                  />
                  {coverage.state === "partial" && (
                    <dd className="mt-1 text-[13px] text-fg-muted">
                      Calculada sobre el {coveredPctLabel(coverage.coveredPct)} de tus ventas; el
                      resto no tiene costo.
                    </dd>
                  )}
                </div>
                <div className="rounded-md border border-border p-4">
                  <dt className="text-[13px] text-fg-muted">Margen</dt>
                  <dd className="mt-1 text-xl font-semibold tabular-nums">
                    {marginLabel(report.profit, withCost)}
                  </dd>
                  {coverage.state === "partial" && (
                    <dd className="mt-1 text-[13px] text-fg-muted">Sobre la venta con costo.</dd>
                  )}
                </div>
              </>
            )}
            <div className="rounded-md border border-border p-4">
              <dt className="text-[13px] text-fg-muted">Venta de productos</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">{m(report.revenue)}</dd>
              <CompareLine delta={vs(report.revenue, (r) => r.revenue)} />
            </div>
            {coverage.state !== "none" && (
              <div className="rounded-md border border-border p-4">
                <dt className="text-[13px] text-fg-muted">Costo de lo vendido</dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums">{m(report.cost)}</dd>
                {coverage.state === "partial" && (
                  <dd className="mt-1 text-[13px] text-fg-muted">
                    Solo de lo que tiene costo capturado.
                  </dd>
                )}
              </div>
            )}
          </dl>

          <section aria-labelledby="neta" className="space-y-3">
            <h2 id="neta" className="font-semibold">
              Utilidad neta
            </h2>
            {(shippingNote || productCostNote) && (
              <div role="status" className="space-y-2 rounded-md border border-fg p-4 text-sm">
                {shippingNote && <p>{shippingNote}</p>}
                {productCostNote && <p>{productCostNote}</p>}
                {canOrders && (
                  <p>
                    <Link href={`${base}/pedidos`} className="font-medium underline">
                      Ir a tus pedidos para capturar el costo de envío
                    </Link>
                  </p>
                )}
              </div>
            )}
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-3">
              <div className="rounded-md border border-border p-4">
                <dt className="text-[13px] text-fg-muted">
                  {realFees ? "Comisiones" : "Comisiones (estimadas)"}
                </dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums">{m(net.paymentFees)}</dd>
                <CompareLine delta={vs(net.paymentFees, (r) => netProfitView(r).paymentFees)} />
                {feeSource && <dd className="mt-1 text-[13px] text-fg-muted">{feeSource}</dd>}
                {!allFeesReal && (
                  <dd className="mt-1 text-[13px] text-fg-muted">
                    {report.payment_fee_configured
                      ? `${realFees ? "Estimada: " : ""}${bpsLabel(report.payment_fee_bps)} + ${m(report.payment_fee_fixed)} por pago.`
                      : "Sin configurar: escribe abajo lo que te cobra tu medio de pago."}
                  </dd>
                )}
              </div>
              <div className="rounded-md border border-border p-4">
                <dt className="text-[13px] text-fg-muted">Envío (costo real)</dt>
                <dd className="mt-1 text-xl font-semibold tabular-nums">{m(net.shippingCost)}</dd>
                <dd className="mt-1 text-[13px] text-fg-muted">
                  Cobraste {m(net.shippingChargedNet)} de envío, sin impuesto.
                </dd>
              </div>
              {coverage.state !== "none" && (
                <div className="rounded-md border border-fg p-4">
                  <dt className="text-[13px] text-fg-muted">Utilidad neta</dt>
                  <dd className="mt-1 text-xl font-semibold tabular-nums">
                    {m(report.net_profit)}
                  </dd>
                  <CompareLine
                    delta={vs(report.net_profit, (r) => r.net_profit)}
                    note={incompleteCompare ? INCOMPLETE_COMPARE_NOTE : null}
                  />
                  {!report.net_profit_complete && (
                    <dd className="mt-1 text-[13px] text-fg-muted">
                      Incompleta: solo suma los pedidos con todos sus costos capturados.
                    </dd>
                  )}
                </div>
              )}
            </dl>
            {net.partial && (
              <p className="text-[13px] text-fg-muted">
                {netBasisLabel(net.orders)} La utilidad de esos pedidos es {m(net.profit)}.
              </p>
            )}
            <p className="max-w-prose text-[13px] text-fg-muted">
              Utilidad neta = utilidad − comisiones − costo real del envío + envío cobrado sin
              impuesto. La comisión es una estimación con el porcentaje que tú indicas; el costo de
              envío es el que capturas en cada pedido.
            </p>
          </section>

          <section aria-labelledby="como" className="space-y-2 text-sm">
            <h2 id="como" className="font-semibold">
              Cómo sale la cuenta
            </h2>
            {coverage.state === "none" ? (
              <p>
                La utilidad es tu venta menos lo que te costó lo vendido. Sin costos capturados
                todavía no hay cuenta que hacer: tu venta de productos fue de {m(report.revenue)}.
              </p>
            ) : (
              <dl className="max-w-md space-y-1 tabular-nums">
                <div className="flex justify-between gap-4">
                  <dt>Venta de productos con costo (sin impuestos ni envío)</dt>
                  <dd>{m(withCost)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Menos costo de lo vendido</dt>
                  <dd>−{m(report.cost)}</dd>
                </div>
                <div className="flex justify-between gap-4">
                  <dt>Menos otros reembolsos</dt>
                  <dd>−{m(report.other_refunds)}</dd>
                </div>
                <div className="flex justify-between gap-4 border-t border-border pt-1 font-medium">
                  <dt>Utilidad</dt>
                  <dd>{m(report.profit)}</dd>
                </div>
              </dl>
            )}
            <ul className="list-disc space-y-1 pl-5 text-fg-muted">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </section>

          <ProductsAtRiskSection
            data={atRisk}
            money={m}
            productHref={
              hasPermission(ctx, "products.read") ? (id) => `${base}/productos/${id}` : null
            }
          />

          <section aria-labelledby="por-producto" className="space-y-2">
            <h2 id="por-producto" className="font-semibold">
              Por producto
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-[13px] text-fg-muted">
                    <th scope="col" className="py-2 pr-4 font-normal">
                      Producto
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Unidades
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Venta
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Costo
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Utilidad
                    </th>
                    <th scope="col" className="py-2 text-right font-normal">
                      Margen
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.products.map((p) => (
                    <tr key={p.product_id ?? p.title} className="border-b border-border">
                      <th scope="row" className="py-2 pr-4 text-left font-normal">
                        {p.title}
                      </th>
                      <td className="py-2 pr-4 text-right tabular-nums">{p.units}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{m(p.revenue)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">
                        {p.cost === null ? "Sin costo" : m(p.cost)}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">
                        {p.profit === null ? "—" : m(p.profit)}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {marginLabel(p.profit, p.revenue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section aria-labelledby="por-pedido" className="space-y-2">
            <h2 id="por-pedido" className="font-semibold">
              Por pedido (los 50 más recientes)
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-[13px] text-fg-muted">
                    <th scope="col" className="py-2 pr-4 font-normal">
                      Pedido
                    </th>
                    <th scope="col" className="py-2 pr-4 font-normal">
                      Pagado
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Venta
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Costo
                    </th>
                    <th scope="col" className="py-2 pr-4 text-right font-normal">
                      Utilidad
                    </th>
                    <th scope="col" className="py-2 text-right font-normal">
                      Neta
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {report.order_rows.map((o) => (
                    <tr key={o.order_id} className="border-b border-border">
                      <th scope="row" className="py-2 pr-4 text-left font-normal">
                        {canOrders ? (
                          <Link href={`${base}/pedidos/${o.order_id}`} className="underline">
                            {o.number}
                          </Link>
                        ) : (
                          o.number
                        )}
                      </th>
                      <td className="py-2 pr-4">{dayLabel(o.paid_at)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">{m(o.revenue)}</td>
                      <td className="py-2 pr-4 text-right tabular-nums">
                        {orderCostLabel(o) ?? m(o.cost)}
                      </td>
                      <td className="py-2 pr-4 text-right tabular-nums">
                        {o.profit === null ? "Falta costo" : m(o.profit)}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {o.net_profit !== null
                          ? m(o.net_profit)
                          : o.profit === null
                            ? "Falta costo"
                            : "Falta envío"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}

      {feeForm && (
        <section aria-labelledby="comision" className="space-y-2">
          <h2 id="comision" className="font-semibold">
            Comisión de tu medio de pago
          </h2>
          <p className="max-w-prose text-sm text-fg-muted">
            Lo que te cobra tu pasarela por cada pago (por ejemplo, 3.6 % + $4.00). Se usa para
            estimar las comisiones; los pagos manuales (efectivo o transferencia) no la llevan.
          </p>
          {feeForm}
        </section>
      )}
      {safety && (
        <section aria-labelledby="margen" className="space-y-3">
          <h2 id="margen" className="font-semibold">
            Margen de seguridad
          </h2>
          <p className="max-w-prose text-sm text-fg-muted">
            Cada día revisamos el margen de tus productos a la venta con su costo (sin el impuesto
            del precio). Si alguno queda por debajo del mínimo, te avisamos aquí; con «Pausar
            automáticamente» también deja de verse en tu tienda. Nunca lo reactivamos solos.
          </p>
          {"error" in safety ? (
            <p role="alert" className="rounded-md border border-fg p-4 text-sm">
              No pudimos cargar el margen de seguridad. Recarga la página en un momento.
            </p>
          ) : (
            <>
              {canEditFee ? (
                <SafetyMarginForm
                  storeHandle={ctx.store.handle}
                  percent={
                    safety.report.min_margin_bps === null
                      ? ""
                      : bpsToInput(safety.report.min_margin_bps)
                  }
                  autoPause={safety.report.auto_pause}
                />
              ) : (
                <p className="text-sm">
                  {safety.report.min_margin_bps === null
                    ? "Todavía no hay un margen mínimo configurado."
                    : `Margen mínimo: ${signedBpsLabel(safety.report.min_margin_bps)}${safety.report.auto_pause ? ", con pausa automática" : ", solo aviso"}.`}
                </p>
              )}
              {!safety.report.configured ? (
                <p role="status" className="rounded-md border border-border p-4 text-sm">
                  Configura un margen mínimo para empezar a revisar tus productos.
                </p>
              ) : null}
              {withoutCostNote(safety.report.variants_without_cost) && (
                <p role="status" className="text-sm text-fg-muted">
                  {withoutCostNote(safety.report.variants_without_cost)}
                </p>
              )}
              <ReactivatedNotice>
                <h3 className="text-sm font-semibold">Productos bajo el margen mínimo</h3>
                {safety.report.items.length === 0 ? (
                  <p className="text-sm text-fg-muted">
                    {safety.report.configured
                      ? "Ninguno: todos los productos revisados están sobre el margen mínimo."
                      : "Sin revisar todavía."}
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full min-w-[40rem] text-sm">
                      <caption className="sr-only">Productos bajo el margen mínimo</caption>
                      <thead>
                        <tr className="border-b border-border text-left">
                          <th scope="col" className="py-2 pr-3 font-medium">
                            Producto
                          </th>
                          <th scope="col" className="py-2 pr-3 text-right font-medium">
                            Costo
                          </th>
                          <th scope="col" className="py-2 pr-3 text-right font-medium">
                            Precio
                          </th>
                          <th scope="col" className="py-2 pr-3 text-right font-medium">
                            Margen
                          </th>
                          <th scope="col" className="py-2 pr-3 font-medium">
                            Motivo
                          </th>
                          <th scope="col" className="py-2 font-medium">
                            <span className="sr-only">Acción</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {safety.report.items.map((item) => (
                          <tr key={item.id} className="border-b border-border align-top">
                            <td className="py-2 pr-3">
                              <span className="font-medium">{item.product_title}</span>
                              {item.sku && (
                                <span className="block text-xs text-fg-muted">{item.sku}</span>
                              )}
                              <span className="block text-xs text-fg-muted">
                                {SAFETY_ACTION_LABELS[item.action]}
                              </span>
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums">
                              {m(item.unit_cost)}
                            </td>
                            <td className="py-2 pr-3 text-right tabular-nums">{m(item.price)}</td>
                            <td className="py-2 pr-3 text-right tabular-nums">
                              {signedBpsLabel(item.margin_bps)}
                              <span className="block text-xs text-fg-muted">
                                mínimo {signedBpsLabel(item.min_margin_bps)}
                              </span>
                            </td>
                            <td className="py-2 pr-3">{SAFETY_REASON_LABELS[item.reason]}</td>
                            <td className="py-2">
                              {canReactivate ? (
                                <ReactivateProductButton
                                  storeHandle={ctx.store.handle}
                                  productId={item.product_id}
                                  title={item.product_title}
                                />
                              ) : null}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </ReactivatedNotice>
            </>
          )}
        </section>
      )}
    </section>
  );
}

/** Línea «vs. periodo anterior» de una tarjeta: flecha y texto, no solo color. */
function CompareLine({ delta, note }: { delta: ProfitDelta | null; note?: string | null }) {
  if (!delta) return null;
  return (
    <dd className="mt-1 text-[13px] text-fg-muted">
      <span>{delta.text}</span>
      {delta.kind !== "no_previous" && note && <span className="block">{note}</span>}
    </dd>
  );
}
