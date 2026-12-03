import { PermanentJobError, type JobHandler } from "@/server/jobs/types";

import { purchaseLabel, type LabelDeps } from "./labels";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Job `shipping.purchase_label` (ADR-074, etapa 3), encolado por la base al
 * confirmarse el pago. Idempotente: la base solo deja comprar una vez por pedido.
 * `deps` devuelve null si el entorno no tiene la clave para abrir las llaves.
 */
export function createShippingLabelHandlers(
  deps: () => Omit<LabelDeps, "log"> | null,
): Array<[string, JobHandler]> {
  return [
    [
      "shipping.purchase_label",
      async (job, context) => {
        const orderId = job.payload.order_id;
        if (!job.storeId || typeof orderId !== "string" || !UUID_RE.test(orderId)) {
          throw new PermanentJobError("shipping.purchase_label sin tienda o pedido válido");
        }
        const d = deps();
        if (!d) throw new PermanentJobError("sin PAYMENT_CREDENTIALS_KEY: no se abren las llaves");
        // LabelPendingError (etiqueta aún no lista o límite de Skydropx) sale de aquí
        // como error normal: el runner reintenta con espera.
        const outcome = await purchaseLabel({ ...d, log: context.log }, job.storeId, orderId);
        context.log.info("Guía de Skydropx procesada", { order_id: orderId, outcome });
      },
    ],
  ];
}
