-- =============================================================================
-- Comisión real del procesador de pago (MM-008, 20261212000200).
-- Tabla `payment_processor_fees` (RLS forzado, aislamiento, sin escritura
-- directa), `system.record_payment_fee` (solo worker; rechaza sin escribir lo
-- que no cuadra; idempotente) y `profit_report`: real donde existe, estimada
-- donde no, idéntico con el interruptor apagado y la igualdad de la base de la
-- utilidad neta.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(44);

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
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
select tests.add_store_member('a', 'orders', 'order_manager');
update public.stores set timezone = 'America/Mexico_City' where id in (tests.fx('store_a'), tests.fx('store_b'));

create function tests.rf_variant(p_store uuid, p_slug text, p_cost bigint) returns uuid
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

-- Pedido pagado sin impuesto: una unidad de 10000 + envío 5000 = 15000, con un
-- pago del proveedor y estado dados.
create function tests.rf_sell(p_store uuid, p_at timestamptz, p_variant uuid, p_provider text, p_key text)
returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_product uuid; v_title text; v_acc uuid;
begin
  select p.id, p.title into v_product, v_title from public.product_variants x
    join public.products p on p.id = x.product_id where x.id = p_variant;
  insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                  requires_shipping, unit_price, quantity, discount_allocation, tax_amount, line_total)
  values (p_store, v, p_variant, v_product, v_title, 'physical', true, 10000, 1, 0, 0, 10000);
  set local session_replication_role = replica;
  update public.orders set requires_shipping = true, shipping_address = '{"line1": "Calle 1"}'::jsonb,
                           prices_include_tax = false, subtotal = 10000, shipping_total = 5000,
                           tax_total = 0, total = 15000, paid_total = 15000,
                           paid_at = p_at, status = 'open', payment_status = 'paid'
   where id = v;
  select a.id into v_acc from public.payment_accounts a where a.store_id = p_store and a.provider = 'fake';
  if v_acc is null then
    insert into public.payment_accounts (store_id, provider, status, display_name)
    values (p_store, 'fake', 'active', 'Simulada') returning id into v_acc;
  end if;
  insert into public.payments (store_id, order_id, payment_account_id, provider, amount, currency, idempotency_key, status)
  values (p_store, v, v_acc, p_provider, 15000, 'MXN', p_key, 'succeeded');
  set local session_replication_role = origin;
  return v;
end $$;
create function tests.rf_pay(p_key text) returns uuid
language sql security definer set search_path = '' as $$
  select id from public.payments where idempotency_key = p_key
$$;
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

select tests.set_fx('v1', tests.rf_variant(tests.fx('store_a'), 'termo', 4000));
select tests.set_fx('vb', tests.rf_variant(tests.fx('store_b'), 'ajeno', 1000));
-- O1 Stripe (tendrá comisión real), O2 Mercado Pago (estimada), O3 manual (sin
-- comisión), O4 Stripe con reembolso de 5000 (tendrá comisión real).
select tests.set_fx('o1', tests.rf_sell(tests.fx('store_a'), '2026-03-10 18:00+00', tests.fx('v1'), 'stripe', 'rf-pago-1-00000001'));
select tests.set_fx('o2', tests.rf_sell(tests.fx('store_a'), '2026-03-10 18:01+00', tests.fx('v1'), 'mercadopago', 'rf-pago-2-00000001'));
select tests.set_fx('o3', tests.rf_sell(tests.fx('store_a'), '2026-03-10 18:02+00', tests.fx('v1'), 'manual', 'rf-pago-3-00000001'));
select tests.set_fx('o4', tests.rf_sell(tests.fx('store_a'), '2026-03-10 18:03+00', tests.fx('v1'), 'stripe', 'rf-pago-4-00000001'));
select tests.set_fx('ob', tests.rf_sell(tests.fx('store_b'), '2026-03-10 18:00+00', tests.fx('vb'), 'stripe', 'rf-pago-b-00000001'));
select tests.set_fx('p1', tests.rf_pay('rf-pago-1-00000001'));
select tests.set_fx('p2', tests.rf_pay('rf-pago-2-00000001'));
select tests.set_fx('p4', tests.rf_pay('rf-pago-4-00000001'));
select tests.set_fx('pb', tests.rf_pay('rf-pago-b-00000001'));
set local session_replication_role = replica;
insert into public.refunds (store_id, order_id, payment_id, amount, idempotency_key, status)
values (tests.fx('store_a'), tests.fx('o4'), tests.fx('p4'), 5000, 'rf-reemb-4-0000001', 'succeeded');
-- Un intento fallido en O2 (Mercado Pago): no se le registra comisión.
insert into public.payments (store_id, order_id, payment_account_id, provider, amount, currency, idempotency_key, status)
select store_id, order_id, payment_account_id, 'mercadopago', 15000, 'MXN', 'rf-pago-2-fallido-01', 'failed'
  from public.payments where id = tests.fx('p2');
set local session_replication_role = origin;
select tests.set_fx('p2f', tests.rf_pay('rf-pago-2-fallido-01'));

select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'profit_report', true);
select public.profit_set_payment_fee(tests.fx('store_a'), 360, 400);   -- 3.6 % + $4.00
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('o1'), 3000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('o2'), 3000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('o3'), 3000);
select public.profit_set_shipping_cost(tests.fx('store_a'), tests.fx('o4'), 3000);
create temp table r_off as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on r_off to authenticated;
select tests.logout();

-- ------------------------------------------------ 1. Estructura
select is((select relrowsecurity and relforcerowsecurity from pg_class
            where oid = 'public.payment_processor_fees'::regclass), true, 'RLS habilitado y forzado');
select ok(not has_table_privilege('anon', 'public.payment_processor_fees', 'select')
          and not has_table_privilege('service_role', 'public.payment_processor_fees', 'select'),
          'ni anon ni service_role leen las comisiones');
select ok(not has_table_privilege('authenticated', 'public.payment_processor_fees', 'insert')
          and not has_table_privilege('authenticated', 'public.payment_processor_fees', 'update')
          and not has_table_privilege('authenticated', 'public.payment_processor_fees', 'delete'),
          'nadie escribe directo');
select ok(has_function_privilege('system_worker', 'system.record_payment_fee(uuid, uuid, bigint, text, text)', 'execute')
          and not has_function_privilege('authenticated', 'system.record_payment_fee(uuid, uuid, bigint, text, text)', 'execute')
          and not has_function_privilege('anon', 'system.record_payment_fee(uuid, uuid, bigint, text, text)', 'execute'),
          'registrar la comisión es solo del worker');
select is((select default_enabled::text || '/' || store_toggle::text from public.feature_flags
            where key = 'real_payment_fees'), 'false/true', 'interruptor apagado por defecto y por tienda');

-- ------------------------------------------------ 2. Interruptor apagado
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 600, 'MXN', 'stripe'), false,
          'apagado: no registra');
select is((select count(*)::int from public.payment_processor_fees), 0, 'y no escribe nada');
select is((select (v ->> 'payment_fees')::bigint from r_off), 2820::bigint,
          'apagado: comisión estimada de los tres pagos no manuales (3 × (540 + 400))');
select is((select (v ->> 'payment_fees_actual')::bigint || '/' || (v ->> 'payments_with_actual_fee')
                  || '/' || (v ->> 'payments_with_estimated_fee') from r_off), '0/0/0',
          'apagado: las claves nuevas valen 0');
select is((select count(*)::int from r_off, jsonb_array_elements(v -> 'order_rows') r
            where r -> 'payment_fee_actual' <> 'null'::jsonb), 0, 'apagado: sin comisión real por pedido');

-- ------------------------------------------------ 3. Rechazos (encendido)
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'real_payment_fees', true);
select tests.logout();
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('pb'), 600, 'MXN', 'stripe'), false,
          'pago de otra tienda: no');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p2'), 600, 'MXN', 'stripe'), false,
          'proveedor distinto: no');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p2f'), 600, 'MXN', 'mercadopago'), false,
          'pago no aprobado: no');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 600, 'USD', 'stripe'), false,
          'otra moneda: no');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 15001, 'MXN', 'stripe'), false,
          'comisión mayor que el monto: no');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), -1, 'MXN', 'stripe'), false,
          'comisión negativa: no');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 600, 'MXN', 'paypal'), false,
          'proveedor desconocido: no');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), null, 'MXN', 'stripe'), false,
          'sin comisión: no se inventa');
select is((select count(*)::int from public.payment_processor_fees), 0, 'ningún rechazo escribe');

-- ------------------------------------------------ 4. Registro e idempotencia
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 600, 'mxn', 'stripe'), true,
          'Stripe: 600 de comisión real');
create temp table ctid1 as select ctid::text as c from public.payment_processor_fees where payment_id = tests.fx('p1');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 600, 'MXN', 'stripe'), true,
          'el mismo valor otra vez: aceptado');
select is((select ctid::text from public.payment_processor_fees where payment_id = tests.fx('p1')), (select c from ctid1),
          'idempotente: sin cambio, la fila no se reescribe');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 650, 'MXN', 'stripe'), true,
          'si el proveedor corrige el valor, se actualiza');
select is((select fee from public.payment_processor_fees where payment_id = tests.fx('p1')), 650::bigint, 'queda 650');
select system.record_payment_fee(tests.fx('store_a'), tests.fx('p1'), 600, 'MXN', 'stripe');
select is(system.record_payment_fee(tests.fx('store_a'), tests.fx('p4'), 700, 'MXN', 'stripe'), true,
          'O4: 700 de comisión real');
select is((select count(*)::int from public.payment_processor_fees), 2, 'dos comisiones reales');
select isnt(pg_temp.err(format('update public.payment_processor_fees set store_id = %L where payment_id = %L',
                               tests.fx('store_b'), tests.fx('p1'))), 'ok', 'no se muda de tienda');
select isnt(pg_temp.err(format('update public.payment_processor_fees set payment_id = %L where payment_id = %L',
                               tests.fx('p2'), tests.fx('p1'))), 'ok', 'ni de pago');

-- ------------------------------------------------ 5. La fórmula (encendido)
select tests.login('owner');
create temp table r_on as select public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10') as v;
grant select on r_on to authenticated;
select is((select (v ->> 'payment_fees')::bigint from r_on), 2240::bigint,
          'comisiones usadas: 600 real + 940 estimada + 700 real (manual sin comisión)');
select is((select (v ->> 'payment_fees_actual')::bigint from r_on), 1300::bigint, 'de las cuales reales: 1300');
select is((select (v ->> 'payments_with_actual_fee') || ' de ' ||
                  ((v ->> 'payments_with_actual_fee')::int + (v ->> 'payments_with_estimated_fee')::int) from r_on),
          '2 de 3', '2 de 3 pagos con comisión real; el manual no cuenta');
select is((select (r ->> 'payment_fee_actual')::bigint || '/' || (r ->> 'payment_fee') from r_on,
                  jsonb_array_elements(v -> 'order_rows') r where (r ->> 'order_id')::uuid = tests.fx('o1')),
          '600/600', 'O1: comisión real por pedido');
select is((select coalesce(r ->> 'payment_fee_actual', 'null') || '/' || (r ->> 'payment_fee') from r_on,
                  jsonb_array_elements(v -> 'order_rows') r where (r ->> 'order_id')::uuid = tests.fx('o2')),
          'null/940', 'O2: sin real, la estimada (540 + 400)');
select is((select (r ->> 'payment_fee') from r_on, jsonb_array_elements(v -> 'order_rows') r
            where (r ->> 'order_id')::uuid = tests.fx('o3')), '0', 'O3 manual: sin comisión');
select is((select (r ->> 'payment_fee') || '/' || (r ->> 'other_refunds') from r_on, jsonb_array_elements(v -> 'order_rows') r
            where (r ->> 'order_id')::uuid = tests.fx('o4')), '700/5000', 'O4: el reembolso no devuelve la comisión');
select is((select (v -> 'net_profit_basis' ->> 'profit')::bigint - (v -> 'net_profit_basis' ->> 'payment_fees')::bigint
                  - (v -> 'net_profit_basis' ->> 'shipping_cost')::bigint
                  + (v -> 'net_profit_basis' ->> 'shipping_charged_net')::bigint from r_on),
          (select (v ->> 'net_profit')::bigint from r_on), 'la cuenta de la base cuadra con la utilidad neta');
-- profit 4 × 6000 − 5000 = 19000; envío cobrado 20000; costo de envío 12000.
select is((select (v ->> 'net_profit')::bigint from r_on), (19000 - 2240 - 12000 + 20000)::bigint,
          'utilidad neta con números fijos: 19000 − 2240 − 12000 + 20000');
select is((select v - 'payment_fees' - 'payment_fees_actual' - 'payments_with_actual_fee'
                    - 'payments_with_estimated_fee' - 'net_profit' - 'net_profit_basis' - 'order_rows' from r_on),
          (select v - 'payment_fees' - 'payment_fees_actual' - 'payments_with_actual_fee'
                    - 'payments_with_estimated_fee' - 'net_profit' - 'net_profit_basis' - 'order_rows' from r_off),
          'fuera de la comisión, nada más cambia');

-- ------------------------------------------------ 6. Apagar de nuevo: idéntico
select public.store_set_feature(tests.fx('store_a'), 'real_payment_fees', false);
select is(public.profit_report(tests.fx('store_a'), '2026-03-10', '2026-03-10'), (select v from r_off),
          'apagado con comisiones guardadas: el reporte es idéntico al de antes de encenderlo');
select tests.logout();

-- ------------------------------------------------ 7. Quién ve
select tests.login('orders');
select is((select count(*)::int from public.payment_processor_fees), 0, 'pedidos (sin ver costos): no ve comisiones');
select tests.logout();
select tests.login('owner_b');
select is((select count(*)::int from public.payment_processor_fees), 0, 'aislamiento: B no ve las de A');
select tests.logout();
select tests.login('owner');
select is((select count(*)::int from public.payment_processor_fees), 2, 'la dueña de A ve las suyas');
select tests.logout();
select is(system.record_payment_fee(tests.fx('store_b'), tests.fx('pb'), 600, 'MXN', 'stripe'), false,
          'B con su interruptor apagado: no registra');

select is(public.app_schema_version(), '20261221000200', 'versión de la base');

select * from finish();
rollback;
