import "server-only";

import { workerDb } from "@/server/db/role-clients";
import { serverEnv } from "@/server/env";
import { log } from "@/server/observability/logger";
import { parseKey } from "@/server/security/secret-box";
import { refreshLiveQuotes, type QuoteOutcome } from "@/server/shipping/live-quotes";

/**
 * Checkout: cotiza con Skydropx si la tienda lo tiene encendido (ADR-074). Sin
 * clave de cifrado en el entorno no hay llaves que abrir: tarifas fijas.
 */
export async function ensureLiveQuotes(storeId: string, cartId: string): Promise<QuoteOutcome> {
  const env = serverEnv();
  if (!env.PAYMENT_CREDENTIALS_KEY) return "not_needed";
  return refreshLiveQuotes(
    {
      db: workerDb(),
      key: parseKey(env.PAYMENT_CREDENTIALS_KEY),
      previousKey: env.PAYMENT_CREDENTIALS_KEY_PREVIOUS
        ? parseKey(env.PAYMENT_CREDENTIALS_KEY_PREVIOUS)
        : null,
      log: log.child({ route: "checkout.live_quotes" }),
    },
    storeId,
    cartId,
  );
}
