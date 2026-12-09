# Observabilidad de pagos, webhooks y jobs (MM-012)

Cómo responder en minutos «¿qué pasó con este pago, esta entrega o este job?» y enterarse antes que el cliente cuando algo se atora, sin servicios externos y sin guardar datos sensibles.

Piezas:

- **Logs JSON** (`src/server/observability/logger.ts`), una línea por evento, redactados.
- **Identificador de correlación** (`correlation.ts`), que el logger agrega solo.
- **Latidos** de las tareas periódicas (`system.ops_heartbeats`).
- **Chequeos fijos** (`system.ops_health()`), que se ven en `/api/health/ready` y en _Consola → Salud → Operación_.
- **Alertas sin proveedor**: eventos `ops.check_failed` y `ops.check_recovered` en `audit.security_events` y en el log.

## Lo que nunca se registra

En logs, métricas y respuestas de salud **nunca** aparecen:

- llaves, secretos, firmas ni tokens (`pruva_…`, `whsec_…`, `sk_…`, `Bearer …`);
- correos, teléfonos, direcciones ni nombres de compradores;
- importes de clientes;
- cuerpos de solicitud ni payloads;
- **mensajes de excepción** ni pilas completas, porque pueden llevar cualquiera de lo anterior. Si un objeto `Error` llega al logger, `redact.ts` deja solo su nombre, código, mensaje redactado y **el primer marco de la pila** (`at archivo:línea`), nunca la línea del mensaje ni los demás marcos (MM-014).

Solo salen ids opacos, nombres de eventos, códigos y conteos. Un error se registra con `errorFields(error)`, que deja solo `{ error_name, error_code }`.

La redacción del logger (`redact.ts`) es una segunda red: tapa por nombre de campo (`authorization`, `secret`, `token`, `key`, `signature`, `password`, `email`, `phone`, `address`, `card`, `payload`, `body`…) y por forma del texto (las llaves con prefijo, `Bearer`, correos y teléfonos).

La prueba `src/server/observability/secret-sweep.test.ts` siembra valores ficticios en errores, cuerpos y respuestas, y comprueba que ninguna línea los contiene. Cubre los webhooks de Stripe y Mercado Pago, `webhook.deliver`, la retención, el ejecutor de jobs y los textos de la tienda para correos. Desde MM-014 tampoco quedan `err: error` fuera de los caminos de pagos: el proxy, los Server Actions, los eventos de seguridad, los dominios y el panel usan `errorFields`.

## Catálogo de eventos

Nombres fijos, en minúsculas y con puntos:

| Evento                                                               | Nivel       | Cuándo                                                                                                                                                                                                   |
| -------------------------------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `payments.webhook.received`                                          | info        | Llega un aviso de pago verificado (`status`: `new` o `duplicate`).                                                                                                                                       |
| `payments.applied`                                                   | info        | Se aplicó el estado del pago (`status` = resultado de la base).                                                                                                                                          |
| `payment.webhook_failed`                                             | error       | Falló el proceso del aviso (responde 500; el proveedor reintenta).                                                                                                                                       |
| `payments.processor_fee.failed`                                      | warn        | No se pudo consultar la comisión real (el pago ya quedó aplicado).                                                                                                                                       |
| `payments.processor_fee.recorded` / `payments.processor_fee.skipped` | info        | Se guardó la comisión real, o no se guardó (sin comisión del proveedor, o la base no la aceptó). Con `status = feature_off`, la tienda tiene «Comisión real» apagada y no se consultó a Stripe (MM-014). |
| `payments.processor_fee_failed`                                      | warn        | Falló la escritura de la comisión real (el pago ya quedó aplicado).                                                                                                                                      |
| `payment.reconcile_failed`                                           | warn        | Falló la re-consulta de un pago abierto.                                                                                                                                                                 |
| `webhooks.delivery.attempted`                                        | info        | Se reclamó una entrega y se va a enviar.                                                                                                                                                                 |
| `webhooks.delivery.delivered`                                        | info        | El destino respondió 2xx.                                                                                                                                                                                |
| `webhooks.delivery.failed`                                           | warn        | Falló; se reintentará con espera creciente.                                                                                                                                                              |
| `webhooks.delivery.dead`                                             | warn        | Agotó sus intentos.                                                                                                                                                                                      |
| `webhooks.delivery.postponed`                                        | info        | Falta `PAYMENT_CREDENTIALS_KEY`; la base la reprograma en 15 min.                                                                                                                                        |
| `jobs.run.completed`                                                 | info        | Terminó una pasada del ejecutor (línea de contadores).                                                                                                                                                   |
| `jobs.job.failed` / `jobs.job.dead`                                  | warn        | Un job falló (se reintenta) o quedó muerto.                                                                                                                                                              |
| `maintenance.task.completed` / `maintenance.task.failed`             | info / warn | Una tarea de mantenimiento terminó (línea de contadores).                                                                                                                                                |
| `ops.check_failed`                                                   | error       | Un chequeo de operación falla (ver abajo).                                                                                                                                                               |
| `ops.check_recovered`                                                | info        | Ese chequeo volvió a estar en orden.                                                                                                                                                                     |

**Campos permitidos:** `correlation_id`, `origin_event_id`, `store_id`, `payment_id`, `order_id`, `delivery_id`, `event_id`, `job_id`, `provider`, `status`, `attempt`, `error_code`, `error_name`, `duration_ms`. Las tareas agregan además su línea de contadores, igual en todas:

```json
{ "task": "payments.reconcile", "processed": 3, "failed": 0, "skipped": 1, "duration_ms": 412 }
```

## Identificador de correlación

| Camino                                        | `correlation_id`                                                                                |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Aviso de pago entrante (Stripe, Mercado Pago) | El `id` de la fila en `payment_events` (guardado antes de procesar).                            |
| Job (cualquier tipo)                          | El `job.id`. Si el payload trae `origin_event_id` o `event_id`, también sale `origin_event_id`. |
| Entrega de webhook                            | El `event_id` del evento, el mismo que recibe el destino en `X-Pruva-Event-Id`.                 |
| API pública (`/api/v1`)                       | El `request_id` de la solicitud (MM-014). La respuesta y su encabezado no cambian.              |

`system.jobs` no cambia: el vínculo entre caminos sale de los ids que ya existen.

**Contextos anidados (MM-014).** Si un camino abre su contexto dentro de otro sin decir su origen, hereda el de afuera: su `origin_event_id` es el `correlation_id` del contexto padre (o, si el id es el mismo, el `origin_event_id` del padre). Así, la entrega de un webhook conserva el `job.id` del job que la reclamó. Sin contexto padre no se agrega nada.

### Ejemplo: seguir un pago hasta su entrega

1. Busca el aviso: `msg = "payments.applied"` con el `payment_id` (o el `order_id`). Su `correlation_id` es el aviso guardado. Todas las líneas de ese proceso, incluida la comisión, comparten ese id.
2. La base encoló el evento `order.paid` del pedido en la misma transacción. Su job registra líneas con `correlation_id = <id del job>` y el mismo `order_id`.
3. Ese id del job es el `event_id` del webhook saliente. Busca `correlation_id = <ese id>`: salen `webhooks.delivery.attempted` y luego `webhooks.delivery.delivered`, `failed` o `dead`, con su `delivery_id`.
4. Si el comercio dice que no recibió el aviso, comparte con él el `event_id` (su `X-Pruva-Event-Id`) y el `delivery_id`. Nunca el cuerpo.

## Latidos

`system.ops_heartbeats` guarda una fila por tarea de una lista fija. Cada fila tiene la última corrida, el último éxito, el último código de error (saneado: cualquier texto libre se guarda como `invalid`; desde MM-014 una corrida ok también puede guardar un código informativo), el último conteo y los totales de corridas y fallos. Se escribe con `system.ops_heartbeat(...)` (solo `system_worker`) desde `recordHeartbeat`, que nunca lanza: si el latido falla, la tarea sigue igual.

| Tarea                                                         | Quién la escribe                                                                                                                    |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `data.retention`, `webhooks.purge`, `plan_features.reconcile` | Las tres tareas independientes del job diario `data.retention`.                                                                     |
| `payments.reconcile`                                          | La conciliación de Stripe y la de Mercado Pago.                                                                                     |
| `webhooks.deliver`                                            | Cada entrega intentada (sin latido si no había nada).                                                                               |
| `jobs.runner`                                                 | Cada pasada del ejecutor de trabajos (MM-014: no ok con `jobs_dead` si dejó jobs muertos; ok con `jobs_retried` si solo reintentó). |

## Chequeos, umbrales y qué hacer

Los umbrales son una **propuesta**: viven como constantes en `supabase/migrations/20261216000200_ops_observability.sql` y el propietario puede ajustarlos con una migración nueva.

| Chequeo                                                                                     | Regla                                                                                                                                                                                                                                         | Qué hacer                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jobs.overdue`                                                                              | Job en cola vencido más de 15 min → degraded; más de 60 min → fail.                                                                                                                                                                           | Abre _Consola → Trabajos_ y revisa el tipo que se acumula. Comprueba que el ejecutor corre (cron o pg_cron). Si está detenido, lánzalo de nuevo desde el cron firmado.                                |
| `jobs.dead`                                                                                 | Algún job muerto en las últimas 24 h → degraded.                                                                                                                                                                                              | En _Trabajos_, lee el código del error y reintenta. Si vuelve a morir, escala con el `job_id`.                                                                                                        |
| `jobs.runner`                                                                               | Sin latido del ejecutor en 10 min **y** jobs vencidos hace más de 10 min → fail.                                                                                                                                                              | El ejecutor no corre. Revisa el cron de `/api/jobs/run` y su secreto. Con el cron diario de Vercel este chequeo falla entre corridas cuando hay trabajo: conviene un disparo más frecuente (pg_cron). |
| `webhooks.overdue`                                                                          | Entrega pendiente o fallida vencida más de 30 min → degraded.                                                                                                                                                                                 | Revisa en _Ajustes → Integraciones_ de la tienda si el destino responde. Reintenta desde ahí. Si falta `PAYMENT_CREDENTIALS_KEY`, defínela.                                                           |
| `payments.events`                                                                           | Aviso con error de proceso → degraded; aviso sin procesar de hace más de 1 h → fail.                                                                                                                                                          | El proveedor reintenta los avisos con error. Si persiste, busca `payment.webhook_failed` con su `correlation_id` y escala con el `error_code`.                                                        |
| `payments.pending`                                                                          | Pago pendiente con referencia del proveedor de hace más de 2 h → degraded.                                                                                                                                                                    | La conciliación debería resolverlo. Revisa que `payments.reconcile` tenga latido reciente.                                                                                                            |
| `heartbeat.data.retention`, `heartbeat.plan_features.reconcile`, `heartbeat.webhooks.purge` | Sin éxito en 36 h → degraded; en 72 h → fail. **Sin ningún latido todavía** (MM-014): menos de 36 h desde la instalación → ok (`heartbeat_pending`); 36–72 h → degraded; más de 72 h → fail. La referencia es `system.ops_meta.installed_at`. | Busca `maintenance.task.failed` con su `error_code`. La tarea se reintenta al día siguiente; si falla dos días, escala.                                                                               |

Nada de esto pide pasos destructivos: revisar, reintentar desde el panel y escalar.

## Dónde se ve

- **`GET /api/health/ready`** (público): solo el estado global y el de cada chequeo por nombre, sin conteos, ids, tiendas ni códigos:

  ```json
  {
    "ok": true,
    "data": { "status": "ok", "checks": { "database": "ok", "queue": "ok", "ops": "degraded" } }
  }
  ```

  - Base o cola mal, u `ops` en **fail**: `status: "degraded"` y **503**, igual que hoy.
  - `ops` en **degraded**: sigue en **200** y lo dice en `checks.ops`.
  - Si la consulta de operación falla: `ops` es `degraded` y el endpoint no se cae.

- **`/platform/salud` → Operación** (solo personal de la plataforma; 404 para los demás): cada chequeo con su explicación en español, los latidos («corrió hace 5 min») y conteos agregados de toda la plataforma. Entre ellos, dos contadores de pagos aprobados de los últimos 30 días sin comisión real guardada: `payments_without_real_fee` («tiendas con la función encendida») y `succeeded_payments_30d_without_real_fee` («todas las tiendas», MM-014). El resumen sale de `public.platform_ops_snapshot()`, que nunca devuelve ids de tienda, pedido ni cliente.

## Alertas sin proveedor

En cada pasada del ejecutor de trabajos, `system.ops_alerts_evaluate()` corre **como mucho cada 15 minutos** (lo decide la base). Ante un chequeo en **fail**, o en **degraded** por más de 2 horas, registra **un** evento `ops.check_failed`:

- en `audit.security_events`, con severidad `critical` o `warning` y solo `{ check, status, detail_code }`;
- y una línea de log `error` con el mismo nombre.

Se deduplica por chequeo y por hora. Cuando el chequeo vuelve a estar en orden registra `ops.check_recovered`.

## Lo que configura el propietario (no lo hace Claude)

1. **Drenaje de logs** de Vercel hacia su herramienta de monitoreo.
2. Una **alerta** sobre las líneas `msg = "ops.check_failed"`, o sobre los eventos de seguridad del mismo tipo.
3. Un **monitor externo** de `GET /api/health/ready` que avise ante un 503.
4. Si lo desea, un disparo del ejecutor más frecuente que el cron diario (pg_cron + pg_net firmado), para que `jobs.runner` y las alertas corran cada pocos minutos.

Ninguno de estos pasos crea cuentas ni gasto desde el código.
