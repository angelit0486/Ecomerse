import { randomBytes, randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createLogger } from "@/server/observability/logger";
import { verifySignedPayload } from "@/server/security/hmac";
import { createWebhookHandlers } from "@/server/webhooks/handlers";
import { generateWebhookSecret, sealWebhookSecret } from "@/server/webhooks/secrets";
import type { WebhookSendResult } from "@/server/webhooks/send";

/**
 * MM-009: entrega de webhooks de punta a punta contra un servidor HTTP local
 * de pruebas (nunca un destino real). El job `webhook.deliver` corre como
 * system_worker, firma el cuerpo, manda las cabeceras de evento y entrega, y
 * tras rotar el secreto (RPC como la dueña) la siguiente entrega se firma con
 * el nuevo. Sin la clave de cifrado, la entrega se reprograma sin gastar
 * intentos.
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 2, onnotice: () => {} });
const worker = postgres(process.env.TEST_WORKER_DATABASE_URL!, {
  max: 2,
  prepare: false,
  onnotice: () => {},
});
const log = createLogger({ sink: () => {} });
const run = Math.random().toString(36).slice(2, 8);
const KEY = randomBytes(32); // clave de cifrado ficticia, solo de esta prueba

type Received = { headers: IncomingHttpHeaders; body: string };
const received: Received[] = [];
let server: Server;
let localUrl = "";
let storeId = "";
let ownerId = "";
let endpointId = "";
let secret = "";

async function as<T>(sub: string, fn: (sql: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return (await admin.begin(async (sql) => {
    await sql`select set_config('request.jwt.claims', ${JSON.stringify({
      sub,
      role: "authenticated",
      aal: "aal2",
    })}, true), set_config('role', 'authenticated', true)`;
    return fn(sql);
  })) as T;
}

/** El destino guardado es https público; el envío de prueba va al servidor local. */
const localSend = async (
  _url: string,
  body: string,
  headers: Record<string, string>,
): Promise<WebhookSendResult> => {
  const res = await fetch(localUrl, { method: "POST", body, headers });
  return res.ok
    ? { ok: true, status: res.status }
    : { ok: false, status: res.status, error: `http_${res.status}`, blocked: false };
};

async function deliver(deliveryId: string, keys: { key: Buffer } | null = { key: KEY }) {
  const [[, handler]] = createWebhookHandlers({ db: worker as never, keys, send: localSend }) as [
    [string, (job: unknown, ctx: unknown) => Promise<void>],
  ];
  await handler(
    {
      id: "job",
      type: "webhook.deliver",
      storeId,
      payload: { delivery_id: deliveryId },
      attempts: 1,
      maxAttempts: 3,
    },
    { log, deadline: Date.now() + 10_000 },
  );
}

async function newDelivery(): Promise<{ id: string; eventId: string }> {
  const eventId = randomUUID();
  const [d] = await admin<{ id: string }[]>`
    insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload)
    values (${storeId}, ${endpointId}, ${eventId}, 'order.paid',
            ${admin.json({ id: eventId, type: "order.paid", data: { number: "#1001" } })})
    returning id`;
  return { id: d!.id, eventId };
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => {
      received.push({ headers: req.headers, body });
      res.writeHead(200).end("ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  localUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;

  const [plan] = await admin<{ id: string }[]>`
    insert into public.plans (key, name) values ('webhook_it_plan', 'webhook_it_plan')
    on conflict (key) do update set name = excluded.name returning id`;
  await admin`insert into public.plan_entitlements (plan_id, key, value_int)
              values (${plan!.id}, 'max_stores', 2), (${plan!.id}, 'max_staff', 5), (${plan!.id}, 'max_products', 10)
              on conflict (plan_id, key) do update set value_int = excluded.value_int`;
  const [org] = await admin<{ id: string }[]>`
    insert into public.organizations (name, slug, country)
    values ('Org webhooks', ${`org-webhooks-${run}`}, 'MX') returning id`;
  await admin`insert into public.subscriptions (organization_id, plan_id, status)
              values (${org!.id}, ${plan!.id}, 'active')`;
  const [s] = await admin<{ id: string }[]>`
    insert into public.stores (organization_id, name, handle, currency, country, timezone)
    values (${org!.id}, 'Webhooks', ${`webhooks-${run}`}, 'MXN', 'MX', 'America/Mexico_City') returning id`;
  storeId = s!.id;
  await admin`insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
              values ('public_api', 'store', ${storeId}, true, 'prueba de integración MM-009')`;
  const [owner] = await admin<{ id: string }[]>`
    insert into auth.users (id, email) values (gen_random_uuid(), ${`owner-${run}@webhooks.test`}) returning id`;
  ownerId = owner!.id;
  await admin`insert into public.organization_members (organization_id, user_id, role)
              values (${org!.id}, ${ownerId}, 'org_owner')`;
  endpointId = randomUUID();
  secret = generateWebhookSecret();
  await admin`insert into public.webhook_endpoints (id, store_id, url, events, secret_ciphertext)
              values (${endpointId}, ${storeId}, 'https://erp.example.test/pruva', ${["order.paid"]},
                      ${sealWebhookSecret(KEY, secret, endpointId)})`;
});

afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await worker.end();
  await admin.end();
});

const status = async (id: string) =>
  (
    await admin<{ status: string; attempts: number }[]>`
      select status, attempts from public.webhook_deliveries where id = ${id}`
  )[0]!;

describe("webhook.deliver de punta a punta", () => {
  it("entrega firmada con las cabeceras de evento y de entrega", async () => {
    const d = await newDelivery();
    await deliver(d.id);
    expect(await status(d.id)).toMatchObject({ status: "delivered", attempts: 1 });
    const got = received.at(-1)!;
    expect(got.headers["x-pruva-event-id"]).toBe(d.eventId);
    expect(got.headers["x-pruva-delivery-id"]).toBe(d.id);
    const ok = verifySignedPayload({
      secret,
      timestamp: String(got.headers["x-pruva-timestamp"]),
      signature: String(got.headers["x-pruva-signature"]).replace(/^sha256=/, ""),
      body: got.body,
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    expect(ok).toBe(true);
  });

  it("tras rotar el secreto, la siguiente entrega se firma con el nuevo", async () => {
    const fresh = generateWebhookSecret();
    await as(
      ownerId,
      (sql) => sql`
      select public.webhook_endpoint_rotate_secret(${storeId}, ${endpointId},
                                                   ${sealWebhookSecret(KEY, fresh, endpointId)})`,
    );
    const d = await newDelivery();
    await deliver(d.id);
    expect((await status(d.id)).status).toBe("delivered");
    const got = received.at(-1)!;
    const check = (s: string) =>
      verifySignedPayload({
        secret: s,
        timestamp: String(got.headers["x-pruva-timestamp"]),
        signature: String(got.headers["x-pruva-signature"]).replace(/^sha256=/, ""),
        body: got.body,
        nowSeconds: Math.floor(Date.now() / 1000),
      });
    expect(check(fresh)).toBe(true);
    expect(check(secret)).toBe(false);
    // La auditoría registra la rotación sin el secreto.
    const [a] = await admin<{ n: number; leaks: number }[]>`
      select count(*)::int as n,
             count(*) filter (where coalesce(after::text, '') || coalesce(metadata::text, '') like ${`%${fresh}%`})::int as leaks
        from audit.audit_logs where action = 'webhook_endpoint.secret_rotated' and store_id = ${storeId}`;
    expect(a).toEqual({ n: 1, leaks: 0 });
  });

  it("sin la clave de cifrado se reprograma en 15 min sin gastar intentos ni enviar", async () => {
    const d = await newDelivery();
    const before = received.length;
    await deliver(d.id, null);
    expect(received.length).toBe(before);
    const [row] = await admin<{ status: string; attempts: number; mins: number }[]>`
      select status, attempts,
             round(extract(epoch from next_attempt_at - now()) / 60)::int as mins
        from public.webhook_deliveries where id = ${d.id}`;
    expect(row).toEqual({ status: "pending", attempts: 0, mins: 15 });
    const [job] = await admin<{ n: number }[]>`
      select count(*)::int as n from system.jobs
       where type = 'webhook.deliver' and payload ->> 'delivery_id' = ${d.id}
         and run_after > now() + interval '14 minutes'`;
    expect(job!.n).toBe(1);
  });
});
