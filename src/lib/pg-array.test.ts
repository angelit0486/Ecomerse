import { describe, expect, it } from "vitest";

import { TEXT_ARRAY_MAX, textArrayLiteral, uuidArrayLiteral } from "./pg-array";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";

describe("uuidArrayLiteral", () => {
  it("arma el literal de Postgres con uno o varios uuids", () => {
    expect(uuidArrayLiteral([A])).toBe(`{${A}}`);
    expect(uuidArrayLiteral([A, B])).toBe(`{${A},${B}}`);
  });

  it("un arreglo vacío es `{}`", () => {
    expect(uuidArrayLiteral([])).toBe("{}");
  });

  it("rechaza cualquier valor que no sea uuid (nada que inyectar en el literal)", () => {
    expect(() => uuidArrayLiteral([A, "x},{y"])).toThrow(TypeError);
    expect(() => uuidArrayLiteral([`"${A}"`])).toThrow(TypeError);
    expect(() => uuidArrayLiteral(["0190A0D0-0000-7000-8000-0000000000A1"])).toThrow(TypeError);
  });
});

describe("textArrayLiteral", () => {
  it("cita cada elemento y escapa comillas y diagonales invertidas", () => {
    expect(textArrayLiteral(["nike"])).toBe('{"nike"}');
    expect(textArrayLiteral(["a", "b"])).toBe('{"a","b"}');
    expect(textArrayLiteral(['a"b'])).toBe('{"a\\"b"}');
    expect(textArrayLiteral(["a\\b"])).toBe('{"a\\\\b"}');
  });

  it("comas, llaves, espacios, unicode y NULL quedan como texto", () => {
    expect(textArrayLiteral(["a,b", "{x}", " con espacio ", "café ñ 🧢", "NULL"])).toBe(
      '{"a,b","{x}"," con espacio ","café ñ 🧢","NULL"}',
    );
  });

  it("un arreglo vacío es `{}`", () => {
    expect(textArrayLiteral([])).toBe("{}");
  });

  it("rechaza vacíos, valores que no son texto y más de 20 elementos", () => {
    expect(() => textArrayLiteral([""])).toThrow(TypeError);
    expect(() => textArrayLiteral([null])).toThrow(TypeError);
    expect(() => textArrayLiteral([1])).toThrow(TypeError);
    expect(() => textArrayLiteral([undefined])).toThrow(TypeError);
    expect(() => textArrayLiteral(Array.from({ length: TEXT_ARRAY_MAX + 1 }, () => "a"))).toThrow(
      TypeError,
    );
    expect(textArrayLiteral(Array.from({ length: TEXT_ARRAY_MAX }, () => "a"))).toMatch(/^\{/);
  });
});
