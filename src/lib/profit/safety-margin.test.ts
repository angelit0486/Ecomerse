import { describe, expect, it } from "vitest";

import { parsePercentToBps } from "./report";
import {
  SAFETY_ACTION_LABELS,
  SAFETY_MARGIN_MAX_BPS,
  SAFETY_REASON_LABELS,
  safetyMarginReportSchema,
  signedBpsLabel,
  withoutCostNote,
} from "./safety-margin";

const item = {
  id: "p1",
  product_id: "prod",
  variant_id: "var",
  product_title: "Taza",
  product_status: "draft",
  sku: null,
  reason: "cost_up",
  action: "paused",
  unit_cost: "8600",
  price: 10000,
  price_net: 10000,
  margin_bps: 1400,
  min_margin_bps: 2000,
  paused_at: "2026-12-09T00:00:00Z",
};

describe("reporte del margen de seguridad", () => {
  it("valida la respuesta de la base y convierte centavos a enteros", () => {
    const r = safetyMarginReportSchema.parse({
      configured: true,
      min_margin_bps: 2000,
      auto_pause: true,
      items: [item],
      variants_without_cost: 2,
    });
    expect(r.items[0]!.unit_cost).toBe(8600);
  });

  it("sin configurar: margen nulo y lista vacía", () => {
    const r = safetyMarginReportSchema.parse({
      configured: false,
      min_margin_bps: null,
      auto_pause: false,
      items: [],
      variants_without_cost: 0,
    });
    expect(r.configured).toBe(false);
  });

  it("rechaza motivos o acciones desconocidos", () => {
    const bad = { ...item, reason: "out_of_stock" };
    expect(() =>
      safetyMarginReportSchema.parse({
        configured: true,
        min_margin_bps: 2000,
        auto_pause: false,
        items: [bad],
        variants_without_cost: 0,
      }),
    ).toThrow();
  });

  it("rechaza centavos con decimales (regla 14)", () => {
    expect(() =>
      safetyMarginReportSchema.parse({
        configured: true,
        min_margin_bps: 2000,
        auto_pause: false,
        items: [{ ...item, unit_cost: 85.5 }],
        variants_without_cost: 0,
      }),
    ).toThrow();
  });
});

describe("etiquetas", () => {
  it("cada motivo y acción tiene texto en español", () => {
    expect(SAFETY_REASON_LABELS).toEqual({
      cost_up: "Subió el costo",
      below_min_margin: "Margen bajo el mínimo",
    });
    expect(SAFETY_ACTION_LABELS).toEqual({ paused: "Pausado", warned: "Solo aviso" });
  });

  it("margen negativo lleva signo menos", () => {
    expect(signedBpsLabel(-2000)).toMatch(/^−/);
    expect(signedBpsLabel(1500)).not.toMatch(/^−/);
  });

  it("aviso de variantes sin costo, en singular y plural", () => {
    expect(withoutCostNote(0)).toBeNull();
    expect(withoutCostNote(1)).toMatch(/^1 variante a la venta no tiene costo/);
    expect(withoutCostNote(3)).toMatch(/^3 variantes a la venta no tienen costo/);
  });
});

describe("porcentaje del margen mínimo", () => {
  it("acepta de 0 a 90 % con hasta dos decimales", () => {
    expect(parsePercentToBps("20", SAFETY_MARGIN_MAX_BPS)).toBe(2000);
    expect(parsePercentToBps("12.5", SAFETY_MARGIN_MAX_BPS)).toBe(1250);
    expect(parsePercentToBps("90", SAFETY_MARGIN_MAX_BPS)).toBe(9000);
    expect(parsePercentToBps("0", SAFETY_MARGIN_MAX_BPS)).toBe(0);
  });

  it("rechaza más de 90 %, negativos y texto", () => {
    expect(parsePercentToBps("90.01", SAFETY_MARGIN_MAX_BPS)).toBeNull();
    expect(parsePercentToBps("-1", SAFETY_MARGIN_MAX_BPS)).toBeNull();
    expect(parsePercentToBps("veinte", SAFETY_MARGIN_MAX_BPS)).toBeNull();
  });

  it("la comisión sigue limitada a 30 %", () => {
    expect(parsePercentToBps("31")).toBeNull();
  });
});
