-- =============================================================================
-- MM-010 Parte B: funciones que se venden por plan. 2026-12-14.
--
-- Conecta tres interruptores por tienda con entitlements que YA existen
-- (`app.entitlement_type`): sin el entitlement, la tienda no los puede encender.
-- No carga planes, precios ni valores comerciales: el propietario decide qué
-- plan incluye cada cosa desde la plataforma.
--
--   * `public_api`        → `api_access`
--   * `real_payment_fees` → `advanced_analytics`
--   * `profit_by_channel` → `advanced_analytics`
--   Solo esas tres filas y solo si su `entitlement_key` sigue en null. Ningún
--   otro interruptor (`profit_report`, `safety_margin`, …) cambia.
--
--   * Estado actual congelado. `app.flag_enabled` (sin cambios) devuelve el
--     valor del entitlement cuando el interruptor lo tiene y la tienda no tiene
--     override propio. Para que nada se encienda solo al ligarlos, las tiendas
--     cuya organización YA tiene el entitlement y que no habían tocado el
--     interruptor reciben un override de tienda `enabled = false` (con la razón
--     de «Ajustes → Funciones», así que la tienda lo sigue controlando). Lo que
--     hoy está encendido sigue encendido y lo apagado sigue apagado. Solo
--     inserta filas nuevas: no borra ni cambia ninguna.
--   * `public.store_set_feature` (misma firma): al ENCENDER un interruptor con
--     `entitlement_key` exige el plan (`app.entitlement_enabled`, que ya cuenta
--     `organization_entitlement_overrides`) o un override de plataforma a favor
--     (`feature_flag_overrides` de organización o de plan con `enabled = true`).
--     Si no: `conflict` / `plan_required`. Apagar siempre se puede.
--   * `public.store_features`: mismas columnas y una más, `plan_required`. Cambiar
--     las columnas de salida de una función obliga a borrarla y crearla de nuevo
--     (`create or replace` no lo permite); se recrea en la misma transacción con
--     los mismos grants. No hay datos en juego.
--   * `system.reconcile_plan_features(p_limit)` (solo system_worker): cuando una
--     organización pierde el entitlement, apaga los overrides de tienda
--     `enabled = true` de esos interruptores y audita `store.feature_changed`
--     con `"reason": "plan"`. La razón del override sigue siendo la de
--     «Ajustes → Funciones»: con otra, `app.platform_store_override` lo tomaría
--     por un bloqueo de la plataforma y la tienda ya no podría volver a
--     encenderlo al recuperar el plan. Nunca enciende nada. La llama el job
--     diario `data.retention` (sin tipo de job nuevo); esta migración no la
--     ejecuta.
--
-- Reversa: scripts/ops/reversa/20261214000100_plan_features.reversa.sql
-- (devuelve los tres `entitlement_key` a null, las dos funciones públicas a su
-- definición anterior y borra la nueva; los overrides congelados se conservan:
-- dicen lo mismo que el estado anterior).
-- =============================================================================

-- 1. Congelar el estado actual antes de ligar (ver encabezado).
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason, created_by)
select f.key, 'store', s.id, false, app.store_toggle_reason(), null
  from (values ('public_api', 'api_access'),
               ('real_payment_fees', 'advanced_analytics'),
               ('profit_by_channel', 'advanced_analytics')) as f(key, ent)
  join public.feature_flags ff on ff.key = f.key and ff.entitlement_key is null
  cross join public.stores s
 where app.entitlement_enabled(s.organization_id, f.ent)
   and not exists (select 1 from public.feature_flag_overrides o
                    where o.flag_key = f.key and o.scope = 'store' and o.scope_id = s.id)
   and not app.flag_enabled(f.key, s.id)
on conflict (flag_key, scope, scope_id) do nothing;

-- 2. Ligar solo las tres filas.
update public.feature_flags set entitlement_key = 'api_access'
 where key = 'public_api' and entitlement_key is null;
update public.feature_flags set entitlement_key = 'advanced_analytics'
 where key = 'real_payment_fees' and entitlement_key is null;
update public.feature_flags set entitlement_key = 'advanced_analytics'
 where key = 'profit_by_channel' and entitlement_key is null;

-- 3. ¿La organización tiene la función por plan o por regalo de la plataforma?
create function app.feature_plan_allows(p_key text, p_org uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select case
    when (select f.entitlement_key from public.feature_flags f where f.key = p_key) is null then true
    else app.entitlement_enabled(p_org, (select f.entitlement_key from public.feature_flags f where f.key = p_key))
      or exists (select 1 from public.feature_flag_overrides o
                  where o.flag_key = p_key and o.enabled
                    and (o.expires_at is null or o.expires_at > now())
                    and ((o.scope = 'organization' and o.scope_id = p_org)
                      or (o.scope = 'plan' and o.scope_id = (
                            select s.plan_id from public.subscriptions s
                             where s.organization_id = p_org and s.status <> 'cancelled'))))
  end
$$;
revoke all on function app.feature_plan_allows(text, uuid) from public;

-- 4. Encender exige el plan; apagar siempre se puede.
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
  if p_enabled and not app.feature_plan_allows(p_key, v_org) then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'plan_required';
  end if;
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

-- 5. Misma lista, con `plan_required` al final.
drop function public.store_features(uuid);
create function public.store_features(p_store_id uuid)
returns table (key text, enabled boolean, locked boolean, plan_required boolean)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  if not app.has_store_permission(p_store_id, 'store.read') then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  select s.organization_id into v_org from public.stores s where s.id = p_store_id;
  return query
    select f.key, app.flag_enabled(f.key, p_store_id),
           f.kill_switch or app.platform_store_override(f.key, p_store_id),
           not app.feature_plan_allows(f.key, v_org)
      from public.feature_flags f
     where f.store_toggle
     order by f.key;
end
$$;
revoke all on function public.store_features(uuid) from public;
grant execute on function public.store_features(uuid) to authenticated;

-- 6. Ajuste diario al bajar de plan: solo apaga.
create function system.reconcile_plan_features(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  r   record;
  v_n integer := 0;
begin
  if p_limit is null or p_limit < 1 or p_limit > 5000 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'limit';
  end if;
  for r in
    select o.id, o.flag_key, s.id as store_id, s.organization_id
      from public.feature_flag_overrides o
      join public.feature_flags f on f.key = o.flag_key and f.entitlement_key is not null
      join public.stores s on s.id = o.scope_id
     where o.scope = 'store' and o.enabled
       and o.reason = app.store_toggle_reason()
       and (o.expires_at is null or o.expires_at > now())
       and not app.feature_plan_allows(o.flag_key, s.organization_id)
     order by o.id
     limit p_limit
     for update of o skip locked
  loop
    update public.feature_flag_overrides set enabled = false, created_by = null, updated_at = now()
     where id = r.id;
    perform audit.record('store.feature_changed', 'feature_flag_override', null, r.organization_id, r.store_id,
                         jsonb_build_object('key', r.flag_key, 'enabled', true),
                         jsonb_build_object('key', r.flag_key, 'enabled', false, 'reason', 'plan'));
    v_n := v_n + 1;
  end loop;
  return v_n;
end
$$;
revoke all on function system.reconcile_plan_features(integer) from public;
grant execute on function system.reconcile_plan_features(integer) to system_worker;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261214000100'::text
$$;
