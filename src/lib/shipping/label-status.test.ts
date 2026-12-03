import { describe, expect, it } from "vitest";

import { labelMessage, labelRetry, type ShippingLabelView } from "./label-status";

const base: ShippingLabelView = {
  status: "queued",
  carrier: "Estafeta",
  service: "Terrestre",
  tracking_number: null,
  tracking_url: null,
  label_url: null,
  cost: null,
  attempts: 0,
  last_error: null,
  bought: false,
};

describe("guía de Skydropx en el panel", () => {
  it("explica cada estado sin tecnicismos", () => {
    expect(labelMessage(base)).toMatchObject({ tone: "info" });
    expect(labelMessage({ ...base, status: "purchased", bought: true }).tone).toBe("success");
    expect(labelMessage({ ...base, status: "failed", last_error: "rejected" }).text).toContain(
      "no la cobró",
    );
    expect(
      labelMessage({ ...base, status: "needs_review", last_error: "uncertain" }).text,
    ).toContain("dos veces");
    expect(
      labelMessage({ ...base, status: "skipped", last_error: "already_shipped" }).text,
    ).toContain("ya estaba registrado");
  });

  it("un error desconocido sigue mostrando un mensaje útil", () => {
    expect(labelMessage({ ...base, status: "failed", last_error: "otro" }).text).toMatch(
      /Skydropx/,
    );
  });

  it("reintentar: solo si no se compró y quien mira puede surtir; tras incertidumbre, con confirmación", () => {
    expect(labelRetry({ ...base, status: "failed" }, true)).toBe("retry");
    expect(labelRetry({ ...base, status: "needs_review" }, true)).toBe("confirm");
    expect(labelRetry({ ...base, status: "failed" }, false)).toBe("none");
    expect(labelRetry({ ...base, status: "needs_review", bought: true }, true)).toBe("none");
    expect(labelRetry({ ...base, status: "purchased", bought: true }, true)).toBe("none");
    expect(labelRetry({ ...base, status: "queued" }, true)).toBe("none");
  });
});
