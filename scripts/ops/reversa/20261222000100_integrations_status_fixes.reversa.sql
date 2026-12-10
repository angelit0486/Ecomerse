-- =============================================================================
-- Reversa de 20261222000100_integrations_status_fixes.sql (MM-018 A.1).
-- 2026-12-22.
--
-- SIN PÉRDIDA DE DATOS: solo restaura public.integrations_status como estaba en
-- 20261221000200 (vencidas sin filtrar por destino activo ni por 7 días). No hay
-- tablas nuevas. Deja public.app_schema_version() EXACTA a 20261221000200.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261222000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261222000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

create or replace function public.integrations_status(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_payments jsonb;
  v_api      jsonb;
begin
  perform app.require_store_permission(p_store_id, 'store.read');

  if app.has_store_permission(p_store_id, 'payments.manage') then
    select jsonb_build_object('accounts', coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id,
             'provider', a.provider,
             'mode', a.mode,
             'status', a.status,
             'display_name', a.display_name,
             'last_event_at', e.last_event_at,
             'events_unprocessed', coalesce(e.unprocessed, 0),
             'events_failed', coalesce(e.failed, 0),
             'oldest_unprocessed_seconds', e.oldest_unprocessed_seconds)
             order by a.created_at, a.id), '[]'::jsonb))
      into v_payments
      from (select pa.id, pa.provider, pa.mode, pa.status, pa.display_name, pa.created_at
              from public.payment_accounts pa
             where pa.store_id = p_store_id
             order by pa.created_at, pa.id
             limit 10) a
      left join lateral (
        select max(pe.received_at) as last_event_at,
               (count(*) filter (where pe.processed_at is null))::integer as unprocessed,
               (count(*) filter (where pe.processed_at is null
                                   and pe.processing_error is not null))::integer as failed,
               floor(extract(epoch from now() - min(pe.received_at)
                                         filter (where pe.processed_at is null)))::bigint
                 as oldest_unprocessed_seconds
          from public.payment_events pe
         where pe.store_id = p_store_id and pe.payment_account_id = a.id
      ) e on true;
  end if;

  if app.has_store_permission(p_store_id, 'store.update')
     and app.flag_enabled('public_api', p_store_id) then
    select jsonb_build_object(
             'keys_active', count(*) filter (where k.revoked_at is null),
             'keys_revoked', count(*) filter (where k.revoked_at is not null),
             'keys_never_used', count(*) filter (where k.revoked_at is null and k.last_used_at is null),
             'last_key_used_at', max(k.last_used_at))
      into v_api
      from public.store_api_keys k
     where k.store_id = p_store_id;

    v_api := v_api || (
      select jsonb_build_object(
               'endpoints_active', count(*) filter (where w.active),
               'endpoints_inactive', count(*) filter (where not w.active))
        from public.webhook_endpoints w
       where w.store_id = p_store_id);

    v_api := v_api || (
      select jsonb_build_object(
               'deliveries_7d', jsonb_build_object(
                 'delivered', count(*) filter (where d.status = 'delivered'),
                 'pending', count(*) filter (where d.status = 'pending'),
                 'failed', count(*) filter (where d.status = 'failed'),
                 'dead', count(*) filter (where d.status = 'dead')))
        from public.webhook_deliveries d
       where d.store_id = p_store_id and d.created_at >= now() - interval '7 days');

    v_api := v_api || (
      select jsonb_build_object('deliveries_overdue', count(*))
        from public.webhook_deliveries d
       where d.store_id = p_store_id
         and d.status in ('pending', 'failed')
         and d.next_attempt_at < now() - interval '15 minutes');

    v_api := v_api || (
      select jsonb_build_object('last_delivered_at', max(d.delivered_at))
        from public.webhook_deliveries d
       where d.store_id = p_store_id and d.status = 'delivered');
  end if;

  return jsonb_build_object('payments', v_payments, 'api', v_api);
end
$$;
revoke all on function public.integrations_status(uuid) from public;
grant execute on function public.integrations_status(uuid) to authenticated;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261221000200'::text
$$;
