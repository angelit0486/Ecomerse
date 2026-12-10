# Estado de integraciones

_Ajustes → Estado de integraciones_ (`/admin/<tienda>/ajustes/estado`) resume en una página de solo lectura cómo están las cuentas de pagos y la API pública de la tienda. No tiene botones: para conectar una cuenta se va a **Pagos**, y para reintentar una entrega, a **Integraciones**.

## Quién la ve

- La página existe para quien tiene `payments.manage` **o** `store.update`. Para cualquier otro rol responde 404.
- Cada sección se muestra solo si el rol puede verla:
  - **Cuentas de pagos:** con `payments.manage`.
  - **API pública:** con `store.update` y la función _API pública_ (`public_api`) encendida.
- Ninguna tienda ve datos de otra: la función de la base (`public.integrations_status`) exige permiso sobre la tienda y filtra todo por ella.

## Niveles

Cada integración se muestra con un nivel, que siempre lleva palabra y símbolo, no solo color:

| Nivel       | Símbolo | Cuándo                                                                                                                                        |
| ----------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Funcionando | ✓       | La cuenta está activa y sus avisos se procesan; la API tiene llaves activas y ninguna entrega detenida.                                       |
| Atención    | !       | Una cuenta tiene avisos con error, avisos sin procesar desde hace más de 1 hora o falta conectarla; la API tiene entregas muertas o vencidas. |
| Con error   | ✕       | La cuenta de pagos quedó en estado de error.                                                                                                  |
| Apagada     | ○       | La cuenta está apagada, o la API no tiene ninguna llave activa («Sin llaves»).                                                                |

### Cuentas de pagos

| Estado de la cuenta                                 | Se muestra                                                   |
| --------------------------------------------------- | ------------------------------------------------------------ |
| `disabled`                                          | Apagada                                                      |
| `error`                                             | Con error                                                    |
| `pending`                                           | Pendiente de conectar (Atención)                             |
| `active` con avisos con error                       | Atención: «N avisos con error»                               |
| `active` con un aviso sin procesar de más de 1 hora | Atención: «Hay avisos sin procesar desde hace más de 1 hora» |
| `active` sin nada de lo anterior                    | Funcionando: «Último aviso recibido: …» o «Aún sin avisos»   |

Una cuenta de **pago manual** activa se muestra «Pago manual: Activo» (cobros que confirmas tú; no recibe avisos) y una **pasarela de prueba** activa, «Pasarela de prueba» como apagada (no cobra). Las reglas de avisos solo aplican a proveedores reales.

Se muestran como máximo las 10 primeras cuentas por fecha de alta.

### API pública

| Situación                                                                                                                     | Se muestra                                       |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Ninguna llave activa                                                                                                          | Sin llaves (Apagada)                             |
| Alguna entrega muerta en 7 días, o pendiente/fallida de un destino activo, de los últimos 7 días, con más de 15 min de atraso | Atención: «N entregas detenidas o fallidas»      |
| Lo demás                                                                                                                      | Funcionando: última llave usada y última entrega |

## De dónde sale cada dato

| Dato                               | Origen                                                                                                                                     |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Estado, modo y nombre de la cuenta | `payment_accounts` (`status`, `mode`, `display_name`, `provider`)                                                                          |
| Último aviso recibido              | El `received_at` más reciente de `payment_events` de esa cuenta                                                                            |
| Avisos sin procesar / con error    | `payment_events` con `processed_at` vacío; con error si además hay `processing_error`                                                      |
| Llaves activas, revocadas, sin uso | `store_api_keys` (`revoked_at`, `last_used_at`)                                                                                            |
| Destinos activos e inactivos       | `webhook_endpoints.active`                                                                                                                 |
| Entregas de los últimos 7 días     | `webhook_deliveries` por `status`, creadas en los últimos 7 días                                                                           |
| Entregas vencidas                  | `webhook_deliveries` pendientes o fallidas de destinos activos, creadas en los últimos 7 días, con `next_attempt_at` de hace más de 15 min |
| Última entrega                     | El `delivered_at` más reciente                                                                                                             |

Las fechas se muestran en la zona horaria de la tienda.

## Lo que no muestra

La función de la base nunca devuelve, y la página nunca muestra:

- secretos ni referencias a ellos (`secret_ref`, `webhook_secret_ref`, `secret_ciphertext`, `key_hash`);
- el prefijo de las llaves ni las URLs de los destinos;
- la configuración pública de la cuenta (`public_config`);
- cargas de avisos o entregas (`payload`) ni mensajes de error (`processing_error`, `last_error`), que pueden traer datos del proveedor o del cliente.

La lista exacta de claves que devuelve está fijada en la prueba `supabase/tests/database/178_integrations_status.test.sql`. Si la lectura falla, la página lo dice y registra `integrations.status_failed` solo con el nombre y el código del error.

Detalle técnico: `supabase/migrations/20261221000200_integrations_status.sql`, `src/lib/integrations/status.ts`.
