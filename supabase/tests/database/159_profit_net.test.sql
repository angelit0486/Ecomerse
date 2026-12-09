-- =============================================================================
-- Utilidad neta (MM-005): comisión estimada del pago y costo real del envío.
-- Tablas `store_profit_settings` y `order_shipping_costs`: RLS forzado,
-- aislamiento entre dos tiendas, permisos, rangos y la fórmula al centavo.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(43);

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

-- ------------------------------------------------ 1. Estructura
select is((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.store_profit_settings'::regclass),
          true, 'store_profit_settings: RLS habilitado y forzado');
select is((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.order_shipping_costs'::regclass),
          true, 'order_shipping_costs: RLS habilitado y forzado');
select ok(not has_table_privilege('anon', 'public.order_shipping_costs', 'select'), 'anon no lee costos de envío');
select ok(not has_table_privilege('service_role', 'public.store_profit_settings', 'select'), 'service_role no lee la comisión');
select ok(not has_table_privilege('authenticated', 'public.order_shipping_costs', 'insert')
          and not has_table_privilege('authenticated', 'public.order_shipping_costs', 'update'),
          'nadie escribe directo: solo por RPC');

-- ------------------------------------------------ 2. Interruptor y permisos
select tests.login('owner');
select is(pg_temp.err(format('select public.profit_set_payment_fee(%L, 360, 400)', tests.fx('store_a'))),
          'not_found/feature', 'con el interruptor apagado no se configura la comisión');
select is(pg_temp.err(format('select public.profit_set_shipping_cost(%L, %L, 100)', tests.fx('store_a'), tests.fx('ox'))),
          'not_found/feature', 'ni se captura el envío');
select public.store_set_feature(tests.fx('store_a'), 'profit_report', true);
create temp table r0 as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on r0 to authenticated;

-- ------------------------------------------------ 3. Rangos
select is(pg_temp.err(format('select public.profit_set_payment_fee(%L, 3001, 0)', tests.fx('store_a'))),
          'validation_failed/payment_fee_bps', 'la comisión no pasa de 30 %');
select is(pg_temp.err(format('select public.profit_set_payment_fee(%L, -1, 0)', tests.fx('store_a'))),
          'validation_failed/payment_fee_bps', 'ni es negativa');
select is(pg_temp.err(format('select public.profit_set_payment_fee(%L, 0, -1)', tests.fx('store_a'))),
          'validation_failed/payment_fee_fixed', 'el monto fijo no es negativo');
select is(pg_temp.err(format('select public.profit_set_payment_fee(%L, 0, 1000001)', tests.fx('store_a'))),
          'validation_failed/payment_fee_fixed', 'ni pasa de $10,000');
select is(pg_temp.err(format('select public.profit_set_payment_fee(%L, null, 0)', tests.fx('store_a'))),
          'validation_failed/payment_fee_bps', 'sin valor no se guarda');
select is(pg_temp.err(format('select public.profit_set_shipping_cost(%L, %L, -1)', tests.fx('store_a'), tests.fx('ox'))),
          'validation_failed/cost', 'el costo de envío no es negativo');
select is(pg_temp.err(format('select public.profit_set_shipping_cost(%L, %L, 100000001)', tests.fx('store_a'), tests.fx('ox'))),
          'validation_failed/cost', 'ni absurdo');
select is(pg_temp.err(format('select public.profit_set_shipping_cost(%L, %L, 100)', tests.fx('store_a'), tests.fx('ob'))),
          'not_found/order', 'un pedido de otra tienda no existe para esta');

-- ------------------------------------------------ 4. Sin configuración
select is((select (v ->> 'payment_fees')::bigint from r0), 0::bigint, 'sin configuración: comisión 0');
select is((select (v ->> 'payment_fee_configured')::boolean from r0), false, 'y se dice que falta configurarla');
select is((select (v ->> 'orders_without_shipping_cost')::int from r0), 3, 'los tres pedidos con envío no tienen costo');
select is((select (v ->> 'net_profit')::bigint from r0), 0::bigint, 'sin costos de envío no hay neta que sumar');
select is((select (v ->> 'net_profit_complete')::boolean from r0), false, 'y la neta está incompleta');

-- ------------------------------------------------ 5. Captura y fórmula
select is(public.profit_set_payment_fee(tests.fx('store_a'), 360, 400),
          '{"payment_fee_bps": 360, "payment_fee_fixed": 400}'::jsonb, 'comisión de 3.6 % + $4.00 guardada');
select public.profit_set_payment_fee(tests.fx('store_a'), 360, 400);
select is((select count(*)::int from public.store_profit_settings), 1, 'una fila por tienda (se actualiza)');
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ox'), 1);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ox'), 9000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('oz'), 3000);
select is((select cost from public.order_shipping_costs where order_id = tests.fx('ox')), 9000::bigint,
          'el costo de envío se corrige, no se duplica');
select is(public.profit_order_shipping_cost(tests.fx('store_a'), tests.fx('oy')) -> 'shipping_cost', 'null'::jsonb,
          'sin capturar: null, no 0');

create temp table r1 as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on r1 to authenticated;
select is((select (v ->> 'profit')::bigint from r1), 11621::bigint,
          'utilidad de producto sin cambios: 4621 (X) + 6000 (Y) + 1000 (Z, con 5000 reembolsados)');
select is((select (v ->> 'payment_fees')::bigint from r1), 3058::bigint,
          'comisiones: 778 + 400 (X, 21600) + 540 + 400 (Y, 15000) + 540 + 400 (Z, 15000)');
select is((select (v ->> 'shipping_charged_net')::bigint from r1), 20000::bigint,
          'envío cobrado sin impuesto: 10000 (X, sin sus 1600) + 5000 + 5000');
select is((select (v ->> 'shipping_cost')::bigint from r1), 12000::bigint, 'costo real de envío: 9000 + 3000');
select is((select (v ->> 'orders_without_shipping_cost')::int from r1), 1, 'falta el envío de Y');
select is((select (v ->> 'net_profit')::bigint from r1), 6503::bigint,
          'neta: X 4621 − 1178 − 9000 + 10000 = 4443; Z 1000 − 940 − 3000 + 5000 = 2060; Y no entra');
select is((select (v ->> 'net_profit_complete')::boolean from r1), false, 'incompleta mientras falte Y');
select is((select (r ->> 'net_profit')::bigint from r1, jsonb_array_elements(v -> 'order_rows') r
            where r ->> 'order_id' = tests.fx('ox')::text), 4443::bigint, 'renglón de X: neta 4443');
select is((select r -> 'net_profit' from r1, jsonb_array_elements(v -> 'order_rows') r
            where r ->> 'order_id' = tests.fx('oy')::text), 'null'::jsonb, 'renglón de Y: sin neta, no se inventa');

-- Envío gratis para la tienda (costo 0) también es un dato capturado.
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('oy'), 0);
create temp table r2 as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on r2 to authenticated;
select is((select (v ->> 'net_profit')::bigint from r2), 16563::bigint, 'con Y: 6503 + (6000 − 940 − 0 + 5000)');
select is((select (v ->> 'net_profit_complete')::boolean from r2), true, 'completa: no falta nada');
select tests.logout();

-- ------------------------------------------------ 6. Quién escribe y quién ve
select tests.login('orders');
select is(pg_temp.err(format('select public.profit_set_shipping_cost(%L, %L, 100)', tests.fx('store_a'), tests.fx('ox'))),
          'forbidden', 'pedidos: sin permiso de ajustes no captura');
select is((select count(*)::int from public.order_shipping_costs), 0, 'ni ve los costos de envío');
select tests.logout();
select tests.login('catalog');
select is(pg_temp.err(format('select public.profit_set_payment_fee(%L, 0, 0)', tests.fx('store_a'))),
          'forbidden', 'catálogo ve costos pero no cambia ajustes de la tienda');
select is((select count(*)::int from public.store_profit_settings), 1, 'y sí ve la comisión configurada');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.profit_set_shipping_cost(%L, %L, 100)', tests.fx('store_a'), tests.fx('ox'))),
          'forbidden', 'aislamiento: la dueña de B no captura en A');
select is((select count(*)::int from public.order_shipping_costs) + (select count(*)::int from public.store_profit_settings),
          0, 'ni ve los costos ni la comisión de A');
select tests.logout();

-- ------------------------------------------------ 7. La tienda no cambia
select is((select count(*)::int from audit.audit_logs
            where action = 'order.shipping_cost_set' and store_id = tests.fx('store_a')), 4,
          'cada captura queda en la auditoría');
select isnt(pg_temp.err(format('update public.order_shipping_costs set store_id = %L where order_id = %L',
                               tests.fx('store_b'), tests.fx('ox'))), 'ok', 'el costo no se muda de tienda');

select * from finish();
rollback;
