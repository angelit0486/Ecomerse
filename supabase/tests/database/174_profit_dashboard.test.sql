-- =============================================================================
-- MM-015 (20261219000100):
--   A.2  encender `public_api` reencola una sola vez las entregas detenidas de esa
--        tienda; encender otra función no; otra tienda no se afecta.
--   A.3  webhook_deliveries_queued: solo entregas de la tienda con job en cola.
--   B1   dashboard_profit: permisos, interruptor, aislamiento e igualdad con
--        profit_report para el mismo rango.
--   B2   profit_products_at_risk: pérdida, margen bajo (< 10 %), sin costo contado
--        aparte, aislamiento.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(28);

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
update public.stores set timezone = 'America/Mexico_City' where id in (tests.fx('store_a'), tests.fx('store_b'));
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, k.key, true, 'Prueba MM-015: plan con la función'
  from public.stores s, unnest(array['api_access', 'advanced_analytics']) as k(key)
 where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
-- Comisión real y utilidad por canal, apagadas (como nacen las tiendas con el plan).
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f.key, 'store', s.id, false, app.store_toggle_reason()
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id),
       unnest(array['real_payment_fees', 'profit_by_channel']) as f(key)
on conflict (flag_key, scope, scope_id) do update set enabled = false;
grant execute on all functions in schema tests to authenticated;

-- ------------------------------------------------------------ A.2 y A.3
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'public_api', true);
select tests.set_fx('ep_a', public.webhook_endpoint_create(tests.fx('store_a'), gen_random_uuid(),
       'https://hooks.example.test/a', '{order.paid}', 'v1.iv.tag.ct'));
select tests.logout();
select tests.login('owner_b');
select public.store_set_feature(tests.fx('store_b'), 'public_api', true);
select tests.set_fx('ep_b', public.webhook_endpoint_create(tests.fx('store_b'), gen_random_uuid(),
       'https://hooks.example.test/b', '{order.paid}', 'v1.iv.tag.ct'));
select public.store_set_feature(tests.fx('store_b'), 'public_api', false);
select tests.logout();

create function tests.pd_delivery(p_store text, p_ep text) returns uuid language sql as $$
  insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status, attempts, next_attempt_at)
  values (tests.fx(p_store), tests.fx(p_ep), gen_random_uuid(), 'order.paid', '{}', 'pending', 1,
          now() - interval '1 hour')
  returning id $$;
create function tests.pd_jobs(p_delivery uuid) returns bigint language sql as $$
  select count(*) from system.jobs j
   where j.type = 'webhook.deliver' and j.payload ->> 'delivery_id' = p_delivery::text
     and j.status in ('queued', 'running') $$;

-- A apaga la API; quedan dos entregas detenidas. B (apagada) tiene la suya.
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'public_api', false);
select tests.logout();
select tests.set_fx('d1', tests.pd_delivery('store_a', 'ep_a'));
select tests.set_fx('d2', tests.pd_delivery('store_a', 'ep_a'));
select tests.set_fx('db', tests.pd_delivery('store_b', 'ep_b'));

select tests.login('owner');
select is(public.store_set_feature(tests.fx('store_a'), 'store_health', true), true,
          'encender otra función funciona');
select tests.logout();
select is(tests.pd_jobs(tests.fx('d1')) + tests.pd_jobs(tests.fx('d2')), 0::bigint,
          'encender otra función no reencola');

select tests.login('owner');
select is(array(select public.webhook_deliveries_queued(tests.fx('store_a'),
                                                        array[tests.fx('d1'), tests.fx('d2')]::uuid[])),
          '{}'::uuid[], 'sin job: ninguna está en cola (el panel dice «Detenida»)');
select is(public.store_set_feature(tests.fx('store_a'), 'public_api', true), true, 'A vuelve a encender la API');
select tests.logout();
select is(tests.pd_jobs(tests.fx('d1')), 1::bigint, 'al encender, la entrega detenida vuelve a la cola');
select is(tests.pd_jobs(tests.fx('d2')), 1::bigint, 'y la otra también, una vez');
select is(tests.pd_jobs(tests.fx('db')), 0::bigint, 'la de la otra tienda no se toca');
select is((select row(status, attempts) from public.webhook_deliveries where id = tests.fx('d1')),
          row('pending'::text, 1), 'la entrega en sí no cambia');

-- Encender otra vez (ya encendida) no duplica.
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'public_api', true);
select is(array(select public.webhook_deliveries_queued(tests.fx('store_a'),
                                                        array[tests.fx('d1'), tests.fx('d2'), tests.fx('db')]::uuid[]) order by 1),
          array(select unnest(array[tests.fx('d1'), tests.fx('d2')]::uuid[]) order by 1),
          'con job: en cola; la entrega de otra tienda nunca aparece');
select tests.logout();
select is(tests.pd_jobs(tests.fx('d1')), 1::bigint, 'encender de nuevo no duplica');

select tests.login('owner_b');
select is(pg_temp.err(format('select public.webhook_deliveries_queued(%L, array[%L]::uuid[])',
                             tests.fx('store_a'), tests.fx('d1'))), 'forbidden',
          'otra tienda no consulta las entregas de A');
select tests.logout();
select ok(not has_function_privilege('anon', 'public.webhook_deliveries_queued(uuid, uuid[])', 'execute'),
          'anon no consulta la cola');

-- ------------------------------------------------------------ B1 y B2
-- Profit_report encendido en las dos tiendas.
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select 'profit_report', 'store', s.id, true, 'pgTAP MM-015'
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id)
on conflict (flag_key, scope, scope_id) do update set enabled = true;

create function tests.pd_variant(p_store uuid, p_slug text, p_price bigint, p_cost bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_p uuid; v_v uuid;
begin
  insert into public.products (store_id, title, slug, status, published_at)
  values (p_store, initcap(p_slug), p_slug, 'active', now()) returning id into v_p;
  insert into public.product_variants (store_id, product_id, sku, price, option_signature)
  values (p_store, v_p, 'SKU-' || p_slug, p_price, '') returning id into v_v;
  if p_cost is not null then
    insert into public.variant_costs (store_id, variant_id, cost) values (p_store, v_v, p_cost);
  end if;
  return v_v;
end $$;
create function tests.pd_sell(p_store uuid, p_variant uuid, p_qty integer, p_ship boolean default false)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_product uuid; v_title text; v_price bigint;
begin
  select p.id, p.title, x.price into v_product, v_title, v_price from public.product_variants x
    join public.products p on p.id = x.product_id where x.id = p_variant;
  insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                  requires_shipping, unit_price, quantity, discount_allocation, tax_amount, line_total)
  values (p_store, v, p_variant, v_product, v_title, 'physical', p_ship, v_price, p_qty, 0, 0, v_price * p_qty);
  set local session_replication_role = replica;
  update public.orders set requires_shipping = p_ship,
                           shipping_address = case when p_ship then '{"line1": "Calle 1"}'::jsonb end,
                           prices_include_tax = false, subtotal = v_price * p_qty, shipping_total = 0, tax_total = 0,
                           total = v_price * p_qty, paid_total = v_price * p_qty, paid_at = now() - interval '2 days',
                           status = 'open', payment_status = 'paid'
   where id = v;
  set local session_replication_role = origin;
  return v;
end $$;
grant execute on all functions in schema tests to authenticated;

-- Precio 10000: «sano» (costo 4000, 60 %), «justo» (costo 9500, 5 %),
-- «perdida» (costo 12000, −20 %), «sincosto» (sin costo). B: una pérdida propia.
select tests.set_fx('v_sano', tests.pd_variant(tests.fx('store_a'), 'sano', 10000, 4000));
select tests.set_fx('v_justo', tests.pd_variant(tests.fx('store_a'), 'justo', 10000, 9500));
select tests.set_fx('v_perdida', tests.pd_variant(tests.fx('store_a'), 'perdida', 10000, 12000));
select tests.set_fx('v_sincosto', tests.pd_variant(tests.fx('store_a'), 'sincosto', 10000, null));
select tests.set_fx('v_b', tests.pd_variant(tests.fx('store_b'), 'ajeno', 10000, 50000));
select tests.pd_sell(tests.fx('store_a'), tests.fx('v_sano'), 2);
select tests.pd_sell(tests.fx('store_a'), tests.fx('v_justo'), 1);
select tests.pd_sell(tests.fx('store_a'), tests.fx('v_perdida'), 3);
select tests.pd_sell(tests.fx('store_a'), tests.fx('v_sincosto'), 1);
-- Con envío y sin costo de envío: entra en productos, no en la neta.
select tests.pd_sell(tests.fx('store_a'), tests.fx('v_sano'), 1, true);
select tests.pd_sell(tests.fx('store_b'), tests.fx('v_b'), 1);

select tests.login('owner');
select is(public.dashboard_profit(tests.fx('store_a'), null, null) - 'from' - 'to' - 'timezone',
          '{"orders": 5, "net_orders": 3, "orders_excluded": 2, "net_profit": 6500,
            "real_fees_enabled": false, "payments_with_actual_fee": 0, "payments_with_estimated_fee": 0}'::jsonb,
          'utilidad neta de Inicio: 12000 + 500 − 6000, solo pedidos completos');
select is((public.dashboard_profit(tests.fx('store_a'), null, null) ->> 'net_profit')::bigint,
          (public.profit_report(tests.fx('store_a'), null, null) ->> 'net_profit')::bigint,
          'igual que profit_report para el mismo rango');
select is((public.dashboard_profit(tests.fx('store_a'), current_date - 90, current_date) ->> 'net_profit')::bigint,
          (public.profit_report(tests.fx('store_a'), current_date - 90, current_date) ->> 'net_profit')::bigint,
          'igual con un rango explícito');
select is(pg_temp.err(format('select public.dashboard_profit(%L, %L, %L)', tests.fx('store_a'),
                             current_date - 400, current_date)), 'validation_failed/range',
          'mismo tope de 366 días');

select is(public.profit_products_at_risk(tests.fx('store_a'), null, null) -> 'products',
          jsonb_build_array(
            jsonb_build_object('product_id', (select product_id from public.product_variants where id = tests.fx('v_perdida')),
                               'title', 'Perdida', 'units', 3, 'revenue', 30000, 'cost', 36000, 'profit', -6000, 'margin_bps', -2000),
            jsonb_build_object('product_id', (select product_id from public.product_variants where id = tests.fx('v_justo')),
                               'title', 'Justo', 'units', 1, 'revenue', 10000, 'cost', 9500, 'profit', 500, 'margin_bps', 500)),
          'pérdida primero, luego margen bajo; el sano no aparece');
select is(public.profit_products_at_risk(tests.fx('store_a'), null, null) - 'products' - 'without_cost' - 'from' - 'to' - 'timezone',
          '{"low_margin_bps": 1000, "products_at_risk": 2, "products_without_cost": 1}'::jsonb,
          'el producto sin costo se cuenta aparte');
select is(public.profit_products_at_risk(tests.fx('store_a'), null, null) -> 'without_cost',
          jsonb_build_array(jsonb_build_object(
            'product_id', (select product_id from public.product_variants where id = tests.fx('v_sincosto')),
            'title', 'Sincosto', 'units', 1)),
          'el producto sin costo se lista para enlazar a su ficha');
select tests.logout();

-- Sin permiso de costos.
select tests.login('marketing');
select is(pg_temp.err(format('select public.dashboard_profit(%L, null, null)', tests.fx('store_a'))), 'forbidden',
          'dashboard_profit exige products.cost.read');
select is(pg_temp.err(format('select public.profit_products_at_risk(%L, null, null)', tests.fx('store_a'))), 'forbidden',
          'profit_products_at_risk exige products.cost.read');
select tests.logout();

-- Otra tienda: no lee A y solo ve lo suyo.
select tests.login('owner_b');
select is(pg_temp.err(format('select public.dashboard_profit(%L, null, null)', tests.fx('store_a'))), 'forbidden',
          'otra tienda no lee la utilidad de A');
select is((public.dashboard_profit(tests.fx('store_b'), null, null) ->> 'net_profit')::bigint, -40000::bigint,
          'B solo cuenta su pedido');
select is(jsonb_array_length(public.profit_products_at_risk(tests.fx('store_b'), null, null) -> 'products'), 1,
          'B solo ve su producto');
select tests.logout();

-- Sin el interruptor.
update public.feature_flag_overrides set enabled = false
 where flag_key = 'profit_report' and scope = 'store' and scope_id = tests.fx('store_a');
select tests.login('owner');
select is(pg_temp.err(format('select public.dashboard_profit(%L, null, null)', tests.fx('store_a'))), 'not_found/feature',
          'sin Rentabilidad: not_found/feature');
select is(pg_temp.err(format('select public.profit_products_at_risk(%L, null, null)', tests.fx('store_a'))), 'not_found/feature',
          'lo mismo para productos con pérdida');
select tests.logout();

select ok(not has_function_privilege('authenticated', 'app.profit_range(uuid, date, date)', 'execute'),
          'la función interna de rango no tiene grants');
select is(public.app_schema_version(), '20261222000100', 'versión del esquema');

select * from finish();
rollback;
