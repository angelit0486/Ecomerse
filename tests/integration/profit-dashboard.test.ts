import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { profitTenant, seedPaidOrders, timedAsOwner } from "./support/profit-seed";

/**
 * MM-017 A.3: `public.dashboard_profit` (tarjeta de Inicio) y
 * `public.profit_products_at_risk` (Rentabilidad) recorren los pedidos del
 * rango. Con 3,000 pedidos completos en 60 días, cada una sobre 30 días debe
 * responder en menos de 10 s medidos dentro de la base (límite holgado: busca
 * una regresión grande, no un microcrono).
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 2, onnotice: () => {} });
const ORDERS = 3000;

let tenant: Awaited<ReturnType<typeof profitTenant>>;
let today: string;

beforeAll(async () => {
  tenant = await profitTenant(admin, `inicio-${Date.now()}`);
  await seedPaidOrders(admin, tenant.storeId, ORDERS, 60);
  const [row] = await admin<{ d: string }[]>`
    select to_char((now() at time zone ${tenant.timezone})::date, 'YYYY-MM-DD') as d`;
  today = row!.d;
}, 120_000);

afterAll(async () => {
  await admin.end();
});

describe("rentabilidad de Inicio con 3,000 pedidos en 60 días", () => {
  it("dashboard_profit de 30 días responde en menos de 10 s", async () => {
    const { ms, result } = await timedAsOwner<{
      orders: number;
      net_orders: number;
      orders_excluded: number;
      net_profit: number;
    }>(admin, tenant.ownerId, "select public.dashboard_profit($1, $2::date - 29, $2::date)", [
      tenant.storeId,
      today,
    ]);
    console.info(
      `[MM-017 A.3] dashboard_profit 30 días con ${ORDERS} pedidos: ${ms.toFixed(1)} ms`,
    );
    expect(ms).toBeLessThan(10_000);
    // La mitad del reparto cae en la ventana; todos son completos (neta 4000 c/u).
    expect(result.orders).toBeGreaterThan(1000);
    expect(result.orders).toBeLessThan(ORDERS);
    expect(result.net_orders).toBe(result.orders);
    expect(result.orders_excluded).toBe(0);
    expect(Number(result.net_profit)).toBe(result.orders * 4000);
  }, 60_000);

  it("profit_products_at_risk de 30 días responde en menos de 10 s", async () => {
    const { ms, result } = await timedAsOwner<{
      products: unknown[];
      products_at_risk: number;
      products_without_cost: number;
    }>(
      admin,
      tenant.ownerId,
      "select public.profit_products_at_risk($1, $2::date - 29, $2::date)",
      [tenant.storeId, today],
    );
    console.info(
      `[MM-017 A.3] profit_products_at_risk 30 días con ${ORDERS} pedidos: ${ms.toFixed(1)} ms`,
    );
    expect(ms).toBeLessThan(10_000);
    // Margen del 40 %: el único producto no está en riesgo y tiene costo.
    expect(result.products_at_risk).toBe(0);
    expect(result.products).toEqual([]);
    expect(result.products_without_cost).toBe(0);
  }, 60_000);
});
