-- =============================================================================
-- MM-014 A: correcciones de la observabilidad de MM-012.
--
--   * A.1 Periodo de gracia de los latidos. system.ops_meta guarda cuándo se
--     instaló esta migración. Una tarea diaria SIN ningún latido:
--       < 36 h desde la instalación → ok        (heartbeat_pending)
--       36–72 h                     → degraded  (heartbeat_missing)
--       > 72 h                      → fail      (heartbeat_missing_72h)
--     Con latido, las reglas de MM-012 no cambian. jobs.runner sin latido y sin
--     trabajo pendiente sigue en ok, ahora con heartbeat_pending.
--   * A.3 system.ops_heartbeat conserva un código también cuando la corrida fue
--     ok (el ejecutor registra jobs_retried).
--   * A.2 system.store_feature_enabled(p_key, p_store_id): solo system_worker,
--     lista fija de claves (real_payment_fees). La usa el webhook de Stripe para
--     no consultar la comisión cuando la tienda tiene la función apagada.
--   * A.6 platform_ops_snapshot agrega succeeded_payments_30d_without_real_fee
--     (sin filtrar por el interruptor; nunca ids de tienda).
--
-- Reversa: scripts/ops/reversa/20261218000100_ops_fixes.reversa.sql
-- =============================================================================

-- ------------------------------------------------ A.1 Referencia de la instalación
create table system.ops_meta (
  id           boolean primary key default true check (id),
  installed_at timestamptz not null default now()
);
alter table system.ops_meta enable row level security;
alter table system.ops_meta force row level security;
revoke all on system.ops_meta from public, anon, authenticated, service_role;
insert into system.ops_meta (id) values (true);

create or replace function system.ops_health()
returns table ("check" text, status text, detail_code text)
language sql
stable
security definer
set search_path = ''
as $$
  with
  jobs_overdue as (
    select extract(epoch from now() - min(j.run_after)) / 60 as minutes
      from system.jobs j where j.status = 'queued' and j.run_after < now()
  ),
  runner as (
    select h.last_run_at from system.ops_heartbeats h where h.task = 'jobs.runner'
  ),
  daily(task) as (values ('data.retention'), ('plan_features.reconcile'), ('webhooks.purge')),
  -- MM-014 A.1: antes de su primera corrida, una tarea diaria no es una falla.
  installed as (
    select now() - coalesce((select m.installed_at from system.ops_meta m), now()) as since
  )
  select 'jobs.overdue',
         case when o.minutes > 60 then 'fail' when o.minutes > 15 then 'degraded' else 'ok' end,
         case when o.minutes > 60 then 'jobs_overdue_60m' when o.minutes > 15 then 'jobs_overdue_15m' else 'ok' end
    from jobs_overdue o
  union all
  select 'jobs.dead',
         case when d then 'degraded' else 'ok' end,
         case when d then 'jobs_dead_24h' else 'ok' end
    from (select exists (select 1 from system.jobs j
                          where j.status = 'dead' and j.finished_at > now() - interval '24 hours') as d) x
  union all
  select 'webhooks.overdue',
         case when d then 'degraded' else 'ok' end,
         case when d then 'deliveries_overdue_30m' else 'ok' end
    from (select exists (select 1 from public.webhook_deliveries w
                          where w.status in ('pending', 'failed')
                            and w.next_attempt_at < now() - interval '30 minutes') as d) x
  union all
  select 'payments.events',
         case when stale then 'fail' when failed then 'degraded' else 'ok' end,
         case when stale then 'events_unprocessed_1h' when failed then 'events_processing_failed' else 'ok' end
    from (select exists (select 1 from public.payment_events e
                          where e.processed_at is null and e.received_at < now() - interval '1 hour') as stale,
                 exists (select 1 from public.payment_events e
                          where e.processed_at is null and e.processing_error is not null) as failed) x
  union all
  select 'payments.pending',
         case when d then 'degraded' else 'ok' end,
         case when d then 'payments_pending_2h' else 'ok' end
    from (select exists (select 1 from public.payments p
                          where p.status = 'pending' and p.provider <> 'manual'
                            and p.provider_checkout_id is not null
                            and p.created_at < now() - interval '2 hours') as d) x
  union all
  select 'heartbeat.' || t.task,
         case when h.task is null then
                case when i.since < interval '36 hours' then 'ok'
                     when i.since < interval '72 hours' then 'degraded'
                     else 'fail' end
              when h.last_ok_at is null or h.last_ok_at < now() - interval '72 hours' then 'fail'
              when h.last_ok_at < now() - interval '36 hours' then 'degraded'
              else 'ok' end,
         case when h.task is null then
                case when i.since < interval '36 hours' then 'heartbeat_pending'
                     when i.since < interval '72 hours' then 'heartbeat_missing'
                     else 'heartbeat_missing_72h' end
              when h.last_ok_at is null or h.last_ok_at < now() - interval '72 hours' then 'heartbeat_stale_72h'
              when h.last_ok_at < now() - interval '36 hours' then 'heartbeat_stale_36h'
              else 'ok' end
    from daily t
    cross join installed i
    left join system.ops_heartbeats h on h.task = t.task
  union all
  select 'jobs.runner',
         case when pending and stale then 'fail' else 'ok' end,
         case when pending and stale then 'runner_stale_10m'
              when never then 'heartbeat_pending'
              else 'ok' end
    from (select exists (select 1 from system.jobs j
                          where j.status = 'queued' and j.run_after < now() - interval '10 minutes') as pending,
                 not exists (select 1 from runner) as never,
                 coalesce((select r.last_run_at < now() - interval '10 minutes' from runner r), true) as stale) x
$$;
revoke all on function system.ops_health() from public;
grant execute on function system.ops_health() to system_worker;

-- ------------------------------------------------ A.3 Código informativo en corridas ok
create or replace function system.ops_heartbeat(p_task text, p_ok boolean, p_error_code text, p_count integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ok    boolean := coalesce(p_ok, false);
  v_code  text;
  v_count integer := case when p_count is null then null else greatest(p_count, 0) end;
begin
  if p_task is null or p_task not in ('data.retention', 'plan_features.reconcile', 'webhooks.purge',
                                      'payments.reconcile', 'webhooks.deliver', 'jobs.runner') then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'task';
  end if;
  -- MM-014 A.3: una corrida ok puede traer un código informativo (jobs_retried).
  if p_error_code is null then
    v_code := null;
  elsif p_error_code ~ '^[a-z0-9_.-]{1,40}$' then
    v_code := p_error_code;
  else
    v_code := 'invalid';
  end if;

  insert into system.ops_heartbeats as h (task, last_run_at, last_ok_at, last_error_code, last_count, runs, failures)
  values (p_task, now(), case when v_ok then now() end, v_code, v_count, 1, case when v_ok then 0 else 1 end)
  on conflict (task) do update
     set last_run_at     = now(),
         last_ok_at      = case when v_ok then now() else h.last_ok_at end,
         last_error_code = v_code,
         last_count      = v_count,
         runs            = h.runs + 1,
         failures        = h.failures + case when v_ok then 0 else 1 end;
end
$$;
revoke all on function system.ops_heartbeat(text, boolean, text, integer) from public;
grant execute on function system.ops_heartbeat(text, boolean, text, integer) to system_worker;

-- ------------------------------------------------ A.2 Interruptor para el trabajador
create function system.store_feature_enabled(p_key text, p_store_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_key is null or p_key not in ('real_payment_fees') then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'key';
  end if;
  if p_store_id is null then
    return false;
  end if;
  return coalesce(app.flag_enabled(p_key, p_store_id), false);
end
$$;
revoke all on function system.store_feature_enabled(text, uuid) from public;
grant execute on function system.store_feature_enabled(text, uuid) to system_worker;

-- ------------------------------------------------ A.6 Contador sin filtrar
create or replace function public.platform_ops_snapshot()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_platform_role(array['platform_owner', 'platform_admin']);
  return jsonb_build_object(
    'generated_at', now(),
    'checks', (select coalesce(jsonb_agg(jsonb_build_object('check', h."check", 'status', h.status,
                                                            'detail_code', h.detail_code) order by h."check"), '[]')
                 from system.ops_health() h),
    'jobs', jsonb_build_object(
      'by_status', (select jsonb_build_object(
                      'pending',  count(*) filter (where j.status = 'queued' and j.attempts = 0),
                      'failed',   count(*) filter (where j.status = 'queued' and j.attempts > 0),
                      'running',  count(*) filter (where j.status = 'running'),
                      'dead_24h', count(*) filter (where j.status = 'dead'))
                      from system.jobs j
                     where j.status in ('queued', 'running')
                        or (j.status = 'dead' and j.finished_at > now() - interval '24 hours')),
      'by_type', (select coalesce(jsonb_object_agg(t.type, t.n), '{}')
                    from (select j.type, count(*) as n from system.jobs j
                           where j.status in ('queued', 'running')
                              or (j.status = 'dead' and j.finished_at > now() - interval '24 hours')
                           group by j.type) t),
      'oldest_overdue_seconds', (select floor(extract(epoch from now() - min(j.run_after)))::bigint
                                   from system.jobs j where j.status = 'queued' and j.run_after < now())),
    'webhook_deliveries', jsonb_build_object(
      'pending', (select count(*) from public.webhook_deliveries w where w.status = 'pending'),
      'failed',  (select count(*) from public.webhook_deliveries w where w.status = 'failed'),
      'dead',    (select count(*) from public.webhook_deliveries w where w.status = 'dead'),
      'oldest_overdue_seconds', (select floor(extract(epoch from now() - min(w.next_attempt_at)))::bigint
                                   from public.webhook_deliveries w
                                  where w.status in ('pending', 'failed') and w.next_attempt_at < now())),
    'payment_events', jsonb_build_object(
      'unprocessed',       (select count(*) from public.payment_events e where e.processed_at is null),
      'processing_failed', (select count(*) from public.payment_events e
                             where e.processed_at is null and e.processing_error is not null),
      'oldest_unprocessed_seconds', (select floor(extract(epoch from now() - min(e.received_at)))::bigint
                                       from public.payment_events e where e.processed_at is null)),
    'payments', jsonb_build_object(
      'pending_over_30m', (select count(*) from public.payments p
                            where p.status = 'pending' and p.provider <> 'manual'
                              and p.provider_checkout_id is not null
                              and p.created_at < now() - interval '30 minutes'),
      'payments_without_real_fee',
        (select count(*) from public.payments p
          where p.status = 'succeeded' and p.provider <> 'manual'
            and p.created_at > now() - interval '30 days'
            and app.flag_enabled('real_payment_fees', p.store_id)
            and not exists (select 1 from public.payment_processor_fees f
                             where f.store_id = p.store_id and f.payment_id = p.id)),
      -- MM-014 A.6: el mismo conteo sin filtrar por el interruptor (todas las tiendas).
      'succeeded_payments_30d_without_real_fee',
        (select count(*) from public.payments p
          where p.status = 'succeeded' and p.provider <> 'manual'
            and p.created_at > now() - interval '30 days'
            and not exists (select 1 from public.payment_processor_fees f
                             where f.store_id = p.store_id and f.payment_id = p.id))),
    'heartbeats', (select coalesce(jsonb_agg(jsonb_build_object(
                      'task', h.task, 'runs', h.runs, 'failures', h.failures, 'last_count', h.last_count,
                      'last_error_code', h.last_error_code,
                      'last_run_seconds', floor(extract(epoch from now() - h.last_run_at))::bigint,
                      'last_ok_seconds', floor(extract(epoch from now() - h.last_ok_at))::bigint)
                      order by h.task), '[]')
                     from system.ops_heartbeats h));
end
$$;
revoke all on function public.platform_ops_snapshot() from public;
grant execute on function public.platform_ops_snapshot() to authenticated;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$ select '20261218000100'::text $$;
