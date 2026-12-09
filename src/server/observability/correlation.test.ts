import { describe, expect, it } from "vitest";

import type { Sql } from "@/server/db/role-clients";

import { currentCorrelation, safeCorrelationId, withCorrelation } from "./correlation";
import { recordHeartbeat } from "./heartbeat";
import { createLogger } from "./logger";
import { evaluateOpsAlerts } from "./ops-alerts";

const tick = () => new Promise((r) => setTimeout(r, 1));

describe("correlation (MM-012 B3)", () => {
  it("sin contexto no hay correlación", () => {
    expect(currentCorrelation()).toBeUndefined();
  });

  it("se propaga a través de await", async () => {
    const seen = await withCorrelation("pe_1", async () => {
      await tick();
      await Promise.resolve();
      return currentCorrelation();
    });
    expect(seen).toEqual({ correlation_id: "pe_1" });
    expect(currentCorrelation()).toBeUndefined();
  });

  it("anidado: el interior manda y al salir vuelve el exterior", async () => {
    await withCorrelation("job-1", async () => {
      await withCorrelation(
        "evt-1",
        async () => {
          await tick();
          expect(currentCorrelation()).toEqual({
            correlation_id: "evt-1",
            origin_event_id: "job-1x",
          });
        },
        { origin_event_id: "job-1x" },
      );
      expect(currentCorrelation()?.correlation_id).toBe("job-1");
    });
  });

  it("anidado sin origen: hereda el id de afuera como origin_event_id (MM-014)", async () => {
    await withCorrelation("job-7", async () => {
      await withCorrelation("evt-7", async () => {
        await tick();
        expect(currentCorrelation()).toEqual({ correlation_id: "evt-7", origin_event_id: "job-7" });
      });
    });
  });

  it("anidado con el mismo id: conserva el origen de afuera", async () => {
    await withCorrelation(
      "evt-8",
      async () => {
        await withCorrelation("evt-8", async () => {
          expect(currentCorrelation()).toEqual({
            correlation_id: "evt-8",
            origin_event_id: "pay-8",
          });
        });
      },
      { origin_event_id: "pay-8" },
    );
  });

  it("sin contexto padre no agrega origen", async () => {
    await withCorrelation("solo-1", async () => {
      expect(currentCorrelation()).toEqual({ correlation_id: "solo-1" });
    });
  });

  it("un id con forma libre no se usa (nunca datos del cliente)", () => {
    expect(safeCorrelationId("cliente@correo.mx con espacios")).toBeNull();
    expect(withCorrelation("a b", () => currentCorrelation())).toBeUndefined();
    expect(
      withCorrelation("ok-1", () => currentCorrelation(), { origin_event_id: "mal id" }),
    ).toEqual({ correlation_id: "ok-1" });
  });

  it("el logger agrega correlation_id solo con contexto", async () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l) });
    log.info("fuera");
    await withCorrelation(
      "pe_7",
      async () => {
        await tick();
        log.child({ job_id: "j" }).info("dentro");
      },
      { origin_event_id: "evt_0" },
    );
    const [outside, inside] = lines.map((l) => JSON.parse(l));
    expect(outside.correlation_id).toBeUndefined();
    expect(inside).toMatchObject({ correlation_id: "pe_7", origin_event_id: "evt_0", job_id: "j" });
  });
});

describe("recordHeartbeat y evaluateOpsAlerts nunca lanzan (MM-012 B2/B4)", () => {
  const failing = (() => Promise.reject(new Error("boom con secreto"))) as unknown as Sql;
  const throwing = (() => {
    throw new Error("boom");
  }) as unknown as Sql;

  it("recordHeartbeat se traga un fallo de la base", async () => {
    await expect(
      recordHeartbeat(failing, "jobs.runner", { ok: true, count: 3 }),
    ).resolves.toBeUndefined();
    await expect(recordHeartbeat(throwing, "jobs.runner", { ok: false })).resolves.toBeUndefined();
  });

  it("recordHeartbeat recorta el conteo y manda la tarea", async () => {
    const calls: unknown[][] = [];
    const db = ((_s: TemplateStringsArray, ...v: unknown[]) => {
      calls.push(v);
      return Promise.resolve([]);
    }) as unknown as Sql;
    await recordHeartbeat(db, "webhooks.deliver", {
      ok: false,
      count: -4.7,
      errorCode: "http_500",
    });
    await recordHeartbeat(db, "webhooks.deliver", { ok: true, count: Number.NaN });
    expect(calls).toEqual([
      ["webhooks.deliver", false, "http_500", 0],
      ["webhooks.deliver", true, null, null],
    ]);
  });

  it("evaluateOpsAlerts registra una línea fija por evento y no lanza si la base falla", async () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l) });
    const db = (() =>
      Promise.resolve([
        {
          check_name: "payments.events",
          event: "ops.check_failed",
          severity: "critical",
          detail_code: "events_unprocessed_1h",
        },
        {
          check_name: "jobs.dead",
          event: "ops.check_recovered",
          severity: "info",
          detail_code: "ok",
        },
      ])) as unknown as Sql;
    expect(await evaluateOpsAlerts(db, log)).toBe(2);
    const parsed = lines.map((l) => JSON.parse(l));
    expect(parsed[0]).toMatchObject({
      level: "error",
      msg: "ops.check_failed",
      check: "payments.events",
    });
    expect(parsed[1]).toMatchObject({
      level: "info",
      msg: "ops.check_recovered",
      check: "jobs.dead",
    });
    lines.length = 0;
    expect(await evaluateOpsAlerts(failing, log)).toBe(0);
    expect(lines.join("")).toContain("ops.alerts_failed");
    expect(lines.join("")).not.toContain("secreto");
  });
});
