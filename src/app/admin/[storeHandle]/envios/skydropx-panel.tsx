"use client";

import { MX_STATES } from "@/lib/checkout/mx-states";
import { Button } from "@/ui/primitives/button";
import { ConfirmButton } from "@/ui/primitives/confirm-button";
import { Field } from "@/ui/primitives/field";
import { Input } from "@/ui/primitives/input";
import { useSafeActionState } from "@/ui/use-safe-action-state";

import type { FormState } from "../_shared/action-state";
import { FormFeedback } from "../_shared/form-feedback";
import { nativeControl } from "../productos/styles";
import {
  connectSkydropxAccount,
  disconnectSkydropx,
  saveSkydropxCartaPorte,
  saveSkydropxSettings,
  type CarrierSettings,
} from "./skydropx-actions";

const dateFmt = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" });

/**
 * Envíos con Skydropx (ADR-074): conectar la cuenta, decir desde dónde se envía
 * y el paquete típico, y encender la cotización en vivo y las guías automáticas.
 */
export function SkydropxPanel({
  storeHandle,
  settings,
}: {
  storeHandle: string;
  settings: CarrierSettings;
}) {
  return (
    <section aria-labelledby="skydropx" className="space-y-4 rounded-md border border-border p-4">
      <header className="space-y-1">
        <h2 id="skydropx" className="text-base font-semibold">
          Envíos automáticos con Skydropx
        </h2>
        <p className="text-sm text-fg-muted">
          Con tu cuenta de Skydropx, el comprador ve el precio real de cada paquetería al pagar, la
          guía se compra sola cuando se confirma el pago y el pedido se marca enviado y entregado
          con el rastreo. Si Skydropx no responde, el checkout usa tus tarifas fijas de abajo.
        </p>
      </header>
      {!settings.available ? (
        <p role="status" className="rounded-md bg-accent-soft p-3 text-sm">
          La plataforma pausó los envíos con Skydropx por ahora. Tu checkout usa tus tarifas fijas;
          tu configuración se conserva.
        </p>
      ) : null}
      <AccountStatus storeHandle={storeHandle} settings={settings} />
      <SettingsForm storeHandle={storeHandle} settings={settings} />
      {settings.connected ? <CartaPorteForm storeHandle={storeHandle} settings={settings} /> : null}
    </section>
  );
}

function AccountStatus({
  storeHandle,
  settings,
}: {
  storeHandle: string;
  settings: CarrierSettings;
}) {
  const [state, action, pending] = useSafeActionState<FormState, FormData>(
    disconnectSkydropx.bind(null, storeHandle),
    {},
  );
  if (!settings.connected) {
    return (
      <div className="space-y-2">
        <p className="text-sm">
          <strong>Sin conectar.</strong> Pega las llaves de tu cuenta: en Skydropx, entra a
          Conexiones → API y copia el Client ID y el Client Secret.
        </p>
        <ConnectForm storeHandle={storeHandle} environment={settings.environment} />
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <p className="text-sm" role="status">
        <strong>Conectada</strong>
        {settings.environment === "sandbox" ? " en modo de pruebas (sandbox)" : ""}: cuenta que
        termina en <span className="font-mono">{settings.credentials_hint ?? "—"}</span>
        {settings.verified_at
          ? `, verificada el ${dateFmt.format(new Date(settings.verified_at))}.`
          : "."}
      </p>
      <div className="flex flex-wrap items-start gap-3">
        <details className="flex-1 text-sm">
          <summary className="cursor-pointer text-fg-muted">Cambiar llaves</summary>
          <div className="pt-3">
            <ConnectForm storeHandle={storeHandle} environment={settings.environment} />
          </div>
        </details>
        <form action={action} className="flex items-center gap-2">
          <ConfirmButton
            size="sm"
            loading={pending}
            question="¿Desconectar Skydropx?"
            detail="Se borran tus llaves y se apagan la cotización y las guías automáticas. Las guías ya compradas no cambian."
          >
            Desconectar
          </ConfirmButton>
        </form>
      </div>
      <FormFeedback state={state} />
    </div>
  );
}

function ConnectForm({
  storeHandle,
  environment,
}: {
  storeHandle: string;
  environment: CarrierSettings["environment"];
}) {
  const [state, action, pending] = useSafeActionState<FormState, FormData>(
    connectSkydropxAccount.bind(null, storeHandle),
    {},
  );
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2 sm:items-end" noValidate>
      <Field label="Client ID" id="skydropx-client-id" required error={state.fields?.client_id}>
        {(c) => (
          <Input {...c} name="client_id" autoComplete="off" spellCheck={false} maxLength={256} />
        )}
      </Field>
      <Field
        label="Client Secret"
        id="skydropx-client-secret"
        required
        error={state.fields?.client_secret}
      >
        {(c) => (
          <Input
            {...c}
            name="client_secret"
            type="password"
            autoComplete="off"
            spellCheck={false}
            maxLength={256}
          />
        )}
      </Field>
      <Field
        label="Tipo de cuenta"
        id="skydropx-environment"
        hint="Usa «Pruebas» con las llaves de sandbox: cotiza sin comprar guías reales."
      >
        {(c) => (
          <select {...c} name="environment" defaultValue={environment} className={nativeControl}>
            <option value="production">Producción (guías reales)</option>
            <option value="sandbox">Pruebas (sandbox)</option>
          </select>
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending}>
          Conectar cuenta
        </Button>
        <FormFeedback state={state} />
      </div>
      <p className="text-xs text-fg-muted sm:col-span-2">
        Primero comprobamos las llaves con Skydropx; solo si las acepta se guardan, cifradas. Nadie
        del equipo puede volver a verlas.
      </p>
    </form>
  );
}

function SettingsForm({
  storeHandle,
  settings,
}: {
  storeHandle: string;
  settings: CarrierSettings;
}) {
  const [state, action, pending] = useSafeActionState<FormState, FormData>(
    saveSkydropxSettings.bind(null, storeHandle),
    {},
  );
  const o = settings.origin ?? {};
  const v = (k: string, d: string | number | undefined) => state.values?.[k] ?? String(d ?? "");
  const checked = (k: "live_rates_enabled" | "auto_labels_enabled") =>
    state.values ? state.values[k] === "1" : settings[k];
  const locked = !settings.connected;
  const text = (
    name: string,
    label: string,
    opts: {
      required?: boolean;
      hint?: string;
      max?: number;
      inputMode?: "numeric" | "tel" | "email";
    } = {},
  ) => (
    <Field
      label={label}
      id={`skydropx-${name}`}
      required={opts.required}
      hint={opts.hint}
      error={state.fields?.[name]}
    >
      {(c) => (
        <Input
          {...c}
          name={name}
          defaultValue={v(name, o[name])}
          maxLength={opts.max ?? 80}
          inputMode={opts.inputMode}
        />
      )}
    </Field>
  );
  return (
    <form action={action} className="space-y-4" noValidate>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Desde dónde envías</legend>
        <p className="text-sm text-fg-muted">
          La dirección de tu bodega o de donde recoge la paquetería. Con ella se calcula el precio y
          se llena la guía.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {text("name", "Nombre de quien envía", { required: true })}
          {text("company", "Empresa (opcional)")}
          {text("phone", "Teléfono", {
            required: true,
            hint: "10 dígitos",
            inputMode: "tel",
            max: 20,
          })}
          {text("email", "Email (opcional)", { inputMode: "email", max: 120 })}
          {text("street", "Calle y número", { required: true, max: 120 })}
          {text("neighborhood", "Colonia", { required: true })}
          {text("postal_code", "Código postal", { required: true, inputMode: "numeric", max: 5 })}
          {text("city", "Municipio o ciudad", { required: true })}
          <Field label="Estado" id="skydropx-state" required error={state.fields?.state}>
            {(c) => (
              <select
                {...c}
                name="state"
                defaultValue={v("state", o.state)}
                className={nativeControl}
              >
                <option value="">Elige el estado</option>
                {MX_STATES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            )}
          </Field>
          {text("reference", "Referencias (opcional)", {
            hint: "Entre qué calles, color de la fachada",
            max: 120,
          })}
        </div>
        {state.fields?.origin ? (
          <p role="alert" className="text-sm text-danger">
            {state.fields.origin}
          </p>
        ) : null}
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Tu paquete típico</legend>
        <p className="text-sm text-fg-muted">
          Se usa para cotizar. El peso de cada producto, si lo tiene, se suma en lugar del peso de
          aquí.
        </p>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {(
            [
              ["length_cm", "Largo (cm)", settings.parcel.length_cm],
              ["width_cm", "Ancho (cm)", settings.parcel.width_cm],
              ["height_cm", "Alto (cm)", settings.parcel.height_cm],
              ["weight_g", "Peso (g)", settings.parcel.weight_g],
            ] as const
          ).map(([name, label, d]) => (
            <Field key={name} label={label} id={`skydropx-${name}`}>
              {(c) => (
                <Input
                  {...c}
                  name={name}
                  defaultValue={v(name, d)}
                  inputMode="numeric"
                  maxLength={6}
                />
              )}
            </Field>
          ))}
        </div>
        {state.fields?.parcel || state.fields?.weight ? (
          <p role="alert" className="text-sm text-danger">
            {state.fields.parcel ?? state.fields.weight}
          </p>
        ) : null}
      </fieldset>

      <fieldset className="space-y-2" disabled={locked}>
        <legend className="text-sm font-semibold">Qué hacer solo</legend>
        {locked ? (
          <p className="text-sm text-fg-muted">Conecta tu cuenta para encender estas opciones.</p>
        ) : null}
        <label className="flex min-h-11 items-start gap-2 text-sm md:min-h-8">
          <input type="hidden" name="live_rates_enabled" value="0" />
          <input
            type="checkbox"
            name="live_rates_enabled"
            value="1"
            defaultChecked={checked("live_rates_enabled")}
            className="mt-1"
          />
          <span>
            <strong>Cotizar en el checkout.</strong> El comprador elige entre las paqueterías con el
            precio real para su código postal.
          </span>
        </label>
        <label className="flex min-h-11 items-start gap-2 text-sm md:min-h-8">
          <input type="hidden" name="auto_labels_enabled" value="0" />
          <input
            type="checkbox"
            name="auto_labels_enabled"
            value="1"
            defaultChecked={checked("auto_labels_enabled")}
            className="mt-1"
          />
          <span>
            <strong>Comprar la guía al confirmarse el pago.</strong> Se cobra de tu saldo en
            Skydropx; la guía y el número de rastreo aparecen en el pedido.
          </span>
        </label>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending}>
          Guardar envíos con Skydropx
        </Button>
        <FormFeedback state={state} />
      </div>
    </form>
  );
}

function CartaPorteForm({
  storeHandle,
  settings,
}: {
  storeHandle: string;
  settings: CarrierSettings;
}) {
  const [state, action, pending] = useSafeActionState<FormState, FormData>(
    saveSkydropxCartaPorte.bind(null, storeHandle),
    {},
  );
  const cp = settings.carta_porte ?? { consignment_note: null, package_type: null };
  const v = (k: "consignment_note" | "package_type") => state.values?.[k] ?? cp[k] ?? "";
  return (
    <form action={action} className="space-y-3 border-t border-border pt-4" noValidate>
      <fieldset className="space-y-3">
        <legend className="text-sm font-semibold">Carta Porte de tus guías</legend>
        <p className="text-sm text-fg-muted">
          Algunas paqueterías piden las claves del SAT para generar la guía. Escribe las que usas en
          Skydropx; si las dejas vacías no se mandan y, si la paquetería las exige, la guía del
          pedido te avisará para que la compres en Skydropx.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Clave SAT del producto"
            id="skydropx-consignment-note"
            hint="8 dígitos, la del catálogo del SAT que usas en Skydropx"
            error={state.fields?.consignment_note}
          >
            {(c) => (
              <Input
                {...c}
                name="consignment_note"
                defaultValue={v("consignment_note")}
                maxLength={8}
                inputMode="numeric"
              />
            )}
          </Field>
          <Field
            label="Clave de embalaje"
            id="skydropx-package-type"
            hint="P. ej. 4G (caja de cartón)"
            error={state.fields?.package_type}
          >
            {(c) => (
              <Input {...c} name="package_type" defaultValue={v("package_type")} maxLength={4} />
            )}
          </Field>
        </div>
      </fieldset>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="secondary" loading={pending}>
          Guardar Carta Porte
        </Button>
        <FormFeedback state={state} />
      </div>
    </form>
  );
}
