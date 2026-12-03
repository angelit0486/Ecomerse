"use server";

import { revalidatePath } from "next/cache";

import { reportActionError } from "@/server/actions/report";
import { callRpc } from "@/server/db/rpc";
import { workerDb } from "@/server/db/role-clients";
import { serverEnv } from "@/server/env";
import { AppError } from "@/server/errors";
import { parseKey } from "@/server/security/secret-box";
import { connectSkydropx, parseCredentials } from "@/server/shipping/skydropx-account";
import { invalidateStore } from "@/server/storefront/cache";

import { formValues, storeClient, type FormState } from "../_shared/action-state";

/** Lo que el panel ve de la cuenta (public.shipping_carrier_get). Nunca llaves. */
export interface CarrierSettings {
  provider: "skydropx";
  available: boolean;
  connected: boolean;
  environment: "sandbox" | "production";
  credentials_hint: string | null;
  connected_at: string | null;
  verified_at: string | null;
  origin: Record<string, string> | null;
  parcel: { length_cm: number; width_cm: number; height_cm: number; weight_g: number };
  live_rates_enabled: boolean;
  auto_labels_enabled: boolean;
  /** Carta Porte que se manda con cada guía (vacío = no se manda). */
  carta_porte?: { consignment_note: string | null; package_type: string | null };
}

const base = (h: string) => `/admin/${h}/envios`;

/** Mensajes por campo que devuelve la base (detail de validation_failed). */
const FIELD_MESSAGES: Record<string, string> = {
  origin:
    "Completa la bodega: nombre, teléfono de 10 dígitos, calle y número, colonia, ciudad, estado y un CP de 5 dígitos.",
  parcel: "Las medidas van de 1 a 300 cm, en números enteros.",
  weight: "El peso va de 1 a 70,000 gramos.",
  consignment_note: "La clave SAT del producto tiene 8 dígitos (por ejemplo 53102400).",
  package_type: "La clave de embalaje tiene de 2 a 4 letras o números (por ejemplo 4G).",
};

function failure(error: unknown, values?: Record<string, string>): FormState {
  const e = reportActionError("shipping.skydropx", error);
  if (e.code === "conflict") {
    return {
      error: "Conecta tu cuenta de Skydropx antes de encender la cotización o las guías.",
      ...(values ? { values } : {}),
    };
  }
  if (e.code === "validation_failed" && e.fields) {
    const fields = Object.fromEntries(
      Object.entries(e.fields).map(([k, msg]) => [k, FIELD_MESSAGES[k] ?? msg]),
    );
    return { error: Object.values(fields)[0], fields, ...(values ? { values } : {}) };
  }
  return { error: e.message, ...(values ? { values } : {}) };
}

/**
 * Conecta la cuenta: permiso en la base con la sesión de la persona, luego
 * Skydropx verifica las llaves (fuera de transacción, §44.10) y el worker las
 * guarda cifradas. Las llaves nunca vuelven al navegador (ni en `values`).
 */
export async function connectSkydropxAccount(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const environment = formData.get("environment") === "sandbox" ? "sandbox" : "production";
  try {
    const credentials = parseCredentials(
      String(formData.get("client_id") ?? ""),
      String(formData.get("client_secret") ?? ""),
    );
    const { supabase, storeId } = await storeClient(storeHandle);
    // shipping.manage en la base antes de tocar nada.
    await callRpc<CarrierSettings>(supabase, "shipping_carrier_get", { p_store_id: storeId });
    const env = serverEnv();
    if (!env.PAYMENT_CREDENTIALS_KEY) {
      throw new AppError(
        "conflict",
        "La plataforma aún no puede guardar llaves de forma segura. Avísale al administrador.",
      );
    }
    await connectSkydropx(
      { db: workerDb(), key: parseKey(env.PAYMENT_CREDENTIALS_KEY) },
      { storeId, environment, credentials },
    );
  } catch (error) {
    const e = reportActionError("shipping.skydropx", error);
    if (e.code === "validation_failed") {
      return { error: e.message, ...(e.fields ? { fields: { ...e.fields } } : {}) };
    }
    if (e.code === "provider_error") {
      return {
        error: "Skydropx no respondió. Tus llaves no se guardaron; inténtalo en un momento.",
      };
    }
    return { error: e.message };
  }
  revalidatePath(base(storeHandle));
  return {
    ok: true,
    message:
      environment === "sandbox"
        ? "Cuenta de pruebas conectada. Skydropx aceptó tus llaves."
        : "Cuenta conectada. Skydropx aceptó tus llaves.",
  };
}

const ORIGIN_KEYS = [
  "name",
  "company",
  "phone",
  "email",
  "street",
  "neighborhood",
  "city",
  "state",
  "postal_code",
  "reference",
] as const;
const PARCEL_KEYS = ["length_cm", "width_cm", "height_cm", "weight_g"] as const;

const int = (v: string) => (/^\d{1,6}$/.test(v) ? Number(v) : v === "" ? null : NaN);

/** Bodega, paquete típico e interruptores. */
export async function saveSkydropxSettings(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = formValues(formData, [...ORIGIN_KEYS, ...PARCEL_KEYS]);
  const live = formData.getAll("live_rates_enabled").includes("1");
  const labels = formData.getAll("auto_labels_enabled").includes("1");
  values.live_rates_enabled = live ? "1" : "0";
  values.auto_labels_enabled = labels ? "1" : "0";

  const parcel = Object.fromEntries(PARCEL_KEYS.map((k) => [k, int(values[k] ?? "")]));
  if (Object.values(parcel).some((n) => Number.isNaN(n))) {
    return { error: FIELD_MESSAGES.parcel, fields: { parcel: FIELD_MESSAGES.parcel! }, values };
  }
  const anyOrigin = ORIGIN_KEYS.some((k) => values[k]);
  const origin = anyOrigin
    ? Object.fromEntries(ORIGIN_KEYS.filter((k) => values[k]).map((k) => [k, values[k]]))
    : null;
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc<CarrierSettings>(supabase, "shipping_carrier_save", {
      p_store_id: storeId,
      p_input: {
        origin,
        parcel: Object.fromEntries(Object.entries(parcel).filter(([, n]) => n !== null)),
        live_rates_enabled: live,
        auto_labels_enabled: labels,
      },
    });
    // El checkout mostrará otras opciones de envío: se invalida su caché.
    invalidateStore(storeId);
  } catch (error) {
    return failure(error, values);
  }
  revalidatePath(base(storeHandle));
  return { ok: true, message: "Envíos con Skydropx guardados." };
}

export async function disconnectSkydropx(storeHandle: string, _: FormState): Promise<FormState> {
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc<CarrierSettings>(supabase, "shipping_carrier_disconnect", {
      p_store_id: storeId,
    });
    invalidateStore(storeId);
  } catch (error) {
    return failure(error);
  }
  revalidatePath(base(storeHandle));
  return {
    ok: true,
    message: "Cuenta desconectada. El checkout vuelve a usar solo tus tarifas fijas.",
  };
}

/** Carta Porte (ADR-074, etapa 3): claves SAT que viajan con cada guía. */
export async function saveSkydropxCartaPorte(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = formValues(formData, ["consignment_note", "package_type"]);
  const note = (values.consignment_note ?? "").trim();
  const pack = (values.package_type ?? "").trim().toUpperCase();
  if (note && !/^\d{8}$/.test(note)) {
    return {
      error: FIELD_MESSAGES.consignment_note,
      fields: { consignment_note: FIELD_MESSAGES.consignment_note! },
      values,
    };
  }
  if (pack && !/^[0-9A-Z]{2,4}$/.test(pack)) {
    return {
      error: FIELD_MESSAGES.package_type,
      fields: { package_type: FIELD_MESSAGES.package_type! },
      values,
    };
  }
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "shipping_carrier_save_carta_porte", {
      p_store_id: storeId,
      p_consignment_note: note || null,
      p_package_type: pack || null,
    });
  } catch (error) {
    return failure(error, values);
  }
  revalidatePath(base(storeHandle));
  return { ok: true, message: "Carta Porte guardada." };
}
