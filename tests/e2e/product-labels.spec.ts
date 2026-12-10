import { expect, test } from "@playwright/test";

import {
  admin,
  createAuthUser,
  createTenant,
  expectNoSeriousA11yViolations,
  loginNewStaff,
  uniq,
} from "./support";

/**
 * Etiquetas con código de barras (MM-018 B2): un producto con dos
 * presentaciones (una con EAN-13 válido, otra sin código) da una etiqueta con
 * su SVG y la lista «1 presentación sin código de barras»; `copias=3` da 3
 * etiquetas. Un miembro sin `products.read` recibe 404.
 */
const run = uniq();

test("etiquetas: SVG del código, copias, presentaciones sin código y 404 sin permiso", async ({
  page,
}) => {
  const ownerEmail = `etiquetas-${run}@example.test`;
  const ownerId = await createAuthUser(ownerEmail);
  const t = await createTenant(`et${run}`, ownerId);

  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status)
    values (${t.storeId}, 'Café de Chiapas', 'cafe-chiapas', 'draft') returning id`;
  const [opt] = await admin<{ id: string }[]>`
    insert into public.product_options (store_id, product_id, name, position)
    values (${t.storeId}, ${p!.id}, 'Tamaño', 0) returning id`;
  for (const [i, value] of ["500 g", "1 kg"].entries()) {
    await admin`insert into public.product_option_values (store_id, option_id, value, position)
                values (${t.storeId}, ${opt!.id}, ${value}, ${i})`;
  }
  for (const [size, sku, barcode] of [
    ["500 g", "CAF-500", "4006381333931"],
    ["1 kg", "CAF-1K", null],
  ] as const) {
    await admin.begin(async (sql) => {
      const [v] = await sql<{ id: string }[]>`
        insert into public.product_variants (store_id, product_id, sku, barcode, price, option_signature)
        values (${t.storeId}, ${p!.id}, ${sku}, ${barcode}, 12950, ${`Tamaño=${size}`}) returning id`;
      await sql`insert into public.variant_option_values (variant_id, option_value_id, option_id, store_id)
                select ${v!.id}, ov.id, ov.option_id, ov.store_id from public.product_option_values ov
                 where ov.option_id = ${opt!.id} and ov.value = ${size}`;
    });
  }

  await loginNewStaff(page, ownerEmail);
  const base = `/admin/${t.handle}/productos/${p!.id}`;

  // Se llega desde la ficha.
  await page.goto(base);
  await page.getByRole("link", { name: "Imprimir etiquetas" }).click();
  await expect(page).toHaveURL(new RegExp(`${base}/etiquetas$`));

  const sheet = page.getByRole("list", { name: "Etiquetas" });
  await expect(sheet.getByRole("listitem")).toHaveCount(1);
  const label = sheet.getByRole("listitem").first();
  await expect(label.getByRole("img", { name: "Código de barras 4006381333931" })).toBeVisible();
  await expect(label).toContainText("500 g");
  await expect(label).toContainText("SKU CAF-500");
  await expect(label.locator("svg rect").first()).toBeAttached();
  await expect(page.getByText("1 presentación sin código de barras")).toBeVisible();
  await expect(page.getByRole("button", { name: "Imprimir" })).toBeVisible();
  await expectNoSeriousA11yViolations(page);

  // Copias por presentación.
  await page.getByLabel("Copias por presentación").fill("3");
  await page.getByRole("button", { name: "Actualizar" }).click();
  await expect(page).toHaveURL(/copias=3/);
  await expect(sheet.getByRole("listitem")).toHaveCount(3);

  // Al imprimir solo queda la hoja: sin menú, formulario ni listas.
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Actualizar" })).toBeHidden();
  await expect(page.getByText("1 presentación sin código de barras")).toBeHidden();
  await expect(sheet.getByRole("listitem").first()).toBeVisible();
  await page.emulateMedia({ media: "screen" });

  // Un miembro sin products.read no tiene la página.
  const memberEmail = `etiquetas-m-${run}@example.test`;
  const memberId = await createAuthUser(memberEmail);
  await admin`insert into public.organization_members (organization_id, user_id, role)
              values (${t.orgId}, ${memberId}, 'org_member')`;
  // Todos los roles del sistema leen productos: un rol propio de la organización
  // con solo `store.read`.
  const [role] = await admin<{ id: string }[]>`
    insert into public.roles (key, organization_id, name, is_system, rank)
    values ('solo_tienda', ${t.orgId}, 'Solo tienda', false, 90) returning id`;
  await admin`insert into public.role_permissions (role_id, permission_key)
              values (${role!.id}, 'store.read')`;
  await admin`insert into public.store_members (store_id, user_id, role_id)
              values (${t.storeId}, ${memberId}, ${role!.id})`;
  await page.context().clearCookies();
  await loginNewStaff(page, memberEmail);
  expect((await page.goto(`${base}/etiquetas`))?.status()).toBe(404);
});
