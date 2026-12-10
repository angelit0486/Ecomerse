import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

import {
  admin,
  createAuthUser,
  createTenant,
  expectNoSeriousA11yViolations,
  grantPlanFeatures,
  loginNewStaff,
  uniq,
} from "./support";

/**
 * Reporte de rentabilidad (interruptor profit_report): apagado no aparece; la
 * dueña lo enciende en Ajustes → Funciones; la utilidad sale de un pedido real
 * (checkout de la tienda) con el costo del momento de la venta.
 */
const run = uniq();
const ownerEmail = `utilidad-${run}@example.test`;
let tenant: Awaited<ReturnType<typeof createTenant>>;
let ownerId: string;
let variantId: string;
let orderId: string;
let paymentId: string;

async function asOwner<T>(work: (sql: typeof admin) => Promise<T>): Promise<T> {
  return (await admin.begin(async (sql) => {
    await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: ownerId, role: "authenticated", aal: "aal2" })}, true)`;
    await sql`set local role authenticated`;
    return work(sql as unknown as typeof admin);
  })) as T;
}

test.beforeAll(async () => {
  ownerId = await createAuthUser(ownerEmail);
  tenant = await createTenant(`ut${run}`, ownerId);
  await grantPlanFeatures(tenant.storeId);
  await admin`update public.stores set status = 'active', launched_at = now(), tax_rate_bps = 0
               where id = ${tenant.storeId}`;
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${tenant.storeId}, 'Taza de barro', 'taza', 'active', now()) returning id`;
  const [v] = await admin<{ id: string }[]>`
    insert into public.product_variants (store_id, product_id, sku, price, option_signature)
    values (${tenant.storeId}, ${p!.id}, ${`UT-${run}`}, 10000, '') returning id`;
  variantId = v!.id;
  await admin`insert into public.variant_costs (store_id, variant_id, cost)
              values (${tenant.storeId}, ${variantId}, 4000)`;
  await admin`select app.apply_inventory_movement(${tenant.storeId}, l.id, 'initial', 5, 0)
                from public.inventory_levels l where l.variant_id = ${variantId}`;
  const [acct] = await admin<{ id: string }[]>`
    insert into public.payment_accounts (store_id, provider, status, display_name, public_config)
    values (${tenant.storeId}, 'manual', 'active', 'Transferencia', '{"instructions":"CLABE 0123456789"}')
    returning id`;
  const rateId = await asOwner(async (sql) => {
    const [z] = await sql<{ id: string }[]>`
      select public.shipping_upsert_zone(${tenant.storeId}, ${sql.json({ name: "México", countries: ["MX"] })}) as id`;
    const [r] = await sql<{ id: string }[]>`
      select public.shipping_upsert_rate(${tenant.storeId}, ${sql.json({
        zone_id: z!.id,
        name: "Estándar",
        type: "flat",
        price: 9900,
      })}) as id`;
    return r!.id;
  });
  const cart = randomBytes(32).toString("base64url");
  await admin`select storefront.cart_add_item(${tenant.storeId}, ${cart}, ${variantId}, 2)`;
  const [o] = await admin<{ r: { order_id: string; payment: { id: string } } }[]>`
    select storefront.place_order(${tenant.storeId}, ${cart}, ${admin.json({
      email: `cliente-${run}@example.test`,
      customer_name: "Ana Ruiz",
      phone: "222 123 4567",
      shipping_address: {
        recipient_name: "Ana Ruiz",
        line1: "Av. Juárez 10",
        line2: "Centro",
        city: "Puebla",
        region: "Puebla",
        postal_code: "72000",
        country: "MX",
      },
      shipping_rate_id: rateId,
      payment_account_id: acct!.id,
    })}, ${20000 + 9900}, ${`idem-${randomBytes(12).toString("hex")}`},
       ${createHash("sha256").update(randomBytes(32)).digest()}) as r`;
  await admin`select app.confirm_order_payment(${o!.r.payment.id}, 'system', 'manual')`;
  orderId = o!.r.order_id;
  paymentId = o!.r.payment.id;
  // El pago se registra como de pasarela (simulada) para que lleve comisión; los
  // pagos manuales no la llevan. Solo cambia la etiqueta del proveedor.
  await admin.begin(async (sql) => {
    await sql`set local session_replication_role = replica`;
    await sql`update public.payments set provider = 'fake' where id = ${o!.r.payment.id}`;
  });
  // El costo sube después de vender: el reporte conserva el del momento de la venta.
  await admin`update public.variant_costs set cost = 9000 where variant_id = ${variantId}`;
});

test("rentabilidad: apagada no aparece; utilidad con el costo del día de la venta", async ({
  page,
}) => {
  await loginNewStaff(page, ownerEmail);
  const base = `/admin/${tenant.handle}`;
  await page.goto(base);
  await expect(page.getByRole("link", { name: "Rentabilidad", exact: true })).toHaveCount(0);
  expect((await page.goto(`${base}/rentabilidad`))?.status()).toBe(404);

  await page.goto(`${base}/ajustes/funciones`);
  await page
    .getByRole("form", { name: "Rentabilidad" })
    .getByRole("button", { name: "Encender rentabilidad" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "Rentabilidad: encendida." }),
  ).toBeVisible();

  await page.getByRole("link", { name: "Rentabilidad", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Rentabilidad", level: 1 })).toBeVisible();
  // 2 tazas a $100 = $200 de venta (el envío de $99 no cuenta); costo 2 × $40.
  const card = (label: string) =>
    page.locator("dl").first().locator("div").filter({ hasText: label }).locator("dd").first();
  await expect(card("Utilidad")).toHaveText("$120.00");
  await expect(card("Margen")).toHaveText("60.0 %");
  await expect(card("Venta de productos")).toHaveText("$200.00");
  await expect(card("Costo de lo vendido")).toHaveText("$80.00");
  const row = page.getByRole("row").filter({ hasText: "Taza de barro" });
  await expect(row).toContainText("$120.00");
  await expect(row).toContainText("60.0 %");
  await expectNoSeriousA11yViolations(page);

  // Otro periodo sigue mostrando el pedido de hoy.
  await page.getByRole("link", { name: "7 días" }).click();
  await expect(card("Utilidad")).toHaveText("$120.00");

  // ---- Utilidad neta (MM-005): falta el costo de envío y la comisión.
  const neta = page.getByRole("region", { name: "Utilidad neta" });
  const netCard = (label: string) =>
    neta.locator("dl > div").filter({ hasText: label }).locator("dd").first();
  await expect(neta.getByRole("status")).toContainText("Falta 1 pedido sin costo de envío");
  await expect(netCard("Comisiones (estimadas)")).toHaveText("$0.00");
  await expect(netCard("Utilidad neta")).toHaveText("$0.00");

  // La dueña configura la comisión de su pasarela: 3.6 % + $4.00 por pago.
  const feeForm = page.getByRole("form", { name: "Comisión de tu medio de pago" });
  await feeForm.getByLabel("Porcentaje por pago").fill("3.6");
  await feeForm.getByLabel("Monto fijo por pago").fill("4");
  await feeForm.getByRole("button", { name: "Guardar comisión" }).click();
  await expect(feeForm.getByRole("status")).toHaveText("Comisión guardada.");

  // Y captura lo que pagó por enviar el pedido.
  await page.goto(`${base}/pedidos/${orderId}`);
  const envio = page.getByRole("region", { name: "Costo real del envío" });
  await expect(envio).toContainText("Sin capturar");
  await envio.getByLabel("Lo que pagaste por enviarlo").fill("85");
  await envio.getByRole("button", { name: "Guardar costo de envío" }).click();
  await expect(envio.getByRole("status")).toHaveText("Costo de envío guardado.");
  await page.reload();
  await expect(page.getByRole("region", { name: "Costo real del envío" })).toContainText(
    "Capturado: $85.00",
  );

  // Comisión: 3.6 % de $299 = 1076.4 ¢ → $10.76, + $4.00 = $14.76.
  // Neta = $120 − $14.76 − $85 + $99 (envío cobrado, sin impuesto) = $119.24.
  await page.goto(`${base}/rentabilidad`);
  await expect(netCard("Comisiones (estimadas)")).toHaveText("$14.76");
  await expect(netCard("Envío (costo real)")).toHaveText("$85.00");
  await expect(netCard("Utilidad neta")).toHaveText("$119.24");
  await expect(neta.getByRole("status")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);

  // ---- Comisión real del procesador (MM-008). La pasarela simulada pasa a ser
  // Stripe y avisa que cobró $12.00 (lo que haría el webhook con el interruptor).
  const toggle = async (on: boolean) => {
    const name = "Comisión real del procesador";
    await page.goto(`${base}/ajustes/funciones`);
    await page
      .getByRole("form", { name })
      .getByRole("button", { name: `${on ? "Encender" : "Apagar"} ${name.toLowerCase()}` })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: `${name}: ${on ? "encendida" : "apagada"}.` }),
    ).toBeVisible();
  };
  await admin.begin(async (sql) => {
    await sql`set local session_replication_role = replica`;
    await sql`update public.payments set provider = 'stripe' where id = ${paymentId}`;
  });
  const record = async () =>
    (
      await admin<{ ok: boolean }[]>`
        select system.record_payment_fee(${tenant.storeId}, ${paymentId}, 1200, 'MXN', 'stripe') as ok`
    )[0]!.ok;
  // Apagado no se registra nada.
  expect(await record()).toBe(false);
  await toggle(true);
  expect(await record()).toBe(true);
  await page.goto(`${base}/rentabilidad`);
  await expect(netCard("Comisiones")).toHaveText("$12.00");
  await expect(neta.locator("dl > div").filter({ hasText: "Comisiones" })).toContainText(
    "El pago tiene la comisión real del procesador.",
  );
  // Neta = $120 − $12.00 − $85 + $99 = $122.00.
  await expect(netCard("Utilidad neta")).toHaveText("$122.00");
  await expectNoSeriousA11yViolations(page);

  // Apagado de nuevo, la pantalla vuelve a ser la de antes (todo estimado).
  await toggle(false);
  await page.goto(`${base}/rentabilidad`);
  await expect(netCard("Comisiones (estimadas)")).toHaveText("$14.76");
  await expect(netCard("Utilidad neta")).toHaveText("$119.24");
  await expect(neta).not.toContainText("comisión real");

  // ---- Utilidad por canal (MM-009): apagada no hay enlace ni página.
  await expect(page.getByRole("link", { name: "Ver utilidad por canal" })).toHaveCount(0);
  expect((await page.goto(`${base}/rentabilidad/canales`))?.status()).toBe(404);
  const channelToggle = async (on: boolean) => {
    const name = "Utilidad por canal";
    await page.goto(`${base}/ajustes/funciones`);
    await page
      .getByRole("form", { name })
      .getByRole("button", { name: `${on ? "Encender" : "Apagar"} ${name.toLowerCase()}` })
      .click();
    await expect(
      page.getByRole("status").filter({ hasText: `${name}: ${on ? "encendida" : "apagada"}.` }),
    ).toBeVisible();
  };
  await channelToggle(true);
  await page.goto(`${base}/rentabilidad`);
  await page.getByRole("link", { name: "Ver utilidad por canal" }).click();
  await expect(page.getByRole("heading", { name: "Utilidad por canal", level: 1 })).toBeVisible();
  // El mismo pedido, con la misma cuenta que la utilidad neta: $119.24.
  const online = page.getByRole("row").filter({ hasText: "Tienda en línea" });
  await expect(online).toContainText("$200.00");
  await expect(online).toContainText("$14.76");
  await expect(online).toContainText("$119.24");
  await expect(page.getByRole("row").filter({ hasText: "Total" })).toContainText("$119.24");
  await expect(
    page.getByRole("columnheader", { name: "Utilidad (pedidos completos)" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Los ingresos cuentan todos los pedidos; la utilidad solo los de costos completos.",
    ),
  ).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
  await expectNoSeriousA11yViolations(page);

  // ---- Descarga CSV (MM-013): las mismas cifras que la pantalla, sin datos del cliente.
  const [channelCsv] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Descargar CSV" }).click(),
  ]);
  expect(channelCsv.suggestedFilename()).toMatch(/-utilidad-por-canal-\d{4}-\d{2}-\d{2}-a-/);
  const channelText = await readFile((await channelCsv.path())!, "utf8");
  const channelLines = channelText
    .replace(/^\uFEFF/, "")
    .trim()
    .split("\r\n");
  expect(channelLines[0]).toBe(
    "Canal,Pedidos,Ingresos,Utilidad (pedidos completos),Comisiones,Costo de envío,Envío cobrado sin impuesto,Utilidad neta,Pedidos en la utilidad neta,Pedidos fuera",
  );
  expect(channelLines.find((l) => l.startsWith("Tienda en línea,"))).toContain(",14.76,");
  expect(channelLines.at(-1)).toMatch(/^Total,.*,119\.24,\d+,\d+$/);

  await page.goto(`${base}/rentabilidad`);
  const [orderCsv] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("link", { name: "Descargar CSV" }).click(),
  ]);
  expect(orderCsv.suggestedFilename()).toMatch(/-utilidad-por-pedido-/);
  const orderText = await readFile((await orderCsv.path())!, "utf8");
  const orderLines = orderText
    .replace(/^\uFEFF/, "")
    .trim()
    .split("\r\n");
  expect(orderLines[0]).toBe(
    "Pedido,Fecha,Canal,Ingresos,Costo de producto,Reembolsos,Comisión de pago,Comisión real,Envío cobrado sin impuesto,Costo de envío,Utilidad,Utilidad neta,Costos completos",
  );
  const paidRow = orderLines.find((l) => l.endsWith(",119.24,sí"));
  expect(paidRow).toContain(",Tienda en línea,200.00,");
  expect(paidRow).toContain(",14.76,no,");
  expect(orderText).not.toContain("@example.test");

  await channelToggle(false);
  expect((await page.goto(`${base}/rentabilidad/canales`))?.status()).toBe(404);
});

test("otra tienda no ve la rentabilidad ni el costo de envío de esta", async ({ page }) => {
  const otherEmail = `utilidad-otra-${run}@example.test`;
  const otherId = await createAuthUser(otherEmail);
  await createTenant(`uo${run}`, otherId);
  await loginNewStaff(page, otherEmail);
  const base = `/admin/${tenant.handle}`;
  expect((await page.goto(`${base}/rentabilidad`))?.status()).toBe(404);
  expect((await page.goto(`${base}/pedidos/${orderId}`))?.status()).toBe(404);
  expect((await page.goto(`${base}/rentabilidad/canales`))?.status()).toBe(404);
  // Ni la descarga CSV (MM-013): nunca responde un archivo a quien no es de la tienda.
  const csv = await page.request.get(`${base}/rentabilidad/exportar?vista=pedidos`, {
    maxRedirects: 0,
  });
  expect([403, 404]).toContain(csv.status());
  expect(csv.headers()["content-type"] ?? "").not.toContain("text/csv");
  // Ni por la API: la RPC exige pertenecer a la tienda.
  const err = await admin
    .begin(async (sql) => {
      await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: otherId, role: "authenticated", aal: "aal2" })}, true)`;
      await sql`set local role authenticated`;
      await sql`select public.profit_order_shipping_cost(${tenant.storeId}, ${orderId})`;
      return null;
    })
    .catch((e: Error) => e.message);
  expect(err).toBe("forbidden");
  // Tampoco ve sus comisiones reales (RLS de payment_processor_fees).
  const [fees] = await admin.begin(async (sql) => {
    await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: otherId, role: "authenticated", aal: "aal2" })}, true)`;
    await sql`set local role authenticated`;
    return sql<{ n: number }[]>`
      select count(*)::int as n from public.payment_processor_fees where store_id = ${tenant.storeId}`;
  });
  expect(fees!.n).toBe(0);
});

test("compara con el periodo anterior y avisa en Inicio cuando la utilidad cae (MM-014)", async ({
  page,
}) => {
  const email = `utilidad-cae-${run}@example.test`;
  const userId = await createAuthUser(email);
  const t = await createTenant(`uc${run}`, userId);
  await grantPlanFeatures(t.storeId);
  await admin`update public.stores set status = 'active', launched_at = now(), tax_rate_bps = 0
               where id = ${t.storeId}`;
  // Rentabilidad, utilidad por canal y «Salud de tu tienda» encendidas.
  await admin`
    insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
    select f.key, 'store', ${t.storeId}, true, app.store_toggle_reason()
      from unnest(array['profit_report', 'profit_by_channel', 'store_health']) as f(key)
    on conflict (flag_key, scope, scope_id) do update set enabled = true`;
  const variant = async (slug: string, cost: number) => {
    const [p] = await admin<{ id: string }[]>`
      insert into public.products (store_id, title, slug, status, published_at)
      values (${t.storeId}, ${slug}, ${slug}, 'active', now()) returning id`;
    const [v] = await admin<{ id: string }[]>`
      insert into public.product_variants (store_id, product_id, sku, price, option_signature)
      values (${t.storeId}, ${p!.id}, ${`${slug}-${run}`}, 10000, '') returning id`;
    await admin`insert into public.variant_costs (store_id, variant_id, cost)
                values (${t.storeId}, ${v!.id}, ${cost})`;
    return { productId: p!.id, variantId: v!.id };
  };
  // Pedidos pagados sin envío (costos completos), de 10000 cada uno.
  const sell = async (item: { productId: string; variantId: string }, daysAgo: number) => {
    await admin.begin(async (sql) => {
      const [o] = await sql<{ id: string }[]>`
        insert into public.orders (store_id, number, display_number, checkout_idempotency_key, email,
                                   customer_name, requires_shipping, currency, prices_include_tax,
                                   tax_rate_bps, tax_applies_to_shipping, subtotal, total)
        select ${t.storeId}, n, '#' || n, ${`e2e-${randomBytes(8).toString("hex")}`},
               ${`cliente-${run}@example.test`}, 'Cliente', false, 'MXN', false, 0, false, 10000, 10000
          from (select coalesce(max(o.number), 1000) + 1 as n from public.orders o
                 where o.store_id = ${t.storeId}) x
        returning id`;
      await sql`
        insert into public.order_items (store_id, order_id, variant_id, product_id, product_title,
                                        product_type, requires_shipping, unit_price, quantity,
                                        discount_allocation, tax_amount, line_total)
        values (${t.storeId}, ${o!.id}, ${item.variantId}, ${item.productId}, 'Producto', 'physical',
                false, 10000, 1, 0, 0, 10000)`;
      await sql`set local session_replication_role = replica`;
      await sql`update public.orders set paid_total = 10000, status = 'open', payment_status = 'paid',
                       source = 'storefront', paid_at = now() - make_interval(days => ${daysAgo})
                 where id = ${o!.id}`;
    });
  };
  const barato = await variant("barato", 2000);
  const caro = await variant("caro", 9000);
  // 30 días anteriores: 5 × 8000 = $400.00. Últimos 30 días: 5 × 1000 = $50.00 (−87.5 %).
  for (let i = 0; i < 5; i++) await sell(barato, 40);
  for (let i = 0; i < 5; i++) await sell(caro, 3);

  await loginNewStaff(page, email);
  const base = `/admin/${t.handle}`;

  await page.goto(`${base}/rentabilidad`);
  await expect(page.getByText("↓ −87.5 % vs. periodo anterior").first()).toBeVisible();
  await expect(page.getByText("= igual que el periodo anterior").first()).toBeVisible();

  await page.goto(`${base}/rentabilidad/canales`);
  await expect(
    page.getByRole("columnheader", { name: "Utilidad neta vs. anterior (pedidos completos)" }),
  ).toBeVisible();
  await expect(page.getByText("↓ −87.5 % vs. periodo anterior").first()).toBeVisible();

  await page.goto(base);
  const alert = page.getByRole("listitem").filter({ hasText: "Utilidad neta a la baja" });
  await expect(alert).toContainText(
    "Tu utilidad neta bajó 87 % frente al mes anterior ($50.00 contra $400.00).",
  );
  await expect(alert).toContainText("La mayor caída está en «Tienda en línea».");
  await alert.getByRole("link", { name: "Ver rentabilidad de los últimos 30 días" }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/rentabilidad\\?rango=30$`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Rentabilidad");
  await expectNoSeriousA11yViolations(page);

  // La otra tienda no ve nada de esta ni recibe su alerta.
  await page.goto(`/admin/${tenant.handle}`);
  await expect(page.getByText("Utilidad neta a la baja")).toHaveCount(0);
});

test("Inicio muestra la utilidad neta solo con Rentabilidad y Rentabilidad señala productos con pérdida (MM-015)", async ({
  page,
}) => {
  const email = `utilidad-inicio-${run}@example.test`;
  const userId = await createAuthUser(email);
  const t = await createTenant(`ui${run}`, userId);
  await grantPlanFeatures(t.storeId);
  await admin`update public.stores set status = 'active', launched_at = now(), tax_rate_bps = 0
               where id = ${t.storeId}`;
  const variant = async (slug: string, title: string, cost: number | null) => {
    const [p] = await admin<{ id: string }[]>`
      insert into public.products (store_id, title, slug, status, published_at)
      values (${t.storeId}, ${title}, ${slug}, 'active', now()) returning id`;
    const [v] = await admin<{ id: string }[]>`
      insert into public.product_variants (store_id, product_id, sku, price, option_signature)
      values (${t.storeId}, ${p!.id}, ${`${slug}-${run}`}, 10000, '') returning id`;
    if (cost !== null) {
      await admin`insert into public.variant_costs (store_id, variant_id, cost)
                  values (${t.storeId}, ${v!.id}, ${cost})`;
    }
    return { productId: p!.id, variantId: v!.id, title };
  };
  // Un pedido pagado hoy, sin envío, de $100.00.
  const sell = async (item: { productId: string; variantId: string; title: string }) => {
    await admin.begin(async (sql) => {
      const [o] = await sql<{ id: string }[]>`
        insert into public.orders (store_id, number, display_number, checkout_idempotency_key, email,
                                   customer_name, requires_shipping, currency, prices_include_tax,
                                   tax_rate_bps, tax_applies_to_shipping, subtotal, total)
        select ${t.storeId}, n, '#' || n, ${`e2e-${randomBytes(8).toString("hex")}`},
               ${`cliente-${run}@example.test`}, 'Cliente', false, 'MXN', false, 0, false, 10000, 10000
          from (select coalesce(max(o.number), 1000) + 1 as n from public.orders o
                 where o.store_id = ${t.storeId}) x
        returning id`;
      await sql`
        insert into public.order_items (store_id, order_id, variant_id, product_id, product_title,
                                        product_type, requires_shipping, unit_price, quantity,
                                        discount_allocation, tax_amount, line_total)
        values (${t.storeId}, ${o!.id}, ${item.variantId}, ${item.productId}, ${item.title}, 'physical',
                false, 10000, 1, 0, 0, 10000)`;
      await sql`set local session_replication_role = replica`;
      await sql`update public.orders set paid_total = 10000, status = 'open', payment_status = 'paid',
                       source = 'storefront', paid_at = now() - interval '1 hour'
                 where id = ${o!.id}`;
    });
  };
  const perdida = await variant("perdida", "Lámpara con pérdida", 12000);
  const sinCosto = await variant("sincosto", "Cojín sin costo", null);
  await sell(perdida);
  await sell(sinCosto);

  await loginNewStaff(page, email);
  const base = `/admin/${t.handle}`;
  const utilidad = page.getByRole("region", { name: "Utilidad neta" });

  // Rentabilidad apagada: Inicio no muestra la tarjeta.
  await page.goto(base);
  await expect(page.getByRole("heading", { name: "Ventas · ", exact: false })).toBeVisible();
  await expect(utilidad).toHaveCount(0);

  await admin`
    insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
    values ('profit_report', 'store', ${t.storeId}, true, app.store_toggle_reason())
    on conflict (flag_key, scope, scope_id) do update set enabled = true`;

  // Encendida: la misma utilidad neta que Rentabilidad (−$20.00: $100 − $120 de costo).
  await page.goto(base);
  await expect(utilidad.getByTestId("profit-value")).toContainText("20.00");
  await expect(utilidad).toContainText("De 1 pedido con todos sus costos.");
  await expect(utilidad).toContainText("1 pedido queda fuera: le falta algún costo.");
  await expectNoSeriousA11yViolations(page);
  await utilidad.getByRole("link", { name: "Ver rentabilidad" }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/rentabilidad\\?rango=30$`));

  const riesgo = page.getByRole("region", { name: "Productos con pérdida o margen bajo" });
  const row = riesgo.getByRole("row").filter({ hasText: "Lámpara con pérdida" });
  await expect(row).toContainText("−20 %");
  await expect(riesgo).toContainText("1 producto sin costo capturado");
  await expect(riesgo.getByRole("link", { name: "Cojín sin costo" })).toHaveAttribute(
    "href",
    `${base}/productos/${sinCosto.productId}`,
  );
  await expectNoSeriousA11yViolations(page);
  await row.getByRole("link", { name: "Lámpara con pérdida" }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/productos/${perdida.productId}$`));

  // La otra tienda no ve la tarjeta de esta.
  await page.goto(`/admin/${tenant.handle}`);
  await expect(page.getByText("Lámpara con pérdida")).toHaveCount(0);
});

test("utilidad mes a mes: dos meses, el mes en curso y la comparación (MM-016)", async ({
  page,
}) => {
  const email = `utilidad-mensual-${run}@example.test`;
  const userId = await createAuthUser(email);
  const t = await createTenant(`um${run}`, userId);
  await grantPlanFeatures(t.storeId);
  await admin`update public.stores set status = 'active', launched_at = now(), tax_rate_bps = 0
               where id = ${t.storeId}`;
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${t.storeId}, 'Vela de soya', 'vela', 'active', now()) returning id`;
  const [v] = await admin<{ id: string }[]>`
    insert into public.product_variants (store_id, product_id, sku, price, option_signature)
    values (${t.storeId}, ${p!.id}, ${`vela-${run}`}, 10000, '') returning id`;
  await admin`insert into public.variant_costs (store_id, variant_id, cost)
              values (${t.storeId}, ${v!.id}, 4000)`;
  // Un pedido de $100.00 sin envío. `monthsAgo = 1`: el día 1 del mes anterior a
  // mediodía (en la zona de la tienda), así que cae dentro de «los mismos N días
  // del mes anterior» con que se compara el mes en curso (MM-017 A.4).
  const sell = async (monthsAgo: 0 | 1) => {
    await admin.begin(async (sql) => {
      const [o] = await sql<{ id: string }[]>`
        insert into public.orders (store_id, number, display_number, checkout_idempotency_key, email,
                                   customer_name, requires_shipping, currency, prices_include_tax,
                                   tax_rate_bps, tax_applies_to_shipping, subtotal, total)
        select ${t.storeId}, n, '#' || n, ${`e2e-${randomBytes(8).toString("hex")}`},
               ${`cliente-${run}@example.test`}, 'Cliente', false, 'MXN', false, 0, false, 10000, 10000
          from (select coalesce(max(o.number), 1000) + 1 as n from public.orders o
                 where o.store_id = ${t.storeId}) x
        returning id`;
      await sql`
        insert into public.order_items (store_id, order_id, variant_id, product_id, product_title,
                                        product_type, requires_shipping, unit_price, quantity,
                                        discount_allocation, tax_amount, line_total)
        values (${t.storeId}, ${o!.id}, ${v!.id}, ${p!.id}, 'Vela de soya', 'physical',
                false, 10000, 1, 0, 0, 10000)`;
      await sql`set local session_replication_role = replica`;
      await sql`update public.orders o set paid_total = 10000, status = 'open', payment_status = 'paid',
                       source = 'storefront',
                       paid_at = case when ${monthsAgo} = 0 then now()
                         else (date_trunc('month', now() at time zone s.timezone)
                               - interval '1 month' + interval '12 hours')
                              at time zone s.timezone end
                  from public.stores s
                 where o.id = ${o!.id} and s.id = o.store_id`;
    });
  };
  await sell(1);
  // El costo sube antes de la venta de este mes: la neta baja de $60.00 a $30.00.
  await admin`update public.variant_costs set cost = 7000 where variant_id = ${v!.id}`;
  await sell(0);

  await loginNewStaff(page, email);
  const base = `/admin/${t.handle}`;

  // Rentabilidad apagada: la página mensual no existe.
  expect((await page.goto(`${base}/rentabilidad/mensual`))?.status()).toBe(404);

  await admin`
    insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
    values ('profit_report', 'store', ${t.storeId}, true, app.store_toggle_reason())
    on conflict (flag_key, scope, scope_id) do update set enabled = true`;

  // El enlace de Rentabilidad llega a la página.
  await page.goto(`${base}/rentabilidad`);
  await page.getByRole("link", { name: "Ver mes a mes" }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/rentabilidad/mensual$`));
  await expect(page.getByRole("heading", { name: "Utilidad mes a mes" })).toBeVisible();

  const rows = page.getByRole("table").getByRole("row");
  await expect(rows).toHaveCount(13); // encabezado + 12 meses
  const current = rows.filter({ hasText: "(en curso)" });
  await expect(current).toHaveCount(1);
  await expect(current).toContainText("30.00");
  await expect(current).toContainText(
    /↓ −50 % vs\. (los mismos \d+ días|el primer día) del mes anterior/,
  );
  await expect(page.getByText("No se pudo comparar el mes en curso.")).toHaveCount(0);
  const previous = rows.nth(11);
  await expect(previous).toContainText("60.00");
  await expect(previous).toContainText("Sin datos en el periodo anterior");
  await expect(page.getByText(/^Mes en curso: lleva \d+ días?\.$/)).toBeVisible();
  await expect(rows.filter({ hasText: "Sin pedidos" })).toHaveCount(10);
  await expectNoSeriousA11yViolations(page);
});
