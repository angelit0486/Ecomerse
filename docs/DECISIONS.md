# Registro de decisiones

Fuente principal: [`architecture/GATE0-ARCHITECTURE-REVIEW.md`](architecture/GATE0-ARCHITECTURE-REVIEW.md) (contrato técnico).
Este registro agrega lo que ocurrió **después** del Gate 0: la aprobación del propietario y las decisiones de implementación. Cualquier desviación del contrato se declara aquí.

---

## 1. Aprobación de la arquitectura — 2026-10-05

**Estado:** `APPROVED WITH CHANGES` (aprobado por el propietario, que acepta los defaults de Gate 0).

| Pregunta                 | Respuesta del propietario                                                                        | Efecto en el contrato                                                      |
| ------------------------ | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Q-B1 Merchant of record  | Cada tienda cobra con su propia cuenta de pagos ("Stripe Connect o equivalente por tienda").     | Confirma ADR-009. Ver nota N-1.                                            |
| Q-B2 Identidad           | Compradores sin contraseña (magic link o código por email) + 2FA obligatoria para todo el staff. | Confirma ADR-017 y §7. Ver nota N-2.                                       |
| Q-B3 Productos regulados | No entra en el MVP.                                                                              | Se mantiene RQ-28 como GAP fuera del MVP; el tenant regulado no se activa. |
| Q-B4 Dominios            | Dos dominios separados (plataforma y tiendas).                                                   | Confirma ADR-011. Ver nota N-3.                                            |
| Q-B5 Hosting             | Vercel + Supabase Pro con PITR.                                                                  | Confirma §36. Ver nota N-4.                                                |

**Notas de interpretación** (no cambian decisiones; precisan lo pendiente):

- **N-1 · Proveedor de pagos.** "Stripe Connect" con cuentas _Standard_ y cargos directos mantiene a la tienda como merchant of record (compatible con ADR-009). Además evita guardar claves secretas de cada tienda: basta con el `stripe_account_id` obtenido por OAuth. Mercado Pago tiene un equivalente (autorización OAuth de marketplace). **Pendiente antes de la Fase 7:** confirmar el primer proveedor. Q-N2 tenía por defecto Mercado Pago; la mención de Stripe sugiere Stripe. El contrato `PaymentProvider` (§18.2) soporta ambos sin cambios.
- **N-2 · Magic link vs código.** El contrato usa **código OTP** como mecanismo principal porque funciona en cualquier dominio sin registrar URLs de retorno en Supabase Auth (§22). El magic link queda como opción solo en subdominios de la plataforma (P2).
- **N-3 · Nombres de dominio.** Falta definir los dos nombres. **Se necesitan antes del despliegue de la Fase 5** (storefront) y del remitente de email de la Fase 7. No bloquean la Fase 2.
- **N-4 · Plan de Vercel.** Vercel Cron cada minuto requiere el plan **Pro** (Hobby solo permite crons diarios). Se asume Pro; confirmar al crear el proyecto.

---

## 2. Decisiones de implementación — Fase 1 (Foundation)

| ID      | Decisión                                                                                                                                                                                                                                                                                                                     | Motivo                                                                                                                                                                                                      | Relación con el contrato                                                                                                                                                                                          |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-F1-01 | TypeScript **6.0.3** (no 7.x) y ESLint **9.39** (no 10.x).                                                                                                                                                                                                                                                                   | `typescript-eslint` 8.71 admite TS < 6.1; `eslint-plugin-react` (incluido en `eslint-config-next`) no admite ESLint 10. Se revisará cuando el ecosistema lo soporte.                                        | Sin desviación.                                                                                                                                                                                                   |
| D-F1-02 | **Resultado del spike S-5.** Next.js 16 usa `src/proxy.ts` (antes `middleware`), runtime Node por defecto. Los nonces de CSP **exigen renderizado dinámico**, así que el layout raíz es dinámico (`connection()`). La caché por tags se hace con `cacheComponents` + `use cache` + `cacheTag` + `revalidateTag`/`updateTag`. | Documentación incluida en `next@16.3.8`.                                                                                                                                                                    | **Impacto en la Fase 5:** el storefront cacheado no puede usar nonces. Se evaluará CSP por hashes (SRI experimental de Next) frente a renderizado dinámico + caché de datos. Decisión a tomar en la Fase 5 (ADR). |
| D-F1-03 | La cola vive en `system.jobs` (esquema no expuesto) en lugar de `public.jobs`.                                                                                                                                                                                                                                               | Más estricto: ni siquiera es alcanzable por la Data API.                                                                                                                                                    | Endurece §9.2.                                                                                                                                                                                                    |
| D-F1-04 | Se revoca a `service_role` todo privilegio sobre tablas (incluidos los privilegios por defecto de `public`).                                                                                                                                                                                                                 | Convierte la lista blanca de 2 usos (§11.5) en una garantía de la base de datos: el service role no puede leer tablas aunque alguien lo intente. Auth Admin y Storage Admin no operan sobre tablas propias. | Endurece §11.5. Metatest #7.                                                                                                                                                                                      |
| D-F1-05 | El runner de jobs se dispara con **Vercel Cron** (Bearer `CRON_SECRET`). El disparo firmado **pg_cron + pg_net** (HMAC) está implementado y probado a nivel HTTP, pero su programación SQL se difiere hasta que exista el proyecto Supabase.                                                                                 | En este entorno no hay pg_net ni Vault para verificarlo; no se versiona un script no verificado.                                                                                                            | **Desviación declarada** de §28.4, que ponía pg_cron como primario y Vercel Cron como respaldo. Se invierte el orden mientras tanto. Runbook en `runbooks/database-roles.md` §5.                                  |
| D-F1-06 | Estados de job: `queued`, `running`, `succeeded`, `dead`. Sin estado `failed`.                                                                                                                                                                                                                                               | Un fallo reintentable vuelve a `queued` con `run_after` en el futuro (backoff de 1 a 64 min); el estado `failed` era redundante.                                                                            | Simplifica §9.2.                                                                                                                                                                                                  |
| D-F1-07 | No se crean extensiones en la Fase 1.                                                                                                                                                                                                                                                                                        | Ninguna se usa todavía. Cada fase crea las que usa (`citext`, `pg_trgm`, `unaccent`, `btree_gin`…). `app.uuid_v7()` usa solo funciones nativas.                                                             | Ajuste al roadmap §38 (F1).                                                                                                                                                                                       |
| D-F1-08 | Primitivas de UI de la Fase 1: `Button`, `Field`, `Input`, `Skeleton`, `EmptyState`. `Dialog`, `Drawer`, `Toast`, `Select`, `Checkbox` y `Table` se crean en la Fase 2, con su primer consumidor real.                                                                                                                       | No construir componentes sin uso; la elección de Radix se toma con el primer modal real.                                                                                                                    | Ajuste al roadmap §38 (F1).                                                                                                                                                                                       |
| D-F1-09 | Tipografía del sistema (sin fuentes web) en el panel.                                                                                                                                                                                                                                                                        | La tipografía de la plataforma depende de su identidad (nombre pendiente, N-3). Evita también descargas de fuentes en el build.                                                                             | Ajuste a §32.2.                                                                                                                                                                                                   |
| D-F1-10 | `audit.log_change()` se difiere a la Fase 2, junto con la tabla de auditoría.                                                                                                                                                                                                                                                | No crear código sin uso.                                                                                                                                                                                    | Ajuste al roadmap §38 (F1).                                                                                                                                                                                       |
| D-F1-11 | Las pruebas de base de datos corren sobre **PostgreSQL 16** (local y CI) con un _shim_ que reproduce roles y privilegios por defecto de Supabase. Supabase usa **PostgreSQL 17**.                                                                                                                                            | Las imágenes Docker de Supabase y el repositorio PGDG están bloqueados en el entorno de desarrollo. El SQL se limita a funciones disponibles desde PG15 (requisito del contrato).                           | **Pendiente:** ejecutar las mismas pruebas con `supabase test db` contra el proyecto real (junto con S-1).                                                                                                        |
| D-F1-12 | El cliente `gatewayDb` (`storefront_gateway`) se crea en la fase de su primer consumidor (`storefront.resolve_host`, Fase 2).                                                                                                                                                                                                | No crear código sin uso.                                                                                                                                                                                    | Ajuste al roadmap §38 (F1).                                                                                                                                                                                       |
| D-F1-13 | **Nota para la Fase 2:** las columnas con `default app.uuid_v7()` requieren que el rol que inserta tenga `USAGE` en el esquema `app` y `EXECUTE` sobre `app.uuid_v7()`. Al habilitar inserciones de `authenticated` (vía RLS) hay que conceder exactamente esos dos privilegios y ninguno más.                               | Los valores por defecto se evalúan con los privilegios del rol que inserta.                                                                                                                                 | Precisión técnica.                                                                                                                                                                                                |
| D-F1-14 | Los 19 documentos del Anexo A se consolidan en el contrato único (`GATE0-ARCHITECTURE-REVIEW.md`) más un índice por tema en `docs/README.md`.                                                                                                                                                                                | Evita duplicar 34,000 palabras en 19 copias que divergirían. Se separará un documento cuando su sección evolucione de forma independiente.                                                                  | Ajuste a la Fase 0.                                                                                                                                                                                               |

---

## 3. Estado de los spikes

| Spike                                                    | Estado        | Detalle                                                                                                                                                                                                                                                       |
| -------------------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S-1 Supavisor + roles personalizados                     | **PENDIENTE** | Requiere un proyecto Supabase real (no existe todavía y las imágenes locales de Supabase están bloqueadas en este entorno). Bloquea el uso en producción de `system_worker`, no el desarrollo. Plan B documentado en ADR-016.                                 |
| S-2 Supabase Auth (aal, TOTP, recovery, Send Email Hook) | En curso      | Verificado contra Supabase Auth (GoTrue v2.197.0, el mismo servidor de código abierto) en el stack local de S-6: claim `aal`, OTP por correo, TOTP → `aal2`, y `auth.jwt()` real con nuestras políticas. Falta: proyecto alojado, recovery y Send Email Hook. |
| S-3 Transformaciones de imagen                           | Programado    | Fase 3.                                                                                                                                                                                                                                                       |
| S-4 Proveedor de pagos                                   | Programado    | Fase 7 (incluye confirmar el proveedor, N-1).                                                                                                                                                                                                                 |
| S-5 Versión de Next.js                                   | **RESUELTO**  | D-F1-02.                                                                                                                                                                                                                                                      |
| S-6 Stack local sin Docker (A-03)                        | **RESUELTO**  | D-F2-13. GoTrue + PostgREST + Mailpit reales; `pnpm test:stack` cubre OTP, TOTP/AAL2, RLS por la Data API y JWT falsificados. El plan B de A-03 no hace falta.                                                                                                |

---

## 4. Decisiones de implementación — Fase 2 (Identity, Tenancy & Access) · Parte A + B

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Motivo                                                                                                                                                                                                           | Relación con el contrato                                                             |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| D-F2-01 | Los roles de la petición de la Fase 2 ("owner, admin, staff, support") se mapean al RBAC aprobado: owner = `org_owner`; admin = `org_admin` / `store_admin`; staff = `catalog_manager`, `inventory_manager`, `order_manager`, `marketing_manager`, `support_agent`, `viewer`; support = `platform_support`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | La lista de la petición es un resumen; el RBAC de GATE0 §8 (ADR-005) es más granular y está aprobado.                                                                                                            | Sin cambios al contrato.                                                             |
| D-F2-02 | `organizations` **no** tiene `owner_user_id`: el dueño es el único `organization_members` con rol `org_owner` (índice único parcial).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Una sola fuente de verdad; elimina la dependencia circular que el contrato resolvía con un trigger diferido.                                                                                                     | Simplifica §9.2.                                                                     |
| D-F2-03 | El token de invitación **nunca se guarda en claro**. La invitación nace sin token; el worker lo emite al enviar el email (`system.issue_invitation_token`), la base guarda solo el SHA-256 y reemitir invalida el anterior.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Un volcado de la base no permite secuestrar invitaciones (incluida la de dueño). Tampoco viaja en el payload de jobs.                                                                                            | Endurece §7.2.                                                                       |
| D-F2-04 | Emails, handles y slugs son `text` normalizado en minúsculas con `CHECK`, sin `citext`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Los operadores de regex de `citext` no distinguen mayúsculas (un `CHECK` de formato aceptaría `Mi-Tienda`). Además evita una extensión.                                                                          | Ajuste a §9.1.                                                                       |
| D-F2-05 | `store_themes` se adelanta de la Fase 5 a la 2: tokens de marca (`colors`, `typography`, `shape`) validados en la base y flujo borrador → publicar. El **logo** llega en la Fase 3, junto con el pipeline seguro de medios.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | La petición pide branding "listo para usarse"; el logo exige las protecciones de subida (T-13), que son de la Fase 3.                                                                                            | Reordena el roadmap §38 (sin usar contratos futuros).                                |
| D-F2-06 | `customers` se adelanta de la Fase 6 a la 2 para fijar la separación comprador ↔ staff. El staff lee clientes directamente solo con `customers.pii.read`; el listado enmascarado para roles sin ese permiso llega por RPC en la Fase 8.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Más estricto por defecto: ningún rol ve PII sin permiso explícito.                                                                                                                                               | Reordena §38; endurece §12.3.                                                        |
| D-F2-07 | El staff inicia sesión **sin contraseña** (código por email) + TOTP obligatorio. No se ofrecen flujos con contraseña; la política de contraseñas de Auth se endurece igualmente como defensa.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Menos superficie (sin contraseñas que filtrar) y un solo mecanismo para todos.                                                                                                                                   | Ajusta §7.2 (el contrato permitía contraseña o magic link).                          |
| D-F2-08 | Se concede `EXECUTE` a `authenticated` sobre las dos funciones de validación puras usadas en `CHECK` de tablas que puede actualizar (`app.is_reserved_handle`, `app.theme_settings_valid`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | PostgreSQL verifica `EXECUTE` de las funciones en `CHECK` cuando un rol de aplicación modifica la fila. Lo detectó el control positivo de la suite de aislamiento: sin esto, un dueño no podía editar su tienda. | Precisión técnica (análoga a D-F1-13).                                               |
| D-F2-09 | La ruta de rol de tienda en `has_store_permission` exige además membresía **activa** en la organización.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Suspender a alguien en la organización le retira el acceso a todas sus tiendas, aunque su rol de tienda siga activo.                                                                                             | Endurece §12.2.                                                                      |
| D-F2-10 | Entitlement ausente = **0** (cerrado por defecto).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Un plan mal configurado bloquea en vez de abrir. El contrato decía "NULL = ilimitado"; los planes "a medida" usan valores altos explícitos.                                                                      | Ajusta §19.3.                                                                        |
| D-F2-11 | Auditoría particionada: 24 meses de particiones creadas por adelantado + partición `default` como red de seguridad. `system.maintain_audit_partitions()` queda lista para un job periódico.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Nunca se pierde un registro aunque falte una partición.                                                                                                                                                          | Implementa §29.1. Programar el job es un pendiente.                                  |
| D-F2-12 | Helpers de pruebas en el esquema `tests` (el archivo `000_test_helpers` confirma su transacción). Solo existen en bases de prueba.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Permite pruebas legibles y genéricas, ejecutables también con `supabase test db`.                                                                                                                                | Herramienta de pruebas.                                                              |
| D-F2-13 | Stack local sin Docker (`scripts/dev/stack.sh`): binarios fijados por versión y sha256 de GitHub Releases (Supabase Auth v2.197.0, PostgREST v13.0.8, Mailpit v1.31.4) + puerta de enlace Node que imita `/auth/v1` y `/rest/v1` en `:54321`. El esquema `auth` lo crea GoTrue con sus migraciones; el shim de pruebas se divide en roles (`supabase-shim.sql`, usado por ambos) y emulación de Auth (`supabase-shim-auth.sql`, solo pgTAP).                                                                                                                                                                                                                                                                                                                                                                                                    | Las imágenes Docker de Supabase están bloqueadas. Con servidores reales se prueba la semántica exacta de Supabase (claims, AAL, PostgREST) en lugar de un simulacro.                                             | Implementa A-03 (spike S-6). Solo Linux x86_64; en otros sistemas, `supabase start`. |
| D-F2-14 | RPC de equipo (F2-T02): además de las del plan se añade `access_change_org_role` (org_admin ↔ org_member, solo el dueño). Suspender, reactivar y quitar aceptan `p_store_id` opcional: sin él actúan en la organización (y quitar borra también sus membresías de tienda).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Separar rol de organización y rol de tienda evita una firma ambigua; la suspensión en la organización ya retira el acceso a todas sus tiendas (`has_store_permission`).                                          | Implementa §7.2 y §8.3.                                                              |
| D-F2-15 | Reglas adicionales a §8.3: nadie se gestiona a sí mismo (rol, suspensión, baja); los org_owner/org_admin solo se gestionan a nivel de organización; un recurso de otro tenant responde igual que uno inexistente (`forbidden` por organización o tienda, `not_found` por id de invitación).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Evita bloqueos accidentales y autoescaladas, y no revela la existencia de recursos ajenos.                                                                                                                       | Endurece §8.3.                                                                       |
| D-F2-16 | La transferencia de propiedad no comprueba que el destinatario tenga TOTP enrolado (no hay acceso fiable a los factores desde la base); sin AAL2 no obtiene ningún permiso, así que el riesgo es solo operativo. El aviso por email de la transferencia queda para F2-T08 (no hay manejador del job todavía).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | No encolar jobs sin manejador: acabarían en `dead`.                                                                                                                                                              | Pendiente menor registrado en PROGRESS.                                              |
| D-F2-17 | Soporte (F2-T03): sin concesiones superpuestas por titular y tienda (`conflict`; extender = revocar y conceder otra); el propio titular puede terminar antes; el dueño revoca con `access_revoke_support_access`; cada página abierta se audita con `support_log_page_view` (ruta sin query string ni fragmento, solo caracteres de ruta). El aviso al dueño se encola (`access.support_access_notice`) en la misma transacción; su manejador llega en F2-T08.                                                                                                                                                                                                                                                                                                                                                                                  | Mantiene el tope de 60 minutos por concesión con rastro completo, y el aviso no puede perderse aunque el email falle (outbox).                                                                                   | Implementa §7.7.                                                                     |
| D-F2-18 | Regla de revisión: en funciones de autorización, toda comparación que pueda ser NULL va envuelta en `coalesce(…, false)` o usa `is distinct from`. Se adoptó tras un fallo real detectado por la pgTAP de F2-T03 (`current_org_role(...) = 'org_owner'` era NULL para un ajeno y `IF NOT NULL` no lanzaba).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `NULL` en un `IF` equivale a "no autorizar la negación", es decir, autorizar.                                                                                                                                    | Endurece §44.                                                                        |
| D-F2-19 | Flags (F2-T04): orden de resolución kill switch ▷ tienda ▷ organización ▷ plan ▷ entitlement ligado ▷ default; los overrides caducados se ignoran; sin scope de usuario (§46). Las tablas no tienen grants: el panel lee `access_store_flags` (exige `store.read`) y el storefront `storefront.get_store_flags`. Ocho flags iniciales, todos apagados.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Una sola función de resolución evita divergencias; apagado por defecto = cerrado por defecto.                                                                                                                    | Implementa blueprint §27.2 y §9.2.                                                   |
| D-F2-20 | `platform_set_tenant_status`: motivo obligatorio (≥ 10); cerrar es definitivo y cierra también las tiendas; reactivar una tienda suspendida la deja en `paused` si ya se lanzó o en `draft` si no, nunca en `active`. El aviso al dueño de una suspensión llega con las notificaciones (F2-T08).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Reactivar no debe publicar una tienda sin que el dueño lo decida.                                                                                                                                                | Implementa §7.2 y §29 (`tenant.*`).                                                  |
| D-F2-21 | Dependencias nuevas (regla 16): `@supabase/ssr` 0.12.7 (≈ 330 kB) y `@supabase/supabase-js` 2.117.2 (≈ 650 kB). Propósito: sesión de Supabase Auth en cookies del servidor y llamadas a PostgREST con el JWT del usuario. Alternativas descartadas: cliente HTTP propio (reimplementar refresh rotativo, MFA y cookies es riesgoso) y conexión directa a Postgres con `SET ROLE` (plan B de A-03, ya innecesario).                                                                                                                                                                                                                                                                                                                                                                                                                              | Son los clientes oficiales del proveedor aprobado (Q-B5).                                                                                                                                                        | GATE0 §7.2.                                                                          |
| D-F2-22 | Capa de servidor (F2-T05): `access_store_context(handle)` devuelve tienda, rol, modo de acceso, concesión de soporte y permisos efectivos en una sola llamada; el servidor la memoiza solo dentro del request (`React.cache`). La sesión se verifica con `auth.getClaims()` (nunca `getSession()`). `toAppError` traduce `42501`/`P0001` según el contrato de las RPC; cualquier otro error es `internal` sin filtrar su mensaje. El espejo TS de permisos se compara con la tabla en una prueba de integración.                                                                                                                                                                                                                                                                                                                                | Un único punto de entrada para el contexto evita comprobaciones de permisos dispersas y es imposible que un permiso viaje en el JWT.                                                                             | Implementa §7.2, §7.3 y §31.2.                                                       |
| D-F2-23 | Proxy (F2-T06): solo el header Host decide el tipo de host (`APP_HOSTNAME` = panel; el resto = tienda); `x-forwarded-host` y las cabeceras internas (`x-store-id`, `x-store-preview`, `x-nonce`, `x-request-id`) del cliente se descartan; `/_store` se bloquea en todos los hosts. Caché por instancia: 60 s si la tienda existe, 10 s si no. Si la resolución falla: 503, nunca otra tienda. La ruta interna vive en `src/app/%5Fstore` (un `_store` sería carpeta privada). El canje de `/_preview` ocurre en el proxy: la cookie `__preview` es host-only, HttpOnly y dura lo mismo que el token (≤ 15 min). Con vista previa: `noindex` y `no-store`. La reescritura usa `request.nextUrl.clone()`; un origen distinto haría que Next la tratara como proxy externo.                                                                       | Cumple las garantías de §21.1: el store_id solo sale de `store_domains` y nada del cliente elige la tienda.                                                                                                      | Implementa §21.1 y CF-09.                                                            |
| D-F2-24 | Acceso del staff (F2-T07): `signInWithOtp` con `shouldCreateUser: false` (sin autorregistro; el staff entra por invitación). La respuesta es idéntica exista o no la cuenta. El email viaja en una cookie HttpOnly de 10 min, nunca en la URL. El enrolamiento TOTP se inicia con un Server Action, no al renderizar (un prefetch no crea factores) y descarta los factores sin verificar. Los eventos `auth.*` se registran sin email ni códigos. El cierre de sesión es solo por POST. El reset de MFA por el dueño (SR-1) pasa a F2-T10, junto a las acciones de Equipo que lo disparan.                                                                                                                                                                                                                                                     | Cumple Q-B2 sin enumeración de cuentas y sin efectos secundarios al renderizar.                                                                                                                                  | Implementa §7.2 y §29.2.                                                             |
| D-F2-25 | Dependencia de desarrollo `@playwright/test` 1.56.1 (decisión A-08). Es la versión que corresponde al Chromium 1194 preinstalado en `/opt/pw-browsers`, así que no descarga navegadores; en CI se instala con `playwright install`. Alternativa descartada: Cypress (más pesado, sin soporte multi-host sencillo).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | E2E reales del panel contra el stack local.                                                                                                                                                                      | GATE0 §34.                                                                           |
| D-F2-26 | Notificaciones (F2-T08): `EmailChannel` con adaptadores Resend (API HTTP con `fetch`, sin SDK), Mailpit (API de envío; local y CI) y fake (pruebas); sin dependencias nuevas. El esquema de entorno exige Resend con su clave y `APP_URL` https en preview y producción. `notification_deliveries` (solo append, sin grants, sin `store_id`: las notificaciones de la F2 son de plataforma) guarda el hash del destinatario, nunca el email, y evita reenvíos por `dedupe_key`. La invitación no usa clave de idempotencia del proveedor (cada intento lleva un token nuevo); el aviso de soporte sí. 4xx = suprimido sin reintento; 429/5xx = reintento. Plantillas en código con escape de todo dato variable.                                                                                                                                | Cumple §27.3 sin acoplar la F2 a la infraestructura de notificaciones de la F7.                                                                                                                                  | Implementa §27.1–§27.3 (parcial, F2).                                                |
| D-F2-27 | Primitivas (F2-T09, A-04): dependencia `radix-ui` 1.6.7 (meta-paquete con tree-shaking, ≈ 105 kB empaquetado; solo se importan Dialog, Checkbox, Select, Tabs y Toast) y, para desarrollo, `axe-core` 4.13.0, que valida cada primitiva sin violaciones serias en jsdom. Alternativas descartadas: paquetes `@radix-ui/react-*` sueltos (más entradas en el lockfile para lo mismo), Headless UI (sin Toast ni Select con formularios nativos) y primitivas propias (reimplementar foco atrapado y teclado es riesgoso). Table es HTML semántico con caption obligatorio.                                                                                                                                                                                                                                                                       | Accesibilidad AA sin reinventar patrones complejos.                                                                                                                                                              | GATE0 §32.5.                                                                         |
| D-F2-28 | Aceptación de invitaciones (F2-T10): el único alta de cuenta del staff ocurre en `/invitacion/{token}`, con `shouldCreateUser: true` y SOLO para el email de una invitación vigente (comprobada con `system.peek_invitation` por el worker); el usuario no escribe el email. Login → 2FA → vuelve a la invitación (cookie HttpOnly de 1 h) → `access_accept_invitation`. Si la sesión es de otro email, se pide salir.                                                                                                                                                                                                                                                                                                                                                                                                                          | Mantiene "registro solo por invitación" sin pantalla de registro pública.                                                                                                                                        | Implementa §7.2.                                                                     |
| D-F2-29 | Reset de MFA (SR-1): `access_authorize_mfa_reset` autoriza y audita en la base con la sesión del actor; solo después `src/server/privileged/auth-admin.ts` (service_role, único importador permitido: `src/server/team/mfa-reset.ts`, forzado por ESLint) borra los factores con Auth Admin; se registra `auth.mfa_reset`. `SUPABASE_SERVICE_ROLE_KEY` es obligatoria en preview y producción.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Cumple la lista blanca §11.5: el service role nunca decide ni toca tablas.                                                                                                                                       | Implementa §7.2 y §11.5.                                                             |
| D-F2-30 | Panel (F2-T10): `/admin/[storeHandle]` resuelve el contexto en cada request (`getStoreContextForPage`: sin acceso → 404); la navegación se filtra por permisos (solo UX: las RPC y RLS deciden); con concesión de soporte se muestra un aviso y cada página se audita con `support_log_page_view` (el proxy fija `x-pathname`, que el cliente no puede enviar). Ajustes → Equipo usa Server Actions que vuelven a resolver la tienda desde la URL.                                                                                                                                                                                                                                                                                                                                                                                              | La tienda nunca viene del cliente y la autorización vive en la base.                                                                                                                                             | Implementa §7.2, §7.7 y §8.3.                                                        |
| D-F2-31 | Onboarding (F2-T11): el contraste se valida en la base (`app.theme_contrast_issues`: texto y texto secundario ≥ 4.5:1 sobre el fondo; principal y acento ≥ 3:1) al guardar el borrador (`appearance_save_theme_draft`) y al publicar (`appearance_publish_theme` redefinida). El texto de los botones se deriva (blanco o negro, siempre ≥ 4.5:1). El espejo TS (`src/lib/theme/palette.ts`) solo da feedback y se compara con SQL en una prueba de paridad. Se retira el UPDATE directo de `store_themes` para `authenticated` (la RPC es el único camino); el control positivo de `05_tenant_isolation` y una preparación de `06_tenancy_rpc` pasan a usar la RPC: endurecimiento, no relajación. Datos de la tienda con `store_update_profile` (auditado). Paso 3 según A-02; la tienda queda en `draft` con enlace de vista previa firmado. | El cliente nunca es autoridad (§44.8) y una marca ilegible no puede guardarse ni publicarse.                                                                                                                     | Implementa §20.2–§20.3 y A-02.                                                       |
| D-F2-32 | Consola de plataforma (F2-T12): `/platform` existe solo para staff de plataforma activo con AAL2 (`access_platform_role`; sin rol → 404). Lecturas con funciones de plataforma (`platform_list_*`), nunca por RLS de tenant (§7.6): support ve metadatos de organizaciones y solo sus concesiones; owner/admin crean tenants, suspenden/reactivan con motivo y conceden o revocan soporte. La búsqueda escapa `%` y `_`. Los errores inesperados de Server Actions se registran con su causa (`reportActionError`). En local el dominio raíz de tiendas es `tiendas.localhost` (la validación exige al menos un punto).                                                                                                                                                                                                                         | Separación de planos: la plataforma opera tenants sin leer sus datos de comercio.                                                                                                                                | Implementa §7.6 y §8.3.                                                              |
| D-F2-33 | Gate F2: el matcher del proxy no exime ninguna cabecera; la reescritura a `/_store` lleva una firma HMAC (tienda + modo vista previa) que la página verifica, y el estado se comprueba de nuevo allí. El reset de MFA de una organización se rechaza si el usuario es staff de plataforma o miembro de otra organización. La auditoría de páginas de soporte vive en `template.tsx`. Los Server Actions dejan pasar `redirect()`/`notFound()` y devuelven lo escrito con cada error.                                                                                                                                                                                                                                                                                                                                                            | Hallazgos de las revisiones de seguridad y de código del gate (ver informe de la Fase 2).                                                                                                                        | Endurece §7.2, §7.7 y §21.1.                                                         |

---

## 5. Decisiones de implementación — Fase 3 (Catalog & Media)

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Por qué                                                                                                          | Contrato                 |
| ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------ |
| D-F3-01 | Tablas del catálogo (F3-T01) solo con SELECT por RLS (`products.read`; `variant_costs` con `products.cost.read`); toda escritura por RPC. "Un valor por opción" es declarativo (`variant_option_values.option_id` + `UNIQUE (variant_id, option_id)` + FK compuesta al valor de esa opción). La firma de la variante la escribe la RPC y un constraint trigger diferido verifica al final de la transacción que coincide y que no faltan opciones. `max_variants_per_product` vale 100 si el plan no lo define (§14.2); `max_products` sigue la regla de D-F2-10 (ausente = 0).                                                                                                                                                                                                                                                                                                  | Invariantes en el motor, no en la UI; la RPC puede armar producto, opciones y variantes en una sola transacción. | §13, §14.2, §23.         |
| D-F3-02 | RPC del catálogo (F3-T02): `catalog_upsert_product` recibe el producto completo (JSON; contrato en `src/server/catalog/product-input.ts`) y empareja variantes por id o por combinación; las que ya no vienen se retiran con borrado lógico. Fuerza las validaciones diferidas antes de responder para devolver errores de campo (`sku`, `slug`, `variants`…). Escribir costos exige `products.cost.read`. Publicar solo con `catalog_publish_product` (validación §14.3; el precio 0 bloquea, la falta de alt es advertencia); `catalog_set_product_status` solo pasa a `draft`/`archived`. Restaurar deja el producto en borrador. Duplicar copia todo menos SKU, código de barras y medios. Búsqueda del panel con cursor estable `(updated_at, id)`.                                                                                                                         | Una sola ruta transaccional para producto simple y variable; nada se pierde para los pedidos futuros.            | §14.1, §14.3, §23.       |
| D-F3-03 | **Desviación de §25.1-25.3:** el navegador sube el original al bucket **privado** `store-uploads` (no a `store-media`). El worker lo valida, lo re-codifica y publica el resultado en `store-media` (público, no listable) en la misma ruta; luego borra el original. La política `media_upload_insert` (solo INSERT, solo `store-uploads`) exige un `media` pendiente con esa ruta exacta, creado por el mismo usuario hace menos de 15 minutos, con el permiso vigente del tipo de dueño y AAL2. No hay políticas de SELECT/UPDATE/DELETE en `storage.objects`. El bucket `store-private` (importaciones y exportaciones) se crea con su fase. Rechazos con código (`mime_mismatch`, `unsupported_format`, `too_large`, `too_many_pixels`, `decode_failed`, `missing_file`), nunca texto libre. Cuota `storage_mb` por organización y máximo 50 subidas pendientes por tienda. | Ningún byte sin validar es servible por URL pública, ni siquiera durante el procesamiento.                       | §25, §44.13.             |
| D-F3-04 | Dependencia `sharp` 0.35.5 (ya estaba en el lockfile como opcional de Next). Propósito: decodificar y re-codificar imágenes en el worker (elimina EXIF y contenido añadido; reduce a 4096 px; límite de 40 MP de entrada contra bombas de descompresión). Alternativas: `jimp` (JS puro, sin AVIF/WebP completos, mucho más lento), transformaciones de Supabase (no eliminan el original malicioso). Tamaño: binarios precompilados de libvips (~8 MB por plataforma), solo en el servidor.                                                                                                                                                                                                                                                                                                                                                                                     | Re-codificar es la única defensa robusta contra polyglots y metadatos.                                           | A-06, §25.3.             |
| D-F3-05 | Spike S-3: el stack local ejecuta **Supabase Storage real** (v1.79.33, commit fijado, compilado desde el código fuente con Node 24 descargado y verificado por sha256; backend de archivos). Las pruebas de stack suben por URL firmada a ese servidor y prueban la política con mutación. `pnpm db:test` usa un shim mínimo del esquema `storage` (`scripts/db/supabase-shim-storage.sql`). Pendiente de verificar en el proyecto real (S-3): la vigencia de la URL firmada de subida es de 2 h en Supabase alojado (10 min en local); la política solo actúa al firmar, y un objeto subido tarde a una ruta ya procesada queda en el bucket privado y lo borra la purga diaria.                                                                                                                                                                                                | Mismo servidor y mismas políticas que producción, sin Docker.                                                    | §25, §34.                |
| D-F3-06 | Dependencia `sanitize-html` 2.18.0 (+ `@types/sanitize-html` en desarrollo). Propósito: sanitizar con lista blanca el HTML del comerciante (`description_html`, luego `store_pages.body_html`): solo etiquetas de texto, listas, tablas y enlaces `http`/`https`/`mailto` con `rel="nofollow noopener noreferrer ugc"`; sin atributos, estilos, imágenes ni incrustados; `h1` → `h2`. Se sanitiza al guardar (esquema Zod del producto) y siempre al renderizar (`src/ui/safe-html.tsx`, componente de servidor y única excepción a `react/no-danger`), porque las RPC también se llaman por la Data API. Alternativas: DOMPurify (necesita un DOM en el servidor: jsdom, mucho más pesado), `xss` (más pequeño, pero con lista negra de atributos por defecto). Tamaño: ~1 MB con `htmlparser2` y `postcss`, solo en el servidor.                                               | Lista blanca estricta y salida idempotente (probada con 40 payloads conocidos).                                  | T-06, §44.16.            |
| D-F3-07 | UI del catálogo (F3-T05): el editor envía el producto completo como JSON a `catalog_upsert_product` (mismo contrato Zod que el servidor); el dinero se captura como texto y se convierte a centavos con `BigInt` (`src/lib/money/format.ts`), nunca con float. La descripción acepta texto plano (los párrafos se convierten a `<p>`) o HTML básico, y se sanitiza al guardar. Publicar consulta antes `catalog_validate_product` para mostrar cada motivo de bloqueo. Las imágenes suben con PUT directo del navegador a Storage: la CSP del panel agrega a `connect-src` e `img-src` **solo** el origen de `NEXT_PUBLIC_SUPABASE_URL`, y la puerta de enlace local responde CORS como el plugin de Kong de Supabase. Las acciones masivas aplican la misma RPC por producto (sin RPC masiva nueva) e informan cuántos se aplicaron si una falla.                               | Una sola ruta de escritura con las mismas invariantes; la CSP no se abre más que a Storage.                      | §14, §21, §25.3, §44.14. |
| D-F3-08 | Logo de la tienda (F3-T06, cierra D-F2-05): `store_themes.logo_media_id` y `draft_logo_media_id` con FK compuesta a `media` (`on delete set null` por columna). El logo es un medio `store_branding` (máx. 2 MB) que pasó por el worker; `appearance_set_logo_draft` (`appearance.manage`) solo acepta un medio `ready` de esa tienda; publicar el tema publica el logo; borrar el medio lo quita del tema. `storefront.get_store_public` devuelve solo el logo publicado. El selector de medios del panel lee `media` por RLS (`products.read`).                                                                                                                                                                                                                                                                                                                                | El logo sigue el mismo flujo borrador → publicar que los colores y el mismo pipeline seguro que las fotos.       | §20, §25.                |
| D-F3-09 | Gate F3 (`20261010000100`): `catalog_upsert_product` retira las variantes ausentes **antes** de crear las nuevas, conserva los campos que el payload no trae, vuelve a diferir las invariantes al entrar (varias llamadas por transacción) y no deja un producto publicado en estado no publicable; `catalog_upsert_category` conserva slug, descripción, posición y visibilidad si no se envían; el SKU exacto solo encabeza la primera página del cursor; el worker rechaza originales mayores que lo declarado (cuota) y tiene tope de CPU (`sharp.timeout`, un job por reclamo); la purga ignora nombres no canónicos; CHECK de etiquetas (≤ 60) y specs (≤ 16 KB). Riesgo aceptado: las imágenes de un producto eliminado (restaurable) siguen accesibles por su URL no listable.                                                                                           | Hallazgos de las revisiones de seguridad y de código del gate; detalle en `docs/phases/PHASE-03-REPORT.md` §6.   | §14.3, §25, §44.         |

## 6. Fase 4 — Inventory

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Por qué                                                                                                      | Contrato       |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ | -------------- |
| D-F4-01 | `inventory_reservations.order_id` es `uuid not null` **sin FK** hasta la Fase 6: la FK compuesta `(store_id, order_id) → orders` se agrega cuando exista la tabla (mismo patrón que `system.jobs.store_id`, D-F1-03). Las funciones de reserva (`app.inventory_reserve/commit/release/fulfill`) existen y están probadas desde ahora, sin grants: las invocarán las RPC de checkout, pagos y envíos.                                                                                                                                                                                           | No usar contratos de una fase futura y no posponer la parte más delicada (concurrencia) hasta tener pedidos. | §15.1, §44.15. |
| D-F4-02 | `on_hand`/`reserved` solo cambian dentro de `app.apply_inventory_movement`: además de no haber grants, un trigger rechaza cualquier otro UPDATE (incluso de funciones SECURITY DEFINER) salvo con la marca local de la transacción que pone esa función; un nivel nace en 0. Hay un nivel por variante (con o sin seguimiento) en la ubicación por defecto, creado por trigger (backfill incluido). Las variantes sin seguimiento no se reservan ni se descuentan. FK a ubicaciones y niveles en `NO ACTION` (equivale a RESTRICT para borrados directos y permite la cascada desde `stores`). | §44.10 garantizado por el motor, no por convención.                                                          | §15.1, §15.3.  |
| D-F4-03 | Idempotencia de movimientos por `(store_id, idempotency_key)`: repetir la clave devuelve el movimiento ya aplicado; la misma clave con otros datos es `conflict`; dos transacciones simultáneas con la misma clave aplican una sola vez (la segunda revierte su subtransacción). `inventory_adjust` admite `delta` y `set` (fijar la cantidad contada, leída bajo bloqueo); daño y pérdida siempre restan; una repetición no se audita dos veces. `system.inventory_ledger_mismatches()` verifica la invariante del ledger.                                                                    | Reintentos seguros de la UI, del worker y de los webhooks.                                                   | §15.3, §15.4.  |
| D-F4-04 | Gate F4 (`20261011000400`): `inventory_movements.actor_user_id` sin FK (como `audit.audit_logs`); el ledger nunca admite UPDATE y solo admite DELETE con la marca local `app.inventory_purge` (purga controlada CF-06 de tiendas y variantes; ningún rol de aplicación tiene DELETE); con `deny` ningún movimiento que reduzca lo disponible lo deja negativo, ajustes incluidos (§15.2 manda sobre el ejemplo de §15.3); idempotencia de ajustes verificada también en la repetición de «fijar» y en la carrera.                                                                              | Hallazgos de la revisión del gate; detalle en `docs/phases/PHASE-04-REPORT.md` §5.                           | §15, CF-06.    |

## 7. Fase 5 — Storefront, Content & SEO

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Por qué                                                                                                    | Contrato             |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------- |
| D-F5-01 | Toda tienda nace (trigger + backfill) con sus menús `main` y `footer` vacíos y con las cuatro políticas en **borrador**. Las plantillas son una guía con marcadores entre corchetes y la advertencia de revisarlas con asesoría legal: no contienen condiciones inventadas. Lectura con `store.read` (también soporte: es contenido público); escritura solo por RPC (F5-T06). `menu_items.target_id` polimórfico sin FK, como acepta §13: se valida al escribir y se omite al leer si el destino no existe o no está publicado.                                                                                                                                                                                                                                                                                                                                                                                                      | Contenido mínimo para lanzar sin publicar textos legales que nadie revisó.                                 | §13, §21, §24.       |
| D-F5-02 | Lecturas públicas `storefront.*` (F5-T02), solo para `storefront_gateway`: devuelven JSON con lo publicado únicamente (productos `active`, variantes activas, medios `ready`, categorías visibles sin ancestros ocultos, páginas publicadas) y exigen que la tienda esté activa o en borrador (`app.store_publicly_readable`). Disponibilidad como estado `in_stock`/`low_stock`/`backorder`/`out_of_stock` (suma de ubicaciones activas, umbral de stock bajo), nunca cantidades ni costos. Listado con cursor `(clave, id)` donde la clave crece en el sentido del orden (novedades, precio ↑↓, más vendidos, relevancia con SKU/código exacto primero), máximo 48. Menú principal vacío → categorías de primer nivel; pie vacío → políticas publicadas.                                                                                                                                                                            | Una sola vía de lectura pública, sin grants de tabla y sin filtrar inventario a competidores.              | §21.3, §23, §24.     |
| D-F5-03 | Tema base del storefront (F5-T03): rutas en español (§21.2) bajo `/_store/[storeId]`, tienda verificada por la firma del proxy en cada request (`getStorefront`, memoizada por request). Tema por tienda como variables CSS en una etiqueta `<style>` con nonce, generadas por `resolveTheme` desde una lista blanca (hex de 6 dígitos, radios conocidos) aunque la base ya valide: nunca CSS del comerciante. Sin fila de tema → defaults. Imágenes con `<img>` y dimensiones (las 4 primeras sin lazy, para el LCP); el optimizador de imágenes se evaluará con Lighthouse (Gate F5). Sin botón de compra hasta la Fase 6 (aviso «la compra en línea estará disponible muy pronto»).                                                                                                                                                                                                                                                | Mobile-first, sin JS salvo el selector de variantes; todo funciona con formularios GET.                    | §20, §21.2-21.4.     |
| D-F5-04 | **ADR de caché y CSP del storefront (A-05, revisa D-F1-02).** Las páginas del storefront siguen siendo dinámicas con CSP por nonce (sin `unsafe-inline`); lo que se cachea son los **datos**: cada lectura `storefront.*` pasa por `unstable_cache` con el `storeId` en la clave y el tag `store:{id}` (TTL 60 s como red de seguridad para la disponibilidad tras ventas). Las acciones del panel (catálogo, imágenes, categorías, marcas, inventario, configuración, logo) y el worker de medios invalidan `store:{id}` al instante. No se cachea HTML por host, así que una página de A no puede servirse en B; además los datos de B nunca comparten clave con A. Se descartó por ahora el HTML estático/ISR con CSP por hashes (SRI experimental de Next): se reevaluará con Lighthouse en el Gate F5 si el TTFB lo exige. La suspensión de una organización la aplica el proxy (resolución con TTL 60 s), no la caché de datos. | Seguridad de CSP intacta y frescura inmediata tras editar; la mutación (sin invalidar) hace fallar el E2E. | §21.4, A-05.         |
| D-F5-05 | SEO por host (F5-T05): canonical absoluto al dominio primario activo (`get_store_public.primary_hostname`; orden y filtros canonicalizan a la URL limpia, la paginación a sí misma), Open Graph y Twitter, `robots` index/follow solo si la tienda está activa y no es vista previa, `/buscar` noindex. JSON-LD: `OnlineStore` + `WebSite` con `SearchAction` en el inicio, `Product` (Offer o AggregateOffer con precio decimal exacto desde centavos, disponibilidad schema.org, GTIN solo con longitud válida, nunca `AggregateRating`) + `BreadcrumbList`, `CollectionPage` + `BreadcrumbList` en categorías. El JSON-LD se emite como texto del `<script>` con `<` escapado (sin `dangerouslySetInnerHTML`; React además neutraliza `</script`). `sitemap.xml` y `robots.txt` por host como Route Handlers verificados por la firma del proxy; borrador o vista previa → sitemap vacío, `Disallow: /` y `X-Robots-Tag: noindex`. | Ningún sitemap ni canonical cruza tiendas.                                                                 | §22, §24.            |
| D-F5-06 | Editor de páginas y menús (F5-T06): RPC `content_upsert_page`, `content_set_page_published`, `content_delete_page` (`content.manage`) y `menu_set_items` (`appearance.manage`, reemplaza el menú completo: máx. 50 enlaces y 2 niveles; cada destino se verifica en la **misma tienda**; las URL solo `https://` o rutas relativas). El HTML se sanitiza al guardar y al renderizar. Publicar exige contenido; una página publicada no cambia de dirección (sin redirecciones 301 en el MVP); las políticas no se borran, se despublican. Toda acción invalida `store:{id}`. El panel edita el HTML básico como texto (sin editor enriquecido, sin dependencia nueva).                                                                                                                                                                                                                                                                | Mínimo útil para lanzar con contenido propio sin abrir una vía de XSS ni de enlaces a otra tienda.         | §13, §21, §24, T-06. |
| D-F5-07 | Gate F5 (`20261012000500`): una categoría es pública solo si ella y todos sus ancestros (por `parent_id`) están visibles y vivos (`app.category_public`, usado en listado, ficha, categoría, menús y sitemap); sin dominio primario activo, el canonical usa el subdominio de plataforma activo; solo se cachea la primera página sin búsqueda del listado; el proxy responde 404 a un %-escape malformado; `/favicon.ico` es un SVG vacío (marca blanca hasta el favicon por tienda en F9). La vista previa muestra el tema **publicado**: el borrador del tema se previsualizará con el editor de tema (F9).                                                                                                                                                                                                                                                                                                                        | Hallazgos de la revisión adversarial y de Lighthouse; detalle en `docs/phases/PHASE-05-REPORT.md` §5.      | §21-24, §44.         |

## 8. Fase 6 — Customers, Cart, Shipping, Taxes, Discounts & Checkout

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Por qué                                                                                                     | Contrato                                                        |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| D-F6-01 | Tablas de checkout (F6-T01): lectura del staff por permiso y ninguna escritura directa. Los datos de contacto del pedido (`email`, `phone`, `customer_name`, direcciones) y `guest_access_token_hash` **no tienen grant de columna**: el panel los leerá por RPC con `customers.pii.read`; así `orders.read` (soporte, viewer) ve el pedido sin PII. Las direcciones de clientes exigen `customers.pii.read`; las cuentas de pago se leen sin `secret_ref`. `carts` y `cart_items` no tienen grants: solo las funciones `storefront.*`. Proveedores de pago de esta fase: `manual` y `fake` (el CHECK se amplía con Stripe en la F7); `fake` solo se podrá activar con el ajuste de plataforma `payments.allow_fake` (nunca en producción).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Mínimo privilegio y la PII fuera de los permisos no sensibles (matriz §8).                                  | §12.3, §16.1, §18.3.                                            |
| D-F6-02 | Descuentos (GATE0 no fija columnas): `code` normalizado en mayúsculas (`^[A-Z0-9][A-Z0-9_-]{2,31}$`, único por tienda), `type` `percentage` (valor en puntos base 1..10000) · `fixed_amount` (centavos) · `free_shipping` (valor 0), `min_subtotal`, vigencia `starts_at`/`ends_at`, `usage_limit` y `usage_limit_per_customer`, contadores `times_reserved` + `times_used` con CHECK `≤ usage_limit` (CF-07), estado `active`/`disabled`/`archived`. El código no cambia tras reservarse o usarse. Las redenciones solo van `reserved → confirmed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | released`.                                                                                                  | Cupones simples del MVP con el límite garantizado por el motor. | §12.3, CF-07. |
| D-F6-03 | Pedidos: un trigger impone el snapshot inmutable (solo cambian pagos, reembolsos, estados, `needs_attention`, motivo de cancelación, nota interna, tiempos y las referencias a NULL por borrado), la tabla de transiciones de §16.4 (`app.order_transition_allowed`; reabrir un expirado o pagar un expirado/fallido solo con actor `system`, por la marca local `app.order_actor`) y «no se surte sin pago»; otro trigger escribe un `order_events` por cada cambio de eje. Pedidos, partidas, pagos y redenciones no admiten DELETE; el historial es append-only. Se agrega la FK compuesta `inventory_reservations → orders` (cierra D-F4-01): por eso una tienda con pedidos ya no se purga ni con la marca de purga. `stores.reservation_ttl_minutes` (10..120, 30 por defecto).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | §16 garantizado por el motor, no por convención.                                                            | §16, §44.9, D-F4-01.                                            |
| D-F6-04 | Cálculo único (F6-T02): `app.cart_totals` es aritmética pura e inmutable, verificada por casos dorados (`tests/fixtures/golden-cart-cases.json` → `docs/phases/golden-cart-cases.md`, que una prueba mantiene al día); `app.calculate_cart` resuelve precios vigentes, disponibilidad, descuento y tarifa desde la base. Redondeo mitad al par en descuento porcentual e impuestos; impuesto por línea sobre lo cobrado (y sobre el envío si la tienda lo grava); reparto del descuento por residuo mayor con empates por orden de línea; descuento fijo limitado al subtotal; `free_over` sobre el subtotal descontado; cupón `free_shipping` anula el envío. Líneas no vendibles (variante o producto inactivo, o producto no físico) no suman y se marcan; las que piden más de lo disponible con `deny` se marcan `insufficient_stock` pero suman (decide la reserva de `place_order`). Tarifas: zona por país y región (sin distinguir mayúsculas) y rango de peso. Estados de un código: `ok`, `not_found`, `inactive`, `not_started`, `expired`, `min_subtotal`, `exhausted`, `customer_limit` (por email del pedido).                                                                                                                                                                                                                                                                                                                 | Una sola fuente de verdad para carrito, checkout y pedido; reglas que el propietario puede revisar.         | §17.3.                                                          |
| D-F6-05 | Carrito y `place_order` (F6-T03), solo para `storefront_gateway`: el token del carrito (32 bytes base64url, cookie httpOnly) se guarda como SHA-256; un token de un carrito convertido o abandonado da `conflict cart_closed` y el servidor emite otro; máximo 50 líneas y 999 unidades por línea. `place_order` sigue §17.4 en una transacción: idempotencia por `(store_id, checkout_idempotency_key)` repetida **después** del bloqueo del carrito (doble clic simultáneo = un pedido) y solo para el mismo carrito (`orders.cart_id`; otra clave → `conflict`); `price_changed`, `cart_invalid` (`empty`, `unavailable`, `zero_total`), `discount_invalid` (con el estado), `validation_failed` (campo) e `insufficient_stock` revierten todo, contador y cupón incluidos. El contador de pedidos es un upsert atómico (la carrera de los primeros pedidos sin fila la encontró la prueba de concurrencia). **Sin pedidos de total 0 en el MVP** (un cupón del 100 % sin pasarela): se reevaluará con `apply_payment_status` en la F7. El token del invitado no llega a la base: el servidor lo deriva con HMAC de la clave de idempotencia y envía su hash. Carritos en tiendas activas o en vista previa de borrador; pedidos solo en tiendas activas de organizaciones activas.                                                                                                                                                        | El cliente nunca es autoridad y ningún error deja efectos a medias.                                         | §17.2-17.6, §16.5.                                              |
| D-F6-06 | Pagos de la F6 (F6-T04): contrato `PaymentProvider` en `src/server/payments/provider.ts` (subconjunto de §18.2 que usa esta fase) con adaptadores `manual` (sin pasarela: instrucciones de la cuenta y confirmación del staff con `orders.update`, auditada) y `fake` (redirige a una página firmada de la tienda que aprueba o rechaza; solo con `payments.allow_fake` en la base **y** fuera de `APP_ENV=production`). Una sola confirmación interna, `app.confirm_order_payment` (reserva → `committed`, cupón → `confirmed`, `paid_total`, contadores del cliente y ventas del producto, job `order.paid`), que la F7 reutilizará tras el webhook verificado. La unidad confirmada sigue reservada hasta el envío (§15). Fallo del proveedor → pago `failed` y el pedido sigue pendiente con su reserva; `storefront.retry_payment` crea otro intento (máximo 5, §17.7). Expiración: job `orders.expire` como mucho una vez por minuto (`system.enqueue_maintenance`): cancela con `payment_expired`, expira los pagos abiertos, libera la reserva y el cupón; los carritos vencidos pasan a `abandoned`. Un pedido vencido no se confirma (el pago tardío, CF-04, llega con la F7). El flujo público usa envoltorios `storefront.*` acotados a pagos de esa tienda; `system.*` queda para el worker. Nuevo secreto `ORDER_LINK_SECRET` (token del invitado y pago simulado).                                                             | Pagos sin pasarela útiles desde ya y un camino de prueba de punta a punta sin abrir un atajo en producción. | §17.5-17.7, §18.2.                                              |
| D-F6-07 | UI de la F6 (F6-T05). Storefront: cookie `__cart` httpOnly, host-only, `SameSite=Lax` (Secure en preview/producción); Server Actions verificadas con la firma del proxy; carrito, checkout de una página («Calcular envío» guarda contacto y dirección; «Confirmar pedido» envía el total que vio el comprador y la clave generada al renderizar), página del pedido `/pedido/{id}?t=` (noindex, `no-referrer`) con instrucciones del pago manual o «Reintentar el pago», y pasarela simulada `/pago-simulado/{pago}` firmada (incluida la ruta de regreso: sin redirección abierta). Rate limits de §17.7 y A20 con contadores en la base (T-24) sobre el hash de la IP. Panel: Pedidos (listado y detalle sin PII salvo con `customers.pii.read`, confirmación de pago manual, nota interna), Envíos, Impuestos (porcentaje → puntos base sin float) y Descuentos. **Pendiente para la F7:** la configuración de cuentas de pago en el panel (Ajustes → Pagos, F7-T06): hasta entonces una tienda solo cobra si su cuenta se da de alta por soporte.                                                                                                                                                                                                                                                                                                                                                                                        | Checkout completo y operable sin pasarela real; el cliente nunca es autoridad.                              | §17, §21, §44.7-44.8.                                           |
| D-F6-08 | Gate F6 (`20261013000600`): las acciones del carrito usan `refresh()` en lugar de `revalidatePath('/', 'layout')` (que marcaba obsoleta la caché de datos de **todas** las tiendas); un código no válido no revela tipo ni valor (inactivo o no iniciado = inexistente) y un cupón de envío gratis sin envío «no aplica»; límite de códigos por IP y tienda (30/h) además del de carrito; el consentimiento de marketing vive en el pedido y pasa al cliente solo con el pago; el límite diario por email cuenta solo pedidos creados (dentro de `place_order`); los `mark_payment_*` bloquean pedido → pago como el resto; sin `app.order_actor` el guard no concede transiciones de sistema; reintentar un pago devuelve el pedido a `pending`; la nota interna exige `customers.pii.read` y se audita; `fake` no se ofrece sin `payments.allow_fake`; vigencia de descuentos por día en la zona de la tienda (fin inclusivo); listado de pedidos con cursor `(placed_at, id)`. Aceptado y documentado: el hash de IP supone un proxy de confianza que fija `x-forwarded-for` (Vercel); `ORDER_LINK_SECRET` sin versión (rotarlo invalida los enlaces de pedidos: se versionará con la F7); `requestOrigin()` usa el host verificado por la firma del proxy y no se usará para las URLs de retorno de Stripe (F7 usará el dominio canónico); `orders_mark_paid_manual` sin clave de idempotencia (repetir da `conflict`, sin doble efecto). | Hallazgos de la revisión del gate; detalle en `docs/phases/PHASE-06-REPORT.md` §5.                          | §16-17, A20, T-11, T-24.                                        |

## 9. Fase 7 — Payments, Lifecycle & Notifications

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Por qué                                                                                                                                    | Contrato                   |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------- |
| D-F7-01 | **Desviación de §18.4 pasos 1-2 (A-01):** con Stripe Connect todos los eventos de las cuentas conectadas llegan a **un** endpoint de plataforma (`/api/webhooks/payments/stripe`) firmado con **un** secreto (`STRIPE_CONNECT_WEBHOOK_SECRET`); la tienda se resuelve por `event.account` → `payment_accounts.public_config.stripe_account_id` (único en la plataforma). Así ninguna tienda guarda secretos. El resto del orden normativo se mantiene: firma y ±5 min, cuenta inexistente → 404 genérico + `security_event`, registro deduplicado en `payment_events` (payload sanitizado), **re-consulta** al proveedor y `system.apply_payment_status`: referencia, monto y moneda deben coincidir (si no: `needs_attention` + `security_event`, nunca pagado); transición monótona (un pago confirmado no retrocede); pago tardío (CF-04): con existencias se re-reserva y se reabre el pedido (el cupón liberado no se vuelve a contar, el precio pagado se respeta); sin existencias queda cancelado, pagado y en atención para reembolso. Un segundo cobro del mismo pedido queda en atención. Reconciliación cada 10 min de intentos abiertos con más de 15 min. El contrato `WebhookVerification` gana campos **opcionales** (`account`, `checkoutId`, `reference`): extensión aditiva compatible. | Stripe Connect solo firma con el secreto del endpoint de la plataforma; la verificación y la re-consulta conservan las garantías de §18.4. | §18.3-18.5, §34.4, CF-04.  |
| D-F7-02 | Adaptador Stripe (F7-T01) sin SDK: REST con `fetch` (form-encoded, `Stripe-Version` fija `2024-06-20`, `Stripe-Account`, `Idempotency-Key`, 10 s por llamada); errores del proveedor → `provider_error` sin su cuerpo. Checkout Session en la cuenta conectada (cargo directo) con **un concepto por el total calculado por la base**, `client_reference_id = payments.id`. Stripe exige sesiones de 30 min a 24 h: la sesión puede vivir más que la reserva (TTL 30 min) y un pago posterior entra como pago tardío (D-F7-01). Onboarding con Account Links (cuentas Standard). Claves `sk_test_` fuera de producción y `sk_live_` solo en producción; sin claves el método no se ofrece. **Pendiente del propietario (S-4):** verificación contra el sandbox real de Stripe con su cuenta; las pruebas actuales son de contrato (payloads y firmas de ejemplo, API simulada).                                                                                                                                                                                                                                                                                                                                                                                                                            | Mínima superficie de dependencias y comportamiento verificable en CI sin red.                                                              | §18.2, A-01.               |
| D-F7-03 | Envíos y reembolsos (F7-T03): `orders_fulfill` = un envío por llamada (idempotente por clave), parcial, consume la reserva confirmada y solo para pedidos `open` pagados; rastreo solo `https`. `orders_mark_delivered` completa el pedido cuando todo está surtido y entregado; un job diario completa los surtidos hace 30 días. `orders_cancel` (sin unidades enviadas): sin pagar libera reserva y cupón; pagado libera la reserva confirmada y **solicita el reembolso total** (el pedido queda `cancelled` y `paid` hasta confirmarlo). `orders_request_refund`: monto ≤ cobrado − reembolsado − pendiente, idempotente por clave; **las partidas solo pueden ser unidades enviadas** (reponer = movimiento `return`); unidades no enviadas se resuelven cancelando el pedido (MVP). El dinero, las cantidades y los estados solo cambian en `system.apply_refund_result` (job `refund.execute`): `manual` y `fake` se registran como reembolsados por la tienda; Stripe con clave de idempotencia = id del reembolso y reintento mientras siga pendiente. Un reembolso fallido deja el pedido en atención.                                                                                                                                                                                          | Ningún dinero se mueve sin confirmación y no se reserva para siempre lo que no se enviará.                                                 | §16.4, §18.6, §34.4.       |
| D-F7-04 | Notificaciones de pedidos (F7-T04): pago **diferido** (manual) avisa al comprador (con las instrucciones de pago) y a la tienda al crearse el pedido; pago **en línea** solo avisa al pagarse (confirmación + aviso a la tienda), para no notificar checkouts abandonados. También: pago fallido (solo si el pedido sigue pendiente), enviado, cancelado, reembolso confirmado y pago tardío sin existencias (solo tienda). Remitente = nombre de la tienda con el email de la plataforma y `Reply-To` al contacto de la tienda (sin dominio propio de envío en el MVP). Destinatarios de staff configurables (≤ 5, `notifications.manage`); sin configuración, el email de contacto. Clave de dedupe `{job}:{entidad}:{plantilla}:{hash del destinatario}` (también clave de idempotencia del proveedor). El enlace del pedido se reconstruye con el token del invitado (D-F6-05). Los emails a la tienda no incluyen datos de contacto del comprador.                                                                                                                                                                                                                                                                                                                                                    | Avisos útiles sin duplicados ni PII innecesaria, y sin ruido por pedidos que nunca se pagan.                                               | §27.2, §27.3, §16.5.       |
| D-F7-05 | Lanzamiento (F7-T05): `app.validate_store_for_launch` devuelve los bloqueos (vacío = publicable): método de pago `live` activo que no sea `fake`; ≥ 1 producto activo con variante activa; si hay variantes físicas, zona con tarifa activa y política de envíos; aviso de privacidad, términos y devoluciones **publicados con contenido propio** (la plantilla de F5-T01 no cuenta: se bloquea si conserva el aviso de borrador o algún párrafo `[marcador]`); email de contacto. `stores_launch` (`store.update`) revalida con la tienda bloqueada, solo desde `draft`/`paused` y con la organización activa; idempotente; audita `store.launched`/`store.resumed`. Paso 3 del onboarding: `payments_save_manual` (`payments.manage`; una cuenta manual por tienda; instrucciones en texto plano de 10 a 2000 caracteres); Stripe Connect llega con Ajustes → Pagos (F7-T06).                                                                                                                                                                                                                                                                                                                                                                                                                           | Una tienda incompleta nunca llega a compradores y la plataforma no redacta contenido legal por el comerciante.                             | §14.3, RQ-27, A-02.        |
| D-F7-06 | Ajustes → Pagos (F7-T06): onboarding de Stripe Connect con Account Links. El servidor verifica `payments.manage` (`payments_get_stripe`), crea la cuenta Standard con la clave de idempotencia `connect-account:{store_id}` y la registra el worker (`system.stripe_attach_account`): ningún usuario puede asociar un `acct_` arbitrario. El estado `active` solo lo fija `system.stripe_sync_account` con la respuesta de Stripe (`charges_enabled`), desde la ruta de retorno o el webhook `account.updated` (que vuelve a consultar a Stripe, nunca confía en el cuerpo del evento). La tienda solo puede desactivar o reactivar (reactivar = `pending` hasta la próxima sincronización). Las cuentas creadas con claves `sk_test` quedan en modo `test` y no cuentan para el lanzamiento. Ajustes → Notificaciones edita los destinatarios de D-F7-04. Los avisos de retorno usan texto fijo por código.                                                                                                                                                                                                                                                                                                                                                                                               | El dinero va directo a la cuenta de la tienda y ningún dato del navegador decide si una cuenta puede cobrar.                               | A-01, §18.1, §27.2.        |
| D-F7-07 | Send Email Hook de Supabase Auth (F7-T04b): `/api/auth/email-hook` verifica Standard Webhooks (`v1,whsec_…`, ±5 min, varias firmas por rotación), envía el código por el mismo canal y plantillas que el resto (Resend en producción) y deduplica por `webhook-id` + destinatario en `notification_deliveries` (un reintento de Auth no reenvía). Cambio de email seguro: un código a cada dirección. Firma inválida → 401 y evento de seguridad; nunca se registran el código ni el email. Sin `SEND_EMAIL_HOOK_SECRET` el endpoint responde 404 y Auth usa su SMTP. **Desviación:** hoy solo el staff entra con código (plantilla de plataforma); la **marca por tienda** del OTP se aplica cuando exista el login del comprador (F8-T01), que es quien define cómo se identifica la tienda en la solicitud. Hacerlo antes sería usar un contrato de una fase futura (§44.15).                                                                                                                                                                                                                                                                                                                                                                                                                           | Un solo canal de email auditado y deduplicado, sin configurar SMTP en Supabase.                                                            | §27.1, §27.3, §44.15.      |
| D-F7-08 | Gate F7: (1) un pago que el proveedor cobra sobre un pedido **cancelado por la tienda** (o con el intento cancelado) se registra, el pedido sigue cancelado y en atención, y se **reembolsa automáticamente**; el pago tardío sin existencias también se reembolsa solo. Solo se reabre un pedido vencido por falta de pago (`payment_expired`). Cancelar expira la sesión de Stripe. (2) Los reembolsos pendientes cuentan en monto **y unidades**; sin partidas repetidas; `returned ≤ fulfilled`. (3) Stripe: el reembolso pendiente guarda su `re_…` y se consulta (GET); un 4xx es fallido; la reconciliación nunca vuelve a crear un reembolso pasadas 23 h (lo marca en atención). (4) Un cobro duplicado mantiene la atención hasta que el staff la resuelve con nota (`orders_resolve_attention`); el duplicado se reembolsa en el panel del proveedor. (5) `orders_close_unshipped` cierra las unidades que no se enviarán (columna `cancelled_quantity`, expand). (6) Las claves de idempotencia se ligan al pedido.                                                                                                                                                                                                                                                                            | Hallazgos de la revisión adversarial del gate (ver PHASE-07-REPORT §5).                                                                    | §16.4, §18.4–§18.6, CF-04. |

---

## 10. Fase 8 — Customer Accounts & Admin Ops

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Motivo                                                                                                                                                                                                                                                                                    | Relación con GATE0               |
| ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------- |
| D-F8-01 | Cuenta del comprador (F8-T01): código por email en el dominio de la tienda (`signInWithOtp` con alta automática; cookies host-only; sesión aal1) y `storefront_link_customer` justo después de verificarlo: vincula o crea el cliente de ESA tienda solo si `auth.users.email_confirmed_at` existe y el email coincide; nunca toma un cliente ya vinculado a otra cuenta ni uno anonimizado. Los pedidos de invitado con ese email aparecen en la cuenta (T-21). Lecturas y escrituras por RPC `account_*` (los datos de contacto de los pedidos no tienen grant de columna, D-F6-01); la tabla `customers` deja de exponer `note` (nota interna del staff) por grant de columna. El proxy renueva la sesión también en hosts de tienda. Límite: 5 códigos por email y tienda y 10 por IP cada 15 min. La marca del código (D-F7-07) sale de un intento `(store, sha256(email))` que el servidor registra antes de pedirlo y el hook consulta (≤ 15 min); sin intento, plantilla de plataforma.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Cada tienda es una cuenta independiente para el comprador; una sesión de comprador nunca tiene permisos de staff (aal2) y nunca ve datos de otra tienda u otro cliente.                                                                                                                   | §7.4, §7.5, §21.5, T-21.         |
| D-F8-02 | Clientes en el panel (F8-T02): todo por RPC (`customers_list` con cursor, `customers_get`, `customers_update`, `customers_anonymize`). Sin `customers.pii.read`: email `an***@dominio`, teléfono con los últimos 4 dígitos, nombre en iniciales, sin búsqueda (revelaría quién compra), sin direcciones ni nota. Editar exige `customers.update` **y** `customers.pii.read` (no se edita lo que no se ve). El consentimiento de marketing solo lo da el cliente: la tienda solo puede retirarlo. Anonimizar (`customers.delete`, con motivo, auditado sin PII): borra nombre, teléfono, nota, direcciones y consentimiento, sustituye el email por `anonimo-{id}@anonimizado.invalid` y desvincula la cuenta. **Los pedidos conservan su snapshot** (§44.9); su redacción depende de la retención legal (R-18, revisión de la F11).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Acceso mínimo a PII por rol y una vía auditada para el derecho de cancelación del cliente.                                                                                                                                                                                                | §8 (matriz), §9, §29, R-18.      |
| D-F8-03 | Dashboard (F8-T03): `dashboard_kpis(store, desde, hasta)` con `analytics.read`; días en la **zona horaria de la tienda** (rango ≤ 366 días; sin fechas, los últimos 30 hasta hoy local). Ventas = total de pedidos con `paid_at` en el rango; reembolsos = confirmados en el rango; netas = ventas − reembolsos; ticket = ventas / pedidos pagados (redondeado). Más vendidos por unidades (un producto borrado se agrupa por el título del snapshot). Existencias bajas solo con `inventory.read` (umbral por nivel). "Por atender" es el estado actual, no del periodo. La gráfica es SVG con atributos (la CSP con nonce bloquea estilos en línea), una sola serie con el color de acento validado, tooltip nativo por barra y tabla equivalente.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Indicadores correctos en el día local del comerciante y accesibles sin dependencias nuevas.                                                                                                                                                                                               | §38 (F8), §33.                   |
| D-F8-04 | Exportación CSV (F8-T04a, §26.2): `exports_rows(store, entidad)` exige `exports.run` + la lectura de la entidad; los pedidos solo llevan contacto y destino, y los clientes solo salen completos, con `customers.pii.read` (si no, enmascarados). ≤ 5 000 filas síncronas; más filas se rechazan hasta la exportación asíncrona por job (llega con la importación, F8-T04b). Audita `export.requested` (entidad, filas, si llevó PII). El CSV se arma en el servidor (`src/lib/csv.ts`): RFC 4180, BOM UTF-8, CRLF, y las celdas de **texto** que empiezan con `= + - @` tabulador o retorno se prefijan con `'` (los números de la plataforma no). Productos: una fila por variante con las columnas de la plantilla de importación (PROJECT-BRIEF §10.4) y las opciones en el orden del producto. La descarga es un POST que además verifica el `Origin` del panel.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Exportar sin filtrar PII de más ni abrir la puerta a fórmulas maliciosas en la hoja de cálculo del comerciante.                                                                                                                                                                           | §26.2, §29.                      |
| D-F8-05 | Importación CSV de productos (F8-T04b, §26.1): subida POST multipart al panel (mismo `Origin`, ≤ 5 MB, ≤ 5 000 filas, UTF-8 estricto; `,` o `;`). El servidor arma el plan con el **mismo esquema del editor** (`productInputSchema`, descripción sanitizada) y `imports_create` lo guarda en `import_jobs`/`import_job_rows` añadiendo lo que solo sabe la base: modo (`create_only`/`update_existing`/`upsert` por `handle`), SKU de otro producto, marca nueva sin `brands.manage`, categoría inexistente (por ruta `Ropa > Camisas`) y los permisos que exigirá la confirmación (crear/editar, publicar, ajustar existencias), todo como error **por fila**. Validar no escribe en el catálogo. `imports_commit` es **todo o nada** (una transacción, con la sesión del usuario) sobre `catalog_upsert_product`/`catalog_upsert_brand`/`inventory_adjust`/`catalog_publish_product`: mismos permisos, invariantes y límites del plan; la tienda sale del job, nunca del archivo (columnas ajenas se rechazan). Al actualizar, las variantes quedan como en el archivo (se conservan por SKU o combinación; las ausentes se retiran). `inventory_quantity` = existencias **físicas** de la ubicación principal (`set` con clave por fila; sin movimiento si no cambia); la exportación de productos pasa a dar ese mismo valor y la ruta completa de categorías, para ida y vuelta sin cambios. `status=active` publica si pasa §14.3; `draft`/`archived`/vacío no cambia el estado de uno existente. Confirmar dos veces devuelve lo ya hecho. Plantilla = solo encabezados (sin productos inventados). **Pendiente del propietario (D5):** Excel, imágenes (ZIP/URLs) y asistente de borradores con IA; el job asíncrono para lotes > 5 000 se hará cuando haga falta. **Actualizada por D-F8-06 (Gate F8):** la confirmación la aplica el worker, columnas ajenas se ignoran, las variantes ausentes se conservan y el archivo admite hasta 4 MB.    | Cargar catálogos completos sin abrir un atajo alrededor de las validaciones, permisos y límites del editor, y sin efectos a medias.                                                                                                                                                       | §26.1, §14.3, §15, §44.8.        |
| D-F8-06 | Importación, Gate F8 (§26.1 paso 4, CF-10): **confirmar encola `import.commit`** y el worker ejecuta `system.import_commit` en una transacción (todo o nada, ≤ 5 000 filas): revalida que quien confirmó **conserva** los permisos que exige el lote (`import_jobs.needs`, con `system.user_has_store_permission`) y aplica con las mismas RPC del catálogo **actuando como esa persona** (claims de la transacción del worker: las RPC vuelven a comprobar permisos y la registran como autora; sin AAL de sesión, que se exigió al confirmar). Antes, la petición escribía el catálogo: 5 000 filas tardaban minutos y PostgREST corta a 8 s en Supabase. El job ajusta su `statement_timeout` al tiempo que le queda a la ejecución del runner (Vercel, 55 s) y, si no alcanza, vuelve a la cola sin gastar un intento (`system.release_job`); medido: 20–40 s para 5 000 filas, lineal. Semántica de columnas (como Shopify): **ausente = sin cambios**, celda vacía = borrar el dato opcional (título, precio, estado y existencias vacíos = sin cambios); las variantes se reconocen por SKU, por opciones o por ser la única; **las que no vienen se conservan** (importar nunca borra). Columnas ajenas se **ignoran y se avisan** (la tienda nunca viene del archivo). Solo existencias (handle + SKU + `inventory_quantity`) no toca el catálogo y exige solo `inventory.adjust` (§8.3: `inventory_manager` importa "solo inventario"). Existencias como movimientos `adjustment` con `reference_type = 'import'` y clave `import:{job}:{fila}`. `status` draft/archived también se aplica. Límite de productos del plan: una comprobación por lote con el candado de la organización y otra al final (la marca de lote solo vale para su tienda y su transacción). Auditoría `import.failed`; CSV de errores descargable; importaciones atascadas > 30 min sin job vivo → fallidas. Archivo ≤ 4 MB (Vercel corta los cuerpos de más de 4.5 MB). | Importar catálogos grandes dentro de los límites de la plataforma, sin borrar nada por omisión y con los mismos permisos e invariantes del editor.                                                                                                                                        | §26.1, CF-10, §8.3, §44.8.       |
| D-F8-07 | Revisión del gate F8 (PHASE-08-REPORT §5): **vincular la cuenta del comprador exige que la sesión haya entrado con un código por email** (`amr` otp/magiclink ≤ 15 min), no solo `email_confirmed_at` (con confirmación automática, un alta con contraseña "confirmaba" un email ajeno); `enable_confirmations = true` en Auth. La cuenta solo ve al cliente cuyo email sigue siendo el suyo; el dueño actual de un email puede reclamarlo. **La marca de la tienda en el código** queda atada a la petición: el servidor registra el intento con un nonce que viaja en `redirect_to` hasta el Send Email Hook; sin él (login del panel, llamadas directas a Auth), plantilla de plataforma; sin Reply-To en los códigos. Límites globales (por email y por IP en todas las tiendas) para pedir códigos y un límite propio de verificaciones. La auditoría nunca guarda el email completo de un comprador ("Cliente a***@c***.io") y Actividad enmascara los registros anteriores; el enmascarado nunca muestra la parte local ni el dominio completos. **Exportar por área (§8.3):** catálogo con `products.update`, inventario con `inventory.adjust`, pedidos con `orders.update` y clientes solo la administración (`customers.delete`). Un anonimizado no recupera datos por ninguna vía (trigger); el teléfono exige el formato del checkout también en la tabla (la matriz §12.3 conserva la edición directa del comprador y del staff); retirar el consentimiento borra su fecha y origen; anonimizar limpia sus carritos. Búsqueda de clientes fuera de la URL (cookie de la página).                                                                                                                                                                                                                                                                                                                                                             | Hallazgos de la primera revisión adversarial del gate (2 altas y 9 medias entre la de base de datos y la de aplicación).                                                                                                                                                                  | §7.4, §8.3, §12.3, §29, T-21.    |
| D-F8-08 | Más de 5 000 filas (§26.1 pasos 1 y 5, §26.2): **no se construye en la Fase 8.** La importación se sube por el panel (≤ 4 MB y ≤ 5 000 filas, porque Vercel corta los cuerpos de más de 4.5 MB) en lugar de la URL firmada de Storage de hasta 10 MB y 20 000 filas, y la exportación es síncrona hasta 5 000 filas. Más filas se rechazan en los dos sentidos con un mensaje claro. `export_jobs`, la subida directa a `store-private`, la validación por streaming en el worker, los lotes idempotentes de 1 000 filas y los archivos de exportación con enlace firmado (15 min, borrado a los 7 días) quedan como **F8-T06**, que se hace cuando una tienda lo necesite y antes del piloto si una tienda piloto supera 5 000 variantes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | La primera tienda real tendrá cientos de productos, y el camino síncrono ya cubre ese tamaño con todas las garantías (todo o nada, CF-10). Los lotes parciales y los archivos temporales agregan superficie (Storage Admin, purga, enlaces por email) sin un caso real que la justifique. | §26, §38 (PHASE 8).              |
| D-F8-09 | Segunda revisión del gate F8 (PHASE-08-REPORT §5): **la cuenta del comprador solo responde a una sesión que entró con un código por email** (`amr` otp/magiclink/email/signup, sin límite de tiempo), en sus RPC y en la lectura o edición directa de su fila de cliente (la matriz §12.3 se conserva con esa sesión). Una regla nueva sobre datos existentes se valida **cuando el dato se escribe o cambia** (trigger), no con `CHECK NOT VALID`, que se vuelve a evaluar en cualquier `UPDATE` de la fila. La importación consulta el límite de productos solo si crea productos: sin candado al empezar y con el candado de la organización al terminar; la marca de lote es una fila de `system.product_limit_bulk` (transacción + tienda), no un GUC. La vista previa valida el conjunto final de variantes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | GoTrue une a un mismo usuario un alta con contraseña y un código posterior; un CHECK `NOT VALID` bloqueaba pagos de clientes antiguos; el candado retenido frenaba el catálogo de toda la organización.                                                                                   | §7.4, §12.3, §19.3, §26.1, T-21. |

**Pendiente de decisión del propietario (Fase 2, parte D):** el paso 3 del onboarding ("conectar cuenta de pagos") usa tablas, proveedor e integración de las Fases 6 y 7, y el paso 4 ("publicar") requiere un método de pago activo (validación de lanzamiento, §14.3). Ver el informe de la Fase 2.

---

## 11. Tienda de suplementos del propietario (Q-B3 revisada) — 2026-10-08

**Petición:** "quiero que sea una super página de suplementos con el nivel de B Life o superior".
**Respuestas del propietario** (2026-10-08):

- **¿Para quién es la tienda?** "Mi propia tienda": la tienda de suplementos del propietario es el
  primer tenant real. La plataforma sigue siendo multi-tenant y white-label para vender a otras
  tiendas.
- **¿Qué funciones primero?** "Ficha y leyendas" (ingredientes, tabla nutrimental, modo de uso,
  advertencias, leyendas sanitarias obligatorias comprobadas antes de publicar, filtros por
  objetivo) y "Pagos y promociones MX" (meses sin intereses, OXXO, paquetes y descuento de primera
  compra). Suscripciones, reseñas y cuestionario quedan para después, con otra decisión.
- **¿Hay contenido?** "Todavía no": primero se construye la tienda; el catálogo llega después.

| ID              | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Efecto en el contrato                                                                                                                                                                                                                                                       |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q-B3 (revisada) | **Sí:** la tienda de suplementos del propietario entra antes del piloto, con un módulo regulatorio **acotado a suplementos alimenticios en México**. Reemplaza la respuesta del 2026-10-05.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | RQ-28 deja de ser GAP para (México, suplementos). De la lista "NO hacer todavía" de §38 salen solo el módulo regulatorio (ADR-021), los atributos filtrables (ADR-022), los paquetes (ADR-023) y OXXO con meses sin intereses (ADR-024). Nuevas fases R y P antes de la F9. |
| D-S-01          | **Contenido.** La plataforma nunca redacta leyendas, advertencias, propiedades, tablas nutrimentales ni textos legales. Las reglas por jurisdicción llegan sin texto (`PENDIENTE_DE_DEFINIR`) y bloquean la publicación hasta que el propietario las complete con su asesor regulatorio. Los datos de ejemplo solo existen en las suites de prueba.                                                                                                                                                                                                                                                                                                                                | Regla de origen del proyecto: nunca inventar productos, precios ni contenido legal.                                                                                                                                                                                         |
| D-S-02          | **Sin copiar a B Life.** El nivel se mide con criterios propios: ficha completa y verificada, filtros por objetivo, velocidad (Lighthouse ≥ 90), accesibilidad (axe sin violaciones) y pagos locales. No se toma nada de su diseño, textos ni imágenes.                                                                                                                                                                                                                                                                                                                                                                                                                            | —                                                                                                                                                                                                                                                                           |
| D-S-03          | **Orden:** Fase R (ficha regulada, leyendas y atributos) → Fase P (pagos y promociones MX) → F9 (white-label, con secciones de portada por objetivo) → F10 → F11 → F12. La Fase R va primero porque, sin ella, la tienda del propietario no se puede activar (Q-B3: el tenant regulado espera al módulo).                                                                                                                                                                                                                                                                                                                                                                          | `docs/plan/AUTONOMOUS_PLAN.md` §4 y `PROGRESS.md`.                                                                                                                                                                                                                          |
| D-S-04          | **Descuento de primera compra** (Fase P): `discounts.eligibility ∈ {all, first_order}`. Primera compra = el email del checkout no tiene pedidos pagados ni pendientes en la tienda. Se comprueba al calcular el carrito y otra vez en `place_order`, con un candado por (tienda, email) para que dos checkouts simultáneos no lo usen dos veces. Error: `discount_invalid`.                                                                                                                                                                                                                                                                                                        | Sin cambio de contrato: mismo `place_order` y mismos errores (§17.6).                                                                                                                                                                                                       |
| D-S-05          | **Tienda insignia antes de pagos MX** (2026-10-13, a petición del propietario: "la primera tienda, de suplementos, al nivel de GNC, Birdman y B Life"). Orden: Gate R → Fase 9 adelantada (white-label + portada por objetivo + ficha y navegación de nivel insignia) → Fase P → F10 → F11. "Comprar por objetivo" se arma con los tipos de sección del contrato (§20.2): `featured_products` filtrado por un valor de atributo y banners que enlazan a `?objetivo=…`, **sin cambiar el contrato** del tema. Las insignias, relacionados y sugerencias son estructurales (no configurables). Nunca se inventan productos, reseñas ni testimonios: el contenido lo carga la tienda. | Plan §4 (Fase 9) y `PROGRESS.md`.                                                                                                                                                                                                                                           |

### ADR-021 — Módulo regulatorio v1: suplementos alimenticios en México (Fase R)

- **Context:** Q-B3 cambió. GATE0 §14.3 dejó el punto de extensión (validadores por tienda) y §48
  describió el módulo: reglas por jurisdicción, denegación por defecto, validadores de
  publicación y de lanzamiento, y auditoría.
- **Decision:**
  1. **Reglas de la plataforma por jurisdicción** (`compliance_rules`): país + categoría regulada
     (`dietary_supplement`) + tipo (`required_field`, `required_legend`, `forbidden_term`) +
     texto + dónde se muestra (ficha, carrito, checkout) + vigencia + versión. Solo
     `platform_admin` con aal2 las edita, con auditoría. Una leyenda sin texto bloquea.
  2. **La tienda declara lo que vende** (`store_regulated_categories`). Mientras declare una
     categoría, **todo producto necesita una clasificación explícita** para publicarse (la
     categoría o "no regulado"): denegación por defecto.
  3. **Ficha estructurada** (`product_regulatory_info`, 1:1 con el producto, `store_id` y FK
     compuestas), con esquema versionado por categoría (Zod en código; forma y tamaños en SQL).
     Suplementos v1: presentación, porción, porciones por envase, ingredientes, tabla nutrimental
     (nutrimento, cantidad, unidad y %VNR opcional), modo de uso, advertencias, conservación,
     alérgenos y aviso o registro sanitario si aplica. Todo lo captura la tienda.
  4. **Validadores:** `app.validate_product_for_publish` llama a `app.validate_product_compliance`
     (campos obligatorios, leyendas definidas y vigentes, términos prohibidos);
     `validate_store_for_launch` exige reglas completas para las categorías declaradas.
  5. **Storefront:** `storefront.*` devuelve la ficha y las leyendas vigentes como texto, nunca
     HTML. La ficha muestra la tabla nutrimental (tabla accesible) y las leyendas; el carrito y el
     checkout muestran las que la regla pida. Sin `AggregateRating` ni afirmaciones de salud en el
     JSON-LD.
- **Alternatives:** leyendas como texto libre en la descripción (no se puede verificar); reglas por
  tienda (cada tienda redacta y se equivoca a su manera); un proveedor externo de cumplimiento.
- **Why:** el cumplimiento lo verifica la base de datos, igual que el precio y el stock, y el texto
  legal tiene un dueño (la plataforma con su asesor) y una versión.
- **Consequences:** tablas nuevas de plataforma y de tienda; la consola de plataforma gana una
  página de reglas (mínima en la Fase R, completa en la F10); columnas nuevas en la importación.
- **Fuera de v1:** verificación de edad y restricciones de envío por jurisdicción. El modelo de
  reglas las admite después si una categoría las exige.

### ADR-022 — Atributos filtrables (Fase R)

- **Decision:** `attributes` (los define la tienda: nombre, clave, lista de valores, filtrable,
  orden), `attribute_values` y `product_attribute_values` (varios valores por producto), como en
  GATE0 §14.4. Filtros con conteo por valor en categorías y búsqueda, en PostgreSQL (ADR-020).
  "Objetivo" es un atributo más que crea la tienda. `specs` sigue siendo solo de presentación.
- **Rejected:** filtrar por `tags` (sin estructura ni nombres visibles); colecciones por reglas
  (P2).

### ADR-023 — Paquetes (Fase P) · **propuesta: requiere aprobación del propietario**

- **Context:** la petición incluye combos. Un paquete real toca el snapshot del pedido (contrato
  crítico, §43) y los flujos de inventario.
- **Decision propuesta:** un paquete es un producto con una sola variante cuyo contenido son
  variantes de la tienda × cantidad (`bundle_components`, FK compuestas; GATE0 §14.4). No tiene
  existencias propias: su disponibilidad es el mínimo de `floor(disponible / cantidad)` de sus
  componentes. Reservar, vender, liberar y devolver se expande a los componentes, siempre con
  `app.apply_inventory_movement`. El pedido guarda el paquete como un renglón normal, con su
  propio precio, más `order_item_components` inmutable con lo que contenía al comprarse: el
  snapshot v1 conserva sus columnas y se **extiende**. Surtir y reembolsar un paquete trabaja
  sobre sus componentes.
- **Alternatives:** combo como descuento automático cuando el carrito trae A + B (no aparece en el
  catálogo con foto, ficha y SEO propios); paquete con existencias propias (doble conteo).
- **Consequences:** cambios en la reserva, `finalize_paid_order`, envíos y reembolsos; las suites
  de concurrencia y de caos se amplían.
- **Estado:** propuesta. Se implementa al final de la Fase P, solo con la aprobación del
  propietario.

### ADR-024 — OXXO y meses sin intereses con Stripe (Fase P)

- **Decision:** por tienda, en Ajustes → Pagos:
  1. **OXXO:** Checkout con `oxxo` y vigencia de la ficha configurable (días). Cuando Stripe
     completa la sesión sin pago (método diferido), la reserva y el pago pendiente se extienden
     hasta el vencimiento de la ficha más un margen (Q-N8: "vouchers según su vigencia"). Al
     vencer se cancela como hoy, y un pago tardío sigue la ruta CF-04.
  2. **Meses sin intereses:** `installments` de tarjeta en Checkout a partir de un monto mínimo;
     Stripe decide los planes según la tarjeta. El texto promocional lo escribe la tienda.
  - `NormalizedPayment` no cambia: el método ya viaja en `method`.
- **Verificar contra el sandbox (S-4):** planes disponibles, montos mínimos y eventos de OXXO.
- **Rejected:** Mercado Pago por ahora (segundo adaptador, P2).

### Decisiones de implementación — Fase R

| ID     | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Motivo                                                                                                           | Contrato                            |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| D-R-01 | Modelo regulatorio (R-T01): `regulated_categories` (catálogo de la plataforma), `compliance_profiles` (país + categoría; nace `pending`, y `active` exige el nombre de quien revisó, con fecha y versión) y `compliance_rules` (`required_field`, `required_legend`, `forbidden_term`), **sin grants**: la plataforma las lee con `platform_compliance_list` y cada tienda con `compliance_store_status`. La tienda declara categorías con `store.update` (`compliance_set_store_category`: no se declara con productos publicados sin clasificar; `catalog_classify_unregulated` los marca en bloque como no regulados) y clasifica y llena la ficha con `products.update` (`catalog_save_regulatory_info`: un producto publicado no puede quedar sin cumplir). La FK compuesta `(store_id, category_key)` hacia las categorías declaradas impide clasificar en una que la tienda no vende y retirar una que está en uso. `app.validate_product_compliance` corre dentro de `validate_product_for_publish` (mismo contrato: publicar, editar uno publicado e importar quedan cubiertos). Los términos prohibidos se buscan como palabra completa, sin acentos ni mayúsculas, en título, descripción, SEO y ficha. Lanzar exige el perfil revisado de cada categoría declarada (`validate_store_for_launch` envuelve la versión de F7). **Producto activo ⇒ cumple:** tras un cambio en un perfil activo (sube su versión) o al declarar una categoría, el job `compliance.recheck` despublica por lotes de 200 lo que dejó de cumplir, con auditoría `product.unpublished` (motivo `compliance`) e invalidación de la caché.                                                                                                                                                                                                     | Denegación por defecto (Q-B3) sin que la plataforma redacte texto legal (D-S-01).                                | ADR-021, GATE0 §14.3 y §48.         |
| D-R-02 | Panel del módulo regulatorio (R-T02). **Ajustes → Cumplimiento** (se ve con `store.update` o `products.update`): declarar o retirar categorías (retirar se confirma), el estado de las reglas del país de la tienda (quién y cuándo las revisó, campos obligatorios, leyendas con su texto y dónde se muestran, términos prohibidos) y la clasificación en bloque como "no regulados" de los productos publicados sin clasificar, con confirmación explícita (`catalog_classify_active_unregulated`; la ficha de un suplemento se captura producto por producto). **Editor de producto:** sección "Ficha sanitaria" cuando la tienda declaró una categoría o el producto ya tiene clasificación: clasificación, campos con los obligatorios marcados, tabla nutrimental editable (hasta 60 renglones) y vista previa de las leyendas; errores por campo con los mismos límites que la base y, si el producto está publicado, los motivos por los que dejaría de cumplir. **Consola `/platform/cumplimiento`:** reglas activas por perfil, alta y edición por clave, retiro y revisión del perfil (activar exige quién revisó; pendiente o suspendido se confirma porque despublica). Ninguna pantalla propone texto legal. Los errores de importación con códigos de publicación se muestran traducidos.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Operar el módulo sin SQL y sin que la plataforma redacte contenido legal.                                        | ADR-021, D-S-01.                    |
| D-R-03 | Ficha y leyendas en la tienda pública (R-T03). `storefront.get_product_regulatory(store, slug)` devuelve la ficha de un producto **publicado** de una tienda legible que tiene una clasificación regulada (`{category, category_name, data, legends}`); un producto no regulado o sin clasificar no lleva ficha. Las leyendas salen de `app.compliance_legends`: reglas `required_legend` **activas** del perfil **activo** del país de la tienda para ese lugar, con solo la clave y el texto (la etiqueta interna de la regla no se publica). `storefront.cart_legends(store, token, cart\|checkout)` junta, sin repetir, las leyendas de las categorías de lo que trae el carrito (sin carrito o sin productos regulados: `[]`; otro lugar: `validation_failed`). La tienda las muestra como texto (React escapa; nunca HTML): sección "Información del {categoría}" con las leyendas como nota, presentación y porciones (`dl`), tabla nutrimental con `caption` y encabezados de fila (la columna %VNR solo si algún renglón la trae) y los textos de la ficha; el carrito y el checkout muestran sus leyendas. La ficha se cachea como el resto del catálogo (clave con tienda y slug, tag `store:{id}`): guardar la ficha invalida al instante, igual que el job `compliance.recheck`; un cambio en el texto de una regla llega a la tienda en ≤ 60 s (TTL), y las leyendas del carrito no se cachean. El JSON-LD no cambia: sigue siendo `Product`, sin la ficha, sin leyendas, sin propiedades de salud ni valoraciones (lo verifica el E2E).                                                                                                                                                                                                                                                                            | Ficha completa y verificable sin texto de la plataforma (D-S-01); la tienda no regulada no cambia.               | ADR-021, D-F5-04, §21.4.            |
| D-R-04 | Atributos filtrables (R-T04). Tablas de tienda `attributes` (clave de la URL, nombre, filtrable, orden), `attribute_values` (clave, nombre, orden) y `product_attribute_values` (FK compuestas, RLS forzado, lectura con `products.read`, escritura solo por RPC). Sin claves de permiso nuevas (PermissionKey es contrato crítico, §43): definir atributos usa `categories.manage` (taxonomía del catálogo) y asignarlos, `products.update`. `catalog_save_attribute` recibe la lista completa de valores (los que faltan se borran y salen de sus productos); las claves de la URL se conservan al renombrar y una nueva que choca recibe un sufijo; máximo 20 atributos por tienda, 50 valores por atributo y 40 valores por producto; las claves no pueden ser parámetros de los listados (`q`, `orden`, `disponible`, `desde`, `marca`, `categoria`, `precio`, `pagina`, `vista`, `filtro`, `filtros`, `buscar`). Tienda pública: `?objetivo=energia&objetivo=fuerza&sabor=chocolate` = OR dentro de un atributo y AND entre atributos; `storefront.list_facets` cuenta por valor con los demás filtros y sin el del propio atributo; un valor sin productos no se muestra salvo que esté marcado; los atributos no filtrables solo salen en la ficha. Listado y conteos comparten `app.listing_products` (misma definición de categoría, marca, búsqueda y precio). Solo se cachea la primera página sin búsqueda ni filtros (las combinaciones no tienen límite); guardar un atributo o asignar valores invalida `store:{id}`. Los nombres de los valores entran a la búsqueda (peso C) y, con el nombre del atributo, al texto que revisa el cumplimiento: un producto publicado no puede quedar con un término prohibido por un atributo (al asignar y al renombrar) y la revisión por cambio de reglas también los lee. | Filtros por objetivo verificables sin que la plataforma redacte texto (D-S-01); la tienda no regulada no cambia. | ADR-022, ADR-020, ADR-021, §14.4.   |
| D-R-05 | Ficha y atributos en el CSV de productos (R-T05). Columnas opcionales `regulatory_category` (`dietary_supplement`, `none` o vacía = sin cambios), `regulatory_<campo>` (los 10 campos de la ficha) y `attributes` (`clave:valor\|valor; …` con las claves de la URL); la tabla nutrimental va como `nombre\|cantidad\|unidad\|%VNR` separados por `;` (`src/lib/catalog/compact.ts`, el mismo código para exportar e importar), por eso `\|` y `;` ya no se aceptan dentro de la tabla. Misma semántica que D-F8-06: columna ausente = sin cambios, celda vacía = se borra el dato; `attributes` vacía = sin atributos. La exportación incluye estas columnas solo si la tienda declaró una categoría regulada o tiene atributos (una tienda que no las usa no cambia); la plantilla sigue con las 27 columnas base. `import_resolve` (la de F8 queda como `import_resolve_base`) agrega los errores por fila: categoría no declarada, dato de la ficha no válido, atributo o valor inexistente (nunca se crean desde el archivo); la confirmación guarda con `catalog_save_regulatory_info` y `catalog_set_product_attributes` antes de publicar, así que un producto publicado sigue cumpliendo, y exige `products.update`. Prueba de ida y vuelta: exportar → importar deja la ficha y los atributos idénticos.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Cargar el catálogo de suplementos completo por archivo sin saltarse el cumplimiento.                             | ADR-021, ADR-022, D-F8-05, D-F8-06. |
| D-R-06 | Correcciones del Gate R. **Texto que revisa el cumplimiento:** título, descripción tal como la ve el navegador (`app.compliance_html_text`: las etiquetas en línea no separan palabras, las de bloque sí; entidades numéricas y con nombre, con o sin punto y coma), SEO, etiquetas, marca, opciones y sus valores, texto alternativo de las imágenes, ficha y atributos; se normaliza sin acentos, sin mayúsculas, sin guiones suaves ni caracteres de ancho cero y con los espacios colapsados. Un término es palabra completa aunque empiece o termine con un signo (`100%`): la orilla es "no letra ni número" en lugar de `\m…\M`. Cambiar la marca o el texto alternativo de una imagen de producto, o editar un atributo, encola la revisión de la tienda (`app.request_store_compliance_recheck`: solo si declaró categorías y si no hay ya una en cola sin empezar). La continuación de una revisión por lotes no se deduplica (dos revisiones que terminaban su lote en el mismo producto perdían una continuación). `catalog_save_attribute` siempre comprueba que el id de un valor sea de ese atributo y rechaza con `conflict` si existe un valor que el formulario no conocía (`known_value_ids`), en lugar de borrarlo. **Riesgos aceptados:** (1) una publicación que corre a la vez que una revisión puede quedar publicada con la regla nueva hasta la siguiente revisión, porque la revisión no bloquea publicaciones nuevas; (2) la normalización más estricta podría despublicar productos existentes en la siguiente revisión, aunque hoy no hay datos desplegados; (3) la clasificación del producto la declara el comerciante: la plataforma no puede saber si un producto marcado "no regulado" es un suplemento (lo cubre el acuerdo del comerciante, Fase P).                                         | Cerrar las brechas de la revisión adversarial sin cambiar contratos críticos.                                    | ADR-021, ADR-022, GATE0 §14.3.      |

## 13. Fase 9 — White-label completo y tienda insignia (diseño: `docs/plan/F9-DESIGN.md`)

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Motivo                                                                                                                                                                                             | Contrato                                                                   |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| D-F9-01 | Tipografía curada de 10 fuentes con licencia OFL (`inter`, `dm-sans`, `manrope`, `work-sans`, `lora`, `oswald`, `barlow-condensed`, `montserrat`, `playfair-display`, `space-grotesk`), autoalojadas desde paquetes `@fontsource`, solo el subconjunto `latin`, sin precarga y con fallback ajustado. `typography` solo acepta esas claves (antes, cualquier slug): no había datos fuera de la lista y la migración lo comprueba antes de endurecer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | §20.2 pide una lista curada y autoalojada; el CSP solo permite `font-src 'self'`; Google Fonts remoto filtraría la IP del comprador.                                                               | §20.2, §43 (implementa v1, sin cambiar su forma).                          |
| D-F9-02 | La vista previa del borrador la lee `storefront_gateway` con una función propia; el control de acceso es la cookie firmada (HMAC, 15 min, una tienda) que verifica la app, sin caché y con `noindex`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | No hay sesión de staff en el dominio de la tienda; el borrador es apariencia, no datos personales ni precios.                                                                                      | CF-09, §21.4.                                                              |
| D-F9-03 | En las tiendas que declararon una categoría regulada, el texto visible de la portada (títulos, cuerpos, botones, testimonios y `rich_text` decodificado) se revisa con los términos prohibidos al publicar.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | Evitar que "comprar por objetivo" o un testimonio se conviertan en una afirmación de salud en la portada.                                                                                          | ADR-021, D-R-06.                                                           |
| D-F9-04 | Testimonios: solo los que carga la tienda; sin estrellas, calificaciones ni JSON-LD de reseñas. El editor recuerda publicar solo opiniones reales con permiso.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Nunca inventar reseñas ni testimonios; los buscadores exigen reseñas verificables.                                                                                                                 | §20.2.                                                                     |
| D-F9-05 | Borrador atómico (la primera edición siembra tema, portada y logo; publicar y descartar los mueven juntos, CHECK `store_themes_draft_atomic`), guardado del tema como **parche por claves de primer nivel** (null quita la clave) y columna `draft_revision`: toda RPC de apariencia recibe la revisión esperada y responde `conflict` si otra persona cambió el borrador. Las RPC cambian de firma (`appearance_save_theme_draft(store, patch, rev)`, `appearance_set_logo_draft(store, media, rev)`, `appearance_publish_theme(store, rev)` → `{published_at, revision}`) y se agregan `appearance_save_home_draft` y `appearance_discard_draft`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | La revisión del diseño mostró que publicar solo la portada borraba el logo, que el onboarding borraba lo configurado en Apariencia y que dos personas se pisaban sin aviso.                        | §20.3 (borrador → publicar), PHASE 9 "sin tablas nuevas" (es una columna). |
| D-F9-06 | Favicon por una ruta pública de la tienda (`/icon`, `/manifest.webmanifest`) con versión en la URL; los tamaños se generan con un job al publicar desde una imagen cuadrada opcional; sin ella, monograma.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Un `icon.tsx` bajo `_store/[storeId]` genera una URL que el proxy bloquea.                                                                                                                         | §20.2.                                                                     |
| D-F9-07 | Se difiere el logo oscuro de §20.2: la tienda todavía no tiene modo oscuro.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | No hay dónde mostrarlo.                                                                                                                                                                            | §20.2.                                                                     |
| D-F9-08 | Máximo 4 secciones de productos por portada, de 4 a 12 productos cada una (48 en total).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Acota las consultas de la portada con la caché fría.                                                                                                                                               | §21.4, §34.                                                                |
| D-F9-09 | Lo que falta de contenido real (opiniones, testimonios, certificaciones) se marca "pendiente de contenido real" solo en la vista previa y en el panel; la tienda pública no muestra el hueco.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Pedido del propietario: nada inventado, y un cliente nunca ve un espacio vacío.                                                                                                                    | Criterios de cierre de F9 (F9-DESIGN §16).                                 |
| D-F9-10 | "Comprar ahora" agrega el producto al carrito existente y lleva al pago (no crea un carrito aparte).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Un solo carrito por tienda (§17); el comprador ve todo lo que lleva en el resumen.                                                                                                                 | §17.2.                                                                     |
| D-F9-11 | Al cotizar el envío sin tarifa elegida, el servidor preselecciona el envío a domicilio más barato (recoger en tienda solo si no hay otro); el comprador ve el total con envío antes de confirmar. El formulario cotiza solo al salir de la dirección completa; el botón "Calcular envío" queda como respaldo sin JS.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Compra en ≤ 3 clics sin que el navegador decida precios: la tarifa sale de las opciones que calculó la base.                                                                                       | §17.2, §44.8.                                                              |
| D-F9-12 | Precio por porción solo en productos sin variantes.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Las presentaciones (tamaños) cambian el número de porciones y la ficha sanitaria es por producto.                                                                                                  | R-T03.                                                                     |
| D-F9-13 | «Objetivos» en el menú no es un tipo de enlace nuevo en la base: el editor de menús ofrece el destino «Objetivo o filtro» (valores de atributos filtrables) y lo guarda como enlace interno `/productos?atributo=valor`; al editar, un enlace así se reconoce y se muestra como ese destino.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Sin cambio de esquema ni de contrato; cualquier tienda arma sus propias entradas por objetivo, sabor u otro filtro.                                                                                | §20.2 (menús).                                                             |
| D-F9-14 | Las sugerencias del buscador no usan la caché de datos y no tienen límite por IP propio; la base acota cada grupo y exige 2 caracteres, y el navegador espera 200 ms entre teclas.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Cada texto sería una clave de caché de un solo uso (mismo criterio del Gate F5); medido en 7–12 ms con 5 000 productos. Un límite por IP se revisa en el Gate F9 si la medición con carga lo pide. | §21.4, §34.                                                                |
| D-F9-15 | Datos de demostración solo en el stack local (`pnpm demo:seed`): productos «(ejemplo)», marcas ficticias, ilustraciones generadas y, en la base local, el perfil sanitario de México activado con reglas y leyenda de prueba marcadas «pendiente de contenido real». Nunca se siembran en un entorno real.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Las capturas, Lighthouse y la revisión del propietario necesitan una tienda llena sin inventar contenido real ni saltarse el bloqueo R0 en producción.                                             | §16 (nada inventado), R0.                                                  |
| D-F9-16 | Estilos sugeridos en Apariencia («Deportivo» = identidad de la tienda insignia, «Neutral»): rellenan el formulario de marca y se guardan en el borrador como cualquier cambio.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | La identidad de §15 queda disponible para la dueña sin código especial por tienda (white-label).                                                                                                   | §20.3, F9-DESIGN §15.                                                      |
| D-F9-17 | Vista previa pública de demostración (pedida por el propietario): proyecto Supabase `pruva-staging` (plan gratuito) + proyecto Vercel `ecomerse` (Hobby) con `APP_ENV=preview`, tiendas en `pruva-tienda-demo.vercel.app` y `pruva-tienda-demo2.vercel.app`, panel en `pruva-panel-demo.vercel.app`. Amplía D-F9-15: los datos de demostración se siembran ahí con la Edge Function `demo-seed` (mismo núcleo que el stack local, `supabase/functions/demo-seed/seed-core.mjs`), que solo corre con un boleto de un solo uso y caduco, para que la clave de servicio nunca salga de Supabase; nunca en producción. Las migraciones de la vista previa se aplicaron desde el repositorio en un commit fijo, verificando el sha256 de cada archivo (sin contraseña de la base); `scripts/deploy/migrate.mjs` queda para cuando exista la conexión de migraciones. En la vista previa `EMAIL_PROVIDER=fake` está permitido (no se escribe a nadie) y `SUPABASE_SERVICE_ROLE_KEY` es opcional (sin ella solo fallan, con error claro, el reset de MFA y el worker de medios); producción exige ambas. Vercel Hobby solo permite crons diarios: el runner de jobs corre una vez al día hasta pasar a Pro (N-4). Spike S-1 verificado en Supabase real: Supavisor (`aws-0-us-east-1`, modo transacción) acepta `storefront_gateway` y `system_worker`, que siguen sin privilegios de tabla. | El propietario necesita ver las tiendas para pedir cambios precisos sin esperar a la Fase P; nada de lo sembrado se presenta como real.                                                            | §16, R0, N-4, D-F9-15, ADR-016 (S-1).                                      |
| D-F9-18 | Revisión de conversión (móvil y merchandising), sin cambiar contratos: (a) una sola insignia por producto, con prioridad Agotado > Oferta > Últimas piezas > Nuevo; «Nuevo» exige además publicarse al menos 7 días después de la apertura (`launched_at`, ahora en los datos públicos de la tienda): el catálogo con el que abre nunca es «Nuevo». (b) «Oferta» y «Ahorras» usan el acento solo donde su texto llega a 4.5:1 (`saleColors`); si no, el estilo del botón y el color del texto. (c) `storefront.list_products` devuelve `total` solo en la primera página. (d) La portada no repite productos entre secciones (cada sección se completa con los siguientes, con el tope de 48). (e) Los agotados van al final de cada página del listado, no de todo el catálogo: ordenar todo por existencias calcularía el estado de cada producto en catálogos grandes. (f) Atributos de la ficha como datos; solo el objetivo (`?objetivo=`, `GOAL_KEY`) lleva enlace explícito.                                                                                                                                                                                                                                                                                                                                                                                                   | Con todo el catálogo «Nuevo» 30 días tras el lanzamiento, la insignia no dice nada; las demás reglas quitan fricción en móvil sin inventar datos.                                                  | F9-DESIGN §9, §13 M3, §14, §15; revisión de conversión A3–M10.             |

## 14. Lanzamiento de la tienda real — Fase A (cumplimiento real configurable) — 2026-10-16

| ID     | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-A-01 | **Reglas sanitarias reales y configurables (extiende ADR-021, sin cambiar su contrato).** (a) Se retiran (no se borran) las reglas de demostración `demo_*`. (b) Se _proponen_ para México: campos obligatorios ingredientes, modo de uso, advertencias y **contenido neto** (campo nuevo `net_content`, también en el CSV como `regulatory_net_content`); una leyenda de la tienda en ficha, carrito y checkout; y términos prohibidos (curar, cura, curativo/a, tratar, prevenir, previene, prevención, milagro, milagroso/a, «resultados garantizados», «sin efectos secundarios»). Sin «enfermedad» ni «tratamiento», que aparecen en advertencias legítimas. (c) El perfil queda `pending`, sin revisor, con la nota «PENDIENTE DE REVISIÓN»: ningún suplemento se publica hasta que la plataforma lo active con el nombre del asesor. Lote y caducidad, si aplican, van con el inventario (Fase C); el aviso o registro sanitario sigue opcional («si aplica») y se vuelve obligatorio con una regla `required_field` desde la consola. |
| D-A-02 | **Leyenda redactada por la tienda (`store_legend`).** La leyenda la define el asesor regulatorio de cada tienda, no la plataforma: la regla `store_legend` solo dice _que_ se exige y _dónde_; su `body` es un borrador sugerido que nunca se publica. La tienda guarda un borrador (sin efecto en lo publicado) y lo aprueba con el nombre de quien revisó (`store.update`); un texto que diga «PENDIENTE DE REVISIÓN» no se puede aprobar. Sin leyenda aprobada, el validador devuelve `compliance_store_legend_pending` y nada de la categoría se publica. Como editar el borrador no retira la aprobada, no hace falta despublicar al editar.                                                                                                                                                                                                                                                                                                                                                                                             |
| D-A-03 | **Validador de la tienda.** `compliance_store_report` lista los productos no archivados que no se pueden publicar, con los códigos de `app.validate_product_for_publish` (Ajustes → Cumplimiento).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| D-A-04 | **La vista previa ya no activa el perfil.** La siembra de demostración solo activa el perfil (con revisor «Demostración (sin revisión real)») en el stack local (`demoCompliance`, solo localhost); la Edge Function de la vista previa ya no lo hace.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

## 15. Lanzamiento — Fase B (catálogo real por CSV) — 2026-10-16

| ID     | Decisión                                                                                                                                                                                                                                                                                                 |
| ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-B-01 | **Costo en el CSV.** Columna opcional `cost` (centavos en `variant_costs`, mismo formato que el precio; vacía = se borra). Importarla exige `products.cost.read` (error por fila en la vista previa y `needs` en la confirmación); la exportación la incluye solo con ese permiso y lo audita (`costs`). |
| D-B-02 | **Plantilla completa.** «Descargar plantilla» trae todas las columnas que acepta la importación (costo, ficha sanitaria y atributos); `docs/catalogo/` guarda la misma plantilla (prueba de paridad) y la guía. Sin productos de ejemplo inventados.                                                     |
| D-B-03 | **Atributos y valores los define la tienda** (Objetivo, Tipo, Sabor, Tamaño sugeridos); la marca usa `brand`. La importación sigue sin crear valores nuevos: evita filtros con erratas y deja que el cumplimiento revise cada valor.                                                                     |
| D-B-04 | **Imágenes provisionales**: fotos libres de Unsplash de envases sin marca, con texto alternativo «Imagen provisional: …», solo hasta tener fotos reales.                                                                                                                                                 |

## 16. Experiencia de compra premium — descubrimiento (super prompt, 2026-10-16)

| ID      | Decisión                                                                                                                                                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-SP-01 | **Oferta = descuento real.** Un producto está en oferta solo si alguna variante activa tiene `compare_at_price > price` (`app.product_on_sale`); no hay marca manual de «oferta». `/ofertas` y «Solo ofertas» usan ese dato.                                                                                  |
| D-SP-02 | **Rango de precio en la URL** (`precio_min`, `precio_max`, pesos enteros) sobre el precio desde; el tope incluye todo el último peso. Los conteos de filtros respetan precio y ofertas. Las URLs filtradas canonicalizan a la limpia (sin páginas indexables duplicadas) y no se cachean (claves ilimitadas). |
| D-SP-03 | **Directorio de marcas** solo con marcas que tienen productos publicados; el buscador por nombre aparece desde 9 marcas. «Marcas» entra al menú con 2 o más; «Ofertas», con al menos una.                                                                                                                     |
| D-SP-04 | **Campos numéricos sin navegación por tecla:** el formulario que se aplica solo ignora los cambios de campos de texto o número; se aplican con «Aplicar precio» o Enter.                                                                                                                                      |

### ADR-025 — Proveedores y despacho directo · **aprobado por el propietario el 2026-10-16**

**Contexto.** La tienda puede vender productos que no almacena (super prompt §14). Hoy el catálogo no distingue «publicado» de «disponible para despacho», ni registra proveedor, SKU del proveedor, costo por proveedor, sincronización ni estado del despacho. Toca el inventario (contrato crítico, GATE0 §43) y agrega tablas de tienda: por eso es un ADR.

**Decisión propuesta.**

1. **El proveedor es una ubicación de inventario.** Cada proveedor tiene su `inventory_location` (tipo `supplier`). Su disponibilidad entra como existencias de esa ubicación **solo** por `app.apply_inventory_movement` (motivo `supplier_sync`), así que las reservas de 30 min, la protección contra sobreventa, «Agotado» y el checkout funcionan sin código nuevo. «Publicado» sigue siendo el estado comercial; «disponible» sale del inventario (propio + proveedores).
2. **Tablas de tienda** (`store_id NOT NULL`, RLS forzado, `prevent_tenant_change`, `UNIQUE (store_id, id)`, FK compuestas, auditoría):
   - `suppliers`: nombre, clave, estado, plazo de despacho informado (días mín./máx.), condiciones de envío (texto), adaptador (`manual` por defecto) y ubicación de inventario.
   - `supplier_variants`: proveedor × variante, con SKU del proveedor, costo de adquisición (centavos), disponibilidad informada (`available`, `limited`, `unavailable`, `unknown`), cantidad informada, última sincronización y origen (`manual`, `csv`, `adapter`).
   - `supplier_orders` y `supplier_order_items`: el despacho de un pedido por proveedor, con estado (`pending` → `requested` → `confirmed` → `shipped` → `delivered`, o `failed` o `cancelled`), referencia externa y guía. Este estado es distinto del pedido y del pago.
3. **Permisos sin claves nuevas** (PermissionKey es contrato crítico): leer proveedores y costos requiere `products.cost.read`; editarlos, además `products.update`; los despachos se leen con `orders.read` y se cambian con `orders.update`.
4. **Sin red en transacciones** (regla 10): enviar un pedido al proveedor o sincronizar son jobs (`supplier.sync`, `supplier.order.submit`) que llaman a un adaptador `SupplierProvider` (`fetchAvailability`, `submitOrder`, `getOrderStatus`). La v1 trae solo el adaptador **manual**: la dueña actualiza disponibilidad y estados en el panel o por CSV. Ninguna pantalla dirá «sincronizado» o «enviado al proveedor» sin que haya ocurrido.
5. **Storefront:** muestra el plazo de despacho real del proveedor cuando la variante solo tiene existencias de proveedor (nunca un plazo inventado). El costo y el proveedor nunca se publican.

**Alternativas descartadas.** (a) Un indicador «disponible» en la variante: duplica el inventario y rompe las reservas. (b) Integrar un proveedor concreto ahora: no hay ninguno elegido ni sus credenciales.

**Consecuencias.** Unas 4 tablas y 8 RPC nuevas, pgTAP de aislamiento y concurrencia (reservas con existencias del proveedor), panel «Proveedores» y columnas `supplier_*` opcionales en el CSV. Esfuerzo estimado: L.

| ID      | Decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-SP-05 | **Estilo «Grafito y oliva»** en Apariencia (grafito `#1d2023` sobre blanco cálido `#faf8f3`, oliva `#3d4a26` para comprar, terracota `#a3471a` para ofertas, títulos Space Grotesk). El contraste lo valida la misma prueba que a los demás estilos.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| D-SP-06 | **Búsqueda tolerante sin servicio externo:** `app.search_fuzzy_match` exige que cada palabra de 3 o más letras se parezca (`word_similarity ≥ 0.5`, pg_trgm) a alguna del texto del producto (`app.product_lexicon`: título, marca, categorías, atributos y opciones). Una característica que el producto no menciona («sin cafeína») no coincide. Costo: se calcula por producto publicado en cada búsqueda; con miles de productos convendrá un índice materializado.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| D-SP-07 | **Revisión del catálogo** (`catalog_quality_report`, Productos → Revisión): avisos (sin marca, categoría, imagen, descripción, SKU, código de barras o peso de envío) y los bloqueos de publicación, por producto. Avisos, no bloqueos.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| D-SP-08 | **ADR-025, paso 1:** `inventory_locations.kind` (`own`/`supplier`), `suppliers` y `supplier_variants` (RLS con `products.cost.read`, auditoría explícita sin costos), disponibilidad del proveedor como existencias de su ubicación por `app.apply_inventory_movement`. `app.inventory_reserve` reparte entre ubicaciones activas (principal → propias → proveedores, niveles bloqueados en ese orden) y `app.inventory_fulfill` descuenta de los renglones de cada variante, idempotente por envío. Informar menos de lo reservado conserva lo reservado. Panel Productos → Proveedores (captura manual). Pendiente del paso 2: despachos por proveedor (`supplier_orders`), columnas `supplier_*` en el CSV y el plazo del proveedor en la ficha.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| D-SP-09 | **ADR-025, paso 2.** (1) `supplier_orders` y `supplier_order_items` (snapshot: título, SKU y SKU del proveedor; sin costos): nacen en `app.inventory_commit` (al confirmarse el pago, por cualquier camino) con lo que la reserva tomó de cada proveedor; estados `pending → requested → confirmed → shipped → delivered` (se pueden saltar pasos), `failed` (vuelve a `pending` o se cancela) y `cancelled`, validados por trigger; nunca se borran. Leer con `orders.read`, cambiar con `orders.update`; cada cambio deja evento interno del pedido y auditoría. Cancelar el pedido cancela solo los despachos `pending` (nunca pedidos); los demás muestran el aviso. Panel: sección en el pedido y bandeja Pedidos → Despachos. (2) **Desviación del texto del ADR:** la disponibilidad del proveedor por CSV es un archivo propio por proveedor (Productos → Proveedores → proveedor; `sku`, `disponibilidad`, `cantidad`, `sku_proveedor`, `costo`), no columnas `supplier_*` en el CSV de productos: es la lista que manda el proveedor, se aplica todo o nada con el mismo núcleo que la captura manual (`app.supplier_apply_variant`, movimientos del ledger) y no complica la importación de productos. (3) Ficha: `ships_in_days` por variante solo si no hay existencias propias libres y un proveedor activo con piezas tiene plazo capturado; texto «Se prepara en 2 a 4 días antes de enviarse»; nunca el proveedor. (4) `SupplierProvider` (`fetchAvailability`, `submitOrder`, `getOrderStatus`) con solo el adaptador `manual`, que rechaza toda automatización (`ManualStepRequired`): sin jobs encolados mientras no exista una integración real. |
| D-SP-10 | **Pulido del 2026-10-16 (noche).** Pie de la tienda con el color de fondo del tema para texto y foco (cualquier mezcla bajaría del 4.5:1 con el par mínimo permitido). Panel: menú en fila desplazable en móvil, `fieldset { min-width: 0 }` global (las tablas con scroll desbordaban la página), historial y pagos del pedido en español y en la zona horaria de la tienda. Inventario muestra lo disponible con proveedores activos (`inventory_supplier_totals`, solo cantidades, `inventory.read`). Zod en modo `jitless` (su prueba de `new Function` violaba la CSP en Apariencia). Pendiente conocido sin impacto: el `<select>` oculto de Radix trae `style` en línea que la CSP bloquea (no se ve ni cambia el comportamiento; relajar la CSP sería peor).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |

### ADR-026 — Contenido neto y porciones por variante · **aprobado por delegación del propietario el 2026-10-17 (alcance reducido)**

> **Implementado (2026-10-17, migración `20261018001800`):**
>
> - Implementados los puntos 1 y 4: las columnas opcionales, `catalog_upsert_product` (ausente = sin cambios) y la ficha con «2 kg · $X por porción (66 porciones)» de la presentación elegida.
> - Del punto 5, las columnas «Contenido» y «Porciones» en el editor.
> - **Pendiente:**
>   - ~~el punto 2: el CSV `variant_net_content` y `variant_servings`~~ hecho el 2026-10-17 (migración `20261018002200`, pgTAP `72_catalog_csv_variant_servings`): ausente = sin cambios, vacía = vale el dato del producto; se exportan junto con la ficha sanitaria;
>   - el punto 3: el cumplimiento no cambia; el contenido neto del producto sigue siendo obligatorio, lo cual es más estricto y no relaja nada.
> - Pruebas: pgTAP `70_variant_servings` y E2E `variant-servings`.

**Contexto.** El catálogo real tiene productos en varios tamaños (p. ej. proteína de 1 kg y de 2 kg). La ficha sanitaria (`product_regulatory_info`) guarda el contenido neto y las porciones por envase **por producto**. Con tamaños distintos, la ficha muestra un solo contenido neto y el precio por porción no se puede calcular por tamaño. Hoy no se muestra nada falso porque el precio por porción solo aparece cuando el producto tiene un precio único, pero la información del tamaño elegido queda incompleta. Toca el contrato del catálogo (GATE0 §43): por eso es un ADR.

**Decisión propuesta.**

1. Dos columnas opcionales en `product_variants`: `net_content` (texto, como en la ficha) y `servings_per_container` (entero > 0). Vacías = se usa el dato del producto (compatibilidad total).
2. `catalog_upsert_product` las acepta por variante; el CSV agrega `variant_net_content` y `variant_servings` (ausente = sin cambios; vacía = borrar), con exportación simétrica.
3. Cumplimiento: el campo obligatorio `net_content` se cumple con el del producto **o** con el de cada variante activa (si falta en alguna, error de publicación por variante).
4. Tienda: al elegir una variante, la ficha muestra su contenido neto y su precio por porción (`price / servings` de la variante); el listado sigue sin precio por porción cuando hay precios distintos.
5. Panel: dos campos más en la tabla de variantes (Contenido neto, Porciones).

**Alternativas descartadas.** (a) Separar cada tamaño en un producto distinto: duplica fichas, reseñas y SEO. (b) Escribir «1 kg o 2 kg» en el contenido neto del producto: no permite precio por porción ni es claro para el comprador.

**Consecuencias.** 1 migración (expand), cambios en upsert, validador, CSV, ficha y editor; pgTAP de compatibilidad (productos existentes sin cambios) y de publicación. Esfuerzo estimado: M.

### ADR-027 — Lotes y caducidad (Fase C del lanzamiento) · **propuesta: requiere aprobación del propietario**

**Contexto.** Los suplementos llevan lote y fecha de caducidad en la etiqueta. Hoy el inventario cuenta piezas por variante y ubicación, pero no sabe de qué lote son ni cuándo caducan. Hay tres riesgos: vender piezas caducadas, no saber qué pedidos recibieron un lote si hay que retirarlo del mercado, y enterarse tarde de lo que está por caducar. Toca el inventario, que es un contrato crítico (GATE0 §43): por eso es un ADR.

**Decisión propuesta.**

1. **Opcional por variante** (`track_lots`). Las variantes sin lotes funcionan igual que hoy.
2. **`inventory_lots`** (tabla de tienda con `store_id`, RLS forzado, FK compuestas y auditoría). Cada lote pertenece a un nivel de inventario (variante × ubicación) y guarda su código, caducidad y piezas restantes. Las piezas entran solo por un movimiento de recepción que registra el lote, de modo que la suma de los lotes siempre coincide con `on_hand`. Una restricción y pgTAP lo garantizan.
3. **Reservas sin cambios.** Se reserva por nivel, como hoy. Al surtir, las piezas salen del lote que caduca primero (FEFO) y quedan en `shipment_item_lots`, que da la trazabilidad pedido → lote.
4. **Caducados fuera de la venta.** Un job diario (`inventory.expire_lots`) da de baja por movimiento (`expired`) las piezas de lotes vencidos, conservando lo ya reservado y avisando en Inventario si hubo que respetar reservas. Nada se borra.
5. **Panel:**
   - «Recibir mercancía» con lote y caducidad.
   - Reporte de próximas caducidades a 30, 60 y 90 días.
   - Búsqueda «¿qué pedidos recibieron el lote X?» para retiros.
6. **Tienda:** nunca muestra lotes. Comprar y reservar funciona igual.

**Alternativas descartadas.** (a) Reservar por lote: complica el checkout y la concurrencia sin beneficio para el comprador. (b) Capturar la caducidad solo como nota: no evita vender caducados ni permite rastrear.

**Consecuencias.** Unas 2 tablas, 1 job y 5 RPC nuevas. Requiere pgTAP de cuadratura lotes = existencias, FEFO, caducidad con reservas y aislamiento, más integración del job y E2E de recepción y surtido. Esfuerzo estimado: L. **Decisión pendiente del propietario:** si todas las variantes de suplementos llevarán lotes desde el lanzamiento.

## 17. Misión de recuperación — meta y decisiones delegadas (2026-10-17)

**Meta (fijada el 2026-10-17 a pedido del propietario).** Que la tienda de suplementos del propietario sea la tienda digital de suplementos más moderna, organizada y completa de México, sin aspecto genérico. Se mide por:

- Encontrar el producto correcto por objetivo o categoría en menos de 3 clics.
- Comprar desde el móvil y pagar con Mercado Pago, con el pago confirmado solo por webhook firmado o reconciliación.
- Un panel que permita operar el día a día: catálogo, inventario, pedidos, despachos y ventas.
- Información sanitaria completa, sin datos, reseñas ni plazos inventados.
- Diseño propio con Lighthouse móvil ≥ 95 y axe sin violaciones.
- Todas las suites en verde antes de cada commit.

El propietario delegó las decisiones que lleven a esa meta («toma solo decisiones que lleven a esa meta»). Las decisiones tomadas por delegación quedan marcadas así y se pueden revertir.

### ADR-028 — Mercado Pago Checkout Pro · **aprobado por delegación del propietario el 2026-10-17**

**Contexto.** El propietario vende en México. Mercado Pago es la pasarela que su público espera: tarjeta, OXXO, transferencia y saldo. Hasta ahora solo existía Stripe Connect. Agregar un proveedor toca el contrato de pagos (GATE0 §18.2, contrato crítico §43): por eso es un ADR.

**Decisión.**

1. **Una credencial de plataforma.** `MERCADOPAGO_ACCESS_TOKEN` y `MERCADOPAGO_WEBHOOK_SECRET` son variables de entorno opcionales y van juntas. La cuenta de pago de la tienda guarda solo su `mp_user_id` (collector), igual que Stripe guarda solo `acct_…` (A-01). Ningún secreto vive por tienda. Un collector pertenece a una sola tienda (índice único).
   - **Para más tiendas:** OAuth de Mercado Pago (marketplace) con el mismo modelo de cuenta. Queda fuera del alcance de hoy.
2. **Conectar lo hace el servidor.**
   - El panel pide `payments.manage`.
   - El servidor valida la credencial con `/users/me` (cuenta de México, `MLM`).
   - El worker registra el collector con `system.mercadopago_attach_account`. El navegador nunca envía el id.
   - Producción solo crea cuentas `live`; fuera de producción solo `test`.
3. **Checkout Pro.**
   - Una preferencia con un solo concepto por el total calculado en la base.
   - `external_reference` = `payments.id`.
   - `expiration_date_to` = vencimiento del intento.
   - `X-Idempotency-Key` = id del intento.
   - Solo se redirige a dominios `mercadopago.com(.mx)`. Solo cobra en MXN.
4. **Webhook** (`/api/webhooks/payments/mercadopago`, §18.4).
   - **Firma:** `x-signature` (HMAC-SHA256 de `id:<data.id>;request-id:<x-request-id>;ts:<ts>;`, ±5 min). El `data.id` de la URL debe coincidir con el firmado.
   - **Cuenta:** el collector del evento debe corresponder a una cuenta de pago de la tienda.
   - **Deduplicación** en `payment_events`.
   - **Re-consulta** del cobro, que debe ser del mismo collector.
   - **Aplicación** con `system.apply_mercadopago_payment`, que valida referencia, monto y moneda.
   - En producción solo se aplican eventos `live_mode`.
   - **El retorno del comprador a la tienda nunca confirma un pago.**
5. **Varios cobros por preferencia.** Mercado Pago permite reintentar tras un rechazo y, en teoría, pagar dos veces.
   - Solo un cobro aprobado fija `provider_payment_id`, que es el que se reembolsa.
   - Un segundo cobro aprobado distinto deja el pedido en atención con el evento `payment.duplicate`, para reembolsarlo. Nunca se ignora.
6. **Reconciliación y reembolsos.**
   - Los intentos abiertos se buscan por `external_reference` (`/v1/payments/search`); manda el cobro aprobado.
   - Los reembolsos usan `/v1/payments/{id}/refunds` con idempotencia y se consultan por su id si quedan pendientes.
   - Un error 4xx es un rechazo definitivo (`ProviderHttpError`, compartido con Stripe).
7. **Sin expirar la preferencia al cancelar un pedido.** Vence sola en `expiration_date_to`. Un pago que llegue después de cancelar sigue el camino CF-04 existente: el pedido queda pagado, en atención y con reembolso solicitado.

**Correcciones de la revisión adversarial (2026-10-17).**

- El proxy sobrescribe `x-request-id` (request_id propio de la plataforma), y ese valor forma parte de lo que firma Mercado Pago. Sin corregirlo, toda notificación real se habría rechazado con `bad_signature`. Ahora el proxy copia el valor original a `x-upstream-request-id`, solo en `/api/webhooks/payments/mercadopago`, y descarta esa cabecera si la manda el cliente en cualquier ruta. El adaptador la lee de ahí. Lo cubre una prueba del proxy.
- `system.apply_mercadopago_payment` bloquea pedido → intento antes de decidir (migración `20261018001400`). Así, dos cobros aprobados simultáneos dejan uno pagado y el otro en atención para reembolso. Lo cubre una prueba de integración concurrente.
- Limitación conocida, ya prevista en el punto 1: con una sola credencial de plataforma solo **una** tienda puede conectar Mercado Pago. Para más tiendas hace falta OAuth (marketplace).

**Alternativas descartadas.**

- (a) Checkout API, con la tarjeta dentro de la tienda: más superficie PCI y más trabajo, sin beneficio para el lanzamiento.
- (b) OAuth por tienda desde hoy: requiere registrar la aplicación de marketplace y no hace falta para la primera tienda.
- (c) Confirmar el pago al volver a la tienda: prohibido (regla 11).

**Estado.** IMPLEMENTADA, PERO NO VERIFICADA CON MERCADO PAGO REAL: falta que el propietario configure credenciales de prueba. Pruebas: unitarias del adaptador, pgTAP `68_mercadopago` e integración `mercadopago-webhook` con la API simulada. Pasos de configuración: `docs/runbooks/mercadopago.md`.

### ADR-029 — Opiniones verificadas y moderadas · **aprobado por delegación del propietario el 2026-10-17**

**Contexto.** Las tiendas de referencia (GNC y Birdman) muestran opiniones, y en suplementos son decisivas para comprar. GATE0 §25 prohíbe declarar `AggregateRating` sin reseñas reales. Este es el primer contenido escrito por compradores, así que agrega una tabla de tienda y funciones `storefront.*`: por eso es un ADR.

**Decisión.**

1. **`product_reviews`** (tabla de tienda): `store_id NOT NULL`, RLS forzado con `products.read`, `prevent_tenant_change`, FK compuestas a producto y pedido, y `UNIQUE (store_id, order_id, product_id)`.
   - Calificación de 1 a 5, título opcional y texto de 10 a 2000 caracteres.
   - El texto es inmutable y nada se borra.
2. **Solo opina quien compró.**
   - Desde la página de su pedido, con el token del enlace (solo su hash llega a la base).
   - El pedido debe estar pagado y entregado (envío `delivered` o pedido `completed`), y el producto debe estar en ese pedido.
   - Hay un límite de frecuencia por pedido.
   - El nombre visible lo calcula la base («Ana G.»). El email y el número de pedido nunca salen a la tienda.
3. **Moderación obligatoria.**
   - Toda opinión nace `pending`.
   - La tienda la publica o la rechaza (`products.update`, auditado): en suplementos una opinión puede afirmar curas que la ley no permite publicar.
   - El formulario y el panel lo dicen al comprador y a la dueña.
4. **Tienda.**
   - La ficha muestra el promedio, el conteo, la distribución y las últimas 10 opiniones publicadas, con «Compra verificada».
   - El JSON-LD agrega `AggregateRating` y `Review` solo si hay opiniones publicadas.
   - Sin opiniones no se muestra nada (la vista previa conserva el aviso para la dueña).
5. **«Mi cuenta» (`20261018001600`):** el comprador con cuenta también opina desde el detalle de su pedido. `account_order_reviewables` y `account_submit_review` exigen la cuenta de la tienda y que el pedido sea suyo, y reutilizan las mismas reglas. El inicio del panel avisa «N opiniones por revisar».
6. **Panel:** Productos → Opiniones, con pestañas Por revisar, Publicadas y Rechazadas. Cada opinión enlaza a su producto y a su pedido.

**Fuera de alcance (v1).**

- Fotos en las opiniones.
- Respuestas de la tienda.
- Recordatorio por email para opinar: depende de que el correo funcione en producción.

**Alternativas descartadas.**

- (a) Publicar sin moderar: riesgo regulatorio.
- (b) Opiniones de cualquiera: no son verificables.
- (c) Un servicio externo de reseñas: otra dependencia, y los datos salen de la plataforma.

### ADR-030 — Precios de oferta con fechas · **aprobado por el propietario el 2026-10-18**

**Contexto.** Hoy una oferta se arma a mano: la dueña baja el precio, pone el «precio antes» y, al terminar la oferta, se acuerda de regresarlos. Una oferta de fin de semana o de Buen Fin exige estar frente al panel a la hora exacta, y si se olvida, el precio rebajado se queda. Programarla toca el precio que cobra la tienda, que es contrato crítico (GATE0 §43: Product / Variant y Cart, «el precio se calcula siempre en vivo»): por eso es un ADR.

**Decisión propuesta.**

1. **El precio vigente sigue siendo uno solo: `product_variants.price`.** La oferta no agrega un segundo precio que cada lector tenga que calcular. Un job cambia `price` y `compare_at_price` al empezar y los regresa al terminar. Así el carrito, `place_order`, el listado, el orden por precio, los filtros, el JSON-LD y Mercado Pago no cambian, y el snapshot del pedido sigue guardando lo que se cobró.
2. **`variant_price_schedules`** (tabla de tienda): `store_id NOT NULL`, RLS forzado con `products.read`, `prevent_tenant_change` y FK compuestas a la variante.
   - Columnas: `sale_price bigint`, `starts_at`, `ends_at` y estado (`scheduled → active → ended`, o `cancelled`).
   - Al empezar guarda el precio y el «precio antes» que tenía la variante, para regresarlos al final.
   - Reglas: `0 < sale_price < precio actual`; `ends_at > starts_at`; duración máxima de 90 días; empieza dentro del próximo año.
   - Una sola oferta programada o activa por variante a la vez; dos ofertas que se enciman se rechazan.
3. **Job `catalog.apply_sales`** cada minuto, encolado por `system.enqueue_maintenance` como la publicación programada.
   - **Al empezar:** `compare_at_price` = precio actual y `price` = precio de oferta. La oferta se muestra como hoy, con el «precio antes» tachado y el filtro «Ofertas».
   - **Al terminar:** si el precio sigue siendo el de la oferta, regresa el precio y el «precio antes» originales.
   - **Si la dueña cambió el precio a mano durante la oferta,** el job no lo toca, la marca `ended` con el motivo `price_changed` y avisa en el historial. Nunca se pisa una decisión posterior de la dueña.
   - **Tienda suspendida:** las ofertas no empiezan. Si una ya está activa, termina igual, para que nunca se quede un precio rebajado.
   - Todo se audita con la misma acción de precios (`product.prices_updated`, con `metadata.scheduled`), así que aparece en el historial del producto.
4. **Carrito y pago, sin cambios.** El carrito ya no guarda precios. Si la oferta empieza o termina mientras alguien paga, `place_order` responde `price_changed` con el `expected_total` actual y el comprador ve el precio nuevo antes de pagar.
5. **Panel:**
   - En la ficha, «Programar oferta» por presentación (precio fijo) o para todo el producto (porcentaje, al centavo o al peso, con vista previa como en la tanda 4).
   - Fechas en la zona horaria de la tienda.
   - Lista de ofertas programadas y activas, con «Cancelar». Cancelar una oferta activa regresa el precio al momento.
   - Desde el listado de productos, oferta en bloque para los seleccionados.
6. **Tienda:** la ficha dice «Oferta válida hasta el 31 de octubre». La Ley Federal de Protección al Consumidor pide informar la vigencia de las ofertas y promociones (conviene confirmarlo con su asesor). No hay contadores regresivos ni urgencia inventada.

**Precisión de la hora.** En producción el cron corre cada minuto, así que la oferta empieza y termina con hasta un minuto de diferencia. En staging (plan Hobby de Vercel) el cron corre una vez al día: ahí las fechas solo se pueden probar con la ejecución manual del job.

**Alternativas descartadas.**

- (a) **Calcular el precio vigente al leer** (`price` o `sale_price` según la hora): es exacto al segundo, pero obliga a cambiar todos los lectores del precio y los índices de orden y filtro. Una sola lectura olvidada cobraría un precio distinto del mostrado.
- (b) **Usar cupones o descuentos automáticos:** son otro contrato (`discount_invalid`, asignación por línea en el snapshot), no muestran el «precio antes» en el listado y no entran en el filtro «Ofertas».
- (c) **Dejarlo manual:** es justo lo que la dueña pidió evitar.

**Consecuencias.**

- Alcance: 1 tabla, 1 job y unas 4 RPC (`catalog_schedule_sale`, `catalog_cancel_sale`, `catalog_list_sales` y la versión en bloque), más `system.apply_price_schedules`.
- Pruebas necesarias:
  - pgTAP de inicio y fin, de la restauración, del cambio manual durante la oferta, de las ofertas encimadas, de la tienda suspendida, del aislamiento entre tiendas y de los permisos (`products.update`);
  - integración del job y de `price_changed` en el checkout;
  - E2E de programar y cancelar.
- Esfuerzo estimado: M.

**Decisión del propietario (2026-10-18):** aprobó el enfoque tal como está, con el límite de 90 días y la vigencia en la ficha.

**Implementación (`20261018003000_scheduled_sale_prices.sql`):**

- Varias ofertas por presentación, siempre que no se encimen (por ejemplo, un fin de semana y luego el Buen Fin).
- Si el inicio es «ahora», la oferta empieza en la misma transacción, sin esperar al cron. Esto también sirve en staging, donde el cron es diario.
- El descuento se calcula sobre el precio regular. Si la presentación ya tiene una oferta activa, se usa el precio que regresará al terminar.
- Duplicar un producto durante una oferta copia el precio regular.
- El job (`catalog.apply_sales`, que llama a `system.apply_price_schedules`) procesa en lotes de 200 hasta vaciar lo pendiente.
- Pruebas: pgTAP `77_scheduled_sales`, integración del checkout con `price_changed` (`checkout-concurrency`), unitarias del job y E2E `scheduled-sales`.

### ADR-031 — Contraseña del panel como alternativa al código por email · **aprobado por el propietario el 2026-10-18**

**Contexto.** El acceso del staff (GATE0 §7.2) era código por email → TOTP → AAL2. En la vista previa los códigos no llegaban, porque el correo estaba apagado. El propietario pidió entrar sin depender del correo. Entrar solo con el email dejaría la tienda abierta a cualquiera que lo conozca, así que se descartó. Cambiar cómo se inicia sesión toca un contrato crítico (AuthorizationContext, `aal`): por eso es un ADR.

**Decisión.**

1. **Primer paso alternativo:** el staff puede entrar con **email + contraseña** (`/ingresar/contrasena`) en lugar del código por email. La sesión queda en `aal1` y el **TOTP sigue siendo obligatorio**: sin él no hay panel. La base exige AAL2 como antes.
2. **La contraseña solo se crea con la sesión completa (AAL2)** en `/seguridad/contrasena`, con enlace «Contraseña» en el encabezado del panel.
   - Requisitos: de 12 a 72 bytes, confirmación y que no contenga el email.
   - Supabase Auth guarda el hash; la app nunca la registra.
3. **Mismo mensaje** para un email sin cuenta y para una contraseña incorrecta. **Límite propio de intentos** (`system.take_staff_login_attempt`, migración `20261018003100`): 10 por email y 30 por IP cada 15 minutos, con evento `auth.password_rate_limited`. Los límites de Supabase Auth son por la IP del servidor, compartida por todos los inicios de sesión; el hallazgo es de la revisión de seguridad independiente.
4. **Eventos de seguridad:** `auth.login_failed` con `reason: invalid_password`, `auth.login_succeeded` con `method: password` y el nuevo `auth.password_set` (warning).
5. **Sin «olvidé mi contraseña» por correo:** quien la olvida entra con el código por email y crea otra.

**Alternativas descartadas.** (a) Entrar solo con el email. (b) Desactivar la 2FA. (c) Enlaces mágicos permanentes. Las tres dejan el panel abierto a quien conozca o intercepte el correo.

**Consecuencias.**

- Pruebas: pgTAP `78_staff_password_attempts` y E2E `password-login`, que cubre los requisitos, la creación con AAL2, el error genérico, que la contraseña sin TOTP no da acceso y el evento registrado.
- Acción recomendada en Supabase alojado: subir la longitud mínima de contraseña a 12 (Authentication → Providers → Email) y, con el plan Pro, activar la protección contra contraseñas filtradas.
- Mismo día, a pedido del propietario: en la vista previa, *almanzaangel164@gmail.com* pasó a ser el dueño de la organización de la tienda `demo`. El usuario de demostración quedó suspendido, con auditoría `organization.ownership_transferred`.

### ADR-032 — Vista previa privada de los productos en borrador · **aprobado por el propietario el 2026-10-18**

**Contexto.** Mientras el asesor regulatorio no revise el perfil de suplementos de México, los productos de la tienda se quedan en borrador: el validador no deja publicarlos. La vista previa mostraba el tema y la portada del borrador, pero sin productos, así que la dueña no podía ver su tienda real ni juzgar el diseño. Mostrar productos no publicados cambia qué lee la tienda pública (el catálogo, contrato crítico de GATE0 §43): por eso es un ADR.

**Decisión.**

1. **Solo en la vista previa de una tienda.** El servidor verifica la firma del proxy (la cookie de vista previa de ESA tienda) y abre una transacción del gateway con `set_config('pruva.preview_store', <tienda>, true)`. Es local a la transacción: se descarta al terminar y nunca queda en una conexión del pool. Sin esa marca, todo sigue igual que antes.
2. **Qué incluye.** Con la marca, `app.visible_product_statuses` devuelve `active` y `draft`, y las lecturas del catálogo de esa tienda incluyen sus borradores:
   - listados, filtros, «Ofertas», buscador y sugerencias, y la portada (`app.listing_products`, `storefront.list_products`);
   - ficha, ficha sanitaria, atributos y relacionados;
   - menú (marcas y ofertas) y directorio de marcas.
     Archivados y borrados nunca se muestran.
3. **Marcados y sin compra.** Cada tarjeta y cada ficha llevan `unpublished`. La tienda muestra «Sin publicar» y, en lugar de los botones de compra, el aviso «Solo tú ves este producto en la vista previa. Tus clientes no lo ven ni lo pueden comprar hasta que lo publiques desde el panel.» Tampoco hay JSON-LD de producto.
   El carrito, el pedido, «Agregar» desde la tarjeta (`card_variants`), las opiniones y el sitemap siguen pidiendo productos activos y no leen la marca: un borrador nunca se compra, ni con la cookie.
4. **Nunca en la caché pública.** En la vista previa las lecturas del catálogo no pasan por `unstable_cache`. La marca solo la pone `preview-reads.ts`; una prueba estática lo verifica.
5. **Quién la ve.** Quien puede abrir la vista previa: el permiso de apariencia y, desde este ADR, también `products.read`. Los roles del sistema que tienen apariencia (dueña, administración y marketing) ya lo tenían. Un rol personalizado con apariencia pero sin productos pierde la vista previa.
6. **Panel.** La ficha de un producto en borrador tiene «Ver en la vista previa (solo tú)». Abre la tienda directo en ese producto con `ruta`, que solo acepta rutas internas: letras minúsculas, números, guiones y diagonales; cualquier otra cosa lleva al inicio.
7. **Orden.** Los borradores no tienen fecha de publicación. En «Más recientes» se ordenan por su fecha de creación: el cursor de páginas no se rompe y los activos no cambian, porque siempre tienen fecha (constraint `products_active_was_published`).

**Alternativas descartadas.**

- (a) **Publicar sin el validador:** saltarse el cumplimiento.
- (b) **Funciones `*_preview` duplicadas** (lista, ficha, relacionados…): dos copias de cada lectura que se separarían con el tiempo.
- (c) **Un parámetro `p_preview` en cada función:** cambia firmas usadas en muchos lugares por lo mismo que hace la marca transaccional.

**Consecuencias.**

- Migración `20261018003300_preview_drafts.sql` (helper y ocho lecturas redefinidas con los mismos cuerpos, más la marca).
- Pruebas:
  - pgTAP `80_preview_drafts` (28): sin marca, con marca, nunca en el carrito ni en «Agregar» ni en el sitemap, sin cruzar tiendas, tienda suspendida, marca ajena o vacía, y privilegios;
  - unitarias de la tarjeta, de la ruta segura y de la marca local;
  - E2E `preview-drafts`: cliente sin borrador, la dueña lo ve marcado y sin botones desde el panel, nada llega a la caché pública y al salir desaparece.
- Precisión sobre el criterio de cierre de la Fase 0 del plan («agregas uno al carrito desde la tarjeta»): con este ADR un borrador no se puede agregar. «Agregar» funciona con los productos publicados. Probarlo con un borrador requeriría cambiar el contrato del carrito, que queda fuera de este ADR.

**Decisión del propietario (2026-10-18).** Con «apruebo, empieza con la fase 0» aprobó el plan para la tienda premium, cuya Fase 0 incluye este ADR. Se tomó como aprobación del ADR-032 tal como se le propuso: «solo tú ves los productos en borrador, marcados “sin publicar”, sin poder comprarse». Puede revertirse: basta con quitar la marca en `preview-reads.ts`, sin migración.

## 18. Carga eficiente de catálogo e imágenes (2026-10-19)

Pedido del propietario: «que sea más rápida la carga de productos e imágenes y que se puedan subir por volumen».

**Hallazgo.** En la vista previa la cola de jobs solo corre con el cron diario de Vercel Hobby (no hay pg_cron): las imágenes subidas y las importaciones confirmadas esperaban hasta 24 h. Además, la ficha subía las fotos una por una, a tamaño completo y como mucho 10.

- **D-LOTE-01 — Procesar la cola al terminar la acción.** Al finalizar una imagen o confirmar una importación, `processQueueSoon` (`src/server/jobs/run-now.ts`) corre una pasada del runner con `after()` de Next, con los mismos límites que `/api/jobs/run` (que ahora comparte `runQueuedJobs`). No cambia el contrato de jobs (§43): el encolado sigue siendo transaccional y los handlers idempotentes; el reclamo usa `FOR UPDATE SKIP LOCKED`, así que varias pasadas a la vez no duplican trabajo. El cron (y pg_cron cuando exista) sigue como respaldo; un fallo de la pasada inmediata solo se registra.
- **D-LOTE-02 — Fotos aligeradas en el navegador.** Antes de subir, cada foto se reduce a 2400 px de lado mayor en WebP (calidad 0.86); si no conviene o el navegador no puede, se sube el original. El servidor sigue siendo la autoridad: re-codifica, valida y quita metadatos (§25.3). Se aceptan originales de hasta 40 MB porque el límite de 10 MB se aplica al archivo ya aligerado.
- **D-LOTE-03 — Subida en paralelo con orden estable.** Hasta 4 fotos a la vez. La posición la asigna la base al reservar, así que las reservas de un mismo producto se piden en el orden de la lista. El tope de 50 subidas pendientes por tienda (contra abuso) se respeta: si se alcanza, el navegador espera 5 s y reintenta (máximo 12 veces).
- **D-LOTE-04 — Subida en lote por nombre de archivo.** Productos → Importar → Imágenes: cada archivo va al producto cuyo SKU (de cualquier presentación) o nombre corto coincide, sin distinguir mayúsculas; `-2`, `_2` o ` 2` al final indican el orden. Se prueba primero el nombre completo para no confundir un SKU que termina en número. Un SKU repetido en varios productos no se asigna. Vista previa antes de subir; las fotos se agregan a las existentes. Hasta 500 por tanda. Mismo permiso que la ficha (`products.update`) y mismo camino de subida: sin migraciones.
- **D-LOTE-05 — Retomar la cola desde las pantallas que la esperan.** La lista y el detalle de una importación «Importando» y la ficha con fotos «Procesando» llaman a `resumeQueue`, que lanza una pasada del runner como mucho cada 10 s por instancia. Destraba lo encolado antes de D-LOTE-01 (en la vista previa había importaciones y fotos esperando desde el 19/10 y revisiones desde el 16/10) y cualquier arranque inmediato que se haya perdido, sin depender del cron.
- **D-LOTE-06 — Pantalla de error propia y CSP.** El panel, la consola y el acceso tienen `error.tsx` en español con «Reintentar» y el código de referencia (digest), en lugar de la página genérica en inglés. La región de avisos (Radix Toast) se monta solo en el cliente porque su atributo `style` del HTML del servidor lo bloquea la CSP; el select nativo oculto de Radix Select se oculta también desde la hoja de estilos (la CSP sigue sin `unsafe-inline`; quedan avisos en consola de esos atributos, sin efecto visible).

## 19. Panel que no falla en silencio — bloque A del plan del panel (2026-10-20)

Pedido del propietario: «hacer el panel mucho más funcional y eficiente, que no falle para nada». En la vista previa, las 5 fotos subidas fallaban sin aviso («SUPABASE_SERVICE_ROLE_KEY no configurada») y una importación se confirmó dos veces (la segunda falló con «ya existe un producto con ese handle»).

- **D-PANEL-01 — La configuración que falta se dice en el panel.** `src/server/system/health.ts` revisa solo si existen la clave de Storage Admin y un proveedor de correo real (nunca imprime valores) y devuelve, en palabras de la dueña, qué no funciona, a quién afecta y cómo resolverlo. Sin la clave, la ficha y la subida en lote muestran el aviso, dejan de consultar el estado cada pocos segundos y la foto dice «En espera de configuración del servidor». Una foto pendiente más de 10 min dice que tarda más de lo normal.
- **D-PANEL-02 — Estado del sistema en Inicio.** Con `store.update`: avisos de configuración, fotos en proceso e importaciones en curso (con enlace), o «Todo funciona». Si hay trabajo en espera, la pantalla retoma la cola (D-LOTE-05). Conteos con RLS del usuario, sin datos nuevos.
- **D-PANEL-03 — Sin confirmaciones dobles de importación.** Si un archivo con el mismo nombre se está importando (últimas 24 h), la vista previa oculta «Confirmar» y explica por qué; si ya se importó, avisa con la fecha en la zona de la tienda pero deja confirmar (puede ser otra versión). Si falla por handle existente, sugiere el modo «Crear los nuevos y actualizar los existentes». Sin migración; la base sigue siendo la autoridad (la confirmación repetida sigue fallando sin cambiar nada).
- **D-PANEL-04 — Recorrido de pantallas como prueba fija.** `tests/e2e/panel-smoke.spec.ts` crea una tienda nueva, abre todas las pantallas alcanzables del panel (hasta 160) y falla ante HTTP 5xx, página de error, excepción o error de consola. Solo se excluye el aviso conocido de estilos en línea de Radix bajo la CSP (D-LOTE-06); descargas CSV y salir no son pantallas.
- **D-PANEL-05 — Foto de cada sabor desde la subida en lote.** Si el archivo se llama exactamente como el SKU de una presentación de un producto con varias (`GC-001.jpg`), además de ir al producto queda como la foto de ese sabor: el navegador pide la asignación cada 3 s mientras se optimiza (como mucho 3 min) con `catalog_set_variant_image`, que solo acepta fotos listas del mismo producto. Con número de foto (`GC-001-2.jpg`), por nombre corto o con una sola presentación, solo va al producto. Si no se alcanza a asignar, el aviso indica dónde elegirla en la ficha. Sin migración: se descartó guardar la intención en la base (columna nueva) porque la asignación diferida desde la ficha ya existe.
- **D-PANEL-06 — Errores de importación por columna.** La vista previa resume las filas con error por columna (`sku (12 filas), price (3 filas)`) para corregir el archivo de una pasada, y en modo «Solo crear» con handles ya existentes sugiere el modo «Crear los nuevos y actualizar los existentes».
- **D-PANEL-07 — Publicar los productos nuevos completos de una vez.** En Productos → Revisión, con `products.publish`, un botón intenta publicar hasta 100 borradores que nunca se han publicado y no tienen fecha programada. La base valida cada uno (`catalog_publish_product`); solo un `validation_failed` deja el producto en borrador, cualquier otro error detiene la tanda y se informa. Se descartó «todos los borradores»: un producto pausado también es borrador (conserva `published_at`) y la dueña lo pausó a propósito.
- **D-PANEL-08 — Pedidos por surtir primero.** Pedidos tiene los filtros «Por surtir» (pagados con envío pendiente, igual que el contador de Inicio, del más antiguo al más nuevo) y «Requieren atención». En Inicio, «X por surtir» lleva a ese filtro (antes llevaba a «Pagados», que mezcla los ya enviados) y «necesitan atención» enlaza a los suyos.
- **D-PANEL-09 — Paquetería sugerida al registrar un envío.** El campo sugiere las paqueterías comunes en México (sigue aceptando cualquier texto). No se genera el enlace de rastreo automáticamente: los formatos de URL de cada paquetería no se pueden verificar desde aquí y un enlace roto confunde al cliente.
- **D-PANEL-10 — Sin la clave de Storage no se gastan los intentos de las fotos.** En la vista previa, cada pasada de la cola reclamaba las fotos en espera y fallaba («SUPABASE_SERVICE_ROLE_KEY no configurada»), gastando uno de sus 5 intentos; al agotarse quedarían muertas y la clave de deduplicación impediría reencolarlas sin tocar la base. Mientras falte la clave, la ficha y el Inicio no retoman la cola por fotos (sí por importaciones) y la subida no lanza la pasada inmediata. Solución completa propuesta, pendiente de aprobación por ser migración: una función `system.postpone_job` que devuelva el job a la cola más tarde sin gastar intento.
- **Revisión adversarial del bloque (20/10).** Corregido: «Publicar los completos» revisa hasta 300 productos nuevos por clic (antes los primeros 100 incompletos podían tapar a los completos) e informa cuántos alcanzó a publicar si un error detiene la tanda; la asignación de foto por sabor comprueba el error de lectura y, si la sesión vence o falta permiso, deja de reintentar y lo dice; se avisa antes de cerrar la pestaña mientras se asignan.

## 20. Misión panel — Fase 1: alta de productos sin fricción (2026-10-20)

Pedido del propietario: «que una dueña sin conocimientos técnicos monte y opere su tienda sola, rápido y desde el celular». Auditoría de partida en `docs/plan/AUDITORIA-PANEL.md`.

- **D-F1-01 — Alta rápida por defecto; el editor completo a un clic.** «Agregar producto» abre un formulario corto: tipo (suplemento, ropa u otro), nombre, precio, existencias y fotos; lo demás se pliega en «Más datos». Crea un producto de una presentación por el mismo contrato que el editor (`productInputSchema` → `catalog_upsert_product`); las existencias iniciales van por `inventory_adjust` con clave de idempotencia y las fotos por el camino de siempre (§25.3). Sin migración ni contrato nuevo. El editor completo sigue en `?completo=1` para crear con sabores, tallas o tamaños. Se descartó rehacer el editor de 700 líneas: lo usan la edición y varias pruebas, y el alta corta resuelve el 80 % de los casos.
- **D-F1-02 — Sugerencias sin inventar.** Marca y categoría se proponen desde el nombre solo si coinciden con las que ya existen en la tienda (`src/lib/catalog/suggest.ts`, puro y probado); la dueña puede cambiarlas. El contenido neto sugiere los ya capturados. La plantilla por defecto es «Suplemento» si la tienda ya captura contenido neto.
- **D-F1-03 — Borrador en el dispositivo.** Lo escrito se guarda en `localStorage` de ese navegador (las fotos no: el navegador no lo permite) y se ofrece «Recuperarlo» al volver. Es una comodidad por dispositivo; el borrador real del producto sigue siendo el estado `draft` en la base.
- **D-F1-04 — Lo que falta para publicar, a la vista.** La ficha de un producto sin publicar muestra «Para publicarlo te falta:» con los bloqueos que ya calcula la base (`catalog_validate_product`, incluida la ficha sanitaria), antes de pulsar «Publicar». Antes solo aparecían al intentarlo.
- **D-F1-05 — Importación en tres pasos y en español.** Plantilla primero, cómo llenarla en palabras simples y la subida; el detalle de columnas queda plegado. El archivo acepta valores en español además de los de la plantilla (`activo`, `borrador`, `archivado`, `sí/no`, `suplemento`, `ninguno`, `continuar`, `detener`): cambio aditivo en el analizador, sin tocar la base ni el formato de exportación. Los errores por fila nombran la columna en español y conservan su nombre técnico para encontrarla en el archivo. Desde la vista previa con errores se sube el archivo corregido con el mismo modo («corregir y reintentar»).
- **D-F1-06 — Porciones sugeridas y lo opcional plegado en el editor.** Al escribir un contenido neto ya capturado en la tienda, el alta rápida propone las porciones más comunes para ese contenido (si el campo está vacío). En el editor completo, «Cómo aparece en Google» (SEO) queda plegado y se abre solo si ya tiene datos o un error.

## 21. Misión panel — Fase 2: tienda y diseño (2026-10-20)

- **D-F2-01 — Publicar la tienda publica su marca.** La primera vez que se publica una tienda, si quien la publica puede editar la apariencia y hay un borrador de tema, se publica con `appearance_publish_theme` (misma validación de contraste y referencias). Antes, los colores elegidos en «Configurar tienda» quedaban en borrador y la tienda salía con los anteriores (auditoría, fallo 1). Un relanzamiento tras pausar no toca la apariencia. Si la marca no pasa la validación, la tienda se publica igual y el mensaje dice que revise la marca en Apariencia. Son dos llamadas a funciones existentes, sin cambiar `stores_launch`.
- **D-F2-02 — Un solo formulario de marca.** «Configurar tienda» usa el mismo `BrandForm` de Apariencia (estilos de un clic, colores, tipografía y botones) en lugar de un formulario propio; se eliminan `BrandingForm` y `saveBranding`. El formulario suma la vista previa en vivo que tenía el asistente, los mensajes de contraste específicos y no deja guardar con contraste insuficiente (la base sigue validando ≥ 4.5:1).
- **D-F2-03 — Lanzamiento claro.** Barra de progreso «N de 4 pasos listos»; si se intenta publicar con pendientes, el error los enumera; el pendiente del perfil sanitario lleva a Ajustes → Cumplimiento (antes a Contenido, fallo 2).
- **D-F2-04 — Dominio: guía sin automatizar.** Ajustes → Dominio muestra las direcciones reales de la tienda con su estado y los pasos para usar un dominio propio. Conectarlo desde el panel (verificación DNS, proveedor) espera la aprobación del ADR E16; mientras tanto lo hace la plataforma. No se inventan registros DNS.

## 22. Misión panel — Fase 3: operación diaria (2026-10-20)

- **D-F3-01 — Inicio con lo de hoy primero.** El estado de la tienda y el rol pasan a una línea discreta; si la tienda no está publicada, un aviso dice cuántos pasos faltan y lleva a terminarla; acciones rápidas según permisos (agregar producto, pedidos por surtir, importar, cambiar diseño). «Estado del sistema» va arriba solo si hay algo que atender; si todo funciona, al final.
- **D-F3-02 — Surtir varios pedidos a la vez.** En «Por surtir», con `orders.fulfill`, se eligen pedidos y se surten todas sus unidades pendientes sin guía (entrega local o recolección), con confirmación explícita. Cada pedido pasa por `orders_fulfill` con una clave derivada de la del clic (repetir no surte dos veces); lo que la base rechaza se cuenta y no detiene a los demás. Hasta 50 por tanda.
- **D-F3-03 — Búsqueda global.** Productos (nombre o SKU), pedidos (número) y clientes (nombre o email, solo con `customers.pii.read`) desde cualquier pantalla; la tecla «/» la enfoca. Es una acción del servidor (POST), no una URL: un email buscado no queda en registros ni en el historial (APP-L8).
- **D-F3-04 — Avisos dentro del panel.** Botón «Avisos» con lo que requiere acción: pedidos que requieren atención y configuración que falta (urgentes), pedidos por surtir y opiniones por revisar. Se piden después de cargar la página y al cambiar de pantalla, para no hacerla más lenta.
- **D-F3-05 — Landmark principal y cabecera táctil.** El panel envuelve su contenido en `<main>` (axe marcaba 126 pantallas) y «Contraseña» y «Salir» miden 44 px.
- **Lotes y caducidad:** no existen en el esquema; la misión los pide «si ya existen», así que no se crean.

## 23. Misión panel — Fase 4: pulido, celular y rendimiento (2026-10-20)

- **D-F4-01 — Menú agrupado.** Las 17 entradas sueltas pasan a 5 grupos: sin título (Inicio, Configurar tienda), Vender, Catálogo, Tienda en línea y Ajustes. En el celular se ven siempre Inicio, Pedidos y Productos, y «Menú» abre el resto (`aria-expanded`, se cierra al elegir). Los permisos de cada entrada no cambian.
- **D-F4-02 — 44 px en el celular.** `Button`, `Input`, `Select`, `linkButton` y `nativeControl` miden 44 px bajo 768 px y conservan 32 o 36 px en escritorio (`md:`). Las clases se concatenan sin fusionar (`cn`), así que quien antes forzaba `h-11` ahora pide `md:h-11` solo si también lo quiere en escritorio.
- **D-F4-03 — Sin esqueleto de página.** Se probó un `loading.tsx` para todo el panel. Con él, Lighthouse de la ficha bajó de 96–98 a 89–94: el título llega en streaming y cuenta como pintado tarde. Se sustituye por un indicador de carga en la entrada del menú elegida (`useLinkStatus`), que da la misma señal al navegar sin tocar la carga inicial. `Skeleton` se usa en «Avisos».
- **D-F4-04 — Lo que no se hizo.** No se paginaron Proveedores ni Descuentos: con los volúmenes de una tienda (decenas) no cambia nada medible, y un tope sin paginación escondería datos. De los 5 `Feedback` locales (E4), el de Contenido era idéntico y ahora usa `FormFeedback`. Los otros 4 se quedan porque hacen algo distinto: Configurar tienda y Catálogo ocultan el error general cuando ya se ve junto al campo; Ofertas lo une con los errores de campo; Inventario usa texto más pequeño dentro de tablas.
- **D-F4-05 — Rendimiento sin quitar funciones.**
  - **La ficha** hace todas sus lecturas en una sola ronda: antes eran tres.
  - **Constantes del tema** (`FONT_KEYS`, `PAYMENT_METHODS`, `MAX_*`) pasan a `src/lib/theme/constants.ts`, sin Zod, y `schema.ts` las reexporta. Los formularios de Apariencia y Configurar tienda ya no cargan el esquema en el navegador: 278 → 186 KB de JS.
  - **44 px también en los controles escritos a mano:** 17 selectores, campos y botones con `h-9`, y las pestañas `<summary>`.
  - **Casillas:** 24 px en el celular (`[data-panel]`); es el mínimo de WCAG 2.5.8.
  - **Regiones de búsqueda** con nombre propio.

## 24. Catálogos grandes con fotos (2026-10-20)

- **D-CAT-01 — Archivos de Shopify y Tiendanube se importan tal cual.**
  - **Cómo funciona:** al subir el CSV, `src/lib/imports/platforms.ts` reconoce el formato por sus encabezados y lo traduce, fila por fila, a las columnas de PRUVA. Después pasa por el mismo `planProductImport` y la misma validación en la base. El formato propio no cambia.
  - **Se traduce:** nombre, descripción, marca, etiquetas, hasta 3 opciones, SKU, código de barras, precio, precio anterior, costo, existencias, política sin existencias, envío, peso, medidas, estado y SEO.
    - **Shopify:** las filas que solo traen una foto extra se descartan. «Default Title» es un producto sin opciones. Existencias negativas pasan a 0. Sin «Status», «Published» decide el estado.
    - **Tiendanube:** si «Precio promocional» es menor, es el precio de venta y «Precio» queda como precio anterior. kg pasa a g y cm a mm. «Mostrar en tienda» decide el estado. «Stock» vacío no toca las existencias.
  - **No se traducen:** las categorías (en PRUVA deben existir antes, así que cada fila daría error; se asignan en bloque). Tampoco las URLs de fotos (T-08); se cuentan y se avisan.
  - **Codificación:** si el archivo no es UTF-8 se lee como Windows-1252, que es como guarda Excel en México.
  - **Sin migración ni dependencias nuevas.** Si hay más de 50 columnas ignoradas, se guardan las primeras 50, que es el tope de la base.
- **D-CAT-02 — Una carpeta por producto.** En Productos → Importar → Imágenes se puede elegir o arrastrar una carpeta completa.
  - Si el nombre de la foto no dice a qué producto va, decide la carpeta que la contiene: SKU, nombre corto o nombre del producto, sin distinguir mayúsculas ni acentos.
  - El orden es el natural de los nombres de archivo (2 antes que 10). El nombre del archivo manda sobre la carpeta.
  - Por carpeta nunca se asigna la foto de un sabor; eso sigue requiriendo el SKU exacto (D-PANEL-05).
  - El nombre del producto también vale en el nombre del archivo. Dos productos con el mismo nombre no se adivinan.
  - Hasta 2 000 fotos por tanda (antes 500); la tabla muestra las primeras 300. La subida conserva sus límites (4 a la vez, espera si hay muchas en proceso: D-LOTE-03).
- **D-CAT-03 — Del CSV a las fotos.**
  - Al terminar una importación, el panel ofrece «Subir las fotos de todos los productos».
  - Si el archivo vino de otra plataforma, la vista previa dice qué se tradujo y cuántos productos traían fotos como enlace.

### ADR-033 — Traer las fotos desde los enlaces del archivo · **aprobado por el propietario el 2026-10-20**

**Contexto.**

- Las tiendas que vienen de Shopify (y de otras plataformas) tienen sus fotos publicadas en internet, y su CSV trae el enlace de cada una («Image Src», «Variant Image»).
- Hoy hay que descargarlas a la computadora y subirlas por carpeta.
- GATE0 (amenaza T-08, SSRF) prohíbe en el MVP que el servidor descargue URLs de imágenes al importar. Lo deja para después con estos controles: DNS validado, bloqueo de rangos privados y de metadatos, solo `https`, límite de tiempo y de tamaño.

**Propuesta.**

1. **Tarea nueva en la cola** (`media.fetch_remote`), creada al confirmar una importación con columnas de imagen. Cada foto se reserva como un `media` pendiente del producto, igual que una subida.
2. **El worker descarga** con estos controles:
   - solo `https` y solo el puerto 443;
   - resuelve el DNS y rechaza IPs privadas, de loopback, link-local, de metadatos (169.254.169.254) y de la red de la plataforma;
   - conecta a la IP ya validada, para que el DNS no pueda cambiarse entre la validación y la conexión;
   - sin redirecciones a otros hosts y como mucho 3 saltos;
   - 10 s de tiempo y 15 MB como máximo;
   - el tipo se valida por el contenido, no por la cabecera.
3. **Después, el mismo camino de siempre:** el original va al bucket privado `store-uploads` y el worker actual lo recodifica, valida y publica. Ningún byte remoto queda servible sin pasar por ese worker.
4. **Límites.** Hasta 10 fotos por producto y 5 000 por importación, contra la cuota `storage_mb`. Los errores se muestran por fila («la foto 2 no se pudo descargar: no es una imagen»).

**Requiere:**

- una migración (tipo de job, columna de URL de origen en las filas de importación y RPC de reserva);
- pgTAP;
- pruebas de denegación de IPs privadas y de redirecciones (T-08);
- E2E con un servidor de imágenes local.

Cambia un contrato crítico (§25, T-08), por eso necesita tu aprobación antes de escribir código.

**Alternativa sin ADR (lo implementado hoy):** descargar las fotos una vez a la computadora y subirlas por carpeta (D-CAT-02).

**Decisión del propietario (2026-10-20).** «Sí, apruébalo». Se implementó así (diferencias con la propuesta, en negritas):

- **Columna nueva `image_urls`** en la plantilla y en el formato propio: hasta 10 enlaces separados por `|`, en la primera fila del producto. Shopify llena la columna con «Image Src» y «Variant Image», incluidas las filas de solo foto.
- **Validación en dos lugares.** En el servidor: solo https, sin usuario, ≤ 2 000 caracteres y ≤ 10. En la base, `imports_create` lo vuelve a exigir y pide `products.update`, que es el permiso de medios de producto.
- **Reserva en la misma transacción que la importación.** `system.import_queue_remote_images` corre dentro del job `import.commit`: si la importación falla, no queda ninguna foto reservada. No duplica: hay un índice único por (producto, enlace) vivo. Como máximo 5 000 fotos por importación, y anota `remote_images` en los totales.
- **Descarga** con `src/server/media/remote-fetch.ts`, sin dependencias nuevas:
  - solo https al puerto 443;
  - si cualquier IP del DNS es privada, de loopback, link-local, de metadatos, multicast o reservada, se rechaza; incluye IPv4 mapeado en IPv6, NAT64, 6to4 y Teredo;
  - conecta a la IP ya validada;
  - redirecciones solo al mismo host, como mucho 3;
  - **10 s de tiempo y 10 MB** (el máximo de una foto de producto, en vez de 15);
  - el tipo se toma de los magic bytes;
  - el enlace no se registra en los logs porque puede llevar una firma.
- **Después, el camino de siempre:** el original va a `store-uploads` y luego a `media.process`.
- **Ruta inmutable.** **La ruta se reserva como `original.jpg` y no cambia** (`media_immutable`); el tipo real se fija al subir. La cuota `storage_mb` se comprueba al conocer el tamaño.
- **Errores y reintentos:**
  - `fetch_blocked`, `fetch_not_found`, `fetch_too_large`, `unsupported_format` y `quota_exceeded` se rechazan sin reintentar, con su mensaje en la ficha;
  - red, tiempo, 429 y 5xx se reintentan hasta 5 veces.
- **Migración:** `20261020000100_remote_images.sql`.
- **Pruebas:**
  - pgTAP `81_remote_images` (21);
  - unitarias `remote-fetch` (38: rangos, DNS mezclado, formas de escribir 127.0.0.1, esquema, puerto, credenciales, redirecciones, tamaño, tiempo y códigos HTTP) y `platforms` (17);
  - integración `remote-images` (5: tipo real con cabecera engañosa, bloqueada, SVG, reintento y borrada);
  - E2E `imports`: Shopify con 2 fotos reservadas.
- **Despliegue:** la migración debe aplicarse en staging **antes** de publicar el código, porque el job `import.commit` llama a la función nueva.

## 25. Estudio de tiendas: diseñar y operar una tienda nueva desde el panel (2026-10-20)

Misión del propietario del 2026-10-20: crear, personalizar y lanzar una tienda real desde el panel sin tocar código. El tema v1 es un contrato crítico (GATE0 §43, «StoreConfiguration / Theme schema v1»), igual que el cálculo del carrito. Lo que lo cambia va en los ADR de abajo y **no se empieza sin aprobación**. Lo que no lo cambia (auditoría, correcciones, rol de diseño, redirecciones, campos de categoría que ya existen en la base, manejo de errores) se hace sin esperar.

### ADR-034 — Estudio de diseño: tema v2, bloques, páginas por bloques, versiones y plantillas por giro · **aprobado por el propietario el 2026-10-20 (completo, con video)**

**Contexto.** El tema v1 (§20.2) es un objeto estricto validado igual en Zod y en SQL (`app.theme_settings_valid`, `app.home_sections_valid`, pruebas de paridad). Tiene 5 colores, 2 fuentes de una lista de 10, esquinas y estilo de botón, encabezado con un anuncio sin vigencia, pie, redes, SEO y contacto. La portada admite hasta 12 secciones de 8 tipos y es la única página por bloques. No hay favicon propio, historial de versiones ni plantillas.

**Propuesta.**

1. **Tema v2, solo aditivo.** Todo documento v1 es un v2 válido. El migrador v1 → v2 es la identidad: función pura con pruebas. `store_themes.theme_version` pasa a 2 en el primer guardado. Campos nuevos:
   - `favicon_media_id`: imagen cuadrada (§20.2 ya lo prevé). Sin ella, sigue el monograma.
   - `shape.shadow` ∈ {none, soft, strong} y `shape.density` ∈ {compact, comfortable, spacious}.
   - `header.announcement.starts_at` / `ends_at`: se evalúan al mostrar, en la zona horaria de la tienda.
   - `header.quick_links`: ≤ 4 accesos rápidos en el celular, con enlaces validados como hoy.
   - `product_page` y `listing`: opciones de presentación (galería, precio por porción visible, relacionados, barra fija de compra, columnas en el celular).
     - Ninguna opción oculta precios, leyendas sanitarias ni textos obligatorios.
     - El precio sigue saliendo del servidor.
   - La lista de fuentes sigue en ≤ 10 autoalojadas (§20.2).
   - El contraste sigue bloqueando la publicación. El panel además sugiere el color corregido más cercano que cumple 4.5:1.
2. **Bloques nuevos.** Todos son de texto plano salvo `rich_text`, que pasa por SafeHtml. Ninguno admite HTML, CSS ni JS propio.
   - `faq`: ≤ 12 preguntas y respuestas.
   - `benefits`: ≤ 6 de {ícono de una lista fija, título, texto}. Cubre «beneficios», «confianza» y «envíos».
   - `goals`: chips de valores de atributo, como los objetivos.
   - `reviews`: opiniones **verificadas y aprobadas** (ADR-029). `testimonials` se queda como texto escrito por la tienda y se rotula así en el editor.
   - `video`: solo un id de YouTube o Vimeo validado por expresión regular. Se muestra como imagen y carga el reproductor (`youtube-nocookie.com` / `player.vimeo.com`) **solo al tocarlo**. Requiere añadir esos dos hosts a `frame-src` en la CSP.
   - `contact_map`: dirección y horario del contacto, con un enlace a Google Maps. No hay mapa incrustado.
   - `newsletter`: **se pospone**. Guardar correos de compradores es PII con consentimiento (LFPDPPP) y necesita su propia tabla. Mientras tanto, el bloque `contact_map` ofrece el botón de WhatsApp.
   - `featured_products` gana `source: manual` (≤ 12 productos elegidos) y `layout ∈ {grid, carousel}`. `category_grid` gana `layout`.
   - **Comunes a todo bloque:** `visibility ∈ {all, mobile, desktop}` y `starts_at`/`ends_at` opcionales (banners programados). El tope pasa de 12 a 20 bloques.
3. **Páginas por bloques.** `store_pages` gana `sections` y `draft_sections`, validadas por la misma función de bloques. La página se publica con un clic y se puede descartar el borrador. Las políticas siguen con su HTML seguro y su revisión. Cada página tiene SEO propio con imagen social.
4. **Historial de versiones.**
   - Tabla `store_theme_versions` (store_id, número, settings, home_sections, logo, favicon, quién publicó, cuándo), con RLS `appearance.manage` y las reglas de §44.2.
   - `appearance_publish_theme` guarda una versión en la misma transacción. Se conservan las últimas 30.
   - «Restaurar» copia la versión al **borrador**, no publica directamente.
   - La auditoría sigue registrando cada publicación.
5. **Plantillas por giro:** suplementos, ropa, belleza, abarrotes y genérica.
   - Son definiciones en código (tema, portada, menús, categorías, políticas como PENDIENTE DE REVISIÓN y productos de ejemplo).
   - Se aplican con una RPC (`store_apply_template`) solo si la tienda está en borrador y no tiene pedidos.
   - Los productos de ejemplo llevan «Ejemplo» en el nombre y la etiqueta `ejemplo`.
   - **La lista de lanzamiento bloquea la publicación mientras existan.**
   - En suplementos nacen en borrador (el perfil sanitario está pendiente).
   - La plantilla se elige en la consola de plataforma al crear la tienda o en el primer paso de «Configurar tienda». No requiere E15.
6. **Exportar e importar tema, y duplicar tienda.**
   - La exportación es un JSON v2 sin ids de imágenes.
   - Al importarlo entra al borrador con las mismas validaciones.
   - «Duplicar como plantilla» entre tiendas de la misma organización copia tema, portada, páginas y menús. Las imágenes se copian por un job al prefijo de la tienda nueva, porque las FK compuestas impiden compartirlas.

**Migración y pruebas.**

- Migraciones _expand_ (las funciones aceptan v1 y v2) → código.
- No hay fase _contract_: v1 sigue siendo válido.
- Casos de paridad Zod ↔ SQL por cada bloque y campo nuevo.
- pgTAP de aislamiento entre tiendas en `store_theme_versions` y `store_pages.sections`.
- E2E del editor a 375 y 1280 px con axe.
- Pruebas de CSP (`frame-src`).

**Riesgo.** Medio: amplía la superficie de contenido de la tienda. Se mitiga con el mismo validador doble, texto plano y reproductores que cargan solo al tocarlos.

**Implementación, tramo 1 (2026-10-20): tema v2, bloques, tienda y editor.**

- **Migración `20261020000200_theme_v2.sql`:**
  - validadores v2 (`app.theme_settings_valid`, `app.home_section_props_valid` y `app.home_sections_valid`), aditivos;
  - `app.theme_instant_valid` y `app.theme_schedule_valid`, que validan la fecha en el calendario y que el inicio vaya antes del fin, respetando la zona;
  - referencias: favicon de marca, cuadrado y de al menos 48 px; productos elegidos y objetivos de la misma tienda;
  - `home_section_text` también revisa preguntas, beneficios y el pie del video;
  - `home_resolve` aplica la vigencia, pasa la visibilidad, maneja los elegidos a mano (sin agotados, en su orden) y las opiniones publicadas, y conserva la regla de no repetir productos;
  - `store_public_json` incluye el favicon;
  - `theme_version` pasa a 2.
- **Pruebas:**
  - 56 casos nuevos de paridad Zod ↔ SQL (316 de integración);
  - pgTAP `82_theme_v2` (22), con aislamiento entre tiendas en productos, objetivos y favicon.
- **Tienda:**
  - componentes de los bloques nuevos;
  - visibilidad por CSS (corte en 640 px);
  - video con carga al tocar: CSP `frame-src` solo para `www.youtube-nocookie.com` y `player.vimeo.com`;
  - anuncio con vigencia, sombras, densidad, accesos rápidos propios y favicon (los íconos redirigen a la imagen);
  - presentación de la ficha (galería de puntos, precio por porción, relacionados, barra fija) y de los listados (una columna, sin marca). El contenido neto se muestra siempre.
- **Panel:**
  - formularios de los bloques nuevos;
  - «Dónde y cuándo se ve»;
  - arrastrar para ordenar (con teclado siguen ↑ y ↓) y duplicar;
  - esquema de la portada por celular y computadora;
  - el enlace de YouTube o Vimeo se pega y se guarda solo el código;
  - pestaña «Ficha y listados»;
  - sombras, densidad y favicon en Marca;
  - corrección de color sugerida cuando falta contraste;
  - fechas del anuncio y accesos rápidos en Encabezado;
  - vista previa de Google y de redes en SEO.
- **E2E `studio`:** celular y computadora, el video sin peticiones externas hasta tocarlo, y axe.

**Implementación, tramo 2 (2026-10-21): historial de versiones.**

- **Migración `20261020000300_theme_versions.sql`:**
  - tabla `store_theme_versions`: `store_id NOT NULL`, RLS forzado (lectura con `appearance.manage`), solo agrega (`forbid_mutation` en UPDATE) y `UNIQUE (store_id, number)`;
  - `appearance_publish_theme` guarda la versión en la misma transacción y poda a 30;
  - `appearance_restore_theme_version` copia la versión al borrador. Revalida las referencias y, si el logo ya no existe, lo omite y lo avisa. Pasa por la revisión del borrador (conflicto, no pisa) y queda en la auditoría.
- **Decisión:** el logo de la versión lleva FK compuesta con `on delete set null (logo_media_id)`, como las marcas: purgar la imagen no rompe la versión. Al restaurar se vuelve a validar todo.
- **Panel:** pestaña «Historial» con «Restaurar la versión N al borrador».
- **Pruebas:** pgTAP `83_theme_versions` (16, con aislamiento entre tiendas y rol sin permiso); E2E `studio` (quitar, publicar, restaurar y volver a publicar).

**Implementación, tramo 3 (2026-10-21): páginas por bloques e imagen social por página.**

- **Migración `20261021000100_page_blocks.sql`:**
  - `store_pages.sections` y `draft_sections`, con el mismo validador que la portada;
  - `seo_image_media_id`, con FK compuesta y `set null`;
  - las políticas no llevan bloques (CHECK).
- **RPCs:**
  - `content_save_page_blocks`, `content_publish_page_blocks` (revalida referencias y términos prohibidos) y `content_discard_page_blocks`;
  - publicar una página exige texto o bloques publicados;
  - `content_upsert_page` conserva la imagen social si el formulario no la manda.
- **Tienda:**
  - `storefront.get_page` devuelve los bloques resueltos y la imagen social;
  - en la vista previa de esa misma tienda devuelve el borrador y las páginas sin publicar;
  - la página pinta sus bloques bajo el texto. Su h1 es el título de la página.
- **Panel (Contenido → página):** editor de bloques (el mismo de la portada), «Publicar bloques» y «Descartar», imagen al compartir y vista previa de Google y de redes.
- **Pruebas:** pgTAP `84_page_blocks` (16) y E2E `studio`, con una página armada solo con bloques.

**Implementación, tramo 4 (2026-10-21): plantillas de tienda por giro.**

- **Plantillas en código** (`src/lib/templates/store-templates.ts`): suplementos, ropa, belleza, abarrotes y genérica. Cada una trae estilo (colores AA, tipografía, forma, densidad y listados), portada, categorías y productos de ejemplo. Sin imágenes: cada tienda sube las suyas. Sin testimonios inventados (solo el bloque de opiniones verificadas). Los textos no prometen efectos y piden ser reemplazados.
- **Migración `20261021000200_store_templates.sql`:**
  - `store_apply_template` aplica todo en una transacción con las RPC de siempre (mismas validaciones de tema, contraste, referencias y permisos: apariencia, categorías y alta de productos);
  - solo antes del primer lanzamiento (`launched_at` nulo);
  - la base marca los ejemplos: «Ejemplo · » en el título, etiqueta `ejemplo`, en borrador (solo en la vista previa privada, nunca se compran), sin SKU ni inventario. La descripción llega como texto plano y la base la envuelve en un párrafo;
  - volver a aplicar reutiliza categorías por slug y omite los productos que ya existen;
  - `store_remove_sample_products` los borra lógicamente con `catalog_soft_delete_product`;
  - `app.validate_store_for_launch` agrega el pendiente `sample_products` mientras quede alguno.
- **Decisión:** la plantilla se elige en «Configura tu tienda» (no hace falta E15). El formulario solo manda la clave; el servidor arma el contenido.
- **Pruebas:** unit (esquema, contraste, límites, textos sin promesas), pgTAP `85_store_templates` (19, con aislamiento, rol sin permiso y tienda publicada) y E2E `store-templates` (axe).

**Implementación, tramo 5 (2026-10-21): llevar el diseño entre tiendas.**

- **Diseño portátil** (`src/lib/theme/portable.ts`): colores, tipografía, forma, encabezado, ficha, listados y portada. Se quitan imágenes, SEO, contacto, redes, favicon y pie, y los bloques que dependen de filas de la tienda (banner, imagen con texto, marcas, objetivos). Los rieles por categoría, marca o selección pasan a «lo más nuevo»; la cuadrícula de categorías muestra todas.
- **Descarga** (`apariencia/exportar`): archivo `.json` con formato `pruva-theme` (el borrador si hay, si no lo publicado). Pide el permiso de apariencia.
- **Subida o copia:** `appearance_import_design` (migración `20261021000300`) reemplaza solo las claves de diseño del borrador y la portada en una transacción, con las validaciones de siempre. Rechaza cualquier otra clave y queda en la auditoría con su origen. La copia directa solo ofrece tiendas de la misma organización a las que la persona tiene acceso (el servidor lo vuelve a comprobar) y toma lo publicado.
- **Decisión (D-EST-05):** las imágenes no se copian entre tiendas. El job `media.copy` existe, pero copia dentro de UNA tienda (duplicar producto); copiar entre tiendas sería un flujo nuevo de datos entre inquilinos y no aporta lo bastante para esta fase. La dueña elige logo e imágenes en la tienda nueva.
- **Pruebas:** unit `portable` (7), pgTAP `86_theme_import` (9, con aislamiento) y E2E `theme-move` (copiar, descargar, subir, archivo inválido, axe).

### ADR-035 — Colecciones inteligentes (adelanta `/coleccion/[slug]`, P2 en GATE0 §21.2) · **pospuesto por el propietario el 2026-10-20: después del lanzamiento**

**Esquema.** `collections`, con dos modos:

- `manual`: productos ordenados a mano.
- `rules`: etiqueta, marca, categoría, rango de precio, atributo o «en oferta».

Lleva FK compuestas y RLS `products.update`.

**Tienda.** `storefront.get_collection` y la ruta `/coleccion/[slug]` con paginación por cursor. El tipo de enlace `collection`, que la base ya acepta, se vuelve utilizable en menús y bloques.

**Por qué necesita aprobación.** Usa una ruta y un contrato de una fase futura (§44.23).

### ADR-036 — Cupones por producto o categoría y descuentos automáticos · **pospuesto por el propietario el 2026-10-20: después del lanzamiento**

**Qué cambia.** `app.calculate_cart` y sus casos dorados: el contrato del checkout (§43) y la regla de no confiar en el cliente.

**Alcance.** Cupón limitado a productos, categorías o marcas; descuento automático sin código; prioridad y no combinación.

**Recomendación.** Dejarlo para después del lanzamiento. Los cupones actuales y las ofertas con fecha (ADR-030) cubren el arranque.

**E15 y E16 (2026-10-20).** El propietario aprobó **E16** (dominio propio con verificación; su ADR va en esta sección cuando se implemente) y no aprobó E15 (alta de tienda por cuenta propia): las tiendas las sigue creando la plataforma, con plantilla.

### ADR-037 — E16 · Dominio propio con verificación · **aprobado por el propietario el 2026-10-20; implementado el 2026-10-21**

Sigue el contrato de GATE0 («Dominio propio (P2)» y ADR-011) sin cambiarlo:

- **Alta:** `domains_add_custom` (permiso `domains.manage`, AAL2) crea `store_domains(type = custom, status = pending)`, hasta 2 por tienda. Nunca bajo el dominio raíz de la plataforma, y un dominio de otra tienda no se puede tomar. Devuelve el código del TXT una sola vez; la base guarda solo su hash (sha256). «Generar un código nuevo» invalida el anterior.
- **Verificación:** job `domains.verify` (worker, fuera de transacción, §44.10):
  - consulta el TXT `_platform-verify.{hostname}` y el estado en el `DomainProvider` (Vercel: dominio en el proyecto, verificado y sin mala configuración, lo que incluye el certificado);
  - entrega lo visto a `system.domains_record_check`, que compara el TXT con el hash y decide: `active` con TXT correcto y proveedor listo; si no, revisa cada 5 min durante 72 h, luego a diario, y a los 17 días pasa a `failed`;
  - el panel no puede declarar un dominio verificado (la función es del esquema `system`).
- **Principal:** `domains_set_primary` solo con un dominio activo. El proxy ya redirige 301 desde la dirección de la plataforma al principal. Quitar el principal devuelve la dirección de la plataforma.
- **Proveedor:** `VERCEL_DOMAINS_TOKEN` + `VERCEL_PROJECT_ID` (+ `VERCEL_TEAM_ID`), opcionales; el token exige el id del proyecto, pero el id solo es válido porque Vercel lo inyecta en cada build (el despliegue de 5354f25 falló por exigirlos juntos). Sin ellos, los dominios se quedan «en verificación» con el aviso de que falta configurarlo. Los registros CNAME/A que se muestran salen de `DOMAIN_CNAME_TARGET` y `DOMAIN_APEX_A`; sin ellos, el panel dice que los confirma la plataforma (D-F2-04: no se inventan registros DNS).
- **Verificado y no verificado:** probado con DNS y Vercel simulados (pgTAP `87_custom_domains`, 20; integración `domains-verify`, 3; unit del adaptador, 4; E2E `custom-domain`). **No probado contra Vercel ni DNS reales:** falta el token del propietario.
- **Revisión (2026-10-21, `docs/phases/ESTUDIO-PASOS-2-3-REVISION.md`):** migración `20261021000600`. Una sola revisión en cola por dominio. Los fallos de DNS o del proveedor ya no detienen la revisión. Primero se comprueba el TXT y después se agrega el dominio al proveedor. Se exige el dominio raíz. Se bloquean las filas al elegir el principal. Un hostname quitado o vencido en otra tienda se libera. **Pendiente del propietario:** unicidad solo de los dominios activos (cambia ADR-011).

**Implementación del Paso 4 (2026-10-21), migración `20261021000500`:**

- **D-EST-01:** rol de sistema Diseño (`designer`) con permisos de apariencia, páginas, menús y SEO, más lectura de la tienda y de productos. No ve pedidos ni clientes.
- **D-EST-02:** `store_redirects` con RLS forzado, ≤ 500 por tienda, origen en minúsculas. El destino es siempre una ruta de la misma tienda (sin redirección abierta). No hay cadenas. Las rutas fijas (inicio, carrito, pago, cuenta, búsqueda) están reservadas.
- **D-EST-02, desviación:** las redirecciones las aplica el **proxy** después de resolver la tienda por host, con el mapa de la tienda en caché de 60 s, y no solo cuando la ruta da 404. El 404 de la tienda se pinta ya en streaming y no permite un 301 real. Por eso las rutas fijas no se pueden redirigir.
- **D-EST-03:** título y descripción para Google de cada categoría en el panel. La imagen ya la acepta `catalog_upsert_category` (solo imágenes de esa tienda subidas para categorías), pero **su subida desde el panel sigue pendiente**.
- **Pruebas:** pgTAP `88_designer_redirects` (20) y E2E `redirects-designer` (301 real con la consulta conservada, destino externo rechazado, Diseño sin pedidos) y `supplement-categories` (SEO).

### Decisiones sin ADR (no tocan contratos críticos)

| ID       | Decisión                                                                                                                                                                                                                     |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D-EST-01 | Rol de sistema **Diseño** (`designer`): `appearance.manage`, `content.manage` y `seo.manage`, más lectura de productos para la vista previa. Es una fila nueva en `roles`; el modelo de permisos no cambia.                  |
| D-EST-02 | **Redirecciones 301** por tienda (`store_redirects`: ruta de origen → ruta interna). Siguen todas las reglas de §44.2. Se consultan solo cuando una ruta de la tienda no existe, nunca antes de resolver la tienda por host. |
| D-EST-03 | Categorías con descripción, imagen y SEO. Las columnas ya existen; faltaba el formulario.                                                                                                                                    |
| D-EST-04 | Verificación de la versión del esquema al arrancar: el panel compara la última migración aplicada con la que espera el código y avisa con un mensaje claro en vez de fallar en una pantalla.                                 |

## 26. Pulido: varias tiendas en el mismo panel (2026-10-21)

**Pedido del propietario:** administrar dos o más tiendas de suplementos desde el mismo panel.

- **D-PUL-01, implementado.** La plataforma agrega otra tienda a una organización existente con `platform_add_store` (migración `20261022000100`), desde Consola → Organizaciones → «Agregar tienda». Solo pueden hacerlo `platform_owner` y `platform_admin`.
  - La tienda nace en borrador, con subdominio de la plataforma activo y principal, contador de pedidos, tema por defecto y auditoría.
  - El límite lo pone `max_stores` del plan, con el trigger de `stores` que ya existía.
  - La dueña y las administradoras la administran por su rol de organización. Otra organización no la ve: pgTAP `90_platform_add_store` y E2E `multi-store`.
  - No cambia ningún contrato. GATE0 §2 ya define ORGANIZATION → STORE ×N con `max_stores`, y respeta la decisión sobre E15: las tiendas las crea la plataforma.
- **Panel.**
  - El selector muestra cuántas tiendas hay («Cambiar de tienda (2)»), el estado de cada una y el enlace «Todas mis tiendas».
  - «Tus tiendas» lista cada tienda con su estado.
  - Si quien entra es de la plataforma, también ve «Agregar otra tienda a …»; si no, ve cómo pedirla.
- **Diseño de la tienda nueva.**
  - En «Configura tu tienda» se elige la plantilla «Suplementos», o en Apariencia se copia el diseño publicado de otra tienda de la misma organización (ADR-034 T7).
  - En ambos casos el contenido va al borrador.
  - La categoría regulada (suplemento alimenticio) se declara en Ajustes → Cumplimiento, como en la primera tienda.

- **D-PUL-02, implementado. Copiar la estructura de otra tienda.**
  - Está en «Configura tu tienda» → «Copiar de otra de tus tiendas», con `store_copy_structure` (migración `20261022000200`). Solo entre tiendas de la misma organización, con permiso por parte en la tienda de destino.
  - **Categorías:** pasan con su jerarquía, descripción y SEO, sin imágenes.
  - **Páginas de contenido:** llegan en borrador, solo con los bloques que no dependen de productos, fotos, categorías ni marcas.
  - **Políticas:** el texto completo y publicado llega en borrador, y solo si la de destino sigue con la plantilla.
  - **Menús:** se copian si están vacíos en el destino. Reasignan categorías por ruta y páginas por slug, y omiten productos, marcas y colecciones.
  - Nunca borra ni pisa nada, y repetir la copia no duplica. Queda en la auditoría (`store.structure_copied`). pgTAP `91_store_copy_structure` (16) y E2E `multi-store`.
  - El diseño se sigue copiando aparte (Apariencia → Historial).

### ADR-038 (propuesto) — Que la dueña cree otra tienda desde su panel

- **Contexto.** El contrato ya define el permiso de organización `org.stores.create`, que tienen `org_owner` y `org_admin`, pero ninguna función lo usa. Hoy solo la plataforma agrega tiendas (D-PUL-01).
- **Propuesta.**
  - «Nueva tienda» en «Tus tiendas» para quien tenga `org.stores.create`, dentro de su propia organización y con el mismo límite `max_stores` del plan.
  - Es distinto de E15, que es el registro público de organizaciones nuevas: aquí no se crea ninguna organización ni cuenta.
- **Riesgos.** Más tiendas facturables sin intervención de la plataforma, y nombres de dirección reservados por error. Se mitigan con el límite del plan, la auditoría y la tienda en borrador.
- **Estado.** **Aprobado por el propietario el 2026-10-22** («Las 2, quiero control total y apruebo») e implementado: `org_create_store` y `access_orgs_can_create_stores` (migración `20261025000100`, pgTAP `99_org_create_store` 19), «Nueva tienda en …» en «Tus tiendas» (`/admin/tiendas/nueva`, «tiendas» es una dirección reservada) y E2E `org-create-store`. La tienda hereda moneda, zona horaria, idioma e impuesto de la primera tienda de la organización.

## 27. Portada y marcas: editar la portada sin problemas y fotos de marcas (2026-10-21)

Ninguna de estas decisiones toca un contrato crítico de GATE0 §43: amplían el tema v2 (ADR-034, aprobado) y el perfil de las marcas con los mismos validadores, RLS y funciones `SECURITY DEFINER`.

- **D-POR-01. Perfil de la marca.**
  - Portada, descripción y sitio web (`20261023000100`). Se cambian solo con `brands.manage`.
  - Logo y descripción también desde el CSV (`20261023000200`), con el descargador seguro de ADR-033. Un logo listo nunca se reemplaza desde el archivo (`20261023000400`).
- **D-POR-02. Tema v3, extensión de ADR-034.**
  - **Barra de anuncio apagada:** `header.announcement.hidden` la quita de la tienda sin borrar el texto ni los colores.
  - **Portada principal:**
    - `layout`: «split» (como antes) o «background», que pone la foto de fondo con una capa negra al 60 % y texto blanco, para que el contraste sea ≥ 4.5:1 con cualquier foto;
    - `mobile_image_media_id`: otra imagen para el celular;
    - `slides`: hasta 3 portadas más, con `autoplay` opcional cada 6 s.
  - Las imágenes nuevas pasan por la misma regla de referencias (banners listos de la misma tienda) y los textos de las portadas extra por la revisión de cumplimiento.
  - El carrusel cumple WCAG 2.2.2: botón de pausa, se detiene al pasar el mouse o al enfocar, y no rota con «reducir movimiento».
  - Migración `20261023000300` y pgTAP `95_theme_v3`. El esquema Zod y SQL siguen en paridad (`theme-schema-cases.ts`).
- **D-POR-03. Publicar con confirmación y «Deshacer la última publicación».**
  - «Publicar» pregunta antes, porque los clientes ven el cambio al instante.
  - «Deshacer» copia la versión anterior del historial al borrador y la publica, con las mismas RPC que «Restaurar» y «Publicar» (ADR-034 T4) y la revisión encadenada. Si otra persona cambió el borrador en medio, se rechaza sin perder nada. La versión deshecha queda en el historial.

### ADR-039 (propuesto) — Bloque «Boletín» en la portada

- **Contexto.** La misión pide un bloque de boletín. Guardar correos de compradores es tratamiento de datos personales (LFPDPPP): hace falta consentimiento expreso, un aviso de privacidad y una forma de darse de baja. Hoy no hay ninguna tabla de suscriptores, y GATE0 §44.12 prohíbe registrar PII completa.
- **Propuesta.**
  - Una tabla `newsletter_subscribers` por tienda (`store_id NOT NULL`, RLS forzado, FK compuestas), con correo normalizado, fecha y texto del consentimiento, origen y `unsubscribed_at`.
  - Alta solo vía `storefront.newsletter_subscribe`, con límite de intentos por IP y correo, y doble confirmación por correo (Resend, aún pendiente de configurar).
  - Casilla de consentimiento obligatoria con enlace al aviso de privacidad de la tienda; baja con un clic desde cada correo.
  - Exportación CSV en el panel con permiso de marketing y auditoría. Sin envíos masivos desde la plataforma en esta fase.
- **Riesgos.** Datos personales y cumplimiento legal; abuso del formulario (spam); costo de envíos.
- **Estado.** **Pendiente de aprobación del propietario.** Sin aprobación no se implementa, y mientras tanto el editor no ofrece el bloque.

- **D-POR-04. Tema v4: Diseño y Colores por separado, y barra de categorías.** (Misión Panel, Pasos B–D; extiende ADR-034 sin tocar contratos críticos.)
  - `colors.sale`, `element_colors` (hero, header, nav_bar con activo y borde, cards, buttons, footer) y `colors` por bloque: siempre ≥ 4.5:1, revisado en Zod, al guardar y al publicar (`app.theme_contrast_issues`, `app.home_section_colors_valid`).
  - `spacing` por bloque (Diseño) y `header.nav_bar` (enlaces, estilo, fija, alineación, tamaño, dónde se ve). Los accesos rápidos de antes siguen siendo válidos y la barra los toma al editarse.
  - «Nuestras marcas» acepta marcas sin logo (iniciales). Migración `20261024000200`, pgTAP 97, paridad Zod/SQL.
- **D-POR-05. Fotos de categorías.** Foto cuadrada y banner con el pipeline de medios de siempre; `catalog_set_category_media` y `storefront.category_thumbs` (migración `20261024000100`, pgTAP 96).
- **D-POR-06. Versión del esquema.** `public.app_schema_version()` (migración `20261024000300`, pgTAP 98) devuelve la última migración que la redefine; el panel la compara con `EXPECTED_SCHEMA_VERSION` y avisa si faltan migraciones. Regla: cuando un cambio de código dependa de una migración nueva, esa migración redefine la función con su versión y se sube la constante (una prueba unitaria lo comprueba). Las zonas con colores propios conservan los tonos de oferta y de estado solo si se leen sobre su fondo (revisión A–D, hallazgo 2).

## 28. Panel y tienda más profesionales (2026-10-27)

Lista de 20 pasos acordada con el propietario («Empieza» y «Continue»). Los pasos sin migración están en los commits `6d1b61f` y `75a7c86`; aquí van las decisiones que tocan la base o el contrato.

### ADR-040 — Importar solo los productos sin errores · **aprobado por el propietario el 2026-10-27 («Continue», en respuesta a la propuesta de los pasos 8, 15 y 17)**

- **Contexto.** GATE0 §26.1 (pasos 3–5) exige un plan sin errores para confirmar: una fila mala bloqueaba todo el archivo y la dueña tenía que corregir antes de importar nada.
- **Decisión.**
  - `imports_commit` acepta `p_skip_errors` (por defecto `false`). Sin él, el comportamiento es el de siempre.
  - Con él, el worker salta **completo** todo producto (mismo `handle`) con alguna fila con error: nunca se crea un producto a medias.
  - Lo demás sigue en **una sola transacción** (§26.1 paso 5, sin cambio): si algo falla al aplicarlo, no se escribe nada.
  - Si ningún producto está bien, se rechaza con `import_nothing_valid`.
  - Las filas saltadas se cuentan en `totals.skipped` y en la auditoría `import.committed`, y siguen en el CSV de errores.
- **Desviación declarada.** Amplía §26.1 paso 3 («nada se escribe hasta confirmar»: se mantiene; lo nuevo es que se puede confirmar con errores, de forma expresa). No es un contrato crítico de §43.
- **Implementación.** Migración `20261027000200_import_skip_errors` (anti-join por `handle`, una pasada; sigue rápido con 5,000 filas), pgTAP `101_import_skip_errors`, botón «Importar solo los productos sin errores» en la pantalla de la importación.

- **D-PRO-01. Trabajos fallidos en la consola.** `platform_list_dead_jobs` (dueño, administración y soporte; nunca el payload, error recortado a 300 caracteres) y `platform_retry_dead_job` (dueño y administración; solo jobs `dead`; vuelve a `queued` con intentos en cero; auditoría `job.retried`). Los handlers son idempotentes (§43, Job). Migración `20261027000100`, pgTAP `100`, pantalla Consola → Trabajos.

- **D-PRO-02. Fotos en varios tamaños (paso 8, auditoría REN-01).**
  - El worker genera copias WebP de 320, 640, 960 y 1280 px (solo anchos menores que el original) junto al archivo publicado: `{ruta}.w{ancho}.webp`. El contrato de rutas de Storage (§43) no cambia; el adaptador acepta solo ese sufijo exacto.
  - Una foto nueva se marca lista **después** de subir sus copias (`media.variants_done`). Las de antes las genera el job `media.backfill_variants`, que encola el mantenimiento y se reencola solo mientras falten.
  - La tienda usa `srcset` solo si TODAS sus fotos listas tienen copias (`media_variants` en los datos públicos) y solo en rutas canónicas: nunca pide un tamaño que no existe.
  - La purga de huérfanos reconoce las copias como parte de su foto; al borrar una foto, el worker borra también sus copias.
  - Migración `20261027000300`, pgTAP `102`, pruebas unitarias de `variants.ts`. En local: 0 imágenes rotas y las tarjetas cargan la copia de 320–640 px en el celular.
- **D-F10-01. Planes y suscripción manual desde la consola (F10-T01 y "Plan y uso" de F10-T02; GATE0 §19).**
  - Implementa el contrato vigente de §19 sin cambiarlo: el cobro sigue siendo manual (§19.5) y el resto del sistema solo lee el modo de acceso y los límites.
  - Un plan se guarda con **todos** sus límites numéricos: en la base una clave ausente vale 0 (§19.3) y bloquearía crear tiendas, productos o equipo sin querer.
  - Transiciones con motivo y auditoría: registrar pago (activa N días; si aún no vence, los suma al periodo), prueba, pago pendiente con gracia, pausa, cancelación y cambio de plan. Sin suscripción vigente solo se puede empezar una nueva, con plan.
  - Avance automático en el mantenimiento: periodo vencido → `past_due` con 7 días de gracia → `paused` (solo lectura) → a los 30 días `suspended` (§19.4, con `subscriptions.paused_at`). Sin fecha de fin de periodo no avanza nada: las suscripciones actuales de staging (`active` sin fin) no cambian.
  - "Plan y uso" solo para la dueña o la administración de la organización (`org.billing.read`), sin notas internas. El aviso de pago pendiente o de prueba por terminar aparece en todo el panel.
  - Migración `20261028000100`, pgTAP `103`, E2E `plans.spec.ts`. El panel tolera la base sin la migración (la sección dice que está por llegar).

### ADR-041 — Mercado Pago por tienda con OAuth · **aprobado por el propietario el 2026-10-28 («Si», a la pregunta de que el dinero de cada comercio llegue a su propia cuenta)**

- **Contexto.** ADR-028 operaba con una sola credencial de plataforma: el dinero de todas las tiendas caía en la cuenta del propietario y solo una tienda podía conectar Mercado Pago. Para vender la plataforma a otros comercios cada uno debe cobrar en su propia cuenta. Toca el contrato de pagos (GATE0 §18, contrato crítico §43) y deja atrás la regla A-01 («ningún secreto por tienda»): por eso es un ADR.
- **Decisión.**
  1. **OAuth de Mercado Pago (authorization code + PKCE S256).** La dueña toca «Conectar mi cuenta de Mercado Pago», autoriza en Mercado Pago y regresa a `/api/payments/mercadopago/callback`. El regreso exige una cookie httpOnly firmada (tienda, usuario, verificador, 10 min, un solo uso) con el mismo `state`, la sesión del mismo usuario y otra vez `payments.manage` en la base. El código se cambia por las llaves y `/users/me` con la llave del comercio confirma que la cuenta es de México y la misma. En producción solo cuentas reales y fuera de producción solo de prueba.
  2. **Llaves cifradas por el servidor.** Access y refresh token se guardan en `system.payment_credentials` cifrados con AES-256-GCM (`PAYMENT_CREDENTIALS_KEY`, solo en el entorno), con la tienda como dato autenticado. La tabla tiene RLS forzado y ningún grant: solo funciones `system.*` del worker la tocan. El panel solo sabe si la tienda cobra en su cuenta.
     - **Desviación de GATE0 §18.1, que preveía Supabase Vault.** El cifrado en el servidor funciona igual en local, en CI y en staging, y un respaldo de la base no basta para usar una llave.
  3. **Cada llamada con la llave de la cuenta.** Preferencia (el cobro llega al comercio), re-consulta del webhook, reconciliación y reembolsos usan la llave de la cuenta del pago. El webhook sigue siendo uno, con la clave secreta de la aplicación de la plataforma. Con la llave de otro comercio Mercado Pago no muestra el cobro, así que un evento cruzado no confirma nada. Las llaves se leen siempre con el rol `system_worker` y solo en el servidor, también desde el pago en la tienda, como ya hacía el webhook.
  4. **Renovación.** Las llaves duran 180 días. Se renuevan solas: un job diario cuando les quedan menos de 30 días, y al usarlas si les queda menos de un día. Mercado Pago entrega un refresh token nuevo cada vez y se guarda.
  5. **Compatibilidad.** Sin `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET` y `PAYMENT_CREDENTIALS_KEY` todo sigue como en ADR-028. Una cuenta conectada antes, sin llaves propias, sigue cobrando con la credencial de plataforma, y el panel le ofrece conectar la suya.
- **Fuera de alcance.** Comisión de la plataforma por venta (`marketplace_fee`): la cobra la suscripción de la Fase 10, no cada venta.
- **Implementación.** Migración `20261028000200_mercadopago_oauth`, pgTAP `104_mercadopago_oauth`, integración `mercadopago-oauth` (dos comercios, llaves cifradas, cobro cruzado rechazado, renovación, modo), unitarias de `secret-box` y `mercadopago-oauth`. Configuración: `docs/runbooks/mercadopago.md`.
- **Estado.** Implementada y probada con Mercado Pago simulado. **Falta la prueba con la aplicación real** del propietario (credenciales de prueba).

### ADR-042 — Política de contenido: categorías prohibidas y aceptación de Términos · **APLAZADO por el propietario el 2026-10-29 («Sáltate la parte de los productos que se pueden vender»). No se implementa; la propuesta queda como referencia.**

- **Contexto.** Para vender la plataforma a otros comercios (misión vendible, Fase 1) hace falta dejar claro qué no se puede vender en ella y poder demostrar que cada comercio lo aceptó. Hoy no hay lista de productos prohibidos, ni aceptación registrada de Términos de la plataforma, ni una forma de que la consola detecte y frene un producto prohibido. Es regulación y toca el alta de comercios: por eso es un ADR y no se implementa sin aprobación. Todo texto legal queda **PENDIENTE DE REVISIÓN** por abogado.
- **Decisión propuesta.**
  1. **Política de contenido** en `docs/legal/politica-de-contenido.md` (borrador, PENDIENTE DE REVISIÓN), con dos listas:
     - **Prohibido** (no se publica): vapeadores y cigarrillos electrónicos y sus líquidos; armas, municiones, partes de armas, explosivos y fuegos artificiales; drogas ilícitas y su parafernalia; medicamentos que requieren receta y sustancias controladas; productos falsificados o que infringen marcas; especies protegidas, animales vivos y sus partes; contenido sexual explícito; documentos oficiales, datos personales o cuentas; cualquier producto cuya venta prohíba la ley mexicana o las reglas de Mercado Pago.
     - **Restringido** (se publica solo tras revisión de la plataforma): bebidas alcohólicas, tabaco tradicional, suplementos (ya cubiertos por el perfil regulatorio, ADR de Fase R), cosméticos con declaraciones de salud.
     - La lista exacta la confirma el propietario con su abogado; el sistema no la toma como verdad legal.
  2. **Aceptación registrada.** Al crear una organización (consola o alta propia, Fase 4) la dueña acepta los Términos de la plataforma y la política de contenido. Se guarda quién, cuándo, desde qué IP (con hash) y **qué versión** del texto. Si la versión cambia, el panel pide aceptar la nueva antes de publicar productos. Tabla nueva a nivel organización (no de tienda), con RLS forzado, solo inserción y auditoría.
  3. **Aviso en el alta.** En el onboarding se muestra la lista prohibida en una frase y un enlace a la política, antes del botón de aceptar.
  4. **Revisión en la consola, sin bloqueo automático.** Una lista de palabras clave (configurable en la consola) marca productos «para revisión» al publicarse; el producto **sí** se publica, y la consola los muestra en Cumplimiento → Revisión. Soporte o administración pueden ocultarlo con motivo (auditado) y avisar a la dueña. Así un falso positivo («vaporera de cocina») no frena una venta legítima.
- **Alternativas descartadas.** Bloqueo automático por palabras clave (demasiados falsos positivos y fácil de evadir); sin control (riesgo legal y de que Mercado Pago suspenda las cuentas); revisión manual de cada producto antes de publicar (no escala).
- **Preguntas para el propietario.**
  1. ¿Apruebas las listas como punto de partida (para que tu abogado las ajuste)?
  2. ¿Alcohol y tabaco tradicional: restringidos (con revisión) o prohibidos?
  3. ¿Prefieres que un producto marcado quede **oculto** hasta revisarlo, en lugar de publicarse y revisarse después?
- **Implementación (tras aprobar).** Migración con la tabla de aceptaciones y la marca de revisión, pgTAP con aislamiento entre organizaciones, aviso y aceptación en el onboarding, página de revisión en la consola, E2E con axe.

### ADR-043 — Contracargos y reembolsos hechos fuera de la plataforma · **aprobado por el propietario el 2026-10-29 («Si apruebo»)**

- **Contexto.** Hallazgo de la misión vendible (F1.4), comprobado con Mercado Pago simulado: si un pedido ya pagado recibe un aviso de Mercado Pago con estado `charged_back` (contracargo del comprador) o `refunded` (reembolso hecho desde el panel de Mercado Pago, no desde la plataforma), `system.apply_payment_status` responde `ignored`. El pedido sigue «pagado», sin marca de atención, y nadie se entera; el comercio podría enviar mercancía ya perdida. Toca el contrato de pagos (GATE0 §18, contrato crítico §43): no se cambia sin aprobación.
- **Decisión propuesta.**
  1. Un `refunded` o `charged_back` de un cobro aprobado que **no** corresponde a un reembolso pedido desde la plataforma marca el pedido con **atención** y deja el motivo («contracargo» o «reembolso fuera de la plataforma») en su historial y en la auditoría.
  2. **No** cambia por sí solo el estado de pago, el total pagado ni el inventario: lo decide una persona desde el pedido (como hoy con un cobro duplicado). Así un aviso equivocado no mueve dinero ni existencias.
  3. Aviso por correo a quien administra la tienda (mismo canal y deduplicado de los correos de pedidos) y conteo en Consola → Salud.
  4. Un reembolso pedido desde la plataforma sigue su flujo actual (F7-T03) sin cambios.
- **Alternativa descartada.** Marcar el pedido como reembolsado automáticamente: un contracargo puede revertirse a favor del comercio, y un reembolso parcial hecho en Mercado Pago no siempre trae el monto que la plataforma espera.
- **Implementación.** Migración `20261029000100_external_reversals` (rama nueva en `system.apply_payment_status` antes de la regla «nada retrocede»; conteo y aviso `payment_reversals` en la salud). El normalizador de Mercado Pago distingue `charged_back` (contracargo) de `refunded`. Trabajo `payment.external_reversal` con correo a la tienda (dos textos). Pruebas: pgTAP `106_external_reversals` (14, rojo comprobado con la función anterior), integración `mercadopago-webhook` (contracargo), unitarias del normalizador y de la plantilla.
- **Estado.** Implementado y probado con Mercado Pago simulado [NO VERIFICADO con Mercado Pago real].

## 29. Misión vendible · Fase 4: la plataforma como producto SaaS (2026-10-29)

Análisis de brechas: `docs/plan/FASE4-SAAS-BRECHAS.md`. Ya existe y no requiere decisión:

- **Ciclo de suscripción con cobro manual:**
  - prueba;
  - pago vencido con 7 días de gracia;
  - solo lectura;
  - suspensión a los 30 días;
  - cambio de plan.
- **Dominio propio automatizado (ADR-037):** solo falta el token de Vercel del propietario.
- **Acceso de soporte temporal y auditado.**
- **Exportación CSV por tienda.**
- **Consola → Métricas** (`20261029000300`).

Lo que sigue necesita la decisión del propietario.

### ADR-044 — Cobro a las tiendas: proveedor, precios y periodos · **aprobado por el propietario el 2026-10-29: Stripe Billing**. ~~Pendientes del propietario: precios de cada plan y días de prueba.~~ **Precios y prueba APROBADOS por el propietario el 2026-11-17: ver ADR-068.** Cambio de plan: **prorratear** (propietario, 2026-10-29; implementado en `20261029000800`).

- **Contexto.** Los planes tienen límites pero **no precio**, y el cobro es manual: la plataforma marca «activa por N días» después de recibir el pago por fuera. No se puede calcular el MRR ni cobrar solo. La misión pide suscripción mensual y anual, prueba, cambios de plan, cancelación y suspensión por impago, sin cobrar nada sin ADR aprobado.
- **Opciones evaluadas (cobro con tarjeta en México):**

  **Stripe Billing**
  - Integración que ya existe: el adaptador Stripe Connect para los cobros de las tiendas (F7-T01).
  - Fuerte en suscripciones: prorrateo, reintentos de cobro, portal del cliente y facturas.
  - Comisiones [NO VERIFICADO; fuentes de terceros, la página oficial no fue accesible desde esta sesión]:
    - tarjeta nacional: alrededor de 3.6 % + MX$3 + IVA;
    - Billing: entre 0.5 % y 0.8 % adicional, según la fuente.
  - Requiere una cuenta Stripe México de PRUVA.

  **Mercado Pago Suscripciones**
  - Integración que ya existe: Mercado Pago OAuth y webhook firmado (ADR-041).
  - Conocido por los comercios mexicanos.
  - Tiene planes y reintentos automáticos, con menos herramientas que Stripe (prorrateo y portal).
  - Comisión de tarjeta: alrededor de 3.49 % + IVA [NO VERIFICADO; fuentes de terceros].

  **Conekta u Openpay**
  - Locales.
  - Tarjeta alrededor de 2.9 % + MX$2.5 [NO VERIFICADO].
  - Integración nueva desde cero; menos herramientas de suscripción documentadas.

  **Seguir manual (transferencia o SPEI) mientras haya pocos comercios**
  - Ya funciona.
  - Sin comisión de tarjeta.
  - Trabajo manual de la plataforma.

- **Decisión propuesta.**
  1. **Precios en los planes:** mensual y anual en centavos MXN, más días de prueba. Los fija el propietario; el sistema no inventa precios. Con eso se calcula el MRR en Consola → Métricas.
  2. **Proveedor: Stripe Billing**, por sus herramientas de suscripción (prorrateo, reintentos y portal), que habría que construir a mano con los otros.
     - Los estados del proveedor se traducen al ciclo que ya existe (`trialing`, `active`, `past_due`, `paused`, `cancelled`) solo por **webhook verificado**, igual que los pagos (regla 11).
     - El cobro manual se conserva como alternativa por organización.
  3. **Hasta tener el proveedor:** el cobro sigue manual, con precios ya cargados para el MRR.
- **Preguntas para el propietario.**
  1. ¿Stripe Billing, Mercado Pago Suscripciones o seguir manual por ahora?
  2. ¿Precios mensual y anual por plan, y cuántos días de prueba?
  3. Al cambiar de plan a mitad de periodo, ¿prorratear o aplicar el cambio al siguiente periodo?
- **Implementación (tras aprobar).**
  - Migración con columnas de precio y días de prueba en `plans`, con pgTAP.
  - Adaptador del proveedor detrás de una interfaz `BillingProvider`, con idempotencia.
  - Webhook verificado con pruebas de firma y de repetición.
  - Pantalla «Plan y uso» con «Pagar» y «Cambiar plan».
  - E2E con el proveedor simulado.

- **Implementación (2026-10-29).**
  - **Paso 1** (`804c854`, migración `20261029000400`): precios en los planes y MRR en Métricas.
  - **Paso 2** (migración `20261029000500`): Stripe Checkout en modo suscripción desde «Plan y uso», solo para la dueña de la organización (`org.billing.manage`, AAL2).
    - El precio sale de la base (`org_billing_checkout_input`).
    - Webhook propio `/api/webhooks/billing/stripe`, con secreto `STRIPE_BILLING_WEBHOOK_SECRET`.
    - `system.billing_apply_stripe_event` aplica cada evento con idempotencia, ignora eventos atrasados o de otra suscripción y deja auditoría.
    - Pruebas: pgTAP 110 (26), integración `stripe-billing` (3), unitarias (6) y E2E `billing-card` contra un Stripe simulado.
  - Guía del propietario: `docs/runbooks/stripe-billing.md`. **[NO VERIFICADO con Stripe real]**

### ADR-045 — Alta autoservicio de comercios (reconsiderar E15) · **NO aprobado por el propietario el 2026-10-29 («No, sigue la plataforma»)**: las tiendas las sigue creando la plataforma desde la consola. No se implementa.

- **Contexto.** El 2026-10-20 el propietario **no aprobó** E15 (alta de tienda por cuenta propia): las tiendas las crea la plataforma. La misión de hoy pide alta autoservicio con meta de «tienda publicada en menos de 1 hora sin ayuda». Las dos indicaciones se contradicen, así que se pregunta antes de construir nada.
- **Decisión propuesta (si se aprueba).**
  1. **Registro** con correo y código (ya existe), verificación en dos pasos obligatoria (ya existe) y aceptación de los Términos del servicio. Se guarda la versión aceptada; los borradores están en `docs/legal/plataforma/`.
  2. Crea **una organización propia** con la persona como `org_owner` y un plan de prueba con límites bajos.
     - Nunca da permisos de plataforma: no es la «ruta pública que convierte al primero en administrador» que el propietario prohibió.
  3. Sigue el onboarding que ya existe:
     - giro y plantilla;
     - nombre, logo y colores;
     - pagos;
     - envíos;
     - checklist de lanzamiento con bloqueos explicados.
  4. **Controles contra abuso:**
     - límite de altas por IP y por correo;
     - la tienda nace en borrador;
     - plan de prueba con pocos productos;
     - la consola ve las altas nuevas en Métricas;
     - suspensión con motivo (ya existe).
- **Riesgo abierto.** Sin la política de contenido (ADR-042, aplazado), cualquiera podría abrir una tienda de productos prohibidos con el nombre de la plataforma. Mitigación mínima propuesta: que las tiendas nuevas por alta propia queden «en revisión» hasta que la plataforma las apruebe para publicar.
- **Preguntas para el propietario.**
  1. ¿Ahora sí apruebas el alta autoservicio?
  2. ¿Tiendas nuevas con aprobación manual antes de publicar, o publicación directa?
  3. ¿Límites del plan de prueba (productos y días)?

### ADR-046 — Datos al terminar el servicio: exportar y anonimizar · **aprobado por el propietario el 2026-10-29 («Sí, anonimizar»)**. Plazo de conservación de operaciones: lo confirma el abogado.

- **Contexto.** La misión pide exportación y **borrado** de datos por tienda. La exportación ya existe (productos, inventario, pedidos y clientes en CSV). El borrado choca con dos reglas del proyecto:
  - los pedidos, pagos, movimientos y auditoría nunca se borran (regla 9);
  - los snapshots de los pedidos son inmutables, y guardan nombre, correo y dirección del comprador.

  Además, la ley fiscal obliga a conservar las operaciones durante años.

- **Decisión propuesta.**
  1. Al cerrar la tienda, la exportación completa queda disponible 30 días.
  2. Pasado ese plazo:
     - se **borran** fotos, productos, páginas, tema y clientes sin pedidos;
     - en clientes y pedidos se **anonimizan** los datos personales del comprador (nombre, correo, teléfono y dirección se reemplazan por «Anonimizado»);
     - montos, fechas, productos vendidos e inventario se conservan.
  3. La anonimización sería la **única excepción** a la inmutabilidad del snapshot, hecha por una función del sistema auditada. Es un cambio de contrato crítico (GATE0 §43): por eso es ADR.
- **Preguntas para el propietario.**
  1. ¿Apruebas anonimizar en lugar de borrar los pedidos?
  2. ¿Plazos: 30 días para descargar y [N años, según el abogado] para conservar operaciones?

- **Implementación (2026-10-29), migración `20261029000600`.**
  - `system.anonymize_closed_stores` corre con el mantenimiento, de 5 tiendas por corrida, para tiendas cerradas hace más de 30 días.
  - **Pedidos:** se reemplazan correo, nombre, teléfono, nota y dirección; de la dirección quedan país y estado.
  - **Clientes:** mismo resultado que «Borrar datos»; sus direcciones guardadas se borran.
  - **Carritos y opiniones:** se quitan correo, dirección y autor.
  - Montos, fechas y productos no cambian; nada se borra de pedidos ni de la auditoría.
  - **La excepción:** el guardián de pedidos acepta el cambio solo con la marca de la transacción y solo con los valores anónimos exactos. Lo mismo para el autor de una opinión.
  - **Paso 2** (2026-11-03, migración `20261029001500`):
    - **Archivos:** una hora después de anonimizar, el worker borra todo objeto de `store-media` y `store-uploads` bajo el id de la tienda (fotos, copias por tamaño, subidas pendientes) con Storage Admin (SR-2: la ruta sale de la base y empieza por el id de la tienda). Al no quedar ninguno, `stores.files_purged_at` y auditoría `store.files_purged`. Las filas de `media` se conservan: no tienen datos personales y borrarlas chocaría con las FK del catálogo.
    - **Cuentas de compradores:** al anonimizar se anotan sus ids de Auth en `system.auth_user_purge_queue` (el vínculo se pierde al anonimizar) y la base decide cuáles nadie más usa (otra tienda, un equipo, la plataforma). **El borrado espera ADR-055.**
    - Pruebas: pgTAP 120 e integración `anonymized-purge`.
  - Los registros de auditoría con datos enmascarados se conservan (regla 9).
  - Pruebas: pgTAP 111 (19), integración vía el mantenimiento real, y las pruebas anteriores de pedidos y opiniones en verde. No tiene pantalla, así que no hay E2E: es un proceso automático.

### ADR-047 — Integraciones: orden y alcance · **aprobado por el propietario el 2026-10-29: primero recuperación de carritos, después envíos** (cada una con su ADR corto)

Evaluación sin costos verificados: los precios de cada proveedor quedan [NO VERIFICADO] hasta revisarlos con cuenta.

| Integración                       | Valor para el comercio                       | Esfuerzo y riesgo                                                                              | Propuesta       |
| --------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------- | --------------- |
| Recuperación de carritos (correo) | Recupera ventas; usa el correo que ya existe | Bajo. Solo a compradores que aceptaron publicidad (`accepts_marketing` ya existe)              | **1.º**         |
| Envíos con cotización y guías     | Ahorra capturar guías a mano                 | Medio. Agregador (Skydropx o Envía) con cuenta del comercio o de la plataforma; costo por guía | **2.º**         |
| Facturación CFDI                  | Obligatoria para muchos clientes empresa     | Medio-alto: responsabilidad fiscal; requiere un PAC y los datos fiscales de cada comercio      | 3.º             |
| WhatsApp (estado del pedido)      | Canal preferido en México                    | Medio: API oficial de Meta con verificación de negocio y costo por conversación                | 4.º             |
| Cupones por producto o categoría  | Promociones                                  | Ya hay cupones básicos; lo avanzado quedó pospuesto por el propietario (ADR-036)               | Sigue pospuesto |

- **Pregunta para el propietario.** ¿Apruebas empezar con la recuperación de carritos y después los envíos? Cada integración tendría su propio ADR corto con proveedor y costos antes de construirse.

### ADR-048 — Recuperación de carritos por correo · **aprobado por el propietario el 2026-10-29: opción B, a todos como recordatorio con enlace de baja**. PENDIENTE DE REVISIÓN legal: el abogado debe confirmar que cumple la ley de datos personales.

- **Contexto.** ADR-047 aprobó empezar por aquí.
  - Proveedor: el correo que ya usa la plataforma (Resend). No agrega dependencias. El costo por correo depende del plan de Resend del propietario [NO VERIFICADO].
  - Hecho del código: el consentimiento de publicidad del comprador hoy **solo se guarda al hacer el pedido** (`orders.accepts_marketing`) o en su cuenta de cliente (`customers.accepts_marketing`). El carrito guarda el correo, pero no el consentimiento.
- **Decisión propuesta.**
  1. Un solo correo por carrito, 3 horas después de la última actividad, si el carrito tiene correo, productos con existencias y no terminó en pedido.
  2. Lleva el enlace de vuelta al carrito y un enlace para no recibir más; no lleva descuentos automáticos.
  3. Cada tienda lo activa o desactiva en **Ajustes → Notificaciones**. Viene desactivado.
  4. Se mide cuántos carritos se recuperan (pedidos pagados que vienen del enlace).
- **Pregunta legal para el propietario:**
  - **Opción A (segura):** el correo sale solo a quien marcó «acepto recibir promociones». Se agrega la casilla en el paso del correo del checkout.
  - **Opción B:** el correo sale a todo el que escribió su correo, como recordatorio de servicio. Recupera más, pero tu abogado debe confirmar que cumple la ley de datos personales.

### ADR-049 — Envíos con cotización y guías · **el propietario eligió Skydropx con la cuenta de cada comercio (2026-10-29)**. Bloqueado: hace falta que el propietario pida a Skydropx la documentación y credenciales de su API; no se construye con una API supuesta.

- **Opciones evaluadas** (fuentes públicas; precios [NO VERIFICADO]):
  - **Envía (envia.com):**
    - API documentada públicamente, con sandbox (`api-test.envia.com`): cotizar (`/ship/rate/`), generar guía, recolección y rastreo.
    - Las guías se pagan con **saldo prepagado** de la cuenta.
  - **Skydropx:**
    - Más de 30 paqueterías (FedEx, Estafeta, DHL, Paquetexpress, Redpack).
    - Precios **bajo cotización**, facturados en USD según una tienda de apps.
    - Su documentación de API no fue accesible desde aquí.
- **Decisión propuesta.** **Envía**, porque su API y su sandbox son públicos, así que se puede construir y probar sin esperar un contrato.
  - Cada comercio conecta **su propia cuenta** y saldo, como con Mercado Pago (ADR-041). PRUVA no adelanta el costo de las guías.
  - Al surtir un pedido, el panel cotiza, compra la guía y guarda el número de rastreo en el envío que ya existe.
- **Preguntas para el propietario.**
  1. ¿Envía o Skydropx?
  2. ¿Cuenta de cada comercio (recomendado) o una cuenta de PRUVA que revende guías? Revender implica cobrar y facturar las guías.

## 30. Comprar y pagar sin errores (2026-10-29)

Contexto: misión «que comprar y pagar funcione sin errores y que el correo salga solo cuando corresponde». Lo que ya existía y se mantiene:

- El pedido nace «Pendiente de pago» y **solo** pasa a pagado cuando:
  - llega el webhook firmado;
  - **y** al volver a consultar el cobro en la API del proveedor coinciden el monto, la moneda, la referencia y la cuenta.
- La redirección del navegador nunca cambia el estado (regla 11).
- Hay reconciliación cada 10 minutos.
- Reintentar el pago reutiliza el mismo pedido (clave de idempotencia del checkout).
- Los 15 escenarios están probados con el simulador (`docs/runbooks/mercadopago-escenarios.md`).

### ADR-050 — Aviso «Pago pendiente» para OXXO y SPEI · **PROPUESTO, espera decisión del propietario**

- **Hoy:**
  - Con Mercado Pago, un pago en OXXO o SPEI que queda pendiente **no envía ningún correo** al comprador. Sus instrucciones solo las ve en Mercado Pago al pagar.
  - Con el método manual (transferencia de la tienda), el comprador recibe «Recibimos tu pedido» con las instrucciones de pago.
  - En ningún caso se envía la confirmación de compra antes del pago. Esto ya cumple lo que pide la misión.
- **Propuesta:** un correo distinto, «Tu pedido #N está pendiente de pago», cuando el cobro de Mercado Pago queda `pending` por pago en efectivo o transferencia. Llevaría:
  - el total a pagar y la fecha límite (la del pedido);
  - un botón **«Completar mi pago»** que abre la página del pedido; desde ahí se vuelve a la ficha de pago de Mercado Pago;
  - la aclaración de que la confirmación llega cuando el pago se acredite.
- **Reglas:**
  - un solo aviso por pedido, con la clave `payment.pending:<pedido>`;
  - no se envía si el pedido ya se pagó o venció;
  - el aviso al dueño de la tienda sigue igual.
- **Preguntas:**
  1. ¿Se envía el aviso de pago pendiente? Opciones: sí, solo con OXXO y SPEI (recomendado); sí, con cualquier pago pendiente; o no.
  2. ¿Un recordatorio 24 horas antes de que venza? Recomiendo no, por ahora.

### ADR-051 — Respaldo si se suspende una cuenta de Mercado Pago · **PROPUESTO, espera decisión del propietario**

- **Riesgo:** Mercado Pago puede suspender la cuenta de un comercio o la de la plataforma. Según notas de prensa de 2025, la suspensión puede ser temporal o permanente. La política oficial de México no fue accesible desde el entorno [NO VERIFICADO].
- **Lo que ya existe:**
  - **Cuentas separadas:** cada comercio cobra con **su propia** cuenta de Mercado Pago (ADR-041). La suspensión de una cuenta no detiene a las demás tiendas.
  - **Pago manual por transferencia:** proveedor `manual`. La tienda pone su CLABE e instrucciones, el pedido queda pendiente y la tienda lo marca pagado al ver el depósito, con auditoría. Funciona hoy y sirve como respaldo inmediato.
  - **Adaptador de Stripe Connect:** probado con el simulador; con OXXO en Stripe.
- **Propuesta:**
  1. **Respaldo inmediato:** si falla Mercado Pago, la tienda activa «Transferencia» desde Ajustes → Pagos en minutos. El runbook `pagos.md` dice cómo.
  2. **Segundo procesador con tarjeta:** Stripe, porque ya está hecho. Hay que configurar las llaves de la plataforma y que cada comercio conecte su cuenta.
  3. **Conekta u OpenPay** (ambos de México, con tarjeta, OXXO y SPEI): evaluarlos cuando las páginas oficiales sean accesibles. Las comisiones en fuentes de terceros no coinciden entre sí [NO VERIFICADO]. Construir un tercer adaptador cuesta como el de Mercado Pago (un adaptador con webhook firmado, reconciliación y reembolsos). Solo se recomienda si Stripe no sirve para un comercio.
- **Pregunta:** ¿apruebas Stripe como segundo procesador y aplazas Conekta y OpenPay hasta tener sus comisiones oficiales?

### ADR-052 — Fraude y contracargos: reglas básicas · **PROPUESTO, espera decisión del propietario**

- **Lo que ya existe:**
  - límite de pedidos por correo al día;
  - límite de intentos con códigos de descuento;
  - límites por IP en el checkout;
  - contracargos y reembolsos externos detectados por webhook (ADR-043): el pedido queda en atención y se avisa a la tienda;
  - todo cambio de estado queda en la auditoría.
- **Propuesta:**
  1. **Revisión manual de pedidos sospechosos.** Un pedido pagado queda marcado «Revisar antes de enviar» si:
     - supera un monto, por ejemplo $10,000 MXN, ajustable por tienda;
     - o es la primera compra del correo con un total mayor a 3 veces el ticket promedio de la tienda;
     - o la dirección de envío no coincide con el estado de la tarjeta, cuando el proveedor lo informe.

     La tienda confirma o cancela con reembolso.

  2. **Evidencia de entrega:** guardar en el envío la guía, la paquetería, la fecha de entrega y, si existe, el enlace del acuse de la paquetería. Sirve para responder un contracargo. El panel ya guarda guía y paquetería; faltan el acuse y una vista de «evidencia» para descargar.
  3. **Límites:** monto máximo por pedido en tiendas nuevas durante sus primeros 30 días (por ejemplo $20,000 MXN).
- **Preguntas:**
  1. ¿Montos de revisión y límite (los de arriba u otros)?
  2. ¿Se aplica a todas las tiendas o cada tienda lo activa?

### ADR-053 — Categorías que la plataforma bloquea (retoma ADR-042) · **RECHAZADO por el propietario 2026-11-04**

- **Contexto:**
  - El propietario aplazó ADR-042 el 2026-10-29.
  - La regla 9 del propietario (2026-10-29) pide bloquear vapeadores y cigarros electrónicos, armas, drogas ilegales y medicamentos controlados sin autorización.
  - Mercado Pago también prohíbe vender, entre otros, estupefacientes, armas, flora y fauna protegidas y artículos que violan propiedad intelectual. Fuente: notas de prensa de 2025 y la página oficial de Brasil (mercadopago.com.br/ajuda/3264). La página oficial de México no fue accesible desde el entorno [NO VERIFICADO].
- **Propuesta:**
  - Usar el mecanismo que ya existe: los términos prohibidos de las reglas de cumplimiento. Hoy bloquean publicar un producto o una sección que los contenga.
  - Agregar una lista de la **plataforma**, que ninguna tienda puede desactivar: «vapeador», «vape», «cigarro electrónico», «pod de nicotina», «arma», «pistola», «munición», «cannabis/THC» (salvo CBD con permiso), «receta médica», «antibiótico», «controlado».
  - La lista se edita desde la consola por la plataforma, con auditoría.
  - **Es un filtro de texto, no una garantía:** la revisión humana sigue siendo necesaria.
  - Términos y política de contenido: PENDIENTE DE REVISIÓN por abogado.
- **Pregunta:** ¿apruebas la lista base (o qué agregas o quitas) y que la plataforma la imponga a todas las tiendas?

## 31. Auditoría de amenazas (2026-10-29)

Modelo de amenazas: `docs/audit/AMENAZAS.md`. Registro de riesgos: `docs/audit/RIESGOS.md`. Informe: `docs/phases/AUDITORIA-AMENAZAS-2026-10-29.md`.

### ADR-054 — Datos personales enmascarados para roles que no los necesitan · **PROPUESTO, espera decisión del propietario**

- **Hallazgo (AUD-04, severidad media):** los roles `viewer` (solo lectura) e `inventory_manager` tienen `orders.read` y, el primero, `customers.read`. Hoy ven el correo, el teléfono y la dirección completos de los compradores. Evidencia: `select … from public.role_permissions` (informe, sección 2).
- **Propuesta:**
  1. Permiso nuevo `customers.pii`. Lo tienen el dueño, `store_admin`, `order_manager` y `support_agent`.
  2. Sin ese permiso, las lecturas de pedidos y clientes muestran el correo enmascarado (`a***@dominio.com`), el teléfono con los últimos 4 dígitos y la dirección solo con ciudad y estado.
  3. Las exportaciones CSV exigen `customers.pii`.
  4. Pruebas pgTAP por rol y E2E del panel con un `viewer`.
- **Por qué es ADR:** cambia el contrato de permisos y de lectura de pedidos (GATE0 §43).
- **Pregunta:** ¿apruebas esta lista de roles con acceso a datos personales completos?

## 32. Cabos sueltos (2026-11-03)

- **Rotación de `PAYMENT_CREDENTIALS_KEY`** (migración `20261029001200`): `PAYMENT_CREDENTIALS_KEY_PREVIOUS` permite leer con la clave anterior mientras la pasada diaria vuelve a cifrar todo con la nueva; escritura condicional para no pisar una renovación. Pasos en `docs/runbooks/rotacion-de-claves.md`.
- **Llaves e índices** (migración `20261029001300`): `system.auth_login_intents` tiene llave primaria e índice por tienda; 20 índices para llaves foráneas que crecen (pedidos, carritos, catálogo). La metaprueba 118 exige llave primaria en toda tabla e índice en toda FK salvo una lista justificada.
- **Avisos al dueño** (migración `20261029001400`, cierra D-F2-16 y D-F2-20): suspender, reactivar o cerrar desde la plataforma y transferir la propiedad encolan un correo (`tenant.owner_notice`). El motivo que escribe la plataforma es nota interna y no viaja. La transferencia avisa a quien entrega («Si no fuiste tú…») y a quien recibe. Textos PENDIENTES DE REVISIÓN.

### ADR-055 — Borrar cuentas de compradores de tiendas anonimizadas · **PROPUESTO, espera decisión del propietario**

- **Contexto.** ADR-046 (aprobado) anonimiza a los compradores 30 días después de cerrar una tienda. Su cuenta de acceso (Supabase Auth: correo verificado) sigue existiendo. Borrarla exige la API de administración de Auth con service role, y la lista cerrada de GATE0 §11.5 (SR-1) solo prevé banear, resetear MFA e invalidar sesiones, a petición de una persona autorizada. Agregar «borrar cuenta» por un proceso automático cambia un contrato crítico (GATE0 §43, RC-02).
- **Propuesta.**
  1. Ampliar SR-1 con «borrar la cuenta de un comprador que ninguna tienda, equipo ni la plataforma usa, después de anonimizar su tienda (ADR-046)».
  2. La base decide qué cuentas (`system.auth_user_purge_batch` y una segunda comprobación justo antes de borrar); el worker solo ejecuta. Cada cuenta borrada deja auditoría `privacy.buyer_account_deleted`, sin correo.
  3. El código ya está hecho y probado (pgTAP 120, integración), pero **apagado**: el job no recibe la función de borrado hasta que lo apruebes.
- **Riesgo.** Una cuenta borrada no se recupera; si la persona vuelve, crea una nueva con el mismo correo. Una cuenta que se sigue usando en otra tienda nunca se borra.
- **Pregunta:** ¿apruebas que la plataforma borre esas cuentas automáticamente?

## 33. Misión de mejoras 2026-11 (2026-11-03)

- **D-MEJ-01. Interruptores por tienda en la tienda.** `src/server/storefront/flags.ts` lee `storefront.get_store_flags` una vez por request, sin caché entre requests. Si la lectura falla, todo queda apagado. Cada cambio visible de la misión va detrás de su interruptor, apagado por defecto.
- **D-MEJ-02. Portada de imágenes (`image_carousel`), extensión de ADR-034** (como D-POR-02 y D-POR-04). Es un tipo de bloque nuevo, con las mismas reglas en SQL y en Zod (paridad) y solo aditivo. No toca contratos críticos de GATE0 §43: precios, pedidos, pagos, RLS, roles y autenticación quedan igual.
  - Solo imágenes, con texto alternativo obligatorio que pasa por cumplimiento. Las imágenes deben ser banners listos de la misma tienda.
  - Estilos sin `style=` en el HTML (CSP con nonce): el punto focal va en un `<style>` con nonce y el arrastre se mueve desde JavaScript.
  - Evidencia y reversa: `docs/audit/parte-b/LEEME.md`.
- **D-MEJ-03. Cuentas en staging.** La causa raíz es que no hay proveedor de correo (`docs/plan/DIAGNOSTICO-CUENTAS.md`). No se cambió código ni cuentas.

## 34. Cobro con Mercado Pago en `demo2` (2026-11-04)

- **D-MEJ-04. Teléfono con puntos, diagonales o «ext.».** La base solo acepta dígitos, espacios, paréntesis, guiones y «+». Los compradores escriben `222.123.4567`, y el pedido se rechazaba. La acción del checkout normaliza el teléfono antes de guardarlo (`src/lib/checkout/phone.ts`). No cambia la regla de la base, ni precios, ni pagos.

### ADR-056 — Correo «pendiente de pago» para OXXO y transferencia de Mercado Pago · **APROBADO 2026-11-04**

- **Hoy:**
  - El correo «Recibimos tu pedido… queda pendiente de pago» sale solo con el pago manual.
  - Con Mercado Pago, el comprador que elige OXXO o transferencia no recibe nada hasta que paga. Entonces recibe la confirmación, una sola vez: la clave de envío es pedido + plantilla + destinatario.
- **Propuesta:**
  - `system.apply_payment_status` encola `payment.pending` la primera vez que un cobro de Mercado Pago pasa a pendiente, con clave única `payment.pending:<id del cobro>`.
  - El trabajador manda «Tu pedido {número} está pendiente de pago». Lleva productos, total, dirección y el enlace al pedido.
  - No sale si el pedido ya está pagado o cancelado.
- **Lo que no cambia:**
  - la firma del webhook;
  - la nueva consulta a Mercado Pago;
  - la comparación de monto y moneda;
  - la idempotencia;
  - «pagado» solo por webhook o conciliación.
- **Por qué ADR:** toca una función de pagos (GATE0 §43). Va con migración aditiva, pgTAP y prueba de integración.
- **Implementación (2026-11-04):**
  - migración `20261104000300`: interruptor `payment_pending_email` y `system.request_payment_pending_notice`;
  - el webhook y la conciliación la llaman después de aplicar el cobro;
  - trabajo `payment.pending` y plantilla `orderPendingPaymentEmail`;
  - `apply_payment_status` no cambió;
  - pruebas: pgTAP 123, integración (webhook y notificaciones) y unitaria.

- **D-MEJ-05. Campos de 16 px en el celular (`mobile_input_size`).** El iPhone acerca la página al tocar un campo de menos de 16 px. Con el interruptor, la tienda y el panel ponen `data-mobile-inputs`, y una regla de `globals.css` (solo por debajo de 640 px y fuera de `@layer`) fija esos campos en 16 px. El interruptor está apagado por defecto, es por tienda y no toca datos ni contratos.

- **D-MEJ-06. Mantenimiento sin depender solo del cron.** En staging nunca corrieron `orders.expire` ni `payments.reconcile`, porque solo los encolaba `/api/jobs/run`, que llama el cron. Ahora `processQueueSoon` también llama `system.enqueue_maintenance()`, como mucho una vez por minuto por instancia. Esa función ya existía y es idempotente por minuto, hora o día. La lista de pedidos del panel retoma la cola (`resumeQueue`).
  - No cambia el contrato de la cola (_Job_, GATE0 §43): no hay forma nueva de encolar ni tipos nuevos.
  - El cron sigue siendo el respaldo.
  - Prueba E2E: `maintenance.spec.ts` (falla antes, pasa después).

### ADR-057 — Guías de paquetería desde el pedido · **APROBADO 2026-11-04, con Skydropx** (falta la cuenta de pruebas)

- **Hoy:** la tienda genera la guía fuera (en la página de la paquetería) y copia el número al pedido.
- **Propuesta:** integrar un agregador mexicano, **Skydropx** o **Envia.com**. Con una sola cuenta se cotiza y se compra la guía de Estafeta, FedEx, DHL, Redpack y otras.
  1. En el pedido, el botón «Cotizar guía» muestra opciones con precio y días. Peso y medidas salen de las variantes; la dirección, del pedido.
  2. «Comprar guía»: se paga con el saldo de la cuenta del comercio en el agregador. El número de guía, la paquetería y la etiqueta en PDF se guardan en el envío. Se registra el envío y sale el correo «va en camino» actual.
  3. El webhook del agregador actualiza el rastreo, y «entregado» se marca solo.
- **Reglas:**
  - la llave del agregador de cada tienda se cifra con `PAYMENT_CREDENTIALS_KEY` (como las de Mercado Pago);
  - la compra de la guía va fuera de cualquier transacción, con clave de idempotencia por envío;
  - el webhook va firmado;
  - interruptor por tienda, apagado.
- **Qué decide el propietario:**
  1. ¿Skydropx o Envia.com? Recomendado: Skydropx, por su API documentada y su sandbox.
  2. ¿La guía la paga la tienda con su saldo? Recomendado: sí; la plataforma no cobra envíos.
- **Tiempo:** 3–5 días después de tener la cuenta de pruebas del agregador.

### ADR-058 — Facturación CFDI 4.0 para los compradores · **APROBADO 2026-11-04; PAC: Facturapi (2026-11-10, «Continúa con lo más recomendado»)** (falta la cuenta de pruebas)

- **Hoy:** no existe. La tienda solo guarda su RFC (`stores.tax_id`).
- **Propuesta:** un PAC con API, **Facturapi** o **Facturama**.
  1. La tienda sube su CSD (certificado y llave) **directo al PAC**, que lo resguarda. PRUVA no guarda el CSD.
  2. El comprador pide factura desde la página de su pedido (RFC, razón social, régimen, CP y uso del CFDI) dentro del mes de la compra.
  3. La factura se timbra con los datos del pedido pagado. El snapshot del pedido no cambia (regla 9). El XML y el PDF se envían por correo y se guardan para la tienda.
  4. Cancelación y nota de crédito al reembolsar, desde el panel.
- **Reglas:**
  - el RFC del comprador es dato personal (se enmascara en registros);
  - el timbrado va fuera de transacción, con idempotencia por pedido;
  - interruptor por tienda, apagado.
- **Qué decide el propietario:**
  1. ¿Facturapi o Facturama? Recomendado: Facturapi, por su API y su modo de prueba.
  2. ¿Factura global diaria para las ventas sin factura? La pide el SAT. Recomendado: sí, automática.
  3. Revisión de un contador antes de encender.
- **Tiempo:** 3–5 días después de tener la cuenta de pruebas del PAC.

- **D-MEJ-07. Ajustes → Funciones (2026-11-04, pedido del propietario).** La tienda enciende o apaga en su tienda las funciones marcadas `feature_flags.store_toggle`: portada de imágenes, barra de categorías, mensajes de envío, campos de 16 px y correo «pendiente de pago».
  - **Cómo:** `public.store_set_feature` exige `store.update`, escribe solo la excepción de alcance `store` de esa tienda y deja auditoría `store.feature_changed`. El kill switch de la plataforma manda.
  - **Fuera de la lista:** pagos, planes y funciones de cobro no aparecen.
  - **Cambio de valor por defecto:** la portada de imágenes nace encendida para todas las tiendas. La prueba pgTAP 122 y la E2E de la portada se actualizaron a ese comportamiento; no se desactivó ninguna.
  - **Pruebas:** pgTAP 124 (permiso, lista cerrada, aislamiento entre tiendas, kill switch y auditoría) y E2E `store-features`.

## 35. Auditoría global (2026-11-05)

Detalle y plan en `docs/plan/AUDITORIA-GLOBAL-2026-11-05.md`.

### ADR-059 — Medios diferidos de Mercado Pago (OXXO, transferencia, cajero) frente al vencimiento del cobro · **APROBADO por el propietario el 2026-11-05 («Continue con lo mas recomendado»)**, opción A

- **Problema (verificado en el código):**
  - El cobro vence en `reservation_ttl_minutes − 2 minutos`, es decir, de 8 a 118 minutos (30 por defecto).
  - Ese vencimiento se manda a Mercado Pago como `expiration_date_to`.
  - Un pago en OXXO o por transferencia tarda horas o días, así que el cliente no alcanza a pagar.
- **Opción A (recomendada para arrancar):** excluir los medios diferidos de la preferencia (solo tarjeta y saldo de Mercado Pago).
- **Opción B:** vencimiento propio de 72 horas para esos medios y reserva de stock extendida solo para esos intentos.
- **Lo que no cambia:** la firma del webhook, la comparación de monto y moneda, y la idempotencia.
- **Por qué ADR:** toca el cobro (GATE0 §43).
- **Decisión:** opción A.
- **Implementación:**
  - `src/server/payments/mercadopago.ts`: la preferencia manda `payment_methods.excluded_payment_types` con `ticket`, `bank_transfer` y `atm` (`DEFERRED_PAYMENT_TYPES`), y el proveedor declara `delayedMethods: false`.
  - El sello «OXXO» del pie de la tienda no se muestra aunque la tienda lo haya marcado (`paymentBadges`); en Apariencia se explica por qué.
  - El manejo de un cobro diferido pendiente se queda igual (ADR-056): sigue cubriendo una ficha emitida antes del cambio.
  - Pruebas: unitarias de `mercadopago` y `payment-badges`; la E2E de Mercado Pago comprueba la exclusión en la preferencia y la de Apariencia, que el pie ya no muestra OXXO.
- **Para volver a ofrecer OXXO** hace falta la opción B (vencimiento propio y reserva extendida), con su propio ADR.

### ADR-060 — Retención y limpieza de datos · **APROBADO por el propietario el 2026-11-05 («Continue con lo mas recomendado»)**

- **Hoy:**
  - `system.purge_finished_jobs` y `system.maintain_audit_partitions` existen y nadie las llama.
  - Las particiones de auditoría llegan hasta octubre de 2028.
  - `notification_deliveries`, `payment_events`, `import_job_rows`, `security_events` y `carts` no tienen ninguna limpieza.
- **Propuesta:**
  - Particiones de auditoría: mantenimiento semanal (no borra nada; se hace sin esperar este ADR).
  - Trabajos terminados: 30 días; fallidos: 90 días.
  - Filas crudas de importación: 30 días.
  - Notificaciones: 12 meses.
  - Eventos de pago: 24 meses.
  - Eventos de seguridad: 24 meses.
  - Carritos abandonados: 90 días.
- **Nunca se borran:** pedidos, pagos, movimientos de inventario ni auditoría (regla 9).
- **Ajuste al implementar (más conservador que la propuesta):** los **eventos de pago** y los **eventos de seguridad** no se borran. Son historia de pagos y de auditoría, que la regla 9 protege. Su tamaño se vigila con la salud de la plataforma; si algún día pesan, se archivan con otro ADR, sin borrarlos.

### ADR-061 — Devoluciones y cambios · **APROBADO por el propietario el 2026-11-05 («Continue con lo mas recomendado»)**

- **Hoy:** solo existen los estados de «devuelto» y el texto de la política.
- **Propuesta:**
  - El cliente solicita la devolución desde la página de su pedido, con motivo y plazo configurable por tienda.
  - La tienda aprueba o rechaza, registra la recepción, y reembolsa o cambia.
  - Se repone el stock solo si la tienda lo indica.
  - Correos al cliente, auditoría y detrás de un interruptor por tienda.
- **Por qué ADR:** toca reembolsos y existencias.
- **Decisión:** aprobado. Los reembolsos usan el flujo que ya existe (`refunds-job`); la devolución no crea otro camino de dinero.

### Node 24 (auditoría global, paso 14) · **APROBADO por el propietario el 2026-11-05 («Continue con lo mas recomendado»)**

- Subir `.nvmrc`, `engines` y el CI a Node 24 antes del 2027-03-31, con todas las suites en verde.

### ADR-063 — Apariencia avanzada: nuevas opciones de diseño del tema · **APROBADO por el propietario el 2026-11-05 («Si realmente es conveniente prosigue»); fase B-1 hecha (D-MEJ-21)**

- **Pedido:** que cada tienda tenga su propia esencia y personalidad con una sección de Apariencia mucho más avanzada. Plan completo en `docs/plan/PLANTILLAS-APARIENCIA-PRODUCTOS-2026-11.md`.
- **Hoy (verificado):** 10 tipografías, 4 radios, 2 estilos de botón, 3 sombras, 3 densidades, 15 bloques de portada. La base valida el tema campo por campo (`app.theme_settings_valid`), y el esquema del tema es un contrato crítico (GATE0 §43).
- **Propuesta:** agregar opciones **con valores fijos, opcionales y compatibles hacia atrás** (si no están, la tienda se ve igual que hoy):
  - tarjeta de producto: estilo, proporción de la foto, efecto al pasar el cursor, forma de las etiquetas;
  - encabezado: clásico, centrado, mínimo o con búsqueda grande;
  - portada: variantes del bloque principal;
  - secciones: fondo y separador;
  - tipografía: escala, mayúsculas en títulos, espaciado y 6 familias nuevas;
  - modo claro u oscuro con contraste validado;
  - movimiento sutil que respeta «reducir movimiento».
- **Lo que no cambia:** sin CSS ni JavaScript libre de la tienda (regla 13), contraste AA validado en la base y en el panel, publicación auditada y todo detrás de un interruptor por tienda apagado.
- **Costo:** una migración aditiva que amplía `app.theme_settings_valid`, cambios en el esquema Zod y en el render de la tienda, y 6 paquetes `@fontsource-variable/*` (dependencia nueva, regla 16; se justifican por familia antes de instalar).
- **Decisión:** aprobado con la condición de que convenga. Se hace por partes, empezando por lo que más se nota y menos riesgo tiene:
  - **B-1 (hecha, D-MEJ-21):** tarjeta de producto (estilo, proporción y ajuste de la foto, efecto al pasar el cursor, alineación), títulos (mayúsculas, espaciado, peso, escala) y movimiento sutil. Sin dependencias nuevas.
  - **B-2 (siguiente):** variantes de encabezado y de portada, fondo y separador de secciones.
  - **B-3 (después, se justifica antes de instalar):** las 6 familias tipográficas nuevas (dependencias, regla 16) y el modo oscuro con contraste validado.

### ADR-062 — Vigencia del enlace de pedido de invitado · **APROBADO opción A el 2026-11-10 («Continúa con lo más recomendado»); hecho (D-MEJ-23)**

- **Hoy (verificado en el código):** el token del enlace se deriva de la clave de idempotencia del checkout (`guestToken`) y no vence. Quien tenga un correo viejo ve el pedido para siempre.
- **Por qué ADR:** el token es parte del contrato de Checkout (`place_order → guest_token`, GATE0 §43) y de la página del pedido (§16.5).
- **Opción A (recomendada):** el enlace vale 180 días desde la última actividad del pedido (pago, envío, entrega o devolución). Al vencer, la página ofrece «Mandarme un enlace nuevo» al correo del pedido, que renueva la vigencia sin mostrar nada.
- **Opción B:** 90 días fijos, sin renovación; quien tenga cuenta usa «Mi cuenta».
- **Lo que no cambia:** el token sigue sin guardarse en claro (solo su sha256) y una tienda nunca ve pedidos de otra.
- **Decisión:** A. Implementada en D-MEJ-23.

- **D-MEJ-08. Notas de empaque (auditoría global, paso 21).** Interruptor por tienda `order_printing` (apagado; la tienda lo enciende en Ajustes → Funciones).
  - **Pantallas:** `/pedidos/[id]/imprimir` (un pedido) y `/pedidos/imprimir` (hasta 50 de «Por surtir», del más antiguo al más reciente).
  - **Permisos:** los mismos que el detalle del pedido. La dirección y el teléfono salen de `orders_get_contact`, que exige `customers.pii.read`; sin ese permiso la nota sale sin datos del cliente.
  - **Contenido:** cada línea muestra lo que falta por enviar (pedido − cancelado − enviado) y no lleva precios.
  - **Impresión:** CSS `@media print` sin JavaScript de terceros (solo `window.print`).
- **D-MEJ-09. Particiones de auditoría con mantenimiento (auditoría global B1).** `system.enqueue_maintenance` mantiene 24 meses de particiones por delante y `system.platform_health` avisa (`audit_partitions`). No borra nada; la retención de datos espera el ADR-060.
- **D-MEJ-10. Resumen semanal a la dueña (auditoría global, paso 19).** Interruptor por tienda `weekly_summary` (apagado; en Ajustes → Funciones).
  - **Cuándo:** el mantenimiento encola un trabajo por semana ISO a partir del lunes 8:00, hora del centro de México (`system.weekly_summary_window`).
  - **Datos:** `system.weekly_summaries` (solo el worker) calcula, por tienda con el interruptor:
    - ventas y pedidos de 7 días contra los 7 anteriores;
    - reembolsos;
    - por surtir, en atención y pendientes de pago;
    - carritos abandonados;
    - stock bajo (5) y lo más vendido (3).
  - **Destinatarios:** los de los avisos de la tienda o, si no hay, su correo de contacto.
  - **Sin repetir:** clave única por semana, tienda y destinatario.
  - **Pruebas:** pgTAP 128, integración `weekly-summary` y unitarias.
- **D-MEJ-11. Ayuda dentro del panel (auditoría global, paso 22).** Interruptor por tienda `panel_help` (apagado; en Ajustes → Funciones).
  - **Contenido:** 10 guías cortas en `src/lib/help/guides.ts`, con los nombres reales de botones y campos: pedidos, cobro, envíos, productos, inventario, reembolsos, descuentos, portada, equipo y funciones.
  - **Destino:** cada guía lleva a la pantalla donde se hace la tarea, y una prueba unitaria comprueba que esa pantalla existe.
  - **Acceso:** el enlace «Ayuda» va junto a «Avisos» y usa los interruptores que el layout ya lee, sin consultas extra.
  - **Mantenimiento:** al cambiar el nombre de un botón o campo, actualizar la guía.
- **D-MEJ-12. Retención de datos (ADR-060 aprobado; auditoría global, paso 2).** Migración `20261105000500`.
  - **Trabajo diario `data.retention`** (encolado por `system.enqueue_maintenance`; handler en `src/server/maintenance/retention.ts`): llama `system.purge_retention`, por lotes de 5 000 filas por tabla, hasta 10 lotes por corrida.
  - **Plazos:** trabajos terminados 30 días y fallidos 90; filas crudas de importación 30 días después de terminar (el trabajo y sus totales se quedan con `rows_purged_at`, y una vista previa sin confirmar se cancela); correos entregados 12 meses; carritos sin convertir, sin actividad en 90 días y sin ningún pedido.
  - **Correos entregados:** siguen sin UPDATE. El DELETE solo pasa con la marca local `app.retention_purge` y con más de 12 meses (mismo patrón que `app.inventory_purge`).
  - **Nunca se borran:** pedidos, pagos, eventos de pago, movimientos, auditoría ni eventos de seguridad (ajuste del ADR-060 por la regla 9).
  - **Vigilancia:** `system.maintenance_runs` guarda la última corrida. La salud avisa `retention_stale` a los 8 días sin correr y muestra el tamaño estimado de lo que no se borra. Cada corrida que borra algo deja auditoría `data.retention`.
  - **Panel:** la importación cuyas filas se borraron lo explica, y su CSV de errores responde 410.
  - **Pruebas:** pgTAP 130 (incluye aislamiento: la dueña no corre la purga ni ve el registro), integración `data-retention` y unitarias.
- **D-MEJ-13. Devoluciones (ADR-061 aprobado; auditoría global, paso 18).** Migración `20261105000600`, interruptor por tienda `returns` (apagado; en Ajustes → Funciones).
  - **Cliente:** en la página de su pedido (enlace con token) pide la devolución con unidades, motivo y nota. Solo si el pedido está pagado, ya salió y está dentro del plazo de la tienda (`stores.return_window_days`, 30 por defecto, desde la entrega o, si no se marcó, el envío del último paquete). Una solicitud abierta por pedido; límite de 10 intentos por hora.
  - **Tienda:** Pedidos → Devoluciones. Aprueba (con instrucciones) o rechaza (con motivo obligatorio), registra que llegó y resuelve: reembolso por `app.request_refund` (mismo dinero, idempotencia y reposición que el reembolso del pedido) o cierre con cambio o sin dinero. Permisos: `orders.refund` para decidir y resolver, `orders.fulfill` para recibir, `store.update` para el plazo.
  - **Datos:** `public.return_requests` con RLS forzado (lectura con `orders.read`), FK compuestas, sin DELETE; lo que pidió el cliente no se reescribe y el estado solo avanza (trigger).
  - **Correos:** acuse al cliente y aviso a la tienda; aprobada o rechazada al cliente. El reembolso confirmado usa el correo de siempre.
  - **Pruebas:** pgTAP 131 (44 casos, incluye aislamiento entre tiendas), unitarias de textos y plantillas, E2E `returns`.
- **D-MEJ-15. «Salud de tu tienda» (auditoría global, paso 19, 2.ª parte).** Migración `20261105000700`, interruptor por tienda `store_health` (apagado; en Ajustes → Funciones). Pantalla `/admin/[tienda]/salud`, con enlace «Salud» junto a «Avisos».
  - **Revisa siempre, no solo al lanzar:** quién recibe los avisos de pedidos, pagos activos (aviso si solo hay manuales), tarifas de envío, productos sin foto, productos agotados, políticas publicadas (sin aviso de privacidad es urgente), uso del plan (aviso al 80 %, urgente al 100 %), pedidos pagados con más de 3 días sin enviar y pedidos en atención.
  - **Solo lee** (`public.store_health`, permiso `store.read`). Los umbrales viven en la base; los textos y los enlaces, en `src/lib/store-health/checks.ts`. Una prueba comprueba que cada enlace lleva a una pantalla que existe.
  - **Pruebas:** pgTAP 132 (con aislamiento entre tiendas), unitarias y E2E `store-health`.
- **D-MEJ-16. Reportes de CSP (auditoría global, paso 23).** La CSP lleva `report-uri` (Firefox y Safari) y `report-to csp` con `Reporting-Endpoints` (Chromium), siempre con URL absoluta al panel (`APP_URL/api/csp-report`): en el host de una tienda, `/api/*` es de la tienda.
  - **Receptor `/api/csp-report`:** sin base de datos. Acepta los dos formatos, rechaza lo que no es JSON (400) y más de 16 KB (413), lee como mucho 20 reportes por petición y registra como mucho 30 por minuto por instancia.
  - **Sin datos personales:** de cada URL solo se guardan origen y ruta; nunca la consulta ni el fragmento, porque el enlace del pedido lleva su token en `?t=`.
  - **Pruebas:** unitarias (`csp-report`, `headers`) y E2E `csp-report`.
- **D-MEJ-17. Correos del comprador con el texto de la tienda (auditoría global, paso 20).** Migración `20261105000800`, interruptor por tienda `email_texts` (apagado; en Ajustes → Funciones). Pantalla Ajustes → Correos.
  - **Qué se edita:** el asunto y un mensaje de la tienda en 6 correos (pedido recibido, pago confirmado, enviado, entregado, cancelado y reembolso), con las variables `{nombre}`, `{pedido}` y `{tienda}` y vista previa con un cliente de ejemplo.
  - **Qué no se edita:** los datos del pedido (productos, montos, guía y enlaces) siempre van. Interpretación del paso 20 para que un cambio de texto nunca quite información que el cliente necesita.
  - **Seguridad:** todo es texto. La base quita caracteres de control y limita el largo (asunto de una línea, hasta 150; mensaje hasta 1000); al armar el correo se escapa y los saltos de línea pasan a `<br>` (regla 13). Los correos al personal no se editan.
  - **Datos:** `public.store_email_texts` con RLS forzado (lectura con `store.read`), guardado por `public.email_texts_save` (`store.update`, auditado). Con los dos campos vacíos vuelve al texto de siempre. El worker los lee con `system.store_email_texts`, que devuelve vacío si el interruptor está apagado.
  - **Pruebas:** pgTAP 133 (con aislamiento entre tiendas), unitarias y E2E `email-texts`.
- **D-MEJ-18. Revisión completa de la misión (2026-11-05).** Revisión del código de `255fa7f` a hoy, más los asesores de Supabase en staging. 10 hallazgos, todos verificados y corregidos, cada uno con una prueba que falla antes y pasa después:
  1. Al anonimizar una tienda cerrada (ADR-046) no se borraban las notas de sus devoluciones; ahora sí, y el guardia de `return_requests` solo lo permite dentro de la anonimización (migración `20261105000900`, pgTAP 134).
  2. Desde Ajustes → Funciones, la tienda reemplazaba una excepción que la plataforma había puesto para su tienda; ahora no puede y la ve bloqueada (pgTAP 134).
  3. El resumen semanal ordenaba «stock bajo» como texto (10 antes que 2); ahora por número (pgTAP 134).
  4. En la página del pedido, «el plazo terminó» salía con el plazo vigente cuando no había nada por devolver; la base dice si el plazo pasó (`window_closed`).
  5. Un `$'` en el mensaje de la tienda o en el nombre del cliente se interpretaba como patrón de reemplazo en el correo.
  6. Si fallaba el aviso «pendiente de pago», un cobro ya aplicado se reportaba como error del webhook (500); ahora el aviso es lo único que falla, con su registro.
  7. El receptor de reportes de CSP no respondía la verificación de CORS que manda Chromium desde el host de las tiendas.
  8. El receptor leía completo un cuerpo sin `Content-Length` antes de medirlo; ahora deja de leer al pasar de 16 KB.
  9. La barra de categorías podía alinearse con un enlace viejo al cargar las tipografías.
  10. Skydropx convertía precios a centavos con punto flotante (regla 14); ahora es exacto.
  - **Además:** si la lectura de los textos de la tienda falla (p. ej. código desplegado antes que la migración), el correo sale con el texto de siempre en lugar de no enviarse.
  - **Asesores de Supabase en staging:** sin hallazgos de nivel ERROR. Quedan los ya conocidos: `pg_net` en `public` y protección de contraseñas filtradas (del propietario), funciones `SECURITY DEFINER` ejecutables por `authenticated` (diseño: cada una exige su permiso, metatest 15) y llaves foráneas sin índice o índices sin uso (informativos, ver `docs/audit/escalabilidad-2026-11.md`).
- **D-MEJ-19. Seis plantillas nuevas (plan 2026-11-05, fase A).** Joyería y accesorios, electrónica y gadgets, café y gourmet, juguetes y bebés, papelería y libros, y regalos y flores; ya son 14 con las anteriores. Sin migración ni cambio de contrato: se arman con opciones que el tema ya admite y que las plantillas anteriores casi no usaban (colores por elemento, barra de anuncio, barra de categorías, espaciado y ficha de producto).
  - **Personalidad propia:** cada una con su paleta, su pareja de tipografías, forma de esquinas y botones, encabezado, pie y portada (por ejemplo, joyería: marfil y negro con serifa y botones de contorno; electrónica: encabezado oscuro, azul eléctrico y barra de compra fija; juguetes: lila, píldoras y portada en color tenue).
  - **Dibujos del primer día:** 15 dibujos nuevos para el «anaquel ilustrado» (anillo, collar fino, audífonos, cargador, celular, foco, cuaderno, pluma, libro, flor, peluche, bloques, globo, regalo y tarjeta) con sus palabras clave. «Collar de cadena» o «Collares y dijes» ya no salen como collar de mascota.
  - **Pruebas:** contraste AA de toda la plantilla (paleta, barra de anuncio y colores por elemento, igual que la base), integración que aplica **cada** plantilla en la base real con `store_apply_template`, y la E2E de diseño de 360 a 1920 px con accesibilidad para las 12 plantillas de giro.
- **D-MEJ-20. Pegar filas desde la hoja y hoja simple en español (plan 2026-11-05, fase C).** Sin migración ni cambio de contrato: reutiliza el importador de productos.
  - **Pegar:** en Productos → Importar, un cuadro recibe las celdas copiadas de Excel o Google Sheets. En el navegador se convierten a CSV (`src/lib/imports/paste.ts`) y se mandan como archivo al mismo endpoint de la subida normal: misma validación, misma vista previa por fila, todo o nada y nada cambia hasta confirmar. Dice cuántos productos entendió y qué columnas no usará.
  - **Hoja simple:** un cuarto formato reconocido junto a PRUVA, Shopify y Tiendanube (`translatePlatformCsv`). Se detecta por «Producto» o «Nombre» más «Precio», sin `handle`. Entiende `Producto`, `Descripción`, `Precio`, `Precio anterior`, `Costo`, `Existencias`, `SKU`, `Código de barras`, `Marca`, `Categoría`, `Etiquetas`, `Fotos`, `Peso (g o kg)` y `Estado`/`Publicado`.
  - **Nombre corto automático:** sale del nombre del producto (sin acentos ni signos, único dentro del archivo). Es estable, así que volver a pegar el mismo producto con otro precio lo actualiza en lugar de duplicarlo.
  - **Una fila por producto.** Las categorías deben existir (igual que con el archivo de la plantilla); crearlas al importar queda como siguiente paso.
  - **Pruebas:** unitarias del traductor y del lector de lo pegado (incluye que el límite de tamaño es el del importador), del componente, y E2E `paste-products` (errores por fila, corregir, confirmar, ver los productos y actualizar uno).
- **D-MEJ-21. Personalidad del diseño, tema v5 (ADR-063, fase B-1).** Migración aditiva `20261105001000`: un tema v4 sigue siendo válido y una tienda sin personalidad se ve igual que antes.
  - **Opciones (`personality`, solo valores fijos, sin CSS de la tienda):** tarjeta con borde, plana o elevada; foto 1:1, 4:5 o 3:4, completa o llenando el espacio; al pasar el cursor, acercar, elevar o nada; texto a la izquierda o centrado; títulos en mayúsculas o no, con espaciado junto, normal o abierto, peso delgado, medio o grueso, y escala compacta, normal o grande; movimiento ninguno o sutil.
  - **Base:** `app.theme_personality_valid` y `app.theme_settings_valid` la validan campo por campo (paridad con Zod en `theme-schema-cases.ts`). Viaja con el diseño portátil (`appearance_import_design`).
  - **Tienda:** la personalidad se vuelve atributos `data-*` de la raíz con valores de una lista blanca, y unas reglas CSS fijas los leen (`src/lib/theme/personality.ts`). **Solo con el interruptor encendido** (revisión 2026-11-06): apagado, la tienda se ve como antes aunque la personalidad esté guardada. El movimiento solo existe si el visitante no pidió reducirlo y su navegador anima con el desplazamiento; el primer bloque de la portada nunca se mueve.
  - **Panel:** Apariencia → «Personalidad», con vista rápida, detrás del interruptor `theme_personality` (apagado; la tienda lo enciende en Ajustes → Funciones y la plataforma por tienda). Guardar también lo exige en el servidor. La pestaña Marca y los estilos no la tocan (clave propia).
  - **Plantillas:** las 12 de giro traen su personalidad y ninguna se repite (por ejemplo, joyería: tarjetas planas y fotos 4:5 centradas, títulos en mayúsculas espaciados y delgados; suplementos: tarjetas elevadas, mayúsculas juntas y gruesas). «Genérica» y «En blanco» se quedan con el aspecto de siempre.
  - **Reversa:** `kill_switch` de `theme_personality` oculta la pestaña y devuelve todas las tiendas a como se veían; la personalidad guardada no se pierde.
  - **Suites (2026-11-05):** verify 1248, pgTAP 2850, integración 435 y E2E 147/147. La migración aún no está en staging (espera la aprobación del propietario).
  - **Pruebas:** pgTAP 135 (validador, guardar y publicar, diseño portátil, aislamiento entre tiendas, interruptor y privilegios), paridad Zod ↔ SQL, unitarias (atributos, lista blanca, CSS fijo, parche del panel, formulario y plantillas distintas) y E2E `theme-personality` (apagado no cambia nada; encendido, la dueña elige, publica y la tienda cambia, sin violaciones de accesibilidad).
- **D-MEJ-22. Revisión antes de desplegar (2026-11-06).** Revisión de seguridad y de código de lo nuevo (`5819601..4754b26`) y de lo que cambia al desplegar toda la rama.
  - **Seguridad:** sin hallazgos altos ni medios (inyección en el CSS o en atributos, aislamiento entre tiendas en `appearance_import_design` y en guardar, permisos, ruta de subida, datos expuestos).
  - **Corregido, cada uno con su prueba que falla antes y pasa después:**
    1. Aplicar una plantilla dejaba la personalidad, los colores por elemento y el encabezado de la anterior: ahora reemplaza todo el diseño (`TEMPLATE_DESIGN_KEYS` van como null si la plantilla no los trae) y no toca pie, redes, SEO, contacto ni favicon. Integración contra la base real.
    2. La personalidad de una plantilla se veía aunque el interruptor estuviera apagado y la dueña no podía quitarla: ahora la tienda solo la dibuja con el interruptor. E2E: apagarlo devuelve la tienda a como se veía.
    3. Íconos: «Vestido rosa» salía como flor, «Bloqueador solar» como bloques, «Batería de cocina» como cargador y «Reloj inteligente» como foco.
    4. Pegar: una celda que empieza con comillas sin cerrarlas bien (Google Sheets no las pone) se tragaba las columnas siguientes; ahora es texto tal cual. Las celdas de Excel con comillas siguen leyéndose bien.
    5. `fila-N` (filas sin nombre) también es único dentro del archivo, y la vista previa avisa que un producto con el mismo nombre que uno del catálogo se actualiza.
    6. El movimiento sutil podía mover el primer bloque si había estilos de bloque antes.
    7. Un valor ajeno a la lista en «Personalidad» se marca en su campo en lugar de cambiarse en silencio.
  - **Además:** el resumen de lo pegado no bloquea al escribir con miles de filas (y al enviar se usa el texto del momento), Apariencia lee los interruptores en paralelo, el selector de títulos es uno solo para la fuente y la personalidad, y la página del importe compara la clave `hoja` y no su texto.
  - **Despliegue de la rama:** sin variables de entorno nuevas ni cambios en `vercel.json`; Vercel admite Node 24 (`engines`), según su documentación.
- **D-MEJ-23. Vigencia del enlace del pedido de invitado (ADR-062 A).** Migración aditiva `20261110000100`; los pedidos no se tocan (siguen inmutables).
  - **Vigencia:** 180 días desde la última actividad del pedido: su creación o cualquier cambio del pedido, de sus envíos o de sus devoluciones, o la última renovación (`app.order_last_activity`). Ver el pedido, opinar y pedir una devolución exigen el enlace vigente (`app.guest_order_access = 'ok'`).
  - **Vencido:** la página dice «Este enlace venció» sin mostrar nada del pedido y ofrece «Mandarme un enlace nuevo». La app calcula el token de la generación siguiente (HMAC con `ORDER_LINK_SECRET`; la generación 0 es el de siempre, así que los correos ya enviados siguen valiendo) y la base guarda solo su sha256 en `order_guest_links` (RLS forzado; la ve quien tiene `orders.read`).
  - **El correo:** «Tu enlace para ver el pedido» va solo al email del pedido; los correos siguientes del pedido ya llevan el enlace nuevo. El anterior queda «reemplazado» (la página lo dice y deja pedir otro). Uno por hora por pedido; cada renovación queda en la auditoría.
  - **Sin cambio:** reintentar el pago (un pedido sin pagar vence en horas) y un token cualquiera sigue dando el mismo 404.
  - **Pruebas:** pgTAP 136 (vigente, vencido, renovación, reemplazado, límite por hora, aislamiento entre tiendas, RLS y permisos), unitarias (token por generación y correo), integración (el correo sale una vez y los siguientes usan el enlace nuevo) y E2E `guest-link-expiry`.
- **D-MEJ-24. Crear tiendas en la demostración (pedido del propietario, 2026-11-10: «Aún no puedo crear tiendas nuevas»).** Migración aditiva `20261110000200`.
  - **Causa (verificada en staging):** faltaba `storefront.root_domain`, así que toda alta de tienda fallaba con `platform_not_configured` y el panel decía «Ocurrió un error». Ahora el mensaje dice qué falta.
  - **Dirección temporal (respuesta «Temporal con vercel.app»):** el ajuste acepta `prefix` y `attach`. Con `{"domain":"vercel.app","prefix":"pruva-tienda-","attach":true}` la tienda nueva queda en `pruva-tienda-<dirección>.vercel.app`, igual que las de la demostración; el prefijo evita chocar con el panel (`pruva-panel-demo`). Sin `prefix` todo queda como antes. Las tres altas de tienda usan `app.platform_store_hostname`.
  - **Alta en Vercel:** job `domains.attach_platform` (worker, fuera de transacción, §44.10), lanzado en cuanto se crea la tienda. Necesita `VERCEL_DOMAINS_TOKEN`; sin él no hace nada y la dirección se agrega a mano. Corregido de paso: un 409 de Vercel solo cuenta como «ya agregado» si el dominio está en ESTE proyecto (antes se daba por bueno aunque lo tuviera otro).
  - **Funciones encendidas al nacer (respuesta «Sí, encendidas»):** la lista `stores.default_features` (avisos de correo editables, notas de empaque, ayuda del panel, devoluciones, salud de la tienda, personalidad del diseño, resumen semanal) se enciende como si la dueña lo hubiera hecho, así que la puede apagar. Solo funciones que la tienda puede cambiar y sin kill switch. Las tiendas existentes no cambian (respuesta «No, las enciendo yo»).
  - **Pruebas:** pgTAP 137 (dirección, funciones, kill switch, aislamiento, worker y permisos), unitarias del job y del proveedor (el 409 falla antes de la corrección) y del mensaje del alta.
  - **Rol de plataforma del propietario:** restaurado en staging (suspended → active) con auditoría `incident.platform_role_restored`, tras confirmar que cambió su contraseña.
- **D-MEJ-25. Reporte de rentabilidad (diferenciador 1 del diagnóstico; «continúa con lo más recomendado», 2026-11-10).** Interruptor por tienda `profit_report` (apagado). Migración aditiva `20261110000300`.
  - **Qué muestra:** utilidad y margen del periodo (7, 30 o 90 días), por producto y por pedido, en «Vender → Rentabilidad». Exige `analytics.read` y `products.cost.read` (el costo es dato reservado).
  - **Cálculo (en la base, en centavos):** pedidos pagados no cancelados; unidades pedidas menos reembolsadas y canceladas; venta de la línea sin impuesto incluido ni envío; menos costo; menos reembolsos sin producto ligado (descontando lo ya cancelado). Lo vendido sin costo capturado se muestra aparte y no entra en la utilidad.
  - **Costo del día de la venta:** tabla nueva `order_item_costs` (solo altas, RLS forzado), llenada por trigger al crear la partida. El pedido no se toca (regla 9). Las ventas anteriores usan el costo actual y el reporte lo avisa.
  - **Lo que no incluye todavía:** comisiones del medio de pago y costo del envío; no se guardan. La pantalla lo dice. Llegan con los pagos reales (Mercado Pago informa su comisión por pago).
  - **Pruebas:** pgTAP 138 (caso calculado a mano al centavo, foto del costo, permisos y aislamiento), unitarias (margen sin flotantes, avisos) y E2E `profit-report` con un pedido del checkout real.
- **D-MEJ-26. Confiabilidad de subidas y respaldos probados (pedido del propietario, 2026-11-11: «mejorar y optimizar todo para que sea realmente confiable»).** Sin migraciones.
  - **Subidas que no arrancaban la cola (T-20, causa de los tres banners del 10-nov):** banner, logo, marcas y categorías cerraban la subida sin arrancar la cola; la foto quedaba esperando al cron diario. Ahora las cinco subidas del panel pasan por `finalizePanelUpload` (`src/server/media/finalize.ts`), que arranca la cola si la imagen queda en espera. Una prueba impide que `src/app` vuelva a llamar a `finalizeMediaUpload` directo (fallaba antes con las cuatro subidas).
  - **Respaldo en un comando:** `scripts/ops/backup-export.sh` (exporta, mide el catálogo al mismo tiempo, verifica lectura completa y lista de objetos contra el catálogo, y escribe evidencia sin secretos) y `scripts/ops/restore-check.sh` (restaura en una base vacía con candados contra staging y compara todo).
  - **Tres huecos encontrados al probarlos** (verificados en staging): un trigger en `auth.users` y una política en `storage.objects` que un respaldo por esquemas omite; 21 llaves foráneas hacia `auth.users` que exigen restaurar usuarios primero; y los permisos por defecto de Supabase, que dejaban una copia restaurada abierta a `anon`. Los scripts resuelven los tres.
  - **Prueba:** respaldo y restauración locales con 0 errores, 119 tablas y 208,011 filas idénticas en 8 s, permisos públicos en 0 y `00_schema_security` 17/17 sobre la copia; un respaldo truncado se detecta.
- **D-MEJ-27. Programa de capacidad, Orden 06 (2026-11-11): búsqueda y disponibilidad a escala, importación más rápida.** Rama `audit/hardening-capacity-2026-11`. Todo medido en bases locales desechables con datos sintéticos; nada aplicado en staging. Detalle: `docs/audit/EXECUTION_MASTER_LOG.md`.
  - **CAP-01, búsqueda (migración `20261111000100`):** el texto de búsqueda de cada producto se guarda en `products.search_lexicon` (lo mantiene `products_derive`, con «touch» nuevos para opciones y para la baja de marcas y categorías) y tiene índice de trigramas por tienda. `app.listing_products` y `storefront.search_suggestions` arman las coincidencias con índices. Con 10,000 productos: búsqueda de 359–495 ms a 36–41 ms; sugerencias de 331 a 26 ms. Mismos resultados (pgTAP 139 compara contra la regla anterior).
  - **CAP-02, disponibilidad (migración `20261111000200`, solo funciones):** `app.product_states` calcula el estado de muchos productos en una pasada. «Solo disponibles» de 3.6 s a 0.15 s; relacionados de 1.8 s a 0.03 s. Mismos resultados (pgTAP 140).
  - **CAP-03, importación:** el job deja de forzar un plan por sentencia (conserva `enable_seqscan = off`). 5,000 filas de 37–60 s a 23–30 s; sigue lineal en una base vacía. El límite del worker en Vercel es 55 s.
  - **CAP-08, búsqueda del panel (migración `20261111000300`, solo la función):** las subconsultas de `catalog_search_products` llevan `store_id`; sin él recorrían las variantes de toda la plataforma. Con 500,000 productos en 50 tiendas: de 105–185 ms a 60–83 ms. Mismos resultados (pgTAP 141).
  - **CAP-11, candados de la importación (migración `20261111000400`, solo la función):** `app.enforce_variant_limit` bloquea la fila del producto en lugar de tomar un candado de aviso por producto. Antes, 5,000 productos en una transacción ocupaban 5,001 lugares de la tabla de candados compartida (3,840 nominales en staging) y tres importaciones simultáneas la agotaban. El límite de variantes se cuenta igual (pgTAP 142 e integración).
  - **Costo aceptado:** cada escritura que toca un producto mantiene un índice más (100 precios en bloque: de 90 a 179 ms).
  - **No se cambió (requiere decisión o ADR):** el tope de 5,000 filas por archivo (CAP-04), el costo por fila de las políticas RLS (CAP-05; hoy mitigado con una guardia estática de consultas) y un plan comercial para 10,000 productos (CAP-09).
  - **Reversa:** las definiciones anteriores de las funciones están en las migraciones previas; la columna y el índice pueden quedar sin uso; el cambio del job es una línea.
- **D-MEJ-14. Node 24 (auditoría global, paso 14; aprobado el 2026-11-05).** `.nvmrc` = 24 y `engines.node` = `>=24.0.0 <25`. El CI toma la versión de `.nvmrc`; Vercel toma la de `engines`.
  - Probado con Node 24.21.0 (el mismo binario del stack local, verificado por sha256): verify 1129, pgTAP 2742, integración 404 y E2E 135/135, con la app corriendo en Node 24.
  - Node 22 deja de recibir parches el 2027-04-30; Node 24 los recibe hasta el 2028-04-30.
  - Sin cambios de dependencias.

## 36. Productización (Orden 09, 2026-11-12)

Rama `producto/orden-09`. Tablero: `docs/audit/PRUVA_PRODUCTIZATION_BOARD.md`. Bitácora: `docs/audit/PRUVA_PRODUCTIZATION_EXECUTION_LOG.md`.

- **D-PROD-01. Fotos: medición y vista «Fotos en proceso».** Sin migración ni cambio de contrato.
  - **Medido en local** (`tests/capacity/media-throughput.test.ts`, cola real, almacenamiento en memoria): 0.25 s por foto de catálogo de 1200 px, 1.0 s por foto de celular de 4000×3000 y 0.4 s por PNG de 1600 px. Una pasada de 45 s procesa unas 178, 44 y 111 fotos. Con 4 pasadas a la vez baja a 0.07 s y 0.27 s por foto.
  - **Conclusión:** el cuello no es procesar la foto sino cada cuánto corre la cola. Con cron cada minuto, 10,000 fotos de catálogo son cerca de 1 hora de cola; con el cron diario, días.
  - **Vista nueva** `Productos → Importar → Fotos en proceso`: avance, fotos rechazadas con su motivo y el producto, y la cola avanza mientras la página esté abierta (reutiliza `resumeQueue`). Solo lectura con RLS; permiso `products.read`. El enlace del archivo se muestra sin su consulta, que puede llevar una firma.
  - Sin interruptor: es una vista de datos que la tienda ya puede leer, como D-MEJ-20.
- **D-PROD-02. Hoja simple con tallas, colores, sabores y presentaciones.** Sin migración ni cambio de contrato: la hoja se traduce a las columnas `option1..3` que el importador ya valida.
  - Con alguna columna `Talla`, `Color`, `Sabor`, `Tamaño`, `Presentación`, `Modelo`, `Medida` o `Material` (máximo 3), las filas con el mismo nombre de producto son presentaciones de un solo producto. Un producto sin valores en esas columnas sigue siendo un producto solo.
  - Sin esas columnas, nada cambia: nombres repetidos siguen siendo productos distintos (`taza`, `taza-2`).
  - El resumen al pegar cuenta productos y presentaciones.
- **D-PROD-03. Hoja de inicio por giro.** `…/importar/plantilla?giro=ropa|hogar|abarrotes|suplementos` descarga solo los títulos, en español, de las columnas útiles para ese giro. Sin productos de ejemplo (regla del propietario: nunca inventar productos). Una prueba comprueba que la tienda entiende todas las columnas de cada hoja.
- **D-PROD-04. Lo que NO se reconstruyó.** El «revisor de archivo» que la Orden 08 anotó como pendiente (RM-12) ya existía en su mayor parte: vista previa con errores por columna y por fila, CSV de errores, «importar solo lo que está bien» y resubir el archivo corregido. Se corrige el inventario: F-39 pasa a implementado; lo que falta de verdad es comprobar los enlaces de las fotos antes de importar (hoy se sabe después, en «Fotos en proceso»).

### ADR-064 — Importar más de 5,000 filas · **APROBADO opción A por el propietario el 2026-11-13 (Orden 10, mensaje 4), con aceptación expresa de lotes aplicados a medias y estado por parte; implementado (D-O10-13)**

**Contexto.**

- Un archivo admite 5,000 filas y cada talla o color es una fila. 10,000 productos de ropa pueden ser 18,000 filas: 4 archivos partidos a mano, sin separar las filas de un mismo producto.
- GATE0 §26.1: cada importación se aplica todo o nada. El límite de 5,000 existe porque el lote debe caber en una ejecución del worker (55 s; medido: 23 a 30 s por 5,000 filas).
- La subida tiene además un tope de 4 MB por archivo (Vercel corta los cuerpos de más de 4.5 MB).

**Opciones.**

- **A (recomendada). Partir en el navegador, una importación por parte.** La pantalla parte el archivo en partes de hasta 5,000 filas sin separar un producto, sube cada parte y muestra el lote con el estado de cada una. Cada parte se valida y se confirma como hoy, todo o nada. No cambia el contrato: equivale a que la tienda suba N archivos. Riesgo: si la parte 3 falla, las partes 1 y 2 ya están aplicadas; la pantalla lo dice y permite corregir solo esa parte.
- **B. Un solo botón «Confirmar todo».** Igual que A, pero confirma las partes en orden y se detiene en la primera que falle. Más cómodo; el catálogo puede quedar a medias de forma visible. Cambia la promesa «si algo falla, no se cambia nada» a nivel de archivo: requiere aceptar ese cambio.
- **C. Subir el tope por archivo.** No se recomienda: 10,000 filas no caben en una ejecución del worker con margen, y agranda la transacción.

**Qué decidir:** A o B. Con A no hace falta tocar GATE0; con B se anota la excepción en §26.1.

### ADR-065 — Crear las categorías que falten al importar · **APROBADO opción A por el propietario el 2026-11-13 (Orden 10, mensaje 4); implementado (D-O10-11)**

**Contexto.** Hoy una fila con una categoría que no existe es un error («categories: no existe la categoría…»). Quien implementa debe crear el árbol antes de importar.

**Opciones.**

- **A (recomendada). Casilla «Crear las categorías que falten»**, apagada por defecto, en la vista previa. La vista previa lista las que se crearían antes de confirmar. Evita crear categorías por un error de dedo sin que nadie lo vea.
- **B. Crear siempre.** Más rápido, pero un «Rpoa» crea una categoría basura.
- **C. Dejarlo como está** y usar las categorías de la plantilla del giro.

**Qué decidir:** A, B o C. A y B cambian el comportamiento del importador (migración aditiva en `app.import_resolve_base` y relacionadas).

### ADR-067 — Partes de 2,500 filas en los lotes, hasta 20 partes · **PROPUESTO (issue #18, 2026-11-17); preparado en un PR en borrador, sin aplicar**

> **Número.** ADR-066 está en el PR #13 (borrador), que lo agrega en otra sección de este archivo. Por eso este es el 067. Se puso aquí, junto a ADR-064 y ADR-065, y no al final del archivo, para no chocar con los cambios de #12 y #13 en este documento.

**Contexto.**

- ADR-064 parte los archivos grandes en partes de hasta 5,000 filas; cada parte se aplica todo o nada en un `import.commit` del worker, dentro de un `statement_timeout` de 55 s en el entorno alojado y de 30 s para `system_worker` en local.
- La E2E de 18,000 filas falla en CI cuando una parte de ~5,000 filas agota sus 3 intentos por tiempo. La migración `20261117000100` (PR #20) baja una parte de 4,998 filas en una base sin estadísticas de 29.5 s a 12.1 s [MEDIDO, local]. Una parte de 2,500 filas tarda la mitad: más margen frente al tope, sobre todo en un plan alojado más lento [NO VERIFICADO en Supabase].

**Opción preparada** (migración `20261117000200_import_parts_2500.sql`, PR apilado sobre #20):

- La pantalla parte en partes de **2,500** filas (sin separar un producto) y un lote admite **hasta 20 partes**: el tope de 50,000 filas por archivo no cambia.
- La base acepta `parts_count` y `part_number` de 1 a 20, e `imports_batch_create` rechaza partes de más de 2,500 filas.
- Los lotes existentes no cambian. Reversa sin pérdida, con candado: se rechaza si ya existe un lote de más de 10 partes (no borra nada).

**Qué decidir** (el propietario):

1. **Aprobar o no ADR-067.** Sin él, #20 solo ya deja una parte de 5,000 filas en ~12 s.
2. **Importación suelta.** Se dejó en **5,000 filas, todo o nada** (un archivo de hasta 5,000 filas y menos de 4 MB no se parte). Alternativa: partir desde 2,500 filas, que da más margen pero quita el «todo o nada» a archivos de 2,501–5,000 filas. Excepción ya incluida: un archivo de más de 4 MB con 2,501–5,000 filas ahora entra como lote de 2 partes, no de una.
3. **Tope de 30 importaciones por hora.** Cada parte cuenta como una: un lote de 50,000 filas usa 20 (antes 10), así que caben 1 lote grande y 10 importaciones más por hora. Se dejó en 30; se puede subir a 60.
4. **Lotes a medias al desplegar** [riesgo, sin resolver en código]. Un lote creado antes del despliegue (partes de 5,000) que se retoma después, eligiendo otra vez el archivo, no se puede terminar: el navegador nuevo parte en 2,500 y la base rechaza esas partes por huella (`part_fingerprint`). Hoy no afecta: staging aún no tiene `import_batches` (la 0400 va en la misma ventana y `01-antes.sql` lo exige), así que si ADR-067 va en esa ventana no hay lotes viejos. Si va después, desplegar sin lotes a medias o cancelarlos y volver a subir el archivo. Si hace falta, se puede hacer que el navegador reparta como el lote original (cambio aparte). Además, una pestaña cargada antes del despliegue que pida partes de más de 2,500 filas recibe «No pudimos preparar el archivo» y debe recargar.

## 37. Productización, bloque 1 (Orden 10, 2026-11-12/13)

Rama `producto/orden-10` (desde `producto/orden-09` @ `b6cd725`). Tablero: `docs/audit/PRUVA_PRODUCTIZATION_BOARD.md`. Bitácora: `docs/audit/PRUVA_PRODUCTIZATION_EXECUTION_LOG.md`. Nada se desplegó ni se aplicó fuera de local.

- **D-O10-01. Paquete de despliegue de las migraciones pendientes (O10-05).** `docs/runbooks/despliegue-migraciones-2026-11.md` y `scripts/ops/migration-rehearsal.sh`: orden, sha256, dependencias, verificaciones antes y después, riesgos y recuperación por migración. Ensayado en local sobre una base con 2,000 productos y 400 pedidos: el esquema que queda es idéntico al de una base creada desde cero (`pg_dump -s`, 22,814 líneas) y pasan 93 de 93 pruebas pgTAP. No hay vuelta atrás automática: la recuperación es una migración correctiva o restaurar el respaldo. Con O10-02 son **6** migraciones pendientes en staging (ver el anexo del runbook).
- **D-O10-02. Alertas en Inicio (O10-02).** «Qué atender hoy»: presentaciones agotadas (urgente), productos sin foto y con pocas existencias (importante) y sin categoría (cuando puedas), cada una con su conteo, qué hacer y un enlace a la lista filtrada con exactamente esos productos.
  - **Interruptor:** reutiliza «Salud de tu tienda» (`store_health`, apagado por defecto): no hizo falta una migración para el interruptor.
  - **Migración local `20261112000100_store_alerts.sql`** (no aplicada en staging): función `public.store_alerts(p_store_id)` con `security definer`, `search_path = ''`, permiso `products.read` (existencias solo con `inventory.read`), un solo recorrido de los productos de la tienda con los mismos filtros que la lista; y el filtro «Sin categoría» en `catalog_search_products`. Medido: 125 ms con 10,000 productos. pgTAP `143_store_alerts` (16 pruebas, incluye aislamiento entre tiendas).
- **D-O10-03. Compartir (O10-03).** Configuración → «Comparte tu tienda» (solo publicada y con dominio activo) y ficha del producto → «Compartir este producto» (solo publicado): enlace directo con el dominio de la tienda, copiar, WhatsApp (`wa.me` con el texto codificado) y código QR en pantalla y descargable en PNG.
  - **Sin dependencia nueva:** el codificador QR es propio (`src/lib/qr`, modo byte, nivel M, versiones 1–10, hasta 213 bytes). Se comprobó módulo por módulo contra la librería de referencia `qrcode` 1.5.4 y se leyó con `jsQR` 1.4.0 en 603 textos al azar, ambas fuera del repositorio. Alternativas descartadas: agregar `qrcode` (~30 kB, MIT, mantenida) o un servicio externo de QR (enviaría el enlace a terceros).
  - Solo datos públicos: nombre de la tienda, título y enlace. La tienda pública no cambia. Sin migraciones.
- **D-O10-04. Revisar los enlaces de las fotos antes de confirmar una importación (O10-04).** Botón en la vista previa: «X de Y enlaces funcionan» y, por fila, por qué falla cada uno.
  - **Seguridad:** reutiliza el descargador del worker (`fetchRemoteImage`): solo https en el puerto 443; toda IP resuelta debe ser pública (bloquea privadas, loopback, link-local, metadatos, reservadas, IPv6 mapeadas); la conexión se fija a la IP validada (DNS rebinding); cada redirección se revalida; tiempo y tamaño limitados; el tipo real se comprueba con los primeros 64 bytes (`peekBytes`, nuevo). Límites: 500 enlaces distintos, 6 a la vez, 8 s por enlace, 25 s en total, una revisión por importación cada 15 s. Requiere `imports.run` y `products.update`. El enlace se muestra sin su consulta.
  - `REMOTE_FETCH_TEST_ORIGIN` solo existe para pruebas locales; el entorno la rechaza en preview y producción.
- **D-O10-05. Ensayo de implementación con 4 tiendas sintéticas (O10-01).** `tests/ensayo/` y `playwright.ensayo.config.ts`, fuera de la suite E2E normal. Resultados y cambios al guion en `docs/runbooks/implementacion-de-tienda.md`. Son tiendas inventadas: no son entregas comerciales ni tiempos de persona.
- **D-O10-06. Error corregido: la tarifa de envío guardada desde el panel quedaba inactiva.** Lo encontró el ensayo. La casilla «Activa» va después de su campo oculto «0» y la acción leía solo el primer valor. Sin tarifa activa la tienda no se puede publicar. Corregido en `65ee7a0` con `tests/e2e/shipping-rates.spec.ts` (falla antes, pasa después). **Staging conserva el error** hasta el próximo despliegue autorizado.
- **D-O10-07. Propuestas que salen del ensayo (no implementadas, esperan decisión).**
  - Columna «Publicado» (sí/no) en las hojas por giro: la importación ya la entiende y quitaría publicar en bloque de 100 en 100.
  - Completar las categorías de cada plantilla de giro (faltaron Calzado; Belleza y Regalos; Lácteos y Cuidado personal; Aminoácidos), o resolver ADR-065.
  - ADR-064 y ADR-065 siguen **PROPUESTOS**: esta orden no los resuelve. _(Resueltos en el mensaje 4: ver §38.)_

## 38. Productización, bloque 2 (Orden 10, mensaje 4, 2026-11-13)

Rama `producto/orden-10`. El propietario autorizó:

- ADR-064 opción A y ADR-065 opción A;
- la aceptación expresa de lotes aplicados a medias, con estado por parte;
- las correcciones D2 y D3 de la auditoría independiente;
- completar las categorías de las 4 plantillas;
- la publicación masiva por candidatos en segundo plano.

Solo desarrollo, pruebas, documentación y commits: nada se desplegó ni se aplicó fuera de local; staging y producción no se tocaron.

- **D-O10-08. Plantillas por giro con sus categorías completas (`ed19e7e`).**
  - Categorías que faltaban: Ropa, Calzado; Hogar, Belleza y Regalos; Abarrotes, Lácteos y Cuidado personal; Suplementos, Aminoácidos.
  - La plantilla de suplementos recuerda declarar «Suplemento alimenticio» en Ajustes → Cumplimiento y dice que la plantilla sola no basta para cumplir las reglas sanitarias. Ninguna plantilla promete cumplimiento sanitario; una prueba lo vigila.
- **D-O10-09. D2: la tarifa creada en el panel, de punta a punta hasta el pedido (`07e5984`).**
  - Recorrido probado: crear → guardar → persiste en centavos → activa → aparece en el checkout junto a las demás → se elige → el pedido guarda su id, precio y nombre.
  - Regresión: una tarifa existente editada en el panel sigue activa.
- **D-O10-10. D3 a D8: revisión de los enlaces de fotos con límites persistentes (`1a5dc04`).**
  - **D3.** Se quitó el freno en memoria. Ahora cada revisión es un registro en la base (`import_photo_checks`, RLS por tienda) con estos límites:
    - una revisión a la vez por tienda y 8 en toda la plataforma;
    - 10 por hora por tienda;
    - el resultado se reutiliza 24 h y solo se repite pasados 10 min;
    - hasta 500 enlaces por archivo;
    - una revisión de más de 2 min se da por vencida;
    - se guarda 7 días y lo borra la limpieza de retención;
    - solo quien la empezó la cierra, con un resultado de forma validada (≤ 128 KB).

    Las protecciones SSRF no cambiaron: el mismo descargador del worker.

  - **D4.** Prueba directa de DNS rebinding: la segunda resolución apunta a una IP privada y la conexión sigue fijada a la IP validada. Si se quita esa fijación, la prueba falla (comprobado).
  - **D5.** Un dominio que no existe se explica como tal; un servidor que no responde, aparte.
  - **D6.** `store_alerts` respeta el interruptor `store_health` también en la base, no solo en la página.
  - **D8.** `maxDuration = 60` en la vista previa de la importación, en la ruta de cada parte y en la página del lote.
- **D-O10-11. ADR-065 A: crear las categorías que falten (`cd2a42d`, migración `20261113000200`).**
  - **En la vista previa:** casilla apagada por defecto y lista de las que faltan con cuántos productos usan cada una. También aparecen las que no se pueden crear y por qué: más de 3 niveles, nombre inválido, dirección ocupada o borrada, o escrita distinto en otras filas.
  - **Parecidas:** las que se parecen a una existente se avisan, nunca se juntan solas.
  - **Confirmación y permiso:** confirmación explícita y el permiso `categories.manage`.
  - **Creación:** se crean dentro de la transacción de la importación; si la importación falla, no queda ninguna. Dos importaciones simultáneas que crean la misma categoría dejan una sola.
  - **Pruebas:** pgTAP `145` (31), integración de concurrencia y E2E.
- **D-O10-12. Publicación masiva por candidatos (`a730989`, migración `20261113000300`).**
  - «Publicado: sí» (o `status = active`) en el archivo es una **solicitud**, nunca un atajo. El producto entra en borrador y queda como candidato (`publish_runs`, `publish_run_items`).
  - El trabajo `catalog.publish_run` publica por tandas de 200 con las reglas vigentes: las mismas validaciones del panel y de cumplimiento. Antes de publicar vuelve a comprobar el permiso `products.publish` de quien importó (CF-10).
  - Los que no cumplen quedan en borrador con su motivo, agrupado: ficha de cumplimiento, precio, presentación, permiso u otro.
  - La importación muestra el resumen («N publicados. M pendientes: …») y la lista de pendientes.
  - Garantías:
    - idempotente: un producto ya activo cuenta como «ya estaba»;
    - reanudable: si se acaba el tiempo, sigue después;
    - aislado por tienda;
    - auditado con `catalog.publish_run`.
  - Un producto inválido ya no tumba toda la importación. Un producto que incumple cumplimiento nunca se publica solo.
  - **Recuperación (agregada con ADR-064, migración `0400`):** si el trabajo de una corrida muere, la limpieza de mantenimiento la retoma sola, hasta 3 veces, con una llave nueva. Puede morir por dos causas:
    - agotó sus intentos;
    - un worker con el código anterior lo descartó durante un despliegue.

    Después queda fallida con el motivo, y los productos que faltaban siguen en borrador. Antes, la corrida se quedaba «publicando» para siempre. pgTAP `147`.
- **D-O10-13. ADR-064 A: importar más de 5,000 filas por partes (migración `20261113000400`).**
  - **Navegador:** lee hasta 40 MB con el mismo lector CSV y la misma traducción que el servidor (Shopify, Tiendanube, hoja en español). Agrupa por nombre corto (`handleKey`, compartido con el servidor) y arma partes de hasta 5,000 filas y 3.5 MB sin separar un producto. Calcula el SHA-256 de cada parte y del archivo. Un archivo de hasta 4 MB y 5,000 filas sigue el camino de siempre.
  - **Servidor:** ruta `POST …/importar/lote/[batchId]/parte/[n]`. Exige mismo origen, `Content-Length` y ≤ 3.5 MB, y verifica sesión, tienda y `imports.run` antes de leer el cuerpo. Lee la parte con los mismos validadores (encabezados y plan); la huella es el SHA-256 de los bytes recibidos.
  - **Base:**
    - `import_batches` tiene RLS forzado, `prevent_tenant_change` y FK compuesta desde `import_jobs`.
    - Cada parte es una importación normal y se aplica en **una sola transacción**.
    - Hay una sola importación viva por parte (índice único parcial).
    - Mismo archivo y modo retoman el lote (7 días) y dicen qué partes ya subieron.
    - La misma parte subida dos veces es la misma importación. Una parte corregida reemplaza a la que no se aplicó; una parte aplicada no se vuelve a subir.
    - Un producto repartido entre partes se rechaza.
    - Las partes se aplican en orden; el worker avanza el lote en la misma transacción en que termina cada parte.
    - Se cancela solo si nada se está aplicando; lo aplicado se queda y se dice.
    - Las categorías de ADR-065 se eligen una vez para todo el lote.
    - `imports_commit` e `imports_accept_categories` rechazan partes sueltas.
  - **Desviación de GATE0 §26.1 (pasos 5 y 6), aprobada con este ADR.**
    - El contrato preveía, para más de 5,000 filas, lotes de 1,000 filas idempotentes con estado parcial visible.
    - Se implementó en partes de hasta 5,000 filas: cada parte en **una sola transacción**, todo o nada, y el estado de cada parte a la vista.
    - El archivo completo puede quedar aplicado a medias: lo aceptó en forma expresa el propietario.
    - El rollback automático es por parte; «deshacer importación» sigue en P2.
    - §26.1 no está entre los contratos críticos (§43). GATE0 no se edita: la desviación se anota aquí, como las demás.
  - **Estados por parte:** Pendiente, Procesando, Aplicada, Error y Cancelada.
  - **Panel:**
    - página del lote con aviso explícito de «aplicado a medias»;
    - aplicar o continuar, volver a elegir el archivo para retomar o corregir, y cancelar con confirmación;
    - categorías y resumen de publicación;
    - aviso en cada parte y lista de lotes sin terminar en Importar.
  - **Error encontrado y corregido:** `system.fail_stuck_imports` marcaba fallida una parte atascada (worker caído sin reintentos), pero su lote se quedaba «aplicando» para siempre. Ahora también detiene el lote con el motivo. La prueba falla antes y pasa después.
  - **Reversa:** escrita en el encabezado de la migración y ensayada en local; el esquema queda idéntico (`pg_dump -s`) al de las migraciones hasta `0300`. _(Corregido en el mensaje 5, M1: ese ensayo usó un guion que no estaba en el repositorio y la reversa **pierde datos**; ver D-O10-18.)_
  - **Pruebas:**
    - pgTAP `147` (70);
    - unitarias del partidor y del lector de partes (17);
    - integración de 18,000 filas (7 casos);
    - E2E por la interfaz (2).

    Implementado en `07ba916`.
- **D-O10-15. Error encontrado por el ensayo: invalidar la caché tumbaba trabajos ya terminados.**
  - La cola corre también después de responder una acción del panel o al mirar una página (`after()`, D-MEJ-26). En ese momento Next 16 puede negarse a invalidar la caché («`revalidateTag` can't be called during render»).
  - Los trabajos que avisan a la tienda pública al terminar (fotos, importaciones, publicación) quedaban marcados como fallidos aunque ya habían hecho su parte, y se repetían 1 minuto después. Visto con el logo de una tienda del ensayo.
  - **Corrección:** invalidar es de mejor esfuerzo. Si Next no lo permite, se registra el aviso `storefront.cache_invalidation_skipped` y el trabajo sigue; el TTL de 60 s de la caché pública sigue siendo la red de seguridad (GATE0 §21.4).
  - **Prueba:** `src/server/storefront/cache.test.ts` falla antes y pasa después. En acciones y rutas el comportamiento no cambia.
- **D-O10-14. Límites que quedan (no se ocultan).**
  - El cron de staging corre una vez al día. Cada pasada del runner aplica una parte de 5,000 filas (25 a 40 s). Con la página del lote abierta, el panel retoma la cola (una vez cada 10 s por instancia); cerrada, el lote espera al cron.
  - En un lote no existe «importar solo lo que está bien» (ADR-040): cada parte debe quedar sin errores.
  - Pegar desde Excel sigue limitado a 5,000 filas; el aviso manda a subir el archivo.
  - Un archivo corregido debe dejar los mismos productos en cada parte. Si cambia la partición, el panel pide empezar un lote nuevo.
  - Tope de 30 importaciones por hora por tienda: cada parte y cada corrección cuentan.
    - Al crear el lote, la comprobación del tope no es atómica.
    - El tope se cumple en cada parte, incluso con dos subidas simultáneas (probado).
  - **Entre migrar y desplegar:** el código desplegado hoy (`88edc6d`) no conoce el trabajo `catalog.publish_run` y lo descarta. Una importación con «Publicado: sí» hecha en esa ventana deja sus productos en borrador. La corrida se retoma sola hasta 3 veces (cada 15 min) y, si el código nuevo aún no está, termina fallida con el motivo. Por eso el runbook pide migrar y desplegar en la misma ventana, sin importaciones de por medio.
  - Medido en este contenedor con PostgreSQL 16 local y el stack local (Auth y PostgREST), no en Supabase alojado ni en hardware de producción.

## 39. Cierre de observaciones obligatorias antes de staging (Orden 10, mensaje 5, 2026-11-14)

Dictamen de partida: auditoría independiente del bloque 2, «APROBADO CON OBSERVACIONES» sobre `4c5c332`. Solo cambios locales en `producto/orden-10`: nada se desplegó ni se aplicó fuera de local, y no se cambió nada en Vercel ni en Supabase.

- **D-O10-16. A1: la cola cada minuto, preparada y probada; no activa.**
  - **Plan de Vercel:** no se pudo leer [NO VERIFICADO]; los indicios apuntan a Hobby (cron diario, PB-24). En Hobby un cron más frecuente hace **fallar el despliegue**, así que `vercel.json` sigue diario. El cambio de una línea para Pro está en `operacion-de-colas.md` §3.
  - **Opción que no depende del plan:** `pg_cron` + `pg_net` de Supabase con la firma HMAC que el runner ya aceptaba. Plantilla versionada y no aplicada: `scripts/ops/cola/runner-cada-minuto.pg_cron.sql`. Su firma se prueba contra la del servidor (`runner-pg-cron-signature.test.ts`).
  - **Seguridad de ejecutar seguido:** el diseño ya lo soporta, sin cambios.
    - `system.claim_jobs` con `SKIP LOCKED`;
    - candados por lote y por corrida;
    - deduplicación por llave;
    - pasadas de 45 s con tope de 55 s en funciones de 60 s.
  - **Probado con los límites de producción** (`queue-cadence.test.ts`, dos runners por «minuto», sin página abierta):
    - un lote de 6,000 filas en 2 partes termina solo en 2 minutos (la parte de 4,998 filas tardó 30.9 s);
    - cada parte se aplica con un trabajo y un intento, sin duplicados;
    - un trabajo que esperó 24 h se toma en la siguiente pasada y no se da por atascado;
    - el orden de llegada se respeta entre tiendas.
  - **Hallazgo de la revisión:** `system.release_job` (versión de `20261015000800`) **no** cambia la hora de un trabajo aplazado. El trabajo conserva su lugar y se retoma primero, así que la espera de otra tienda queda acotada a lo que dura **un** trabajo (≤ 5,000 filas o productos). No es indefinida. **No se crea una migración:** no es imprescindible. El reparto por tienda queda como propuesta para el piloto.
  - **Corrección a la auditoría:** sí hay alertas de cola (`queue_stalled`, `jobs_stuck`, `jobs_dead` en Consola → Salud), pero sus correos dependen de Resend, que no está configurado.
  - **Estado:** pendiente de infraestructura. Requiere autorizar una de las dos opciones; hasta entonces, con la página cerrada, un lote avanza una parte al día.
- **D-O10-17. A2: ventana única, verificable.**
  - Runbook de despliegue §11: 12 pasos con resultado esperado, contingencia y criterios para detenerse.
  - Guiones `scripts/ops/ventana/01-antes.sql` y `02-despues.sql`, de solo lectura, con `ok` por fila y la lista de tipos de trabajo sincronizada con el registro (`ventana-sql.test.ts`).
  - Guion `03-retomar-publicaciones.sql` (escribe; con autorización).
  - El ensayo de migraciones corre 01 y 02 antes y después.
  - **Probado:**
    - el código anterior con la base nueva pasa su E2E (17/17);
    - el código anterior descarta la publicación y la corrida termina fallida con el motivo, sin publicar nada;
    - la contingencia la recupera sin duplicar el trabajo, y el código nuevo publica solo lo que cumple (`window-publish-contingency.test.ts`).
  - **Estado:** corregido en el procedimiento. La ejecución en staging requiere autorización.
- **D-O10-18. M1: la reversa de la 0400 pierde datos.**
  - Se versionan el guion (`scripts/ops/reversa/20261113000400_import_batches.reversa.sql`) y su verificador de esquema (`scripts/ops/reversa/comprobar-0400.sh`, reproducido: esquema idéntico al de `0300`, 24,576 líneas).
  - Se documenta qué se pierde y qué se conserva, y cuándo es aceptable: con autorización, respaldo previo y solo si la recuperación hacia adelante no alcanza.
  - La recuperación preferida es hacia adelante.
  - El encabezado de la migración no se toca, para no cambiar su sha256; manda el runbook.
  - **Estado:** corregido.
- **D-O10-19. M2: límite de 60 s en todo lo que arranca la cola.**
  - `maxDuration = 60` en las 5 páginas señaladas: Importar, Fotos en proceso, ficha de producto, Inicio y Pedidos.
  - También en los 2 webhooks de pago (Mercado Pago y Stripe), que la prueba nueva encontró con el mismo defecto.
  - `tests/unit/max-duration.test.ts` falla si una página o ruta que arranca la cola no lo declara; se comprobó quitándolo de Pedidos.
  - 60 s no supera el máximo de ningún plan de Vercel según su documentación. El límite real del proyecto (con o sin Fluid Compute) no se pudo leer [NO VERIFICADO].
  - **Pendiente fuera de alcance:** las acciones de servidor que arrancan la cola corren con el límite de la página que las llama.
  - **Estado:** corregido en código.
- **D-O10-20. B1 y B2 no se tocan.**
  - B1: dos lotes del mismo archivo creados a la vez. No duplica productos (llaves únicas) y no rompe el aislamiento.
  - B2: la comprobación del tope por hora al crear el lote no es atómica. El tope efectivo se cumple por parte, y está probado con concurrencia.
  - No comprometen integridad, aislamiento ni el límite efectivo: esperan al piloto.

## 40. Corrección final de H2, H3, H4 y H5 (Orden 10, mensaje 7, 2026-11-14)

Partida: segunda auditoría del bloque 2 sobre `48a2931`, «APROBADO CON OBSERVACIONES» (H1 a H6). Solo cambios locales en `producto/orden-10`. Nada se aplicó ni se desplegó fuera de local. No se cambió nada en Vercel, en Supabase ni en GitHub, y no se activó ningún cron cada minuto. **Ninguna migración nueva; las 10 pendientes conservan su sha256.**

- **D-O10-21. H2: la reversa de la 0400 exige otra app y tiene un candado.**
  - **Hallazgo confirmado:** el código actual llama a `system.import_batch_after_part` en **cada** importación (suelta o de lote) y espera `20261113000400`. Sobre el esquema 0300 todas las importaciones fallarían y el panel mostraría «mantenimiento». El runner no revisa la versión.
  - **App compatible:** `a730989` espera `20261113000300` y no nombra ninguno de los 13 objetos de la 10; también funciona con la base en 0400, así que se despliega **antes** de la reversa.
  - **Orden seguro:** drenar con la app 0400 → desplegar `a730989` → reversa con `psql -1` → verificar (runbook de despliegue §9.3).
  - **Candado** al inicio del guion: rechaza sin cambiar nada si hay un lote `running`, partes validándose o aplicándose, `import.commit` de partes o publicaciones en curso, o si la base no está exactamente en 0400.
  - **Detener y conciliar** (§9.4): no forzar. Un lote que la app vieja dejó «aplicándose» se concilia con `app.import_batch_advance`, la función del propio sistema. No se inventa ninguna recuperación de datos.
  - **Conceptos separados** (§9.1): reversa del esquema, compatibilidad de la app, pérdida de metadatos y recuperación de datos. La reversa no recupera datos.
  - **Pruebas** (`comprobar-0400.sh`): compatibilidad con git; el candado con 3 rechazos que cubren sus 6 motivos (ninguno cambia datos ni versión); la conciliación; la reversa drenada (esquema idéntico, 24,576 líneas); la segunda corrida rechazada; y la sentencia de la app actual falla sobre 0300. Con el guion anterior la prueba falla («la reversa corrió»). `ventana-sql.test.ts` exige que el candado vaya antes de cualquier cambio.
  - **Estado:** corregido y probado en local. Ejecutarla en staging requiere autorización.
- **D-O10-22. H3: inventario por función de todo lo que arranca la cola.**
  - `tests/unit/queue-entry-graph.ts` sigue página → componente → acción → helper → `processQueueSoon`/`resumeQueue`/`runQueuedJobs`, con layouts (solo para páginas) e `import()` dinámico. Es por función, para no marcar páginas que usan otra acción del mismo módulo.
  - **26 entradas** arrancan la cola. **16 no tenían límite** y ahora declaran `maxDuration = 60` con su motivo: configuración (logo), apariencia, editor de páginas, fotos en lote, producto nuevo, categorías, marcas, detalle de pedido, devolución, dominio, nueva tienda, consola (organización nueva, tienda nueva, trabajos), checkout y pago simulado.
  - **Prueba:** falla si una entrada que arranca la cola no tiene límite (16 fallos sin el cambio) y si una entrada tiene 60 s sin arrancar la cola ni razón escrita. Caso negativo con un árbol de prueba y controles contra falsos positivos (carrito, ficha, rutas de la tienda).
  - **Depende del plan de Vercel** [NO VERIFICADO]: 60 s es lo que pide el código, no lo que garantiza la plataforma.
  - Inventario: `operacion-de-colas.md` §2.1.
  - **Estado:** corregido y probado en local.
- **D-O10-23. H4: ventana con categorías, aislamiento, pausa honesta y tiempos únicos.**
  - **A. Categorías:** bloqueante, detener, solo con autorización y impide reabrir. `01` y `02` las traen por fila. Con el cron diario, «trabajos listos de más de 10 min» es «solo con autorización»: no se cambió el criterio para que pase.
  - **B. Aislamiento:** `scripts/ops/ventana/04-aislamiento.sql`. Escribe datos de prueba y revierte. Como el dueño de cada tienda, en los dos sentidos: ve lo suyo, no ve nada de la otra en 6 tablas, no puede actuar sobre ella en 5 operaciones (rechazo `42501`), y `anon` no lee. Son 36 filas. `window-isolation.test.ts` prueba también que una política `using (true)` se detecta y que sin tiendas de prueba se detiene. Corre en el ensayo.
  - **C. Pausa:** no existe un modo de mantenimiento. Avisar, impedir, detener y drenar quedan separados, y se dice qué no está garantizado. Un mecanismo de mantenimiento es requisito antes de operar con comercios reales [PROPUESTA con ADR; no se hizo].
  - **D. Tiempos:** una sola tabla de objetivo, límite y consecuencia (§11.2). Reemplaza las cifras sueltas de 15, 45 y 10 min. La retoma de publicaciones es «≥ 15 min», porque depende del disparador.
  - **E. Tiendas de prueba:** `pruva-ventana-a` y `pruva-ventana-b`, en organizaciones distintas y con dueño; se buscan por handle, sin ids. Es una fila bloqueante en `01`.
  - **F. Repositorio público (R-08):** documentado; debe resolverse antes de operar con credenciales o datos sensibles. No se cambió nada en GitHub.
  - **Estado:** corregido en documentación y en guiones, probado en local. Ejecutarlo en staging requiere autorización.
- **D-O10-24. H5: diagnóstico de pg_cron + pg_net por etapas.**
  - `scripts/ops/cola/diagnostico-pg_cron.sql`, solo lectura, sin encabezados ni secretos. Separa 5 etapas: pg_cron corrió, pg_net envió, llegó respuesta, el runner se ejecutó y la cola avanzó.
  - Distingue 401 de la app (firma), 401/403 sin JSON (protección de Vercel o firewall), 5xx, tiempo agotado, sin respuesta (red) y éxito sin avance. `operacion-de-colas.md` §9 da qué hacer en cada caso (A a L).
  - Probado contra tablas equivalentes en una base desechable, en 10 escenarios (`pg-cron-diagnostics.test.ts`). Las columnas reales de Supabase están [NO VERIFICADO]. No se corrió nada de pg_cron ni pg_net en remoto.
  - **Estado:** corregido en documentación, probado en local. Pendiente de integración remota.
- **D-O10-25. H1 y H6 sin cambio.** H1 (cron diario) requiere autorizar Vercel Pro o pg_cron (PB-45). H6 (rendimiento alojado) requiere staging. La prueba de `maxDuration` ahora también exige que `vercel.json` siga en `0 12 * * *`: activar «cada minuto» queda como un cambio deliberado.

## 41. Venta de mostrador (propuesta, 2026-11-16)

### ADR-066 — Venta de mostrador mínima · **PROPUESTO, pendiente de aprobación del propietario**

Documento completo: [`docs/plan/ADR-066-venta-de-mostrador.md`](plan/ADR-066-venta-de-mostrador.md). Origen: O3 / PB-17 («Dos inventarios, el del local y el de la tienda»; objetivo «Sin sobreventa»).

- **Problema:** lo vendido en el local no baja las existencias en línea. Hay riesgo de sobreventa y los reportes quedan incompletos.
- **Opciones:**
  - A: pedido con canal mostrador en `orders`;
  - B: tablas propias de ventas físicas;
  - C: solo ajuste de inventario.
- **Recomendación: A.** `orders.source` ya existe (`'storefront','admin','api'`) y se le agrega `'pos'`. La RPC `public.pos_sell` crea en una sola transacción, sin red, el pedido pagado, entregado y completado, con movimientos `reservation` + `sale` por `app.apply_inventory_movement`. El precio sale de la base (`price_changed` si difiere), y la idempotencia usa el `unique (store_id, checkout_idempotency_key)` existente.
- **Cobro sin pasarela:** proveedor nuevo `in_store` (efectivo, transferencia o terminal externa). PRUVA no toca dinero.
- **Anulación:** `public.pos_void` exige `orders.refund`. Es un reembolso total con reposición (`return`) y no borra el pedido.
- **Permisos e interruptor:** permiso nuevo `pos.sell`, rol opcional `cashier` («Mostrador») e interruptor `pos_counter_sales` apagado por defecto.
- **Reportes y correos:** Inicio y Rentabilidad separan por canal con claves aditivas. Sin correo al comprador por defecto.
- **Contratos críticos tocados (§43):** `PermissionKey`, `PaymentProvider` (valor sin adaptador) y un valor nuevo en `Order snapshot v1`, sin cambio de forma. **Ninguna tabla nueva.**
- **Fuera de alcance:** POS completo, hardware, cobro con tarjeta por PRUVA, turnos y cortes de caja, multi-ubicación, CFDI y modo sin conexión.
- **Pendiente:** 5 preguntas abiertas para el propietario (§11 del ADR). Estimación orientativa: ≈ 6 días de agente.
- **Estado:** no se creó migración ni código. Requiere aprobación antes de cualquier migración.

## 42. Inicio como centro de control (PR #12, 2026-11-16)

- **D-O1-01. Inicio como centro de control (rama `feat/inicio-centro-control`).**
  - **Comparativo:** reutiliza `dashboard_kpis` con los N días inmediatamente anteriores (fechas de calendario de la tienda; `previousPeriod`). Sin SQL nuevo. Periodo anterior en 0 → texto explicativo, nunca «+∞ %»; anterior negativo (más reembolsos que ventas) → solo la diferencia, sin porcentaje.
  - **Antigüedad de pendientes:** el pedido más antiguo de cada contador (`por surtir`, `pendientes de pago`, `necesitan atención`) con las mismas definiciones que `dashboard_kpis`; consulta directa a `orders` acotada por tienda (RLS `orders.read`).
  - **Carritos recuperables:** `public.dashboard_recoverable_carts` usa los criterios de `system.cart_recovery_due` (ADR-048) y cuenta también los que ya recibieron el recordatorio sin usar el enlace (sigue sirviendo mientras el carrito esté activo). El carrito no guarda precios (§17.1): el monto es una estimación con el precio actual. No hay lista de carritos en el panel: se enlaza al ajuste del recordatorio (con `notifications.manage`).
  - **Clientes nuevos vs. recurrentes:** `public.dashboard_customer_mix`, exige `analytics.read` y `customers.read`. Se agrupa por `customer_id` (todo pedido de checkout lo tiene). La lista de clientes no tiene filtro por nuevos/recurrentes: el enlace va a la lista sin filtro.
  - **Lista de pedidos:** nuevo filtro mínimo `?desde=&hasta=` por fecha de pago en la zona de la tienda (`parsePaidRange`), el mismo criterio que cuenta `dashboard_kpis`; las cifras de ventas enlazan ahí.
  - **Estados:** cada tarjeta carga con `loadCard`; un fallo se registra (`home.card_failed`, solo tarjeta + código) y la tarjeta dice «No pudimos cargar… Reintenta». «Qué atender hoy» ya no desaparece si su consulta falla.
  - **Índices:** `dashboard_kpis` y `dashboard_customer_mix` usan `orders_store_paid_idx` (ya existía desde 20261104000500: `(store_id, paid_at) include (total) where paid_at is not null`; no se duplica). Nuevo `carts_store_recoverable_idx (store_id, last_activity_at) where status = 'active' and email is not null`. EXPLAIN local con 200 tiendas y 20 000 pedidos/carritos sintéticos (transacción revertida, sin `enable_seqscan = off`): ventas por Bitmap Index Scan en `orders_store_paid_idx`, carritos por Index Scan en `carts_store_recoverable_idx`. pgTAP 148 comprueba ambos.
  - **E2E:** nuevo `tests/e2e/home-control-center.spec.ts` (comparativo con variación exacta y periodo anterior sin ventas, antigüedad, carritos, clientes nuevos/recurrentes, enlace a pedidos por fecha de pago, permisos de `catalog_manager`, axe). `dashboard.spec.ts`: cada `dt` tiene un solo `dd`; la cifra va en `data-testid="metric-value"` y se afirma también la variación. `customers.spec.ts`: enlace del menú con `exact: true`. Playwright lo corre el CTO (no disponible en el entorno del agente).
  - **Estado (2026-11-16, local):** lint, format:check y typecheck en verde; unit 163 archivos / 1454 pruebas; pgTAP 150 archivos / 3181 pruebas (incluye 00_schema_security y 148 con 24 aserciones); integración 43 archivos / 468 pruebas. Build y Playwright los corre el CTO.

## 43. Precios de PRUVA (2026-11-17)

### ADR-068 — Planes, precios, prueba y cuota de arranque · **APROBADO por el propietario el 2026-11-17** («Apruebo los precios recomendados: Tienda $699 y Tienda Plus $1,299 al mes, anual con 2 meses gratis, cuota de arranque y prueba de 14 días sin tarjeta»). Extiende ADR-044.

- **Contexto.** ADR-044 dejó pendientes los precios y los días de prueba. La propuesta (`docs/plan/PROPUESTA-PLANES-Y-PRECIOS.md`, opción B) y el análisis de mercado y rentabilidad del 2026-11-17 recomendaron dos planes.
- **Decisión (cifras en MXN, más IVA):**
  | Plan        | Clave sugerida | Mensual | Anual (10 meses) | Cuota única de arranque | Prueba               |
  | ----------- | -------------- | ------- | ---------------- | ----------------------- | -------------------- |
  | Tienda      | `tienda`       | $699    | $6,990           | $2,900                  | 14 días, sin tarjeta |
  | Tienda Plus | `tienda_plus`  | $1,299  | $12,990          | $5,900                  | 14 días, sin tarjeta |
  - Límites por plan: los de la opción B del análisis (tabla en `docs/runbooks/precios-aprobados-2026-11.md` §2). Los valores que el análisis no fijó (presentaciones por producto, dominios de Plus, acceso por API) quedan marcados como **propuesta** para que el propietario los confirme al capturarlos.
  - **Más IVA:** el precio publicado no incluye IVA. Para que Stripe sume el 16 % se usa una tasa de impuesto de Stripe «no incluida» (`STRIPE_BILLING_TAX_RATE_ID`); sin ella se cobra el precio tal cual y el IVA lo absorbe PRUVA.
  - **Cuota de arranque:** se cobra **una vez**, en el primer pago con tarjeta (Stripe la pone solo en la primera factura). Si se cobró por transferencia o se condona, la plataforma la marca en la consola (con motivo y auditoría). Al cambiar de plan después no se cobra diferencia de cuota.
  - **Prueba sin tarjeta:** ya era así. La plataforma da de alta la tienda (ADR-045) con la suscripción en prueba; no se pide tarjeta. Al vencer, el panel queda en solo lectura y la tienda sigue vendiendo.
- **Qué ya existía (solo configuración):** precio mensual y anual por plan, días de prueba, límites y funciones por plan, Stripe Checkout mensual o anual, cambio de plan con prorrateo, prueba sin tarjeta, cobro manual.
- **Qué faltaba y se construyó (rama `feat/precios-aprobados`, migración `20261117000500`):**
  1. Cuota de arranque por plan (columna, consola, Checkout con partida de pago único, se cobra una sola vez, marca de «saldada» en la consola).
  2. IVA opcional en Stripe con `STRIPE_BILLING_TAX_RATE_ID` (Checkout y cambio de plan) y «más IVA» en «Plan y uso».
  3. El alta de una tienda usa los días de prueba del plan (antes la consola guardaba el dato pero el alta siempre ponía 14).
- **Pendiente para cobrar (no es código):** facturación CFDI de la mensualidad (PRUVA aún no emite CFDI), cuenta Stripe México y sus llaves, tasa de IVA en Stripe, términos del servicio y página de precios, aplicar las migraciones con autorización. Detalle y orden en `docs/runbooks/precios-aprobados-2026-11.md` §4.
- **Nota sobre Mercado Pago:** la mensualidad se cobra con **Stripe** (ADR-044). Mercado Pago es para que cada tienda cobre a sus compradores (ADR-041); no cobra la mensualidad de PRUVA.

## 44. Integración del issue #18 y venta por transferencia (2026-11-17)

- **D-INT-01. Integración de los 19 PRs de Grok en `producto/orden-10`.**
  - Autorizada por el propietario («arranca con el #17 e incluye los de Grok»). Coordinada en el issue #18.
  - Merge commits, sin rebase ni force-push sobre las ramas de Grok.
  - Orden:
    1. #17 (Next.js 16.4.6, seguridad).
    2. Los PRs sin migración: #15, #16, #14, #11, #19, #22, #25, #24, #27, #23 y #13.
    3. Los PRs con migración, de la más vieja a la más nueva: #12, #20, #21, #26, #29 y #28.
  - **Choques resueltos:**
    - Inicio: carga de tarjetas de #12 y componente de alertas con enlace a «Salud» de #14.
    - Pedidos: el vacío con fechas de #12 y los vacíos por vista de #14.
    - `package.json`: Next.js 16.4.6 y Resend.
    - Paquete de despliegue: un solo manifiesto de 17 migraciones y la cadena de reversas `NEWER`, con la propuesta de #20.
  - **Pruebas:** `ventana-sql.test.ts` queda genérica. Exige que cada migración posterior a 0400 tenga una reversa con candado que vuelva a la versión anterior, y que `comprobar-0400.sh` las corra en orden.
  - **Propuestas incluidas por instrucción del propietario:**
    - ADR-067 (partes de 2,500 filas, #21) y ADR-068 (cuota de arranque, #28) entran con su código.
    - ADR-066 (venta de mostrador, #13) es solo documento y sigue PROPUESTO.
  - **Prueba corregida:** `tests/e2e/plans.spec.ts`. Tras #28, la página de la organización tiene dos campos «Qué hacer»; la prueba se acota a «Registrar un cambio».
- **D-INT-02. Venta por transferencia: las piezas quedan apartadas 24 horas.**
  - **Problema:** un pedido con pago manual vencía con el plazo de la tienda (30 min por omisión, máximo 120). `system.expire_orders` lo cancelaba y liberaba las piezas antes de que el comprador pudiera transferir o el personal confirmar.
  - **Decisión del propietario:**
    - 24 horas fijas para el pago manual (transferencia, depósito, efectivo al recoger), con las piezas apartadas;
    - la tarjeta sigue con el plazo de la tienda.
  - **Migración `20261117000600_manual_payment_hold.sql`:** solo redefine `storefront.place_order`, con la misma firma, permisos y transacción única (contrato Checkout, GATE0 §43, sin cambios). Reversa sin pérdida con candado.
  - **Página del pedido:** dice el tiempo en horas (`holdLeftLabel`).
  - **Ya existía, sin cambios:**
    - instrucciones de la cuenta en Ajustes → Pagos;
    - el comprador elige la transferencia al pagar y ve las instrucciones;
    - el personal confirma con `orders_mark_paid_manual`, con auditoría;
    - «Recoger en tienda» como tarifa de envío gratuita, con dirección y horario (#22, #25, #29).
  - **Pruebas:** pgTAP `154_manual_payment_hold` (13).
    - Sin la migración fallan 5: a los 40 minutos la transferencia se cancela y ya no se puede confirmar.
    - Incluye aislamiento: una tienda no usa la cuenta ni confirma los pagos de otra.
    - Unitarias de `holdLeftLabel`.
- **D-INT-03. Cerrar la venta por WhatsApp, con un toque (sin API de Meta).**
  - **Decisión del propietario:**
    - avisos al cliente por WhatsApp abriendo el chat con el mensaje escrito (`wa.me`), en lugar de la API de Meta (cuenta verificada, plantillas aprobadas, costo por conversación);
    - celular obligatorio al comprar.
  - **Comprador:** en la página de su pedido por transferencia, «Enviar comprobante por WhatsApp» abre un chat con el WhatsApp de la tienda (`contact.whatsapp` de Apariencia) y un mensaje con el número de pedido y el total.
  - **Panel (detalle del pedido, sección Cliente):** «Avisar por WhatsApp». Cada aviso abre el chat con el celular del cliente y el mensaje escrito:
    - «Pedido recibido»: esperando el pago, con las instrucciones de la transferencia;
    - «Pago confirmado»;
    - «Listo para recoger»: si es para recoger y ya está pagado;
    - «Enviado con guía»: uno por envío con guía o enlace de rastreo.
  - **Formato de los celulares de 10 dígitos:** se completan con 52 si la tienda está en México. Si el celular no se entiende, el panel lo dice en vez de adivinar.
  - **Permisos:** solo con `customers.pii.read`, el mismo que ya muestra el celular. Sin migración ni datos nuevos. Nada se manda solo: quien atiende revisa y toca Enviar.
  - **Checkout:** el campo es «Celular (WhatsApp)», obligatorio siempre (antes, solo con envío por paquetería). Se valida en el servidor.
  - **Pruebas:**
    - unitarias de mensajes, números y avisos (14);
    - E2E `whatsapp-orders.spec.ts`: compra por transferencia de punta a punta, comprobante, «Pedido recibido» y «Pago confirmado»;
    - las 6 pruebas de checkout, actualizadas al campo nuevo.
  - **Pendiente:** la versión automática (API de WhatsApp Business de Meta) cuando el propietario tenga la cuenta.
- **D-SF-01. Tema de presentación «Nocturno» para Alien Demon Exotics (propuesta, pendiente de aprobación).**
  - **Qué:** tema solo de CSS para la tienda pública (`src/lib/theme/looks.ts`), confinado a `.sf-root[data-look='nocturno']`, dentro de la misma etiqueta `<style nonce>` del tema.
  - **Activación:** columna existente `store_themes.theme_key` (ya llegaba como `store.theme.key`); lista blanca `STORE_LOOKS = ["nocturno"]`. Sin migración, sin bandera, sin cambios en panel ni API.
  - **Alternativas descartadas:** bandera nueva (requiere migración), preset nuevo (visible en el panel y compartido), detectar la tienda por colores (frágil).
  - **Efecto en otras tiendas:** ninguno; solo clases «gancho» sin estilo en el HTML. Comprobado píxel a píxel y con E2E `storefront-look.spec.ts`.
  - **Pruebas:** unitarias `looks.test.ts` (23), E2E `storefront-look.spec.ts` (8). Detalle en `docs/storefront/`.
- **D-INT-04. Ficha del pedido por WhatsApp al confirmar (interruptor `order_whatsapp_handoff`, 2026-11-19).**
  - **Pedido del propietario:** al confirmar el pedido, abrir WhatsApp con un mensaje pre-escrito y profesional: número de pedido, productos, dirección completa y datos de contacto.
  - **Cómo funciona:**
    - el checkout redirige a la página del pedido con la marca `nuevo=1` (solo si la tienda tiene el interruptor; `src/lib/orders/just-placed.ts`);
    - la página muestra «Envía tu pedido por WhatsApp» y, en esa primera visita, cuenta 3 s y abre `wa.me` con la ficha; «Quedarme aquí» lo detiene;
    - al cargar se quita la marca de la dirección, así que volver o recargar no lo reabre. El botón queda siempre;
    - la ficha (`orderTicketMessage`, función pura) incluye número, fecha, productos con variante y total de línea, subtotal, descuento, envío, impuestos, total, entrega (domicilio o recoger en tienda), contacto (celular con lada, correo) y forma de pago. Usa las negritas de WhatsApp (entre asteriscos) y un máximo de 25 renglones de productos.
  - **Por qué no se va directo a WhatsApp desde el checkout:** el comprador perdería la página de su pedido (su enlace de acceso y los datos de la transferencia). Se abre desde la página del pedido, que queda en el historial.
  - **Datos personales:** el enlace con la ficha solo vive en la página del pedido (sin índice, `no-referrer`) y nunca se registra. Lo manda el propio comprador a la tienda. El enlace de acceso al pedido (token) no va en el mensaje.
  - **Interruptor:** migración `20261119000100` (solo agrega la bandera, apagada). Sin él, la página y la dirección quedan exactamente como antes; el «Enviar comprobante por WhatsApp» de D-INT-03 no cambia.
  - **Pruebas:**
    - unitarias: ficha (4) y marca de recién confirmado (2);
    - pgTAP `121_storefront_ui_flags`: nace apagado y encender una tienda no enciende otra;
    - E2E `whatsapp-order-ticket.spec.ts`: compra con envío, la ficha completa y la apertura sola; «Quedarme aquí» y recargar no la repiten; con el interruptor apagado, como antes;
    - `whatsapp-orders.spec.ts`: sin el interruptor no hay marca ni ficha.

## 45. Consola: «Mis clientes» (2026-11-26)

- **D-CON-01. Semáforo por tienda y «quién necesita ayuda hoy».**
  - **Pedido del propietario:** enfocar el panel en cómo sirve a sus clientes (los comercios) y a él (la plataforma). Eligió empezar por ver el estado de cada cliente.
  - **Qué:** página `/platform/clientes` (solo dueña y administración, como «Métricas»: trae ventas de todas las tiendas). Resumen por color, lista de las 30 tiendas más urgentes con sus motivos en español y tabla de 100 con ventas en 30 días, última venta, último acceso del equipo y plan.
  - **Reglas** (`src/lib/platform/client-health.ts`, función pura con pruebas):
    - **Rojo** (afecta hoy a compradores o a la cuenta): organización suspendida, pago del plan vencido, transferencias sin confirmar desde hace más de 24 h, pedidos pagados sin enviar desde hace más de 3 días, pedidos marcados para revisión, trabajos en segundo plano agotados en 7 días, tienda publicada sin productos.
    - **Amarillo** (se enfría o viene un cambio): sin ventas en 30 días (salvo recién lanzada), el equipo no entra hace 14 días o nunca, en preparación hace 14 días o más, prueba que termina en 7 días, sin plan.
    - El semáforo siempre lleva texto y forma, no solo color.
  - **Datos:** migración `20261126000100` agrega solo la función de lectura `platform_store_overview(p_search, p_limit)`; sin tablas ni columnas. Sin datos personales de compradores: solo conteos y fechas.
  - **Escala:** PostgREST corta respuestas largas (`db-max-rows`); con 8,177 tiendas de prueba la vista quedaba incompleta sin aviso. Por eso la búsqueda y el límite (300, máx. 500) van en la base, ordenada por urgencia **antes** de cortar, con `total_count`; la página dice «Resumen de las N más urgentes de M». Con 8,177 tiendas la lectura tarda ~1.2 s (local).
  - **Prueba de Auth local:** el shim `scripts/db/supabase-shim-auth.sql` gana `auth.users.last_sign_in_at`, que ya existe en Supabase Auth.
  - **Coordinación:** la rama `feat/promociones-mayoreo` trae `20261125000100–0400` y cambia la versión esperada. Esta migración es del 26 a propósito; la comprobación de versión acepta bases más nuevas (`>=`). Quien junte las ramas debe reconciliar `migration-rehearsal.sh`, `comprobar-0400.sh`, `ventana/02-despues.sql` y los pines de versión.
  - **Rendimiento (resuelto en `20261127000100`, 2026-11-27):** con 9,221 tiendas en local, la función tardaba 1.8 s en caliente y 30.8 s en frío; el conteo de productos activos por tienda se llevaba 5 s. Ahora cada tabla se agrupa una vez por `store_id` (CTE) y se une: 275–414 ms. Mismo contrato y mismo orden: lo comprueba una comparación fila a fila contra la versión anterior (500 filas y búsqueda, 0 diferencias). Único cambio visible: con varias dueñas, `owner_email` es la que entró primero. La reversa no pierde nada y está probada en `comprobar-0400.sh`. La prueba E2E vuelve a la espera normal (antes 15 s).
  - **Pruebas:** pgTAP `156_platform_store_overview` (23: permisos, cada señal en su tienda, búsqueda, comodines, urgencia antes del límite, total, sin datos de compradores); unitarias `client-health.test.ts` (8); E2E `platform-clients.spec.ts` (2: la administración ve el motivo y busca; soporte recibe 404 y no ve el enlace).

- **D-CON-02. Visitantes de la tienda, en el panel (2026-11-26).**
  - **Pedido del propietario:** ver cuántas personas entran a la tienda. Eligió el conteo propio en el panel (no Vercel Analytics, que solo vería él).
  - **Cómo se cuenta:**
    - Sin cookies ni identificadores. El navegador avisa a `/visita` una vez al día por tienda; el último día va en su `localStorage`.
    - El servidor solo suma `store_visits_daily(store_id, day) += 1`, en la zona horaria de la tienda: una escritura por visitante al día, no por página vista.
  - **Qué no cuenta:**
    - Navegadores automatizados (`navigator.webdriver`, comprobado: el navegador de pruebas usa un user-agent normal de Chrome).
    - User-agents de robots y vistas previas de enlaces (`shouldCountVisit`).
    - Avisos de otro sitio (`sec-fetch-site`).
    - La vista previa del panel.
    - Tiendas sin publicar.
    - Modo privado sin almacenamiento: mejor no contar que contar de más.
  - **Freno:** 5 avisos por IP por minuto y 1 a la vez por instancia (como las sugerencias), para no ocupar el pool de la tienda; siempre responde 204.
  - **Dónde se ve:**
    - Inicio → «Visitantes del periodo»: visitantes y conversión, exige `analytics.read`.
    - «Mis clientes»: visitantes de 7 días.
    - Mientras no haya un periodo completo de conteo, la conversión no se calcula («Contando desde el…»); sin visitas aún, se dice en lugar de un 0.
  - **Datos:** migración `20261126000200`:
    - tabla con RLS forzado, trigger de tienda y lectura por `analytics.read`;
    - `storefront.record_visit` solo para el gateway;
    - `dashboard_visits`;
    - `platform_store_overview` vuelve a crearse con `visitors_7d`.
  - **Reversa:** pierde solo este conteo. Probado: el esquema queda idéntico al de 0100.
  - **Pruebas:**
    - pgTAP `157_store_visits` (14) y `156` al día;
    - unitarias `visit-filter` (3) y `visit-beacon` (2);
    - E2E `store-visits.spec.ts` (2): cuenta una vez al día, un navegador automatizado no cuenta, Inicio con la nota.

## 46. Panel: «Marcar agotado» e inventario más fácil (2026-11-26)

- **D-PANEL-11. Marcar agotado y actualizar existencias en una sola página.**
  - **Pedido del propietario:** poder marcar productos como agotados y que actualizar el inventario sea más fácil.
  - **Qué hay:**
    - Inventario: «En mano» editable en cada fila y un solo «Guardar cambios» (barra fija abajo en el celular) que fija solo las filas que cambiaron. Una fila que falla no detiene a las demás y se dice cuál.
    - Inventario: botón «Marcar agotado» en cada variante con seguimiento; la fila muestra «Agotado» cuando el disponible es 0.
    - Productos: acción en bloque «Marcar como agotado» (pide confirmación), con `inventory.adjust`.
    - El ajuste detallado (daño, pérdida, sumar o restar, aviso de stock bajo) sigue igual en «Ajustar existencias o aviso».
  - **Agotado = disponible en 0, no «en mano» en 0.** Si hay piezas apartadas para pedidos ya hechos, en mano queda igual a lo apartado: bajar más dejaría esos pedidos sin mercancía. Por eso la actualización rápida tampoco acepta una cifra menor que lo apartado. Una variante con «se vende sin existencias» queda en 0 disponible pero se avisa que la tienda la sigue vendiendo.
  - **Sin migración ni contratos nuevos.** Todo pasa por `inventory_adjust` en modo «fijar» (movimiento con motivo, auditoría, permiso `inventory.adjust` validado por la base; GATE0 §44.10). Motivos fijos: «Marcado como agotado desde el panel» y «Actualización rápida de inventario desde el panel».
  - **Idempotencia:** las claves de `inventory_adjust` son permanentes, así que no se arman con las existencias (agotar, reponer y volver a agotar repetiría la clave y la segunda vez no haría nada). Cada página dibujada trae claves de un solo uso por fila; la acción en bloque usa una por envío.
  - **Pruebas:** unitarias `sold-out.test.ts` (filas que cambiaron, cifras no válidas o menores que lo apartado, plan por variante, clave por envío, mensajes); E2E `inventory-quick.spec.ts` (3: guardar varias filas a la vez y rechazo por lo apartado; marcar agotado conserva lo apartado y se puede volver a agotar tras reponer, libro de inventario cuadrado; en bloque desde Productos y la tienda muestra «Agotado»). `inventory.spec.ts` sigue pasando.

- **D-PANEL-12. «Configura tu tienda» como guía de lanzamiento (2026-11-26).**
  - **Pedido del propietario:** que instalar una tienda sea fácil y quede completa para vender.
  - **Problema encontrado:** el Inicio decía «Le faltan 6 pasos» (pendientes de la base) y la guía decía «1 de 9 pasos listos» (pasos de la pantalla): contaban cosas distintas. Además, «Envíos ✓ Listo» salía sin ninguna zona de envío, porque la base solo exige envíos cuando hay productos físicos.
  - **Qué cambió:**
    - Una sola lista de pasos (`src/lib/onboarding/launch-steps.ts`) para el Inicio y la guía. Cada paso dice si es «Necesario» (lo exige la base para publicar), «Recomendado» u «Opcional».
    - Arriba de la guía, «Siguiente paso» con el porqué y un botón; la lista marca ese paso. Avance en número y porcentaje (nunca 100 % con algo pendiente).
    - Inicio: «Le faltan N pasos necesarios para publicar. Llevas X de Y pasos. Siguiente: …».
    - Envíos solo cuenta como listo con una tarifa activa; es «Necesario» solo cuando la base lo exige.
    - Mientras la tienda está en borrador, las demás pantallas muestran «Volver a «Configura tu tienda»».
  - **Sin migración:** la base sigue decidiendo qué bloquea la publicación (`stores_launch_checklist`); la guía solo ordena y explica. Si no se puede leer el estado, el Inicio dice «No pudimos revisar qué le falta» y la guía muestra la página de error con reintento: nunca un avance inventado.
  - **Pruebas:** unitarias `launch-steps.test.ts` (8) y `home-state.test.ts` al día; E2E `launch-guide.spec.ts` (Inicio y guía cuentan lo mismo, siguiente paso marcado, envíos sin zona no sale listo, volver a la guía). `launch.spec.ts` ahora espera «4 de 9» (antes 5: envíos contaba como listo sin zona).

## 47. Comprar el dominio desde el panel (propuesta, 2026-11-26)

### ADR-069 — Compra de dominio desde el panel · **PROPUESTO, pendiente de aprobación del propietario**

**Pedido del propietario:** que cada tienda pueda comprar su dominio desde el panel y quede conectado sin pasos técnicos.

**Lo que ya existe (ADR-037):** conectar un dominio propio con verificación TXT, certificado y redirección al principal. Está construido pero **apagado en staging**: falta `VERCEL_DOMAINS_TOKEN` en Vercel, así que hoy un dominio se queda «en verificación». **Encenderlo es el paso 0 y no requiere esta propuesta.**

**Qué permite Vercel (API de su registrador, revisada el 2026-11-26):**

- Buscar disponibilidad y precio de 1 a 200 nombres exactos (`POST /v1/registrar/domains/search`, precios en **USD**).
- Comprar (`POST /v1/registrar/domains/{domain}/buy`) con `years`, `autoRenew`, `expectedPrice` (si el precio cambió, falla con `expected_price_mismatch`) y los datos de contacto del titular. Algunas terminaciones piden datos extra (`contact-info/schema`).
- Renovación automática (`PATCH …/auto-renew`) y transferencia de entrada.
- Si `.mx` y `.com.mx` se pueden comprar ahí **está por confirmar**: primero se consulta con la búsqueda.

**Propuesta (en dos partes):**

1. **Buscar (sin dinero, sin riesgo):** en Ajustes → Dominio, «Buscar un dominio». El comercio escribe un nombre y ve opciones (.com, .mx, .com.mx, .store…) con disponibilidad y precio por año en pesos (tipo de cambio fijado por la plataforma, mostrado como aproximado). Para comprar hoy: enlace a un registrador y la guía de conexión que ya existe.
2. **Comprar (con dinero, requiere estas decisiones):**
   - **Quién paga a Vercel:** la cuenta de Vercel de PRUVA. La compra sale de tu tarjeta, así que el panel **nunca** compra sin cobro confirmado al comercio.
   - **Cómo se cobra al comercio:** opción A, se suma al cargo de su plan (`plan_payments`) y la compra la confirma la plataforma desde la Consola; opción B, el comercio paga primero con Mercado Pago y la compra se hace al confirmar el pago (webhook). Recomiendo **A** para empezar: no toca el pago de compradores y tú apruebas cada compra.
   - **Margen y precio:** precio de Vercel + margen fijo (p. ej. +$100 MXN/año) para cubrir tipo de cambio y renovación.
   - **Titular:** el **comercio** como titular legal (sus datos de contacto). El dominio queda en la cuenta de PRUVA mientras sea cliente; si se va, se le entrega el código de transferencia.
   - **Renovación:** automática mientras su plan esté al día; 30 días antes se avisa en el Inicio; si el plan está suspendido, no se renueva y se avisa.
   - **Límites:** 1 dominio comprado por tienda, solo `domains.manage` con verificación en dos pasos, auditoría de cada búsqueda de compra y de cada compra, idempotencia por pedido de dominio.
   - **Datos:** tabla `domain_orders` (store_id, hostname, precio USD y MXN, estado `quoted → approved → purchased → connected | failed`, order_id del registrador), con RLS forzado, trigger de tienda, FK compuesta y pgTAP entre dos tiendas. Migración nueva, solo con tu autorización.
   - **Conexión:** al comprarse se usa el flujo de ADR-037 (agregar al proyecto, verificar, certificado, principal).

**Necesito de ti para seguir:**

- Crear el token de Vercel (`VERCEL_DOMAINS_TOKEN`) con acceso al proyecto y al registrador, y guardarlo en las variables de Vercel (yo no manejo secretos).
- Aprobar la parte 1 (buscar).
- Elegir A o B, el margen y la política de titular y renovación para la parte 2.

- **D-PANEL-13. Envíos a todo México más fáciles (2026-11-26).**
  - **Pedido del propietario:** que la tienda pueda vender a nivel nacional sin batallar con la configuración.
  - **Problema encontrado:** los estados de una zona se escribían a mano y el carrito los compara letra por letra con el estado del comprador (`app.calculate_cart`). «Nuevo Leon» o «Jalsico» dejaban la zona sin aplicar, sin ningún aviso.
  - **Qué cambió:**
    - «Envía a todo México en un paso» cuando la tienda no tiene zonas: crea la zona «Todo México» con «Envío estándar» y, si se indica, «Envío gratis» desde un monto. Si un intento anterior dejó la zona sin tarifa, se reutiliza; si ya tiene tarifas, no se duplica.
    - En una zona solo de México, los estados se eligen de una lista con los mismos nombres que usa el checkout (`MX_STATES`). Ninguno marcado = todo el país.
    - El servidor también normaliza lo escrito (acentos, mayúsculas, «CDMX», «Edomex», «NL»…) y rechaza lo que no es un estado diciendo cuál (`src/lib/shipping/regions.ts`).
  - **Sin migración:** usa `shipping_upsert_zone` y `shipping_upsert_rate`.
  - **Pendiente (ADR-057, aprobado):** guías de paquetería con Skydropx; sigue faltando la cuenta de pruebas.
  - **Pruebas:** unitarias `regions.test.ts` (5); E2E `shipping-national.spec.ts`.

- **D-PANEL-14. Pasada de calidad visual del panel (2026-11-26).**
  - **Pedido del propietario:** que el panel se sienta de alta calidad, mejor que el de la competencia.
  - **Qué cambió (tokens en `src/ui/tokens.css`, contraste probado en `tokens.test.ts`):**
    - El texto secundario pasa de azul `#446C92` (competía con los enlaces) a gris pizarra `#566272` (6.2:1 sobre blanco).
    - Bordes decorativos más finos (`#DBE2EA`); los controles conservan un borde ≥ 3:1 (`#7D8DA0`).
    - Esquinas de 8 px (controles) y 12 px (contenedores).
    - El azul marino queda para acciones y la sección activa.
  - **Menú:** íconos propios por sección (`src/ui/nav-icons.tsx`, sin dependencias, decorativos con `aria-hidden`). La sección activa va en azul suave en lugar del bloque negro.
  - Solo afecta al panel y a la consola: la tienda usa los colores de cada comercio.

- **D-TIENDA-CLS-01. Fuentes de la tienda con `font-display: optional` (2026-11-26).**
  - **Síntoma:** el CI de producción estaba rojo desde el 26 nov (runs #463, #466, #469, #472). La portada Nocturno saltaba al cargar con CLS 0.285–0.287; los límites son 0.05 y 0.1.
  - **Diagnóstico:** las pruebas de CLS de `storefront-look.spec.ts` ahora listan cada salto (elemento, posición y alto). El CI mostró que todo subía y el pie entraba desde abajo a los 141 ms: el texto se reacomodaba al llegar la fuente.
  - **Causa:**
    - `next/font` ajusta la fuente de respaldo con `src: local(Arial)`. En máquinas sin Arial (el runner del CI, Android) ese ajuste no aplica y el respaldo es más ancho.
    - Con `display: swap`, al llegar la fuente real los títulos y avisos cambiaban de renglones.
    - En local no se veía porque Liberation Sans sustituye a Arial. Simulándolo (CSS con `local(DejaVu Sans)` y fuentes con 600 ms de retraso) se reprodujo: CLS 0.031, con el mismo patrón que el CI.
  - **Cambio:** las 10 fuentes de la tienda (`_components/fonts.ts`) pasan a `display: "optional"`. Si la fuente no está lista en ~100 ms, esa página se queda con el respaldo y la siguiente usa la de la caché. No hay saltos.
  - **Costo aceptado:** en una primera visita con red lenta puede verse la fuente del sistema en lugar de la de la marca en esa primera página.
  - **Alternativa descartada:** precargar solo las dos fuentes de cada tienda. Los archivos llevan un hash del build y no se pueden conocer de forma fiable al momento de la petición en Vercel.
  - **Pruebas:**
    - Con la simulación: CLS 0.0016.
    - `storefront-look.spec.ts`: 17 de 17 normal y 17 de 17 con la simulación (incluye desbordes en todos los anchos).
    - Suite E2E completa antes de publicar.

## 48. Envíos automáticos con Skydropx (2026-12-03)

### ADR-074 — Skydropx de punta a punta: cotizar, comprar la guía y rastrear · **APROBADO por el propietario el 2026-12-03** (pide «lo más automatizado posible»). Amplía ADR-057.

- **Decisiones del propietario (2026-12-03):**
  1. **Alcance: todo el ciclo.** Cotización en vivo en el checkout, compra automática de la guía al confirmarse el pago y rastreo automático.
  2. **Si Skydropx falla: tarifas fijas de respaldo.** El checkout nunca se queda sin opciones de envío por culpa del proveedor.
  3. Cada etapa se guarda con commit y push en `audit/skydropx-envios`, rama que Vercel no despliega. No se toca la rama que sirve las tiendas demo.
- **Cómo se reparte (cuatro etapas, cada una con migración propia, pgTAP y pruebas unitarias):**
  1. **E1, conectar la cuenta (migración 20261203000100).** La tienda pega su Client ID y Client Secret. El servidor los comprueba pidiendo un token a Skydropx y solo entonces los guarda cifrados. La tienda también da la dirección de su bodega y su paquete típico, y enciende o apaga dos interruptores: «cotizar en el checkout» y «comprar la guía al confirmarse el pago». Ambos nacen apagados y no se pueden encender sin cuenta y bodega.
  2. **E2, cotizar en el checkout.** El servidor cotiza fuera de transacción y guarda la cotización 24 h. El comprador elige una paquetería y la base toma el precio de esa cotización guardada, nunca del navegador (regla 8). Si Skydropx no responde a tiempo, se muestran las tarifas fijas.
  3. **E3, guía automática.** Al confirmarse el pago, un job compra la guía con idempotencia por pedido y fuera de transacción. Guarda el número, la paquetería y la etiqueta.
  4. **E4, rastreo.** Skydropx no documenta webhooks (docs/plan/SKYDROPX.md), así que un job consulta el rastreo y marca «enviado» y «entregado».
- **Reglas que se mantienen:**
  - Las llaves van en `system.carrier_credentials`, que tiene RLS forzado y ningún grant. Solo las leen funciones `system.*` del worker.
  - Las llaves se cifran con AES-256-GCM y `PAYMENT_CREDENTIALS_KEY`. El sobre está ligado a la tienda y al campo (`skydropx:<tienda>:client_id`), así que una llave copiada a otra tienda o a otro campo no se abre.
  - El panel solo ve los últimos 4 caracteres del Client ID. La auditoría registra conectar, guardar y desconectar, sin llaves.
  - `shipping.manage` es necesario para ver o cambiar cualquier cosa de esta sección.
  - La bandera `skydropx_shipping` es el interruptor de la plataforma. Está encendida por omisión y su kill switch lo apaga en todas las tiendas. En cada tienda mandan sus propios interruptores, que nacen apagados.
- **[NO VERIFICADO] sin cuenta de pruebas:**
  - el host de sandbox (`sb-pro.skydropx.com`, tomado de una copia de terceros);
  - el cuerpo exacto de `POST /api/v1/shipments`.
  - Las pruebas usan un Skydropx simulado. Antes de E3 con dinero real hay que probar con las llaves de sandbox de la tienda; se piden por el formulario seguro del entorno, nunca en el chat.
- **Reversa:** `scripts/ops/reversa/20261203000100_skydropx_carrier.reversa.sql`. Borra la configuración y las llaves (las tiendas volverían a conectar). No toca pedidos ni tarifas fijas.
- **E2 implementada (migración 20261203000200, 2026-12-03):**
  - **Cuándo se cotiza.** Al pulsar «Calcular envío» (o al confirmar), el servidor guarda la dirección y pregunta a la base si hace falta cotizar (`system.carrier_quote_request`). Solo se cotiza si cambió el CP o el peso, o si la última respuesta tiene más de 12 h.
  - **Cómo se cotiza.** La llamada a Skydropx va fuera de transacción, con un plazo de 8 s para el comprador. La respuesta se guarda con `system.carrier_save_quotes`: tarifas en centavos, válidas 12 h, ligadas al carrito, al CP y al peso.
  - **El precio.** El comprador elige una cotización por su id. `cart_set_details` solo acepta cotizaciones vigentes de ese mismo carrito, y el total sale de la fila guardada (regla 8).
  - **Qué opciones se muestran.** Con precios de paquetería, de las tarifas fijas quedan «recoger en tienda» y el envío gratis ya alcanzado; las demás tarifas fijas quedan de respaldo. Si Skydropx falla, tarda o no da tarifas, el checkout muestra todas las tarifas fijas.
  - **Límites.** Tras un fallo se esperan 2 minutos antes de reintentar, y cada carrito tiene un máximo de 8 consultas por hora. Skydropx admite 2 solicitudes por segundo por cuenta.
  - **El pedido.** `orders.shipping_rate_id` queda vacío (sigue apuntando solo a tarifas fijas). La foto inmutable del envío guarda la paquetería, el servicio, `provider_rate_id` y `quotation_id`, que E3 usa para comprar la guía.
  - **Preselección.** Sin opción elegida, o si la elegida venció, el checkout preselecciona la más barata. Si eso ocurre al confirmar, pide revisar el total antes de pagar.
- **E3 implementada (migración 20261203000300, 2026-12-03):**
  - **Cuándo se compra.** Un trigger en `orders` actúa cuando el pago pasa a «pagado», venga del webhook, de la reconciliación o del pago manual. Si el envío elegido es de Skydropx y la tienda encendió «Comprar la guía», crea la fila en `public.shipping_labels` y encola `shipping.purchase_label`, con dedupe por pedido: una guía por pedido.
  - **Nunca dos compras.**
    - El worker marca la guía «purchasing» justo antes del `POST /api/v1/shipments`, y solo una ejecución puede hacerlo.
    - Si no llega respuesta (red, tiempo o 5xx), no se sabe si Skydropx cobró. La guía pasa a «revisar en Skydropx» y no se reintenta sola.
    - Un 4xx sí es un rechazo seguro: se recotiza y se compra el mismo servicio de la misma paquetería, una sola vez. Si ya no existe, falla sin comprar otro.
  - **Con la guía lista.** `system.carrier_label_save` registra el envío de todo lo pendiente con actor «system»: inventario, estado «surtido», evento y correo «va en camino». Es el mismo efecto que «Surtir y enviar». Si Skydropx crea la guía pero aún no da número ni etiqueta, el job vuelve después solo a consultarla.
  - **Cuándo no se compra.** Si el envío ya se registró a mano, si el pedido lo despacha un proveedor, si se canceló o si la compra automática se apagó, la guía queda «sin comprar» y el panel lo explica.
  - **Panel.**
    - El pedido muestra la guía: estado, paquetería, número, costo, «Descargar etiqueta» y «Rastrear».
    - Ante un fallo o un resultado incierto, el pedido pide atención. «Volver a comprar la guía» requiere `orders.fulfill`; tras un resultado incierto pide confirmar que se revisó Skydropx. Nunca se ofrece si Skydropx ya dio número de envío.
  - **Carta Porte.** En Envíos, la tienda puede guardar la clave SAT del producto y la del embalaje, y se mandan con cada guía. Vacías, no se mandan.
  - **[NO VERIFICADO]** El cuerpo y la respuesta de `POST /api/v1/shipments` y `GET /api/v1/shipments/{id}`. El lector acepta la forma JSON:API y una plana, y no se sabe si Carta Porte es obligatoria. Todo se probó con un Skydropx simulado. Antes de encender las guías con dinero real, falta una compra de prueba con llaves de sandbox.
  - **Reversa:** `scripts/ops/reversa/20261203000300_skydropx_labels.reversa.sql`. Borra el registro de guías y la Carta Porte; los envíos registrados, los pedidos y su historial se conservan.

## 49. Recordatorios al comprador y tienda que no se cae con la base lenta (2026-12-04)

### ADR-075 — Recordatorio de pago pendiente y de opinión · **APROBADO por el propietario el 2026-12-04** (pidió «correos recordatorios» para los primeros clientes de spacestreet y eligió: carrito abandonado, pago pendiente, reseña y aviso al dueño).

- **Lo que ya existía y no cambia:**
  - carrito abandonado (ADR-048), que viene apagado y se enciende en Ajustes → Notificaciones;
  - aviso al dueño de pedido nuevo y pagado (F7-T04), encendido por omisión y enviado al correo de contacto si no hay otros.
- **Nuevo: pago pendiente.**
  - Solo pagos manuales (transferencia, depósito, efectivo al recoger), que apartan 24 h.
  - Un trigger en `payments` agenda `payment.reminder` para 6 h antes de que venza el apartado. Si faltan menos de 8 h, no se agenda.
  - Los medios diferidos de Mercado Pago (OXXO) no entran en esta etapa: ya reciben el correo «pendiente de pago» (ADR-056) y su apartado sigue el plazo de la tienda (`reservation_ttl_minutes`), demasiado corto para un recordatorio.
- **Nuevo: opinión.**
  - Un trigger en `order_events` («order.delivered») agenda `order.review_reminder` para 5 días después.
  - Una vez por pedido.
- **Se comprueba al enviar, no al agendar.**
  - `system.customer_reminder_due` (solo `system_worker`) revisa:
    - el interruptor de la tienda;
    - en el de pago, que el pedido siga esperando pago y el pago siga vigente;
    - en el de opinión, que el pedido se pueda opinar (`app.order_reviewable`) y que nadie haya opinado.
  - El job lleva solo ids y el `store_id` del pedido; la función cruza tienda y pedido.
- **Interruptores:**
  - `store_notification_settings.payment_reminder` y `review_reminder`, encendidos por omisión;
  - se cambian con `public.notifications_set_reminders` (`notifications.manage`, con auditoría `store.reminders_updated`).
- **Idempotencia:** dedupe del job por pago o por pedido, más la clave de entrega de `notification_deliveries`. Reprocesar no reenvía.
- **Depende de la cola.**
  - Con el cron diario de Vercel Hobby, un recordatorio sale en la siguiente pasada de la cola. Esa pasada llega con la próxima actividad (un pago o el checkout) o, a más tardar, con el cron del día siguiente.
  - Para que salgan a la hora exacta hace falta el runner cada minuto (`docs/runbooks/operacion-de-colas.md` §3). Es una acción remota que requiere autorización.
- **Reversa:** `scripts/ops/reversa/20261204000100_customer_reminders.reversa.sql`. Borra los dos interruptores y las funciones; pedidos, pagos y opiniones no se tocan.

### Lecturas opcionales de la tienda con plazo (2026-12-04)

- **Evidencia:**
  - En 7 días, Vercel registró 85 páginas de tienda que pasaron de 30 s (33 visitantes).
  - Supabase registró 23 `statement timeout` en 24 h, incluso en lecturas triviales con ~1,200 productos. El proyecto está en el plan **Free** de Supabase: servidor compartido.
- **Cambio:** `optionalRead` (`src/server/storefront/cache.ts`).
  - Aplica a calificaciones, «Agregar» de las tarjetas, filtros, resumen de marcas y ofertas, relacionados, promo de envío, opiniones y atributos de la ficha.
  - Si la lectura falla o tarda más de 2.5 s, la página sale sin ese dato y se registra `storefront.optional_read_slow` o `storefront.optional_read_failed`.
  - La consulta sigue en segundo plano y llena la caché.
- **Lo que no cambia:** la tienda, la categoría, la ficha, el listado y todo lo que decide precio, existencias o cumplimiento siguen siendo obligatorios.
- **No es la solución de fondo.** La recomendación al propietario es subir Supabase a Pro, con cómputo dedicado.
