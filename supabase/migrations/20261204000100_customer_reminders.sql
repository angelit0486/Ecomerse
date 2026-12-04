-- =============================================================================
-- Recordatorios al comprador (ADR-075, 2026-12-04). Dos correos nuevos, uno
-- por pedido cada uno, que la tienda puede apagar en Ajustes → Notificaciones
-- (vienen encendidos):
--
-- 1. Pago pendiente: un pedido con pago manual (transferencia, depósito,
--    efectivo al recoger) aparta las piezas 24 horas (20261117000600). Seis
--    horas antes de que venza se le recuerda al comprador cómo pagar. Se agenda
--    al crearse el pago (run_after = vencimiento − 6 h) y el worker vuelve a
--    comprobar con system.customer_reminder_due que siga sin pagar.
-- 2. Reseña: cinco días después de que el pedido se marca entregado, si el
--    comprador aún no opinó, se le recuerda. La entrega ya invita a opinar
--    (ADR-029); este es el único recordatorio.
--
-- Sin cambios en funciones existentes: dos triggers AFTER INSERT (pagos y
-- eventos del pedido) que solo encolan, dos columnas con default y funciones
-- nuevas. El envío respeta el aislamiento: el job lleva el store_id del pedido
-- y el worker comprueba tienda y pedido juntos.
--
-- Reversa: scripts/ops/reversa/20261204000100_customer_reminders.reversa.sql.
-- =============================================================================

alter table public.store_notification_settings
  add column payment_reminder boolean not null default true,
  add column review_reminder  boolean not null default true;

-- ¿Está encendido el recordatorio? Sin fila de ajustes, sí (es el default).
create function app.customer_reminder_enabled(p_store_id uuid, p_kind text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((select case p_kind when 'payment' then n.payment_reminder
                                      when 'review' then n.review_reminder end
                     from public.store_notification_settings n where n.store_id = p_store_id),
                  p_kind in ('payment', 'review'))
$$;
revoke all on function app.customer_reminder_enabled(uuid, text) from public;

-- -----------------------------------------------------------------------------
-- Panel: encender o apagar los dos recordatorios (notifications.manage).
-- -----------------------------------------------------------------------------
create function public.notifications_set_reminders(p_store_id uuid, p_payment_reminder boolean,
                                                   p_review_reminder boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform app.require_store_permission(p_store_id, 'notifications.manage');
  if p_payment_reminder is null or p_review_reminder is null then
    raise exception using errcode = 'P0001', message = 'validation_failed', detail = 'reminders';
  end if;
  insert into public.store_notification_settings (store_id, payment_reminder, review_reminder)
  values (p_store_id, p_payment_reminder, p_review_reminder)
  on conflict (store_id) do update set payment_reminder = excluded.payment_reminder,
                                       review_reminder = excluded.review_reminder;
  perform audit.record('store.reminders_updated', 'store', p_store_id,
                       (select s.organization_id from public.stores s where s.id = p_store_id), p_store_id,
                       null, jsonb_build_object('payment_reminder', p_payment_reminder,
                                                'review_reminder', p_review_reminder));
end
$$;
revoke all on function public.notifications_set_reminders(uuid, boolean, boolean) from public;
grant execute on function public.notifications_set_reminders(uuid, boolean, boolean) to authenticated;

-- -----------------------------------------------------------------------------
-- Agenda: solo encolan. Un job por pago (pago pendiente) y por pedido (reseña).
-- -----------------------------------------------------------------------------
create function app.queue_payment_reminder()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- Solo pagos manuales con margen: si faltan menos de 8 h, el correo de
  -- «recibimos tu pedido» acaba de salir y un recordatorio sería ruido.
  if new.provider = 'manual' and new.status in ('created', 'pending') and new.expires_at is not null
     and new.expires_at > now() + interval '8 hours'
     and app.customer_reminder_enabled(new.store_id, 'payment') then
    perform app.enqueue_job('payment.reminder',
                            jsonb_build_object('order_id', new.order_id, 'payment_id', new.id),
                            new.store_id, 'payment.reminder:' || new.id,
                            new.expires_at - interval '6 hours', 3);
  end if;
  return null;
end
$$;
revoke all on function app.queue_payment_reminder() from public;
create trigger payments_queue_reminder after insert on public.payments
  for each row execute function app.queue_payment_reminder();

create function app.queue_review_reminder()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.type = 'order.delivered' and app.customer_reminder_enabled(new.store_id, 'review') then
    perform app.enqueue_job('order.review_reminder', jsonb_build_object('order_id', new.order_id),
                            new.store_id, 'order.review_reminder:' || new.order_id,
                            now() + interval '5 days', 3);
  end if;
  return null;
end
$$;
revoke all on function app.queue_review_reminder() from public;
create trigger order_events_queue_review_reminder after insert on public.order_events
  for each row execute function app.queue_review_reminder();

-- -----------------------------------------------------------------------------
-- Worker: ¿todavía toca mandarlo? Se comprueba al enviar, no al agendar.
--   payment: interruptor encendido, el pedido sigue esperando pago y ese pago
--            sigue vigente (no se pagó, no venció, no se canceló).
--   review:  interruptor encendido, el pedido se puede opinar y nadie opinó.
-- -----------------------------------------------------------------------------
create function system.customer_reminder_due(p_store_id uuid, p_order_id uuid, p_kind text,
                                             p_payment_id uuid default null)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_kind not in ('payment', 'review') or not app.customer_reminder_enabled(p_store_id, p_kind) then
    return false;
  end if;
  if p_kind = 'payment' then
    return exists (
      select 1 from public.orders o
        join public.payments p on p.store_id = o.store_id and p.order_id = o.id
       where o.store_id = p_store_id and o.id = p_order_id and p.id = p_payment_id
         and o.status = 'pending_payment' and o.payment_status in ('unpaid', 'pending', 'failed')
         and p.status in ('created', 'pending') and p.expires_at > now());
  end if;
  return app.order_reviewable(p_store_id, p_order_id)
     and not exists (select 1 from public.product_reviews r
                      where r.store_id = p_store_id and r.order_id = p_order_id);
end
$$;
revoke all on function system.customer_reminder_due(uuid, uuid, text, uuid) from public;
grant execute on function system.customer_reminder_due(uuid, uuid, text, uuid) to system_worker;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$ select '20261204000100'::text $$;
