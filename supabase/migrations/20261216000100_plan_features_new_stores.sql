-- =============================================================================
-- MM-012 Parte A.1: las funciones por plan nacen cerradas también en las
-- tiendas nuevas. 2026-12-16.
--
-- MM-010 congeló las tiendas existentes con un override de tienda apagado,
-- pero una tienda NUEVA de una organización con `api_access` o
-- `advanced_analytics` veía `public_api`, `real_payment_fees` y
-- `profit_by_channel` encendidas: `app.flag_enabled` (sin cambios) cae al
-- entitlement cuando la tienda no tiene override propio.
--
--   * `app.store_creation_defaults` (misma firma; igual a la de
--     20261110000200 salvo el paso 2): después de encender las funciones de
--     `stores.default_features`, inserta para la tienda recién creada un
--     override `enabled = false` con la razón de «Ajustes → Funciones»
--     (`app.store_toggle_reason()`, así la dueña lo sigue controlando) para cada
--     interruptor con `entitlement_key` que no esté en esa lista y que hoy
--     resolvería a encendido. La dueña lo enciende desde Funciones si su plan
--     lo incluye (`store_set_feature`, MM-010).
--   * Una función de la lista de defaults sigue naciendo encendida: su override
--     ya existe y `on conflict do nothing` no la toca.
--   * Solo inserta filas para la tienda que se está creando. No cambia
--     `app.flag_enabled`, entitlements, planes ni tiendas existentes.
--
-- Reversa: scripts/ops/reversa/20261216000100_plan_features_new_stores.reversa.sql
-- (devuelve la función a su definición de 20261110000200; los overrides ya
-- insertados se conservan: la dueña los controla desde Funciones).
-- =============================================================================

create or replace function app.store_creation_defaults(p_store_id uuid, p_hostname text, p_actor uuid)
returns text[]
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_keys   text[] := '{}';
  v_list   jsonb;
  v_domain uuid;
begin
  -- 1. Funciones que nacen encendidas (lista de la plataforma).
  select ps.value -> 'keys' into v_list from public.platform_settings ps where ps.key = 'stores.default_features';
  if jsonb_typeof(v_list) = 'array' then
    with wanted as (
      select f.key
        from public.feature_flags f
       where f.store_toggle and not f.kill_switch
         and f.key in (select jsonb_array_elements_text(v_list) where jsonb_typeof(v_list) = 'array')
         and not app.flag_enabled(f.key, p_store_id)
    ), ins as (
      insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason, created_by)
      select w.key, 'store', p_store_id, true, app.store_toggle_reason(), p_actor from wanted w
      on conflict (flag_key, scope, scope_id) do nothing
      returning flag_key
    )
    select coalesce(array_agg(ins.flag_key order by ins.flag_key), '{}') into v_keys from ins;
  end if;

  -- 2. MM-012 A.1: las funciones por plan nacen apagadas aunque el plan las
  --    incluya; la dueña decide encenderlas.
  insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason, created_by)
  select f.key, 'store', p_store_id, false, app.store_toggle_reason(), p_actor
    from public.feature_flags f
   where f.entitlement_key is not null
     and f.store_toggle
     and not coalesce(f.key in (select jsonb_array_elements_text(v_list) where jsonb_typeof(v_list) = 'array'), false)
     and app.flag_enabled(f.key, p_store_id)
  on conflict (flag_key, scope, scope_id) do nothing;

  -- 3. Alta de la dirección de la plataforma (sin cambios).
  if exists (select 1 from public.platform_settings ps
              where ps.key = 'storefront.root_domain' and ps.value -> 'attach' = 'true'::jsonb) then
    select d.id into v_domain from public.store_domains d
     where d.store_id = p_store_id and d.hostname = p_hostname and d.type = 'platform_subdomain';
    if v_domain is not null then
      perform app.enqueue_job('domains.attach_platform', jsonb_build_object('domain_id', v_domain), p_store_id,
                              'domains.attach_platform:' || v_domain::text);
    end if;
  end if;
  return v_keys;
end
$$;
revoke all on function app.store_creation_defaults(uuid, text, uuid) from public;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261216000100'::text
$$;
