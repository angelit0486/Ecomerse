-- =============================================================================
-- API pública v1 (solo lectura) y webhooks salientes (MM-007). Solo aditivo.
--
-- Todo detrás del interruptor por tienda `public_api` (default_enabled = false):
-- sin él, ninguna llave sirve, no se crean endpoints y no se encola nada.
--
-- * `store_api_keys`: la llave NUNCA se guarda. El servidor la genera
--   (`pruva_<prefijo>_<secreto>`), la muestra una sola vez y aquí solo llegan el
--   prefijo visible y su sha256. `authenticated` no tiene permiso de columna
--   sobre `key_hash`. La API (rol `system_worker`) busca por prefijo, compara el
--   hash en tiempo constante en el servidor y después llama a las funciones de
--   datos con el id de la llave: la tienda sale SIEMPRE de la llave.
-- * `webhook_endpoints`: solo `https`. El secreto de firma se guarda cifrado
--   (`secret-box`, AES-256-GCM con PAYMENT_CREDENTIALS_KEY; contexto = id del
--   endpoint). `authenticated` no tiene permiso de columna sobre
--   `secret_ciphertext`.
-- * `webhook_deliveries`: una fila por (endpoint, evento), única: un evento no
--   se entrega dos veces. Guarda estado, intentos, código HTTP y un error corto;
--   nunca el cuerpo de la respuesta ni secretos.
-- * Eventos: `order.paid`, `order.shipped` y `order.cancelled` YA se encolan
--   como jobs en la misma transacción que el cambio del pedido. Un trigger sobre
--   `system.jobs` los reparte a los endpoints activos de la tienda (también en
--   esa transacción) y encola `webhook.deliver`. No se tocan las funciones de
--   pedidos.
-- * Reintentos: los lleva `webhook_deliveries` (1, 5, 30 min, 2 h, 6 h); tras 6
--   intentos fallidos queda `dead`. El reintento manual vuelve a empezar.
--
-- Permisos: todo con `store.update` (ajuste de la tienda que ya existe). No hay
-- permisos nuevos.
--
-- Reversa: scripts/ops/reversa/20261211000200_public_api.reversa.sql (quita
-- trigger, funciones y tablas; CON PÉRDIDA de llaves, endpoints y entregas; la
-- fila del interruptor se conserva) y deja la versión en 20261211000100.
-- =============================================================================

insert into public.feature_flags (key, description, default_enabled, owner, store_toggle) values
  ('public_api', 'Integraciones: API pública de solo lectura y webhooks salientes', false, 'plataforma', true)
on conflict (key) do nothing;

-- ---------------------------------------------------------------- Llaves de API
create table public.store_api_keys (
  id           uuid primary key default app.uuid_v7(),
  store_id     uuid not null references public.stores (id) on delete cascade,
  name         text not null check (char_length(btrim(name)) between 1 and 80),
  key_prefix   text not null unique check (key_prefix ~ '^pruva_[0-9a-f]{12}$'),
  key_hash     text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  scopes       text[] not null check (cardinality(scopes) between 1 and 3
                                      and scopes <@ array['orders:read', 'products:read', 'inventory:read']::text[]),
  created_by   uuid,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz,
  unique (store_id, id)
);
create index store_api_keys_store_idx on public.store_api_keys (store_id, created_at desc);
create trigger store_api_keys_prevent_tenant_change before update on public.store_api_keys
  for each row execute function app.prevent_tenant_change();
alter table public.store_api_keys enable row level security;
alter table public.store_api_keys force row level security;
revoke all on table public.store_api_keys from public, anon, authenticated, service_role;
-- Sin `key_hash`: ni la dueña lo lee.
grant select (id, store_id, name, key_prefix, scopes, created_by, created_at, last_used_at, revoked_at)
  on public.store_api_keys to authenticated;
create policy store_api_keys_select on public.store_api_keys for select to authenticated
  using (app.has_store_permission(store_id, 'store.update'));

-- ------------------------------------------------------------ Endpoints webhook
create table public.webhook_endpoints (
  id                uuid primary key default app.uuid_v7(),
  store_id          uuid not null references public.stores (id) on delete cascade,
  url               text not null check (char_length(url) between 12 and 500 and url ~ '^https://[^\s/?#@]+'),
  events            text[] not null check (cardinality(events) between 1 and 3
                                           and events <@ array['order.paid', 'order.shipped', 'order.cancelled']::text[]),
  secret_ciphertext text not null check (secret_ciphertext ~ '^v1\.'),
  active            boolean not null default true,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (store_id, id)
);
create trigger webhook_endpoints_prevent_tenant_change before update on public.webhook_endpoints
  for each row execute function app.prevent_tenant_change();
create trigger webhook_endpoints_set_updated_at before update on public.webhook_endpoints
  for each row execute function app.set_updated_at();
alter table public.webhook_endpoints enable row level security;
alter table public.webhook_endpoints force row level security;
revoke all on table public.webhook_endpoints from public, anon, authenticated, service_role;
-- Sin `secret_ciphertext`.
grant select (id, store_id, url, events, active, created_by, created_at, updated_at)
  on public.webhook_endpoints to authenticated;
create policy webhook_endpoints_select on public.webhook_endpoints for select to authenticated
  using (app.has_store_permission(store_id, 'store.update'));

-- ------------------------------------------------------------------- Entregas
create table public.webhook_deliveries (
  id              uuid primary key default app.uuid_v7(),
  store_id        uuid not null references public.stores (id) on delete cascade,
  endpoint_id     uuid not null,
  event_id        uuid not null,
  event_type      text not null check (event_type in ('order.paid', 'order.shipped', 'order.cancelled')),
  payload         jsonb not null check (jsonb_typeof(payload) = 'object'),
  status          text not null default 'pending' check (status in ('pending', 'delivered', 'failed', 'dead')),
  attempts        integer not null default 0 check (attempts between 0 and 50),
  next_attempt_at timestamptz not null default now(),
  response_status integer check (response_status is null or response_status between 100 and 599),
  last_error      text check (last_error is null or char_length(last_error) <= 200),
  delivered_at    timestamptz,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (store_id, id),
  unique (endpoint_id, event_id),
  foreign key (store_id, endpoint_id) references public.webhook_endpoints (store_id, id) on delete cascade
);
create index webhook_deliveries_store_idx on public.webhook_deliveries (store_id, created_at desc);
create trigger webhook_deliveries_prevent_tenant_change before update on public.webhook_deliveries
  for each row execute function app.prevent_tenant_change();
create trigger webhook_deliveries_set_updated_at before update on public.webhook_deliveries
  for each row execute function app.set_updated_at();
alter table public.webhook_deliveries enable row level security;
alter table public.webhook_deliveries force row level security;
revoke all on table public.webhook_deliveries from public, anon, authenticated, service_role;
grant select (id, store_id, endpoint_id, event_id, event_type, status, attempts, next_attempt_at,
              response_status, last_error, delivered_at, created_at, updated_at)
  on public.webhook_deliveries to authenticated;
create policy webhook_deliveries_select on public.webhook_deliveries for select to authenticated
  using (app.has_store_permission(store_id, 'store.update'));

-- ------------------------------------------------------------------ Ayudantes
create function app.public_api_require(p_store_id uuid)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  perform app.require_store_permission(p_store_id, 'store.update');
  if not app.flag_enabled('public_api', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
end
$$;
revoke all on function app.public_api_require(uuid) from public;

-- ----------------------------------------------------------- RPC del panel
create function public.api_key_create(p_store_id uuid, p_name text, p_scopes text[], p_prefix text, p_hash text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id     uuid;
  v_scopes text[];
begin
  perform app.public_api_require(p_store_id);
  if p_name is null or char_length(btrim(p_name)) not between 1 and 80 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'name';
  end if;
  select coalesce(array_agg(distinct s order by s), '{}') into v_scopes from unnest(coalesce(p_scopes, '{}')) s;
  if cardinality(v_scopes) = 0
     or not v_scopes <@ array['orders:read', 'products:read', 'inventory:read']::text[] then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'scopes';
  end if;
  if p_prefix is null or p_prefix !~ '^pruva_[0-9a-f]{12}$' or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'key';
  end if;
  if (select count(*) from public.store_api_keys k where k.store_id = p_store_id and k.revoked_at is null) >= 10 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'limit';
  end if;
  insert into public.store_api_keys (store_id, name, key_prefix, key_hash, scopes, created_by)
  values (p_store_id, btrim(p_name), p_prefix, p_hash, v_scopes, auth.uid())
  returning id into v_id;
  perform audit.record('api_key.created', 'api_key', v_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, jsonb_build_object('name', btrim(p_name), 'prefix', p_prefix, 'scopes', v_scopes));
  return v_id;
end
$$;

create function public.api_key_revoke(p_store_id uuid, p_key_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_store_permission(p_store_id, 'store.update');
  update public.store_api_keys set revoked_at = coalesce(revoked_at, now())
   where store_id = p_store_id and id = p_key_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'key';
  end if;
  perform audit.record('api_key.revoked', 'api_key', p_key_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, null);
end
$$;

create function public.webhook_endpoint_create(p_store_id uuid, p_id uuid, p_url text, p_events text[],
                                               p_secret_ciphertext text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_events text[];
begin
  perform app.public_api_require(p_store_id);
  if p_url is null or char_length(p_url) not between 12 and 500 or p_url !~ '^https://[^\s/?#@]+' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'url';
  end if;
  select coalesce(array_agg(distinct e order by e), '{}') into v_events from unnest(coalesce(p_events, '{}')) e;
  if cardinality(v_events) = 0
     or not v_events <@ array['order.paid', 'order.shipped', 'order.cancelled']::text[] then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'events';
  end if;
  if p_id is null or p_secret_ciphertext is null or p_secret_ciphertext !~ '^v1\.' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'secret';
  end if;
  if (select count(*) from public.webhook_endpoints w where w.store_id = p_store_id) >= 5 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'limit';
  end if;
  insert into public.webhook_endpoints (id, store_id, url, events, secret_ciphertext, created_by)
  values (p_id, p_store_id, p_url, v_events, p_secret_ciphertext, auth.uid());
  perform audit.record('webhook_endpoint.created', 'webhook_endpoint', p_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, jsonb_build_object('url', p_url, 'events', v_events));
  return p_id;
end
$$;

create function public.webhook_endpoint_set_active(p_store_id uuid, p_endpoint_id uuid, p_active boolean)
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
end
$$;

-- Reintento manual: vuelve a empezar la serie de intentos.
create function public.webhook_delivery_retry(p_store_id uuid, p_delivery_id uuid)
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

-- ------------------------------------------------------- Reparto de eventos
-- Datos del pedido para el evento: sin email, teléfono, direcciones, pagos ni
-- costos. Quien necesite más lo pide a la API con su llave.
create function app.webhook_order_payload(p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'id', o.id, 'number', o.display_number, 'status', o.status, 'payment_status', o.payment_status,
    'fulfillment_status', o.fulfillment_status, 'currency', o.currency, 'subtotal', o.subtotal,
    'discount_total', o.discount_total, 'shipping_total', o.shipping_total, 'tax_total', o.tax_total,
    'total', o.total, 'placed_at', o.placed_at, 'paid_at', o.paid_at, 'cancelled_at', o.cancelled_at)
    from public.orders o where o.id = p_order_id
$$;
revoke all on function app.webhook_order_payload(uuid) from public;

create function app.webhook_fanout()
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
revoke all on function app.webhook_fanout() from public;

create trigger jobs_webhook_fanout after insert on system.jobs
  for each row when (new.type in ('order.paid', 'order.shipped', 'order.cancelled'))
  execute function app.webhook_fanout();

-- --------------------------------------------- Entrega (solo system_worker)
-- Toma la entrega si toca: pendiente o fallida y su hora llegó. Reserva 5 min
-- (`next_attempt_at`) para que dos ejecuciones no la envíen a la vez. Sin el
-- interruptor o con el endpoint inactivo, no entrega (la deja como está).
create function system.webhook_delivery_claim(p_delivery_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  d public.webhook_deliveries;
  w public.webhook_endpoints;
begin
  select * into d from public.webhook_deliveries x
   where x.id = p_delivery_id and x.status in ('pending', 'failed') and x.next_attempt_at <= now()
   for update skip locked;
  if d.id is null then
    return null;
  end if;
  select * into w from public.webhook_endpoints x where x.store_id = d.store_id and x.id = d.endpoint_id;
  if not w.active or not app.flag_enabled('public_api', d.store_id) then
    return null;
  end if;
  update public.webhook_deliveries set next_attempt_at = now() + interval '5 minutes' where id = d.id;
  return jsonb_build_object('delivery_id', d.id, 'store_id', d.store_id, 'endpoint_id', w.id, 'url', w.url,
                            'secret_ciphertext', w.secret_ciphertext, 'event_id', d.event_id,
                            'event_type', d.event_type, 'payload', d.payload, 'attempts', d.attempts);
end
$$;

-- Resultado de un intento. Con fallo programa el siguiente con espera creciente
-- o la deja `dead` al sexto. Devuelve el estado final.
create function system.webhook_delivery_finish(p_delivery_id uuid, p_ok boolean, p_status integer, p_error text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_attempts integer;
  v_store    uuid;
  v_state    text;
  v_wait     interval;
begin
  update public.webhook_deliveries
     set attempts = attempts + 1,
         response_status = case when p_status between 100 and 599 then p_status end,
         last_error = case when p_ok then null else left(coalesce(p_error, 'error'), 200) end
   where id = p_delivery_id and status in ('pending', 'failed')
  returning attempts, store_id into v_attempts, v_store;
  if v_attempts is null then
    return null;
  end if;
  if p_ok then
    update public.webhook_deliveries set status = 'delivered', delivered_at = now() where id = p_delivery_id;
    return 'delivered';
  end if;
  if v_attempts >= 6 then
    update public.webhook_deliveries set status = 'dead' where id = p_delivery_id;
    return 'dead';
  end if;
  v_wait := (array[interval '1 minute', interval '5 minutes', interval '30 minutes',
                   interval '2 hours', interval '6 hours'])[v_attempts];
  update public.webhook_deliveries set status = 'failed', next_attempt_at = now() + v_wait
   where id = p_delivery_id;
  perform app.enqueue_job('webhook.deliver', jsonb_build_object('delivery_id', p_delivery_id), v_store,
                          'webhook.deliver:' || p_delivery_id || ':' || v_attempts || ':'
                            || extract(epoch from now())::bigint,
                          now() + v_wait, 3);
  return 'failed';
end
$$;

-- --------------------------------------------------- API (solo system_worker)
create function system.api_key_lookup(p_prefix text)
returns table (key_id uuid, key_hash text)
language sql
stable
security definer
set search_path = ''
as $$
  select k.id, k.key_hash from public.store_api_keys k where k.key_prefix = p_prefix
$$;

-- La tienda sale de la llave. Revocada, sin alcance, sin interruptor o pasada
-- del límite (120 por minuto por llave): error sin detalles internos.
create function app.api_key_store(p_key_id uuid, p_scope text)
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
revoke all on function app.api_key_store(uuid, text) from public;

create function system.api_orders(p_key_id uuid, p_cursor uuid, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid := app.api_key_store(p_key_id, 'orders:read');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_rows  jsonb;
begin
  select coalesce(jsonb_agg(app.webhook_order_payload(q.id) order by q.id desc), '[]'::jsonb) into v_rows
    from (select o.id from public.orders o
           where o.store_id = v_store and (p_cursor is null or o.id < p_cursor)
           order by o.id desc limit v_limit) q;
  return jsonb_build_object('data', v_rows,
                            'next_cursor', case when jsonb_array_length(v_rows) = v_limit
                                                then v_rows -> (v_limit - 1) ->> 'id' end);
end
$$;

-- Detalle: lo necesario para surtir (nombre y dirección de envío, partidas). Sin
-- email, teléfono, dirección de facturación, pagos ni costos.
create function system.api_order(p_key_id uuid, p_order_id uuid)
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

create function system.api_products(p_key_id uuid, p_cursor uuid, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid := app.api_key_store(p_key_id, 'products:read');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_rows  jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'title', p.title, 'slug', p.slug, 'status', p.status, 'product_type', p.product_type,
           'published_at', p.published_at, 'updated_at', p.updated_at,
           'variants', (select coalesce(jsonb_agg(jsonb_build_object(
                                 'id', v.id, 'sku', v.sku, 'barcode', v.barcode, 'price', v.price,
                                 'compare_at_price', v.compare_at_price, 'status', v.status)
                               order by v.position, v.id), '[]'::jsonb)
                          from public.product_variants v
                         where v.store_id = p.store_id and v.product_id = p.id and v.deleted_at is null))
         order by p.id desc), '[]'::jsonb) into v_rows
    from (select x.* from public.products x
           where x.store_id = v_store and x.deleted_at is null and (p_cursor is null or x.id < p_cursor)
           order by x.id desc limit v_limit) p;
  return jsonb_build_object('data', v_rows,
                            'next_cursor', case when jsonb_array_length(v_rows) = v_limit
                                                then v_rows -> (v_limit - 1) ->> 'id' end);
end
$$;

create function system.api_inventory(p_key_id uuid, p_cursor uuid, p_limit integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_store uuid := app.api_key_store(p_key_id, 'inventory:read');
  v_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
  v_rows  jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'variant_id', v.id, 'product_id', v.product_id, 'sku', v.sku, 'track_inventory', v.track_inventory,
           'available', (select coalesce(sum(l.available), 0)::integer from public.inventory_levels l
                          where l.store_id = v.store_id and l.variant_id = v.id))
         order by v.id desc), '[]'::jsonb) into v_rows
    from (select x.* from public.product_variants x
           where x.store_id = v_store and x.deleted_at is null and (p_cursor is null or x.id < p_cursor)
           order by x.id desc limit v_limit) v;
  return jsonb_build_object('data', v_rows,
                            'next_cursor', case when jsonb_array_length(v_rows) = v_limit
                                                then v_rows -> (v_limit - 1) ->> 'variant_id' end);
end
$$;

-- ------------------------------------------------------------------ Permisos
revoke all on function public.api_key_create(uuid, text, text[], text, text) from public;
revoke all on function public.api_key_revoke(uuid, uuid) from public;
revoke all on function public.webhook_endpoint_create(uuid, uuid, text, text[], text) from public;
revoke all on function public.webhook_endpoint_set_active(uuid, uuid, boolean) from public;
revoke all on function public.webhook_delivery_retry(uuid, uuid) from public;
grant execute on function public.api_key_create(uuid, text, text[], text, text) to authenticated;
grant execute on function public.api_key_revoke(uuid, uuid) to authenticated;
grant execute on function public.webhook_endpoint_create(uuid, uuid, text, text[], text) to authenticated;
grant execute on function public.webhook_endpoint_set_active(uuid, uuid, boolean) to authenticated;
grant execute on function public.webhook_delivery_retry(uuid, uuid) to authenticated;

revoke all on function system.webhook_delivery_claim(uuid) from public;
revoke all on function system.webhook_delivery_finish(uuid, boolean, integer, text) from public;
revoke all on function system.api_key_lookup(text) from public;
revoke all on function system.api_orders(uuid, uuid, integer) from public;
revoke all on function system.api_order(uuid, uuid) from public;
revoke all on function system.api_products(uuid, uuid, integer) from public;
revoke all on function system.api_inventory(uuid, uuid, integer) from public;
grant execute on function system.webhook_delivery_claim(uuid) to system_worker;
grant execute on function system.webhook_delivery_finish(uuid, boolean, integer, text) to system_worker;
grant execute on function system.api_key_lookup(text) to system_worker;
grant execute on function system.api_orders(uuid, uuid, integer) to system_worker;
grant execute on function system.api_order(uuid, uuid) to system_worker;
grant execute on function system.api_products(uuid, uuid, integer) to system_worker;
grant execute on function system.api_inventory(uuid, uuid, integer) to system_worker;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261211000200'::text
$$;
