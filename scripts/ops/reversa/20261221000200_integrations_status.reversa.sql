-- =============================================================================
-- Reversa de 20261221000200_integrations_status.sql (MM-017 B1).
-- 2026-12-21.
--
-- SIN PÉRDIDA DE DATOS: solo borra public.integrations_status, una función de
-- lectura nueva de esta misión. No hay tablas ni índices nuevos. Deja
-- public.app_schema_version() EXACTA a 20261221000100.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261221000200' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261221000200.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop function if exists public.integrations_status(uuid);

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261221000100'::text
$$;
