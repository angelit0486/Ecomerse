-- =============================================================================
-- Reversa de 20261203000300_skydropx_labels.sql (Skydropx, etapa 3: guía
-- automática al confirmarse el pago, ADR-074). 2026-12-03.
--
-- CON PÉRDIDA (solo del registro de guías): borra public.shipping_labels (estado,
-- costo y enlace de la etiqueta) y la Carta Porte de las tiendas. Los envíos ya
-- registrados (public.shipments, con paquetería y número de guía), los pedidos y
-- su historial NO se tocan. Las guías siguen en la cuenta de Skydropx de cada
-- tienda. Deja public.app_schema_version() EXACTA a 20261203000200 (lo prueba
-- scripts/ops/reversa/comprobar-0400.sh).
--
-- El código de esta rama espera 20261203000300. Orden:
--   1. desplegar el código que espera 20261203000200 (sin este cambio);
--   2. correr esto.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261203000300' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261203000300.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop trigger orders_queue_shipping_label on public.orders;
drop function app.orders_queue_shipping_label();
drop function public.orders_retry_shipping_label(uuid, uuid);
drop function public.orders_shipping_label(uuid, uuid);
drop function public.shipping_carrier_save_carta_porte(uuid, text, text);
drop function system.carrier_label_save(uuid, uuid, jsonb);
drop function system.carrier_label_mark_purchasing(uuid, uuid);
drop function system.carrier_label_context(uuid, uuid);
drop function app.carrier_labels_enabled(uuid);
drop table public.shipping_labels;

-- Definición anterior (20261203000100), sin la Carta Porte.
create or replace function public.shipping_carrier_get(p_store_id uuid)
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

alter table public.store_carrier_settings drop column package_type;
alter table public.store_carrier_settings drop column consignment_note;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261203000200'::text
$$;
