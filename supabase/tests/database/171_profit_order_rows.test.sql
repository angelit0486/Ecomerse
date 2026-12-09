-- =============================================================================
-- Una sola copia del cálculo de utilidad (MM-013 B1, 20261217000200).
--
-- CANDADO DE IGUALDAD: los JSON de referencia de abajo se capturaron con las
-- definiciones ANTERIORES de public.profit_report (20261212000200) y
-- public.profit_by_channel (20261213000200), antes de reescribirlas sobre
-- app.profit_order_rows. Después de la reescritura deben salir idénticos, al
-- centavo y clave por clave. Si una aserción del candado cambia, el error es de
-- la reescritura, no de la prueba: no se actualizan estos números.
--
-- Escenario (el de 166 más tres pedidos): X storefront con comisión real e
-- impuesto incluido; Y admin sin costo de envío; Z canal desconocido
-- `mostrador` con reembolso de envío; W api con producto sin costo; P admin con
-- reembolso PARCIAL de producto (comisión real); T storefront con reembolso
-- TOTAL; N admin sin envío y con pago manual; un pedido cancelado; un pedido de
-- otra tienda. Con y sin el interruptor de comisión real.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(39);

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


-- MM-013: casos que faltaban para el candado de igualdad.
-- P: reembolso PARCIAL de producto (2 unidades, se devuelve 1), canal admin, envío capturado.
select tests.set_fx('op', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:05+00', tests.fx('v1'),
                                         false, 0, 5000, 0, 'stripe', 'net-pago-p-000000001'));
set local session_replication_role = replica;
update public.order_items set quantity = 2, line_total = 20000, refunded_quantity = 1
 where order_id = tests.fx('op');
update public.orders set source = 'admin', subtotal = 20000, total = 25000, paid_total = 25000
 where id = tests.fx('op');
update public.payments set amount = 25000 where order_id = tests.fx('op');
insert into public.refunds (store_id, order_id, payment_id, amount, items, idempotency_key, status)
select tests.fx('store_a'), tests.fx('op'), p.id, 10000,
       jsonb_build_array(jsonb_build_object('order_item_id', i.id, 'quantity', 1)),
       'net-reemb-p-0000001', 'succeeded'
  from public.payments p, public.order_items i
 where p.order_id = tests.fx('op') and i.order_id = tests.fx('op');
set local session_replication_role = origin;
-- T: reembolso TOTAL (producto y envío), canal storefront, envío capturado.
select tests.set_fx('ot', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:06+00', tests.fx('v1'),
                                         false, 0, 5000, 0, 'mercadopago', 'net-pago-t-000000001'));
set local session_replication_role = replica;
update public.order_items set refunded_quantity = 1 where order_id = tests.fx('ot');
insert into public.refunds (store_id, order_id, payment_id, amount, items, idempotency_key, status)
select tests.fx('store_a'), tests.fx('ot'), p.id, 10000,
       jsonb_build_array(jsonb_build_object('order_item_id', i.id, 'quantity', 1)),
       'net-reemb-t-0000001', 'succeeded'
  from public.payments p, public.order_items i
 where p.order_id = tests.fx('ot') and i.order_id = tests.fx('ot');
insert into public.refunds (store_id, order_id, payment_id, amount, idempotency_key, status)
select tests.fx('store_a'), tests.fx('ot'), p.id, 5000, 'net-reemb-t-0000002', 'succeeded'
  from public.payments p where p.order_id = tests.fx('ot');
update public.orders set source = 'storefront' where id = tests.fx('ot');
set local session_replication_role = origin;
-- N: pedido SIN envío (no requiere envío: costo de envío 0 sin capturar), canal admin, pago manual.
select tests.set_fx('on', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:07+00', tests.fx('v1'),
                                         false, 0, 0, 0, 'manual', 'net-pago-n-000000001'));
set local session_replication_role = replica;
update public.orders set requires_shipping = false, shipping_address = null, source = 'admin'
 where id = tests.fx('on');
update public.order_items set requires_shipping = false where order_id = tests.fx('on');
set local session_replication_role = origin;

select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'profit_report', true);
select public.store_set_feature(tests.fx('store_a'), 'profit_by_channel', true);
select public.profit_set_payment_fee(tests.fx('store_a'), 360, 400);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ox'), 9000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('oz'), 3000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ow'), 2000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('op'), 2500);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ot'), 1500);
select tests.logout();

-- Normaliza lo que cambia en cada corrida (ids y marcas de tiempo).
create function pg_temp.norm(p jsonb) returns jsonb language sql immutable as $$
  select p - 'order_rows' - 'products'
    || jsonb_build_object(
         'order_rows', coalesce((select jsonb_agg((r - 'order_id' - 'paid_at') order by r ->> 'number')
                                   from jsonb_array_elements(p -> 'order_rows') r), '[]'::jsonb),
         'products', coalesce((select jsonb_agg((r - 'product_id') order by r ->> 'title')
                                 from jsonb_array_elements(p -> 'products') r), '[]'::jsonb))
$$;

-- ------------------------------------------------ 1. Candado (comisión real apagada)
select tests.login('owner');
select is(pg_temp.norm(public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          '{"cancelled_orders": 1, "cost": 20000, "from": "2026-03-10", "net_profit": 17263, "net_profit_basis": {"orders": 5, "payment_fees": 4358, "profit": 12621, "shipping_charged_net": 25000, "shipping_cost": 16000}, "net_profit_complete": false, "order_rows": [{"cost": 4000, "net_profit": 4443, "number": "#1001", "other_refunds": 0, "payment_fee": 1178, "payment_fee_actual": null, "profit": 4621, "revenue": 8621, "shipping_cost": 9000}, {"cost": 4000, "net_profit": null, "number": "#1002", "other_refunds": 0, "payment_fee": 940, "payment_fee_actual": null, "profit": 6000, "revenue": 10000, "shipping_cost": null}, {"cost": 4000, "net_profit": 2060, "number": "#1003", "other_refunds": 5000, "payment_fee": 940, "payment_fee_actual": null, "profit": 1000, "revenue": 10000, "shipping_cost": 3000}, {"cost": 0, "net_profit": null, "number": "#1004", "other_refunds": 0, "payment_fee": 940, "payment_fee_actual": null, "profit": null, "revenue": 10000, "shipping_cost": 2000}, {"cost": 4000, "net_profit": 7200, "number": "#1006", "other_refunds": 0, "payment_fee": 1300, "payment_fee_actual": null, "profit": 6000, "revenue": 10000, "shipping_cost": 2500}, {"cost": 0, "net_profit": -2440, "number": "#1007", "other_refunds": 5000, "payment_fee": 940, "payment_fee_actual": null, "profit": -5000, "revenue": 0, "shipping_cost": 1500}, {"cost": 4000, "net_profit": 6000, "number": "#1008", "other_refunds": 0, "payment_fee": 0, "payment_fee_actual": null, "profit": 6000, "revenue": 10000, "shipping_cost": 0}], "orders": 7, "orders_without_product_cost": 1, "orders_without_shipping_cost": 1, "other_refunds": 10000, "payment_fee_bps": 360, "payment_fee_configured": true, "payment_fee_fixed": 400, "payment_fees": 6238, "payment_fees_actual": 0, "payments_with_actual_fee": 0, "payments_with_estimated_fee": 0, "products": [{"cost": null, "profit": null, "revenue": 10000, "title": "Sincosto", "units": 1}, {"cost": 20000, "profit": 28621, "revenue": 48621, "title": "Termo", "units": 5}], "profit": 18621, "revenue": 58621, "revenue_without_cost": 10000, "shipping_charged": 36600, "shipping_charged_net": 35000, "shipping_cost": 18000, "tax": 2979, "timezone": "America/Mexico_City", "to": "2026-03-10", "units_current_cost": 0, "units_without_cost": 1}'::jsonb,
          'CANDADO profit_report (sin comisión real): idéntico a la definición anterior');
select is(public.profit_by_channel(tests.fx('store_a'), '2026-03-10', '2026-03-10'),
          '{"channels": [{"channel": "admin", "net_orders": 2, "net_profit": 13200, "orders": 3, "orders_excluded": 1, "payment_fees": 1300, "profit": 12000, "revenue": 30000, "shipping_charged_net": 5000, "shipping_cost": 2500, "units_without_cost": 0}, {"channel": "mostrador", "net_orders": 1, "net_profit": 2060, "orders": 1, "orders_excluded": 0, "payment_fees": 940, "profit": 1000, "revenue": 10000, "shipping_charged_net": 5000, "shipping_cost": 3000, "units_without_cost": 0}, {"channel": "storefront", "net_orders": 2, "net_profit": 2003, "orders": 2, "orders_excluded": 0, "payment_fees": 2118, "profit": -379, "revenue": 8621, "shipping_charged_net": 15000, "shipping_cost": 10500, "units_without_cost": 0}, {"channel": "api", "net_orders": 0, "net_profit": 0, "orders": 1, "orders_excluded": 1, "payment_fees": 0, "profit": 0, "revenue": 10000, "shipping_charged_net": 0, "shipping_cost": 0, "units_without_cost": 1}], "from": "2026-03-10", "timezone": "America/Mexico_City", "to": "2026-03-10", "total": {"channel": "total", "net_orders": 5, "net_profit": 17263, "orders": 7, "orders_excluded": 2, "payment_fees": 4358, "profit": 12621, "revenue": 58621, "shipping_charged_net": 25000, "shipping_cost": 16000, "units_without_cost": 1}}'::jsonb,
          'CANDADO profit_by_channel (sin comisión real): idéntico a la definición anterior');

-- ------------------------------------------------ 2. Candado (comisión real encendida)
select public.store_set_feature(tests.fx('store_a'), 'real_payment_fees', true);
select tests.logout();
select ok(system.record_payment_fee(tests.fx('store_a'),
            (select p.id from public.payments p where p.idempotency_key = 'net-pago-x-000000001'),
            500, 'MXN', 'stripe'), 'comisión real de X');
select ok(system.record_payment_fee(tests.fx('store_a'),
            (select p.id from public.payments p where p.idempotency_key = 'net-pago-p-000000001'),
            1200, 'MXN', 'stripe'), 'comisión real de P');
select tests.login('owner');
select is(pg_temp.norm(public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          '{"cancelled_orders": 1, "cost": 20000, "from": "2026-03-10", "net_profit": 18041, "net_profit_basis": {"orders": 5, "payment_fees": 3580, "profit": 12621, "shipping_charged_net": 25000, "shipping_cost": 16000}, "net_profit_complete": false, "order_rows": [{"cost": 4000, "net_profit": 5121, "number": "#1001", "other_refunds": 0, "payment_fee": 500, "payment_fee_actual": 500, "profit": 4621, "revenue": 8621, "shipping_cost": 9000}, {"cost": 4000, "net_profit": null, "number": "#1002", "other_refunds": 0, "payment_fee": 940, "payment_fee_actual": null, "profit": 6000, "revenue": 10000, "shipping_cost": null}, {"cost": 4000, "net_profit": 2060, "number": "#1003", "other_refunds": 5000, "payment_fee": 940, "payment_fee_actual": null, "profit": 1000, "revenue": 10000, "shipping_cost": 3000}, {"cost": 0, "net_profit": null, "number": "#1004", "other_refunds": 0, "payment_fee": 940, "payment_fee_actual": null, "profit": null, "revenue": 10000, "shipping_cost": 2000}, {"cost": 4000, "net_profit": 7300, "number": "#1006", "other_refunds": 0, "payment_fee": 1200, "payment_fee_actual": 1200, "profit": 6000, "revenue": 10000, "shipping_cost": 2500}, {"cost": 0, "net_profit": -2440, "number": "#1007", "other_refunds": 5000, "payment_fee": 940, "payment_fee_actual": null, "profit": -5000, "revenue": 0, "shipping_cost": 1500}, {"cost": 4000, "net_profit": 6000, "number": "#1008", "other_refunds": 0, "payment_fee": 0, "payment_fee_actual": null, "profit": 6000, "revenue": 10000, "shipping_cost": 0}], "orders": 7, "orders_without_product_cost": 1, "orders_without_shipping_cost": 1, "other_refunds": 10000, "payment_fee_bps": 360, "payment_fee_configured": true, "payment_fee_fixed": 400, "payment_fees": 5460, "payment_fees_actual": 1700, "payments_with_actual_fee": 2, "payments_with_estimated_fee": 4, "products": [{"cost": null, "profit": null, "revenue": 10000, "title": "Sincosto", "units": 1}, {"cost": 20000, "profit": 28621, "revenue": 48621, "title": "Termo", "units": 5}], "profit": 18621, "revenue": 58621, "revenue_without_cost": 10000, "shipping_charged": 36600, "shipping_charged_net": 35000, "shipping_cost": 18000, "tax": 2979, "timezone": "America/Mexico_City", "to": "2026-03-10", "units_current_cost": 0, "units_without_cost": 1}'::jsonb,
          'CANDADO profit_report (con comisión real): idéntico a la definición anterior');
select is(public.profit_by_channel(tests.fx('store_a'), '2026-03-10', '2026-03-10'),
          '{"channels": [{"channel": "admin", "net_orders": 2, "net_profit": 13300, "orders": 3, "orders_excluded": 1, "payment_fees": 1200, "profit": 12000, "revenue": 30000, "shipping_charged_net": 5000, "shipping_cost": 2500, "units_without_cost": 0}, {"channel": "storefront", "net_orders": 2, "net_profit": 2681, "orders": 2, "orders_excluded": 0, "payment_fees": 1440, "profit": -379, "revenue": 8621, "shipping_charged_net": 15000, "shipping_cost": 10500, "units_without_cost": 0}, {"channel": "mostrador", "net_orders": 1, "net_profit": 2060, "orders": 1, "orders_excluded": 0, "payment_fees": 940, "profit": 1000, "revenue": 10000, "shipping_charged_net": 5000, "shipping_cost": 3000, "units_without_cost": 0}, {"channel": "api", "net_orders": 0, "net_profit": 0, "orders": 1, "orders_excluded": 1, "payment_fees": 0, "profit": 0, "revenue": 10000, "shipping_charged_net": 0, "shipping_cost": 0, "units_without_cost": 1}], "from": "2026-03-10", "timezone": "America/Mexico_City", "to": "2026-03-10", "total": {"channel": "total", "net_orders": 5, "net_profit": 18041, "orders": 7, "orders_excluded": 2, "payment_fees": 3580, "profit": 12621, "revenue": 58621, "shipping_charged_net": 25000, "shipping_cost": 16000, "units_without_cost": 1}}'::jsonb,
          'CANDADO profit_by_channel (con comisión real): idéntico a la definición anterior');

-- Mismos errores, en el mismo orden de comprobación.
select is(pg_temp.err(format('select public.profit_report(%L, %L, %L)', tests.fx('store_a'), '2025-01-01', '2026-03-10')),
          'validation_failed/range', 'profit_report: mismo error de rango');
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), 'infinity', '2026-03-10')),
          'validation_failed/range', 'profit_by_channel: mismo error de rango');
select tests.logout();
select tests.login('orders');
select is(pg_temp.err(format('select public.profit_report(%L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          'forbidden', 'profit_report: sin products.cost.read, denegado');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.profit_by_channel(%L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10')),
          'forbidden', 'profit_by_channel: aislamiento entre tiendas');
select is(pg_temp.err(format('select public.profit_report(%L, %L, %L)', tests.fx('store_b'), '2026-03-10', '2026-03-10')),
          'not_found/feature', 'profit_report: sin interruptor, not_found/feature');
select tests.logout();

-- ------------------------------------------------ 3. app.profit_order_rows
select ok(not has_function_privilege('anon', 'app.profit_order_rows(uuid, timestamptz, timestamptz, boolean)', 'execute')
          and not has_function_privilege('authenticated', 'app.profit_order_rows(uuid, timestamptz, timestamptz, boolean)', 'execute')
          and not has_function_privilege('service_role', 'app.profit_order_rows(uuid, timestamptz, timestamptz, boolean)', 'execute')
          and not has_function_privilege('system_worker', 'app.profit_order_rows(uuid, timestamptz, timestamptz, boolean)', 'execute')
          and not has_function_privilege('storefront_gateway', 'app.profit_order_rows(uuid, timestamptz, timestamptz, boolean)', 'execute'),
          'app.profit_order_rows sin grants a roles de la API');
select is((select prosecdef and proconfig @> array['search_path=""']
             from pg_proc where oid = 'app.profit_order_rows(uuid, timestamptz, timestamptz, boolean)'::regprocedure),
          true, 'security definer con search_path vacío');
create temp table rows_a as
  select * from app.profit_order_rows(tests.fx('store_a'), '2026-03-10 06:00+00', '2026-03-11 06:00+00', true);
select is((select count(*)::integer from rows_a), 7, 'una fila por pedido pagado no cancelado');
select is((select count(*)::integer from rows_a where order_id = tests.fx('oc')), 0, 'el cancelado no sale');
select is((select array_agg(distinct source order by source) from rows_a),
          array['admin', 'api', 'mostrador', 'storefront'], 'trae el canal de cada pedido');
select is((select sum(payment_fee)::bigint from rows_a), 5460::bigint,
          'la suma de las comisiones por pedido es la del reporte con comisión real (5460)');
select is((select count(*)::integer from app.profit_order_rows(tests.fx('store_b'), '2026-03-10 06:00+00', '2026-03-11 06:00+00', true)),
          1, 'aislamiento: la otra tienda solo ve su pedido');
select is((select count(*)::integer from rows_a r join public.orders o on o.id = r.order_id where o.store_id <> tests.fx('store_a')),
          0, 'ningún pedido de otra tienda');

-- ------------------------------------------------ 4. profit_export_rows (MM-013 B2)
select ok(has_function_privilege('authenticated', 'public.profit_export_rows(uuid, date, date, text)', 'execute')
          and not has_function_privilege('anon', 'public.profit_export_rows(uuid, date, date, text)', 'execute'),
          'solo authenticated descarga');
select tests.login('owner');
create temp table ex as
  select public.profit_export_rows(tests.fx('store_a'), '2026-03-10', '2026-03-10', 'pedidos') as v;
create temp table rep as
  select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on ex, rep to authenticated;
create function pg_temp.exsum(p_key text) returns bigint language sql as $$
  select coalesce(sum((r ->> p_key)::bigint), 0)::bigint from ex, jsonb_array_elements(v -> 'rows') r
$$;
create function pg_temp.rep(p_key text) returns bigint language sql as $$ select (v ->> p_key)::bigint from rep $$;
select is((select jsonb_array_length(v -> 'rows') from ex), 7, 'pedidos: una fila por pedido pagado no cancelado');
select is(pg_temp.exsum('revenue'), pg_temp.rep('revenue'), 'suma de ingresos = revenue del reporte');
select is(pg_temp.exsum('cost'), pg_temp.rep('cost'), 'suma de costo = cost del reporte');
select is(pg_temp.exsum('other_refunds'), pg_temp.rep('other_refunds'), 'suma de reembolsos = other_refunds');
select is(pg_temp.exsum('payment_fee'), pg_temp.rep('payment_fees'), 'suma de comisiones = payment_fees (con comisión real)');
select is(pg_temp.exsum('shipping_cost'), pg_temp.rep('shipping_cost'), 'suma de costo de envío = shipping_cost');
select is(pg_temp.exsum('net_profit'), pg_temp.rep('net_profit'), 'suma de utilidad neta = net_profit (solo completos)');
select is((select count(*)::integer from ex, jsonb_array_elements(v -> 'rows') r where (r ->> 'complete')::boolean),
          (select (v #>> '{net_profit_basis,orders}')::integer from rep), 'pedidos completos = base de la neta');
select is((select count(*)::integer from ex, jsonb_array_elements(v -> 'rows') r where (r ->> 'payment_fee_is_actual')::boolean),
          2, 'comisión real: X y P');
select is((select jsonb_agg(distinct k order by k) from ex, jsonb_array_elements(v -> 'rows') r, jsonb_object_keys(r) k),
          '["channel", "complete", "cost", "net_profit", "number", "other_refunds", "paid_at", "payment_fee", "payment_fee_is_actual", "profit", "revenue", "shipping_charged_net", "shipping_cost"]'::jsonb,
          'sin datos personales del cliente: solo estas columnas');
select is((select r ->> 'paid_at' from ex, jsonb_array_elements(v -> 'rows') r where r ->> 'number' = '#1001'),
          '2026-03-10 12:00', 'fecha en la zona horaria de la tienda');
select is((select jsonb_agg(r ->> 'channel') from jsonb_array_elements(
             public.profit_export_rows(tests.fx('store_a'), '2026-03-10', '2026-03-10', 'canales') -> 'rows') r),
          (select jsonb_agg(c ->> 'channel') || '["total"]'::jsonb from jsonb_array_elements(
             public.profit_by_channel(tests.fx('store_a'), '2026-03-10', '2026-03-10') -> 'channels') c),
          'canales: los mismos renglones que la pantalla y el total');
select is(pg_temp.err(format('select public.profit_export_rows(%L, %L, %L, %L)', tests.fx('store_a'), '2025-01-01', '2026-03-10', 'pedidos')),
          'validation_failed/range', 'más de 366 días: validation_failed/range');
select is(pg_temp.err(format('select public.profit_export_rows(%L, %L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10', 'clientes')),
          'validation_failed/view', 'vista desconocida: validation_failed/view');
select public.store_set_feature(tests.fx('store_a'), 'profit_by_channel', false);
select is(pg_temp.err(format('select public.profit_export_rows(%L, %L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10', 'canales')),
          'not_found/feature', 'canales sin profit_by_channel: not_found/feature');
select tests.logout();
select ok((select count(*) from audit.audit_logs a where a.action = 'export.requested' and a.store_id = tests.fx('store_a')
             and a.metadata ->> 'entity' = 'profit') >= 2, 'cada descarga queda en la auditoría');
select tests.login('orders');
select is(pg_temp.err(format('select public.profit_export_rows(%L, %L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10', 'pedidos')),
          'forbidden', 'sin products.cost.read: denegado');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.profit_export_rows(%L, %L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10', 'pedidos')),
          'forbidden', 'aislamiento: la dueña de B no descarga lo de A');
select tests.logout();

-- Tope de 20,000 filas: se clonan pedidos pagados del mismo día (solo en esta transacción).
set local session_replication_role = replica;
insert into public.orders
select (jsonb_populate_record(null::public.orders, to_jsonb(o) || jsonb_build_object(
          'id', gen_random_uuid(), 'display_number', '#C' || g, 'number', 100000 + g,
          'checkout_idempotency_key', 'clone-idem-key-' || g, 'cart_id', null))).*
  from public.orders o, generate_series(1, 20000) g
 where o.id = tests.fx('ox');
set local session_replication_role = origin;
select tests.login('owner');
select is(pg_temp.err(format('select public.profit_export_rows(%L, %L, %L, %L)', tests.fx('store_a'), '2026-03-10', '2026-03-10', 'pedidos')),
          'validation_failed/too_many_rows', 'más de 20,000 filas: validation_failed/too_many_rows');
select tests.logout();

select * from finish();
rollback;
