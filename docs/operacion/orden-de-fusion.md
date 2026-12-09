# Orden de fusión de la cadena de PRs (#42 → #51)

Fotografía tomada el 2026-12-09 de las ramas `origin/*` y de la API de GitHub (solo lectura). Si un PR recibe commits nuevos, vuelve a correr el ensayo antes de fusionar: `git fetch origin && bash scripts/ops/cadena/ensayo-cadena.sh`.

Los PRs están **apilados**: cada uno sale del anterior y todos tocan los mismos archivos de versión del esquema. Fusionarlos fuera de orden, o resolver mal un conflicto, puede dejar la versión equivocada o una migración fuera de orden. Esta guía dice en qué orden fusionar y cómo resolver cada conflicto previsible. **La fusión la hace el propietario; Claude no fusiona ni cambia bases de PRs.**

## 1. La cadena

Rama por defecto y de producción: `claude/ecommerce-regulated-platform-41vu1e` (`9fd3e34`, versión del esquema `20261127000100`).

| Orden | PR  | Rama (`head`)                 | Base hoy                                     | Head      | Migraciones que agrega (sha256, 12 caracteres)                                                                     | Versión que deja | Archivos de versión que modifica                    |
| ----- | --- | ----------------------------- | -------------------------------------------- | --------- | ------------------------------------------------------------------------------------------------------------------ | ---------------- | --------------------------------------------------- |
| 1     | #42 | `mm-002/tienda-estable`       | `claude/ecommerce-regulated-platform-41vu1e` | `6b74fdc` | ninguna                                                                                                            | `20261127000100` | ninguno                                             |
| 2     | #43 | `mm-003/entornos`             | `claude/ecommerce-regulated-platform-41vu1e` | `fc1b131` | ninguna                                                                                                            | `20261127000100` | ninguno                                             |
| 3     | #44 | `mm-004/cobros`               | `mm-003/entornos`                            | `7326166` | ninguna                                                                                                            | `20261127000100` | `.gitleaksignore`                                   |
| 4     | #45 | `mm-005/utilidad-neta`        | `mm-004/cobros`                              | `266aa50` | `20261209000100_profit_net.sql` (`650baada7928`)                                                                   | `20261209000100` | V + pgTAP (11)                                      |
| 5     | #46 | `mm-006/margen-seguridad`     | `mm-005/utilidad-neta`                       | `cd64df6` | `20261210000100_reconcile_store_id.sql` (`4b11cca27714`), `20261210000200_safety_margin.sql` (`25125570e221`)      | `20261210000200` | V + `01-antes.sql` + pgTAP (12) + `.gitleaksignore` |
| 6     | #47 | `mm-007/api-webhooks`         | `mm-006/margen-seguridad`                    | `d816be3` | `20261211000100_profit_net_basis.sql` (`5b30157d7683`), `20261211000200_public_api.sql` (`81e9a02d9ada`)           | `20261211000200` | V + `01-antes.sql` + pgTAP (14) + `.gitleaksignore` |
| 7     | #48 | `mm-008/comision-real`        | `mm-007/api-webhooks`                        | `dcaa08e` | `20261212000100_safety_margin_fixes.sql` (`3db795281241`), `20261212000200_real_payment_fees.sql` (`daf94b1795aa`) | `20261212000200` | V + pgTAP (16) + `.gitleaksignore`                  |
| 8     | #49 | `mm-009/canal-y-correcciones` | `mm-008/comision-real`                       | `a25383f` | `20261213000100_public_api_fixes.sql` (`1f1343c89068`), `20261213000200_profit_by_channel.sql` (`c7ce82312aec`)    | `20261213000200` | V + pgTAP (18)                                      |
| 9     | #50 | `mm-010/planes-y-comision`    | `mm-009/canal-y-correcciones`                | `6cef7a4` | `20261214000100_plan_features.sql` (`d596cb2875cf`)                                                                | `20261214000100` | V + pgTAP (18) + `.gitleaksignore`                  |
| 10    | #51 | `mm-011/orden-de-fusion`      | `mm-010/planes-y-comision`                   | (este PR) | `20261215000100_webhook_postpone_fix.sql` (`2b731c8a718f`)                                                         | `20261215000100` | V + pgTAP (18)                                      |

«V» = los cinco archivos de versión: `src/server/db/schema-version.ts`, `scripts/ops/migration-rehearsal.sh`, `scripts/ops/reversa/comprobar-0400.sh`, `scripts/ops/ventana/02-despues.sql` y `supabase/tests/database/98_schema_version.test.sql`. «pgTAP (n)» = cuántos archivos pgTAP toca el PR frente al anterior: los que fijan la versión (98 incluida) más sus pruebas nuevas.

### Lo que no es lineal (encontrado por el ensayo)

- **#43 apunta a la rama por defecto, no a `mm-002/tienda-estable`.** Se creó desde `mm-002` (MM-003 dependía de su esqueleto), así que ya contiene los commits de #42. Si se fusiona #42 primero, #43 solo agrega lo suyo. **No fusiones #43 antes que #42**: metería los cambios de #42 sin su revisión.
- **#44 tiene 3 commits que #45 no trae** (`38939d7`, `1d1cc32`, `7326166`: claves ficticias de Stripe para el escaneo de secretos). Se subieron a #44 después de crear `mm-005`. No rompe la fusión: entran con #44, y al fusionar #46 chocan en tres pruebas que se resuelven con la regla de la sección 2.
- **#47 tiene 1 commit que #48 no trae** (`d816be3`: prefijo ficticio en la prueba de integraciones y su huella en `.gitleaksignore`). Entra con #47 y no causa conflictos al fusionar #48.
- **#50 recibió `6cef7a4`** (el 2026-12-09) para que su «Escaneo de secretos» pasara; la rama de #51 ya sale de ese commit.

No se arreglaron en sus ramas: esta misión solo los documenta.

## 2. Reglas para resolver conflictos

| Clase de archivo          | Archivos                                                                                                                                                             | Qué se conserva                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Versión fijada            | `src/server/db/schema-version.ts` y las pgTAP que comparan con `app_schema_version()`                                                                                | **La del PR más nuevo** (el que entra).                                                                                                                                                                                                                                                                                                                                                                                                    |
| Líneas de migración       | `scripts/ops/migration-rehearsal.sh`, `scripts/ops/reversa/comprobar-0400.sh`, `scripts/ops/ventana/02-despues.sql` (y `01-antes.sql`, por su lista de tipos de job) | **Todas** las líneas de migraciones, en orden, y la versión final del PR más nuevo. Como cada PR ya contiene las líneas de los anteriores, en la práctica es la versión del PR más nuevo. El ensayo hace la unión de las líneas de migración de los dos lados (las líneas de versión final y las listas de tipos de job salen del PR más nuevo, para no duplicarlas) y queda en rojo si se pierde alguna línea de migración o tipo de job. |
| `.gitleaksignore`         | `.gitleaksignore`                                                                                                                                                    | **Unión** sin duplicados: ninguna huella se borra.                                                                                                                                                                                                                                                                                                                                                                                         |
| Pruebas de Stripe y salud | `src/server/billing/stripe-billing.test.ts`, `src/server/payments/readiness.test.ts`, `src/app/platform/salud/page.test.tsx`                                         | **La versión de #46.** Los commits `38939d7`, `1d1cc32` y `7326166` de #44 resolvían lo mismo de otra forma.                                                                                                                                                                                                                                                                                                                               |

**Cualquier otro conflicto es un error del plan: detente.** El ensayo lo marca en rojo.

En el ensayo del 2026-12-09, el único paso con conflictos fue #46, en las tres pruebas de la última fila. Todos son de una clase con regla.

## 3. Procedimiento para el propietario

**No lo ejecuta Claude: aquí solo queda escrito.**

### Antes de empezar

1. Base de **Preview** distinta de la de producción en Vercel y Supabase (MM-003, BL-05). Desde MM-003 solo construyen la rama de producción y `main`, y solo producción migra.
2. Corre `git fetch origin && bash scripts/ops/cadena/ensayo-cadena.sh` contra tu PostgreSQL local. Debe terminar con «✔ todo en verde» salvo los dos ✘ de «ancestro» explicados en la sección 1. Si aparece otro ✘, detente.
3. Ten a mano la ventana de cambios (`scripts/ops/ventana/`). Las migraciones se aplican al desplegar producción, no al fusionar.

### Por cada PR, en el orden de la tabla

1. Comprueba en GitHub que **los cuatro checks** del PR están en verde en su último commit:
   - Lint · Formato · Tipos · Unit · Build
   - Migraciones · pgTAP · Integración
   - Stack local
   - Escaneo de secretos
2. Si su base no es la rama por defecto, cámbiala: en el PR, **Edit → base** = `claude/ecommerce-regulated-platform-41vu1e`. Al fusionar el PR anterior, GitHub suele hacerlo solo si se borró su rama; si no, hazlo a mano.
3. Si GitHub marca conflictos, resuélvelos con las reglas de la sección 2 (con «Resolve conflicts» o en local con un commit de fusión). **Nunca** con rebase ni push forzado.
4. Espera a que los cuatro checks vuelvan a verde **después** de cambiar la base o resolver conflictos.
5. Fusiona con **Create a merge commit** (no squash: el ensayo y las huellas de `.gitleaksignore` cuentan con los commits originales).
6. Sigue con el siguiente.

### Si un paso falla

- Detente. No fusiones el siguiente.
- Si ya se desplegó una migración y hay que deshacerla: usa las reversas de `scripts/ops/reversa/` **solo con autorización y dentro de la ventana**, de la más nueva a la más vieja (el orden de `NEWER` en `comprobar-0400.sh`). Cada reversa se niega a correr si la versión del esquema no es exactamente la suya.

### CI rojo conocido

- **«Stack local» rojo en #46, #47, #48 y #49:** la prueba de CLS nocturno de `tests/e2e/storefront-look.spec.ts`, que dependía de la hora del runner. **Lo corrige #50 (MM-010).** Al fusionar en orden, el rojo desaparece cuando entra #50; esos PRs no tienen otro fallo.
- **«Escaneo de secretos» rojo en #50 (`639b196`):** corregido en `6cef7a4`.

### Decisiones que siguen siendo del propietario

- **Variables por entorno** (solo nombres; nunca valores en el repositorio): `MIGRATION_DATABASE_URL`, `PRUVA_MIGRATIONS_CONFIRM`, `PAYMENT_CREDENTIALS_KEY`, `MERCADOPAGO_ACCESS_TOKEN`, `MERCADOPAGO_WEBHOOK_SECRET`, `MERCADOPAGO_CLIENT_ID`, `MERCADOPAGO_CLIENT_SECRET`, `MERCADOPAGO_PLATFORM_STORE_IDS`, `STRIPE_SECRET_KEY`, `STRIPE_CONNECT_WEBHOOK_SECRET`, `STRIPE_BILLING_WEBHOOK_SECRET`, `SEND_EMAIL_HOOK_SECRET`, `ORDER_LINK_SECRET`. Producción y Preview con valores **distintos**.
- **Repositorio privado** y **protección de ramas** en la rama por defecto: PR obligatorio, los cuatro checks requeridos y sin push forzado.
- **Interruptores por tienda** (todos apagados por defecto): `profit_report`, `safety_margin`, `public_api`, `real_payment_fees` y `profit_by_channel`. Los tres últimos exigen además que el plan incluya `api_access` o `advanced_analytics` (MM-010).

## 4. Ensayo de la cadena

`scripts/ops/cadena/ensayo-cadena.sh` lee `scripts/ops/cadena/manifiesto.json` y, por cada paso:

- **Comprobaciones estáticas:**
  - la rama anterior es ancestro de esta;
  - las migraciones nuevas son posteriores a las del paso anterior y no repiten marca de tiempo;
  - la última migración coincide con `EXPECTED_SCHEMA_VERSION`, con el `app_schema_version()` de esa migración, con la versión final de `migration-rehearsal.sh` y con `02-despues.sql`;
  - cada migración nueva tiene su reversa con candado y su línea en `NEWER`, y la versión anterior de esa línea es correcta;
  - el sha256 de cada migración coincide con el del ensayo de migraciones;
  - ninguna migración previa cambió.
- **Base local:** aplica en orden, sobre una base desechable, las migraciones de la rama base y luego las nuevas de cada paso, y comprueba `app_schema_version()` después de cada uno. Se niega a correr si la URL no es `127.0.0.1`, `localhost` o `::1`, y sale con error si la base no responde. La base se borra al terminar.
- **Simulacro de fusión:** en un clon temporal, hace `git merge --no-commit --no-ff` de cada rama sobre lo ya fusionado:
  - lista los conflictos y exige que todos sean de una clase con regla;
  - los resuelve con esa regla y comprueba que el resultado quede en la versión del paso.

  Los commits del simulacro solo existen en el clon temporal, que se borra. El repositorio no recibe commits, ramas ni fetch.

Opciones:

- `--con-actual`: agrega la rama actual como último paso.
- `--sin-base`: solo comprobaciones estáticas y simulacro.

Imprime el informe Markdown en la salida estándar y borra su directorio temporal al terminar. Termina con un código distinto de cero si algo queda en rojo. Nunca imprime variables de entorno ni la cadena de conexión.
