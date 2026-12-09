import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { formatMoney } from "@/lib/money/format";
import {
  channelLabel,
  type ChannelRow,
  excludedOrdersNote,
  netBasisLabel,
  type ProfitByChannel,
  profitByChannelSchema,
} from "@/lib/profit/channel";
import { compareProfit, NO_COMPARE_RANGE_NOTE, previousProfitPeriod } from "@/lib/profit/compare";
import { profitCsvErrorMessage, profitCsvHref } from "@/lib/profit/export";
import { minusDays, PROFIT_RANGES } from "@/lib/profit/report";
import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { callRpc } from "@/server/db/rpc";
import { createSupabaseServerClient } from "@/server/supabase/server";

import { panelFlagEnabled } from "../../_shared/panel-flags";

export const metadata: Metadata = { title: "Utilidad por canal" };

const dayLabel = (iso: string) =>
  new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString("es-MX", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/**
 * Utilidad por canal de venta (interruptores profit_report y profit_by_channel,
 * MM-009). Todo el cálculo vive en `public.profit_by_channel()`, con la misma
 * cuenta que la utilidad neta del reporte.
 */
export default async function ProfitByChannelPage({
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
  const [reportOn, channelOn] = await Promise.all([
    panelFlagEnabled(supabase, ctx.store.id, "profit_report"),
    panelFlagEnabled(supabase, ctx.store.id, "profit_by_channel"),
  ]);
  if (!reportOn || !channelOn) notFound();

  const rangeKey = sp.rango && PROFIT_RANGES[sp.rango] ? sp.rango : "30";
  const load = async (from: string | null, to: string | null) =>
    profitByChannelSchema.parse(
      await callRpc(supabase, "profit_by_channel", {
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
  const base = `/admin/${ctx.store.handle}/rentabilidad`;
  const excluded = excludedOrdersNote(report.total);
  const csvError = profitCsvErrorMessage(sp.csv);
  // MM-014 B1: utilidad neta de cada canal contra los mismos días justo antes.
  const prevRange = previousProfitPeriod(report);
  let previous: ProfitByChannel | null = null;
  let previousFailed = false;
  if (prevRange) {
    try {
      previous = await load(prevRange.from, prevRange.to);
    } catch {
      previousFailed = true;
    }
  }
  const compareNote =
    prevRange === null
      ? NO_COMPARE_RANGE_NOTE
      : previousFailed
        ? "No se pudo cargar el periodo anterior para comparar."
        : null;
  const versus = (r: ChannelRow) => {
    if (!previous) return "—";
    const before =
      r.channel === "total"
        ? previous.total
        : previous.channels.find((c) => c.channel === r.channel);
    // Pedidos de la base de la neta: la comparación es solo de pedidos completos.
    return compareProfit(r.net_profit, before?.net_profit ?? 0, before?.net_orders ?? 0, m).text;
  };

  const cells = (r: ChannelRow) => (
    <>
      <td className="px-3 py-2 text-right tabular-nums">{r.orders}</td>
      <td className="px-3 py-2 text-right tabular-nums">{m(r.revenue)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{m(r.profit)}</td>
      <td className="px-3 py-2 text-right tabular-nums">{m(r.payment_fees)}</td>
      <td className="px-3 py-2 text-right tabular-nums">
        {m(r.shipping_cost - r.shipping_charged_net)}
      </td>
      <td className="px-3 py-2 text-right font-semibold tabular-nums">{m(r.net_profit)}</td>
      <td className="px-3 py-2 text-right text-[13px] tabular-nums">{versus(r)}</td>
    </>
  );

  return (
    <section className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <p className="text-sm">
            <Link href={base} className="underline">
              Rentabilidad
            </Link>
          </p>
          <h1 className="text-xl font-semibold">Utilidad por canal</h1>
          <p className="text-sm text-fg-muted">
            Pedidos pagados del {dayLabel(report.from)} al {dayLabel(report.to)}.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <nav aria-label="Periodo" className="flex gap-1 text-sm">
            {Object.entries(PROFIT_RANGES).map(([key, r]) => (
              <Link
                key={key}
                href={`${base}/canales?rango=${key}`}
                aria-current={key === rangeKey ? "page" : undefined}
                className={`inline-flex min-h-11 items-center rounded-md border px-3 py-1 md:min-h-0 ${key === rangeKey ? "border-fg font-medium" : "border-border"}`}
              >
                {r.label}
              </Link>
            ))}
          </nav>
          <a
            href={profitCsvHref(`/admin/${ctx.store.handle}`, "canales", report.from, report.to)}
            className="inline-flex min-h-11 items-center rounded-md border border-border px-3 py-1 text-sm font-medium md:min-h-0"
          >
            Descargar CSV
          </a>
        </div>
      </header>
      {csvError && (
        <p role="alert" className="rounded-md border border-fg p-4 text-sm">
          {csvError}
        </p>
      )}

      {report.channels.length === 0 ? (
        <p role="status" className="rounded-md border border-border p-4 text-sm">
          No hay ventas pagadas en este periodo.
        </p>
      ) : (
        <>
          {excluded && (
            <p role="status" className="rounded-md border border-fg p-4 text-sm">
              {excluded}
            </p>
          )}
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[48rem] text-sm">
              <caption className="sr-only">Utilidad neta por canal de venta</caption>
              <thead className="text-left text-[13px] text-fg-muted">
                <tr>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Canal
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Pedidos
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Ingresos
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Utilidad (pedidos completos)
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Comisiones
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Envío
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Utilidad neta
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    Utilidad neta vs. anterior (pedidos completos)
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.channels.map((r) => (
                  <tr key={r.channel} className="border-t border-border">
                    <th scope="row" className="px-3 py-2 text-left font-medium">
                      {channelLabel(r.channel)}
                    </th>
                    {cells(r)}
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-fg">
                  <th scope="row" className="px-3 py-2 text-left font-semibold">
                    Total
                  </th>
                  {cells(report.total)}
                </tr>
              </tfoot>
            </table>
          </div>
          <p className="text-[13px] text-fg-muted">
            Los ingresos cuentan todos los pedidos; la utilidad solo los de costos completos.
          </p>
          {compareNote && <p className="text-[13px] text-fg-muted">{compareNote}</p>}
          <p className="text-[13px] text-fg-muted">
            Pedidos e ingresos cuentan todo lo pagado del canal. Utilidad, comisiones, envío (costo
            real menos lo cobrado sin impuesto) y utilidad neta son de los pedidos con todos sus
            costos capturados: {netBasisLabel(report.total.net_orders).toLowerCase()}
          </p>
        </>
      )}
    </section>
  );
}
