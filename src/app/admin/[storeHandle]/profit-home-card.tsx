import Link from "next/link";

import type { CardState } from "@/lib/dashboard/home-insights";
import type { ProfitDelta } from "@/lib/profit/compare";
import { excludedOrdersNote, feeKindNote, type DashboardProfit } from "@/lib/profit/dashboard";

import { CardError } from "./_shared/home-cards";

export interface ProfitHomeData {
  current: DashboardProfit;
  /** null: no se pudo comparar (sin rango anterior o su lectura falló); ver `compareNote`. */
  delta: ProfitDelta | null;
  compareNote: string | null;
  /** «Comparación con pedidos de costos completos» si algún periodo tiene costos incompletos. */
  incompleteNote: string | null;
}

/**
 * Tarjeta «Utilidad neta» de Inicio (MM-015 B1). Mismos permisos e interruptor
 * que Rentabilidad: sin ellos el estado llega como `off`/`forbidden` y la
 * tarjeta no se dibuja. Un fallo se muestra como fallo, nunca como $0.
 */
export function ProfitHomeCard({
  state,
  money,
  reportHref,
  retryHref,
}: {
  state: CardState<ProfitHomeData>;
  money: (cents: number) => string;
  reportHref: string;
  retryHref: string;
}) {
  if (state.status === "off" || state.status === "forbidden") return null;
  return (
    <section aria-labelledby="utilidad" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="utilidad" className="font-semibold">
          Utilidad neta
        </h2>
        <Link
          href={reportHref}
          className="inline-flex min-h-11 items-center text-sm underline md:min-h-0"
        >
          Ver rentabilidad
        </Link>
      </div>
      {state.status === "error" ? (
        <CardError what="tu utilidad neta" retryHref={retryHref} />
      ) : (
        <ProfitBody data={state.data} money={money} />
      )}
    </section>
  );
}

function ProfitBody({ data, money }: { data: ProfitHomeData; money: (c: number) => string }) {
  const { current, delta, compareNote, incompleteNote } = data;
  const excluded = excludedOrdersNote(current);
  if (current.orders === 0) {
    return (
      <p className="rounded-md border border-border p-4 text-sm text-fg-muted">
        Aún no hay pedidos pagados en este periodo. Cuando vendas, aquí verás cuánto te deja después
        de costos, comisiones y envío.
      </p>
    );
  }
  return (
    <div className="rounded-md border border-border p-4">
      <p className="text-xl font-semibold tabular-nums">
        <span data-testid="profit-value" className={current.net_profit < 0 ? "text-danger" : ""}>
          {money(current.net_profit)}
        </span>
      </p>
      <p className="mt-1 text-[13px] text-fg-muted">
        {current.net_orders === 1
          ? "De 1 pedido con todos sus costos."
          : `De ${current.net_orders} pedidos con todos sus costos.`}{" "}
        {feeKindNote(current)}
      </p>
      {delta ? (
        <p className="mt-1 text-[13px] text-fg-muted">
          {delta.text}
          {delta.kind !== "no_previous" && incompleteNote ? (
            <span className="block">{incompleteNote}</span>
          ) : null}
        </p>
      ) : compareNote ? (
        <p className="mt-1 text-[13px] text-fg-muted">{compareNote}</p>
      ) : null}
      {excluded ? <p className="mt-1 text-[13px] text-warning">{excluded}</p> : null}
    </div>
  );
}
