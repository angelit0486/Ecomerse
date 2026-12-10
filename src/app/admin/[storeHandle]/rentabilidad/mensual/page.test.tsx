// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatMoney } from "@/lib/money/format";

const mocks = vi.hoisted(() => ({
  data: null as unknown,
  flags: new Set<string>(),
  permissions: new Set<string>(),
  calls: [] as Record<string, unknown>[],
  partial: null as unknown,
  reportCalls: [] as Record<string, unknown>[],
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
    if (fn === "profit_report") {
      mocks.reportCalls.push(args);
      if (mocks.partial instanceof Error) throw mocks.partial;
      return mocks.partial;
    }
    if (fn !== "profit_monthly") throw new Error(`rpc inesperada ${fn}`);
    mocks.calls.push(args);
    if (mocks.data instanceof Error) throw mocks.data;
    return mocks.data;
  },
}));
vi.mock("../../_shared/panel-flags", () => ({
  panelFlagEnabled: async (_: unknown, __: string, key: string) => mocks.flags.has(key),
}));

import ProfitMonthlyPage from "./page";

const m = (cents: number) => formatMoney(cents, "MXN");

function report(over: Record<string, unknown> = {}) {
  return {
    from: "2026-11-01",
    to: "2026-11-30",
    orders: 0,
    cancelled_orders: 0,
    revenue: 0,
    revenue_without_cost: 0,
    cost: 0,
    other_refunds: 0,
    profit: 0,
    units_without_cost: 0,
    units_current_cost: 0,
    shipping_charged: 0,
    tax: 0,
    products: [],
    order_rows: [],
    ...over,
  };
}

const month = (key: string, to: string, inProgress: boolean, over: Record<string, unknown>) => ({
  month: key,
  from: `${key}-01`,
  to,
  in_progress: inProgress,
  report: report(over),
});

const DATA = {
  timezone: "America/Mexico_City",
  months: [
    month("2026-10", "2026-10-31", false, {}),
    month("2026-11", "2026-11-30", false, {
      orders: 4,
      revenue: 40000,
      profit: 16000,
      payment_fees: 1000,
      net_profit: 15000,
    }),
    month("2026-12", "2026-12-10", true, {
      orders: 2,
      revenue: 20000,
      profit: -2000,
      payment_fees: 500,
      net_profit: -2500,
      orders_without_shipping_cost: 1,
    }),
  ],
};

async function renderPage() {
  return render(await ProfitMonthlyPage({ params: Promise.resolve({ storeHandle: "tienda" }) }));
}

beforeEach(() => {
  mocks.data = DATA;
  mocks.flags = new Set(["profit_report"]);
  mocks.permissions = new Set(["analytics.read", "products.cost.read"]);
  mocks.calls = [];
  // Los primeros 10 días de noviembre: 2 pedidos, neta 5000.
  mocks.partial = report({ from: "2026-11-01", to: "2026-11-10", orders: 2, net_profit: 5000 });
  mocks.reportCalls = [];
});
afterEach(cleanup);

describe("Utilidad mes a mes", () => {
  it("sin permiso de costos o de analítica: 404 sin consultar", async () => {
    mocks.permissions = new Set(["analytics.read"]);
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    mocks.permissions = new Set(["products.cost.read"]);
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.calls).toHaveLength(0);
  });

  it("con Rentabilidad apagada: 404", async () => {
    mocks.flags = new Set();
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.calls).toHaveLength(0);
  });

  it("pide 12 meses de la tienda", async () => {
    await renderPage();
    expect(mocks.calls).toEqual([{ p_store_id: "s1", p_months: 12 }]);
  });

  it("tabla por mes con el mes en curso, meses sin pedidos y la comparación", async () => {
    await renderPage();
    const table = screen.getByRole("table");
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((h) => h.textContent);
    expect(headers).toEqual([
      "Mes",
      "Pedidos",
      "Ingresos",
      "Utilidad",
      "Comisiones",
      "Utilidad neta",
      "vs. mes anterior",
    ]);
    const oct = within(table).getByRole("row", { name: /octubre 2026/ });
    expect(oct.textContent).toContain("Sin pedidos");
    const nov = within(table).getByRole("row", { name: /noviembre 2026/ });
    expect(nov.textContent).toContain(m(15000));
    expect(nov.textContent).toContain("Sin datos en el periodo anterior");
    const dec = within(table).getByRole("row", { name: /diciembre 2026/ });
    expect(dec.textContent).toContain("(en curso)");
    // MM-017 A.4: contra los mismos 10 días de noviembre (neta 5000), no contra
    // noviembre completo.
    expect(dec.textContent).toContain("↓ −150 % vs. los mismos 10 días del mes anterior");
    expect(screen.getByText("Mes en curso: lleva 10 días.")).toBeTruthy();
  });

  it("la utilidad neta negativa lleva «−» y texto, no solo color", async () => {
    await renderPage();
    const dec = screen.getByRole("row", { name: /diciembre 2026/ });
    expect(dec.textContent).toContain(`−${m(2500)} (pérdida)`);
  });

  it("avisa de costos incompletos y las barras son decorativas", async () => {
    const { container } = await renderPage();
    expect(screen.getByText("Utilidad neta con pedidos de costos completos.")).toBeTruthy();
    const bars = container.querySelectorAll("svg[data-bar-width]");
    expect([...bars].map((b) => b.getAttribute("data-bar-width"))).toEqual(["0", "100", "17"]);
    expect(bars[0]!.closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("sin pedidos en ningún mes: estado vacío", async () => {
    mocks.data = { timezone: "UTC", months: [month("2026-12", "2026-12-10", true, {})] };
    await renderPage();
    expect(screen.getByText("Aún no hay pedidos pagados.")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("si la lectura falla: aviso de error y la página no se rompe", async () => {
    mocks.data = new Error("boom");
    await renderPage();
    expect(screen.getByRole("alert").textContent).toContain(
      "No se pudo cargar la utilidad mes a mes",
    );
    expect(screen.getByRole("heading", { name: "Utilidad mes a mes" })).toBeTruthy();
  });

  it("MM-017 A.4: el mes en curso pide los mismos días del mes anterior", async () => {
    await renderPage();
    expect(mocks.reportCalls).toEqual([
      { p_store_id: "s1", p_from: "2026-11-01", p_to: "2026-11-10" },
    ]);
    expect(screen.queryByText(/No se pudo comparar el mes en curso/)).toBeNull();
  });

  it("MM-017 A.4: si esa lectura falla, «—» en la celda y un aviso", async () => {
    mocks.partial = new Error("boom");
    await renderPage();
    const dec = screen.getByRole("row", { name: /diciembre 2026/ });
    expect(dec.lastElementChild!.textContent).toBe("—");
    expect(screen.getByText("No se pudo comparar el mes en curso.")).toBeTruthy();
    // El resto de la tabla sigue con su comparación normal.
    const nov = screen.getByRole("row", { name: /noviembre 2026/ });
    expect(nov.textContent).toContain("Sin datos en el periodo anterior");
  });

  it("MM-017 A.5: un mes sin pedidos no dice «↓ −100 %»; el siguiente, «Sin datos»", async () => {
    mocks.data = {
      timezone: "America/Mexico_City",
      months: [
        month("2026-09", "2026-09-30", false, { orders: 3, revenue: 30000, net_profit: 9000 }),
        month("2026-10", "2026-10-31", false, {}),
        month("2026-11", "2026-11-30", false, { orders: 1, revenue: 10000, net_profit: 3000 }),
      ],
    };
    await renderPage();
    const oct = screen.getByRole("row", { name: /octubre 2026/ });
    expect(oct.textContent).not.toMatch(/%/);
    expect(oct.lastElementChild!.textContent).toBe("—");
    const nov = screen.getByRole("row", { name: /noviembre 2026/ });
    expect(nov.textContent).toContain("Sin datos en el periodo anterior");
    expect(mocks.reportCalls).toHaveLength(0);
  });
});
