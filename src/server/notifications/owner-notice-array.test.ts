import { describe, expect, it, vi } from "vitest";

import type { Sql } from "@/server/db/role-clients";

import { createNotificationHandlers } from "./handlers";

/**
 * MM-004 (cierre de BL-02): los destinatarios del aviso al dueño viajan como
 * literal `{a,b}` (no como arreglo JS, que depende de `fetch_types`) y sin
 * destinatarios siguen siendo `null` (= el dueño actual).
 */
const ORG = "0190a0d0-0000-7000-8000-0000000000a1";
const PREV = "0190a0d0-0000-7000-8000-0000000000b2";
const NEXT = "0190a0d0-0000-7000-8000-0000000000c3";
const NOTICE = "0190a0d0-0000-7000-8000-0000000000d4";

function recordingDb() {
  const calls: { text: string; values: unknown[] }[] = [];
  const db = vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push({ text: strings.join("?"), values });
    return Promise.resolve([]);
  });
  return { db: db as unknown as Sql, calls };
}

async function runNotice(payload: Record<string, unknown>) {
  const { db, calls } = recordingDb();
  const handler = new Map(
    createNotificationHandlers({
      db,
      channel: { send: vi.fn() } as never,
      appUrl: "https://app.x.test",
    }),
  ).get("tenant.owner_notice")!;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  await handler(
    { id: "j", type: "tenant.owner_notice", storeId: null, payload, attempts: 0, maxAttempts: 3 },
    { log: log as never, deadline: Date.now() + 10_000 },
  );
  return calls.find((c) => c.text.includes("owner_notice_contacts"))!;
}

describe("aviso al dueño: arreglo de destinatarios", () => {
  it("transferencia: los dos usuarios como literal de Postgres, no arreglo JS", async () => {
    const call = await runNotice({
      notice_id: NOTICE,
      organization_id: ORG,
      kind: "ownership_transferred",
      previous_owner: PREV,
      new_owner: NEXT,
    });
    const recipients = call.values[2];
    expect(Array.isArray(recipients)).toBe(false);
    expect(recipients).toBe(`{${PREV},${NEXT}}`);
  });

  it("otros avisos: sin destinatarios, el parámetro sigue siendo null", async () => {
    const call = await runNotice({ notice_id: NOTICE, organization_id: ORG, kind: "suspended" });
    expect(call.values[2]).toBeNull();
  });
});
