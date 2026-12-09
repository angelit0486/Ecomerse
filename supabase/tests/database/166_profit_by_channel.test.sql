-- =============================================================================
-- Utilidad por canal (MM-009 Parte B, 20261213000200). Con el escenario de 161:
-- X (storefront), Y (admin, sin costo de envío), Z (canal desconocido
-- `mostrador`, con reembolso), W (api, producto sin costo) y un pedido
-- cancelado. La suma de los canales es el total, y el total cuadra con
-- `profit_report` en la base de la utilidad neta (también con comisión real).
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(35);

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
select tests.create_user('orders', 'orders@a.io');
select tests.create_user('catalog', 'catalog@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
select tests.add_store_member('a', 'orders', 'order_manager');
select tests.add_store_member('a', 'catalog', 'catalog_manager');
update public.stores set timezone = 'America/Mexico_City' where id in (tests.fx('store_a'), tests.fx('store_b'));

create function tests.net_variant(p_store uuid, p_slug text, p_cost bigint) returns uuid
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

-- Pedido pagado con envío: una unidad de 10000, impuesto de la línea, envío
-- cobrado y su impuesto, y un pago `succeeded` del proveedor dado.
create function tests.net_sell(p_store uuid, p_at timestamptz, p_variant uuid, p_included boolean,
                               p_line_tax bigint, p_shipping bigint, p_ship_tax bigint, p_provider text,
                               p_key text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_product uuid; v_title text; v_total bigint; v_acc uuid;
begin
  select p.id, p.title into v_product, v_title from public.product_variants x
    join public.products p on p.id = x.product_id where x.id = p_variant;
  insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                  requires_shipping, unit_price, quantity, discount_allocation, tax_amount, line_total)
  values (p_store, v, p_variant, v_product, v_title, 'physical', true, 10000, 1, 0, p_line_tax, 10000);
  v_total := 10000 + p_shipping + case when p_included then 0 else p_line_tax + p_ship_tax end;
  set local session_replication_role = replica;
  update public.orders set requires_shipping = true, shipping_address = '{"line1": "Calle 1"}'::jsonb,
                           prices_include_tax = p_included, subtotal = 10000, shipping_total = p_shipping,
                           tax_total = p_line_tax + p_ship_tax, total = v_total, paid_total = v_total,
                           paid_at = p_at, status = 'open', payment_status = 'paid'
   where id = v;
  -- Una cuenta simulada basta: lo que cuenta para la comisión es el proveedor del pago.
  select a.id into v_acc from public.payment_accounts a where a.store_id = p_store and a.provider = 'fake';
  if v_acc is null then
    insert into public.payment_accounts (store_id, provider, status, display_name)
    values (p_store, 'fake', 'active', 'Simulada') returning id into v_acc;
  end if;
  insert into public.payments (store_id, order_id, payment_account_id, provider, amount, currency, idempotency_key, status)
  values (p_store, v, v_acc, p_provider, v_total, 'MXN', p_key, 'succeeded');
  set local session_replication_role = origin;
  return v;
end $$;
-- MM-010: estas funciones se venden por plan; la prueba le da el plan a sus organizaciones.
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, k.key, true, 'Prueba MM-010: plan con la función'
  from public.stores s, unnest(array['api_access', 'advanced_analytics']) as k(key)
 where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
-- Con el plan y sin override propio, app.flag_enabled las daría por encendidas: la tienda
-- empieza con ellas apagadas, como deja la migración a las que ya tenían el plan.
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f.key, 'store', s.id, false, app.store_toggle_reason()
  from public.stores s, unnest(array['public_api', 'real_payment_fees', 'profit_by_channel']) as f(key)
 where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
grant execute on all functions in schema tests to authenticated;

select tests.set_fx('v1', tests.net_variant(tests.fx('store_a'), 'termo', 4000));
select tests.set_fx('vb', tests.net_variant(tests.fx('store_b'), 'ajeno', 1000));

-- X: precio con impuesto (16 %): línea 10000 con 1379 de impuesto; envío 11600 con 1600 dentro.
select tests.set_fx('ox', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:00+00', tests.fx('v1'),
                                         true, 1379, 11600, 1600, 'stripe', 'net-pago-x-000000001'));
-- Y: precio sin impuesto, envío 5000, sin costo de envío capturado.
select tests.set_fx('oy', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:01+00', tests.fx('v1'),
                                         false, 0, 5000, 0, 'mercadopago', 'net-pago-y-000000001'));
-- Z: como Y, pero con reembolso del envío (5000, sin producto ligado).
select tests.set_fx('oz', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:02+00', tests.fx('v1'),
                                         false, 0, 5000, 0, 'fake', 'net-pago-z-000000001'));
set local session_replication_role = replica;
insert into public.refunds (store_id, order_id, payment_id, amount, idempotency_key, status)
select tests.fx('store_a'), tests.fx('oz'), p.id, 5000, 'net-reemb-z-0000001', 'succeeded'
  from public.payments p where p.idempotency_key = 'net-pago-z-000000001';
set local session_replication_role = origin;
-- Pedido de la otra tienda (para el aislamiento).
select tests.set_fx('ob', tests.net_sell(tests.fx('store_b'), '2026-03-10 18:00+00', tests.fx('vb'),
                                         false, 0, 5000, 0, 'stripe', 'net-pago-b-000000001'));

-- W: producto SIN costo capturado, con su envío capturado.
select tests.set_fx('vw', tests.net_variant(tests.fx('store_a'), 'sincosto', 1));
delete from public.variant_costs where variant_id = tests.fx('vw');
select tests.set_fx('ow', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:03+00', tests.fx('vw'),
                                         false, 0, 5000, 0, 'stripe', 'net-pago-w-000000001'));

-- Canales. `mostrador` no existe en el check de orders.source: se quita solo
-- dentro de esta transacción para probar que un canal nuevo aparece solo.
alter table public.orders drop constraint orders_source_check;
set local session_replication_role = replica;
update public.orders set source = 'storefront' where id = tests.fx('ox');
update public.orders set source = 'admin' where id = tests.fx('oy');
update public.orders set source = 'mostrador' where id = tests.fx('oz');
update public.orders set source = 'api' where id = tests.fx('ow');
set local session_replication_role = origin;
-- Un pedido cancelado del panel: no entra en ningún canal.
select tests.set_fx('oc', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:04+00', tests.fx('v1'),
                                         false, 0, 5000, 0, 'stripe', 'net-pago-c-000000001'));
set local session_replication_role = replica;
update public.orders set source = 'admin', status = 'cancelled', cancelled_at = now(), cancel_reason = 'other'
 where id = tests.fx('oc');
set local session_replication_role = origin;

-- ------------------------------------------------ 1. Interruptores
select tests.login('owner');
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          'not_found/feature', 'sin ningún interruptor: not_found/feature');
select public.store_set_feature(tests.fx('store_a'), 'profit_by_channel', true);
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          'not_found/feature', 'sin profit_report: not_found/feature');
select public.store_set_feature(tests.fx('store_a'), 'profit_by_channel', false);
select public.store_set_feature(tests.fx('store_a'), 'profit_report', true);
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          'not_found/feature', 'sin profit_by_channel: not_found/feature');
select public.store_set_feature(tests.fx('store_a'), 'profit_by_channel', true);
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), '2025-01-01', '2026-03-10')),
          'validation_failed/range', 'mismo rango máximo que profit_report');

select public.profit_set_payment_fee(tests.fx('store_a'), 360, 400);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ox'), 9000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('oz'), 3000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ow'), 2000);
create temp table pr as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
create temp table pc as select public.profit_by_channel(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on pr, pc to authenticated;
create function pg_temp.ch(p_channel text, p_key text) returns bigint language sql as $$
  select (c ->> p_key)::bigint from pc, jsonb_array_elements(v -> 'channels') c where c ->> 'channel' = p_channel
$$;

-- ------------------------------------------------ 2. Por canal, al centavo
select is((select jsonb_agg(c ->> 'channel') from pc, jsonb_array_elements(v -> 'channels') c),
          '["storefront", "mostrador", "admin", "api"]'::jsonb,
          'orden: neta descendente y el canal como desempate; el cancelado no forma canal');
select is(pg_temp.ch('storefront', 'net_profit'), 4443::bigint, 'storefront (X): 4621 − 1178 − 9000 + 10000');
select is(pg_temp.ch('storefront', 'profit')  - pg_temp.ch('storefront', 'payment_fees')
          - pg_temp.ch('storefront', 'shipping_cost') + pg_temp.ch('storefront', 'shipping_charged_net'),
          pg_temp.ch('storefront', 'net_profit'), 'IGUALDAD dentro de storefront');
select is(pg_temp.ch('mostrador', 'net_profit'), 2060::bigint, 'canal desconocido (Z): aparece solo, con su reembolso');
select is(pg_temp.ch('mostrador', 'orders'), 1::bigint, 'mostrador: 1 pedido');
select is(pg_temp.ch('admin', 'orders'), 1::bigint, 'admin: solo Y (el cancelado no cuenta)');
select is(pg_temp.ch('admin', 'net_orders'), 0::bigint, 'admin: Y no entra en la neta (falta su envío)');
select is(pg_temp.ch('admin', 'orders_excluded'), 1::bigint, 'admin: 1 pedido fuera');
select is(pg_temp.ch('admin', 'payment_fees'), 0::bigint, 'admin: no resta comisión de un pedido fuera de la neta');
select is(pg_temp.ch('admin', 'revenue'), 10000::bigint, 'admin: los ingresos sí cuentan todo lo pagado');
select is(pg_temp.ch('api', 'orders_excluded'), 1::bigint, 'api: W fuera (producto sin costo)');
select is(pg_temp.ch('api', 'units_without_cost'), 1::bigint, 'api: 1 unidad sin costo');
select is(pg_temp.ch('api', 'net_profit'), 0::bigint, 'api: nada inventado');

-- ------------------------------------------------ 3. Suma = total = profit_report
select is((select sum((c ->> 'net_profit')::bigint)::bigint from pc, jsonb_array_elements(v -> 'channels') c),
          (select (v #>> '{total,net_profit}')::bigint from pc), 'la suma de los canales es el total (neta)');
select is((select sum((c ->> 'orders')::bigint)::bigint from pc, jsonb_array_elements(v -> 'channels') c),
          (select (v #>> '{total,orders}')::bigint from pc), 'la suma de los canales es el total (pedidos)');
select is((select v #>> '{total,channel}' from pc), 'total', 'renglón total');
select is((select (v #>> '{total,net_profit}')::bigint from pc), (select (v ->> 'net_profit')::bigint from pr),
          'total = net_profit de profit_report (6503)');
select is((select (v #>> '{total,profit}')::bigint from pc), (select (v #>> '{net_profit_basis,profit}')::bigint from pr),
          'total = profit de net_profit_basis');
select is((select (v #>> '{total,payment_fees}')::bigint from pc),
          (select (v #>> '{net_profit_basis,payment_fees}')::bigint from pr), 'total = payment_fees de net_profit_basis');
select is((select (v #>> '{total,net_orders}')::bigint from pc),
          (select (v #>> '{net_profit_basis,orders}')::bigint from pr), 'total = pedidos de net_profit_basis');
select is((select (v #>> '{total,orders}')::bigint from pc), (select (v ->> 'orders')::bigint from pr),
          'total de pedidos = orders de profit_report');
select is((select (v #>> '{total,revenue}')::bigint from pc), (select (v ->> 'revenue')::bigint from pr),
          'total de ingresos = revenue de profit_report');
select is((select (v #>> '{total,orders_excluded}')::bigint from pc), 2::bigint, 'Y y W quedan fuera y se cuentan');
select tests.logout();

-- ------------------------------------------------ 4. Con comisión real (MM-008) sigue cuadrando
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'real_payment_fees', true);
select tests.logout();
select ok(system.record_payment_fee(tests.fx('store_a'),
            (select p.id from public.payments p where p.idempotency_key = 'net-pago-x-000000001'),
            500, 'MXN', 'stripe'), 'comisión real de X registrada');
select tests.login('owner');
select is(pg_temp.err(format('select 1 where (select (public.profit_by_channel(%1$L, %2$L, %2$L) #>> %3$L)::bigint)'
                             ' = (select (public.profit_report(%1$L, %2$L, %2$L) ->> %4$L)::bigint)'
                             ' and (select (public.profit_by_channel(%1$L, %2$L, %2$L) #>> %3$L)::bigint) = 7181',
                             tests.fx('store_a'), '2026-03-10', '{total,net_profit}', 'net_profit')),
          'ok', 'con comisión real: total = profit_report = 6503 + (1178 − 500)');
select is((select (c ->> 'payment_fees')::bigint
             from jsonb_array_elements(public.profit_by_channel(tests.fx('store_a'), '2026-03-10', '2026-03-10') -> 'channels') c
            where c ->> 'channel' = 'storefront'), 500::bigint, 'storefront usa la comisión real');
select tests.logout();

-- ------------------------------------------------ 5. Permisos y aislamiento
select tests.login('orders');
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          'forbidden', 'sin products.cost.read: denegado');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          'forbidden', 'aislamiento: la dueña de B no ve los canales de A');
select public.store_set_feature(tests.fx('store_b'), 'profit_report', true);
select public.store_set_feature(tests.fx('store_b'), 'profit_by_channel', true);
select is((select jsonb_agg(c ->> 'channel') from jsonb_array_elements(
             public.profit_by_channel(tests.fx('store_b'), '2026-03-10', '2026-03-10') -> 'channels') c),
          '["storefront"]'::jsonb, 'B solo ve su pedido; nada de A se mezcla');
select tests.logout();

select ok(not has_function_privilege('anon', 'public.profit_by_channel(uuid, date, date)', 'execute')
          and has_function_privilege('authenticated', 'public.profit_by_channel(uuid, date, date)', 'execute'),
          'solo authenticated la ejecuta');
select is(public.app_schema_version(), '20261216000200', 'versión del esquema');

select * from finish();
rollback;
