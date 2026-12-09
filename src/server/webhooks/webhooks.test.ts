import http from "node:http";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { resolveWebhookTarget, sendWebhook, signedHeaders } = await import("./send");
const { createWebhookHandlers } = await import("./handlers");
const { seal } = await import("@/server/security/secret-box");
const { verifySignedPayload } = await import("@/server/security/hmac");

// Valor ficticio de prueba: no es una clave real.
const TEST_KEY = Buffer.alloc(32, 7);

let server: http.Server;
let origin = "";
const received: { headers: http.IncomingHttpHeaders; body: string; path: string }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      received.push({ headers: req.headers, body, path: req.url ?? "" });
      if (req.url === "/redirect") {
        res.writeHead(302, { location: "http://169.254.169.254/latest" }).end();
      } else if (req.url === "/fail") {
        res.writeHead(500).end("x".repeat(200_000));
      } else if (req.url === "/slow") {
        setTimeout(() => res.writeHead(200).end(), 1_000);
      } else {
        res.writeHead(204).end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe("firma", () => {
  it("vector fijo: HMAC-SHA256 de `${ts}.${body}`", () => {
    const h = signedHeaders("whsec_prueba", '{"a":1}', 1_700_000_000);
    expect(h["x-pruva-timestamp"]).toBe("1700000000");
    // Calculado aparte: printf '1700000000.{"a":1}' | openssl dgst -sha256 -hmac whsec_prueba
    expect(h["x-pruva-signature"]).toBe(
      "sha256=0ca0bb9c916989fb6c1d1eb729a180da30cb078b7cbe551c8f8da0ec452ac9db",
    );
    expect(
      verifySignedPayload({
        secret: "whsec_prueba",
        timestamp: h["x-pruva-timestamp"],
        signature: h["x-pruva-signature"].slice("sha256=".length),
        body: '{"a":1}',
        nowSeconds: 1_700_000_030,
      }),
    ).toBe(true);
    expect(
      verifySignedPayload({
        secret: "whsec_prueba",
        timestamp: h["x-pruva-timestamp"],
        signature: h["x-pruva-signature"].slice("sha256=".length),
        body: '{"a":2}',
        nowSeconds: 1_700_000_030,
      }),
    ).toBe(false);
  });
  it("vector fijo con los ids del evento y la entrega: misma firma", () => {
    const h = signedHeaders("whsec_prueba", '{"a":1}', 1_700_000_000, {
      eventId: "0191f3a0-0000-7000-8000-00000000e001",
      deliveryId: "0191f3a0-0000-7000-8000-00000000d001",
    });
    expect(h["x-pruva-signature"]).toBe(
      "sha256=0ca0bb9c916989fb6c1d1eb729a180da30cb078b7cbe551c8f8da0ec452ac9db",
    );
    expect(h["x-pruva-event-id"]).toBe("0191f3a0-0000-7000-8000-00000000e001");
    expect(h["x-pruva-delivery-id"]).toBe("0191f3a0-0000-7000-8000-00000000d001");
  });
});

describe("SSRF", () => {
  const blockedFor = async (
    url: string,
    addresses = [{ address: "93.184.216.34", family: 4 as const }],
  ) => resolveWebhookTarget(url, { resolve: async () => addresses });

  it("rechaza http, otros puertos y credenciales", async () => {
    expect(await blockedFor("http://ejemplo.com/h")).toMatchObject({
      ok: false,
      error: "scheme",
      blocked: true,
    });
    expect(await blockedFor("https://ejemplo.com:8443/h")).toMatchObject({ error: "port" });
    expect(await blockedFor("https://u:p@ejemplo.com/h")).toMatchObject({ error: "credentials" });
  });
  it("rechaza IP privadas, loopback, link-local y metadatos", async () => {
    for (const ip of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "192.168.1.1", "172.16.0.1"]) {
      expect(await blockedFor(`https://${ip}/h`)).toMatchObject({
        error: "address",
        blocked: true,
      });
    }
    expect(await blockedFor("https://[::1]/h")).toMatchObject({ error: "address" });
  });
  it("rechaza un nombre que resuelve (aunque sea en parte) a una IP interna", async () => {
    expect(
      await blockedFor("https://interno.ejemplo.com/h", [
        { address: "93.184.216.34", family: 4 },
        { address: "10.1.2.3", family: 4 },
      ]),
    ).toMatchObject({ error: "address" });
  });
  it("acepta un nombre público y fija la IP validada", async () => {
    expect(await blockedFor("https://ejemplo.com/h")).toMatchObject({ address: "93.184.216.34" });
  });
});

describe("envío", () => {
  it("entrega 2xx con firma verificable", async () => {
    const body = JSON.stringify({ type: "order.paid" });
    const r = await sendWebhook(
      `${origin}/ok`,
      body,
      signedHeaders("whsec_prueba", body, 1_700_000_000),
      {
        testOrigin: origin,
      },
    );
    expect(r).toEqual({ ok: true, status: 204 });
    const last = received.at(-1)!;
    expect(last.body).toBe(body);
    expect(last.headers["x-pruva-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
  });
  it("no sigue redirecciones", async () => {
    const before = received.length;
    const r = await sendWebhook(`${origin}/redirect`, "{}", {}, { testOrigin: origin });
    expect(r).toMatchObject({ ok: false, status: 302, error: "redirect" });
    expect(received.length).toBe(before + 1);
  });
  it("5xx es fallo y el cuerpo no se acumula", async () => {
    const r = await sendWebhook(
      `${origin}/fail`,
      "{}",
      {},
      { testOrigin: origin, maxResponseBytes: 1024 },
    );
    expect(r).toMatchObject({ ok: false, status: 500 });
  });
  it("tiempo máximo", async () => {
    const r = await sendWebhook(`${origin}/slow`, "{}", {}, { testOrigin: origin, timeoutMs: 100 });
    expect(r).toMatchObject({ ok: false, error: "timeout" });
  });
  it("sin origen de pruebas, el servidor local queda bloqueado", async () => {
    expect(await sendWebhook(`${origin}/ok`, "{}", {})).toMatchObject({ ok: false, blocked: true });
  });
});

describe("job webhook.deliver", () => {
  const ENDPOINT = "0191f3a0-0000-7000-8000-0000000000e1";
  function harness(
    sendResult: { ok: boolean; status: number | null; error?: string },
    claimed = true,
  ) {
    const calls: { sql: string; values: unknown[] }[] = [];
    const db = ((strings: string[], ...values: unknown[]) => {
      const sql = strings.join("?");
      calls.push({ sql, values });
      if (sql.includes("webhook_delivery_claim"))
        return Promise.resolve([
          {
            claimed: claimed
              ? {
                  delivery_id: "d1",
                  store_id: "s1",
                  endpoint_id: ENDPOINT,
                  url: "https://destino.ejemplo.com/h",
                  secret_ciphertext: seal(TEST_KEY, "whsec_prueba", ENDPOINT),
                  event_id: "e1",
                  event_type: "order.paid",
                  payload: { id: "e1", type: "order.paid" },
                  attempts: 0,
                }
              : null,
          },
        ]);
      return Promise.resolve([{ status: sendResult.ok ? "delivered" : "failed" }]);
    }) as never;
    const sent: { url: string; body: string; headers: Record<string, string> }[] = [];
    const [, handler] = createWebhookHandlers({
      db,
      keys: { key: TEST_KEY },
      now: () => 1_700_000_000_000,
      send: async (url, body, headers) => {
        sent.push({ url, body, headers });
        return sendResult.ok
          ? { ok: true, status: sendResult.status ?? 200 }
          : {
              ok: false,
              status: sendResult.status,
              error: sendResult.error ?? "x",
              blocked: false,
            };
      },
    })[0]!;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    const run = () =>
      handler(
        {
          id: "j1",
          type: "webhook.deliver",
          storeId: "s1",
          payload: { delivery_id: "d1" },
          attempts: 0,
          maxAttempts: 3,
        },
        { log: log as never, deadline: Date.now() + 10_000 },
      );
    return { calls, sent, run, log };
  }

  it("entrega firmada y registra el éxito", async () => {
    const h = harness({ ok: true, status: 200 });
    await h.run();
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]!.headers["x-pruva-timestamp"]).toBe("1700000000");
    const finish = h.calls.find((c) => c.sql.includes("webhook_delivery_finish"))!;
    expect(finish.values).toEqual(["d1", true, 200, null]);
  });
  it("un fallo se registra para reintento (la base programa la espera)", async () => {
    const h = harness({ ok: false, status: 503, error: "http_503" });
    await h.run();
    const finish = h.calls.find((c) => c.sql.includes("webhook_delivery_finish"))!;
    expect(finish.values).toEqual(["d1", false, 503, "http_503"]);
  });
  it("sin entrega pendiente no envía nada", async () => {
    const h = harness({ ok: true, status: 200 }, false);
    await h.run();
    expect(h.sent).toHaveLength(0);
    expect(h.calls.some((c) => c.sql.includes("finish"))).toBe(false);
  });
  it("cabeceras del evento y de la entrega; la firma no cambia", async () => {
    const h = harness({ ok: true, status: 200 });
    await h.run();
    const sent = h.sent[0]!;
    expect(sent.headers["x-pruva-event-id"]).toBe("e1");
    expect(sent.headers["x-pruva-delivery-id"]).toBe("d1");
    expect(sent.headers["x-pruva-signature"]).toBe(
      signedHeaders("whsec_prueba", sent.body, 1_700_000_000)["x-pruva-signature"],
    );
  });
  it("sin PAYMENT_CREDENTIALS_KEY no reclama ni envía: reprograma en 15 min", async () => {
    const calls: string[] = [];
    const [, handler] = createWebhookHandlers({
      db: ((s: string[]) => (calls.push(s.join("?")), Promise.resolve([]))) as never,
      keys: null,
    })[0]!;
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
    await handler!(
      {
        id: "j",
        type: "webhook.deliver",
        storeId: "s1",
        payload: { delivery_id: "d1" },
        attempts: 0,
        maxAttempts: 3,
      },
      { log: log as never, deadline: 0 },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("webhook_delivery_postpone");
    expect(calls.some((c) => c.includes("claim"))).toBe(false);
    expect(log.warn).toHaveBeenCalledWith("webhooks.disabled_missing_key", {
      missing: "PAYMENT_CREDENTIALS_KEY",
    });
  });
});
