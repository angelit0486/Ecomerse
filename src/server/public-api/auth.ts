import { constantTimeEqual } from "@/server/security/hmac";

import { hashApiKey, parseBearer } from "./keys";

/**
 * Autenticación de la API pública: busca la llave por su prefijo y compara el
 * sha256 en tiempo constante (también cuando el prefijo no existe, contra un
 * hash de relleno, para no revelar qué prefijos existen por el tiempo). La
 * revocación, el alcance, el interruptor y el límite los decide la base con el
 * id de la llave: la tienda sale de la llave, nunca de la URL ni del cuerpo.
 */
export type ApiKeyLookup = (prefix: string) => Promise<{ key_id: string; key_hash: string } | null>;

const FILLER = "0".repeat(64);

export async function authenticateApiKey(
  authorization: string | null,
  lookup: ApiKeyLookup,
): Promise<{ ok: true; keyId: string } | { ok: false }> {
  const bearer = parseBearer(authorization);
  if (!bearer) return { ok: false };
  const row = await lookup(bearer.prefix);
  const match = constantTimeEqual(hashApiKey(bearer.key), row?.key_hash ?? FILLER);
  return row && match ? { ok: true, keyId: row.key_id } : { ok: false };
}
