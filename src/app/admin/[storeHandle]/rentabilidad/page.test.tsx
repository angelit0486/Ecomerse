// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { formatMoney } from "@/lib/money/format";
import type { ProfitReportInput as ProfitReport } from "@/lib/profit/report";

const mocks = vi.hoisted(() => ({
  report: null as unknown,
  // MM-014 B1: el reporte del periodo anterior (por defecto la lectura falla).
  previous: undefined as unknown,
  previousCalls: [] as unknown[],
  safety: null as unknown,
  safetyFlag: false,
  realFeesFlag: false,
  channelFlag: false,
  // MM-015 B2: productos con pérdida o margen bajo (un Error simula el fallo).
  atRisk: null as unknown,
  atRiskCalls: [] as unknown[],
  permissions: new Set<string>(),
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
  callRpc: async (
    _: unknown,
    fn: string,
    args: { p_from?: string | null; p_to?: string | null },
  ) => {
    if (fn === "profit_products_at_risk") {
      mocks.atRiskCalls.push(args);
      if (mocks.atRisk instanceof Error) throw mocks.atRisk;
      return mocks.atRisk;
    }
    if (fn === "profit_report" && args?.p_from) {
      mocks.previousCalls.push(args);
      if (mocks.previous === undefined) throw new Error("sin periodo anterior en la prueba");
      return mocks.previous;
    }
    if (fn !== "safety_margin_report") return mocks.report;
    if (mocks.safety instanceof Error) throw mocks.safety;
    return mocks.safety;
  },
}));
vi.mock("../_shared/panel-flags", () => ({
  panelFlagEnabled: async (_: unknown, __: string, key: string) =>
    key === "safety_margin"
      ? mocks.safetyFlag
      : key === "real_payment_fees"
        ? mocks.realFeesFlag
        : key === "profit_by_channel"
          ? mocks.channelFlag
          : true,
}));
vi.mock("./actions", () => ({
  saveProfitFee: async () => ({}),
  saveShippingCost: async () => ({}),
  saveSafetyMargin: async () => ({}),
  reactivateSafetyProduct: async () => ({}),
}));

import ProfitPage from "./page";

const READER = ["analytics.read", "products.cost.read", "orders.read"];
const EDITOR = [...READER, "products.read", "products.update"];

const base: ProfitReport = {
  from: "2026-03-01",
  to: "2026-03-30",
  orders: 2,
  cancelled_orders: 0,
  revenue: 100000,
  revenue_without_cost: 0,
  cost: 40000,
  other_refunds: 0,
  profit: 60000,
  units_without_cost: 0,
  units_current_cost: 0,
  shipping_charged: 0,
  tax: 0,
  products: [],
  order_rows: [
    {
      order_id: "0191f3a0-0000-7000-8000-000000000001",
      number: "#1001",
      paid_at: "2026-03-10T18:00:00+00:00",
      revenue: 100000,
      cost: 40000,
      other_refunds: 0,
      profit: 60000,
    },
  ],
};

const m = (cents: number) => formatMoney(cents, "MXN");

async function renderPage(report: ProfitReport, permissions = EDITOR, csv?: string) {
  mocks.report = report;
  mocks.permissions = new Set(permissions);
  const ui = await ProfitPage({
    params: Promise.resolve({ storeHandle: "tienda" }),
    searchParams: Promise.resolve(csv ? { csv } : {}),
  });
  return render(ui);
}

/** Tarjeta de resumen por su título (`<dt>`), o null si no está. */
function card(title: string): HTMLElement | null {
  const dt = screen.queryAllByText(title, { selector: "dt" })[0];
  return dt ? dt.parentElement : null;
}

function orderRow(number: string): HTMLElement {
  return screen.getByRole("row", { name: new RegExp(number) });
}

beforeEach(() => {
  mocks.report = null;
  mocks.previous = undefined;
  mocks.previousCalls = [];
  mocks.safety = null;
  mocks.safetyFlag = false;
  mocks.realFeesFlag = false;
  mocks.channelFlag = false;
  mocks.atRisk = {
    from: "2026-01-30",
    to: "2026-02-28",
    low_margin_bps: 1000,
    products: [],
    products_at_risk: 0,
    products_without_cost: 0,
    without_cost: [],
  };
  mocks.atRiskCalls = [];
});
afterEach(cleanup);

describe("Rentabilidad sin costos capturados", () => {
  const none: ProfitReport = {
    ...base,
    revenue: 100000,
    revenue_without_cost: 100000,
    cost: 0,
    other_refunds: 5000,
    profit: -5000,
    units_without_cost: 4,
    order_rows: [{ ...base.order_rows[0]!, cost: 0, other_refunds: 5000, profit: null }],
  };

  it("no muestra Utilidad ni Margen como tarjeta; sí el aviso y la venta", async () => {
    await renderPage(none);
    expect(card("Utilidad")).toBeNull();
    expect(card("Margen")).toBeNull();
    expect(card("Costo de lo vendido")).toBeNull();
    expect(card("Venta de productos")!.textContent).toContain(m(100000));
    const status = screen.getByRole("status");
    expect(status.textContent).toMatch(/Todavía no se puede calcular tu utilidad/);
    expect(status.textContent).toMatch(/Ningún producto vendido/);
    // Ni utilidad en $0 ni negativa por reembolsos en ninguna parte de la cuenta.
    const como = screen.getByRole("region", { name: "Cómo sale la cuenta" });
    expect(como.textContent).not.toContain(m(-5000));
    expect(como.textContent).not.toContain(m(0));
    expect(within(como).queryByText("Utilidad")).toBeNull();
  });

  it("con permiso de editar productos enlaza a la lista; sin él, solo el texto", async () => {
    await renderPage(none);
    const link = within(screen.getByRole("status")).getByRole("link");
    expect(link.getAttribute("href")).toBe("/admin/tienda/productos");
    cleanup();
    await renderPage(none, READER);
    expect(within(screen.getByRole("status")).queryByRole("link")).toBeNull();
  });

  it("pedido sin costo: la columna Costo dice «Sin costo», no $0", async () => {
    await renderPage(none);
    const row = orderRow("#1001");
    expect(row.textContent).toContain("Sin costo");
    expect(row.textContent).not.toContain(m(0));
  });
});

describe("Rentabilidad con costos parciales", () => {
  const partial: ProfitReport = {
    ...base,
    revenue: 100000,
    revenue_without_cost: 38000,
    cost: 30000,
    profit: 32000,
    units_without_cost: 3,
    order_rows: [
      { ...base.order_rows[0]!, cost: 30000, profit: null },
      {
        ...base.order_rows[0]!,
        order_id: "0191f3a0-0000-7000-8000-000000000002",
        number: "#1002",
        cost: 0,
        profit: null,
      },
    ],
  };

  it("la tarjeta Utilidad dice qué porcentaje de la venta cubre", async () => {
    await renderPage(partial);
    const utilidad = card("Utilidad")!;
    expect(utilidad.textContent).toContain(m(32000));
    expect(utilidad.textContent).toContain(
      "Calculada sobre el 62 % de tus ventas; el resto no tiene costo.",
    );
  });

  it("el aviso de unidades sin costo sube arriba de las tarjetas", async () => {
    await renderPage(partial);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("3 unidades vendidas no tienen costo capturado");
    const cards = card("Utilidad")!;
    // El aviso va antes que las tarjetas en el documento…
    expect(status.compareDocumentPosition(cards) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // …y no se repite en la lista gris del final.
    expect(screen.getAllByText(/3 unidades vendidas no tienen costo/)).toHaveLength(1);
  });

  it("pedido con costo parcial dice «Incompleto»; sin costo, «Sin costo»", async () => {
    await renderPage(partial);
    expect(orderRow("#1001").textContent).toContain("Incompleto");
    expect(orderRow("#1001").textContent).not.toContain(m(30000));
    expect(orderRow("#1002").textContent).toContain("Sin costo");
  });
});

describe("Rentabilidad con todos los costos", () => {
  it("queda igual: utilidad, margen y costo por pedido normales, sin aviso", async () => {
    await renderPage(base);
    expect(card("Utilidad")!.textContent).toBe(`Utilidad${m(60000)}`);
    expect(card("Margen")!.textContent).toContain("60.0 %");
    expect(card("Costo de lo vendido")!.textContent).toContain(m(40000));
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.queryByText(/Calculada sobre el/)).toBeNull();
    expect(orderRow("#1001").textContent).toContain(m(40000));
  });
});

describe("Utilidad neta (MM-005)", () => {
  const net: ProfitReport = {
    ...base,
    payment_fee_configured: true,
    payment_fee_bps: 360,
    payment_fee_fixed: 400,
    payment_fees: 3058,
    shipping_charged_net: 20000,
    shipping_cost: 12000,
    orders_without_shipping_cost: 2,
    net_profit: 6503,
    net_profit_complete: false,
    order_rows: [
      { ...base.order_rows[0]!, payment_fee: 1178, shipping_cost: 9000, net_profit: 4443 },
      {
        ...base.order_rows[0]!,
        order_id: "0191f3a0-0000-7000-8000-000000000002",
        number: "#1002",
        payment_fee: 940,
        shipping_cost: null,
        net_profit: null,
      },
    ],
  };

  it("muestra comisiones estimadas, envío real y utilidad neta", async () => {
    await renderPage(net);
    expect(card("Comisiones (estimadas)")!.textContent).toContain(m(3058));
    expect(card("Comisiones (estimadas)")!.textContent).toContain(`3.6 % + ${m(400)} por pago.`);
    expect(card("Envío (costo real)")!.textContent).toContain(m(12000));
    expect(card("Envío (costo real)")!.textContent).toContain(`Cobraste ${m(20000)}`);
    expect(card("Utilidad neta")!.textContent).toContain(m(6503));
    expect(card("Utilidad neta")!.textContent).toContain("Incompleta");
  });

  it("avisa cuántos pedidos no tienen costo de envío, con enlace a pedidos", async () => {
    await renderPage(net);
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Faltan 2 pedidos sin costo de envío");
    expect(within(status).getByRole("link").getAttribute("href")).toBe("/admin/tienda/pedidos");
  });

  it("por pedido: neta capturada o «Falta envío», nunca un $0 inventado", async () => {
    await renderPage(net);
    expect(orderRow("#1001").textContent).toContain(m(4443));
    expect(orderRow("#1002").textContent).toContain("Falta envío");
  });

  it("sin configurar la comisión lo dice, y completa no lleva aviso", async () => {
    await renderPage({ ...base, net_profit: 60000, net_profit_complete: true });
    expect(card("Comisiones (estimadas)")!.textContent).toContain("Sin configurar");
    expect(card("Utilidad neta")!.textContent).toBe(`Utilidad neta${m(60000)}`);
    expect(screen.queryByText(/sin costo de envío/)).toBeNull();
  });

  it("comisión real (MM-008): dice cuántos pagos son reales y cuántos estimados", async () => {
    mocks.realFeesFlag = true;
    await renderPage({
      ...net,
      payment_fees: 2240,
      payment_fees_actual: 1300,
      payments_with_actual_fee: 2,
      payments_with_estimated_fee: 1,
    });
    const c = card("Comisiones")!;
    expect(c.textContent).toContain(m(2240));
    expect(c.textContent).toContain("2 de 3 pagos con comisión real; el resto, estimada.");
    expect(c.textContent).toContain(`Estimada: 3.6 % + ${m(400)} por pago.`);
    expect(screen.queryByText("Comisiones (estimadas)")).toBeNull();
  });

  it("comisión real sin estimada configurada: el aviso de «sin configurar» sigue", async () => {
    mocks.realFeesFlag = true;
    await renderPage({
      ...base,
      payments_with_actual_fee: 1,
      payments_with_estimated_fee: 1,
    });
    const c = card("Comisiones")!;
    expect(c.textContent).toContain("1 de 2 pagos con comisión real; el resto, estimada.");
    expect(c.textContent).toContain("Sin configurar");
  });

  it("todas reales: no hace falta hablar de la estimada", async () => {
    mocks.realFeesFlag = true;
    await renderPage({ ...base, payments_with_actual_fee: 2, payments_with_estimated_fee: 0 });
    const c = card("Comisiones")!;
    expect(c.textContent).toContain("Los 2 pagos tienen la comisión real del procesador.");
    expect(c.textContent).not.toContain("Sin configurar");
  });

  it("sin el interruptor, la tarjeta queda como antes aunque lleguen las claves", async () => {
    await renderPage({ ...net, payments_with_actual_fee: 2, payments_with_estimated_fee: 1 });
    expect(card("Comisiones (estimadas)")!.textContent).not.toContain("comisión real");
  });

  it("el formulario de comisión solo aparece con permiso de ajustes de la tienda", async () => {
    await renderPage(net, [...READER, "store.update"]);
    const form = screen.getByRole("form", { name: "Comisión de tu medio de pago" });
    expect((within(form).getByLabelText(/Porcentaje/) as HTMLInputElement).value).toBe("3.6");
    expect((within(form).getByLabelText(/Monto fijo/) as HTMLInputElement).value).toBe("4.00");
    cleanup();
    await renderPage(net, READER);
    expect(screen.queryByRole("form", { name: "Comisión de tu medio de pago" })).toBeNull();
  });
});

describe("Utilidad neta consistente (MM-007)", () => {
  it("las tarjetas muestran los totales de los pedidos incluidos en la neta", async () => {
    await renderPage({
      ...base,
      orders: 3,
      profit: 11621,
      payment_fee_configured: true,
      payment_fee_bps: 360,
      payment_fee_fixed: 400,
      payment_fees: 3058,
      shipping_charged_net: 20000,
      shipping_cost: 12000,
      orders_without_shipping_cost: 1,
      net_profit: 6503,
      net_profit_complete: false,
      net_profit_basis: {
        orders: 2,
        profit: 5621,
        payment_fees: 2118,
        shipping_cost: 12000,
        shipping_charged_net: 15000,
      },
    });
    const neta = screen.getByRole("region", { name: "Utilidad neta" });
    expect(within(neta).getByText(m(2118))).toBeTruthy();
    expect(within(neta).queryByText(m(3058))).toBeNull();
    expect(within(neta).getByText(`Cobraste ${m(15000)} de envío, sin impuesto.`)).toBeTruthy();
    expect(within(neta).getByText(m(6503))).toBeTruthy();
    expect(
      within(neta).getByText(/De los 2 pedidos incluidos en la utilidad neta\./).textContent,
    ).toContain(m(5621));
    expect(
      within(neta).getByText("Incompleta: solo suma los pedidos con todos sus costos capturados."),
    ).toBeTruthy();
  });

  it("avisa de los pedidos con productos sin costo", async () => {
    await renderPage({
      ...base,
      orders_without_product_cost: 1,
      net_profit_complete: false,
      net_profit_basis: {
        orders: 0,
        profit: 0,
        payment_fees: 0,
        shipping_cost: 0,
        shipping_charged_net: 0,
      },
    });
    expect(
      screen.getByText(
        "1 pedido tiene productos sin costo capturado: no entra en la utilidad neta.",
      ),
    ).toBeTruthy();
  });
});

describe("Margen de seguridad (MM-006)", () => {
  const safety = {
    configured: true,
    min_margin_bps: 2000,
    auto_pause: true,
    items: [
      {
        id: "pause-1",
        product_id: "0191f3a0-0000-7000-8000-0000000000aa",
        variant_id: "0191f3a0-0000-7000-8000-0000000000bb",
        product_title: "Taza térmica",
        product_status: "draft",
        sku: "TZ-1",
        reason: "cost_up",
        action: "paused",
        unit_cost: 8600,
        price: 10000,
        price_net: 10000,
        margin_bps: 1400,
        min_margin_bps: 2000,
        paused_at: "2026-12-09T08:00:00Z",
      },
    ],
    variants_without_cost: 2,
  };
  const ALL = [...EDITOR, "store.update", "products.publish"];

  it("sin el interruptor no aparece la sección ni se consulta", async () => {
    mocks.safety = new Error("no debería llamarse");
    await renderPage(base, ALL);
    expect(screen.queryByRole("heading", { name: "Margen de seguridad" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Margen de seguridad" })).toBeNull();
  });

  it("con el interruptor: formulario, lista con costo, precio, margen y Reactivar", async () => {
    mocks.safetyFlag = true;
    mocks.safety = safety;
    await renderPage(base, ALL);
    expect(screen.getByRole("heading", { name: "Margen de seguridad" })).toBeTruthy();
    expect(screen.getByRole("form", { name: "Margen de seguridad" })).toBeTruthy();
    const row = screen.getByRole("row", { name: /Taza térmica/ });
    expect(within(row).getByText(m(8600))).toBeTruthy();
    expect(within(row).getByText(m(10000))).toBeTruthy();
    expect(within(row).getByText("Subió el costo")).toBeTruthy();
    expect(within(row).getByText("Pausado")).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Reactivar Taza térmica" })).toBeTruthy();
    expect(screen.getByText(/2 variantes a la venta no tienen costo capturado/)).toBeTruthy();
  });

  it("sin products.publish no hay botón Reactivar; sin store.update no hay formulario", async () => {
    mocks.safetyFlag = true;
    mocks.safety = safety;
    await renderPage(base, EDITOR);
    expect(screen.getByRole("row", { name: /Taza térmica/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Reactivar/ })).toBeNull();
    expect(screen.queryByRole("form", { name: "Margen de seguridad" })).toBeNull();
    expect(screen.getByText(/Margen mínimo: 20 %, con pausa automática/)).toBeTruthy();
  });

  it("vacío: dice que no hay productos bajo el mínimo", async () => {
    mocks.safetyFlag = true;
    mocks.safety = { ...safety, items: [], variants_without_cost: 0 };
    await renderPage(base, ALL);
    expect(screen.getByText(/Ninguno: todos los productos revisados/)).toBeTruthy();
  });

  it("si la lectura falla lo dice, sin lista vacía engañosa", async () => {
    mocks.safetyFlag = true;
    mocks.safety = new Error("timeout");
    await renderPage(base, ALL);
    expect(screen.getByRole("alert").textContent).toMatch(/No pudimos cargar el margen/);
    expect(screen.queryByText(/Ninguno/)).toBeNull();
  });
});

describe("Enlace a utilidad por canal (MM-009)", () => {
  it("sin el interruptor no aparece", async () => {
    await renderPage(base);
    expect(screen.queryByRole("link", { name: "Ver utilidad por canal" })).toBeNull();
  });

  it("con el interruptor lleva a la página de canales", async () => {
    mocks.channelFlag = true;
    await renderPage(base);
    expect(screen.getByRole("link", { name: "Ver utilidad por canal" }).getAttribute("href")).toBe(
      "/admin/tienda/rentabilidad/canales",
    );
  });
});

describe("Descarga CSV (MM-013)", () => {
  it("el botón baja la vista por pedido con el rango que se ve", async () => {
    await renderPage(base);
    const href = screen.getByRole("link", { name: "Descargar CSV" }).getAttribute("href");
    expect(href).toBe(
      `/admin/tienda/rentabilidad/exportar?desde=${base.from.slice(0, 10)}&hasta=${base.to.slice(0, 10)}&vista=pedidos`,
    );
  });

  it("explica cuando el periodo tiene demasiados pedidos", async () => {
    await renderPage(base, EDITOR, "muchas");
    expect(screen.getByRole("alert").textContent).toContain("periodo más corto");
  });
});

describe("Comparación con el periodo anterior (MM-014 B1)", () => {
  const card = (title: string) => screen.getAllByText(title, { selector: "dt" })[0]!.parentElement!;

  it("pide los mismos 30 días justo antes y compara con flecha y texto", async () => {
    mocks.previous = {
      ...base,
      from: "2026-01-30",
      to: "2026-02-28",
      revenue: 80000,
      profit: 50000,
      net_profit: 50000,
    };
    await renderPage({ ...base, net_profit: 60000 });
    expect(mocks.previousCalls).toEqual([
      expect.objectContaining({ p_from: "2026-01-30", p_to: "2026-02-28" }),
    ]);
    expect(card("Venta de productos").textContent).toContain("↑ +25 % vs. periodo anterior");
    expect(card("Utilidad").textContent).toContain("↑ +20 % vs. periodo anterior");
    expect(card("Utilidad neta").textContent).toContain("↑ +20 % vs. periodo anterior");
    expect(screen.queryByText("Comparación con pedidos de costos completos")).toBeNull();
  });

  it("anterior negativo: diferencia en dinero, sin porcentaje", async () => {
    mocks.previous = { ...base, profit: -10000, net_profit: -10000 };
    await renderPage(base);
    expect(card("Utilidad").textContent).toContain(`↑ +${m(70000)} vs. periodo anterior`);
    expect(card("Utilidad").textContent).not.toContain("%");
  });

  it("sin pedidos en el anterior lo dice", async () => {
    mocks.previous = { ...base, orders: 0, revenue: 0, profit: 0, net_profit: 0 };
    await renderPage(base);
    expect(card("Venta de productos").textContent).toContain("Sin datos en el periodo anterior");
  });

  it("costos incompletos en alguno de los dos: nota en la utilidad", async () => {
    mocks.previous = { ...base, profit: 50000, orders_without_shipping_cost: 1 };
    await renderPage(base);
    expect(card("Utilidad").textContent).toContain("Comparación con pedidos de costos completos");
    expect(card("Venta de productos").textContent).not.toContain("costos completos");
  });

  it("si el periodo anterior no carga, lo dice y no compara contra cero", async () => {
    await renderPage(base);
    expect(screen.getByText("No se pudo cargar el periodo anterior para comparar.")).toBeTruthy();
    expect(card("Utilidad").textContent).not.toContain("vs. periodo anterior");
  });
});

describe("Productos con pérdida o margen bajo (MM-015 B2)", () => {
  const atRisk = {
    from: "2026-01-30",
    to: "2026-02-28",
    low_margin_bps: 1000,
    products: [
      {
        product_id: "p-perdida",
        title: "Perdida",
        units: 3,
        revenue: 30000,
        cost: 36000,
        profit: -6000,
        margin_bps: -2000,
      },
      {
        product_id: "p-justo",
        title: "Justo",
        units: 1,
        revenue: 10000,
        cost: 9500,
        profit: 500,
        margin_bps: 500,
      },
    ],
    products_at_risk: 2,
    products_without_cost: 1,
    without_cost: [{ product_id: "p-sincosto", title: "Sincosto", units: 1 }],
  };
  const section = () =>
    screen.getByRole("heading", { name: "Productos con pérdida o margen bajo" }).parentElement!;

  it("pide el mismo rango del reporte y lista la pérdida primero con su ficha", async () => {
    mocks.atRisk = atRisk;
    await renderPage(base);
    expect(mocks.atRiskCalls).toEqual([
      expect.objectContaining({ p_from: base.from, p_to: base.to }),
    ]);
    const rows = within(section()).getAllByRole("row").slice(1);
    expect(rows[0]!.textContent).toContain("Perdida");
    expect(rows[0]!.textContent).toContain("−20 %");
    expect(rows[1]!.textContent).toContain("5 %");
    expect(within(section()).getByRole("link", { name: "Perdida" }).getAttribute("href")).toBe(
      "/admin/tienda/productos/p-perdida",
    );
    expect(within(section()).getByText("1 producto sin costo capturado")).toBeTruthy();
    expect(within(section()).getByRole("link", { name: "Sincosto" }).getAttribute("href")).toBe(
      "/admin/tienda/productos/p-sincosto",
    );
  });

  it("sin productos en riesgo lo dice", async () => {
    await renderPage(base);
    expect(within(section()).getByText(/Ningún producto con costo capturado/)).toBeTruthy();
  });

  it("si la lectura falla, la sección lo dice y el reporte sigue", async () => {
    mocks.atRisk = new Error("falla");
    await renderPage(base);
    expect(within(section()).getByRole("status").textContent).toContain(
      "No pudimos revisar qué productos pierden dinero.",
    );
    expect(card("Utilidad")).not.toBeNull();
  });
});
