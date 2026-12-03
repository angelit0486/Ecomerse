-- =============================================================================
-- Skydropx por tienda, etapa 1 (20261203000100, ADR-074): cada tienda conecta
-- su cuenta; las llaves cifradas viven en `system` y solo el worker las lee;
-- encender la cotización exige cuenta y bodega; ninguna tienda ve ni cambia lo
-- de otra.
-- =============================================================================
begin;
select plan(27);

select tests.create_user('owner_a', 'owner@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_user('viewer_a', 'viewer@a.io');
select tests.create_tenant('a', 'owner_a');
select tests.create_tenant('b', 'owner_b');
select tests.add_store_member('a', 'viewer_a', 'viewer');

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;
grant execute on function pg_temp.err(text) to public;

-- Bodega válida de prueba.
create function pg_temp.origin(p_cp text default '06700') returns jsonb language sql as $$
  select jsonb_build_object('name', 'Bodega Centro', 'phone', '55 1234 5678', 'street', 'Av. Álvaro Obregón 120',
                            'neighborhood', 'Roma Norte', 'city', 'Ciudad de México', 'state', 'CDMX',
                            'postal_code', p_cp)
$$;
grant execute on function pg_temp.origin(text) to public;

-- --- Dueña de A, sin conectar ---------------------------------------------------
select tests.login('owner_a');
select is(public.shipping_carrier_get(tests.fx('store_a')) ->> 'connected', 'false', 'A: aún sin conectar');
select is(public.shipping_carrier_get(tests.fx('store_a')) ->> 'available', 'true',
          'la bandera de plataforma está encendida por omisión');
select is(pg_temp.err(format($$ select public.shipping_carrier_save(%L, jsonb_build_object('origin', pg_temp.origin())) $$,
                             tests.fx('store_a'))), 'ok', 'A guarda su bodega');
select is((select origin ->> 'country' from public.store_carrier_settings where store_id = tests.fx('store_a')), 'MX',
          'el país se fija en MX');
select is(pg_temp.err(format($$ select public.shipping_carrier_save(%L, '{"live_rates_enabled": true}') $$,
                             tests.fx('store_a'))), 'conflict/not_connected',
          'no se enciende la cotización sin cuenta conectada');
select is(pg_temp.err(format($$ select public.shipping_carrier_save(%L, jsonb_build_object('origin', pg_temp.origin('123'))) $$,
                             tests.fx('store_a'))), 'validation_failed/origin', 'CP de bodega inválido');
select is(pg_temp.err(format($$ select public.shipping_carrier_save(%L, jsonb_build_object('origin', pg_temp.origin() || '{"x":"y"}')) $$,
                             tests.fx('store_a'))), 'validation_failed/origin', 'claves desconocidas en la bodega');
select is(pg_temp.err(format($$ select public.shipping_carrier_save(%L, '{"parcel": {"length_cm": 0}}') $$,
                             tests.fx('store_a'))), 'validation_failed/parcel', 'medida de paquete inválida');
select is(pg_temp.err(format($$ select public.shipping_carrier_save(%L, '{"parcel": {"weight_g": "mucho"}}') $$,
                             tests.fx('store_a'))), 'validation_failed/parcel', 'peso no numérico');
select is(pg_temp.err(format($$ update public.store_carrier_settings set live_rates_enabled = true where store_id = %L $$,
                             tests.fx('store_a'))), 'permission denied for table store_carrier_settings',
          'nadie escribe la tabla directo (solo por la función)');
select is(pg_temp.err($$ select count(*) from system.carrier_credentials $$), 'permission denied for schema system',
          'el panel no puede leer las llaves');
select tests.logout();

-- --- El worker guarda las llaves (ya verificadas por el servidor) ----------------
select tests.as_role('system_worker');
select system.carrier_connect(tests.fx('store_a'), 'sandbox', 'v1.aaaa.bbbb.cccc', 'v1.dddd.eeee.ffff', 'ab12');
select system.carrier_connect(tests.fx('store_b'), 'production', 'v1.bbbb.bbbb.bbbb', 'v1.bbbb.bbbb.bbbb', 'zz99');
create temp table cfg_a as select * from system.carrier_config(tests.fx('store_a'));
reset role;
select is((select client_id_enc from cfg_a), 'v1.aaaa.bbbb.cccc', 'el worker lee las llaves cifradas de A');
select is((select environment from cfg_a), 'sandbox', 'con su ambiente');
select is(pg_temp.err(format($$ select system.carrier_connect(%L, 'staging', 'v1.a.b.c', 'v1.a.b.c', null) $$,
                             tests.fx('store_a'))), 'validation_failed/environment', 'ambiente desconocido');
select ok(pg_temp.err(format($$ select system.carrier_connect(%L, 'sandbox', 'en-claro', 'v1.a.b.c', null) $$,
                             tests.fx('store_a')))
            like '%violates check constraint "carrier_credentials_client_id_enc_check"%',
          'una llave sin cifrar se rechaza');

-- --- Dueña de A, conectada --------------------------------------------------------
select tests.login('owner_a');
select is(public.shipping_carrier_get(tests.fx('store_a')) ->> 'credentials_hint', 'ab12',
          'A ve solo la pista de su cuenta');
select ok(not (public.shipping_carrier_get(tests.fx('store_a'))::text ~ 'v1\.'), 'y nunca una llave');
select is(public.shipping_carrier_save(tests.fx('store_a'), '{"live_rates_enabled": true, "auto_labels_enabled": true}')
            ->> 'live_rates_enabled', 'true', 'con cuenta y bodega, A enciende la cotización');
select is((select count(*)::int from public.store_carrier_settings), 1, 'por RLS A solo ve su fila');
select is(pg_temp.err(format($$ select public.shipping_carrier_get(%L) $$, tests.fx('store_b'))), 'forbidden',
          'A no ve la configuración de B');
select is(pg_temp.err(format($$ select public.shipping_carrier_disconnect(%L) $$, tests.fx('store_b'))), 'forbidden',
          'ni puede desconectarla');
select tests.logout();

select tests.login('viewer_a');
select is(pg_temp.err(format($$ select public.shipping_carrier_get(%L) $$, tests.fx('store_a'))), 'forbidden',
          'sin shipping.manage no se ve');
select tests.logout();

-- --- Desconectar A no toca B --------------------------------------------------------
select tests.login('owner_a');
select is(public.shipping_carrier_disconnect(tests.fx('store_a')) ->> 'live_rates_enabled', 'false',
          'al desconectar se apaga lo automático');
select tests.logout();
select tests.as_role('system_worker');
create temp table cfg_after as
  select (select count(*) from system.carrier_config(tests.fx('store_a')))::int as a,
         (select count(*) from system.carrier_config(tests.fx('store_b')))::int as b;
reset role;
select is((select a from cfg_after), 0, 'A ya no tiene llaves');
select is((select b from cfg_after), 1, 'B sigue conectada');
select is((select count(*)::int from audit.audit_logs
            where store_id = tests.fx('store_a') and action like 'shipping.carrier_%'), 4,
          'se auditan conectar, guardar (×2) y desconectar');

select is(public.app_schema_version(), '20261203000100', 'versión de la base');

select * from finish();
rollback;
