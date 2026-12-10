import { describe, expect, it } from "vitest";
import {
  barcodeKind,
  barcodeRects,
  code128Bars,
  code128Symbols,
  CODE128_PATTERNS,
  ean13Bars,
  labelFit,
} from "./barcode";

const str = (bars: number[]) => bars.join("");
// Convierte un patrón de anchos (p. ej. 211214) a módulos.
const modules = (pattern: string) =>
  [...pattern].map((w, i) => (i % 2 === 0 ? "1" : "0").repeat(Number(w))).join("");

describe("barcodeKind", () => {
  it("reconoce EAN-13 con dígito verificador válido", () => {
    expect(barcodeKind("4006381333931")).toBe("ean13");
    expect(barcodeKind("5901234123457")).toBe("ean13");
  });
  it("un EAN-13 con verificador inválido cae a Code 128", () => {
    expect(barcodeKind("4006381333932")).toBe("code128");
  });
  it("rechaza lo que no cumple la regla del código", () => {
    expect(barcodeKind("ab")).toBeNull();
    expect(barcodeKind("a b")).toBeNull();
    expect(barcodeKind("A".repeat(33))).toBeNull();
    expect(barcodeKind("ABC-123")).toBe("code128");
  });
});

describe("ean13Bars", () => {
  it("da 95 módulos con guardas 101 / 01010 / 101", () => {
    for (const v of ["4006381333931", "5901234123457"]) {
      const s = str(ean13Bars(v));
      expect(s).toHaveLength(95);
      expect(s.slice(0, 3)).toBe("101");
      expect(s.slice(45, 50)).toBe("01010");
      expect(s.slice(-3)).toBe("101");
    }
  });
  it("codifica 4006381333931 como el vector conocido", () => {
    // Lado izquierdo con paridad LGLLGG (primer dígito 4): 0 0 6 3 8 1.
    expect(str(ean13Bars("4006381333931")).slice(3, 45)).toBe(
      "0001101" + "0100111" + "0101111" + "0111101" + "0001001" + "0110011",
    );
  });
  it("lanza con un código inválido", () => {
    expect(() => ean13Bars("4006381333932")).toThrow();
  });
});

describe("code128", () => {
  it("todos los símbolos miden 11 módulos y la parada 13", () => {
    CODE128_PATTERNS.forEach((p, i) => {
      const sum = [...p].reduce((a, w) => a + Number(w), 0);
      expect(sum).toBe(i === 106 ? 13 : 11);
    });
  });
  it("ABC-123: inicio B, verificador y parada", () => {
    const symbols = code128Symbols("ABC-123");
    expect(symbols[0]).toBe(104);
    const data = [..."ABC-123"].map((c) => c.charCodeAt(0) - 32);
    const check = data.reduce((s, v, i) => s + (i + 1) * v, 104) % 103;
    expect(symbols.at(-2)).toBe(check);
    expect(symbols.at(-1)).toBe(106);

    const s = str(code128Bars("ABC-123"));
    expect(s.startsWith(modules("211214"))).toBe(true);
    expect(s.endsWith(modules("2331112"))).toBe(true);
    expect(s).toHaveLength(11 * 9 + 13);
  });
  it("lanza con un valor fuera de la regla", () => {
    expect(() => code128Bars("a b")).toThrow();
  });
});

describe("barcodeRects", () => {
  it("une barras contiguas", () => {
    expect(barcodeRects([1, 1, 0, 1, 0, 0, 1], 2)).toEqual([
      { x: 0, width: 4 },
      { x: 6, width: 2 },
      { x: 12, width: 2 },
    ]);
  });
  it("sin barras da lista vacía", () => {
    expect(barcodeRects([0, 0], 1)).toEqual([]);
  });
});

describe("labelFit (MM-019 A.1)", () => {
  it("EAN-13 cabe en el rollo a 0.33 mm", () => {
    const fit = labelFit("ean13", "4006381333931", 47);
    expect(fit?.moduleMm).toBe(0.33);
    expect(fit?.modules).toBe(95 + 22);
  });
  it("Code 128 de 7 caracteres cabe a 0.25 mm", () => {
    expect(labelFit("code128", "ABC-123", 47)?.moduleMm).toBe(0.25);
  });
  it("Code 128 de 14 caracteres cabe reducido en el rollo", () => {
    const fit = labelFit("code128", "ABCDEFG-123456", 47);
    expect(fit).not.toBeNull();
    expect(fit!.moduleMm).toBeLessThan(0.25);
    expect(fit!.moduleMm).toBeGreaterThanOrEqual(0.19);
    expect(fit!.widthMm).toBeLessThanOrEqual(47);
  });
  it("Code 128 de 20 caracteres no cabe en el rollo pero sí en A4", () => {
    const code = "ABCDEFGHIJ-123456789";
    expect(code).toHaveLength(20);
    expect(labelFit("code128", code, 47)).toBeNull();
    expect(labelFit("code128", code, 65)?.moduleMm).toBeGreaterThanOrEqual(0.19);
  });
  it("Code 128 de 32 caracteres no cabe en ninguno", () => {
    const code = "A".repeat(32);
    expect(labelFit("code128", code, 47)).toBeNull();
    expect(labelFit("code128", code, 65)).toBeNull();
  });
});
