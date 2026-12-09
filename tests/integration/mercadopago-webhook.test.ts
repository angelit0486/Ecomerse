import { createHash, createHmac, randomBytes, randomInt } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createLogger } from "@/server/observability/logger";
import { createMercadoPagoProvider } from "@/server/payments/mercadopago";
import {
  handleMercadoPagoWebhook,
  reconcileMercadoPagoPayments,
} from "@/server/payments/mercadopago-webhook";

/**
 * Webhook de Mercado Pago (GATE0 §18.4, §34.4; ADR-028) contra PostgreSQL real con
 * el rol system_worker; la API de Mercado Pago se simula (re-consulta = fuente de verdad).
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 4, onnotice: () => {} });
const worker = postgres(process.env.TEST_WORKER_DATABASE_URL!, {
  max: 4,
  prepare: false,
  onnotice: () => {},
});
const log = createLogger({ sink: () => {} });
const run = Math.random().toString(36).slice(2, 8);
const SECRET = "mpintegration0000000000";
const COLLECTOR = String(randomInt(100_000_000, 999_999_999));

/** Cobros que devuelve la API simulada, por id. */
const payments = new Map<string, Record<string, unknown>>();
const fetchImpl = (async (url: string) => {
  const u = new URL(url);
  if (u.pathname === "/v1/payments/search") {
    const ref = u.searchParams.get("external_reference");
    const results = [...payments.values()].filter((p) => p.external_reference === ref).reverse();
    return new Response(JSON.stringify({ results }));
  }
  const id = u.pathname.split("/").pop()!;
  const p = payments.get(id);
  return new Response(JSON.stringify(p ?? { message: "not_found" }), { status: p ? 200 : 404 });
}) as unknown as typeof fetch;
const provider = createMercadoPagoProvider({
  accessToken: "TEST-0000000000000000-000000-integration",
  webhookSecret: SECRET,
  apiBase: "https://mp.test",
  fetchImpl,
});

let storeId: string;
let accountId: string;
let variantId: string;

async function order(
  qty = 1,
): Promise<{ orderId: string; paymentId: string; amount: number; guest: string }> {
  const token = randomBytes(32).toString("base64url");
  await admin`select storefront.cart_add_item(${storeId}, ${token}, ${variantId}, ${qty})`;
  const idem = `idem-${randomBytes(12).toString("hex")}`;
  const [o] = await admin<{ r: { order_id: string; payment: { id: string } } }[]>`
    select storefront.place_order(${storeId}, ${token},
      ${admin.json({ email: `c-${randomBytes(3).toString("hex")}@example.test`, customer_name: "C", payment_account_id: accountId })},
      ${10000 * qty}, ${idem}, ${createHash("sha256").update(idem).digest()}) as r`;
  await admin`select storefront.record_checkout_result(${storeId}, ${o!.r.payment.id}, true,
                                                       ${`${COLLECTOR}-${randomBytes(6).toString("hex")}`})`;
  return { orderId: o!.r.order_id, paymentId: o!.r.payment.id, amount: 10000 * qty, guest: idem };
}

/** Un cobro en la API simulada para el intento. */
function charge(paymentId: string, status: string, extra: Record<string, unknown> = {}): string {
  const id = String(randomInt(1_000_000, 9_999_999_999));
  payments.set(id, {
    id: Number(id),
    status,
    status_detail: status === "rejected" ? "cc_rejected_other_reason" : "accredited",
    transaction_amount: 100,
    currency_id: "MXN",
    external_reference: paymentId,
    payment_type_id: "credit_card",
    collector_id: Number(COLLECTOR),
    ...extra,
  });
  return id;
}

function deliver(
  dataId: string,
  opts: {
    secret?: string;
    at?: number;
    user?: string;
    eventId?: string;
    queryId?: string;
    requireLivemode?: boolean;
    db?: typeof worker;
  } = {},
) {
  const ts = String(opts.at ?? Math.floor(Date.now() / 1000));
  const requestId = randomBytes(8).toString("hex");
  const sig = createHmac("sha256", opts.secret ?? SECRET)
    .update(`id:${dataId};request-id:${requestId};ts:${ts};`)
    .digest("hex");
  const body = JSON.stringify({
    id: opts.eventId ?? randomInt(1_000_000, 9_999_999_999),
    type: "payment",
    action: "payment.updated",
    user_id: opts.user ?? COLLECTOR,
    live_mode: false,
    data: { id: dataId },
  });
  return handleMercadoPagoWebhook({
    db: opts.db ?? worker,
    provider,
    url: new URL(
      `https://app.test/api/webhooks/payments/mercadopago?data.id=${opts.queryId ?? dataId}&type=payment`,
    ),
    headers: new Headers({
      "x-signature": `ts=${ts},v1=${sig}`,
      "x-upstream-request-id": requestId,
    }),
    rawBody: body,
    now: new Date(),
    log,
    ...(opts.requireLivemode ? { requireLivemode: true } : {}),
  });
}

async function state(orderId: string) {
  const [o] = await admin<
    { status: string; payment_status: string; needs_attention: boolean; paid_total: string }[]
  >`
    select status, payment_status, needs_attention, paid_total from public.orders where id = ${orderId}`;
  return o!;
}

beforeAll(async () => {
  const [plan] = await admin<{ id: string }[]>`
    insert into public.plans (key, name) values ('mp_plan', 'mp_plan')
    on conflict (key) do update set name = excluded.name returning id`;
  await admin`insert into public.plan_entitlements (plan_id, key, value_int)
              values (${plan!.id}, 'max_stores', 5), (${plan!.id}, 'max_products', 100) on conflict do nothing`;
  const [org] = await admin<{ id: string }[]>`
    insert into public.organizations (name, slug, country) values ('Org mp', ${`org-mp-${run}`}, 'MX') returning id`;
  await admin`insert into public.subscriptions (organization_id, plan_id, status) values (${org!.id}, ${plan!.id}, 'active')`;
  const [s] = await admin<{ id: string }[]>`
    insert into public.stores (organization_id, name, handle, currency, country, timezone, status, launched_at,
                               prices_include_tax, tax_rate_bps)
    values (${org!.id}, 'Tienda mp', ${`mp-${run}`}, 'MXN', 'MX', 'America/Mazatlan', 'active', now(), true, 0)
    returning id`;
  storeId = s!.id;
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${storeId}, 'Creatina', 'creatina', 'active', now()) returning id`;
  const [v] = await admin<{ id: string }[]>`
    insert into public.product_variants (store_id, product_id, sku, price, option_signature, requires_shipping)
    values (${storeId}, ${p!.id}, ${`MP-${run}`}, 10000, '', false) returning id`;
  variantId = v!.id;
  await admin`select app.apply_inventory_movement(${storeId}, l.id, 'initial', 20, 0)
                from public.inventory_levels l where l.variant_id = ${variantId}`;
  await worker`select system.mercadopago_attach_account(${storeId}::uuid, ${COLLECTOR}, 'test')`;
  const [a] = await admin<{ id: string }[]>`
    select id from public.payment_accounts where store_id = ${storeId} and provider = 'mercadopago'`;
  accountId = a!.id;
});

afterAll(async () => {
  await Promise.all([admin.end(), worker.end()]);
});

/** MM-008: la dueña (para leer el reporte de rentabilidad) y los interruptores de la tienda. */
async function feesOwner(email: string): Promise<string> {
  await admin`insert into public.plan_entitlements (plan_id, key, value_int)
              select sub.plan_id, 'max_staff', 10 from public.subscriptions sub
                join public.stores st on st.organization_id = sub.organization_id
               where st.id = ${storeId}
              on conflict (plan_id, key) do nothing`;
  const [u] = await admin<{ id: string }[]>`
    insert into auth.users (id, email) values (gen_random_uuid(), ${email}) returning id`;
  await admin`insert into public.organization_members (organization_id, user_id, role)
              select organization_id, ${u!.id}, 'org_owner' from public.stores where id = ${storeId}`;
  return u!.id;
}
async function feesFlag(key: string, enabled: boolean) {
  await admin`insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
              values (${key}, 'store', ${storeId}, ${enabled}, 'integración MM-008')
              on conflict (flag_key, scope, scope_id) do update set enabled = excluded.enabled`;
}
async function feeOf(paymentId: string): Promise<number | null> {
  const [r] = await admin<{ fee: string }[]>`
    select fee::text as fee from public.payment_processor_fees where payment_id = ${paymentId}`;
  return r ? Number(r.fee) : null;
}
type FeeReport = {
  payment_fees_actual: number;
  payments_with_actual_fee: number;
  order_rows: { order_id: string; payment_fee: number; payment_fee_actual: number | null }[];
};
async function feesReport(ownerId: string): Promise<FeeReport> {
  return admin.begin(async (sql) => {
    await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ownerId, role: "authenticated", aal: "aal2" })}, true),
                     set_config('role', 'authenticated', true)`;
    const [r] = await sql<
      { v: FeeReport }[]
    >`select public.profit_report(${storeId}, null, null) as v`;
    return r!.v;
  }) as Promise<FeeReport>;
}
/** Doble de la base que falla SOLO al registrar la comisión (el resto, real). */
const failingFees = new Proxy(worker, {
  apply(target, thisArg, args: unknown[]) {
    const strings = args[0] as readonly string[] | undefined;
    if (Array.isArray(strings) && strings.join("").includes("record_payment_fee")) {
      return Promise.reject(new Error("falla simulada"));
    }
    return Reflect.apply(target as never, thisArg, args);
  },
});

describe("comisión real del procesador (MM-008)", () => {
  let ownerId: string;
  const withFee = {
    fee_details: [{ type: "mercadopago_fee", fee_payer: "collector", amount: 4.5 }],
  };
  beforeAll(async () => {
    ownerId = await feesOwner(`fees-mp-${run}@example.test`);
    await feesFlag("profit_report", true);
  });

  it("interruptor apagado: el pago se aplica y no se guarda comisión", async () => {
    const o = await order();
    expect((await deliver(charge(o.paymentId, "approved", withFee))).body.outcome).toBe("paid");
    expect(await feeOf(o.paymentId)).toBeNull();
  });

  it("encendido: el webhook guarda lo que cobró Mercado Pago y el reporte lo usa", async () => {
    await feesFlag("real_payment_fees", true);
    const o = await order();
    expect((await deliver(charge(o.paymentId, "approved", withFee))).body.outcome).toBe("paid");
    expect(await feeOf(o.paymentId)).toBe(450);
    const r = await feesReport(ownerId);
    const row = r.order_rows.find((x) => x.order_id === o.orderId)!;
    expect(row).toMatchObject({ payment_fee: 450, payment_fee_actual: 450 });
    expect(r.payments_with_actual_fee).toBeGreaterThanOrEqual(1);
    expect(r.payment_fees_actual).toBeGreaterThanOrEqual(450);
  });

  it("sin renglones de comisión: no se inventa nada", async () => {
    const o = await order();
    expect((await deliver(charge(o.paymentId, "approved"))).body.outcome).toBe("paid");
    expect(await feeOf(o.paymentId)).toBeNull();
  });

  it("lista vacía primero (aún sin calcular), con comisión después: se registra la segunda (MM-010)", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved", { fee_details: [] });
    expect((await deliver(id)).body.outcome).toBe("paid");
    // `[]` no es una comisión de 0: el pago sigue con la estimada.
    expect(await feeOf(o.paymentId)).toBeNull();
    payments.set(id, {
      ...payments.get(id)!,
      fee_details: [
        { type: "mercadopago_fee", fee_payer: "collector", amount: 3.9 },
        { type: "application_fee", fee_payer: "collector", amount: 1 },
      ],
    });
    expect((await deliver(id)).status).toBe(200);
    // Solo la comisión del procesador; `application_fee` no entra.
    expect(await feeOf(o.paymentId)).toBe(390);
  });

  it("solo renglones del comprador: no se registra comisión", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved", {
      fee_details: [{ type: "financing_fee", fee_payer: "payer", amount: 50 }],
    });
    expect((await deliver(id)).body.outcome).toBe("paid");
    expect(await feeOf(o.paymentId)).toBeNull();
  });

  it("la reconciliación también la guarda", async () => {
    const o = await order();
    await admin.begin(async (sql) => {
      await sql`set local session_replication_role = replica`;
      await sql`update public.payments set created_at = now() - interval '20 minutes' where id = ${o.paymentId}`;
    });
    charge(o.paymentId, "approved", {
      fee_details: [{ type: "mercadopago_fee", fee_payer: "collector", amount: 3.2 }],
    });
    await reconcileMercadoPagoPayments({ db: worker, provider, log });
    expect((await state(o.orderId)).payment_status).toBe("paid");
    expect(await feeOf(o.paymentId)).toBe(320);
  });

  it("si registrar la comisión falla, el pago se aplica igual", async () => {
    const o = await order();
    const r = await deliver(charge(o.paymentId, "approved", withFee), { db: failingFees });
    expect(r).toMatchObject({ status: 200, body: { outcome: "paid" } });
    expect((await state(o.orderId)).payment_status).toBe("paid");
    expect(await feeOf(o.paymentId)).toBeNull();
  });
});

describe("webhook de Mercado Pago (§34.4)", () => {
  it("firma inválida → 401 y evento de seguridad; nada se aplica", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved");
    const r = await deliver(id, { secret: "otraclave000000000000" });
    expect(r.status).toBe(401);
    expect((await state(o.orderId)).status).toBe("pending_payment");
    const [ev] = await admin<{ n: number }[]>`
      select count(*)::int as n from audit.security_events where type = 'payment.webhook_bad_signature'`;
    expect(ev!.n).toBeGreaterThan(0);
  });

  it("firma vieja (replay) → 401; data.id de la URL distinto del firmado → 400", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved");
    expect((await deliver(id, { at: Math.floor(Date.now() / 1000) - 600 })).status).toBe(401);
    expect((await deliver(id, { queryId: "123" })).status).toBe(400);
    expect((await state(o.orderId)).status).toBe("pending_payment");
  });

  it("collector desconocido → 404 genérico", async () => {
    const r = await deliver("123", { user: "1" });
    expect(r).toEqual({ status: 404, body: { received: false } });
  });

  it("pago confirmado solo por re-consulta; el evento repetido no repite efectos", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved");
    const eventId = String(randomInt(1_000_000, 9_999_999));
    expect((await deliver(id, { eventId })).body.outcome).toBe("paid");
    expect(await state(o.orderId)).toMatchObject({
      status: "open",
      payment_status: "paid",
      paid_total: String(o.amount),
    });
    expect((await deliver(id, { eventId })).body.outcome).toBe("duplicate");
    const [p] = await admin<{ provider_payment_id: string; n: number }[]>`
      select max(provider_payment_id) as provider_payment_id, count(*)::int as n from public.payments
       where order_id = ${o.orderId} and status = 'succeeded'`;
    expect(p).toEqual({ provider_payment_id: id, n: 1 });
  });

  it("el webhook llega antes que el comprador: al regresar, la página del pedido ya dice pagado", async () => {
    const o = await order();
    const guestView = async () => {
      const [r] = await admin<{ v: { status: string; payment_status: string } }[]>`
        select storefront.get_order_for_guest(${storeId}, ${o.orderId},
               ${createHash("sha256").update(o.guest).digest()}) as v`;
      return r!.v;
    };
    // Antes del webhook: pendiente de pago (regresar a la tienda no confirma nada).
    expect(await guestView()).toMatchObject({
      status: "pending_payment",
      payment_status: "pending",
    });
    expect((await deliver(charge(o.paymentId, "approved"))).body.outcome).toBe("paid");
    expect(await guestView()).toMatchObject({ status: "open", payment_status: "paid" });
  });

  it("rechazado y reintento aprobado en el mismo checkout: el pedido se paga con el aprobado", async () => {
    const o = await order();
    expect((await deliver(charge(o.paymentId, "rejected"))).body.outcome).toBe("failed");
    expect((await state(o.orderId)).payment_status).toBe("failed");
    // Mercado Pago deja reintentar en la misma preferencia: mismo intento, otro cobro.
    const approved = charge(o.paymentId, "approved");
    expect((await deliver(approved)).body.outcome).toBe("paid");
    expect(await state(o.orderId)).toMatchObject({ status: "open", payment_status: "paid" });
    const [p] = await admin<{ provider_payment_id: string }[]>`
      select provider_payment_id from public.payments where id = ${o.paymentId}`;
    expect(p!.provider_payment_id).toBe(approved);
  });

  it("monto alterado → needs_attention y NO pagado", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved", { transaction_amount: 1 });
    expect((await deliver(id)).body.outcome).toBe("mismatch");
    expect(await state(o.orderId)).toMatchObject({
      status: "pending_payment",
      needs_attention: true,
    });
  });

  it("cobro de otro collector → no se aplica", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved", { collector_id: 1 });
    expect((await deliver(id)).body.outcome).toBe("unknown_payment");
    expect((await state(o.orderId)).status).toBe("pending_payment");
  });

  it("OXXO pendiente y después aprobado: un solo cobro, pedido pagado", async () => {
    const o = await order();
    const id = charge(o.paymentId, "pending", { payment_type_id: "ticket" });
    const notices = async () =>
      (
        await admin<{ n: number }[]>`
          select count(*)::int as n from system.jobs
           where type = 'payment.pending' and payload ->> 'payment_id' = ${o.paymentId}`
      )[0]!.n;
    expect((await deliver(id)).body.outcome).toBe("pending");
    expect((await state(o.orderId)).payment_status).toBe("pending");
    // ADR-056: sin el interruptor de la tienda no se pide el aviso.
    expect(await notices()).toBe(0);
    await admin`insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
                values ('payment_pending_email', 'store', ${storeId}, true, 'integración ADR-056')
                on conflict (flag_key, scope, scope_id) do update set enabled = true`;
    expect((await deliver(id)).body.outcome).toBe("pending");
    expect((await deliver(id)).body.outcome).toBe("pending");
    expect(await notices()).toBe(1);
    payments.get(id)!.status = "approved";
    expect((await deliver(id)).body.outcome).toBe("paid");
    expect((await state(o.orderId)).payment_status).toBe("paid");
  });

  it("segundo cobro aprobado del mismo intento → atención para reembolsar", async () => {
    const o = await order();
    expect((await deliver(charge(o.paymentId, "approved"))).body.outcome).toBe("paid");
    expect((await deliver(charge(o.paymentId, "approved"))).body.outcome).toBe("duplicate");
    expect(await state(o.orderId)).toMatchObject({ payment_status: "paid", needs_attention: true });
  });

  it("dos cobros aprobados distintos a la vez: uno paga y el otro queda para reembolso", async () => {
    const o = await order();
    const outcomes = (
      await Promise.all([
        deliver(charge(o.paymentId, "approved")),
        deliver(charge(o.paymentId, "approved")),
      ])
    )
      .map((r) => r.body.outcome)
      .sort();
    expect(outcomes).toEqual(["duplicate", "paid"]);
    expect(await state(o.orderId)).toMatchObject({ payment_status: "paid", needs_attention: true });
  });

  it("producción: un evento de modo prueba se ignora sin tocar el pedido", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved");
    expect((await deliver(id, { requireLivemode: true })).body.outcome).toBe("ignored");
    expect((await state(o.orderId)).payment_status).not.toBe("paid");
  });

  it("reconciliación: un intento abierto con más de 15 minutos se busca por referencia y se aplica", async () => {
    const o = await order();
    await admin.begin(async (sql) => {
      await sql`set local session_replication_role = replica`;
      await sql`update public.payments set created_at = now() - interval '20 minutes' where id = ${o.paymentId}`;
    });
    charge(o.paymentId, "rejected");
    charge(o.paymentId, "approved");
    expect(
      await reconcileMercadoPagoPayments({ db: worker, provider, log }),
    ).toBeGreaterThanOrEqual(1);
    expect((await state(o.orderId)).payment_status).toBe("paid");
  });
  it("contracargo después de pagado: atención y aviso, sin tocar el pago (ADR-043)", async () => {
    const o = await order();
    const id = charge(o.paymentId, "approved");
    expect((await deliver(id)).body.outcome).toBe("paid");
    payments.get(id)!.status = "charged_back";
    expect((await deliver(id)).body.outcome).toBe("external_reversal");
    expect(await state(o.orderId)).toMatchObject({ payment_status: "paid", needs_attention: true });
    const [job] = await admin<{ reason: string }[]>`
      select payload ->> 'reason' as reason from system.jobs
       where type = 'payment.external_reversal' and payload ->> 'order_id' = ${o.orderId}`;
    expect(job?.reason).toBe("chargeback");
  });
});
