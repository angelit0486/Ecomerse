-- =============================================================================
-- Margen de seguridad automático (MM-006): que la tienda no venda con pérdida
-- cuando sube el costo del proveedor. Solo aditivo y APAGADO por defecto:
-- interruptor `safety_margin` por tienda (default_enabled = false) y, aun
-- encendido, sin margen mínimo configurado no se evalúa nada.
--
-- Fórmula (centavos y puntos base enteros, sin flotantes; regla 14), por
-- variante activa de producto activo con costo en `public.variant_costs`:
--   * precio sin impuesto: con `stores.prices_include_tax` el precio trae el
--     impuesto dentro y se quita con la misma regla del carrito
--     (`app.cart_totals`): impuesto = redondeo bancario de
--     precio × tax_rate_bps / (10000 + tax_rate_bps). Sin
--     `prices_include_tax`, el precio ya es sin impuesto.
--   * margen_bps = piso((precio sin impuesto − costo) × 10000 / precio sin
--     impuesto). El piso es conservador: 19.99 % cuenta como bajo un 20 %.
--   * precio 0 → no se calcula ni se pausa (`price_zero` en el conteo).
--   * sin costo capturado → no se evalúa (nunca se inventa un costo); el panel
--     lo cuenta aparte (`variants_without_cost`).
--   * bajo el mínimo → aviso. Motivo `cost_up` si el costo actual es mayor que
--     el costo guardado en la última venta de esa variante
--     (`order_item_costs`); si no, `below_min_margin`.
--
-- Acción: con `auto_pause` el producto pasa de `active` a `draft` (lo mismo
-- que despublicar: `catalog_set_product_status`), con su auditoría. Sin
-- `auto_pause` solo queda el aviso. NUNCA se reactiva solo: reactivar es
-- acción del comerciante (`safety_margin_reactivate`, permiso
-- `products.publish`, que vuelve a validar como la publicación manual). Un
-- aviso resuelto con el mismo costo y precio no se repite: el comerciante ya lo
-- aceptó; si cambia el costo o el precio, se vuelve a evaluar.
--
-- Ajustes en tabla propia (`store_safety_margin_settings`), no en
-- `store_profit_settings` de MM-005: allí la existencia de la fila significa
-- «comisión configurada», y guardar un margen la marcaría por error.
--
-- Permisos (existentes, ninguno nuevo): leer con `products.cost.read`;
-- configurar con `store.update` + `products.cost.read` (igual que MM-005);
-- reactivar con `products.publish`. El escaneo es solo de `system_worker`.
--
-- Reversa: scripts/ops/reversa/20261210000200_safety_margin.reversa.sql
-- (CON PÉRDIDA solo de los ajustes y avisos de margen; no toca productos).
-- =============================================================================

insert into public.feature_flags (key, description, default_enabled, owner, store_toggle) values
  ('safety_margin', 'Panel: margen de seguridad (avisa o pausa productos bajo el margen mínimo)',
   false, 'plataforma', true)
on conflict (key) do nothing;

-- ---------------------------------------------- Ajustes por tienda
create table public.store_safety_margin_settings (
  store_id       uuid primary key references public.stores (id) on delete restrict,
  min_margin_bps integer not null check (min_margin_bps between 0 and 9000),
  auto_pause     boolean not null default false,
  updated_by     uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create trigger store_safety_margin_settings_prevent_tenant_change
  before update on public.store_safety_margin_settings
  for each row execute function app.prevent_tenant_change();
create trigger store_safety_margin_settings_set_updated_at
  before update on public.store_safety_margin_settings
  for each row execute function app.set_updated_at();

alter table public.store_safety_margin_settings enable row level security;
alter table public.store_safety_margin_settings force row level security;
revoke all on table public.store_safety_margin_settings from public, anon, authenticated, service_role;
grant select on table public.store_safety_margin_settings to authenticated;
create policy store_safety_margin_settings_select on public.store_safety_margin_settings
  for select to authenticated
  using (app.has_store_permission(store_id, 'products.cost.read'));

-- ---------------------------------------------- Registro de avisos y pausas
create table public.product_safety_pauses (
  id          uuid primary key default app.uuid_v7(),
  store_id    uuid not null references public.stores (id) on delete restrict,
  product_id  uuid not null,
  variant_id  uuid not null,
  reason      text not null check (reason in ('cost_up', 'below_min_margin')),
  -- paused = el producto pasó a borrador; warned = solo aviso (auto_pause apagado).
  action      text not null check (action in ('paused', 'warned')),
  unit_cost   bigint not null check (unit_cost >= 0),
  price       bigint not null check (price > 0),
  price_net   bigint not null check (price_net > 0),
  margin_bps  integer not null,
  min_margin_bps integer not null,
  paused_at   timestamptz not null default now(),
  resolved_at timestamptz,
  resolved_by uuid,
  unique (store_id, id),
  foreign key (store_id, product_id) references public.products (store_id, id) on delete cascade,
  foreign key (store_id, variant_id) references public.product_variants (store_id, id) on delete cascade
);
-- Idempotencia: a lo más un aviso abierto por variante.
create unique index product_safety_pauses_open_uniq
  on public.product_safety_pauses (store_id, variant_id) where resolved_at is null;
create index product_safety_pauses_product_idx on public.product_safety_pauses (store_id, product_id);
create trigger product_safety_pauses_prevent_tenant_change before update on public.product_safety_pauses
  for each row execute function app.prevent_tenant_change();

alter table public.product_safety_pauses enable row level security;
alter table public.product_safety_pauses force row level security;
revoke all on table public.product_safety_pauses from public, anon, authenticated, service_role;
grant select on table public.product_safety_pauses to authenticated;
create policy product_safety_pauses_select on public.product_safety_pauses for select to authenticated
  using (app.has_store_permission(store_id, 'products.cost.read'));

-- ---------------------------------------------- Cálculo (puro)
-- Precio sin impuesto con la regla del carrito (app.cart_totals).
create function app.safety_price_net(p_price bigint, p_include_tax boolean, p_rate_bps integer)
returns bigint
language sql
immutable
set search_path = ''
as $$
  select case when p_include_tax and coalesce(p_rate_bps, 0) > 0
              then p_price - app.div_half_even(p_price::numeric * p_rate_bps, 10000 + p_rate_bps)
              else p_price end
$$;
revoke all on function app.safety_price_net(bigint, boolean, integer) from public;

-- Margen en puntos base, con piso; null si el precio sin impuesto no es positivo.
create function app.safety_margin_bps(p_price_net bigint, p_cost bigint)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case when p_price_net is null or p_price_net <= 0 or p_cost is null then null
              else floor((p_price_net - p_cost)::numeric * 10000 / p_price_net)::integer end
$$;
revoke all on function app.safety_margin_bps(bigint, bigint) from public;

-- ---------------------------------------------- Escaneo (solo system_worker)
create function system.safety_margin_scan(p_limit integer default 500)
returns table (store_id uuid, product_id uuid, variant_id uuid, reason text, action text)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_c record;
  v_reason text;
  v_action text;
begin
  for v_c in
    with cand as (
      select s.id as store_id, s.organization_id, st.min_margin_bps, st.auto_pause,
             p.id as product_id, p.status as product_status, v.id as variant_id, v.price,
             c.cost as unit_cost,
             app.safety_price_net(v.price, s.prices_include_tax, s.tax_rate_bps) as price_net
        from public.store_safety_margin_settings st
        join public.stores s on s.id = st.store_id
        join public.products p on p.store_id = s.id
        join public.product_variants v on v.store_id = p.store_id and v.product_id = p.id
        join public.variant_costs c on c.store_id = v.store_id and c.variant_id = v.id
       where s.status not in ('suspended', 'closed')
         and app.flag_enabled('safety_margin', s.id)
         and p.status = 'active' and p.deleted_at is null
         and v.status = 'active' and v.deleted_at is null
         and v.price > 0
    )
    select cand.*, app.safety_margin_bps(cand.price_net, cand.unit_cost) as margin_bps
      from cand
     where cand.price_net > 0
       and app.safety_margin_bps(cand.price_net, cand.unit_cost) < cand.min_margin_bps
       -- Ya avisado y abierto: no se duplica.
       and not exists (select 1 from public.product_safety_pauses x
                        where x.store_id = cand.store_id and x.variant_id = cand.variant_id
                          and x.resolved_at is null)
       -- Aceptado por el comerciante con este mismo costo y precio: no se repite.
       and not exists (select 1 from public.product_safety_pauses x
                        where x.store_id = cand.store_id and x.variant_id = cand.variant_id
                          and x.resolved_at is not null
                          and x.unit_cost = cand.unit_cost and x.price = cand.price)
     order by cand.store_id, cand.product_id, cand.variant_id
     limit least(greatest(coalesce(p_limit, 500), 1), 2000)
  loop
    -- ¿Subió el costo desde la última venta de esta variante?
    v_reason := case when exists (
                  select 1 from (
                    select oc.unit_cost
                      from public.order_items i
                      join public.order_item_costs oc on oc.store_id = i.store_id and oc.order_item_id = i.id
                     where i.store_id = v_c.store_id and i.variant_id = v_c.variant_id
                     order by oc.created_at desc limit 1) last_sale
                   where last_sale.unit_cost < v_c.unit_cost)
                  then 'cost_up' else 'below_min_margin' end;
    v_action := case when v_c.auto_pause then 'paused' else 'warned' end;

    insert into public.product_safety_pauses
      (store_id, product_id, variant_id, reason, action, unit_cost, price, price_net, margin_bps,
       min_margin_bps)
    values (v_c.store_id, v_c.product_id, v_c.variant_id, v_reason, v_action, v_c.unit_cost, v_c.price,
            v_c.price_net, v_c.margin_bps, v_c.min_margin_bps)
    on conflict do nothing;
    if not found then
      continue; -- otra corrida lo registró al mismo tiempo
    end if;

    if v_c.auto_pause then
      -- Mismo efecto que despublicar (catalog_set_product_status): borrador + auditoría.
      update public.products pr set status = 'draft'
       where pr.store_id = v_c.store_id and pr.id = v_c.product_id and pr.status = 'active';
      if found then
        perform audit.record('product.safety_paused', 'product', v_c.product_id, v_c.organization_id,
                             v_c.store_id, jsonb_build_object('status', 'active'),
                             jsonb_build_object('status', 'draft'), null,
                             jsonb_build_object('variant_id', v_c.variant_id, 'reason', v_reason,
                                                'margin_bps', v_c.margin_bps,
                                                'min_margin_bps', v_c.min_margin_bps));
      end if;
    end if;

    store_id := v_c.store_id; product_id := v_c.product_id; variant_id := v_c.variant_id;
    reason := v_reason; action := v_action;
    return next;
  end loop;
end
$$;
revoke all on function system.safety_margin_scan(integer) from public;
grant execute on function system.safety_margin_scan(integer) to system_worker;

-- ---------------------------------------------- Panel (RPC)
create function public.safety_margin_set(p_store_id uuid, p_min_margin_bps integer, p_auto_pause boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before jsonb;
begin
  perform app.require_store_permission(p_store_id, 'store.update');
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('safety_margin', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  if p_min_margin_bps is null or p_min_margin_bps not between 0 and 9000 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'min_margin_bps';
  end if;
  if p_auto_pause is null then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'auto_pause';
  end if;
  select jsonb_build_object('min_margin_bps', s.min_margin_bps, 'auto_pause', s.auto_pause)
    into v_before
    from public.store_safety_margin_settings s where s.store_id = p_store_id for update;
  insert into public.store_safety_margin_settings (store_id, min_margin_bps, auto_pause, updated_by)
  values (p_store_id, p_min_margin_bps, p_auto_pause, auth.uid())
  on conflict (store_id) do update
    set min_margin_bps = excluded.min_margin_bps, auto_pause = excluded.auto_pause,
        updated_by = excluded.updated_by;
  perform audit.record('store.safety_margin_changed', 'store', p_store_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       v_before,
                       jsonb_build_object('min_margin_bps', p_min_margin_bps, 'auto_pause', p_auto_pause));
  return jsonb_build_object('min_margin_bps', p_min_margin_bps, 'auto_pause', p_auto_pause);
end
$$;
revoke all on function public.safety_margin_set(uuid, integer, boolean) from public;
grant execute on function public.safety_margin_set(uuid, integer, boolean) to authenticated;

create function public.safety_margin_report(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_settings jsonb;
  v_items jsonb;
  v_without_cost integer;
begin
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('safety_margin', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  select jsonb_build_object('min_margin_bps', s.min_margin_bps, 'auto_pause', s.auto_pause)
    into v_settings
    from public.store_safety_margin_settings s where s.store_id = p_store_id;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'product_id', x.product_id, 'variant_id', x.variant_id,
           'product_title', p.title, 'product_status', p.status, 'sku', v.sku,
           'reason', x.reason, 'action', x.action, 'unit_cost', x.unit_cost, 'price', x.price,
           'price_net', x.price_net, 'margin_bps', x.margin_bps, 'min_margin_bps', x.min_margin_bps,
           'paused_at', x.paused_at) order by x.paused_at desc, x.id), '[]'::jsonb)
    into v_items
    from public.product_safety_pauses x
    join public.products p on p.store_id = x.store_id and p.id = x.product_id
    join public.product_variants v on v.store_id = x.store_id and v.id = x.variant_id
   where x.store_id = p_store_id and x.resolved_at is null;
  -- Variantes activas de productos activos sin costo: no se evalúan (no se inventa un costo).
  select count(*)::integer into v_without_cost
    from public.product_variants v
    join public.products p on p.store_id = v.store_id and p.id = v.product_id
   where v.store_id = p_store_id and v.status = 'active' and v.deleted_at is null
     and p.status = 'active' and p.deleted_at is null
     and not exists (select 1 from public.variant_costs c
                      where c.store_id = v.store_id and c.variant_id = v.id);
  return jsonb_build_object('configured', v_settings is not null,
                            'min_margin_bps', v_settings -> 'min_margin_bps',
                            'auto_pause', coalesce((v_settings ->> 'auto_pause')::boolean, false),
                            'items', v_items,
                            'variants_without_cost', v_without_cost);
end
$$;
revoke all on function public.safety_margin_report(uuid) from public;
grant execute on function public.safety_margin_report(uuid) to authenticated;

-- Reactivar: cierra los avisos abiertos del producto y, si estaba pausado, lo
-- vuelve a publicar con la misma validación que la publicación manual.
create function public.safety_margin_reactivate(p_store_id uuid, p_product_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status text;
  v_paused boolean;
  v_closed integer;
begin
  perform app.require_store_permission(p_store_id, 'products.publish');
  if not app.flag_enabled('safety_margin', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  select p.status into v_status from public.products p
   where p.store_id = p_store_id and p.id = p_product_id and p.deleted_at is null;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'product';
  end if;
  select bool_or(x.action = 'paused') into v_paused
    from public.product_safety_pauses x
   where x.store_id = p_store_id and x.product_id = p_product_id and x.resolved_at is null;
  if v_paused is null then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'pause';
  end if;
  if v_paused and v_status = 'draft' then
    perform public.catalog_publish_product(p_store_id, p_product_id); -- valida y audita
  end if;
  update public.product_safety_pauses x set resolved_at = now(), resolved_by = auth.uid()
   where x.store_id = p_store_id and x.product_id = p_product_id and x.resolved_at is null;
  get diagnostics v_closed = row_count;
  perform audit.record('product.safety_reactivated', 'product', p_product_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       jsonb_build_object('status', v_status),
                       jsonb_build_object('status', case when v_paused and v_status = 'draft'
                                                         then 'active' else v_status end),
                       null, jsonb_build_object('resolved', v_closed));
  return jsonb_build_object('product_id', p_product_id, 'resolved', v_closed,
                            'republished', v_paused and v_status = 'draft');
end
$$;
revoke all on function public.safety_margin_reactivate(uuid, uuid) from public;
grant execute on function public.safety_margin_reactivate(uuid, uuid) to authenticated;

-- ---------------------------------------------- Mantenimiento: una vez al día
create or replace function system.enqueue_maintenance()
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Auditoría global 2026-11-05 (B1): la auditoría siempre con 24 meses de
  -- particiones por delante. Solo hace DDL cuando falta la del mes +24 (una vez al mes).
  if to_regclass(format('audit.%I', 'audit_logs_'
       || to_char(date_trunc('month', now()) + interval '24 months', 'YYYYMM'))) is null then
    perform audit.ensure_partitions(24);
  end if;
  perform app.enqueue_job('media.purge_orphans', '{}'::jsonb, null,
                          'media.purge_orphans:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'), now(), 3);
  perform app.enqueue_job('orders.expire', '{}'::jsonb, null,
                          'orders.expire:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI'), now(), 3);
  perform app.enqueue_job('rate_limits.purge', '{}'::jsonb, null,
                          'rate_limits.purge:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'), now(), 3);
  perform app.enqueue_job('payments.reconcile', '{}'::jsonb, null,
                          'payments.reconcile:' || to_char(date_trunc('hour', now() at time zone 'utc')
                            + floor(extract(minute from now() at time zone 'utc') / 10) * interval '10 minutes',
                            'YYYY-MM-DD"T"HH24:MI'), now(), 3);
  perform app.enqueue_job('orders.complete', '{}'::jsonb, null,
                          'orders.complete:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'), now(), 3);
  -- Tanda 7: publicaciones programadas que ya vencieron.
  perform app.enqueue_job('catalog.publish_scheduled', '{}'::jsonb, null,
                          'catalog.publish_scheduled:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI'),
                          now(), 3);
  -- ADR-030: ofertas con fechas que empiezan o terminan.
  perform app.enqueue_job('catalog.apply_sales', '{}'::jsonb, null,
                          'catalog.apply_sales:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI'),
                          now(), 3);
  -- Paso 8: copias en varios tamaños de las fotos que aún no las tienen (por hora).
  if exists (select 1 from public.media m
              where m.status = 'ready' and not m.variants_done and m.deleted_at is null) then
    perform app.enqueue_job('media.backfill_variants', '{}'::jsonb, null,
                            'media.backfill_variants:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24'),
                            now(), 3);
  end if;
  perform system.fail_stuck_imports();
  -- F10: periodos vencidos → pago pendiente → pausa (§19.4). Solo toca filas vencidas.
  perform system.subscriptions_advance();
  -- ADR-041: llaves de Mercado Pago de los comercios que vencen en menos de 30 días.
  perform system.mercadopago_enqueue_refresh();
  -- ADR-046: datos personales de tiendas cerradas hace más de 30 días.
  perform system.anonymize_closed_stores(5);
  -- ADR-048: recordatorios de carritos (cada 15 minutos; solo tiendas que lo activaron).
  if exists (select 1 from public.store_notification_settings n where n.cart_recovery) then
    perform app.enqueue_job('carts.recover', '{}'::jsonb, null,
                            'carts.recover:' || to_char(date_trunc('hour', now() at time zone 'utc')
                              + floor(extract(minute from now() at time zone 'utc') / 15) * interval '15 minutes',
                              'YYYY-MM-DD"T"HH24:MI'), now(), 3);
  end if;
  -- Paso 19 (auditoría global): resumen semanal a la dueña, una vez por semana ISO,
  -- solo si alguna tienda lo encendió (o si la plataforma lo enciende por defecto).
  if system.weekly_summary_window(now()) is not null
     and (exists (select 1 from public.feature_flag_overrides o
                   where o.flag_key = 'weekly_summary' and o.enabled)
          or exists (select 1 from public.feature_flags f
                      where f.key = 'weekly_summary' and f.default_enabled and not f.kill_switch)) then
    perform app.enqueue_job('stores.weekly_summary',
                            jsonb_build_object('week', system.weekly_summary_window(now())), null,
                            'stores.weekly_summary:' || system.weekly_summary_window(now()), now(), 3);
  end if;
  -- ADR-060: retención de datos, una vez al día (system.purge_retention).
  perform app.enqueue_job('data.retention', '{}'::jsonb, null,
                          'data.retention:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'), now(), 3);
  -- MM-006: margen de seguridad, una vez al día y solo si alguna tienda lo configuró.
  if exists (select 1 from public.store_safety_margin_settings) then
    perform app.enqueue_job('catalog.safety_margin', '{}'::jsonb, null,
                            'catalog.safety_margin:' || to_char(now() at time zone 'utc', 'YYYY-MM-DD'),
                            now(), 3);
  end if;
  -- Misión vendible F1.6: revisión de salud cada 15 minutos (el job solo avisa si hay problemas).
  perform app.enqueue_job('platform.health_check', '{}'::jsonb, null,
                          'platform.health_check:' || to_char(date_trunc('hour', now() at time zone 'utc')
                            + floor(extract(minute from now() at time zone 'utc') / 15) * interval '15 minutes',
                            'YYYY-MM-DD"T"HH24:MI'), now(), 3);
end
$$;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261210000200'::text
$$;
