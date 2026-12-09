"use client";

import { Button } from "@/ui/primitives/button";
import { useSafeActionState } from "@/ui/use-safe-action-state";

import type { FormState } from "../_shared/action-state";
import { FormFeedback } from "../_shared/form-feedback";
import { saveProfitFee, saveShippingCost } from "./actions";

const inputClass =
  "h-11 md:h-9 w-32 rounded-[var(--radius-control)] border border-control bg-surface px-2 text-sm tabular-nums";

/** Comisión estimada de la pasarela: porcentaje + monto fijo por pago (MM-005). */
export function PaymentFeeForm({
  storeHandle,
  percent,
  fixed,
}: {
  storeHandle: string;
  /** Valores actuales ya formateados para el input («3.6», «4.00»). */
  percent: string;
  fixed: string;
}) {
  const [state, action, pending] = useSafeActionState<FormState, FormData>(
    saveProfitFee.bind(null, storeHandle),
    {},
  );
  const v = state.values ?? {};
  return (
    <form action={action} className="space-y-2" aria-label="Comisión de tu medio de pago">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Porcentaje por pago
          <span className="flex items-center gap-1">
            <input
              name="fee_percent"
              inputMode="decimal"
              defaultValue={v.fee_percent ?? percent}
              aria-invalid={state.fields?.fee_percent ? true : undefined}
              className={inputClass}
              required
            />
            <span aria-hidden="true">%</span>
          </span>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Monto fijo por pago
          <span className="flex items-center gap-1">
            <span aria-hidden="true">$</span>
            <input
              name="fee_fixed"
              inputMode="decimal"
              defaultValue={v.fee_fixed ?? fixed}
              aria-invalid={state.fields?.fee_fixed ? true : undefined}
              className={inputClass}
            />
          </span>
        </label>
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          Guardar comisión
        </Button>
      </div>
      <FormFeedback state={state} />
    </form>
  );
}

/** Captura del costo real del envío en el detalle del pedido (MM-005). */
export function ShippingCostForm({
  storeHandle,
  orderId,
  cost,
}: {
  storeHandle: string;
  orderId: string;
  /** Costo actual para el input («189.50»), o vacío si no se ha capturado. */
  cost: string;
}) {
  const [state, action, pending] = useSafeActionState<FormState, FormData>(
    saveShippingCost.bind(null, storeHandle, orderId),
    {},
  );
  return (
    <form action={action} className="space-y-2">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Lo que pagaste por enviarlo
          <span className="flex items-center gap-1">
            <span aria-hidden="true">$</span>
            <input
              name="shipping_cost"
              inputMode="decimal"
              defaultValue={state.values?.shipping_cost ?? cost}
              aria-invalid={state.fields?.shipping_cost ? true : undefined}
              className={inputClass}
              required
            />
          </span>
        </label>
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          Guardar costo de envío
        </Button>
      </div>
      <FormFeedback state={state} />
    </form>
  );
}
