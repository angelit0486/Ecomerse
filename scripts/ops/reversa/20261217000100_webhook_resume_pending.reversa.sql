-- =============================================================================
-- Reversa de 20261217000100_webhook_resume_pending.sql (MM-013 A.1).
-- 2026-12-17.
--
-- SIN PÉRDIDA DE DATOS: borra solo las dos funciones nuevas y devuelve
-- public.webhook_endpoint_set_active a su definición de 20261211000200 (sin
-- reencolar al reactivar). Los jobs ya encolados se conservan y corren igual.
-- Deja public.app_schema_version() EXACTA a 20261216000200.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261217000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261217000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

create or replace function public.webhook_endpoint_set_active(p_store_id uuid, p_endpoint_id uuid, p_active boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_store_permission(p_store_id, 'store.update');
  update public.webhook_endpoints set active = coalesce(p_active, false)
   where store_id = p_store_id and id = p_endpoint_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'endpoint';
  end if;
  perform audit.record('webhook_endpoint.updated', 'webhook_endpoint', p_endpoint_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, jsonb_build_object('active', coalesce(p_active, false)));
end
$$;

drop function if exists system.webhook_deliveries_resume(integer);
drop function if exists app.webhook_resume_deliveries(uuid, uuid, integer);

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$ select '20261216000200'::text $$;
