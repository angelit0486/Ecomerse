-- MM-016 A.1 / A.2: ajuste de las alertas de rentabilidad de `public.store_alerts`.
--
-- Misma firma, mismas claves y mismos valores de salida que
-- 20261218000200_profit_alerts.sql, con dos cambios:
--   * A.1: los pedidos se leen UNA sola vez por llamada (`with rows as
--     materialized`). Antes, con caída y `profit_by_channel`, se recorrían dos
--     veces los 60 días. El peor canal se calcula siempre en ese mismo paso y
--     solo se devuelve si hay caída y `profit_by_channel` está encendido.
--   * A.2: `negative` exige neta < 0 y al menos 3 pedidos completos en los 30
--     días (`c_min_orders_negative`). `drop` no cambia.
--
-- Mismo criterio de pedidos completos: shipping_cost is not null y
-- units_without_cost = 0. Umbrales en docs/venta/utilidad-neta.md.
--
-- Reversa: scripts/ops/reversa/20261220000100_store_alerts_profit_tuning.reversa.sql

create or replace function public.store_alerts(p_store_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- Umbrales de las alertas de rentabilidad (MM-014 B2).
  c_window_days    constant integer := 30;
  c_drop_pct       constant integer := 30;
  c_min_orders     constant integer := 5;
  -- MM-016 A.2: «negative» exige al menos 3 pedidos completos (una primera venta
  -- con envío caro ya no dispara una alerta urgente).
  c_min_orders_negative constant integer := 3;
  v_stock   boolean;
  v_out     integer;
  v_photo   integer;
  v_low     integer;
  v_nocat   integer;
  v_profit  jsonb;
  v_tz      text;
  v_to      date;
  v_from    date;
  v_cur_s   timestamptz;
  v_cur_e   timestamptz;
  v_prev_s  timestamptz;
  v_real    boolean;
  v_net     bigint;
  v_n       integer;
  v_pnet    bigint;
  v_pn      integer;
  v_drop    jsonb;
  v_worst   text;
begin
  perform app.require_store_permission(p_store_id, 'products.read');
  -- D6 (Orden 10): sin «Salud de tu tienda» encendida no hay alertas, ni por la API.
  if not app.flag_enabled('store_health', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  v_stock := app.has_store_permission(p_store_id, 'inventory.read');

  -- Mismos criterios que catalog_search_products (p_status = 'active').
  select count(*) filter (where not exists (
           select 1 from public.media m where m.store_id = p.store_id and m.product_id = p.id
              and m.status = 'ready' and m.deleted_at is null)),
         count(*) filter (where not exists (
           select 1 from public.product_categories pc where pc.store_id = p.store_id and pc.product_id = p.id)),
         count(*) filter (where v_stock and exists (
           select 1 from public.product_variants v
            where v.store_id = p.store_id and v.product_id = p.id and v.deleted_at is null and v.status = 'active'
              and v.track_inventory and v.inventory_policy = 'deny'
              and coalesce((select sum(l.available) from public.inventory_levels l
                              join public.inventory_locations loc on loc.store_id = l.store_id and loc.id = l.location_id and loc.is_active
                             where l.store_id = v.store_id and l.variant_id = v.id), 0) <= 0)),
         count(*) filter (where v_stock and exists (
           select 1 from public.product_variants v
             join public.inventory_levels l on l.store_id = v.store_id and l.variant_id = v.id
             join public.inventory_locations loc on loc.store_id = l.store_id and loc.id = l.location_id and loc.is_active
            where v.store_id = p.store_id and v.product_id = p.id and v.deleted_at is null and v.status = 'active'
              and v.track_inventory and l.low_stock_threshold is not null
              and l.available > 0 and l.available <= l.low_stock_threshold))
    into v_photo, v_nocat, v_out, v_low
    from public.products p
   where p.store_id = p_store_id and p.status = 'active' and p.deleted_at is null;

  -- MM-014 B2: rentabilidad, solo con el interruptor y los permisos del reporte.
  if app.flag_enabled('profit_report', p_store_id)
     and app.has_store_permission(p_store_id, 'analytics.read')
     and app.has_store_permission(p_store_id, 'products.cost.read') then
    select s.timezone into v_tz from public.stores s where s.id = p_store_id;
    v_to := (now() at time zone v_tz)::date;
    v_from := v_to - (c_window_days - 1);
    v_cur_s := v_from::timestamp at time zone v_tz;
    v_cur_e := (v_to + 1)::timestamp at time zone v_tz;
    v_prev_s := (v_from - c_window_days)::timestamp at time zone v_tz;
    v_real := app.flag_enabled('real_payment_fees', p_store_id);

    -- MM-016 A.1: una sola lectura de app.profit_order_rows por llamada. Los
    -- totales de los dos periodos y el peor canal salen del mismo paso; el canal
    -- solo se usa si hay caída y `profit_by_channel` está encendido.
    with rows as materialized (
      select r.source, (r.paid_at >= v_cur_s) as cur,
             r.revenue_with_cost - r.cost - r.other_refunds - r.payment_fee
               - r.shipping_cost + r.shipping_net as net
        from app.profit_order_rows(p_store_id, v_prev_s, v_cur_e, v_real) r
       where r.shipping_cost is not null and r.units_without_cost = 0
    ), per_channel as (
      select source,
             coalesce(sum(net) filter (where cur), 0) - coalesce(sum(net) filter (where not cur), 0) as delta
        from rows group by source
    )
    select coalesce(sum(net) filter (where cur), 0)::bigint, (count(*) filter (where cur))::integer,
           coalesce(sum(net) filter (where not cur), 0)::bigint, (count(*) filter (where not cur))::integer,
           (select pc.source from per_channel pc where pc.delta < 0 order by pc.delta, pc.source limit 1)
      into v_net, v_n, v_pnet, v_pn, v_worst
      from rows;

    if v_n >= c_min_orders and v_pn >= c_min_orders and v_pnet > 0
       and (v_pnet - v_net) * 100 >= c_drop_pct * v_pnet then
      v_drop := jsonb_build_object(
        -- Porcentaje entero, truncado hacia abajo (nunca exagera la caída).
        'pct', ((v_pnet - v_net) * 100 / v_pnet)::integer,
        'worst_channel', case when app.flag_enabled('profit_by_channel', p_store_id) then v_worst end);
    end if;

    v_profit := jsonb_build_object(
      'from', v_from, 'to', v_to,
      'net_profit', v_net, 'orders', v_n,
      'previous_net_profit', v_pnet, 'previous_orders', v_pn,
      'negative', v_n >= c_min_orders_negative and v_net < 0,
      'drop', v_drop);
  end if;

  return jsonb_build_object(
    'out_of_stock', case when v_stock then v_out end,
    'low_stock', case when v_stock then v_low end,
    'without_photo', v_photo,
    'without_category', v_nocat,
    'profit', v_profit);
end
$$;

-- Versión del esquema (D-POR-06).
create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261220000100'::text
$$;
