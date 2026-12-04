-- =============================================================================
-- Recordatorios al comprador (20261204000100, ADR-075): pago manual pendiente
-- (6 h antes de que venza el apartado) y opinión (5 días después de la entrega).
-- Se agendan al crearse el pago o al entregarse el pedido; el worker vuelve a
-- comprobar al enviar. Cada tienda apaga los suyos y ninguna toca los de otra.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

select tests.create_user('owner_a', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner_a');
select tests.create_tenant('b', 'owner_b');
update public.stores set status = 'active', launched_at = now() where id in (tests.fx('store_a'), tests.fx('store_b'));

create function tests.gw(p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'storefront_gateway', true);
  execute format('select to_jsonb(t.x) from (%s) t(x)', p_sql) into v;
  perform set_config('role', 'none', true);
  return v;
end $$;
create function tests.wk(p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'system_worker', true);
  execute format('select to_jsonb(t.x) from (%s) t(x)', p_sql) into v;
  perform set_config('role', 'none', true);
  return v;
end $$;
create function tests.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;
create function tests.tok(p text) returns text language sql as $$ select rpad(p, 43, 'x') $$;
create function tests.addr() returns jsonb language sql as $$ select jsonb_build_object(
  'recipient_name', 'Ana Ruiz', 'line1', 'Calle 1 #2', 'line2', 'Centro', 'city', 'Puebla', 'region', 'Puebla',
  'postal_code', '72000', 'country', 'MX', 'phone', '2221234567') $$;
-- Pedido con pago manual (transferencia) en la tienda A.
create function tests.order(p_tok text, p_idem text) returns uuid language plpgsql as $$
declare v_total bigint;
begin
  perform tests.gw(format('select storefront.cart_add_item(%L, %L, %L, 1)', tests.fx('store_a'), tests.tok(p_tok),
                          (select id from public.product_variants where sku = 'REC-A')));
  perform tests.gw(format('select storefront.cart_set_details(%L, %L, %L)', tests.fx('store_a'), tests.tok(p_tok),
                          jsonb_build_object('shipping_address', tests.addr())));
  v_total := (tests.gw(format('select storefront.cart_set_details(%L, %L, %L)', tests.fx('store_a'), tests.tok(p_tok),
                              jsonb_build_object('shipping_rate_id', tests.fx('flat_a')))) ->> 'total')::bigint;
  return (tests.gw(format('select storefront.place_order(%L, %L, %L, %s, %L, %L)', tests.fx('store_a'),
    tests.tok(p_tok), jsonb_build_object('email', 'ana@example.io', 'customer_name', 'Ana Ruiz', 'phone', '2221234567',
                                         'shipping_address', tests.addr(), 'payment_account_id', tests.fx('acct')),
    v_total, p_idem, sha256(convert_to(p_idem, 'UTF8')))) ->> 'order_id')::uuid;
end $$;
create function tests.payment(p_order uuid) returns uuid language sql as $$
  select id from public.payments where order_id = p_order
$$;
create function tests.due(p_store text, p_order uuid, p_kind text, p_payment uuid default null) returns jsonb
language sql as $$
  select tests.wk(format('select system.customer_reminder_due(%L, %L, %L, %L)', tests.fx('store_' || p_store),
                         p_order, p_kind, p_payment))
$$;
create function tests.jobs(p_type text, p_key text) returns setof system.jobs language sql as $$
  select * from system.jobs where type = p_type and dedupe_key = p_key
$$;
-- Surtir y entregar todo el pedido (como lo hace el comerciante).
create function tests.deliver(p_order uuid, p_key text) returns void language plpgsql as $$
begin
  perform tests.login('owner_a');
  perform public.orders_mark_paid_manual(tests.fx('store_a'), p_order, 'Transferencia recibida');
  perform public.orders_fulfill(tests.fx('store_a'), p_order, jsonb_build_array(jsonb_build_object(
    'order_item_id', (select id from public.order_items where order_id = p_order), 'quantity', 1)),
    'DHL', 'DHL' || p_key, null, 'envio-recordatorio-' || p_key);
  perform public.orders_mark_delivered(tests.fx('store_a'),
                                       (select id from public.shipments where order_id = p_order));
  perform tests.logout();
end $$;
grant execute on all functions in schema tests to storefront_gateway, system_worker;

-- Tienda A: catálogo, tarifa fija y pago por transferencia (aparta 24 h).
select tests.login('owner_a');
select tests.set_fx('pa', (public.catalog_upsert_product(tests.fx('store_a'),
  '{"title":"Gorra","variants":[{"price":50000,"sku":"REC-A"}]}') ->> 'id')::uuid);
select public.catalog_publish_product(tests.fx('store_a'), tests.fx('pa'));
select public.inventory_adjust(tests.fx('store_a'), (select id from public.product_variants where sku = 'REC-A'),
                               'adjustment', 10, 'Inicial');
select tests.logout();
insert into public.shipping_zones (store_id, name, countries) values (tests.fx('store_a'), 'México', '{MX}')
returning tests.set_fx('zone_a', id);
insert into public.shipping_rates (store_id, zone_id, name, type, price) values
  (tests.fx('store_a'), tests.fx('zone_a'), 'Estándar', 'flat', 9900) returning tests.set_fx('flat_a', id);
insert into public.payment_accounts (store_id, provider, status, display_name, public_config)
values (tests.fx('store_a'), 'manual', 'active', 'Transferencia', '{"instructions":"CLABE 0123"}')
returning tests.set_fx('acct', id);

-- --- Pago pendiente --------------------------------------------------------------
select tests.set_fx('o1', tests.order('o1', 'idem-remind-00000001'));
select tests.set_fx('p1', tests.payment(tests.fx('o1')));
select is((select count(*)::int from tests.jobs('payment.reminder', 'payment.reminder:' || tests.fx('p1'))), 1,
          'al pedir con transferencia se agenda un recordatorio de pago');
select is((select j.store_id from tests.jobs('payment.reminder', 'payment.reminder:' || tests.fx('p1')) j),
          tests.fx('store_a'), 'con la tienda del pedido');
select is((select j.run_after from tests.jobs('payment.reminder', 'payment.reminder:' || tests.fx('p1')) j),
          (select p.expires_at - interval '6 hours' from public.payments p where p.id = tests.fx('p1')),
          'para 6 horas antes de que venza el apartado');
select is((select j.payload from tests.jobs('payment.reminder', 'payment.reminder:' || tests.fx('p1')) j),
          jsonb_build_object('order_id', tests.fx('o1'), 'payment_id', tests.fx('p1')),
          'el job solo lleva ids (nada personal)');
select is(tests.due('a', tests.fx('o1'), 'payment', tests.fx('p1')), 'true'::jsonb,
          'sin pagar y vigente: toca recordar');
select is(tests.due('b', tests.fx('o1'), 'payment', tests.fx('p1')), 'false'::jsonb,
          'desde la tienda B el pedido de A no existe');
select is(tests.due('a', tests.fx('o1'), 'otro', tests.fx('p1')), 'false'::jsonb, 'tipo desconocido: no');

-- --- Interruptor de la tienda ------------------------------------------------------
select tests.login('owner_b');
select is(tests.err(format($$ select public.notifications_set_reminders(%L, false, false) $$, tests.fx('store_a'))),
          'forbidden', 'el dueño de B no apaga los recordatorios de A');
select tests.logout();
select tests.login('owner_a');
select is(tests.err(format($$ select public.notifications_set_reminders(%L, null, true) $$, tests.fx('store_a'))),
          'validation_failed/reminders', 'los dos valores son obligatorios');
select public.notifications_set_reminders(tests.fx('store_a'), false, true);
select tests.logout();
select is((select array[payment_reminder, review_reminder] from public.store_notification_settings
            where store_id = tests.fx('store_a')), array[false, true], 'A apagó solo el de pago');
select ok(exists (select 1 from audit.audit_logs where action = 'store.reminders_updated'
                    and store_id = tests.fx('store_a')), 'el cambio queda en la auditoría');
select is(tests.due('a', tests.fx('o1'), 'payment', tests.fx('p1')), 'false'::jsonb,
          'apagado: lo ya agendado ya no se envía');
select tests.set_fx('o2', tests.order('o2', 'idem-remind-00000002'));
select is((select count(*)::int from system.jobs where type = 'payment.reminder'
             and dedupe_key = 'payment.reminder:' || tests.payment(tests.fx('o2'))), 0,
          'apagado: los pedidos nuevos no agendan recordatorio');
select ok(app.customer_reminder_enabled(tests.fx('store_b'), 'payment'),
          'la tienda B sigue con su default (encendido)');
select tests.login('owner_a');
select public.notifications_set_reminders(tests.fx('store_a'), true, true);
select tests.logout();

-- --- Reseña ------------------------------------------------------------------------
select tests.deliver(tests.fx('o1'), '0001');
select is(tests.due('a', tests.fx('o1'), 'payment', tests.fx('p1')), 'false'::jsonb,
          'ya pagado: no se recuerda el pago');
select is((select count(*)::int from tests.jobs('order.review_reminder', 'order.review_reminder:' || tests.fx('o1'))), 1,
          'al entregarse se agenda un recordatorio de opinión por pedido');
select is((select j.run_after - now() from tests.jobs('order.review_reminder', 'order.review_reminder:' || tests.fx('o1')) j),
          interval '5 days', 'para 5 días después');
select is((select j.store_id from tests.jobs('order.review_reminder', 'order.review_reminder:' || tests.fx('o1')) j),
          tests.fx('store_a'), 'con la tienda del pedido');
select is(tests.due('a', tests.fx('o1'), 'review'), 'true'::jsonb, 'entregado y sin opinión: toca recordar');
select is(tests.due('b', tests.fx('o1'), 'review'), 'false'::jsonb, 'nunca desde otra tienda');
insert into public.product_reviews (store_id, product_id, order_id, rating, body, author_name)
values (tests.fx('store_a'), tests.fx('pa'), tests.fx('o1'), 5, 'Muy buena gorra, me quedó.', 'Ana');
select is(tests.due('a', tests.fx('o1'), 'review'), 'false'::jsonb, 'si ya opinó, no se le recuerda');

-- --- Permisos ----------------------------------------------------------------------
select ok(not has_function_privilege('authenticated', 'system.customer_reminder_due(uuid, uuid, text, uuid)', 'execute')
          and not has_function_privilege('storefront_gateway', 'system.customer_reminder_due(uuid, uuid, text, uuid)', 'execute'),
          'solo el worker comprueba recordatorios');
select ok(not has_function_privilege('anon', 'public.notifications_set_reminders(uuid, boolean, boolean)', 'execute'),
          'anon no cambia recordatorios');

select is(public.app_schema_version(), '20261204000100', 'versión de la base');

select * from finish();
rollback;
