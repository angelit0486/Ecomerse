import { describe, expect, it, vi } from "vitest";

import type { Sql } from "@/server/db/role-clients";
import type { JobRecord } from "@/server/jobs/types";
import { createLogger } from "@/server/observability/logger";

import {
  createRetentionHandlers,
  MAX_RETENTION_BATCHES,
  MAX_PLAN_RECONCILE_BATCHES,
  MAX_WEBHOOK_PURGE_BATCHES,
  MAX_WEBHOOK_RESUME_BATCHES,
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
  opts: {
    planFails?: boolean;
    planBatches?: number[];
    hookBatches?: number[];
    hooksFail?: boolean;
    resumeBatches?: number[];
    resumeFails?: boolean;
    retentionFails?: boolean;
    beatsFail?: boolean;
  } = {},
) {
  const queries: string[] = [];
  const hooks: string[] = [];
  const plans: string[] = [];
  const beats: string[] = [];
  const resumes: string[] = [];
  const db = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const sql = strings.join("?");
    // MM-012: latidos de cada tarea (nunca cuentan como consultas de la limpieza).
    if (sql.includes("ops_heartbeat")) {
      beats.push(`${String(values[0])}:${String(values[1])}`);
      return opts.beatsFail ? Promise.reject(new Error("latido caído")) : Promise.resolve([]);
    }
    // MM-013 A.1: reencolado de entregas detenidas, aislado.
    if (sql.includes("webhook_deliveries_resume")) {
      resumes.push(sql);
      if (opts.resumeFails)
        return Promise.reject(Object.assign(new Error("secreto"), { code: "42501" }));
      const n = opts.resumeBatches ? (opts.resumeBatches[resumes.length - 1] ?? 0) : 0;
      return Promise.resolve([{ n }]);
    }
    // MM-010: el ajuste de funciones por plan, una vez por corrida y aislado.
    if (sql.includes("reconcile_plan_features")) {
      plans.push(sql);
      if (opts.planFails)
        return Promise.reject(Object.assign(new Error("boom"), { code: "57014" }));
      const n = opts.planBatches ? (opts.planBatches[plans.length - 1] ?? 0) : 2;
      return Promise.resolve([{ n }]);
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
    if (opts.retentionFails)
      return Promise.reject(Object.assign(new Error("valor secreto"), { code: "53300" }));
    const r = batches[queries.length - 1] ?? result();
    return Promise.resolve([{ r }]);
  }) as unknown as Sql;
  return { db, queries, hooks, plans, beats, resumes };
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
    expect(plans[0]).toContain("system.reconcile_plan_features(");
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

describe("data.retention: tareas independientes (MM-012 A.3)", () => {
  it("el ajuste por plan se repite hasta vaciarse, con tope de 20 lotes", async () => {
    const a = fakeDb([result()], { planBatches: [500, 500, 12] });
    expect(await run(a.db)).toContain('"plan_features_off":1012');
    expect(a.plans).toHaveLength(3);
    const b = fakeDb([result()], { planBatches: Array(30).fill(500) });
    await run(b.db);
    expect(b.plans).toHaveLength(MAX_PLAN_RECONCILE_BATCHES);
  });

  it("si la limpieza principal falla, la purga y el ajuste corren igual y el job se reintenta", async () => {
    const { db, hooks, plans, beats } = fakeDb([], { retentionFails: true });
    const lines: string[] = [];
    const handler = new Map(createRetentionHandlers({ db })).get("data.retention")!;
    await expect(
      handler(job, {
        log: createLogger({ sink: (l) => lines.push(l) }),
        deadline: Date.now() + 60_000,
      }),
    ).rejects.toMatchObject({ code: "53300" });
    expect(hooks).toHaveLength(1);
    expect(plans).toHaveLength(1);
    expect(beats).toEqual([
      "data.retention:false",
      "webhooks.purge:true",
      "plan_features.reconcile:true",
    ]);
    const log = lines.join("\n");
    expect(log).toContain('"error_code":"53300"');
    expect(log).not.toContain("valor secreto");
  });

  it("cada tarea deja su latido y una línea de contadores con el mismo formato", async () => {
    const { db, beats } = fakeDb([result({ carts: 3 })]);
    const log = await run(db);
    expect(beats).toEqual([
      "data.retention:true",
      "webhooks.purge:true",
      "plan_features.reconcile:true",
    ]);
    const counters = log
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.msg === "maintenance.task.completed");
    expect(counters.map((c) => c.task)).toEqual([
      "data.retention",
      "webhooks.purge",
      "plan_features.reconcile",
      "webhooks.resume",
    ]);
    for (const c of counters)
      expect(Object.keys(c)).toEqual(
        expect.arrayContaining(["task", "processed", "failed", "skipped", "duration_ms"]),
      );
  });

  it("un latido que falla no cambia el resultado de la limpieza", async () => {
    const { db, queries } = fakeDb([result({ jobs: 2 })], { beatsFail: true });
    const log = await run(db);
    expect(queries).toHaveLength(1);
    expect(log).toContain("Retención de datos aplicada");
    expect(log).toContain('"jobs":2');
  });
});

describe("data.retention: plazos y entregas detenidas (MM-013 A.1 y A.3)", () => {
  it("reencola las entregas detenidas por lotes hasta vaciarse, con tope de 20", async () => {
    const a = fakeDb([result()], { resumeBatches: [500, 500, 3] });
    expect(await run(a.db)).toContain('"webhook_deliveries_resumed":1003');
    expect(a.resumes).toHaveLength(3);
    expect(a.resumes[0]).toContain("system.webhook_deliveries_resume(");
    const b = fakeDb([result()], { resumeBatches: Array(30).fill(500) });
    await run(b.db);
    expect(b.resumes).toHaveLength(MAX_WEBHOOK_RESUME_BATCHES);
  });

  it("si el reencolado falla, lo demás sigue y solo queda el código", async () => {
    const { db, hooks, plans, beats } = fakeDb([result()], { resumeFails: true });
    const log = await run(db);
    expect(hooks).toHaveLength(1);
    expect(plans).toHaveLength(1);
    expect(log).toContain('"error_code":"42501"');
    expect(log).toContain("Retención de datos aplicada");
    expect(log).not.toContain("secreto");
    // Sin latido propio: la lista de tareas de ops_heartbeats es fija (MM-012).
    expect(beats.some((b) => b.startsWith("webhooks.resume"))).toBe(false);
  });

  it("sin tiempo, solo corre el primer lote de la corrida y las demás tareas no empiezan (MM-015)", async () => {
    const { db, queries, hooks, plans, resumes } = fakeDb([result({ more: true })], {
      hookBatches: Array(30).fill(1_000),
      planBatches: Array(30).fill(500),
      resumeBatches: Array(30).fill(500),
    });
    const log = await run(db, Date.now() - 1);
    expect(queries).toHaveLength(1);
    expect(hooks).toHaveLength(0);
    expect(plans).toHaveLength(0);
    expect(resumes).toHaveLength(0);
    const skipped = log
      .split("\n")
      .map((l) => JSON.parse(l) as Record<string, unknown>)
      .filter((l) => l.msg === "maintenance.task.completed" && l.skipped === 1)
      .map((l) => l.task);
    expect(skipped).toEqual(
      expect.arrayContaining(["webhooks.purge", "plan_features.reconcile", "webhooks.resume"]),
    );
  });

  it("si la limpieza principal falla, el reencolado corre igual", async () => {
    const { db, resumes } = fakeDb([], { retentionFails: true, resumeBatches: [2] });
    await expect(run(db)).rejects.toMatchObject({ code: "53300" });
    expect(resumes).toHaveLength(1);
  });

  it("revisa el plazo antes de cada lote con un reloj simulado (MM-015 A.4)", async () => {
    // El reloj avanza 10 s por cada consulta; la ejecución tiene 30 s (margen de 5 s).
    let clock = 1_000_000;
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    try {
      const { db, queries, hooks, plans, resumes } = fakeDb(
        [result({ more: true }), result({ more: true }), result({ more: true })],
        {
          hookBatches: Array(30).fill(1_000),
          planBatches: Array(30).fill(500),
          resumeBatches: Array(30).fill(500),
        },
      );
      const tick = ((strings: TemplateStringsArray, ...values: unknown[]) => {
        if (!strings.join("?").includes("ops_heartbeat")) clock += 10_000;
        return (db as unknown as (s: TemplateStringsArray, ...v: unknown[]) => unknown)(
          strings,
          ...values,
        );
      }) as unknown as Sql;
      await run(tick, clock + 30_000);
      // Se detiene en cuanto el reloj pasa de 30 s − 5 s de margen: lotes en t = 0,
      // 10 s y 20 s; en t = 30 s ni la limpieza ni las demás tareas empiezan otro.
      expect(queries.length + hooks.length + plans.length + resumes.length).toBe(3);
      expect(queries).toHaveLength(3);
      expect(hooks).toHaveLength(0);
    } finally {
      now.mockRestore();
    }
  });
});
