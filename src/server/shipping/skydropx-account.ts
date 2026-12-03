import type { Sql } from "@/server/db/role-clients";
import { AppError } from "@/server/errors";
import { openWithAny, seal } from "@/server/security/secret-box";

import {
  SKYDROPX_PRODUCTION_BASE,
  SkydropxApi,
  SkydropxHttpError,
  type SkydropxAddress,
  type SkydropxCredentials,
} from "./skydropx";

/**
 * Cuenta de Skydropx de cada tienda (ADR-074). Las llaves viven cifradas en
 * `system.carrier_credentials`; aquí se verifican contra Skydropx, se cifran y
 * se descifran solo en memoria. Toda llamada de red va fuera de transacciones
 * (§44.10) y ninguna llave llega a logs, auditoría ni al panel (§44.12).
 */

/** [NO VERIFICADO] Host de sandbox según una copia de terceros (docs/plan/SKYDROPX.md). */
export const SKYDROPX_SANDBOX_BASE = "https://sb-pro.skydropx.com";

export type SkydropxEnvironment = "sandbox" | "production";

export function skydropxBase(environment: SkydropxEnvironment): string {
  return environment === "sandbox" ? SKYDROPX_SANDBOX_BASE : SKYDROPX_PRODUCTION_BASE;
}

/** Un cliente por ambiente: cada uno guarda en memoria los tokens de sus cuentas. */
const clients = new Map<SkydropxEnvironment, SkydropxApi>();
export function skydropxClient(environment: SkydropxEnvironment): SkydropxApi {
  let api = clients.get(environment);
  if (!api) {
    api = new SkydropxApi({ apiBase: skydropxBase(environment) });
    clients.set(environment, api);
  }
  return api;
}

/** Dato autenticado del sobre: ligado a la tienda y al campo (no se intercambian). */
export function carrierCredentialContext(storeId: string, field: "client_id" | "client_secret") {
  return `skydropx:${storeId}:${field}`;
}

/** Últimos 4 caracteres del Client ID: reconoce la cuenta sin mostrar la llave. */
export function credentialsHint(clientId: string): string {
  return clientId.replace(/[^A-Za-z0-9_-]/g, "").slice(-4);
}

const KEY_RE = /^[A-Za-z0-9_.~+/=-]{8,256}$/;

/** Valida el formato antes de llamar a Skydropx (sin espacios, longitud razonable). */
export function parseCredentials(clientId: string, clientSecret: string): SkydropxCredentials {
  const id = clientId.trim();
  const secret = clientSecret.trim();
  const fields: Record<string, string> = {};
  if (!KEY_RE.test(id))
    fields.client_id = "Pega el Client ID completo, tal como aparece en Skydropx.";
  if (!KEY_RE.test(secret)) {
    fields.client_secret = "Pega el Client Secret completo, tal como aparece en Skydropx.";
  }
  if (Object.keys(fields).length > 0) {
    throw new AppError("validation_failed", Object.values(fields)[0], { fields });
  }
  return { clientId: id, clientSecret: secret };
}

export interface ConnectDeps {
  db: Sql;
  key: Buffer;
  api?: (environment: SkydropxEnvironment) => Pick<SkydropxApi, "token">;
}

/**
 * Comprueba las llaves pidiendo un token a Skydropx y, si las acepta, las guarda
 * cifradas. El permiso shipping.manage se comprobó antes con la sesión de la persona.
 */
export async function connectSkydropx(
  deps: ConnectDeps,
  input: { storeId: string; environment: SkydropxEnvironment; credentials: SkydropxCredentials },
): Promise<void> {
  const api = (deps.api ?? skydropxClient)(input.environment);
  try {
    await api.token(input.credentials);
  } catch (error) {
    if (error instanceof SkydropxHttpError && [400, 401, 403].includes(error.httpStatus)) {
      throw new AppError(
        "validation_failed",
        input.environment === "sandbox"
          ? "Skydropx no aceptó esas llaves en modo de pruebas. ¿Son las de sandbox?"
          : "Skydropx no aceptó esas llaves. Revisa que sean las de producción y que estén activas.",
        { fields: { client_secret: "Skydropx no aceptó estas llaves." }, cause: error },
      );
    }
    throw error;
  }
  const { storeId, credentials } = input;
  await deps.db`
    select system.carrier_connect(
      ${storeId}::uuid, ${input.environment},
      ${seal(deps.key, credentials.clientId, carrierCredentialContext(storeId, "client_id"))},
      ${seal(deps.key, credentials.clientSecret, carrierCredentialContext(storeId, "client_secret"))},
      ${credentialsHint(credentials.clientId)})`;
}

export interface CarrierOrigin {
  name: string;
  company?: string;
  phone: string;
  email?: string;
  street: string;
  neighborhood: string;
  city: string;
  state: string;
  postal_code: string;
  country: "MX";
  reference?: string;
}

export interface CarrierConfig {
  storeId: string;
  environment: SkydropxEnvironment;
  credentials: SkydropxCredentials;
  origin: CarrierOrigin | null;
  parcel: { lengthCm: number; widthCm: number; heightCm: number; defaultWeightG: number };
  liveRates: boolean;
  autoLabels: boolean;
  /** Bandera de plataforma `skydropx_shipping` (kill switch). */
  platformEnabled: boolean;
}

interface ConfigRow {
  store_id: string;
  environment: SkydropxEnvironment;
  client_id_enc: string;
  client_secret_enc: string;
  origin: CarrierOrigin | null;
  parcel_length_cm: number;
  parcel_width_cm: number;
  parcel_height_cm: number;
  default_weight_g: number;
  live_rates_enabled: boolean;
  auto_labels_enabled: boolean;
  platform_enabled: boolean;
}

/** Configuración con llaves en claro (solo memoria), o null si la tienda no está conectada. */
export async function loadCarrierConfig(
  deps: { db: Sql; key: Buffer; previousKey?: Buffer | null },
  storeId: string,
): Promise<CarrierConfig | null> {
  const rows = await deps.db<ConfigRow[]>`select * from system.carrier_config(${storeId}::uuid)`;
  const r = rows[0];
  if (!r) return null;
  const keys = { key: deps.key, previousKey: deps.previousKey ?? null };
  return {
    storeId: r.store_id,
    environment: r.environment,
    credentials: {
      clientId: openWithAny(keys, r.client_id_enc, carrierCredentialContext(storeId, "client_id"))
        .plaintext,
      clientSecret: openWithAny(
        keys,
        r.client_secret_enc,
        carrierCredentialContext(storeId, "client_secret"),
      ).plaintext,
    },
    origin: r.origin,
    parcel: {
      lengthCm: r.parcel_length_cm,
      widthCm: r.parcel_width_cm,
      heightCm: r.parcel_height_cm,
      defaultWeightG: r.default_weight_g,
    },
    liveRates: r.live_rates_enabled,
    autoLabels: r.auto_labels_enabled,
    platformEnabled: r.platform_enabled,
  };
}

/** Bodega → dirección de Skydropx (área 1 = estado, 2 = ciudad, 3 = colonia). */
export function originAddress(o: CarrierOrigin): SkydropxAddress {
  return {
    countryCode: "MX",
    postalCode: o.postal_code,
    state: o.state,
    city: o.city,
    neighborhood: o.neighborhood,
  };
}
