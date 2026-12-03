-- =============================================================================
-- Reversa de 20261203000100_skydropx_carrier.sql (Skydropx por tienda, etapa 1,
-- ADR-074). 2026-12-03.
--
-- CON PÉRDIDA (solo de esta función): borra la configuración de Skydropx de cada
-- tienda (bodega, paquete, interruptores) y sus llaves cifradas; la tienda
-- tendría que volver a conectar su cuenta. No toca pedidos, tarifas fijas,
-- productos ni clientes; la auditoría se conserva. Deja
-- public.app_schema_version() EXACTA a 20261127000100 (lo prueba
-- scripts/ops/reversa/comprobar-0400.sh).
--
-- El código de esta rama espera 20261203000100: con la base en 20261127000100 la
-- tienda mostraría «mantenimiento». Orden:
--   1. desplegar el código que espera 20261127000100 (sin este cambio);
--   2. correr esto.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261203000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261203000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop function system.carrier_config(uuid);
drop function system.carrier_connect(uuid, text, text, text, text);
drop function public.shipping_carrier_disconnect(uuid);
drop function public.shipping_carrier_save(uuid, jsonb);
drop function public.shipping_carrier_get(uuid);
drop table system.carrier_credentials;
drop table public.store_carrier_settings;
drop function app.carrier_origin_valid(jsonb);

-- La bandera (y sus excepciones por tienda, si alguien las creó).
do $$
begin
  delete from public.feature_flag_overrides where flag_key = 'skydropx_shipping';
  delete from public.feature_flags where key = 'skydropx_shipping';
end
$$;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261127000100'::text
$$;
