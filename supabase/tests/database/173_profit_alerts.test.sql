-- =============================================================================
-- Alertas de rentabilidad en store_alerts (MM-014 B2, 20261218000200).
--
-- Escenario en la tienda A (fechas relativas a hoy, zona de la tienda):
--   * 30 días anteriores: 3 pedidos «storefront» y 2 «admin», neta 8000 c/u
--     (precio 10000, costo 2000, sin envío ni comisión) → 40000, 5 pedidos.
--   * últimos 30 días: 3 «storefront» con costo 9000 (neta 1000 c/u) y 2 «admin»
--     con costo 2000 → 19000, 5 pedidos; caída de 52.5 % (se informa 52).
--   * un pedido actual con envío SIN costo capturado y pérdida grande: queda
--     fuera (nunca inventa) y no cambia los números.
-- La tienda B tiene sus propios pedidos con pérdida, que A nunca cuenta.
-- =============================================================================
begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

create function pg_temp.err(p_sql text) returns text language plpgsql as $$
declare v_msg text; v_detail text;
begin
  execute p_sql;
  return 'ok';
exception when others then
  get stacked diagnostics v_msg = message_text, v_detail = pg_exception_detail;
  return v_msg || coalesce('/' || nullif(v_detail, ''), '');
end $$;

select tests.create_user('owner', 'owner@a.io');
select tests.create_user('marketing', 'marketing@a.io');
select tests.create_user('owner_b', 'owner@b.io');
select tests.create_tenant('a', 'owner');
select tests.create_tenant('b', 'owner_b');
select tests.add_store_member('a', 'marketing', 'marketing_manager');
update public.stores set timezone = 'America/Mexico_City' where id in (tests.fx('store_a'), tests.fx('store_b'));

create function tests.pa_variant(p_store uuid, p_slug text, p_cost bigint) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v_p uuid; v_v uuid;
begin
  insert into public.products (store_id, title, slug, status, published_at)
  values (p_store, initcap(p_slug), p_slug, 'active', now()) returning id into v_p;
  insert into public.product_variants (store_id, product_id, sku, price, option_signature)
  values (p_store, v_p, 'SKU-' || p_slug, 10000, '') returning id into v_v;
  insert into public.variant_costs (store_id, variant_id, cost) values (p_store, v_v, p_cost);
  return v_v;
end $$;

-- Pedido pagado de una unidad de 10000, sin pagos (comisión 0). Sin envío
-- (`p_ship = false`) su costo de envío es 0 y entra completo en la neta; con
-- envío y sin costo capturado queda fuera.
create function tests.pa_sell(p_store uuid, p_days_ago integer, p_variant uuid, p_source text,
                              p_ship boolean default false) returns uuid
language plpgsql security definer set search_path = '' as $$
declare v uuid := tests.order(p_store); v_product uuid; v_title text;
begin
  select p.id, p.title into v_product, v_title from public.product_variants x
    join public.products p on p.id = x.product_id where x.id = p_variant;
  insert into public.order_items (store_id, order_id, variant_id, product_id, product_title, product_type,
                                  requires_shipping, unit_price, quantity, discount_allocation, tax_amount, line_total)
  values (p_store, v, p_variant, v_product, v_title, 'physical', p_ship, 10000, 1, 0, 0, 10000);
  set local session_replication_role = replica;
  update public.orders set requires_shipping = p_ship,
                           shipping_address = case when p_ship then '{"line1": "Calle 1"}'::jsonb end,
                           prices_include_tax = false, subtotal = 10000, shipping_total = 0, tax_total = 0,
                           total = 10000, paid_total = 10000, paid_at = now() - make_interval(days => p_days_ago),
                           status = 'open', payment_status = 'paid', source = p_source
   where id = v;
  set local session_replication_role = origin;
  return v;
end $$;
grant execute on all functions in schema tests to authenticated;

-- «Salud de tu tienda» y Rentabilidad encendidas en las dos tiendas; utilidad por
-- canal apagada (se enciende más abajo).
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f.key, 'store', s.id, true, 'pgTAP alertas de rentabilidad'
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id),
       unnest(array['store_health', 'profit_report']) as f(key)
on conflict (flag_key, scope, scope_id) do update set enabled = true;
insert into public.organization_entitlement_overrides (organization_id, key, value_bool, reason)
select distinct s.organization_id, 'advanced_analytics', true, 'Prueba MM-014: plan con la función'
  from public.stores s where s.id in (tests.fx('store_a'), tests.fx('store_b'))
on conflict do nothing;
insert into public.feature_flag_overrides (flag_key, scope, scope_id, enabled, reason)
select f.key, 'store', s.id, false, app.store_toggle_reason()
  from unnest(array[tests.fx('store_a'), tests.fx('store_b')]) as s(id),
       unnest(array['real_payment_fees', 'profit_by_channel']) as f(key)
on conflict (flag_key, scope, scope_id) do update set enabled = false;

create function pg_temp.profit(p_store uuid) returns jsonb language sql as $$
  select public.store_alerts(p_store) -> 'profit' $$;

-- Sin ventas: objeto presente, sin alertas.
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) - 'from' - 'to',
          '{"net_profit": 0, "orders": 0, "previous_net_profit": 0, "previous_orders": 0, "negative": false, "drop": null}'::jsonb,
          'sin ventas: rentabilidad sin alertas');
select is((pg_temp.profit(tests.fx('store_a')) ->> 'to')::date,
          (now() at time zone 'America/Mexico_City')::date, 'el rango termina hoy en la zona de la tienda');
select is((pg_temp.profit(tests.fx('store_a')) ->> 'to')::date - (pg_temp.profit(tests.fx('store_a')) ->> 'from')::date,
          29, 'el rango es de 30 días');
select tests.logout();

select tests.set_fx('v_ok', tests.pa_variant(tests.fx('store_a'), 'termo', 2000));
select tests.set_fx('v_caro', tests.pa_variant(tests.fx('store_a'), 'taza', 9000));
select tests.set_fx('v_perdida', tests.pa_variant(tests.fx('store_a'), 'jarra', 40000));
select tests.set_fx('v_b', tests.pa_variant(tests.fx('store_b'), 'ajeno', 50000));

select tests.pa_sell(tests.fx('store_a'), 35, tests.fx('v_ok'), 'storefront') from generate_series(1, 3);
select tests.pa_sell(tests.fx('store_a'), 40, tests.fx('v_ok'), 'admin') from generate_series(1, 2);
select tests.pa_sell(tests.fx('store_a'), 2, tests.fx('v_caro'), 'storefront') from generate_series(1, 3);
select tests.set_fx('admin_1', tests.pa_sell(tests.fx('store_a'), 3, tests.fx('v_ok'), 'admin'));
select tests.pa_sell(tests.fx('store_a'), 3, tests.fx('v_ok'), 'admin');
-- Incompleto: con envío y sin costo capturado. No entra.
select tests.pa_sell(tests.fx('store_a'), 1, tests.fx('v_perdida'), 'storefront', true);
-- De hace más de 60 días: fuera de ambos periodos.
select tests.pa_sell(tests.fx('store_a'), 70, tests.fx('v_perdida'), 'storefront');
-- Otra tienda con pérdida en el periodo actual (MM-016 A.2: 3 pedidos completos,
-- el mínimo para la alerta de neta negativa).
select tests.pa_sell(tests.fx('store_b'), 2, tests.fx('v_b'), 'storefront') from generate_series(1, 3);

select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) - 'from' - 'to',
          '{"net_profit": 19000, "orders": 5, "previous_net_profit": 40000, "previous_orders": 5, "negative": false,
            "drop": {"pct": 52, "worst_channel": null}}'::jsonb,
          'caída de 52 %: solo pedidos completos, sin canal con la utilidad por canal apagada');
-- La neta actual cuadra con profit_report en el mismo rango (misma base).
select is((pg_temp.profit(tests.fx('store_a')) ->> 'net_profit')::bigint,
          (public.profit_report(tests.fx('store_a'), (pg_temp.profit(tests.fx('store_a')) ->> 'from')::date,
                                (pg_temp.profit(tests.fx('store_a')) ->> 'to')::date) ->> 'net_profit')::bigint,
          'la neta de la alerta es la de profit_report para los mismos 30 días');
select is(public.store_alerts(tests.fx('store_a')) ?& array['out_of_stock', 'low_stock', 'without_photo', 'without_category'],
          true, 'las alertas de catálogo siguen en su lugar');
select tests.logout();

-- Con la utilidad por canal, nombra el canal con la mayor caída.
update public.feature_flag_overrides set enabled = true
 where flag_key = 'profit_by_channel' and scope = 'store' and scope_id = tests.fx('store_a');
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) -> 'drop' ->> 'worst_channel', 'storefront',
          'con utilidad por canal: el canal con la peor caída');
select tests.logout();

-- Sin permiso de costos: no hay rentabilidad (el resto de alertas sí).
select tests.login('marketing');
select is(pg_temp.profit(tests.fx('store_a')), 'null'::jsonb, 'sin products.cost.read: sin alertas de rentabilidad');
select is(public.store_alerts(tests.fx('store_a')) ->> 'without_photo', '3',
          'sin permiso de costos sigue viendo las alertas de catálogo');
select tests.logout();

-- Otra tienda: ni ve las alertas de A ni mezcla sus pedidos.
select tests.login('owner_b');
select is(pg_temp.err(format('select public.store_alerts(%L)', tests.fx('store_a'))), 'forbidden',
          'la dueña de B no lee las alertas de A');
select is(pg_temp.profit(tests.fx('store_b')) - 'from' - 'to',
          '{"net_profit": -120000, "orders": 3, "previous_net_profit": 0, "previous_orders": 0, "negative": true, "drop": null}'::jsonb,
          'B solo cuenta su pedido: neta negativa');
select tests.logout();

-- Menos de 5 pedidos completos en el periodo actual: sin alerta de caída.
set local session_replication_role = replica;
update public.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'other' where id = tests.fx('admin_1');
set local session_replication_role = origin;
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')) - 'from' - 'to',
          '{"net_profit": 11000, "orders": 4, "previous_net_profit": 40000, "previous_orders": 5, "negative": false, "drop": null}'::jsonb,
          'con 4 pedidos completos no hay alerta de caída (el cancelado no cuenta)');
select tests.logout();

-- Neta negativa: un pedido con pérdida completo en los últimos 30 días.
select tests.pa_sell(tests.fx('store_a'), 1, tests.fx('v_perdida'), 'admin');
select tests.login('owner');
select is((pg_temp.profit(tests.fx('store_a')) ->> 'net_profit')::bigint, -19000::bigint, 'neta actual negativa');
select is((pg_temp.profit(tests.fx('store_a')) ->> 'negative')::boolean, true, 'alerta de neta negativa');
select is(pg_temp.profit(tests.fx('store_a')) -> 'drop',
          '{"pct": 147, "worst_channel": "admin"}'::jsonb,
          'con 5 pedidos otra vez: caída de 147 % y el peor canal es el panel');
select tests.logout();

-- Caída de menos del 30 %: sin alerta. Se apaga la pérdida y se dejan los 5 actuales en 8000.
set local session_replication_role = replica;
update public.orders set status = 'cancelled', cancelled_at = now(), cancel_reason = 'other'
 where store_id = tests.fx('store_a') and paid_at > now() - interval '30 days'
   and id in (select i.order_id from public.order_items i where i.variant_id in (tests.fx('v_perdida'), tests.fx('v_caro')));
set local session_replication_role = origin;
select tests.pa_sell(tests.fx('store_a'), 4, tests.fx('v_ok'), 'storefront') from generate_series(1, 3);
select tests.pa_sell(tests.fx('store_a'), 4, tests.fx('v_caro'), 'storefront');
select tests.login('owner');
-- El admin que quedó (8000) + 3 × 8000 + 1000 = 33000 frente a 40000: baja 17.5 %.
select is(pg_temp.profit(tests.fx('store_a')) - 'from' - 'to',
          '{"net_profit": 33000, "orders": 5, "previous_net_profit": 40000, "previous_orders": 5, "negative": false, "drop": null}'::jsonb,
          'caída menor al 30 %: sin alerta');
select tests.logout();

-- Sin Rentabilidad: no hay clave de rentabilidad, aunque haya datos.
update public.feature_flag_overrides set enabled = false
 where flag_key = 'profit_report' and scope = 'store' and scope_id = tests.fx('store_a');
select tests.login('owner');
select is(pg_temp.profit(tests.fx('store_a')), 'null'::jsonb, 'con Rentabilidad apagada: sin alertas de rentabilidad');
select is(public.store_alerts(tests.fx('store_a')) ? 'profit', true, 'la clave existe y vale null');
select tests.logout();

select is(public.app_schema_version(), '20261222000100', 'versión del esquema');

select * from finish();
rollback;
