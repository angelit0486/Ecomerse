import { expect, test } from "@playwright/test";

import { admin, createAuthUser, createTenant, uniq } from "./support";

/**
 * MM-002 (BL-01 y UX-01). Con la base lenta, una lectura opcional que falla
 * (calificaciones, botón «Agregar» de la tarjeta) ya no tumba la tienda: la
 * página responde 200 sin ese adorno. Se simula quitando al gateway el permiso
 * de esas dos funciones en la base local y se devuelve al terminar.
 * Además, al navegar a un listado se ve al instante el esqueleto de carga.
 */
const run = uniq();
let tenant: Awaited<ReturnType<typeof createTenant>>;
const origin = () => `http://${tenant.handle}.localhost:3000`;
const title = `Gorra degradada ${run}`;
let slug = "";

const OPTIONAL = ["rating_summaries", "card_variants"] as const;

async function setOptionalReads(allowed: boolean) {
  for (const fn of OPTIONAL) {
    if (allowed) {
      await admin.unsafe(
        `grant execute on function storefront.${fn}(uuid, uuid[]) to storefront_gateway`,
      );
    } else {
      await admin.unsafe(
        `revoke execute on function storefront.${fn}(uuid, uuid[]) from storefront_gateway`,
      );
    }
  }
}

test.beforeAll(async () => {
  const ownerId = await createAuthUser(`degradada-${run}@example.test`);
  tenant = await createTenant(`dg${run}`, ownerId);
  await admin`update public.stores set status = 'active', launched_at = now() where id = ${tenant.storeId}`;
  slug = `gorra-${run}`;
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${tenant.storeId}, ${title}, ${slug}, 'active', now()) returning id`;
  const [v] = await admin<{ id: string }[]>`
    insert into public.product_variants (store_id, product_id, sku, price, compare_at_price, option_signature)
    values (${tenant.storeId}, ${p!.id}, ${`DG-${run}`}, 39900, 49900, '') returning id`;
  await admin`select app.apply_inventory_movement(${tenant.storeId}, l.id, 'initial', 5, 0)
              from public.inventory_levels l where l.variant_id = ${v!.id}`;
});

test.afterAll(async () => {
  await setOptionalReads(true);
});

test("sin calificaciones ni «Agregar» por falla de la base, el listado y la ficha siguen en 200", async ({
  page,
}) => {
  await setOptionalReads(false);
  try {
    const list = await page.goto(`${origin()}/productos`);
    expect(list?.status()).toBe(200);
    await expect(page.getByRole("link", { name: title }).first()).toBeVisible();
    await expect(page.getByText("$399.00").first()).toBeVisible();
    // El adorno no está: sin dato de variante la tarjeta no lleva botón.
    await expect(page.locator('input[name="variant_id"]')).toHaveCount(0);

    const detail = await page.goto(`${origin()}/productos/${slug}`);
    expect(detail?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1, name: title })).toBeVisible();
    await expect(page.getByRole("button", { name: "Agregar al carrito" })).toBeVisible();
  } finally {
    await setOptionalReads(true);
  }
});

test("al navegar a «Ofertas» aparece el esqueleto de carga y luego el listado", async ({
  page,
}) => {
  await page.goto(`${origin()}/productos`);
  // Simula la base lenta: retrasa la navegación (RSC) a «Ofertas», pero no su
  // prefetch, que en Next solo trae hasta el límite de carga (el esqueleto).
  await page.route(/\/ofertas(\?|$)/, async (route) => {
    const request = route.request();
    if (request.resourceType() !== "document" && !request.headers()["next-router-prefetch"]) {
      await new Promise((r) => setTimeout(r, 1500));
    }
    await route.continue();
  });
  await page.getByRole("link", { name: "Ofertas" }).first().hover();
  await page.waitForTimeout(500);
  await page.getByRole("link", { name: "Ofertas" }).first().click();
  await expect(page.getByRole("status").filter({ hasText: "Cargando la tienda…" })).toBeAttached();
  await expect(page).toHaveURL(/\/ofertas$/);
  await expect(page.getByRole("link", { name: title }).first()).toBeVisible();
  await expect(page.getByText("Cargando la tienda…")).toHaveCount(0);
});

test("si falla el inicio, se ve el aviso de error con «Reintentar», no una portada vacía", async ({
  page,
}) => {
  // MM-004: el esqueleto ya salió con 200; el fallo se registra y se avisa.
  await admin.unsafe(
    "revoke execute on function storefront.get_home(uuid) from storefront_gateway",
  );
  try {
    const res = await page.goto(`${origin()}/`);
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: "Esta página tardó en cargar" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Reintentar/ })).toBeVisible();
  } finally {
    await admin.unsafe("grant execute on function storefront.get_home(uuid) to storefront_gateway");
  }
});
