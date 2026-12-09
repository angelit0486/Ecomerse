import { describe, expect, it } from "vitest";

import {
  CHANNEL_HEADERS,
  isProfitExportView,
  ORDER_HEADERS,
  profitCsv,
  profitCsvErrorMessage,
  profitCsvFilename,
  profitCsvHref,
  profitExportSchema,
} from "./export";

const orderRow = {
  number: "#1001",
  paid_at: "2026-03-10 12:00",
  channel: "storefront",
  revenue: 21600,
  cost: 10000,
  other_refunds: 0,
  payment_fee: 1178,
  payment_fee_is_actual: true,
  shipping_charged_net: 8621,
  shipping_cost: 12000,
  profit: 11600,
  net_profit: 7043,
  complete: true,
};

const lines = (csv: string) => csv.replace(/^﻿/, "").split("\r\n");

describe("profitCsv · pedidos (MM-013)", () => {
  it("encabezados en español y montos en pesos con dos decimales", () => {
    const data = profitExportSchema.parse({
      view: "pedidos",
      from: "2026-03-01",
      to: "2026-03-30",
      rows: [orderRow],
    });
    const [head, row] = lines(profitCsv(data));
    expect(head).toBe(ORDER_HEADERS.join(","));
    expect(row).toBe(
      "#1001,2026-03-10 12:00,Tienda en línea,216.00,100.00,0.00,11.78,sí,86.21,120.00,116.00,70.43,sí",
    );
  });

  it("costos incompletos: utilidad vacía, nunca un cero engañoso; negativos como número", () => {
    const data = profitExportSchema.parse({
      view: "pedidos",
      from: "2026-03-01",
      to: "2026-03-30",
      rows: [
        { ...orderRow, shipping_cost: null, net_profit: null, complete: false },
        { ...orderRow, number: "#1002", profit: -250, net_profit: -1234 },
      ],
    });
    const [, a, b] = lines(profitCsv(data));
    expect(a!.split(",").slice(9)).toEqual(["", "116.00", "", "no"]);
    expect(b!.split(",").slice(10, 12)).toEqual(["-2.50", "-12.34"]);
  });

  it("protege contra fórmulas en el número de pedido y el canal", () => {
    const data = profitExportSchema.parse({
      view: "pedidos",
      from: "2026-03-01",
      to: "2026-03-30",
      rows: [{ ...orderRow, number: "=HYPERLINK(1)", channel: "@pos" }],
    });
    const [, row] = lines(profitCsv(data));
    expect(row!.startsWith("'=HYPERLINK(1),2026-03-10 12:00,'@pos,")).toBe(true);
  });

  it("no lleva datos del cliente: un campo extra de la respuesta se ignora", () => {
    const data = profitExportSchema.parse({
      view: "pedidos",
      from: "2026-03-01",
      to: "2026-03-30",
      rows: [{ ...orderRow, customer_email: "comprador@example.test" }],
    });
    expect(profitCsv(data)).not.toContain("example.test");
  });
});

describe("profitCsv · canales (MM-013)", () => {
  it("un renglón por canal y el total al final", () => {
    const row = {
      channel: "storefront",
      orders: 3,
      revenue: 30000,
      profit: 12000,
      payment_fees: 1500,
      shipping_cost: 2000,
      shipping_charged_net: 1000,
      net_profit: 9500,
      net_orders: 2,
      orders_excluded: 1,
      units_without_cost: 0,
    };
    const data = profitExportSchema.parse({
      view: "canales",
      from: "2026-03-01",
      to: "2026-03-30",
      rows: [row, { ...row, channel: "mostrador" }, { ...row, channel: "total" }],
    });
    const [head, a, b, total] = lines(profitCsv(data));
    expect(head).toBe(CHANNEL_HEADERS.join(","));
    expect(a).toBe("Tienda en línea,3,300.00,120.00,15.00,20.00,10.00,95.00,2,1");
    expect(b!.startsWith("mostrador,")).toBe(true);
    expect(total!.startsWith("Total,")).toBe(true);
  });
});

describe("utilidades de la descarga", () => {
  it("vistas válidas", () => {
    expect(isProfitExportView("pedidos")).toBe(true);
    expect(isProfitExportView("canales")).toBe(true);
    expect(isProfitExportView("clientes")).toBe(false);
  });

  it("enlace con el rango de la pantalla", () => {
    expect(profitCsvHref("/admin/mi-tienda", "canales", "2026-03-01", "2026-03-30")).toBe(
      "/admin/mi-tienda/rentabilidad/exportar?desde=2026-03-01&hasta=2026-03-30&vista=canales",
    );
  });

  it("nombre de archivo seguro", () => {
    expect(
      profitCsvFilename('mi-tienda"\r\n', {
        view: "pedidos",
        from: "2026-03-01",
        to: "2026-03-30",
      }),
    ).toBe("mi-tienda-utilidad-por-pedido-2026-03-01-a-2026-03-30.csv");
  });

  it("mensajes de error de la descarga", () => {
    expect(profitCsvErrorMessage("muchas")).toContain("20,000");
    expect(profitCsvErrorMessage("rango")).toContain("366");
    expect(profitCsvErrorMessage("error")).toContain("Intenta de nuevo");
    expect(profitCsvErrorMessage(undefined)).toBeNull();
    expect(profitCsvErrorMessage("<script>")).toBeNull();
  });
});
