-- =============================================================================
-- Utilidad neta real (MM-005, BL-19): el reporte de rentabilidad resta la
-- comisión estimada del medio de pago y el costo real del envío, y suma el
-- envío cobrado sin impuesto. Solo aditivo: dos tablas nuevas, dos RPC y
-- `public.profit_report` reemplazada con la MISMA firma y todas sus claves.
--
-- Fórmula (centavos enteros, sin flotantes; regla 14), por pedido:
--   neto = utilidad de producto − comisión − costo de envío + envío cobrado sin impuesto
--   * Utilidad de producto: la de siempre (`profit`), sin cambios.
--   * Comisión (ESTIMADA): por cada pago `succeeded` del pedido, que no sea
--     manual (efectivo o transferencia no cobran comisión de pasarela):
--     redondeo bancario de monto × `payment_fee_bps` / 10000, más
--     `payment_fee_fixed`. La tienda la ajusta en el panel; sin configuración
--     la comisión es 0 y el reporte lo dice (`payment_fee_configured`).
--     Un reembolso no devuelve la comisión: se queda (así cobran las pasarelas).
--   * Envío cobrado sin impuesto: `orders.shipping_total` lo guarda tal como
--     se cobró. Con `prices_include_tax` el envío trae su impuesto dentro, y
--     esa parte es exactamente `tax_total − Σ order_items.tax_amount` (el
--     resto del impuesto del pedido es el del envío; ver app.cart_totals). Se
--     resta. Sin `prices_include_tax`, el impuesto va aparte del envío y
--     `shipping_total` ya es neto. El impuesto nunca es ganancia.
--   * Costo de envío: lo que la tienda pagó de verdad, capturado a mano en
--     `order_shipping_costs`. Nunca se inventa: un pedido que requiere envío y
--     no tiene costo capturado NO entra en `net_profit`; se cuenta en
--     `orders_without_shipping_cost`. Un pedido sin envío (recoger, digital)
--     cuesta 0 y sí entra.
--   * Reembolsos: los que no van ligados a producto (incluido el del envío)
--     ya restan en `other_refunds`, dentro de la utilidad de producto.
--   * `net_profit_complete` = no falta ningún costo de envío NI ningún costo
--     de producto (`units_without_cost`). Si es false, el panel avisa.
--
-- Permisos: leer con `products.cost.read` (dato reservado, igual que los
-- costos). Escribir con `store.update` (ajuste de la tienda que ya existe) y
-- además `products.cost.read`: quien no puede ver costos tampoco los captura.
-- No hay permisos nuevos.
--
-- Reversa:
--   * Sin tocar el esquema: `kill_switch = true` en `profit_report` oculta el
--     reporte y las capturas.
--   * Completa: scripts/ops/reversa/20261209000100_profit_net.reversa.sql
--     devuelve `public.profit_report` a la definición de 20261110000300 (misma
--     firma), quita las tres RPC nuevas y las dos tablas, y deja la versión en
--     20261127000100. CON PÉRDIDA solo de lo capturado aquí (comisión y costos
--     de envío); no toca pedidos, pagos ni costos de producto.
-- =============================================================================

-- ---------------------------------------------- Comisión estimada por tienda
create table public.store_profit_settings (
  store_id          uuid primary key references public.stores (id) on delete restrict,
  payment_fee_bps   integer not null default 0 check (payment_fee_bps between 0 and 3000),
  payment_fee_fixed bigint not null default 0 check (payment_fee_fixed between 0 and 1000000),
  updated_by        uuid,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create trigger store_profit_settings_prevent_tenant_change before update on public.store_profit_settings
  for each row execute function app.prevent_tenant_change();
create trigger store_profit_settings_set_updated_at before update on public.store_profit_settings
  for each row execute function app.set_updated_at();

alter table public.store_profit_settings enable row level security;
alter table public.store_profit_settings force row level security;
revoke all on table public.store_profit_settings from public, anon, authenticated, service_role;
grant select on table public.store_profit_settings to authenticated;
create policy store_profit_settings_select on public.store_profit_settings for select to authenticated
  using (app.has_store_permission(store_id, 'products.cost.read'));

-- ---------------------------------------------- Costo real del envío por pedido
create table public.order_shipping_costs (
  store_id   uuid not null references public.stores (id) on delete restrict,
  order_id   uuid not null,
  cost       bigint not null check (cost between 0 and 100000000),
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (store_id, order_id),
  foreign key (store_id, order_id) references public.orders (store_id, id) on delete restrict
);
create trigger order_shipping_costs_prevent_tenant_change before update on public.order_shipping_costs
  for each row execute function app.prevent_tenant_change();
create trigger order_shipping_costs_order_fixed before update on public.order_shipping_costs
  for each row execute function app.prevent_column_change('order_id');
create trigger order_shipping_costs_set_updated_at before update on public.order_shipping_costs
  for each row execute function app.set_updated_at();

alter table public.order_shipping_costs enable row level security;
alter table public.order_shipping_costs force row level security;
revoke all on table public.order_shipping_costs from public, anon, authenticated, service_role;
grant select on table public.order_shipping_costs to authenticated;
create policy order_shipping_costs_select on public.order_shipping_costs for select to authenticated
  using (app.has_store_permission(store_id, 'products.cost.read'));

-- ---------------------------------------------- Escrituras (solo por RPC)
create function public.profit_set_payment_fee(p_store_id uuid, p_fee_bps integer, p_fee_fixed bigint)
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
  if not app.flag_enabled('profit_report', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  if p_fee_bps is null or p_fee_bps not between 0 and 3000 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'payment_fee_bps';
  end if;
  if p_fee_fixed is null or p_fee_fixed not between 0 and 1000000 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'payment_fee_fixed';
  end if;
  select jsonb_build_object('payment_fee_bps', s.payment_fee_bps, 'payment_fee_fixed', s.payment_fee_fixed)
    into v_before
    from public.store_profit_settings s where s.store_id = p_store_id for update;
  insert into public.store_profit_settings (store_id, payment_fee_bps, payment_fee_fixed, updated_by)
  values (p_store_id, p_fee_bps, p_fee_fixed, auth.uid())
  on conflict (store_id) do update
    set payment_fee_bps = excluded.payment_fee_bps, payment_fee_fixed = excluded.payment_fee_fixed,
        updated_by = excluded.updated_by;
  perform audit.record('store.profit_fee_changed', 'store', p_store_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       v_before,
                       jsonb_build_object('payment_fee_bps', p_fee_bps, 'payment_fee_fixed', p_fee_fixed));
  return jsonb_build_object('payment_fee_bps', p_fee_bps, 'payment_fee_fixed', p_fee_fixed);
end
$$;
revoke all on function public.profit_set_payment_fee(uuid, integer, bigint) from public;
grant execute on function public.profit_set_payment_fee(uuid, integer, bigint) to authenticated;

create function public.profit_set_shipping_cost(p_store_id uuid, p_order_id uuid, p_cost bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_before bigint;
begin
  perform app.require_store_permission(p_store_id, 'store.update');
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('profit_report', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  if p_cost is null or p_cost not between 0 and 100000000 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'cost';
  end if;
  -- Solo pedidos de esta tienda (la búsqueda va por store_id: otra tienda = no existe).
  perform 1 from public.orders o where o.store_id = p_store_id and o.id = p_order_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'order';
  end if;
  select c.cost into v_before from public.order_shipping_costs c
   where c.store_id = p_store_id and c.order_id = p_order_id for update;
  insert into public.order_shipping_costs (store_id, order_id, cost, updated_by)
  values (p_store_id, p_order_id, p_cost, auth.uid())
  on conflict (store_id, order_id) do update set cost = excluded.cost, updated_by = excluded.updated_by;
  perform audit.record('order.shipping_cost_set', 'order', p_order_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       case when v_before is not null then jsonb_build_object('shipping_cost', v_before) end,
                       jsonb_build_object('shipping_cost', p_cost));
  return jsonb_build_object('order_id', p_order_id, 'shipping_cost', p_cost);
end
$$;
revoke all on function public.profit_set_shipping_cost(uuid, uuid, bigint) from public;
grant execute on function public.profit_set_shipping_cost(uuid, uuid, bigint) to authenticated;

-- Lectura del costo de un pedido para su detalle (null = sin capturar).
create function public.profit_order_shipping_cost(p_store_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_cost bigint;
  v_requires boolean;
begin
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('profit_report', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  select o.requires_shipping into v_requires from public.orders o
   where o.store_id = p_store_id and o.id = p_order_id;
  if not found then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'order';
  end if;
  select c.cost into v_cost from public.order_shipping_costs c
   where c.store_id = p_store_id and c.order_id = p_order_id;
  return jsonb_build_object('order_id', p_order_id, 'shipping_cost', v_cost, 'requires_shipping', v_requires);
end
$$;
revoke all on function public.profit_order_shipping_cost(uuid, uuid) from public;
grant execute on function public.profit_order_shipping_cost(uuid, uuid) to authenticated;

-- ---------------------------------------------- El reporte (misma firma)
create or replace function public.profit_report(p_store_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz         text;
  v_to         date;
  v_from       date;
  v_start      timestamptz;
  v_end        timestamptz;
  v_fee_bps    integer;
  v_fee_fixed  bigint;
  v_fee_set    boolean;
  v_out        jsonb;
begin
  perform app.require_store_permission(p_store_id, 'analytics.read');
  -- El costo es dato reservado: sin ese permiso no hay reporte.
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('profit_report', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  select s.timezone into v_tz from public.stores s where s.id = p_store_id;
  if not isfinite(coalesce(p_from, current_date)) or not isfinite(coalesce(p_to, current_date)) then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'range';
  end if;
  v_to := coalesce(p_to, (now() at time zone v_tz)::date);
  v_from := coalesce(p_from, v_to - 29);
  if v_to < v_from or v_to - v_from > 365 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'range';
  end if;
  v_start := v_from::timestamp at time zone v_tz;
  v_end := (v_to + 1)::timestamp at time zone v_tz;

  select ps.payment_fee_bps, ps.payment_fee_fixed into v_fee_bps, v_fee_fixed
    from public.store_profit_settings ps where ps.store_id = p_store_id;
  v_fee_set := found;
  v_fee_bps := coalesce(v_fee_bps, 0);
  v_fee_fixed := coalesce(v_fee_fixed, 0);

  with ords as (
    select o.id, o.display_number, o.paid_at, o.prices_include_tax, o.shipping_total, o.tax_total,
           o.requires_shipping
      from public.orders o
     where o.store_id = p_store_id and o.paid_at >= v_start and o.paid_at < v_end
       and o.status <> 'cancelled'
  ), lines as (
    select o.id as order_id, i.product_id, i.product_title,
           greatest(i.quantity - i.refunded_quantity - i.cancelled_quantity, 0) as kept,
           ((i.line_total - case when o.prices_include_tax then i.tax_amount else 0 end)::bigint
              * greatest(i.quantity - i.refunded_quantity - i.cancelled_quantity, 0)) / i.quantity as revenue,
           (i.line_total::bigint * i.cancelled_quantity) / i.quantity as cancelled_value,
           coalesce(s.unit_cost, c.cost) as unit_cost,
           (s.unit_cost is null and c.cost is not null) as cost_is_current
      from ords o
      join public.order_items i on i.store_id = p_store_id and i.order_id = o.id
      left join public.order_item_costs s on s.store_id = i.store_id and s.order_item_id = i.id
      left join public.variant_costs c on c.store_id = i.store_id and c.variant_id = i.variant_id
  ), per_order as (
    select o.id, o.display_number, o.paid_at, o.shipping_total, o.tax_total,
           coalesce(sum(l.revenue), 0)::bigint as revenue,
           coalesce(sum(l.revenue) filter (where l.unit_cost is not null), 0)::bigint as revenue_with_cost,
           coalesce(sum(l.unit_cost * l.kept), 0)::bigint as cost,
           coalesce(sum(l.kept) filter (where l.unit_cost is null), 0)::integer as units_without_cost,
           coalesce(sum(l.kept) filter (where l.cost_is_current), 0)::integer as units_current_cost,
           greatest(
             (select coalesce(sum(r.amount), 0) from public.refunds r
               where r.store_id = p_store_id and r.order_id = o.id and r.status = 'succeeded'
                 and jsonb_array_length(r.items) = 0)
             - coalesce(sum(l.cancelled_value), 0), 0)::bigint as other_refunds,
           -- Envío cobrado sin impuesto (ver encabezado).
           (o.shipping_total - case when o.prices_include_tax then greatest(
              o.tax_total - (select coalesce(sum(i.tax_amount), 0) from public.order_items i
                              where i.store_id = p_store_id and i.order_id = o.id), 0)
            else 0 end)::bigint as shipping_net,
           (select coalesce(sum(app.div_half_even(p.amount::numeric * v_fee_bps, 10000) + v_fee_fixed), 0)
              from public.payments p
             where p.store_id = p_store_id and p.order_id = o.id and p.status = 'succeeded'
               and p.provider <> 'manual')::bigint as payment_fee,
           case when sc.cost is not null then sc.cost
                when not o.requires_shipping then 0 end::bigint as shipping_cost
      from ords o
      left join lines l on l.order_id = o.id
      left join public.order_shipping_costs sc on sc.store_id = p_store_id and sc.order_id = o.id
     group by o.id, o.display_number, o.paid_at, o.shipping_total, o.tax_total, o.prices_include_tax,
              o.requires_shipping, sc.cost
  ), per_product as (
    select l.product_id, min(l.product_title) as title,
           sum(l.kept)::integer as units,
           sum(l.revenue)::bigint as revenue,
           -- Costo solo si TODAS sus unidades lo tienen; si no, no se inventa.
           case when bool_and(l.unit_cost is not null) then sum(l.unit_cost * l.kept)::bigint end as cost
      from lines l
     where l.kept > 0
     group by l.product_id, case when l.product_id is null then l.product_title end
  )
  select jsonb_build_object(
    'from', v_from, 'to', v_to, 'timezone', v_tz,
    'orders', (select count(*)::integer from per_order),
    'cancelled_orders', (select count(*)::integer from public.orders o
                          where o.store_id = p_store_id and o.paid_at >= v_start and o.paid_at < v_end
                            and o.status = 'cancelled'),
    'revenue', (select coalesce(sum(p.revenue), 0)::bigint from per_order p),
    'revenue_without_cost', (select coalesce(sum(p.revenue - p.revenue_with_cost), 0)::bigint from per_order p),
    'cost', (select coalesce(sum(p.cost), 0)::bigint from per_order p),
    'other_refunds', (select coalesce(sum(p.other_refunds), 0)::bigint from per_order p),
    'profit', (select coalesce(sum(p.revenue_with_cost - p.cost - p.other_refunds), 0)::bigint from per_order p),
    'units_without_cost', (select coalesce(sum(p.units_without_cost), 0)::integer from per_order p),
    'units_current_cost', (select coalesce(sum(p.units_current_cost), 0)::integer from per_order p),
    'shipping_charged', (select coalesce(sum(p.shipping_total), 0)::bigint from per_order p),
    'tax', (select coalesce(sum(p.tax_total), 0)::bigint from per_order p),
    -- Utilidad neta (MM-005): claves nuevas, aditivas.
    'payment_fee_configured', v_fee_set,
    'payment_fee_bps', v_fee_bps,
    'payment_fee_fixed', v_fee_fixed,
    'payment_fees', (select coalesce(sum(p.payment_fee), 0)::bigint from per_order p),
    'shipping_charged_net', (select coalesce(sum(p.shipping_net), 0)::bigint from per_order p),
    'shipping_cost', (select coalesce(sum(p.shipping_cost), 0)::bigint from per_order p),
    'orders_without_shipping_cost', (select count(*)::integer from per_order p where p.shipping_cost is null),
    'net_profit', (select coalesce(sum(p.revenue_with_cost - p.cost - p.other_refunds
                                       - p.payment_fee - p.shipping_cost + p.shipping_net), 0)::bigint
                     from per_order p where p.shipping_cost is not null),
    'net_profit_complete', (select coalesce(bool_and(p.shipping_cost is not null and p.units_without_cost = 0), true)
                              from per_order p),
    'products', (select coalesce(jsonb_agg(jsonb_build_object(
                            'product_id', q.product_id, 'title', q.title, 'units', q.units,
                            'revenue', q.revenue, 'cost', q.cost,
                            'profit', q.revenue - q.cost)
                          order by (q.revenue - q.cost) desc nulls last, q.revenue desc, q.title), '[]'::jsonb)
                   from (select * from per_product pp
                          order by (pp.revenue - pp.cost) desc nulls last, pp.revenue desc, pp.title
                          limit 50) q),
    'order_rows', (select coalesce(jsonb_agg(jsonb_build_object(
                              'order_id', q.id, 'number', q.display_number, 'paid_at', q.paid_at,
                              'revenue', q.revenue, 'cost', q.cost, 'other_refunds', q.other_refunds,
                              'profit', case when q.units_without_cost = 0
                                             then q.revenue - q.cost - q.other_refunds end,
                              'payment_fee', q.payment_fee,
                              'shipping_cost', q.shipping_cost,
                              'net_profit', case when q.units_without_cost = 0 and q.shipping_cost is not null
                                                 then q.revenue - q.cost - q.other_refunds - q.payment_fee
                                                      - q.shipping_cost + q.shipping_net end)
                            order by q.paid_at desc, q.id), '[]'::jsonb)
                     from (select * from per_order po order by po.paid_at desc, po.id limit 50) q)
  ) into v_out;
  return v_out;
end
$$;
revoke all on function public.profit_report(uuid, date, date) from public;
grant execute on function public.profit_report(uuid, date, date) to authenticated;

-- Versión del esquema (D-POR-06).
create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261209000100'::text
$$;
