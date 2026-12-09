-- =============================================================================
-- Reversa de 20261213000200_profit_by_channel.sql (utilidad por canal,
-- MM-009 Parte B). 2026-12-13.
--
-- SIN PÉRDIDA DE DATOS: solo borra la función public.profit_by_channel (es de
-- lectura; no guarda nada). La fila del interruptor `profit_by_channel` se
-- conserva (sin la función no hace nada; como en la reversa de public_api).
-- Deja public.app_schema_version() EXACTA a 20261213000100.
--
-- Más suave: `kill_switch = true` en `profit_by_channel` oculta la sección sin
-- tocar el esquema. Desplegar antes el código que espera la versión anterior.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261213000200' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261213000200.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop function if exists public.profit_by_channel(uuid, date, date);

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261213000100'::text
$$;
