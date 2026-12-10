import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import {
  DELIVERY_STATUS_LABELS,
  WEBHOOK_EVENT_OPTIONS,
  deliveryHold,
  stuckPending,
} from "@/lib/integrations/validate";
import { hasPermission } from "@/server/auth/context";
import { getStoreContextForPage } from "@/server/auth/store-context-page";
import { errorFields } from "@/server/observability/errors";
import { log } from "@/server/observability/logger";
import { SCOPE_LABELS, isApiScope } from "@/server/public-api/keys";
import { createSupabaseServerClient } from "@/server/supabase/server";
import { webhookSealKey } from "@/server/webhooks/secrets";

import { panelFlagEnabled } from "../../_shared/panel-flags";
import {
  CreateEndpointForm,
  CreateKeyForm,
  EndpointActiveButton,
  RetryDeliveryButton,
  RetryNotice,
  RevokeKeyButton,
  RotateSecretButton,
} from "./forms";

export const metadata: Metadata = { title: "Integraciones" };

type Props = { params: Promise<{ storeHandle: string }> };

const when = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" });
const fmt = (v: string | null) => (v ? when.format(new Date(v)) : "—");
const EVENT_LABELS: Record<string, string> = Object.fromEntries(
  WEBHOOK_EVENT_OPTIONS.map((o) => [o.value, o.label]),
);

/**
 * API pública y webhooks de la tienda (MM-007, interruptor `public_api`).
 * Solo con `store.update`: las llaves dan lectura de pedidos y productos.
 * Nunca se lee la llave ni el secreto: la base no los entrega (column grants).
 */
export default async function IntegrationsPage({ params }: Props) {
  const { storeHandle } = await params;
  const ctx = await getStoreContextForPage(storeHandle);
  if (!hasPermission(ctx, "store.update")) notFound();
  const supabase = await createSupabaseServerClient();
  if (!(await panelFlagEnabled(supabase, ctx.store.id, "public_api"))) notFound();

  const [keys, endpoints, deliveries] = await Promise.all([
    supabase
      .from("store_api_keys")
      .select("id, name, key_prefix, scopes, created_at, last_used_at, revoked_at")
      .eq("store_id", ctx.store.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("webhook_endpoints")
      .select("id, url, events, active, created_at")
      .eq("store_id", ctx.store.id)
      .order("created_at", { ascending: false }),
    supabase
      .from("webhook_deliveries")
      .select(
        "id, endpoint_id, event_type, status, attempts, next_attempt_at, response_status, last_error, created_at",
      )
      .eq("store_id", ctx.store.id)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  if (keys.error) throw keys.error;
  if (endpoints.error) throw endpoints.error;
  if (deliveries.error) throw deliveries.error;

  // MM-015 A.3: de las pendientes vencidas, cuáles tienen job esperando al
  // ejecutor («En cola») y cuáles no («Detenida»).
  const overdue = (deliveries.data ?? [])
    .filter((d) => stuckPending(d.status as string, d.next_attempt_at as string))
    .map((d) => d.id as string);
  const queuedIds = new Set<string>();
  // MM-017 A.2: si no se puede comprobar la cola, la página se dibuja igual: las
  // entregas salen sin «Detenida»/«En cola» y sin reintento de las pendientes.
  let queuedCheckFailed = false;
  if (overdue.length > 0) {
    const queued = await supabase.rpc("webhook_deliveries_queued", {
      p_store_id: ctx.store.id,
      p_ids: overdue,
    });
    if (queued.error) {
      queuedCheckFailed = true;
      log.warn("integrations.queued_check_failed", errorFields(queued.error));
    } else {
      for (const id of (queued.data ?? []) as string[]) queuedIds.add(id);
    }
  }

  const webhooksReady = webhookSealKey() !== null;
  const endpointUrl = new Map((endpoints.data ?? []).map((e) => [e.id as string, e.url as string]));
  const endpointActive = new Map(
    (endpoints.data ?? []).map((e) => [e.id as string, e.active === true]),
  );
  const base = `/api/v1`;

  return (
    <section className="space-y-8">
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Integraciones</h1>
        <p className="max-w-2xl text-sm text-fg-muted">
          Conecta herramientas externas con llaves de solo lectura y recibe avisos firmados de tus
          pedidos. Ninguna llave da acceso a tu panel ni puede cambiar datos. Consulta la guía en{" "}
          <code>docs/integraciones/api-v1.md</code>.
        </p>
        <p className="text-sm">
          <Link
            href={`/admin/${ctx.store.handle}/ajustes/estado`}
            className="font-medium underline"
          >
            Estado de integraciones
          </Link>
        </p>
      </header>

      <section aria-labelledby="keys-h" className="max-w-3xl space-y-3">
        <h2 id="keys-h" className="text-lg font-semibold">
          Llaves de API
        </h2>
        <p className="text-sm text-fg-muted">
          Úsalas como <code>Authorization: Bearer &lt;llave&gt;</code> en <code>{base}/orders</code>
          , <code>{base}/products</code> y <code>{base}/inventory</code>. Solo guardamos una huella
          de la llave: si la pierdes, revócala y crea otra.
        </p>
        {(keys.data ?? []).length === 0 ? (
          <p className="text-sm">Todavía no tienes llaves.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {(keys.data ?? []).map((k) => (
              <li
                key={k.id as string}
                className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
              >
                <div className="space-y-0.5">
                  <p className="font-medium">
                    {k.name as string}{" "}
                    {k.revoked_at ? <span className="text-fg-muted">(revocada)</span> : null}
                  </p>
                  <p className="text-fg-muted">
                    <code>{k.key_prefix as string}_…</code> ·{" "}
                    {((k.scopes as string[]) ?? [])
                      .map((s) => (isApiScope(s) ? SCOPE_LABELS[s] : s))
                      .join(", ")}
                  </p>
                  <p className="text-fg-muted">
                    Creada {fmt(k.created_at as string)} · Último uso{" "}
                    {fmt(k.last_used_at as string | null)}
                  </p>
                </div>
                {k.revoked_at ? null : (
                  <RevokeKeyButton
                    storeHandle={storeHandle}
                    keyId={k.id as string}
                    name={k.name as string}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        <CreateKeyForm storeHandle={storeHandle} />
      </section>

      <section aria-labelledby="hooks-h" className="max-w-3xl space-y-3">
        <h2 id="hooks-h" className="text-lg font-semibold">
          Webhooks
        </h2>
        {!webhooksReady ? (
          <p role="status" className="rounded-md border border-warning p-3 text-sm">
            Los webhooks están desactivados en esta plataforma: falta configurar la variable{" "}
            <code>PAYMENT_CREDENTIALS_KEY</code>. Avísale al administrador de la plataforma. Las
            llaves de API funcionan igual.
          </p>
        ) : null}
        <p className="text-sm text-fg-muted">
          Enviamos un POST firmado (cabeceras <code>X-Pruva-Signature</code> y{" "}
          <code>X-Pruva-Timestamp</code>) cuando un pedido se paga, se envía o se cancela. Si tu
          servidor no responde 2xx, reintentamos con espera creciente hasta 6 veces. La entrega es
          «al menos una vez»: deduplica por <code>X-Pruva-Event-Id</code>.
        </p>
        {(endpoints.data ?? []).length === 0 ? (
          <p className="text-sm">Todavía no tienes destinos.</p>
        ) : (
          <ul className="divide-y divide-border rounded-md border border-border">
            {(endpoints.data ?? []).map((e) => (
              <li
                key={e.id as string}
                className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm"
              >
                <div className="min-w-0 space-y-0.5">
                  <p className="break-all font-medium">{e.url as string}</p>
                  <p className="text-fg-muted">
                    {((e.events as string[]) ?? []).map((ev) => EVENT_LABELS[ev] ?? ev).join(", ")}{" "}
                    · {e.active ? "Activo" : "Pausado"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <EndpointActiveButton
                    storeHandle={storeHandle}
                    endpointId={e.id as string}
                    active={Boolean(e.active)}
                  />
                  {webhooksReady ? (
                    <RotateSecretButton
                      storeHandle={storeHandle}
                      endpointId={e.id as string}
                      url={e.url as string}
                    />
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {webhooksReady ? <CreateEndpointForm storeHandle={storeHandle} /> : null}
      </section>

      <section aria-labelledby="deliveries-h" className="max-w-3xl space-y-3">
        <h2 id="deliveries-h" className="text-lg font-semibold">
          Últimas entregas
        </h2>
        {queuedCheckFailed ? (
          <p role="status" className="rounded-md border border-border p-3 text-sm">
            No se pudo comprobar la cola de envíos: las entregas pendientes se muestran sin su
            estado de cola. Vuelve a cargar la página en unos minutos.
          </p>
        ) : null}
        {(deliveries.data ?? []).length === 0 ? (
          <p className="text-sm">
            Aún no hay entregas. Aparecerán cuando un pedido cambie de estado.
          </p>
        ) : (
          <RetryNotice>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead>
                  <tr className="border-b border-border">
                    <th className="p-2">Evento</th>
                    <th className="p-2">Destino</th>
                    <th className="p-2">Estado</th>
                    <th className="p-2">Intentos</th>
                    <th className="p-2">Respuesta</th>
                    <th className="p-2" />
                  </tr>
                </thead>
                <tbody>
                  {(deliveries.data ?? []).map((d) => {
                    // MM-013 A.1 / MM-015 A.3: una pendiente vencida hace más de 15 min sin
                    // job está detenida. La reencola el ajuste diario o reactivar el destino; el
                    // reintento manual solo se ofrece con el destino activo (esta página
                    // solo existe con `public_api` encendido).
                    const hold = queuedCheckFailed
                      ? null
                      : deliveryHold(
                          d.status as string,
                          d.next_attempt_at as string,
                          queuedIds.has(d.id as string),
                        );
                    const stalled = hold === "stalled";
                    const active = endpointActive.get(d.endpoint_id as string) === true;
                    return (
                      <tr key={d.id as string} className="border-b border-border">
                        <td className="p-2">
                          {EVENT_LABELS[d.event_type as string] ?? (d.event_type as string)}
                        </td>
                        <td className="max-w-48 truncate p-2">
                          {endpointUrl.get(d.endpoint_id as string) ?? "—"}
                        </td>
                        <td className="p-2">
                          {DELIVERY_STATUS_LABELS[d.status as string] ?? (d.status as string)}
                          {d.status === "failed" ? (
                            <span className="block text-fg-muted">
                              Próximo: {fmt(d.next_attempt_at as string)}
                            </span>
                          ) : null}
                          {stalled ? (
                            <span className="block text-fg-muted">
                              Detenida: se reintentará al reactivar los webhooks o en el ajuste
                              diario.
                            </span>
                          ) : hold === "queued" ? (
                            <span className="block text-fg-muted">
                              En cola: se enviará en la próxima corrida de tareas.
                            </span>
                          ) : null}
                        </td>
                        <td className="p-2">{d.attempts as number}</td>
                        <td className="p-2">
                          {(d.response_status as number | null) ??
                            (d.last_error as string | null) ??
                            "—"}
                        </td>
                        <td className="p-2">
                          {active && (d.status === "failed" || d.status === "dead" || stalled) ? (
                            <RetryDeliveryButton
                              storeHandle={storeHandle}
                              deliveryId={d.id as string}
                            />
                          ) : null}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </RetryNotice>
        )}
      </section>
    </section>
  );
}
