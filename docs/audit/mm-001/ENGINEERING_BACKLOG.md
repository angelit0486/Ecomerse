# MM-001 · Backlog de ingeniería priorizado

- **Base:** `9fd3e34` (producción) y los hallazgos de `FEATURE_MATRIX.md`, `SECURITY_REGISTER.md`, `UX_VISUAL_AUDIT.md` y `PROJECT_STATE.md`. Cada fila cita su evidencia en esos documentos.
- **Escalas:**
  - Impacto: A = alto, M = medio, B = bajo.
  - Esfuerzo: S ≤ 1 día, M = 2-5 días, L > 1 semana.
  - Riesgo de hacerlo: A, M o B.
  - «Dueño» indica si lo hace el propietario (configuración, contratos o pagos) o ingeniería.

## Prioridades

| Nivel  | Significado                                             |
| ------ | ------------------------------------------------------- |
| **P0** | Hoy cuesta ventas o dinero en las tiendas propias.      |
| **P1** | Bloquea vender PRUVA como SaaS o expone a terceros.     |
| **P2** | Riesgo operativo o de seguridad con mitigación parcial. |
| **P3** | Calidad y deuda que frena el desarrollo.                |
| **P4** | Mejora de producto con retorno claro.                   |
| **P5** | Deseable.                                               |

## Backlog

| ID    | P   | Tarea                                                                                                                                                                                                    | Evidencia                                                                 | Impacto | Esfuerzo | Riesgo | Dueño                    |
| ----- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------- | -------- | ------ | ------------------------ |
| BL-01 | P0  | Quitar los _timeouts_ de la tienda: subir Supabase a Pro (o compute mayor), medir las RPC `storefront.*` lentas con `pg_stat_statements` y traer el modo degradado `optionalRead` de `audit/spacestreet` | `PROJECT_STATE.md` §4: 237 timeouts y 48 usuarios en 7 días               | A       | M        | M      | Propietario + ingeniería |
| BL-02 | P0  | Corregir `malformed array literal`: pasar los ids con `sql.array(ids, "uuid")` en `catalog.ts:507` y `:535`, con prueba de integración sobre una conexión nueva                                          | `PROJECT_STATE.md` §4, `src/server/storefront/catalog.ts:505-535`         | M       | S        | B      | Ingeniería               |
| BL-03 | P0  | Configurar `SEND_EMAIL_HOOK_SECRET` y el dominio de Resend para que los compradores reciban su código de acceso                                                                                          | SEC-P2-01, `src/app/api/auth/email-hook/route.ts:21`                      | A       | S        | B      | Propietario              |
| BL-04 | P1  | Separar Preview de Producción: otro proyecto de Supabase para Preview, secretos distintos por entorno y `ignoreCommand` que no construya ramas sin aprobar                                               | SEC-P1-02, SEC-P1-03, `vercel.json:4`                                     | A       | M        | M      | Propietario + ingeniería |
| BL-05 | P1  | Repositorio privado, `main` como rama de producción (fast-forward a `9fd3e34`) y protección con PR más los 4 checks requeridos                                                                           | SEC-P1-01, SEC-P1-04, `PROJECT_STATE.md` §6                               | A       | S        | M      | Propietario              |
| BL-06 | P1  | Mercado Pago por tienda: activar OAuth (ADR-041) con `PAYMENT_CREDENTIALS_KEY`, `MERCADOPAGO_CLIENT_ID` y `MERCADOPAGO_CLIENT_SECRET`, y bloquear checkout de tiendas de terceros sin cuenta conectada   | SEC-P1-05, `src/server/payments/registry.ts:33-76`                        | A       | M        | A      | Propietario + ingeniería |
| BL-07 | P1  | Cobro SaaS real: variables `STRIPE_*` de producción, webhook de billing registrado y revisión e integración del PR #28                                                                                   | `FEATURE_MATRIX.md` dominio 12, `src/server/billing/stripe-billing.ts:27` | A       | M        | M      | Propietario + ingeniería |
| BL-08 | P2  | Quitar `migrate.mjs` del `build` de todas las ramas (solo producción, con `MIGRATION_DATABASE_URL`)                                                                                                      | SEC-P2-02, `package.json:12`, PR #39                                      | M       | S        | M      | Ingeniería               |
| BL-09 | P2  | Rate limit en el borde (Vercel Firewall o middleware) para checkout, acceso y webhooks, además del de la base                                                                                            | SEC-P2-03                                                                 | M       | S        | B      | Propietario + ingeniería |
| BL-10 | P2  | Activar protección de contraseñas filtradas y mover `pg_net` fuera de `public`                                                                                                                           | SEC-P3-02, SEC-P3-03                                                      | B       | S        | B      | Propietario              |
| BL-11 | P2  | `RESEND_WEBHOOK_SECRET` para registrar rebotes y quejas (reputación del dominio)                                                                                                                         | `PROJECT_STATE.md` §3                                                     | M       | S        | B      | Propietario              |
| BL-12 | P3  | Arreglar CI de `audit/spacestreet`: selector `exact: true` en `cart-recovery.spec.ts:49`                                                                                                                 | `PROJECT_STATE.md` §5                                                     | M       | S        | B      | Ingeniería               |
| BL-13 | P3  | Arreglar gitleaks de `audit/skydropx-envios`: dato de prueba en `labels.test.ts:46,125` o `.gitleaksignore`                                                                                              | SEC-P3-01                                                                 | B       | S        | B      | Ingeniería               |
| BL-14 | P3  | Corregir el CLS del tema nocturno (reservar alto del contenido antes del pie) y quitar la intermitencia de `storefront-look.spec.ts`                                                                     | UX-03, `PROJECT_STATE.md` §5                                              | M       | S        | B      | Ingeniería               |
| BL-15 | P3  | Estabilizar `import-5k.test.ts:243` (presupuesto relativo o fuera de CI) y unir el PR #7 de Dependabot                                                                                                   | `PROJECT_STATE.md` §5                                                     | B       | S        | B      | Ingeniería               |
| BL-16 | P3  | Cerrar los PRs ya incluidos (#26, #27, #29, #30) y decidir los borradores viejos (#31, #32, #37, #38-#41)                                                                                                | SEC-P3-05, `PROJECT_STATE.md` §6                                          | B       | S        | B      | Propietario              |
| BL-17 | P3  | Agregar `import "server-only"` a los 77 módulos de `src/server` que no lo tienen (regla de lint)                                                                                                         | SEC-P3-04                                                                 | B       | S        | B      | Ingeniería               |
| BL-18 | P4  | `loading.tsx` en panel y tienda, con _skeletons_, para que una consulta lenta no se vea como página congelada                                                                                            | UX-01                                                                     | A       | M        | B      | Ingeniería               |
| BL-19 | P4  | Utilidad neta: restar comisión de pago y costo real de envío en `profit_report`                                                                                                                          | `FEATURE_MATRIX.md` dominio 6, `20261110000300_profit_report.sql:20`      | A       | M        | M      | Ingeniería               |
| BL-20 | P4  | Distinguir «función apagada» de «error al leer la bandera»: hoy un error responde 404                                                                                                                    | UX-07, `src/app/admin/[storeHandle]/_shared/panel-flags.ts:12`            | M       | S        | B      | Ingeniería               |
| BL-21 | P4  | Integrar Skydropx (etapas 1-3 de `audit/skydropx-envios`) y los recordatorios (`audit/spacestreet`) cuando su CI esté verde                                                                              | `FEATURE_MATRIX.md` dominios 8 y 9                                        | A       | M        | M      | Ingeniería               |
| BL-22 | P4  | Promociones y mayoreo (PR #37, +23 commits): rebasar, probar y decidir                                                                                                                                   | `FEATURE_MATRIX.md` dominio 9                                             | M       | M        | M      | Propietario + ingeniería |
| BL-23 | P5  | Reemplazar los colores hex fijos de `src/app` por tokens de `src/ui`                                                                                                                                     | UX-08                                                                     | B       | S        | B      | Ingeniería               |
| BL-24 | P5  | Conectores de proveedor reales (hoy solo `manual`) e inteligencia de producto más allá de reglas                                                                                                         | `FEATURE_MATRIX.md` dominios 2 y 3                                        | M       | L        | M      | Ingeniería               |
| BL-25 | P5  | IA (descripciones y respuestas): hoy no existe; requiere ADR de privacidad y costos                                                                                                                      | `FEATURE_MATRIX.md` dominio 11                                            | M       | L        | M      | Propietario + ingeniería |
| BL-26 | P5  | Cron más frecuente (plan Pro de Vercel o cron externo firmado) para recordatorios y conciliación                                                                                                         | `vercel.json` `0 12 * * *`                                                | M       | S        | B      | Propietario              |

## Las 5 siguientes misiones recomendadas

### MM-002 · Separar entornos y cerrar el repositorio

- **Incluye:** BL-04, BL-05, BL-08, BL-16 y BL-10.
- **Por qué primero:** cualquier PR o rama nueva puede hoy desplegar contra la base de producción con sus secretos. Abrir el SaaS antes es inaceptable.
- **Hecho cuando:**
  - Preview usa otra base y otros secretos;
  - el repositorio es privado;
  - `main` es producción y está protegida;
  - ningún PR abierto contiene código que ya está en producción.

### MM-003 · Tienda estable bajo carga

- **Incluye:** BL-01, BL-02, BL-14 y BL-18.
- **Hecho cuando:**
  - 7 días sin `Task timed out` ni `57014` en `/_store/*`;
  - 0 errores `22P02`;
  - CLS < 0.1 en los 3 temas en 10 corridas seguidas de `storefront-look.spec.ts`.

### MM-004 · Cobrar: SaaS y dinero de cada comerciante

- **Incluye:** BL-06, BL-07 y BL-03.
- **Hecho cuando:**
  - una tienda de prueba de un tercero conecta su Mercado Pago y recibe el pago en su cuenta;
  - una organización paga un plan con Stripe en modo prueba de punta a punta;
  - un comprador nuevo recibe su código de acceso.

### MM-005 · Integrar lo que ya está hecho en ramas

- **Incluye:** BL-12, BL-13, BL-21, BL-15 y BL-22.
- **Hecho cuando:** `audit/spacestreet`, `audit/skydropx-envios` y el PR #7 tienen CI verde y están en producción (vía PR, ya con MM-002). PR #37 queda unido o cerrado con razón escrita.

### MM-006 · Rentabilidad real

- **Incluye:** BL-19, BL-20 y BL-26.
- **Hecho cuando:**
  - «Rentabilidad» muestra utilidad neta después de comisiones y envío, con pgTAP que cuadre contra pedidos de ejemplo;
  - un error de la bandera muestra un estado de error, no un 404.
