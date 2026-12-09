import { describe, expect, it } from "vitest";

import { channelLabel, excludedOrdersNote, netBasisLabel, profitByChannelSchema } from "./channel";

describe("profitByChannelSchema", () => {
  it("valida una respuesta completa", () => {
    const r = profitByChannelSchema.parse({
      from: "2026-12-01",
      to: "2026-12-13",
      timezone: "America/Mexico_City",
      channels: [
        {
          channel: "storefront",
          orders: 3,
          revenue: 30000,
          profit: 9000,
          payment_fees: 1480,
          shipping_cost: 8500,
          shipping_charged_net: 9900,
          net_profit: 8920,
          net_orders: 2,
          orders_excluded: 1,
          units_without_cost: 0,
        },
      ],
      total: { channel: "total", orders: 3, net_profit: 8920, orders_excluded: 1 },
    });
    expect(r.channels[0]!.net_profit).toBe(8920);
    expect(r.total.revenue).toBe(0);
  });

  it("una respuesta vacía o vieja valida con ceros", () => {
    const r = profitByChannelSchema.parse({ from: "2026-12-01", to: "2026-12-13" });
    expect(r.channels).toEqual([]);
    expect(r.total).toMatchObject({
      channel: "total",
      orders: 0,
      net_profit: 0,
      orders_excluded: 0,
    });
  });

  it("rechaza montos con decimales (dinero en centavos enteros)", () => {
    expect(() =>
      profitByChannelSchema.parse({
        from: "a",
        to: "b",
        channels: [{ channel: "admin", net_profit: 1.5 }],
      }),
    ).toThrow();
  });
});

describe("etiquetas", () => {
  it("traduce los canales conocidos y deja los demás tal cual", () => {
    expect(channelLabel("storefront")).toBe("Tienda en línea");
    expect(channelLabel("admin")).toBe("Capturado en el panel");
    expect(channelLabel("api")).toBe("Integración");
    expect(channelLabel("mostrador")).toBe("mostrador");
  });

  it("avisa los pedidos que quedan fuera, en singular y plural", () => {
    const base = profitByChannelSchema.parse({ from: "a", to: "b" }).total;
    expect(excludedOrdersNote(base)).toBeNull();
    expect(excludedOrdersNote({ ...base, orders_excluded: 1 })).toBe(
      "Solo suma pedidos con todos sus costos capturados: 1 pedido queda fuera.",
    );
    expect(excludedOrdersNote({ ...base, orders_excluded: 4 })).toBe(
      "Solo suma pedidos con todos sus costos capturados: 4 pedidos quedan fuera.",
    );
  });

  it("reutiliza netBasisLabel del reporte", () => {
    expect(netBasisLabel(2)).toBe("De los 2 pedidos incluidos en la utilidad neta.");
  });
});
