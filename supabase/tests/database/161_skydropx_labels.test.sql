-- =============================================================================
-- Skydropx, etapa 3 (20261203000300, ADR-074): al pagarse un pedido con
-- paquetería de Skydropx se encola la compra de la guía; el worker la marca
-- «purchasing» antes de llamar a Skydropx (nunca dos compras), guarda el
-- resultado y registra el envío. Ninguna tienda ve ni toca guías de otra.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(38);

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
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;
create function tests.tok(p text) returns text language sql as $$ select rpad(p, 43, 'x') $$;
create function tests.addr() returns jsonb language sql as $$ select jsonb_build_object(
  'recipient_name', 'Ana Ruiz', 'line1', 'Calle 1 #2', 'line2', 'Centro', 'city', 'Puebla', 'region', 'Puebla',
  'postal_code', '72000', 'country', 'MX', 'phone', '2221234567') $$;
create function tests.details(p_tok text, p_details jsonb) returns jsonb language sql as $$
  select tests.gw(format('select storefront.cart_set_details(%L, %L, %L)', tests.fx('store_a'), tests.tok(p_tok), p_details))
$$;
create function tests.ctx(p_store text, p_order uuid) returns jsonb language sql as $$
  select tests.wk(format('select system.carrier_label_context(%L, %L)', tests.fx('store_' || p_store), p_order))
$$;
create function tests.lsave(p_store text, p_order uuid, p_result jsonb) returns jsonb language sql as $$
  select tests.wk(format('select system.carrier_label_save(%L, %L, %L)', tests.fx('store_' || p_store), p_order, p_result))
$$;
create function tests.purchasing(p_order uuid) returns jsonb language sql as $$
  select tests.wk(format('select system.carrier_label_mark_purchasing(%L, %L)', tests.fx('store_a'), p_order))
$$;
create function tests.label(p_order uuid) returns public.shipping_labels language sql as $$
  select * from public.shipping_labels where order_id = p_order
$$;
-- Carrito con un par de tenis; con p_quote, elige la cotización de Skydropx.
create function tests.order(p_tok text, p_quote boolean, p_idem text) returns uuid language plpgsql as $$
declare v_cart uuid; v_choice uuid; v_total bigint;
begin
  perform tests.gw(format('select storefront.cart_add_item(%L, %L, %L, 1)', tests.fx('store_a'), tests.tok(p_tok),
                          (select id from public.product_variants where sku = 'TEN-A')));
  v_cart := (tests.details(p_tok, jsonb_build_object('shipping_address', tests.addr())) ->> 'cart_id')::uuid;
  if p_quote then
    perform tests.wk(format('select system.carrier_save_quotes(%L, %L, ''72000'', 1200, ''ok'', ''q-1'', %L)',
      tests.fx('store_a'), v_cart,
      '[{"provider_rate_id":"r-estafeta","carrier":"Estafeta","service":"Terrestre","days":4,"price":12500}]'));
    v_choice := (select id from public.shipping_quotes where cart_id = v_cart);
  else
    v_choice := tests.fx('flat_a');
  end if;
  v_total := (tests.details(p_tok, jsonb_build_object('shipping_rate_id', v_choice)) ->> 'total')::bigint;
  return (tests.gw(format('select storefront.place_order(%L, %L, %L, %s, %L, %L)', tests.fx('store_a'),
    tests.tok(p_tok), jsonb_build_object('email', 'ana@example.io', 'customer_name', 'Ana Ruiz', 'phone', '2221234567',
                                         'shipping_address', tests.addr(), 'payment_account_id', tests.fx('acct')),
    v_total, p_idem, sha256(convert_to(p_idem, 'UTF8')))) ->> 'order_id')::uuid;
end $$;
create function tests.pay(p_order uuid) returns void language plpgsql as $$
begin
  perform tests.login('owner_a');
  perform public.orders_mark_paid_manual(tests.fx('store_a'), p_order, 'Transferencia recibida');
  perform tests.logout();
end $$;
grant execute on all functions in schema tests to storefront_gateway, system_worker;

-- Tienda A: catálogo, tarifa fija, pago manual y Skydropx con las dos opciones encendidas.
select tests.login('owner_a');
select tests.set_fx('pa', (public.catalog_upsert_product(tests.fx('store_a'),
  '{"title":"Tenis","variants":[{"price":100000,"sku":"TEN-A","weight_g":1200}]}') ->> 'id')::uuid);
select public.catalog_publish_product(tests.fx('store_a'), tests.fx('pa'));
select public.inventory_adjust(tests.fx('store_a'), (select id from public.product_variants where sku = 'TEN-A'),
                               'adjustment', 10, 'Inicial');
select public.shipping_carrier_save(tests.fx('store_a'), jsonb_build_object('origin', jsonb_build_object(
  'name', 'Bodega', 'phone', '5512345678', 'street', 'Av. 1 #2', 'neighborhood', 'Roma Norte',
  'city', 'Ciudad de México', 'state', 'Ciudad de México', 'postal_code', '06700')));
select tests.logout();
insert into public.shipping_zones (store_id, name, countries) values (tests.fx('store_a'), 'México', '{MX}')
returning tests.set_fx('zone_a', id);
insert into public.shipping_rates (store_id, zone_id, name, type, price) values
  (tests.fx('store_a'), tests.fx('zone_a'), 'Estándar', 'flat', 9900) returning tests.set_fx('flat_a', id);
insert into public.payment_accounts (store_id, provider, status, display_name, public_config)
values (tests.fx('store_a'), 'manual', 'active', 'Transferencia', '{"instructions":"CLABE 0123"}')
returning tests.set_fx('acct', id);
select tests.wk(format('select system.carrier_connect(%L, %L, %L, %L, %L)', tests.fx('store_a'), 'sandbox',
                       'v1.aaaa.bbbb.cccc', 'v1.dddd.eeee.ffff', 'ab12'));
select tests.login('owner_a');
select public.shipping_carrier_save(tests.fx('store_a'), '{"live_rates_enabled": true, "auto_labels_enabled": true}');
select tests.logout();

-- --- Al pagarse, se encola la compra (y antes no) ----------------------------------
select tests.set_fx('o1', tests.order('o1', true, 'idem-label-00000001'));
select ok(tests.label(tests.fx('o1')) is null, 'sin pago no hay guía');
select tests.pay(tests.fx('o1'));
select is((select array[l.status, l.provider_rate_id, l.carrier, l.service] from tests.label(tests.fx('o1')) l),
          array['queued', 'r-estafeta', 'Estafeta', 'Terrestre'], 'pagado: guía en cola con la tarifa elegida');
select is((select count(*)::int from system.jobs where type = 'shipping.purchase_label'
             and dedupe_key = 'shipping.label:' || tests.fx('o1')), 1, 'y un job de compra por pedido');

create temp table c1 as select tests.ctx('a', tests.fx('o1')) as v;
select is((select jsonb_build_object('action', v -> 'action', 'rate', v -> 'provider_rate_id', 'cp', v -> 'to' -> 'postal_code',
                                     'colonia', v -> 'to' -> 'neighborhood', 'tel', v -> 'to' -> 'phone',
                                     'peso', v -> 'parcel' -> 'weight_g', 'env', v -> 'environment') from c1),
          '{"action": "buy", "rate": "r-estafeta", "cp": "72000", "colonia": "Centro", "tel": "2221234567",
            "peso": 1200, "env": "sandbox"}'::jsonb,
          'el worker recibe tarifa, destino completo y peso del paquete');

-- --- Nunca dos compras ------------------------------------------------------------
select is(tests.purchasing(tests.fx('o1')), 'true'::jsonb, 'se marca «purchasing» justo antes de llamar a Skydropx');
select is(tests.purchasing(tests.fx('o1')), 'false'::jsonb, 'una segunda ejecución ya no puede comprar');

select is(tests.lsave('a', tests.fx('o1'), '{"status": "awaiting_label", "provider_shipment_id": "shp-1"}'),
          '"awaiting_label"'::jsonb, 'Skydropx creó el envío pero aún no da la etiqueta');
select is(tests.ctx('a', tests.fx('o1')) - 'environment',
          '{"action": "fetch", "provider_shipment_id": "shp-1"}'::jsonb,
          'el siguiente intento solo consulta la etiqueta (no compra otra)');
select is(tests.lsave('a', tests.fx('o1'), '{"status": "failed", "error": "provider_error"}'),
          '"awaiting_label"'::jsonb, 'un fallo al consultar no la regresa a «por comprar»');

-- --- Guía lista: se registra el envío ---------------------------------------------
select is(tests.lsave('a', tests.fx('o1'), '{"status": "purchased", "provider_shipment_id": "shp-1",
  "tracking_number": "EST123456789", "tracking_url": "https://rastreo.example/EST123456789",
  "label_url": "https://labels.example/shp-1.pdf", "cost": 9800}'), '"purchased"'::jsonb, 'guía comprada');
select is((select array[s.carrier, s.tracking_number, s.status] from public.shipments s where s.order_id = tests.fx('o1')),
          array['Estafeta', 'EST123456789', 'shipped'], 'se registra el envío con paquetería y número de guía');
select is((select array[o.fulfillment_status, (select fulfilled_quantity::text from public.order_items i where i.order_id = o.id)]
             from public.orders o where o.id = tests.fx('o1')), array['fulfilled', '1'], 'el pedido queda surtido');
select is((select count(*)::int from system.jobs where type = 'order.shipped'
             and payload ->> 'order_id' = tests.fx('o1')::text), 1, 'y sale el aviso «va en camino»');
select is((select array[l.status, l.cost::text, l.label_url] from tests.label(tests.fx('o1')) l),
          array['purchased', '9800', 'https://labels.example/shp-1.pdf'], 'la guía guarda costo y etiqueta');
select is(tests.lsave('a', tests.fx('o1'), '{"status": "purchased", "provider_shipment_id": "shp-1",
  "tracking_number": "EST123456789"}'), '"purchased"'::jsonb, 'repetir el guardado no hace nada más');
select is((select count(*)::int from public.shipments where order_id = tests.fx('o1')), 1, 'un solo envío');

-- --- Panel ------------------------------------------------------------------------
select tests.login('owner_a');
select is((select jsonb_build_object('status', v -> 'status', 'guia', v -> 'tracking_number', 'costo', v -> 'cost',
                                     'comprada', v -> 'bought')
             from (select public.orders_shipping_label(tests.fx('store_a'), tests.fx('o1')) as v) t),
          '{"status": "purchased", "guia": "EST123456789", "costo": 9800, "comprada": true}'::jsonb,
          'el panel muestra la guía');
select is(tests.err(format($$ select public.orders_retry_shipping_label(%L, %L) $$, tests.fx('store_a'), tests.fx('o1'))),
          'conflict/label_not_retryable', 'una guía comprada no se vuelve a comprar');
select is(tests.err('select count(*) from public.shipping_labels'), 'permission denied for table shipping_labels',
          'la tabla no se lee directo, ni con sesión');
select tests.logout();

-- --- Resultado incierto → revisión; reintento manual -------------------------------
select tests.set_fx('o2', tests.order('o2', true, 'idem-label-00000002'));
select tests.pay(tests.fx('o2'));
select tests.purchasing(tests.fx('o2'));
select is(tests.ctx('a', tests.fx('o2')), '{"action": "none", "reason": "uncertain"}'::jsonb,
          'si un intento murió tras llamar a Skydropx, no se compra otra vez');
select is((select array[l.status, l.last_error, (select needs_attention::text from public.orders where id = tests.fx('o2'))]
             from tests.label(tests.fx('o2')) l), array['needs_review', 'uncertain', 'false'],
          'queda «revisar en Skydropx»');
select tests.login('owner_a');
select is(public.orders_retry_shipping_label(tests.fx('store_a'), tests.fx('o2')) ->> 'status', 'queued',
          'tras revisar, el comerciante puede reintentar');
select tests.logout();
select is((select count(*)::int from system.jobs where type = 'shipping.purchase_label'
             and payload ->> 'order_id' = tests.fx('o2')::text), 2, 'el reintento encola otro job');
select tests.purchasing(tests.fx('o2'));
select is(tests.lsave('a', tests.fx('o2'), '{"status": "failed", "error": "rejected"}'), '"failed"'::jsonb,
          'Skydropx la rechaza');
select is((select array[(select needs_attention::text from public.orders where id = tests.fx('o2')),
                        (select message from public.order_events where order_id = tests.fx('o2')
                            and type = 'shipping.label_failed')]),
          array['true', 'Skydropx no compró la guía'], 'el pedido pide atención y el historial lo explica');
select is(tests.err(format($$ select tests.lsave('a', %L, '{"status": "purchased", "tracking_number": "X123"}') $$,
                           tests.fx('o2'))), 'conflict/label_not_in_progress',
          'no se guarda una compra que nadie inició');

-- --- Cuándo no se compra ----------------------------------------------------------
select tests.set_fx('o3', tests.order('o3', true, 'idem-label-00000003'));
select tests.pay(tests.fx('o3'));
select tests.login('owner_a');
select public.orders_fulfill(tests.fx('store_a'), tests.fx('o3'), jsonb_build_array(jsonb_build_object(
  'order_item_id', (select id from public.order_items where order_id = tests.fx('o3')), 'quantity', 1)),
  'DHL', 'DHL0001', null, 'envio-manual-0000000003');
select tests.logout();
select is(tests.ctx('a', tests.fx('o3')), '{"action": "none", "reason": "already_shipped"}'::jsonb,
          'si el comerciante ya registró el envío a mano, no se compra guía');

select tests.set_fx('o4', tests.order('o4', false, 'idem-label-00000004'));
select tests.pay(tests.fx('o4'));
select ok(tests.label(tests.fx('o4')) is null, 'con tarifa fija no se compra guía');

select tests.login('owner_a');
select public.shipping_carrier_save(tests.fx('store_a'), '{"auto_labels_enabled": false}');
select tests.logout();
select tests.set_fx('o5', tests.order('o5', true, 'idem-label-00000005'));
select tests.pay(tests.fx('o5'));
select ok(tests.label(tests.fx('o5')) is null, 'con «comprar la guía» apagado, tampoco');

-- --- Aislamiento entre tiendas ----------------------------------------------------
select is(tests.err(format($$ select tests.lsave('b', %L, '{"status": "failed"}') $$, tests.fx('o2'))),
          'not_found/label', 'el worker no guarda la guía de A como si fuera de B');
select is(tests.ctx('b', tests.fx('o1')), '{"action": "none", "reason": "not_found"}'::jsonb,
          'ni la lee desde B');
select tests.login('owner_b');
select is(tests.err(format($$ select public.orders_shipping_label(%L, %L) $$, tests.fx('store_a'), tests.fx('o1'))),
          'forbidden', 'el dueño de B no ve la guía de A');
select is(tests.err(format($$ select public.orders_retry_shipping_label(%L, %L) $$, tests.fx('store_a'), tests.fx('o2'))),
          'forbidden', 'ni la reintenta');
select is(tests.err(format($$ select public.orders_shipping_label(%L, %L) $$, tests.fx('store_b'), tests.fx('o1'))),
          'ok', 'desde su tienda, el pedido de A simplemente no existe');
select tests.logout();
select is(tests.err($$ select tests.gw('select count(*) from public.shipping_labels') $$),
          'permission denied for table shipping_labels', 'el gateway tampoco lee las guías');

-- --- Carta Porte ----------------------------------------------------------------
select tests.login('owner_a');
select is(public.shipping_carrier_save_carta_porte(tests.fx('store_a'), '53102400', '4g'),
          '{"consignment_note": "53102400", "package_type": "4G"}'::jsonb, 'la tienda guarda su Carta Porte');
select is(tests.err(format($$ select public.shipping_carrier_save_carta_porte(%L, '123', null) $$, tests.fx('store_a'))),
          'validation_failed/consignment_note', 'la clave SAT tiene 8 dígitos');
select tests.logout();

select is(public.app_schema_version(), '20261204000100', 'versión de la base');

select * from finish();
rollback;
