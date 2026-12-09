"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { parseMoneyToCents } from "@/lib/money/format";
import { PAYMENT_FEE_FIXED_MAX, parsePercentToBps, SHIPPING_COST_MAX } from "@/lib/profit/report";
import { callRpc } from "@/server/db/rpc";

import { failureFrom, formValues, storeClient, type FormState } from "../_shared/action-state";

const failure = failureFrom("profit", {
  payment_fee_bps: "La comisión va de 0 % a 30 %, con hasta dos decimales.",
  payment_fee_fixed: "El monto fijo va de $0 a $10,000.",
  cost: "El costo de envío va de $0 a $1,000,000.",
  feature: "El reporte de rentabilidad no está activo en esta tienda.",
  order: "No encontramos este pedido en tu tienda.",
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
