-- =============================================================================
-- MM-017 A.1: candado de igualdad de public.import_preview_changes.
--
-- 20261221000100_import_preview_set_based.sql cambia CÓMO se busca la
-- presentación (join en línea en lugar de 5,000 llamadas a
-- app.import_find_variant cuando hay SKU), no QUÉ devuelve. Los JSON de abajo
-- se capturaron con la definición anterior (20261029000200) antes de escribir
-- la migración; después de ella deben salir idénticos.
--
-- Escenario (tienda A):
--   * taza  (TAZ-1, $100.00, 5 piezas)  → el archivo: $125.00 y 2 piezas;
--   * plato (PLA-1, $200.00, 8 piezas)  → el archivo: $180.00, sin existencias;
--   * vaso  (VAS-1)                     → el archivo trae un SKU desconocido;
--   * playera con opciones y SIN SKU    → «Talla M» se busca por opciones
--     ($219.00, 7 piezas) y «Talla G» no existe;
--   * la taza está activa y el archivo la deja en borrador (cambio de estado).
-- Un rol con imports.run pero sin inventory.read no ve existencias.
-- =============================================================================
begin;
select plan(6);

select tests.create_user('owner', 'owner@a.io');
select tests.create_user('cat', 'cat@a.io');
select tests.create_tenant('a', 'owner');
select tests.add_store_member('a', 'cat', 'catalog_manager');

create function pg_temp.ch() returns jsonb language sql as $$
  select public.import_preview_changes(tests.fx('store_a'), tests.fx('job'))
$$;
create function pg_temp.prow(p_row integer, p_handle text, p_variants jsonb)
returns jsonb language sql as $$
  select jsonb_build_object('row_number', p_row, 'raw', jsonb_build_object('handle', p_handle),
    'errors', '[]'::jsonb,
    'normalized', jsonb_build_object('handle', p_handle, 'status', 'draft',
      'product', jsonb_build_object('title', initcap(p_handle)), 'option_names', null,
      'variants', p_variants))
$$;

select tests.login('owner');
select public.catalog_upsert_product(tests.fx('store_a'), jsonb_build_object(
  'title', 'Taza', 'slug', 'taza', 'variants', jsonb_build_array(jsonb_build_object('price', 10000, 'sku', 'TAZ-1'))));
select public.catalog_upsert_product(tests.fx('store_a'), jsonb_build_object(
  'title', 'Plato', 'slug', 'plato', 'variants', jsonb_build_array(jsonb_build_object('price', 20000, 'sku', 'PLA-1'))));
select public.catalog_upsert_product(tests.fx('store_a'), jsonb_build_object(
  'title', 'Vaso', 'slug', 'vaso', 'variants', jsonb_build_array(jsonb_build_object('price', 5000, 'sku', 'VAS-1'))));
select public.catalog_upsert_product(tests.fx('store_a'), jsonb_build_object(
  'title', 'Playera', 'slug', 'playera',
  'options', jsonb_build_array(jsonb_build_object('name', 'Talla', 'values', jsonb_build_array('CH', 'M'))),
  'variants', jsonb_build_array(
    jsonb_build_object('options', jsonb_build_object('Talla', 'CH'), 'price', 19900),
    jsonb_build_object('options', jsonb_build_object('Talla', 'M'), 'price', 19900))));
select public.inventory_adjust(tests.fx('store_a'),
  (select id from public.product_variants where store_id = tests.fx('store_a') and sku = 'TAZ-1'), 'adjustment', 5, 'Inicial');
select public.inventory_adjust(tests.fx('store_a'),
  (select id from public.product_variants where store_id = tests.fx('store_a') and sku = 'PLA-1'), 'adjustment', 8, 'Inicial');
select public.inventory_adjust(tests.fx('store_a'),
  (select v.id from public.product_variants v
     join public.products p on p.id = v.product_id
    where p.store_id = tests.fx('store_a') and p.slug = 'playera'
      and v.price = 19900 and v.option_signature like '%M%'
    limit 1), 'adjustment', 3, 'Inicial');
select tests.logout();
-- La taza está publicada hoy; el archivo la deja en borrador.
update public.products set status = 'active', published_at = now()
 where store_id = tests.fx('store_a') and slug = 'taza';

select tests.login('owner');
select tests.set_fx('job', public.imports_create(tests.fx('store_a'), 'update_existing', 'precios.csv',
  array['handle', 'sku', 'price', 'inventory_quantity', 'option1_name', 'option1_value'], '{}', jsonb_build_array(
    pg_temp.prow(2, 'taza', jsonb_build_array(jsonb_build_object('row_number', 2, 'sku', 'TAZ-1', 'price', 12500, 'quantity', 2))),
    pg_temp.prow(3, 'plato', jsonb_build_array(jsonb_build_object('row_number', 3, 'sku', 'PLA-1', 'price', 18000))),
    pg_temp.prow(4, 'vaso', jsonb_build_array(jsonb_build_object('row_number', 4, 'sku', 'VAS-X', 'price', 5000))),
    pg_temp.prow(5, 'playera', jsonb_build_array(
      jsonb_build_object('row_number', 5, 'options', jsonb_build_object('Talla', 'M'), 'price', 21900, 'quantity', 7),
      jsonb_build_object('row_number', 6, 'sku', '', 'options', jsonb_build_object('Talla', 'G'), 'price', 21900))))));
select tests.logout();
-- La vista previa lee las filas que el archivo marca como actualización.
update public.import_job_rows set action = 'update', errors = '[]'::jsonb where import_job_id = tests.fx('job');

select tests.login('owner');
-- Capturado con la definición de 20261029000200 (antes de la migración).
select is(pg_temp.ch(), '{"price_up": 2, "price_down": 1, "price_changes": 3, "stock_changes": 2, "stock_visible": true, "price_examples": [{"to": 12500, "sku": "TAZ-1", "from": 10000, "title": "Taza"}, {"to": 21900, "sku": null, "from": 19900, "title": "Playera"}, {"to": 18000, "sku": "PLA-1", "from": 20000, "title": "Plato"}], "status_changes": 1, "stock_examples": [{"to": 7, "sku": null, "from": 3, "title": "Playera"}, {"to": 2, "sku": "TAZ-1", "from": 5, "title": "Taza"}], "unmatched_variants": 2}'::jsonb,
          'dueña: el mismo JSON que antes (precios, existencias, sin SKU por opciones, desconocidas y estado)');
select is(pg_temp.ch() -> 'price_examples', pg_temp.ch() -> 'price_examples',
          'los ejemplos salen en el mismo orden en dos llamadas');
select tests.logout();

-- Un rol con imports.run pero sin inventory.read (solo en esta transacción).
delete from public.role_permissions rp using public.roles r
 where rp.role_id = r.id and r.key = 'catalog_manager' and r.organization_id is null
   and rp.permission_key = 'inventory.read';
select tests.login('cat');
select is(pg_temp.ch(), '{"price_up": 2, "price_down": 1, "price_changes": 3, "stock_changes": null, "stock_visible": false, "price_examples": [{"to": 12500, "sku": "TAZ-1", "from": 10000, "title": "Taza"}, {"to": 21900, "sku": null, "from": 19900, "title": "Playera"}, {"to": 18000, "sku": "PLA-1", "from": 20000, "title": "Plato"}], "status_changes": 1, "stock_examples": null, "unmatched_variants": 2}'::jsonb,
          'sin inventory.read: el mismo JSON que antes, sin existencias');
select tests.logout();

-- Misma firma y mismos permisos de ejecución.
select is((select array_agg(r order by r) from (
             select grantee::text as r from information_schema.routine_privileges
              where routine_schema = 'public' and routine_name = 'import_preview_changes'
                and privilege_type = 'EXECUTE' and grantee in ('anon', 'authenticated', 'PUBLIC')) x),
          array['authenticated'], 'solo authenticated puede ejecutarla');
select ok((select proconfig @> array['jit=off', 'search_path=""'] from pg_proc
             where oid = 'public.import_preview_changes(uuid, uuid)'::regprocedure),
          'la función corre sin JIT y con search_path vacío');
select is(public.app_schema_version(), '20261222000100', 'versión del esquema');
select * from finish();
rollback;
