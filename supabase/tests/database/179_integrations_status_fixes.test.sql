-- =============================================================================
-- MM-018 A.1 (20261222000100): `deliveries_overdue` solo cuenta entregas vencidas
-- de destinos activos y de los últimos 7 días.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(5);

select tests.create_user('owner', 'owner@a.io');
select tests.create_tenant('a', 'owner');
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
values ('public_api', 'store', tests.fx('store_a'), true, app.store_toggle_reason())
on conflict (flag_key, scope, scope_id) do update set enabled = true;
grant execute on all functions in schema tests to authenticated;

with i as (insert into public.webhook_endpoints (store_id, url, events, secret_ciphertext, active)
  values (tests.fx('store_a'), 'https://hooks.example.test/a', '{order.paid}', 'v1.iv.tag.ct', true)
  returning id)
select tests.set_fx('ep', id) from i;

create function tests.f179_overdue() returns integer language plpgsql as $$
declare v integer;
begin
  perform tests.login('owner');
  v := (public.integrations_status(tests.fx('store_a')) -> 'api' ->> 'deliveries_overdue')::integer;
  perform tests.logout();
  return v;
end $$;

-- Una pendiente vencida hace 1 hora, creada hace 2 horas.
insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status,
                                       attempts, next_attempt_at, created_at)
values (tests.fx('store_a'), tests.fx('ep'), gen_random_uuid(), 'order.paid', '{}', 'pending', 1,
        now() - interval '1 hour', now() - interval '2 hours');

select is(tests.f179_overdue(), 1, 'destino activo: la entrega vencida cuenta');

update public.webhook_endpoints set active = false where id = tests.fx('ep');
select is(tests.f179_overdue(), 0, 'destino inactivo: la misma entrega ya no cuenta');

update public.webhook_endpoints set active = true where id = tests.fx('ep');
update public.webhook_deliveries set created_at = now() - interval '8 days'
 where endpoint_id = tests.fx('ep');
select is(tests.f179_overdue(), 0, 'vencida de hace más de 7 días: no cuenta');

-- Una fallida reciente del destino activo vuelve a contar.
insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status,
                                       attempts, next_attempt_at, created_at)
values (tests.fx('store_a'), tests.fx('ep'), gen_random_uuid(), 'order.paid', '{}', 'failed', 2,
        now() - interval '30 minutes', now() - interval '1 day');
select is(tests.f179_overdue(), 1, 'fallida reciente de destino activo: cuenta');

select is(public.app_schema_version(), '20261222000100', 'versión del esquema');

select * from finish();
rollback;
