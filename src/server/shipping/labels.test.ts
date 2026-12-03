import { randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { Sql } from "@/server/db/role-clients";
import { AppError } from "@/server/errors";
import type { Logger } from "@/server/observability/logger";
import { seal } from "@/server/security/secret-box";

import { LabelPendingError, purchaseLabel } from "./labels";
import { SkydropxHttpError, type SkydropxShipment } from "./skydropx";
import { carrierCredentialContext } from "./skydropx-account";

const STORE = "01a23d9d-fd01-78fb-841c-bdc8b442bd1a";
const ORDER = "01a23d9d-fd26-7183-a76c-09fc830c3913";
const key = randomBytes(32);

const buyCtx = {
  action: "buy",
  environment: "sandbox",
  provider_rate_id: "r-estafeta",
  quotation_id: "q-1",
  carrier: "Estafeta",
  service: "Terrestre",
  reference: "#1001",
  consignment_note: "53102400",
  package_type: "4G",
  parcel: { length_cm: 30, width_cm: 25, height_cm: 15, weight_g: 1200 },
  to: {
    name: "Ana Ruiz",
    phone: "2221234567",
    email: "ana@example.io",
    street: "Calle 1 #2",
    neighborhood: "Centro",
    city: "Puebla",
    state: "Puebla",
    postal_code: "72000",
    country: "MX",
  },
};

const config = {
  store_id: STORE,
  environment: "sandbox",
  client_id_enc: seal(key, "cid-123456", carrierCredentialContext(STORE, "client_id")),
  client_secret_enc: seal(key, "secret-123456", carrierCredentialContext(STORE, "client_secret")),
  origin: {
    name: "Bodega",
    phone: "5512345678",
    street: "Av. 1 #2",
    neighborhood: "Roma Norte",
    city: "Ciudad de México",
    state: "Ciudad de México",
    postal_code: "06700",
    country: "MX",
  },
  parcel_length_cm: 30,
  parcel_width_cm: 25,
  parcel_height_cm: 15,
  default_weight_g: 1000,
  live_rates_enabled: true,
  auto_labels_enabled: true,
  platform_enabled: true,
};

/** Base falsa: responde según la función y anota marcas y guardados. */
function fakeDb(ctx: unknown = buyCtx, opts: { canMark?: boolean } = {}) {
  const saved: Record<string, unknown>[] = [];
  let marks = 0;
  const db = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    if (text.includes("carrier_label_context")) return Promise.resolve([{ value: ctx }]);
    if (text.includes("carrier_config")) return Promise.resolve([config]);
    if (text.includes("carrier_label_mark_purchasing")) {
      marks += 1;
      return Promise.resolve([{ value: opts.canMark ?? true }]);
    }
    if (text.includes("carrier_label_save")) {
      const input = values[2] as Record<string, unknown>;
      saved.push(input);
      const status = input.status as string;
      const value = status === "purchased" && !input.tracking_number ? "awaiting_label" : status;
      return Promise.resolve([{ value }]);
    }
    return Promise.reject(new Error(`consulta inesperada: ${text}`));
  }) as unknown as Sql;
  (db as unknown as { json: (v: unknown) => unknown }).json = (v) => v;
  return { db, saved, marks: () => marks };
}

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), child: vi.fn() } as unknown as Logger;

const ready: SkydropxShipment = {
  shipmentId: "shp-1",
  status: "ready",
  trackingNumber: "EST123456789",
  trackingUrl: "https://rastreo.example/EST123456789",
  labelUrl: "https://labels.example/shp-1.pdf",
  carrier: "Estafeta",
  service: "Terrestre",
  total: 9800,
};

type Mock = ReturnType<typeof vi.fn>;
function fakeApi(
  over: Partial<Record<"token" | "quote" | "createShipment" | "getShipment", Mock>> = {},
) {
  const api = {
    token: vi.fn().mockResolvedValue("tok"),
    quote: vi.fn(),
    createShipment: vi.fn().mockResolvedValue(ready),
    getShipment: vi.fn(),
    ...over,
  };
  return { api, factory: () => api as never };
}

describe("purchaseLabel", () => {
  it("compra la guía con la tarifa elegida, desde la bodega al cliente, y la guarda", async () => {
    const { db, saved, marks } = fakeDb();
    const { api, factory } = fakeApi();
    expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe("purchased");
    expect(marks()).toBe(1);
    const [creds, input] = api.createShipment.mock.calls[0]!;
    expect(creds).toEqual({ clientId: "cid-123456", clientSecret: "secret-123456" });
    expect(input.rateId).toBe("r-estafeta");
    expect(input.from.postalCode).toBe("06700");
    expect(input.to).toMatchObject({ postalCode: "72000", name: "Ana Ruiz", phone: "2221234567" });
    expect(input).toMatchObject({ consignmentNote: "53102400", packageType: "4G" });
    expect(saved[0]).toMatchObject({
      status: "purchased",
      provider_shipment_id: "shp-1",
      tracking_number: "EST123456789",
      cost: 9800,
    });
  });

  it("si otra ejecución ya la tomó, no compra", async () => {
    const { db, saved } = fakeDb(buyCtx, { canMark: false });
    const { api, factory } = fakeApi();
    expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe("none");
    expect(api.createShipment).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it("sin respuesta de Skydropx (red o 5xx) queda en revisión y no se reintenta sola", async () => {
    for (const error of [
      new AppError("provider_error"),
      new SkydropxHttpError(502, "/api/v1/shipments", "POST"),
    ]) {
      const { db, saved } = fakeDb();
      const { api, factory } = fakeApi({ createShipment: vi.fn().mockRejectedValue(error) });
      expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe(
        "needs_review",
      );
      expect(api.createShipment).toHaveBeenCalledTimes(1);
      expect(saved).toEqual([{ status: "needs_review", error: "uncertain" }]);
    }
  });

  it("tarifa rechazada (4xx): recotiza y compra el mismo servicio, una sola vez", async () => {
    const { db, saved } = fakeDb();
    const createShipment = vi
      .fn()
      .mockRejectedValueOnce(new SkydropxHttpError(422, "/api/v1/shipments", "POST"))
      .mockResolvedValueOnce(ready);
    const quote = vi.fn().mockResolvedValue({
      quotationId: "q-2",
      rates: [
        {
          rateId: "r-dhl",
          carrier: "DHL",
          service: "Express",
          days: 1,
          total: 15000,
          currency: "MXN",
        },
        {
          rateId: "r-est2",
          carrier: "Estafeta",
          service: "Terrestre",
          days: 4,
          total: 9900,
          currency: "MXN",
        },
      ],
    });
    const { factory } = fakeApi({ createShipment, quote });
    expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe("purchased");
    expect(createShipment.mock.calls.map((c) => c[1].rateId)).toEqual(["r-estafeta", "r-est2"]);
    expect(quote.mock.calls[0]![1].parcel.weightKg).toBe(1.2);
    expect(saved[0]).toMatchObject({ status: "purchased", provider_rate_id: "r-est2" });
  });

  it("si al recotizar ya no está ese servicio, falla sin comprar otro", async () => {
    const { db, saved } = fakeDb();
    const createShipment = vi
      .fn()
      .mockRejectedValue(new SkydropxHttpError(422, "/api/v1/shipments", "POST"));
    const quote = vi.fn().mockResolvedValue({
      quotationId: "q-2",
      rates: [
        {
          rateId: "r-dhl",
          carrier: "DHL",
          service: "Express",
          days: 1,
          total: 15000,
          currency: "MXN",
        },
      ],
    });
    const { factory } = fakeApi({ createShipment, quote });
    expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe("failed");
    expect(createShipment).toHaveBeenCalledTimes(1);
    expect(saved).toEqual([{ status: "failed", error: "rate_unavailable" }]);
  });

  it("llaves rechazadas al pedir el token: falla sin llegar a comprar", async () => {
    const { db, saved } = fakeDb();
    const { api, factory } = fakeApi({
      token: vi.fn().mockRejectedValue(new SkydropxHttpError(401, "/api/v1/oauth/token", "POST")),
    });
    expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe("failed");
    expect(api.createShipment).not.toHaveBeenCalled();
    expect(saved).toEqual([{ status: "failed", error: "credentials" }]);
  });

  it("límite de Skydropx (429): vuelve a la cola y el job reintenta", async () => {
    const { db, saved } = fakeDb();
    const { factory } = fakeApi({
      createShipment: vi
        .fn()
        .mockRejectedValue(new SkydropxHttpError(429, "/api/v1/shipments", "POST")),
    });
    await expect(
      purchaseLabel({ db, key, log, api: factory }, STORE, ORDER),
    ).rejects.toBeInstanceOf(LabelPendingError);
    expect(saved).toEqual([{ status: "queued", error: "rate_limited" }]);
  });

  it("sin teléfono del cliente no se compra (Skydropx lo exige)", async () => {
    const { db, saved } = fakeDb({ ...buyCtx, to: { ...buyCtx.to, phone: null } });
    const { api, factory } = fakeApi();
    expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe("failed");
    expect(api.createShipment).not.toHaveBeenCalled();
    expect(saved).toEqual([{ status: "failed", error: "recipient_phone" }]);
  });

  it("creada pero sin etiqueta: se guarda y el job vuelve después solo a consultarla", async () => {
    const { db, saved } = fakeDb();
    const { factory } = fakeApi({
      createShipment: vi.fn().mockResolvedValue({
        ...ready,
        status: "pending",
        trackingNumber: null,
        labelUrl: null,
      }),
    });
    await expect(
      purchaseLabel({ db, key, log, api: factory }, STORE, ORDER),
    ).rejects.toBeInstanceOf(LabelPendingError);
    expect(saved[0]).toMatchObject({ status: "awaiting_label", provider_shipment_id: "shp-1" });

    const next = fakeDb({ action: "fetch", environment: "sandbox", provider_shipment_id: "shp-1" });
    const later = fakeApi({ getShipment: vi.fn().mockResolvedValue(ready) });
    expect(await purchaseLabel({ db: next.db, key, log, api: later.factory }, STORE, ORDER)).toBe(
      "purchased",
    );
    expect(later.api.createShipment).not.toHaveBeenCalled();
    expect(later.api.getShipment).toHaveBeenCalledWith(expect.anything(), "shp-1");
    expect(next.marks()).toBe(0);
  });

  it("si la base dice que no toca, no llama a Skydropx", async () => {
    const { db } = fakeDb({ action: "none", reason: "already_shipped" });
    const { api, factory } = fakeApi();
    expect(await purchaseLabel({ db, key, log, api: factory }, STORE, ORDER)).toBe("none");
    expect(api.token).not.toHaveBeenCalled();
  });
});
