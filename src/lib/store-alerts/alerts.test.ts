import { describe, expect, it } from "vitest";

import { buildStoreAlerts, storeAlertsSchema } from "./alerts";

const base = "/admin/mi-tienda";

describe("buildStoreAlerts", () => {
  it("sin pendientes no hay alertas", () => {
    expect(
      buildStoreAlerts(
        { out_of_stock: 0, low_stock: 0, without_photo: 0, without_category: 0 },
        base,
      ),
    ).toEqual([]);
  });

  it("ordena por urgencia y enlaza a la lista filtrada de productos publicados", () => {
    const alerts = buildStoreAlerts(
      { out_of_stock: 3, low_stock: 1, without_photo: 1200, without_category: 7 },
      base,
    );
    expect(alerts.map((a) => [a.key, a.level, a.count])).toEqual([
      ["agotados", "alta", 3],
      ["sin_foto", "media", 1200],
      ["pocas_existencias", "media", 1],
      ["sin_categoria", "baja", 7],
    ]);
    expect(alerts[0]!.href).toBe("/admin/mi-tienda/productos?estado=active&pendiente=agotados");
    expect(alerts[1]!.description).toMatch(/^1,200 productos publicados se ven/);
    expect(alerts[2]!.description).toBe(
      "1 producto publicado en su mínimo de existencias o por debajo.",
    );
    for (const a of alerts) {
      expect(a.title).not.toBe("");
      expect(a.action).not.toBe("");
    }
  });

  it("sin permiso de inventario (null) no inventa alertas de existencias", () => {
    const alerts = buildStoreAlerts(
      { out_of_stock: null, low_stock: null, without_photo: 2, without_category: 0 },
      base,
    );
    expect(alerts.map((a) => a.key)).toEqual(["sin_foto"]);
  });

  it("el esquema rechaza conteos negativos o faltantes", () => {
    expect(
      storeAlertsSchema.safeParse({
        out_of_stock: -1,
        low_stock: 0,
        without_photo: 0,
        without_category: 0,
      }).success,
    ).toBe(false);
    expect(storeAlertsSchema.safeParse({ out_of_stock: 0 }).success).toBe(false);
  });

  it("una respuesta sin la clave de rentabilidad sigue validando (MM-014)", () => {
    const parsed = storeAlertsSchema.parse({
      out_of_stock: 0,
      low_stock: 0,
      without_photo: 0,
      without_category: 0,
    });
    expect(parsed.profit).toBeNull();
  });
});

describe("alertas de rentabilidad (MM-014 B2)", () => {
  const zeros = { out_of_stock: 0, low_stock: 0, without_photo: 0, without_category: 0 };
  const profit = {
    from: "2026-11-10",
    to: "2026-12-09",
    net_profit: 650000,
    orders: 12,
    previous_net_profit: 1000000,
    previous_orders: 9,
    negative: false,
    drop: null,
  };

  it("sin rentabilidad (null) o sin alertas no agrega nada", () => {
    expect(buildStoreAlerts({ ...zeros, profit: null }, base)).toEqual([]);
    expect(buildStoreAlerts({ ...zeros, profit }, base)).toEqual([]);
  });

  it("la caída dice el porcentaje, los montos y enlaza a Rentabilidad de 30 días", () => {
    const [alert, ...rest] = buildStoreAlerts(
      { ...zeros, profit: { ...profit, drop: { pct: 35, worst_channel: null } } },
      base,
    );
    expect(rest).toEqual([]);
    expect(alert).toMatchObject({
      key: "utilidad_baja",
      level: "media",
      count: null,
      href: "/admin/mi-tienda/rentabilidad?rango=30",
      linkLabel: "Ver rentabilidad de los últimos 30 días",
    });
    expect(alert!.description).toBe(
      "Tu utilidad neta bajó 35 % frente al mes anterior ($6,500.00 contra $10,000.00).",
    );
  });

  it("con canal, nombra el de peor caída en español (o tal cual si es nuevo)", () => {
    const known = buildStoreAlerts(
      { ...zeros, profit: { ...profit, drop: { pct: 35, worst_channel: "storefront" } } },
      base,
    );
    expect(known[0]!.description).toMatch(/La mayor caída está en «Tienda en línea»\.$/);
    const unknown = buildStoreAlerts(
      { ...zeros, profit: { ...profit, drop: { pct: 35, worst_channel: "mostrador" } } },
      base,
    );
    expect(unknown[0]!.description).toMatch(/La mayor caída está en el canal «mostrador»\.$/);
  });

  it("la neta negativa es urgente y va antes que los pendientes de catálogo", () => {
    const alerts = buildStoreAlerts(
      {
        ...zeros,
        without_photo: 2,
        profit: {
          ...profit,
          net_profit: -12345,
          negative: true,
          drop: { pct: 101, worst_channel: null },
        },
      },
      base,
    );
    expect(alerts.map((a) => [a.key, a.level])).toEqual([
      ["utilidad_negativa", "alta"],
      ["sin_foto", "media"],
      ["utilidad_baja", "media"],
    ]);
    expect(alerts[0]!.description).toMatch(/utilidad neta es de -\$123\.45/);
    // MM-016 A.2: la base exige 3 pedidos completos; el texto siempre habla en plural.
    expect(alerts[0]!.description).toContain(
      "estás perdiendo dinero en los 12 pedidos con todos sus costos",
    );
  });

  it("usa la moneda de la tienda", () => {
    const [alert] = buildStoreAlerts(
      { ...zeros, profit: { ...profit, drop: { pct: 35, worst_channel: null } } },
      base,
      "USD",
    );
    expect(alert!.description).toMatch(/USD\s6,500\.00/);
  });
});
