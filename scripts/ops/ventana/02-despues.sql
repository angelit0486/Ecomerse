-- =============================================================================
-- Ventana única (Orden 10, mensaje 5, A2) — PASO 9: comprobación DESPUÉS de
-- desplegar el código nuevo. Solo lectura. Se repite a los 5 y a los 15 minutos.
-- REGLA (runbook §11.1): cada fila trae su categoría. A los 15 minutos del
-- despliegue, una fila en falso de categoría
--   «detener»               → no se sigue con la ventana; contingencia (§11.4);
--   «requiere_autorizacion» → solo se acepta con la autorización escrita del
--                             propietario en la bitácora (p. ej. cron diario);
--   «impide_reabrir»        → la ventana puede cerrarse, pero no se reabren las
--                             importaciones hasta resolverla.
-- Nada se salta en silencio: cada fila en falso se anota con su decisión.
-- =============================================================================
with tipos_nuevos(tipo) as (
  select unnest(array[
    'access.invitation_email', 'access.support_access_notice', 'carts.recover',
    'catalog.apply_sales', 'catalog.publish_run', 'catalog.publish_scheduled',
    'compliance.recheck', 'data.retention', 'domains.attach_platform', 'domains.verify',
    'import.commit', 'media.backfill_variants', 'media.copy', 'media.fetch_remote',
    'media.process', 'media.purge_orphans', 'order.cancelled', 'order.created', 'order.delivered',
    'order.link_renewed', 'order.paid', 'order.review_reminder', 'order.shipped', 'orders.complete', 'orders.expire',
    'payment.after_cancel', 'payment.expire_checkout', 'payment.external_reversal',
    'payment.failed', 'payment.late_without_stock', 'payment.pending', 'payment.reminder', 'payments.reconcile',
    'platform.health_check', 'privacy.purge_anonymized', 'rate_limits.purge', 'refund.execute',
    'refund.succeeded', 'return.approved', 'return.rejected', 'return.requested', 'shipping.purchase_label',
    'stores.weekly_summary', 'tenant.owner_notice'
  ]::text[])
)
select 'versión del esquema' as comprobacion, public.app_schema_version() as valor,
       '20261204000100' as esperado, public.app_schema_version() = '20261204000100' as ok,
       'detener' as categoria
union all
select 'lecturas de Inicio (0100) solo para authenticated',
       (select count(*)::text from pg_proc
         where oid in (to_regprocedure('public.dashboard_recoverable_carts(uuid)'),
                       to_regprocedure('public.dashboard_customer_mix(uuid, date, date)'))
           and has_function_privilege('authenticated', oid, 'execute')
           and not has_function_privilege('anon', oid, 'execute')), '2',
       (select count(*) from pg_proc
         where oid in (to_regprocedure('public.dashboard_recoverable_carts(uuid)'),
                       to_regprocedure('public.dashboard_customer_mix(uuid, date, date)'))
           and has_function_privilege('authenticated', oid, 'execute')
           and not has_function_privilege('anon', oid, 'execute')) = 2, 'detener'
union all
select 'tablas nuevas con RLS forzado',
       (select count(*)::text from pg_class
         where oid in ('public.import_photo_checks'::regclass, 'public.publish_runs'::regclass,
                       'public.publish_run_items'::regclass, 'public.import_batches'::regclass)
           and relrowsecurity and relforcerowsecurity), '4',
       (select count(*) from pg_class
         where oid in ('public.import_photo_checks'::regclass, 'public.publish_runs'::regclass,
                       'public.publish_run_items'::regclass, 'public.import_batches'::regclass)
           and relrowsecurity and relforcerowsecurity) = 4, 'detener'
union all
select 'trabajos descartados por tipo desconocido (últimos 15 min)',
       (select count(*)::text from system.jobs
         where last_error = 'unknown_job_type' and finished_at > now() - interval '15 minutes'), '0',
       not exists (select 1 from system.jobs
                    where last_error = 'unknown_job_type' and finished_at > now() - interval '15 minutes'), 'detener'
union all
select 'trabajos en cola que el código nuevo no conoce',
       coalesce((select string_agg(distinct j.type, ',') from system.jobs j
                  where j.status in ('queued', 'running') and j.type not in (select tipo from tipos_nuevos)), ''),
       '(vacío)',
       not exists (select 1 from system.jobs j
                    where j.status in ('queued', 'running') and j.type not in (select tipo from tipos_nuevos)), 'detener'
union all
select 'trabajos listos sin tomar hace más de 10 min',
       (select count(*)::text from system.jobs where status = 'queued' and run_after < now() - interval '10 minutes'),
       '0 (con cron diario: solo con autorización escrita)',
       not exists (select 1 from system.jobs where status = 'queued' and run_after < now() - interval '10 minutes'), 'requiere_autorizacion'
union all
select 'publicaciones abiertas sin trabajo vivo',
       (select count(*)::text from public.publish_runs r
         where r.status in ('queued', 'running')
           and not exists (select 1 from system.jobs q where q.type = 'catalog.publish_run'
                            and q.status in ('queued', 'running') and q.payload ->> 'run_id' = r.id::text)), '0',
       not exists (select 1 from public.publish_runs r
                    where r.status in ('queued', 'running')
                      and not exists (select 1 from system.jobs q where q.type = 'catalog.publish_run'
                                       and q.status in ('queued', 'running') and q.payload ->> 'run_id' = r.id::text)), 'impide_reabrir'
union all
select 'importaciones aplicándose hace más de 30 min',
       (select count(*)::text from public.import_jobs
         where status = 'committing' and commit_requested_at < now() - interval '30 minutes'), '0',
       not exists (select 1 from public.import_jobs
                    where status = 'committing' and commit_requested_at < now() - interval '30 minutes'), 'impide_reabrir';
