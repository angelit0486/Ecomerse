import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * MM-004: la página de salud muestra la preparación de cobros solo con nombres
 * de variables. Con valores de ejemplo configurados, ninguno aparece en el HTML.
 */
const env: Record<string, string | undefined> = {};
const requirePlatformRole = vi.fn(async () => "owner");

vi.mock("@/server/env", () => ({ serverEnv: () => env }));
vi.mock("@/server/auth/platform", () => ({ requirePlatformRole }));
vi.mock("@/server/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/server/db/rpc", () => ({
  callRpc: async () => ({
    checked_at: "2026-12-09T00:00:00Z",
    status: "ok",
    issues: [],
    queue: { oldest_ready_seconds: 0, stuck: 0, dead_24h: 0, dead_by_type: {} },
    payments: { events_24h: 0, events_failed_24h: 0, webhooks_rejected_24h: 0, open_over_2h: 0 },
    emails: { sent_24h: 0, suppressed_24h: 0 },
    orders_24h: 0,
  }),
}));

const { default: HealthPage } = await import("./page");

/** Valores de ejemplo (formato válido, ninguno real). */
const SAMPLE = {
  MERCADOPAGO_ACCESS_TOKEN: "TEST-0000000000000000000000-paginasalud",
  MERCADOPAGO_WEBHOOK_SECRET: "paginasaludwebhook0000",
  MERCADOPAGO_CLIENT_ID: "7654321",
  MERCADOPAGO_CLIENT_SECRET: "paginasaludclient00000",
  PAYMENT_CREDENTIALS_KEY: "B".repeat(43) + "=",
  STRIPE_SECRET_KEY: "sk_test_0000000000", // gitleaks:allow (valor ficticio de prueba)
  STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_paginasaludconnect",
  STRIPE_BILLING_WEBHOOK_SECRET: "whsec_paginasaludbilling",
  SEND_EMAIL_HOOK_SECRET: "v1,whsec_cGFnaW5hc2FsdWRob29rMDAwMA==",
  RESEND_API_KEY: "re_paginasalud00000",
  MERCADOPAGO_PLATFORM_STORE_IDS: "0190a0d0-0000-7000-8000-0000000000a1",
};

async function html() {
  return renderToStaticMarkup(await HealthPage());
}

beforeEach(() => {
  for (const k of Object.keys(env)) delete env[k];
  env.APP_ENV = "test";
  env.EMAIL_PROVIDER = "resend";
  requirePlatformRole.mockClear();
});

describe("salud: preparación de cobros", () => {
  it("exige rol de plataforma", async () => {
    await html();
    expect(requirePlatformRole).toHaveBeenCalledOnce();
  });

  it("con todo configurado: capacidades listas y ningún valor en la página", async () => {
    Object.assign(env, SAMPLE);
    const page = await html();
    expect(page).toContain("Preparación de cobros");
    expect(page).toContain("Mercado Pago de la plataforma: lista");
    expect(page).not.toContain("falta configurar");
    for (const [name, value] of Object.entries(SAMPLE)) {
      expect(page, name).not.toContain(value);
    }
    expect(page).not.toContain("payments.platform_token_fallback");
  });

  it("sin variables: muestra los nombres que faltan y la advertencia del respaldo", async () => {
    const page = await html();
    for (const name of [
      "MERCADOPAGO_ACCESS_TOKEN",
      "MERCADOPAGO_CLIENT_SECRET",
      "PAYMENT_CREDENTIALS_KEY",
      "STRIPE_CONNECT_WEBHOOK_SECRET",
      "STRIPE_BILLING_WEBHOOK_SECRET",
      "SEND_EMAIL_HOOK_SECRET",
      "RESEND_API_KEY",
    ]) {
      expect(page, name).toContain(name);
    }
    expect(page).toContain("Falta <code>MERCADOPAGO_PLATFORM_STORE_IDS</code>");
    expect(page).toContain("cuenta de la plataforma");
  });
});
