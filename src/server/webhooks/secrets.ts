import "server-only";

import { randomBytes } from "node:crypto";

import { serverEnv } from "@/server/env";
import { parseKey, seal } from "@/server/security/secret-box";

/** Secreto de firma de un endpoint: se muestra una vez y se guarda cifrado. */
export function generateWebhookSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

/** Clave de cifrado de los secretos; null si falta `PAYMENT_CREDENTIALS_KEY`. */
export function webhookSealKey(): Buffer | null {
  const raw = serverEnv().PAYMENT_CREDENTIALS_KEY;
  return raw ? parseKey(raw) : null;
}

export function sealWebhookSecret(key: Buffer, secret: string, endpointId: string): string {
  return seal(key, secret, endpointId);
}
