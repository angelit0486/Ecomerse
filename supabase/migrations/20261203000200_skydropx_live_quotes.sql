-- =============================================================================
-- ADR-074 · Skydropx, etapa 2: cotizar en vivo en el checkout.
--
-- - El servidor (fuera de transacción, §44.10) pide a Skydropx el precio para el
--   CP y el peso del carrito y lo GUARDA aquí con system.carrier_save_quotes. El
--   navegador solo elige una cotización por su id: el precio sale siempre de la
--   fila guardada (regla 8).
-- - Una cotización vale 12 h, para su carrito, su CP y su peso. Si algo cambia,
--   se vuelve a cotizar; si Skydropx falla, el checkout usa las tarifas fijas.
-- - Límite por carrito: 8 cotizaciones por hora; tras un fallo, 2 min de espera.
-- - orders.shipping_rate_id sigue apuntando solo a tarifas fijas: con una
--   cotización queda vacío y la foto del envío (shipping_snapshot, inmutable)
--   guarda paquetería, servicio y la tarifa de Skydropx para comprar la guía.
-- - Tablas nuevas sin grants (§44.4): solo funciones system.* y app.* las leen.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Cada consulta a Skydropx (también las vacías o fallidas: límite y espera).
-- -----------------------------------------------------------------------------
create table public.shipping_quote_requests (
  id            uuid primary key default app.uuid_v7(),
  store_id      uuid not null references public.stores (id) on delete restrict,
  cart_id       uuid not null,
  postal_code   text not null check (postal_code ~ '^[A-Za-z0-9 -]{3,12}$'),
  weight_g      bigint not null check (weight_g >= 0),
  status        text not null check (status in ('ok', 'empty', 'failed')),
  quotation_id  text check (quotation_id is null or quotation_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  created_at    timestamptz not null default now(),
  unique (store_id, id),
  foreign key (store_id, cart_id) references public.carts (store_id, id) on delete cascade
);
create index shipping_quote_requests_cart_idx on public.shipping_quote_requests (store_id, cart_id, created_at desc);
create trigger shipping_quote_requests_prevent_tenant_change before update on public.shipping_quote_requests
  for each row execute function app.prevent_tenant_change();
alter table public.shipping_quote_requests enable row level security;
alter table public.shipping_quote_requests force row level security;
revoke all on table public.shipping_quote_requests from public, anon, authenticated, service_role;

-- -----------------------------------------------------------------------------
-- 2. Tarifas devueltas (en centavos, ya normalizadas por el servidor).
-- -----------------------------------------------------------------------------
create table public.shipping_quotes (
  id                uuid primary key default app.uuid_v7(),
  store_id          uuid not null references public.stores (id) on delete restrict,
  request_id        uuid not null,
  cart_id           uuid not null,
  provider          text not null default 'skydropx' check (provider = 'skydropx'),
  provider_rate_id  text not null check (provider_rate_id ~ '^[A-Za-z0-9_-]{1,80}$'),
  carrier           text not null check (char_length(btrim(carrier)) between 1 and 60),
  service           text not null check (char_length(btrim(service)) between 1 and 80),
  days              integer check (days is null or days between 0 and 60),
  price             bigint not null check (price between 0 and 100000000),
  currency          text not null default 'MXN' check (currency = 'MXN'),
  expires_at        timestamptz not null,
  created_at        timestamptz not null default now(),
  unique (store_id, id),
  foreign key (store_id, request_id) references public.shipping_quote_requests (store_id, id) on delete cascade,
  foreign key (store_id, cart_id) references public.carts (store_id, id) on delete cascade
);
create index shipping_quotes_request_idx on public.shipping_quotes (store_id, request_id);
create index shipping_quotes_cart_idx on public.shipping_quotes (store_id, cart_id);
create trigger shipping_quotes_prevent_tenant_change before update on public.shipping_quotes
  for each row execute function app.prevent_tenant_change();
alter table public.shipping_quotes enable row level security;
alter table public.shipping_quotes force row level security;
revoke all on table public.shipping_quotes from public, anon, authenticated, service_role;

-- 3. La cotización elegida en el carrito (excluyente con shipping_rate_id).
alter table public.carts add column shipping_quote_id uuid;
alter table public.carts add constraint carts_shipping_quote_fk
  foreign key (store_id, shipping_quote_id) references public.shipping_quotes (store_id, id)
  on delete set null (shipping_quote_id);
create index carts_shipping_quote_idx on public.carts (store_id, shipping_quote_id);
alter table public.carts add constraint carts_one_shipping_choice
  check (shipping_rate_id is null or shipping_quote_id is null);

-- -----------------------------------------------------------------------------
-- 4. ¿Hay cotización en vivo para este carrito? (tienda, bandera y cuenta).
-- -----------------------------------------------------------------------------
create function app.carrier_live_enabled(p_store_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select s.live_rates_enabled and s.origin is not null
                     from public.store_carrier_settings s where s.store_id = p_store_id), false)
     and exists (select 1 from system.carrier_credentials c where c.store_id = p_store_id and c.provider = 'skydropx')
     and app.flag_enabled('skydropx_shipping', p_store_id)
$$;
revoke all on function app.carrier_live_enabled(uuid) from public;

-- Opciones de paquetería vigentes de la última consulta buena para este CP y peso.
create function app.carrier_quote_options(p_store_id uuid, p_cart_id uuid, p_address jsonb, p_weight_g bigint)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select case when not app.carrier_live_enabled(p_store_id) or (p_address ->> 'country') <> 'MX'
              then '[]'::jsonb
         else coalesce((
    select jsonb_agg(jsonb_build_object(
             'rate_id', q.id, 'name', q.carrier || ' · ' || q.service, 'type', 'carrier',
             'price', q.price, 'free_over_subtotal', null, 'est_days_min', q.days, 'est_days_max', q.days,
             'carrier', q.carrier, 'service', q.service, 'provider_rate_id', q.provider_rate_id,
             'quotation_id', r.quotation_id)
           order by q.price, q.days nulls last, q.carrier)
      from public.shipping_quotes q
      join public.shipping_quote_requests r on r.store_id = q.store_id and r.id = q.request_id
     where q.store_id = p_store_id and q.cart_id = p_cart_id and q.expires_at > now()
       and r.id = (select r2.id from public.shipping_quote_requests r2
                    where r2.store_id = p_store_id and r2.cart_id = p_cart_id and r2.status = 'ok'
                      and r2.postal_code = btrim(p_address ->> 'postal_code') and r2.weight_g = p_weight_g
                    order by r2.created_at desc limit 1)), '[]'::jsonb) end
$$;
revoke all on function app.carrier_quote_options(uuid, uuid, jsonb, bigint) from public;

-- -----------------------------------------------------------------------------
-- 5. Cálculo del carrito: las cotizaciones vigentes entran como opciones.
-- -----------------------------------------------------------------------------
create or replace function app.calculate_cart(p_store_id uuid, p_cart_id uuid, p_shipping_rate_id uuid default null,
                                              p_discount_code text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_store    public.stores;
  v_cart     public.carts;
  v_lines    jsonb;
  v_sellable jsonb;
  v_weight   bigint;
  v_needs    boolean;
  v_subtotal bigint;
  v_code     text := nullif(upper(btrim(coalesce(p_discount_code, ''))), '');
  v_disc     record;
  v_disc_out jsonb;
  v_rate     record;
  v_rate_id  uuid;
  v_ship_out jsonb;
  v_options  jsonb := '[]'::jsonb;
  v_totals   jsonb;
  v_merged   jsonb := '[]'::jsonb;
  v_i        integer := 0;
  v_line     jsonb;
  v_quotes   jsonb := '[]'::jsonb;
begin
  select * into v_store from public.stores s where s.id = p_store_id;
  select * into v_cart from public.carts c where c.store_id = p_store_id and c.id = p_cart_id;
  if v_store.id is null or v_cart.id is null then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'cart';
  end if;

  select coalesce(jsonb_agg(l order by l ->> 'added_at', l ->> 'variant_id'), '[]'::jsonb) into v_lines
    from (
      select jsonb_build_object(
               'variant_id', v.id, 'product_id', p.id, 'product_title', p.title, 'product_slug', p.slug,
               'product_type', p.product_type,
               'variant_title', nullif((select string_agg(ov.value, ' / ' order by o.position)
                                          from public.variant_option_values vov
                                          join public.product_option_values ov on ov.id = vov.option_value_id
                                          join public.product_options o on o.id = ov.option_id
                                         where vov.variant_id = v.id), ''),
               'option_values', coalesce((select jsonb_object_agg(o.name, ov.value)
                                            from public.variant_option_values vov
                                            join public.product_option_values ov on ov.id = vov.option_value_id
                                            join public.product_options o on o.id = ov.option_id
                                           where vov.variant_id = v.id), '{}'::jsonb),
               'sku', v.sku, 'unit_price', v.price, 'compare_at_price', v.compare_at_price,
               'quantity', ci.quantity, 'weight_g', coalesce(v.weight_g, 0),
               'requires_shipping', v.requires_shipping,
               'image', coalesce(
                  (select jsonb_build_object('path', m.storage_path, 'alt', m.alt_text) from public.media m
                    where m.store_id = v.store_id and m.id = v.image_id and m.status = 'ready' and m.deleted_at is null),
                  app.product_cover(p.store_id, p.id)),
               'added_at', ci.created_at,
               'state', case
                 when v.deleted_at is not null or v.status <> 'active' or p.deleted_at is not null
                      or p.status <> 'active' or p.product_type <> 'physical' then 'unavailable'
                 when v.track_inventory and v.inventory_policy = 'deny'
                      and coalesce((select sum(l.available) from public.inventory_levels l
                                      join public.inventory_locations loc on loc.store_id = l.store_id
                                       and loc.id = l.location_id and loc.is_active
                                     where l.store_id = v.store_id and l.variant_id = v.id), 0) < ci.quantity
                      then 'insufficient_stock'
                 else 'ok' end,
               'available_quantity', case when v.track_inventory and v.inventory_policy = 'deny' then
                  greatest(coalesce((select sum(l.available) from public.inventory_levels l
                                       join public.inventory_locations loc on loc.store_id = l.store_id
                                        and loc.id = l.location_id and loc.is_active
                                      where l.store_id = v.store_id and l.variant_id = v.id), 0), 0) end
             ) as l
        from public.cart_items ci
        join public.product_variants v on v.store_id = ci.store_id and v.id = ci.variant_id
        join public.products p on p.store_id = v.store_id and p.id = v.product_id
       where ci.store_id = p_store_id and ci.cart_id = p_cart_id
    ) x;

  select coalesce(jsonb_agg(l order by n), '[]'::jsonb) into v_sellable
    from jsonb_array_elements(v_lines) with ordinality e(l, n) where l ->> 'state' <> 'unavailable';
  select coalesce(sum((l ->> 'weight_g')::bigint * (l ->> 'quantity')::integer)
                    filter (where (l ->> 'requires_shipping')::boolean), 0),
         coalesce(bool_or((l ->> 'requires_shipping')::boolean), false),
         coalesce(sum((l ->> 'unit_price')::bigint * (l ->> 'quantity')::integer), 0)
    into v_weight, v_needs, v_subtotal
    from jsonb_array_elements(v_sellable) l;

  -- Descuento
  if v_code is not null then
    select * into v_disc from app.discount_status(p_store_id, v_code, v_subtotal, v_cart.email);
    if v_disc.status = 'ok' and v_disc.type = 'free_shipping' and not v_needs then
      v_disc.status := 'not_applicable';
    end if;
    -- Un código no válido no revela si existe, su tipo ni su valor (Gate F6).
    v_disc_out := case
      when v_disc.status = 'ok' then
        jsonb_build_object('code', v_code, 'status', 'ok', 'type', v_disc.type, 'value', v_disc.value,
                           'min_subtotal', v_disc.min_subtotal)
      else jsonb_build_object('code', v_code,
                              'status', case when v_disc.status in ('inactive', 'not_started') then 'not_found'
                                             else v_disc.status end,
                              'min_subtotal', case when v_disc.status = 'min_subtotal' then v_disc.min_subtotal end)
    end;
  end if;

  -- Envío: opciones para la dirección del carrito y tarifa elegida.
  -- ADR-074 (E2): la opción elegida puede ser una tarifa fija (shipping_rate_id)
  -- o una cotización de Skydropx guardada por el servidor (shipping_quote_id).
  v_rate_id := coalesce(p_shipping_rate_id, v_cart.shipping_rate_id, v_cart.shipping_quote_id);
  if v_needs then
    if v_cart.shipping_address is not null and app.address_valid(v_cart.shipping_address) then
      select coalesce(jsonb_agg(to_jsonb(o)), '[]'::jsonb) into v_options
        from app.shipping_options(p_store_id, v_cart.shipping_address, v_weight) o;
      v_quotes := app.carrier_quote_options(p_store_id, p_cart_id, v_cart.shipping_address, v_weight);
      if jsonb_array_length(v_quotes) > 0 then
        -- Con precio real de paquetería, de las tarifas fijas quedan recoger en
        -- tienda y el envío gratis ya alcanzado; las demás son el respaldo.
        v_options := v_quotes || coalesce(
          (select jsonb_agg(o) from jsonb_array_elements(v_options) o
            where o ->> 'type' = 'pickup'
               or (o ->> 'type' = 'free_over' and v_subtotal >= (o ->> 'free_over_subtotal')::bigint)),
          '[]'::jsonb);
      end if;
    end if;
    select * into v_rate from jsonb_to_record(
        (select o from jsonb_array_elements(v_options) o where (o ->> 'rate_id')::uuid = v_rate_id))
      as r(rate_id uuid, name text, type text, price bigint, free_over_subtotal bigint,
           est_days_min integer, est_days_max integer, carrier text, service text,
           provider_rate_id text, quotation_id text);
    v_ship_out := case
      when v_cart.shipping_address is null or not app.address_valid(v_cart.shipping_address)
        then jsonb_build_object('status', 'address_required')
      when v_rate.rate_id is null and v_rate_id is not null then jsonb_build_object('status', 'unavailable')
      when v_rate.rate_id is null then jsonb_build_object('status', 'rate_required')
      -- Cotización: rate_id queda vacío (orders.shipping_rate_id apunta a tarifas
      -- fijas); la foto del pedido guarda la cotización para comprar la guía.
      when v_rate.type = 'carrier' then
        jsonb_build_object('status', 'ok', 'rate_id', null, 'option_id', v_rate.rate_id, 'quote_id', v_rate.rate_id,
                           'name', v_rate.name, 'type', 'carrier', 'price', v_rate.price,
                           'free_over_subtotal', null, 'est_days_min', v_rate.est_days_min,
                           'est_days_max', v_rate.est_days_max, 'provider', 'skydropx',
                           'carrier', v_rate.carrier, 'service', v_rate.service,
                           'provider_rate_id', v_rate.provider_rate_id, 'quotation_id', v_rate.quotation_id)
      else jsonb_build_object('status', 'ok', 'rate_id', v_rate.rate_id, 'option_id', v_rate.rate_id,
                              'name', v_rate.name, 'type', v_rate.type,
                              'price', v_rate.price, 'free_over_subtotal', v_rate.free_over_subtotal,
                              'est_days_min', v_rate.est_days_min, 'est_days_max', v_rate.est_days_max)
    end;
  else
    v_ship_out := jsonb_build_object('status', 'not_required');
  end if;

  v_totals := app.cart_totals(
    (select coalesce(jsonb_agg(jsonb_build_object('unit_price', l -> 'unit_price', 'quantity', l -> 'quantity')
                               order by n), '[]'::jsonb)
       from jsonb_array_elements(v_sellable) with ordinality e(l, n)),
    jsonb_build_object(
      'tax_rate_bps', v_store.tax_rate_bps, 'prices_include_tax', v_store.prices_include_tax,
      'tax_applies_to_shipping', v_store.tax_applies_to_shipping,
      'discount', case when v_disc_out ->> 'status' = 'ok'
                       then jsonb_build_object('type', v_disc_out -> 'type', 'value', v_disc_out -> 'value') end,
      'shipping', case when v_ship_out ->> 'status' = 'ok' then v_ship_out end));

  -- Unir el cálculo por línea con los datos de cada línea vendible.
  for v_line in select * from jsonb_array_elements(v_sellable) loop
    v_merged := v_merged || (v_line || (v_totals -> 'lines' -> v_i));
    v_i := v_i + 1;
  end loop;
  v_merged := v_merged || coalesce((select jsonb_agg(l order by n) from jsonb_array_elements(v_lines)
                                       with ordinality e(l, n) where l ->> 'state' = 'unavailable'), '[]'::jsonb);

  return jsonb_build_object(
    'cart_id', v_cart.id, 'currency', v_store.currency, 'prices_include_tax', v_store.prices_include_tax,
    'tax_rate_bps', v_store.tax_rate_bps, 'tax_applies_to_shipping', v_store.tax_applies_to_shipping,
    'email', v_cart.email, 'shipping_address', v_cart.shipping_address,
    'lines', v_merged, 'item_count', (select coalesce(sum((l ->> 'quantity')::integer), 0)
                                        from jsonb_array_elements(v_sellable) l),
    'requires_shipping', v_needs, 'weight_g', v_weight,
    'discount', case when v_disc_out is null then null
                     else v_disc_out || jsonb_build_object('amount', case when v_disc_out ->> 'status' = 'ok'
                                                                          then v_totals -> 'discount_total' else to_jsonb(0) end) end,
    'shipping', v_ship_out, 'shipping_options', v_options,
    'subtotal', v_totals -> 'subtotal', 'discount_total', v_totals -> 'discount_total',
    'shipping_total', v_totals -> 'shipping_total', 'tax_total', v_totals -> 'tax_total',
    'total', v_totals -> 'total',
    'has_unavailable', exists (select 1 from jsonb_array_elements(v_lines) l where l ->> 'state' = 'unavailable'),
    'has_insufficient_stock', exists (select 1 from jsonb_array_elements(v_lines) l
                                       where l ->> 'state' = 'insufficient_stock'));
end
$$;

-- -----------------------------------------------------------------------------
-- 6. Elegir forma de envío: tarifa fija o cotización vigente de este carrito.
-- -----------------------------------------------------------------------------
create or replace function storefront.cart_set_details(p_store_id uuid, p_token text, p_details jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_cart  public.carts := app.cart_for_token(p_store_id, p_token);
  v_email text;
  v_code  text;
  v_rate  uuid;
begin
  if v_cart.id is null or not app.store_accepts_carts(p_store_id, false) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'cart';
  end if;
  if jsonb_typeof(p_details) is distinct from 'object' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'details';
  end if;
  perform 1 from public.carts c where c.id = v_cart.id for update;

  if p_details ? 'email' then
    v_email := nullif(lower(btrim(p_details ->> 'email')), '');
    if v_email is not null and (char_length(v_email) > 254 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then
      raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'email';
    end if;
    update public.carts set email = v_email where id = v_cart.id;
  end if;
  if p_details ? 'shipping_address' then
    if jsonb_typeof(p_details -> 'shipping_address') <> 'null'
       and not app.address_valid(p_details -> 'shipping_address') then
      raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'shipping_address';
    end if;
    -- ADR-074: una cotización vale para su código postal; si cambia, se suelta.
    update public.carts c
       set shipping_address = nullif(p_details -> 'shipping_address', 'null'::jsonb),
           shipping_quote_id = case when (c.shipping_address ->> 'postal_code')
                                         is not distinct from (p_details -> 'shipping_address' ->> 'postal_code')
                                    then c.shipping_quote_id end
     where c.id = v_cart.id;
  end if;
  if p_details ? 'shipping_rate_id' then
    begin
      v_rate := nullif(p_details ->> 'shipping_rate_id', '')::uuid;
    exception when invalid_text_representation then
      raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'shipping_rate_id';
    end;
    if v_rate is null then
      update public.carts set shipping_rate_id = null, shipping_quote_id = null where id = v_cart.id;
    elsif exists (select 1 from public.shipping_rates r
                   where r.store_id = p_store_id and r.id = v_rate and r.is_active) then
      update public.carts set shipping_rate_id = v_rate, shipping_quote_id = null where id = v_cart.id;
    -- ADR-074: cotización de Skydropx de ESTE carrito y vigente. El precio sale de
    -- la fila guardada por el servidor, nunca del navegador (regla 8).
    elsif exists (select 1 from public.shipping_quotes q
                   where q.store_id = p_store_id and q.cart_id = v_cart.id and q.id = v_rate
                     and q.expires_at > now()) then
      update public.carts set shipping_quote_id = v_rate, shipping_rate_id = null where id = v_cart.id;
    else
      raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'shipping_rate_id';
    end if;
  end if;
  if p_details ? 'discount_code' then
    v_code := nullif(upper(btrim(coalesce(p_details ->> 'discount_code', ''))), '');
    -- Enumeración de códigos (A20, T-11): 10 intentos por carrito y hora.
    if v_code is not null and not app.rate_limit_take('discount:cart:' || v_cart.id, 10, 3600) then
      raise exception using errcode = 'P0001', message = 'rate_limited', detail = 'discount_code';
    end if;
    if v_code is not null and v_code !~ '^[A-Z0-9][A-Z0-9_-]{2,31}$' then
      raise exception using errcode = 'P0001', message = 'discount_invalid', detail = 'not_found';
    end if;
    update public.carts set discount_code = v_code where id = v_cart.id;
  end if;
  return app.cart_view(app.cart_touch(v_cart.id));
end
$$;

-- -----------------------------------------------------------------------------
-- 7. Worker: ¿hace falta cotizar? y guardar lo que respondió Skydropx.
-- -----------------------------------------------------------------------------
create function system.carrier_quote_request(p_store_id uuid, p_cart_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cart   public.carts;
  v_calc   jsonb;
  v_addr   jsonb;
  v_postal text;
  v_weight bigint;
  v_set    public.store_carrier_settings;
begin
  select * into v_cart from public.carts c where c.store_id = p_store_id and c.id = p_cart_id;
  if v_cart.id is null or v_cart.status <> 'active' or not app.carrier_live_enabled(p_store_id) then
    return jsonb_build_object('needed', false, 'reason', 'disabled');
  end if;
  v_calc := app.calculate_cart(p_store_id, p_cart_id, null, null);
  v_addr := v_cart.shipping_address;
  if not (v_calc ->> 'requires_shipping')::boolean or v_addr is null or not app.address_valid(v_addr)
     or v_addr ->> 'country' <> 'MX' or btrim(v_addr ->> 'postal_code') !~ '^[0-9]{5}$' then
    return jsonb_build_object('needed', false, 'reason', 'address');
  end if;
  v_postal := btrim(v_addr ->> 'postal_code');
  v_weight := (v_calc ->> 'weight_g')::bigint;
  -- Ya hay respuesta vigente (buena o vacía) para este CP y peso.
  if exists (select 1 from public.shipping_quote_requests r
              where r.store_id = p_store_id and r.cart_id = p_cart_id and r.status in ('ok', 'empty')
                and r.postal_code = v_postal and r.weight_g = v_weight
                and r.created_at > now() - interval '12 hours') then
    return jsonb_build_object('needed', false, 'reason', 'fresh');
  end if;
  -- Espera tras un fallo y límite por carrito (Skydropx admite 2 req/s por cuenta).
  if exists (select 1 from public.shipping_quote_requests r
              where r.store_id = p_store_id and r.cart_id = p_cart_id and r.status = 'failed'
                and r.created_at > now() - interval '2 minutes')
     or (select count(*) from public.shipping_quote_requests r
          where r.store_id = p_store_id and r.cart_id = p_cart_id
            and r.created_at > now() - interval '1 hour') >= 8 then
    return jsonb_build_object('needed', false, 'reason', 'limited');
  end if;
  select * into v_set from public.store_carrier_settings s where s.store_id = p_store_id;
  return jsonb_build_object(
    'needed', true, 'postal_code', v_postal, 'weight_g', v_weight,
    -- Peso del paquete: el de los productos o, si no tienen, el típico de la tienda.
    'parcel_weight_g', case when v_weight > 0 then v_weight else v_set.default_weight_g end,
    'to', jsonb_build_object('postal_code', v_postal, 'state', btrim(v_addr ->> 'region'),
                             'city', btrim(v_addr ->> 'city'),
                             'neighborhood', coalesce(nullif(btrim(v_addr ->> 'line2'), ''), btrim(v_addr ->> 'city'))));
end
$$;

create function system.carrier_save_quotes(p_store_id uuid, p_cart_id uuid, p_postal_code text, p_weight_g bigint,
                                           p_status text, p_quotation_id text, p_rates jsonb)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_request uuid;
  v_count   integer := 0;
  v_rate    jsonb;
begin
  if p_status not in ('ok', 'empty', 'failed') then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'status';
  end if;
  if not exists (select 1 from public.carts c where c.store_id = p_store_id and c.id = p_cart_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'cart';
  end if;
  insert into public.shipping_quote_requests (store_id, cart_id, postal_code, weight_g, status, quotation_id)
  values (p_store_id, p_cart_id, p_postal_code, p_weight_g,
          case when p_status = 'ok' and jsonb_array_length(coalesce(p_rates, '[]'::jsonb)) = 0 then 'empty'
               else p_status end,
          p_quotation_id)
  returning id into v_request;
  if p_status = 'ok' then
    for v_rate in select * from jsonb_array_elements(coalesce(p_rates, '[]'::jsonb)) limit 20 loop
      insert into public.shipping_quotes (store_id, request_id, cart_id, provider_rate_id, carrier, service, days,
                                          price, currency, expires_at)
      values (p_store_id, v_request, p_cart_id, v_rate ->> 'provider_rate_id', left(btrim(v_rate ->> 'carrier'), 60),
              left(btrim(v_rate ->> 'service'), 80), (v_rate ->> 'days')::integer, (v_rate ->> 'price')::bigint,
              coalesce(v_rate ->> 'currency', 'MXN'), now() + interval '12 hours');
      v_count := v_count + 1;
    end loop;
    if v_count > 0 then
      -- Las cotizaciones anteriores de este carrito dejan de valer (no se eligen por id).
      update public.shipping_quotes q set expires_at = now()
       where q.store_id = p_store_id and q.cart_id = p_cart_id and q.request_id <> v_request and q.expires_at > now();
      -- Precios nuevos: se suelta lo elegido antes (salvo recoger en tienda) para
      -- que el checkout vuelva a preseleccionar la opción más barata.
      update public.carts c
         set shipping_quote_id = null,
             shipping_rate_id = case when exists (select 1 from public.shipping_rates r
                                                   where r.store_id = c.store_id and r.id = c.shipping_rate_id
                                                     and r.type = 'pickup')
                                     then c.shipping_rate_id end
       where c.store_id = p_store_id and c.id = p_cart_id;
    end if;
  end if;
  return v_count;
end
$$;

revoke all on function system.carrier_quote_request(uuid, uuid) from public;
revoke all on function system.carrier_save_quotes(uuid, uuid, text, bigint, text, text, jsonb) from public;
grant execute on function system.carrier_quote_request(uuid, uuid) to system_worker;
grant execute on function system.carrier_save_quotes(uuid, uuid, text, bigint, text, text, jsonb) to system_worker;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261203000200'::text
$$;
