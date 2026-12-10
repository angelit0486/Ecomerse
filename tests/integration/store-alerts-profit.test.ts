import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { profitTenant, seedPaidOrders, timedAsOwner } from "./support/profit-seed";

/**
 * MM-016 A.1: `public.store_alerts` lee los pedidos de los 60 días una sola vez
 * por llamada. Con 3,000 pedidos completos debe responder en menos de 10 s
 * medidos dentro de la base (límite holgado a propósito: busca una regresión
 * grande, no un microcrono).
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 2, onnotice: () => {} });
const ORDERS = 3000;

let tenant: Awaited<ReturnType<typeof profitTenant>>;

beforeAll(async () => {
  tenant = await profitTenant(admin, `alertas-${Date.now()}`);
  await seedPaidOrders(admin, tenant.storeId, ORDERS, 60);
}, 120_000);

afterAll(async () => {
  await admin.end();
});

describe("store_alerts con 3,000 pedidos en 60 días", () => {
  it("una llamada responde en menos de 10 s y cuenta los dos periodos", async () => {
    const { ms, result } = await timedAsOwner<{ profit: Record<string, unknown> }>(
      admin,
      tenant.ownerId,
      "select public.store_alerts($1)",
      [tenant.storeId],
    );
    console.info(`[MM-016 A.1] store_alerts con ${ORDERS} pedidos: ${ms.toFixed(1)} ms`);
    expect(ms).toBeLessThan(10_000);
    // Días 0–29 en el periodo actual y 30–59 en el anterior: 1,500 cada uno, neta 4000 c/u.
    expect(result.profit).toMatchObject({
      orders: 1500,
      previous_orders: 1500,
      net_profit: 6_000_000,
      previous_net_profit: 6_000_000,
      negative: false,
      drop: null,
    });
  }, 60_000);
});
