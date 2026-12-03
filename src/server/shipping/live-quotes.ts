import type { Sql } from "@/server/db/role-clients";
import type { Logger } from "@/server/observability/logger";

import type { SkydropxApi } from "./skydropx";
import {
  loadCarrierConfig,
  originAddress,
  skydropxClient,
  type SkydropxEnvironment,
} from "./skydropx-account";

/**
 * Cotización en vivo del checkout (ADR-074, etapa 2). La base dice si hace
 * falta cotizar (cuenta, interruptor, CP, peso, límite por carrito); aquí se
 * llama a Skydropx FUERA de toda transacción (§44.10) y la respuesta se guarda
 * con `system.carrier_save_quotes`. El precio que se cobra sale siempre de esa
 * fila (regla 8). Cualquier fallo deja al checkout con las tarifas fijas.
 */

/** Tiempo máximo que el comprador espera a Skydropx antes de ver las tarifas fijas. */
export const QUOTE_DEADLINE_MS = 8_000;

interface QuoteRequest {
  needed: boolean;
  reason?: string;
  postal_code?: string;
  weight_g?: number;
  parcel_weight_g?: number;
  to?: { postal_code: string; state: string; city: string; neighborhood: string };
}

export interface LiveQuoteDeps {
  db: Sql;
  key: Buffer;
  previousKey?: Buffer | null;
  log: Logger;
  api?: (environment: SkydropxEnvironment) => Pick<SkydropxApi, "quote">;
  deadlineMs?: number;
}

export type QuoteOutcome = "not_needed" | "quoted" | "empty" | "failed";

class DeadlineError extends Error {}

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError("deadline")), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/** Cotiza el carrito si hace falta y guarda la respuesta. Nunca lanza: el checkout sigue. */
export async function refreshLiveQuotes(
  deps: LiveQuoteDeps,
  storeId: string,
  cartId: string,
): Promise<QuoteOutcome> {
  let req: QuoteRequest;
  try {
    const rows = await deps.db<{ value: QuoteRequest }[]>`
      select system.carrier_quote_request(${storeId}::uuid, ${cartId}::uuid) as value`;
    req = rows[0]?.value ?? { needed: false };
  } catch (error) {
    deps.log.warn("No se pudo revisar si hace falta cotizar con Skydropx", { error });
    return "failed";
  }
  if (!req.needed || !req.to || req.postal_code === undefined || req.weight_g === undefined) {
    return "not_needed";
  }

  const save = async (status: "ok" | "failed", quotationId: string | null, rates: unknown[]) => {
    const rows = await deps.db<{ value: number }[]>`
      select system.carrier_save_quotes(${storeId}::uuid, ${cartId}::uuid, ${req.postal_code!},
                                        ${req.weight_g!}, ${status}, ${quotationId},
                                        ${deps.db.json(rates as never)}) as value`;
    return rows[0]?.value ?? 0;
  };

  try {
    const cfg = await loadCarrierConfig(deps, storeId);
    if (!cfg?.origin || !cfg.liveRates || !cfg.platformEnabled) return "not_needed";
    const api = (deps.api ?? skydropxClient)(cfg.environment);
    const weightG = req.parcel_weight_g ?? cfg.parcel.defaultWeightG;
    const result = await withDeadline(
      api.quote(
        cfg.credentials,
        {
          from: originAddress(cfg.origin),
          to: {
            countryCode: "MX",
            postalCode: req.to.postal_code,
            state: req.to.state,
            city: req.to.city,
            neighborhood: req.to.neighborhood,
          },
          parcel: {
            lengthCm: cfg.parcel.lengthCm,
            widthCm: cfg.parcel.widthCm,
            heightCm: cfg.parcel.heightCm,
            weightKg: Math.max(weightG, 1) / 1000,
          },
        },
        { attempts: 5, intervalMs: 1_000 },
      ),
      deps.deadlineMs ?? QUOTE_DEADLINE_MS,
    );
    const rates = result.rates.slice(0, 20).map((r) => ({
      provider_rate_id: r.rateId,
      carrier: r.carrier,
      service: r.service,
      days: r.days,
      price: r.total,
      currency: r.currency,
    }));
    const saved = await save("ok", result.quotationId, rates);
    return saved > 0 ? "quoted" : "empty";
  } catch (error) {
    // Sin llaves ni datos del comprador en el registro (el logger redacta, §44.12).
    deps.log.warn("Skydropx no cotizó; el checkout usa las tarifas fijas", {
      error: error instanceof DeadlineError ? "deadline" : error,
      store_id: storeId,
    });
    try {
      await save("failed", null, []);
    } catch (saveError) {
      deps.log.warn("No se pudo registrar el fallo de cotización", { error: saveError });
    }
    return "failed";
  }
}
