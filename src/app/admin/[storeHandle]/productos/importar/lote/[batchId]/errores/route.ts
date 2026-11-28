import { NextResponse } from "next/server";
import { z } from "zod";

import { reportActionError } from "@/server/actions/report";
import { hasPermission } from "@/server/auth/context";
import { batchErrorReport } from "@/server/imports/error-report";

import { storeClient } from "../../../../../_shared/action-state";

/**
 * RM-12 (2026-11-28): UN solo CSV con los errores de todas las partes de un lote,
 * en orden de fila del archivo original, con la columna «parte» y los SKU
 * repetidos entre partes. Solo lectura con la sesión del usuario (RLS:
 * imports.run de ESA tienda); un lote de otra tienda es 404.
 */
type Params = { params: Promise<{ storeHandle: string; batchId: string }> };

export async function GET(_request: Request, { params }: Params) {
  const { storeHandle, batchId } = await params;
  if (!z.uuid().safeParse(batchId).success) return new NextResponse(null, { status: 404 });
  try {
    const { supabase, storeId, ctx } = await storeClient(storeHandle);
    if (!hasPermission(ctx, "imports.run")) return new NextResponse(null, { status: 404 });
    const report = await batchErrorReport(supabase, storeId, batchId);
    if (report.kind === "not_found") return new NextResponse(null, { status: 404 });
    // ADR-060: las filas ya se borraron (30 días después de terminar).
    if (report.kind === "purged") {
      return new NextResponse("Las filas de este lote se borraron a los 30 días.", {
        status: 410,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }
    const name = report.fileName
      .replace(/\.csv$/i, "")
      .replace(/[^\w.-]+/g, "_")
      .slice(0, 80);
    return new NextResponse(report.csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${name || "lote"}-errores.csv"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    reportActionError("imports", error);
    return new NextResponse(null, { status: 404 });
  }
}
