-- =============================================================================
-- Reversa de 20261204000100_customer_reminders.sql (recordatorios de pago
-- pendiente y de reseña, ADR-075). 2026-12-04.
--
-- CON PÉRDIDA mínima: borra los dos interruptores de Ajustes → Notificaciones
-- (payment_reminder y review_reminder). Los recordatorios ya encolados que
-- queden en system.jobs fallan sin enviar al no existir su función de
-- comprobación (el worker no manda nada si no puede comprobar). Pedidos, pagos
-- y reseñas NO se tocan. Deja public.app_schema_version() EXACTA a
-- 20261203000300 (lo prueba scripts/ops/reversa/comprobar-0400.sh).
--
-- El código de esta rama espera 20261204000100. Orden:
--   1. desplegar el código que espera 20261203000300 (sin este cambio);
--   2. correr esto.
--
-- Uso (SOLO con autorización y en la ventana): psql -X -1 -v ON_ERROR_STOP=1 -f <este archivo>
-- =============================================================================

do $$
begin
  if coalesce(public.app_schema_version(), '') <> '20261204000100' then
    raise exception using errcode = 'P0001', message = 'reversa_bloqueada',
      detail = format('La base está en %s; esta reversa solo aplica a 20261204000100.',
                      coalesce(public.app_schema_version(), 'desconocida'));
  end if;
end
$$;

drop trigger order_events_queue_review_reminder on public.order_events;
drop trigger payments_queue_reminder on public.payments;
drop function app.queue_review_reminder();
drop function app.queue_payment_reminder();
drop function system.customer_reminder_due(uuid, uuid, text, uuid);
drop function public.notifications_set_reminders(uuid, boolean, boolean);
drop function app.customer_reminder_enabled(uuid, text);

alter table public.store_notification_settings drop column review_reminder;
alter table public.store_notification_settings drop column payment_reminder;

create or replace function public.app_schema_version()
returns text
language sql
immutable
set search_path = ''
as $$
  select '20261203000300'::text
$$;
