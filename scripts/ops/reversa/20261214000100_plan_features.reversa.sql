-- =============================================================================
-- Reversa de 20261214000100_plan_features.sql (funciones por plan, MM-010
-- Parte B). 2026-12-14.
--
-- SIN PÉRDIDA DE DATOS: devuelve el entitlement_key de public_api,
-- real_payment_fees y profit_by_channel a null (dentro del bloque de abajo),
-- regresa public.store_set_feature y public.store_features a su definición
-- anterior (20261105000900) y quita app.feature_plan_allows y
-- system.reconcile_plan_features. Los overrides de tienda que congeló la
-- migración se conservan: dicen lo mismo que el estado de antes.
-- Deja public.app_schema_version() EXACTA a 20261213000200.
--
-- Desplegar antes el código que espera la versión anterior (el panel lee la
-- columna plan_required solo si viene).
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261214000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261214000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

do $$
begin
  update public.feature_flags set entitlement_key = null
   where key in ('public_api', 'real_payment_fees', 'profit_by_channel');
end
$$;

drop function if exists system.reconcile_plan_features(integer);

create or replace function public.store_set_feature(p_store_id uuid, p_key text, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := app.require_store_permission(p_store_id, 'store.update');
  v_flag public.feature_flags;
  v_org  uuid;
  v_was  boolean;
begin
  select * into v_flag from public.feature_flags f where f.key = p_key;
  if v_flag.key is null or not v_flag.store_toggle then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  if p_enabled is null then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'enabled';
  end if;
  if v_flag.kill_switch then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'kill_switch';
  end if;
  if app.platform_store_override(p_key, p_store_id) then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'platform_override';
  end if;
  select s.organization_id into v_org from public.stores s where s.id = p_store_id;
  v_was := app.flag_enabled(p_key, p_store_id);

  insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason, created_by)
  values (p_key, 'store', p_store_id, p_enabled, app.store_toggle_reason(), v_uid)
  on conflict (flag_key, scope, scope_id) do update
    set enabled = excluded.enabled, expires_at = null, reason = excluded.reason, created_by = excluded.created_by;

  perform audit.record('store.feature_changed', 'feature_flag_override', null, v_org, p_store_id,
                       jsonb_build_object('key', p_key, 'enabled', v_was),
                       jsonb_build_object('key', p_key, 'enabled', p_enabled));
  return app.flag_enabled(p_key, p_store_id);
end
$$;

drop function if exists public.store_features(uuid);
create function public.store_features(p_store_id uuid)
returns table (key text, enabled boolean, locked boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.has_store_permission(p_store_id, 'store.read') then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  return query
    select f.key, app.flag_enabled(f.key, p_store_id),
           f.kill_switch or app.platform_store_override(f.key, p_store_id)
      from public.feature_flags f
     where f.store_toggle
     order by f.key;
end
$$;
revoke all on function public.store_features(uuid) from public;
grant execute on function public.store_features(uuid) to authenticated;

drop function if exists app.feature_plan_allows(text, uuid);

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261213000200'::text
$$;
