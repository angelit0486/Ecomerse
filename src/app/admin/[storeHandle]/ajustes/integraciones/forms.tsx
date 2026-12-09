"use client";

import { createContext, type ReactNode, useContext, useState, useTransition } from "react";

import { API_SCOPE_OPTIONS, WEBHOOK_EVENT_OPTIONS } from "@/lib/integrations/validate";
import { Button } from "@/ui/primitives/button";
import { useSafeActionState } from "@/ui/use-safe-action-state";

import { FormFeedback } from "../../_shared/form-feedback";
import {
  createApiKey,
  createWebhookEndpoint,
  retryWebhookDelivery,
  revokeApiKey,
  rotateWebhookSecret,
  setWebhookEndpointActive,
  type IntegrationState,
} from "./actions";

const inputClass =
  "h-11 md:h-9 rounded-[var(--radius-control)] border border-control bg-surface px-2 text-sm";

/** Valor que se muestra una sola vez, con botón de copiar. */
function RevealOnce({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="space-y-2 rounded-md border border-warning p-3" role="status">
      <p className="text-sm font-medium">{label}</p>
      <code
        data-testid="reveal-once"
        className="block break-all rounded border border-border p-2 text-sm"
      >
        {value}
      </code>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        onClick={() => {
          navigator.clipboard?.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          );
        }}
      >
        {copied ? "Copiada" : "Copiar"}
      </Button>
    </div>
  );
}

export function CreateKeyForm({ storeHandle }: { storeHandle: string }) {
  const [state, action, pending] = useSafeActionState<IntegrationState, FormData>(
    createApiKey.bind(null, storeHandle),
    {},
  );
  return (
    <form action={action} className="space-y-3 rounded-md border border-border p-4">
      <h3 className="font-semibold">Nueva llave</h3>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Nombre
        <input
          name="name"
          required
          maxLength={80}
          defaultValue={state.values?.name ?? ""}
          placeholder="Por ejemplo: ERP del almacén"
          aria-invalid={state.fields?.name ? true : undefined}
          className={inputClass}
        />
      </label>
      <fieldset className="space-y-1 text-sm">
        <legend className="font-medium">Qué puede leer</legend>
        {API_SCOPE_OPTIONS.map((o) => (
          <label key={o.value} className="flex items-center gap-2">
            <input type="checkbox" name="scopes" value={o.value} defaultChecked />
            {o.label}
          </label>
        ))}
      </fieldset>
      <Button type="submit" disabled={pending}>
        {pending ? "Creando…" : "Crear llave"}
      </Button>
      <FormFeedback state={state} />
      {state.reveal ? (
        <RevealOnce label="Tu llave (se muestra una sola vez)" value={state.reveal} />
      ) : null}
    </form>
  );
}

export function RevokeKeyButton({
  storeHandle,
  keyId,
  name,
}: {
  storeHandle: string;
  keyId: string;
  name: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useSafeActionState<IntegrationState, FormData>(
    revokeApiKey.bind(null, storeHandle, keyId),
    {},
  );
  if (!confirming)
    return (
      <Button type="button" size="sm" variant="secondary" onClick={() => setConfirming(true)}>
        Revocar
      </Button>
    );
  return (
    <form action={action} className="flex flex-wrap items-center gap-2">
      <span className="text-sm">¿Revocar «{name}»? Deja de funcionar de inmediato.</span>
      <Button
        type="submit"
        size="sm"
        variant="danger"
        disabled={pending}
        aria-label={`Confirmar revocar ${name}`}
      >
        Sí, revocar
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
        Cancelar
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

export function CreateEndpointForm({ storeHandle }: { storeHandle: string }) {
  const [state, action, pending] = useSafeActionState<IntegrationState, FormData>(
    createWebhookEndpoint.bind(null, storeHandle),
    {},
  );
  return (
    <form action={action} className="space-y-3 rounded-md border border-border p-4">
      <h3 className="font-semibold">Nuevo destino de webhook</h3>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Dirección (https)
        <input
          name="url"
          type="url"
          required
          maxLength={500}
          defaultValue={state.values?.url ?? ""}
          placeholder="https://ejemplo.com/pruva/webhook"
          aria-invalid={state.fields?.url ? true : undefined}
          className={inputClass}
        />
      </label>
      <fieldset className="space-y-1 text-sm">
        <legend className="font-medium">Eventos</legend>
        {WEBHOOK_EVENT_OPTIONS.map((o) => (
          <label key={o.value} className="flex items-center gap-2">
            <input type="checkbox" name="events" value={o.value} defaultChecked />
            {o.label}
          </label>
        ))}
      </fieldset>
      <Button type="submit" disabled={pending}>
        {pending ? "Creando…" : "Crear destino"}
      </Button>
      <FormFeedback state={state} />
      {state.reveal ? (
        <RevealOnce label="Secreto de firma (se muestra una sola vez)" value={state.reveal} />
      ) : null}
    </form>
  );
}

export function EndpointActiveButton({
  storeHandle,
  endpointId,
  active,
}: {
  storeHandle: string;
  endpointId: string;
  active: boolean;
}) {
  const [state, action, pending] = useSafeActionState<IntegrationState, FormData>(
    setWebhookEndpointActive.bind(null, storeHandle, endpointId, !active),
    {},
  );
  return (
    <form action={action} className="flex items-center gap-2">
      <Button type="submit" size="sm" variant="secondary" disabled={pending}>
        {active ? "Pausar" : "Activar"}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

export function RotateSecretButton({
  storeHandle,
  endpointId,
  url,
}: {
  storeHandle: string;
  endpointId: string;
  url: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [state, action, pending] = useSafeActionState<IntegrationState, FormData>(
    rotateWebhookSecret.bind(null, storeHandle, endpointId),
    {},
  );
  if (state.reveal)
    return (
      <div className="w-full space-y-2">
        <FormFeedback state={state} />
        <RevealOnce label="Secreto de firma nuevo (se muestra una sola vez)" value={state.reveal} />
      </div>
    );
  if (!confirming)
    return (
      <Button type="button" size="sm" variant="secondary" onClick={() => setConfirming(true)}>
        Rotar secreto
      </Button>
    );
  return (
    <form action={action} className="flex w-full flex-wrap items-center gap-2">
      <span className="text-sm">
        ¿Rotar el secreto de {url}? El anterior deja de firmar las entregas de inmediato.
      </span>
      <Button
        type="submit"
        size="sm"
        variant="danger"
        disabled={pending}
        aria-label={`Confirmar rotar el secreto de ${url}`}
      >
        Sí, rotar
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={() => setConfirming(false)}>
        Cancelar
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/**
 * Al reintentar, la entrega pasa a «En espera» y su fila ya no tiene botón: el
 * resultado vive fuera de la fila para que no desaparezca (mismo patrón que
 * «Reactivar» en Rentabilidad).
 */
type Notice = { ok: boolean; text: string } | null;
const RetryNoticeContext = createContext<(notice: Notice) => void>(() => undefined);

export function RetryNotice({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice>(null);
  return (
    <RetryNoticeContext.Provider value={setNotice}>
      <p role="status" className="text-sm empty:hidden">
        {notice?.ok ? notice.text : ""}
      </p>
      {notice && !notice.ok ? (
        <p role="alert" className="text-sm text-danger">
          {notice.text}
        </p>
      ) : null}
      {children}
    </RetryNoticeContext.Provider>
  );
}

export function RetryDeliveryButton({
  storeHandle,
  deliveryId,
}: {
  storeHandle: string;
  deliveryId: string;
}) {
  const report = useContext(RetryNoticeContext);
  const [pending, startTransition] = useTransition();
  const failed = "No se pudo reintentar. Intenta de nuevo.";
  return (
    <Button
      type="button"
      size="sm"
      variant="secondary"
      loading={pending}
      onClick={() =>
        startTransition(async () => {
          report(null);
          let result: IntegrationState;
          try {
            result = await retryWebhookDelivery(storeHandle, deliveryId, {});
          } catch {
            result = { error: failed };
          }
          report(
            result.ok
              ? { ok: true, text: result.message ?? "Reintento en cola." }
              : { ok: false, text: result.error ?? failed },
          );
        })
      }
    >
      Reintentar
    </Button>
  );
}
