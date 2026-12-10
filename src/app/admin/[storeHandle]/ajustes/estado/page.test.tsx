// @vitest-environment jsdom
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  data: null as unknown,
  permissions: new Set<string>(),
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  warns: [] as unknown[][],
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
    store: { id: "s1", handle: "tienda", currency: "MXN", timezone: "America/Mexico_City" },
    orgRole: null,
    accessMode: "full",
    supportGrantId: null,
    permissions: mocks.permissions,
  }),
}));
vi.mock("@/server/supabase/server", () => ({ createSupabaseServerClient: async () => ({}) }));
vi.mock("@/server/db/rpc", () => ({
  callRpc: async (_: unknown, fn: string, args: Record<string, unknown>) => {
    mocks.calls.push({ fn, args });
    if (mocks.data instanceof Error) throw mocks.data;
    return mocks.data;
  },
}));
vi.mock("@/server/observability/logger", () => ({
  log: { warn: (...a: unknown[]) => mocks.warns.push(a), info: () => {}, error: () => {} },
}));

import IntegrationsStatusPage from "./page";

const account = (over: Record<string, unknown> = {}) => ({
  id: "a1",
  provider: "mercadopago",
  mode: "live",
  status: "active",
  display_name: "Mercado Pago",
  last_event_at: null,
  events_unprocessed: 0,
  events_failed: 0,
  oldest_unprocessed_seconds: null,
  ...over,
});
const api = (over: Record<string, unknown> = {}) => ({
  keys_active: 1,
  keys_revoked: 0,
  keys_never_used: 0,
  last_key_used_at: null,
  endpoints_active: 1,
  endpoints_inactive: 0,
  deliveries_7d: { delivered: 0, pending: 0, failed: 0, dead: 0 },
  deliveries_overdue: 0,
  last_delivered_at: null,
  ...over,
});

async function renderPage() {
  return render(
    await IntegrationsStatusPage({ params: Promise.resolve({ storeHandle: "tienda" }) }),
  );
}

function section(name: RegExp) {
  return screen.getByRole("heading", { name }).closest("li") as HTMLElement;
}

beforeEach(() => {
  mocks.permissions = new Set(["store.read", "payments.manage", "store.update"]);
  mocks.data = { payments: { accounts: [account()] }, api: api() };
  mocks.calls = [];
  mocks.warns = [];
});
afterEach(cleanup);

describe("Estado de integraciones", () => {
  it("sin payments.manage ni store.update: 404 sin consultar", async () => {
    mocks.permissions = new Set(["store.read"]);
    await expect(renderPage()).rejects.toThrow("NEXT_NOT_FOUND");
    expect(mocks.calls).toHaveLength(0);
  });

  it("consulta integrations_status de la tienda", async () => {
    await renderPage();
    expect(mocks.calls).toEqual([{ fn: "integrations_status", args: { p_store_id: "s1" } }]);
  });

  it("cada nivel con palabra y símbolo, detalle y enlace", async () => {
    mocks.data = {
      payments: {
        accounts: [
          account(),
          account({ id: "a2", provider: "stripe", display_name: "Stripe", events_failed: 2 }),
          account({
            id: "a3",
            provider: "manual",
            display_name: "Transferencia",
            status: "disabled",
          }),
          account({ id: "a4", provider: "fake", display_name: "Prueba", status: "error" }),
        ],
      },
      api: api({ deliveries_7d: { delivered: 0, pending: 1, failed: 0, dead: 1 } }),
    };
    await renderPage();

    const mp = section(/Mercado Pago: Funcionando/);
    expect(mp.dataset.level).toBe("ok");
    expect(mp.textContent).toContain("✓ Funcionando");
    expect(mp.textContent).toContain("Aún sin avisos.");
    expect(within(mp).getByRole("link", { name: "Ir a Pagos" }).getAttribute("href")).toBe(
      "/admin/tienda/ajustes/pagos",
    );

    const stripe = section(/Stripe: Atención/);
    expect(stripe.textContent).toContain("! Atención");
    expect(stripe.textContent).toContain("2 avisos con error.");

    expect(section(/Transferencia: Apagada/).textContent).toContain("○ Apagada");
    expect(section(/Prueba: Con error/).textContent).toContain("✕ Con error");

    const apiSection = section(/API pública: Atención/);
    expect(apiSection.textContent).toContain("1 entrega detenida o fallida.");
    expect(
      within(apiSection).getByRole("link", { name: "Ir a Integraciones" }).getAttribute("href"),
    ).toBe("/admin/tienda/ajustes/integraciones");
  });

  it("fechas en la zona de la tienda", async () => {
    mocks.data = {
      payments: { accounts: [account({ last_event_at: "2026-12-10T18:30:00Z" })] },
      api: null,
    };
    await renderPage();
    // 18:30 UTC = 12:30 en Ciudad de México.
    expect(section(/Mercado Pago/).textContent).toMatch(/Último aviso recibido: .*12:30/);
  });

  it("solo la sección que el rol puede ver", async () => {
    mocks.permissions = new Set(["store.read", "payments.manage"]);
    mocks.data = { payments: { accounts: [account()] }, api: null };
    await renderPage();
    expect(screen.queryByRole("heading", { name: /API pública/ })).toBeNull();
    expect(screen.getByRole("heading", { name: /Mercado Pago/ })).toBeTruthy();
  });

  it("API sin llaves: «Sin llaves» como apagada", async () => {
    mocks.data = { payments: null, api: api({ keys_active: 0 }) };
    await renderPage();
    expect(section(/API pública: Sin llaves/).dataset.level).toBe("apagada");
  });

  it("vacío: sin cuentas ni API", async () => {
    mocks.data = { payments: { accounts: [] }, api: null };
    await renderPage();
    expect(screen.getByText("Aún no hay integraciones conectadas.")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Integraciones" })).toBeNull();
  });

  it("si la lectura falla: aviso de error, registro y la página no se rompe", async () => {
    mocks.data = Object.assign(new Error("boom con datos"), { code: "57014" });
    await renderPage();
    expect(screen.getByRole("alert").textContent).toContain(
      "No se pudo cargar el estado de las integraciones",
    );
    expect(screen.getByRole("heading", { name: "Estado de integraciones" })).toBeTruthy();
    expect(mocks.warns).toHaveLength(1);
    expect(mocks.warns[0]![0]).toBe("integrations.status_failed");
    expect(JSON.stringify(mocks.warns[0]![1])).not.toContain("boom con datos");
  });

  it("una respuesta con forma inesperada cuenta como error", async () => {
    mocks.data = { payments: { accounts: [{ id: 1 }] }, api: null };
    await renderPage();
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("no tiene botones de acción", async () => {
    await renderPage();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  it("MM-018 A.2: solo una cuenta manual: «Pago manual: Activo», sin «Aún sin avisos»", async () => {
    mocks.data = {
      payments: { accounts: [account({ provider: "manual", display_name: "Transferencia" })] },
      api: null,
    };
    await renderPage();
    expect(section(/Pago manual: Activo/).textContent).toContain("✓ Funcionando");
    expect(screen.queryByText(/Aún sin avisos/)).toBeNull();
  });
});
