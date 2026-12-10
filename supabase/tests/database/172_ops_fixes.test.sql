-- =============================================================================
-- MM-014 A (20261218000100): periodo de gracia de los latidos, código informativo
-- en corridas ok, interruptor para el trabajador y contador de pagos sin
-- comisión real en todas las tiendas.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(27);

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
create function pg_temp.installed_ago(p interval) returns void language sql as $$
  update system.ops_meta set installed_at = now() - p $$;

delete from system.jobs;
delete from system.ops_heartbeats;

-- ------------------------------------------------ 1. Esquema
select is(public.app_schema_version(), '20261219000100', 'versión del esquema');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'system.ops_meta'::regclass),
          'ops_meta: RLS habilitado y forzado');
select ok(not has_table_privilege('anon', 'system.ops_meta', 'select')
          and not has_table_privilege('authenticated', 'system.ops_meta', 'select')
          and not has_table_privilege('service_role', 'system.ops_meta', 'select')
          and not has_table_privilege('system_worker', 'system.ops_meta', 'select'),
          'ops_meta: sin grants de tabla');
select is((select count(*)::int from system.ops_meta), 1, 'ops_meta: una sola fila, creada por la migración');

-- ------------------------------------------------ 2. A.1 Periodo de gracia
select is(pg_temp.st('heartbeat.data.retention'), 'ok:heartbeat_pending', 'recién instalado, sin latido: ok');
select is(pg_temp.st('heartbeat.plan_features.reconcile'), 'ok:heartbeat_pending', 'ajuste por plan: ok');
select is(pg_temp.st('heartbeat.webhooks.purge'), 'ok:heartbeat_pending', 'purga: ok');
select is(pg_temp.st('jobs.runner'), 'ok:heartbeat_pending', 'ejecutor que nunca corrió y sin trabajo: ok');
select is((select count(*)::int from system.ops_alerts_evaluate(true) a where a.event = 'ops.check_failed'), 0,
          'recién instalado: ninguna alerta de latidos');
select pg_temp.installed_ago(interval '40 hours');
select is(pg_temp.st('heartbeat.data.retention'), 'degraded:heartbeat_missing', '40 h sin latido: degraded');
select pg_temp.installed_ago(interval '80 hours');
select is(pg_temp.st('heartbeat.data.retention'), 'fail:heartbeat_missing_72h', '80 h sin latido: fail');
select system.ops_heartbeat('data.retention', true, null, 3);
select is(pg_temp.st('heartbeat.data.retention'), 'ok:ok', 'con latido reciente: ok aunque la instalación sea vieja');
update system.ops_heartbeats set last_ok_at = now() - interval '37 hours' where task = 'data.retention';
select is(pg_temp.st('heartbeat.data.retention'), 'degraded:heartbeat_stale_36h', 'con latido: reglas de MM-012 sin cambio');
insert into system.jobs (type, run_after) values ('test.overdue', now() - interval '11 minutes');
select is(pg_temp.st('jobs.runner'), 'fail:runner_stale_10m', 'ejecutor sin latido y con trabajo vencido: fail igual que antes');
delete from system.jobs;
select pg_temp.installed_ago(interval '0 hours');

-- ------------------------------------------------ 3. A.3 Código informativo en corridas ok
select system.ops_heartbeat('jobs.runner', true, 'jobs_retried', 2);
select is((select last_error_code || ':' || (last_ok_at is not null)::text from system.ops_heartbeats
            where task = 'jobs.runner'), 'jobs_retried:true', 'ok con código: guarda el código y cuenta como ok');
select system.ops_heartbeat('jobs.runner', false, 'jobs_dead', 2);
select is((select last_error_code || ':' || failures::text from system.ops_heartbeats where task = 'jobs.runner'),
          'jobs_dead:1', 'jobs muertos: no ok, suma un fallo');
select system.ops_heartbeat('jobs.runner', true, 'Código Libre!', 1);
select is((select last_error_code from system.ops_heartbeats where task = 'jobs.runner'), 'invalid',
          'un código con forma libre se guarda como invalid también en ok');
select is(pg_temp.st('jobs.runner'), 'ok:ok', 'el ejecutor con latido reciente sigue ok');

-- ------------------------------------------------ 4. A.2 Interruptor para el trabajador
select tests.create_user('owner_a', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_user('padmin', 'padmin@pruva.test');
select tests.make_platform_staff('padmin', 'platform_admin');
select tests.create_tenant('a', 'owner_a');
select tests.create_tenant('b', 'owner_b');

select ok(has_function_privilege('system_worker', 'system.store_feature_enabled(text, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'system.store_feature_enabled(text, uuid)', 'execute')
          and not has_function_privilege('anon', 'system.store_feature_enabled(text, uuid)', 'execute')
          and not has_function_privilege('service_role', 'system.store_feature_enabled(text, uuid)', 'execute'),
          'store_feature_enabled: solo system_worker');
select is(system.store_feature_enabled('real_payment_fees', tests.fx('store_a')), false,
          'real_payment_fees apagado por defecto');
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
values ('real_payment_fees', 'store', tests.fx('store_a'), true, 'prueba MM-014');
select is(system.store_feature_enabled('real_payment_fees', tests.fx('store_a')), true, 'encendido en la tienda A');
select is(system.store_feature_enabled('real_payment_fees', tests.fx('store_b')), false,
          'aislamiento: la tienda B sigue apagada');
select is(pg_temp.err($$select system.store_feature_enabled('public_api', '00000000-0000-0000-0000-000000000000')$$),
          'validation_failed/key', 'solo claves de la lista fija');
select is(system.store_feature_enabled('real_payment_fees', null), false, 'sin tienda: false');

-- ------------------------------------------------ 5. A.6 Dos contadores en el resumen
insert into public.payment_accounts (store_id, provider, status, display_name)
values (tests.fx('store_a'), 'fake', 'active', 'A'), (tests.fx('store_b'), 'fake', 'active', 'B');
select tests.set_fx('order_a', tests.order(tests.fx('store_a')));
select tests.set_fx('order_b', tests.order(tests.fx('store_b')));
insert into public.payments (store_id, order_id, payment_account_id, provider, amount, currency, idempotency_key, status)
select a.store_id, case when a.store_id = tests.fx('store_a') then tests.fx('order_a') else tests.fx('order_b') end,
       a.id, 'fake', 1000, 'MXN', 'pago-mm14-' || left(a.store_id::text, 8), 'succeeded'
  from public.payment_accounts a where a.store_id in (tests.fx('store_a'), tests.fx('store_b'));
select tests.login('padmin');
create temp table snap as select public.platform_ops_snapshot() as s;
select tests.logout();
select cmp_ok((select (s #>> '{payments,succeeded_payments_30d_without_real_fee}')::int from snap)
              - (select (s #>> '{payments,payments_without_real_fee}')::int from snap), '>=', 1,
              'todas las tiendas cuentan al menos el pago de B, que tiene la función apagada');
select ok((select (s #>> '{payments,succeeded_payments_30d_without_real_fee}')::int >= 2 from snap),
          'el contador sin filtro incluye los pagos de A y de B');
select ok((select s::text !~ '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' from snap),
          'el resumen sigue sin ids');

select * from finish();
rollback;
