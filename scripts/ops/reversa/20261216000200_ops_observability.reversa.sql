-- =============================================================================
-- Reversa de 20261216000200_ops_observability.sql (MM-012 Parte B1).
-- 2026-12-16.
--
-- SIN PÉRDIDA DE DATOS DE NEGOCIO: borra solo lo que creó esta migración
-- (latidos, estado de alertas, funciones de salud y del resumen, y dos índices).
-- Los eventos ops.check_* ya registrados en audit.security_events se conservan.
-- Deja public.app_schema_version() EXACTA a 20261216000100.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261216000200' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261216000200.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop function if exists system.ops_alerts_evaluate(boolean);
drop function if exists public.platform_ops_snapshot();
drop function if exists system.ops_health();
drop function if exists system.ops_heartbeat(text, boolean, text, integer);
drop table if exists system.ops_alert_clock;
drop table if exists system.ops_alert_state;
drop table if exists system.ops_heartbeats;
drop index if exists public.webhook_deliveries_due_idx;
drop index if exists public.payments_succeeded_created_idx;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261216000100'::text
$$;
