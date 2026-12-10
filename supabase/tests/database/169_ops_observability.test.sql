-- =============================================================================
-- MM-012 B1 (20261216000200): latidos, reglas de salud operativa, resumen de la
-- plataforma y alertas deduplicadas. Nada de esto expone ids de tienda.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(53);

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;
create function pg_temp.st(p_check text) returns text language sql as $$
  select h.status || ':' || h.detail_code from system.ops_health() h where h."check" = p_check $$;

-- Punto de partida limpio dentro de la transacción (todo se revierte al final).
delete from system.jobs;
delete from system.ops_heartbeats;

-- ------------------------------------------------ 1. Esquema y permisos
select is(public.app_schema_version(), '20261220000200', 'versión del esquema');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'system.ops_heartbeats'::regclass),
          'ops_heartbeats: RLS habilitado y forzado');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'system.ops_alert_state'::regclass),
          'ops_alert_state: RLS habilitado y forzado');
select ok(not has_table_privilege('anon', 'system.ops_heartbeats', 'select')
          and not has_table_privilege('authenticated', 'system.ops_heartbeats', 'select')
          and not has_table_privilege('service_role', 'system.ops_heartbeats', 'select')
          and not has_table_privilege('system_worker', 'system.ops_heartbeats', 'select'),
          'ops_heartbeats: sin grants de tabla a nadie');
select ok(not has_table_privilege('authenticated', 'system.ops_alert_state', 'select')
          and not has_table_privilege('service_role', 'system.ops_alert_clock', 'select'),
          'estado de alertas: sin grants de tabla');
select ok(has_function_privilege('system_worker', 'system.ops_heartbeat(text, boolean, text, integer)', 'execute')
          and not has_function_privilege('authenticated', 'system.ops_heartbeat(text, boolean, text, integer)', 'execute')
          and not has_function_privilege('anon', 'system.ops_heartbeat(text, boolean, text, integer)', 'execute'),
          'ops_heartbeat: solo system_worker');
select ok(has_function_privilege('system_worker', 'system.ops_health()', 'execute')
          and not has_function_privilege('authenticated', 'system.ops_health()', 'execute'),
          'ops_health: solo system_worker');
select ok(has_function_privilege('system_worker', 'system.ops_alerts_evaluate(boolean)', 'execute')
          and not has_function_privilege('authenticated', 'system.ops_alerts_evaluate(boolean)', 'execute'),
          'ops_alerts_evaluate: solo system_worker');
select ok(not has_function_privilege('anon', 'public.platform_ops_snapshot()', 'execute'),
          'platform_ops_snapshot: anon no');

-- ------------------------------------------------ 2. Latidos
select is(pg_temp.err($$select system.ops_heartbeat('otra.tarea', true, null, 1)$$), 'validation_failed/task',
          'tarea fuera de la lista: rechazada');
select is(pg_temp.err($$select system.ops_heartbeat(null, true, null, 1)$$), 'validation_failed/task',
          'tarea nula: rechazada');
select system.ops_heartbeat('data.retention', true, null, 12);
select system.ops_heartbeat('data.retention', false, 'http_500', 3);
select system.ops_heartbeat('data.retention', false, 'Mensaje con Secreto: abc@x.io', -5);
select is((select runs from system.ops_heartbeats where task = 'data.retention'), 3::bigint, 'cuenta las corridas');
select is((select failures from system.ops_heartbeats where task = 'data.retention'), 2::bigint, 'cuenta los fallos');
select isnt((select last_ok_at from system.ops_heartbeats where task = 'data.retention'), null,
            'conserva el último ok aunque después falle');
select is((select last_error_code from system.ops_heartbeats where task = 'data.retention'), 'invalid',
          'un código con forma libre se guarda como «invalid» (nunca el texto)');
select is((select last_count from system.ops_heartbeats where task = 'data.retention'), 0,
          'un conteo negativo se recorta a 0 sin lanzar');
select system.ops_heartbeat('data.retention', false, 'http_500', null);
select is((select last_error_code from system.ops_heartbeats where task = 'data.retention'), 'http_500',
          'un código válido se guarda tal cual');
select system.ops_heartbeat('data.retention', true, null, 1);
select is((select last_error_code from system.ops_heartbeats where task = 'data.retention'), null,
          'un ok sin código limpia el código de error');
delete from system.ops_heartbeats;

-- ------------------------------------------------ 3. Reglas de ops_health
select is((select count(*)::int from system.ops_health()), 9, 'nueve chequeos fijos');
select is(pg_temp.st('jobs.overdue'), 'ok:ok', 'sin jobs vencidos: ok');
insert into system.jobs (type, run_after) values ('test.overdue', now() - interval '16 minutes');
select is(pg_temp.st('jobs.overdue'), 'degraded:jobs_overdue_15m', 'job vencido 16 min: degraded');
update system.jobs set run_after = now() - interval '61 minutes' where type = 'test.overdue';
select is(pg_temp.st('jobs.overdue'), 'fail:jobs_overdue_60m', 'job vencido 61 min: fail');

select is(pg_temp.st('jobs.runner'), 'fail:runner_stale_10m', 'jobs vencidos y el runner sin latido: fail');
select system.ops_heartbeat('jobs.runner', true, null, 0);
select is(pg_temp.st('jobs.runner'), 'ok:ok', 'con latido reciente del runner: ok');
update system.ops_heartbeats set last_run_at = now() - interval '11 minutes' where task = 'jobs.runner';
select is(pg_temp.st('jobs.runner'), 'fail:runner_stale_10m', 'latido del runner de hace 11 min: fail');
delete from system.jobs where type = 'test.overdue';
select is(pg_temp.st('jobs.runner'), 'ok:ok', 'sin jobs pendientes el runner viejo no es fallo');

select is(pg_temp.st('jobs.dead'), 'ok:ok', 'sin jobs muertos: ok');
insert into system.jobs (type, status, finished_at, last_error)
values ('test.dead', 'dead', now() - interval '25 hours', 'x');
select is(pg_temp.st('jobs.dead'), 'ok:ok', 'un job muerto de hace 25 h ya no cuenta');
insert into system.jobs (type, status, finished_at, last_error) values ('test.dead', 'dead', now() - interval '1 hour', 'x');
select is(pg_temp.st('jobs.dead'), 'degraded:jobs_dead_24h', 'job muerto reciente: degraded');

-- Tiendas para entregas y pagos.
select tests.create_user('owner_a', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_user('padmin', 'padmin@pruva.test');
select tests.make_platform_staff('padmin', 'platform_admin');
select tests.create_tenant('a', 'owner_a');
select tests.create_tenant('b', 'owner_b');

insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext)
values (tests.fx('store_a'), 'https://hooks.example.test/a', '{order.paid}', 'v1.iv.tag.ct');
insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status, next_attempt_at)
select tests.fx('store_a'), e.id, gen_random_uuid(), 'order.paid', '{}', 'pending', now() - interval '10 minutes'
  from public.webhook_endpoints e where e.store_id = tests.fx('store_a');
select is(pg_temp.st('webhooks.overdue'), 'ok:ok', 'entrega vencida 10 min: aún ok');
update public.webhook_deliveries set next_attempt_at = now() - interval '31 minutes' where store_id = tests.fx('store_a');
select is(pg_temp.st('webhooks.overdue'), 'degraded:deliveries_overdue_30m', 'entrega vencida 31 min: degraded');

insert into public.payment_accounts (store_id, provider, status, display_name)
values (tests.fx('store_b'), 'fake', 'active', 'Prueba');
insert into public.payment_events (store_id, payment_account_id, provider_event_id, type, signed_at, payload, received_at)
select tests.fx('store_b'), id, 'evt_mm12_1', 'checkout.session.completed', now(), '{}', now() - interval '5 minutes'
  from public.payment_accounts where store_id = tests.fx('store_b');
select is(pg_temp.st('payments.events'), 'ok:ok', 'evento reciente sin procesar: ok');
update public.payment_events set processing_error = 'boom' where provider_event_id = 'evt_mm12_1';
select is(pg_temp.st('payments.events'), 'degraded:events_processing_failed', 'evento con error de proceso: degraded');
update public.payment_events set received_at = now() - interval '61 minutes' where provider_event_id = 'evt_mm12_1';
select is(pg_temp.st('payments.events'), 'fail:events_unprocessed_1h', 'evento sin procesar de hace 1 h: fail');

select tests.set_fx('order_b', tests.order(tests.fx('store_b')));
insert into public.payments (store_id, order_id, payment_account_id, provider, amount, currency, idempotency_key,
                             status, provider_checkout_id, created_at)
select tests.fx('store_b'), tests.fx('order_b'), id, 'fake', 100, 'MXN', 'pago-mm12-0000001', 'pending', 'cs_prueba',
       now() - interval '1 hour'
  from public.payment_accounts where store_id = tests.fx('store_b');
select is(pg_temp.st('payments.pending'), 'ok:ok', 'pago pendiente de hace 1 h: ok');
select tests.set_fx('order_b2', tests.order(tests.fx('store_b')));
insert into public.payments (store_id, order_id, payment_account_id, provider, amount, currency, idempotency_key,
                             status, provider_checkout_id, created_at)
select tests.fx('store_b'), tests.fx('order_b2'), id, 'fake', 100, 'MXN', 'pago-mm12-0000002', 'pending', 'cs_prueba2',
       now() - interval '121 minutes'
  from public.payment_accounts where store_id = tests.fx('store_b');
select is(pg_temp.st('payments.pending'), 'degraded:payments_pending_2h', 'pago pendiente de hace 2 h: degraded');

-- MM-014 A.1: recién instalado, sin latido todavía es ok (periodo de gracia; ver 172).
select is(pg_temp.st('heartbeat.data.retention'), 'ok:heartbeat_pending', 'tarea diaria sin latido, recién instalado: ok');
select system.ops_heartbeat('data.retention', true, null, 1);
select is(pg_temp.st('heartbeat.data.retention'), 'ok:ok', 'tarea diaria con ok reciente: ok');
update system.ops_heartbeats set last_ok_at = now() - interval '37 hours' where task = 'data.retention';
select is(pg_temp.st('heartbeat.data.retention'), 'degraded:heartbeat_stale_36h', 'sin ok en 37 h: degraded');
update system.ops_heartbeats set last_ok_at = now() - interval '73 hours' where task = 'data.retention';
select is(pg_temp.st('heartbeat.data.retention'), 'fail:heartbeat_stale_72h', 'sin ok en 73 h: fail');
select system.ops_heartbeat('webhooks.purge', false, 'x', 0);
select is(pg_temp.st('heartbeat.webhooks.purge'), 'fail:heartbeat_stale_72h', 'corrió pero nunca con éxito: fail');

-- ------------------------------------------------ 4. Resumen de la plataforma
select tests.login('owner_a');
select is(pg_temp.err('select public.platform_ops_snapshot()'),
          pg_temp.err('select count(*) from public.platform_store_overview()'),
          'quien no es de la plataforma recibe el mismo error que en platform_store_overview');
select tests.logout();

select tests.login('padmin');
create temp table snap as select public.platform_ops_snapshot() as s;
select tests.logout();
select ok((select s ?& array['checks', 'jobs', 'webhook_deliveries', 'payment_events', 'payments', 'heartbeats'] from snap),
          'el resumen trae todas las secciones');
select is((select (s #>> '{jobs,by_status,dead_24h}')::int from snap), 1, 'cuenta los jobs muertos de 24 h');
select is((select (s #>> '{payments,pending_over_30m}')::int from snap), 2, 'cuenta los pagos pendientes de más de 30 min');
select is((select (s #>> '{payment_events,processing_failed}')::int from snap), 1, 'cuenta el evento con error');
select is((select (s #>> '{webhook_deliveries,pending}')::int from snap), 1, 'cuenta la entrega pendiente');
select ok((select s::text !~ '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' from snap),
          'el resumen no contiene ningún id (uuid) de tienda, pedido, pago ni cliente');

-- ------------------------------------------------ 5. Alertas deduplicadas
select is((select count(*)::int from system.ops_alerts_evaluate(true) a where a.event = 'ops.check_failed'
            and a.check_name = 'payments.events'), 1, 'un chequeo en fallo registra ops.check_failed');
select is((select count(*)::int from system.ops_alerts_evaluate(true) a where a.check_name = 'payments.events'), 0,
          'la misma hora no se repite');
select is((select count(*)::int from system.ops_alerts_evaluate(false)), 0,
          'sin forzar, no corre otra vez antes de 15 min');
select is((select count(*)::int from audit.security_events
            where type = 'ops.check_failed' and metadata ->> 'check' = 'payments.events'
              and severity = 'critical' and store_id is null), 1,
          'el evento de seguridad es único, crítico y sin tienda');
update public.payment_events set processed_at = now(), processing_error = null where provider_event_id = 'evt_mm12_1';
select is((select a.event from system.ops_alerts_evaluate(true) a where a.check_name = 'payments.events'),
          'ops.check_recovered', 'al sanar registra ops.check_recovered');

select * from finish();
rollback;
