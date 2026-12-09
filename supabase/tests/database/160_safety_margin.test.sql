-- =============================================================================
-- Margen de seguridad (MM-006) y reconciliación con tienda.
-- Tablas `store_safety_margin_settings` y `product_safety_pauses`: RLS forzado,
-- aislamiento entre dos tiendas, permisos, rangos, la fórmula en puntos base
-- (con y sin impuesto en el precio, precio 0, sin costo), aviso sin
-- `auto_pause`, pausa única con él, interruptor apagado sin efecto y
-- reactivación solo manual. Además: `payments_to_reconcile` trae `store_id`.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(54);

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
update public.stores set prices_include_tax = false where id in (tests.fx('store_a'), tests.fx('store_b'));

-- Producto activo con una variante de precio dado y, si se pasa, su costo.
create function tests.sm_variant(p_store uuid, p_slug text, p_price bigint, p_cost bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_p uuid; v_v uuid;
begin
  insert into public.products (store_id, title, slug, status, published_at)
  values (p_store, initcap(p_slug), p_slug, 'active', now()) returning id into v_p;
  insert into public.product_variants (store_id, product_id, sku, price, option_signature)
  values (p_store, v_p, 'SKU-' || upper(p_slug), p_price, '') returning id into v_v;
  if p_cost is not null then
    insert into public.variant_costs (store_id, variant_id, cost) values (p_store, v_v, p_cost);
  end if;
  return v_v;
end $$;

-- Una venta de la variante: el trigger guarda el costo de ese momento (order_item_costs).
create function tests.sm_sell(p_store uuid, p_variant uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_product uuid; v_title text; v_price bigint;
begin
  select p.id, p.title, x.price into v_product, v_title, v_price from public.product_variants x
    join public.products p on p.id = x.product_id where x.id = p_variant;
  insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                  requires_shipping, unit_price, quantity, discount_allocation, tax_amount, line_total)
  values (p_store, v, p_variant, v_product, v_title, 'physical', true, v_price, 1, 0, 0, v_price);
end $$;
create function tests.sm_product(p_variant uuid) returns uuid
language sql security definer set search_path = '' as $$
  select product_id from public.product_variants where id = p_variant
$$;
grant execute on all functions in schema tests to authenticated;

select tests.set_fx('v_ok', tests.sm_variant(tests.fx('store_a'), 'termo', 10000, 5000));     -- 50 %
select tests.set_fx('v_low', tests.sm_variant(tests.fx('store_a'), 'taza', 10000, 7000));     -- 30 % al vender
select tests.set_fx('v_zero', tests.sm_variant(tests.fx('store_a'), 'regalo', 0, 100));       -- precio 0
select tests.set_fx('v_nocost', tests.sm_variant(tests.fx('store_a'), 'sin-costo', 10000, null));
select tests.set_fx('v_b', tests.sm_variant(tests.fx('store_b'), 'ajeno', 10000, 9500));      -- 5 % en B
select tests.set_fx('p_low', tests.sm_product(tests.fx('v_low')));
-- Se vendió con costo 7000; luego el proveedor lo subió a 8500 (margen 15 %).
select tests.sm_sell(tests.fx('store_a'), tests.fx('v_low'));
update public.variant_costs set cost = 8500 where variant_id = tests.fx('v_low');

-- ------------------------------------------------ 1. Estructura
select is((select relrowsecurity and relforcerowsecurity from pg_class
            where oid = 'public.store_safety_margin_settings'::regclass), true,
          'store_safety_margin_settings: RLS habilitado y forzado');
select is((select relrowsecurity and relforcerowsecurity from pg_class
            where oid = 'public.product_safety_pauses'::regclass), true,
          'product_safety_pauses: RLS habilitado y forzado');
select ok(not has_table_privilege('anon', 'public.product_safety_pauses', 'select')
          and not has_table_privilege('anon', 'public.store_safety_margin_settings', 'select'),
          'anon no lee nada del margen');
select ok(not has_table_privilege('service_role', 'public.product_safety_pauses', 'select'),
          'service_role no lee las pausas');
select ok(not has_table_privilege('authenticated', 'public.product_safety_pauses', 'insert')
          and not has_table_privilege('authenticated', 'public.store_safety_margin_settings', 'update'),
          'nadie escribe directo: solo por RPC');
select ok(has_function_privilege('system_worker', 'system.safety_margin_scan(integer)', 'execute')
          and not has_function_privilege('authenticated', 'system.safety_margin_scan(integer)', 'execute'),
          'el escaneo es solo del worker');
select is((select default_enabled::text || '/' || store_toggle::text from public.feature_flags
            where key = 'safety_margin'), 'false/true', 'interruptor apagado por defecto y por tienda');

-- ------------------------------------------------ 2. Fórmula (enteros)
select is(app.safety_price_net(11600, true, 1600), 10000::bigint, 'precio con 16 % incluido: 11600 → 10000');
select is(app.safety_price_net(11600, false, 1600), 11600::bigint, 'sin impuesto incluido, el precio queda');
select is(app.safety_margin_bps(10000, 8000), 2000, 'margen: (10000 − 8000) × 10000 / 10000 = 2000');
select is(app.safety_margin_bps(10000, 8001), 1999, 'con piso: 19.99 % cuenta como bajo 20 %');
select is(app.safety_margin_bps(10000, 12000), -2000, 'con pérdida, margen negativo');
select is(app.safety_margin_bps(0, 100), null::integer, 'precio 0: sin cálculo');
select is(app.safety_margin_bps(10000, null), null::integer, 'sin costo: sin cálculo, no se inventa');

-- ------------------------------------------------ 3. Interruptor apagado
select tests.login('owner');
select is(pg_temp.err(format('select public.safety_margin_set(%L, 2000, false)', tests.fx('store_a'))),
          'not_found/feature', 'con el interruptor apagado no se configura');
select is(pg_temp.err(format('select public.safety_margin_report(%L)', tests.fx('store_a'))),
          'not_found/feature', 'ni se lee el reporte');
select tests.logout();
-- Aun con ajustes guardados, una tienda con el interruptor apagado no se revisa.
insert into public.store_safety_margin_settings (store_id, min_margin_bps, auto_pause)
values (tests.fx('store_b'), 9000, true);
select is((select count(*)::int from system.safety_margin_scan(500)), 0, 'interruptor apagado: el escaneo no hace nada');
select is((select status from public.products where id = tests.sm_product(tests.fx('v_b'))), 'active',
          'y nada se pausa en B');

-- ------------------------------------------------ 4. Rangos
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'safety_margin', true);
-- El margen vive en el panel de Rentabilidad: exige ese interruptor (MM-008).
select public.store_set_feature(tests.fx('store_a'), 'profit_report', true);
select is(pg_temp.err(format('select public.safety_margin_set(%L, 9001, false)', tests.fx('store_a'))),
          'validation_failed/min_margin_bps', 'el margen mínimo no pasa de 90 %');
select is(pg_temp.err(format('select public.safety_margin_set(%L, -1, false)', tests.fx('store_a'))),
          'validation_failed/min_margin_bps', 'ni es negativo');
select is(pg_temp.err(format('select public.safety_margin_set(%L, null, false)', tests.fx('store_a'))),
          'validation_failed/min_margin_bps', 'sin valor no se guarda');
select is(pg_temp.err(format('select public.safety_margin_set(%L, 2000, null)', tests.fx('store_a'))),
          'validation_failed/auto_pause', 'la casilla de pausar no puede ir vacía');
select is((public.safety_margin_report(tests.fx('store_a')) ->> 'configured')::boolean, false,
          'sin configurar lo dice');
select tests.logout();
select is((select count(*)::int from system.safety_margin_scan(500)), 0, 'encendido pero sin margen mínimo: nada');

-- ------------------------------------------------ 5. Sin auto_pause: solo avisa
select tests.login('owner');
select is(public.safety_margin_set(tests.fx('store_a'), 2000, false),
          '{"min_margin_bps": 2000, "auto_pause": false}'::jsonb, 'margen mínimo de 20 %, sin pausar');
select tests.logout();
create temp table s1 as select * from system.safety_margin_scan(500);
select is((select count(*)::int from s1), 1, 'solo la taza queda bajo el 20 % (precio 0 y sin costo no cuentan)');
select is((select reason || '/' || action from s1), 'cost_up/warned',
          'motivo: subió el costo desde la última venta; acción: aviso');
select is((select status from public.products where id = tests.fx('p_low')), 'active',
          'sin auto_pause el producto sigue a la venta');
select is((select count(*)::int from system.safety_margin_scan(500)), 0, 'otra corrida no duplica el aviso');
select is((select unit_cost || '/' || price || '/' || margin_bps from public.product_safety_pauses
            where variant_id = tests.fx('v_low')), '8500/10000/1500', 'guarda costo, precio y margen al avisar');

select tests.login('owner');
create temp table rep as select public.safety_margin_report(tests.fx('store_a')) as v;
grant select on rep to authenticated;
select is((select jsonb_array_length(v -> 'items') from rep), 1, 'el reporte lista el producto bajo el margen');
select is((select (v ->> 'variants_without_cost')::int from rep), 1, 'y cuenta aparte la variante sin costo');

-- ------------------------------------------------ 6. Reactivar (manual) y aceptación
select is(public.safety_margin_reactivate(tests.fx('store_a'), tests.fx('p_low')) ->> 'resolved', '1',
          'reactivar cierra el aviso');
select tests.logout();
select is((select count(*)::int from system.safety_margin_scan(500)), 0,
          'con el mismo costo y precio no se repite: el comerciante ya lo aceptó');

-- ------------------------------------------------ 7. Con auto_pause: pausa una sola vez
update public.variant_costs set cost = 8600 where variant_id = tests.fx('v_low');
select tests.login('owner');
select public.safety_margin_set(tests.fx('store_a'), 2000, true);
select tests.logout();
create temp table s2 as select * from system.safety_margin_scan(500);
select is((select action from s2), 'paused', 'el costo cambió: se vuelve a evaluar y, con auto_pause, se pausa');
select is((select status from public.products where id = tests.fx('p_low')), 'draft',
          'el producto pasa a borrador (deja de verse en la tienda)');
select is((select count(*)::int from system.safety_margin_scan(500)), 0, 'una sola vez: no se repite');
select is((select count(*)::int from audit.audit_logs
            where action = 'product.safety_paused' and store_id = tests.fx('store_a')), 1,
          'la pausa queda en la auditoría');
select is((select count(*)::int from system.safety_margin_scan(500)), 0, 'y nunca se reactiva solo');
select is((select status from public.products where id = tests.fx('p_low')), 'draft', 'sigue en borrador');

-- ------------------------------------------------ 8. Quién reactiva y quién ve
select tests.login('orders');
select is(pg_temp.err(format('select public.safety_margin_reactivate(%L, %L)', tests.fx('store_a'), tests.fx('p_low'))),
          'forbidden', 'pedidos: sin products.publish no reactiva');
select is((select count(*)::int from public.product_safety_pauses), 0, 'ni ve los avisos (sin costos)');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.safety_margin_reactivate(%L, %L)', tests.fx('store_a'), tests.fx('p_low'))),
          'forbidden', 'aislamiento: la dueña de B no reactiva en A');
select is((select count(*)::int from public.product_safety_pauses)
          + (select count(*)::int from public.store_safety_margin_settings where store_id = tests.fx('store_a')),
          0, 'ni ve los avisos ni los ajustes de A');
select tests.logout();
select tests.login('catalog');
select is(pg_temp.err(format('select public.safety_margin_set(%L, 1000, false)', tests.fx('store_a'))),
          'forbidden', 'catálogo no cambia ajustes de la tienda');
select is((public.safety_margin_reactivate(tests.fx('store_a'), tests.fx('p_low')) ->> 'republished')::boolean, true,
          'catálogo (products.publish) reactiva y vuelve a publicar');
select tests.logout();
select is((select status from public.products where id = tests.fx('p_low')), 'active', 'el producto vuelve a la venta');
select is((select count(*)::int from public.product_safety_pauses where resolved_at is null), 0,
          'sin avisos abiertos');
select isnt(pg_temp.err(format('update public.product_safety_pauses set store_id = %L where variant_id = %L',
                               tests.fx('store_b'), tests.fx('v_low'))), 'ok', 'un aviso no se muda de tienda');

-- ------------------------------------------------ 9. Mantenimiento
select system.enqueue_maintenance();
select is((select count(*)::int from system.jobs where type = 'catalog.safety_margin'), 1,
          'el mantenimiento encola el margen de seguridad (una vez al día)');
select system.enqueue_maintenance();
select is((select count(*)::int from system.jobs where type = 'catalog.safety_margin'), 1, 'sin duplicar');

-- ------------------------------------------------ 10. Reconciliación con tienda (SEC-P1-05)
create function tests.sm_pending_payment(p_store uuid, p_key text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_acc uuid; v_pay uuid;
begin
  set local session_replication_role = replica;
  update public.orders set status = 'pending_payment' where id = v;
  insert into public.payment_accounts (store_id, provider, status, display_name)
  values (p_store, 'fake', 'active', 'Simulada') returning id into v_acc;
  insert into public.payments (store_id, order_id, payment_account_id, provider, amount, currency,
                               idempotency_key, status, provider_checkout_id, created_at)
  values (p_store, v, v_acc, 'mercadopago', 10000, 'MXN', p_key, 'pending', 'pref-' || p_key,
          now() - interval '20 minutes') returning id into v_pay;
  set local session_replication_role = origin;
  return v_pay;
end $$;
select tests.set_fx('pay_a', tests.sm_pending_payment(tests.fx('store_a'), 'sm-pago-a-000000001'));
select tests.set_fx('pay_b', tests.sm_pending_payment(tests.fx('store_b'), 'sm-pago-b-000000001'));
select is((select account ->> 'store_id' from system.payments_to_reconcile(100) where payment_id = tests.fx('pay_a')),
          tests.fx('store_a')::text, 'payments_to_reconcile trae la tienda dentro de account');
select is((select account ->> 'store_id' from system.payments_to_reconcile(100) where payment_id = tests.fx('pay_b')),
          tests.fx('store_b')::text, 'y la de cada pago (no se mezclan)');

select is(public.app_schema_version(), '20261213000200', 'versión de la base');

select * from finish();
rollback;
