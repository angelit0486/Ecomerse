-- =============================================================================
-- MM-016 A.1 / A.2 (20261220000100): ajuste de las alertas de rentabilidad.
--   * «negative» exige neta < 0 y al menos 3 pedidos completos en 30 días:
--     con 1 y con 2 pedidos negativos no hay alerta; con 3, sí.
--   * El peor canal sale de la misma lectura y solo se informa con caída y con
--     `profit_by_channel` encendido.
--   * Otra tienda no se mezcla.
-- 173_profit_alerts sigue siendo el candado de igualdad del resto.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(8);

select tests.create_user('owner', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
update public.stores set timezone = 'America/Mexico_City' where id in (tests.fx('store_a'), tests.fx('store_b'));

create function tests.sat_variant(p_store uuid, p_slug text, p_cost bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_p uuid; v_v uuid;
begin
  insert into public.products (store_id, title, slug, status, published_at)
  values (p_store, initcap(p_slug), p_slug, 'active', now()) returning id into v_p;
  insert into public.product_variants (store_id, product_id, sku, price, option_signature)
  values (p_store, v_p, 'SKU-' || p_slug, 10000, '') returning id into v_v;
  insert into public.variant_costs (store_id, variant_id, cost) values (p_store, v_v, p_cost);
  return v_v;
end $$;

-- Pedido completo (sin envío, sin pagos) de 10000 con el costo de la variante.
create function tests.sat_sell(p_store uuid, p_days_ago integer, p_variant uuid, p_source text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_product uuid; v_title text;
begin
  select p.id, p.title into v_product, v_title from public.product_variants x
    join public.products p on p.id = x.product_id where x.id = p_variant;
  insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                  requires_shipping, unit_price, quantity, discount_allocation, tax_amount, line_total)
  values (p_store, v, p_variant, v_product, v_title, 'physical', false, 10000, 1, 0, 0, 10000);
  set local session_replication_role = replica;
  update public.orders set requires_shipping = false, prices_include_tax = false, subtotal = 10000,
                           shipping_total = 0, tax_total = 0, total = 10000, paid_total = 10000,
                           paid_at = now() - make_interval(days => p_days_ago),
                           status = 'open', payment_status = 'paid', source = p_source
   where id = v;
  set local session_replication_role = origin;
  return v;
end $$;
grant execute on all functions in schema tests to authenticated;

insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f.key, 'store', s.id, true, 'pgTAP ajuste de alertas'
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id),
       unnest(array['store_health', 'profit_report']) as f(key)
on conflict (flag_key, scope, scope_id) do update set enabled = true;
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, 'advanced_analytics', true, 'Prueba MM-016'
  from public.stores s where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f.key, 'store', s.id, false, app.store_toggle_reason()
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id),
       unnest(array['real_payment_fees', 'profit_by_channel']) as f(key)
on conflict (flag_key, scope, scope_id) do update set enabled = false;

create function pg_temp.profit(p_store uuid) returns jsonb language sql as $$
  select public.store_alerts(p_store) -> 'profit' $$;

-- Pérdida de 2000 por pedido (costo 12000 sobre 10000).
select tests.set_fx('v_perdida', tests.sat_variant(tests.fx('store_a'), 'perdida', 12000));
select tests.set_fx('v_b', tests.sat_variant(tests.fx('store_b'), 'ajeno', 50000));
-- La tienda B tiene muchos pedidos negativos: no deben contar en A.
select tests.sat_sell(tests.fx('store_b'), 1, tests.fx('v_b'), 'storefront') from generate_series(1, 4);

select tests.sat_sell(tests.fx('store_a'), 1, tests.fx('v_perdida'), 'storefront');
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) - 'from' - 'to',
          '{"net_profit": -2000, "orders": 1, "previous_net_profit": 0, "previous_orders": 0, "negative": false, "drop": null}'::jsonb,
          '1 pedido completo negativo: sin alerta urgente');
select tests.logout();

select tests.sat_sell(tests.fx('store_a'), 2, tests.fx('v_perdida'), 'admin');
select tests.login('owner');
select is((pg_temp.profit(tests.fx('store_a')) ->> 'orders')::integer, 2, 'ya son 2 pedidos completos');
select is((pg_temp.profit(tests.fx('store_a')) ->> 'negative')::boolean, false,
          '2 pedidos completos negativos: todavía sin alerta');
select tests.logout();

select tests.sat_sell(tests.fx('store_a'), 3, tests.fx('v_perdida'), 'storefront');
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) - 'from' - 'to',
          '{"net_profit": -6000, "orders": 3, "previous_net_profit": 0, "previous_orders": 0, "negative": true, "drop": null}'::jsonb,
          '3 pedidos completos negativos: alerta de neta negativa');
select tests.logout();

select tests.login('owner_b');
select is((pg_temp.profit(tests.fx('store_b')) ->> 'orders')::integer, 4, 'B solo cuenta sus 4 pedidos');
select tests.logout();

-- Caída con dos canales: el peor canal solo aparece con `profit_by_channel`.
select tests.set_fx('v_ok', tests.sat_variant(tests.fx('store_a'), 'ok', 2000));
select tests.sat_sell(tests.fx('store_a'), 40, tests.fx('v_ok'), 'storefront') from generate_series(1, 3);
select tests.sat_sell(tests.fx('store_a'), 40, tests.fx('v_ok'), 'admin') from generate_series(1, 2);
select tests.sat_sell(tests.fx('store_a'), 5, tests.fx('v_ok'), 'storefront') from generate_series(1, 2);
-- Actual: 3 × −2000 + 2 × 8000 = 10000 (5 pedidos). Anterior: 5 × 8000 = 40000. Baja 75 %.
-- Por canal: storefront (−4000 + 16000) − 24000 = −12000; admin −2000 − 16000 = −18000.
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) -> 'drop', '{"pct": 75, "worst_channel": null}'::jsonb,
          'caída sin la utilidad por canal: no nombra canal');
select tests.logout();
update public.feature_flag_overrides set enabled = true
 where flag_key = 'profit_by_channel' and scope = 'store' and scope_id = tests.fx('store_a');
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) -> 'drop', '{"pct": 75, "worst_channel": "admin"}'::jsonb,
          'con la utilidad por canal: el peor canal sale de la misma lectura');
select tests.logout();

select is(public.app_schema_version(), '20261221000200', 'versión del esquema');

select * from finish();
rollback;
