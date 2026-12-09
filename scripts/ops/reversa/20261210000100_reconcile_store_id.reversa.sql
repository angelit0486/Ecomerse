-- =============================================================================
-- Reversa de 20261210000100_reconcile_store_id.sql (reconciliación de Mercado
-- Pago con tienda, MM-006). 2026-12-10.
--
-- SIN PÉRDIDA: devuelve system.payments_to_reconcile a la definición de
-- 20261018001200 (sin `store_id` dentro de `account`; misma firma) y deja
-- public.app_schema_version() EXACTA a 20261209000100 (lo prueba
-- scripts/ops/reversa/comprobar-0400.sh). No toca pagos ni reembolsos.
--
-- El código de esta rama espera 20261210000200: desplegar antes el código que
-- espera la versión anterior. Con MERCADOPAGO_PLATFORM_STORE_IDS definida, sin
-- `store_id` la reconciliación vuelve a rechazar también a las tiendas listadas.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261210000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261210000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

create or replace function system.payments_to_reconcile(p_limit integer default 100)
returns table (payment_id uuid, account jsonb, provider_checkout_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, jsonb_build_object('id', a.id, 'provider', a.provider, 'mode', a.mode,
                                  'public_config', a.public_config), p.provider_checkout_id
    from public.payments p
    join public.payment_accounts a on a.store_id = p.store_id and a.id = p.payment_account_id
    join public.orders o on o.store_id = p.store_id and o.id = p.order_id
   where (p.status in ('created', 'pending', 'authorized')
          -- Intentos cancelados por la tienda con el cobro aún abierto en el proveedor (≤ 2 días).
          or (p.status = 'cancelled' and p.created_at > now() - interval '2 days'))
     and p.provider in ('stripe', 'mercadopago')
     and p.provider_checkout_id is not null and p.created_at < now() - interval '15 minutes'
     and o.status in ('pending_payment', 'cancelled')
     and (p.last_synced_at is null or p.last_synced_at < now() - interval '10 minutes')
   order by p.created_at
   limit least(greatest(coalesce(p_limit, 100), 1), 500)
$$;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261209000100'::text
$$;
