-- =============================================================================
-- MM-012 A.1 (20261216000100): las funciones que se venden por plan nacen
-- apagadas también en tiendas nuevas, aunque el plan las incluya. La dueña las
-- enciende desde Funciones. Lo de la lista de la plataforma sigue naciendo
-- encendido y otra organización no se afecta.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(17);

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;

insert into public.platform_settings (key, value) values ('storefront.root_domain', '{"domain":"tiendas.test"}')
on conflict (key) do update set value = excluded.value;
-- Lista de la plataforma: profit_report y, a propósito, una función por plan.
insert into public.platform_settings (key, value)
values ('stores.default_features', '{"keys":["profit_report","real_payment_fees"]}')
on conflict (key) do update set value = excluded.value;

select tests.create_user('owner_a', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.ensure_plan('mm12_basic');
select tests.ensure_plan('mm12_pro');
insert into public.plan_entitlements (plan_id, key, value_bool)
select p.id, k, true from public.plans p, unnest(array['api_access', 'advanced_analytics']) k
 where p.key = 'mm12_pro';
select tests.create_tenant('a', 'owner_a', 'mm12_basic');
select tests.create_tenant('b', 'owner_b', 'mm12_pro');

create function tests.store_by_handle(p_handle text) returns uuid language sql security definer set search_path = '' as $$
  select id from public.stores where handle = p_handle $$;
create function tests.store_overrides(p_store uuid) returns text[] language sql security definer set search_path = '' as $$
  select coalesce(array_agg(o.flag_key || ':' || o.enabled::text || ':' ||
                            (o.reason = app.store_toggle_reason())::text order by o.flag_key), '{}')
    from public.feature_flag_overrides o where o.scope = 'store' and o.scope_id = p_store $$;
grant execute on all functions in schema tests to authenticated;

-- ------------------------------------------------ 1. Versión
select is(public.app_schema_version(), '20261218000200', 'versión del esquema');

-- Antes de crear nada: la tienda original de B (con el plan) resuelve encendido.
select is(app.flag_enabled('public_api', tests.fx('store_b')), true,
          'la tienda original de B resuelve public_api encendida por el plan');

-- ------------------------------------------------ 2. Tienda nueva con el plan
select tests.login('owner_b');
select is(public.org_create_store(tests.fx('org_b'), 'Pro dos', 'pro-dos') ->> 'hostname',
          'pro-dos.tiendas.test', 'B crea una tienda nueva');
select tests.logout();

select is(app.flag_enabled('public_api', tests.store_by_handle('pro-dos')), false,
          'nace con public_api apagada aunque el plan la incluya');
select is(app.flag_enabled('profit_by_channel', tests.store_by_handle('pro-dos')), false,
          'y con profit_by_channel apagada');
select is(app.flag_enabled('real_payment_fees', tests.store_by_handle('pro-dos')), true,
          'una función por plan que está en la lista de la plataforma sigue naciendo encendida');
select is(app.flag_enabled('profit_report', tests.store_by_handle('pro-dos')), true,
          'profit_report (lista de la plataforma, sin plan) nace encendida como antes');
select is(tests.store_overrides(tests.store_by_handle('pro-dos')),
          array['profit_by_channel:false:true', 'profit_report:true:true', 'public_api:false:true'],
          'los apagados quedan como decisión de la tienda; real_payment_fees ya resolvía encendida por el plan');

select tests.login('owner_b');
select is((select plan_required from public.store_features(tests.store_by_handle('pro-dos')) where key = 'public_api'),
          false, 'no pide plan: solo está apagada');
select is(public.store_set_feature(tests.store_by_handle('pro-dos'), 'public_api', true), true,
          'la dueña la enciende desde Funciones');
select tests.logout();
select is(app.flag_enabled('public_api', tests.store_by_handle('pro-dos')), true, 'y queda encendida');

-- ------------------------------------------------ 3. Tienda nueva sin el plan
select tests.login('owner_a');
select is(public.org_create_store(tests.fx('org_a'), 'Básica dos', 'basica-dos') ->> 'hostname',
          'basica-dos.tiendas.test', 'A crea una tienda nueva');
select is(pg_temp.err(format('select public.store_set_feature(%L, %L, true)',
                             tests.store_by_handle('basica-dos'), 'public_api')),
          'conflict/plan_required', 'sin el plan no se enciende (plan_required)');
select tests.logout();
select is(tests.store_overrides(tests.store_by_handle('basica-dos')),
          array['profit_report:true:true', 'real_payment_fees:true:true'],
          'sin el plan no hace falta apagar nada: no se escriben overrides de más');

-- ------------------------------------------------ 4. Aislamiento
select is(app.flag_enabled('public_api', tests.fx('store_b')), true,
          'la tienda original de B no cambia');
select is(app.flag_enabled('public_api', tests.fx('store_a')), false, 'la tienda de A tampoco');
select is((select count(*)::int from public.feature_flag_overrides
            where scope = 'store' and scope_id in (tests.fx('store_a'), tests.fx('store_b'))
              and flag_key in ('public_api', 'profit_by_channel', 'real_payment_fees')), 0,
          'crear tiendas no escribe overrides en tiendas existentes');

select * from finish();
rollback;
