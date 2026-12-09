import type { ServerEnv } from "@/config/env";

/**
 * Preparación de cobros (MM-004). Función pura: dice, por capacidad, si está lista
 * y qué variables FALTAN, solo por nombre. Nunca devuelve ni compara valores
 * secretos con nada que no sea su presencia (salvo el prefijo de modo de la clave
 * de Stripe, `sk_live_`/`sk_test_`, que decide si aplica en este entorno).
 */
export type ReadinessEnv = Partial<
  Pick<
    ServerEnv,
    | "APP_ENV"
    | "MERCADOPAGO_ACCESS_TOKEN"
    | "MERCADOPAGO_WEBHOOK_SECRET"
    | "MERCADOPAGO_CLIENT_ID"
    | "MERCADOPAGO_CLIENT_SECRET"
    | "MERCADOPAGO_PLATFORM_STORE_IDS"
    | "PAYMENT_CREDENTIALS_KEY"
    | "STRIPE_SECRET_KEY"
    | "STRIPE_CONNECT_WEBHOOK_SECRET"
    | "STRIPE_BILLING_WEBHOOK_SECRET"
    | "SEND_EMAIL_HOOK_SECRET"
    | "EMAIL_PROVIDER"
    | "RESEND_API_KEY"
  >
>;

export type CapabilityKey =
  | "mercadopago_platform"
  | "mercadopago_stores"
  | "stripe_connect"
  | "stripe_billing"
  | "buyer_access_code";

export interface CapabilityReadiness {
  key: CapabilityKey;
  label: string;
  ok: boolean;
  /** Nombres de variables que faltan (o una nota corta sin valores). */
  missing: string[];
}

export interface PaymentsReadiness {
  capabilities: CapabilityReadiness[];
  /**
   * SEC-P1-05: `open` = sin `MERCADOPAGO_PLATFORM_STORE_IDS`, una tienda sin llaves
   * propias cobraría con la cuenta de la plataforma (con aviso en el registro);
   * `restricted` = solo las tiendas listadas pueden hacerlo.
   */
  platformTokenFallback: "open" | "restricted";
}

const present = (value: unknown): boolean => typeof value === "string" && value.length > 0;

function check(
  key: CapabilityKey,
  label: string,
  env: ReadinessEnv,
  names: readonly (keyof ReadinessEnv)[],
  extra: string[] = [],
): CapabilityReadiness {
  const missing = [...names.filter((name) => !present(env[name])), ...extra];
  return { key, label, ok: missing.length === 0, missing };
}

/** En producción solo `sk_live_`; fuera, solo `sk_test_` (igual que stripeProvider y stripeBilling). */
function stripeModeNote(env: ReadinessEnv): string[] {
  if (!present(env.STRIPE_SECRET_KEY)) return [];
  const live = env.STRIPE_SECRET_KEY!.startsWith("sk_live_");
  if (live === (env.APP_ENV === "production")) return [];
  return [
    env.APP_ENV === "production"
      ? "STRIPE_SECRET_KEY (en producción debe ser una clave live)"
      : "STRIPE_SECRET_KEY (fuera de producción debe ser una clave de prueba)",
  ];
}

export function paymentsReadiness(env: ReadinessEnv): PaymentsReadiness {
  const stripeMode = stripeModeNote(env);
  return {
    capabilities: [
      check("mercadopago_platform", "Mercado Pago de la plataforma", env, [
        "MERCADOPAGO_ACCESS_TOKEN",
        "MERCADOPAGO_WEBHOOK_SECRET",
      ]),
      check("mercadopago_stores", "Mercado Pago de cada tienda (OAuth)", env, [
        "MERCADOPAGO_CLIENT_ID",
        "MERCADOPAGO_CLIENT_SECRET",
        "PAYMENT_CREDENTIALS_KEY",
      ]),
      check(
        "stripe_connect",
        "Stripe Connect (cobros de las tiendas)",
        env,
        ["STRIPE_SECRET_KEY", "STRIPE_CONNECT_WEBHOOK_SECRET"],
        stripeMode,
      ),
      check(
        "stripe_billing",
        "Stripe Billing (suscripciones)",
        env,
        ["STRIPE_SECRET_KEY", "STRIPE_BILLING_WEBHOOK_SECRET"],
        stripeMode,
      ),
      check(
        "buyer_access_code",
        "Código de acceso del comprador (correo)",
        env,
        ["SEND_EMAIL_HOOK_SECRET", "RESEND_API_KEY"],
        env.EMAIL_PROVIDER === "resend" ? [] : ["EMAIL_PROVIDER (debe ser resend)"],
      ),
    ],
    platformTokenFallback: present(env.MERCADOPAGO_PLATFORM_STORE_IDS) ? "restricted" : "open",
  };
}
