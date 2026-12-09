import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Logger from "@/server/observability/logger";

const warn = vi.fn();
vi.mock("@/server/observability/logger", async (orig) => {
  const real = await orig<typeof Logger>();
  return { ...real, log: { ...real.log, warn, info: vi.fn(), error: vi.fn() } };
});

const { AppError } = await import("@/server/errors");
const {
  createTokenResolver,
  parsePlatformStoreIds,
  platformTokenFor,
  resetPlatformFallbackWarnings,
} = await import("./mercadopago-credentials");
const { createMercadoPagoProvider } = await import("./mercadopago");

/**
 * SEC-P1-05 (MM-004): una cuenta sin llaves propias no cobra con el token de la
 * plataforma salvo que su tienda esté en MERCADOPAGO_PLATFORM_STORE_IDS. Sin la
 * variable, la conducta no cambia y se avisa una vez por tienda.
 */
const PLATFORM = "TEST-platform-token-000000000000000000";
const OWN = "0190a0d0-0000-7000-8000-0000000000a1";
const OTHER = "0190a0d0-0000-7000-8000-0000000000b2";
const ACCOUNT = "0190a0d0-0000-7000-8000-0000000000c3";

const account = (storeId?: string | null, id = ACCOUNT) => ({
  id,
  provider: "mercadopago" as const,
  mode: "test" as const,
  publicConfig: { mp_user_id: "123456789" },
  ...(storeId === undefined ? {} : { storeId }),
});

/** Base falsa: la cuenta no tiene llaves propias (sin fila en payment_credentials). */
const noKeysDb = (() => Promise.resolve([])) as never;

function resolver(storeIds: ReadonlySet<string> | null) {
  return createTokenResolver({
    db: noKeysDb,
    key: Buffer.alloc(32),
    oauth: null,
    platformToken: PLATFORM,
    platformStoreIds: storeIds,
  });
}

beforeEach(() => {
  warn.mockClear();
  resetPlatformFallbackWarnings();
});

describe("parsePlatformStoreIds", () => {
  it("sin variable es null; con variable, el conjunto sin espacios", () => {
    expect(parsePlatformStoreIds(undefined)).toBeNull();
    expect([...parsePlatformStoreIds(` ${OWN} , ${OTHER}`)!]).toEqual([OWN, OTHER]);
  });
});

describe("sin MERCADOPAGO_PLATFORM_STORE_IDS (conducta anterior)", () => {
  it("usa el token de la plataforma y avisa una vez por tienda", async () => {
    const resolve = resolver(null);
    await expect(resolve(account(OWN))).resolves.toBe(PLATFORM);
    await expect(resolve(account(OWN))).resolves.toBe(PLATFORM);
    await expect(resolve(account(OTHER))).resolves.toBe(PLATFORM);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith("payments.platform_token_fallback", { store_id: OWN });
    expect(warn).toHaveBeenCalledWith("payments.platform_token_fallback", { store_id: OTHER });
    // El aviso nunca lleva el token.
    expect(JSON.stringify(warn.mock.calls)).not.toContain(PLATFORM);
  });

  it("una cuenta sin id también pasa por la política", async () => {
    await expect(resolver(null)(account(OWN, ""))).resolves.toBe(PLATFORM);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("con MERCADOPAGO_PLATFORM_STORE_IDS", () => {
  const list = new Set([OWN]);

  it("una tienda listada sin llaves propias usa el token de la plataforma", async () => {
    await expect(resolver(list)(account(OWN))).resolves.toBe(PLATFORM);
  });

  it("una tienda no listada sin llaves propias no puede cobrar", async () => {
    await expect(resolver(list)(account(OTHER))).rejects.toMatchObject({ code: "provider_error" });
    await expect(resolver(list)(account(OTHER))).rejects.toBeInstanceOf(AppError);
  });

  it("sin tienda conocida tampoco (no se adivina)", async () => {
    await expect(resolver(list)(account(null))).rejects.toMatchObject({ code: "provider_error" });
    await expect(resolver(list)(account(undefined))).rejects.toMatchObject({
      code: "provider_error",
    });
    expect(() => platformTokenFor({ token: PLATFORM, storeIds: list }, account(OTHER, ""))).toThrow(
      AppError,
    );
  });

  it("el cobro falla antes de llamar a Mercado Pago", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const provider = createMercadoPagoProvider({
      accessToken: PLATFORM,
      webhookSecret: "secretsecretsecret00",
      apiBase: "https://mp.test",
      fetchImpl,
      tokenFor: resolver(list),
    });
    await expect(
      provider.createCheckout({
        account: account(OTHER),
        payment: { id: ACCOUNT, amount: 10000, currency: "MXN" },
        order: { id: ACCOUNT, displayNumber: "#1", items: [] },
        buyer: { email: "a@example.test" },
        returnUrls: {
          success: "https://x.test",
          pending: "https://x.test",
          failure: "https://x.test",
        },
        expiresAt: new Date(Date.now() + 3_600_000),
        idempotencyKey: ACCOUNT,
      }),
    ).rejects.toMatchObject({ code: "provider_error" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
