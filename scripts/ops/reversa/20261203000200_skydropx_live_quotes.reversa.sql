-- =============================================================================
-- Reversa de 20261203000200_skydropx_live_quotes.sql (Skydropx, etapa 2:
-- cotización en vivo en el checkout, ADR-074). 2026-12-03.
--
-- CON PÉRDIDA (solo de cotizaciones): borra las cotizaciones guardadas y la
-- elección de paquetería de los carritos abiertos (esos compradores vuelven a
-- elegir entre las tarifas fijas). Los pedidos ya hechos conservan su foto del
-- envío (shipping_snapshot) intacta. Devuelve app.calculate_cart y
-- storefront.cart_set_details a sus definiciones anteriores y deja
-- public.app_schema_version() EXACTA a 20261203000100 (lo prueba
-- scripts/ops/reversa/comprobar-0400.sh).
--
-- El código de esta rama espera 20261203000200. Orden:
--   1. desplegar el código que espera 20261203000100 (sin este cambio);
--   2. correr esto.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261203000200' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261203000200.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop function system.carrier_save_quotes(uuid, uuid, text, bigint, text, text, jsonb);
drop function system.carrier_quote_request(uuid, uuid);

-- Definiciones anteriores (20261013000600 y 20261013000500), antes de soltar la columna.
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
  v_rate_id := coalesce(p_shipping_rate_id, v_cart.shipping_rate_id);
  if v_needs then
    if v_cart.shipping_address is not null and app.address_valid(v_cart.shipping_address) then
      select coalesce(jsonb_agg(to_jsonb(o)), '[]'::jsonb) into v_options
        from app.shipping_options(p_store_id, v_cart.shipping_address, v_weight) o;
    end if;
    select * into v_rate from jsonb_to_record(
        (select o from jsonb_array_elements(v_options) o where (o ->> 'rate_id')::uuid = v_rate_id))
      as r(rate_id uuid, name text, type text, price bigint, free_over_subtotal bigint,
           est_days_min integer, est_days_max integer);
    v_ship_out := case
      when v_cart.shipping_address is null or not app.address_valid(v_cart.shipping_address)
        then jsonb_build_object('status', 'address_required')
      when v_rate.rate_id is null and v_rate_id is not null then jsonb_build_object('status', 'unavailable')
      when v_rate.rate_id is null then jsonb_build_object('status', 'rate_required')
      else jsonb_build_object('status', 'ok', 'rate_id', v_rate.rate_id, 'name', v_rate.name, 'type', v_rate.type,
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
    update public.carts set shipping_address = nullif(p_details -> 'shipping_address', 'null'::jsonb)
     where id = v_cart.id;
  end if;
  if p_details ? 'shipping_rate_id' then
    begin
      v_rate := nullif(p_details ->> 'shipping_rate_id', '')::uuid;
    exception when invalid_text_representation then
      raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'shipping_rate_id';
    end;
    if v_rate is not null and not exists (select 1 from public.shipping_rates r
                                            where r.store_id = p_store_id and r.id = v_rate and r.is_active) then
      raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'shipping_rate_id';
    end if;
    update public.carts set shipping_rate_id = v_rate where id = v_cart.id;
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

drop function app.carrier_quote_options(uuid, uuid, jsonb, bigint);
drop function app.carrier_live_enabled(uuid);
alter table public.carts drop constraint carts_one_shipping_choice;
alter table public.carts drop constraint carts_shipping_quote_fk;
alter table public.carts drop column shipping_quote_id;
drop table public.shipping_quotes;
drop table public.shipping_quote_requests;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261203000100'::text
$$;
