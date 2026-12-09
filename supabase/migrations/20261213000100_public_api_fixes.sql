-- =============================================================================
-- Correcciones de la API pública y los webhooks (MM-009, verificación de MM-007).
-- Sin tablas nuevas ni cambios de tablas o de permisos de columna; todo sigue
-- detrás del interruptor `public_api`.
--
--   1. `system.api_order`: la dirección de envío sale sin `phone`.
--   2. `app.webhook_fanout`: TODO el cuerpo va en un bloque con
--      `exception when others`; un fallo de la integración solo deja un aviso
--      (sqlstate, sin payload ni secretos) y nunca revierte el pago, el envío ni
--      la cancelación. Además exige que el pedido sea de `new.store_id`.
--   3. Límites:
--      * `system.api_auth_guard(ip_hash)` (sin excepción): false si esa IP ya
--        acumuló 60 autenticaciones fallidas en el minuto; la consulta va ANTES
--        de buscar la llave. `system.api_auth_fail(ip_hash)` suma un fallo. Se
--        cuentan solo los fallos para no recortar los 120/min de una llave
--        válida detrás de una IP compartida.
--      * `system.api_key_take(key, scope)` (sin excepción, devuelve
--        ok | unauthorized | forbidden | rate_limited): valida y consume los
--        120/min de la llave en su propia sentencia, antes de los datos; así
--        `not_found` y los errores también cuentan. `app.api_key_store` ya no
--        consume cuota (las funciones de datos siguen revalidando la llave).
--   5. Sin `PAYMENT_CREDENTIALS_KEY` el job no reclama la entrega:
--      `system.webhook_delivery_postpone` la reprograma 15 min sin gastar
--      intentos. `public.webhook_delivery_retry` acepta además entregas
--      `pending` vencidas hace más de 15 min.
--   6. `system.purge_webhook_deliveries()`: borra por lotes (1,000) entregas
--      `delivered`/`dead` de más de 90 días. Es una función: esta migración no
--      borra nada. La llama el job diario `data.retention` (ADR-060).
--   7. `public.webhook_endpoint_rotate_secret`: el servidor genera el secreto
--      nuevo y lo manda cifrado; se audita sin el secreto.
--
-- Reversa: scripts/ops/reversa/20261213000100_public_api_fixes.reversa.sql
-- (restaura las funciones de 20261211000200, quita las nuevas y deja la versión
-- en 20261212000200).
-- =============================================================================

-- 1. Detalle del pedido sin teléfono ------------------------------------------
create or replace function system.api_order(p_key_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid := app.api_key_store(p_key_id, 'orders:read');
  v_out   jsonb;
begin
  select app.webhook_order_payload(o.id) || jsonb_build_object(
           'customer_name', o.customer_name, 'requires_shipping', o.requires_shipping,
           'shipping_address', o.shipping_address - 'phone',
           'items', (select coalesce(jsonb_agg(jsonb_build_object(
                              'id', i.id, 'product_id', i.product_id, 'variant_id', i.variant_id, 'sku', i.sku,
                              'title', i.product_title, 'variant_title', i.variant_title,
                              'quantity', i.quantity, 'unit_price', i.unit_price, 'tax_amount', i.tax_amount,
                              'line_total', i.line_total, 'fulfilled_quantity', i.fulfilled_quantity,
                              'refunded_quantity', i.refunded_quantity) order by i.position), '[]'::jsonb)
                       from public.order_items i where i.store_id = o.store_id and i.order_id = o.id))
    into v_out
    from public.orders o where o.store_id = v_store and o.id = p_order_id;
  if v_out is null then
    raise exception using errcode = 'P0001', message = 'not_found';
  end if;
  return jsonb_build_object('data', v_out);
end
$$;

-- 2. Reparto que nunca rompe el pedido ------------------------------------------
create or replace function app.webhook_fanout()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_order uuid;
  v_data  jsonb;
  v_id    uuid;
  e       record;
begin
  begin
    if new.store_id is null or not app.flag_enabled('public_api', new.store_id) then
      return null;
    end if;
    begin
      v_order := (new.payload ->> 'order_id')::uuid;
    exception when others then
      return null;
    end;
    if v_order is null
       or not exists (select 1 from public.orders o where o.store_id = new.store_id and o.id = v_order) then
      return null;
    end if;
    for e in
      select w.id from public.webhook_endpoints w
       where w.store_id = new.store_id and w.active and new.type = any (w.events)
    loop
      v_data := coalesce(v_data, app.webhook_order_payload(v_order));
      if v_data is null then
        return null;
      end if;
      insert into public.webhook_deliveries (store_id, endpoint_id, event_id, event_type, payload)
      values (new.store_id, e.id, new.id, new.type,
              jsonb_build_object('id', new.id, 'type', new.type, 'created_at', new.created_at,
                                 'store_id', new.store_id, 'data', jsonb_build_object('order', v_data)))
      on conflict (endpoint_id, event_id) do nothing
      returning id into v_id;
      if v_id is not null then
        perform app.enqueue_job('webhook.deliver', jsonb_build_object('delivery_id', v_id), new.store_id,
                                'webhook.deliver:' || v_id || ':0', now(), 3);
      end if;
    end loop;
  exception when others then
    -- Solo el código: el mensaje podría llevar datos del pedido.
    raise warning 'webhook_fanout_failed sqlstate=%', sqlstate;
  end;
  return null;
end
$$;
revoke all on function app.webhook_fanout() from public;

-- 3. Límites -----------------------------------------------------------------
-- Fallos de autenticación por IP (hash de 64 hex, como el pago). Sin IP válida
-- todo cae en un cubo compartido.
create function app.api_auth_bucket(p_ip_hash text)
returns text
language sql
immutable
set search_path = ''
as $$
  select 'apiauth:' || case when p_ip_hash ~ '^[0-9a-f]{64}$' then p_ip_hash else 'shared' end
$$;
revoke all on function app.api_auth_bucket(text) from public;

create function system.api_auth_guard(p_ip_hash text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_hits integer;
begin
  select r.hits into v_hits from system.rate_limits r
   where r.bucket = app.api_auth_bucket(p_ip_hash)
     and r.window_start = to_timestamp(floor(extract(epoch from now()) / 60) * 60);
  return coalesce(v_hits, 0) < 60;
end
$$;

create function system.api_auth_fail(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  return app.rate_limit_take(app.api_auth_bucket(p_ip_hash), 60, 60);
end
$$;

-- Valida la llave y consume su cuota (120/min, ventana fija) sin excepción, para
-- que el contador quede confirmado aunque después falle la consulta de datos.
create function system.api_key_take(p_key_id uuid, p_scope text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  k public.store_api_keys;
begin
  select * into k from public.store_api_keys x where x.id = p_key_id;
  if k.id is null or k.revoked_at is not null or not app.flag_enabled('public_api', k.store_id) then
    return 'unauthorized';
  end if;
  if p_scope is null or not (p_scope = any (k.scopes)) then
    return 'forbidden';
  end if;
  if not app.rate_limit_take('api:' || k.id, 120, 60) then
    return 'rate_limited';
  end if;
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.store_api_keys set last_used_at = now() where id = k.id;
  end if;
  return 'ok';
end
$$;

-- Las funciones de datos revalidan la llave (la tienda sale de ella) sin consumir cuota.
create or replace function app.api_key_store(p_key_id uuid, p_scope text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  k public.store_api_keys;
begin
  select * into k from public.store_api_keys x where x.id = p_key_id;
  if k.id is null or k.revoked_at is not null then
    raise exception using errcode = 'P0001', message = 'unauthorized';
  end if;
  if not app.flag_enabled('public_api', k.store_id) then
    raise exception using errcode = 'P0001', message = 'unauthorized';
  end if;
  if not (p_scope = any (k.scopes)) then
    raise exception using errcode = 'P0001', message = 'forbidden';
  end if;
  return k.store_id;
end
$$;
revoke all on function app.api_key_store(uuid, text) from public;

-- 5. Entregas sin clave de cifrado ----------------------------------------------
create function system.webhook_delivery_postpone(p_delivery_id uuid)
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

create or replace function public.webhook_delivery_retry(p_store_id uuid, p_delivery_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  perform app.public_api_require(p_store_id);
  update public.webhook_deliveries
     set status = 'pending', attempts = 0, next_attempt_at = now(), last_error = null
   where store_id = p_store_id and id = p_delivery_id
     and (status in ('failed', 'dead')
          or (status = 'pending' and next_attempt_at < now() - interval '15 minutes'))
  returning id into v_id;
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'delivery';
  end if;
  perform app.enqueue_job('webhook.deliver', jsonb_build_object('delivery_id', v_id), p_store_id,
                          'webhook.deliver:' || v_id || ':manual:' || extract(epoch from now())::bigint, now(), 3);
end
$$;

-- 6. Retención ---------------------------------------------------------------
create function system.purge_webhook_deliveries()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  with gone as (
    delete from public.webhook_deliveries d
     where d.id in (select x.id from public.webhook_deliveries x
                     where x.status in ('delivered', 'dead') and x.updated_at < now() - interval '90 days'
                     order by x.updated_at
                     limit 1000)
    returning 1
  )
  select count(*)::integer into v_n from gone;
  return v_n;
end
$$;

-- 7. Rotación del secreto de firma ---------------------------------------------
create function public.webhook_endpoint_rotate_secret(p_store_id uuid, p_endpoint_id uuid,
                                                      p_secret_ciphertext text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.public_api_require(p_store_id);
  if p_secret_ciphertext is null or p_secret_ciphertext !~ '^v1\.' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'secret';
  end if;
  update public.webhook_endpoints set secret_ciphertext = p_secret_ciphertext
   where store_id = p_store_id and id = p_endpoint_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'endpoint';
  end if;
  perform audit.record('webhook_endpoint.secret_rotated', 'webhook_endpoint', p_endpoint_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, null);
end
$$;

-- ------------------------------------------------------------------ Permisos
revoke all on function public.webhook_delivery_retry(uuid, uuid) from public;
grant execute on function public.webhook_delivery_retry(uuid, uuid) to authenticated;
revoke all on function public.webhook_endpoint_rotate_secret(uuid, uuid, text) from public;
grant execute on function public.webhook_endpoint_rotate_secret(uuid, uuid, text) to authenticated;

revoke all on function system.api_order(uuid, uuid) from public;
revoke all on function system.api_auth_guard(text) from public;
revoke all on function system.api_auth_fail(text) from public;
revoke all on function system.api_key_take(uuid, text) from public;
revoke all on function system.webhook_delivery_postpone(uuid) from public;
revoke all on function system.purge_webhook_deliveries() from public;
grant execute on function system.api_order(uuid, uuid) to system_worker;
grant execute on function system.api_auth_guard(text) to system_worker;
grant execute on function system.api_auth_fail(text) to system_worker;
grant execute on function system.api_key_take(uuid, text) to system_worker;
grant execute on function system.webhook_delivery_postpone(uuid) to system_worker;
grant execute on function system.purge_webhook_deliveries() to system_worker;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261213000100'::text
$$;
