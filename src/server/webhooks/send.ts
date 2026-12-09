import "server-only";

import { lookup as dnsLookup } from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";

import { isPublicAddress } from "@/server/media/remote-fetch";
import { signPayload } from "@/server/security/hmac";

/**
 * Envío de un webhook saliente (MM-007). Mismas defensas SSRF que la descarga
 * de imágenes (`remote-fetch.ts`, GATE0 T-08):
 *   - solo `https` al puerto 443 y sin credenciales en la URL;
 *   - el host se resuelve aquí y se rechaza si CUALQUIER dirección no es
 *     pública; la conexión va a la IP ya validada (`lookup` fijo);
 *   - nunca sigue redirecciones (un 3xx cuenta como fallo);
 *   - tiempo máximo y tope de bytes de la respuesta (no se guarda el cuerpo).
 */
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024;

export interface WebhookSendOptions {
  timeoutMs?: number;
  maxResponseBytes?: number;
  resolve?: (hostname: string) => Promise<{ address: string; family: 4 | 6 }[]>;
  /** Solo desarrollo y pruebas (`REMOTE_FETCH_TEST_ORIGIN`): origen exacto aceptado aunque sea http o local. */
  testOrigin?: string;
  ca?: string | Buffer;
}

export type WebhookSendResult =
  | { ok: true; status: number }
  /** `blocked`: la dirección no está permitida; reintentar no sirve. */
  | { ok: false; status: number | null; error: string; blocked: boolean };

/**
 * Cabeceras de una entrega. La firma cubre `timestamp.cuerpo` (no cambia con
 * MM-009). `X-Pruva-Event-Id` es el id del evento, el mismo en cada reintento:
 * la entrega es «al menos una vez» y el receptor deduplica por él.
 * `X-Pruva-Delivery-Id` identifica la entrega a ese destino.
 */
export function signedHeaders(
  secret: string,
  body: string,
  nowSeconds: number,
  ids?: { eventId: string; deliveryId: string },
) {
  return {
    "content-type": "application/json",
    "user-agent": "PRUVA-Webhooks/1.0",
    "x-pruva-timestamp": String(nowSeconds),
    "x-pruva-signature": `sha256=${signPayload(secret, nowSeconds, body)}`,
    ...(ids ? { "x-pruva-event-id": ids.eventId, "x-pruva-delivery-id": ids.deliveryId } : {}),
  };
}

type Target = { url: URL; address: string; family: 4 | 6 };

const blocked = (error: string): WebhookSendResult => ({
  ok: false,
  status: null,
  error,
  blocked: true,
});
const failed = (error: string, status: number | null = null): WebhookSendResult => ({
  ok: false,
  status,
  error,
  blocked: false,
});

async function defaultResolve(hostname: string) {
  const all = await dnsLookup(hostname, { all: true, verbatim: true });
  return all.map((a) => ({ address: a.address, family: (a.family === 6 ? 6 : 4) as 4 | 6 }));
}

export async function resolveWebhookTarget(
  raw: string,
  options: WebhookSendOptions = {},
): Promise<Target | WebhookSendResult> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return blocked("url");
  }
  if (url.username || url.password) return blocked("credentials");
  const trustedTest = Boolean(options.testOrigin) && url.origin === options.testOrigin;
  if (!trustedTest) {
    if (url.protocol !== "https:") return blocked("scheme");
    if (url.port && url.port !== "443") return blocked("port");
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname)) {
    if (!trustedTest && !isPublicAddress(hostname)) return blocked("address");
    return { url, address: hostname, family: isIP(hostname) as 4 | 6 };
  }
  let addresses: { address: string; family: 4 | 6 }[];
  try {
    addresses = await (options.resolve ?? defaultResolve)(hostname);
  } catch {
    return failed("dns");
  }
  if (addresses.length === 0) return failed("dns");
  if (!trustedTest && addresses.some((a) => !isPublicAddress(a.address))) return blocked("address");
  return { url, address: addresses[0]!.address, family: addresses[0]!.family };
}

export async function sendWebhook(
  rawUrl: string,
  body: string,
  headers: Record<string, string>,
  options: WebhookSendOptions = {},
): Promise<WebhookSendResult> {
  const t = await resolveWebhookTarget(rawUrl, options);
  if ("ok" in t) return t;
  const timeoutMs = options.timeoutMs ?? WEBHOOK_TIMEOUT_MS;
  const cap = options.maxResponseBytes ?? WEBHOOK_MAX_RESPONSE_BYTES;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await new Promise<WebhookSendResult>((settle) => {
      let settled = false;
      const done = (r: WebhookSendResult) => {
        if (settled) return;
        settled = true;
        settle(r);
      };
      const client = t.url.protocol === "https:" ? https : http;
      const req = client.request(
        t.url,
        {
          method: "POST",
          agent: false,
          signal: controller.signal,
          ca: options.ca,
          headers: { ...headers, "content-length": String(Buffer.byteLength(body)) },
          lookup: ((_h: string, opts: { all?: boolean }, cb: (...args: unknown[]) => void) => {
            if (opts?.all) cb(null, [{ address: t.address, family: t.family }]);
            else cb(null, t.address, t.family);
          }) as never,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          // Se lee (y descarta) como mucho `cap` bytes para liberar la conexión.
          let size = 0;
          const finish = () => {
            if (status >= 200 && status < 300) done({ ok: true, status });
            else if (status >= 300 && status < 400) done(failed("redirect", status));
            else done(failed(`http_${status}`, status));
          };
          res.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > cap) {
              res.destroy();
              finish();
            }
          });
          res.on("end", finish);
          res.on("close", finish);
          res.on("error", finish);
        },
      );
      req.on("error", (error: NodeJS.ErrnoException) => {
        const tls = /CERT|SSL|TLS/i.test(error.code ?? "") || /certificate/i.test(error.message);
        done(
          controller.signal.aborted
            ? failed("timeout")
            : tls
              ? failed("tls")
              : failed(error.code ?? "network"),
        );
      });
      req.end(body);
    });
  } finally {
    clearTimeout(timer);
  }
}
