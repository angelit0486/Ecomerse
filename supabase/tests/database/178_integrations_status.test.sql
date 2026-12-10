-- =============================================================================
-- MM-017 B1 (20261221000200): public.integrations_status.
--   * Dueña: conteos de cuentas de pagos, avisos y API pública.
--   * Sin `payments.manage` → `payments` null; sin `store.update` → `api` null.
--   * `public_api` apagado → `api` null.
--   * Sin `store.read` (otra tienda) → forbidden; `anon` sin ejecución.
--   * Aislamiento: nada de la otra tienda.
--   * Candado de claves: ninguna clave reservada en el resultado.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;

-- Todas las claves (a cualquier profundidad) de un jsonb.
create function pg_temp.all_keys(p jsonb) returns text[] language sql as $$
  with recursive walk(v) as (
    select p
    union all
    select e.value from walk w,
      lateral (select value from jsonb_each(case when jsonb_typeof(w.v) = 'object' then w.v else '{}' end)
               union all
               select value from jsonb_array_elements(case when jsonb_typeof(w.v) = 'array' then w.v else '[]' end)) e
  )
  select coalesce(array_agg(distinct k collate "C" order by k collate "C"), '{}')
    from walk w, lateral jsonb_object_keys(case when jsonb_typeof(w.v) = 'object' then w.v else '{}' end) k
$$;

select tests.create_user('owner', 'owner@a.io');
select tests.create_user('admin', 'admin@a.io');
select tests.create_user('viewer', 'viewer@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
select tests.add_store_member('a', 'admin', 'store_admin');
select tests.add_store_member('a', 'viewer', 'viewer');
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, 'api_access', true, 'Prueba MM-017: plan con la API'
  from public.stores s where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
grant execute on all functions in schema tests to authenticated;

-- Cuentas de pagos: A tiene una activa con avisos y una apagada; B una activa.
with i as (insert into public.payment_accounts
  (store_id, provider, mode, status, display_name, public_config, created_at)
  values (tests.fx('store_a'), 'fake', 'test', 'active', 'Pasarela A',
          '{"reservado":"no-debe-salir"}', now() - interval '2 days') returning id)
select tests.set_fx('pa_a', id) from i;
with i as (insert into public.payment_accounts
  (store_id, provider, mode, status, display_name, created_at)
  values (tests.fx('store_a'), 'manual', 'live', 'disabled', 'Transferencia', now() - interval '1 day')
  returning id)
select tests.set_fx('pa_a2', id) from i;
with i as (insert into public.payment_accounts
  (store_id, provider, mode, status, display_name)
  values (tests.fx('store_b'), 'fake', 'test', 'active', 'Pasarela B') returning id)
select tests.set_fx('pa_b', id) from i;

insert into public.payment_events (store_id, payment_account_id, provider_event_id, type, payload,
                                   received_at, processed_at, processing_error, signed_at)
values
  (tests.fx('store_a'), tests.fx('pa_a'), 'ev-1', 'payment.updated', '{"secreto":"x"}',
   now() - interval '5 hours', now() - interval '5 hours', null, now()),
  (tests.fx('store_a'), tests.fx('pa_a'), 'ev-2', 'payment.updated', '{}',
   now() - interval '2 hours', null, 'firma inválida', now()),
  (tests.fx('store_a'), tests.fx('pa_a'), 'ev-3', 'payment.updated', '{}',
   now() - interval '10 minutes', null, null, now()),
  (tests.fx('store_b'), tests.fx('pa_b'), 'ev-b', 'payment.updated', '{}',
   now() - interval '30 hours', null, 'error de B', now());

-- API: dos llaves activas (una usada) y una revocada en A; una en B.
insert into public.store_api_keys (store_id, name, key_prefix, key_hash, scopes, last_used_at, revoked_at)
values
  (tests.fx('store_a'), 'ERP', 'pruva_aaaaaaaaaaa1', repeat('a', 64), '{orders:read}',
   now() - interval '1 hour', null),
  (tests.fx('store_a'), 'POS', 'pruva_aaaaaaaaaaa2', repeat('b', 64), '{products:read}', null, null),
  (tests.fx('store_a'), 'Vieja', 'pruva_aaaaaaaaaaa3', repeat('c', 64), '{orders:read}',
   now() - interval '3 days', now() - interval '2 days'),
  (tests.fx('store_b'), 'B', 'pruva_bbbbbbbbbbb1', repeat('d', 64), '{orders:read}', now(), null);

with i as (insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext, active)
  values (tests.fx('store_a'), 'https://hooks.example.test/a', '{order.paid}', 'v1.iv.tag.ct', true)
  returning id)
select tests.set_fx('ep_a', id) from i;
with i as (insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext, active)
  values (tests.fx('store_a'), 'https://hooks.example.test/a2', '{order.paid}', 'v1.iv.tag.ct', false)
  returning id)
select tests.set_fx('ep_a2', id) from i;
with i as (insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext, active)
  values (tests.fx('store_b'), 'https://hooks.example.test/b', '{order.paid}', 'v1.iv.tag.ct', true)
  returning id)
select tests.set_fx('ep_b', id) from i;

insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status,
                                       attempts, next_attempt_at, delivered_at, last_error, created_at)
values
  -- Entregada hace 1 h.
  (tests.fx('store_a'), tests.fx('ep_a'), gen_random_uuid(), 'order.paid', '{"p":1}', 'delivered', 1,
   now(), now() - interval '1 hour', null, now() - interval '1 hour'),
  -- Pendiente vencida hace 1 h (cuenta como vencida).
  (tests.fx('store_a'), tests.fx('ep_a'), gen_random_uuid(), 'order.paid', '{}', 'pending', 1,
   now() - interval '1 hour', null, null, now() - interval '2 hours'),
  -- Pendiente vencida hace 5 min (todavía no).
  (tests.fx('store_a'), tests.fx('ep_a'), gen_random_uuid(), 'order.paid', '{}', 'pending', 0,
   now() - interval '5 minutes', null, null, now() - interval '10 minutes'),
  -- Fallida vencida (cuenta) y muerta.
  (tests.fx('store_a'), tests.fx('ep_a'), gen_random_uuid(), 'order.paid', '{}', 'failed', 3,
   now() - interval '30 minutes', null, 'HTTP 500', now() - interval '1 day'),
  (tests.fx('store_a'), tests.fx('ep_a'), gen_random_uuid(), 'order.paid', '{}', 'dead', 8,
   now() - interval '1 day', null, 'HTTP 404', now() - interval '2 days'),
  -- Entregada hace 10 días: fuera de los 7 días, pero es la «última entrega» si no hubiera otra.
  (tests.fx('store_a'), tests.fx('ep_a'), gen_random_uuid(), 'order.paid', '{}', 'delivered', 1,
   now(), now() - interval '10 days', null, now() - interval '10 days'),
  -- B: muerta.
  (tests.fx('store_b'), tests.fx('ep_b'), gen_random_uuid(), 'order.paid', '{}', 'dead', 8,
   now() - interval '1 day', null, 'HTTP 404', now() - interval '1 day');

-- B con la API encendida; A todavía apagada (explícito: el plan la permite).
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
values ('public_api', 'store', tests.fx('store_b'), true, app.store_toggle_reason()),
       ('public_api', 'store', tests.fx('store_a'), false, app.store_toggle_reason())
on conflict (flag_key, scope, scope_id) do update set enabled = excluded.enabled;

-- ------------------------------------------------------------ interruptor apagado
select tests.login('owner');
select is(public.integrations_status(tests.fx('store_a')) -> 'api', 'null'::jsonb,
          'public_api apagado: api es null');
select isnt(public.integrations_status(tests.fx('store_a')) -> 'payments', 'null'::jsonb,
            'pagos sí, aunque la API esté apagada');
select tests.logout();

insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
values ('public_api', 'store', tests.fx('store_a'), true, app.store_toggle_reason())
on conflict (flag_key, scope, scope_id) do update set enabled = true;

-- ------------------------------------------------------------ dueña
select tests.login('owner');
create temp table st as select public.integrations_status(tests.fx('store_a')) as v;
select tests.logout();

select is(jsonb_array_length((select v from st) -> 'payments' -> 'accounts'), 2,
          'dos cuentas de la tienda A, ninguna de B');
select is((((select v from st) -> 'payments' -> 'accounts' -> 0) - 'last_event_at') - 'oldest_unprocessed_seconds',
          jsonb_build_object('id', tests.fx('pa_a'), 'provider', 'fake', 'mode', 'test', 'status', 'active',
                             'display_name', 'Pasarela A', 'events_unprocessed', 2, 'events_failed', 1),
          'cuenta activa: avisos sin procesar y con error');
select ok(((select v from st) -> 'payments' -> 'accounts' -> 0 ->> 'oldest_unprocessed_seconds')::int
            between 7190 and 7300,
          'el aviso sin procesar más viejo tiene ~2 horas');
select ok(((select v from st) -> 'payments' -> 'accounts' -> 0 ->> 'last_event_at')::timestamptz
            > now() - interval '11 minutes',
          'último aviso recibido: el de hace 10 minutos');
select is(((select v from st) -> 'payments' -> 'accounts' -> 1) - 'id',
          jsonb_build_object('provider', 'manual', 'mode', 'live', 'status', 'disabled',
                             'display_name', 'Transferencia', 'last_event_at', null,
                             'events_unprocessed', 0, 'events_failed', 0,
                             'oldest_unprocessed_seconds', null),
          'cuenta apagada sin avisos: ceros y nulos');
select is((((select v from st) -> 'api') - 'last_key_used_at') - 'last_delivered_at',
          jsonb_build_object('keys_active', 2, 'keys_revoked', 1, 'keys_never_used', 1,
                             'endpoints_active', 1, 'endpoints_inactive', 1,
                             'deliveries_7d', jsonb_build_object('delivered', 1, 'pending', 2,
                                                                 'failed', 1, 'dead', 1),
                             'deliveries_overdue', 2),
          'API: llaves, destinos, entregas de 7 días y vencidas (más de 15 minutos)');
select ok(((select v from st) -> 'api' ->> 'last_key_used_at')::timestamptz
            between now() - interval '61 minutes' and now() - interval '59 minutes',
          'última llave usada: hace 1 hora');
select ok(((select v from st) -> 'api' ->> 'last_delivered_at')::timestamptz
            between now() - interval '61 minutes' and now() - interval '59 minutes',
          'última entrega: hace 1 hora');

-- ------------------------------------------------------------ candado de claves
select is(pg_temp.all_keys((select v from st)),
          array['accounts', 'api', 'dead', 'delivered', 'deliveries_7d', 'deliveries_overdue',
                'display_name', 'endpoints_active', 'endpoints_inactive', 'events_failed',
                'events_unprocessed', 'failed', 'id', 'keys_active', 'keys_never_used',
                'keys_revoked', 'last_delivered_at', 'last_event_at', 'last_key_used_at', 'mode',
                'oldest_unprocessed_seconds', 'payments', 'pending', 'provider', 'status'],
          'la lista exacta de claves del resultado');
select ok(not (pg_temp.all_keys((select v from st)) && array['secret_ref', 'webhook_secret_ref',
            'public_config', 'key_hash', 'key_prefix', 'secret_ciphertext', 'url', 'payload',
            'last_error', 'processing_error']),
          'ninguna clave reservada');
select ok(position('no-debe-salir' in (select v from st)::text) = 0
          and position('hooks.example.test' in (select v from st)::text) = 0
          and position('pruva_' in (select v from st)::text) = 0
          and position('HTTP 500' in (select v from st)::text) = 0
          and position('firma inválida' in (select v from st)::text) = 0,
          'ningún valor reservado (config, URL, prefijo, error) aparece en el texto');
select ok(position(tests.fx('store_b')::text in (select v from st)::text) = 0
          and position(tests.fx('pa_b')::text in (select v from st)::text) = 0,
          'ninguna id de la otra tienda');

-- ------------------------------------------------------------ otra tienda
select tests.login('owner_b');
select is(public.integrations_status(tests.fx('store_b')) -> 'api' -> 'deliveries_7d' ->> 'dead', '1',
          'B ve solo su entrega muerta');
select is(jsonb_array_length(public.integrations_status(tests.fx('store_b')) -> 'payments' -> 'accounts'), 1,
          'B ve solo su cuenta');
select is(pg_temp.err(format('select public.integrations_status(%L)', tests.fx('store_a'))), 'forbidden',
          'sin store.read en A (dueña de B): forbidden');
select tests.logout();

-- ------------------------------------------------------------ roles
select tests.login('viewer');
select is(public.integrations_status(tests.fx('store_a')),
          jsonb_build_object('payments', null, 'api', null),
          'solo store.read: ni pagos ni API');
select tests.logout();

select tests.login('admin');
select ok(public.integrations_status(tests.fx('store_a')) -> 'payments' <> 'null'::jsonb
          and public.integrations_status(tests.fx('store_a')) -> 'api' <> 'null'::jsonb,
          'store_admin (payments.manage y store.update): las dos secciones');
select tests.logout();

-- store_admin sin store.update (solo en esta transacción): pagos sí, API no.
delete from public.role_permissions
 where permission_key = 'store.update'
   and role_id = (select id from public.roles where key = 'store_admin');
select tests.login('admin');
select is(public.integrations_status(tests.fx('store_a')) -> 'api', 'null'::jsonb,
          'sin store.update: api es null');
select isnt(public.integrations_status(tests.fx('store_a')) -> 'payments', 'null'::jsonb,
            'con payments.manage: pagos sí');
select tests.logout();

-- store_admin sin payments.manage: API sí, pagos no.
insert into public.role_permissions (role_id, permission_key)
select id, 'store.update' from public.roles where key = 'store_admin';
delete from public.role_permissions
 where permission_key = 'payments.manage'
   and role_id = (select id from public.roles where key = 'store_admin');
select tests.login('admin');
select is(public.integrations_status(tests.fx('store_a')) -> 'payments', 'null'::jsonb,
          'sin payments.manage: payments es null');
select tests.logout();

-- ------------------------------------------------------------ permisos de ejecución
select ok(not has_function_privilege('anon', 'public.integrations_status(uuid)', 'execute'),
          'anon no puede ejecutarla');

-- ------------------------------------------------------------ versión
select is(public.app_schema_version(), '20261221000200', 'versión del esquema');

select * from finish();
rollback;
