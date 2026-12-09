-- =============================================================================
-- Funciones que se venden por plan (MM-010 Parte B, 20261214000100).
-- Org A: plan sin las funciones. Org B: plan con api_access y advanced_analytics.
-- Org C: plan sin ellas, pero con un override de organización (regalo). Org D:
-- plan sin ellas, con un override de interruptor de la plataforma a favor.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;

-- ------------------------------------------------ 1. Ligas y versión
select is((select entitlement_key from public.feature_flags where key = 'public_api'), 'api_access',
          'public_api → api_access');
select is((select entitlement_key from public.feature_flags where key = 'real_payment_fees'), 'advanced_analytics',
          'real_payment_fees → advanced_analytics');
select is((select entitlement_key from public.feature_flags where key = 'profit_by_channel'), 'advanced_analytics',
          'profit_by_channel → advanced_analytics');
select is((select count(*)::int from public.feature_flags
            where store_toggle and entitlement_key is not null
              and key not in ('public_api', 'real_payment_fees', 'profit_by_channel')), 0,
          'ningún otro interruptor de tienda quedó ligado a un plan');
select is((select entitlement_key from public.feature_flags where key = 'profit_report'), null,
          'profit_report sigue sin plan');
select is((select entitlement_key from public.feature_flags where key = 'safety_margin'), null,
          'safety_margin sigue sin plan');
select is(public.app_schema_version(), '20261217000200', 'versión del esquema');

-- ------------------------------------------------ 2. Escenario
select tests.create_user('owner_a', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_user('owner_c', 'owner@c.io');
select tests.create_user('owner_d', 'owner@d.io');
select tests.create_user('viewer_a', 'viewer@a.io');
select tests.ensure_plan('mm10_basic');
select tests.ensure_plan('mm10_pro');
insert into public.plan_entitlements (plan_id, key, value_bool)
select p.id, k, true from public.plans p, unnest(array['api_access', 'advanced_analytics']) k
 where p.key = 'mm10_pro';
select tests.create_tenant('a', 'owner_a', 'mm10_basic');
select tests.create_tenant('b', 'owner_b', 'mm10_pro');
select tests.create_tenant('c', 'owner_c', 'mm10_basic');
select tests.create_tenant('d', 'owner_d', 'mm10_basic');
select tests.add_store_member('a', 'viewer_a', 'order_manager');
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select s.organization_id, 'advanced_analytics', true, 'Prueba MM-010: regalo de la plataforma'
  from public.stores s where s.id = tests.fx('store_c');
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select 'public_api', 'organization', s.organization_id, true, 'Prueba MM-010: la plataforma la regala'
  from public.stores s where s.id = tests.fx('store_d');
-- B empieza con todo apagado por la tienda (así deja la migración a quien ya tenía el plan).
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f, 'store', tests.fx('store_b'), false, app.store_toggle_reason()
  from unnest(array['public_api', 'real_payment_fees', 'profit_by_channel']) f;

-- ------------------------------------------------ 3. store_features: plan_required
select tests.login('owner_a');
select is((select plan_required from public.store_features(tests.fx('store_a')) where key = 'public_api'), true,
          'A sin api_access: public_api pide plan');
select is((select plan_required from public.store_features(tests.fx('store_a')) where key = 'real_payment_fees'), true,
          'A: real_payment_fees pide plan');
select is((select plan_required from public.store_features(tests.fx('store_a')) where key = 'profit_report'), false,
          'un interruptor sin plan (profit_report) no pide plan');
select is((select count(*)::int from public.store_features(tests.fx('store_a')) where enabled is null or locked is null),
          0, 'las columnas de antes siguen ahí');

-- ------------------------------------------------ 4. store_set_feature
select is(pg_temp.err(format('select public.store_set_feature(%L, %L, true)', tests.fx('store_a'), 'public_api')),
          'conflict/plan_required', 'A no enciende public_api sin el plan');
select is(pg_temp.err(format('select public.store_set_feature(%L, %L, true)', tests.fx('store_a'), 'real_payment_fees')),
          'conflict/plan_required', 'ni real_payment_fees');
select is(pg_temp.err(format('select public.store_set_feature(%L, %L, true)', tests.fx('store_a'), 'profit_by_channel')),
          'conflict/plan_required', 'ni profit_by_channel');
select is(public.store_set_feature(tests.fx('store_a'), 'public_api', false), false, 'apagar siempre se puede');
select is(public.store_set_feature(tests.fx('store_a'), 'profit_report', true), true,
          'profit_report (sin plan) se enciende como antes');
select tests.logout();

select is(app.flag_enabled('public_api', tests.fx('store_a')), false, 'y sigue apagada');

select tests.login('viewer_a');
select is(pg_temp.err(format('select public.store_set_feature(%L, %L, false)', tests.fx('store_a'), 'public_api')),
          'forbidden', 'sin store.update no se toca nada');
select tests.logout();

select tests.login('owner_b');
select is((select plan_required from public.store_features(tests.fx('store_b')) where key = 'public_api'), false,
          'B con el plan: no pide plan');
select is(public.store_set_feature(tests.fx('store_b'), 'public_api', true), true, 'B enciende public_api');
select is(public.store_set_feature(tests.fx('store_b'), 'profit_by_channel', true), true,
          'B enciende profit_by_channel');
select is(pg_temp.err(format('select public.store_set_feature(%L, %L, true)', tests.fx('store_a'), 'profit_report')),
          'forbidden', 'B no toca la tienda de A');
select tests.logout();

select tests.login('owner_c');
select is(public.store_set_feature(tests.fx('store_c'), 'real_payment_fees', true), true,
          'C con override de organización (entitlement) enciende');
select is(pg_temp.err(format('select public.store_set_feature(%L, %L, true)', tests.fx('store_c'), 'public_api')),
          'conflict/plan_required', 'pero solo lo que le regalaron');
select tests.logout();

select tests.login('owner_d');
select is(public.store_set_feature(tests.fx('store_d'), 'public_api', true), true,
          'D con override de interruptor de la plataforma enciende');
select tests.logout();

select is(app.flag_enabled('public_api', tests.fx('store_a')), false, 'A sigue sin la API: B no la afecta');

-- ------------------------------------------------ 5. Ajuste diario al bajar de plan
select ok(not has_function_privilege('authenticated', 'system.reconcile_plan_features(integer)', 'execute')
          and has_function_privilege('system_worker', 'system.reconcile_plan_features(integer)', 'execute'),
          'reconcile_plan_features: solo system_worker');

-- B pierde el plan; C pierde su regalo.
update public.subscriptions set plan_id = (select id from public.plans where key = 'mm10_basic')
 where organization_id = (select organization_id from public.stores where id = tests.fx('store_b'));
delete from public.organization_entitlement_overrides
 where organization_id = (select organization_id from public.stores where id = tests.fx('store_c'));

select is(system.reconcile_plan_features(500), 3, 'apaga las 3 que quedaron sin plan (2 de B, 1 de C)');
select is(system.reconcile_plan_features(500), 0, 'idempotente: la segunda corrida no hace nada');
select is(pg_temp.err('select system.reconcile_plan_features(0)'), 'validation_failed/limit', 'límite inválido');

select is(app.flag_enabled('public_api', tests.fx('store_b')), false, 'B ya no tiene la API');
select is(app.flag_enabled('real_payment_fees', tests.fx('store_c')), false, 'C ya no tiene la comisión real');
select is(app.flag_enabled('public_api', tests.fx('store_d')), true,
          'D conserva la suya: el regalo de la plataforma sigue');
select is(app.flag_enabled('profit_report', tests.fx('store_a')), true,
          'no toca interruptores sin plan (profit_report de A sigue encendido)');
select is((select count(*)::int from public.feature_flag_overrides
            where scope = 'store' and scope_id = tests.fx('store_b') and enabled), 0,
          'nunca enciende nada');
select is(app.platform_store_override('public_api', tests.fx('store_b')), false,
          'el apagado no queda como bloqueo: la tienda podrá encenderla al recuperar el plan');
select is((select count(*)::int from audit.audit_logs
            where action = 'store.feature_changed' and store_id = tests.fx('store_b')
              and after ->> 'reason' = 'plan' and (after ->> 'enabled')::boolean = false), 2,
          'audita cada apagado con la razón «plan»');

-- B recupera el plan: vuelve a poder encenderla.
update public.subscriptions set plan_id = (select id from public.plans where key = 'mm10_pro')
 where organization_id = (select organization_id from public.stores where id = tests.fx('store_b'));
select tests.login('owner_b');
select is(public.store_set_feature(tests.fx('store_b'), 'public_api', true), true,
          'con el plan de vuelta, B la enciende otra vez');
select tests.logout();

select * from finish();
rollback;
