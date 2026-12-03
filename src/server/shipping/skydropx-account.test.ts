import { randomBytes } from "node:crypto";

import { describe, expect, it } from "vitest";

import type { Sql } from "@/server/db/role-clients";
import { AppError } from "@/server/errors";
import { open, seal } from "@/server/security/secret-box";

import { SkydropxHttpError } from "./skydropx";
import {
  carrierCredentialContext,
  connectSkydropx,
  credentialsHint,
  loadCarrierConfig,
  originAddress,
  parseCredentials,
  skydropxBase,
} from "./skydropx-account";

const STORE = "01a23d9d-fd01-78fb-841c-bdc8b442bd1a";
const key = randomBytes(32);

/** Base falsa: guarda cada consulta (texto + valores) y responde lo indicado. */
function fakeDb(rows: unknown[] = []) {
  const calls: { text: string; values: unknown[] }[] = [];
  const db = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join("?"), values });
    return Promise.resolve(rows);
  }) as unknown as Sql;
  return { db, calls };
}

describe("parseCredentials", () => {
  it("quita espacios y acepta llaves con formato normal", () => {
    expect(parseCredentials("  abcdEFGH1234 ", "s3cr3t-value_XYZ\n")).toEqual({
      clientId: "abcdEFGH1234",
      clientSecret: "s3cr3t-value_XYZ",
    });
  });

  it("rechaza llaves vacías, cortas o con espacios, campo por campo", () => {
    try {
      parseCredentials("", "con espacios dentro");
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).code).toBe("validation_failed");
      expect(Object.keys((error as AppError).fields ?? {})).toEqual(["client_id", "client_secret"]);
    }
  });
});

describe("credentialsHint y contexto", () => {
  it("la pista son los últimos 4 caracteres seguros del Client ID", () => {
    expect(credentialsHint("abcdEFGH1234")).toBe("1234");
    expect(credentialsHint("xy")).toBe("xy");
  });

  it("el contexto liga la llave a la tienda y al campo", () => {
    expect(carrierCredentialContext(STORE, "client_id")).toBe(`skydropx:${STORE}:client_id`);
    expect(carrierCredentialContext(STORE, "client_secret")).not.toBe(
      carrierCredentialContext(STORE, "client_id"),
    );
  });

  it("cada ambiente tiene su host", () => {
    expect(skydropxBase("production")).toBe("https://pro.skydropx.com");
    expect(skydropxBase("sandbox")).not.toBe(skydropxBase("production"));
  });
});

describe("connectSkydropx", () => {
  const credentials = { clientId: "abcdEFGH1234", clientSecret: "super-secret-1" };

  it("verifica con Skydropx y guarda las llaves cifradas, nunca en claro", async () => {
    const { db, calls } = fakeDb();
    const seen: string[] = [];
    await connectSkydropx(
      {
        db,
        key,
        api: (env) => ({
          token: async (c) => {
            seen.push(`${env}:${c.clientId}`);
            return "tok";
          },
        }),
      },
      { storeId: STORE, environment: "sandbox", credentials },
    );
    expect(seen).toEqual(["sandbox:abcdEFGH1234"]);
    expect(calls).toHaveLength(1);
    const [storeId, env, idEnc, secretEnc, hint] = calls[0]!.values as string[];
    expect(calls[0]!.text).toContain("system.carrier_connect");
    expect([storeId, env, hint]).toEqual([STORE, "sandbox", "1234"]);
    expect(JSON.stringify(calls[0]!.values)).not.toContain("super-secret-1");
    expect(open(key, idEnc!, carrierCredentialContext(STORE, "client_id"))).toBe("abcdEFGH1234");
    expect(open(key, secretEnc!, carrierCredentialContext(STORE, "client_secret"))).toBe(
      "super-secret-1",
    );
    // Una llave copiada a otro campo no se abre.
    expect(() => open(key, idEnc!, carrierCredentialContext(STORE, "client_secret"))).toThrow();
  });

  it("si Skydropx rechaza las llaves, explica qué revisar y no guarda nada", async () => {
    const { db, calls } = fakeDb();
    const rejecting = () => ({
      token: async () => {
        throw new SkydropxHttpError(401, "/api/v1/oauth/token", "POST");
      },
    });
    await expect(
      connectSkydropx(
        { db, key, api: rejecting },
        { storeId: STORE, environment: "production", credentials },
      ),
    ).rejects.toMatchObject({ code: "validation_failed", message: /producción/ });
    await expect(
      connectSkydropx(
        { db, key, api: rejecting },
        { storeId: STORE, environment: "sandbox", credentials },
      ),
    ).rejects.toMatchObject({ code: "validation_failed", message: /sandbox/ });
    expect(calls).toHaveLength(0);
  });

  it("si Skydropx no responde, es error del proveedor (no de las llaves)", async () => {
    const { db, calls } = fakeDb();
    await expect(
      connectSkydropx(
        {
          db,
          key,
          api: () => ({
            token: async () => {
              throw new SkydropxHttpError(503, "/api/v1/oauth/token", "POST");
            },
          }),
        },
        { storeId: STORE, environment: "production", credentials },
      ),
    ).rejects.toMatchObject({ code: "provider_error" });
    expect(calls).toHaveLength(0);
  });
});

describe("loadCarrierConfig", () => {
  const origin = {
    name: "Bodega",
    phone: "5512345678",
    street: "Calle 1",
    neighborhood: "Roma Norte",
    city: "Ciudad de México",
    state: "CDMX",
    postal_code: "06700",
    country: "MX" as const,
  };
  const row = (k: Buffer) => ({
    store_id: STORE,
    environment: "production",
    client_id_enc: seal(k, "cid-123456", carrierCredentialContext(STORE, "client_id")),
    client_secret_enc: seal(k, "secret-123456", carrierCredentialContext(STORE, "client_secret")),
    origin,
    parcel_length_cm: 30,
    parcel_width_cm: 25,
    parcel_height_cm: 15,
    default_weight_g: 1000,
    live_rates_enabled: true,
    auto_labels_enabled: false,
    platform_enabled: true,
  });

  it("descifra en memoria y traduce la configuración", async () => {
    const { db } = fakeDb([row(key)]);
    const cfg = await loadCarrierConfig({ db, key }, STORE);
    expect(cfg?.credentials).toEqual({ clientId: "cid-123456", clientSecret: "secret-123456" });
    expect(cfg?.parcel).toEqual({ lengthCm: 30, widthCm: 25, heightCm: 15, defaultWeightG: 1000 });
    expect(cfg?.liveRates).toBe(true);
    expect(originAddress(cfg!.origin!)).toEqual({
      countryCode: "MX",
      postalCode: "06700",
      state: "CDMX",
      city: "Ciudad de México",
      neighborhood: "Roma Norte",
    });
  });

  it("durante una rotación abre con la clave anterior", async () => {
    const previous = randomBytes(32);
    const { db } = fakeDb([row(previous)]);
    const cfg = await loadCarrierConfig({ db, key, previousKey: previous }, STORE);
    expect(cfg?.credentials.clientId).toBe("cid-123456");
  });

  it("sin cuenta conectada devuelve null", async () => {
    const { db } = fakeDb([]);
    expect(await loadCarrierConfig({ db, key }, STORE)).toBeNull();
  });
});
