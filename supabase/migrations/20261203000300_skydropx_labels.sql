-- =============================================================================
-- ADR-074 · Skydropx, etapa 3: comprar la guía al confirmarse el pago.
--
-- - Al pasar un pedido a «pagado» (webhook, reconciliación o pago manual), si se
--   eligió una paquetería de Skydropx y la tienda encendió «Comprar la guía al
--   confirmarse el pago», un trigger crea su fila en shipping_labels y encola el
--   job shipping.purchase_label (dedupe por pedido: una guía por pedido).
-- - El worker compra la guía FUERA de transacción (§44.10). Antes de llamar a
--   Skydropx marca la fila «purchasing»; si el proceso muere a medias, la fila
--   queda así y el siguiente intento la pasa a «needs_review» en lugar de comprar
--   otra vez: nunca se paga dos veces la misma guía.
-- - Con la guía comprada, system.carrier_label_save registra el envío de todas las
--   unidades pendientes (mismo efecto que «Surtir»: inventario, estado, evento y
--   correo «va en camino»), con actor «system».
-- - Si el comerciante ya registró un envío a mano, o el pedido usa proveedores
--   (despachos), no se compra nada («skipped»).
-- - Tabla nueva sin grants (§44.4): el panel la lee con orders_shipping_label.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Carta Porte (opcional): clave SAT del producto y del embalaje que se mandan
--    con la guía cuando la tienda las captura.
-- -----------------------------------------------------------------------------
alter table public.store_carrier_settings
  add column consignment_note text check (consignment_note is null or consignment_note ~ '^[0-9]{8}$'),
  add column package_type     text check (package_type is null or package_type ~ '^[0-9A-Z]{2,4}$');

-- -----------------------------------------------------------------------------
-- 2. Una guía por pedido.
-- -----------------------------------------------------------------------------
create table public.shipping_labels (
  id                    uuid primary key default app.uuid_v7(),
  store_id              uuid not null references public.stores (id) on delete restrict,
  order_id              uuid not null,
  shipment_id           uuid,
  provider              text not null default 'skydropx' check (provider = 'skydropx'),
  status                text not null default 'queued'
                        check (status in ('queued', 'purchasing', 'awaiting_label', 'purchased', 'failed',
                                          'needs_review', 'skipped')),
  provider_rate_id      text check (provider_rate_id is null or provider_rate_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  provider_shipment_id  text check (provider_shipment_id is null or provider_shipment_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  carrier               text check (carrier is null or char_length(btrim(carrier)) between 1 and 80),
  service               text check (service is null or char_length(btrim(service)) between 1 and 80),
  tracking_number       text check (tracking_number is null or tracking_number ~ '^[A-Za-z0-9 -]{3,60}$'),
  tracking_url          text check (tracking_url is null
                                    or (tracking_url ~ '^https://[^\s<>"]+$' and char_length(tracking_url) <= 500)),
  label_url             text check (label_url is null
                                    or (label_url ~ '^https://[^\s<>"]+$' and char_length(label_url) <= 1000)),
  -- Lo que cobró Skydropx por la guía (centavos); el comprador pagó shipping_total.
  cost                  bigint check (cost is null or cost between 0 and 100000000),
  attempts              integer not null default 0 check (attempts between 0 and 100),
  last_error            text check (last_error is null or last_error ~ '^[a-z_]{1,40}$'),
  purchase_started_at   timestamptz,
  purchased_at          timestamptz,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now(),
  unique (store_id, id),
  unique (store_id, order_id),
  foreign key (store_id, order_id) references public.orders (store_id, id) on delete restrict,
  foreign key (store_id, shipment_id) references public.shipments (store_id, id) on delete restrict,
  constraint shipping_labels_purchased check (
    status <> 'purchased' or (shipment_id is not null and provider_shipment_id is not null
                              and tracking_number is not null and purchased_at is not null)),
  constraint shipping_labels_awaiting check (status <> 'awaiting_label' or provider_shipment_id is not null)
);
create index shipping_labels_shipment_idx on public.shipping_labels (store_id, shipment_id);
create trigger shipping_labels_prevent_tenant_change before update on public.shipping_labels
  for each row execute function app.prevent_tenant_change();
create trigger shipping_labels_set_updated_at before update on public.shipping_labels
  for each row execute function app.set_updated_at();
-- Las guías compradas son registro de dinero gastado: no se borran (§44.9).
create trigger shipping_labels_no_delete before delete on public.shipping_labels
  for each row execute function app.forbid_mutation();
alter table public.shipping_labels enable row level security;
alter table public.shipping_labels force row level security;
revoke all on table public.shipping_labels from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 3. ¿Esta tienda compra guías solas? (interruptor, bodega, llaves y bandera).
-- -----------------------------------------------------------------------------
create function app.carrier_labels_enabled(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.auto_labels_enabled and s.origin is not null and s.connected_at is not null
                     from public.store_carrier_settings s where s.store_id = p_store_id), false)
     and exists (select 1 from system.carrier_credentials c where c.store_id = p_store_id and c.provider = 'skydropx')
     and app.flag_enabled('skydropx_shipping', p_store_id)
$$;
revoke all on function app.carrier_labels_enabled(uuid) from public;

-- -----------------------------------------------------------------------------
-- 4. Al confirmarse el pago, se encola la compra (una sola vez por pedido).
-- -----------------------------------------------------------------------------
create function app.orders_queue_shipping_label()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.payment_status = 'paid' and old.payment_status is distinct from 'paid'
     and new.status = 'open' and new.requires_shipping
     and new.shipping_snapshot ->> 'provider' = 'skydropx'
     and new.shipping_snapshot ->> 'provider_rate_id' is not null
     and app.carrier_labels_enabled(new.store_id) then
    insert into public.shipping_labels (store_id, order_id, provider_rate_id, carrier, service)
    values (new.store_id, new.id, new.shipping_snapshot ->> 'provider_rate_id',
            left(nullif(btrim(new.shipping_snapshot ->> 'carrier'), ''), 80),
            left(nullif(btrim(new.shipping_snapshot ->> 'service'), ''), 80))
    on conflict (store_id, order_id) do nothing;
    perform app.enqueue_job('shipping.purchase_label', jsonb_build_object('order_id', new.id), new.store_id,
                            'shipping.label:' || new.id);
  end if;
  return null;
end
$$;
revoke all on function app.orders_queue_shipping_label() from public;
create trigger orders_queue_shipping_label after update of payment_status on public.orders
  for each row execute function app.orders_queue_shipping_label();

-- -----------------------------------------------------------------------------
-- 5. Worker: qué hacer con la guía de un pedido y con qué datos.
--    action = buy | fetch | none. No cambia nada salvo descartar o mandar a
--    revisión (para eso no hace falta llamar a Skydropx).
-- -----------------------------------------------------------------------------
create function system.carrier_label_context(p_store_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label  public.shipping_labels;
  v_order  public.orders;
  v_set    public.store_carrier_settings;
  v_addr   jsonb;
  v_weight bigint;
  v_reason text;
begin
  select * into v_label from public.shipping_labels l
   where l.store_id = p_store_id and l.order_id = p_order_id for update;
  if v_label.id is null then
    return jsonb_build_object('action', 'none', 'reason', 'not_found');
  end if;
  if v_label.status in ('purchased', 'needs_review', 'skipped', 'failed') then
    return jsonb_build_object('action', 'none', 'reason', v_label.status);
  end if;
  -- Un intento anterior llegó a llamar a Skydropx y no supimos el resultado.
  if v_label.status = 'purchasing' then
    update public.shipping_labels set status = 'needs_review', last_error = 'uncertain' where id = v_label.id;
    return jsonb_build_object('action', 'none', 'reason', 'uncertain');
  end if;

  select * into v_order from public.orders o where o.store_id = p_store_id and o.id = p_order_id;
  select * into v_set from public.store_carrier_settings s where s.store_id = p_store_id;

  if v_label.status = 'awaiting_label' then
    return jsonb_build_object('action', 'fetch', 'environment', v_set.environment,
                              'provider_shipment_id', v_label.provider_shipment_id);
  end if;

  -- status = queued: ¿sigue teniendo sentido comprarla?
  v_reason := case
    when v_order.status <> 'open' or v_order.payment_status not in ('paid', 'partially_refunded') then 'order_closed'
    when exists (select 1 from public.shipments s where s.store_id = p_store_id and s.order_id = p_order_id)
      then 'already_shipped'
    when exists (select 1 from public.supplier_orders so where so.store_id = p_store_id and so.order_id = p_order_id
                    and so.status <> 'cancelled') then 'supplier_order'
    when not app.carrier_labels_enabled(p_store_id) then 'disabled'
  end;
  if v_reason is not null then
    update public.shipping_labels set status = 'skipped', last_error = v_reason where id = v_label.id;
    return jsonb_build_object('action', 'none', 'reason', v_reason);
  end if;

  v_addr := v_order.shipping_address;
  select coalesce(sum(coalesce(i.weight_g, 0)::bigint * (i.quantity - i.fulfilled_quantity - i.cancelled_quantity)), 0)
    into v_weight
    from public.order_items i where i.store_id = p_store_id and i.order_id = p_order_id;

  return jsonb_build_object(
    'action', 'buy',
    'environment', v_set.environment,
    'provider_rate_id', v_label.provider_rate_id,
    'quotation_id', v_order.shipping_snapshot ->> 'quotation_id',
    'carrier', v_order.shipping_snapshot ->> 'carrier',
    'service', v_order.shipping_snapshot ->> 'service',
    'ordered_at', v_order.created_at,
    'reference', v_order.display_number,
    'consignment_note', v_set.consignment_note,
    'package_type', v_set.package_type,
    'parcel', jsonb_build_object('length_cm', v_set.parcel_length_cm, 'width_cm', v_set.parcel_width_cm,
                                 'height_cm', v_set.parcel_height_cm,
                                 'weight_g', case when v_weight > 0 then v_weight else v_set.default_weight_g end),
    'to', jsonb_build_object(
      'name', btrim(v_addr ->> 'recipient_name'),
      'phone', coalesce(nullif(btrim(v_addr ->> 'phone'), ''), nullif(btrim(v_order.phone), '')),
      'email', v_order.email,
      'street', btrim(v_addr ->> 'line1'),
      'neighborhood', coalesce(nullif(btrim(v_addr ->> 'line2'), ''), btrim(v_addr ->> 'city')),
      'city', btrim(v_addr ->> 'city'),
      'state', btrim(v_addr ->> 'region'),
      'postal_code', btrim(v_addr ->> 'postal_code'),
      'country', v_addr ->> 'country'));
end
$$;

-- Justo antes de llamar a Skydropx para comprar. Devuelve false si otra
-- ejecución ya la tomó (entonces no se compra).
create function system.carrier_label_mark_purchasing(p_store_id uuid, p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
begin
  update public.shipping_labels l
     set status = 'purchasing', attempts = l.attempts + 1, purchase_started_at = now(), last_error = null
   where l.store_id = p_store_id and l.order_id = p_order_id and l.status = 'queued'
  returning l.id into v_id;
  return v_id is not null;
end
$$;

-- -----------------------------------------------------------------------------
-- 6. Resultado de Skydropx.
--    p_result.status:
--    - purchased: guía lista → registra el envío de todo lo pendiente.
--    - awaiting_label: Skydropx la creó pero aún no da número ni etiqueta.
--    - queued: no se llegó a comprar (límite de Skydropx); se reintenta.
--    - failed: Skydropx la rechazó (no se cobró); el comerciante puede reintentar.
--    - needs_review: no sabemos si se compró; revisar en Skydropx.
-- -----------------------------------------------------------------------------
create function system.carrier_label_save(p_store_id uuid, p_order_id uuid, p_result jsonb)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_label   public.shipping_labels;
  v_order   public.orders;
  v_status  text := p_result ->> 'status';
  v_error   text := nullif(p_result ->> 'error', '');
  v_ship    uuid;
  v_res     uuid;
  v_items   jsonb;
  v_inv     jsonb;
  v_pending integer;
  v_carrier text;
  v_number  text;
  v_url     text;
begin
  if v_status is null or v_status not in ('purchased', 'awaiting_label', 'queued', 'failed', 'needs_review') then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'status';
  end if;
  if v_error is not null and v_error !~ '^[a-z_]{1,40}$' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'error';
  end if;
  select * into v_order from public.orders o where o.store_id = p_store_id and o.id = p_order_id for update;
  select * into v_label from public.shipping_labels l
   where l.store_id = p_store_id and l.order_id = p_order_id for update;
  if v_order.id is null or v_label.id is null then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'label';
  end if;
  if v_label.status = 'purchased' then
    return 'purchased';   -- repetición idempotente
  end if;
  if v_label.status not in ('purchasing', 'awaiting_label') then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'label_not_in_progress';
  end if;

  if v_status in ('queued', 'failed', 'needs_review') then
    if v_label.status = 'awaiting_label' and v_status <> 'needs_review' then
      -- Ya se compró: solo falta la etiqueta; no se vuelve a comprar.
      update public.shipping_labels set last_error = v_error where id = v_label.id;
      return 'awaiting_label';
    end if;
    update public.shipping_labels set status = v_status, last_error = v_error where id = v_label.id;
    if v_status in ('failed', 'needs_review') then
      update public.orders set needs_attention = true where id = v_order.id and not needs_attention;
      insert into public.order_events (store_id, order_id, type, message, customer_visible, actor_type, metadata)
      values (p_store_id, v_order.id, 'shipping.label_failed',
              case v_status when 'failed' then 'Skydropx no compró la guía'
                            else 'Revisar en Skydropx si se compró la guía' end,
              false, 'system', jsonb_build_object('error', v_error));
    end if;
    return v_status;
  end if;

  begin
    update public.shipping_labels
       set provider_shipment_id = coalesce(p_result ->> 'provider_shipment_id', provider_shipment_id),
           carrier = coalesce(left(nullif(btrim(p_result ->> 'carrier'), ''), 80), carrier),
           service = coalesce(left(nullif(btrim(p_result ->> 'service'), ''), 80), service),
           provider_rate_id = coalesce(p_result ->> 'provider_rate_id', provider_rate_id),
           cost = coalesce((p_result ->> 'cost')::bigint, cost),
           tracking_number = nullif(btrim(p_result ->> 'tracking_number'), ''),
           tracking_url = nullif(btrim(p_result ->> 'tracking_url'), ''),
           label_url = nullif(btrim(p_result ->> 'label_url'), ''),
           status = 'awaiting_label',
           last_error = null
     where id = v_label.id
    returning * into v_label;
  exception when check_violation or invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'label';
  end;
  if v_status = 'awaiting_label' or v_label.tracking_number is null then
    return 'awaiting_label';
  end if;

  -- Guía lista: registrar el envío de todo lo pendiente (como orders_fulfill).
  if v_order.status <> 'open' or v_order.payment_status not in ('paid', 'partially_refunded')
     or exists (select 1 from public.shipments s where s.store_id = p_store_id and s.order_id = v_order.id) then
    -- El pedido cambió mientras se compraba: la guía queda comprada y a la vista,
    -- sin registrar envío; el comerciante decide.
    update public.shipping_labels set status = 'needs_review', last_error = 'order_changed' where id = v_label.id;
    update public.orders set needs_attention = true where id = v_order.id and not needs_attention;
    return 'needs_review';
  end if;

  v_carrier := coalesce(v_label.carrier, 'Skydropx');
  v_number := v_label.tracking_number;
  v_url := v_label.tracking_url;
  insert into public.shipments (store_id, order_id, carrier, tracking_number, tracking_url, shipped_at, idempotency_key)
  values (p_store_id, v_order.id, v_carrier, v_number, v_url, now(), 'skydropx-label-' || v_label.id)
  on conflict (store_id, idempotency_key) do nothing
  returning id into v_ship;
  if v_ship is null then
    select s.id into v_ship from public.shipments s
     where s.store_id = p_store_id and s.idempotency_key = 'skydropx-label-' || v_label.id;
  end if;

  select jsonb_agg(jsonb_build_object('id', i.id, 'variant_id', i.variant_id,
                                      'quantity', i.quantity - i.fulfilled_quantity - i.cancelled_quantity))
    into v_items
    from public.order_items i
   where i.store_id = p_store_id and i.order_id = v_order.id
     and i.quantity - i.fulfilled_quantity - i.cancelled_quantity > 0;
  if v_items is null then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'nothing_to_ship';
  end if;
  insert into public.shipment_items (store_id, shipment_id, order_item_id, quantity)
  select p_store_id, v_ship, (x ->> 'id')::uuid, (x ->> 'quantity')::integer from jsonb_array_elements(v_items) x;
  update public.order_items i set fulfilled_quantity = i.fulfilled_quantity + (x ->> 'quantity')::integer
    from jsonb_array_elements(v_items) x
   where i.store_id = p_store_id and i.id = (x ->> 'id')::uuid;

  select coalesce(jsonb_agg(jsonb_build_object('variant_id', x -> 'variant_id', 'quantity', (x ->> 'quantity')::integer)),
                  '[]'::jsonb)
    into v_inv
    from jsonb_array_elements(v_items) x where x ->> 'variant_id' is not null;
  select r.id into v_res from public.inventory_reservations r
   where r.store_id = p_store_id and r.order_id = v_order.id and r.status in ('committed', 'fulfilled');
  if v_res is not null and jsonb_array_length(v_inv) > 0 then
    perform app.inventory_fulfill(p_store_id, v_res, v_ship, v_inv);
  end if;

  select coalesce(sum(i.quantity - i.fulfilled_quantity - i.cancelled_quantity), 0) into v_pending
    from public.order_items i where i.store_id = p_store_id and i.order_id = v_order.id;
  perform app.set_order_actor('system');
  update public.orders set fulfillment_status = case when v_pending = 0 then 'fulfilled' else 'partially_fulfilled' end
   where id = v_order.id and fulfillment_status in ('unfulfilled', 'partially_fulfilled');
  update public.shipping_labels set status = 'purchased', shipment_id = v_ship, purchased_at = now()
   where id = v_label.id;
  insert into public.order_events (store_id, order_id, type, message, customer_visible, actor_type, metadata)
  values (p_store_id, v_order.id, 'order.shipped', 'Pedido enviado', true, 'system',
          jsonb_build_object('shipment_id', v_ship, 'carrier', v_carrier, 'tracking_number', v_number,
                             'tracking_url', v_url, 'source', 'skydropx'));
  perform app.enqueue_job('order.shipped', jsonb_build_object('order_id', v_order.id, 'shipment_id', v_ship),
                          p_store_id, 'order.shipped:' || v_ship);
  perform audit.record('order.fulfilled', 'order', v_order.id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, jsonb_build_object('shipment_id', v_ship, 'source', 'skydropx_label',
                                                'label_id', v_label.id, 'cost', v_label.cost));
  return 'purchased';
end
$$;

revoke all on function system.carrier_label_context(uuid, uuid) from public;
revoke all on function system.carrier_label_mark_purchasing(uuid, uuid) from public;
revoke all on function system.carrier_label_save(uuid, uuid, jsonb) from public;
grant execute on function system.carrier_label_context(uuid, uuid) to system_worker;
grant execute on function system.carrier_label_mark_purchasing(uuid, uuid) to system_worker;
grant execute on function system.carrier_label_save(uuid, uuid, jsonb) to system_worker;

-- -----------------------------------------------------------------------------
-- 7. Panel → Pedido: ver la guía (orders.read) y reintentar (orders.fulfill).
-- -----------------------------------------------------------------------------
create function public.orders_shipping_label(p_store_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.shipping_labels;
begin
  perform app.require_store_permission(p_store_id, 'orders.read');
  select * into v from public.shipping_labels l where l.store_id = p_store_id and l.order_id = p_order_id;
  if v.id is null then
    return null;
  end if;
  return jsonb_build_object(
    'status', v.status, 'carrier', v.carrier, 'service', v.service,
    'tracking_number', v.tracking_number, 'tracking_url', v.tracking_url, 'label_url', v.label_url,
    'cost', v.cost, 'attempts', v.attempts, 'last_error', v.last_error,
    -- Con número de envío de Skydropx ya se pagó: el panel no ofrece reintentar.
    'bought', v.provider_shipment_id is not null,
    'purchased_at', v.purchased_at, 'updated_at', v.updated_at);
end
$$;

-- Reintentar tras un rechazo, o tras revisar en Skydropx que no se compró.
create function public.orders_retry_shipping_label(p_store_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v public.shipping_labels;
begin
  perform app.require_store_permission(p_store_id, 'orders.fulfill');
  select * into v from public.shipping_labels l
   where l.store_id = p_store_id and l.order_id = p_order_id for update;
  if v.id is null then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'label';
  end if;
  if v.status not in ('failed', 'needs_review') then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'label_not_retryable';
  end if;
  -- Ya comprada (hay número de envío de Skydropx): no se compra otra.
  if v.provider_shipment_id is not null then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'label_already_bought';
  end if;
  if not app.carrier_labels_enabled(p_store_id) then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'labels_disabled';
  end if;
  update public.shipping_labels set status = 'queued', last_error = null where id = v.id;
  perform app.enqueue_job('shipping.purchase_label', jsonb_build_object('order_id', p_order_id), p_store_id,
                          'shipping.label:' || p_order_id || ':' || v.attempts);
  perform audit.record('shipping.label_retried', 'order', p_order_id,
                       (select st.organization_id from public.stores st where st.id = p_store_id), p_store_id,
                       jsonb_build_object('status', v.status, 'last_error', v.last_error), null);
  return public.orders_shipping_label(p_store_id, p_order_id);
end
$$;

-- Carta Porte de la tienda (shipping.manage). Vacío = no se envía.
create function public.shipping_carrier_save_carta_porte(p_store_id uuid, p_consignment_note text,
                                                         p_package_type text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_note text := nullif(btrim(coalesce(p_consignment_note, '')), '');
  v_pack text := upper(nullif(btrim(coalesce(p_package_type, '')), ''));
begin
  perform app.require_store_permission(p_store_id, 'shipping.manage');
  if v_note is not null and v_note !~ '^[0-9]{8}$' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'consignment_note';
  end if;
  if v_pack is not null and v_pack !~ '^[0-9A-Z]{2,4}$' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'package_type';
  end if;
  if not exists (select 1 from public.store_carrier_settings s where s.store_id = p_store_id) then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'not_connected';
  end if;
  update public.store_carrier_settings s set consignment_note = v_note, package_type = v_pack
   where s.store_id = p_store_id;
  perform audit.record('shipping.carta_porte_saved', 'store', p_store_id,
                       (select st.organization_id from public.stores st where st.id = p_store_id), p_store_id,
                       null, jsonb_build_object('consignment_note', v_note, 'package_type', v_pack));
  return jsonb_build_object('consignment_note', v_note, 'package_type', v_pack);
end
$$;

-- shipping_carrier_get ahora también devuelve la Carta Porte.
create or replace function public.shipping_carrier_get(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.store_carrier_settings;
begin
  perform app.require_store_permission(p_store_id, 'shipping.manage');
  select * into v from public.store_carrier_settings s where s.store_id = p_store_id;
  return jsonb_build_object(
    'provider', 'skydropx',
    'available', app.flag_enabled('skydropx_shipping', p_store_id),
    'connected', exists (select 1 from system.carrier_credentials c
                          where c.store_id = p_store_id and c.provider = 'skydropx'),
    'environment', coalesce(v.environment, 'production'),
    'credentials_hint', v.credentials_hint,
    'connected_at', v.connected_at,
    'verified_at', v.verified_at,
    'origin', v.origin,
    'parcel', jsonb_build_object('length_cm', coalesce(v.parcel_length_cm, 30),
                                 'width_cm', coalesce(v.parcel_width_cm, 25),
                                 'height_cm', coalesce(v.parcel_height_cm, 15),
                                 'weight_g', coalesce(v.default_weight_g, 1000)),
    'live_rates_enabled', coalesce(v.live_rates_enabled, false),
    'auto_labels_enabled', coalesce(v.auto_labels_enabled, false),
    'carta_porte', jsonb_build_object('consignment_note', v.consignment_note, 'package_type', v.package_type));
end
$$;

revoke all on function public.orders_shipping_label(uuid, uuid) from public;
revoke all on function public.orders_retry_shipping_label(uuid, uuid) from public;
revoke all on function public.shipping_carrier_save_carta_porte(uuid, text, text) from public;
grant execute on function public.orders_shipping_label(uuid, uuid) to authenticated;
grant execute on function public.orders_retry_shipping_label(uuid, uuid) to authenticated;
grant execute on function public.shipping_carrier_save_carta_porte(uuid, text, text) to authenticated;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261203000300'::text
$$;
