-- =============================================================================
-- Reversa de 20261210000200_safety_margin.sql (margen de seguridad automático,
-- MM-006). 2026-12-10.
--
-- CON PÉRDIDA (solo de lo creado en esa migración): borra
-- public.store_safety_margin_settings (margen mínimo y «pausar
-- automáticamente» por tienda) y public.product_safety_pauses (avisos y pausas).
-- Si hay que conservarlos, expórtalos antes. NO toca productos: uno pausado
-- sigue en borrador y la tienda lo publica a mano como siempre. Devuelve
-- system.enqueue_maintenance a la definición de 20261105000500 (sin el job
-- catalog.safety_margin) y deja public.app_schema_version() EXACTA a
-- 20261210000100 (lo prueba scripts/ops/reversa/comprobar-0400.sh). La fila
-- del interruptor `safety_margin` se queda (apagada por defecto; sin las
-- funciones no hace nada).
--
-- El código de esta rama espera 20261210000200: desplegar antes el código que
-- espera la versión anterior. Un job catalog.safety_margin ya encolado fallaría
-- sin la función: correr esto cuando la cola no lo tenga pendiente.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261210000200' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261210000200.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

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
  -- Misión vendible F1.6: revisión de salud cada 15 minutos (el job solo avisa si hay problemas).
  perform app.enqueue_job('platform.health_check', '{}'::jsonb, null,
                          'platform.health_check:' || to_char(date_trunc('hour', now() at time zone 'utc')
                            + floor(extract(minute from now() at time zone 'utc') / 15) * interval '15 minutes',
                            'YYYY-MM-DD"T"HH24:MI'), now(), 3);
end
$$;

drop function if exists public.safety_margin_reactivate(uuid, uuid);
drop function if exists public.safety_margin_report(uuid);
drop function if exists public.safety_margin_set(uuid, integer, boolean);
drop function if exists system.safety_margin_scan(integer);
drop function if exists app.safety_margin_bps(bigint, bigint);
drop function if exists app.safety_price_net(bigint, boolean, integer);
drop table if exists public.product_safety_pauses;
drop table if exists public.store_safety_margin_settings;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261210000100'::text
$$;
