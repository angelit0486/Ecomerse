import { ApiBadRequest, handleApiRequest, isUuid } from "@/server/public-api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** GET /api/v1/orders/:id — detalle de un pedido de la tienda de la llave (MM-007). */
export async function GET(request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  return handleApiRequest(request, "orders:read", async (db, keyId) => {
    if (!isUuid(id)) throw new ApiBadRequest();
    const [row] = await db<{ result: unknown }[]>`
      select system.api_order(${keyId}::uuid, ${id}::uuid) as result`;
    return row?.result;
  });
}
