/**
 * Contrato de proveedor de pagos de la TIENDA (GATE0 §18.2, contrato crítico §43).
 * `manual`, `fake` (F6), `stripe` (Connect, F7) y `mercadopago` (Checkout Pro,
 * ADR-028) con el mismo contrato.
 * Ninguna llamada de un adaptador ocurre dentro de una transacción de base de datos.
 */
import { AppError } from "@/server/errors";

export type PaymentProviderKey = "manual" | "fake" | "stripe" | "mercadopago";

/** Respuesta HTTP no exitosa de un proveedor; `rejected` distingue rechazos (4xx) de fallas (5xx). */
export class ProviderHttpError extends AppError {
  constructor(
    readonly httpStatus: number,
    provider: string,
    path: string,
    method: string,
  ) {
    super("provider_error", undefined, {
      cause: new Error(`${provider} ${method} ${path} → ${httpStatus}`),
    });
  }
  /** 4xx (salvo 409 y 429): la solicitud nunca va a prosperar con los mismos datos. */
  get rejected(): boolean {
    return (
      this.httpStatus >= 400 &&
      this.httpStatus < 500 &&
      this.httpStatus !== 409 &&
      this.httpStatus !== 429
    );
  }
}

export interface Money {
  /** Centavos (bigint en la base; aquí siempre entero seguro). */
  amount: number;
  currency: string;
}

export interface PaymentAccountCredentials {
  id: string;
  provider: PaymentProviderKey;
  mode: "test" | "live";
  publicConfig: Record<string, unknown>;
  /**
   * Tienda dueña de la cuenta (SEC-P1-05, MM-004): decide si una cuenta sin llaves
   * propias puede usar el token de la plataforma. `null`/ausente = desconocida.
   */
  storeId?: string | null;
}

export interface CheckoutLine {
  title: string;
  quantity: number;
  unitPrice: number;
}

export interface CreateCheckoutInput {
  account: PaymentAccountCredentials;
  payment: { id: string } & Money;
  order: { id: string; displayNumber: string; items: CheckoutLine[] };
  buyer: { email: string; name?: string };
  returnUrls: { success: string; pending: string; failure: string };
  expiresAt: Date;
  idempotencyKey: string;
}

export interface CreateCheckoutResult {
  providerCheckoutId: string;
  /** A dónde mandar al comprador; sin URL, el pedido muestra las instrucciones de pago. */
  redirectUrl?: string;
}

export type NormalizedPaymentStatus =
  | "pending"
  | "authorized"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired"
  | "refunded"
  | "partially_refunded";

export interface NormalizedPayment {
  providerPaymentId: string;
  status: NormalizedPaymentStatus;
  amount: number;
  currency: string;
  /** = payments.id */
  externalReference: string;
  method?: string;
  failureCode?: string;
  /**
   * Cobro aprobado que el proveedor revirtió fuera de la plataforma (ADR-043):
   * contracargo del comprador o reembolso hecho desde el panel del proveedor.
   */
  reversal?: "chargeback" | "refund";
  /**
   * Comisión que el procesador dice haber cobrado por este pago (MM-008), en
   * centavos enteros y en la moneda que reporta. `null` si no la reporta o no
   * se pudo leer con certeza: nunca se estima aquí.
   */
  processorFee?: { amount: number; currency: string } | null;
}

export type WebhookVerification =
  | {
      ok: true;
      eventId: string;
      type: string;
      providerPaymentId?: string;
      signedAt: Date;
      /** Cuenta del proveedor que originó el evento (Connect: `acct_…`). Extensión aditiva, D-F7-01. */
      account?: string;
      /** Sesión de checkout del evento, si la hay. */
      checkoutId?: string;
      /** Referencia propia (= payments.id) informada por el proveedor. */
      reference?: string;
      /** El evento es de modo real (Stripe `livemode`). */
      livemode?: boolean;
    }
  | { ok: false; reason: "bad_signature" | "stale" | "malformed" };

export interface PaymentProvider {
  readonly key: PaymentProviderKey;
  readonly capabilities: {
    redirectCheckout: boolean;
    embeddedCheckout: boolean;
    delayedMethods: boolean;
    refunds: boolean;
    partialRefunds: boolean;
    providerSideExpiration: boolean;
  };
  createCheckout(input: CreateCheckoutInput): Promise<CreateCheckoutResult>;
  verifyWebhook(input: {
    account: PaymentAccountCredentials;
    headers: Headers;
    rawBody: string;
    now: Date;
  }): Promise<WebhookVerification>;
}
