-- =============================================================================
-- ADR-074 · Skydropx por tienda, etapa 1: conectar la cuenta.
--
-- Cada tienda conecta SU cuenta de Skydropx (Client ID y Client Secret), dice
-- desde dónde envía (bodega) y el paquete típico. Con eso, las etapas siguientes
-- cotizan en el checkout, compran la guía al pagarse y siguen el rastreo.
--
-- - Las llaves se guardan CIFRADAS por el servidor (AES-256-GCM con
--   PAYMENT_CREDENTIALS_KEY, igual que Mercado Pago, ADR-041/057): la base nunca
--   ve una llave en claro. Tabla en `system`, RLS forzado y sin grants (§44.4,
--   §44.6); solo funciones system.* del worker la leen o escriben.
-- - El servidor comprueba las llaves contra Skydropx ANTES de guardarlas; esa
--   llamada de red ocurre fuera de toda transacción (§44.10).
-- - Los interruptores de la tienda (cotizar en vivo, guías automáticas) nacen
--   apagados y solo se encienden con cuenta conectada y bodega completa.
-- - La bandera `skydropx_shipping` es el interruptor de la plataforma: encendida
--   por omisión, con kill switch para apagarla en todas las tiendas.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Dirección de la bodega (origen de los envíos). México: CP de 5 dígitos.
-- -----------------------------------------------------------------------------
create function app.carrier_origin_valid(p_origin jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select p_origin is not null
     and jsonb_typeof(p_origin) = 'object'
     -- Solo las claves conocidas (nada de campos libres que viajen a Skydropx).
     and not exists (select 1 from jsonb_object_keys(p_origin) k
                      where k not in ('name', 'company', 'phone', 'email', 'street', 'neighborhood',
                                      'city', 'state', 'postal_code', 'country', 'reference'))
     and coalesce(char_length(btrim(p_origin ->> 'name')), 0) between 2 and 80
     and coalesce(char_length(btrim(p_origin ->> 'street')), 0) between 3 and 120
     and coalesce(char_length(btrim(p_origin ->> 'neighborhood')), 0) between 2 and 80
     and coalesce(char_length(btrim(p_origin ->> 'city')), 0) between 2 and 80
     and coalesce(char_length(btrim(p_origin ->> 'state')), 0) between 2 and 80
     and coalesce(p_origin ->> 'postal_code', '') ~ '^[0-9]{5}$'
     and coalesce(p_origin ->> 'country', 'MX') = 'MX'
     and regexp_replace(coalesce(p_origin ->> 'phone', ''), '[^0-9]', '', 'g') ~ '^[0-9]{10,13}$'
     and coalesce(char_length(p_origin ->> 'company'), 0) <= 80
     and coalesce(char_length(p_origin ->> 'reference'), 0) <= 120
     and (p_origin ->> 'email' is null or (p_origin ->> 'email') ~ '^[^@\s]{1,64}@[^@\s]{1,190}\.[^@\s]{2,}$')
$$;
revoke all on function app.carrier_origin_valid(jsonb) from public;

-- -----------------------------------------------------------------------------
-- 2. Ajustes por tienda (lo que el panel ve y edita). Sin llaves.
-- -----------------------------------------------------------------------------
create table public.store_carrier_settings (
  id                   uuid primary key default app.uuid_v7(),
  store_id             uuid not null references public.stores (id) on delete restrict,
  provider             text not null default 'skydropx' check (provider = 'skydropx'),
  environment          text not null default 'production' check (environment in ('sandbox', 'production')),
  origin               jsonb check (origin is null or app.carrier_origin_valid(origin)),
  parcel_length_cm     integer not null default 30 check (parcel_length_cm between 1 and 300),
  parcel_width_cm      integer not null default 25 check (parcel_width_cm between 1 and 300),
  parcel_height_cm     integer not null default 15 check (parcel_height_cm between 1 and 300),
  -- Peso si los productos no tienen peso propio (gramos, como products.weight_grams).
  default_weight_g     integer not null default 1000 check (default_weight_g between 1 and 70000),
  live_rates_enabled   boolean not null default false,
  auto_labels_enabled  boolean not null default false,
  -- Últimos 4 caracteres del Client ID, para reconocer la cuenta sin mostrar la llave.
  credentials_hint     text check (credentials_hint is null or credentials_hint ~ '^[A-Za-z0-9_-]{1,8}$'),
  connected_at         timestamptz,
  verified_at          timestamptz,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now(),
  unique (store_id),
  unique (store_id, id),
  -- Encender algo exige bodega completa y cuenta conectada.
  constraint store_carrier_settings_ready check (
    not (live_rates_enabled or auto_labels_enabled) or (origin is not null and connected_at is not null))
);
create trigger store_carrier_settings_prevent_tenant_change before update on public.store_carrier_settings
  for each row execute function app.prevent_tenant_change();
create trigger store_carrier_settings_set_updated_at before update on public.store_carrier_settings
  for each row execute function app.set_updated_at();
alter table public.store_carrier_settings enable row level security;
alter table public.store_carrier_settings force row level security;
revoke all on table public.store_carrier_settings from public, anon, authenticated, service_role;
grant select on table public.store_carrier_settings to authenticated;
create policy store_carrier_settings_select on public.store_carrier_settings for select to authenticated
  using (app.has_store_permission(store_id, 'shipping.manage'));

-- -----------------------------------------------------------------------------
-- 3. Llaves cifradas (formato v1.<iv>.<tag>.<ct>, src/server/security/secret-box.ts).
-- -----------------------------------------------------------------------------
create table system.carrier_credentials (
  id                 uuid primary key default app.uuid_v7(),
  store_id           uuid not null references public.stores (id) on delete restrict,
  provider           text not null default 'skydropx' check (provider = 'skydropx'),
  client_id_enc      text not null check (client_id_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
                                          and char_length(client_id_enc) <= 4096),
  client_secret_enc  text not null check (client_secret_enc ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
                                          and char_length(client_secret_enc) <= 4096),
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (store_id, provider),
  unique (store_id, id)
);
alter table system.carrier_credentials enable row level security;
alter table system.carrier_credentials force row level security;
-- Sin políticas ni grants: denegado para todo rol salvo el dueño de las funciones.
create trigger carrier_credentials_prevent_tenant_change before update on system.carrier_credentials
  for each row execute function app.prevent_tenant_change();
create trigger carrier_credentials_set_updated_at before update on system.carrier_credentials
  for each row execute function app.set_updated_at();

-- -----------------------------------------------------------------------------
-- 4. Bandera de plataforma (kill switch). Encendida: lo que manda en cada tienda
--    son sus propios interruptores, que nacen apagados.
-- -----------------------------------------------------------------------------
insert into public.feature_flags (key, description, default_enabled, owner, store_toggle) values
  ('skydropx_shipping', 'Envíos con Skydropx: cotización en vivo, guías y rastreo (interruptor de plataforma)',
   true, 'plataforma', false)
on conflict (key) do nothing;

-- -----------------------------------------------------------------------------
-- 5. Panel → Envíos (shipping.manage).
-- -----------------------------------------------------------------------------
create function public.shipping_carrier_get(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.store_carrier_settings;
begin
  perform app.require_store_permission(p_store_id, 'shipping.manage');
  select * into v from public.store_carrier_settings s where s.store_id = p_store_id;
  return jsonb_build_object(
    'provider', 'skydropx',
    'available', app.flag_enabled('skydropx_shipping', p_store_id),
    'connected', exists (select 1 from system.carrier_credentials c
                          where c.store_id = p_store_id and c.provider = 'skydropx'),
    'environment', coalesce(v.environment, 'production'),
    'credentials_hint', v.credentials_hint,
    'connected_at', v.connected_at,
    'verified_at', v.verified_at,
    'origin', v.origin,
    'parcel', jsonb_build_object('length_cm', coalesce(v.parcel_length_cm, 30),
                                 'width_cm', coalesce(v.parcel_width_cm, 25),
                                 'height_cm', coalesce(v.parcel_height_cm, 15),
                                 'weight_g', coalesce(v.default_weight_g, 1000)),
    'live_rates_enabled', coalesce(v.live_rates_enabled, false),
    'auto_labels_enabled', coalesce(v.auto_labels_enabled, false));
end
$$;

-- Bodega, paquete e interruptores. Las llaves NO pasan por aquí (§44.12).
create function public.shipping_carrier_save(p_store_id uuid, p_input jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before    public.store_carrier_settings;
  v_origin    jsonb;
  v_live      boolean;
  v_labels    boolean;
  v_connected boolean;
  v_dims      integer[];
  v_weight    integer;
begin
  perform app.require_store_permission(p_store_id, 'shipping.manage');
  if p_input is null or jsonb_typeof(p_input) <> 'object' then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'input';
  end if;

  select * into v_before from public.store_carrier_settings s where s.store_id = p_store_id for update;

  v_origin := case when p_input ? 'origin' then nullif(p_input -> 'origin', 'null'::jsonb) else v_before.origin end;
  if v_origin is not null then
    -- Normaliza: país fijo, sin espacios sobrantes.
    v_origin := (select coalesce(jsonb_object_agg(k, to_jsonb(btrim(val))), '{}'::jsonb)
                   from jsonb_each_text(v_origin) as e(k, val)
                  where nullif(btrim(val), '') is not null) || jsonb_build_object('country', 'MX');
    if not app.carrier_origin_valid(v_origin) then
      raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'origin';
    end if;
  end if;

  begin
    v_dims := array[
      coalesce((p_input -> 'parcel' ->> 'length_cm')::integer, v_before.parcel_length_cm, 30),
      coalesce((p_input -> 'parcel' ->> 'width_cm')::integer, v_before.parcel_width_cm, 25),
      coalesce((p_input -> 'parcel' ->> 'height_cm')::integer, v_before.parcel_height_cm, 15)];
    v_weight := coalesce((p_input -> 'parcel' ->> 'weight_g')::integer, v_before.default_weight_g, 1000);
  exception when invalid_text_representation or numeric_value_out_of_range then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'parcel';
  end;
  if exists (select 1 from unnest(v_dims) d where d not between 1 and 300) then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'parcel';
  end if;
  if v_weight not between 1 and 70000 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'weight';
  end if;

  v_live := coalesce((p_input ->> 'live_rates_enabled')::boolean, v_before.live_rates_enabled, false);
  v_labels := coalesce((p_input ->> 'auto_labels_enabled')::boolean, v_before.auto_labels_enabled, false);
  v_connected := exists (select 1 from system.carrier_credentials c
                          where c.store_id = p_store_id and c.provider = 'skydropx');
  if (v_live or v_labels) and not v_connected then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'not_connected';
  end if;
  if (v_live or v_labels) and v_origin is null then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'origin';
  end if;

  -- Sin «on conflict»: la restricción _ready se evalúa sobre la fila propuesta,
  -- que no trae connected_at. La fila ya está bloqueada (for update) arriba.
  if v_before.id is null then
    insert into public.store_carrier_settings
           (store_id, origin, parcel_length_cm, parcel_width_cm, parcel_height_cm, default_weight_g,
            live_rates_enabled, auto_labels_enabled)
    values (p_store_id, v_origin, v_dims[1], v_dims[2], v_dims[3], v_weight, v_live, v_labels);
  else
    update public.store_carrier_settings s
       set origin = v_origin,
           parcel_length_cm = v_dims[1], parcel_width_cm = v_dims[2], parcel_height_cm = v_dims[3],
           default_weight_g = v_weight,
           live_rates_enabled = v_live,
           auto_labels_enabled = v_labels
     where s.id = v_before.id;
  end if;

  perform audit.record('shipping.carrier_settings_saved', 'store', p_store_id,
                       (select st.organization_id from public.stores st where st.id = p_store_id), p_store_id,
                       case when v_before.id is null then null
                            else jsonb_build_object('live_rates_enabled', v_before.live_rates_enabled,
                                                    'auto_labels_enabled', v_before.auto_labels_enabled) end,
                       jsonb_build_object('live_rates_enabled', v_live, 'auto_labels_enabled', v_labels,
                                          'origin_postal_code', v_origin ->> 'postal_code'));
  return public.shipping_carrier_get(p_store_id);
end
$$;

-- Desconectar: borra las llaves y apaga todo lo automático. Pedidos y guías ya
-- compradas no se tocan.
create function public.shipping_carrier_disconnect(p_store_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_store_permission(p_store_id, 'shipping.manage');
  delete from system.carrier_credentials c where c.store_id = p_store_id and c.provider = 'skydropx';
  update public.store_carrier_settings s
     set live_rates_enabled = false, auto_labels_enabled = false,
         connected_at = null, verified_at = null, credentials_hint = null
   where s.store_id = p_store_id;
  perform audit.record('shipping.carrier_disconnected', 'store', p_store_id,
                       (select st.organization_id from public.stores st where st.id = p_store_id), p_store_id);
  return public.shipping_carrier_get(p_store_id);
end
$$;

revoke all on function public.shipping_carrier_get(uuid) from public;
revoke all on function public.shipping_carrier_save(uuid, jsonb) from public;
revoke all on function public.shipping_carrier_disconnect(uuid) from public;
grant execute on function public.shipping_carrier_get(uuid) to authenticated;
grant execute on function public.shipping_carrier_save(uuid, jsonb) to authenticated;
grant execute on function public.shipping_carrier_disconnect(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. Worker: guardar llaves ya verificadas y leer la configuración completa.
--    El servidor comprobó el permiso shipping.manage con shipping_carrier_get
--    (sesión de la persona) antes de llamar aquí.
-- -----------------------------------------------------------------------------
create function system.carrier_connect(p_store_id uuid, p_environment text, p_client_id_enc text,
                                       p_client_secret_enc text, p_hint text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_environment is null or p_environment not in ('sandbox', 'production') then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'environment';
  end if;
  if not exists (select 1 from public.stores st where st.id = p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'store';
  end if;
  insert into system.carrier_credentials (store_id, provider, client_id_enc, client_secret_enc)
  values (p_store_id, 'skydropx', p_client_id_enc, p_client_secret_enc)
  on conflict (store_id, provider) do update
     set client_id_enc = excluded.client_id_enc,
         client_secret_enc = excluded.client_secret_enc;
  insert into public.store_carrier_settings as s (store_id, environment, credentials_hint, connected_at, verified_at)
  values (p_store_id, p_environment, p_hint, now(), now())
  on conflict (store_id) do update
     set environment = excluded.environment,
         credentials_hint = excluded.credentials_hint,
         connected_at = now(),
         verified_at = now();
  perform audit.record('shipping.carrier_connected', 'store', p_store_id,
                       (select st.organization_id from public.stores st where st.id = p_store_id), p_store_id,
                       null, jsonb_build_object('provider', 'skydropx', 'environment', p_environment));
end
$$;

-- Todo lo que necesita quien cotiza o compra guías (null si no está conectada).
create function system.carrier_config(p_store_id uuid)
returns table (store_id uuid, environment text, client_id_enc text, client_secret_enc text, origin jsonb,
               parcel_length_cm integer, parcel_width_cm integer, parcel_height_cm integer,
               default_weight_g integer, live_rates_enabled boolean, auto_labels_enabled boolean,
               platform_enabled boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select s.store_id, s.environment, c.client_id_enc, c.client_secret_enc, s.origin,
         s.parcel_length_cm, s.parcel_width_cm, s.parcel_height_cm, s.default_weight_g,
         s.live_rates_enabled, s.auto_labels_enabled,
         app.flag_enabled('skydropx_shipping', s.store_id)
    from public.store_carrier_settings s
    join system.carrier_credentials c on c.store_id = s.store_id and c.provider = s.provider
   where s.store_id = p_store_id
$$;

revoke all on function system.carrier_connect(uuid, text, text, text, text) from public;
revoke all on function system.carrier_config(uuid) from public;
grant execute on function system.carrier_connect(uuid, text, text, text, text) to system_worker;
grant execute on function system.carrier_config(uuid) to system_worker;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261203000100'::text
$$;
