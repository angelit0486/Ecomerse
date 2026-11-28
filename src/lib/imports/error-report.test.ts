import { describe, expect, it } from "vitest";

import {
  crossPartDuplicateSkus,
  errorReportCsv,
  liveJobsByPart,
  mergeReportRows,
  readAllPages,
  REPORT_PAGE_ROWS,
} from "./error-report";

describe("readAllPages (RM-12 C1)", () => {
  /** Simula PostgREST con max_rows: nunca más de `cap` filas por consulta. */
  const source = (total: number, cap = REPORT_PAGE_ROWS) => {
    const calls: [number, number][] = [];
    const page = async (from: number, to: number) => {
      calls.push([from, to]);
      const end = Math.min(to, from + cap - 1, total - 1);
      return Array.from({ length: Math.max(0, end - from + 1) }, (_, i) => from + i);
    };
    return { page, calls };
  };

  it("lee las 1,500 filas en dos consultas, no solo las 1,000 de la primera", async () => {
    const { page, calls } = source(1500);
    const rows = await readAllPages(page, 5000);
    expect(rows).toHaveLength(1500);
    expect(rows.at(-1)).toBe(1499);
    expect(calls).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("respeta el máximo y no pide de más", async () => {
    const { page, calls } = source(9000);
    expect(await readAllPages(page, 5000)).toHaveLength(5000);
    expect(calls.at(-1)).toEqual([4000, 4999]);
  });

  it("exactamente 1,000 filas: una consulta más, vacía, y termina", async () => {
    const { page, calls } = source(1000);
    expect(await readAllPages(page, 5000)).toHaveLength(1000);
    expect(calls).toHaveLength(2);
  });

  it("sin filas: una sola consulta", async () => {
    const { page, calls } = source(0);
    expect(await readAllPages(page, 5000)).toEqual([]);
    expect(calls).toHaveLength(1);
  });
});

describe("liveJobsByPart", () => {
  const job = (id: string, part_number: number, status: string, created_at: string) => ({
    id,
    part_number,
    status,
    created_at,
  });

  it("la más reciente no cancelada; una fallida solo si no hay otra", () => {
    const live = liveJobsByPart(
      [
        job("a", 1, "validated", "2026-11-28T01:00:00Z"),
        job("b", 1, "cancelled", "2026-11-28T02:00:00Z"),
        job("c", 2, "failed", "2026-11-28T03:00:00Z"),
        job("d", 2, "validated", "2026-11-28T01:00:00Z"),
        job("e", 3, "failed", "2026-11-28T01:00:00Z"),
      ],
      4,
    );
    expect([...live].map(([p, j]) => [p, j.id])).toEqual([
      [1, "a"],
      [2, "d"],
      [3, "e"],
    ]);
  });
});

describe("crossPartDuplicateSkus (RM-12 C3)", () => {
  it("marca el SKU repetido en otra parte, con fila y parte de la primera aparición", () => {
    const found = crossPartDuplicateSkus([
      { part: 4, row: 9001, sku: " dup-1 " },
      { part: 1, row: 20, sku: "DUP-1" },
      { part: 2, row: 3000, sku: "OTRO" },
    ]);
    expect(found).toEqual([
      expect.objectContaining({ sku: "DUP-1", row: 9001, part: 4, firstRow: 20, firstPart: 1 }),
    ]);
    expect(found[0]!.message).toBe(
      "sku: repetido en otra parte (también en la fila 20, parte 1); al aplicar, la parte 4 se detendría",
    );
  });

  it("no repite lo que el importador ya marca dentro de una parte, ni cuenta vacíos", () => {
    expect(
      crossPartDuplicateSkus([
        { part: 1, row: 2, sku: "A" },
        { part: 1, row: 3, sku: "a" },
        { part: 1, row: 4, sku: "" },
        { part: 2, row: 2600, sku: null },
        { part: 2, row: 2601, sku: undefined },
      ]),
    ).toEqual([]);
  });

  it("el apóstrofo contra fórmulas no esconde un repetido", () => {
    expect(
      crossPartDuplicateSkus([
        { part: 1, row: 2, sku: "'-77" },
        { part: 2, row: 2600, sku: "-77" },
      ]),
    ).toHaveLength(1);
  });

  it("10,000 filas en 4 partes en mucho menos de un segundo", () => {
    const rows = Array.from({ length: 10_000 }, (_, i) => ({
      part: Math.floor(i / 2500) + 1,
      row: i + 2,
      sku: i === 9999 ? "SKU-5" : `SKU-${i}`,
    }));
    const started = performance.now();
    const found = crossPartDuplicateSkus(rows);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ row: 10_001, part: 4, firstRow: 7, firstPart: 1 });
  });
});

describe("mergeReportRows y errorReportCsv (RM-12 C2, C6)", () => {
  const dup = crossPartDuplicateSkus([
    { part: 1, row: 5, sku: "X" },
    { part: 2, row: 2700, sku: "X" },
    { part: 1, row: 6, sku: "Y" },
    { part: 3, row: 5200, sku: "Y" },
  ]);

  it("junta errores y repetidos en orden de fila; una fila con error suma el aviso", () => {
    const merged = mergeReportRows(
      [
        {
          row: 5200,
          part: 3,
          errors: ["price: escribe un importe como 199.50"],
          raw: { sku: "Y" },
        },
        { row: 3, part: 1, errors: ["handle: es obligatorio"], raw: {} },
      ],
      dup,
      (row) => (row === 2700 ? { handle: "otra", sku: "X" } : undefined),
    );
    expect(merged.map((r) => [r.row, r.part, r.errors.length])).toEqual([
      [3, 1, 1],
      [2700, 2, 1],
      [5200, 3, 2],
    ]);
    expect(merged[1]!.raw).toEqual({ handle: "otra", sku: "X" });
  });

  it("CSV del lote con «parte»; el de una importación sin ella; fórmulas neutralizadas", () => {
    const rows = [
      { row: 7, part: 2, errors: ["a", "b"], raw: { handle: "=HYPERLINK()", sku: "S" } },
    ];
    const batch = errorReportCsv(rows, ["handle", "sku"], true);
    expect(batch).toBe("\uFEFFfila,parte,errores,handle,sku\r\n7,2,a · b,'=HYPERLINK(),S\r\n");
    const single = errorReportCsv(rows, ["handle"], false);
    expect(single.split("\r\n")[0]).toBe("\uFEFFfila,errores,handle");
    // Columnas internas que no se piden no salen.
    expect(
      errorReportCsv([{ ...rows[0]!, raw: { store_id: "x" } }], ["handle"], false),
    ).not.toContain("x");
  });
});
