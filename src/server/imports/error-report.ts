import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  crossPartDuplicateSkus,
  errorReportCsv,
  liveJobsByPart,
  mergeReportRows,
  readAllPages,
  type CrossPartDuplicate,
  type ReportRow,
} from "@/lib/imports/error-report";
import { MAX_BATCH_ROWS } from "@/lib/imports/split";
import { ALL_IMPORT_HEADERS, MAX_IMPORT_ROWS } from "@/server/imports/products";

/**
 * RM-12 (2026-11-28): lectura del reporte de errores con la sesión del usuario
 * (RLS: `imports.run` de ESA tienda). Siempre filtra por tienda, además de RLS.
 * Pagina de 1,000 en 1,000 porque PostgREST no entrega más por consulta.
 */
type Db = SupabaseClient;

interface ErrorRowDb {
  import_job_id: string;
  row_number: number;
  raw: Record<string, string | undefined>;
  errors: string[];
}

/** Filas con error de una o varias importaciones, en orden de fila. */
export async function readErrorRows(
  supabase: Db,
  storeId: string,
  jobIds: string[],
  max: number,
): Promise<ErrorRowDb[]> {
  if (jobIds.length === 0) return [];
  return readAllPages(async (from, to) => {
    const { data, error } = await supabase
      .from("import_job_rows")
      .select("import_job_id, row_number, raw, errors")
      .eq("store_id", storeId)
      .in("import_job_id", jobIds)
      .eq("action", "error")
      .order("row_number")
      .order("import_job_id")
      .range(from, to);
    if (error) throw error;
    return (data ?? []) as ErrorRowDb[];
  }, max);
}

/** CSV de errores de UNA importación, completo (hasta las 5,000 filas del tope). */
export async function jobErrorReportCsv(
  supabase: Db,
  storeId: string,
  jobId: string,
  fileColumns: string[],
): Promise<string> {
  const rows = await readErrorRows(supabase, storeId, [jobId], MAX_IMPORT_ROWS);
  const columns = ALL_IMPORT_HEADERS.filter((h) => fileColumns.includes(h));
  return errorReportCsv(
    rows.map((r) => ({ row: r.row_number, part: null, errors: r.errors, raw: r.raw })),
    columns,
    false,
  );
}

interface PartJobDb {
  id: string;
  part_number: number;
  status: string;
  created_at: string;
  columns: string[];
  rows_purged_at: string | null;
}

export type BatchReport =
  | { kind: "not_found" }
  | { kind: "purged" }
  | {
      kind: "ok";
      fileName: string;
      csv: string;
      errorRows: number;
      duplicates: CrossPartDuplicate[];
    };

/** SKU repetidos entre las partes vivas de un lote (para la página y el reporte). */
export async function batchDuplicateSkus(
  supabase: Db,
  storeId: string,
  live: Map<number, { id: string }>,
): Promise<CrossPartDuplicate[]> {
  if (live.size < 2) return [];
  const partOf = new Map([...live].map(([part, job]) => [job.id, part]));
  const rows = await readAllPages(async (from, to) => {
    const { data, error } = await supabase
      .from("import_job_rows")
      .select("import_job_id, row_number, sku:raw->>sku")
      .eq("store_id", storeId)
      .in("import_job_id", [...partOf.keys()])
      .order("row_number")
      .order("import_job_id")
      .range(from, to);
    if (error) throw error;
    return (data ?? []) as { import_job_id: string; row_number: number; sku: string | null }[];
  }, MAX_BATCH_ROWS);
  return crossPartDuplicateSkus(
    rows.map((r) => ({ part: partOf.get(r.import_job_id)!, row: r.row_number, sku: r.sku })),
  );
}

/** Un solo reporte con los errores de todas las partes vivas de un lote. */
export async function batchErrorReport(
  supabase: Db,
  storeId: string,
  batchId: string,
): Promise<BatchReport> {
  const { data: batch, error: batchError } = await supabase
    .from("import_batches")
    .select("id, file_name, parts_count")
    .eq("store_id", storeId)
    .eq("id", batchId)
    .maybeSingle();
  if (batchError) throw batchError;
  if (!batch) return { kind: "not_found" };
  const { data: jobRows, error: jobsError } = await supabase
    .from("import_jobs")
    .select("id, part_number, status, created_at, columns, rows_purged_at")
    .eq("store_id", storeId)
    .eq("batch_id", batch.id)
    .order("created_at", { ascending: false })
    .limit(200);
  if (jobsError) throw jobsError;
  const live = liveJobsByPart((jobRows ?? []) as PartJobDb[], batch.parts_count as number);
  const jobs = [...live.values()];
  if (jobs.some((j) => j.rows_purged_at)) return { kind: "purged" };

  const partOf = new Map([...live].map(([part, job]) => [job.id, part]));
  const errorRows = await readErrorRows(supabase, storeId, [...partOf.keys()], MAX_BATCH_ROWS);
  const duplicates = await batchDuplicateSkus(supabase, storeId, live);

  // Las filas repetidas que no tenían otro error: se leen aparte para el CSV.
  const errored = new Set(errorRows.map((r) => r.row_number));
  const missing = duplicates.filter((d) => !errored.has(d.row));
  const raws = new Map<number, Record<string, string | undefined>>();
  for (const [part, job] of live) {
    const rowsOfPart = missing.filter((d) => d.part === part).map((d) => d.row);
    for (let i = 0; i < rowsOfPart.length; i += 500) {
      const { data, error } = await supabase
        .from("import_job_rows")
        .select("row_number, raw")
        .eq("store_id", storeId)
        .eq("import_job_id", job.id)
        .in("row_number", rowsOfPart.slice(i, i + 500));
      if (error) throw error;
      for (const r of data ?? []) {
        raws.set(r.row_number as number, r.raw as Record<string, string | undefined>);
      }
    }
  }

  const merged = mergeReportRows(
    errorRows.map<ReportRow>((r) => ({
      row: r.row_number,
      part: partOf.get(r.import_job_id) ?? null,
      errors: r.errors,
      raw: r.raw,
    })),
    duplicates,
    (row) => raws.get(row),
  );
  const fileColumns = new Set(jobs.flatMap((j) => j.columns ?? []));
  const columns = ALL_IMPORT_HEADERS.filter((h) => fileColumns.has(h));
  return {
    kind: "ok",
    fileName: String(batch.file_name),
    csv: errorReportCsv(merged, columns, true),
    errorRows: merged.length,
    duplicates,
  };
}
