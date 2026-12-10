-- =============================================================================
-- MM-017 A.1: vista previa de importación sin 5,000 llamadas a una función.
--
-- public.import_preview_changes llamaba a app.import_find_variant una vez por
-- presentación del archivo. Esa función es SQL `security definer` con
-- `search_path = ''`: PostgreSQL no puede «inlinearla», así que cada fila es una
-- ejecución aparte (con su cambio de configuración y su plan). En CI la vista
-- previa de 5,000 filas tardaba 4–10 s; en local, ~200 ms, casi todo en esas
-- llamadas.
--
-- Cambios:
--   1. Cuando la fila trae SKU, la presentación se busca con un
-- `left join lateral` en línea con la misma condición que la función
-- (`product_id`, no borrada, mismo SKU, `limit 1`). Sin SKU se sigue usando
-- app.import_find_variant (búsqueda por opciones).
--   2. `set jit = off` en la función: con estadísticas al día, el costo
--      estimado (≈1.2 M) cruza los umbrales de JIT y la compilación (inlining +
--      optimización) tarda más que la consulta. Medido en local con 5,000 filas:
--      nueva con JIT 526–593 ms, nueva sin JIT 36–41 ms; vieja 274–306 / 238–240 ms.
-- Misma firma, mismos permisos
-- (imports.run; inventory.read para existencias), mismas claves y mismo orden de
-- los ejemplos: candado de igualdad en
-- supabase/tests/database/177_import_preview_set_based.test.sql.
-- No cambia app.import_find_variant ni la confirmación (import_commit).
--
-- Reversa: scripts/ops/reversa/20261221000100_import_preview_set_based.reversa.sql
-- (restaura la definición de 20261029000200).
-- =============================================================================

create or replace function public.import_preview_changes(p_store_id uuid, p_job_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
-- Sin JIT: con estadísticas al día el plan estima ~150,000 filas (100 por cada
-- `jsonb_array_elements`) y cruza los umbrales de JIT; compilar cuesta más que la
-- consulta (en local, ~200 ms de compilación sobre ~40 ms de ejecución).
set jit = off
as $$
declare
  v_stock boolean;
  v_result jsonb;
begin
  perform app.require_store_permission(p_store_id, 'imports.run');
  -- Las existencias de hoy solo se muestran a quien puede leerlas.
  v_stock := app.has_store_permission(p_store_id, 'inventory.read');

  -- Antes de confirmar, la fila aún no tiene entity_id: el producto se busca por
  -- handle y la presentación con la misma regla que usa la confirmación.
  with file_products as (
    select p.id as product_id, p.title, p.status, r.normalized
      from public.import_job_rows r
      join public.products p
        on p.store_id = p_store_id and p.slug = r.normalized ->> 'handle' and p.deleted_at is null
     where r.store_id = p_store_id and r.import_job_id = p_job_id
       and r.action = 'update' and r.normalized is not null
  ), file_variants as (
    -- MM-017 A.1: con SKU, la presentación se busca con un join en línea (la
    -- misma condición que app.import_find_variant), en lugar de una llamada a
    -- la función por fila: la función es SQL `security definer` con
    -- `search_path` fijo, no se puede «inlinear» y con 5,000 filas son 5,000
    -- ejecuciones aparte. Sin SKU se sigue buscando por opciones con la función.
    select fp.product_id, fp.title, x ->> 'sku' as sku,
           (x ->> 'price')::bigint as price, (x ->> 'quantity')::integer as quantity,
           case when nullif(x ->> 'sku', '') is not null then by_sku.id
                else app.import_find_variant(fp.product_id, x ->> 'sku', coalesce(x -> 'options', '{}'::jsonb))
           end as variant_id
      from file_products fp
      cross join lateral jsonb_array_elements(fp.normalized -> 'variants') x
      left join lateral (
        select pv.id from public.product_variants pv
         where nullif(x ->> 'sku', '') is not null
           and pv.product_id = fp.product_id and pv.deleted_at is null and pv.sku = x ->> 'sku'
         limit 1
      ) by_sku on true
  ), matched as (
    select f.*, v.price as current_price,
           case when v_stock then l.on_hand end as current_quantity,
           f.variant_id is not null as is_known
      from file_variants f
      left join public.product_variants v on v.store_id = p_store_id and v.id = f.variant_id
      left join public.inventory_locations loc on loc.store_id = p_store_id and loc.is_default
      left join public.inventory_levels l
        on l.store_id = p_store_id and l.variant_id = f.variant_id and l.location_id = loc.id
  ), product_status as (
    select count(*) filter (where fp.normalized ? 'status' and fp.status is distinct from (fp.normalized ->> 'status')) as n
      from file_products fp
  )
  select jsonb_build_object(
    'price_changes', count(*) filter (where is_known and price is not null and price <> current_price),
    'price_up', count(*) filter (where is_known and price > current_price),
    'price_down', count(*) filter (where is_known and price < current_price),
    'price_examples', coalesce((
      select jsonb_agg(e) from (
        select jsonb_build_object('title', m.title, 'sku', m.sku, 'from', m.current_price, 'to', m.price) as e
          from matched m
         where m.is_known and m.price is not null and m.price <> m.current_price
         order by abs(m.price - m.current_price)::numeric / greatest(m.current_price, 1) desc, m.sku
         limit 5) s), '[]'::jsonb),
    'stock_visible', v_stock,
    'stock_changes', case when v_stock then count(*) filter (
      where is_known and quantity is not null and quantity is distinct from current_quantity) end,
    'stock_examples', case when v_stock then coalesce((
      select jsonb_agg(e) from (
        select jsonb_build_object('title', m.title, 'sku', m.sku, 'from', m.current_quantity, 'to', m.quantity) as e
          from matched m
         where m.is_known and m.quantity is not null and m.quantity is distinct from m.current_quantity
         order by abs(m.quantity - coalesce(m.current_quantity, 0)) desc, m.sku
         limit 5) s), '[]'::jsonb) end,
    'unmatched_variants', count(*) filter (where not is_known),
    'status_changes', (select n from product_status)
  )
  into v_result
  from matched;
  return v_result;
end
$$;
revoke all on function public.import_preview_changes(uuid, uuid) from public;
grant execute on function public.import_preview_changes(uuid, uuid) to authenticated;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261221000100'::text
$$;
