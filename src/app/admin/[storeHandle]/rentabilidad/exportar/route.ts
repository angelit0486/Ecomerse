import { NextResponse, type NextRequest } from "next/server";

import {
  isProfitExportView,
  profitCsv,
  profitCsvFilename,
  profitExportSchema,
} from "@/lib/profit/export";
import { reportActionError } from "@/server/actions/report";
import { callRpc } from "@/server/db/rpc";
import { serverEnv } from "@/server/env";

import { storeClient } from "../../_shared/action-state";

/**
 * Descarga CSV del reporte de utilidad (MM-013 B2). GET de solo lectura: los
 * permisos (analytics.read y products.cost.read), los interruptores, el rango y
 * el tope de filas los decide la base (`profit_export_rows`). Sin caché.
 */
type Params = { params: Promise<{ storeHandle: string }> };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export async function GET(request: NextRequest, { params }: Params) {
  const { storeHandle } = await params;
  const sp = request.nextUrl.searchParams;
  const view = sp.get("vista") ?? "pedidos";
  const from = sp.get("desde");
  const to = sp.get("hasta");
  const page = view === "canales" ? "rentabilidad/canales" : "rentabilidad";
  const back = new URL(`/admin/${encodeURIComponent(storeHandle)}/${page}`, serverEnv().APP_URL);
  if (!isProfitExportView(view)) return new NextResponse(null, { status: 404 });
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) {
    back.searchParams.set("csv", "rango");
    return NextResponse.redirect(back, 303);
  }
  try {
    const { supabase, storeId, ctx } = await storeClient(storeHandle);
    const data = profitExportSchema.parse(
      await callRpc(supabase, "profit_export_rows", {
        p_store_id: storeId,
        p_from: from,
        p_to: to,
        p_view: view,
      }),
    );
    return new NextResponse(profitCsv(data), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${profitCsvFilename(ctx.store.handle, data)}"`,
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    const e = reportActionError("profit_export", error);
    if (e.code === "forbidden" || e.code === "unauthenticated" || e.code === "mfa_required") {
      return new NextResponse(null, { status: 403, headers: { "cache-control": "no-store" } });
    }
    if (e.code === "not_found") {
      return new NextResponse(null, { status: 404, headers: { "cache-control": "no-store" } });
    }
    back.searchParams.set(
      "csv",
      e.fields?.too_many_rows ? "muchas" : e.fields?.range ? "rango" : "error",
    );
    return NextResponse.redirect(back, 303);
  }
}
