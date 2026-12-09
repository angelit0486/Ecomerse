"use server";

import { revalidatePath } from "next/cache";

import { PLAN_REQUIRED_MESSAGE, STORE_FEATURES } from "@/lib/features/store-features";
import { reportActionError } from "@/server/actions/report";
import { rpcDetail } from "@/server/compliance/errors";
import { callRpc } from "@/server/db/rpc";

import { storeClient, type FormState } from "../../_shared/action-state";

/** Enciende o apaga una función en esta tienda (la base valida permiso y lista). */
export async function setStoreFeature(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const key = String(formData.get("key") ?? "");
  const enabled = formData.get("enabled") === "1";
  const copy = STORE_FEATURES[key];
  if (!copy) return { error: "Esa función no existe." };
  let now: boolean;
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    now = await callRpc<boolean>(supabase, "store_set_feature", {
      p_store_id: storeId,
      p_key: key,
      p_enabled: enabled,
    });
  } catch (error) {
    const e = reportActionError("features", error);
    // MM-010: el plan no la incluye (la pantalla ya lo dice; esto cubre una carrera).
    if (e.code === "conflict" && rpcDetail(error).detail === "plan_required") {
      return { error: PLAN_REQUIRED_MESSAGE };
    }
    // Apagada por la plataforma (kill switch) o con una excepción suya para esta tienda.
    if (e.code === "conflict") {
      return {
        error:
          "La plataforma administra esta función por ahora. Si necesitas cambiarla, escríbenos.",
      };
    }
    return { error: e.message };
  }
  revalidatePath(`/admin/${storeHandle}`, "layout");
  return { ok: true, message: `${copy.title}: ${now ? "encendida" : "apagada"}.` };
}
