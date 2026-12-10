-- =============================================================================
-- API pública v1 y webhooks salientes (MM-007). Tablas `store_api_keys`,
-- `webhook_endpoints` y `webhook_deliveries`: RLS forzado, aislamiento entre dos
-- tiendas, columnas secretas sin permiso, interruptor, revocación, alcances,
-- límite de uso, reparto de eventos sin duplicados y reintentos.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(61);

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

select tests.set_fx('oa1', tests.order(tests.fx('store_a')));
select tests.set_fx('oa2', tests.order(tests.fx('store_a')));
select tests.set_fx('ob1', tests.order(tests.fx('store_b')));

-- Llaves ficticias de prueba (solo su sha256 llega a la base).
create temp table k (name text primary key, prefix text, hash text);
insert into k values
  ('a_orders', 'pruva_aaaaaaaaaaa1', encode(sha256(convert_to('pruva_aaaaaaaaaaa1_prueba-a', 'utf8')), 'hex')),
  ('a_prod',   'pruva_aaaaaaaaaaa2', encode(sha256(convert_to('pruva_aaaaaaaaaaa2_prueba-b', 'utf8')), 'hex')),
  ('b_all',    'pruva_bbbbbbbbbbb1', encode(sha256(convert_to('pruva_bbbbbbbbbbb1_prueba-c', 'utf8')), 'hex'));
grant select on k to authenticated, system_worker;

-- ------------------------------------------------ 1. Estructura
select is((select count(*)::int from pg_class
            where oid in ('public.store_api_keys'::regclass, 'public.webhook_endpoints'::regclass,
                          'public.webhook_deliveries'::regclass)
              and relrowsecurity and relforcerowsecurity), 3, 'las tres tablas: RLS habilitado y forzado');
select ok(not has_table_privilege('anon', 'public.store_api_keys', 'select')
          and not has_table_privilege('anon', 'public.webhook_endpoints', 'select')
          and not has_table_privilege('anon', 'public.webhook_deliveries', 'select'), 'anon no lee nada');
select ok(not has_table_privilege('service_role', 'public.store_api_keys', 'select')
          and not has_table_privilege('service_role', 'public.webhook_endpoints', 'select'), 'service_role tampoco');
select ok(not has_column_privilege('authenticated', 'public.store_api_keys', 'key_hash', 'select'),
          'nadie del panel lee key_hash');
select ok(not has_column_privilege('authenticated', 'public.webhook_endpoints', 'secret_ciphertext', 'select'),
          'nadie del panel lee secret_ciphertext');
select ok(not has_column_privilege('authenticated', 'public.webhook_deliveries', 'payload', 'select'),
          'ni el cuerpo guardado de las entregas');
select ok(not has_table_privilege('authenticated', 'public.store_api_keys', 'insert')
          and not has_table_privilege('authenticated', 'public.webhook_endpoints', 'update')
          and not has_table_privilege('authenticated', 'public.webhook_deliveries', 'update'),
          'nadie escribe directo: solo por RPC');
select ok(has_function_privilege('system_worker', 'system.api_orders(uuid, uuid, integer)', 'execute')
          and not has_function_privilege('authenticated', 'system.api_orders(uuid, uuid, integer)', 'execute')
          and not has_function_privilege('anon', 'system.api_key_lookup(text)', 'execute'),
          'la API solo la ejecuta system_worker');
select ok(not has_function_privilege('system_worker', 'public.api_key_create(uuid, text, text[], text, text)', 'execute'),
          'system_worker no crea llaves');

-- MM-010: la API se vende por plan; la prueba le da el plan a sus organizaciones y sus
-- tiendas empiezan con el interruptor apagado (como las deja la migración).
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, 'api_access', true, 'Prueba MM-010: plan con la función'
  from public.stores s where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select 'public_api', 'store', s.id, false, app.store_toggle_reason()
  from public.stores s where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;

-- ------------------------------------------------ 2. Interruptor apagado
select tests.login('owner');
select is(pg_temp.err(format('select public.api_key_create(%L, %L, %L, %L, %L)', tests.fx('store_a'), 'ERP',
                             '{orders:read}', (select prefix from k where name = 'a_orders'),
                             (select hash from k where name = 'a_orders'))),
          'not_found/feature', 'sin public_api no se crean llaves');
select is(pg_temp.err(format('select public.webhook_endpoint_create(%L, %L, %L, %L, %L)', tests.fx('store_a'),
                             gen_random_uuid(), 'https://hooks.example.test/a', '{order.paid}', 'v1.x.y.z')),
          'not_found/feature', 'ni endpoints');
select public.store_set_feature(tests.fx('store_a'), 'public_api', true);
select tests.logout();
select tests.login('owner_b');
select public.store_set_feature(tests.fx('store_b'), 'public_api', true);
select tests.logout();

-- ------------------------------------------------ 3. Llaves: validación y permisos
select tests.login('owner');
select is(pg_temp.err(format('select public.api_key_create(%L, %L, %L, %L, %L)', tests.fx('store_a'), 'ERP',
                             '{orders:write}', (select prefix from k where name = 'a_orders'),
                             (select hash from k where name = 'a_orders'))),
          'validation_failed/scopes', 'alcance desconocido');
select is(pg_temp.err(format('select public.api_key_create(%L, %L, %L, %L, %L)', tests.fx('store_a'), 'ERP',
                             '{orders:read}', 'pk_live_xyz', (select hash from k where name = 'a_orders'))),
          'validation_failed/key', 'prefijo con otra forma');
select is(pg_temp.err(format('select public.api_key_create(%L, %L, %L, %L, %L)', tests.fx('store_a'), ' ',
                             '{orders:read}', (select prefix from k where name = 'a_orders'),
                             (select hash from k where name = 'a_orders'))),
          'validation_failed/name', 'sin nombre');
select tests.set_fx('key_a_orders', public.api_key_create(tests.fx('store_a'), 'ERP', '{orders:read}',
       (select prefix from k where name = 'a_orders'), (select hash from k where name = 'a_orders')));
select tests.set_fx('key_a_prod', public.api_key_create(tests.fx('store_a'), 'Catálogo', '{products:read,inventory:read}',
       (select prefix from k where name = 'a_prod'), (select hash from k where name = 'a_prod')));
select is((select count(*)::int from public.store_api_keys), 2, 'la dueña ve sus 2 llaves (sin hash)');
select tests.logout();
select is((select count(*)::int from audit.audit_logs where action = 'api_key.created'), 2, 'auditadas');

select tests.login('orders');
select is(pg_temp.err(format('select public.api_key_create(%L, %L, %L, %L, %L)', tests.fx('store_a'), 'X',
                             '{orders:read}', 'pruva_cccccccccccc', repeat('c', 64))),
          'forbidden', 'sin store.update no se crean llaves');
select is((select count(*)::int from public.store_api_keys), 0, 'ni se ven');
select tests.logout();

select tests.login('owner_b');
select tests.set_fx('key_b', public.api_key_create(tests.fx('store_b'), 'ERP B', '{orders:read,products:read,inventory:read}',
       (select prefix from k where name = 'b_all'), (select hash from k where name = 'b_all')));
select is(pg_temp.err(format('select public.api_key_revoke(%L, %L)', tests.fx('store_a'), tests.fx('key_a_orders'))),
          'forbidden', 'aislamiento: B no revoca llaves de A');
select is(pg_temp.err(format('select public.api_key_revoke(%L, %L)', tests.fx('store_b'), tests.fx('key_a_orders'))),
          'not_found/key', 'ni pasándola como suya');
select is((select count(*)::int from public.store_api_keys), 1, 'B solo ve su llave');
select tests.logout();

-- ------------------------------------------------ 4. API: la tienda sale de la llave
select is((select key_id from system.api_key_lookup((select prefix from k where name = 'a_orders'))),
          tests.fx('key_a_orders'), 'búsqueda por prefijo');
select is((select key_hash from system.api_key_lookup((select prefix from k where name = 'a_orders'))),
          (select hash from k where name = 'a_orders'), 'devuelve el hash para compararlo en tiempo constante');
select is((select count(*)::int from system.api_key_lookup('pruva_000000000000')), 0, 'prefijo inexistente: nada');
select is(jsonb_array_length(system.api_orders(tests.fx('key_a_orders'), null, 50) -> 'data'), 2,
          'la llave de A lista los 2 pedidos de A');
select ok(not exists (select 1 from jsonb_array_elements(system.api_orders(tests.fx('key_a_orders'), null, 50) -> 'data') o
                       where o ->> 'id' = tests.fx('ob1')::text), 'y ninguno de B');
select is(jsonb_array_length(system.api_orders(tests.fx('key_b'), null, 50) -> 'data'), 1, 'la de B, solo el de B');
select is(pg_temp.err(format('select system.api_order(%L, %L)', tests.fx('key_b'), tests.fx('oa1'))),
          'not_found', 'B no ve el pedido de A ni sabiendo su id');
select is(system.api_order(tests.fx('key_a_orders'), tests.fx('oa1')) -> 'data' ->> 'id', tests.fx('oa1')::text,
          'detalle del pedido propio');
select ok(not (system.api_order(tests.fx('key_a_orders'), tests.fx('oa1')) -> 'data' ? 'email'),
          'el detalle no trae el email del cliente');
-- Paginación por cursor.
select is(jsonb_array_length(system.api_orders(tests.fx('key_a_orders'), null, 1) -> 'data'), 1, 'límite 1');
select is(jsonb_array_length(system.api_orders(tests.fx('key_a_orders'),
            (system.api_orders(tests.fx('key_a_orders'), null, 1) ->> 'next_cursor')::uuid, 1) -> 'data'), 1,
          'el cursor da la página siguiente');
select is(pg_temp.err(format('select system.api_products(%L, null, 10)', tests.fx('key_a_orders'))),
          'forbidden', 'alcance insuficiente: products con llave de pedidos');
select is(pg_temp.err(format('select system.api_inventory(%L, null, 10)', tests.fx('key_a_prod'))), 'ok',
          'inventory con su alcance');

-- Límite de uso: 120 por minuto por llave. Desde MM-009 lo consume
-- system.api_key_take en su propia sentencia, antes de los datos.
select is((select count(*) filter (where r = 'rate_limited')::integer
             from (select system.api_key_take(tests.fx('key_a_prod'), 'inventory:read') as r
                     from generate_series(1, 130)) x),
          10, 'pasado el límite: rate_limited');

-- Revocación.
select tests.login('owner');
select public.api_key_revoke(tests.fx('store_a'), tests.fx('key_a_orders'));
select tests.logout();
select is(pg_temp.err(format('select system.api_orders(%L, null, 10)', tests.fx('key_a_orders'))),
          'unauthorized', 'revocada: deja de servir');
select is(pg_temp.err(format('select system.api_orders(%L, null, 10)', tests.fx('key_b'))), 'ok',
          'la llave de B sigue funcionando');

-- ------------------------------------------------ 5. Endpoints y reparto de eventos
select tests.login('owner');
select is(pg_temp.err(format('select public.webhook_endpoint_create(%L, %L, %L, %L, %L)', tests.fx('store_a'),
                             gen_random_uuid(), 'http://hooks.example.test/a', '{order.paid}', 'v1.x.y.z')),
          'validation_failed/url', 'solo https');
select is(pg_temp.err(format('select public.webhook_endpoint_create(%L, %L, %L, %L, %L)', tests.fx('store_a'),
                             gen_random_uuid(), 'https://hooks.example.test/a', '{order.created}', 'v1.x.y.z')),
          'validation_failed/events', 'eventos conocidos');
select tests.set_fx('ep_a', public.webhook_endpoint_create(tests.fx('store_a'), gen_random_uuid(),
       'https://hooks.example.test/a', '{order.paid,order.cancelled}', 'v1.iv.tag.ct'));
select tests.logout();

select app.enqueue_job('order.paid', jsonb_build_object('order_id', tests.fx('oa1')), tests.fx('store_a'), null, now(), 8);
select is((select count(*)::int from public.webhook_deliveries where endpoint_id = tests.fx('ep_a')), 1,
          'order.paid de A: una entrega');
select is((select count(*)::int from system.jobs where type = 'webhook.deliver' and store_id = tests.fx('store_a')), 1,
          'y su job webhook.deliver, en la misma transacción');
select is((select payload -> 'data' -> 'order' ->> 'id' from public.webhook_deliveries where endpoint_id = tests.fx('ep_a')),
          tests.fx('oa1')::text, 'el evento lleva el pedido');
select ok(not ((select payload -> 'data' -> 'order' from public.webhook_deliveries where endpoint_id = tests.fx('ep_a'))
               ? 'email'), 'sin datos personales');
select app.enqueue_job('order.shipped', jsonb_build_object('order_id', tests.fx('oa1')), tests.fx('store_a'), null, now(), 8);
select is((select count(*)::int from public.webhook_deliveries), 1, 'order.shipped: el endpoint no lo pidió');
select app.enqueue_job('order.paid', jsonb_build_object('order_id', tests.fx('ob1')), tests.fx('store_b'), null, now(), 8);
select is((select count(*)::int from public.webhook_deliveries), 1, 'eventos de B no van a endpoints de A');
select matches(pg_temp.err(format(
            'insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload) '
            'select store_id, endpoint_id, event_id, event_type, payload from public.webhook_deliveries limit 1')),
          '^duplicate key value violates unique constraint "webhook_deliveries_endpoint_id_event_id_key"',
          'un evento no se entrega dos veces al mismo endpoint');

-- Endpoint inactivo o interruptor apagado: nada.
select tests.login('owner');
select public.webhook_endpoint_set_active(tests.fx('store_a'), tests.fx('ep_a'), false);
select tests.logout();
select app.enqueue_job('order.paid', jsonb_build_object('order_id', tests.fx('oa2')), tests.fx('store_a'), null, now(), 8);
select is((select count(*)::int from public.webhook_deliveries), 1, 'endpoint inactivo: sin entrega');
select tests.login('owner');
select public.webhook_endpoint_set_active(tests.fx('store_a'), tests.fx('ep_a'), true);
select public.store_set_feature(tests.fx('store_a'), 'public_api', false);
select tests.logout();
select app.enqueue_job('order.cancelled', jsonb_build_object('order_id', tests.fx('oa2')), tests.fx('store_a'), null, now(), 8);
select is((select count(*)::int from public.webhook_deliveries), 1, 'sin public_api: no se encola nada');
select is(system.webhook_delivery_claim((select id from public.webhook_deliveries limit 1)), null,
          'ni se entrega lo pendiente');
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'public_api', true);
select tests.logout();

-- ------------------------------------------------ 6. Intentos y reintentos
select tests.set_fx('d1', (select id from public.webhook_deliveries limit 1));
select is(system.webhook_delivery_claim(tests.fx('d1')) ->> 'url', 'https://hooks.example.test/a', 'el worker la toma');
select is(system.webhook_delivery_claim(tests.fx('d1')), null, 'reservada: otra ejecución no la envía a la vez');
select is(system.webhook_delivery_finish(tests.fx('d1'), false, 500, 'http_500'), 'failed', 'falla: se reintenta');
select is((select count(*)::int from system.jobs where type = 'webhook.deliver' and run_after > now()), 1,
          'siguiente intento programado con espera');
update public.webhook_deliveries set attempts = 5, next_attempt_at = now() where id = tests.fx('d1');
select is(system.webhook_delivery_finish(tests.fx('d1'), false, null, 'timeout'), 'dead', 'al sexto fallo: dead');
select tests.login('owner_b');
select is(pg_temp.err(format('select public.webhook_delivery_retry(%L, %L)', tests.fx('store_b'), tests.fx('d1'))),
          'not_found/delivery', 'B no reintenta entregas de A');
select is((select count(*)::int from public.webhook_deliveries) + (select count(*)::int from public.webhook_endpoints),
          0, 'ni ve endpoints ni entregas de A');
select tests.logout();
select tests.login('owner');
select public.webhook_delivery_retry(tests.fx('store_a'), tests.fx('d1'));
select is((select status || '/' || attempts from public.webhook_deliveries where id = tests.fx('d1')), 'pending/0',
          'reintento manual: vuelve a empezar');
select tests.logout();
select ok(system.webhook_delivery_claim(tests.fx('d1')) is not null, 'y el worker la toma');
select is(system.webhook_delivery_finish(tests.fx('d1'), true, 204, null), 'delivered', 'entregada');

-- ------------------------------------------------ 7. Cambio de tienda bloqueado y versión
select is(pg_temp.err(format('update public.store_api_keys set store_id = %L where id = %L',
                             tests.fx('store_b'), tests.fx('key_a_prod'))),
          'tenant_immutable/store_id es inmutable en public.store_api_keys', 'una llave no cambia de tienda');
select is(public.app_schema_version(), '20261220000200', 'versión del esquema');

select * from finish();
rollback;
