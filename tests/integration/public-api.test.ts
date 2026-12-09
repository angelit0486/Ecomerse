import { createHash, randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { handleApiRequest, listRoute } from "@/server/public-api/handler";
import { generateApiKey } from "@/server/public-api/keys";

/**
 * MM-007: rutas de la API pública v1 contra PostgreSQL real con el rol
 * system_worker. Dos tiendas, cada una con su llave: cada llave solo ve su
 * catálogo; una llave revocada, sin alcance o con el interruptor apagado no
 * ve nada.
 */
const admin = postgres(process.env.TEST_ADMIN_DATABASE_URL!, { max: 2, onnotice: () => {} });
const worker = postgres(process.env.TEST_WORKER_DATABASE_URL!, {
  max: 2,
  prepare: false,
  onnotice: () => {},
});
const run = Math.random().toString(36).slice(2, 8);

type Seeded = { id: string; variants: string[]; key: string; keyId: string };
const stores: Record<"a" | "b", Seeded> = {} as never;

async function seedStore(tag: string, products: number): Promise<Omit<Seeded, "key" | "keyId">> {
  return admin.begin(async (tx) => {
    const [plan] = await tx<{ id: string }[]>`
      insert into public.plans (key, name) values ('public_api_plan', 'public_api_plan')
      on conflict (key) do update set name = excluded.name returning id`;
    await tx`insert into public.plan_entitlements (plan_id, key, value_int)
             values (${plan!.id}, 'max_stores', 5), (${plan!.id}, 'max_products', 1000)
             on conflict (plan_id, key) do update set value_int = excluded.value_int`;
    const [org] = await tx<{ id: string }[]>`
      insert into public.organizations (name, slug, country)
      values (${`Org api ${tag}`}, ${`org-api-${tag}-${run}`}, 'MX') returning id`;
    await tx`insert into public.subscriptions (organization_id, plan_id, status)
             values (${org!.id}, ${plan!.id}, 'active')`;
    const [store] = await tx<{ id: string }[]>`
      insert into public.stores (organization_id, name, handle, currency, country, timezone)
      values (${org!.id}, ${`Tienda api ${tag}`}, ${`api-${tag}-${run}`}, 'MXN', 'MX', 'America/Mexico_City')
      returning id`;
    const rows = await tx<{ variant_id: string }[]>`
      with p as (
        insert into public.products (store_id, title, slug, status, published_at)
        select ${store!.id}, 'Producto ' || g, 'producto-' || g, 'active', now()
          from generate_series(1, ${products}) g
        returning id
      )
      insert into public.product_variants (store_id, product_id, sku, price, option_signature)
      select ${store!.id}, p.id, ${`API-${tag}-${run}-`} || row_number() over (), 12345, '' from p
      returning id as variant_id`;
    await tx`insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
             values ('public_api', 'store', ${store!.id}, true, 'prueba de integración MM-007')`;
    return { id: store!.id, variants: rows.map((r) => r.variant_id) };
  });
}

async function addKey(storeId: string, scopes: string[]) {
  const k = generateApiKey();
  const [row] = await admin<{ id: string }[]>`
    insert into public.store_api_keys (store_id, name, key_prefix, key_hash, scopes)
    values (${storeId}, 'integración', ${k.prefix}, ${k.hash}, ${scopes}) returning id`;
  return { key: k.key, keyId: row!.id };
}

const ALL = ["orders:read", "products:read", "inventory:read"];
// Hash de IP propio de cada corrida (MM-009): el límite por IP no se cruza entre pruebas.
const ipHash = (tag: string) => createHash("sha256").update(`${run}:${tag}`).digest("hex");
const get = (fn: "api_orders" | "api_products" | "api_inventory", key: string, query = "") =>
  listRoute(fn)(
    new Request(`https://app.example/api/v1/x${query}`, {
      headers: { authorization: `Bearer ${key}` },
    }),
    { db: worker as never, ipHash: ipHash("lista") },
  );
/** GET /api/v1/orders/:id con la misma consulta que la ruta. */
const getOrder = (key: string, id: string, ip = "detalle") =>
  handleApiRequest(
    new Request(`https://app.example/api/v1/orders/${id}`, {
      headers: { authorization: `Bearer ${key}` },
    }),
    "orders:read",
    async (db, keyId) => {
      const [row] = await db<{ result: unknown }[]>`
        select system.api_order(${keyId}::uuid, ${id}::uuid) as result`;
      return row?.result;
    },
    { db: worker as never, ipHash: ipHash(ip) },
  );

beforeAll(async () => {
  for (const [tag, n] of [
    ["a", 3],
    ["b", 2],
  ] as const) {
    const s = await seedStore(tag, n);
    stores[tag] = { ...s, ...(await addKey(s.id, ALL)) };
  }
});

afterAll(async () => {
  await worker.end();
  await admin.end();
});

describe("API v1 con dos tiendas", () => {
  it("cada llave solo ve los productos de su tienda, sin costos", async () => {
    for (const tag of ["a", "b"] as const) {
      const res = await get("api_products", stores[tag].key);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { data: { variants: { id: string; price: number }[] }[] };
      const seen = body.data.flatMap((p) => p.variants.map((v) => v.id)).sort();
      expect(seen).toEqual([...stores[tag].variants].sort());
      expect(JSON.stringify(body)).not.toMatch(/"cost/);
      expect(body.data[0]!.variants[0]!.price).toBe(12345);
    }
  });

  it("inventario paginado por cursor sin cruzar tiendas", async () => {
    const first = (await (await get("api_inventory", stores.a.key, "?limit=2")).json()) as {
      data: { variant_id: string }[];
      next_cursor: string | null;
    };
    expect(first.data).toHaveLength(2);
    expect(first.next_cursor).toBe(first.data[1]!.variant_id);
    const second = (await (
      await get("api_inventory", stores.a.key, `?limit=2&cursor=${first.next_cursor}`)
    ).json()) as { data: { variant_id: string }[] };
    const all = [...first.data, ...second.data].map((r) => r.variant_id).sort();
    expect(all).toEqual([...stores.a.variants].sort());
  });

  it("la llave de A no sirve para pedir un pedido de B (sale de la llave, no de la URL)", async () => {
    const res = await get("api_orders", stores.a.key);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: unknown[] }).data).toEqual([]);
  });

  it("sin el alcance: 403", async () => {
    const onlyProducts = await addKey(stores.a.id, ["products:read"]);
    expect((await get("api_orders", onlyProducts.key)).status).toBe(403);
    expect((await get("api_products", onlyProducts.key)).status).toBe(200);
  });

  it("revocada: 401, y registra el último uso solo mientras sirve", async () => {
    const k = await addKey(stores.b.id, ALL);
    expect((await get("api_products", k.key)).status).toBe(200);
    const [used] = await admin<{ last_used_at: Date | null }[]>`
      select last_used_at from public.store_api_keys where id = ${k.keyId}`;
    expect(used!.last_used_at).not.toBeNull();
    await admin`update public.store_api_keys set revoked_at = now() where id = ${k.keyId}`;
    expect((await get("api_products", k.key)).status).toBe(401);
  });

  it("interruptor apagado: 401", async () => {
    const k = await addKey(stores.b.id, ALL);
    await admin`update public.feature_flag_overrides set enabled = false
                 where flag_key = 'public_api' and scope = 'store' and scope_id = ${stores.b.id}`;
    try {
      expect((await get("api_products", k.key)).status).toBe(401);
    } finally {
      await admin`update public.feature_flag_overrides set enabled = true
                   where flag_key = 'public_api' and scope = 'store' and scope_id = ${stores.b.id}`;
    }
  });

  it("una llave falsificada con un prefijo real: 401", async () => {
    const forged = `${stores.a.key.slice(0, 18)}_${"A".repeat(43)}`;
    expect((await get("api_products", forged)).status).toBe(401);
  });
});

/** La ventana del límite es fija por minuto: empieza lejos del cambio de minuto. */
async function freshMinute() {
  const s = new Date().getUTCSeconds();
  if (s > 30) await new Promise((r) => setTimeout(r, (61 - s) * 1000));
}

describe("correcciones de MM-009", () => {
  it("el detalle del pedido no devuelve el teléfono de la dirección", async () => {
    const [o] = await admin<{ id: string }[]>`
      insert into public.orders (store_id, number, display_number, checkout_idempotency_key, email,
                                 customer_name, requires_shipping, shipping_address, currency,
                                 prices_include_tax, tax_rate_bps, tax_applies_to_shipping, subtotal, total)
      values (${stores.a.id}, 9001, '#9001', ${`mm9-telefono-${run}-0000000000`}, 'cliente@example.test', 'Ana Pérez', true,
              ${admin.json({ line1: "Calle 1", city: "Hermosillo", postal_code: "83000", phone: "+526620000000" })},
              'MXN', true, 0, false, 0, 0)
      returning id`;
    const res = await getOrder(stores.a.key, o!.id);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: { customer_name: string; shipping_address: object };
    };
    expect(body.data.customer_name).toBe("Ana Pérez");
    expect(body.data.shipping_address).toEqual({
      line1: "Calle 1",
      city: "Hermosillo",
      postal_code: "83000",
    });
    // La llave de B no ve el pedido de A.
    expect((await getOrder(stores.b.key, o!.id)).status).toBe(404);
  });

  it("los 404 también gastan cuota: la solicitud 121 del minuto es 429", async () => {
    const k = await addKey(stores.b.id, ["orders:read"]);
    await freshMinute();
    const statuses: number[] = [];
    for (let i = 0; i < 120; i++)
      statuses.push((await getOrder(k.key, randomUUID(), "cuota")).status);
    expect(statuses.every((s) => s === 404)).toBe(true);
    const last = await getOrder(k.key, randomUUID(), "cuota");
    expect(last.status).toBe(429);
    expect(last.headers.get("retry-after")).toBe("60");
  }, 60_000);

  it("60 llaves falsas desde una IP la bloquean; otra IP sigue entrando", async () => {
    await freshMinute();
    const statuses: number[] = [];
    for (let i = 0; i < 61; i++) {
      statuses.push((await getOrder(generateApiKey().key, randomUUID(), "falsas")).status);
    }
    expect(statuses.slice(0, 60).every((s) => s === 401)).toBe(true);
    expect(statuses[60]).toBe(429);
    // Bloqueada incluso con una llave válida; otra IP no se ve afectada.
    expect((await getOrder(stores.a.key, randomUUID(), "falsas")).status).toBe(429);
    expect((await getOrder(stores.a.key, randomUUID(), "otra")).status).toBe(404);
  }, 60_000);
});
