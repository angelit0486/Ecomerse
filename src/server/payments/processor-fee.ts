import type { Sql } from "@/server/db/role-clients";
import type { Logger } from "@/server/observability/logger";

import type { NormalizedPayment } from "./provider";

/**
 * Comisión real del procesador (MM-008). Se llama DESPUÉS de aplicar el pago y
 * nunca lanza: si la base la rechaza o falla, solo queda un aviso con ids (sin
 * importes ni cuerpos). Un fallo aquí no debe romper, retrasar ni reintentar la
 * aplicación del pago. La base decide si se guarda (interruptor
 * `real_payment_fees`, pago aprobado de la tienda, mismo proveedor y moneda).
 *
 * MM-012 A.2: si el pago no trae la comisión (Stripe la consulta aparte), se
 * pide con `lookup` solo cuando el pago quedó `succeeded`; `lookup` tampoco
 * puede romper nada (sus errores se tragan aquí también).
 */
export async function recordProcessorFee(
  db: Sql,
  log: Logger,
  input: {
    storeId: string | null | undefined;
    paymentId: string;
    source: "mercadopago" | "stripe";
    payment: Pick<NormalizedPayment, "status" | "processorFee">;
    lookup?: () => Promise<{ amount: number; currency: string } | null>;
  },
): Promise<void> {
  if (input.payment.status !== "succeeded" || !input.storeId) return;
  let fee = input.payment.processorFee ?? null;
  if (!fee && input.lookup) {
    try {
      fee = await input.lookup();
    } catch {
      fee = null;
    }
  }
  if (!fee) {
    log.info("payments.processor_fee.skipped", {
      provider: input.source,
      store_id: input.storeId,
      payment_id: input.paymentId,
      status: "no_fee",
    });
    return;
  }
  try {
    const rows = await db<{ recorded: boolean }[]>`
      select system.record_payment_fee(${input.storeId}, ${input.paymentId}, ${fee.amount},
                                       ${fee.currency}, ${input.source}) as recorded`;
    const recorded = rows?.[0]?.recorded === true;
    log.info(recorded ? "payments.processor_fee.recorded" : "payments.processor_fee.skipped", {
      provider: input.source,
      store_id: input.storeId,
      payment_id: input.paymentId,
      status: recorded ? "recorded" : "rejected",
    });
  } catch (error) {
    log.warn("payments.processor_fee_failed", {
      store_id: input.storeId,
      payment_id: input.paymentId,
      code: (error as { code?: string } | null)?.code ?? "unknown",
    });
  }
}
