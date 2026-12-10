-- =============================================================================
-- Reversa de 20261220000200_profit_monthly.sql (MM-016 B1).
-- 2026-12-20.
--
-- SIN PÉRDIDA DE DATOS: borra solo public.profit_monthly. No hay tablas nuevas.
-- Deja public.app_schema_version() EXACTA a 20261220000100.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261220000200' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261220000200.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop function if exists public.profit_monthly(uuid, integer);

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261220000100'::text
$$;
