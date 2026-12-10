import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { formatMoney } from "@/lib/money/format";
import {
  barWidths,
  MONTHLY_EMPTY,
  MONTHLY_INCOMPLETE_NOTE,
  type MonthlyRow,
  monthlyRows,
  PARTIAL_COMPARE_FAILED,
  type PartialPrevious,
  partialPreviousRange,
  profitMonthlySchema,
} from "@/lib/profit/monthly";
import { profitReportSchema } from "@/lib/profit/report";
import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { callRpc } from "@/server/db/rpc";
import { createSupabaseServerClient } from "@/server/supabase/server";

import { panelFlagEnabled } from "../../_shared/panel-flags";

export const metadata: Metadata = { title: "Utilidad mes a mes" };

/** Meses que muestra la página: el año más reciente, con el mes en curso. */
const MONTHS = 12;

/**
 * Utilidad mes a mes (MM-016 B2, interruptor profit_report). Cada mes es el
 * mismo `profit_report` de ese rango (`public.profit_monthly`): los números
 * coinciden con Rentabilidad por construcción.
 */
export default async function ProfitMonthlyPage({
  params,
}: {
  params: Promise<{ storeHandle: string }>;
}) {
  const { storeHandle } = await params;
  const ctx = await getStoreContextForPage(storeHandle);
  if (!hasPermission(ctx, "analytics.read") || !hasPermission(ctx, "products.cost.read")) {
    notFound();
  }
  const supabase = await createSupabaseServerClient();
  if (!(await panelFlagEnabled(supabase, ctx.store.id, "profit_report"))) notFound();

  const base = `/admin/${ctx.store.handle}/rentabilidad`;
  const m = (cents: number) => formatMoney(cents, ctx.store.currency);
  // La utilidad negativa lleva «−» y la palabra «pérdida»: no depende del color.
  const signed = (cents: number) => (cents < 0 ? `−${m(-cents)} (pérdida)` : m(cents));

  let rows: MonthlyRow[] | null = null;
  try {
    const data = profitMonthlySchema.parse(
      await callRpc(supabase, "profit_monthly", { p_store_id: ctx.store.id, p_months: MONTHS }),
    );
    // MM-017 A.4: el mes en curso se compara contra los mismos días del mes
    // anterior (un mes completo contra unos días siempre «baja»). Si esa lectura
    // falla, solo esa celda queda en «—»; la tabla se muestra igual.
    let partial: PartialPrevious | undefined;
    const idx = data.months.findIndex((x) => x.in_progress);
    const cur = idx > 0 ? data.months[idx]! : null;
    if (cur && cur.report.orders > 0) {
      const range = partialPreviousRange(cur.from, cur.to);
      try {
        const prev = profitReportSchema.parse(
          await callRpc(supabase, "profit_report", {
            p_store_id: ctx.store.id,
            p_from: range.from,
            p_to: range.to,
          }),
        );
        partial = { days: range.days, report: prev };
      } catch {
        partial = { days: range.days, report: null };
      }
    }
    rows = monthlyRows(data, m, partial);
  } catch {
    rows = null;
  }

  const header = (
    <header className="space-y-1">
      <p className="text-sm">
        <Link href={base} className="font-medium underline">
          Rentabilidad
        </Link>
      </p>
      <h1 className="text-xl font-semibold">Utilidad mes a mes</h1>
      <p className="text-sm text-fg-muted">
        Los últimos {MONTHS} meses, en la zona horaria de la tienda. Cada mes usa la misma cuenta
        que Rentabilidad.
      </p>
    </header>
  );

  if (rows === null) {
    return (
      <section className="space-y-6">
        {header}
        <p role="alert" className="rounded-md border border-fg p-4 text-sm">
          No se pudo cargar la utilidad mes a mes. Vuelve a intentarlo en unos minutos.
        </p>
      </section>
    );
  }

  if (rows.every((r) => r.orders === 0)) {
    return (
      <section className="space-y-6">
        {header}
        <p className="rounded-md border border-border p-6 text-sm">{MONTHLY_EMPTY}.</p>
      </section>
    );
  }

  const current = rows.find((r) => r.inProgress);
  const widths = barWidths(rows.map((r) => r.netProfit));
  const incomplete = rows.some((r) => r.incomplete);

  return (
    <section className="space-y-6">
      {header}
      {current && (
        <p className="text-sm text-fg-muted">
          Mes en curso: lleva {current.days} {current.days === 1 ? "día" : "días"}.
        </p>
      )}

      <div className="overflow-x-auto">
        <table className="w-full min-w-[44rem] text-sm">
          <thead>
            <tr className="border-b border-border text-left">
              <th scope="col" className="py-2 pr-3 font-medium">
                Mes
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Pedidos
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Ingresos
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Utilidad
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Comisiones
              </th>
              <th scope="col" className="py-2 pr-3 text-right font-medium">
                Utilidad neta
              </th>
              <th scope="col" className="py-2 font-medium">
                vs. mes anterior
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.month} className="border-b border-border">
                <th scope="row" className="py-2 pr-3 text-left font-medium">
                  {r.label}
                  {r.inProgress && <span className="font-normal text-fg-muted"> (en curso)</span>}
                </th>
                {r.orders === 0 ? (
                  <td colSpan={5} className="py-2 pr-3 text-right text-fg-muted">
                    Sin pedidos
                  </td>
                ) : (
                  <>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.orders}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.revenue}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.profit}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{r.fees}</td>
                    <td className="py-2 pr-3 text-right font-medium tabular-nums">
                      {signed(r.netProfit)}
                    </td>
                  </>
                )}
                <td className="py-2 text-fg-muted">{r.vsPrevious ? r.vsPrevious.text : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {incomplete && <p className="text-[13px] text-fg-muted">{MONTHLY_INCOMPLETE_NOTE}.</p>}
      {rows.some((r) => r.previousUnavailable) && (
        <p role="status" className="text-[13px] text-fg-muted">
          {PARTIAL_COMPARE_FAILED}.
        </p>
      )}

      {/* Las barras repiten la columna «Utilidad neta»: el dato siempre está en la tabla. */}
      <div aria-hidden="true" className="space-y-1">
        {rows.map((r, i) => (
          <div key={r.month} className="flex items-center gap-2 text-xs">
            <span className="w-28 shrink-0 text-fg-muted">{r.label}</span>
            {/* SVG y no `style`: la CSP no permite estilos en línea. */}
            <svg
              viewBox="0 0 100 6"
              preserveAspectRatio="none"
              className="h-3 min-w-0 flex-1"
              data-bar-width={widths[i]}
            >
              <rect width="100" height="6" className="fill-border" />
              <rect
                width={widths[i]}
                height="6"
                className={r.netProfit < 0 ? "fill-fg-muted" : "fill-fg"}
              />
            </svg>
            <span className="w-28 shrink-0 text-right tabular-nums">
              {r.orders === 0 ? "—" : r.netProfit < 0 ? `−${m(-r.netProfit)}` : r.net}
            </span>
          </div>
        ))}
      </div>
    </section>
  );
}
