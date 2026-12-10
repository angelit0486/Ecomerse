-- =============================================================================
-- Correcciones de la API pública y los webhooks (MM-009, 20261213000100):
-- teléfono fuera del detalle, reparto que nunca rompe el pedido, límites por IP
-- y por llave (los errores también cuentan), reprogramación sin clave, reintento
-- de pendientes vencidas, purga de entregas viejas y rotación del secreto.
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
update public.stores set status = 'active', launched_at = now(), prices_include_tax = true, tax_rate_bps = 0
 where id = tests.fx('store_a');
insert into public.platform_settings (key, value) values ('payments.allow_fake', '{"enabled": true}')
on conflict (key) do update set value = excluded.value;

-- Pedido pagable de verdad (place_order + pago simulado → apply_payment_status).
create function tests.pa_variant() returns uuid language sql as
  $$ select v.id from public.product_variants v where v.store_id = tests.fx('store_a') and v.sku = 'MM9-1' $$;
create function tests.pa_order(p_key text) returns uuid language plpgsql as $$
declare v jsonb; tok text := rpad(p_key, 43, 'x');
begin
  perform storefront.cart_add_item(tests.fx('store_a'), tok, tests.pa_variant(), 1);
  v := storefront.place_order(tests.fx('store_a'), tok,
         jsonb_build_object('email', p_key || '@x.io', 'customer_name', 'C', 'payment_account_id', tests.fx('fake')),
         10000, 'idem-' || p_key || '-000000000', sha256(convert_to(p_key, 'UTF8')));
  return (v ->> 'order_id')::uuid;
end $$;
create function tests.pa_pay(p_order uuid) returns void language plpgsql as $$
begin
  perform system.fake_payment_result((select p.id from public.payments p where p.order_id = p_order
                                       order by p.created_at desc limit 1), 'succeeded');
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

select tests.login('owner');
select public.catalog_publish_product(tests.fx('store_a'), (public.catalog_upsert_product(tests.fx('store_a'),
  '{"title":"Vela","variants":[{"price":10000,"sku":"MM9-1","requires_shipping":false}]}') ->> 'id')::uuid);
select public.inventory_adjust(tests.fx('store_a'), tests.pa_variant(), 'adjustment', 50, 'Inicial');
select public.store_set_feature(tests.fx('store_a'), 'public_api', true);
select tests.set_fx('key_a', public.api_key_create(tests.fx('store_a'), 'ERP', '{orders:read}',
       'pruva_aaaaaaaa9001', encode(sha256(convert_to('pruva_aaaaaaaa9001_prueba', 'utf8')), 'hex')));
select tests.set_fx('ep_a', public.webhook_endpoint_create(tests.fx('store_a'), gen_random_uuid(),
       'https://hooks.example.test/a', '{order.paid,order.cancelled}', 'v1.iv.tag.ct'));
select tests.logout();
select tests.login('owner_b');
select public.store_set_feature(tests.fx('store_b'), 'public_api', true);
select tests.set_fx('ep_b', public.webhook_endpoint_create(tests.fx('store_b'), gen_random_uuid(),
       'https://hooks.example.test/b', '{order.paid}', 'v1.iv.tag.ct'));
select tests.logout();
insert into public.payment_accounts (store_id, provider, status, display_name) values
  (tests.fx('store_a'), 'fake', 'active', 'Prueba') returning tests.set_fx('fake', id);

-- ------------------------------------------------ 1. Teléfono fuera del detalle
select tests.set_fx('o_phone', tests.pa_order('telefono'));
set local session_replication_role = replica;
update public.orders set requires_shipping = true, customer_name = 'Ana Pérez',
       shipping_address = '{"line1": "Calle 1", "city": "Hermosillo", "postal_code": "83000", "phone": "+526620000000"}'
 where id = tests.fx('o_phone');
set local session_replication_role = origin;
select ok(not (system.api_order(tests.fx('key_a'), tests.fx('o_phone')) -> 'data' -> 'shipping_address' ? 'phone'),
          'el detalle no trae el teléfono');
select is(system.api_order(tests.fx('key_a'), tests.fx('o_phone')) -> 'data' -> 'shipping_address' ->> 'city',
          'Hermosillo', 'el resto de la dirección sí');
select is(system.api_order(tests.fx('key_a'), tests.fx('o_phone')) -> 'data' ->> 'customer_name', 'Ana Pérez',
          'y el nombre del cliente');

-- ------------------------------------------------ 2. El reparto nunca rompe el pedido
select tests.set_fx('o_ok', tests.pa_order('fanout-ok'));
select tests.pa_pay(tests.fx('o_ok'));
select is((select payment_status from public.orders where id = tests.fx('o_ok')), 'paid', 'pago normal: pagado');
select is((select count(*)::int from public.webhook_deliveries where payload -> 'data' -> 'order' ->> 'id' = tests.fx('o_ok')::text),
          1, 'y su entrega');
-- Un destino cuyo insert falla (restricción provocada solo en esta prueba).
alter table public.webhook_deliveries add constraint mm9_falla check (event_type <> 'order.paid') not valid;
select tests.set_fx('o_fail', tests.pa_order('fanout-falla'));
select is(pg_temp.err(format('select tests.pa_pay(%L)', tests.fx('o_fail'))), 'ok',
          'con el reparto fallando, el pago se aplica sin error');
select is((select payment_status from public.orders where id = tests.fx('o_fail')), 'paid', 'el pedido queda pagado');
select is((select count(*)::int from system.jobs where type = 'order.paid'
             and payload ->> 'order_id' = tests.fx('o_fail')::text), 1, 'su evento order.paid se conserva');
select is((select count(*)::int from public.webhook_deliveries
            where payload -> 'data' -> 'order' ->> 'id' = tests.fx('o_fail')::text), 0, 'sin entrega (falló el reparto)');
alter table public.webhook_deliveries drop constraint mm9_falla;
-- Un order_id de otra tienda en el payload no genera entrega.
select tests.set_fx('ob1', tests.order(tests.fx('store_b')));
select app.enqueue_job('order.paid', jsonb_build_object('order_id', tests.fx('ob1')), tests.fx('store_a'), null, now(), 8);
select is((select count(*)::int from public.webhook_deliveries
            where payload -> 'data' -> 'order' ->> 'id' = tests.fx('ob1')::text), 0,
          'pedido de B en un job de A: sin entrega');
select app.enqueue_job('order.paid', jsonb_build_object('order_id', 'no-es-uuid'), tests.fx('store_a'), null, now(), 8);
select pass('un order_id inválido tampoco rompe la cola');

-- ------------------------------------------------ 3. Límites
select is(system.api_key_take(tests.fx('key_a'), 'products:read'), 'forbidden', 'take: alcance insuficiente');
select is(system.api_key_take(gen_random_uuid(), 'orders:read'), 'unauthorized', 'take: llave inexistente');
-- 130 solicitudes (una a un pedido inexistente): la 121 da rate_limited.
create temp table takes (n int primary key, r text, data text);
do $$
declare i int; v text; d text;
begin
  for i in 1..130 loop
    v := system.api_key_take(tests.fx('key_a'), 'orders:read');
    d := null;
    if v = 'ok' then
      d := pg_temp.err(format('select system.api_order(%L, %L)', tests.fx('key_a'),
                              case when i = 5 then gen_random_uuid() else tests.fx('o_phone') end));
    end if;
    insert into takes values (i, v, d);
  end loop;
end $$;
select is((select data from takes where n = 5), 'not_found', 'una de ellas: pedido inexistente');
select is((select count(*)::int from takes where r = 'ok'), 120, '120 pasan (el not_found también contó)');
select is((select r from takes where n = 121), 'rate_limited', 'la 121 da rate_limited');
select is(pg_temp.err(format('select system.api_order(%L, %L)', tests.fx('key_a'), tests.fx('o_phone'))), 'ok',
          'las funciones de datos ya no consumen cuota (solo revalidan la llave)');

-- 70 llaves falsas desde la misma IP: después de 60 fallos, 429 sin buscar llaves.
create temp table ipr (n int primary key, guard boolean);
do $$
declare i int; ip text := repeat('a', 64);
begin
  for i in 1..70 loop
    insert into ipr values (i, system.api_auth_guard(ip));
    if (select guard from ipr where n = i) then
      perform system.api_auth_fail(ip);
    end if;
  end loop;
end $$;
select is((select count(*)::int from ipr where guard), 60, 'IP con 70 llaves falsas: 60 intentos llegan a la búsqueda');
select is((select count(*)::int from ipr where not guard), 10, 'y 10 reciben 429 antes de buscar');
select ok(system.api_auth_guard(repeat('b', 64)), 'otra IP no se ve afectada');
select ok(system.api_auth_guard('no-es-hash') = system.api_auth_guard('otra-cosa'), 'sin IP válida: cubo compartido');
select ok(has_function_privilege('system_worker', 'system.api_auth_guard(text)', 'execute')
          and has_function_privilege('system_worker', 'system.api_key_take(uuid, text)', 'execute')
          and not has_function_privilege('authenticated', 'system.api_key_take(uuid, text)', 'execute')
          and not has_function_privilege('anon', 'system.api_auth_fail(text)', 'execute'),
          'las funciones de límite son solo de system_worker');

-- ------------------------------------------------ 5. Sin clave: reprogramar
select tests.set_fx('d_ok', (select id from public.webhook_deliveries
                              where payload -> 'data' -> 'order' ->> 'id' = tests.fx('o_ok')::text));
select ok(system.webhook_delivery_postpone(tests.fx('d_ok')), 'sin clave: se reprograma');
select is((select status || '/' || attempts from public.webhook_deliveries where id = tests.fx('d_ok')), 'pending/0',
          'sin gastar intentos');
select ok((select next_attempt_at > now() + interval '14 minutes' from public.webhook_deliveries where id = tests.fx('d_ok')),
          'en 15 minutos');
select is((select count(*)::int from system.jobs where type = 'webhook.deliver'
             and payload ->> 'delivery_id' = tests.fx('d_ok')::text and run_after > now() + interval '14 minutes'), 1,
          'con su job programado');
-- MM-011 A.1: con el destino pausado o public_api apagado, no se reprograma ni se encola.
create temp table pp_jobs as select count(*)::int as n from system.jobs where type = 'webhook.deliver'
   and payload ->> 'delivery_id' = tests.fx('d_ok')::text;
update public.webhook_endpoints set active = false
 where id = (select endpoint_id from public.webhook_deliveries where id = tests.fx('d_ok'));
update public.webhook_deliveries set next_attempt_at = now() where id = tests.fx('d_ok');
select is(system.webhook_delivery_postpone(tests.fx('d_ok')), false, 'destino pausado: no se reprograma');
select is((select next_attempt_at <= now() from public.webhook_deliveries where id = tests.fx('d_ok')), true,
          'ni cambia su próximo intento');
update public.webhook_endpoints set active = true
 where id = (select endpoint_id from public.webhook_deliveries where id = tests.fx('d_ok'));
update public.feature_flag_overrides set enabled = false
 where flag_key = 'public_api' and scope = 'store' and scope_id = tests.fx('store_a');
select is(system.webhook_delivery_postpone(tests.fx('d_ok')), false, 'public_api apagado: no se reprograma');
select is((select count(*)::int from system.jobs where type = 'webhook.deliver'
             and payload ->> 'delivery_id' = tests.fx('d_ok')::text), (select n from pp_jobs),
          'y en ninguno de los dos casos se encola un job');
select is((select status from public.webhook_deliveries where id = tests.fx('d_ok')), 'pending',
          'la entrega queda pendiente (la reactiva el reintento manual)');
update public.feature_flag_overrides set enabled = true
 where flag_key = 'public_api' and scope = 'store' and scope_id = tests.fx('store_a');
-- Pendiente vencida hace más de 15 min: el panel la puede reintentar.
update public.webhook_deliveries set next_attempt_at = now() - interval '20 minutes' where id = tests.fx('d_ok');
select tests.login('owner');
select is(pg_temp.err(format('select public.webhook_delivery_retry(%L, %L)', tests.fx('store_a'), tests.fx('d_ok'))),
          'ok', 'reintento manual de una pendiente atascada');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.webhook_delivery_retry(%L, %L)', tests.fx('store_b'), tests.fx('d_ok'))),
          'not_found/delivery', 'B no la reintenta');
select tests.logout();

-- ------------------------------------------------ 6. Purga
insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status)
select st, ep, gen_random_uuid(), 'order.paid', jsonb_build_object('t', tag), s
  from (values (tests.fx('store_a'), tests.fx('ep_a'), 'del-viejo', 'delivered'),
               (tests.fx('store_a'), tests.fx('ep_a'), 'dead-viejo', 'dead'),
               (tests.fx('store_a'), tests.fx('ep_a'), 'pend-viejo', 'pending'),
               (tests.fx('store_a'), tests.fx('ep_a'), 'fail-viejo', 'failed'),
               (tests.fx('store_a'), tests.fx('ep_a'), 'del-nuevo', 'delivered'),
               (tests.fx('store_b'), tests.fx('ep_b'), 'b-viejo', 'delivered')) v(st, ep, tag, s);
-- El trigger set_updated_at pone now(); la fecha vieja se escribe sin disparadores.
set local session_replication_role = replica;
update public.webhook_deliveries set updated_at = now() - interval '100 days'
 where payload ->> 't' like '%viejo';
set local session_replication_role = origin;
select is(system.purge_webhook_deliveries(), 3, 'purga: entregadas y muertas de más de 90 días (incluida la de B)');
select is((select count(*)::int from public.webhook_deliveries where payload ? 't'), 3,
          'quedan la pendiente, la fallida y la entregada reciente');
select is((select string_agg(status, ',' order by status) from public.webhook_deliveries where payload ? 't'),
          'delivered,failed,pending', 'ninguna pendiente o fallida se borra');
select ok(not has_function_privilege('authenticated', 'system.purge_webhook_deliveries()', 'execute')
          and has_function_privilege('system_worker', 'system.purge_webhook_deliveries()', 'execute'),
          'la purga solo la ejecuta system_worker');

-- ------------------------------------------------ 7. Rotación del secreto
select tests.login('orders');
select is(pg_temp.err(format('select public.webhook_endpoint_rotate_secret(%L, %L, %L)', tests.fx('store_a'),
                             tests.fx('ep_a'), 'v1.nuevo.tag.ct')), 'forbidden', 'sin store.update no se rota');
select tests.logout();
select tests.login('owner_b');
select is(pg_temp.err(format('select public.webhook_endpoint_rotate_secret(%L, %L, %L)', tests.fx('store_b'),
                             tests.fx('ep_a'), 'v1.nuevo.tag.ct')), 'not_found/endpoint', 'B no rota destinos de A');
select tests.logout();
select tests.login('owner');
select is(pg_temp.err(format('select public.webhook_endpoint_rotate_secret(%L, %L, %L)', tests.fx('store_a'),
                             tests.fx('ep_a'), 'sin-forma')), 'validation_failed/secret', 'secreto con otra forma');
select public.webhook_endpoint_rotate_secret(tests.fx('store_a'), tests.fx('ep_a'), 'v1.nuevo.tag.ct');
select is(pg_temp.err('select secret_ciphertext from public.webhook_endpoints'),
          'permission denied for table webhook_endpoints', 'authenticated sigue sin leer secret_ciphertext');
select tests.logout();
select is((select secret_ciphertext from public.webhook_endpoints where id = tests.fx('ep_a')), 'v1.nuevo.tag.ct',
          'la siguiente entrega usa el secreto nuevo');
select ok((select count(*) = 1 and bool_and(coalesce(after::text, '') || coalesce(metadata::text, '') not like '%nuevo%')
             from audit.audit_logs where action = 'webhook_endpoint.secret_rotated'),
          'auditado una vez, sin el secreto');

select is(public.app_schema_version(), '20261220000200', 'versión del esquema');
select * from finish();
rollback;
