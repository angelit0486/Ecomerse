import { describe, expect, it } from "vitest";

import { centsDecimal, csvCell, toCsv } from "./csv";

describe("csv", () => {
  it("entrecomilla comas, comillas, saltos de línea y espacios de borde", () => {
    expect(csvCell('Taza "grande", azul')).toBe('"Taza ""grande"", azul"');
    expect(csvCell("línea 1\nlínea 2")).toBe('"línea 1\nlínea 2"');
    expect(csvCell(" espacio")).toBe('" espacio"');
    expect(csvCell("normal")).toBe("normal");
  });

  it("neutraliza fórmulas en celdas de texto (formula injection)", () => {
    for (const evil of ['=HYPERLINK("http://x")', "+1+1", "-2", "@SUM(A1)", "\tcmd", "\rcmd"]) {
      expect(csvCell(evil).replace(/^"/, "").startsWith("'")).toBe(true);
    }
  });

  it("los números de la plataforma no se alteran (incluidos los negativos)", () => {
    expect(csvCell(-1500)).toBe("-1500");
    expect(csvCell(0)).toBe("0");
    expect(csvCell(Number.NaN)).toBe("");
  });

  it("vacíos y booleanos", () => {
    expect(csvCell(null)).toBe("");
    expect(csvCell(undefined)).toBe("");
    expect(csvCell(true)).toBe("sí");
  });

  it("documento con BOM y CRLF", () => {
    expect(toCsv(["a", "b"], [["1", 2]])).toBe("﻿a,b\r\n1,2\r\n");
  });
});

describe("centsDecimal (MM-013)", () => {
  it("convierte centavos a pesos con dos decimales y sin flotantes", () => {
    expect(csvCell(centsDecimal(0))).toBe("0.00");
    expect(csvCell(centsDecimal(5))).toBe("0.05");
    expect(csvCell(centsDecimal(1999))).toBe("19.99");
    expect(csvCell(centsDecimal(190000))).toBe("1900.00");
    expect(csvCell(centsDecimal(9007199254740993n))).toBe("90071992547409.93");
  });

  it("los negativos salen como número, sin el apóstrofo de las fórmulas", () => {
    expect(csvCell(centsDecimal(-50))).toBe("-0.50");
    expect(csvCell(centsDecimal(-123456))).toBe("-1234.56");
    // Un texto que empieza con «-» sí se protege.
    expect(csvCell("-1234.56")).toBe("'-1234.56");
  });

  it("un decimal mal formado no se escribe", () => {
    expect(csvCell({ decimal: "=1+1" })).toBe("");
  });
});
