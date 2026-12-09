import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { AppError } from "@/server/errors";

const callRpc = vi.fn();
vi.mock("@/server/db/rpc", () => ({ callRpc: (...args: unknown[]) => callRpc(...args) }));
vi.mock("@/server/env", () => ({ serverEnv: () => ({ APP_URL: "https://panel.test" }) }));
vi.mock("@/server/actions/report", () => ({
  reportActionError: (_: string, e: unknown) =>
    e instanceof AppError ? e : new AppError("internal"),
}));
vi.mock("../../_shared/action-state", () => ({
  storeClient: async () => ({
    supabase: {},
    storeId: "store-1",
    ctx: { store: { handle: "mi-tienda" } },
  }),
}));

import { GET } from "./route";

const call = (query: string) =>
  GET(new NextRequest(`https://panel.test/admin/mi-tienda/rentabilidad/exportar?${query}`), {
    params: Promise.resolve({ storeHandle: "mi-tienda" }),
  });

const row = {
  number: "#1001",
  paid_at: "2026-03-10 12:00",
  channel: "storefront",
  revenue: 20000,
  cost: 8000,
  other_refunds: 0,
  payment_fee: 1476,
  payment_fee_is_actual: false,
  shipping_charged_net: 9900,
  shipping_cost: 8500,
  profit: 12000,
  net_profit: 11924,
  complete: true,
};

beforeEach(() => callRpc.mockReset());

describe("descarga CSV de la utilidad (MM-013)", () => {
  it("200 con el CSV, sin caché, y la base recibe tienda, rango y vista", async () => {
    callRpc.mockResolvedValueOnce({
      view: "pedidos",
      from: "2026-03-01",
      to: "2026-03-30",
      rows: [row],
    });
    const res = await call("desde=2026-03-01&hasta=2026-03-30&vista=pedidos");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("content-disposition")).toBe(
      'attachment; filename="mi-tienda-utilidad-por-pedido-2026-03-01-a-2026-03-30.csv"',
    );
    expect(await res.text()).toContain("#1001,2026-03-10 12:00,Tienda en línea,200.00,");
    expect(callRpc).toHaveBeenCalledWith({}, "profit_export_rows", {
      p_store_id: "store-1",
      p_from: "2026-03-01",
      p_to: "2026-03-30",
      p_view: "pedidos",
    });
  });

  it("sin permiso: 403, sin archivo", async () => {
    callRpc.mockRejectedValueOnce(new AppError("forbidden"));
    const res = await call("vista=pedidos");
    expect(res.status).toBe(403);
    expect(res.headers.get("content-type")).toBeNull();
  });

  it("interruptor apagado: 404", async () => {
    callRpc.mockRejectedValueOnce(new AppError("not_found"));
    expect((await call("vista=canales")).status).toBe(404);
  });

  it("vista desconocida: 404 sin llamar a la base", async () => {
    expect((await call("vista=clientes")).status).toBe(404);
    expect(callRpc).not.toHaveBeenCalled();
  });

  it("más de 20,000 filas: vuelve a la página con el aviso", async () => {
    callRpc.mockRejectedValueOnce(
      new AppError("validation_failed", undefined, { fields: { too_many_rows: "too_many_rows" } }),
    );
    const res = await call("vista=pedidos");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      "https://panel.test/admin/mi-tienda/rentabilidad?csv=muchas",
    );
  });

  it("fecha mal formada: aviso de rango sin llamar a la base", async () => {
    const res = await call("desde=ayer&vista=canales");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(
      "https://panel.test/admin/mi-tienda/rentabilidad/canales?csv=rango",
    );
    expect(callRpc).not.toHaveBeenCalled();
  });
});
