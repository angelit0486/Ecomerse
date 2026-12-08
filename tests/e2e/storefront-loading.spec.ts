import { expect, test, type Page } from "@playwright/test";

import { admin, createAuthUser, createTenant, uniq } from "./support";

/**
 * MM-003 (BL-18). En la primera carga, el esqueleto aparece mientras llega el
 * contenido, en el inicio y en /productos. Para simular la base lenta, la
 * función que lee ese contenido se envuelve (solo en la base local) con una pausa
 * de 2 s; al terminar se deja como estaba. Cada prueba usa una tienda nueva para
 * que la lectura no salga de la caché.
 *
 * También comprueba que lo que no existe sigue respondiendo 404 (no un «404 suave»
 * en 200): ruta desconocida, producto y categoría.
 */
const PAUSE_SECONDS = 2;

const SLOW = {
  get_home: { args: "p_store_id uuid", call: "p_store_id" },
  list_products: {
    args:
      "p_store_id uuid, p_category_path text, p_brand_slug text, p_query text, p_sort text, " +
      "p_min_price bigint, p_max_price bigint, p_available boolean, p_cursor jsonb, " +
      "p_limit integer, p_attributes jsonb, p_brands text[], p_on_sale boolean",
    call:
      "p_store_id, p_category_path, p_brand_slug, p_query, p_sort, p_min_price, p_max_price, " +
      "p_available, p_cursor, p_limit, p_attributes, p_brands, p_on_sale",
  },
} as const;

async function slowDown(fn: keyof typeof SLOW): Promise<() => Promise<void>> {
  const { args, call } = SLOW[fn];
  const types = args
    .split(", ")
    .map((a) => a.split(" ").slice(1).join(" "))
    .join(", ");
  await admin.begin(async (tx) => {
    await tx.unsafe(`alter function storefront.${fn}(${types}) rename to ${fn}_mm003`);
    await tx.unsafe(`
      create function storefront.${fn}(${args}) returns jsonb language plpgsql volatile
      set search_path = '' as $$
      begin
        perform pg_catalog.pg_sleep(${PAUSE_SECONDS});
        return storefront.${fn}_mm003(${call});
      end $$`);
    await tx.unsafe(`revoke execute on function storefront.${fn}(${types}) from public`);
    await tx.unsafe(`grant execute on function storefront.${fn}(${types}) to storefront_gateway`);
  });
  return async () => {
    await admin.begin(async (tx) => {
      await tx.unsafe(`drop function storefront.${fn}(${types})`);
      await tx.unsafe(`alter function storefront.${fn}_mm003(${types}) rename to ${fn}`);
    });
  };
}

async function newStore(prefix: string) {
  const run = uniq();
  const ownerId = await createAuthUser(`${prefix}-${run}@example.test`);
  const tenant = await createTenant(`${prefix}${run}`, ownerId);
  await admin`update public.stores set status = 'active', launched_at = now() where id = ${tenant.storeId}`;
  const title = `Termo ${run}`;
  const [p] = await admin<{ id: string }[]>`
    insert into public.products (store_id, title, slug, status, published_at)
    values (${tenant.storeId}, ${title}, ${`termo-${run}`}, 'active', now()) returning id`;
  await admin`
    insert into public.product_variants (store_id, product_id, sku, price, option_signature)
    values (${tenant.storeId}, ${p!.id}, ${`TR-${run}`}, 25900, '')`;
  return { origin: `http://${tenant.handle}.localhost:3000`, title };
}

const skeleton = (page: Page) =>
  page.getByRole("status").filter({ hasText: "Cargando la tienda…" });

// Las pruebas cambian funciones compartidas de la base local: una a la vez.
test.describe.configure({ mode: "serial" });

for (const [label, path, fn] of [
  ["el inicio", "/", "get_home"],
  ["/productos", "/productos", "list_products"],
] as const) {
  test(`primera carga de ${label}: esqueleto y luego el contenido`, async ({ page }) => {
    const store = await newStore(`ld${fn === "get_home" ? "h" : "p"}`);
    const restore = await slowDown(fn);
    try {
      const response = page.goto(`${store.origin}${path}`, { waitUntil: "commit" });
      await expect(skeleton(page)).toBeAttached({ timeout: (PAUSE_SECONDS - 0.5) * 1000 });
      expect((await response)?.status()).toBe(200);
      await expect(page.getByRole("link", { name: store.title }).first()).toBeVisible();
      await expect(page.getByText("Cargando la tienda…")).toHaveCount(0);
    } finally {
      await restore();
    }
  });
}

test("lo que no existe sigue en 404: ruta, producto y categoría", async ({ page }) => {
  const store = await newStore("ldn");
  for (const path of [
    "/no-existe",
    "/productos/no-existe-mm003",
    "/categoria/no-existe-mm003",
    "/categoria/a/b/c/d/e/f/g/h/i",
    "/categoria/MAYUSCULAS",
  ]) {
    // Con el navegador: Node no resuelve los subdominios de localhost.
    const res = await page.goto(`${store.origin}${path}`);
    expect(res?.status(), path).toBe(404);
  }
  expect((await page.goto(`${store.origin}/productos`))?.status()).toBe(200);
});
