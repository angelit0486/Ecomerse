import { describe, expect, it } from "vitest";

import { deliveryHold, stuckPending, validateEndpointForm, validateKeyForm } from "./validate";

describe("llave", () => {
  it("nombre y alcances válidos, sin repetidos", () => {
    expect(validateKeyForm("  ERP ", ["orders:read", "orders:read"])).toEqual({
      ok: true,
      value: { name: "ERP", scopes: ["orders:read"] },
    });
  });
  it("rechaza nombre vacío o largo y alcances desconocidos", () => {
    expect(validateKeyForm(" ", ["orders:read"])).toMatchObject({ ok: false, field: "name" });
    expect(validateKeyForm("x".repeat(81), ["orders:read"])).toMatchObject({ field: "name" });
    expect(validateKeyForm("ERP", [])).toMatchObject({ field: "scopes" });
    expect(validateKeyForm("ERP", ["orders:write"])).toMatchObject({ field: "scopes" });
  });
});

describe("destino", () => {
  it("acepta https público", () => {
    expect(validateEndpointForm("https://erp.ejemplo.com/pruva", ["order.paid"])).toEqual({
      ok: true,
      value: { url: "https://erp.ejemplo.com/pruva", events: ["order.paid"] },
    });
  });
  it.each([
    ["http://erp.ejemplo.com/h", "https"],
    ["https://u:p@erp.ejemplo.com/h", "usuario"],
    ["https://erp.ejemplo.com:8443/h", "443"],
    ["https://localhost/h", "pública"],
    ["https://10.0.0.1/h", "pública"],
    ["https://169.254.169.254/h", "pública"],
    ["https://[::1]/h", "pública"],
    ["no es url", "https"],
  ])("rechaza %s", (url, text) => {
    const r = validateEndpointForm(url, ["order.paid"]);
    expect(r).toMatchObject({ ok: false, field: "url" });
    expect((r as { message: string }).message).toContain(text);
  });
  it("exige al menos un evento conocido", () => {
    expect(validateEndpointForm("https://e.com/h", [])).toMatchObject({ field: "events" });
    expect(validateEndpointForm("https://e.com/h", ["order.created"])).toMatchObject({
      field: "events",
    });
  });
});

describe("stuckPending (MM-009)", () => {
  const now = Date.parse("2026-12-09T12:00:00Z");
  it("pendiente vencida hace más de 15 minutos", () => {
    expect(stuckPending("pending", "2026-12-09T11:44:00Z", now)).toBe(true);
  });
  it("pendiente reciente, o en otro estado: no", () => {
    expect(stuckPending("pending", "2026-12-09T11:50:00Z", now)).toBe(false);
    expect(stuckPending("failed", "2026-12-09T10:00:00Z", now)).toBe(false);
    expect(stuckPending("pending", null, now)).toBe(false);
  });
});

describe("deliveryHold (MM-015)", () => {
  const now = Date.parse("2026-12-19T12:00:00Z");
  it("vencida sin job: detenida; con job: en cola", () => {
    expect(deliveryHold("pending", "2026-12-19T11:00:00Z", false, now)).toBe("stalled");
    expect(deliveryHold("pending", "2026-12-19T11:00:00Z", true, now)).toBe("queued");
  });
  it("no vencida, o no pendiente: nada", () => {
    expect(deliveryHold("pending", "2026-12-19T11:50:00Z", false, now)).toBeNull();
    expect(deliveryHold("failed", "2026-12-19T11:00:00Z", false, now)).toBeNull();
    expect(deliveryHold("pending", null, true, now)).toBeNull();
  });
});
