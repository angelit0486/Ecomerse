# MM-001 · Estado del proyecto

- **Fecha:** 2026-12-08.
- **Auditado:** `claude/ecommerce-regulated-platform-41vu1e` en `9fd3e34` («Consola: «Mis clientes» agregado por tabla», 2026-11-27). Es el commit de los 3 despliegues de producción más recientes (`dpl_4HcH7o9rsWnXKhtR1jd5Cu8xooz2` y anteriores, según `list_deployments` de Vercel).
- **Comparado con:** `audit/spacestreet` en `f8d8334` (4 commits encima de producción) y `audit/skydropx-envios` en `4117968` (3 commits).
- **Reglas respetadas:**
  - no se cambió código, migraciones ni configuración;
  - no se escribió en Supabase ni en Vercel;
  - las variables de Vercel se leyeron solo por nombre;
  - las pruebas usaron PostgreSQL local y el stack local con secretos de CI ficticios.

**Documentos de esta misión:**

- `FEATURE_MATRIX.md`
- `SECURITY_REGISTER.md`
- `UX_VISUAL_AUDIT.md`
- `ENGINEERING_BACKLOG.md`

## 1. Dictamen

PRUVA tiene **una base técnica sólida y muy probada**:

- 101,756 líneas de TypeScript;
- 183 migraciones;
- más de 5,600 pruebas automatizadas que pasaron hoy;
- aislamiento entre tiendas garantizado por metatests.

**Para las tiendas propias** (Space Street, Alien Demon) ya vende, con dos problemas operativos que cuestan ventas hoy:

1. **La tienda se cae por lentitud de la base.** Vercel registra 237 errores «Task timed out after 30 seconds», con 48 usuarios afectados, todos en rutas `/_store/*`. Último: 2026-12-08 18:16 UTC.
2. **Los compradores no pueden crear su cuenta.** Falta `SEND_EMAIL_HOOK_SECRET`.

**Como SaaS para terceros todavía no se puede vender**, por cuatro bloqueos:

1. Nadie puede pagar un plan: producción no tiene ninguna variable `STRIPE_*`.
2. El dinero de un comerciante ajeno caería en la cuenta de Mercado Pago de la plataforma (SEC-P1-05).
3. Producción y las vistas previas comparten base y secretos (SEC-P1-02 y SEC-P1-03).
4. El repositorio es público y la rama de producción no tiene protección (SEC-P1-01 y SEC-P1-04).

## 2. Comandos ejecutados y resultado real

Todos en el worktree de `9fd3e34`, con Node 24.22.3, pnpm 10.28.0 y PostgreSQL 16 local.

| Comando                                                     | Resultado                                                 | Evidencia                                                |
| ----------------------------------------------------------- | --------------------------------------------------------- | -------------------------------------------------------- |
| `pnpm install --frozen-lockfile`                            | PASS                                                      | `Done in 8.1s`                                           |
| `pnpm lint`                                                 | **PASS** (EXIT 0)                                         | `eslint . --max-warnings=0` sin salida                   |
| `pnpm typecheck`                                            | **PASS** (EXIT 0)                                         | `tsc --noEmit` sin errores                               |
| `pnpm test`                                                 | **PASS**: 209 archivos y **1,796 de 1,796** pruebas       | `Test Files 209 passed (209) / Tests 1796 passed (1796)` |
| `pnpm db:test` (pgTAP)                                      | **PASS**: 160 archivos y **3,330** aserciones             | `Files=160, Tests=3330 … Result: PASS`                   |
| `pnpm db:test` (integración)                                | **PASS**: 43 archivos y **468 de 468**                    | `Test Files 43 passed (43) / Tests 468 passed (468)`     |
| `pnpm audit --prod`                                         | PASS                                                      | `No known vulnerabilities found`                         |
| `pnpm stack install` + `stack up`                           | PASS                                                      | Binarios con sha256 fijado; Storage compilado            |
| `pnpm build` (con variables de CI)                          | PASS                                                      | `ƒ (Dynamic) server-rendered on demand`                  |
| `pnpm test:stack`                                           | **PASS**: 4 archivos y **29 de 29**                       | `Tests 29 passed (29)`                                   |
| `pnpm test:e2e` (Playwright, 1 worker)                      | **PASS**: **198 de 198**, 0 reintentos, 17.5 min          | `198 passed (17.5m)` · `test:e2e EXIT=0`                 |
| Capturas, axe y web-vitals (guion propio, solo stack local) | 50 capturas; axe: 0 _critical_, 1 _serious_, 2 _moderate_ | `capturas/resultados.json` (ver `UX_VISUAL_AUDIT.md`)    |

**Diferencias con CI** que pueden cambiar resultados de E2E:

- el Chromium preinstalado es la versión 158.0.8127.36, mientras CI usa la 141 que trae Playwright 1.56.1;
- el sandbox comparte CPU con el resto de la sesión;
- el guion local que replica CI espera la app con `curl` a `http://localhost:3000/api/health`, igual que `ci.yml`; es la única llamada `curl` y no sale de la máquina.

## 3. Configuración de producción (solo nombres de variables, 2026-12-08)

**Presentes en `production`:**

- `APP_ENV`, `APP_URL` (`https://pruva-panel-demo.vercel.app`), `APP_HOSTNAME`;
- `NEXT_PUBLIC_SUPABASE_URL` (proyecto `epgiglysldwoiulnwamf`, «pruva-staging»), `NEXT_PUBLIC_SUPABASE_ANON_KEY`;
- `GATEWAY_DATABASE_URL`, `WORKER_DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`;
- `CRON_SECRET`, `JOBS_HMAC_SECRET`, `PREVIEW_HMAC_SECRET`, `ORDER_LINK_SECRET`;
- `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`;
- `EMAIL_PROVIDER`, `EMAIL_FROM`, `RESEND_API_KEY`;
- `VERCEL_DOMAINS_TOKEN`, `VERCEL_PROJECT_ID`, `VERCEL_TEAM_ID`;
- `LOG_LEVEL`, `PREVIEW_STORE_LINKS`.

**Ausentes**, con lo que hacen inoperante cada una:

| Variable que falta                                                              | Qué deja inoperante                               | Código                                                   |
| ------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------- |
| `SEND_EMAIL_HOOK_SECRET`                                                        | Códigos de acceso del comprador                   | `src/app/api/auth/email-hook/route.ts:21` (responde 404) |
| `STRIPE_SECRET_KEY`, `STRIPE_BILLING_WEBHOOK_SECRET`                            | Cobro de planes SaaS                              | `src/server/billing/stripe-billing.ts:27`                |
| `PAYMENT_CREDENTIALS_KEY`, `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET` | Mercado Pago por tienda (OAuth, ADR-041)          | `src/server/payments/registry.ts:33-53`                  |
| `RESEND_WEBHOOK_SECRET`                                                         | Rebotes y quejas de correo                        | `src/app/api/webhooks/email/resend/route.ts:23`          |
| `MIGRATION_DATABASE_URL`                                                        | Migración automática al desplegar (hoy es manual) | `scripts/deploy/migrate.mjs`                             |

**Plataforma:**

- **Vercel:** plan Hobby; el cron corre una vez al día (`vercel.json`: `0 12 * * *`).
- **Supabase:** plan Free, sin PITR, compartido con Preview (`docs/audit/RIESGOS.md` R-01).

## 4. Salud de producción (Vercel, últimos 7 días, `get_runtime_errors`)

| Grupo                                                                  | Conteo                        | Usuarios | Rutas                                                                                                                     | Último           |
| ---------------------------------------------------------------------- | ----------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| `Task timed out after 30 seconds`                                      | 237                           | 48       | Todas las de `/_store/*`: inicio, categoría, producto, carrito, checkout, cuenta                                          | 2026-12-08 18:16 |
| `canceling statement due to statement timeout` (57014)                 | 6 + 21 grupos de revalidación | ~40      | Lecturas de la tienda: `get_category`, `get_store_public`, `list_facets`, `card_variants`, `rating_summaries`, `get_home` | 2026-12-08 06:56 |
| **`malformed array literal` (22P02)** en `storefront.rating_summaries` | 2                             | 2        | `/_store/[storeId]/productos/[slug]`                                                                                      | 2026-12-08 06:19 |
| `AppError unauthenticated` en la vista previa de apariencia            | 1                             | 1        | `/admin/[storeHandle]/apariencia/vista-previa`                                                                            | 2026-12-08 20:04 |

**Lectura:**

- **Lentitud:** los cortes por `statement_timeout` ocurren en consultas que en local tardan milisegundos (el catálogo de Space Street tiene ~1,200 productos). Es consistente con la base compartida del plan Free. La consulta exacta no queda en los registros: **UNVERIFIED**.
- **`malformed array literal`** es un **defecto de código, no de capacidad**:
  - `src/server/storefront/catalog.ts:507` pasa `${ids.split(",")}::uuid[]` a postgres.js con `prepare: false` (`src/server/db/role-clients.ts:30`);
  - el registro muestra que el parámetro llegó como texto `'id1,id2,…'`;
  - ocurre de forma intermitente; la hipótesis, **sin verificar**, es que pasa en conexiones nuevas antes de que postgres.js conozca el tipo del arreglo;
  - `card_variants` (línea 535) usa el mismo patrón.

## 5. Calidad: por qué falla CI en cada rama

CI (`.github/workflows/ci.yml`) tiene 4 jobs y corre solo en `push`. Los logs se leyeron con `gh api …/actions/jobs/<id>/logs`.

### `audit/spacestreet` en `f8d8334`: falla «Stack local» (E2E)

- **Prueba:** `tests/e2e/cart-recovery.spec.ts:49`, «la tienda activa el recordatorio de carritos».
- **Error:** `strict mode violation: getByRole('button', { name: 'Guardar recordatorio' }) resolved to 2 elements` (job `145424897561`).
- **Causa raíz, determinista:**
  - `f8d8334` agregó `RemindersForm` con el botón «Guardar recordatorio**s**» (`src/app/admin/[storeHandle]/ajustes/notificaciones/reminders-form.tsx`);
  - Playwright compara el nombre accesible por subcadena, así que ahora hay dos botones que coinciden;
  - no es intermitente: es una regresión de esa rama.
- **Corrección propuesta:** `{ name: "Guardar recordatorio", exact: true }` en la prueba, o un texto de botón que no contenga al otro.
- Los otros 3 jobs pasan: verify, pgTAP + integración y gitleaks.

### `audit/skydropx-envios` en `4117968`: falla «Escaneo de secretos»

- gitleaks reporta `leaks found: 2`, regla `generic-api-key`, en `src/server/shipping/labels.test.ts:46` y `:125` (job `144656932215`).
- Son **datos de prueba**: un `clientSecret` inventado que empieza con «secret».
- `audit/spacestreet` contiene el mismo archivo y pasa, porque gitleaks solo escanea los commits nuevos de cada push.
- **Corrección:** cambiar el dato de prueba o registrar las huellas en `.gitleaksignore`.

### PR #7 de Dependabot (`@supabase/supabase-js` 2.117.2 → 2.119.2, `0e0c35c`): dos fallos, ninguno de supabase-js

1. **Job «Migraciones · pgTAP · Integración» (`141949069108`):**
   - `tests/integration/import-5k.test.ts:243` falla con `expected 6002 to be less than 5000`, un presupuesto de tiempo de la vista previa de 5,000 actualizaciones;
   - mide velocidad del runner, no comportamiento;
   - hoy pasó en local en `9fd3e34`.
2. **Job «Stack local» (`141949020092`):**
   - `tests/e2e/storefront-look.spec.ts:343` falla con un CLS de **0.264** (límite 0.1) en el tema «nocturno»;
   - **no es nuevo**: en `9fd3e34` el mismo spec falló el 2026-11-27 en la línea 215, con CLS 0.257 (límite 0.05; job `140375786593`), y pasó en otras corridas;
   - el salto existe: el pie de página baja de y=0 a y=824 cuando llega el contenido (UX-03);
   - es un **defecto real e intermitente de la tienda**, no un problema de la dependencia.

**Conclusión:** el PR #7 se puede unir. Antes hay que estabilizar `import-5k` (medir con margen o fuera de CI) y corregir el CLS nocturno.

### Ramas de los PRs #26 y #27

Su job «Stack local» falló por `category-media.spec.ts:58`. Su contenido ya está en producción (ver `SECURITY_REGISTER.md`).

## 6. Estrategia de ramas: estado real

| Rama                                         | Commit    | Estado                                                                                                                       |
| -------------------------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `claude/ecommerce-regulated-platform-41vu1e` | `9fd3e34` | **Rama por defecto del repositorio y de producción en Vercel.** Sin protección.                                              |
| `producto/orden-10`                          | `9fd3e34` | Igual a producción; base de los PRs #31 y #32.                                                                               |
| `main`                                       | `ea0176f` | **398 commits detrás y 0 delante** (`git rev-list --count`). Abandonada: un fast-forward no perdería nada.                   |
| `audit/skydropx-envios`                      | `4117968` | +3 commits (Skydropx etapas 1-3, migraciones `20261203000100` a `20261203000300`). Vercel no la despliega (`ignoreCommand`). |
| `audit/spacestreet`                          | `f8d8334` | +4 commits: los 3 anteriores más los recordatorios (migración `20261204000100`).                                             |
| Otras                                        | —         | 50 ramas remotas. Muchas `feat/*` y `fix/*` ya se integraron vía ramas `integracion/*` sin cerrar su PR.                     |

**Cómo se integra hoy:** las ramas de trabajo se unen a una rama de integración (p. ej. `integracion/m8`, ver `deec8e6`), que luego avanza la rama de producción, **sin PR ni checks obligatorios**.

**Consecuencias:**

- 22 PRs abiertos; 4 ya contenidos en producción (#26, #27, #29 y #30);
- `main` desfasada;
- Dependabot apunta a la rama de producción.

**Recomendación** (misión MM-002 en el backlog):

1. Hacer de `main` la rama de producción: fast-forward a `9fd3e34` y cambiar la rama por defecto en GitHub y la de producción en Vercel.
2. Protegerla con PR obligatorio y los 4 checks requeridos.
3. Cerrar los PRs ya incluidos.
4. Rebasar o cerrar los borradores viejos.

## 7. Contratos de API (`src/app/api/*`)

Todas las rutas usan `runtime = "nodejs"` y `dynamic = "force-dynamic"`. Las que reciben cuerpo lo leen con tope real de bytes (`readBodyLimited`).

| Ruta                                 | Método         | Autenticación                                                                                    | Entrada                             | Salida y errores                                                                                                        |
| ------------------------------------ | -------------- | ------------------------------------------------------------------------------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `/api/health`                        | GET            | Pública                                                                                          | —                                   | 200 con estado básico                                                                                                   |
| `/api/health/ready`                  | GET            | Pública                                                                                          | —                                   | Readiness; consulta la base con caché (PR #27, ya en producción)                                                        |
| `/api/jobs/run`                      | GET / POST     | GET con `Bearer CRON_SECRET`, o POST firmado con HMAC en `x-jobs-signature` (`JOBS_HMAC_SECRET`) | POST de hasta `MAX_BODY_BYTES`      | 200 resumen · 401 `unauthenticated` (`AppError`) · 413 `payload_too_large` · `maxDuration` 60 s                         |
| `/api/auth/email-hook`               | POST           | Firma Standard Webhooks con `SEND_EMAIL_HOOK_SECRET`                                             | JSON de Supabase Auth, hasta 64 KiB | **404 si falta el secreto (hoy en producción)** · 413 · 401 si la firma no vale                                         |
| `/api/csp-report`                    | POST / OPTIONS | Pública, con CORS                                                                                | Reporte CSP                         | 204 · 400 si viene mal formado · 413                                                                                    |
| `/api/email/unsubscribe/cart`        | POST           | HMAC del enlace (`ORDER_LINK_SECRET`; `s`, `store` y `hash` en la consulta)                      | —                                   | 200 `{ok:true}` · 400 `{ok:false}` con firma inválida · 500                                                             |
| `/api/payments/mercadopago/callback` | GET            | Estado OAuth firmado (`verifyPending`)                                                           | `code` y `state`                    | Redirección al panel · `AppError("provider_error")`                                                                     |
| `/api/webhooks/payments/mercadopago` | POST           | `x-signature` con HMAC y ventana de ±5 min (`MERCADOPAGO_WEBHOOK_SECRET`)                        | Hasta 256 KiB                       | 200 `{received:true}` · 404 si no está configurado · 413 · 4xx con firma inválida · 500 para que el proveedor reintente |
| `/api/webhooks/payments/stripe`      | POST           | `stripe-signature` (Connect)                                                                     | Hasta `MAX_BODY_BYTES`              | Igual que la anterior · 404 sin configuración                                                                           |
| `/api/webhooks/billing/stripe`       | POST           | `stripe-signature` (`STRIPE_BILLING_WEBHOOK_SECRET`)                                             | Hasta `MAX_BODY_BYTES`              | **404 hoy (sin `STRIPE_*`)** · 413 · 500                                                                                |
| `/api/webhooks/email/resend`         | POST           | Firma Svix (`RESEND_WEBHOOK_SECRET`)                                                             | Hasta `MAX_BODY_BYTES`              | **404 hoy (sin secreto)** · 401 auditado (`system.record_webhook_rejection`) · 500                                      |

**Server actions:** 44 archivos `"use server"` con 165 funciones exportadas.

- **Panel (`admin/*`):** llaman `callRpc(supabase, …)` con el JWT del usuario. La autorización la decide la RPC en la base (`src/server/db/rpc.ts`), y el metatest 15 de `00_schema_security` exige que toda RPC `SECURITY DEFINER` de `public` llegue a una guarda.
- **Consola (`platform/*`):** usa además `requirePlatformRole()`.
- **Tienda (`_store/*`):** validan forma (`z.uuid()`, `isGuestTokenShape`) y delegan en funciones `storefront.*` con el token del enlace o del carrito.
- **Errores:** salen como `AppError` mapeado (`src/server/errors.ts`), con el formato `{ ok:false, error:{ code, message, request_id } }`. `reportActionError` registra sin PII.
- **Inventario completo:** archivo, número de funciones y guardas, en la tabla A1 del anexo.

## 8. Comparación con `audit/spacestreet` (`f8d8334`)

`git log 9fd3e34..origin/audit/spacestreet` muestra 4 commits: 66 archivos, +6,320 y −62 líneas.

| Commit    | Contenido                                                                    | Migración                                 |
| --------- | ---------------------------------------------------------------------------- | ----------------------------------------- |
| `a54bcbd` | Conectar Skydropx por tienda (ADR-074, etapa 1)                              | `20261203000100_skydropx_carrier.sql`     |
| `7e4430e` | Cotización en vivo en el checkout con tarifas de respaldo (etapa 2)          | `20261203000200_skydropx_live_quotes.sql` |
| `4117968` | Guía automática al confirmarse el pago (etapa 3)                             | `20261203000300_skydropx_labels.sql`      |
| `f8d8334` | Recordatorios al comprador y tienda resistente a base lenta (`optionalRead`) | `20261204000100_customer_reminders.sql`   |

- **Fuera de producción:** ninguna de esas 4 migraciones está en producción, y la rama no despliega por `ignoreCommand`.
- **Pruebas en la sesión anterior:** se verificó en esa rama con `pnpm verify` (1,844 pruebas) y `pnpm db:test` (3,445 pgTAP y 471 de integración).
- **CI:** falla solo por la prueba E2E descrita en §5.
- **Lo que aporta contra el problema principal:** `optionalRead`, el modo degradado de la tienda, ataca los _timeouts_ de §4. Por eso integrar esta rama es parte de MM-003 y MM-005 (`ENGINEERING_BACKLOG.md`).

## 9. Lo no verificado (UNVERIFIED) y por qué

| Qué                                                         | Por qué no se verificó                                                                                                                                                                                                    |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apariencia y velocidad reales de los dominios de producción | Desde este entorno el proxy rechaza el túnel (`ERR_TUNNEL_CONNECTION_FAILED`)                                                                                                                                             |
| Causa exacta de los `statement_timeout`                     | Los registros de Vercel no traen el plan de la consulta. `pg_stat_statements` de producción no se consultó: es la base de producción y la misión prohíbe actuar contra ella fuera de lectura de configuración.            |
| Por qué `22P02` es intermitente                             | Hipótesis de postgres.js sin reproducción local                                                                                                                                                                           |
| Pagos reales con Mercado Pago y Stripe                      | Solo con simuladores (E2E); no hay credenciales de prueba autorizadas en esta sesión                                                                                                                                      |
| Correo real (Resend)                                        | E2E usa Mailpit                                                                                                                                                                                                           |
| RLS de la base de producción                                | Se verificó en la base local reconstruida desde las 183 migraciones. Que producción tenga exactamente esas migraciones se tomó de la lista de migraciones aplicadas (sesión anterior), no de una comparación de esquemas. |
| Contraste de los temas de comerciante y lector de pantalla  | Fuera del alcance de axe automático                                                                                                                                                                                       |
| CI en GitHub de la rama `audit/mm-001`                      | La rama solo contiene documentos; su resultado se verá en Actions                                                                                                                                                         |

## Anexo A1. Server actions por archivo

Solo rutas; las funciones están en cada archivo. «Guardas» = llamadas detectadas en el archivo.

| Archivo (`src/app/…`)                                                 | Funciones | Guardas detectadas                                                         |
| --------------------------------------------------------------------- | --------- | -------------------------------------------------------------------------- |
| `%5Fstore/[storeId]/carrito/actions.ts`                               | 6         | `verifyFakePaymentSignature` + funciones `storefront.*`                    |
| `%5Fstore/[storeId]/carrito/reminder-actions.ts`                      | 2         | `verifyOptout` (HMAC)                                                      |
| `%5Fstore/[storeId]/cuenta/actions.ts`                                | 6         | `verifyOtp`, `verifyCode`, `callRpc`                                       |
| `%5Fstore/[storeId]/pedido/[orderId]/{link,return,review}-actions.ts` | 1 / 1 / 2 | Token de invitado + `storefront.*`                                         |
| `(acceso)/actions.ts`                                                 | 9         | `verifyLoginCode`, `verifyOtp`, `verifyTotp`, `getSession`                 |
| `admin/[storeHandle]/**/actions.ts` (31 archivos)                     | 117       | `callRpc` (guarda en la base); algunos `getStoreContext` y `hasPermission` |
| `admin/tiendas/nueva/actions.ts`                                      | 1         | `callRpc`                                                                  |
| `platform/actions.ts` · `platform/cumplimiento/actions.ts`            | 11 · 3    | `requirePlatformRole` + `callRpc`                                          |
