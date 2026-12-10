import { describe, expect, it } from "vitest";
import {
  expandLabels,
  LABEL_PRESETS,
  LABEL_USABLE_MM,
  MAX_LABELS_MESSAGE,
  parseCopies,
  parsePreset,
} from "./sheet";

const items = [
  { variantId: "v1", barcode: "4006381333931" },
  { variantId: "v2", barcode: null },
  { variantId: "v3", barcode: "ABC-123" },
  { variantId: "v4", barcode: "a b" },
];

describe("presets", () => {
  it("tiene los dos formatos con sus columnas", () => {
    expect(LABEL_PRESETS["rollo-50x25"]).toEqual({ label: "50 × 25 mm, rollo", columns: 1 });
    expect(LABEL_PRESETS["hoja-a4-3x8"]).toEqual({
      label: "Hoja A4, 3 × 8 de 70 × 37 mm",
      columns: 3,
    });
  });
  it("un preset inválido vuelve al de por defecto", () => {
    expect(parsePreset("hoja-a4-3x8")).toBe("hoja-a4-3x8");
    expect(parsePreset("x")).toBe("rollo-50x25");
    expect(parsePreset("toString")).toBe("rollo-50x25");
    expect(parsePreset(undefined)).toBe("rollo-50x25");
  });
});

describe("parseCopies", () => {
  it("acepta 1 a 50", () => {
    expect(parseCopies("1")).toBe(1);
    expect(parseCopies("50")).toBe(50);
  });
  it("fuera de rango o inválido vuelve a 1", () => {
    for (const v of ["0", "51", "-3", "2.5", "abc", "", undefined]) expect(parseCopies(v)).toBe(1);
  });
});

describe("expandLabels", () => {
  it("repite las presentaciones con código y separa las que no tienen", () => {
    const r = expandLabels(items, 3);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.labels.map((l) => l.variantId)).toEqual(["v1", "v1", "v1", "v3", "v3", "v3"]);
    expect(r.labels[0]!.kind).toBe("ean13");
    expect(r.labels[3]!.kind).toBe("code128");
    expect(r.withoutCode.map((i) => i.variantId)).toEqual(["v2", "v4"]);
  });
  it("permite exactamente 240 y rechaza más", () => {
    const many = Array.from({ length: 5 }, (_, i) => ({
      variantId: `v${i}`,
      barcode: `CODE-${i}`,
    }));
    const ok = expandLabels(many, 48);
    expect(ok.ok && ok.labels.length).toBe(240);
    const tooMany = expandLabels([...many, { variantId: "x", barcode: "CODE-X" }], 41);
    expect(tooMany).toMatchObject({ ok: false, error: MAX_LABELS_MESSAGE });
  });
  it("rechaza copias fuera de 1–50", () => {
    expect(expandLabels(items, 0).ok).toBe(false);
    expect(expandLabels(items, 51).ok).toBe(false);
  });
});

describe("expandLabels con ancho útil (MM-019 A.1)", () => {
  const long20 = { variantId: "v20", barcode: "ABCDEFGHIJ-123456789" };
  const long32 = { variantId: "v32", barcode: "A".repeat(32) };
  it("en el rollo, un código de 20 caracteres va a «demasiado largo»", () => {
    const r = expandLabels([items[0]!, long20, long32], 1, LABEL_USABLE_MM["rollo-50x25"]);
    expect(r.ok && r.labels.map((l) => l.variantId)).toEqual(["v1"]);
    expect(r.tooLong.map((i) => i.variantId)).toEqual(["v20", "v32"]);
    expect(r.ok && r.labels[0]!.fit?.moduleMm).toBe(0.33);
  });
  it("en A4, el de 20 cabe y el de 32 no", () => {
    const r = expandLabels([long20, long32], 1, LABEL_USABLE_MM["hoja-a4-3x8"]);
    expect(r.ok && r.labels.map((l) => l.variantId)).toEqual(["v20"]);
    expect(r.tooLong.map((i) => i.variantId)).toEqual(["v32"]);
  });
});
