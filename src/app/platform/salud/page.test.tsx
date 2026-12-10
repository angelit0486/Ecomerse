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
let opsSnapshot: unknown = null;
vi.mock("@/server/db/rpc", () => ({
  callRpc: async (_c: unknown, name: string) => {
    if (name === "platform_ops_snapshot") {
      if (opsSnapshot instanceof Error) throw opsSnapshot;
      return opsSnapshot;
    }
    return health;
  },
}));
const health = {
  checked_at: "2026-12-09T00:00:00Z",
  status: "ok",
  issues: [],
  queue: { oldest_ready_seconds: 0, stuck: 0, dead_24h: 0, dead_by_type: {} },
  payments: { events_24h: 0, events_failed_24h: 0, webhooks_rejected_24h: 0, open_over_2h: 0 },
  emails: { sent_24h: 0, suppressed_24h: 0 },
  orders_24h: 0,
};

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
  opsSnapshot = null;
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

/** Resumen operativo de ejemplo (MM-012 B4): solo agregados, sin ids. */
function snapshot(over: Record<string, unknown> = {}) {
  return {
    generated_at: "2026-12-09T00:00:00Z",
    checks: [
      { check: "jobs.overdue", status: "ok", detail_code: "ok" },
      { check: "payments.events", status: "ok", detail_code: "ok" },
    ],
    jobs: {
      by_status: { pending: 3, failed: 1, running: 0, dead_24h: 0 },
      by_type: { "webhook.deliver": 2 },
      oldest_overdue_seconds: null,
    },
    webhook_deliveries: { pending: 2, failed: 0, dead: 0, oldest_overdue_seconds: null },
    payment_events: { unprocessed: 0, processing_failed: 0, oldest_unprocessed_seconds: null },
    payments: {
      pending_over_30m: 0,
      payments_without_real_fee: 4,
      succeeded_payments_30d_without_real_fee: 9,
    },
    heartbeats: [
      {
        task: "jobs.runner",
        runs: 10,
        failures: 0,
        last_count: 2,
        last_error_code: null,
        last_run_seconds: 120,
        last_ok_seconds: 120,
      },
    ],
    ...over,
  };
}

describe("salud: tarjeta Operación (MM-012 B4)", () => {
  it("con todo en orden: chequeos, latidos y conteos", async () => {
    opsSnapshot = snapshot();
    const page = await html();
    expect(page).toContain("Operación");
    expect(page).toContain("Todos los chequeos están en orden.");
    expect(page).toContain("Ejecutor de trabajos");
    expect(page).toContain("hace 2 min");
    expect(page).toContain("Pagos sin comisión real, tiendas con la función encendida (30 días)");
    // MM-014 A.6: el segundo contador, sin filtrar por el interruptor.
    expect(page).toContain("Pagos sin comisión real, todas las tiendas (30 días)");
  });

  it("rotula los códigos de latido: reintentos es aviso, muertos es código, desconocido tal cual (MM-016 A.3)", async () => {
    const hb = (task: string, code: string, ok: number | null) => ({
      task,
      runs: 5,
      failures: code === "jobs_dead" ? 1 : 0,
      last_count: 1,
      last_error_code: code,
      last_run_seconds: 60,
      last_ok_seconds: ok,
    });
    opsSnapshot = snapshot({
      heartbeats: [
        hb("jobs.runner", "jobs_retried", 60),
        hb("webhooks.deliver", "jobs_dead", 7_200),
        hb("payments.reconcile", "mp_timeout", 7_200),
      ],
    });
    const page = await html();
    expect(page).toContain("(Aviso: hubo reintentos (normal))");
    expect(page).not.toContain("código jobs_retried");
    expect(page).toContain("(código: dejó trabajos muertos)");
    expect(page).toContain("(código: mp_timeout)");
  });

  it("sin datos todavía: lo dice en lugar de dejar la tarjeta vacía", async () => {
    opsSnapshot = snapshot({ checks: [], heartbeats: [] });
    const page = await html();
    expect(page).toContain("Todavía no hay chequeos que mostrar.");
    expect(page).toContain("Ninguna tarea ha dejado latido todavía.");
  });

  it("con un chequeo degradado y otro en falla: los traduce al español", async () => {
    opsSnapshot = snapshot({
      checks: [
        { check: "jobs.dead", status: "degraded", detail_code: "jobs_dead_24h" },
        { check: "payments.events", status: "fail", detail_code: "events_unprocessed_1h" },
      ],
    });
    const page = await html();
    expect(page).toContain("2 de 2 chequeos necesitan revisión.");
    expect(page).toContain("Trabajos fallidos en 24 h: Revisar");
    expect(page).toContain("Avisos de pago: Falla");
    expect(page).toContain("Hay avisos de pago sin procesar desde hace más de una hora.");
    expect(page).not.toContain("events_unprocessed_1h<");
  });

  it("soporte de plataforma (sin acceso al resumen) ve un aviso, no un error", async () => {
    const { AppError } = await import("@/server/errors");
    opsSnapshot = new AppError("forbidden");
    const page = await html();
    expect(page).toContain("lo ven dueño y administración de la plataforma");
    expect(page).not.toContain("No se pudo leer el estado de la operación.");
  });

  it("si el resumen falla, la página sigue y lo dice", async () => {
    opsSnapshot = new Error("permission denied");
    const page = await html();
    expect(page).toContain("No se pudo leer el estado de la operación.");
    expect(page).toContain("Preparación de cobros");
  });
});
