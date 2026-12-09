import { describe, expect, it } from "vitest";

import type { Sql } from "@/server/db/role-clients";
import type { JobRecord } from "@/server/jobs/types";
import { createLogger } from "@/server/observability/logger";

import {
  createRetentionHandlers,
  MAX_RETENTION_BATCHES,
  MAX_WEBHOOK_PURGE_BATCHES,
  type RetentionResult,
} from "./retention";

const job: JobRecord = {
  id: "j1",
  type: "data.retention",
  storeId: null,
  payload: {},
  attempts: 1,
  maxAttempts: 3,
};

function result(over: Partial<RetentionResult> = {}): RetentionResult {
  return {
    jobs: 0,
    import_jobs: 0,
    import_rows: 0,
    notifications: 0,
    carts: 0,
    more: false,
    ...over,
  };
}

/** Base falsa: cada llamada a system.purge_retention devuelve el siguiente lote. */
function fakeDb(
  batches: RetentionResult[],
  opts: { planFails?: boolean; hookBatches?: number[]; hooksFail?: boolean } = {},
) {
  const queries: string[] = [];
  const hooks: string[] = [];
  const plans: string[] = [];
  const db = ((strings: TemplateStringsArray) => {
    const sql = strings.join("?");
    // MM-010: el ajuste de funciones por plan, una vez por corrida y aislado.
    if (sql.includes("reconcile_plan_features")) {
      plans.push(sql);
      return opts.planFails
        ? Promise.reject(Object.assign(new Error("boom"), { code: "57014" }))
        : Promise.resolve([{ n: 2 }]);
    }
    // MM-009: la purga de entregas de webhooks va aparte, una vez por corrida.
    if (sql.includes("purge_webhook_deliveries")) {
      hooks.push(sql);
      if (opts.hooksFail)
        return Promise.reject(Object.assign(new Error("secreto"), { code: "40P01" }));
      const n = opts.hookBatches ? (opts.hookBatches[hooks.length - 1] ?? 0) : 7;
      return Promise.resolve([{ n }]);
    }
    queries.push(sql);
    const r = batches[queries.length - 1] ?? result();
    return Promise.resolve([{ r }]);
  }) as unknown as Sql;
  return { db, queries, hooks, plans };
}

async function run(db: Sql, deadline = Date.now() + 60_000) {
  const lines: string[] = [];
  const handler = new Map(createRetentionHandlers({ db })).get("data.retention")!;
  await handler(job, { log: createLogger({ sink: (l) => lines.push(l) }), deadline });
  return lines.join("\n");
}

describe("data.retention (ADR-060)", () => {
  it("una corrida sin pendientes llama una vez y registra los totales", async () => {
    const { db, queries } = fakeDb([result({ jobs: 4, carts: 2 })]);
    const log = await run(db);
    expect(queries).toHaveLength(1);
    expect(queries[0]).toContain("system.purge_retention()");
    expect(log).toContain('"jobs":4');
    expect(log).toContain('"carts":2');
    expect(log).toContain('"pending":false');
  });

  it("purga una vez las entregas de webhooks viejas y registra cuántas (MM-009)", async () => {
    const { db, hooks } = fakeDb([result({ more: true }), result()]);
    const log = await run(db);
    expect(hooks).toHaveLength(1);
    expect(hooks[0]).toContain("system.purge_webhook_deliveries()");
    expect(log).toContain('"webhook_deliveries":7');
  });

  it("la purga de entregas repite mientras salgan lotes llenos y suma (MM-011)", async () => {
    const { db, hooks } = fakeDb([result()], { hookBatches: [1000, 1000, 250] });
    const log = await run(db);
    expect(hooks).toHaveLength(3);
    expect(log).toContain('"webhook_deliveries":2250');
  });

  it("la purga de entregas no pasa de 20 lotes por corrida (MM-011)", async () => {
    const { db, hooks } = fakeDb([result()], { hookBatches: Array(30).fill(1000) });
    const log = await run(db);
    expect(hooks).toHaveLength(MAX_WEBHOOK_PURGE_BATCHES);
    expect(log).toContain(`"webhook_deliveries":${MAX_WEBHOOK_PURGE_BATCHES * 1000}`);
  });

  it("si la purga de entregas falla, lo demás sigue y solo queda el código (MM-011)", async () => {
    const { db, queries, plans } = fakeDb([result({ carts: 5 })], { hooksFail: true });
    const log = await run(db);
    expect(queries).toHaveLength(1);
    expect(plans).toHaveLength(1);
    expect(log).toContain('"code":"40P01"');
    expect(log).not.toContain("secreto");
    expect(log).toContain('"carts":5');
    expect(log).toContain("Retención de datos aplicada");
  });

  it("ajusta las funciones por plan una vez y registra cuántas apagó (MM-010)", async () => {
    const { db, plans } = fakeDb([result()]);
    const log = await run(db);
    expect(plans).toHaveLength(1);
    expect(plans[0]).toContain("system.reconcile_plan_features(500)");
    expect(log).toContain('"plan_features_off":2');
  });

  it("si el ajuste por plan falla, la limpieza termina y queda solo el código (MM-010)", async () => {
    const { db, queries } = fakeDb([result({ jobs: 3 })], { planFails: true });
    const log = await run(db);
    expect(queries).toHaveLength(1);
    expect(log).toContain('"code":"57014"');
    expect(log).not.toContain("boom");
    expect(log).toContain('"jobs":3');
    expect(log).toContain('"plan_features_off":null');
  });

  it("repite mientras quede trabajo y suma los lotes", async () => {
    const { db, queries } = fakeDb([
      result({ notifications: 5000, more: true }),
      result({ notifications: 1200, carts: 3 }),
    ]);
    const log = await run(db);
    expect(queries).toHaveLength(2);
    expect(log).toContain('"notifications":6200');
    expect(log).toContain('"batches":2');
  });

  it("no pasa del tope de lotes aunque siga habiendo trabajo", async () => {
    const { db, queries } = fakeDb(
      Array.from({ length: 50 }, () => result({ carts: 5000, more: true })),
    );
    const log = await run(db);
    expect(queries).toHaveLength(MAX_RETENTION_BATCHES);
    expect(log).toContain('"pending":true');
  });

  it("sin tiempo en la ejecución corre un solo lote", async () => {
    const { db, queries } = fakeDb([result({ more: true }), result({ more: true })]);
    await run(db, Date.now() - 1);
    expect(queries).toHaveLength(1);
  });

  it("una respuesta inesperada de la base falla el trabajo (se reintenta)", async () => {
    const db = (() => Promise.resolve([{ r: { jobs: "x" } }])) as unknown as Sql;
    await expect(run(db)).rejects.toThrow();
  });
});
