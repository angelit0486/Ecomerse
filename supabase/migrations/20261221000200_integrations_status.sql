-- MM-017 B1: estado de integraciones de la tienda (solo lectura).
--
-- `public.integrations_status(p_store_id)` resume, para la página
-- «Estado de integraciones», cómo están las cuentas de pagos y la API pública
-- con webhooks. Es solo de lectura: no audita, no reintenta ni cambia nada.
--
-- Qué devuelve y quién lo ve:
--   * Siempre exige `store.read` (si no, `forbidden`, como el resto del panel).
--   * `payments` solo con `payments.manage` (si no, `null`): por cuenta, `id`,
--     `provider`, `mode`, `status`, `display_name`, el último aviso recibido y
--     cuántos avisos siguen sin procesar o con error, y la antigüedad del más
--     viejo sin procesar. Máximo 10 cuentas, por `created_at`.
--   * `api` solo con `store.update` **y** el interruptor `public_api` encendido
--     (si no, `null`): conteos de llaves, destinos y entregas de los últimos 7
--     días, entregas vencidas (pendientes o fallidas con más de 15 minutos de
--     atraso) y fechas del último uso de llave y de la última entrega.
--
-- Nunca devuelve: `secret_ref`, `webhook_secret_ref`, `public_config`,
-- `key_hash`, `key_prefix`, `secret_ciphertext`, `url`, `payload`,
-- `last_error`, `processing_error` ni ids de otras tiendas. Las únicas ids que
-- salen son las de las cuentas de pagos de la propia tienda (ya visibles en
-- Ajustes → Pagos). El candado de claves está en
-- `supabase/tests/database/178_integrations_status.test.sql`.
--
-- Índices: no hacen falta nuevos. Con 50,000 avisos de pago y 20,000 entregas
-- de una tienda sembrados en local, la función tarda 11–15 ms. Lee por tienda y
-- por cuenta con los índices que ya existen (`payment_accounts_store_id_id_key`,
-- `payment_events_payment_account_id_provider_event_id_key`,
-- `store_api_keys_store_idx`, `webhook_endpoints_store_id_id_key`,
-- `webhook_deliveries_store_idx` y `webhook_deliveries_due_idx`); cuando todas
-- las filas son de la misma tienda, como en esa siembra, el planificador prefiere
-- leer la tabla completa.
--
-- Reversa: scripts/ops/reversa/20261221000200_integrations_status.reversa.sql
-- (borra solo esta función y regresa la versión a 20261221000100).

create function public.integrations_status(p_store_id uuid)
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

-- Versión del esquema (D-POR-06).
create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261221000200'::text
$$;
