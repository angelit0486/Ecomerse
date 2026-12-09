import postgres from "postgres";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { JobRecord } from "@/server/jobs/types";

/**
 * Observabilidad (MM-012 B2/B4) contra PostgreSQL real como system_worker. Cada
 * caso corre en una transacción que se revierte: la base es compartida y aquí se
 * vacía la cola para controlar qué chequeos fallan.
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 2, onnotice: () => {} });

// /api/health/ready usa workerDb(): en estas pruebas apunta a la transacción en curso.
let current: postgres.Sql | null = null;
vi.mock("@/server/db/role-clients", () => ({ workerDb: () => current }));

const { createLogger } = await import("@/server/observability/logger");
const { createRetentionHandlers } = await import("@/server/maintenance/retention");
const { reconcilePayments } = await import("@/server/payments/webhook");
const { reconcileMercadoPagoPayments } = await import("@/server/payments/mercadopago-webhook");
const { resetReadinessCache } = await import("@/server/health/readiness");
const { GET: ready } = await import("@/app/api/health/ready/route");
const { evaluateOpsAlerts } = await import("@/server/observability/ops-alerts");
const { runJobs } = await import("@/server/jobs/runner");
const { recordHeartbeat } = await import("@/server/observability/heartbeat");

const run = Math.random().toString(36).slice(2, 8);
const job = {
  id: "r1",
  type: "data.retention",
  storeId: null,
  payload: {},
  attempts: 1,
  maxAttempts: 3,
} as JobRecord;
class Rollback extends Error {}

async function asWorker(fn: (tx: postgres.Sql) => Promise<void>) {
  await admin
    .begin(async (tx) => {
      await tx`delete from system.jobs`;
      await tx`delete from system.ops_heartbeats`;
      await tx`set local role system_worker`;
      current = tx as unknown as postgres.Sql;
      try {
        await fn(tx as unknown as postgres.Sql);
      } finally {
        current = null;
      }
      throw new Rollback();
    })
    .catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
}

/** Sentencias de preparación como superusuario dentro de la misma transacción. */
async function asAdmin(tx: postgres.Sql, fn: () => Promise<unknown>) {
  await tx`reset role`;
  await fn();
  await tx`set local role system_worker`;
}

const heartbeats = async (tx: postgres.Sql) => {
  let rows: { task: string; ok: boolean; runs: number }[] = [];
  await asAdmin(tx, async () => {
    rows = await tx`select task, last_ok_at is not null as ok, runs::int as runs
                      from system.ops_heartbeats order by task`;
  });
  return rows;
};

beforeEach(() => resetReadinessCache());
afterAll(() => admin.end());

describe("latidos (MM-012 B2)", () => {
  it("la retención deja el latido de sus tres tareas", async () => {
    await asWorker(async (tx) => {
      const handler = new Map(createRetentionHandlers({ db: tx })).get("data.retention")!;
      await handler(job, { log: createLogger({ sink: () => {} }), deadline: Date.now() + 60_000 });
      const beats = await heartbeats(tx);
      expect(beats.map((b) => b.task)).toEqual([
        "data.retention",
        "plan_features.reconcile",
        "webhooks.purge",
      ]);
      expect(beats.every((b) => b.ok && b.runs === 1)).toBe(true);
    });
  });

  it("la conciliación de Stripe y la de Mercado Pago dejan el latido de payments.reconcile", async () => {
    await asWorker(async (tx) => {
      const log = createLogger({ sink: () => {} });
      await reconcilePayments({
        db: tx,
        provider: { fetchSession: async () => null, fetchProcessorFee: async () => null } as never,
        log,
      });
      await reconcileMercadoPagoPayments({
        db: tx,
        provider: { fetchByReference: async () => null } as never,
        log,
      });
      const beats = await heartbeats(tx);
      expect(beats).toEqual([{ task: "payments.reconcile", ok: true, runs: 2 }]);
    });
  });

  it("un fallo del latido no altera el resultado del ejecutor", async () => {
    await asWorker(async (tx) => {
      // La tabla de latidos solo la escribe su función: una tarea inválida falla
      // dentro de recordHeartbeat y se traga; la transacción sigue utilizable
      // porque la consulta se rechaza antes de escribir.
      await expect(recordHeartbeat(tx, "otra" as never, { ok: true })).resolves.toBeUndefined();
    });
    let claimed = false;
    const result = await runJobs({
      store: {
        claim: async () =>
          claimed ? [] : ((claimed = true), [{ ...job, id: "j-ok", type: "demo.ok" }]),
        complete: async () => true,
        release: async () => true,
        fail: async () => "queued",
      } as never,
      registry: new Map([["demo.ok", async () => {}]]) as never,
      workerId: "w",
      log: createLogger({ sink: () => {} }),
    });
    expect(result).toMatchObject({ claimed: 1, succeeded: 1 });
  });
});

describe("salud operativa y /api/health/ready (MM-012 B4)", () => {
  it("un job muerto y una entrega vencida degradan; un job atrasado 1 h hace fallar", async () => {
    await asWorker(async (tx) => {
      // ops_health es de toda la plataforma: otras pruebas de integración dejan filas
      // confirmadas (p. ej. eventos de pago con processing_failed). Se toma la línea
      // base antes de sembrar y solo se exige lo que esta prueba agrega.
      const baseline = await tx<{ check: string; status: string }[]>`
        select "check", status from system.ops_health()
         where status <> 'ok' and "check" not like 'heartbeat.%' and "check" <> 'jobs.runner'`;
      expect(baseline.filter((b) => b.status === "fail")).toEqual([]);
      await asAdmin(tx, async () => {
        const [plan] = await tx<{ id: string }[]>`
          insert into public.plans (key, name) values (${`ops_${run}`}, 'Ops') returning id`;
        await tx`insert into public.plan_entitlements (plan_id, key, value_int) values (${plan!.id}, 'max_stores', 3)`;
        const [org] = await tx<{ id: string }[]>`
          insert into public.organizations (name, slug, country) values ('Org ops', ${`org-ops-${run}`}, 'MX')
          returning id`;
        await tx`insert into public.subscriptions (organization_id, plan_id, status) values (${org!.id}, ${plan!.id}, 'active')`;
        const [store] = await tx<{ id: string }[]>`
          insert into public.stores (organization_id, name, handle, currency, country, timezone)
          values (${org!.id}, 'Tienda ops', ${`ops-${run}`}, 'MXN', 'MX', 'America/Mexico_City') returning id`;
        const [ep] = await tx<{ id: string }[]>`
          insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext)
          values (${store!.id}, 'https://hooks.example.test/ops', '{order.paid}', 'v1.iv.tag.ct') returning id`;
        await tx`insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status, next_attempt_at)
                 values (${store!.id}, ${ep!.id}, gen_random_uuid(), 'order.paid', '{}', 'failed', now() - interval '45 minutes')`;
        await tx`insert into system.jobs (type, status, finished_at, last_error)
                 values ('test.dead', 'dead', now() - interval '1 hour', 'x')`;
        // Latidos al día para que solo cuenten las filas sembradas.
        await tx`insert into system.ops_heartbeats (task, last_run_at, last_ok_at, runs)
                 select t, now(), now(), 1
                   from unnest(array['data.retention','plan_features.reconcile','webhooks.purge','jobs.runner']) t`;
      });

      const health = await tx<{ check: string; status: string }[]>`
        select "check", status from system.ops_health() where status <> 'ok' order by "check"`;
      const seeded = ["jobs.dead", "webhooks.overdue"];
      expect(health).toEqual(
        [
          ...baseline.filter((b) => !seeded.includes(b.check)),
          ...seeded.map((check) => ({ check, status: "degraded" })),
        ].sort((a, b) => a.check.localeCompare(b.check)),
      );

      let res = await ready(new Request("https://app.test/api/health/ready"));
      expect(res.status).toBe(200);
      let body = await res.json();
      expect(body).toEqual({
        ok: true,
        data: { status: "ok", checks: { database: "ok", queue: "ok", ops: "degraded" } },
      });

      await asAdmin(
        tx,
        () =>
          tx`insert into system.jobs (type, run_after) values ('test.late', now() - interval '61 minutes')`,
      );
      resetReadinessCache();
      res = await ready(new Request("https://app.test/api/health/ready"));
      expect(res.status).toBe(503);
      body = await res.json();
      expect(body.data.checks.ops).toBe("fail");
      const text = JSON.stringify(body);
      expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/);
      expect(text).not.toMatch(/jobs\.dead|webhooks\.overdue|jobs_dead_24h|\d/);
    });
  });

  it("ops.check_failed se registra una sola vez por hora y ops.check_recovered al sanar", async () => {
    await asWorker(async (tx) => {
      await asAdmin(tx, async () => {
        await tx`insert into system.ops_heartbeats (task, last_run_at, last_ok_at, runs)
                 select t, now(), now(), 1
                   from unnest(array['data.retention','plan_features.reconcile','webhooks.purge','jobs.runner']) t`;
        await tx`insert into system.jobs (type, run_after) values ('test.late', now() - interval '61 minutes')`;
        await tx`delete from system.ops_alert_clock`;
      });
      const lines: string[] = [];
      const log = createLogger({ sink: (l) => lines.push(l) });

      expect(await evaluateOpsAlerts(tx, log)).toBeGreaterThan(0);
      // Una segunda pasada inmediata no corre (cada 15 min) y, forzada, no repite en la misma hora.
      expect(await evaluateOpsAlerts(tx, log)).toBe(0);
      const again =
        await tx`select * from system.ops_alerts_evaluate(true) where check_name = 'jobs.overdue'`;
      expect(again).toHaveLength(0);

      let events: { type: string; severity: string }[] = [];
      await asAdmin(tx, async () => {
        events = await tx`select type, severity from audit.security_events
                           where type like 'ops.check_%' and metadata ->> 'check' = 'jobs.overdue'
                             and occurred_at > now() - interval '1 minute'`;
      });
      expect(events).toEqual([{ type: "ops.check_failed", severity: "critical" }]);
      expect(
        lines.some(
          (l) => l.includes('"msg":"ops.check_failed"') && l.includes('"check":"jobs.overdue"'),
        ),
      ).toBe(true);

      await asAdmin(tx, () => tx`delete from system.jobs where type = 'test.late'`);
      const recovered = await tx<{ event: string }[]>`
        select event from system.ops_alerts_evaluate(true) where check_name = 'jobs.overdue'`;
      expect(recovered).toEqual([{ event: "ops.check_recovered" }]);
    });
  });
});
