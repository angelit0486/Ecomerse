# MM-001 · Registro de seguridad

Base: `9fd3e34`, el commit en producción. Fecha: 2026-12-08.

**Severidad:**

- **P0:** explotable hoy, con pérdida de datos o de dinero.
- **P1:** expone datos o dinero ante un error o un tercero; corregir antes del primer cliente SaaS.
- **P2:** defensa en profundidad o disponibilidad.
- **P3:** higiene.

**Cómo se revisó la configuración de producción** (solo lectura):

- nombres de variables de Vercel del proyecto `ecomerse`, consultados el 2026-12-08 **sin descifrar valores**;
- metadatos del repositorio y de las ramas con `gh api`;
- código del commit auditado.

No se ejecutó SQL contra Supabase remoto.

## Resultado

**No encontré ningún P0.**

El aislamiento entre tiendas está bien construido y probado: lo exigen metatests genéricos y lo cubren 3,330 aserciones pgTAP que pasaron hoy. Los riesgos serios están en la **operación**:

- un repositorio público;
- producción y vistas previas comparten la base y los secretos;
- la rama de producción no tiene protección;
- todos los cobros entran a una sola cuenta de Mercado Pago.

## P1

| ID        | Hallazgo | Evidencia | Recomendación |
| --------- | -------- | --------- | ------------- |
| SEC-P1-01 | **El repositorio es público** y su rama por defecto es la de producción. Cualquiera ve el modelo de seguridad, las migraciones y los runbooks. Es el riesgo R-08, abierto desde 2026-10-29. | `gh api repos/angelit0486/ecomerse` → `private=false visibility=public default=claude/ecommerce-regulated-platform-41vu1e`; `docs/audit/RIESGOS.md` R-08 | Hacerlo privado y unificar la titularidad (R-18). |
| SEC-P1-02 | **Las vistas previas usan la base de producción.** `GATEWAY_DATABASE_URL`, `WORKER_DATABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` y `SUPABASE_SERVICE_ROLE_KEY` apuntan al único proyecto Supabase (`pruva-staging`, plan Free, sin PITR). Las tres primeras están en los destinos `production` y `preview`. `vercel.json` solo omite `audit/*` y `producto/*`, así que se despliega toda rama `feat/*`, `fix/*` o `dependabot/*`, y su código corre con los clientes de mínimo privilegio contra los datos reales de Space Street. | Variables de Vercel (destinos); `vercel.json:4` (`ignoreCommand`); `docs/audit/RIESGOS.md` R-01 y R-02 | Crear un proyecto Supabase de producción (Pro, con PITR) y dejar `pruva-staging` solo para Preview, o desactivar las vistas previas. |
| SEC-P1-03 | **Producción y Preview comparten secretos de firma:** `CRON_SECRET`, `JOBS_HMAC_SECRET`, `ORDER_LINK_SECRET` y `PREVIEW_HMAC_SECRET`. Una vista previa de una rama sin revisar tiene la llave con la que se firman los enlaces de pedido y de baja de correo, y la que autoriza la cola de producción. | Variables de Vercel (destinos `production` + `preview`); `src/app/api/jobs/run/route.ts:34-37`; `src/app/api/email/unsubscribe/cart/route.ts:24` | Separar los secretos por entorno y rotar los de producción. |
| SEC-P1-04 | **La rama de producción no tiene protección.** No hay revisión ni checks obligatorios, y CI solo corre en `push` (`.github/workflows/ci.yml:3-5`), así que un push directo despliega aunque CI falle. | `gh api …/branches/claude%2Fecommerce-regulated-platform-41vu1e/protection` → 404 «Branch not protected» | Proteger la rama: PR obligatorio, los 4 checks requeridos y sin force-push. |
| SEC-P1-05 | **Todos los cobros de Mercado Pago entran a la cuenta de la plataforma.** Producción no tiene `PAYMENT_CREDENTIALS_KEY`, `MERCADOPAGO_CLIENT_ID` ni `MERCADOPAGO_CLIENT_SECRET`, así que `mercadoPagoCredentialDeps()` devuelve `null` y no hay `tokenFor`: toda tienda cobra con `MERCADOPAGO_ACCESS_TOKEN`. Sirve para las tiendas propias, pero **impide vender el SaaS**: el dinero de un comerciante ajeno caería en la cuenta del propietario de PRUVA. | `src/server/payments/registry.ts:51-76`; variables de Vercel | Configurar la aplicación OAuth (ADR-041) y la llave de cifrado antes de la primera tienda de un tercero. Mientras tanto, bloquear Mercado Pago en tiendas de otras organizaciones. |

## P2

| ID        | Hallazgo | Evidencia | Recomendación |
| --------- | -------- | --------- | ------------- |
| SEC-P2-01 | El gancho de correo de Auth está apagado: no existe `SEND_EMAIL_HOOK_SECRET`, así que `/api/auth/email-hook` responde 404 y los compradores no reciben el código para crear su cuenta. Es disponibilidad de autenticación. | `src/app/api/auth/email-hook/route.ts:21`; variables de Vercel | El propietario agrega el secreto y vuelve a desplegar. |
| SEC-P2-02 | Riesgo latente: `pnpm build` ejecuta `scripts/deploy/migrate.mjs` **en toda rama desplegada**. Hoy no migra porque `MIGRATION_DATABASE_URL` no existe. Si alguien la define para «todos los entornos», un PR sin revisar migraría la base de producción. | `package.json:12`; PR #39 (borrador, con la guarda `VERCEL_ENV=production`) | Revisar y unir el PR #39. |
| SEC-P2-03 | Sin límite de volumen en el borde: no hay firewall ni límite de Vercel (plan Hobby). Los límites propios existen en la base (`app.rate_limit_take`, `supabase/migrations/20261013000500_checkout_admin.sql:22`; 2FA en pgTAP `151_staff_mfa_attempts`; contraseña en `78_staff_password_attempts`; importaciones en `116_import_rate_limit`), pero cada intento ya consume una consulta en una base Free que se satura (ver `PROJECT_STATE.md`). | `docs/audit/RIESGOS.md` R-09 | Regla de límite en Vercel Firewall y Supabase Pro. |
| SEC-P2-04 | Un rol de solo lectura (`viewer`, `inventory_manager`) ve el correo y el teléfono completos del cliente. | `docs/audit/RIESGOS.md` R-04; ADR-054 propuesto | Aprobar ADR-054 (permiso `customers.pii`). |
| SEC-P2-05 | El enlace de pedido de invitado sí vence (`136_guest_link_expiry`, E2E `guest-link-expiry.spec.ts`), pero su firma depende de `ORDER_LINK_SECRET`, que comparte Preview (SEC-P1-03). | Ver SEC-P1-03 | Se resuelve con SEC-P1-03. |

## P3

| ID        | Hallazgo | Evidencia | Recomendación |
| --------- | -------- | --------- | ------------- |
| SEC-P3-01 | gitleaks falla en `audit/skydropx-envios` con 2 hallazgos `generic-api-key` en `src/server/shipping/labels.test.ts:46` y `:125`. Son **datos de prueba**: un valor inventado que empieza con «secret», no una llave real. `audit/spacestreet` pasa porque gitleaks solo escanea los commits del push. | Log del job `144656932215` («leaks found: 2») | Cambiar el valor de prueba por uno de baja entropía o agregar las huellas a `.gitleaksignore`. |
| SEC-P3-02 | Supabase Auth sin protección contra contraseñas filtradas. Impacto bajo: el personal usa TOTP obligatorio (AAL2, `src/server/auth/guards.ts:11`) y los clientes entran con código. | Avisos de Supabase (lectura del 2026-12-04); R-12 | Activarla: es un interruptor. |
| SEC-P3-03 | La extensión `pg_net` está en el esquema `public`. | Avisos de Supabase; R-20 | Moverla a `extensions` cuando haya ventana. |
| SEC-P3-04 | 77 módulos de `src/server` no importan `server-only`. No es una fuga: los que tocan secretos sí lo hacen (`env.ts`, `db/role-clients.ts`, `privileged/*`, `supabase/server.ts`), y los dos componentes cliente que importan de `@/server` usan `import type`. Pero la marca no es uniforme. | Búsqueda en `src/server/**/*.ts`; `checkout-form.tsx:17` y `order-return.tsx:10` (solo tipos) | Regla de ESLint que exija `server-only` en `src/server`. |
| SEC-P3-05 | Hay 22 PRs abiertos y 4 están **ya contenidos en producción**: #26, #27, #29 y #30. Confunden el estado real. | `git merge-base --is-ancestor <head> 9fd3e34` | Cerrarlos con un comentario. |

## Controles verificados

| Control | Evidencia | Estado |
| ------- | --------- | ------ |
| RLS y FORCE en todas las tablas; políticas sin `USING (true)` | `00_schema_security.test.sql`, aserción 1; búsqueda en migraciones | OK (pgTAP PASS hoy) |
| `anon` sin grants; `service_role` sin tablas; roles de mínimo privilegio confinados | `00_schema_security`, aserciones 2-10 | OK |
| Toda RPC `SECURITY DEFINER` de `public` llega a una guarda; `search_path = ''` | Aserciones 5 y 15-17 | OK |
| `service_role` solo en `src/server/privileged/*` | Búsqueda de `SERVICE_ROLE`: solo `privileged/*`, la validación de `config/env.ts` y el aviso de salud | OK |
| `GATEWAY_DATABASE_URL` y `WORKER_DATABASE_URL` solo en servidor | Únicos usos en `src/server/db/role-clients.ts:40,48` (`server-only`) y `src/config/env.ts` | OK |
| Webhook de Mercado Pago firmado | `x-signature` con ventana de ±5 min (`src/server/payments/mercadopago-webhook.ts:10`); tope de bytes (`route.ts:29`); re-consulta al proveedor | OK |
| Webhooks de Stripe y Resend firmados | `stripe-signature` y Svix; rechazo auditado (`webhooks/email/resend/route.ts:37`) | OK |
| Cron y cola | Bearer `CRON_SECRET` o POST con HMAC (`api/jobs/run/route.ts:19-43`); pgTAP `02_jobs`; integración `runner-pg-cron-signature` | OK |
| 2FA del personal | TOTP obligatorio con AAL2 y límite propio de intentos (pgTAP `151_staff_mfa_attempts`; E2E `password-login.spec.ts`) | OK |
| Encabezados | CSP con nonce y `strict-dynamic`, HSTS, X-Frame-Options, COOP, Permissions-Policy (`src/server/security/headers.ts`) | OK |
| Dependencias | `pnpm audit --prod` → «No known vulnerabilities found» (2026-12-08) | OK |
| HTML del comerciante | Un solo `dangerouslySetInnerHTML`, dentro de `src/ui/safe-html.tsx:20` (sanitizado) | OK |

## Estado de los PRs #26 y #27

Ambos siguen **abiertos y en borrador**, con base `fix/authz-audit` y su último cambio el 2026-11-17. En su CI, el job «Stack local» falló por `category-media.spec.ts`, ajeno a su cambio.

**Su contenido ya está en producción:**

- `e789b03` (2FA con límite propio) entró con `deec8e6`, «Merge … fix/totp-rate-limit into integracion/m8»;
- `6e436cb` (freno en sugerencias y readiness con caché) entró con `be79824`;
- los dos commits son ancestros de `9fd3e34`.

**Recomendación:** cerrarlos como «ya incluidos». No necesitan merge.
