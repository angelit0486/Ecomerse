import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Secrets from "@/server/webhooks/secrets";

import type * as ActionState from "../../_shared/action-state";

const mocks = vi.hoisted(() => ({
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  fail: null as unknown,
  key: null as Buffer | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/db/rpc", () => ({
  callRpc: async (_: unknown, fn: string, args: Record<string, unknown>) => {
    if (mocks.fail) throw mocks.fail;
    mocks.calls.push({ fn, args });
    return null;
  },
}));
vi.mock("@/server/webhooks/secrets", async (importOriginal) => {
  const real = await importOriginal<typeof Secrets>();
  return { ...real, webhookSealKey: () => mocks.key };
});
vi.mock("../../_shared/action-state", async (importOriginal) => {
  const real = await importOriginal<typeof ActionState>();
  return { ...real, storeClient: async () => ({ supabase: {}, storeId: "s1", ctx: {} }) };
});

const { AppError } = await import("@/server/errors");
const { hashApiKey } = await import("@/server/public-api/keys");
const { open } = await import("@/server/security/secret-box");
const actions = await import("./actions");

const form = (entries: [string, string][]) => {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
};

beforeEach(() => {
  mocks.calls = [];
  mocks.fail = null;
  mocks.key = Buffer.alloc(32, 3);
});

describe("llaves", () => {
  it("la base recibe prefijo y hash; la llave se devuelve una vez", async () => {
    const r = await actions.createApiKey(
      "tienda",
      {},
      form([
        ["name", "ERP"],
        ["scopes", "orders:read"],
        ["scopes", "inventory:read"],
      ]),
    );
    expect(r.ok).toBe(true);
    expect(r.reveal).toMatch(/^pruva_[0-9a-f]{12}_/);
    const call = mocks.calls[0]!;
    expect(call.fn).toBe("api_key_create");
    expect(call.args).toEqual({
      p_store_id: "s1",
      p_name: "ERP",
      p_scopes: ["orders:read", "inventory:read"],
      p_prefix: r.reveal!.slice(0, 18),
      p_hash: hashApiKey(r.reveal!),
    });
    expect(JSON.stringify(call.args)).not.toContain(r.reveal!);
  });
  it("valida antes de llamar", async () => {
    const r = await actions.createApiKey("tienda", {}, form([["name", "ERP"]]));
    expect(r.fields?.scopes).toBeDefined();
    expect(mocks.calls).toEqual([]);
  });
  it("tope de 10 llaves con mensaje claro", async () => {
    mocks.fail = new AppError("validation_failed", undefined, { fields: { limit: "invalid" } });
    const r = await actions.createApiKey(
      "tienda",
      {},
      form([
        ["name", "ERP"],
        ["scopes", "orders:read"],
      ]),
    );
    expect(r.error).toContain("10 llaves");
    expect(r.reveal).toBeUndefined();
  });
  it("sin permiso: error de la base, sin llave", async () => {
    mocks.fail = new AppError("forbidden");
    const r = await actions.createApiKey(
      "tienda",
      {},
      form([
        ["name", "ERP"],
        ["scopes", "orders:read"],
      ]),
    );
    expect(r.ok).toBeUndefined();
    expect(r.reveal).toBeUndefined();
  });
  it("revocar", async () => {
    const r = await actions.revokeApiKey("tienda", "k1", {});
    expect(r.ok).toBe(true);
    expect(mocks.calls).toEqual([
      { fn: "api_key_revoke", args: { p_store_id: "s1", p_key_id: "k1" } },
    ]);
  });
});

describe("destinos", () => {
  it("el secreto va cifrado y atado al id del destino", async () => {
    const r = await actions.createWebhookEndpoint(
      "tienda",
      {},
      form([
        ["url", "https://erp.ejemplo.com/h"],
        ["events", "order.paid"],
      ]),
    );
    expect(r.ok).toBe(true);
    expect(r.reveal).toMatch(/^whsec_/);
    const args = mocks.calls[0]!.args;
    expect(args.p_url).toBe("https://erp.ejemplo.com/h");
    expect(args.p_secret_ciphertext).toMatch(/^v1\./);
    expect(open(mocks.key!, args.p_secret_ciphertext as string, args.p_id as string)).toBe(
      r.reveal,
    );
  });
  it("sin PAYMENT_CREDENTIALS_KEY: no crea y lo dice por nombre", async () => {
    mocks.key = null;
    const r = await actions.createWebhookEndpoint(
      "tienda",
      {},
      form([
        ["url", "https://erp.ejemplo.com/h"],
        ["events", "order.paid"],
      ]),
    );
    expect(r.error).toContain("PAYMENT_CREDENTIALS_KEY");
    expect(mocks.calls).toEqual([]);
  });
  it("rechaza direcciones internas antes de llamar", async () => {
    const r = await actions.createWebhookEndpoint(
      "tienda",
      {},
      form([
        ["url", "https://127.0.0.1/h"],
        ["events", "order.paid"],
      ]),
    );
    expect(r.fields?.url).toBeDefined();
    expect(mocks.calls).toEqual([]);
  });
  it("pausar y reintentar", async () => {
    await actions.setWebhookEndpointActive("tienda", "w1", false, {});
    await actions.retryWebhookDelivery("tienda", "d1", {});
    expect(mocks.calls).toEqual([
      {
        fn: "webhook_endpoint_set_active",
        args: { p_store_id: "s1", p_endpoint_id: "w1", p_active: false },
      },
      { fn: "webhook_delivery_retry", args: { p_store_id: "s1", p_delivery_id: "d1" } },
    ]);
  });
  it("rotar el secreto: nuevo, cifrado con el id del destino y mostrado una vez (MM-009)", async () => {
    const ep = "0191f3a0-0000-7000-8000-0000000000e1";
    const r = await actions.rotateWebhookSecret("tienda", ep, {});
    expect(r.ok).toBe(true);
    expect(r.reveal).toMatch(/^whsec_/);
    const call = mocks.calls[0]!;
    expect(call.fn).toBe("webhook_endpoint_rotate_secret");
    expect(call.args.p_store_id).toBe("s1");
    expect(call.args.p_endpoint_id).toBe(ep);
    expect(JSON.stringify(call.args)).not.toContain(r.reveal!);
    expect(open(mocks.key!, call.args.p_secret_ciphertext as string, ep)).toBe(r.reveal);
    const again = await actions.rotateWebhookSecret("tienda", ep, {});
    expect(again.reveal).not.toBe(r.reveal);
  });
  it("rotar sin PAYMENT_CREDENTIALS_KEY: no llama y lo dice por nombre", async () => {
    mocks.key = null;
    const r = await actions.rotateWebhookSecret("tienda", "w1", {});
    expect(r.error).toContain("PAYMENT_CREDENTIALS_KEY");
    expect(r.reveal).toBeUndefined();
    expect(mocks.calls).toEqual([]);
  });
  it("rotar sin permiso: error de la base, sin secreto", async () => {
    mocks.fail = new AppError("forbidden");
    const r = await actions.rotateWebhookSecret("tienda", "w1", {});
    expect(r.error).toBeTruthy();
    expect(r.reveal).toBeUndefined();
  });
});
