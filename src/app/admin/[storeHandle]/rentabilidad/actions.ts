"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { parseMoneyToCents } from "@/lib/money/format";
import { PAYMENT_FEE_FIXED_MAX, parsePercentToBps, SHIPPING_COST_MAX } from "@/lib/profit/report";
import { SAFETY_MARGIN_MAX_BPS } from "@/lib/profit/safety-margin";
import { callRpc } from "@/server/db/rpc";
import { invalidateStore } from "@/server/storefront/cache";

import { failureFrom, formValues, storeClient, type FormState } from "../_shared/action-state";

const failure = failureFrom("profit", {
  payment_fee_bps: "La comisión va de 0 % a 30 %, con hasta dos decimales.",
  payment_fee_fixed: "El monto fijo va de $0 a $10,000.",
  cost: "El costo de envío va de $0 a $1,000,000.",
  feature: "El reporte de rentabilidad no está activo en esta tienda.",
  order: "No encontramos este pedido en tu tienda.",
});
const safetyFailure = failureFrom("safety_margin", {
  min_margin_bps: "El margen mínimo va de 0 % a 90 %, con hasta dos decimales.",
  auto_pause: "Indica si quieres pausar los productos automáticamente.",
  feature: "El margen de seguridad no está activo en esta tienda.",
  product: "No encontramos este producto en tu tienda.",
  pause: "Este producto ya no tiene avisos abiertos.",
  publish:
    "El producto no se puede publicar todavía: revisa que tenga precio y una variante activa.",
});
const uuid = z.uuid();

/**
 * Comisión estimada del medio de pago (MM-005). El servidor valida antes de
 * llamar a la base, y la base vuelve a validar y exige `store.update` +
 * `products.cost.read`: el formulario nunca es la autoridad.
 */
export async function saveProfitFee(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = formValues(formData, ["fee_percent", "fee_fixed"]);
  const bps = parsePercentToBps(values.fee_percent ?? "");
  if (bps === null) {
    return {
      error: "Escribe la comisión como porcentaje, por ejemplo 3.6.",
      fields: { fee_percent: "Escribe un porcentaje de 0 a 30, con hasta dos decimales." },
      values,
    };
  }
  const fixed = values.fee_fixed ? parseMoneyToCents(values.fee_fixed) : 0;
  if (fixed === null || fixed > PAYMENT_FEE_FIXED_MAX) {
    return {
      error: "El monto fijo va de $0 a $10,000.",
      fields: { fee_fixed: "Escribe un monto de $0 a $10,000, por ejemplo 4.00." },
      values,
    };
  }
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "profit_set_payment_fee", {
      p_store_id: storeId,
      p_fee_bps: bps,
      p_fee_fixed: fixed,
    });
  } catch (error) {
    return failure(error, values);
  }
  revalidatePath(`/admin/${storeHandle}/rentabilidad`);
  return { ok: true, message: "Comisión guardada." };
}

/** Lo que de verdad pagó la tienda por enviar un pedido (captura manual). */
export async function saveShippingCost(
  storeHandle: string,
  orderId: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  if (!uuid.safeParse(orderId).success) return { error: "Pedido no válido." };
  const values = formValues(formData, ["shipping_cost"]);
  const cost = parseMoneyToCents(values.shipping_cost ?? "");
  if (cost === null || cost > SHIPPING_COST_MAX) {
    return {
      error: "Escribe cuánto pagaste por el envío, por ejemplo 189.50.",
      fields: { shipping_cost: "Escribe un monto de $0 a $1,000,000." },
      values,
    };
  }
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "profit_set_shipping_cost", {
      p_store_id: storeId,
      p_order_id: orderId,
      p_cost: cost,
    });
  } catch (error) {
    return failure(error, values);
  }
  revalidatePath(`/admin/${storeHandle}/pedidos/${orderId}`);
  revalidatePath(`/admin/${storeHandle}/rentabilidad`);
  return { ok: true, message: "Costo de envío guardado." };
}

/**
 * Margen de seguridad (MM-006): margen mínimo y si se pausa automáticamente.
 * El servidor valida antes de llamar a la base; la base vuelve a validar y
 * exige `store.update` + `products.cost.read` y el interruptor `safety_margin`.
 */
export async function saveSafetyMargin(
  storeHandle: string,
  _: FormState,
  formData: FormData,
): Promise<FormState> {
  const values = formValues(formData, ["min_margin", "auto_pause"]);
  const bps = parsePercentToBps(values.min_margin ?? "", SAFETY_MARGIN_MAX_BPS);
  if (bps === null) {
    return {
      error: "Escribe el margen mínimo como porcentaje, por ejemplo 20.",
      fields: { min_margin: "Escribe un porcentaje de 0 a 90, con hasta dos decimales." },
      values,
    };
  }
  const autoPause = values.auto_pause === "on";
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "safety_margin_set", {
      p_store_id: storeId,
      p_min_margin_bps: bps,
      p_auto_pause: autoPause,
    });
  } catch (error) {
    return safetyFailure(error, values);
  }
  revalidatePath(`/admin/${storeHandle}/rentabilidad`);
  return {
    ok: true,
    message: autoPause
      ? "Margen guardado. Pausaremos los productos que queden por debajo."
      : "Margen guardado. Te avisaremos de los productos que queden por debajo.",
  };
}

/**
 * Reactivar un producto pausado o avisado: lo decide el comerciante, nunca el
 * sistema. Exige `products.publish` y vuelve a validar como la publicación manual.
 */
export async function reactivateSafetyProduct(
  storeHandle: string,
  productId: string,
  _: FormState,
  _formData: FormData,
): Promise<FormState> {
  if (!uuid.safeParse(productId).success) return { error: "Producto no válido." };
  try {
    const { supabase, storeId } = await storeClient(storeHandle);
    await callRpc(supabase, "safety_margin_reactivate", {
      p_store_id: storeId,
      p_product_id: productId,
    });
    // La tienda pública deja de servir lo cacheado: el producto vuelve a verse (§21.4).
    invalidateStore(storeId);
  } catch (error) {
    return safetyFailure(error);
  }
  revalidatePath(`/admin/${storeHandle}/rentabilidad`);
  revalidatePath(`/admin/${storeHandle}/productos`);
  return { ok: true, message: "Producto reactivado." };
}
