import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { textArrayLiteral } from "@/lib/pg-array";

/**
 * MM-004 (cierre de BL-02). El filtro de marcas del listado (`::text[]`) tenía el
 * mismo riesgo que los uuids: un arreglo JS solo se serializa bien si la conexión
 * ya leyó los tipos (`fetch_types`). Con el literal `{"a","b"}` funciona en
 * conexiones nuevas aunque esa lectura no ocurra, y ningún carácter del valor
 * cambia la forma del arreglo.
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
const stores: { id: string; brands: Record<string, string> }[] = [];

async function seedStore(tag: string) {
  return admin.begin(async (tx) => {
    const [plan] = await tx<{ id: string }[]>`
      insert into public.plans (key, name) values ('text_arrays_plan', 'text_arrays_plan')
      on conflict (key) do update set name = excluded.name returning id`;
    await tx`insert into public.plan_entitlements (plan_id, key, value_int)
             values (${plan!.id}, 'max_stores', 5), (${plan!.id}, 'max_staff', 10), (${plan!.id}, 'max_products', 1000)
             on conflict (plan_id, key) do update set value_int = excluded.value_int`;
    const [org] = await tx<{ id: string }[]>`
      insert into public.organizations (name, slug, country)
      values (${`Org ${tag}`}, ${`org-text-${tag}-${run}`}, 'MX') returning id`;
    await tx`insert into public.subscriptions (organization_id, plan_id, status)
             values (${org!.id}, ${plan!.id}, 'active')`;
    const [store] = await tx<{ id: string }[]>`
      insert into public.stores (organization_id, name, handle, currency, country, timezone)
      values (${org!.id}, ${`Tienda ${tag}`}, ${`text-${tag}-${run}`}, 'MXN', 'MX', 'America/Mexico_City')
      returning id`;
    const brands: Record<string, string> = {};
    for (const slug of ["nike", "adidas", "puma"]) {
      const [brand] = await tx<{ id: string }[]>`
        insert into public.brands (store_id, name, slug) values (${store!.id}, ${slug}, ${slug})
        returning id`;
      const [product] = await tx<{ id: string }[]>`
        insert into public.products (store_id, title, slug, status, published_at, brand_id)
        values (${store!.id}, ${`Gorra ${slug}`}, ${`gorra-${slug}`}, 'active', now(), ${brand!.id})
        returning id`;
      await tx`insert into public.product_variants (store_id, product_id, sku, price, option_signature)
               values (${store!.id}, ${product!.id}, ${`T-${tag}-${run}-${slug}`}, 10000, '')`;
      brands[slug] = product!.id;
    }
    return { id: store!.id, brands };
  });
}

beforeAll(async () => {
  stores.push(await seedStore("a"), await seedStore("b"));
});

afterAll(() => admin.end());

async function fresh<T>(fetchTypes: boolean, body: (sql: postgres.Sql) => Promise<T>): Promise<T> {
  const sql = postgres(gatewayUrl, {
    max: 1,
    prepare: false,
    fetch_types: fetchTypes,
    onnotice: () => {},
  });
  try {
    return await body(sql);
  } finally {
    await sql.end();
  }
}

async function listByBrands(storeId: string, brands: string[], fetchTypes: boolean) {
  return fresh(fetchTypes, async (sql) => {
    const [row] = await sql<{ value: { items: { id: string }[] } }[]>`
      select storefront.list_products(${storeId}::uuid, null, null, null, null, null::bigint,
        null::bigint, false, null::jsonb, 24, null::jsonb, ${textArrayLiteral(brands)}::text[], false) as value`;
    return row!.value.items.map((i) => i.id).sort();
  });
}

describe("arreglos de texto en conexiones nuevas", () => {
  const tricky = ['a"b', "a\\b", "a,b", "{x}", " con espacio ", "café ñ 🧢", "NULL"];

  for (const fetchTypes of [true, false]) {
    it(`los valores llegan intactos, fetch_types=${fetchTypes}, 5 conexiones nuevas`, async () => {
      for (let i = 0; i < 5; i++) {
        const value = await fresh(fetchTypes, async (sql) => {
          const [row] = await sql<{ v: string; n: number; nulls: number }[]>`
            select array_to_json(a)::text as v, cardinality(a) as n,
                   (select count(*)::int from unnest(a) x where x is null) as nulls
              from (select ${textArrayLiteral(tricky)}::text[] as a) s`;
          return row!;
        });
        expect(JSON.parse(value.v)).toEqual(tricky);
        expect(value.n).toBe(tricky.length);
        expect(value.nulls).toBe(0);
      }
    });

    it(`list_products filtra por marca con 1 y 2 marcas, fetch_types=${fetchTypes}`, async () => {
      const store = stores[0]!;
      for (let i = 0; i < 3; i++) {
        await expect(listByBrands(store.id, ["nike"], fetchTypes)).resolves.toEqual([
          store.brands.nike,
        ]);
        await expect(listByBrands(store.id, ["adidas", "nike"], fetchTypes)).resolves.toEqual(
          [store.brands.adidas!, store.brands.nike!].sort(),
        );
        await expect(listByBrands(store.id, ['x"y', "{z}"], fetchTypes)).resolves.toEqual([]);
      }
    });
  }

  it("aislamiento: la misma marca de otra tienda no mezcla productos", async () => {
    const [a, b] = [stores[0]!, stores[1]!];
    await expect(listByBrands(b.id, ["nike"], false)).resolves.toEqual([b.brands.nike]);
    expect(b.brands.nike).not.toBe(a.brands.nike);
  });

  it("el patrón anterior (arreglo JS) llega mal si la conexión no leyó los tipos", async () => {
    const value = await fresh(false, async (sql) => {
      const [row] = await sql<{ n: number }[]>`
        select cardinality(${["a,b", "c"]}::text[]) as n`.catch((e: { code?: string }) => [
        { n: e.code === "22P02" ? -1 : -2 },
      ]);
      return row!.n;
    });
    // Sin tipos, ["a,b","c"] viaja como 'a,b,c': 22P02 o tres elementos, nunca dos.
    expect(value).not.toBe(2);
  });
});
