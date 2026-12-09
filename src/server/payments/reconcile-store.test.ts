import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Logger from "@/server/observability/logger";

const warn = vi.fn();
vi.mock("@/server/observability/logger", async (orig) => {
  const real = await orig<typeof Logger>();
  return { ...real, log: { ...real.log, warn, info: vi.fn(), error: vi.fn() } };
});

const { createTokenResolver, resetPlatformFallbackWarnings } =
  await import("./mercadopago-credentials");
const { createMercadoPagoProvider } = await import("./mercadopago");
const { reconcileMercadoPagoPayments } = await import("./mercadopago-webhook");
const { reconcileRefunds } = await import("@/server/orders/refunds");

/**
 * MM-006 (límite de SEC-P1-05): las reconciliaciones de pagos y reembolsos ya
 * conocen la tienda. Con MERCADOPAGO_PLATFORM_STORE_IDS, una tienda listada sin
 * llaves propias re-consulta con el token de la plataforma; una no listada se
 * rechaza antes de llamar a Mercado Pago.
 */
const PLATFORM = "TEST-platform-token-000000000000000000";
const LISTED = "0190a0d0-0000-7000-8000-0000000000a1";
const UNLISTED = "0190a0d0-0000-7000-8000-0000000000b2";
const ACCOUNT = "0190a0d0-0000-7000-8000-0000000000c3";
const PAYMENT = "0190a0d0-0000-7000-8000-0000000000d4";
const REFUND = "0190a0d0-0000-7000-8000-0000000000e5";

const account = {
  id: ACCOUNT,
  provider: "mercadopago",
  mode: "test",
  public_config: { mp_user_id: "123456789" },
};

/** Base falsa: cada consulta devuelve lo que diga `answer` según el SQL. */
function fakeDb(answer: (sql: string) => unknown[]) {
  const db = ((strings: TemplateStringsArray) =>
    Promise.resolve(answer(strings.join("?")))) as unknown as Parameters<
    typeof reconcileMercadoPagoPayments
  >[0]["db"];
  (db as unknown as { json: (v: unknown) => unknown }).json = (v) => v;
  return db;
}

function setup(list: ReadonlySet<string> | null) {
  const fetchImpl = vi.fn<typeof fetch>(() =>
    Promise.resolve(new Response(JSON.stringify({ results: [] }), { status: 200 })),
  );
  const provider = createMercadoPagoProvider({
    accessToken: PLATFORM,
    webhookSecret: "secretsecretsecret00",
    apiBase: "https://mp.test",
    fetchImpl,
    tokenFor: createTokenResolver({
      // La cuenta no tiene llaves propias: sin fila en payment_credentials.
      db: (() => Promise.resolve([])) as never,
      key: Buffer.alloc(32),
      oauth: null,
      platformToken: PLATFORM,
      platformStoreIds: list,
    }),
  });
  return { fetchImpl, provider };
}

const bearer = (fetchImpl: ReturnType<typeof setup>["fetchImpl"]) =>
  new Headers(fetchImpl.mock.calls[0]?.[1]?.headers).get("authorization");

beforeEach(() => {
  warn.mockClear();
  resetPlatformFallbackWarnings();
});

describe("reconciliación de pagos con la tienda", () => {
  const rows = (storeId: string | undefined) =>
    fakeDb((sql) =>
      sql.includes("payments_to_reconcile")
        ? [
            {
              payment_id: PAYMENT,
              account: storeId === undefined ? account : { ...account, store_id: storeId },
            },
          ]
        : [],
    );

  it("tienda listada: consulta con el token de la plataforma", async () => {
    const { fetchImpl, provider } = setup(new Set([LISTED]));
    await reconcileMercadoPagoPayments({
      db: rows(LISTED),
      provider,
      log: { warn, info: vi.fn() } as never,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(bearer(fetchImpl)).toBe(`Bearer ${PLATFORM}`);
    expect(warn).not.toHaveBeenCalledWith("payment.reconcile_failed", expect.anything());
  });

  it("tienda no listada: se rechaza antes de llamar a Mercado Pago", async () => {
    const { fetchImpl, provider } = setup(new Set([LISTED]));
    const n = await reconcileMercadoPagoPayments({
      db: rows(UNLISTED),
      provider,
      log: { warn, info: vi.fn() } as never,
    });
    expect(n).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("payment.reconcile_failed", expect.anything());
  });

  it("sin la variable nada cambia: usa el token de la plataforma", async () => {
    const { fetchImpl, provider } = setup(null);
    await reconcileMercadoPagoPayments({
      db: rows(UNLISTED),
      provider,
      log: { warn, info: vi.fn() } as never,
    });
    expect(bearer(fetchImpl)).toBe(`Bearer ${PLATFORM}`);
  });

  it("una base anterior sin store_id en account sigue funcionando sin la variable", async () => {
    const { fetchImpl, provider } = setup(null);
    await reconcileMercadoPagoPayments({
      db: rows(undefined),
      provider,
      log: { warn, info: vi.fn() } as never,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe("reconciliación de reembolsos con la tienda", () => {
  const rows = (storeId: string) =>
    fakeDb((sql) => {
      if (sql.includes("refunds_to_reconcile"))
        return [{ refund_id: REFUND, provider_refund_id: null, age_hours: "1" }];
      if (sql.includes("refund_for_execution"))
        return [
          {
            r: {
              id: REFUND,
              status: "pending",
              amount: 5000,
              store_id: storeId,
              provider: "mercadopago",
              provider_payment_id: "123",
              provider_refund_id: null,
              account,
            },
          },
        ];
      return [];
    });

  it("tienda listada: el reembolso va con el token de la plataforma", async () => {
    const { fetchImpl, provider } = setup(new Set([LISTED]));
    await reconcileRefunds({
      db: rows(LISTED),
      log: { warn, info: vi.fn() } as never,
      mercadopago: () => provider,
    });
    expect(fetchImpl).toHaveBeenCalled();
    expect(bearer(fetchImpl)).toBe(`Bearer ${PLATFORM}`);
  });

  it("tienda no listada: se rechaza antes de llamar a Mercado Pago", async () => {
    const { fetchImpl, provider } = setup(new Set([LISTED]));
    const n = await reconcileRefunds({
      db: rows(UNLISTED),
      log: { warn, info: vi.fn() } as never,
      mercadopago: () => provider,
    });
    expect(n).toBe(0);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith("No se pudo reconciliar un reembolso", expect.anything());
  });
});
