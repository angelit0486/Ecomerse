# spacestreet: diagnóstico y primeras correcciones (2026-12-04)

Rama `audit/spacestreet` (sale de `audit/skydropx-envios`), que Vercel no despliega. Para que llegue a spacestreetmx.com, el propietario o el orquestador la integra a la rama de producción.

## Diagnóstico (solo lectura)

Fuentes:

- registros y errores de Vercel del proyecto `ecomerse`, 7 días;
- registros, avisos y tablas de Supabase `pruva-staging`, solo metadatos; no se corrió SQL contra la base remota;
- el código.

| #   | Hallazgo                                                                                                                                                                                                                                                                                   | Gravedad | Quién lo arregla                                                                                                                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **85 páginas de la tienda pasaron de 30 s y fallaron** (33 visitantes). Supabase cortó 23 consultas por `statement timeout` en 24 h, incluso lecturas triviales: la base tiene ~1,200 productos y 5 pedidos. El proyecto de Supabase está en el plan **Free**, con un servidor compartido. | Alta     | Propietario: subir Supabase a **Pro**. Código: lecturas opcionales con plazo (abajo).                                                                              |
| 2   | Los códigos para crear cuenta no llegan: falta `SEND_EMAIL_HOOK_SECRET` en Vercel (producción).                                                                                                                                                                                            | Alta     | Propietario (Supabase → Auth Hooks, Vercel, Redeploy)                                                                                                              |
| 3   | La cola de correos solo avanza con actividad o una vez al día (cron de Vercel Hobby). Los recordatorios pueden salir tarde.                                                                                                                                                                | Media    | Propietario: autorizar el runner cada minuto con `pg_cron` (`docs/runbooks/operacion-de-colas.md` §3, plantilla `scripts/ops/cola/runner-cada-minuto.pg_cron.sql`) |
| 4   | Ninguna tienda tiene ajustes de notificaciones guardados: el **recordatorio de carrito está apagado** en spacestreet.                                                                                                                                                                      | Media    | Propietario: Panel → Ajustes → Notificaciones                                                                                                                      |
| 5   | Supabase: la protección contra contraseñas filtradas está apagada. El riesgo es bajo porque los clientes entran con código.                                                                                                                                                                | Baja     | Propietario: Supabase → Authentication                                                                                                                             |
| 6   | Supabase avisa de 210 funciones `SECURITY DEFINER` ejecutables con sesión y de 48 tablas con RLS sin políticas. **Es intencional:** cada función revisa permisos (GATE0 §44) y las tablas de auditoría son solo-función. `pg_net` está en `public`.                                        | Info     | —                                                                                                                                                                  |

## Lo que se cambió en código

1. **Recordatorio de pago pendiente** (ADR-075): para pedidos con transferencia o pago al recoger, un correo 6 h antes de que el pedido se cancele solo. Repite las instrucciones de pago.
2. **Recordatorio de opinión** (ADR-075): 5 días después de marcar el pedido como entregado, si el cliente no opinó. Se envía una sola vez.
3. **Panel → Ajustes → Notificaciones → «Recordatorios a tus clientes»**: dos casillas, encendidas por omisión. Muestra confirmación y errores.
4. **La tienda ya no espera a lo que no es esencial:**
   - calificaciones, filtros, relacionados, promo de envío, opiniones y atributos tienen un plazo de 2.5 s;
   - si la base tarda o falla, la página se muestra sin ese dato.
   - Lo esencial (tienda, categoría, ficha, listado, precio, existencias) no cambia.

### Archivos

- `supabase/migrations/20261204000100_customer_reminders.sql`:
  - columnas `payment_reminder` y `review_reminder`;
  - `app.customer_reminder_enabled`, `public.notifications_set_reminders`;
  - triggers `payments_queue_reminder` y `order_events_queue_review_reminder`;
  - `system.customer_reminder_due`;
  - versión `20261204000100`.
- `supabase/tests/database/162_customer_reminders.test.sql`: 24 pruebas, con aislamiento entre las tiendas A y B.
- `src/server/notifications/order-templates.ts` (`paymentReminderEmail`, `reviewReminderEmail`) y `order-handlers.ts`, más el registro de jobs en `src/server/jobs/registry.ts`.
- Panel, en `src/app/admin/[storeHandle]/ajustes/notificaciones/`: `reminders-form.tsx`, `actions.ts` (`saveReminders`) y `page.tsx`.
- `src/server/storefront/cache.ts` (`optionalRead`) y `catalog.ts`.
- Pruebas: `order-templates.test.ts` (+2), `cache.test.ts` (+3), `tests/integration/order-notifications.test.ts` (+3).
- Convenciones de migración:
  - `EXPECTED_SCHEMA_VERSION` y las pruebas fijadas a la versión;
  - `scripts/ops/ventana/01-antes.sql` y `02-despues.sql`;
  - `migration-rehearsal.sh` con su sha256;
  - `comprobar-0400.sh` y la reversa `scripts/ops/reversa/20261204000100_customer_reminders.reversa.sql`.
- `docs/DECISIONS.md`: sección 49 (ADR-075).

## Evidencia

Corridas locales (PostgreSQL 16 con pgTAP), 2026-12-04:

- `pnpm verify`: EXIT 0. Lint, formato y tipos limpios; 1,844 de 1,844 pruebas unitarias (213 archivos); build compilado.
- `pnpm db:test`: EXIT 0.
  - pgTAP: 164 archivos, 3,445 pruebas, `Result: PASS`. Incluye la nueva `162_customer_reminders` (24) y los metatests genéricos `00_schema_security`.
  - Integración: 43 archivos, 471 de 471 pruebas.
- `scripts/ops/reversa/comprobar-0400.sh`: EXIT 0.
  - La reversa 20261204000100 → 20261203000300 se aplica y su segunda corrida se rechaza.
  - La reversa de 0400 se rechaza mientras exista 20261204000100.

## Lo que no se pudo verificar

- **No se probó en la tienda real.** El contenedor no tiene acceso a spacestreetmx.com (el proxy lo bloquea) y no hay despliegue de esta rama.
- **Correo real.** Los envíos se probaron con el canal falso. En producción salen por Resend solo si el dominio de `EMAIL_FROM` está verificado.
- **No se encontró la causa exacta de las lentitudes de Supabase.** Los registros solo dicen «statement timeout», sin la consulta. La explicación del plan Free es una inferencia: la base es pequeña y la carga de escritura es mínima.
