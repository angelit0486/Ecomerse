-- =============================================================================
-- Reversa de 20261216000100_plan_features_new_stores.sql (MM-012 Parte A.1).
-- 2026-12-16.
--
-- SIN PÉRDIDA DE DATOS: solo devuelve app.store_creation_defaults a su
-- definición de 20261110000200 (las tiendas nuevas vuelven a heredar las
-- funciones del plan encendidas). Los overrides ya escritos se conservan: la
-- dueña los controla desde Funciones. Deja public.app_schema_version() EXACTA
-- a 20261215000100.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261216000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261216000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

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
  select '20261215000100'::text
$$;
