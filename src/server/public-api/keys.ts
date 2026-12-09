import { createHash, randomBytes } from "node:crypto";

/**
 * Llaves de la API pública (MM-007). Forma: `pruva_<12 hex>_<43 base64url>`.
 * El prefijo (`pruva_<12 hex>`) es visible y sirve para buscar la llave; de la
 * llave completa solo se guarda su sha256. La llave se muestra una sola vez.
 */
export const API_SCOPES = ["orders:read", "products:read", "inventory:read"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export const SCOPE_LABELS: Record<ApiScope, string> = {
  "orders:read": "Pedidos (lectura)",
  "products:read": "Productos (lectura)",
  "inventory:read": "Inventario (lectura)",
};

const KEY_RE = /^(pruva_[0-9a-f]{12})_[A-Za-z0-9_-]{43}$/;

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

export function generateApiKey(random: (n: number) => Buffer = randomBytes): {
  key: string;
  prefix: string;
  hash: string;
} {
  const prefix = `pruva_${random(6).toString("hex")}`;
  const key = `${prefix}_${random(32).toString("base64url")}`;
  return { key, prefix, hash: hashApiKey(key) };
}

/** `Authorization: Bearer <llave>` → llave y prefijo; null si no tiene la forma. */
export function parseBearer(header: string | null): { key: string; prefix: string } | null {
  if (!header) return null;
  const m = /^Bearer ([^\s]{1,200})$/.exec(header.trim());
  if (!m) return null;
  const parts = KEY_RE.exec(m[1]!);
  return parts ? { key: m[1]!, prefix: parts[1]! } : null;
}

export function isApiScope(value: string): value is ApiScope {
  return (API_SCOPES as readonly string[]).includes(value);
}
