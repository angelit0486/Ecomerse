-- MM-016 B1: utilidad mes a mes (Rentabilidad → «Mes a mes»).
--
-- `public.profit_monthly(store, meses)` NO reescribe el cálculo: llama a
-- `public.profit_report(store, primer día, último día)` una vez por mes y
-- devuelve cada resultado tal cual. La igualdad con Rentabilidad es por
-- construcción (no hay una cuarta copia del cálculo).
--
-- Validaciones, en este orden y con los mismos errores que profit_report:
--   1. analytics.read y products.cost.read (forbidden);
--   2. interruptor profit_report (not_found/feature);
--   3. p_months nulo o fuera de 1–12 → validation_failed/months.
--
-- Meses en la zona horaria de la tienda: el último es el mes en curso, del día 1
-- a HOY en esa zona (`in_progress = true`); los anteriores, completos.
--
-- Salida: { timezone, months: [ { month: 'YYYY-MM', from, to, in_progress,
-- report }, … ] }, del más antiguo al más reciente, sin huecos.
--
-- Reversa: scripts/ops/reversa/20261220000200_profit_monthly.reversa.sql

create function public.profit_monthly(p_store_id uuid, p_months integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_tz    text;
  v_today date;
  v_first date;
  v_out   jsonb;
begin
  perform app.require_store_permission(p_store_id, 'analytics.read');
  -- El costo es dato reservado: sin ese permiso no hay reporte.
  perform app.require_store_permission(p_store_id, 'products.cost.read');
  if not app.flag_enabled('profit_report', p_store_id) then
    raise exception using errcode = 'P0001', message = 'not_found', detail = 'feature';
  end if;
  if p_months is null or p_months < 1 or p_months > 12 then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'months';
  end if;

  select s.timezone into v_tz from public.stores s where s.id = p_store_id;
  v_today := (now() at time zone v_tz)::date;
  v_first := (date_trunc('month', v_today) - make_interval(months => p_months - 1))::date;

  select jsonb_agg(jsonb_build_object(
           'month', to_char(m.month_start, 'YYYY-MM'),
           'from', m.month_start,
           'to', m.month_end,
           'in_progress', m.month_end = v_today,
           'report', public.profit_report(p_store_id, m.month_start, m.month_end))
         order by m.month_start)
    into v_out
    from (
      select g::date as month_start,
             least((g + interval '1 month')::date - 1, v_today) as month_end
        from generate_series(v_first::timestamp, date_trunc('month', v_today), interval '1 month') g
    ) m;

  return jsonb_build_object('timezone', v_tz, 'months', coalesce(v_out, '[]'::jsonb));
end
$$;
revoke all on function public.profit_monthly(uuid, integer) from public;
grant execute on function public.profit_monthly(uuid, integer) to authenticated;

-- Versión del esquema (D-POR-06).
create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261220000200'::text
$$;
