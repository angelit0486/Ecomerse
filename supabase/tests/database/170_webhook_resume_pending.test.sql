-- =============================================================================
-- Entregas de webhook detenidas (MM-013 A.1, 20261217000100): reactivar el
-- destino o el ajuste diario (system.webhook_deliveries_resume) las reencolan
-- una sola vez; nunca con el interruptor apagado o el destino pausado; nunca
-- tocan la entrega; tope de 500; otra tienda no se afecta.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(24);

select tests.create_user('owner', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
-- Las funciones se venden por plan (MM-010): la prueba les da el plan.
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, 'api_access', true, 'Prueba MM-013'
  from public.stores s where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
grant execute on all functions in schema tests to authenticated;

select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'public_api', true);
select tests.set_fx('ep_a', public.webhook_endpoint_create(tests.fx('store_a'), gen_random_uuid(),
       'https://hooks.example.test/a', '{order.paid}', 'v1.iv.tag.ct'));
select tests.logout();
select tests.login('owner_b');
select public.store_set_feature(tests.fx('store_b'), 'public_api', true);
select tests.set_fx('ep_b', public.webhook_endpoint_create(tests.fx('store_b'), gen_random_uuid(),
       'https://hooks.example.test/b', '{order.paid}', 'v1.iv.tag.ct'));
select tests.logout();

create function tests.wr_delivery(p_store text, p_ep text, p_status text default 'pending')
returns uuid language sql as $$
  insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload, status, attempts, next_attempt_at)
  values (tests.fx(p_store), tests.fx(p_ep), gen_random_uuid(), 'order.paid', '{}', p_status, 2,
          now() - interval '1 hour')
  returning id $$;
create function tests.wr_jobs(p_delivery uuid) returns bigint language sql as $$
  select count(*) from system.jobs j
   where j.type = 'webhook.deliver' and j.payload ->> 'delivery_id' = p_delivery::text
     and j.status in ('queued', 'running') $$;

-- Privilegios ----------------------------------------------------------------
select ok(has_function_privilege('system_worker', 'system.webhook_deliveries_resume(integer)', 'execute'),
          'system_worker puede reencolar');
select ok(not has_function_privilege('authenticated', 'system.webhook_deliveries_resume(integer)', 'execute')
          and not has_function_privilege('anon', 'system.webhook_deliveries_resume(integer)', 'execute')
          and not has_function_privilege('service_role', 'system.webhook_deliveries_resume(integer)', 'execute'),
          'nadie más puede reencolar');
select ok(not has_function_privilege('authenticated', 'app.webhook_resume_deliveries(uuid, uuid, integer)', 'execute')
          and not has_function_privilege('system_worker', 'app.webhook_resume_deliveries(uuid, uuid, integer)', 'execute'),
          'la función interna no tiene grants');

-- Destino pausado: postpone no reprograma y la entrega queda detenida ---------
select tests.login('owner');
select public.webhook_endpoint_set_active(tests.fx('store_a'), tests.fx('ep_a'), false);
select tests.logout();
select tests.set_fx('d1', tests.wr_delivery('store_a', 'ep_a'));
select tests.set_fx('d5', tests.wr_delivery('store_b', 'ep_b'));
select is(system.webhook_delivery_postpone(tests.fx('d1')), false, 'destino pausado: postpone da false');
select is(tests.wr_jobs(tests.fx('d1')), 0::bigint, 'y la entrega queda sin job');
select is(system.webhook_deliveries_resume(), 1, 'el ajuste diario solo toma la de la otra tienda (destino activo)');
select is(tests.wr_jobs(tests.fx('d1')), 0::bigint, 'destino pausado: no se reencola');
select is(tests.wr_jobs(tests.fx('d5')), 1::bigint, 'la de la otra tienda sí');

-- Reactivar el destino la reencola en el acto, una vez ------------------------
select tests.login('owner');
select public.webhook_endpoint_set_active(tests.fx('store_a'), tests.fx('ep_a'), true);
select tests.logout();
select is(tests.wr_jobs(tests.fx('d1')), 1::bigint, 'reactivar el destino reencola su entrega detenida');
select is(tests.wr_jobs(tests.fx('d5')), 1::bigint, 'reactivar un destino no toca otra tienda');
select is(system.webhook_deliveries_resume(), 0, 'llamar al ajuste después no duplica');
select is(system.webhook_deliveries_resume(), 0, 'ni una segunda vez');
select is(tests.wr_jobs(tests.fx('d1')), 1::bigint, 'sigue habiendo un solo job');
select is((select row(status, attempts) from public.webhook_deliveries where id = tests.fx('d1')),
          row('pending'::text, 2), 'la entrega no se modifica (ni status ni attempts)');
select is((select next_attempt_at < now() from public.webhook_deliveries where id = tests.fx('d1')),
          true, 'ni su próximo intento');

-- Entrega con un job ya en cola: no se duplica --------------------------------
select tests.set_fx('d3', tests.wr_delivery('store_a', 'ep_a', 'failed'));
select app.enqueue_job('webhook.deliver', jsonb_build_object('delivery_id', tests.fx('d3')),
                       tests.fx('store_a'), 'prueba-d3', now() + interval '1 hour', 3);
select is(system.webhook_deliveries_resume(), 0, 'una entrega con job en cola no se reencola');
select is(tests.wr_jobs(tests.fx('d3')), 1::bigint, 'sigue con su único job');

-- Interruptor apagado: no se reencola; al encenderlo, sí (MM-015: al encender) ---
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'public_api', false);
select tests.logout();
select tests.set_fx('d4', tests.wr_delivery('store_a', 'ep_a'));
select is(system.webhook_delivery_postpone(tests.fx('d4')), false, 'interruptor apagado: postpone da false');
select is(system.webhook_deliveries_resume(), 0, 'interruptor apagado: no se reencola');
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'public_api', true);
select tests.logout();
-- MM-015 A.2: encender `public_api` ya la reencoló; el ajuste diario no la duplica.
select is(system.webhook_deliveries_resume(), 0, 'al encender, store_set_feature ya la reencoló; el ajuste diario no duplica');
select is(tests.wr_jobs(tests.fx('d4')), 1::bigint, 'una vez');

-- Tope de 500 por llamada -----------------------------------------------------
select tests.wr_delivery('store_b', 'ep_b') from generate_series(1, 520);
select is(system.webhook_deliveries_resume(5000), 500, 'tope de 500 por llamada');
select is(system.webhook_deliveries_resume(), 20, 'la siguiente llamada toma el resto');
select is(system.webhook_deliveries_resume(), 0, 'y luego no queda nada');

select * from finish();
rollback;
