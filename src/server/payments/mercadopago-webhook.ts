import { errorFields } from "@/server/observability/errors";
import { withCorrelation } from "@/server/observability/correlation";
import { recordHeartbeat } from "@/server/observability/heartbeat";
import type { Sql } from "@/server/db/role-clients";
import type { Logger } from "@/server/observability/logger";

import type { MercadoPagoProvider } from "./mercadopago";
import { recordProcessorFee } from "./processor-fee";
import type { NormalizedPayment } from "./provider";
import type { WebhookResult } from "./webhook";

/**
 * Webhook de Mercado Pago (GATE0 §18.4, orden normativo; ADR-028):
 * 1. firma `x-signature` (±5 min) con la clave secreta de la plataforma;
 * 2. collector del evento (`user_id`) → cuenta de pago de la tienda (inexistente: 404 genérico);
 * 3. registro deduplicado del evento (ya procesado: 200);
 * 4. RE-CONSULTA del cobro a Mercado Pago (fuente de verdad), del mismo collector;
 * 5-6. system.apply_mercadopago_payment valida referencia, monto y moneda y aplica.
 * El retorno del comprador a la tienda nunca confirma nada.
 */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Solo lo necesario del evento: nunca datos del comprador ni del medio de pago (§18.3). */
function sanitize(rawBody: string): Record<string, unknown> {
  const e = JSON.parse(rawBody) as Record<string, unknown> & { data?: { id?: unknown } };
  const pick = (v: unknown) => (typeof v === "string" || typeof v === "number" ? v : undefined);
  return {
    id: pick(e.id),
    type: pick(e.type),
    action: pick(e.action),
    user_id: pick(e.user_id),
    live_mode: typeof e.live_mode === "boolean" ? e.live_mode : undefined,
    date_created: pick(e.date_created),
    data: { id: pick(e.data?.id) },
  };
}

function toRpc(n: NormalizedPayment) {
  return {
    status: n.status,
    amount: n.amount,
    currency: n.currency,
    provider_payment_id: n.providerPaymentId,
    external_reference: n.externalReference,
    method: n.method ?? null,
    failure_code: n.failureCode ?? null,
    reversal: n.reversal ?? null,
  };
}

/**
 * ADR-056: con un cobro diferido (OXXO, transferencia, cajero) aún pendiente, se
 * pide el correo «pendiente de pago». La base decide (interruptor de la tienda,
 * pedido sin pagar) y lo encola una sola vez por intento.
 */
export async function requestPendingNotice(
  db: Sql,
  paymentId: string,
  n: NormalizedPayment,
  log: Logger,
): Promise<void> {
  if (n.status !== "pending" || !n.method) return;
  // Solo un aviso por correo: si falla, el cobro ya aplicado no se reporta como
  // error (el webhook no devuelve 500 ni la reconciliación lo cuenta como fallo).
  try {
    await db`select system.request_payment_pending_notice(${paymentId}, ${n.method})`;
  } catch (error) {
    log.warn("payment.pending_notice_failed", { payment_id: paymentId, ...errorFields(error) });
  }
}

export async function handleMercadoPagoWebhook(deps: {
  db: Sql;
  provider: MercadoPagoProvider;
  url: URL;
  headers: Headers;
  rawBody: string;
  now: Date;
  log: Logger;
  /** Producción: solo eventos `live_mode` (los de prueba se ignoran). */
  requireLivemode?: boolean;
}): Promise<WebhookResult> {
  const { db, provider, log } = deps;
  if (deps.rawBody.length > 262_144) return { status: 413, body: { received: false } };
  const verified = await provider.verifyWebhook({
    account: { id: "", provider: "mercadopago", mode: "test", publicConfig: {} },
    headers: deps.headers,
    rawBody: deps.rawBody,
    now: deps.now,
  });
  // La firma cubre el `data.id` de la URL: si la URL trae otro, el cuerpo no es el firmado.
  const queryId = deps.url.searchParams.get("data.id");
  const reason = !verified.ok
    ? verified.reason
    : queryId && verified.providerPaymentId && queryId !== verified.providerPaymentId
      ? "malformed"
      : null;
  if (reason || !verified.ok) {
    const r = reason ?? "malformed";
    await db`select system.record_webhook_rejection(${`payment.webhook_${r}`}, 'mercadopago')`;
    return { status: r === "malformed" ? 400 : 401, body: { received: false } };
  }
  if (!verified.account) return { status: 200, body: { received: true, outcome: "ignored" } };
  if (deps.requireLivemode && !verified.livemode) {
    return { status: 200, body: { received: true, outcome: "ignored" } };
  }

  const [account] = await db<{ id: string; store_id: string; status: string; mode: string }[]>`
    select * from system.payment_account_for_webhook('mercadopago', ${verified.account})`;
  if (!account) {
    await db`select system.record_webhook_rejection('payment.webhook_unknown_account', 'mercadopago')`;
    return { status: 404, body: { received: false } };
  }

  const [rec] = await db<{ r: { id: string; processed: boolean } }[]>`
    select system.record_payment_event(${account.id}, ${verified.eventId}, ${verified.type},
                                       ${verified.signedAt}, ${db.json(sanitize(deps.rawBody) as never)}) as r`;
  const event = rec!.r;
  // MM-012 B3: todo lo que sigue se correlaciona por el id del evento guardado.
  return withCorrelation(event.id, async (): Promise<WebhookResult> => {
    log.info("payments.webhook.received", {
      provider: "mercadopago",
      event_id: event.id,
      status: event.processed ? "duplicate" : "new",
    });
    if (event.processed) return { status: 200, body: { received: true, outcome: "duplicate" } };

    try {
      if (!verified.providerPaymentId) {
        await db`select system.finish_payment_event(${event.id}, null)`;
        return { status: 200, body: { received: true, outcome: "ignored" } };
      }
      // Con la llave de ESA cuenta (la del comercio, ADR-041): otra cuenta no ve el cobro.
      const payment = await provider.fetchPayment(verified.providerPaymentId, {
        id: account.id,
        provider: "mercadopago",
        mode: account.mode === "live" ? "live" : "test",
        publicConfig: { mp_user_id: verified.account },
        storeId: account.store_id,
      });
      const reference = UUID_RE.test(payment.externalReference) ? payment.externalReference : null;
      const [found] = await db<{ p: { id: string } | null }[]>`
      select system.payment_for_provider_ref(${account.id}, null, ${reference}) as p`;
      if (!found?.p || (payment.collectorId && payment.collectorId !== verified.account)) {
        // Cobro de otra cuenta o de un intento desconocido: se registra y no se aplica.
        await db`select system.finish_payment_event(${event.id}, 'payment_not_found')`;
        await db`select system.record_security_event('payment.webhook_unknown_payment', 'warning', null,
                                                  ${account.store_id}, null, null, null, ${db.json({ event: verified.eventId })})`;
        return { status: 200, body: { received: true, outcome: "unknown_payment" } };
      }
      const [applied] = await db<{ r: { outcome: string } }[]>`
      select system.apply_mercadopago_payment(${found.p.id}, ${db.json(toRpc(payment))}) as r`;
      log.info("payments.applied", {
        provider: "mercadopago",
        store_id: account.store_id,
        payment_id: found.p.id,
        status: applied!.r.outcome,
      });
      await recordProcessorFee(db, log, {
        storeId: account.store_id,
        paymentId: found.p.id,
        source: "mercadopago",
        payment,
      });
      await requestPendingNotice(db, found.p.id, payment, log);
      await db`select system.finish_payment_event(${event.id}, null)`;
      return { status: 200, body: { received: true, outcome: applied!.r.outcome } };
    } catch (error) {
      log.error("payment.webhook_failed", {
        provider: "mercadopago",
        event_id: event.id,
        ...errorFields(error),
      });
      await db`select system.finish_payment_event(${event.id}, 'processing_failed')`.catch(
        () => undefined,
      );
      return { status: 500, body: { received: false } };
    }
  });
}

/** Reconciliación (§18.5) de los intentos de Mercado Pago: búsqueda por referencia. */
export async function reconcileMercadoPagoPayments(deps: {
  db: Sql;
  provider: MercadoPagoProvider;
  log: Logger;
}): Promise<number> {
  const rows = await deps.db<
    {
      payment_id: string;
      account: {
        id: string;
        provider: string;
        mode: "test" | "live";
        public_config: Record<string, unknown>;
        /** Desde 20261210000100; la política de token la necesita (SEC-P1-05). */
        store_id?: string | null;
      };
    }[]
  >`
    select payment_id, account from system.payments_to_reconcile(100)`;
  const started = Date.now();
  let applied = 0;
  let failed = 0;
  for (const row of rows) {
    if (row.account.provider !== "mercadopago") continue;
    try {
      const n = await deps.provider.fetchByReference(row.payment_id, {
        id: row.account.id,
        provider: "mercadopago",
        mode: row.account.mode,
        publicConfig: row.account.public_config,
        storeId: row.account.store_id ?? null,
      });
      if (!n) continue; // Aún sin cobro: el comprador no ha pagado.
      await deps.db`select system.apply_mercadopago_payment(${row.payment_id}, ${deps.db.json(toRpc(n))})`;
      await recordProcessorFee(deps.db, deps.log, {
        storeId: row.account.store_id,
        paymentId: row.payment_id,
        source: "mercadopago",
        payment: n,
      });
      await requestPendingNotice(deps.db, row.payment_id, n, deps.log);
      applied += 1;
    } catch (error) {
      failed += 1;
      deps.log.warn("payment.reconcile_failed", {
        provider: "mercadopago",
        payment_id: row.payment_id,
        ...errorFields(error),
      });
    }
  }
  const counters = {
    task: "payments.reconcile",
    processed: applied,
    failed,
    skipped: rows.length - applied - failed,
    duration_ms: Date.now() - started,
  };
  deps.log.info("maintenance.task.completed", { ...counters, provider: "mercadopago" });
  await recordHeartbeat(deps.db, "payments.reconcile", { ok: true, count: applied });
  return applied;
}
