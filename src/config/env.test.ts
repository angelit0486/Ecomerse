import { describe, expect, it } from "vitest";

import { EnvValidationError, parseServerEnv } from "./env";

const valid = {
  APP_ENV: "test",
  WORKER_DATABASE_URL: "postgres://system_worker:s3cr3t-value@localhost:5432/db",
  CRON_SECRET: "c".repeat(32),
  JOBS_HMAC_SECRET: "h".repeat(32),
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "a".repeat(40),
  GATEWAY_DATABASE_URL: "postgres://storefront_gateway:s3cr3t-value@localhost:5432/db",
  APP_HOSTNAME: "localhost:3000",
  PREVIEW_HMAC_SECRET: "p".repeat(32),
  ORDER_LINK_SECRET: "o".repeat(32),
  APP_URL: "http://localhost:3000",
  EMAIL_PROVIDER: "fake",
  EMAIL_FROM: "Plataforma <no-reply@example.test>",
};

describe("parseServerEnv", () => {
  it("acepta un entorno válido y aplica defaults", () => {
    const env = parseServerEnv(valid);
    expect(env.APP_ENV).toBe("test");
    expect(env.LOG_LEVEL).toBe("info");
  });

  it("falla si falta una variable requerida", () => {
    const { CRON_SECRET: _omit, ...rest } = valid;
    expect(() => parseServerEnv(rest)).toThrow(EnvValidationError);
    expect(() => parseServerEnv(rest)).toThrow(/CRON_SECRET: requerida/);
    const { APP_ENV: _app, ...withoutAppEnv } = valid;
    expect(() => parseServerEnv(withoutAppEnv)).toThrow(/APP_ENV: requerida/);
    expect(() => parseServerEnv({ ...valid, JOBS_HMAC_SECRET: "" })).toThrow(
      /JOBS_HMAC_SECRET: requerida/,
    );
  });

  it("una opcional vacía (KEY= de la plantilla) cuenta como ausente", () => {
    const env = parseServerEnv({ ...valid, STRIPE_SECRET_KEY: "", SUPABASE_SERVICE_ROLE_KEY: "" });
    expect(env.STRIPE_SECRET_KEY).toBeUndefined();
    expect(env.SUPABASE_SERVICE_ROLE_KEY).toBeUndefined();
  });

  it("MERCADOPAGO_PLATFORM_STORE_IDS: opcional, solo uuids separados por coma (MM-004)", () => {
    const a = "0190a0d0-0000-7000-8000-0000000000a1";
    const b = "0190a0d0-0000-7000-8000-0000000000b2";
    expect(parseServerEnv(valid).MERCADOPAGO_PLATFORM_STORE_IDS).toBeUndefined();
    expect(
      parseServerEnv({ ...valid, MERCADOPAGO_PLATFORM_STORE_IDS: `${a}, ${b}` })
        .MERCADOPAGO_PLATFORM_STORE_IDS,
    ).toBe(`${a}, ${b}`);
    for (const bad of ["todas", `${a},`, `${a};${b}`, a.toUpperCase()]) {
      expect(() => parseServerEnv({ ...valid, MERCADOPAGO_PLATFORM_STORE_IDS: bad })).toThrow(
        /MERCADOPAGO_PLATFORM_STORE_IDS/,
      );
    }
  });

  it("rechaza secretos cortos y URLs que no son de Postgres", () => {
    expect(() => parseServerEnv({ ...valid, JOBS_HMAC_SECRET: "corto" })).toThrow(
      /JOBS_HMAC_SECRET: valor inválido/,
    );
    expect(() => parseServerEnv({ ...valid, WORKER_DATABASE_URL: "https://example.com" })).toThrow(
      /WORKER_DATABASE_URL: valor inválido/,
    );
  });

  it("nunca incluye valores en el mensaje de error", () => {
    try {
      parseServerEnv({ ...valid, CRON_SECRET: "valor-secreto-corto", APP_ENV: "otro" });
      expect.unreachable();
    } catch (error) {
      const message = (error as Error).message;
      expect(message).not.toContain("valor-secreto-corto");
      expect(message).not.toContain("otro");
    }
  });

  it("el origen local de fotos de prueba solo vale fuera de preview y producción (O10-04)", () => {
    expect(
      parseServerEnv({ ...valid, REMOTE_FETCH_TEST_ORIGIN: "http://127.0.0.1:4620" })
        .REMOTE_FETCH_TEST_ORIGIN,
    ).toBe("http://127.0.0.1:4620");
    expect(() =>
      parseServerEnv({ ...valid, REMOTE_FETCH_TEST_ORIGIN: "http://10.0.0.5:80" }),
    ).toThrow(/REMOTE_FETCH_TEST_ORIGIN: valor inválido/);
    expect(() =>
      parseServerEnv({
        ...valid,
        APP_ENV: "preview",
        APP_URL: "https://demo.x.test",
        REMOTE_FETCH_TEST_ORIGIN: "http://127.0.0.1:4620",
      }),
    ).toThrow(/REMOTE_FETCH_TEST_ORIGIN: prohibida en preview y producción/);
  });

  it("producción exige Resend con clave y enlaces https (config inválida nunca llega a producción)", () => {
    const prod = { ...valid, APP_ENV: "production" };
    expect(() => parseServerEnv(prod)).toThrow(/EMAIL_PROVIDER: resend obligatorio/);
    expect(() => parseServerEnv(prod)).toThrow(/APP_URL: https obligatorio/);
    expect(() =>
      parseServerEnv({ ...prod, EMAIL_PROVIDER: "resend", APP_URL: "https://app.x.test" }),
    ).toThrow(/RESEND_API_KEY: requerida/);
    expect(
      parseServerEnv({
        ...prod,
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "re_0123456789", // gitleaks:allow (valor ficticio de prueba)
        SUPABASE_SERVICE_ROLE_KEY: "s".repeat(40),
        APP_URL: "https://app.x.test",
      }).EMAIL_PROVIDER,
    ).toBe("resend");
  });

  it("la vista previa puede no enviar emails (fake), nunca mailpit; producción no (D-F9-17)", () => {
    const preview = {
      ...valid,
      APP_ENV: "preview",
      SUPABASE_SERVICE_ROLE_KEY: "s".repeat(40),
      APP_URL: "https://app.x.test",
    };
    expect(parseServerEnv(preview).EMAIL_PROVIDER).toBe("fake");
    // Sin clave de servicio la vista previa arranca; producción no.
    const { SUPABASE_SERVICE_ROLE_KEY: _omit, ...previewSinClave } = preview;
    expect(parseServerEnv(previewSinClave).APP_ENV).toBe("preview");
    expect(() =>
      parseServerEnv({ ...previewSinClave, APP_ENV: "production", EMAIL_PROVIDER: "resend" }),
    ).toThrow(/SUPABASE_SERVICE_ROLE_KEY: requerida/);
    expect(() => parseServerEnv({ ...preview, EMAIL_PROVIDER: "mailpit" })).toThrow(
      /EMAIL_PROVIDER: resend obligatorio/,
    );
    expect(() => parseServerEnv({ ...preview, APP_ENV: "production" })).toThrow(
      /EMAIL_PROVIDER: resend obligatorio/,
    );
  });

  it("fuera de producción, Resend real exige EMAIL_ALLOWED_RECIPIENTS; en producción no", () => {
    const previewResend = {
      ...valid,
      APP_ENV: "preview",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "re_0123456789", // gitleaks:allow (valor ficticio de prueba)
      APP_URL: "https://app.x.test",
    };
    expect(() => parseServerEnv(previewResend)).toThrow(
      /EMAIL_ALLOWED_RECIPIENTS: requerida con resend fuera de producción/,
    );
    expect(
      parseServerEnv({ ...previewResend, EMAIL_ALLOWED_RECIPIENTS: "qa@x.test,@equipo.test" })
        .EMAIL_ALLOWED_RECIPIENTS,
    ).toBe("qa@x.test,@equipo.test");
    expect(
      parseServerEnv({
        ...valid,
        APP_ENV: "production",
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "re_0123456789", // gitleaks:allow (valor ficticio de prueba)
        SUPABASE_SERVICE_ROLE_KEY: "s".repeat(40),
        APP_URL: "https://app.x.test",
      }).EMAIL_ALLOWED_RECIPIENTS,
    ).toBeUndefined();
  });

  it("EMAIL_REPLY_TO es opcional y debe ser un email; RESEND_API_KEY empieza con re_", () => {
    expect(parseServerEnv({ ...valid, EMAIL_REPLY_TO: "soporte@x.test" }).EMAIL_REPLY_TO).toBe(
      "soporte@x.test",
    );
    expect(() => parseServerEnv({ ...valid, EMAIL_REPLY_TO: "no-es-email" })).toThrow(
      /EMAIL_REPLY_TO: valor inválido/,
    );
    expect(() =>
      parseServerEnv({
        ...valid,
        APP_ENV: "production",
        EMAIL_PROVIDER: "resend",
        RESEND_API_KEY: "sk_not_resend_key",
        SUPABASE_SERVICE_ROLE_KEY: "s".repeat(40),
        APP_URL: "https://app.x.test",
      }),
    ).toThrow(/RESEND_API_KEY: valor inválido/);
  });

  it("Mercado Pago: token y secreto del webhook van juntos y con formato (ADR-028)", () => {
    const token = "TEST-1234567890123456-101716-abcdef0123456789abcdef0123456789-123456789";
    expect(() =>
      parseServerEnv({
        ...valid,
        MERCADOPAGO_ACCESS_TOKEN: token,
        MERCADOPAGO_WEBHOOK_SECRET: "a1".repeat(16),
      }),
    ).not.toThrow();
    expect(() => parseServerEnv({ ...valid, MERCADOPAGO_ACCESS_TOKEN: token })).toThrow(
      /MERCADOPAGO_WEBHOOK_SECRET: van juntas/,
    );
    expect(() =>
      parseServerEnv({
        ...valid,
        MERCADOPAGO_ACCESS_TOKEN: "sk_live_x",
        MERCADOPAGO_WEBHOOK_SECRET: "a1".repeat(16),
      }),
    ).toThrow(/MERCADOPAGO_ACCESS_TOKEN/);
  });

  it("Mercado Pago por tienda: cliente, secreto y clave de cifrado van juntos (ADR-041)", () => {
    const mp = {
      MERCADOPAGO_ACCESS_TOKEN:
        "TEST-1234567890123456-101716-abcdef0123456789abcdef0123456789-123456789",
      MERCADOPAGO_WEBHOOK_SECRET: "a1".repeat(16),
    };
    const oauth = {
      MERCADOPAGO_CLIENT_ID: "1234567890123456",
      MERCADOPAGO_CLIENT_SECRET: "b2".repeat(16),
      PAYMENT_CREDENTIALS_KEY: Buffer.alloc(32, 7).toString("base64"),
    };
    expect(() => parseServerEnv({ ...valid, ...mp, ...oauth })).not.toThrow();
    expect(() =>
      parseServerEnv({ ...valid, ...mp, ...oauth, PAYMENT_CREDENTIALS_KEY: undefined }),
    ).toThrow(/PAYMENT_CREDENTIALS_KEY: van juntas/);
    expect(() => parseServerEnv({ ...valid, ...oauth })).toThrow(
      /MERCADOPAGO_ACCESS_TOKEN: requerida con OAuth/,
    );
    expect(() =>
      parseServerEnv({ ...valid, ...mp, ...oauth, PAYMENT_CREDENTIALS_KEY: "corta" }),
    ).toThrow(/PAYMENT_CREDENTIALS_KEY/);
    // Rotación: la clave anterior va junto a una nueva y distinta.
    const previous = Buffer.alloc(32, 9).toString("base64");
    expect(() =>
      parseServerEnv({ ...valid, ...mp, ...oauth, PAYMENT_CREDENTIALS_KEY_PREVIOUS: previous }),
    ).not.toThrow();
    expect(() =>
      parseServerEnv({
        ...valid,
        ...mp,
        ...oauth,
        PAYMENT_CREDENTIALS_KEY_PREVIOUS: oauth.PAYMENT_CREDENTIALS_KEY,
      }),
    ).toThrow(/PAYMENT_CREDENTIALS_KEY_PREVIOUS/);
    expect(() => parseServerEnv({ ...valid, PAYMENT_CREDENTIALS_KEY_PREVIOUS: previous })).toThrow(
      /PAYMENT_CREDENTIALS_KEY_PREVIOUS/,
    );
  });

  it("dominios: VERCEL_PROJECT_ID sin token es válido (Vercel lo inyecta en cada build)", () => {
    const projectId = "prj_AbCdEf0123456789";
    expect(() => parseServerEnv({ ...valid, VERCEL_PROJECT_ID: projectId })).not.toThrow();
    expect(() =>
      parseServerEnv({
        ...valid,
        VERCEL_DOMAINS_TOKEN: "t".repeat(24),
        VERCEL_PROJECT_ID: projectId,
      }),
    ).not.toThrow();
    expect(() => parseServerEnv({ ...valid, VERCEL_DOMAINS_TOKEN: "t".repeat(24) })).toThrow(
      /VERCEL_PROJECT_ID: requerida con VERCEL_DOMAINS_TOKEN/,
    );
  });

  it("el remitente debe tener formato 'Nombre <email>'", () => {
    expect(() => parseServerEnv({ ...valid, EMAIL_FROM: "no-reply@example.test" })).toThrow(
      /EMAIL_FROM/,
    );
  });
});
