"use server";

import { revalidatePath } from "next/cache";

import { callRpc } from "@/server/db/rpc";

import { failureFrom, formValues, storeClient, type FormState } from "../../_shared/action-state";

const failure = failureFrom("notifications", {
  staff_emails: "Escribe hasta 5 emails válidos, uno por línea.",
});

export async function saveNotifications(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const emails = String(formData.get("staff_emails") ?? "")
    .split(/[\s,;]+/)
    .map((e) => e.trim())
    .filter(Boolean);
  const values = formValues(formData, ["staff_emails", "notify_new_order", "notify_paid"]);
  if (emails.length > 5) {
    const message = "Escribe hasta 5 emails válidos, uno por línea.";
    return { error: message, fields: { staff_emails: message }, values };
  }
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "notifications_update", {
      p_store_id: storeId,
      p_staff_emails: emails,
      p_notify_new_order: formData.get("notify_new_order") === "1",
      p_notify_paid: formData.get("notify_paid") === "1",
    });
  } catch (error) {
    return failure(error, values);
  }
  revalidatePath(`/admin/${storeHandle}/ajustes/notificaciones`);
  return { ok: true, message: "Notificaciones guardadas." };
}

/** ADR-048: recordatorio de carritos dejados (viene apagado). */
export async function saveCartRecovery(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const enabled = formData.get("cart_recovery") === "1";
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "notifications_set_cart_recovery", {
      p_store_id: storeId,
      p_enabled: enabled,
    });
  } catch (error) {
    return failure(error, formValues(formData, ["cart_recovery"]));
  }
  revalidatePath(`/admin/${storeHandle}/ajustes/notificaciones`);
  return {
    ok: true,
    message: enabled ? "Recordatorio de carritos activado." : "Recordatorio de carritos apagado.",
  };
}

/** ADR-075: recordatorios al comprador de pago pendiente y de opinión (vienen encendidos). */
export async function saveReminders(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const payment = formData.get("payment_reminder") === "1";
  const review = formData.get("review_reminder") === "1";
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "notifications_set_reminders", {
      p_store_id: storeId,
      p_payment_reminder: payment,
      p_review_reminder: review,
    });
  } catch (error) {
    return failure(error, formValues(formData, ["payment_reminder", "review_reminder"]));
  }
  revalidatePath(`/admin/${storeHandle}/ajustes/notificaciones`);
  return { ok: true, message: "Recordatorios guardados." };
}
