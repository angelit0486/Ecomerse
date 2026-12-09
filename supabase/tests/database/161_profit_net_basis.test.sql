-- =============================================================================
-- Utilidad neta consistente (MM-007, adenda de MM-005). Con los números de
-- 159: `net_profit_basis` trae los totales del MISMO conjunto de pedidos que la
-- neta, y la neta ya no incluye pedidos con productos sin costo.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(20);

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

-- W: producto SIN costo capturado, con su envío capturado.
select tests.set_fx('vw', tests.net_variant(tests.fx('store_a'), 'sincosto', 1));
delete from public.variant_costs where variant_id = tests.fx('vw');
select tests.set_fx('ow', tests.net_sell(tests.fx('store_a'), '2026-03-10 18:03+00', tests.fx('vw'),
                                         false, 0, 5000, 0, 'stripe', 'net-pago-w-000000001'));

select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'profit_report', true);
select public.profit_set_payment_fee(tests.fx('store_a'), 360, 400);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ox'), 9000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('oz'), 3000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('ow'), 2000);
create temp table r1 as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on r1 to authenticated;

-- ------------------------------------------------ 1. Falta un envío (Y) y un costo de producto (W)
select is((select (v ->> 'profit')::bigint from r1), 11621::bigint,
          '`profit` sin cambios: W no suma venta sin costo');
select is((select (v ->> 'payment_fees')::bigint from r1), 3998::bigint,
          '`payment_fees` sigue siendo de todo el periodo: 3058 + 940 (W)');
select is((select (v ->> 'shipping_charged_net')::bigint from r1), 25000::bigint,
          '`shipping_charged_net` de todo el periodo: 20000 + 5000 (W)');
select is((select (v ->> 'orders_without_shipping_cost')::int from r1), 1, 'falta el envío de Y');
select is((select (v ->> 'orders_without_product_cost')::int from r1), 1, 'W tiene productos sin costo');
select is((select (v ->> 'net_profit')::bigint from r1), 6503::bigint,
          'la neta solo suma X y Z (W ya no resta su comisión y su envío sin su venta)');
select is((select (v -> 'net_profit_basis' ->> 'orders')::int from r1), 2, 'base: 2 pedidos (X y Z)');
select is((select (v -> 'net_profit_basis' ->> 'profit')::bigint from r1), 5621::bigint, 'base: utilidad 4621 + 1000');
select is((select (v -> 'net_profit_basis' ->> 'payment_fees')::bigint from r1), 2118::bigint, 'base: comisiones 1178 + 940');
select is((select (v -> 'net_profit_basis' ->> 'shipping_cost')::bigint from r1), 12000::bigint, 'base: envío real 9000 + 3000');
select is((select (v -> 'net_profit_basis' ->> 'shipping_charged_net')::bigint from r1), 15000::bigint,
          'base: envío cobrado 10000 + 5000');
select is((select (b ->> 'profit')::bigint - (b ->> 'payment_fees')::bigint - (b ->> 'shipping_cost')::bigint
                  + (b ->> 'shipping_charged_net')::bigint
             from (select v -> 'net_profit_basis' as b from r1) q),
          (select (v ->> 'net_profit')::bigint from r1),
          'IGUALDAD: utilidad − comisiones − envío + envío cobrado = neta (falta envío y costo)');
select is((select (v ->> 'net_profit')::bigint from r1),
          (select sum((r ->> 'net_profit')::bigint)::bigint from r1, jsonb_array_elements(v -> 'order_rows') r),
          'la neta es la suma de los renglones con neta');
select is((select r -> 'net_profit' from r1, jsonb_array_elements(v -> 'order_rows') r
            where r ->> 'order_id' = tests.fx('ow')::text), 'null'::jsonb, 'renglón de W: sin neta');
select is((select (v ->> 'net_profit_complete')::boolean from r1), false, 'incompleta');

-- ------------------------------------------------ 2. Ya con el envío de Y (solo falta W)
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('oy'), 0);
create temp table r2 as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on r2 to authenticated;
select is((select (v ->> 'net_profit')::bigint from r2), 16563::bigint, 'con Y: 6503 + 10060 (igual que en 159)');
select is((select (b ->> 'profit')::bigint - (b ->> 'payment_fees')::bigint - (b ->> 'shipping_cost')::bigint
                  + (b ->> 'shipping_charged_net')::bigint
             from (select v -> 'net_profit_basis' as b from r2) q),
          (select (v ->> 'net_profit')::bigint from r2),
          'IGUALDAD también cuando solo falta un costo de producto');
select is((select (v -> 'net_profit_basis' ->> 'orders')::int from r2), 3, 'base: X, Y y Z');
select is((select (v ->> 'net_profit_complete')::boolean from r2), false, 'sigue incompleta por W');
select tests.logout();

select is(public.app_schema_version(), '20261215000100', 'versión del esquema');

select * from finish();
rollback;
