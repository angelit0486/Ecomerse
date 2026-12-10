import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as Heartbeat from "@/server/observability/heartbeat";

// MM-016 A.4: el cableado del latido del ejecutor en runQueuedJobs.
const runJobs = vi.fn();
const recordHeartbeat = vi.fn();
const evaluateOpsAlerts = vi.fn();
const fakeDb = {};

vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/server/db/role-clients", () => ({ workerDb: () => fakeDb }));
vi.mock("./runner", () => ({ runJobs: (...a: unknown[]) => runJobs(...a) }));
vi.mock("./store", () => ({ createPostgresJobStore: () => ({}) }));
vi.mock("./registry", () => ({ jobRegistry: {} }));
vi.mock("@/server/observability/ops-alerts", () => ({
  evaluateOpsAlerts: (...a: unknown[]) => evaluateOpsAlerts(...a),
}));
vi.mock("@/server/observability/heartbeat", async (orig) => ({
  ...(await orig<typeof Heartbeat>()),
  recordHeartbeat: (...a: unknown[]) => recordHeartbeat(...a),
}));

const { runQueuedJobs } = await import("./run-now");

const log = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  child() {
    return log;
  },
} as unknown as Parameters<typeof runQueuedJobs>[0];

function result(over: Partial<Record<string, number>>) {
  return { claimed: 3, succeeded: 3, retried: 0, dead: 0, deferred: 0, ...over };
}

describe("runQueuedJobs: latido del ejecutor", () => {
  beforeEach(() => {
    runJobs.mockReset();
    recordHeartbeat.mockReset();
    evaluateOpsAlerts.mockReset();
  });

  it("corrida limpia: ok sin código y con el conteo", async () => {
    runJobs.mockResolvedValue(result({}));
    await runQueuedJobs(log);
    expect(recordHeartbeat).toHaveBeenCalledTimes(1);
    expect(recordHeartbeat).toHaveBeenCalledWith(fakeDb, "jobs.runner", { ok: true, count: 3 });
  });

  it("con jobs muertos: ok false y jobs_dead", async () => {
    runJobs.mockResolvedValue(result({ succeeded: 1, retried: 1, dead: 1 }));
    await runQueuedJobs(log);
    expect(recordHeartbeat).toHaveBeenCalledWith(fakeDb, "jobs.runner", {
      ok: false,
      errorCode: "jobs_dead",
      count: 3,
    });
  });

  it("solo reintentos: ok true y jobs_retried", async () => {
    runJobs.mockResolvedValue(result({ succeeded: 2, retried: 1 }));
    await runQueuedJobs(log);
    expect(recordHeartbeat).toHaveBeenCalledWith(fakeDb, "jobs.runner", {
      ok: true,
      errorCode: "jobs_retried",
      count: 3,
    });
    expect(evaluateOpsAlerts).toHaveBeenCalledTimes(1);
  });
});
