import { describe, expect, it } from "vitest";

import { validateEndpointForm, validateKeyForm } from "./validate";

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
