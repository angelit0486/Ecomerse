import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { profitTenant, seedPaidOrders, timedAsOwner } from "./support/profit-seed";

/**
 * MM-016 B1: `public.profit_monthly` llama a `profit_report` una vez por mes.
 * Con 12 meses y 2,000 pedidos debe responder en menos de 10 s medidos dentro
 * de la base (límite holgado: busca una regresión grande).
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 2, onnotice: () => {} });
const ORDERS = 2000;

type Month = {
  month: string;
  from: string;
  to: string;
  in_progress: boolean;
  report: { orders: number };
};

let tenant: Awaited<ReturnType<typeof profitTenant>>;

beforeAll(async () => {
  tenant = await profitTenant(admin, `mensual-${Date.now()}`);
  // Repartidos en ~13 meses: los más viejos quedan fuera de la ventana de 12.
  await seedPaidOrders(admin, tenant.storeId, ORDERS, 400);
}, 120_000);

afterAll(async () => {
  await admin.end();
});

describe("profit_monthly con 12 meses y 2,000 pedidos", () => {
  it("responde en menos de 10 s, sin huecos, y cuenta lo que cae en la ventana", async () => {
    const { ms, result } = await timedAsOwner<{ timezone: string; months: Month[] }>(
      admin,
      tenant.ownerId,
      "select public.profit_monthly($1, 12)",
      [tenant.storeId],
    );
    console.info(`[MM-016 B1] profit_monthly 12 meses con ${ORDERS} pedidos: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(10_000);

    expect(result.timezone).toBe(tenant.timezone);
    expect(result.months).toHaveLength(12);
    expect(result.months.filter((m) => m.in_progress)).toHaveLength(1);
    expect(result.months.at(-1)!.in_progress).toBe(true);
    for (let i = 1; i < result.months.length; i++) {
      // Contiguos: cada mes empieza el día siguiente al cierre del anterior.
      const prevTo = new Date(`${result.months[i - 1]!.to}T00:00:00Z`);
      prevTo.setUTCDate(prevTo.getUTCDate() + 1);
      expect(result.months[i]!.from).toBe(prevTo.toISOString().slice(0, 10));
    }

    const [row] = await admin<{ n: number }[]>`
      select count(*)::int as n from public.orders
       where store_id = ${tenant.storeId}
         and (paid_at at time zone ${tenant.timezone})::date >= ${result.months[0]!.from}::date`;
    const n = row!.n;
    const total = result.months.reduce((s, m) => s + m.report.orders, 0);
    expect(total).toBe(n);
    expect(total).toBeGreaterThan(1500);
    expect(total).toBeLessThan(ORDERS);
  }, 60_000);
});
