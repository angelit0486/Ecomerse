import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Doble de la base: distingue la consulta de salud de la de operación (MM-012 B4). */
let core: () => Promise<unknown> = async () => healthy;
let ops: () => Promise<unknown> = async () => opsOk;
const sql = vi.fn((strings: TemplateStringsArray) =>
  strings.join("").includes("ops_health") ? ops() : core(),
);
vi.mock("@/server/db/role-clients", () => ({ workerDb: () => sql }));
const logged: string[] = [];
vi.mock("@/server/observability/logger", () => ({
  log: {
    info: (m: string, f: unknown) => logged.push(JSON.stringify([m, f])),
    warn: (m: string, f: unknown) => logged.push(JSON.stringify([m, f])),
    error: (m: string, f: unknown) => logged.push(JSON.stringify([m, f])),
  },
}));

import { READY_CACHE_MS, resetReadinessCache } from "@/server/health/readiness";

import { GET } from "./route";

const healthy = [{ health: { db: true, oldest_ready_seconds: 0, running_jobs: 0, dead_jobs: 0 } }];
const opsOk = [
  { check: "jobs.overdue", status: "ok", detail_code: "ok" },
  { check: "payments.events", status: "ok", detail_code: "ok" },
];
const call = () => GET(new Request("https://app.test/api/health/ready"));
const coreCalls = () =>
  sql.mock.calls.filter(([s]) => !(s as TemplateStringsArray).join("").includes("ops_health"))
    .length;

describe("readiness: una comprobación a la base cada 5 s por instancia", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    resetReadinessCache();
    sql.mockClear();
    logged.length = 0;
    core = async () => healthy;
    ops = async () => opsOk;
  });
  afterEach(() => vi.useRealTimers());

  it("llamadas seguidas reutilizan el último resultado", async () => {
    expect((await call()).status).toBe(200);
    expect((await call()).status).toBe(200);
    expect(coreCalls()).toBe(1);
    expect(sql).toHaveBeenCalledTimes(2); // salud + operación
    vi.setSystemTime(Date.now() + READY_CACHE_MS);
    await call();
    expect(coreCalls()).toBe(2);
  });

  it("llamadas simultáneas comparten una sola comprobación", async () => {
    const responses = await Promise.all([call(), call(), call()]);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
    expect(coreCalls()).toBe(1);
  });

  it("si la base falla responde 503 y lo reutiliza solo durante la ventana", async () => {
    core = async () => {
      throw new Error("down");
    };
    const r = await call();
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({
      ok: false,
      data: { status: "degraded", checks: { database: "fail", queue: "fail", ops: "ok" } },
    });
    vi.setSystemTime(Date.now() + READY_CACHE_MS);
    core = async () => healthy;
    expect((await call()).status).toBe(200);
  });
});

describe("readiness: chequeo ops (MM-012 B4)", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    resetReadinessCache();
    sql.mockClear();
    logged.length = 0;
    core = async () => healthy;
  });
  afterEach(() => vi.useRealTimers());

  it("degraded responde 200 y lo dice en el cuerpo, sin conteos, ids ni códigos", async () => {
    ops = async () => [
      { check: "jobs.dead", status: "degraded", detail_code: "jobs_dead_24h" },
      { check: "jobs.overdue", status: "ok", detail_code: "ok" },
    ];
    const r = await call();
    expect(r.status).toBe(200);
    const body = await r.json();
    expect(body).toEqual({
      ok: true,
      data: { status: "ok", checks: { database: "ok", queue: "ok", ops: "degraded" } },
    });
    expect(JSON.stringify(body)).not.toContain("jobs_dead_24h");
    expect(JSON.stringify(body)).not.toContain("jobs.dead");
  });

  it("fail responde 503", async () => {
    ops = async () => [
      { check: "payments.events", status: "fail", detail_code: "events_unprocessed_1h" },
    ];
    const r = await call();
    expect(r.status).toBe(503);
    expect((await r.json()).data).toEqual({
      status: "degraded",
      checks: { database: "ok", queue: "ok", ops: "fail" },
    });
  });

  it("si la consulta de operación falla, ops es degraded y el endpoint sigue en 200", async () => {
    ops = async () => {
      throw Object.assign(new Error("permission denied for secreto_xyz"), { code: "42501" });
    };
    const r = await call();
    expect(r.status).toBe(200);
    expect((await r.json()).data.checks.ops).toBe("degraded");
    expect(logged.join("\n")).toContain("42501");
    expect(logged.join("\n")).not.toContain("secreto_xyz");
  });
});
