import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { uuidArrayLiteral } from "@/lib/pg-array";

/**
 * MM-002 (BL-02). En producción, `storefront.rating_summaries` respondió
 * `22P02 malformed array literal` con el parámetro `$2 = 'id1,id2,…'`.
 *
 * Causa: postgres.js solo serializa un arreglo JS como `uuid[]` cuando ya leyó
 * los tipos de arreglo de la base (`fetch_types`, la primera consulta de cada
 * conexión). Si esa lectura no ocurre o falla (p. ej. `statement_timeout`), el
 * arreglo se manda como `'' + arreglo`. Aquí se simula con `fetch_types: false`
 * y se fija que el literal `{…}` funciona en conexiones nuevas, con y sin tipos.
 */
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL!;
const gatewayUrl = (() => {
  const url = new URL(adminUrl);
  url.username = "storefront_gateway";
  url.password = "storefront_gateway_dev_password";
  return url.toString();
})();

const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
const run = Math.random().toString(36).slice(2, 8);
const stores: { id: string; products: string[]; variants: string[] }[] = [];

async function seedStore(tag: string, products: number) {
  return admin.begin(async (tx) => {
    const [plan] = await tx<{ id: string }[]>`
      insert into public.plans (key, name) values ('uuid_arrays_plan', 'uuid_arrays_plan')
      on conflict (key) do update set name = excluded.name returning id`;
    await tx`insert into public.plan_entitlements (plan_id, key, value_int)
             values (${plan!.id}, 'max_stores', 5), (${plan!.id}, 'max_staff', 10), (${plan!.id}, 'max_products', 1000)
             on conflict (plan_id, key) do update set value_int = excluded.value_int`;
    const [org] = await tx<{ id: string }[]>`
      insert into public.organizations (name, slug, country)
      values (${`Org ${tag}`}, ${`org-uuid-${tag}-${run}`}, 'MX') returning id`;
    await tx`insert into public.subscriptions (organization_id, plan_id, status)
             values (${org!.id}, ${plan!.id}, 'active')`;
    const [store] = await tx<{ id: string }[]>`
      insert into public.stores (organization_id, name, handle, currency, country, timezone)
      values (${org!.id}, ${`Tienda ${tag}`}, ${`uuid-${tag}-${run}`}, 'MXN', 'MX', 'America/Mexico_City')
      returning id`;
    const rows = await tx<{ product_id: string; variant_id: string }[]>`
      with p as (
        insert into public.products (store_id, title, slug, status, published_at)
        select ${store!.id}, 'Producto ' || g, 'producto-' || g, 'active', now()
          from generate_series(1, ${products}) g
        returning id
      )
      insert into public.product_variants (store_id, product_id, sku, price, option_signature)
      select ${store!.id}, p.id, ${`U-${tag}-${run}-`} || row_number() over (), 10000, '' from p
      returning product_id, id as variant_id`;
    rows.sort((a, b) => a.product_id.localeCompare(b.product_id));
    return {
      id: store!.id,
      products: rows.map((r) => r.product_id),
      variants: rows.map((r) => r.variant_id),
    };
  });
}

beforeAll(async () => {
  stores.push(await seedStore("a", 100), await seedStore("b", 3));
});

afterAll(() => admin.end());

type Fn = "rating_summaries" | "card_variants";

/** Una conexión nueva del gateway por llamada, como un cold start en Vercel. */
async function freshCall(fn: Fn, storeId: string, ids: string[], fetchTypes: boolean) {
  const sql = postgres(gatewayUrl, {
    max: 1,
    prepare: false,
    fetch_types: fetchTypes,
    onnotice: () => {},
  });
  try {
    const literal = uuidArrayLiteral(ids);
    const [row] =
      fn === "rating_summaries"
        ? await sql<{ value: Record<string, unknown> }[]>`
            select storefront.rating_summaries(${storeId}::uuid, ${literal}::uuid[]) as value`
        : await sql<{ value: Record<string, unknown> }[]>`
            select storefront.card_variants(${storeId}::uuid, ${literal}::uuid[]) as value`;
    return row!.value;
  } finally {
    await sql.end();
  }
}

describe("arreglos de uuid en conexiones nuevas (sin 22P02)", () => {
  for (const fetchTypes of [true, false]) {
    for (const size of [1, 2, 100]) {
      it(`card_variants y rating_summaries con ${size} id(s), fetch_types=${fetchTypes}, 5 conexiones nuevas`, async () => {
        const store = stores[0]!;
        const ids = store.products.slice(0, size);
        for (let i = 0; i < 5; i++) {
          const variants = await freshCall("card_variants", store.id, ids, fetchTypes);
          expect(Object.keys(variants)).toHaveLength(size);
          expect(variants[ids[0]!]).toBe(store.variants[0]);
          await expect(freshCall("rating_summaries", store.id, ids, fetchTypes)).resolves.toEqual(
            {},
          );
        }
      });
    }
  }

  it("aislamiento: los ids de otra tienda no devuelven nada", async () => {
    const [a, b] = [stores[0]!, stores[1]!];
    await expect(freshCall("card_variants", b.id, a.products.slice(0, 3), false)).resolves.toEqual(
      {},
    );
    const own = await freshCall("card_variants", b.id, b.products, false);
    expect(Object.keys(own).sort()).toEqual([...b.products].sort());
  });

  it("el patrón anterior (arreglo JS) falla con 22P02 si la conexión no leyó los tipos", async () => {
    const store = stores[0]!;
    const ids = store.products.slice(0, 2);
    const sql = postgres(gatewayUrl, {
      max: 1,
      prepare: false,
      fetch_types: false,
      onnotice: () => {},
    });
    try {
      await expect(
        sql`select storefront.card_variants(${store.id}::uuid, ${ids}::uuid[]) as value`,
      ).rejects.toMatchObject({ code: "22P02" });
    } finally {
      await sql.end();
    }
  });
});
