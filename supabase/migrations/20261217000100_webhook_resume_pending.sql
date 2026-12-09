-- =============================================================================
-- MM-013 A.1: entregas de webhook detenidas.
--
-- Desde 20261215000100, si falta la clave de cifrado y `public_api` está
-- apagado o el destino está pausado, system.webhook_delivery_postpone devuelve
-- false y la entrega queda `pending` sin ningún job. Nada la reencolaba.
--
--   * app.webhook_resume_deliveries(store, endpoint, limit): interna (sin grants).
--     Encola UN job `webhook.deliver` por cada entrega `pending`/`failed` cuyo
--     next_attempt_at ya venció, cuya tienda tiene `public_api` encendido, cuyo
--     destino está activo y que no tiene ya un job `webhook.deliver` en cola o
--     en ejecución (system.jobs, payload ->> 'delivery_id'). Clave de
--     deduplicación por ventana de 15 min, con el mismo patrón que la
--     reprogramación ('webhook.deliver:<id>:resume:<ventana>'; el sufijo propio
--     evita chocar con un job de reprogramación ya terminado en la misma
--     ventana). Nunca modifica la entrega (ni attempts ni status).
--   * system.webhook_deliveries_resume(p_limit default 500): solo system_worker,
--     la llama la tarea diaria de mantenimiento. Tope de 500 por llamada.
--   * public.webhook_endpoint_set_active (misma firma): al reactivar un destino
--     con `public_api` encendido, reencola en el acto sus entregas detenidas.
--
-- Sin tablas nuevas ni cambios de datos.
-- Reversa: scripts/ops/reversa/20261217000100_webhook_resume_pending.reversa.sql
-- =============================================================================

create function app.webhook_resume_deliveries(p_store_id uuid, p_endpoint_id uuid, p_limit integer)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_key text;
  v_n integer := 0;
  v_window bigint := floor(extract(epoch from now()) / 900)::bigint;
begin
  for v_row in
    select d.id, d.store_id
      from public.webhook_deliveries d
      join public.webhook_endpoints e on e.store_id = d.store_id and e.id = d.endpoint_id
     where d.status in ('pending', 'failed')
       and d.next_attempt_at <= now()
       and e.active
       and (p_store_id is null or d.store_id = p_store_id)
       and (p_endpoint_id is null or d.endpoint_id = p_endpoint_id)
       and app.flag_enabled('public_api', d.store_id)
       and not exists (select 1 from system.jobs j
                        where j.type = 'webhook.deliver'
                          and j.status in ('queued', 'running')
                          and j.payload ->> 'delivery_id' = d.id::text)
     order by d.next_attempt_at, d.id
     limit least(greatest(coalesce(p_limit, 500), 1), 500)
  loop
    v_key := 'webhook.deliver:' || v_row.id || ':resume:' || v_window;
    if not exists (select 1 from system.jobs j where j.dedupe_key = v_key) then
      perform app.enqueue_job('webhook.deliver', jsonb_build_object('delivery_id', v_row.id),
                              v_row.store_id, v_key, now(), 3);
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$$;
revoke all on function app.webhook_resume_deliveries(uuid, uuid, integer) from public;

create function system.webhook_deliveries_resume(p_limit integer default 500)
returns integer
language sql
security definer
set search_path = ''
as $$
  select app.webhook_resume_deliveries(null, null, p_limit)
$$;
revoke all on function system.webhook_deliveries_resume(integer) from public;
grant execute on function system.webhook_deliveries_resume(integer) to system_worker;

create or replace function public.webhook_endpoint_set_active(p_store_id uuid, p_endpoint_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_store_permission(p_store_id, 'store.update');
  update public.webhook_endpoints set active = coalesce(p_active, false)
   where store_id = p_store_id and id = p_endpoint_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'endpoint';
  end if;
  perform audit.record('webhook_endpoint.updated', 'webhook_endpoint', p_endpoint_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, jsonb_build_object('active', coalesce(p_active, false)));
  -- MM-013 A.1: al reactivar, las entregas detenidas de este destino vuelven a la cola.
  if coalesce(p_active, false) then
    perform app.webhook_resume_deliveries(p_store_id, p_endpoint_id, 500);
  end if;
end
$$;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$ select '20261217000100'::text $$;
