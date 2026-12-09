import { randomBytes } from "node:crypto";

import { expect, test } from "@playwright/test";

import {
  admin,
  createAuthUser,
  createTenant,
  expectNoSeriousA11yViolations,
  loginNewStaff,
  runJobs,
  uniq,
} from "./support";

/**
 * Margen de seguridad (MM-006, interruptor safety_margin): la dueña lo enciende,
 * fija un margen mínimo con pausa automática; el job diario pausa el producto
 * cuyo costo subió (deja de verse en la tienda) y solo ella lo reactiva.
 */
const run = uniq();
const ownerEmail = `margen-${run}@example.test`;
const title = `Termo de acero ${run}`;
let tenant: Awaited<ReturnType<typeof createTenant>>;
let ownerId: string;
let productId: string;
let slug: string;

test.beforeAll(async () => {
  ownerId = await createAuthUser(ownerEmail);
  tenant = await createTenant(`mg${run}`, ownerId);
  await admin`update public.stores set status = 'active', launched_at = now(), tax_rate_bps = 0
               where id = ${tenant.storeId}`;
  slug = `termo-${run}`;
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${tenant.storeId}, ${title}, ${slug}, 'active', now()) returning id`;
  productId = p!.id;
  const [v] = await admin<{ id: string }[]>`
    insert into public.product_variants (store_id, product_id, sku, price, option_signature)
    values (${tenant.storeId}, ${productId}, ${`MG-${run}`}, 10000, '') returning id`;
  // El proveedor subió el costo: $85 sobre $100 = 15 % de margen.
  await admin`insert into public.variant_costs (store_id, variant_id, cost)
              values (${tenant.storeId}, ${v!.id}, 8500)`;
  await admin`select app.apply_inventory_movement(${tenant.storeId}, l.id, 'initial', 5, 0)
                from public.inventory_levels l where l.variant_id = ${v!.id}`;
});

const storeUrl = () => `http://${tenant.handle}.localhost:3000`;

test("margen de seguridad: avisa, pausa con el job y solo la dueña reactiva", async ({ page }) => {
  await loginNewStaff(page, ownerEmail);
  const base = `/admin/${tenant.handle}`;

  await page.goto(`${base}/ajustes/funciones`);
  for (const name of ["Rentabilidad", "Margen de seguridad"]) {
    await page
      .getByRole("form", { name })
      .getByRole("button", { name: `Encender ${name.toLowerCase()}` })
      .click();
    await expect(page.getByRole("status").filter({ hasText: `${name}: encendida.` })).toBeVisible();
  }

  await page.goto(`${base}/rentabilidad`);
  const section = page.getByRole("region", { name: "Margen de seguridad" });
  await expect(section).toContainText("Configura un margen mínimo");
  const form = page.getByRole("form", { name: "Margen de seguridad" });
  await form.getByLabel("Margen mínimo").fill("20");
  await form.getByLabel("Pausar automáticamente").check();
  await form.getByRole("button", { name: "Guardar margen" }).click();
  await expect(form.getByRole("status")).toContainText("Margen guardado.");

  // Antes del job el producto se vende.
  expect((await page.goto(`${storeUrl()}/productos/${slug}`))?.status()).toBe(200);

  // El job diario (encolado aquí con su propia clave para no depender del día).
  await admin`select app.enqueue_job('catalog.safety_margin', '{}'::jsonb, null,
                                     ${`e2e-margen-${run}-${randomBytes(4).toString("hex")}`}, now(), 3)`;
  await runJobs();

  await page.goto(`${base}/rentabilidad`);
  const row = page.getByRole("row").filter({ hasText: title });
  await expect(row).toContainText("$85.00");
  await expect(row).toContainText("$100.00");
  await expect(row).toContainText("15 %");
  await expect(row).toContainText("Pausado");
  await expectNoSeriousA11yViolations(page);

  // Pausado: deja de verse en la tienda.
  expect((await page.goto(`${storeUrl()}/productos/${slug}`))?.status()).toBe(404);

  // Reactivar es manual.
  await page.goto(`${base}/rentabilidad`);
  await page.getByRole("button", { name: `Reactivar ${title}` }).click();
  await expect(
    page.getByRole("status").filter({ hasText: `Producto reactivado: ${title}.` }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByRole("row").filter({ hasText: title })).toHaveCount(0);
  expect((await page.goto(`${storeUrl()}/productos/${slug}`))?.status()).toBe(200);

  // Otro paso del job no lo vuelve a pausar: la dueña aceptó ese costo y precio.
  await admin`select app.enqueue_job('catalog.safety_margin', '{}'::jsonb, null,
                                     ${`e2e-margen-${run}-${randomBytes(4).toString("hex")}`}, now(), 3)`;
  await runJobs();
  const [s] = await admin<
    { status: string }[]
  >`select status from public.products where id = ${productId}`;
  expect(s!.status).toBe("active");
});

test("otra tienda no ve el margen de seguridad de esta", async ({ page }) => {
  const otherEmail = `margen-otra-${run}@example.test`;
  const otherId = await createAuthUser(otherEmail);
  await createTenant(`mo${run}`, otherId);
  await loginNewStaff(page, otherEmail);
  expect((await page.goto(`/admin/${tenant.handle}/rentabilidad`))?.status()).toBe(404);
  const err = await admin
    .begin(async (sql) => {
      await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: otherId, role: "authenticated", aal: "aal2" })}, true)`;
      await sql`set local role authenticated`;
      await sql`select public.safety_margin_report(${tenant.storeId})`;
      return null;
    })
    .catch((e: Error) => e.message);
  expect(err).toBe("forbidden");
  const pauses = await admin.begin(async (sql) => {
    await sql`select set_config('request.jwt.claims', ${JSON.stringify({ sub: otherId, role: "authenticated", aal: "aal2" })}, true)`;
    await sql`set local role authenticated`;
    return sql`select id from public.product_safety_pauses where store_id = ${tenant.storeId}`;
  });
  expect(pauses).toHaveLength(0);
});
