import { randomBytes } from "node:crypto";

import { describe, expect, it, vi } from "vitest";

import type { Sql } from "@/server/db/role-clients";
import type { Logger } from "@/server/observability/logger";
import { seal } from "@/server/security/secret-box";

import { refreshLiveQuotes } from "./live-quotes";
import { SkydropxHttpError } from "./skydropx";
import { carrierCredentialContext } from "./skydropx-account";

const STORE = "01a23d9d-fd01-78fb-841c-bdc8b442bd1a";
const CART = "01a23d9d-fd26-7183-a76c-09fc830c3913";
const key = randomBytes(32);

const request = {
  needed: true,
  postal_code: "72000",
  weight_g: 1200,
  parcel_weight_g: 1200,
  to: { postal_code: "72000", state: "Puebla", city: "Puebla", neighborhood: "Centro" },
};

const config = {
  store_id: STORE,
  environment: "production",
  client_id_enc: seal(key, "cid-123456", carrierCredentialContext(STORE, "client_id")),
  client_secret_enc: seal(key, "secret-123456", carrierCredentialContext(STORE, "client_secret")),
  origin: {
    name: "Bodega",
    phone: "5512345678",
    street: "Calle 1",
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
  auto_labels_enabled: false,
  platform_enabled: true,
};

/** Base falsa que responde según la función llamada y anota lo que se guardó. */
function fakeDb(req: unknown = request, cfg: unknown = config) {
  const saved: unknown[][] = [];
  const db = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    if (text.includes("carrier_quote_request")) return Promise.resolve([{ value: req }]);
    if (text.includes("carrier_config")) return Promise.resolve(cfg ? [cfg] : []);
    if (text.includes("carrier_save_quotes")) {
      saved.push(values);
      const rates = values[6] as unknown[];
      return Promise.resolve([{ value: rates.length }]);
    }
    return Promise.reject(new Error(`consulta inesperada: ${text}`));
  }) as unknown as Sql;
  (db as unknown as { json: (v: unknown) => unknown }).json = (v) => v;
  return { db, saved };
}

const log = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), child: vi.fn() } as unknown as Logger;

const rate = {
  rateId: "r-estafeta",
  carrier: "Estafeta",
  service: "Terrestre",
  days: 4,
  total: 12500,
  currency: "MXN",
};

describe("refreshLiveQuotes", () => {
  it("si la base dice que no hace falta, no llama a Skydropx", async () => {
    const { db, saved } = fakeDb({ needed: false, reason: "fresh" });
    const quote = vi.fn();
    expect(await refreshLiveQuotes({ db, key, log, api: () => ({ quote }) }, STORE, CART)).toBe(
      "not_needed",
    );
    expect(quote).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it("cotiza desde la bodega al CP del comprador y guarda las tarifas en centavos", async () => {
    const { db, saved } = fakeDb();
    const quote = vi.fn().mockResolvedValue({ quotationId: "q-1", rates: [rate] });
    const outcome = await refreshLiveQuotes({ db, key, log, api: () => ({ quote }) }, STORE, CART);
    expect(outcome).toBe("quoted");
    const [creds, input] = quote.mock.calls[0]!;
    expect(creds).toEqual({ clientId: "cid-123456", clientSecret: "secret-123456" });
    expect(input.from.postalCode).toBe("06700");
    expect(input.to).toEqual({
      countryCode: "MX",
      postalCode: "72000",
      state: "Puebla",
      city: "Puebla",
      neighborhood: "Centro",
    });
    expect(input.parcel).toEqual({ lengthCm: 30, widthCm: 25, heightCm: 15, weightKg: 1.2 });
    expect(saved[0]!.slice(2, 6)).toEqual(["72000", 1200, "ok", "q-1"]);
    expect(saved[0]![6]).toEqual([
      {
        provider_rate_id: "r-estafeta",
        carrier: "Estafeta",
        service: "Terrestre",
        days: 4,
        price: 12500,
        currency: "MXN",
      },
    ]);
  });

  it("sin tarifas utilizables guarda una respuesta vacía (no reintenta en cada clic)", async () => {
    const { db, saved } = fakeDb();
    const quote = vi.fn().mockResolvedValue({ quotationId: "q-2", rates: [] });
    expect(await refreshLiveQuotes({ db, key, log, api: () => ({ quote }) }, STORE, CART)).toBe(
      "empty",
    );
    expect(saved).toHaveLength(1);
  });

  it("si Skydropx falla, registra el fallo y el checkout sigue con tarifas fijas", async () => {
    const { db, saved } = fakeDb();
    const quote = vi
      .fn()
      .mockRejectedValue(new SkydropxHttpError(500, "/api/v1/quotations", "POST"));
    expect(await refreshLiveQuotes({ db, key, log, api: () => ({ quote }) }, STORE, CART)).toBe(
      "failed",
    );
    expect(saved[0]!.slice(4, 7)).toEqual(["failed", null, []]);
  });

  it("si Skydropx tarda más del plazo, no hace esperar al comprador", async () => {
    const { db, saved } = fakeDb();
    const quote = vi.fn(() => new Promise<never>(() => {}));
    const started = Date.now();
    expect(
      await refreshLiveQuotes(
        { db, key, log, api: () => ({ quote }), deadlineMs: 30 },
        STORE,
        CART,
      ),
    ).toBe("failed");
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(saved[0]![4]).toBe("failed");
  });

  it("sin cuenta conectada (configuración vacía) no cotiza", async () => {
    const { db, saved } = fakeDb(request, null);
    const quote = vi.fn();
    expect(await refreshLiveQuotes({ db, key, log, api: () => ({ quote }) }, STORE, CART)).toBe(
      "not_needed",
    );
    expect(quote).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it("si los productos no tienen peso, usa el peso típico de la tienda", async () => {
    const { db } = fakeDb({ ...request, weight_g: 0, parcel_weight_g: 1000 });
    const quote = vi.fn().mockResolvedValue({ quotationId: "q-3", rates: [rate] });
    await refreshLiveQuotes({ db, key, log, api: () => ({ quote }) }, STORE, CART);
    expect(quote.mock.calls[0]![1].parcel.weightKg).toBe(1);
  });
});
