// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatMoney } from "@/lib/money/format";

const mocks = vi.hoisted(() => ({
  report: null as unknown,
  flags: new Set<string>(),
  permissions: new Set<string>(),
  calls: [] as Record<string, unknown>[],
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
vi.mock("@/server/auth/store-context-page", () => ({
  getStoreContextForPage: async () => ({
    userId: "u1",
    store: { id: "s1", handle: "tienda", currency: "MXN" },
    orgRole: null,
    accessMode: "full",
    supportGrantId: null,
    permissions: mocks.permissions,
  }),
}));
vi.mock("@/server/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/server/db/rpc", () => ({
  callRpc: async (_: unknown, fn: string, args: Record<string, unknown>) => {
    if (fn !== "profit_by_channel") throw new Error(`rpc inesperada ${fn}`);
    mocks.calls.push(args);
    return mocks.report;
  },
}));
vi.mock("../../_shared/panel-flags", () => ({
  panelFlagEnabled: async (_: unknown, __: string, key: string) => mocks.flags.has(key),
}));

import ProfitByChannelPage from "./page";

const READER = ["analytics.read", "products.cost.read"];
const m = (cents: number) => formatMoney(cents, "MXN");

const row = (channel: string, over: Record<string, number> = {}) => ({
  channel,
  orders: 2,
  revenue: 20000,
  profit: 8000,
  payment_fees: 1000,
  shipping_cost: 3000,
  shipping_charged_net: 2000,
  net_profit: 6000,
  net_orders: 2,
  orders_excluded: 0,
  units_without_cost: 0,
  ...over,
});

const report = {
  from: "2026-12-01",
  to: "2026-12-13",
  timezone: "America/Mexico_City",
  channels: [row("storefront"), row("admin", { net_profit: 1000 }), row("mostrador")],
  total: row("total", { orders: 6, net_profit: 13000, orders_excluded: 2 }),
};

async function renderPage(rango?: string, csv?: string) {
  const ui = await ProfitByChannelPage({
    params: Promise.resolve({ storeHandle: "tienda" }),
    searchParams: Promise.resolve({ ...(rango ? { rango } : {}), ...(csv ? { csv } : {}) }),
  });
  return render(ui);
}

beforeEach(() => {
  mocks.report = report;
  mocks.flags = new Set(["profit_report", "profit_by_channel"]);
  mocks.permissions = new Set(READER);
  mocks.calls = [];
});
afterEach(cleanup);

describe("Utilidad por canal", () => {
  it("muestra un renglón por canal con etiquetas en español y el total", async () => {
    await renderPage();
    const rows = screen.getAllByRole("row");
    expect(rows.map((r) => within(r).queryByRole("rowheader")?.textContent)).toEqual([
      undefined,
      "Tienda en línea",
      "Capturado en el panel",
      "mostrador",
      "Total",
    ]);
    const total = rows.at(-1)!;
    expect(total.textContent).toContain(m(13000));
    // Envío = costo real − cobrado sin impuesto.
    expect(rows[1]!.textContent).toContain(m(1000));
  });

  it("rotula la utilidad como de pedidos completos y explica la diferencia con los ingresos", async () => {
    await renderPage();
    expect(screen.getByRole("columnheader", { name: "Utilidad (pedidos completos)" })).toBeTruthy();
    expect(
      screen.getByText(
        "Los ingresos cuentan todos los pedidos; la utilidad solo los de costos completos.",
      ),
    ).toBeTruthy();
  });

  it("avisa los pedidos que quedan fuera de la neta", async () => {
    await renderPage();
    expect(screen.getByRole("status").textContent).toBe(
      "Solo suma pedidos con todos sus costos capturados: 2 pedidos quedan fuera.",
    );
  });

  it("estado vacío", async () => {
    mocks.report = { from: "2026-12-01", to: "2026-12-13", channels: [], total: row("total") };
    await renderPage();
    expect(screen.getByRole("status").textContent).toBe("No hay ventas pagadas en este periodo.");
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("usa el mismo selector de fechas que el reporte", async () => {
    await renderPage("7");
    expect(mocks.calls).toEqual([
      { p_store_id: "s1", p_from: null, p_to: null },
      { p_store_id: "s1", p_from: "2026-12-07", p_to: "2026-12-13" },
    ]);
    const nav = screen.getByRole("navigation", { name: "Periodo" });
    expect(within(nav).getByRole("link", { current: "page" }).getAttribute("href")).toBe(
      "/admin/tienda/rentabilidad/canales?rango=7",
    );
  });

  it.each([
    ["sin profit_by_channel", ["profit_report"], READER],
    ["sin profit_report", ["profit_by_channel"], READER],
    ["sin products.cost.read", ["profit_report", "profit_by_channel"], ["analytics.read"]],
    ["sin analytics.read", ["profit_report", "profit_by_channel"], ["products.cost.read"]],
  ])("404 %s", async (_, flags, perms) => {
    mocks.flags = new Set(flags);
    mocks.permissions = new Set(perms);
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.calls).toEqual([]);
  });

  it("«Descargar CSV» baja la vista por canal con el rango de la pantalla (MM-013)", async () => {
    await renderPage();
    expect(screen.getByRole("link", { name: "Descargar CSV" }).getAttribute("href")).toBe(
      "/admin/tienda/rentabilidad/exportar?desde=2026-12-01&hasta=2026-12-13&vista=canales",
    );
  });

  it("explica por qué no se generó la descarga", async () => {
    await renderPage(undefined, "muchas");
    expect(screen.getByRole("alert").textContent).toContain("20,000");
  });
});
