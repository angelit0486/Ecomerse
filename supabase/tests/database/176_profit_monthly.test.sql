-- =============================================================================
-- MM-016 B1 (20261220000200): public.profit_monthly.
--   * 12 meses contiguos, del más antiguo al más reciente, y cada `report`
--     idéntico a public.profit_report del mismo rango (con y sin comisión real).
--   * Meses en la zona de la tienda: un pedido a las 23:30 del último día de un
--     mes cuenta en ese mes; uno a las 00:30 del día siguiente, en el nuevo.
--   * El mes en curso va del día 1 a hoy (in_progress = true).
--   * Mismas validaciones y errores que profit_report; p_months 1–12.
--   * Aislamiento entre tiendas y sin ejecución para anon.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(21);

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;

select tests.create_user('owner', 'owner@a.io');
select tests.create_user('marketing', 'marketing@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
select tests.add_store_member('a', 'marketing', 'marketing_manager');
-- Una zona lejos de UTC, para que la frontera del mes importe.
update public.stores set timezone = 'America/Mexico_City' where id in (tests.fx('store_a'), tests.fx('store_b'));
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, 'advanced_analytics', true, 'Prueba MM-016'
  from public.stores s where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select 'profit_report', 'store', s.id, true, 'pgTAP mes a mes'
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id)
on conflict (flag_key, scope, scope_id) do update set enabled = true;
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f.key, 'store', s.id, false, app.store_toggle_reason()
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id),
       unnest(array['real_payment_fees', 'profit_by_channel']) as f(key)
on conflict (flag_key, scope, scope_id) do update set enabled = false;

create function tests.pm_variant(p_store uuid, p_slug text, p_cost bigint) returns uuid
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

-- Pedido pagado en un instante exacto, sin envío, de 10000.
create function tests.pm_sell(p_store uuid, p_at timestamptz, p_variant uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_product uuid; v_title text;
begin
  select p.id, p.title into v_product, v_title from public.product_variants x
    join public.products p on p.id = x.product_id where x.id = p_variant;
  insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                  requires_shipping, unit_price, quantity, discount_allocation, tax_amount, line_total)
  values (p_store, v, p_variant, v_product, v_title, 'physical', false, 10000, 1, 0, 0, 10000);
  set local session_replication_role = replica;
  update public.orders set requires_shipping = false, prices_include_tax = false, subtotal = 10000,
                           shipping_total = 0, tax_total = 0, total = 10000, paid_total = 10000, paid_at = p_at,
                           status = 'open', payment_status = 'paid', source = 'storefront'
   where id = v;
  set local session_replication_role = origin;
  return v;
end $$;
grant execute on all functions in schema tests to authenticated;

-- Fechas locales de la tienda A.
create function pg_temp.today() returns date language sql as $$
  select (now() at time zone 'America/Mexico_City')::date $$;
create function pg_temp.month_start(p_back integer) returns date language sql as $$
  select (date_trunc('month', pg_temp.today()) - make_interval(months => p_back))::date $$;

select tests.set_fx('v_a', tests.pm_variant(tests.fx('store_a'), 'taza', 4000));
select tests.set_fx('v_b', tests.pm_variant(tests.fx('store_b'), 'ajeno', 1000));
-- Un pedido a mitad de cada uno de los meses 3, 5 y 9 hacia atrás.
select tests.pm_sell(tests.fx('store_a'), (pg_temp.month_start(b) + 14)::timestamp at time zone 'America/Mexico_City', tests.fx('v_a'))
  from unnest(array[3, 5, 9]) b;
-- Frontera: 23:30 del último día del mes anterior y 00:30 del día 1 del mes en curso (hora de la tienda).
select tests.pm_sell(tests.fx('store_a'),
                     ((pg_temp.month_start(0) - 1) + time '23:30')::timestamp at time zone 'America/Mexico_City',
                     tests.fx('v_a'));
select tests.pm_sell(tests.fx('store_a'),
                     (pg_temp.month_start(0) + time '00:30')::timestamp at time zone 'America/Mexico_City',
                     tests.fx('v_a'));
-- La tienda B vende en el mes en curso: no debe aparecer en A.
select tests.pm_sell(tests.fx('store_b'), (pg_temp.month_start(0) + time '12:00')::timestamp at time zone 'America/Mexico_City', tests.fx('v_b'))
  from generate_series(1, 4);

select tests.login('owner');
create temp table pm as select public.profit_monthly(tests.fx('store_a'), 12) as r;
create temp table pm_months as
  select (m.ord)::integer as ord, m.e as m from pm, jsonb_array_elements(pm.r -> 'months') with ordinality m(e, ord);

select is(jsonb_array_length((select r -> 'months' from pm)), 12, 'doce meses');
select is((select r ->> 'timezone' from pm), 'America/Mexico_City', 'la zona horaria de la tienda');
select is((select array_agg(m ->> 'month' order by ord) from pm_months),
          (select array_agg(to_char(pg_temp.month_start(b), 'YYYY-MM') order by b desc) from generate_series(0, 11) b),
          'contiguos y del más antiguo al más reciente');
select is((select count(*)::integer from pm_months
            where (m ->> 'from')::date <> date_trunc('month', (m ->> 'from')::date)::date),
          0, 'cada mes empieza el día 1');
select is((select m -> 'report' from pm_months where ord = 12) ->> 'from',
          pg_temp.month_start(0)::text, 'el report trae el rango del mes');
select is((select count(*)::integer from pm_months
            where m -> 'report' <> public.profit_report(tests.fx('store_a'), (m ->> 'from')::date, (m ->> 'to')::date)),
          0, 'cada report es idéntico a profit_report del mismo rango');
select is((select (m ->> 'in_progress')::boolean from pm_months where ord = 12), true, 'el último mes va en curso');
select is((select (m ->> 'to')::date from pm_months where ord = 12), pg_temp.today(), 'y llega hasta hoy en la zona de la tienda');
select is((select count(*)::integer from pm_months where (m ->> 'in_progress')::boolean), 1, 'solo uno en curso');
select is((select (m ->> 'to')::date from pm_months where ord = 11), pg_temp.month_start(0) - 1,
          'los anteriores son meses completos');
select is((select (m -> 'report' ->> 'orders')::integer from pm_months where ord = 11), 1,
          'el pedido de las 23:30 del último día cuenta en ese mes');
select is((select (m -> 'report' ->> 'orders')::integer from pm_months where ord = 12), 1,
          'el de las 00:30 del día 1 cuenta en el mes nuevo (y B no se mezcla)');
select is((select sum((m -> 'report' ->> 'orders')::integer)::integer from pm_months), 5, 'cinco pedidos en el año');
select is(jsonb_array_length(public.profit_monthly(tests.fx('store_a'), 1) -> 'months'), 1, 'p_months = 1: un solo mes');
select is(pg_temp.err(format('select public.profit_monthly(%L, 0)', tests.fx('store_a'))) || ' '
          || pg_temp.err(format('select public.profit_monthly(%L, 13)', tests.fx('store_a'))) || ' '
          || pg_temp.err(format('select public.profit_monthly(%L, null)', tests.fx('store_a'))),
          'validation_failed/months validation_failed/months validation_failed/months', 'meses fuera de 1–12');
select tests.logout();

-- Con la comisión real encendida, la igualdad se mantiene.
update public.feature_flag_overrides set enabled = true
 where flag_key = 'real_payment_fees' and scope = 'store' and scope_id = tests.fx('store_a');
select tests.login('owner');
select is((select count(*)::integer
             from jsonb_array_elements(public.profit_monthly(tests.fx('store_a'), 12) -> 'months') m
            where m -> 'report' <> public.profit_report(tests.fx('store_a'), (m ->> 'from')::date, (m ->> 'to')::date)),
          0, 'idéntico a profit_report también con la comisión real');
select tests.logout();

-- Permisos e interruptor: el mismo error que profit_report.
select tests.login('marketing');
select is(pg_temp.err(format('select public.profit_monthly(%L, 12)', tests.fx('store_a'))),
          pg_temp.err(format('select public.profit_report(%L, null, null)', tests.fx('store_a'))),
          'sin products.cost.read: el mismo error que profit_report');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.profit_monthly(%L, 12)', tests.fx('store_a'))), 'forbidden',
          'otra tienda no lee el mes a mes de A');
select tests.logout();
update public.feature_flag_overrides set enabled = false
 where flag_key = 'profit_report' and scope = 'store' and scope_id = tests.fx('store_a');
select tests.login('owner');
select is(pg_temp.err(format('select public.profit_monthly(%L, 12)', tests.fx('store_a'))), 'not_found/feature',
          'con Rentabilidad apagada: el mismo error que profit_report');
select tests.logout();

select ok(not has_function_privilege('anon', 'public.profit_monthly(uuid, integer)', 'execute'),
          'anon no ejecuta profit_monthly');

select is(public.app_schema_version(), '20261220000200', 'versión del esquema');

select * from finish();
rollback;
