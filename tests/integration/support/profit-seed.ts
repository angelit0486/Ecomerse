import type postgres from "postgres";

/**
 * Siembra de pedidos pagados para las pruebas de tiempo de la rentabilidad
 * (MM-016 A.1 y B1). Todo es local: una organización, una tienda en
 * `America/Mexico_City`, su dueña y pedidos completos (sin envío, con costo
 * capturado y sin pagos, así que la comisión es 0).
 */
export interface ProfitTenant {
  storeId: string;
  ownerId: string;
  timezone: string;
}

export async function profitTenant(admin: postgres.Sql, slug: string): Promise<ProfitTenant> {
  const timezone = "America/Mexico_City";
  const [org] = await admin<{ id: string }[]>`
    insert into public.organizations (name, slug, country)
    values (${`Org ${slug}`}, ${`org-${slug}`}, 'MX') returning id`;
  const [plan] = await admin<{ id: string }[]>`
    insert into public.plans (key, name) values ('profit_timing_plan', 'profit_timing_plan')
    on conflict (key) do update set name = excluded.name returning id`;
  await admin`insert into public.plan_entitlements (plan_id, key, value_int)
              values (${plan!.id}, 'max_stores', 5), (${plan!.id}, 'max_staff', 10), (${plan!.id}, 'max_products', 100)
              on conflict (plan_id, key) do update set value_int = excluded.value_int`;
  await admin`insert into public.subscriptions (organization_id, plan_id, status)
              values (${org!.id}, ${plan!.id}, 'active')`;
  const [s] = await admin<{ id: string }[]>`
    insert into public.stores (organization_id, name, handle, currency, country, timezone)
    values (${org!.id}, ${`Tienda ${slug}`}, ${slug}, 'MXN', 'MX', ${timezone}) returning id`;
  const [u] = await admin<{ id: string }[]>`
    insert into auth.users (id, email) values (gen_random_uuid(), ${`owner-${slug}@profit.test`}) returning id`;
  await admin`insert into public.organization_members (organization_id, user_id, role)
              values (${org!.id}, ${u!.id}, 'org_owner')`;
  await admin`insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
              values (${org!.id}, 'advanced_analytics', true, 'Prueba de tiempo MM-016')
              on conflict do nothing`;
  await admin`
    insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
    select f, 'store', ${s!.id}, true, 'Prueba de tiempo MM-016'
      from unnest(array['store_health', 'profit_report', 'profit_by_channel']) f
    on conflict (flag_key, scope, scope_id) do update set enabled = true`;
  await admin`
    insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
    values ('real_payment_fees', 'store', ${s!.id}, false, app.store_toggle_reason())
    on conflict (flag_key, scope, scope_id) do update set enabled = false`;
  return { storeId: s!.id, ownerId: u!.id, timezone };
}

/**
 * `count` pedidos completos de una unidad de 10000 con costo 6000 (neta 4000),
 * repartidos en canales `storefront`/`admin`. El pedido `i` se pagó hace
 * `i % spreadDays` días.
 */
export async function seedPaidOrders(
  admin: postgres.Sql,
  storeId: string,
  count: number,
  spreadDays: number,
): Promise<void> {
  await admin.begin(async (sql) => {
    const [p] = await sql<{ id: string }[]>`
      insert into public.products (store_id, title, slug, status, published_at)
      values (${storeId}, 'Termo', 'termo-tiempo', 'active', now()) returning id`;
    const [v] = await sql<{ id: string }[]>`
      insert into public.product_variants (store_id, product_id, sku, price, option_signature)
      values (${storeId}, ${p!.id}, 'TERMO-T', 10000, '') returning id`;
    await sql`insert into public.variant_costs (store_id, variant_id, cost) values (${storeId}, ${v!.id}, 6000)`;
    // Carga masiva de pedidos ya pagados: como en las pgTAP, sin los triggers de
    // transición (los pedidos no pasan por el checkout).
    // El pedido g cae en el día local `hoy − g % spreadDays` de la tienda, entre las
    // 00:00 y las 09:59, y nunca en el futuro. Antes se restaban días y minutos a
    // `now()` en UTC: entre las 00:00 y las ~10:00 UTC (antes del día local de
    // México) unos 45 pedidos cambiaban de día y `store-alerts-profit` contaba
    // 1,455 en lugar de 1,500 (corrida push de #59, MM-019).
    await sql`set local session_replication_role = replica`;
    await sql`
      insert into public.orders (id, store_id, number, display_number, checkout_idempotency_key, email,
                                 customer_name, requires_shipping, currency, prices_include_tax, tax_rate_bps,
                                 tax_applies_to_shipping, subtotal, shipping_total, tax_total, total, paid_total,
                                 paid_at, status, payment_status, source)
      select app.uuid_v7(), ${storeId}, 1000 + g, '#' || (1000 + g), 'tiempo-' || g || '-' || gen_random_uuid(),
             'cliente@profit.test', 'Prueba', false, 'MXN', false, 0, false, 10000, 0, 0, 10000, 10000,
             least(now(), ((((now() at time zone st.timezone)::date - g % ${spreadDays})
                            + make_interval(mins => g % 600)) at time zone st.timezone)),
             'open', 'paid', case when g % 3 = 0 then 'admin' else 'storefront' end
        from generate_series(1, ${count}) g, public.stores st
       where st.id = ${storeId}`;
    await sql`
      insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                      requires_shipping, unit_price, quantity, discount_allocation, tax_amount,
                                      line_total)
      select ${storeId}, o.id, ${v!.id}, ${p!.id}, 'Termo', 'physical', false, 10000, 1, 0, 0, 10000
        from public.orders o where o.store_id = ${storeId}`;
    await sql`set local session_replication_role = origin`;
  });
  await admin`analyze public.orders, public.order_items`;
}

/**
 * Llama `fn` como la dueña y mide con `clock_timestamp()` dentro de la base,
 * antes y después de la llamada, en la misma función: sin conexión, cambio de
 * rol ni viaje de red.
 */
export async function timedAsOwner<T>(
  admin: postgres.Sql,
  ownerId: string,
  call: string,
  args: unknown[],
): Promise<{ ms: number; result: T }> {
  return admin.begin(async (sql) => {
    await sql`
      create or replace function pg_temp.mm16_timed(p_sql text, p_args jsonb)
      returns jsonb language plpgsql as $$
      declare t0 timestamptz; v jsonb;
      begin
        perform set_config('role', 'authenticated', true);
        t0 := clock_timestamp();
        execute p_sql into v using (p_args ->> 0)::uuid, (p_args ->> 1);
        return jsonb_build_object(
          'ms', extract(epoch from clock_timestamp() - t0) * 1000, 'result', v);
      end $$`;
    await sql`select set_config('request.jwt.claims', ${JSON.stringify({
      sub: ownerId,
      role: "authenticated",
      aal: "aal2",
    })}, true)`;
    const [row] = await sql<{ r: { ms: number; result: T } }[]>`
      select pg_temp.mm16_timed(${call}, ${sql.json(args as postgres.JSONValue)}) as r`;
    return { ms: Number(row!.r.ms), result: row!.r.result };
  });
}
