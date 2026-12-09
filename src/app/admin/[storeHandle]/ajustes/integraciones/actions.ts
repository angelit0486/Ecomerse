"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";

import { validateEndpointForm, validateKeyForm } from "@/lib/integrations/validate";
import { reportActionError } from "@/server/actions/report";
import { callRpc } from "@/server/db/rpc";
import { AppError } from "@/server/errors";
import { generateApiKey } from "@/server/public-api/keys";
import {
  generateWebhookSecret,
  sealWebhookSecret,
  webhookSealKey,
} from "@/server/webhooks/secrets";

import { storeClient, type FormState } from "../../_shared/action-state";

/**
 * Integraciones (MM-007, interruptor `public_api`). La llave y el secreto se
 * generan aquí y se devuelven UNA vez en el estado del formulario: la base
 * solo recibe el prefijo y el sha256 de la llave, y el secreto cifrado.
 * Permiso (`store.update`) e interruptor los vuelve a exigir la base.
 */
export interface IntegrationState extends FormState {
  /** Valor que se muestra una sola vez (llave o secreto de firma). */
  reveal?: string;
}

const path = (h: string) => `/admin/${h}/ajustes/integraciones`;

/** La base levanta `validation_failed` con detalle `limit` al pasar el tope. */
function limitReached(error: unknown): boolean {
  return (
    error instanceof AppError && error.code === "validation_failed" && Boolean(error.fields?.limit)
  );
}

export async function createApiKey(
  storeHandle: string,
  _: IntegrationState,
  formData: FormData,
): Promise<IntegrationState> {
  const name = String(formData.get("name") ?? "");
  const values = { name: name.trim() };
  const v = validateKeyForm(name, formData.getAll("scopes").map(String));
  if (!v.ok) return { error: v.message, fields: { [v.field]: v.message }, values };
  const generated = generateApiKey();
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "api_key_create", {
      p_store_id: storeId,
      p_name: v.value.name,
      p_scopes: v.value.scopes,
      p_prefix: generated.prefix,
      p_hash: generated.hash,
    });
  } catch (error) {
    if (limitReached(error))
      return { error: "Ya tienes 10 llaves activas. Revoca una antes de crear otra.", values };
    return { error: reportActionError("integrations.key", error).message, values };
  }
  revalidatePath(path(storeHandle));
  return {
    ok: true,
    message: "Llave creada. Cópiala ahora: no se vuelve a mostrar.",
    reveal: generated.key,
  };
}

export async function revokeApiKey(
  storeHandle: string,
  keyId: string,
  _: IntegrationState,
): Promise<IntegrationState> {
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "api_key_revoke", { p_store_id: storeId, p_key_id: keyId });
  } catch (error) {
    return { error: reportActionError("integrations.revoke", error).message };
  }
  revalidatePath(path(storeHandle));
  return { ok: true, message: "Llave revocada: deja de funcionar de inmediato." };
}

export async function createWebhookEndpoint(
  storeHandle: string,
  _: IntegrationState,
  formData: FormData,
): Promise<IntegrationState> {
  const rawUrl = String(formData.get("url") ?? "");
  const values = { url: rawUrl.trim() };
  const v = validateEndpointForm(rawUrl, formData.getAll("events").map(String));
  if (!v.ok) return { error: v.message, fields: { [v.field]: v.message }, values };
  const key = webhookSealKey();
  if (!key)
    return {
      error:
        "Los webhooks están desactivados: falta configurar PAYMENT_CREDENTIALS_KEY en la plataforma.",
      values,
    };
  const id = randomUUID();
  const secret = generateWebhookSecret();
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "webhook_endpoint_create", {
      p_store_id: storeId,
      p_id: id,
      p_url: v.value.url,
      p_events: v.value.events,
      p_secret_ciphertext: sealWebhookSecret(key, secret, id),
    });
  } catch (error) {
    if (limitReached(error)) return { error: "Puedes tener hasta 5 destinos de webhook.", values };
    return { error: reportActionError("integrations.endpoint", error).message, values };
  }
  revalidatePath(path(storeHandle));
  return {
    ok: true,
    message: "Destino creado. Guarda el secreto de firma: no se vuelve a mostrar.",
    reveal: secret,
  };
}

export async function setWebhookEndpointActive(
  storeHandle: string,
  endpointId: string,
  active: boolean,
  _: IntegrationState,
): Promise<IntegrationState> {
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "webhook_endpoint_set_active", {
      p_store_id: storeId,
      p_endpoint_id: endpointId,
      p_active: active,
    });
  } catch (error) {
    return { error: reportActionError("integrations.endpoint_active", error).message };
  }
  revalidatePath(path(storeHandle));
  return { ok: true, message: active ? "Destino activado." : "Destino pausado." };
}

export async function retryWebhookDelivery(
  storeHandle: string,
  deliveryId: string,
  _: IntegrationState,
): Promise<IntegrationState> {
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "webhook_delivery_retry", {
      p_store_id: storeId,
      p_delivery_id: deliveryId,
    });
  } catch (error) {
    return { error: reportActionError("integrations.retry", error).message };
  }
  revalidatePath(path(storeHandle));
  return { ok: true, message: "Reintento en cola." };
}

/**
 * MM-009: rota el secreto de firma de un destino. Se genera aquí, se cifra con
 * el id del destino y se muestra UNA vez; la siguiente entrega ya firma con él.
 */
export async function rotateWebhookSecret(
  storeHandle: string,
  endpointId: string,
  _: IntegrationState,
): Promise<IntegrationState> {
  const key = webhookSealKey();
  if (!key)
    return {
      error:
        "Los webhooks están desactivados: falta configurar PAYMENT_CREDENTIALS_KEY en la plataforma.",
    };
  const secret = generateWebhookSecret();
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "webhook_endpoint_rotate_secret", {
      p_store_id: storeId,
      p_endpoint_id: endpointId,
      p_secret_ciphertext: sealWebhookSecret(key, secret, endpointId),
    });
  } catch (error) {
    return { error: reportActionError("integrations.rotate", error).message };
  }
  revalidatePath(path(storeHandle));
  return {
    ok: true,
    message: "Secreto rotado. Actualízalo en tu servidor: el anterior ya no firma las entregas.",
    reveal: secret,
  };
}
