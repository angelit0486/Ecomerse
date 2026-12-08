import { describe, expect, it } from "vitest";

import { uuidArrayLiteral } from "./pg-array";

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
