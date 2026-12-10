import { describe, expect, it } from "vitest";

import {
  apiLevel,
  type ApiStatus,
  integrationLevels,
  integrationsStatusSchema,
  LEVEL_SYMBOL,
  LEVEL_WORD,
  type PaymentAccountStatus,
  paymentAccountLevel,
  paymentAccountName,
  STALE_EVENT_SECONDS,
} from "./status";

const base = "/admin/tienda";
const when = (iso: string) => `[${iso}]`;

function account(over: Partial<PaymentAccountStatus> = {}): PaymentAccountStatus {
  return {
    id: "a1",
    provider: "mercadopago",
    mode: "live",
    status: "active",
    display_name: "Mercado Pago",
    last_event_at: null,
    events_unprocessed: 0,
    events_failed: 0,
    oldest_unprocessed_seconds: null,
    ...over,
  };
}

function api(over: Partial<ApiStatus> = {}): ApiStatus {
  return {
    keys_active: 1,
    keys_revoked: 0,
    keys_never_used: 0,
    last_key_used_at: "2026-12-10T10:00:00Z",
    endpoints_active: 1,
    endpoints_inactive: 0,
    deliveries_7d: { delivered: 3, pending: 0, failed: 0, dead: 0 },
    deliveries_overdue: 0,
    last_delivered_at: "2026-12-10T11:00:00Z",
    ...over,
  };
}

describe("cuenta de pagos", () => {
  it("apagada, con error y pendiente", () => {
    expect(paymentAccountLevel(account({ status: "disabled" }), base, when)).toMatchObject({
      level: "apagada",
      title: "Mercado Pago: Apagada",
      href: "/admin/tienda/ajustes/pagos",
    });
    expect(paymentAccountLevel(account({ status: "error" }), base, when)).toMatchObject({
      level: "error",
      title: "Mercado Pago: Con error",
    });
    expect(paymentAccountLevel(account({ status: "pending" }), base, when)).toMatchObject({
      level: "atencion",
      title: "Mercado Pago: Pendiente de conectar",
    });
  });

  it("activa con avisos con error: Atención con el número", () => {
    expect(paymentAccountLevel(account({ events_failed: 3 }), base, when)).toMatchObject({
      level: "atencion",
      title: "Mercado Pago: Atención",
      detail: "3 avisos con error.",
    });
    expect(paymentAccountLevel(account({ events_failed: 1 }), base, when).detail).toBe(
      "1 aviso con error.",
    );
  });

  it("aviso sin procesar de más de 1 hora: Atención; justo 1 hora, no", () => {
    expect(
      paymentAccountLevel(
        account({ events_unprocessed: 1, oldest_unprocessed_seconds: STALE_EVENT_SECONDS + 1 }),
        base,
        when,
      ),
    ).toMatchObject({
      level: "atencion",
      detail: "Hay avisos sin procesar desde hace más de 1 hora.",
    });
    expect(
      paymentAccountLevel(
        account({ events_unprocessed: 1, oldest_unprocessed_seconds: STALE_EVENT_SECONDS }),
        base,
        when,
      ).level,
    ).toBe("ok");
  });

  it("activa sana: Funcionando con el último aviso, o «Aún sin avisos»", () => {
    expect(
      paymentAccountLevel(account({ last_event_at: "2026-12-10T09:00:00Z" }), base, when),
    ).toEqual({
      level: "ok",
      title: "Mercado Pago: Funcionando",
      detail: "Último aviso recibido: [2026-12-10T09:00:00Z].",
      href: "/admin/tienda/ajustes/pagos",
    });
    expect(paymentAccountLevel(account(), base, when).detail).toBe("Aún sin avisos.");
  });

  it("sin nombre propio usa el del proveedor", () => {
    expect(paymentAccountName({ display_name: "  ", provider: "stripe" })).toBe("Stripe");
    expect(paymentAccountName({ display_name: "", provider: "otro" })).toBe("otro");
  });
});

describe("API pública", () => {
  it("sin llaves activas: Sin llaves (apagada)", () => {
    expect(apiLevel(api({ keys_active: 0, keys_revoked: 2 }), base, when)).toMatchObject({
      level: "apagada",
      title: "API pública: Sin llaves",
      href: "/admin/tienda/ajustes/integraciones",
    });
  });

  it("entregas muertas o vencidas: Atención con el total", () => {
    expect(
      apiLevel(
        api({
          deliveries_7d: { delivered: 1, pending: 1, failed: 0, dead: 2 },
          deliveries_overdue: 1,
        }),
        base,
        when,
      ),
    ).toMatchObject({ level: "atencion", detail: "3 entregas detenidas o fallidas." });
    expect(apiLevel(api({ deliveries_overdue: 1 }), base, when).detail).toBe(
      "1 entrega detenida o fallida.",
    );
  });

  it("sana: Funcionando con las fechas, o «—»", () => {
    expect(apiLevel(api(), base, when)).toMatchObject({
      level: "ok",
      title: "API pública: Funcionando",
      detail: "Última llave usada: [2026-12-10T10:00:00Z]. Última entrega: [2026-12-10T11:00:00Z].",
    });
    expect(
      apiLevel(api({ last_key_used_at: null, last_delivered_at: null }), base, when).detail,
    ).toBe("Última llave usada: —. Última entrega: —.");
  });
});

describe("esquema y lista", () => {
  it("secciones nulas u omitidas", () => {
    expect(integrationsStatusSchema.parse({ payments: null, api: null })).toEqual({
      payments: null,
      api: null,
    });
    expect(integrationsStatusSchema.parse({})).toEqual({});
  });

  it("cuentas y API en orden; vacío sin nada que mostrar", () => {
    const s = integrationsStatusSchema.parse({
      payments: { accounts: [account(), account({ id: "a2", status: "disabled" })] },
      api: api(),
    });
    expect(integrationLevels(s, base, when).map((l) => l.level)).toEqual(["ok", "apagada", "ok"]);
    expect(integrationLevels({ payments: { accounts: [] }, api: null }, base, when)).toEqual([]);
  });

  it("cada nivel tiene palabra y símbolo distintos", () => {
    expect(new Set(Object.values(LEVEL_SYMBOL)).size).toBe(4);
    expect(new Set(Object.values(LEVEL_WORD)).size).toBe(4);
  });
});

describe("MM-018 A.2: cuentas manual y de prueba", () => {
  it("manual activa: Pago manual: Activo, sin «Aún sin avisos»", () => {
    expect(
      paymentAccountLevel(
        account({ provider: "manual", display_name: "Transferencia" }),
        base,
        when,
      ),
    ).toEqual({
      level: "ok",
      title: "Pago manual: Activo",
      detail: "Cobros que confirmas tú; no recibe avisos.",
      href: "/admin/tienda/ajustes/pagos",
    });
  });

  it("de prueba activa: apagada, nunca «Funcionando»", () => {
    expect(paymentAccountLevel(account({ provider: "fake" }), base, when)).toEqual({
      level: "apagada",
      title: "Pasarela de prueba",
      detail: "Solo para pruebas; no cobra.",
      href: "/admin/tienda/ajustes/pagos",
    });
  });

  it("manual en error o apagada sigue la regla general", () => {
    expect(
      paymentAccountLevel(
        account({ provider: "manual", display_name: "Transferencia", status: "error" }),
        base,
        when,
      ),
    ).toMatchObject({ level: "error", title: "Transferencia: Con error" });
    expect(
      paymentAccountLevel(
        account({ provider: "manual", display_name: "Transferencia", status: "disabled" }),
        base,
        when,
      ),
    ).toMatchObject({ level: "apagada", title: "Transferencia: Apagada" });
  });
});
