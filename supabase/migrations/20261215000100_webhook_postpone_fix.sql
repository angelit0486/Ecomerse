-- =============================================================================
-- MM-011 Parte A.1: la reprogramación de entregas sin clave de cifrado no es sin
-- fin. 2026-12-15.
--
-- `system.webhook_delivery_postpone` (misma firma, 20261213000100) ahora solo
-- reprograma si `public_api` sigue encendido para la tienda y el destino está
-- activo. Si no, devuelve false y no encola nada: la entrega queda `pending` y
-- la reactiva el reintento manual (`public.webhook_delivery_retry`). Sin tablas
-- nuevas ni cambios de datos.
--
-- Reversa: scripts/ops/reversa/20261215000100_webhook_postpone_fix.reversa.sql
-- (vuelve a la definición anterior).
-- =============================================================================

create or replace function system.webhook_delivery_postpone(p_delivery_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid;
begin
  update public.webhook_deliveries d
     set next_attempt_at = now() + interval '15 minutes'
   where d.id = p_delivery_id and d.status in ('pending', 'failed')
     and app.flag_enabled('public_api', d.store_id)
     and exists (select 1 from public.webhook_endpoints e
                  where e.id = d.endpoint_id and e.store_id = d.store_id and e.active)
  returning d.store_id into v_store;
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
  select '20261215000100'::text
$$;
