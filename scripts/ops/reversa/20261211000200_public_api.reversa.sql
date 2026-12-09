-- =============================================================================
-- Reversa de 20261211000200_public_api.sql (API pública v1 y webhooks
-- salientes, MM-007). 2026-12-11.
--
-- CON PÉRDIDA solo de lo creado aquí: llaves de API (hashes), endpoints de
-- webhook (secretos cifrados) y el historial de entregas. No toca pedidos,
-- productos ni inventario. La fila del interruptor `public_api` se conserva
-- (sin las tablas no hace nada). Los jobs `webhook.deliver` que queden en cola
-- terminan en `dead` (`unknown_job_type`) con el código anterior.
-- Deja public.app_schema_version() EXACTA a 20261211000100.
--
-- Más suave y sin pérdida: `kill_switch = true` en `public_api` apaga la API y
-- los webhooks sin tocar el esquema.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261211000200' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261211000200.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop trigger if exists jobs_webhook_fanout on system.jobs;

drop function if exists system.api_inventory(uuid, uuid, integer);
drop function if exists system.api_products(uuid, uuid, integer);
drop function if exists system.api_order(uuid, uuid);
drop function if exists system.api_orders(uuid, uuid, integer);
drop function if exists app.api_key_store(uuid, text);
drop function if exists system.api_key_lookup(text);
drop function if exists system.webhook_delivery_finish(uuid, boolean, integer, text);
drop function if exists system.webhook_delivery_claim(uuid);
drop function if exists app.webhook_fanout();
drop function if exists app.webhook_order_payload(uuid);
drop function if exists public.webhook_delivery_retry(uuid, uuid);
drop function if exists public.webhook_endpoint_set_active(uuid, uuid, boolean);
drop function if exists public.webhook_endpoint_create(uuid, uuid, text, text[], text);
drop function if exists public.api_key_revoke(uuid, uuid);
drop function if exists public.api_key_create(uuid, text, text[], text, text);
drop function if exists app.public_api_require(uuid);

drop table if exists public.webhook_deliveries;
drop table if exists public.webhook_endpoints;
drop table if exists public.store_api_keys;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261211000100'::text
$$;
