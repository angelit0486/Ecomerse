// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  flag: true,
  sealKey: true,
  permissions: new Set<string>(["store.update"]),
  tables: {} as Record<string, unknown[]>,
  queued: [] as string[],
  queuedFails: false,
  warns: [] as unknown[][],
  rpcCalls: [] as { fn: string; args: unknown }[],
}));

vi.mock("server-only", () => ({}));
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
vi.mock("@/server/webhooks/secrets", () => ({
  webhookSealKey: () => (mocks.sealKey ? Buffer.alloc(32) : null),
}));
vi.mock("@/server/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    rpc: async (fn: string, args: unknown) => {
      mocks.rpcCalls.push({ fn, args });
      if (fn === "webhook_deliveries_queued" && mocks.queuedFails) {
        return { data: null, error: Object.assign(new Error("timeout"), { code: "57014" }) };
      }
      return { data: fn === "webhook_deliveries_queued" ? mocks.queued : null, error: null };
    },
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        order: () => q,
        limit: () => q,
        then: (ok: (v: unknown) => unknown) => ok({ data: mocks.tables[table] ?? [], error: null }),
      };
      return q;
    },
  }),
}));
vi.mock("@/server/observability/logger", () => ({
  log: { warn: (...a: unknown[]) => mocks.warns.push(a), info: () => {}, error: () => {} },
}));
vi.mock("../../_shared/panel-flags", () => ({ panelFlagEnabled: async () => mocks.flag }));
vi.mock("./actions", () => ({
  createApiKey: async () => ({}),
  revokeApiKey: async () => ({}),
  createWebhookEndpoint: async () => ({}),
  setWebhookEndpointActive: async () => ({}),
  retryWebhookDelivery: async () => ({}),
  rotateWebhookSecret: async () => ({}),
}));

import IntegrationsPage from "./page";

const params = Promise.resolve({ storeHandle: "tienda" });

beforeEach(() => {
  mocks.flag = true;
  mocks.sealKey = true;
  mocks.permissions = new Set(["store.update"]);
  mocks.tables = {};
  mocks.queued = [];
  mocks.queuedFails = false;
  mocks.warns = [];
  mocks.rpcCalls = [];
});
afterEach(cleanup);

describe("Integraciones", () => {
  it("sin store.update o sin el interruptor: 404", async () => {
    mocks.permissions = new Set(["store.read"]);
    await expect(IntegrationsPage({ params })).rejects.toThrow("NEXT_NOT_FOUND");
    mocks.permissions = new Set(["store.update"]);
    mocks.flag = false;
    await expect(IntegrationsPage({ params })).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("estados vacíos y formularios", async () => {
    render(await IntegrationsPage({ params }));
    expect(screen.getByText("Todavía no tienes llaves.")).toBeTruthy();
    expect(screen.getByText("Todavía no tienes destinos.")).toBeTruthy();
    expect(screen.getByText(/Aún no hay entregas/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Crear llave" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Crear destino" })).toBeTruthy();
  });

  it("sin PAYMENT_CREDENTIALS_KEY lo dice por nombre y no ofrece crear destinos", async () => {
    mocks.sealKey = false;
    render(await IntegrationsPage({ params }));
    expect(screen.getByRole("status").textContent).toContain("PAYMENT_CREDENTIALS_KEY");
    expect(screen.queryByRole("button", { name: "Crear destino" })).toBeNull();
    expect(screen.getByRole("button", { name: "Crear llave" })).toBeTruthy();
  });

  it("muestra solo el prefijo de la llave y las entregas con reintento", async () => {
    mocks.tables = {
      store_api_keys: [
        {
          id: "k1",
          name: "ERP",
          key_prefix: "pruva_000000000000",
          scopes: ["orders:read"],
          created_at: "2026-12-01T10:00:00Z",
          last_used_at: null,
          revoked_at: null,
        },
      ],
      webhook_endpoints: [
        {
          id: "w1",
          url: "https://erp.ejemplo.com/h",
          events: ["order.paid"],
          active: true,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
      webhook_deliveries: [
        {
          id: "d1",
          endpoint_id: "w1",
          event_type: "order.paid",
          status: "dead",
          attempts: 6,
          next_attempt_at: "2026-12-01T10:00:00Z",
          response_status: 503,
          last_error: "http_503",
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
    };
    const { container } = render(await IntegrationsPage({ params }));
    expect(screen.getByText("pruva_000000000000_…")).toBeTruthy();
    expect(container.textContent).toContain("Pedidos (lectura)");
    expect(container.textContent).toContain("Sin entregar (agotó intentos)");
    expect(screen.getByRole("button", { name: "Reintentar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Revocar" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Rotar secreto" })).toBeTruthy();
    expect(container.textContent).toContain("X-Pruva-Event-Id");
  });

  it("una pendiente atascada más de 15 minutos se puede reintentar; una reciente no (MM-009)", async () => {
    const row = (id: string, next: string) => ({
      id,
      endpoint_id: "w1",
      event_type: "order.paid",
      status: "pending",
      attempts: 0,
      next_attempt_at: next,
      response_status: null,
      last_error: null,
      created_at: "2026-12-01T10:00:00Z",
    });
    mocks.tables = {
      webhook_endpoints: [
        {
          id: "w1",
          url: "https://erp.ejemplo.com/h",
          events: ["order.paid"],
          active: true,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
      webhook_deliveries: [row("d-vieja", "2020-01-01T00:00:00Z")],
    };
    const { container } = render(await IntegrationsPage({ params }));
    expect(screen.getAllByRole("button", { name: "Reintentar" })).toHaveLength(1);
    expect(container.textContent).toContain(
      "Detenida: se reintentará al reactivar los webhooks o en el ajuste diario.",
    );
    mocks.tables.webhook_deliveries = [row("d-nueva", new Date(Date.now() + 60_000).toISOString())];
    cleanup();
    const again = render(await IntegrationsPage({ params }));
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
    expect(again.container.textContent).not.toContain("Detenida");
  });

  it("con el destino pausado, una entrega detenida se explica y no se ofrece reintentar (MM-013)", async () => {
    mocks.tables = {
      webhook_endpoints: [
        {
          id: "w1",
          url: "https://erp.ejemplo.com/h",
          events: ["order.paid"],
          active: false,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
      webhook_deliveries: [
        {
          id: "d1",
          endpoint_id: "w1",
          event_type: "order.paid",
          status: "pending",
          attempts: 0,
          next_attempt_at: "2020-01-01T00:00:00Z",
          response_status: null,
          last_error: null,
          created_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "d2",
          endpoint_id: "w1",
          event_type: "order.paid",
          status: "dead",
          attempts: 6,
          next_attempt_at: "2020-01-01T00:00:00Z",
          response_status: 503,
          last_error: "http_503",
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
    };
    const { container } = render(await IntegrationsPage({ params }));
    expect(container.textContent).toContain(
      "Detenida: se reintentará al reactivar los webhooks o en el ajuste diario.",
    );
    expect(screen.queryByRole("button", { name: "Reintentar" })).toBeNull();
  });

  it("sin PAYMENT_CREDENTIALS_KEY no se ofrece rotar el secreto", async () => {
    mocks.sealKey = false;
    mocks.tables = {
      webhook_endpoints: [
        {
          id: "w1",
          url: "https://erp.ejemplo.com/h",
          events: ["order.paid"],
          active: true,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
    };
    render(await IntegrationsPage({ params }));
    expect(screen.queryByRole("button", { name: "Rotar secreto" })).toBeNull();
  });

  it("una pendiente vencida con job esperando dice «En cola», no «Detenida» (MM-015)", async () => {
    const row = (id: string) => ({
      id,
      endpoint_id: "w1",
      event_type: "order.paid",
      status: "pending",
      attempts: 0,
      next_attempt_at: "2020-01-01T00:00:00Z",
      response_status: null,
      last_error: null,
      created_at: "2026-12-01T10:00:00Z",
    });
    mocks.tables = {
      webhook_endpoints: [
        {
          id: "w1",
          url: "https://erp.ejemplo.com/h",
          events: ["order.paid"],
          active: true,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
      webhook_deliveries: [row("d-cola"), row("d-detenida")],
    };
    mocks.queued = ["d-cola"];
    const { container } = render(await IntegrationsPage({ params }));
    expect(mocks.rpcCalls).toEqual([
      {
        fn: "webhook_deliveries_queued",
        args: { p_store_id: "s1", p_ids: ["d-cola", "d-detenida"] },
      },
    ]);
    const rows = Array.from(container.querySelectorAll("tbody tr")).filter((tr) =>
      tr.textContent?.includes("erp.ejemplo.com"),
    );
    const text = rows.map((r) => r.textContent ?? "").join("|");
    expect(text).toContain("En cola: se enviará en la próxima corrida de tareas.");
    expect(text.match(/Detenida:/g)).toHaveLength(1);
    // Solo la detenida ofrece reintento: la que está en cola ya se va a enviar.
    expect(screen.getAllByRole("button", { name: "Reintentar" })).toHaveLength(1);
  });

  it("sin pendientes vencidas no consulta la cola", async () => {
    render(await IntegrationsPage({ params }));
    expect(mocks.rpcCalls).toEqual([]);
  });

  it("si falla la consulta de la cola, la página se dibuja con un aviso (MM-017)", async () => {
    mocks.queuedFails = true;
    mocks.tables = {
      store_api_keys: [
        {
          id: "k1",
          name: "ERP",
          key_prefix: "pruva_ab12",
          scopes: ["orders:read"],
          created_at: "2026-12-01T10:00:00Z",
          last_used_at: null,
          revoked_at: null,
        },
      ],
      webhook_endpoints: [
        {
          id: "w1",
          url: "https://erp.ejemplo.com/h",
          events: ["order.paid"],
          active: true,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
      webhook_deliveries: [
        {
          id: "d1",
          endpoint_id: "w1",
          event_type: "order.paid",
          status: "pending",
          attempts: 0,
          next_attempt_at: "2020-01-01T00:00:00Z",
          response_status: null,
          last_error: null,
          created_at: "2026-12-01T10:00:00Z",
        },
      ],
    };
    const { container } = render(await IntegrationsPage({ params }));
    expect(screen.getByText(/No se pudo comprobar la cola de envíos/)).toBeTruthy();
    expect(container.textContent).toContain("ERP");
    expect(container.textContent).toContain("erp.ejemplo.com");
    expect(container.textContent).not.toContain("Detenida:");
    expect(container.textContent).not.toContain("En cola:");
    expect(screen.queryAllByRole("button", { name: "Reintentar" })).toHaveLength(0);
    expect(mocks.warns).toEqual([
      ["integrations.queued_check_failed", { error_name: "Error", error_code: "57014" }],
    ]);
  });

  it("enlaza al estado de integraciones (MM-017)", async () => {
    render(await IntegrationsPage({ params }));
    expect(screen.getByRole("link", { name: "Estado de integraciones" }).getAttribute("href")).toBe(
      "/admin/tienda/ajustes/estado",
    );
  });
});
