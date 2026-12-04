import { STORE_NOTE_MARK } from "@/lib/emails/store-texts";
import { formatMoney } from "@/lib/money/format";
import { RETURN_REASON_LABEL } from "@/lib/returns/labels";

import { escapeHtml } from "./templates";
import { safeDisplayName, type EmailMessage } from "./types";

/**
 * Plantillas de pedidos con la marca de la tienda (GATE0 §27.2). Todo dato
 * variable se escapa; el color solo se usa si es un hex de 6 dígitos y el logo
 * solo si es una URL https del almacenamiento público de medios.
 */
export interface OrderEmailData {
  store: {
    name: string;
    locale: string;
    currency: string;
    contact_email: string | null;
    logoUrl: string | null;
    primary_color: string | null;
  };
  order: {
    display_number: string;
    customer_name: string;
    subtotal: number;
    discount_total: number;
    shipping_total: number;
    tax_total: number;
    total: number;
    prices_include_tax: boolean;
    shipping_name: string | null;
    /** Dirección de envío (sin teléfono); null si el pedido no requiere envío. */
    shipping_address?: ShippingAddress | null;
    /** Días estimados de entrega de la tarifa elegida (copia del pedido). */
    estimated_days?: { min: number | null; max: number | null } | null;
    /** Tipo de la forma de envío copiada al pedido; «pickup» = «Recoger en tienda». */
    shipping_type?: string | null;
    /**
     * Dónde y cuándo recoger: el contacto que la tienda declaró en su tema. La base
     * lo manda solo si el pedido es de retiro y hay dirección (nunca se inventa).
     */
    pickup?: { address: string; hours: string | null } | null;
  };
  items: {
    title: string;
    variant: string | null;
    quantity: number;
    line_total: number;
    unit_price?: number;
    /** Miniatura: solo URLs https del almacenamiento público (las resuelve el handler). */
    image_url?: string | null;
  }[];
  orderUrl: string | null;
  payment?: { display_name: string; instructions: string | null; method?: string | null } | null;
  shipment?: {
    carrier: string | null;
    tracking_number: string | null;
    tracking_url: string | null;
    items?: { title: string; variant: string | null; quantity: number }[];
    partial?: boolean;
  } | null;
  refund?: { amount: number } | null;
}

export interface ShippingAddress {
  recipient_name: string | null;
  line1: string | null;
  line2: string | null;
  postal_code: string | null;
  city: string | null;
  region: string | null;
  country: string | null;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** Líneas de la dirección en el orden en que se escribe en México (vacías fuera). */
export function addressLines(a: ShippingAddress | null | undefined): string[] {
  if (!a) return [];
  const street = [a.line1, a.line2].filter(Boolean).join(", ");
  const place = [[a.postal_code, a.city].filter(Boolean).join(" "), a.region, a.country]
    .filter(Boolean)
    .join(", ");
  return [a.recipient_name, street, place].filter((l): l is string => Boolean(l && l.trim()));
}

/** «Recoger en tienda»: no hay envío, así que ni «Enviaremos a» ni entrega estimada. */
function isPickup(d: OrderEmailData): boolean {
  return d.order.shipping_type === "pickup";
}

/** Líneas de un texto de la tienda (la dirección puede venir en varias líneas). */
function textLines(s: string | null | undefined): string[] {
  return (s ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
}

/**
 * Dónde y cuándo recoger. Sin dirección declarada por la tienda no se dice nada
 * (misma regla que la página del pedido, `orderPickupInfo`); el horario solo
 * acompaña a la dirección.
 */
function pickupHtml(d: OrderEmailData, label: string): string {
  const address = textLines(d.order.pickup?.address);
  if (address.length === 0) return "";
  const hours = textLines(d.order.pickup?.hours);
  return `<p style="margin-top:16px"><strong>${escapeHtml(label)}</strong><br>${address.map(escapeHtml).join("<br>")}${
    hours.length ? `<br><strong>Horario:</strong> ${hours.map(escapeHtml).join("<br>")}` : ""
  }</p>`;
}

function pickupText(d: OrderEmailData, label: string): string[] {
  const address = textLines(d.order.pickup?.address);
  if (address.length === 0) return [];
  const hours = textLines(d.order.pickup?.hours);
  return ["", label, ...address, ...(hours.length ? [`Horario: ${hours.join(" / ")}`] : [])];
}

function addressHtml(d: OrderEmailData): string {
  if (isPickup(d)) return pickupHtml(d, "Recoges en:");
  const lines = addressLines(d.order.shipping_address);
  if (lines.length === 0) return "";
  return `<p style="margin-top:16px"><strong>Enviaremos a:</strong><br>${lines.map(escapeHtml).join("<br>")}</p>`;
}

function addressText(d: OrderEmailData): string[] {
  if (isPickup(d)) return pickupText(d, "Recoges en:");
  const lines = addressLines(d.order.shipping_address);
  return lines.length ? ["", "Enviaremos a:", ...lines] : [];
}

/** Para la tienda: que el cliente recoge (y lo que se le dijo), en lugar de a dónde enviar. */
function staffAddressHtml(d: OrderEmailData): string {
  if (!isPickup(d)) return addressHtml(d);
  return (
    pickupHtml(d, "El cliente recoge en tienda:") ||
    `<p style="margin-top:16px"><strong>El cliente recoge en tienda.</strong></p>`
  );
}

function staffAddressText(d: OrderEmailData): string[] {
  if (!isPickup(d)) return addressText(d);
  const lines = pickupText(d, "El cliente recoge en tienda:");
  return lines.length ? lines : ["", "El cliente recoge en tienda."];
}

const METHOD_LABEL: Record<string, string> = {
  credit_card: "Tarjeta de crédito",
  debit_card: "Tarjeta de débito",
  prepaid_card: "Tarjeta de prepago",
  card: "Tarjeta",
  ticket: "Efectivo en tienda (OXXO)",
  oxxo: "Efectivo en OXXO",
  atm: "Pago en cajero o banco",
  bank_transfer: "Transferencia (SPEI)",
  account_money: "Saldo de Mercado Pago",
};

/** Método de pago legible, sin ningún dato de la tarjeta (nunca dígitos ni titular). */
export function paymentMethodLabel(p: OrderEmailData["payment"]): string | null {
  if (!p) return null;
  const method = p.method ? METHOD_LABEL[p.method] : undefined;
  return method ? `${method} · ${p.display_name}` : p.display_name;
}

/** «Llega en 2 a 5 días» desde la tarifa elegida; null si la tienda no lo indicó. */
export function deliveryEstimate(d: OrderEmailData): string | null {
  const e = d.order.estimated_days;
  if (!e || e.max === null || e.max === undefined || e.max <= 0) return null;
  const min = e.min ?? null;
  if (min === null || min === e.max) return `Llega en ${e.max} ${e.max === 1 ? "día" : "días"}`;
  return `Llega en ${min} a ${e.max} días`;
}

function money(cents: number, d: OrderEmailData): string {
  return formatMoney(cents, d.store.currency, d.store.locale);
}

function button(label: string, href: string, color: string): string {
  return `<p><a href="${escapeHtml(href)}" style="display:inline-block;background:${color};color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${escapeHtml(label)}</a></p>`;
}

function layout(d: OrderEmailData, title: string, body: string): string {
  const header =
    d.store.logoUrl && d.store.logoUrl.startsWith("https://")
      ? `<img src="${escapeHtml(d.store.logoUrl)}" alt="${escapeHtml(d.store.name)}" height="48" style="max-height:48px">`
      : `<strong style="font-size:20px">${escapeHtml(d.store.name)}</strong>`;
  const contact = d.store.contact_email
    ? `<p style="color:#555;font-size:13px">¿Dudas? Responde a este correo o escribe a ${escapeHtml(d.store.contact_email)}.</p>`
    : "";
  return `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body style="font-family:system-ui,sans-serif;color:#1a1a1a;line-height:1.5;max-width:560px;margin:0 auto;padding:24px"><div style="margin-bottom:24px">${header}</div>${body}${STORE_NOTE_MARK}${contact}</body></html>`;
}

function thumb(url: string | null | undefined): string {
  return url && url.startsWith("https://")
    ? `<img src="${escapeHtml(url)}" alt="" width="48" height="48" style="width:48px;height:48px;object-fit:cover;border-radius:4px;vertical-align:middle;margin-right:8px">`
    : "";
}

function itemsHtml(d: OrderEmailData): string {
  const rows = d.items
    .map(
      (i) =>
        `<tr><td style="padding:6px 0">${thumb(i.image_url)}${i.quantity} × ${escapeHtml(i.title)}${i.variant ? ` (${escapeHtml(i.variant)})` : ""}${
          i.unit_price !== undefined && i.quantity > 1
            ? `<br><span style="color:#555;font-size:12px">${escapeHtml(money(i.unit_price, d))} c/u</span>`
            : ""
        }</td><td style="text-align:right;vertical-align:top;padding:6px 0">${escapeHtml(money(i.line_total, d))}</td></tr>`,
    )
    .join("");
  const line = (label: string, value: string, strong = false) =>
    `<tr><td style="padding:4px 0${strong ? ";font-weight:600" : ""}">${escapeHtml(label)}</td><td style="text-align:right${strong ? ";font-weight:600" : ""}">${escapeHtml(value)}</td></tr>`;
  return `<table style="width:100%;border-collapse:collapse;font-size:14px">${rows}${line("Subtotal", money(d.order.subtotal, d))}${
    d.order.discount_total > 0 ? line("Descuento", `−${money(d.order.discount_total, d)}`) : ""
  }${line(`Envío${d.order.shipping_name ? ` (${d.order.shipping_name})` : ""}`, money(d.order.shipping_total, d))}${
    d.order.tax_total > 0
      ? line(
          d.order.prices_include_tax ? "Impuestos incluidos" : "Impuestos",
          money(d.order.tax_total, d),
        )
      : ""
  }${line("Total", money(d.order.total, d), true)}</table>`;
}

function itemsText(d: OrderEmailData): string {
  return [
    ...d.items.map(
      (i) =>
        `${i.quantity} × ${i.title}${i.variant ? ` (${i.variant})` : ""}: ${money(i.line_total, d)}`,
    ),
    `Total: ${money(d.order.total, d)}`,
  ].join("\n");
}

function message(
  d: OrderEmailData,
  to: string,
  subject: string,
  html: string,
  text: string[],
): EmailMessage {
  return {
    to,
    subject,
    html: layout(d, subject, html),
    text: [...text, "", d.store.name].join("\n"),
    fromName: d.store.name,
    ...(d.store.contact_email ? { replyTo: d.store.contact_email } : {}),
  };
}

const color = (d: OrderEmailData) =>
  d.store.primary_color && HEX.test(d.store.primary_color) ? d.store.primary_color : "#1a1a1a";

/** Pedido recibido con pago diferido (manual): instrucciones de pago. */
export function orderReceivedEmail(d: OrderEmailData, to: string): EmailMessage {
  const subject = `Recibimos tu pedido ${d.order.display_number}`;
  const instructions = d.payment?.instructions ?? "";
  // Este correo nunca llevó la dirección de envío; en un retiro dice dónde recoger.
  const pickup = isPickup(d)
    ? { html: addressHtml(d), text: addressText(d) }
    : { html: "", text: [] as string[] };
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Recibimos tu pedido <strong>${escapeHtml(d.order.display_number)}</strong>. Queda pendiente de pago${
      d.payment ? ` (${escapeHtml(d.payment.display_name)})` : ""
    }.</p>${instructions ? `<p style="white-space:pre-line;background:#f5f5f5;padding:12px;border-radius:6px">${escapeHtml(instructions)}</p>` : ""}${itemsHtml(d)}${pickup.html}${
      d.orderUrl ? button("Ver mi pedido", d.orderUrl, color(d)) : ""
    }`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Recibimos tu pedido ${d.order.display_number}. Queda pendiente de pago.`,
      instructions,
      "",
      itemsText(d),
      ...pickup.text,
      d.orderUrl ? `Tu pedido: ${d.orderUrl}` : "",
    ],
  );
}

/** Medios diferidos de Mercado Pago (ADR-056). */
const DEFERRED_METHOD: Record<string, string> = {
  ticket: "Paga en efectivo con la referencia que te dio Mercado Pago (OXXO u otra tienda).",
  bank_transfer: "Haz la transferencia con los datos que te dio Mercado Pago.",
  atm: "Paga en el cajero con la referencia que te dio Mercado Pago.",
};

/**
 * Pedido con pago diferido de Mercado Pago (OXXO, transferencia, cajero) aún sin
 * pagar (ADR-056). Distinto de la confirmación: no dice «recibimos tu pago».
 */
export function orderPendingPaymentEmail(
  d: OrderEmailData,
  to: string,
  method: string | null | undefined,
): EmailMessage {
  const subject = `Tu pedido ${d.order.display_number} está pendiente de pago`;
  const how =
    (method && DEFERRED_METHOD[method]) ??
    "Completa el pago con las instrucciones de Mercado Pago.";
  const after = "En cuanto se acredite te mandamos la confirmación y preparamos tu pedido.";
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Recibimos tu pedido <strong>${escapeHtml(d.order.display_number)}</strong>. Está <strong>pendiente de pago</strong>.</p><p>${escapeHtml(how)} ${escapeHtml(after)}</p>${itemsHtml(d)}${addressHtml(d)}${
      d.orderUrl ? button("Ver mi pedido", d.orderUrl, color(d)) : ""
    }`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Recibimos tu pedido ${d.order.display_number}. Está pendiente de pago.`,
      `${how} ${after}`,
      "",
      itemsText(d),
      ...addressText(d),
      d.orderUrl ? `Tu pedido: ${d.orderUrl}` : "",
    ],
  );
}

export function orderConfirmationEmail(d: OrderEmailData, to: string): EmailMessage {
  const subject = `Confirmamos tu pedido ${d.order.display_number}`;
  const method = paymentMethodLabel(d.payment);
  // Un retiro en tienda no tiene «entrega después del envío».
  const eta = d.order.shipping_address && !isPickup(d) ? deliveryEstimate(d) : null;
  const facts = [
    method ? `<strong>Pagaste con:</strong> ${escapeHtml(method)}` : "",
    eta ? `<strong>Entrega estimada:</strong> ${escapeHtml(eta)} después del envío` : "",
  ].filter(Boolean);
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Recibimos tu pago. Estamos preparando tu pedido <strong>${escapeHtml(d.order.display_number)}</strong>.</p>${itemsHtml(d)}${
      facts.length ? `<p style="margin-top:16px">${facts.join("<br>")}</p>` : ""
    }${addressHtml(d)}${d.orderUrl ? button("Seguir mi pedido", d.orderUrl, color(d)) : ""}`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Recibimos tu pago. Estamos preparando tu pedido ${d.order.display_number}.`,
      "",
      itemsText(d),
      method ? `Pagaste con: ${method}` : "",
      eta ? `Entrega estimada: ${eta} después del envío` : "",
      ...addressText(d),
      d.orderUrl ? `Sigue tu pedido: ${d.orderUrl}` : "",
    ],
  );
}

export function paymentFailedEmail(d: OrderEmailData, to: string): EmailMessage {
  const subject = `No pudimos cobrar tu pedido ${d.order.display_number}`;
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>El pago de tu pedido <strong>${escapeHtml(d.order.display_number)}</strong> no se completó. Tus productos siguen apartados por un tiempo: puedes reintentar el pago desde tu pedido.</p>${
      d.orderUrl ? button("Reintentar el pago", d.orderUrl, color(d)) : ""
    }`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `El pago de tu pedido ${d.order.display_number} no se completó. Puedes reintentarlo desde tu pedido.`,
      d.orderUrl ?? "",
    ],
  );
}

export function orderShippedEmail(d: OrderEmailData, to: string): EmailMessage {
  const s = d.shipment;
  const partial = s?.partial === true;
  const subject = partial
    ? `Parte de tu pedido ${d.order.display_number} va en camino`
    : `Tu pedido ${d.order.display_number} va en camino`;
  const box = (s?.items ?? []).map(
    (i) => `${i.quantity} × ${i.title}${i.variant ? ` (${i.variant})` : ""}`,
  );
  // La base ya exige https; aquí se vuelve a comprobar (nunca un esquema javascript:).
  const trackingUrl = s?.tracking_url?.startsWith("https://") ? s.tracking_url : null;
  const tracking = s?.tracking_number
    ? `${s.carrier ? `${s.carrier}: ` : ""}${s.tracking_number}`
    : null;
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>${
      partial
        ? `Enviamos una parte de tu pedido <strong>${escapeHtml(d.order.display_number)}</strong>. Lo demás te lo enviaremos después y te avisaremos.`
        : `Enviamos tu pedido <strong>${escapeHtml(d.order.display_number)}</strong>.`
    }</p>${
      box.length
        ? `<p><strong>En este paquete:</strong><br>${box.map(escapeHtml).join("<br>")}</p>`
        : ""
    }${tracking ? `<p>Guía: <strong>${escapeHtml(tracking)}</strong></p>` : ""}${trackingUrl ? button("Rastrear envío", trackingUrl, color(d)) : d.orderUrl ? button("Seguir mi pedido", d.orderUrl, color(d)) : ""}`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      partial
        ? `Enviamos una parte de tu pedido ${d.order.display_number}. Lo demás te lo enviaremos después y te avisaremos.`
        : `Enviamos tu pedido ${d.order.display_number}.`,
      ...(box.length ? ["", "En este paquete:", ...box] : []),
      tracking ? `Guía: ${tracking}` : "",
      trackingUrl ?? d.orderUrl ?? "",
    ],
  );
}

/**
 * Entrega + invitación a opinar (ADR-029): la opinión se deja en la página del
 * pedido. Solo se invita si el pedido está pagado: es la condición de la base
 * para aceptar la opinión (app.order_reviewable).
 */
export function orderDeliveredEmail(
  d: OrderEmailData,
  to: string,
  options: { inviteReview: boolean } = { inviteReview: true },
): EmailMessage {
  const subject = `Tu pedido ${d.order.display_number} fue entregado`;
  const reviewUrl = options.inviteReview && d.orderUrl ? `${d.orderUrl}#opinar` : null;
  const invite = options.inviteReview
    ? "¿Qué te pareció? Tu opinión ayuda a otros clientes a elegir."
    : "";
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Tu pedido <strong>${escapeHtml(d.order.display_number)}</strong> fue entregado. ¡Gracias por tu compra!</p>${
      invite ? `<p>${invite}</p>` : ""
    }${reviewUrl ? button("Opinar sobre mi compra", reviewUrl, color(d)) : ""}`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Tu pedido ${d.order.display_number} fue entregado. ¡Gracias por tu compra!`,
      invite,
      reviewUrl ?? "",
    ],
  );
}

/**
 * ADR-075: recordatorio de pago manual, unas 6 horas antes de que venza el
 * apartado. Repite las instrucciones: el comprador suele haber perdido el primer correo.
 */
export function paymentReminderEmail(d: OrderEmailData, to: string): EmailMessage {
  const subject = `Tu pedido ${d.order.display_number} sigue pendiente de pago`;
  const instructions = d.payment?.instructions ?? "";
  const deadline =
    "Apartamos tus productos unas horas más. Si no recibimos el pago, el pedido se cancela solo y los productos vuelven a la venta.";
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Tu pedido <strong>${escapeHtml(d.order.display_number)}</strong> todavía no tiene pago${
      d.payment ? ` (${escapeHtml(d.payment.display_name)})` : ""
    }. ${escapeHtml(deadline)}</p>${instructions ? `<p style="white-space:pre-line;background:#f5f5f5;padding:12px;border-radius:6px">${escapeHtml(instructions)}</p>` : ""}${itemsHtml(d)}<p>Si ya pagaste, no hagas nada: en cuanto la tienda lo confirme te avisamos.</p>${
      d.orderUrl ? button("Ver mi pedido", d.orderUrl, color(d)) : ""
    }`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Tu pedido ${d.order.display_number} todavía no tiene pago. ${deadline}`,
      instructions,
      "",
      itemsText(d),
      "Si ya pagaste, no hagas nada: en cuanto la tienda lo confirme te avisamos.",
      d.orderUrl ? `Tu pedido: ${d.orderUrl}` : "",
    ],
  );
}

/** ADR-075: único recordatorio para opinar, días después de la entrega. */
export function reviewReminderEmail(d: OrderEmailData, to: string): EmailMessage {
  const subject = `¿Qué te pareció tu compra en ${safeDisplayName(d.store.name)}?`;
  const reviewUrl = d.orderUrl ? `${d.orderUrl}#opinar` : null;
  const body =
    "Hace unos días recibiste tu pedido. Si tienes un minuto, cuéntanos qué te pareció: tu opinión ayuda a otros clientes a elegir.";
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>${escapeHtml(body)}</p>${itemsHtml(d)}${
      reviewUrl ? button("Opinar sobre mi compra", reviewUrl, color(d)) : ""
    }<p style="color:#555;font-size:13px">Es el único recordatorio que te enviaremos de este pedido.</p>`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      body,
      "",
      itemsText(d),
      reviewUrl ?? "",
      "",
      "Es el único recordatorio que te enviaremos de este pedido.",
    ],
  );
}

export function orderCancelledEmail(d: OrderEmailData, to: string): EmailMessage {
  const subject = `Tu pedido ${d.order.display_number} fue cancelado`;
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Tu pedido <strong>${escapeHtml(d.order.display_number)}</strong> fue cancelado. Si ya lo habías pagado, te avisaremos cuando se acredite el reembolso.</p>`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Tu pedido ${d.order.display_number} fue cancelado. Si ya lo habías pagado, te avisaremos cuando se acredite el reembolso.`,
    ],
  );
}

export function refundIssuedEmail(d: OrderEmailData, to: string): EmailMessage {
  const amount = money(d.refund?.amount ?? 0, d);
  const subject = `Reembolso de ${amount} para tu pedido ${d.order.display_number}`;
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Hicimos un reembolso de <strong>${escapeHtml(amount)}</strong> de tu pedido ${escapeHtml(d.order.display_number)}. Según tu banco o medio de pago, puede tardar unos días en verse.</p>`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Hicimos un reembolso de ${amount} de tu pedido ${d.order.display_number}.`,
    ],
  );
}

/**
 * ADR-062: el comprador pidió un enlace nuevo porque el anterior venció. Lleva
 * solo el enlace (el pedido se ve al abrirlo); el anterior ya no sirve.
 */
export function orderLinkEmail(d: OrderEmailData, to: string): EmailMessage {
  const subject = `Tu enlace para ver el pedido ${d.order.display_number}`;
  const ignore = "Si no lo pediste tú, puedes ignorar este correo: nadie más lo recibe.";
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Aquí está tu enlace nuevo para ver el pedido <strong>${escapeHtml(d.order.display_number)}</strong>. El enlace anterior ya no funciona.</p>${
      d.orderUrl ? button("Ver mi pedido", d.orderUrl, color(d)) : ""
    }<p style="color:#555;font-size:13px">${escapeHtml(ignore)}</p>`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Aquí está tu enlace nuevo para ver el pedido ${d.order.display_number}. El enlace anterior ya no funciona.`,
      d.orderUrl ? `Tu pedido: ${d.orderUrl}` : "",
      "",
      ignore,
    ],
  );
}

export type StaffEmailKind =
  "new" | "paid" | "attention" | "paid_after_cancel" | "chargeback" | "external_refund";

/**
 * Staff: pedido nuevo, pagado o que requiere atención. Lleva los mismos datos que
 * el comprador (productos, pago sin datos sensibles y dirección para enviar, o que
 * el cliente recoge en tienda) y el enlace al panel; nunca el teléfono.
 */
export function staffOrderEmail(
  d: OrderEmailData,
  to: string,
  kind: StaffEmailKind,
  panelUrl: string,
): EmailMessage {
  const n = d.order.display_number;
  const method = paymentMethodLabel(d.payment);
  const { subject, body } = {
    new: {
      subject: `Nuevo pedido ${n} (${money(d.order.total, d)})`,
      body: "Llegó un pedido nuevo (pendiente de pago).",
    },
    paid: {
      subject: `Pedido pagado ${n}: por preparar`,
      body: "El pedido está pagado y listo para prepararse.",
    },
    attention: {
      subject: `Atención: pedido ${n} pagado sin existencias`,
      body: "El pago llegó después de vencer el pedido y ya no hay existencias. Iniciamos el reembolso automáticamente; revisa que se complete.",
    },
    chargeback: {
      subject: `Atención: contracargo en el pedido ${n}`,
      body: "El comprador abrió un contracargo con su banco y Mercado Pago revirtió el cobro. Si aún no lo envías, detén el envío. Revisa el caso en Mercado Pago y el pedido en el panel.",
    },
    external_refund: {
      subject: `Atención: el pedido ${n} se reembolsó fuera de la tienda`,
      body: "El cobro de este pedido se reembolsó desde el panel de Mercado Pago, no desde tu tienda. Revisa el pedido: su estado e inventario no cambiaron solos.",
    },
    paid_after_cancel: {
      subject: `Atención: pago recibido en el pedido cancelado ${n}`,
      body: "El comprador pagó después de que cancelaste el pedido. El pedido sigue cancelado e iniciamos el reembolso automáticamente; revisa que se complete.",
    },
  }[kind];
  return {
    to,
    subject,
    html: layout(
      d,
      subject,
      `<p>${escapeHtml(body)}</p><p>Cliente: ${escapeHtml(d.order.customer_name)}</p>${itemsHtml(d)}${
        method ? `<p><strong>Pago:</strong> ${escapeHtml(method)}</p>` : ""
      }${staffAddressHtml(d)}${button("Abrir en el panel", panelUrl, "#1a1a1a")}`,
    ),
    text: [
      body,
      `Cliente: ${d.order.customer_name}`,
      "",
      itemsText(d),
      method ? `Pago: ${method}` : "",
      ...staffAddressText(d),
      `Panel: ${panelUrl}`,
    ].join("\n"),
  };
}

// ---------------------------------------------------------------------------
// ADR-061: devoluciones.
// ---------------------------------------------------------------------------

/** Solicitud de devolución, tal como la ve el cliente (system.return_notification). */
export interface ReturnEmailData {
  status: string;
  reason: string;
  customer_message: string | null;
  customer_note?: string | null;
  items: { title: string; variant: string | null; quantity: number }[];
}

function returnItemsHtml(r: ReturnEmailData): string {
  return `<ul>${r.items
    .map(
      (i) =>
        `<li>${escapeHtml(i.title)}${i.variant ? ` (${escapeHtml(i.variant)})` : ""} × ${i.quantity}</li>`,
    )
    .join("")}</ul>`;
}

function returnItemsText(r: ReturnEmailData): string[] {
  return r.items.map((i) => `- ${i.title}${i.variant ? ` (${i.variant})` : ""} × ${i.quantity}`);
}

function orderLink(d: OrderEmailData): { html: string; text: string[] } {
  return d.orderUrl
    ? {
        html: button("Ver mi pedido", d.orderUrl, color(d)),
        text: ["", `Ver tu pedido: ${d.orderUrl}`],
      }
    : { html: "", text: [] };
}

/** Al cliente: recibimos tu solicitud. */
export function returnRequestedEmail(
  d: OrderEmailData,
  r: ReturnEmailData,
  to: string,
): EmailMessage {
  const subject = `Recibimos tu solicitud de devolución del pedido ${d.order.display_number}`;
  const link = orderLink(d);
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>Recibimos tu solicitud de devolución del pedido <strong>${escapeHtml(d.order.display_number)}</strong>. La tienda la revisará y te escribiremos con la respuesta.</p>${returnItemsHtml(r)}${link.html}`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      `Recibimos tu solicitud de devolución del pedido ${d.order.display_number}. La tienda la revisará y te escribiremos con la respuesta.`,
      "",
      ...returnItemsText(r),
      ...link.text,
    ],
  );
}

/** Al cliente: la tienda aprobó (con instrucciones) o rechazó (con el motivo). */
export function returnDecisionEmail(
  d: OrderEmailData,
  r: ReturnEmailData,
  to: string,
  approved: boolean,
): EmailMessage {
  const n = d.order.display_number;
  const subject = approved
    ? `Tu devolución del pedido ${n} fue aprobada`
    : `Tu devolución del pedido ${n} no fue aprobada`;
  const intro = approved
    ? "La tienda aprobó tu devolución."
    : "La tienda revisó tu solicitud y no pudo aprobarla.";
  const note = r.customer_message
    ? approved
      ? `Instrucciones de la tienda: ${r.customer_message}`
      : `Motivo: ${r.customer_message}`
    : approved
      ? "La tienda te escribirá con los pasos para enviarla."
      : "";
  const link = orderLink(d);
  return message(
    d,
    to,
    subject,
    `<p>Hola, ${escapeHtml(d.order.customer_name)}:</p><p>${escapeHtml(intro)}</p>${returnItemsHtml(r)}${
      note ? `<p>${escapeHtml(note)}</p>` : ""
    }${link.html}`,
    [
      `Hola, ${d.order.customer_name}:`,
      "",
      intro,
      "",
      ...returnItemsText(r),
      ...(note ? ["", note] : []),
      ...link.text,
    ],
  );
}

/** A la tienda: llegó una solicitud de devolución. */
export function staffReturnEmail(
  d: OrderEmailData,
  r: ReturnEmailData,
  to: string,
  panelUrl: string,
): EmailMessage {
  const subject = `Devolución solicitada: pedido ${d.order.display_number}`;
  const reason = RETURN_REASON_LABEL[r.reason] ?? r.reason;
  return {
    to,
    subject,
    html: layout(
      d,
      subject,
      `<p>${escapeHtml(d.order.customer_name)} pidió devolver productos del pedido ${escapeHtml(d.order.display_number)}.</p><p><strong>Motivo:</strong> ${escapeHtml(reason)}</p>${
        r.customer_note
          ? `<p><strong>Nota del cliente:</strong> ${escapeHtml(r.customer_note)}</p>`
          : ""
      }${returnItemsHtml(r)}${button("Revisar en el panel", panelUrl, "#1a1a1a")}`,
    ),
    text: [
      `${d.order.customer_name} pidió devolver productos del pedido ${d.order.display_number}.`,
      `Motivo: ${reason}`,
      ...(r.customer_note ? [`Nota del cliente: ${r.customer_note}`] : []),
      "",
      ...returnItemsText(r),
      "",
      `Revisar en el panel: ${panelUrl}`,
    ].join("\n"),
    fromName: d.store.name,
  };
}
