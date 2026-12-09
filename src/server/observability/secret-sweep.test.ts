import { describe, expect, it, vi } from "vitest";

import { runJobs } from "@/server/jobs/runner";
import type { JobRecord, JobStore } from "@/server/jobs/types";
import { createRetentionHandlers } from "@/server/maintenance/retention";
import type { MercadoPagoProvider } from "@/server/payments/mercadopago";
import { handleMercadoPagoWebhook } from "@/server/payments/mercadopago-webhook";
import type { StripeProvider } from "@/server/payments/stripe";
import { handleStripeWebhook } from "@/server/payments/webhook";
import { seal } from "@/server/security/secret-box";
import { fetchStoreText } from "@/server/notifications/store-texts-db";
import { createWebhookHandlers } from "@/server/webhooks/handlers";

import { sqlRecorder } from "../../../tests/support/sql-recorder";
import { errorFields } from "./errors";
import { createLogger } from "./logger";
import { redactString } from "./redact";

/**
 * Barrido de secretos (MM-012 B3): se ejecutan los caminos de pagos, entregas
 * de webhooks, retención y el ejecutor de jobs con valores ficticios sembrados
 * en errores, cuerpos y respuestas, y ninguna línea de log los contiene.
 *
 * Los valores con forma de llave se arman en tiempo de ejecución (no son
 * llaves reales y así no parecen una en el código).
 */
const SECRETS = {
  pruvaKey: ["pruva", "abcd1234", "efgh5678"].join("_"),
  whsec: ["whsec", "Zx9Qw8Er7Ty6Ui5Op4"].join("_"),
  stripeKey: ["sk", "live", "51HfakeFAKEfake0000"].join("_"),
  bearer: `Bearer ${["tok", "abcdefghijklmnop"].join("_")}`,
  email: "cliente.sembrado@correo.mx",
  phone: "+52 55 1234 5678",
  body: '{"card_number":"4242424242424242"}',
  exception: "valor-ultrasecreto-9f8e7d",
};
const SECRET_VALUES = Object.values(SECRETS);
const LOOSE_FRAGMENTS = [
  "abcd1234",
  "Zx9Qw8Er7Ty6Ui5Op4",
  "51HfakeFAKEfake0000",
  "abcdefghijklmnop",
  "cliente.sembrado",
  "1234 5678",
  "4242424242424242",
  "ultrasecreto",
];
const poisoned = () =>
  Object.assign(
    new Error(
      `fallo ${SECRETS.exception} ${SECRETS.pruvaKey} ${SECRETS.whsec} ${SECRETS.stripeKey} ` +
        `${SECRETS.bearer} ${SECRETS.email} ${SECRETS.phone} ${SECRETS.body}`,
    ),
    { code: "XX000" },
  );

function spyLogger() {
  const lines: string[] = [];
  return { lines, log: createLogger({ level: "debug", sink: (l) => lines.push(l) }) };
}

function expectClean(lines: string[]) {
  expect(lines.length).toBeGreaterThan(0);
  const all = lines.join("\n");
  for (const v of SECRET_VALUES) expect(all).not.toContain(v);
  for (const f of LOOSE_FRAGMENTS) expect(all).not.toContain(f);
}

const PAYMENT = "0190a000-0000-7000-8000-000000000001";

describe("barrido de secretos en los logs (MM-012 B3)", () => {
  it("errorFields nunca incluye el mensaje ni la pila", () => {
    const fields = errorFields(poisoned());
    expect(fields).toEqual({ error_name: "Error", error_code: "XX000" });
    expect(
      JSON.stringify(errorFields({ code: SECRETS.exception + " con espacios" })),
    ).not.toContain("ultrasecreto");
  });

  it("la redacción de textos cubre las llaves con prefijo, Bearer, correo y teléfono", () => {
    const out = redactString(
      [
        SECRETS.pruvaKey,
        SECRETS.whsec,
        SECRETS.stripeKey,
        SECRETS.bearer,
        SECRETS.email,
        SECRETS.phone,
      ].join(" "),
    );
    for (const f of LOOSE_FRAGMENTS.slice(0, 6)) expect(out).not.toContain(f);
  });

  it("webhook de Stripe: un fallo al consultar no filtra nada y la línea lleva correlation_id", async () => {
    const { lines, log } = spyLogger();
    const provider = {
      verifyWebhook: vi.fn(async () => ({
        ok: true,
        eventId: "evt_1",
        type: "checkout.session.completed",
        signedAt: new Date(),
        livemode: false,
        account: "acct_1",
        checkoutId: "cs_1",
        reference: PAYMENT,
      })),
      fetchSession: vi.fn(async () => {
        throw poisoned();
      }),
      fetchProcessorFee: vi.fn(async () => null),
    } as unknown as StripeProvider;
    const { db } = sqlRecorder((q) => {
      if (q.includes("payment_account_for_webhook"))
        return [{ id: "acc", store_id: "st", status: "active" }];
      if (q.includes("record_payment_event")) return [{ r: { id: "pe_1", processed: false } }];
      if (q.includes("payment_for_provider_ref"))
        return [
          {
            p: {
              id: PAYMENT,
              order_id: "ord",
              store_id: "st",
              status: "pending",
              provider_checkout_id: "cs_1",
              account: { id: "acc", provider: "stripe", mode: "test", public_config: {} },
            },
          },
        ];
      return [];
    });
    const res = await handleStripeWebhook({
      db,
      provider,
      headers: new Headers({ authorization: SECRETS.bearer }),
      rawBody: SECRETS.body,
      now: new Date(),
      log,
    });
    expect(res.status).toBe(500);
    expectClean(lines);
    const failed = lines.map((l) => JSON.parse(l)).find((l) => l.msg === "payment.webhook_failed");
    expect(failed).toMatchObject({ correlation_id: "pe_1", error_code: "XX000" });
  });

  it("webhook de Mercado Pago: un fallo al consultar no filtra nada", async () => {
    const { lines, log } = spyLogger();
    const provider = {
      verifyWebhook: vi.fn(async () => ({
        ok: true,
        eventId: "e1",
        type: "payment.updated",
        signedAt: new Date(),
        livemode: false,
        account: "999",
        providerPaymentId: "123",
      })),
      fetchPayment: vi.fn(async () => {
        throw poisoned();
      }),
    } as unknown as MercadoPagoProvider;
    const { db } = sqlRecorder((q) => {
      if (q.includes("payment_account_for_webhook"))
        return [{ id: "acc", store_id: "st", status: "active", mode: "test" }];
      if (q.includes("record_payment_event")) return [{ r: { id: "pe_2", processed: false } }];
      return [];
    });
    const res = await handleMercadoPagoWebhook({
      db,
      provider,
      url: new URL("https://x.test/hook"),
      headers: new Headers(),
      rawBody: SECRETS.body,
      now: new Date(),
      log,
    });
    expect(res.status).toBe(500);
    expectClean(lines);
  });

  it("webhook.deliver: ni el secreto del destino ni el cuerpo ni la respuesta salen en el log", async () => {
    const { lines, log } = spyLogger();
    const key = Buffer.alloc(32, 7); // valor ficticio de prueba
    const endpoint = "0191f3a0-0000-7000-8000-0000000000e1";
    const db = ((strings: TemplateStringsArray) => {
      const q = strings.join("?");
      if (q.includes("webhook_delivery_claim"))
        return Promise.resolve([
          {
            claimed: {
              delivery_id: "d1",
              store_id: "s1",
              endpoint_id: endpoint,
              url: "https://destino.ejemplo.com/h",
              secret_ciphertext: seal(key, SECRETS.whsec, endpoint),
              event_id: "evt-pruva-1",
              event_type: "order.paid",
              payload: { email: SECRETS.email, phone: SECRETS.phone, note: SECRETS.body },
              attempts: 1,
            },
          },
        ]);
      if (q.includes("webhook_delivery_finish")) return Promise.resolve([{ status: "failed" }]);
      return Promise.resolve([]);
    }) as never;
    const [, handler] = createWebhookHandlers({
      db,
      keys: { key },
      send: async () => ({ ok: false, status: 500, error: "http_500", blocked: false }),
    })[0]!;
    await handler!(
      {
        id: "j1",
        type: "webhook.deliver",
        storeId: "s1",
        payload: { delivery_id: "d1" },
        attempts: 1,
        maxAttempts: 8,
      },
      { log, deadline: Date.now() + 10_000 },
    );
    expectClean(lines);
    const failed = lines
      .map((l) => JSON.parse(l))
      .find((l) => l.msg === "webhooks.delivery.failed");
    expect(failed).toMatchObject({
      correlation_id: "evt-pruva-1",
      error_code: "http_500",
      delivery_id: "d1",
    });
  });

  it("textos de la tienda para correos: un fallo de la base no filtra el mensaje (MM-014 A.5)", async () => {
    const { lines, log } = spyLogger();
    const { db } = sqlRecorder(() => {
      throw poisoned();
    });
    await expect(fetchStoreText(db, PAYMENT, "order_created", log)).resolves.toBeNull();
    expectClean(lines);
    expect(lines.join("\n")).toContain('"error_code":"XX000"');
  });

  it("retención: un fallo de la base no filtra el mensaje", async () => {
    const { lines, log } = spyLogger();
    const { db } = sqlRecorder(() => {
      throw poisoned();
    });
    const handler = new Map(createRetentionHandlers({ db })).get("data.retention")!;
    const job: JobRecord = {
      id: "j2",
      type: "data.retention",
      storeId: null,
      payload: {},
      attempts: 1,
      maxAttempts: 3,
    };
    await expect(handler(job, { log, deadline: Date.now() + 60_000 })).rejects.toThrow();
    expectClean(lines);
  });

  it("ejecutor de jobs: el error de un handler no llega al log (solo nombre y código)", async () => {
    const { lines, log } = spyLogger();
    let claimed = false;
    const store: JobStore = {
      claim: async () => {
        if (claimed) return [];
        claimed = true;
        return [
          {
            id: "j3",
            type: "demo.fail",
            storeId: null,
            payload: { event_id: "pe_9" },
            attempts: 1,
            maxAttempts: 3,
          },
        ];
      },
      complete: async () => true,
      release: async () => true,
      fail: async () => "queued",
    } as unknown as JobStore;
    const registry = new Map([
      [
        "demo.fail",
        async (_job: JobRecord, ctx: { log: typeof log }) => {
          ctx.log.info("dentro del job");
          throw poisoned();
        },
      ],
    ]);
    const result = await runJobs({ store, registry: registry as never, workerId: "w", log });
    expect(result.retried).toBe(1);
    expectClean(lines);
    const inside = lines.map((l) => JSON.parse(l)).find((l) => l.msg === "dentro del job");
    expect(inside).toMatchObject({ correlation_id: "j3", origin_event_id: "pe_9" });
    expect(lines.some((l) => l.includes('"jobs.job.failed"'))).toBe(true);
  });
});
