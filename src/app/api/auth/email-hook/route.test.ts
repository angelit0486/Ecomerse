import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * SEC-P2-01 (MM-004): sin SEND_EMAIL_HOOK_SECRET el endpoint responde 404 y lo
 * registra una vez por instancia (sin valores); con secreto, una firma inválida
 * responde 401 y nunca envía correo.
 */
const env: { SEND_EMAIL_HOOK_SECRET?: string; NEXT_PUBLIC_SUPABASE_URL: string } = {
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
};
const send = vi.fn();
const warn = vi.fn();
const db = vi.fn(async () => []);

vi.mock("@/server/env", () => ({ serverEnv: () => env }));
vi.mock("@/server/db/role-clients", () => ({ workerDb: () => db }));
vi.mock("@/server/notifications/channel", () => ({ emailChannel: () => ({ send }) }));
vi.mock("@/server/observability/logger", () => {
  const logger = { warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { log: { ...logger, child: () => logger } };
});

const SECRET = "v1,whsec_" + Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const url = "https://app.pruva.test/api/auth/email-hook";
const body = JSON.stringify({
  user: { email: "ana@example.test" },
  email_data: { email_action_type: "magiclink", token: "123456" },
});

async function post(headers: Record<string, string> = {}) {
  const { POST } = await import("./route");
  return POST(new Request(url, { method: "POST", body, headers }));
}

beforeEach(() => {
  vi.resetModules();
  send.mockClear();
  warn.mockClear();
  db.mockClear();
});

describe("/api/auth/email-hook", () => {
  it("sin secreto: 404, sin enviar, y un solo aviso por instancia sin valores", async () => {
    delete env.SEND_EMAIL_HOOK_SECRET;
    const { POST } = await import("./route");
    for (let i = 0; i < 3; i++) {
      const res = await POST(new Request(url, { method: "POST", body }));
      expect(res.status).toBe(404);
    }
    expect(warn).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledWith("auth.email_hook_not_configured", {
      missing: ["SEND_EMAIL_HOOK_SECRET"],
    });
    expect(send).not.toHaveBeenCalled();
    expect(db).not.toHaveBeenCalled();
  });

  it("con secreto y sin firma: 401, sin enviar correo", async () => {
    env.SEND_EMAIL_HOOK_SECRET = SECRET;
    const res = await post();
    expect(res.status).toBe(401);
    expect(send).not.toHaveBeenCalled();
  });

  it("con secreto y firma inválida: 401, sin enviar correo ni filtrar el secreto", async () => {
    env.SEND_EMAIL_HOOK_SECRET = SECRET;
    const res = await post({
      "webhook-id": "msg_1",
      "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
      "webhook-signature": "v1,AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    });
    expect(res.status).toBe(401);
    expect(send).not.toHaveBeenCalled();
    expect(await res.text()).not.toContain("whsec_");
    expect(JSON.stringify(warn.mock.calls)).not.toContain("whsec_");
  });
});
