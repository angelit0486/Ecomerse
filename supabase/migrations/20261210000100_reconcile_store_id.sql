-- =============================================================================
-- Reconciliación de Mercado Pago con tienda (MM-006, cierra el límite de
-- SEC-P1-05). Solo aditivo: `system.payments_to_reconcile` agrega
-- `store_id` dentro de `account`, SIN cambiar su firma ni sus columnas.
--
-- Por qué: con `MERCADOPAGO_PLATFORM_STORE_IDS` definida, la política de
-- token (`createTokenResolver`) solo deja usar el token de la plataforma a las
-- tiendas listadas, y para eso necesita saber de qué tienda es el pago. La
-- reconciliación no lo sabía y rechazaba también a las tiendas listadas.
-- Los reembolsos no necesitan migración: `system.refund_for_execution` ya
-- devuelve `store_id` (20261014000600).
--
-- `create or replace` conserva los permisos existentes (solo system_worker).
-- Reversa: scripts/ops/reversa/20261210000100_reconcile_store_id.reversa.sql
-- (sin pérdida: solo devuelve la función sin `store_id` y la versión).
-- =============================================================================

create or replace function system.payments_to_reconcile(p_limit integer default 100)
returns table (payment_id uuid, account jsonb, provider_checkout_id text)
language sql
stable
security definer
set search_path = ''
as $$
  select p.id, jsonb_build_object('id', a.id, 'provider', a.provider, 'mode', a.mode,
                                  'public_config', a.public_config,
                                  'store_id', p.store_id), p.provider_checkout_id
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
  select '20261210000100'::text
$$;
