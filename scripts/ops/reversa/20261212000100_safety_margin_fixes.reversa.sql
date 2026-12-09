-- =============================================================================
-- Reversa de 20261212000100_safety_margin_fixes.sql (correcciones del margen
-- de seguridad, MM-008). 2026-12-12.
--
-- SIN PÉRDIDA: devuelve system.safety_margin_scan, public.safety_margin_set y
-- public.safety_margin_report a las definiciones de 20261210000200 (mismas
-- firmas) y deja public.app_schema_version() EXACTA a 20261211000200. No toca
-- tablas ni datos: los avisos que el escaneo corregido cerró o escaló quedan
-- como están.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261212000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261212000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

create or replace function system.safety_margin_scan(p_limit integer default 500)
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

create or replace function public.safety_margin_set(p_store_id uuid, p_min_margin_bps integer, p_auto_pause boolean)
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

create or replace function public.safety_margin_report(p_store_id uuid)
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

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261211000200'::text
$$;
