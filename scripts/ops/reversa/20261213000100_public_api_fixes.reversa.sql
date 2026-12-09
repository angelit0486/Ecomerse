-- =============================================================================
-- Reversa de 20261213000100_public_api_fixes.sql (correcciones de la API
-- pública y los webhooks, MM-009 Parte A). 2026-12-13.
--
-- SIN PÉRDIDA DE DATOS: no cambia tablas. Borra las funciones nuevas
-- (api_auth_bucket, api_auth_guard, api_auth_fail, api_key_take,
-- webhook_delivery_postpone, purge_webhook_deliveries,
-- webhook_endpoint_rotate_secret) y devuelve api_order, webhook_fanout,
-- api_key_store y webhook_delivery_retry a su definición de 20261211000200
-- (misma firma). Deja public.app_schema_version() EXACTA a 20261212000200.
--
-- Desplegar antes el código que espera la versión anterior: el de esta rama
-- llama a system.api_auth_guard, system.api_key_take y
-- system.purge_webhook_deliveries, que dejan de existir.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261213000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261213000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop function if exists public.webhook_endpoint_rotate_secret(uuid, uuid, text);
drop function if exists system.purge_webhook_deliveries();
drop function if exists system.webhook_delivery_postpone(uuid);
drop function if exists system.api_key_take(uuid, text);
drop function if exists system.api_auth_fail(text);
drop function if exists system.api_auth_guard(text);
drop function if exists app.api_auth_bucket(text);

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
           'shipping_address', o.shipping_address,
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
  if new.store_id is null or not app.flag_enabled('public_api', new.store_id) then
    return null;
  end if;
  begin
    v_order := (new.payload ->> 'order_id')::uuid;
  exception when others then
    return null;
  end;
  if v_order is null then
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
  return null;
end
$$;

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
  if not app.rate_limit_take('api:' || k.id, 120, 60) then
    raise exception using errcode = 'P0001', message = 'rate_limited';
  end if;
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.store_api_keys set last_used_at = now() where id = k.id;
  end if;
  return k.store_id;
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
   where store_id = p_store_id and id = p_delivery_id and status in ('failed', 'dead')
  returning id into v_id;
  if v_id is null then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'delivery';
  end if;
  perform app.enqueue_job('webhook.deliver', jsonb_build_object('delivery_id', v_id), p_store_id,
                          'webhook.deliver:' || v_id || ':manual:' || extract(epoch from now())::bigint, now(), 3);
end
$$;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261212000200'::text
$$;
