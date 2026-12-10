-- MM-015: correcciones de MM-013 y utilidad neta en Inicio.
--
--   A.2  public.store_set_feature (misma firma; definición vigente de
--        20261214000100_plan_features.sql): al pasar `public_api` de apagado a
--        encendido, reencola las entregas detenidas de la tienda con
--        app.webhook_resume_deliveries (MM-013). En su propio bloque `exception`:
--        un fallo nunca impide encender la función.
--   A.3  public.webhook_deliveries_queued(store, ids): cuáles de esas entregas
--        tienen un job `webhook.deliver` en cola o en curso, para que el panel no
--        llame «Detenida» a una que solo espera al ejecutor. Solo lectura,
--        `store.read`, solo entregas de la tienda.
--   B1   public.dashboard_profit(store, desde, hasta): la utilidad neta de Inicio,
--        con la misma cuenta (app.profit_order_rows), permisos, interruptor y rango
--        que public.profit_report.
--   B2   public.profit_products_at_risk(store, desde, hasta): productos con
--        pérdida o margen bajo (constante: 10 %), sobre app.profit_line_rows.
--
-- No cambia firmas ni resultados de profit_report, profit_by_channel ni
-- app.profit_order_rows.
--
-- Reversa: scripts/ops/reversa/20261219000100_profit_dashboard.reversa.sql

-- ------------------------------------------------ A.2
create or replace function public.store_set_feature(p_store_id uuid, p_key text, p_enabled boolean)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid  uuid := app.require_store_permission(p_store_id, 'store.update');
  v_flag public.feature_flags;
  v_org  uuid;
  v_was  boolean;
begin
  select * into v_flag from public.feature_flags f where f.key = p_key;
  if v_flag.key is null or not v_flag.store_toggle then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  if p_enabled is null then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'enabled';
  end if;
  if v_flag.kill_switch then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'kill_switch';
  end if;
  if app.platform_store_override(p_key, p_store_id) then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'platform_override';
  end if;
  select s.organization_id into v_org from public.stores s where s.id = p_store_id;
  if p_enabled and not app.feature_plan_allows(p_key, v_org) then
    raise exception using errcode = 'P0001', message = 'conflict', detail = 'plan_required';
  end if;
  v_was := app.flag_enabled(p_key, p_store_id);

  insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason, created_by)
  values (p_key, 'store', p_store_id, p_enabled, app.store_toggle_reason(), v_uid)
  on conflict (flag_key, scope, scope_id) do update
    set enabled = excluded.enabled, expires_at = null, reason = excluded.reason, created_by = excluded.created_by;

  perform audit.record('store.feature_changed', 'feature_flag_override', null, v_org, p_store_id,
                       jsonb_build_object('key', p_key, 'enabled', v_was),
                       jsonb_build_object('key', p_key, 'enabled', p_enabled));
  -- MM-015 A.2: al volver a encender la API pública, las entregas detenidas de esta
  -- tienda vuelven a la cola (una vez por entrega, con la deduplicación de MM-013).
  -- Nunca impide encender la función: un fallo solo deja su código en el log.
  if p_key = 'public_api' and p_enabled and not v_was and app.flag_enabled(p_key, p_store_id) then
    begin
      perform app.webhook_resume_deliveries(p_store_id, null, 500);
    exception when others then
      raise warning 'store_set_feature: webhook_resume_deliveries %', sqlstate;
    end;
  end if;
  return app.flag_enabled(p_key, p_store_id);
end
$$;

-- ------------------------------------------------ A.3
create function public.webhook_deliveries_queued(p_store_id uuid, p_ids uuid[])
returns setof uuid
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not app.has_store_permission(p_store_id, 'store.read') then
    raise exception using errcode = '42501', message = 'forbidden';
  end if;
  return query
    select d.id
      from public.webhook_deliveries d
     where d.store_id = p_store_id
       and d.id = any ((coalesce(p_ids, '{}'::uuid[]))[1:100])
       and exists (select 1 from system.jobs j
                    where j.type = 'webhook.deliver'
                      and j.status in ('queued', 'running')
                      and j.store_id = p_store_id
                      and j.payload ->> 'delivery_id' = d.id::text);
end
$$;
revoke all on function public.webhook_deliveries_queued(uuid, uuid[]) from public;
grant execute on function public.webhook_deliveries_queued(uuid, uuid[]) to authenticated;

-- ------------------------------------------------ Rango común (mismas reglas que profit_report)
create function app.profit_range(p_store_id uuid, p_from date, p_to date,
                                 out tz text, out from_date date, out to_date date,
                                 out start_at timestamptz, out end_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  select s.timezone into tz from public.stores s where s.id = p_store_id;
  if not isfinite(coalesce(p_from, current_date)) or not isfinite(coalesce(p_to, current_date)) then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'range';
  end if;
  to_date := coalesce(p_to, (now() at time zone tz)::date);
  from_date := coalesce(p_from, to_date - 29);
  if to_date < from_date or to_date - from_date > 365 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'range';
  end if;
  start_at := from_date::timestamp at time zone tz;
  end_at := (to_date + 1)::timestamp at time zone tz;
end
$$;
revoke all on function app.profit_range(uuid, date, date) from public;

-- ------------------------------------------------ B1
create function public.dashboard_profit(p_store_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  r      record;
  v_real boolean;
  v_out  jsonb;
begin
  perform app.require_store_permission(p_store_id, 'analytics.read');
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('profit_report', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  select * into r from app.profit_range(p_store_id, p_from, p_to);
  v_real := app.flag_enabled('real_payment_fees', p_store_id);

  -- Misma base que profit_report.net_profit: solo pedidos con todos sus costos.
  with per_order as (
    select o.*, (o.shipping_cost is not null and o.units_without_cost = 0) as in_net
      from app.profit_order_rows(p_store_id, r.start_at, r.end_at, v_real) o
  )
  select jsonb_build_object(
    'from', r.from_date, 'to', r.to_date, 'timezone', r.tz,
    'orders', count(*)::integer,
    'net_orders', (count(*) filter (where p.in_net))::integer,
    'orders_excluded', (count(*) filter (where not p.in_net))::integer,
    'net_profit', coalesce(sum(p.revenue_with_cost - p.cost - p.other_refunds - p.payment_fee
                               - p.shipping_cost + p.shipping_net) filter (where p.in_net), 0)::bigint,
    'real_fees_enabled', v_real,
    'payments_with_actual_fee', coalesce(sum(p.n_actual), 0)::integer,
    'payments_with_estimated_fee', coalesce(sum(p.n_estimated), 0)::integer)
    into v_out
    from per_order p;
  return v_out;
end
$$;
revoke all on function public.dashboard_profit(uuid, date, date) from public;
grant execute on function public.dashboard_profit(uuid, date, date) to authenticated;

-- ------------------------------------------------ B2
create function public.profit_products_at_risk(p_store_id uuid, p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  -- Margen mínimo antes de avisar (docs/venta/utilidad-neta.md).
  c_low_margin_bps constant integer := 1000;
  c_limit          constant integer := 20;
  r     record;
  v_out jsonb;
begin
  perform app.require_store_permission(p_store_id, 'analytics.read');
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('profit_report', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  select * into r from app.profit_range(p_store_id, p_from, p_to);

  with lines as (
    select l.* from app.profit_line_rows(p_store_id, r.start_at, r.end_at) l
     where l.kept > 0 and l.product_id is not null
  ), per_product as (
    -- Costo solo si TODAS sus unidades vendidas lo tienen; si no, no se inventa.
    select l.product_id, min(l.product_title) as title,
           sum(l.kept)::integer as units,
           sum(l.revenue)::bigint as revenue,
           case when bool_and(l.unit_cost is not null) then sum(l.unit_cost * l.kept)::bigint end as cost
      from lines l
     group by l.product_id
  ), at_risk as (
    select p.product_id, p.title, p.units, p.revenue, p.cost, p.revenue - p.cost as profit,
           case when p.revenue > 0 then ((p.revenue - p.cost) * 10000 / p.revenue)::integer end as margin_bps
      from per_product p
     where p.cost is not null
       and (p.revenue - p.cost < 0 or (p.revenue - p.cost) * 10000 < c_low_margin_bps::bigint * p.revenue)
  )
  select jsonb_build_object(
    'from', r.from_date, 'to', r.to_date, 'timezone', r.tz,
    'low_margin_bps', c_low_margin_bps,
    'products', coalesce((select jsonb_agg(jsonb_build_object(
                    'product_id', a.product_id, 'title', a.title, 'units', a.units,
                    'revenue', a.revenue, 'cost', a.cost, 'profit', a.profit,
                    'margin_bps', a.margin_bps) order by a.profit, a.product_id)
                  from (select * from at_risk order by profit, product_id limit c_limit) a), '[]'::jsonb),
    'products_at_risk', (select count(*)::integer from at_risk),
    'products_without_cost', (select count(*)::integer from per_product where cost is null),
    -- Los que no tienen costo, para enlazar a su ficha (más vendidos primero).
    'without_cost', coalesce((select jsonb_agg(jsonb_build_object(
                    'product_id', w.product_id, 'title', w.title, 'units', w.units)
                    order by w.units desc, w.product_id)
                  from (select * from per_product where cost is null
                         order by units desc, product_id limit c_limit) w), '[]'::jsonb))
    into v_out;
  return v_out;
end
$$;
revoke all on function public.profit_products_at_risk(uuid, date, date) from public;
grant execute on function public.profit_products_at_risk(uuid, date, date) to authenticated;

-- Versión del esquema (D-POR-06).
create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261219000100'::text
$$;
