-- =============================================================================
-- Correcciones del margen de seguridad (MM-008, 20261212000100).
--   1. Sin `profit_report` el escaneo no pausa ni avisa y set/report dan
--      not_found/feature; reactivar sigue funcionando.
--   2. Avisos `warned` escalan a `paused` al encender auto_pause (si siguen bajo
--      el mínimo); si ya no lo están, se cierran sin tocar el producto.
--   3. Avisos obsoletos se cierran (variante inactiva, producto borrado,
--      pausado republicado a mano).
--   4. Subir el mínimo vuelve a evaluar lo ya aceptado.
-- Más aislamiento entre dos tiendas.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;

select tests.create_user('owner', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
update public.stores set prices_include_tax = false where id in (tests.fx('store_a'), tests.fx('store_b'));

create function tests.sf_variant(p_store uuid, p_slug text, p_price bigint, p_cost bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_p uuid; v_v uuid;
begin
  insert into public.products (store_id, title, slug, status, published_at)
  values (p_store, initcap(p_slug), p_slug, 'active', now()) returning id into v_p;
  insert into public.product_variants (store_id, product_id, sku, price, option_signature)
  values (p_store, v_p, 'SKU-' || upper(p_slug), p_price, '') returning id into v_v;
  insert into public.variant_costs (store_id, variant_id, cost) values (p_store, v_v, p_cost);
  return v_v;
end $$;
create function tests.sf_product(p_variant uuid) returns uuid
language sql security definer set search_path = '' as $$
  select product_id from public.product_variants where id = p_variant
$$;
create function tests.sf_status(p_variant uuid) returns text
language sql security definer set search_path = '' as $$
  select p.status from public.products p join public.product_variants v on v.product_id = p.id
   where v.id = p_variant
$$;
-- Acción del aviso abierto de la variante ('none' si no hay).
create function tests.sf_open(p_variant uuid) returns text
language sql security definer set search_path = '' as $$
  select coalesce((select action from public.product_safety_pauses
                    where variant_id = p_variant and resolved_at is null), 'none')
$$;
grant execute on all functions in schema tests to authenticated;

-- Margen 15 % (bajo 20 %) salvo donde se diga.
select tests.set_fx('v1', tests.sf_variant(tests.fx('store_a'), 'termo', 10000, 8500));
select tests.set_fx('v2', tests.sf_variant(tests.fx('store_a'), 'taza', 10000, 8500));
select tests.set_fx('v3', tests.sf_variant(tests.fx('store_a'), 'plato', 10000, 7000));   -- 30 %
select tests.set_fx('v4', tests.sf_variant(tests.fx('store_a'), 'vaso', 10000, 8500));
select tests.set_fx('v5', tests.sf_variant(tests.fx('store_a'), 'jarra', 10000, 8500));
select tests.set_fx('vb', tests.sf_variant(tests.fx('store_b'), 'ajeno', 10000, 9500));   -- 5 % en B

-- ------------------------------------------------ 1. Sin profit_report
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'safety_margin', true);
select is(pg_temp.err(format('select public.safety_margin_set(%L, 2000, true)', tests.fx('store_a'))),
          'not_found/feature', 'sin Rentabilidad no se configura el margen');
select is(pg_temp.err(format('select public.safety_margin_report(%L)', tests.fx('store_a'))),
          'not_found/feature', 'ni se lee su reporte');
select tests.logout();
-- Ajustes ya guardados (p. ej. de antes de apagar Rentabilidad) y auto_pause encendido.
insert into public.store_safety_margin_settings (store_id, min_margin_bps, auto_pause)
values (tests.fx('store_a'), 2000, true);
select is((select count(*)::int from system.safety_margin_scan(500)), 0,
          'sin Rentabilidad el escaneo no pausa ni avisa');
select is(tests.sf_status(tests.fx('v1')), 'active', 'y el producto sigue a la venta');

-- B: ambos interruptores, margen 90 %, solo avisar.
select tests.login('owner_b');
select public.store_set_feature(tests.fx('store_b'), 'safety_margin', true);
select public.store_set_feature(tests.fx('store_b'), 'profit_report', true);
select public.safety_margin_set(tests.fx('store_b'), 9000, false);
select tests.logout();

-- ------------------------------------------------ 2. Escalar avisos al encender auto_pause
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'profit_report', true);
select public.safety_margin_set(tests.fx('store_a'), 2000, false);
select tests.logout();
create temp table s1 as select * from system.safety_margin_scan(500);
select is((select count(*)::int from s1 where store_id = tests.fx('store_a') and action = 'warned'), 4,
          'con Rentabilidad: avisa de las cuatro variantes bajo el 20 %');
select is(tests.sf_open(tests.fx('vb')), 'warned', 'B recibe su propio aviso');
-- Antes de encender auto_pause, el proveedor bajó el costo de la taza (50 %).
update public.variant_costs set cost = 5000 where variant_id = tests.fx('v2');
select tests.login('owner');
select public.safety_margin_set(tests.fx('store_a'), 2000, true);
select tests.logout();
-- La jarra (v5) no se escala: su variante se desactiva antes (aviso obsoleto).
update public.product_variants set status = 'inactive' where id = tests.fx('v5');
-- El vaso (v4) también quedaría escalado; se borra su producto (aviso obsoleto).
update public.products set deleted_at = now() where id = tests.sf_product(tests.fx('v4'));
create temp table s2 as select * from system.safety_margin_scan(500);
select is((select string_agg(action, ',') from s2 where variant_id = tests.fx('v1')), 'paused',
          'el aviso del termo escala a pausa y sale en el resultado');
select is(tests.sf_status(tests.fx('v1')), 'draft', 'el termo pasa a borrador');
select is(tests.sf_open(tests.fx('v1')), 'paused', 'el mismo aviso queda como pausa (no se duplica)');
select is((select count(*)::int from audit.audit_logs
            where action = 'product.safety_paused' and entity_id = tests.sf_product(tests.fx('v1'))
              and (metadata ->> 'escalated')::boolean), 1, 'una auditoría de la pausa escalada');
select is(tests.sf_open(tests.fx('v2')), 'none', 'la taza ya no está bajo el mínimo: el aviso se cierra');
select is(tests.sf_status(tests.fx('v2')), 'active', 'y la taza sigue a la venta');
select is((select resolved_by from public.product_safety_pauses where variant_id = tests.fx('v2')), null::uuid,
          'cerrado por el sistema (resolved_by vacío)');
select is(tests.sf_open(tests.fx('v5')), 'none', 'variante inactiva: aviso cerrado');
select is(tests.sf_open(tests.fx('v4')), 'none', 'producto borrado: aviso cerrado');
select is(tests.sf_status(tests.fx('v5')), 'active', 'cerrar un aviso obsoleto no toca el producto');
select is((select count(*)::int from s2), 1, 'el escaneo solo devuelve la pausa escalada');
select is(tests.sf_open(tests.fx('vb')), 'warned', 'aislamiento: el auto_pause de A no escala el aviso de B');
select is(tests.sf_status(tests.fx('vb')), 'active', 'y el producto de B sigue a la venta');

-- ------------------------------------------------ 3. Republicado a mano
update public.products set status = 'active' where id = tests.sf_product(tests.fx('v1'));
select is((select count(*)::int from system.safety_margin_scan(500) where variant_id = tests.fx('v1')), 0,
          'republicado desde el editor: no se vuelve a pausar con el mismo costo y precio');
select is(tests.sf_open(tests.fx('v1')), 'none', 'la pausa obsoleta se cierra');
select is(tests.sf_status(tests.fx('v1')), 'active', 'y el producto sigue activo');
select tests.login('owner');
select public.safety_margin_set(tests.fx('store_a'), 2000, false);
select tests.logout();
update public.variant_costs set cost = 9000 where variant_id = tests.fx('v1');
select is((select action from system.safety_margin_scan(500) where variant_id = tests.fx('v1')), 'warned',
          'con otro costo que baja el margen, avisa de nuevo');

-- ------------------------------------------------ 4. Subir el mínimo reevalúa lo aceptado
select tests.login('owner');
select is(public.safety_margin_reactivate(tests.fx('store_a'), tests.sf_product(tests.fx('v1'))) ->> 'resolved', '1',
          'el comerciante acepta el aviso con mínimo 20 %');
select tests.logout();
select is((select count(*)::int from system.safety_margin_scan(500) where variant_id = tests.fx('v1')), 0,
          'mismo mínimo, costo y precio: no se repite');
select tests.login('owner');
select public.safety_margin_set(tests.fx('store_a'), 4000, false);
select tests.logout();
create temp table s3 as select * from system.safety_margin_scan(500);
select is((select action from s3 where variant_id = tests.fx('v1')), 'warned',
          'mínimo subido a 40 %: vuelve a avisar');
select is((select action from s3 where variant_id = tests.fx('v3')), 'warned',
          'y el plato (30 %) ahora también queda bajo el mínimo');

-- ------------------------------------------------ 5. Apagar Rentabilidad con avisos abiertos
select tests.login('owner');
select public.store_set_feature(tests.fx('store_a'), 'profit_report', false);
select is(pg_temp.err(format('select public.safety_margin_set(%L, 2000, true)', tests.fx('store_a'))),
          'not_found/feature', 'Rentabilidad apagada: no se cambian los ajustes');
select is(public.safety_margin_reactivate(tests.fx('store_a'), tests.sf_product(tests.fx('v3'))) ->> 'resolved', '1',
          'pero reactivar sigue funcionando');
select tests.logout();
update public.store_safety_margin_settings set auto_pause = true where store_id = tests.fx('store_a');
select is((select count(*)::int from system.safety_margin_scan(500) where store_id = tests.fx('store_a')), 0,
          'y el escaneo no escala ni pausa nada en A');

select is(public.app_schema_version(), '20261212000200', 'versión de la base');

select * from finish();
rollback;
