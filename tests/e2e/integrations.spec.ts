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
 * API pública y webhooks (MM-007, interruptor public_api): la dueña crea una
 * llave, la ve una sola vez, la usa contra /api/v1 y la revoca; ve un destino
 * y una entrega simulada que falló y la reintenta. Otra tienda no ve nada.
 */
const run = uniq();
const ownerEmail = `integra-${run}@example.test`;
let tenant: Awaited<ReturnType<typeof createTenant>>;
// Sin PAYMENT_CREDENTIALS_KEY (como en CI) los webhooks quedan apagados y el panel lo dice.
const webhooksReady = Boolean(process.env.PAYMENT_CREDENTIALS_KEY);

test.beforeAll(async () => {
  const ownerId = await createAuthUser(ownerEmail);
  tenant = await createTenant(`ig${run}`, ownerId);
  await grantPlanFeatures(tenant.storeId);
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${tenant.storeId}, ${`Café de olla ${run}`}, ${`cafe-${run}`}, 'active', now()) returning id`;
  await admin`insert into public.product_variants (store_id, product_id, sku, price, option_signature)
              values (${tenant.storeId}, ${p!.id}, ${`IG-${run}`}, 18900, '')`;
});

test("llave una vez, /api/v1, revocación; destino y entrega simulada con reintento", async ({
  page,
}) => {
  await loginNewStaff(page, ownerEmail);
  const base = `/admin/${tenant.handle}`;

  // Sin el interruptor, la página no existe.
  expect((await page.goto(`${base}/ajustes/integraciones`))?.status()).toBe(404);

  await page.goto(`${base}/ajustes/funciones`);
  await page
    .getByRole("form", { name: "API e integraciones" })
    .getByRole("button", { name: "Encender api e integraciones" })
    .click();
  await expect(
    page.getByRole("status").filter({ hasText: "API e integraciones: encendida." }),
  ).toBeVisible();

  await page.goto(`${base}/ajustes/integraciones`);
  await expect(page.getByRole("heading", { name: "Integraciones", level: 1 })).toBeVisible();
  await expect(page.getByText("Todavía no tienes llaves.")).toBeVisible();

  await page.getByLabel("Nombre").fill("ERP del almacén");
  await page.getByLabel("Inventario (lectura)").uncheck();
  await page.getByRole("button", { name: "Crear llave" }).click();
  const reveal = page.getByTestId("reveal-once");
  await expect(reveal).toBeVisible();
  const key = (await reveal.textContent())!.trim();
  expect(key).toMatch(/^pruva_[0-9a-f]{12}_[A-Za-z0-9_-]{43}$/);

  // La base no guarda la llave, solo su prefijo y su huella.
  const [row] = await admin<{ key_prefix: string; key_hash: string }[]>`
    select key_prefix, key_hash from public.store_api_keys where store_id = ${tenant.storeId}`;
  expect(key.startsWith(row!.key_prefix)).toBe(true);
  expect(row!.key_hash).not.toContain(key);

  // Al recargar ya no se muestra: solo el prefijo.
  await page.reload();
  await expect(page.getByTestId("reveal-once")).toHaveCount(0);
  await expect(page.getByText(`${row!.key_prefix}_…`)).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  const auth = { authorization: `Bearer ${key}` };
  const products = await page.request.get("/api/v1/products", { headers: auth });
  expect(products.status()).toBe(200);
  const body = (await products.json()) as { data: { variants: { price: number }[] }[] };
  expect(body.data).toHaveLength(1);
  expect(body.data[0]!.variants[0]!.price).toBe(18900);
  // Sin el alcance de inventario.
  expect((await page.request.get("/api/v1/inventory", { headers: auth })).status()).toBe(403);
  expect((await page.request.get("/api/v1/products")).status()).toBe(401);

  await page.getByRole("button", { name: "Revocar" }).click();
  await page.getByRole("button", { name: "Confirmar revocar ERP del almacén" }).click();
  await expect(page.getByText("(revocada)")).toBeVisible();
  expect((await page.request.get("/api/v1/products", { headers: auth })).status()).toBe(401);

  // Webhooks: destino y entrega simulada con reintento manual (misma sesión: la
  // dueña ya activó su verificación en dos pasos).
  await page.goto(`${base}/ajustes/integraciones`);

  if (webhooksReady) {
    await page.getByLabel("Dirección (https)").fill("https://erp.ejemplo.com/pruva");
    await page.getByRole("button", { name: "Crear destino" }).click();
    await expect(page.getByTestId("reveal-once")).toContainText("whsec_");
    const first = (await page.getByTestId("reveal-once").textContent())!.trim();

    // MM-009: rotar el secreto, con confirmación; el nuevo se ve una sola vez.
    await page.reload();
    await page.getByRole("button", { name: "Rotar secreto" }).click();
    await page
      .getByRole("button", { name: "Confirmar rotar el secreto de https://erp.ejemplo.com/pruva" })
      .click();
    const rotated = page.getByTestId("reveal-once");
    await expect(rotated).toContainText("whsec_");
    expect((await rotated.textContent())!.trim()).not.toBe(first);
    await page.reload();
    await expect(page.getByTestId("reveal-once")).toHaveCount(0);
    const [audit] = await admin<{ n: number }[]>`
      select count(*)::int as n from audit.audit_logs
       where store_id = ${tenant.storeId} and action = 'webhook_endpoint.secret_rotated'`;
    expect(audit!.n).toBe(1);
  } else {
    // Sin la clave tampoco se puede rotar.
    await expect(page.getByRole("button", { name: "Rotar secreto" })).toHaveCount(0);
    await expect(
      page.getByRole("status").filter({ hasText: "PAYMENT_CREDENTIALS_KEY" }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Crear destino" })).toHaveCount(0);
  }

  // Entrega simulada: el destino ficticio respondió 503 dos veces.
  const [endpoint] = await admin<{ id: string }[]>`
    insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext)
    values (${tenant.storeId}, 'https://destino-simulado.example.test/h', array['order.paid'], 'v1.simulado.e2e.x')
    returning id`;
  const [delivery] = await admin<{ id: string }[]>`
    insert into public.webhook_deliveries
      (store_id, endpoint_id, event_id, event_type, payload, status, attempts, response_status, last_error)
    values (${tenant.storeId}, ${endpoint!.id}, gen_random_uuid(), 'order.paid', '{"type":"order.paid"}',
            'failed', 2, 503, 'http_503')
    returning id`;

  await page.reload();
  await expect(page.getByText("https://destino-simulado.example.test/h").first()).toBeVisible();
  const deliveryRow = page.getByRole("row").filter({ hasText: "Pedido pagado" });
  await expect(deliveryRow).toContainText("Falló, se reintentará");
  await expect(deliveryRow).toContainText("503");
  await deliveryRow.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Reintento en cola." })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: "Pedido pagado" })).toContainText(
    "En espera",
  );
  const [d] = await admin<{ status: string; attempts: number }[]>`
    select status, attempts from public.webhook_deliveries where id = ${delivery!.id}`;
  expect(d).toEqual({ status: "pending", attempts: 0 });
});

test("otra tienda no ve las integraciones de esta", async ({ page }) => {
  const otherEmail = `integra-otra-${run}@example.test`;
  const otherId = await createAuthUser(otherEmail);
  await createTenant(`io${run}`, otherId);
  await loginNewStaff(page, otherEmail);
  expect((await page.goto(`/admin/${tenant.handle}/ajustes/integraciones`))?.status()).toBe(404);
  const rows = await admin.begin(async (sql) => {
    await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: otherId, role: "authenticated", aal: "aal2" })}, true)`;
    await sql`set local role authenticated`;
    return sql`select
      (select count(*)::int from public.store_api_keys where store_id = ${tenant.storeId}) as keys,
      (select count(*)::int from public.webhook_endpoints where store_id = ${tenant.storeId}) as endpoints,
      (select count(*)::int from public.webhook_deliveries where store_id = ${tenant.storeId}) as deliveries`;
  });
  expect(rows[0]).toEqual({ keys: 0, endpoints: 0, deliveries: 0 });
});

test("sin el plan, la API aparece bloqueada y no se puede encender; otra tienda no cambia (MM-010)", async ({
  page,
}) => {
  const email = `integra-sin-${run}@example.test`;
  const ownerId = await createAuthUser(email);
  const bare = await createTenant(`in${run}`, ownerId);
  await loginNewStaff(page, email);
  await page.goto(`/admin/${bare.handle}/ajustes/funciones`);
  const card = page.getByRole("form", { name: "API e integraciones" });
  await expect(card).toContainText("Tu plan no la incluye. Pídela a tu asesor o cambia de plan.");
  await expect(card.getByRole("button")).toHaveCount(0);
  expect((await page.goto(`/admin/${bare.handle}/ajustes/integraciones`))?.status()).toBe(404);
  // La tienda con el plan conserva lo suyo.
  const [row] = await admin<{ on: boolean }[]>`
    select app.flag_enabled('public_api', ${tenant.storeId}) as on`;
  expect(row?.on).toBe(true);
});
