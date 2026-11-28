import { NextResponse } from "next/server";
import { z } from "zod";

import { reportActionError } from "@/server/actions/report";
import { hasPermission } from "@/server/auth/context";
import { jobErrorReportCsv } from "@/server/imports/error-report";

import { storeClient } from "../../../../_shared/action-state";

/**
 * CSV de errores de una importación (GATE0 §26.1 paso 3): las filas con error,
 * con sus columnas originales, el número de fila y qué corregir. Lectura con la
 * sesión del usuario (RLS: imports.run de ESA tienda).
 */
type Params = { params: Promise<{ storeHandle: string; jobId: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { storeHandle, jobId } = await params;
  if (!z.uuid().safeParse(jobId).success) return new NextResponse(null, { status: 404 });
  try {
    const { supabase, storeId, ctx } = await storeClient(storeHandle);
    if (!hasPermission(ctx, "imports.run")) return new NextResponse(null, { status: 404 });
    const { data: job } = await supabase
      .from("import_jobs")
      .select("id, file_name, columns, rows_purged_at")
      .eq("store_id", storeId)
      .eq("id", jobId)
      .maybeSingle();
    if (!job) return new NextResponse(null, { status: 404 });
    // ADR-060: las filas ya se borraron (30 días después de terminar).
    if (job.rows_purged_at) {
      return new NextResponse("Las filas de esta importación se borraron a los 30 días.", {
        status: 410,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    // RM-12: todas las filas con error, de 1,000 en 1,000 (PostgREST no entrega más
    // por consulta; antes `.limit(5000)` devolvía 1,000 sin avisar).
    const csv = await jobErrorReportCsv(supabase, storeId, jobId, job.columns as string[]);
    const name = String(job.file_name)
      .replace(/\.csv$/i, "")
      .replace(/[^\w.-]+/g, "_")
      .slice(0, 80);
    return new NextResponse(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${name || "importacion"}-errores.csv"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    reportActionError("imports", error);
    return new NextResponse(null, { status: 404 });
  }
}
