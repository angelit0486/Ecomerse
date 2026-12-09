import type { Sql } from "@/server/db/role-clients";
import type { JobHandler } from "@/server/jobs/types";
import { PermanentJobError } from "@/server/jobs/types";
import { withCorrelation } from "@/server/observability/correlation";
import { recordHeartbeat } from "@/server/observability/heartbeat";
import { openWithAny } from "@/server/security/secret-box";

import {
  sendWebhook,
  signedHeaders,
  type WebhookSendOptions,
  type WebhookSendResult,
} from "./send";

/**
 * Handler `webhook.deliver` (MM-007). Reclama la entrega en la base (que exige
 * el interruptor `public_api`, el endpoint activo y que toque), la envía
 * firmada y registra el resultado. Los reintentos con espera creciente y el
 * paso a `dead` los decide `system.webhook_delivery_finish`, que encola el
 * siguiente intento: este job termina siempre bien salvo errores de la base.
 */
export interface WebhookDeliveryDeps {
  db: Sql;
  /** null si falta `PAYMENT_CREDENTIALS_KEY`: los webhooks quedan apagados. */
  keys: { key: Buffer; previousKey?: Buffer | null } | null;
  send?: (url: string, body: string, headers: Record<string, string>) => Promise<WebhookSendResult>;
  sendOptions?: WebhookSendOptions;
  now?: () => number;
}

interface Claimed {
  delivery_id: string;
  store_id: string;
  endpoint_id: string;
  url: string;
  secret_ciphertext: string;
  event_id: string;
  event_type: string;
  payload: unknown;
  attempts: number;
}

export function createWebhookHandlers(deps: WebhookDeliveryDeps): Array<[string, JobHandler]> {
  const send =
    deps.send ?? ((url, body, headers) => sendWebhook(url, body, headers, deps.sendOptions));
  const deliver: JobHandler = async (job, { log }) => {
    const deliveryId = job.payload.delivery_id;
    if (typeof deliveryId !== "string") throw new PermanentJobError("payload sin delivery_id");
    if (!deps.keys) {
      // Sin clave no se puede descifrar el secreto: no se reclama (no gasta
      // intentos) y la base reprograma la entrega y su job en 15 minutos.
      log.warn("webhooks.disabled_missing_key", { missing: "PAYMENT_CREDENTIALS_KEY" });
      await deps.db`select system.webhook_delivery_postpone(${deliveryId}::uuid)`;
      log.info("webhooks.delivery.postponed", {
        delivery_id: deliveryId,
        error_code: "missing_key",
      });
      return;
    }
    const [row] = await deps.db<{ claimed: Claimed | null }[]>`
      select system.webhook_delivery_claim(${deliveryId}::uuid) as claimed`;
    const claimed = row?.claimed ?? null;
    if (!claimed) return; // ya entregada, apagada o todavía no toca.
    // MM-012 B3: la entrega se correlaciona por el id del evento (el mismo que
    // recibe el destino en X-Pruva-Event-Id). Sin latido si no había nada.
    const keys = deps.keys;
    await withCorrelation(claimed.event_id, () => deliverClaimed(claimed, keys, job.id, log));
  };

  const deliverClaimed = async (
    claimed: Claimed,
    keys: NonNullable<WebhookDeliveryDeps["keys"]>,
    jobId: string,
    log: Parameters<JobHandler>[1]["log"],
  ) => {
    const started = (deps.now ?? Date.now)();
    log.info("webhooks.delivery.attempted", {
      store_id: claimed.store_id,
      delivery_id: claimed.delivery_id,
      event_id: claimed.event_id,
      job_id: jobId,
      attempt: claimed.attempts,
    });
    let result: WebhookSendResult;
    let secret: string | null = null;
    try {
      secret = openWithAny(keys, claimed.secret_ciphertext, claimed.endpoint_id).plaintext;
    } catch {
      result = { ok: false, status: null, error: "secret_unreadable", blocked: true };
    }
    if (secret !== null) {
      const body = JSON.stringify(claimed.payload);
      const now = Math.floor((deps.now ?? Date.now)() / 1000);
      result = await send(
        claimed.url,
        body,
        signedHeaders(secret, body, now, {
          eventId: claimed.event_id,
          deliveryId: claimed.delivery_id,
        }),
      );
    }
    const final = result!;
    const [done] = await deps.db<{ status: string }[]>`
      select system.webhook_delivery_finish(
        ${claimed.delivery_id}::uuid,
        ${final.ok},
        ${final.status},
        ${final.ok ? null : final.error}
      ) as status`;
    log.info("webhooks.delivery", {
      store_id: claimed.store_id,
      delivery_id: claimed.delivery_id,
      event_type: claimed.event_type,
      status: done?.status ?? null,
      response_status: final.status,
      ...(final.ok ? {} : { error: final.error }),
    });
    const outcome =
      done?.status === "delivered" ? "delivered" : done?.status === "dead" ? "dead" : "failed";
    log[outcome === "delivered" ? "info" : "warn"](`webhooks.delivery.${outcome}`, {
      store_id: claimed.store_id,
      delivery_id: claimed.delivery_id,
      event_id: claimed.event_id,
      status: done?.status ?? null,
      attempt: claimed.attempts,
      duration_ms: (deps.now ?? Date.now)() - started,
      ...(final.ok ? {} : { error_code: final.error }),
    });
    await recordHeartbeat(deps.db, "webhooks.deliver", { ok: true, count: 1 });
  };
  return [["webhook.deliver", deliver]];
}
