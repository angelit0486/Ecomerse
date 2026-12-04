"use client";

import { Button } from "@/ui/primitives/button";

import type { FormState } from "../../_shared/action-state";
import { FormFeedback } from "../../_shared/form-feedback";
import { saveReminders } from "./actions";
import { useSafeActionState } from "@/ui/use-safe-action-state";

/** ADR-075: recordatorios al comprador (vienen encendidos; uno por pedido). */
export function RemindersForm({
  storeHandle,
  paymentReminder,
  reviewReminder,
}: {
  storeHandle: string;
  paymentReminder: boolean;
  reviewReminder: boolean;
}) {
  const [state, action, pending] = useSafeActionState<FormState, FormData>(
    saveReminders.bind(null, storeHandle),
    {},
  );
  const checked = (name: string, fallback: boolean) =>
    state.values ? state.values[name] === "1" : fallback;
  return (
    <form
      action={action}
      className="max-w-lg space-y-3 rounded-lg border border-border p-4"
      aria-labelledby="reminders-title"
    >
      <h2 id="reminders-title" className="text-base font-semibold">
        Recordatorios a tus clientes
      </h2>
      <p className="text-sm text-fg-muted">
        Cada recordatorio se envía una sola vez por pedido y solo si todavía hace falta.
      </p>
      <label className="flex min-h-11 items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="payment_reminder"
          value="1"
          className="mt-1"
          defaultChecked={checked("payment_reminder", paymentReminder)}
        />
        <span>
          <span className="font-medium">Pago pendiente.</span> Si alguien pidió con transferencia o
          pago al recoger y no ha pagado, le recordamos cómo hacerlo 6 horas antes de que el pedido
          se cancele solo.
        </span>
      </label>
      <label className="flex min-h-11 items-start gap-2 text-sm">
        <input
          type="checkbox"
          name="review_reminder"
          value="1"
          className="mt-1"
          defaultChecked={checked("review_reminder", reviewReminder)}
        />
        <span>
          <span className="font-medium">Opinión.</span> 5 días después de que marques un pedido como
          entregado, si el cliente no ha opinado, le pedimos su opinión.
        </span>
      </label>
      <div className="flex items-center gap-3">
        <Button type="submit" loading={pending}>
          Guardar recordatorios
        </Button>
        <FormFeedback state={state} />
      </div>
    </form>
  );
}
