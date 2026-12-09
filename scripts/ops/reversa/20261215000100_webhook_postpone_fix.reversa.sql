-- =============================================================================
-- Reversa de 20261215000100_webhook_postpone_fix.sql (MM-011 Parte A.1).
-- 2026-12-15.
--
-- SIN PÉRDIDA DE DATOS: solo devuelve system.webhook_delivery_postpone a su
-- definición de 20261213000100 (reprograma aunque public_api esté apagado o el
-- destino pausado). Deja public.app_schema_version() EXACTA a 20261214000100.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261215000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261215000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

create or replace function system.webhook_delivery_postpone(p_delivery_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid;
begin
  update public.webhook_deliveries
     set next_attempt_at = now() + interval '15 minutes'
   where id = p_delivery_id and status in ('pending', 'failed')
  returning store_id into v_store;
  if v_store is null then
    return false;
  end if;
  perform app.enqueue_job('webhook.deliver', jsonb_build_object('delivery_id', p_delivery_id), v_store,
                          'webhook.deliver:' || p_delivery_id || ':postpone:'
                            || floor(extract(epoch from now()) / 900)::bigint,
                          now() + interval '15 minutes', 3);
  return true;
end
$$;
revoke all on function system.webhook_delivery_postpone(uuid) from public;
grant execute on function system.webhook_delivery_postpone(uuid) to system_worker;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261214000100'::text
$$;
