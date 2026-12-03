import { beforeEach, describe, expect, it, vi } from "vitest";

const setCartDetails = vi.fn();
const placeOrder = vi.fn();
const getCart = vi.fn();
const ensureLiveQuotes = vi.fn();
const refresh = vi.fn();
vi.mock("next/cache", () => ({ refresh: () => refresh() }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/server/jobs/run-now", () => ({ processQueueSoon: vi.fn() }));
vi.mock("@/server/actions/report", () => ({ reportActionError: (_: string, e: unknown) => e }));
vi.mock("@/server/env", () => ({ serverEnv: () => ({ APP_ENV: "test" }) }));
vi.mock("@/server/payments/order-links", () => ({
  isGuestTokenShape: vi.fn(),
  verifyFakePaymentSignature: vi.fn(),
}));
vi.mock("@/server/storefront/cart", () => ({
  addToCart: vi.fn(),
  dbDetail: vi.fn(),
  discountGuard: vi.fn(),
  getCart: (...args: unknown[]) => getCart(...args),
  setCartDetails: (...args: unknown[]) => setCartDetails(...args),
  setCartQuantity: vi.fn(),
}));
vi.mock("@/server/storefront/checkout", () => ({
  fakePaymentResult: vi.fn(),
  placeOrder: (...args: unknown[]) => placeOrder(...args),
  retryPayment: vi.fn(),
}));
vi.mock("@/server/storefront/context", () => ({
  getStorefront: async () => ({ store: { id: "store-1", currency: "MXN", locale: "es-MX" } }),
}));
vi.mock("@/server/storefront/flags", () => ({ storeFlags: async () => new Set() }));
vi.mock("@/server/storefront/live-quotes", () => ({
  ensureLiveQuotes: (...args: unknown[]) => ensureLiveQuotes(...args),
}));

import { checkout } from "./actions";

const RATE = "0190a7e2-1c3d-7a4b-8c5d-6e7f80910a1b";

function form(intent: string): FormData {
  const f = new FormData();
  f.set("intent", intent);
  f.set("email", "ana@example.io");
  f.set("requires_shipping", "1");
  for (const [k, v] of Object.entries({
    line1: "Calle 1",
    city: "Puebla",
    region: "Puebla",
    postal_code: "72000",
    country: "MX",
  }))
    f.set(k, v);
  f.set("shipping_rate_id", RATE);
  f.set("expected_total", "59800");
  return f;
}

describe("checkout: cambiar la forma de envío actualiza el total al momento", () => {
  beforeEach(() => {
    setCartDetails.mockReset().mockResolvedValue({ shipping: { status: "ok" } });
    placeOrder.mockReset();
    refresh.mockReset();
    getCart.mockReset();
    ensureLiveQuotes.mockReset().mockResolvedValue("not_needed");
  });

  it("«rate» guarda la tarifa elegida y vuelve a pintar el checkout, sin crear el pedido", async () => {
    const r = await checkout("store-1", {}, form("rate"));
    expect(setCartDetails).toHaveBeenCalledOnce();
    expect(setCartDetails.mock.calls[0]![1]).toMatchObject({ shipping_rate_id: RATE });
    expect(refresh).toHaveBeenCalledOnce();
    expect(placeOrder).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, message: "Total actualizado con la forma de envío elegida." });
  });

  it("una intención desconocida se trata como cotizar, nunca como confirmar", async () => {
    const r = await checkout("store-1", {}, form("otra"));
    expect(placeOrder).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, message: "Formas de envío actualizadas." });
  });
});

describe("checkout con Skydropx (ADR-074): cotización en vivo", () => {
  const QUOTE_CHEAP = "0190a7e2-1c3d-7a4b-8c5d-000000000001";
  const QUOTE_FAST = "0190a7e2-1c3d-7a4b-8c5d-000000000002";
  const quoted = {
    cart_id: "cart-1",
    requires_shipping: true,
    subtotal: 100000,
    discount_total: 0,
    shipping: { status: "rate_required" },
    shipping_options: [
      {
        rate_id: QUOTE_FAST,
        name: "FedEx · Express",
        type: "carrier",
        price: 18900,
        free_over_subtotal: null,
      },
      {
        rate_id: QUOTE_CHEAP,
        name: "Estafeta · Terrestre",
        type: "carrier",
        price: 12500,
        free_over_subtotal: null,
      },
    ],
  };

  beforeEach(() => {
    setCartDetails.mockReset();
    placeOrder.mockReset();
    refresh.mockReset();
    getCart.mockReset().mockResolvedValue(quoted);
    ensureLiveQuotes.mockReset();
  });

  it("al calcular el envío cotiza, relee el carrito y preselecciona la paquetería más barata", async () => {
    setCartDetails.mockResolvedValue({
      cart_id: "cart-1",
      requires_shipping: true,
      shipping: { status: "rate_required" },
      shipping_options: [],
    });
    ensureLiveQuotes.mockResolvedValue("quoted");
    const f = form("quote");
    f.delete("shipping_rate_id");
    const r = await checkout("store-1", {}, f);
    expect(ensureLiveQuotes).toHaveBeenCalledWith("store-1", "cart-1");
    expect(getCart).toHaveBeenCalledOnce();
    expect(setCartDetails.mock.calls.at(-1)![1]).toEqual({ shipping_rate_id: QUOTE_CHEAP });
    expect(r).toEqual({ ok: true, message: "Formas de envío actualizadas." });
  });

  it("si la cotización elegida venció, guarda la dirección, cotiza otra vez y pide revisar antes de pagar", async () => {
    const stale = Object.assign(new Error("validation_failed"), {
      code: "P0001",
      message: "validation_failed",
      detail: "shipping_rate_id",
    });
    setCartDetails.mockRejectedValueOnce(stale).mockResolvedValue({
      cart_id: "cart-1",
      requires_shipping: true,
      shipping: { status: "rate_required" },
      shipping_options: [],
    });
    ensureLiveQuotes.mockResolvedValue("quoted");
    const { dbDetail } = await import("@/server/storefront/cart");
    vi.mocked(dbDetail).mockReturnValue("shipping_rate_id");
    const f = form("place");
    f.set("customer_name", "Ana Ruiz");
    f.set("phone", "5512345678");
    f.set("line2", "Centro");
    const r = await checkout("store-1", {}, f);
    expect(setCartDetails.mock.calls[1]![1]).not.toHaveProperty("shipping_rate_id");
    expect(placeOrder).not.toHaveBeenCalled();
    expect(r).toEqual({
      error:
        "Elegimos «Estafeta · Terrestre» para tu dirección. Revisa el total y confirma tu pedido.",
    });
  });

  it("si Skydropx no cotiza, no relee nada y siguen las tarifas fijas", async () => {
    setCartDetails.mockResolvedValue({
      cart_id: "cart-1",
      requires_shipping: true,
      shipping: { status: "ok" },
    });
    ensureLiveQuotes.mockResolvedValue("failed");
    const r = await checkout("store-1", {}, form("rate"));
    expect(getCart).not.toHaveBeenCalled();
    expect(r).toEqual({ ok: true, message: "Total actualizado con la forma de envío elegida." });
  });

  it("al confirmar, el pedido no lleva la opción en el cuerpo: ya quedó guardada en el carrito", async () => {
    setCartDetails.mockResolvedValue({
      cart_id: "cart-1",
      requires_shipping: true,
      shipping: { status: "ok" },
    });
    ensureLiveQuotes.mockResolvedValue("not_needed");
    placeOrder.mockResolvedValue("/pedido/1");
    const f = form("place");
    f.set("customer_name", "Ana Ruiz");
    f.set("phone", "5512345678");
    f.set("line2", "Centro");
    f.set("payment_account_id", "0190a7e2-1c3d-7a4b-8c5d-6e7f80910a1c");
    f.set("idempotency_key", "idem-0000000000000001");
    await checkout("store-1", {}, f).catch(() => undefined);
    expect(placeOrder).toHaveBeenCalledOnce();
    expect(placeOrder.mock.calls[0]![1]).not.toHaveProperty("shipping_rate_id");
  });
});
