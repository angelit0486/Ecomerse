import { describe, expect, it } from "vitest";

import { paymentsReadiness, type ReadinessEnv } from "./readiness";

/** Valores de ejemplo (formato válido, ninguno real). */
// Clave live ficticia armada en tiempo de ejecución: un literal sk_live_ dispara gitleaks.
const FAKE_LIVE_KEY = ["sk", "live", "0000000000"].join("_");
const FULL: ReadinessEnv = {
  APP_ENV: "test",
  MERCADOPAGO_ACCESS_TOKEN: "TEST-0000000000000000000000-readiness",
  MERCADOPAGO_WEBHOOK_SECRET: "readinesswebhooksecret00",
  MERCADOPAGO_CLIENT_ID: "1234567",
  MERCADOPAGO_CLIENT_SECRET: "readinessclientsecret000",
  PAYMENT_CREDENTIALS_KEY: "A".repeat(43) + "=",
  STRIPE_SECRET_KEY: "sk_test_0000000000", // gitleaks:allow (valor ficticio de prueba)
  STRIPE_CONNECT_WEBHOOK_SECRET: "whsec_readinessconnect00",
  STRIPE_BILLING_WEBHOOK_SECRET: "whsec_readinessbilling00",
  SEND_EMAIL_HOOK_SECRET: "v1,whsec_cmVhZGluZXNzaG9va3NlY3JldDAw",
  EMAIL_PROVIDER: "resend",
  RESEND_API_KEY: "re_readiness0000",
};

const byKey = (env: ReadinessEnv) =>
  Object.fromEntries(paymentsReadiness(env).capabilities.map((c) => [c.key, c]));

describe("paymentsReadiness", () => {
  it("con todo configurado, cada capacidad está lista y sin faltantes", () => {
    for (const c of paymentsReadiness(FULL).capabilities) {
      expect(c, c.key).toMatchObject({ ok: true, missing: [] });
    }
  });

  it("sin nada: lista los nombres que faltan por capacidad", () => {
    const r = byKey({ APP_ENV: "test" });
    expect(r.mercadopago_platform!.missing).toEqual([
      "MERCADOPAGO_ACCESS_TOKEN",
      "MERCADOPAGO_WEBHOOK_SECRET",
    ]);
    expect(r.mercadopago_stores!.missing).toEqual([
      "MERCADOPAGO_CLIENT_ID",
      "MERCADOPAGO_CLIENT_SECRET",
      "PAYMENT_CREDENTIALS_KEY",
    ]);
    expect(r.stripe_connect!.missing).toEqual([
      "STRIPE_SECRET_KEY",
      "STRIPE_CONNECT_WEBHOOK_SECRET",
    ]);
    expect(r.stripe_billing!.missing).toEqual([
      "STRIPE_SECRET_KEY",
      "STRIPE_BILLING_WEBHOOK_SECRET",
    ]);
    expect(r.buyer_access_code!.missing).toEqual([
      "SEND_EMAIL_HOOK_SECRET",
      "RESEND_API_KEY",
      "EMAIL_PROVIDER (debe ser resend)",
    ]);
    for (const c of Object.values(r)) expect(c.ok).toBe(false);
  });

  it("una variable vacía cuenta como faltante", () => {
    expect(
      byKey({ ...FULL, MERCADOPAGO_WEBHOOK_SECRET: "" }).mercadopago_platform!.missing,
    ).toEqual(["MERCADOPAGO_WEBHOOK_SECRET"]);
  });

  it("la clave de Stripe del modo equivocado no cuenta como lista", () => {
    const prod = byKey({ ...FULL, APP_ENV: "production" });
    expect(prod.stripe_connect!.ok).toBe(false);
    expect(prod.stripe_billing!.missing).toEqual([
      "STRIPE_SECRET_KEY (en producción debe ser una clave live)",
    ]);
    const live = byKey({
      ...FULL,
      APP_ENV: "production",
      STRIPE_SECRET_KEY: FAKE_LIVE_KEY,
    });
    expect(live.stripe_billing!.ok).toBe(true);
    expect(byKey({ ...FULL, STRIPE_SECRET_KEY: FAKE_LIVE_KEY }).stripe_connect!.missing).toEqual([
      "STRIPE_SECRET_KEY (fuera de producción debe ser una clave de prueba)",
    ]);
  });

  it("respaldo del token de la plataforma: abierto sin lista, restringido con ella", () => {
    expect(paymentsReadiness(FULL).platformTokenFallback).toBe("open");
    expect(
      paymentsReadiness({
        ...FULL,
        MERCADOPAGO_PLATFORM_STORE_IDS: "0190a0d0-0000-7000-8000-0000000000a1",
      }).platformTokenFallback,
    ).toBe("restricted");
  });

  it("nunca devuelve un valor, solo nombres", () => {
    const out = JSON.stringify([
      paymentsReadiness(FULL),
      paymentsReadiness({ ...FULL, APP_ENV: "production" }),
      paymentsReadiness({
        ...FULL,
        MERCADOPAGO_PLATFORM_STORE_IDS: "0190a0d0-0000-7000-8000-0000000000a1",
      }),
    ]);
    for (const [name, value] of Object.entries(FULL)) {
      if (name === "APP_ENV" || name === "EMAIL_PROVIDER") continue;
      expect(out, name).not.toContain(value as string);
    }
    expect(out).not.toContain("0190a0d0-0000-7000-8000-0000000000a1");
  });
});
