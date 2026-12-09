-- =============================================================================
-- MM-012 B1: observabilidad de pagos, webhooks y jobs sin servicios externos.
--
--   * system.ops_heartbeats: un latido por tarea (lista fija), con corridas,
--     fallos, último ok y un código de error saneado. Sin datos de tiendas.
--   * system.ops_heartbeat(...): lo escribe el código (solo system_worker).
--   * system.ops_health(): reglas fijas → filas (check, status, detail_code).
--   * public.platform_ops_snapshot(): agregados de toda la plataforma para
--     /platform/salud (solo personal de la plataforma; nunca ids de tienda,
--     pedido ni cliente).
--   * system.ops_alerts_evaluate(): como mucho cada 15 min, registra
--     ops.check_failed (deduplicado por chequeo y hora) y ops.check_recovered
--     en audit.security_events, para que el propietario conecte su alerta.
--
-- Umbrales de ops_health (constantes de esta migración; propuesta ajustable):
--   jobs.overdue        job en cola vencido > 15 min → degraded, > 60 min → fail
--   jobs.dead           algún job muerto en las últimas 24 h → degraded
--   webhooks.overdue    entrega pendiente/fallida vencida > 30 min → degraded
--   payments.events     evento con error de proceso → degraded;
--                       evento sin procesar de hace > 1 h → fail
--   payments.pending    pago pendiente con referencia del proveedor > 2 h → degraded
--   heartbeat.<tarea>   tareas diarias sin ok en 36 h → degraded, 72 h → fail;
--                       sin ningún latido todavía → degraded (heartbeat_missing)
--   jobs.runner         sin latido en 10 min con jobs vencidos > 10 min → fail
--
-- Reversa: scripts/ops/reversa/20261216000200_ops_observability.reversa.sql
-- (borra solo lo nuevo de esta migración).
-- =============================================================================

-- ------------------------------------------------ 1. Latidos
create table system.ops_heartbeats (
  task            text primary key
                  check (task in ('data.retention', 'plan_features.reconcile', 'webhooks.purge',
                                  'payments.reconcile', 'webhooks.deliver', 'jobs.runner')),
  last_run_at     timestamptz not null,
  last_ok_at      timestamptz,
  last_error_code text check (last_error_code is null or last_error_code ~ '^[a-z0-9_.-]{1,40}$'),
  last_count      integer check (last_count is null or last_count >= 0),
  runs            bigint not null default 0 check (runs >= 0),
  failures        bigint not null default 0 check (failures >= 0)
);
alter table system.ops_heartbeats enable row level security;
alter table system.ops_heartbeats force row level security;
revoke all on system.ops_heartbeats from public, anon, authenticated, service_role;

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
  if v_ok or p_error_code is null then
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

-- ------------------------------------------------ 2. Índices que piden las lecturas
create index if not exists webhook_deliveries_due_idx
  on public.webhook_deliveries (next_attempt_at) where status in ('pending', 'failed');
create index if not exists payments_succeeded_created_idx
  on public.payments (created_at) where status = 'succeeded';

-- ------------------------------------------------ 3. Reglas de salud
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
  daily(task) as (values ('data.retention'), ('plan_features.reconcile'), ('webhooks.purge'))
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
         case when h.task is null then 'degraded'
              when h.last_ok_at is null or h.last_ok_at < now() - interval '72 hours' then 'fail'
              when h.last_ok_at < now() - interval '36 hours' then 'degraded'
              else 'ok' end,
         case when h.task is null then 'heartbeat_missing'
              when h.last_ok_at is null or h.last_ok_at < now() - interval '72 hours' then 'heartbeat_stale_72h'
              when h.last_ok_at < now() - interval '36 hours' then 'heartbeat_stale_36h'
              else 'ok' end
    from daily t left join system.ops_heartbeats h on h.task = t.task
  union all
  select 'jobs.runner',
         case when pending and stale then 'fail' else 'ok' end,
         case when pending and stale then 'runner_stale_10m' else 'ok' end
    from (select exists (select 1 from system.jobs j
                          where j.status = 'queued' and j.run_after < now() - interval '10 minutes') as pending,
                 coalesce((select r.last_run_at < now() - interval '10 minutes' from runner r), true) as stale) x
$$;
revoke all on function system.ops_health() from public;
grant execute on function system.ops_health() to system_worker;

-- ------------------------------------------------ 4. Resumen para la plataforma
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

-- ------------------------------------------------ 5. Alertas sin proveedor
create table system.ops_alert_state (
  check_name    text primary key check (check_name ~ '^[a-z][a-z0-9_.]{0,63}$'),
  status        text not null check (status in ('ok', 'degraded', 'fail')),
  since         timestamptz not null,
  alerted       boolean not null default false,
  last_alert_at timestamptz
);
alter table system.ops_alert_state enable row level security;
alter table system.ops_alert_state force row level security;
revoke all on system.ops_alert_state from public, anon, authenticated, service_role;

create table system.ops_alert_clock (
  id           boolean primary key default true check (id),
  last_eval_at timestamptz not null
);
alter table system.ops_alert_clock enable row level security;
alter table system.ops_alert_clock force row level security;
revoke all on system.ops_alert_clock from public, anon, authenticated, service_role;

-- Devuelve los eventos que registró en esta pasada (para el log del código).
-- Sin p_force, corre como mucho una vez cada 15 minutos.
create or replace function system.ops_alerts_evaluate(p_force boolean default false)
returns table (check_name text, event text, severity text, detail_code text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  r       record;
  s       system.ops_alert_state%rowtype;
  v_last  timestamptz;
  v_hour  timestamptz := date_trunc('hour', now());
begin
  insert into system.ops_alert_clock (id, last_eval_at) values (true, '-infinity')
  on conflict (id) do nothing;
  select c.last_eval_at into v_last from system.ops_alert_clock c where c.id for update;
  if not coalesce(p_force, false) and v_last > now() - interval '15 minutes' then
    return;
  end if;
  update system.ops_alert_clock set last_eval_at = now() where id;

  for r in select h."check" as name, h.status, h.detail_code from system.ops_health() h loop
    insert into system.ops_alert_state as a (check_name, status, since)
    values (r.name, r.status, now())
    on conflict on constraint ops_alert_state_pkey do update
       set status = excluded.status,
           since  = case when a.status = excluded.status then a.since else now() end
    returning a.* into s;

    if s.status = 'fail' or (s.status = 'degraded' and s.since <= now() - interval '2 hours') then
      if s.last_alert_at is null or s.last_alert_at < v_hour then
        perform system.record_security_event(
          'ops.check_failed', case when s.status = 'fail' then 'critical' else 'warning' end,
          null, null, null, null, null,
          jsonb_build_object('check', r.name, 'status', r.status, 'detail_code', r.detail_code));
        update system.ops_alert_state a set alerted = true, last_alert_at = now() where a.check_name = r.name;
        check_name := r.name; event := 'ops.check_failed';
        severity := case when s.status = 'fail' then 'critical' else 'warning' end;
        detail_code := r.detail_code;
        return next;
      end if;
    elsif s.status = 'ok' and s.alerted then
      perform system.record_security_event(
        'ops.check_recovered', 'info', null, null, null, null, null,
        jsonb_build_object('check', r.name, 'status', r.status));
      update system.ops_alert_state a set alerted = false where a.check_name = r.name;
      check_name := r.name; event := 'ops.check_recovered'; severity := 'info'; detail_code := 'ok';
      return next;
    end if;
  end loop;
end
$$;
revoke all on function system.ops_alerts_evaluate(boolean) from public;
grant execute on function system.ops_alerts_evaluate(boolean) to system_worker;

-- ------------------------------------------------ 6. Versión
create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$ select '20261216000200'::text $$;
