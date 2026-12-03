import { AppError } from "@/server/errors";
import type { Sql } from "@/server/db/role-clients";
import type { Logger } from "@/server/observability/logger";

import {
  SkydropxHttpError,
  type SkydropxApi,
  type SkydropxParty,
  type SkydropxShipment,
} from "./skydropx";
import {
  loadCarrierConfig,
  skydropxClient,
  type CarrierOrigin,
  type SkydropxEnvironment,
} from "./skydropx-account";

/**
 * Guía automática al confirmarse el pago (ADR-074, etapa 3). La base decide si
 * toca comprar (system.carrier_label_context); aquí se llama a Skydropx FUERA de
 * toda transacción (§44.10) y el resultado se guarda con
 * system.carrier_label_save, que registra el envío y avisa al cliente.
 *
 * Regla de dinero: la guía se marca «purchasing» justo antes del POST. Si no
 * llega respuesta (red, tiempo o error 5xx) no se sabe si Skydropx la cobró: se
 * manda a revisión y NUNCA se reintenta sola. Un 4xx sí es un rechazo seguro.
 */

type LabelApi = Pick<SkydropxApi, "token" | "quote" | "createShipment" | "getShipment">;

export interface LabelDeps {
  db: Sql;
  key: Buffer;
  previousKey?: Buffer | null;
  log: Logger;
  api?: (environment: SkydropxEnvironment) => LabelApi;
}

export type LabelOutcome =
  "none" | "purchased" | "awaiting_label" | "queued" | "failed" | "needs_review";

/** Skydropx aún no entrega la etiqueta, o pidió esperar: el job se reintenta. */
export class LabelPendingError extends Error {
  constructor(public readonly outcome: LabelOutcome) {
    super(`guía pendiente: ${outcome}`);
    this.name = "LabelPendingError";
  }
}

interface Destination {
  name: string;
  phone: string | null;
  email: string | null;
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  postal_code: string;
  country: string;
}

interface LabelContext {
  action: "buy" | "fetch" | "none";
  reason?: string;
  environment?: SkydropxEnvironment;
  provider_shipment_id?: string;
  provider_rate_id?: string;
  quotation_id?: string | null;
  carrier?: string | null;
  service?: string | null;
  reference?: string | null;
  consignment_note?: string | null;
  package_type?: string | null;
  parcel?: { length_cm: number; width_cm: number; height_cm: number; weight_g: number };
  to?: Destination;
}

interface SaveInput {
  status: "purchased" | "awaiting_label" | "queued" | "failed" | "needs_review";
  error?: string;
  provider_shipment_id?: string;
  provider_rate_id?: string;
  tracking_number?: string | null;
  tracking_url?: string | null;
  label_url?: string | null;
  carrier?: string | null;
  service?: string | null;
  cost?: number | null;
}

const same = (a: string | null | undefined, b: string | null | undefined) =>
  (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();

function fromOrigin(o: CarrierOrigin): SkydropxParty {
  return {
    countryCode: "MX",
    postalCode: o.postal_code,
    state: o.state,
    city: o.city,
    neighborhood: o.neighborhood,
    name: o.name,
    company: o.company,
    phone: o.phone,
    email: o.email,
    street: o.street,
    reference: o.reference,
  };
}

/** 4xx: Skydropx contestó que no (no se compró). Sin respuesta o 5xx: incierto. */
function classify(error: unknown): { status: "failed" | "needs_review" | "queued"; error: string } {
  if (error instanceof SkydropxHttpError) {
    if (error.httpStatus === 429) return { status: "queued", error: "rate_limited" };
    if (error.httpStatus === 401 || error.httpStatus === 403) {
      return { status: "failed", error: "credentials" };
    }
    if (error.httpStatus >= 400 && error.httpStatus < 500) {
      return { status: "failed", error: "rejected" };
    }
    return { status: "needs_review", error: "uncertain" };
  }
  if (error instanceof AppError && error.code === "validation_failed") {
    return { status: "failed", error: "invalid_address" };
  }
  return { status: "needs_review", error: "uncertain" };
}

function fromShipment(s: SkydropxShipment, rateId?: string): SaveInput {
  return {
    status: s.status === "ready" ? "purchased" : "awaiting_label",
    provider_shipment_id: s.shipmentId,
    provider_rate_id: rateId,
    tracking_number: s.trackingNumber,
    tracking_url: s.trackingUrl,
    label_url: s.labelUrl,
    carrier: s.carrier,
    service: s.service,
    cost: s.total,
  };
}

/**
 * Compra (o termina de recoger) la guía de un pedido. Devuelve el estado en que
 * quedó; lanza LabelPendingError cuando el job debe volver a intentarlo.
 */
export async function purchaseLabel(
  deps: LabelDeps,
  storeId: string,
  orderId: string,
): Promise<LabelOutcome> {
  const rows = await deps.db<{ value: LabelContext }[]>`
    select system.carrier_label_context(${storeId}::uuid, ${orderId}::uuid) as value`;
  const ctx = rows[0]?.value ?? { action: "none" };
  if (ctx.action === "none") {
    if (ctx.reason === "uncertain") {
      deps.log.warn("Guía de Skydropx con resultado incierto: queda en revisión", {
        store_id: storeId,
        order_id: orderId,
      });
    }
    return "none";
  }

  const save = async (input: SaveInput): Promise<LabelOutcome> => {
    const r = await deps.db<{ value: LabelOutcome }[]>`
      select system.carrier_label_save(${storeId}::uuid, ${orderId}::uuid,
                                       ${deps.db.json(input as never)}) as value`;
    return r[0]?.value ?? "none";
  };
  const done = (outcome: LabelOutcome): LabelOutcome => {
    if (outcome === "awaiting_label" || outcome === "queued") throw new LabelPendingError(outcome);
    return outcome;
  };

  const cfg = await loadCarrierConfig(deps, storeId);
  if (!cfg?.origin) {
    // Se desconectó entre el pago y el job: la base la descarta en el próximo intento.
    deps.log.warn("Guía de Skydropx sin cuenta conectada", { store_id: storeId });
    return "none";
  }
  const api = (deps.api ?? skydropxClient)(cfg.environment);

  if (ctx.action === "fetch") {
    try {
      const shipment = await api.getShipment(cfg.credentials, ctx.provider_shipment_id!);
      if (shipment.status === "failed") {
        return done(await save({ status: "needs_review", error: "label_failed" }));
      }
      return done(await save(fromShipment(shipment)));
    } catch (error) {
      if (error instanceof LabelPendingError) throw error;
      deps.log.warn("No se pudo consultar la guía en Skydropx", { error, store_id: storeId });
      return done(await save({ status: "queued", error: "provider_error" }));
    }
  }

  // action = buy. El token se pide ANTES de marcar la compra: si falla, no se
  // llamó al endpoint que cobra.
  try {
    await api.token(cfg.credentials);
  } catch (error) {
    const c = classify(error);
    if (c.status === "failed" && (await markPurchasing(deps, storeId, orderId))) {
      return done(await save({ status: "failed", error: c.error }));
    }
    deps.log.warn("Skydropx no dio token para la guía; se reintenta", { error, store_id: storeId });
    throw new LabelPendingError("queued");
  }

  const to = ctx.to!;
  if (!to.phone) {
    if (await markPurchasing(deps, storeId, orderId)) {
      return done(await save({ status: "failed", error: "recipient_phone" }));
    }
    return "none";
  }
  if (!(await markPurchasing(deps, storeId, orderId))) return "none";

  const destination: SkydropxParty = {
    countryCode: to.country,
    postalCode: to.postal_code,
    state: to.state,
    city: to.city,
    neighborhood: to.neighborhood,
    name: to.name,
    phone: to.phone,
    email: to.email ?? undefined,
    street: to.street,
  };
  const buy = (rateId: string) =>
    api.createShipment(cfg.credentials, {
      rateId,
      from: fromOrigin(cfg.origin!),
      to: destination,
      consignmentNote: ctx.consignment_note,
      packageType: ctx.package_type,
      reference: ctx.reference ?? undefined,
    });

  try {
    return done(await save(fromShipment(await buy(ctx.provider_rate_id!), ctx.provider_rate_id)));
  } catch (error) {
    if (error instanceof LabelPendingError) throw error;
    const first = classify(error);
    if (first.error !== "rejected") {
      deps.log.warn("Skydropx no compró la guía", { error: first.error, store_id: storeId });
      return done(await save(first));
    }
  }

  // Rechazo seguro: probablemente venció la tarifa (valen 24 h). Se cotiza de
  // nuevo y se compra el MISMO servicio de la misma paquetería, una sola vez.
  const p = ctx.parcel!;
  let rateId: string;
  try {
    const fresh = await api.quote(cfg.credentials, {
      from: fromOrigin(cfg.origin),
      to: destination,
      parcel: {
        lengthCm: p.length_cm,
        widthCm: p.width_cm,
        heightCm: p.height_cm,
        weightKg: Math.max(p.weight_g, 1) / 1000,
      },
    });
    const rate = fresh.rates.find(
      (r) => same(r.carrier, ctx.carrier) && same(r.service, ctx.service),
    );
    if (!rate) return done(await save({ status: "failed", error: "rate_unavailable" }));
    rateId = rate.rateId;
  } catch (error) {
    if (error instanceof LabelPendingError) throw error;
    // Cotizar no cobra: sin respuesta aquí, la guía sigue sin comprarse.
    deps.log.warn("Skydropx no recotizó la guía", { error, store_id: storeId });
    return done(await save({ status: "failed", error: "rate_unavailable" }));
  }
  try {
    return done(await save(fromShipment(await buy(rateId), rateId)));
  } catch (error) {
    if (error instanceof LabelPendingError) throw error;
    const c = classify(error);
    deps.log.warn("Skydropx no compró la guía tras recotizar", {
      error: c.error,
      store_id: storeId,
    });
    return done(await save(c));
  }
}

async function markPurchasing(deps: LabelDeps, storeId: string, orderId: string) {
  const r = await deps.db<{ value: boolean }[]>`
    select system.carrier_label_mark_purchasing(${storeId}::uuid, ${orderId}::uuid) as value`;
  return r[0]?.value === true;
}
