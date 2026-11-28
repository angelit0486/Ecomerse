/**
 * RM-12 (2026-11-28): todos los errores de un archivo en un solo reporte.
 * Funciones puras; la lectura con la sesión del usuario está en
 * src/server/imports/error-report.ts.
 */
import { toCsv } from "@/lib/csv";

/** Filas que PostgREST entrega por consulta (`max_rows` de supabase/config.toml). */
export const REPORT_PAGE_ROWS = 1000;

/**
 * Lee todas las páginas de una consulta (`range(from, to)` inclusivo) hasta que una
 * venga incompleta o se llegue a `max`. Sin esto, `.limit(5000)` devuelve 1,000.
 */
export async function readAllPages<T>(
  page: (from: number, to: number) => Promise<T[]>,
  max: number,
  pageRows = REPORT_PAGE_ROWS,
): Promise<T[]> {
  const all: T[] = [];
  while (all.length < max) {
    const from = all.length;
    const to = Math.min(from + pageRows, max) - 1;
    const rows = await page(from, to);
    all.push(...rows);
    if (rows.length < to - from + 1) break;
  }
  return all;
}

/** Parte de un lote y su estado, como en `import_jobs`. */
export interface BatchPartJob {
  id: string;
  part_number: number;
  status: string;
  created_at: string;
}

/**
 * La importación viva de cada parte, con la misma regla que la página del lote y
 * que app.import_batch_part_job: la más reciente que no se canceló, y una fallida
 * solo si no hay otra.
 */
export function liveJobsByPart<T extends BatchPartJob>(
  jobs: T[],
  partsCount: number,
): Map<number, T> {
  const sorted = [...jobs].sort((a, b) => b.created_at.localeCompare(a.created_at));
  const live = new Map<number, T>();
  for (let part = 1; part <= partsCount; part += 1) {
    const candidates = sorted.filter((j) => j.part_number === part && j.status !== "cancelled");
    const job = candidates.find((j) => j.status !== "failed") ?? candidates[0];
    if (job) live.set(part, job);
  }
  return live;
}

export interface PartSku {
  part: number;
  row: number;
  sku: string | null | undefined;
}

export interface CrossPartDuplicate {
  sku: string;
  row: number;
  part: number;
  firstRow: number;
  firstPart: number;
  message: string;
}

/** El importador compara los SKU sin espacios y en mayúsculas (products.ts). */
const normalizeSku = (sku: string | null | undefined) => {
  const t = (sku ?? "").trim();
  return (/^'[=+\-@]/.test(t) ? t.slice(1) : t).toUpperCase();
};

/**
 * SKU que aparece en dos partes distintas del mismo archivo. Cada parte se valida
 * sola, así que ninguna lo ve; al aplicar, la segunda parte fallaría y el lote
 * quedaría a medias. Los repetidos dentro de una misma parte ya los marca el
 * importador («sku: repetido (también en la fila N)»), por eso aquí no se repiten.
 */
export function crossPartDuplicateSkus(rows: readonly PartSku[]): CrossPartDuplicate[] {
  const first = new Map<string, { row: number; part: number }>();
  const found: CrossPartDuplicate[] = [];
  for (const r of [...rows].sort((a, b) => a.row - b.row)) {
    const sku = normalizeSku(r.sku);
    if (!sku) continue;
    const seen = first.get(sku);
    if (!seen) {
      first.set(sku, { row: r.row, part: r.part });
      continue;
    }
    if (seen.part === r.part) continue;
    found.push({
      sku,
      row: r.row,
      part: r.part,
      firstRow: seen.row,
      firstPart: seen.part,
      message: `sku: repetido en otra parte (también en la fila ${seen.row}, parte ${seen.part}); al aplicar, la parte ${r.part} se detendría`,
    });
  }
  return found;
}

export interface ReportRow {
  row: number;
  part: number | null;
  errors: string[];
  raw: Record<string, string | undefined>;
}

/** Junta los errores de las partes con los SKU repetidos entre partes, en orden de fila. */
export function mergeReportRows(
  errorRows: readonly ReportRow[],
  duplicates: readonly CrossPartDuplicate[],
  rawOf: (row: number) => Record<string, string | undefined> | undefined,
): ReportRow[] {
  const byRow = new Map<number, ReportRow>();
  for (const r of errorRows) byRow.set(r.row, { ...r, errors: [...r.errors] });
  for (const d of duplicates) {
    const existing = byRow.get(d.row);
    if (existing) existing.errors.push(d.message);
    else
      byRow.set(d.row, { row: d.row, part: d.part, errors: [d.message], raw: rawOf(d.row) ?? {} });
  }
  return [...byRow.values()].sort((a, b) => a.row - b.row);
}

/**
 * CSV del reporte: `fila`, `parte` (solo en lotes), `errores` y las columnas
 * originales del archivo. `toCsv` protege contra fórmulas.
 */
export function errorReportCsv(
  rows: readonly ReportRow[],
  columns: readonly string[],
  withPart: boolean,
): string {
  const headers = withPart
    ? ["fila", "parte", "errores", ...columns]
    : ["fila", "errores", ...columns];
  return toCsv(
    headers,
    rows.map((r) => [
      r.row,
      ...(withPart ? [r.part] : []),
      r.errors.join(" · "),
      ...columns.map((c) => r.raw[c] ?? ""),
    ]),
  );
}
