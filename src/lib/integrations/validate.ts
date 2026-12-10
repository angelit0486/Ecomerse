/**
 * Validación pura de los formularios de integraciones (MM-007). La base vuelve
 * a validar todo; esto solo da mensajes claros antes de llamar.
 */
export const API_SCOPE_OPTIONS = [
  { value: "orders:read", label: "Pedidos (lectura)" },
  { value: "products:read", label: "Productos (lectura)" },
  { value: "inventory:read", label: "Inventario (lectura)" },
] as const;

export const WEBHOOK_EVENT_OPTIONS = [
  { value: "order.paid", label: "Pedido pagado" },
  { value: "order.shipped", label: "Pedido enviado" },
  { value: "order.cancelled", label: "Pedido cancelado" },
] as const;

export const DELIVERY_STATUS_LABELS: Record<string, string> = {
  pending: "En espera",
  delivered: "Entregado",
  failed: "Falló, se reintentará",
  dead: "Sin entregar (agotó intentos)",
};

export type Validated<T> = { ok: true; value: T } | { ok: false; field: string; message: string };

export function validateKeyForm(
  name: string,
  scopes: string[],
): Validated<{ name: string; scopes: string[] }> {
  const n = name.trim();
  if (n.length < 1 || n.length > 80)
    return { ok: false, field: "name", message: "Ponle un nombre de 1 a 80 caracteres." };
  const allowed = new Set<string>(API_SCOPE_OPTIONS.map((o) => o.value));
  const unique = [...new Set(scopes)];
  if (unique.length === 0 || unique.some((s) => !allowed.has(s)))
    return { ok: false, field: "scopes", message: "Elige al menos un permiso de lectura." };
  return { ok: true, value: { name: n, scopes: unique } };
}

function privateLiteral(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (
    h === "localhost" ||
    h.endsWith(".localhost") ||
    h.endsWith(".internal") ||
    h.endsWith(".local")
  )
    return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const [a, b] = h.split(".").map(Number) as [number, number];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||
      a >= 224
    );
  }
  return h.includes(":"); // IPv6 literal: no se aceptan (la entrega valida igual).
}

export function validateEndpointForm(
  rawUrl: string,
  events: string[],
): Validated<{ url: string; events: string[] }> {
  const raw = rawUrl.trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return {
      ok: false,
      field: "url",
      message: "Escribe una dirección completa que empiece con https://.",
    };
  }
  if (url.protocol !== "https:")
    return { ok: false, field: "url", message: "Solo se aceptan direcciones https://." };
  if (url.username || url.password)
    return {
      ok: false,
      field: "url",
      message: "La dirección no puede llevar usuario ni contraseña.",
    };
  if (url.port && url.port !== "443")
    return { ok: false, field: "url", message: "Usa el puerto estándar de https (443)." };
  if (privateLiteral(url.hostname))
    return { ok: false, field: "url", message: "La dirección debe ser pública en internet." };
  if (raw.length > 500)
    return { ok: false, field: "url", message: "La dirección es demasiado larga." };
  const allowed = new Set<string>(WEBHOOK_EVENT_OPTIONS.map((o) => o.value));
  const unique = [...new Set(events)];
  if (unique.length === 0 || unique.some((e) => !allowed.has(e)))
    return { ok: false, field: "events", message: "Elige al menos un evento." };
  return { ok: true, value: { url: url.toString(), events: unique } };
}

/**
 * Entrega pendiente atascada (MM-009): lleva más de 15 minutos vencida, por
 * ejemplo porque faltaba la clave de cifrado. El panel deja reintentarla a mano
 * (la base acepta el mismo criterio en `webhook_delivery_retry`).
 */
export function stuckPending(
  status: string,
  nextAttemptAt: string | null,
  now: number = Date.now(),
): boolean {
  if (status !== "pending" || !nextAttemptAt) return false;
  return new Date(nextAttemptAt).getTime() < now - 15 * 60_000;
}

/**
 * MM-015 A.3: una pendiente vencida solo está «Detenida» si no tiene un job de
 * entrega esperando al ejecutor; si lo tiene, está «En cola». `queued` viene de
 * `public.webhook_deliveries_queued`.
 */
export function deliveryHold(
  status: string,
  nextAttemptAt: string | null,
  queued: boolean,
  now: number = Date.now(),
): "stalled" | "queued" | null {
  if (!stuckPending(status, nextAttemptAt, now)) return null;
  return queued ? "queued" : "stalled";
}
