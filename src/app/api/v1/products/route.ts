import { listRoute } from "@/server/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/v1/products — API pública v1 (MM-007), solo lectura. Ver docs/integraciones/api-v1.md. */
const list = listRoute("api_products");

export function GET(request: Request): Promise<Response> {
  return list(request);
}
