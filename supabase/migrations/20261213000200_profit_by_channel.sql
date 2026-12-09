-- =============================================================================
-- MM-009 Parte B: utilidad por canal de venta. 2026-12-13.
--
-- Interruptor por tienda `profit_by_channel` (apagado por defecto; además exige
-- `profit_report`). Sin él no cambia ninguna pantalla ni función existente.
--
--   * `public.profit_by_channel(p_store_id, p_from, p_to)`: mismos permisos,
--     errores, zona horaria y rango (máx. 366 días) que `public.profit_report`.
--     Agrupa los pedidos pagados y no cancelados por `orders.source` TAL CUAL
--     (texto): no toca el `check` de `orders.source`, así que un canal nuevo
--     (mostrador, de CX) aparece solo.
--   * El cálculo por pedido es una COPIA de la definición vigente de
--     `profit_report` (20261212000200, con la comisión real de MM-008 solo si
--     su interruptor está encendido). No se extrajo a una función común para
--     no tocar `profit_report` (ni su firma ni su resultado); la prueba pgTAP
--     165b compara los totales con `profit_report.net_profit_basis` y es el
--     candado contra que las dos copias se separen.
--   * Claves por canal: `orders`, `revenue` y `units_without_cost` cuentan
--     TODOS los pedidos del canal. `profit`, `payment_fees`, `shipping_cost`,
--     `shipping_charged_net` y `net_profit` son los de la base de la utilidad
--     neta (MM-007: pedidos con costo de envío capturado y sin unidades sin
--     costo), de modo que dentro de cada canal
--     `profit − payment_fees − shipping_cost + shipping_charged_net = net_profit`.
--     `net_orders` son esos pedidos y `orders_excluded` = `orders − net_orders`.
--     Nunca se inventa: lo que `profit_report` deja fuera, aquí también.
--   * Orden: `net_profit` descendente y el canal como desempate; renglón
--     `total` aparte con las mismas claves.
--
-- Reversa: scripts/ops/reversa/20261213000200_profit_by_channel.reversa.sql
-- (borra la función; la fila del interruptor se conserva). Más suave:
-- `kill_switch = true` en `profit_by_channel`.
-- =============================================================================

insert into public.feature_flags (key, description, default_enabled, owner, store_toggle) values
  ('profit_by_channel', 'Panel: utilidad por canal de venta (requiere profit_report)', false, 'plataforma', true)
on conflict (key) do nothing;

create function public.profit_by_channel(p_store_id uuid, p_from date, p_to date)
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
  v_real       boolean;
  v_out        jsonb;
begin
  perform app.require_store_permission(p_store_id, 'analytics.read');
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('profit_report', p_store_id)
     or not app.flag_enabled('profit_by_channel', p_store_id) then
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
  v_fee_bps := coalesce(v_fee_bps, 0);
  v_fee_fixed := coalesce(v_fee_fixed, 0);
  v_real := app.flag_enabled('real_payment_fees', p_store_id);

  with ords as (
    select o.id, o.display_number, o.paid_at, o.prices_include_tax, o.shipping_total, o.tax_total,
           o.requires_shipping, o.source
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
  ), pays as (
    -- Por pedido: comisión usada (real si existe y el interruptor está encendido;
    -- si no, la estimada de siempre), la real sola y cuántos pagos de cada tipo.
    select p.order_id,
           sum(coalesce(f.fee, app.div_half_even(p.amount::numeric * v_fee_bps, 10000) + v_fee_fixed))::bigint as fee,
           sum(f.fee)::bigint as fee_actual,
           count(f.fee)::integer as n_actual,
           (count(*) - count(f.fee))::integer as n_estimated
      from public.payments p
      left join public.payment_processor_fees f
        on v_real and f.store_id = p.store_id and f.payment_id = p.id and f.currency = p.currency
     where p.store_id = p_store_id and p.order_id in (select o.id from ords o)
       and p.status = 'succeeded' and p.provider <> 'manual'
     group by p.order_id
  ), per_order as (
    select o.id, o.source, o.display_number, o.paid_at, o.shipping_total, o.tax_total,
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
           coalesce(py.fee, 0)::bigint as payment_fee,
           py.fee_actual as payment_fee_actual,
           coalesce(py.n_actual, 0)::integer as n_actual,
           coalesce(py.n_estimated, 0)::integer as n_estimated,
           case when sc.cost is not null then sc.cost
                when not o.requires_shipping then 0 end::bigint as shipping_cost
      from ords o
      left join lines l on l.order_id = o.id
      left join public.order_shipping_costs sc on sc.store_id = p_store_id and sc.order_id = o.id
      left join pays py on py.order_id = o.id
     group by o.id, o.source, o.display_number, o.paid_at, o.shipping_total, o.tax_total, o.prices_include_tax,
              o.requires_shipping, sc.cost, py.fee, py.fee_actual, py.n_actual, py.n_estimated
  ), basis as (
    select p.*, (p.shipping_cost is not null and p.units_without_cost = 0) as in_net
      from per_order p
  ), per_channel as (
    select b.source as channel,
           count(*)::integer as orders,
           coalesce(sum(b.revenue), 0)::bigint as revenue,
           coalesce(sum(b.revenue_with_cost - b.cost - b.other_refunds) filter (where b.in_net), 0)::bigint as profit,
           coalesce(sum(b.payment_fee) filter (where b.in_net), 0)::bigint as payment_fees,
           coalesce(sum(b.shipping_cost) filter (where b.in_net), 0)::bigint as shipping_cost,
           coalesce(sum(b.shipping_net) filter (where b.in_net), 0)::bigint as shipping_charged_net,
           coalesce(sum(b.revenue_with_cost - b.cost - b.other_refunds - b.payment_fee
                        - b.shipping_cost + b.shipping_net) filter (where b.in_net), 0)::bigint as net_profit,
           (count(*) filter (where b.in_net))::integer as net_orders,
           (count(*) filter (where not b.in_net))::integer as orders_excluded,
           coalesce(sum(b.units_without_cost), 0)::integer as units_without_cost
      from basis b
     group by b.source
  )
  select jsonb_build_object(
    'from', v_from, 'to', v_to, 'timezone', v_tz,
    'channels', (select coalesce(jsonb_agg(to_jsonb(c) order by c.net_profit desc, c.channel), '[]'::jsonb)
                   from per_channel c),
    'total', (select jsonb_build_object(
                       'channel', 'total',
                       'orders', coalesce(sum(c.orders), 0)::integer,
                       'revenue', coalesce(sum(c.revenue), 0)::bigint,
                       'profit', coalesce(sum(c.profit), 0)::bigint,
                       'payment_fees', coalesce(sum(c.payment_fees), 0)::bigint,
                       'shipping_cost', coalesce(sum(c.shipping_cost), 0)::bigint,
                       'shipping_charged_net', coalesce(sum(c.shipping_charged_net), 0)::bigint,
                       'net_profit', coalesce(sum(c.net_profit), 0)::bigint,
                       'net_orders', coalesce(sum(c.net_orders), 0)::integer,
                       'orders_excluded', coalesce(sum(c.orders_excluded), 0)::integer,
                       'units_without_cost', coalesce(sum(c.units_without_cost), 0)::integer)
                from per_channel c)
  ) into v_out;
  return v_out;
end
$$;
revoke all on function public.profit_by_channel(uuid, date, date) from public;
grant execute on function public.profit_by_channel(uuid, date, date) to authenticated;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261213000200'::text
$$;
