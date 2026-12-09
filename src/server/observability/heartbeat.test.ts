import { describe, expect, it } from "vitest";

import type { Sql } from "@/server/db/role-clients";

import { recordHeartbeat, runnerHeartbeat } from "./heartbeat";

describe("runnerHeartbeat (MM-014 A.3)", () => {
  it("corrida limpia: ok sin código", () => {
    expect(runnerHeartbeat({ claimed: 3, retried: 0, dead: 0 })).toEqual({ ok: true, count: 3 });
  });

  it("dejó jobs muertos: no ok, jobs_dead", () => {
    expect(runnerHeartbeat({ claimed: 4, retried: 2, dead: 1 })).toEqual({
      ok: false,
      errorCode: "jobs_dead",
      count: 4,
    });
  });

  it("solo reintentos: ok, pero con jobs_retried", () => {
    expect(runnerHeartbeat({ claimed: 2, retried: 1, dead: 0 })).toEqual({
      ok: true,
      errorCode: "jobs_retried",
      count: 2,
    });
  });
});

describe("recordHeartbeat", () => {
  it("pasa el código a la base y nunca lanza", async () => {
    const calls: unknown[][] = [];
    const db = ((strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(values);
      return Promise.reject(new Error("db caída"));
    }) as unknown as Sql;
    await expect(
      recordHeartbeat(db, "jobs.runner", runnerHeartbeat({ claimed: 1, retried: 0, dead: 1 })),
    ).resolves.toBeUndefined();
    expect(calls).toEqual([["jobs.runner", false, "jobs_dead", 1]]);
  });
});
