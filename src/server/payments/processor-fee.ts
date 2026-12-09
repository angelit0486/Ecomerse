import type { Sql } from "@/server/db/role-clients";
import type { Logger } from "@/server/observability/logger";

import type { NormalizedPayment } from "./provider";

/**
 * Comisión real del procesador (MM-008). Se llama DESPUÉS de aplicar el pago y
 * nunca lanza: si la base la rechaza o falla, solo queda un aviso con ids (sin
 * importes ni cuerpos). Un fallo aquí no debe romper, retrasar ni reintentar la
 * aplicación del pago. La base decide si se guarda (interruptor
 * `real_payment_fees`, pago aprobado de la tienda, mismo proveedor y moneda).
 */
export async function recordProcessorFee(
  db: Sql,
  log: Logger,
  input: {
    storeId: string | null | undefined;
    paymentId: string;
    source: "mercadopago" | "stripe";
    payment: Pick<NormalizedPayment, "status" | "processorFee">;
  },
): Promise<void> {
  const fee = input.payment.processorFee;
  if (input.payment.status !== "succeeded" || !fee || !input.storeId) return;
  try {
    await db`select system.record_payment_fee(${input.storeId}, ${input.paymentId}, ${fee.amount},
                                              ${fee.currency}, ${input.source})`;
  } catch (error) {
    log.warn("payments.processor_fee_failed", {
      store_id: input.storeId,
      payment_id: input.paymentId,
      code: (error as { code?: string } | null)?.code ?? "unknown",
    });
  }
}
