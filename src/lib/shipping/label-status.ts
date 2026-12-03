/**
 * Cómo se ve en el panel la guía automática de Skydropx de un pedido (ADR-074,
 * etapa 3). Puro: sin servidor ni React, para probarlo solo.
 */

export interface ShippingLabelView {
  status:
    | "queued"
    | "purchasing"
    | "awaiting_label"
    | "purchased"
    | "failed"
    | "needs_review"
    | "skipped";
  carrier: string | null;
  service: string | null;
  tracking_number: string | null;
  tracking_url: string | null;
  label_url: string | null;
  cost: number | null;
  attempts: number;
  last_error: string | null;
  bought: boolean;
}

export type LabelTone = "info" | "success" | "warning" | "danger";

const FAILED: Record<string, string> = {
  rejected:
    "Skydropx rechazó la guía y no la cobró. Revisa el saldo de tu cuenta de Skydropx y vuelve a intentarlo.",
  credentials: "Skydropx no aceptó tus llaves. Revísalas en Envíos y vuelve a intentarlo.",
  rate_unavailable:
    "La paquetería elegida ya no ofrece ese servicio para esta dirección. Compra la guía en Skydropx y regístrala en «Surtir y enviar».",
  recipient_phone:
    "Skydropx pide el teléfono del cliente y este pedido no lo tiene. Compra la guía en Skydropx y regístrala en «Surtir y enviar».",
  invalid_address:
    "Skydropx no aceptó la dirección de la bodega o del cliente. Revisa la bodega en Envíos o compra la guía en Skydropx.",
};

const REVIEW: Record<string, string> = {
  uncertain:
    "No supimos si Skydropx compró la guía. Revisa en tu cuenta de Skydropx antes de reintentar, para no pagarla dos veces.",
  label_failed:
    "Skydropx creó el envío pero no pudo generar la etiqueta. Revísalo en tu cuenta de Skydropx.",
  order_changed:
    "La guía se compró, pero el pedido cambió mientras tanto (ya tenía envío o se canceló). Revisa en Skydropx si debes cancelarla.",
};

const SKIPPED: Record<string, string> = {
  already_shipped: "No se compró guía: el envío ya estaba registrado.",
  supplier_order: "No se compró guía: este pedido lo envía un proveedor.",
  order_closed: "No se compró guía: el pedido se canceló o se cerró.",
  disabled: "No se compró guía: la compra automática estaba apagada.",
};

export function labelMessage(l: ShippingLabelView): { tone: LabelTone; text: string } {
  switch (l.status) {
    case "queued":
    case "purchasing":
      return {
        tone: "info",
        text: "Comprando la guía en Skydropx. Esta página se actualiza al recargar.",
      };
    case "awaiting_label":
      return {
        tone: "info",
        text: "Guía comprada. Skydropx todavía está generando la etiqueta; la registramos en cuanto esté.",
      };
    case "purchased":
      return {
        tone: "success",
        text: "Guía lista. El envío quedó registrado y avisamos al cliente.",
      };
    case "failed":
      return {
        tone: "danger",
        text:
          FAILED[l.last_error ?? ""] ??
          "Skydropx no compró la guía. Vuelve a intentarlo o cómprala en Skydropx.",
      };
    case "needs_review":
      return {
        tone: "warning",
        text: REVIEW[l.last_error ?? ""] ?? "Revisa esta guía en tu cuenta de Skydropx.",
      };
    case "skipped":
      return {
        tone: "info",
        text: SKIPPED[l.last_error ?? ""] ?? "No se compró guía para este pedido.",
      };
  }
}

/**
 * Se puede reintentar si no se compró y quien mira puede surtir. Tras un
 * resultado incierto se pide confirmar que se revisó Skydropx.
 */
export function labelRetry(
  l: ShippingLabelView,
  canFulfill: boolean,
): "none" | "retry" | "confirm" {
  if (!canFulfill || l.bought) return "none";
  if (l.status === "failed") return "retry";
  if (l.status === "needs_review") return "confirm";
  return "none";
}
