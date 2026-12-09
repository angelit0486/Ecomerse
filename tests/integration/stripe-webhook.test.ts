import { createHash, createHmac, randomBytes } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createLogger } from "@/server/observability/logger";
import { createStripeProvider } from "@/server/payments/stripe";
import { handleStripeWebhook, reconcilePayments } from "@/server/payments/webhook";

/**
 * Webhook de Stripe Connect (GATE0 §18.4, §34.4) contra PostgreSQL real con el
 * rol system_worker; la API de Stripe se simula (re-consulta = fuente de verdad).
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 4, onnotice: () => {} });
const worker = postgres(process.env.TEST_WORKER_DATABASE_URL!, {
  max: 4,
  prepare: false,
  onnotice: () => {},
});
const log = createLogger({ sink: () => {} });
const run = Math.random().toString(36).slice(2, 8);
const SECRET = "whsec_integration000000000";
const ACCOUNT = `acct_${run}000000000`;

/** Sesiones que devuelve la API simulada, por id. */
const sessions = new Map<string, Record<string, unknown>>();
/** Consultas de la comisión (expansión del movimiento de saldo), MM-014 A.2. */
let feeLookups = 0;
const fetchImpl = (async (url: string) => {
  const expandsFee = decodeURIComponent(url).includes("balance_transaction");
  if (expandsFee) feeLookups += 1;
  const id = new URL(url).pathname.split("/").pop()!;
  const s = sessions.get(id);
  // Como Stripe: el cargo con su movimiento de saldo solo viene expandido si se pide.
  const pi = s?.payment_intent as { latest_charge?: unknown } | undefined;
  const body =
    s && !expandsFee && pi && typeof pi.latest_charge === "object"
      ? { ...s, payment_intent: { ...pi, latest_charge: "ch_sin_expandir" } }
      : s;
  return new Response(JSON.stringify(body ?? { error: {} }), { status: s ? 200 : 404 });
}) as unknown as typeof fetch;
const provider = createStripeProvider({
  secretKey: "sk_test_integration000",
  webhookSecret: SECRET,
  apiBase: "https://stripe.test",
  fetchImpl,
});

let storeId: string;
let accountId: string;
let variantId: string;

async function order(
  qty = 1,
): Promise<{ orderId: string; paymentId: string; checkoutId: string; amount: number }> {
  const token = randomBytes(32).toString("base64url");
  await admin`select storefront.cart_add_item(${storeId}, ${token}, ${variantId}, ${qty})`;
  const idem = `idem-${randomBytes(12).toString("hex")}`;
  const [o] = await admin<{ r: { order_id: string; payment: { id: string } } }[]>`
    select storefront.place_order(${storeId}, ${token},
      ${admin.json({ email: `c-${randomBytes(3).toString("hex")}@example.test`, customer_name: "C", payment_account_id: accountId })},
      ${10000 * qty}, ${idem}, ${createHash("sha256").update(idem).digest()}) as r`;
  const checkoutId = `cs_test_${randomBytes(8).toString("hex")}`;
  await admin`select storefront.record_checkout_result(${storeId}, ${o!.r.payment.id}, true, ${checkoutId})`;
  sessions.set(checkoutId, {
    id: checkoutId,
    url: null,
    status: "open",
    payment_status: "unpaid",
    amount_total: 10000 * qty,
    currency: "mxn",
    client_reference_id: o!.r.payment.id,
    payment_intent: `pi_${randomBytes(6).toString("hex")}`,
    payment_method_types: ["card"],
  });
  return { orderId: o!.r.order_id, paymentId: o!.r.payment.id, checkoutId, amount: 10000 * qty };
}

function event(
  checkoutId: string,
  opts: { type?: string; id?: string; account?: string; reference?: string } = {},
) {
  return JSON.stringify({
    id: opts.id ?? `evt_${randomBytes(8).toString("hex")}`,
    type: opts.type ?? "checkout.session.completed",
    account: opts.account ?? ACCOUNT,
    created: Math.floor(Date.now() / 1000),
    data: {
      object: { id: checkoutId, object: "checkout.session", client_reference_id: opts.reference },
    },
  });
}

function deliver(
  body: string,
  opts: { secret?: string; at?: number; requireLivemode?: boolean; db?: typeof worker } = {},
) {
  const t = opts.at ?? Math.floor(Date.now() / 1000);
  const sig = createHmac("sha256", opts.secret ?? SECRET)
    .update(`${t}.${body}`)
    .digest("hex");
  return handleStripeWebhook({
    db: opts.db ?? worker,
    provider,
    headers: new Headers({ "stripe-signature": `t=${t},v1=${sig}` }),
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
    insert into public.plans (key, name) values ('stripe_plan', 'stripe_plan')
    on conflict (key) do update set name = excluded.name returning id`;
  await admin`insert into public.plan_entitlements (plan_id, key, value_int)
              values (${plan!.id}, 'max_stores', 5), (${plan!.id}, 'max_products', 100) on conflict do nothing`;
  const [org] = await admin<{ id: string }[]>`
    insert into public.organizations (name, slug, country) values ('Org st', ${`org-st-${run}`}, 'MX') returning id`;
  await admin`insert into public.subscriptions (organization_id, plan_id, status) values (${org!.id}, ${plan!.id}, 'active')`;
  const [s] = await admin<{ id: string }[]>`
    insert into public.stores (organization_id, name, handle, currency, country, timezone, status, launched_at,
                               prices_include_tax, tax_rate_bps)
    values (${org!.id}, 'Tienda st', ${`st-${run}`}, 'MXN', 'MX', 'America/Mexico_City', 'active', now(), true, 0)
    returning id`;
  storeId = s!.id;
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${storeId}, 'Taza', 'taza', 'active', now()) returning id`;
  const [v] = await admin<{ id: string }[]>`
    insert into public.product_variants (store_id, product_id, sku, price, option_signature, requires_shipping)
    values (${storeId}, ${p!.id}, ${`ST-${run}`}, 10000, '', false) returning id`;
  variantId = v!.id;
  await admin`select app.apply_inventory_movement(${storeId}, l.id, 'initial', 40, 0)
                from public.inventory_levels l where l.variant_id = ${variantId}`;
  const [a] = await admin<{ id: string }[]>`
    insert into public.payment_accounts (store_id, provider, status, display_name, public_config)
    values (${storeId}, 'stripe', 'active', 'Tarjeta', ${admin.json({ stripe_account_id: ACCOUNT })}) returning id`;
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
  /** Sesión pagada con el cargo expandido y su movimiento de saldo (comisión 1891). */
  function paidWithFee(checkoutId: string, fee: number | null = 1891) {
    const s = sessions.get(checkoutId)!;
    s.status = "complete";
    s.payment_status = "paid";
    s.payment_intent = {
      id: s.payment_intent,
      status: "succeeded",
      latest_charge:
        fee === null ? "ch_sin_expandir" : { balance_transaction: { fee, currency: "mxn" } },
    };
  }
  beforeAll(async () => {
    ownerId = await feesOwner(`fees-st-${run}@example.test`);
    await feesFlag("profit_report", true);
  });

  it("interruptor apagado: el pago se aplica, no se guarda comisión y no se consulta a Stripe", async () => {
    const o = await order();
    paidWithFee(o.checkoutId);
    feeLookups = 0;
    expect((await deliver(event(o.checkoutId))).body.outcome).toBe("paid");
    expect(await feeOf(o.paymentId)).toBeNull();
    // MM-014 A.2: con la función apagada no hay consulta extra de la comisión.
    expect(feeLookups).toBe(0);
  });

  it("encendido: el webhook guarda lo que cobró Stripe y el reporte lo usa", async () => {
    await feesFlag("real_payment_fees", true);
    const o = await order();
    paidWithFee(o.checkoutId);
    feeLookups = 0;
    expect((await deliver(event(o.checkoutId))).body.outcome).toBe("paid");
    expect(await feeOf(o.paymentId)).toBe(1891);
    expect(feeLookups).toBe(1);
    const r = await feesReport(ownerId);
    expect(r.order_rows.find((x) => x.order_id === o.orderId)).toMatchObject({
      payment_fee: 1891,
      payment_fee_actual: 1891,
    });
  });

  it("si Stripe no devuelve el movimiento de saldo: no se inventa nada", async () => {
    const o = await order();
    paidWithFee(o.checkoutId, null);
    expect((await deliver(event(o.checkoutId))).body.outcome).toBe("paid");
    expect(await feeOf(o.paymentId)).toBeNull();
  });

  it("la reconciliación también la guarda", async () => {
    const o = await order();
    await admin.begin(async (sql) => {
      await sql`set local session_replication_role = replica`;
      await sql`update public.payments set created_at = now() - interval '20 minutes' where id = ${o.paymentId}`;
    });
    paidWithFee(o.checkoutId, 777);
    await reconcilePayments({ db: worker, provider, log });
    expect((await state(o.orderId)).payment_status).toBe("paid");
    expect(await feeOf(o.paymentId)).toBe(777);
  });

  it.each([403, 429, 503, 0])(
    "MM-012: la comisión va en una consulta aparte; si falla (%i, 0 = red), el pago se aplica sin comisión",
    async (status) => {
      const rejecting = createStripeProvider({
        secretKey: "sk_test_integration000", // gitleaks:allow (valor ficticio de prueba)
        webhookSecret: SECRET,
        apiBase: "https://stripe.test",
        fetchImpl: (async (url: string) => {
          if (decodeURIComponent(url).includes("balance_transaction")) {
            if (status === 0) throw new TypeError("fetch failed");
            return new Response(JSON.stringify({ error: { type: "invalid_request_error" } }), {
              status,
            });
          }
          // Sin esa expansión, Stripe devuelve el cargo como id (sin movimiento de saldo).
          const id = new URL(url).pathname.split("/").pop()!;
          const s = structuredClone(sessions.get(id)!) as {
            payment_intent: { latest_charge: unknown };
          };
          s.payment_intent.latest_charge = "ch_sin_expandir";
          return new Response(JSON.stringify(s), { status: 200 });
        }) as unknown as typeof fetch,
      });
      const o = await order();
      paidWithFee(o.checkoutId);
      const t = Math.floor(Date.now() / 1000);
      const body = event(o.checkoutId);
      const sig = createHmac("sha256", SECRET).update(`${t}.${body}`).digest("hex");
      const r = await handleStripeWebhook({
        db: worker,
        provider: rejecting,
        headers: new Headers({ "stripe-signature": `t=${t},v1=${sig}` }),
        rawBody: body,
        now: new Date(),
        log,
      });
      expect(r).toMatchObject({ status: 200, body: { outcome: "paid" } });
      expect((await state(o.orderId)).payment_status).toBe("paid");
      expect(await feeOf(o.paymentId)).toBeNull();
    },
  );

  it("si registrar la comisión falla, el pago se aplica igual", async () => {
    const o = await order();
    paidWithFee(o.checkoutId);
    const r = await deliver(event(o.checkoutId), { db: failingFees });
    expect(r).toMatchObject({ status: 200, body: { outcome: "paid" } });
    expect((await state(o.orderId)).payment_status).toBe("paid");
    expect(await feeOf(o.paymentId)).toBeNull();
  });
});

describe("webhook de Stripe (§34.4)", () => {
  it("firma inválida → 401 y evento de seguridad; nada se aplica", async () => {
    const o = await order();
    sessions.get(o.checkoutId)!.payment_status = "paid";
    const r = await deliver(event(o.checkoutId), { secret: "whsec_otro00000000000" });
    expect(r.status).toBe(401);
    expect((await state(o.orderId)).status).toBe("pending_payment");
    const [ev] = await admin<{ n: number }[]>`
      select count(*)::int as n from audit.security_events where type = 'payment.webhook_bad_signature'`;
    expect(ev!.n).toBeGreaterThan(0);
  });

  it("marca de tiempo vencida (replay) → 401", async () => {
    const o = await order();
    const r = await deliver(event(o.checkoutId), { at: Math.floor(Date.now() / 1000) - 600 });
    expect(r.status).toBe(401);
  });

  it("cuenta inexistente → 404 genérico", async () => {
    const r = await deliver(event("cs_test_nada0000000", { account: "acct_noexiste000000" }));
    expect(r).toEqual({ status: 404, body: { received: false } });
  });

  it("pago confirmado por re-consulta; el duplicado no repite efectos", async () => {
    const o = await order();
    sessions.get(o.checkoutId)!.payment_status = "paid";
    sessions.get(o.checkoutId)!.status = "complete";
    const body = event(o.checkoutId);
    expect((await deliver(body)).body.outcome).toBe("paid");
    expect(await state(o.orderId)).toMatchObject({
      status: "open",
      payment_status: "paid",
      paid_total: String(o.amount),
    });
    expect((await deliver(body)).body.outcome).toBe("duplicate");
    const [n] = await admin<
      { n: number }[]
    >`select count(*)::int as n from public.payments where order_id = ${o.orderId}
                                             and status = 'succeeded'`;
    expect(n!.n).toBe(1);
  });

  it("fuera de orden: un evento posterior que la re-consulta contradice no retrocede el pago", async () => {
    const o = await order();
    sessions.get(o.checkoutId)!.payment_status = "paid";
    await deliver(event(o.checkoutId));
    // Llega tarde un evento de fallo; la sesión re-consultada sigue pagada → sin cambios.
    expect(
      (await deliver(event(o.checkoutId, { type: "checkout.session.async_payment_failed" }))).body
        .outcome,
    ).toBe("ignored");
    expect((await state(o.orderId)).payment_status).toBe("paid");
  });

  it("monto alterado → needs_attention y NO pagado", async () => {
    const o = await order();
    Object.assign(sessions.get(o.checkoutId)!, { payment_status: "paid", amount_total: 1 });
    expect((await deliver(event(o.checkoutId))).body.outcome).toBe("mismatch");
    expect(await state(o.orderId)).toMatchObject({
      status: "pending_payment",
      needs_attention: true,
    });
  });

  it("moneda alterada → mismatch", async () => {
    const o = await order();
    Object.assign(sessions.get(o.checkoutId)!, { payment_status: "paid", currency: "usd" });
    expect((await deliver(event(o.checkoutId))).body.outcome).toBe("mismatch");
    expect((await state(o.orderId)).status).toBe("pending_payment");
  });

  it("referencia de otro pedido → mismatch; sesión desconocida → unknown_payment", async () => {
    const a = await order();
    const b = await order();
    Object.assign(sessions.get(a.checkoutId)!, {
      payment_status: "paid",
      client_reference_id: b.paymentId,
    });
    expect((await deliver(event(a.checkoutId))).body.outcome).toBe("mismatch");
    expect((await state(a.orderId)).status).toBe("pending_payment");
    expect((await state(b.orderId)).status).toBe("pending_payment");
    expect((await deliver(event("cs_test_desconocida00"))).body.outcome).toBe("unknown_payment");
  });

  it("pago tardío sobre pedido vencido con existencias → se reabre y se cobra", async () => {
    const o = await order(2);
    await admin`update public.inventory_reservations set expires_at = now() - interval '1 minute'
                where order_id = ${o.orderId}`;
    await admin`select system.expire_orders()`;
    expect((await state(o.orderId)).status).toBe("cancelled");
    sessions.get(o.checkoutId)!.payment_status = "paid";
    expect((await deliver(event(o.checkoutId))).body.outcome).toBe("late_paid");
    expect(await state(o.orderId)).toMatchObject({ status: "open", payment_status: "paid" });
    const [r] = await admin<{ status: string }[]>`
      select status from public.inventory_reservations where order_id = ${o.orderId} and status = 'committed'`;
    expect(r?.status).toBe("committed");
  });

  it("pago tardío sin existencias → cancelado, pagado y en atención para reembolsar", async () => {
    const o = await order(3);
    await admin`update public.inventory_reservations set expires_at = now() - interval '1 minute'
                where order_id = ${o.orderId}`;
    await admin`select system.expire_orders()`;
    // Se vende todo lo disponible mientras tanto.
    const [l] = await admin<{ id: string; available: number }[]>`
      select id, available from public.inventory_levels where variant_id = ${variantId}`;
    await admin`select app.apply_inventory_movement(${storeId}, ${l!.id}, 'adjustment', ${-l!.available}, 0, 'Prueba: agotar')`;
    sessions.get(o.checkoutId)!.payment_status = "paid";
    expect((await deliver(event(o.checkoutId))).body.outcome).toBe("late_without_stock");
    expect(await state(o.orderId)).toMatchObject({
      status: "cancelled",
      payment_status: "paid",
      needs_attention: true,
    });
    await admin`select app.apply_inventory_movement(${storeId}, ${l!.id}, 'adjustment', 20, 0, 'Prueba: reponer')`;
  });

  it("reconciliación: un intento abierto con más de 15 minutos se re-consulta y aplica", async () => {
    const o = await order();
    // created_at es inmutable: se envejece el intento solo en esta prueba, sin triggers.
    await admin.begin(async (sql) => {
      await sql`set local session_replication_role = replica`;
      await sql`update public.payments set created_at = now() - interval '20 minutes' where id = ${o.paymentId}`;
    });
    sessions.get(o.checkoutId)!.payment_status = "paid";
    expect(await reconcilePayments({ db: worker, provider, log })).toBeGreaterThanOrEqual(1);
    expect((await state(o.orderId)).payment_status).toBe("paid");
  });

  it("producción: un evento de modo prueba se ignora sin tocar el pedido", async () => {
    const o = await order();
    sessions.get(o.checkoutId)!.status = "complete";
    sessions.get(o.checkoutId)!.payment_status = "paid";
    const r = await deliver(event(o.checkoutId), { requireLivemode: true });
    expect(r.body.outcome).toBe("ignored");
    expect((await state(o.orderId)).payment_status).not.toBe("paid");
  });

  it("account.application.deauthorized: la cuenta queda en error y deja de cobrar", async () => {
    const r = await deliver(
      JSON.stringify({
        id: `evt_${randomBytes(8).toString("hex")}`,
        type: "account.application.deauthorized",
        account: ACCOUNT,
        created: Math.floor(Date.now() / 1000),
        data: { object: { id: "ca_x", object: "application" } },
      }),
    );
    expect(r.body.outcome).toBe("account_deauthorized");
    const [a] = await admin<{ status: string }[]>`
      select status from public.payment_accounts where id = ${accountId}`;
    expect(a!.status).toBe("error");
  });
});
