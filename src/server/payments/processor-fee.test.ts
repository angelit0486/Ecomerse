import { describe, expect, it, vi } from "vitest";

import type { Sql } from "@/server/db/role-clients";
import { createLogger } from "@/server/observability/logger";

import { recordProcessorFee } from "./processor-fee";

const STORE = "0190a0d0-0000-7000-8000-0000000000aa";
const PAYMENT = "0190a0d0-0000-7000-8000-0000000000bb";

function fakeDb(impl: () => Promise<unknown>) {
  const calls: unknown[][] = [];
  const db = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    calls.push([strings.join("?"), ...values]);
    return impl();
  }) as unknown as Sql;
  return { db, calls };
}

function capture() {
  const lines: Record<string, unknown>[] = [];
  const log = createLogger({ sink: (l) => lines.push(l as unknown as Record<string, unknown>) });
  return { log, lines };
}

const paid = {
  status: "succeeded" as const,
  processorFee: { amount: 1891, currency: "MXN" },
};

describe("recordProcessorFee (MM-008)", () => {
  it("pago aprobado con comisión: la pasa a la base tal cual", async () => {
    const { db, calls } = fakeDb(async () => [{ r: true }]);
    const { log } = capture();
    await recordProcessorFee(db, log, {
      storeId: STORE,
      paymentId: PAYMENT,
      source: "stripe",
      payment: paid,
    });
    expect(calls).toHaveLength(1);
    expect(String(calls[0]![0])).toContain("system.record_payment_fee");
    expect(calls[0]!.slice(1)).toEqual([STORE, PAYMENT, 1891, "MXN", "stripe"]);
  });

  it.each([
    ["sin comisión", { status: "succeeded" as const, processorFee: null }, STORE],
    ["comisión ausente", { status: "succeeded" as const }, STORE],
    ["pago no aprobado", { status: "pending" as const, processorFee: paid.processorFee }, STORE],
    ["sin tienda", paid, null],
  ])("%s: no llama a la base", async (_label, payment, storeId) => {
    const { db, calls } = fakeDb(async () => [{ r: true }]);
    const { log } = capture();
    await recordProcessorFee(db, log, {
      storeId,
      paymentId: PAYMENT,
      source: "mercadopago",
      payment,
    });
    expect(calls).toHaveLength(0);
  });

  it("si la base falla, no lanza y avisa solo con ids (sin importes)", async () => {
    const { db } = fakeDb(() =>
      Promise.reject(Object.assign(new Error("monto 1891 rechazado"), { code: "57014" })),
    );
    const { log, lines } = capture();
    const warn = vi.spyOn(log, "warn");
    await expect(
      recordProcessorFee(db, log, {
        storeId: STORE,
        paymentId: PAYMENT,
        source: "stripe",
        payment: paid,
      }),
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("payments.processor_fee_failed", {
      store_id: STORE,
      payment_id: PAYMENT,
      code: "57014",
    });
    expect(JSON.stringify(lines)).not.toContain("1891");
  });
});

describe("recordProcessorFee con consulta aparte (MM-012 A.2)", () => {
  it("pago aprobado sin comisión: la pide con lookup y la guarda", async () => {
    const { db, calls } = fakeDb(async () => [{ r: true }]);
    const { log } = capture();
    const lookup = vi.fn(async () => ({ amount: 777, currency: "MXN" }));
    await recordProcessorFee(db, log, {
      storeId: STORE,
      paymentId: PAYMENT,
      source: "stripe",
      payment: { status: "succeeded", processorFee: null },
      lookup,
    });
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(calls[0]!.slice(1)).toEqual([STORE, PAYMENT, 777, "MXN", "stripe"]);
  });

  it.each(["pending", "failed", "expired"] as const)(
    "pago %s: no consulta la comisión",
    async (status) => {
      const { db, calls } = fakeDb(async () => [{ r: true }]);
      const { log } = capture();
      const lookup = vi.fn(async () => ({ amount: 777, currency: "MXN" }));
      await recordProcessorFee(db, log, {
        storeId: STORE,
        paymentId: PAYMENT,
        source: "stripe",
        payment: { status, processorFee: null },
        lookup,
      });
      expect(lookup).not.toHaveBeenCalled();
      expect(calls).toHaveLength(0);
    },
  );

  it("si lookup lanza o devuelve null, no lanza ni llama a la base", async () => {
    for (const lookup of [
      async () => {
        throw new Error("boom sk_test_secreto");
      },
      async () => null,
    ]) {
      const { db, calls } = fakeDb(async () => [{ r: true }]);
      const { log, lines } = capture();
      await expect(
        recordProcessorFee(db, log, {
          storeId: STORE,
          paymentId: PAYMENT,
          source: "stripe",
          payment: { status: "succeeded", processorFee: null },
          lookup,
        }),
      ).resolves.toBeUndefined();
      expect(calls).toHaveLength(0);
      expect(JSON.stringify(lines)).not.toContain("secreto");
    }
  });
});
