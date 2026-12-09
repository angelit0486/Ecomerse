import { describe, expect, it, vi } from "vitest";

import type { Sql } from "@/server/db/role-clients";

import { createMediaHandlers } from "./handlers";

/**
 * MM-004 (cierre de BL-02): la purga de medios pasa los ids a
 * `system.media_purge_rows(uuid[])` como literal `{a,b}`, no como arreglo JS.
 */
const STORE = "0190a0d0-0000-7000-8000-0000000000a1";
const M1 = "0190a0d0-0000-7000-8000-0000000000b2";
const M2 = "0190a0d0-0000-7000-8000-0000000000c3";

function fakeDb(candidates: unknown[]) {
  const calls: { text: string; values: unknown[] }[] = [];
  const db = vi.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    calls.push({ text, values });
    return Promise.resolve(
      text.includes("media_purge_candidates") ? candidates : [{ count: values.length }],
    );
  });
  return { db: db as unknown as Sql, calls };
}

async function purge(candidates: unknown[]) {
  const { db, calls } = fakeDb(candidates);
  const handler = new Map(
    createMediaHandlers({ db, storage: { remove: vi.fn(async () => {}) } as never }),
  ).get("media.purge_orphans")!;
  const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  await handler(
    {
      id: "j",
      type: "media.purge_orphans",
      storeId: null,
      payload: {},
      attempts: 0,
      maxAttempts: 3,
    },
    { log: log as never, deadline: Date.now() + 10_000 },
  );
  return calls.find((c) => c.text.includes("media_purge_rows"));
}

describe("purga de medios: arreglo de ids", () => {
  it("manda los ids como literal de Postgres", async () => {
    const call = await purge([
      { kind: "orphan", bucket: "store-media", path: `${STORE}/a.jpg`, media_id: M1 },
      { kind: "orphan", bucket: "store-media", path: `${STORE}/b.jpg`, media_id: M2 },
      { kind: "object", bucket: "store-media", path: `${STORE}/c.jpg`, media_id: null },
    ]);
    expect(call?.values).toEqual([`{${M1},${M2}}`]);
  });

  it("sin filas que borrar no llama a la base", async () => {
    const call = await purge([
      { kind: "object", bucket: "store-media", path: `${STORE}/c.jpg`, media_id: null },
    ]);
    expect(call).toBeUndefined();
  });
});
