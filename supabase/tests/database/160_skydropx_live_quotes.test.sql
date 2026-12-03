-- =============================================================================
-- Skydropx, etapa 2 (20261203000200, ADR-074): el servidor guarda las
-- cotizaciones; el comprador solo elige una por su id y el precio sale de la
-- fila guardada. Con cotización, el pedido guarda paquetería y tarifa para la
-- guía. Una tienda (o un carrito) no puede usar cotizaciones de otro.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

select tests.create_user('owner_a', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner_a');
select tests.create_tenant('b', 'owner_b');
update public.stores set status = 'active', launched_at = now() where id in (tests.fx('store_a'), tests.fx('store_b'));

create function tests.gw(p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'storefront_gateway', true);
  execute format('select to_jsonb(t.x) from (%s) t(x)', p_sql) into v;
  perform set_config('role', 'none', true);
  return v;
end $$;
create function tests.wk(p_sql text) returns jsonb language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claims', '', true);
  perform set_config('role', 'system_worker', true);
  execute format('select to_jsonb(t.x) from (%s) t(x)', p_sql) into v;
  perform set_config('role', 'none', true);
  return v;
end $$;
create function tests.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  perform set_config('role', 'none', true);
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;
create function tests.tok(p text) returns text language sql as $$ select rpad(p, 43, 'x') $$;
create function tests.addr(p_cp text default '72000') returns jsonb language sql as $$ select jsonb_build_object(
  'recipient_name', 'Ana Ruiz', 'line1', 'Calle 1 #2', 'line2', 'Centro', 'city', 'Puebla', 'region', 'Puebla',
  'postal_code', p_cp, 'country', 'MX') $$;
create function tests.details(p_store text, p_tok text, p_details jsonb) returns jsonb language sql as $$
  select tests.gw(format('select storefront.cart_set_details(%L, %L, %L)', tests.fx('store_' || p_store),
                         tests.tok(p_tok), p_details))
$$;
create function tests.save(p_store text, p_cart uuid, p_cp text, p_weight bigint, p_status text, p_rates jsonb)
returns jsonb language sql as $$
  select tests.wk(format('select system.carrier_save_quotes(%L, %L, %L, %s, %L, %L, %L)', tests.fx('store_' || p_store),
                         p_cart, p_cp, p_weight, p_status, 'q-' || p_cp, p_rates))
$$;
create function tests.need(p_store text, p_cart uuid) returns jsonb language sql as $$
  select tests.wk(format('select system.carrier_quote_request(%L, %L)', tests.fx('store_' || p_store), p_cart))
$$;
grant execute on all functions in schema tests to storefront_gateway, system_worker;

-- Catálogo, tarifas fijas y método de pago en A y B.
select tests.login('owner_a');
select tests.set_fx('pa', (public.catalog_upsert_product(tests.fx('store_a'),
  '{"title":"Tenis","variants":[{"price":100000,"sku":"TEN-A","weight_g":1200}]}') ->> 'id')::uuid);
select public.catalog_publish_product(tests.fx('store_a'), tests.fx('pa'));
select public.inventory_adjust(tests.fx('store_a'), (select id from public.product_variants where sku = 'TEN-A'),
                               'adjustment', 5, 'Inicial');
select public.shipping_carrier_save(tests.fx('store_a'), jsonb_build_object('origin', jsonb_build_object(
  'name', 'Bodega', 'phone', '5512345678', 'street', 'Av. 1 #2', 'neighborhood', 'Roma Norte',
  'city', 'Ciudad de México', 'state', 'Ciudad de México', 'postal_code', '06700')));
select tests.logout();
select tests.login('owner_b');
select tests.set_fx('pb', (public.catalog_upsert_product(tests.fx('store_b'),
  '{"title":"Gorra","variants":[{"price":30000,"sku":"GOR-B","weight_g":200}]}') ->> 'id')::uuid);
select public.catalog_publish_product(tests.fx('store_b'), tests.fx('pb'));
select public.inventory_adjust(tests.fx('store_b'), (select id from public.product_variants where sku = 'GOR-B'),
                               'adjustment', 5, 'Inicial');
select tests.logout();

insert into public.shipping_zones (store_id, name, countries) values (tests.fx('store_a'), 'México', '{MX}')
returning tests.set_fx('zone_a', id);
insert into public.shipping_rates (store_id, zone_id, name, type, price) values
  (tests.fx('store_a'), tests.fx('zone_a'), 'Estándar', 'flat', 9900) returning tests.set_fx('flat_a', id);
insert into public.shipping_rates (store_id, zone_id, name, type, price) values
  (tests.fx('store_a'), tests.fx('zone_a'), 'Recoger en tienda', 'pickup', 0) returning tests.set_fx('pickup_a', id);
insert into public.shipping_zones (store_id, name, countries) values (tests.fx('store_b'), 'México', '{MX}')
returning tests.set_fx('zone_b', id);
insert into public.shipping_rates (store_id, zone_id, name, type, price) values
  (tests.fx('store_b'), tests.fx('zone_b'), 'Estándar B', 'flat', 5000) returning tests.set_fx('flat_b', id);
insert into public.payment_accounts (store_id, provider, status, display_name, public_config)
values (tests.fx('store_a'), 'manual', 'active', 'Transferencia', '{"instructions":"CLABE 0123"}')
returning tests.set_fx('acct', id);

-- Carritos: A1 y A2 en la tienda A, B1 en la B.
select tests.gw(format('select storefront.cart_add_item(%L, %L, %L, 1)', tests.fx('store_a'), tests.tok('a1'),
  (select id from public.product_variants where sku = 'TEN-A')));
select tests.gw(format('select storefront.cart_add_item(%L, %L, %L, 1)', tests.fx('store_a'), tests.tok('a2'),
  (select id from public.product_variants where sku = 'TEN-A')));
select tests.gw(format('select storefront.cart_add_item(%L, %L, %L, 1)', tests.fx('store_b'), tests.tok('b1'),
  (select id from public.product_variants where sku = 'GOR-B')));
select tests.set_fx('cart_a1', (tests.details('a', 'a1', jsonb_build_object('shipping_address', tests.addr())) ->> 'cart_id')::uuid);
select tests.set_fx('cart_a2', (tests.details('a', 'a2', jsonb_build_object('shipping_address', tests.addr())) ->> 'cart_id')::uuid);
select tests.set_fx('cart_b1', (tests.details('b', 'b1', jsonb_build_object('shipping_address', tests.addr())) ->> 'cart_id')::uuid);

-- --- Sin cuenta conectada: no se cotiza y siguen las tarifas fijas --------------
select is(tests.need('a', tests.fx('cart_a1')) ->> 'reason', 'disabled', 'sin cuenta conectada no se cotiza');
select tests.wk(format('select system.carrier_connect(%L, %L, %L, %L, %L)', tests.fx('store_a'), 'sandbox',
                       'v1.aaaa.bbbb.cccc', 'v1.dddd.eeee.ffff', 'ab12'));
select is(tests.need('a', tests.fx('cart_a1')) ->> 'reason', 'disabled', 'conectada pero con la cotización apagada, tampoco');
select tests.login('owner_a');
select public.shipping_carrier_save(tests.fx('store_a'), '{"live_rates_enabled": true}');
select tests.logout();

select is((select jsonb_build_object('needed', v -> 'needed', 'postal', v -> 'postal_code', 'weight', v -> 'weight_g',
                                     'colonia', v -> 'to' ->> 'neighborhood')
             from (select tests.need('a', tests.fx('cart_a1')) as v) t),
          '{"needed": true, "postal": "72000", "weight": 1200, "colonia": "Centro"}'::jsonb,
          'encendida: pide cotizar con el CP, el peso de los productos y la colonia');

-- --- El servidor guarda lo que respondió Skydropx --------------------------------
select is(tests.save('a', tests.fx('cart_a1'), '72000', 1200, 'ok', '[
  {"provider_rate_id":"r-fedex","carrier":"FedEx","service":"Express","days":1,"price":18900},
  {"provider_rate_id":"r-estafeta","carrier":"Estafeta","service":"Terrestre","days":4,"price":12500}]'),
  '2'::jsonb, 'se guardan dos tarifas');
select is(tests.need('a', tests.fx('cart_a1')) ->> 'reason', 'fresh', 'con respuesta vigente no se vuelve a cotizar');

create temp table v_a1 as select tests.details('a', 'a1', '{}'::jsonb) as v;
select is((select jsonb_agg(o ->> 'name') from v_a1, jsonb_array_elements(v -> 'shipping_options') o),
          '["Estafeta · Terrestre", "FedEx · Express", "Recoger en tienda"]'::jsonb,
          'opciones: paqueterías de la más barata a la más cara, y recoger en tienda (la tarifa fija «Estándar» queda de respaldo)');
select tests.set_fx('q_estafeta', (select (o ->> 'rate_id')::uuid from v_a1, jsonb_array_elements(v -> 'shipping_options') o
                                    where o ->> 'carrier' = 'Estafeta'));
select tests.set_fx('q_fedex', (select (o ->> 'rate_id')::uuid from v_a1, jsonb_array_elements(v -> 'shipping_options') o
                                 where o ->> 'carrier' = 'FedEx'));

select is((select array[(v -> 'shipping' ->> 'price')::bigint, (v ->> 'shipping_total')::bigint, (v ->> 'total')::bigint]
             from (select tests.details('a', 'a1', jsonb_build_object('shipping_rate_id', tests.fx('q_estafeta'))) as v) t),
          array[12500, 12500, 112500]::bigint[], 'al elegir Estafeta, el envío y el total salen de la cotización guardada');
select is((select shipping_quote_id from public.carts where id = tests.fx('cart_a1')), tests.fx('q_estafeta'),
          'el carrito recuerda la cotización (y no una tarifa fija)');

-- --- Nadie usa la cotización de otro carrito ni de otra tienda -------------------
select is(tests.err(format($$ select tests.details('a', 'a2', jsonb_build_object('shipping_rate_id', %L)) $$,
                           tests.fx('q_fedex'))), 'validation_failed/shipping_rate_id',
          'otro carrito de la misma tienda no puede usar esa cotización');
select is(tests.err(format($$ select tests.details('b', 'b1', jsonb_build_object('shipping_rate_id', %L)) $$,
                           tests.fx('q_fedex'))), 'validation_failed/shipping_rate_id',
          'ni un carrito de otra tienda');
select is((select jsonb_agg(o ->> 'name') from (select tests.details('b', 'b1', '{}'::jsonb) as v) t,
             jsonb_array_elements(v -> 'shipping_options') o), '["Estándar B"]'::jsonb,
          'la tienda B solo ve sus tarifas fijas');
select is(tests.err(format($$ select tests.save('b', %L, '72000', 1200, 'ok', '[]') $$, tests.fx('cart_a1'))),
          'not_found/cart', 'no se guardan cotizaciones de un carrito de A como si fuera de B');
select is(tests.err($$ select tests.gw('select count(*) from public.shipping_quotes') $$),
          'permission denied for table shipping_quotes', 'el gateway no lee las cotizaciones directo');
select is(tests.err(format($$ select tests.gw(format('select system.carrier_save_quotes(%%L, %%L, ''72000'', 1, ''ok'', null, ''[]'')', %L, %L)) $$,
                           tests.fx('store_a'), tests.fx('cart_a1'))),
          'permission denied for schema system', 'ni puede inventar cotizaciones');

-- --- Pedido con cotización --------------------------------------------------------
select tests.set_fx('o', (tests.gw(format('select storefront.place_order(%L, %L, %L, %s, %L, %L)', tests.fx('store_a'),
  tests.tok('a1'), jsonb_build_object('email', 'ana@example.io', 'customer_name', 'Ana Ruiz',
                                      'shipping_address', tests.addr(), 'payment_account_id', tests.fx('acct')),
  112500, 'idem-skydropx-000001', sha256(convert_to('guest-sky', 'UTF8')))) ->> 'order_id')::uuid);
select is((select array[shipping_total, total] from public.orders where id = tests.fx('o')),
          array[12500, 112500]::bigint[], 'el pedido cobra el envío cotizado');
select ok((select shipping_rate_id is null from public.orders where id = tests.fx('o')),
          'sin tarifa fija en el pedido');
select is((select shipping_snapshot - 'option_id' - 'quote_id' - 'est_days_min' - 'est_days_max' - 'free_over_subtotal' - 'rate_id'
             from public.orders where id = tests.fx('o')),
          '{"name": "Estafeta · Terrestre", "type": "carrier", "price": 12500, "carrier": "Estafeta", "service": "Terrestre",
            "provider": "skydropx", "provider_rate_id": "r-estafeta", "quotation_id": "q-72000"}'::jsonb,
          'la foto del envío guarda paquetería y tarifa de Skydropx para comprar la guía');

-- --- Cambios que invalidan la cotización -------------------------------------------
select tests.save('a', tests.fx('cart_a2'), '72000', 1200, 'ok',
  '[{"provider_rate_id":"r-dhl","carrier":"DHL","service":"Día siguiente","days":1,"price":20000}]');
select tests.set_fx('q_dhl', (select id from public.shipping_quotes where cart_id = tests.fx('cart_a2')));
select tests.details('a', 'a2', jsonb_build_object('shipping_rate_id', tests.fx('q_dhl')));
select tests.details('a', 'a2', jsonb_build_object('shipping_address', tests.addr('72500')));
select ok((select shipping_quote_id is null from public.carts where id = tests.fx('cart_a2')),
          'al cambiar el código postal se suelta la cotización');
select is((select jsonb_agg(o ->> 'name' order by o ->> 'name') from (select tests.details('a', 'a2', '{}'::jsonb) as v) t,
             jsonb_array_elements(v -> 'shipping_options') o), '["Estándar", "Recoger en tienda"]'::jsonb,
          'y sin cotización para el CP nuevo se ofrecen las tarifas fijas (respaldo)');
update public.shipping_quotes set expires_at = now() - interval '1 second' where id = tests.fx('q_dhl');
select tests.details('a', 'a2', jsonb_build_object('shipping_address', tests.addr()));
select is(tests.err(format($$ select tests.details('a', 'a2', jsonb_build_object('shipping_rate_id', %L)) $$,
                           tests.fx('q_dhl'))), 'validation_failed/shipping_rate_id', 'una cotización vencida no se acepta');

-- --- Falla de Skydropx: espera y límite ---------------------------------------------
select tests.save('a', tests.fx('cart_a2'), '72500', 1200, 'failed', null);
select ok(tests.details('a', 'a2', jsonb_build_object('shipping_address', tests.addr('72500'))) -> 'shipping_options'
            @> '[{"name": "Estándar"}]', 'si Skydropx falla, el checkout sigue con las tarifas fijas');
select is(tests.need('a', tests.fx('cart_a2')) ->> 'reason', 'limited', 'tras un fallo se espera antes de reintentar');
update public.shipping_quote_requests set created_at = now() - interval '10 minutes' where cart_id = tests.fx('cart_a2');
insert into public.shipping_quote_requests (store_id, cart_id, postal_code, weight_g, status)
select tests.fx('store_a'), tests.fx('cart_a2'), '0' || g || '000', 1200, 'empty' from generate_series(1001, 1006) g;
select is(tests.need('a', tests.fx('cart_a2')) ->> 'reason', 'limited', 'máximo 8 cotizaciones por carrito y hora');

update public.shipping_quotes set expires_at = now() + interval '1 hour' where id = tests.fx('q_dhl');
select tests.save('a', tests.fx('cart_a2'), '72500', 1200, 'ok',
  '[{"provider_rate_id":"r-ups","carrier":"UPS","service":"Ahorro","days":3,"price":11000}]');
select is(tests.err(format($$ select tests.details('a', 'a2', jsonb_build_object('shipping_rate_id', %L)) $$,
                           tests.fx('q_dhl'))),
          'validation_failed/shipping_rate_id', 'una cotización reemplazada por otra más nueva ya no se acepta');

-- --- Kill switch de la plataforma ---------------------------------------------------
update public.feature_flags set kill_switch = true where key = 'skydropx_shipping';
select is((select count(*)::int from (select tests.details('a', 'a2', '{}'::jsonb) as v) t,
             jsonb_array_elements(v -> 'shipping_options') o where o ->> 'type' = 'carrier'), 0,
          'con la plataforma pausada no se ofrecen cotizaciones');

select is(public.app_schema_version(), '20261203000200', 'versión de la base');

select * from finish();
rollback;
