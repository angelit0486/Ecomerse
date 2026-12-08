# Runbook — Roles de base de datos y runner de jobs

Contrato: GATE0 §11.4 (ADR-016), §11.5, §28.4, §36.2 (rotación).

> Las migraciones crean `storefront_gateway` y `system_worker` **sin LOGIN**. Las contraseñas nunca se versionan: se habilitan por entorno con estos pasos.

## 1. Habilitar el login de los roles (por entorno)

Ejecutar como `postgres` en el SQL Editor del proyecto Supabase (o con `psql`):

```sql
-- Contraseñas generadas con: openssl rand -base64 36
alter role system_worker      with login password '<CONTRASEÑA_DEL_GESTOR_DE_SECRETOS>';
alter role storefront_gateway with login password '<CONTRASEÑA_DEL_GESTOR_DE_SECRETOS>';
```

Guarda las contraseñas solo en el gestor de secretos y en las variables de entorno de Vercel.

## 2. Cadena de conexión (Supavisor, modo transacción)

```
WORKER_DATABASE_URL=postgres://system_worker.<project_ref>:<contraseña>@<region>.pooler.supabase.com:6543/postgres
```

- Puerto **6543** = modo transacción (obligatorio para serverless). El cliente usa `prepare: false`.
- **Spike S-1 (pendiente):** confirmar que Supavisor acepta estos roles personalizados. Prueba mínima:
  ```bash
  psql "$WORKER_DATABASE_URL" -c "select system.health_check();"   # debe responder {"db": true, ...}
  psql "$WORKER_DATABASE_URL" -c "select * from system.jobs;"      # debe fallar: permission denied
  ```
  Si falla la conexión: plan B de ADR-016 (JWT firmado por el servidor con rol personalizado para la Data API).

## 3. Verificaciones obligatorias tras crear el proyecto

1. **Esquemas expuestos** (Dashboard → Settings → API → Exposed schemas): solo `public` y `graphql_public`. Nunca `app`, `audit`, `private`, `storefront` ni `system`.
2. **Pruebas contra Supabase real** (D-F1-11): `supabase link` + `supabase db push` + `supabase test db`. Deben pasar las mismas pruebas pgTAP que en CI.
3. **Advisors** (Dashboard → Advisors): sin hallazgos de seguridad.
4. **PITR** activado (Q-B5) antes del primer cliente de pago.
5. **Supabase Auth** (Dashboard → Authentication), igual que `supabase/config.toml`:
   - Email OTP: longitud 6, **expiración 600 s** (10 min).
   - MFA → TOTP: **inscripción y verificación habilitadas**.
   - La plantilla de email debe incluir el código (`{{ .Token }}`): los compradores entran con código, que funciona en cualquier dominio.
6. **Dominio raíz de las tiendas** (lo exige el alta de tenants; la decisión del nombre está pendiente, N-3):
   ```sql
   insert into public.platform_settings (key, value)
   values ('storefront.root_domain', '{"domain": "<dominio-de-tiendas>"}');
   ```
7. **Primer administrador de plataforma** (una sola vez, después de que esa persona cree su cuenta y active TOTP):
   ```sql
   insert into public.platform_staff (user_id, role)
   select id, 'platform_owner' from auth.users where email = '<email>';
   ```

## 4. Rotación de contraseñas (≤ 2 h, §36.2)

1. `alter role system_worker with password '<nueva>';`
2. Actualizar `WORKER_DATABASE_URL` en Vercel (Production y Preview) y volver a desplegar.
3. Verificar `GET /api/health/ready` → `200 {"status":"ok"}`.
4. Las conexiones abiertas con la contraseña anterior siguen vivas hasta cerrarse. Para cortarlas de inmediato:
   `select pg_terminate_backend(pid) from pg_stat_activity where usename = 'system_worker';`

## 5. Disparo del runner de jobs

**Primario (D-F1-05): Vercel Cron.** `vercel.json` programa `GET /api/jobs/run` cada minuto. Vercel envía `Authorization: Bearer $CRON_SECRET`. Requiere el plan Pro (nota N-4).

**Alternativo: pg_cron + pg_net (firmado con HMAC). NO VERIFICADO TODAVÍA.** Se activa cuando exista el proyecto Supabase y se haya verificado:

- La firma es `HMAC-SHA256(JOBS_HMAC_SECRET, "<timestamp>.<cuerpo exacto>")` en hexadecimal, en las cabeceras `x-jobs-timestamp` y `x-jobs-signature`, con tolerancia de ±60 s (implementado y probado en `src/server/jobs/authorize.ts`).
- Los secretos (`jobs_runner_url`, `jobs_hmac_secret`) se guardan en Supabase Vault, nunca en SQL versionado.
- Antes de activarlo hay que confirmar que el cuerpo que envía `net.http_post` es byte a byte el que se firma.

## 6. Limpieza de la cola

`system.purge_finished_jobs()` elimina los `succeeded` de más de 7 días y los `dead` de más de 30. Se programará como job periódico en la Fase 2. Mientras tanto se puede ejecutar a mano como `system_worker`.

## 7. Vista previa de demostración (D-F9-17)

- Supabase `pruva-staging` (ref `epgiglysldwoiulnwamf`) y Vercel `ecomerse` con `APP_ENV=preview`, `EMAIL_PROVIDER=fake`.
- Pooler compartido: `aws-0-us-east-1.pooler.supabase.com:6543` (modo transacción, `?sslmode=require`). El host no se
  deduce de la región: se copia del diálogo Connect o se comprueba. Usuarios `storefront_gateway.<ref>` y `system_worker.<ref>`.
- **Spike S-1 (verificado 2026-10-16):** ambos roles entran por Supavisor; `select count(*) from public.stores` (gateway) y
  `select count(*) from system.jobs` (worker) fallan con `permission denied`; `system.health_check()` responde `{"db": true}`.
- Migraciones: sin contraseña de la base, la base las bajó del repositorio en un commit fijo (pg_net) y se aplicaron en orden
  verificando el sha256 de cada archivo; quedan registradas en `supabase_migrations.schema_migrations` con su checksum.
  Con `MIGRATION_DATABASE_URL` configurada, `pnpm build` las aplica con `scripts/deploy/migrate.mjs`, solo en el
  despliegue de producción de Vercel (las vistas previas nunca migran, `migrate-guard.mjs`, T-10). Fuera de Vercel
  solo migra con `PRUVA_MIGRATIONS_CONFIRM=production`; sin ella sale en 0 sin conectarse (MM-003).
  Pasos usados el 2026-10-29 (16 migraciones, desde el conector de Supabase):
  1. Ensayo local: base con las migraciones ya aplicadas en staging + las nuevas; el esquema
     resultante es idéntico al de una base creada desde cero (`pg_dump -s`) y un archivo
     alterado se rechaza por sha256.
  2. `net.http_get` de cada archivo en `raw.githubusercontent.com/angelit0486/Ecomerse/<commit>/…`
     (solo funciona mientras el repositorio sea público).
  3. Comparar `sha256(content)` de cada respuesta en `net._http_response` con el del repositorio.
  4. Un solo bloque `do`: por cada archivo, en orden, comprueba que no esté aplicado y que la
     huella coincida, lo ejecuta y lo registra (versión, nombre, checksum). Si uno falla, no se
     aplica ninguno.
  5. `notify pgrst, 'reload schema'` y `select public.app_schema_version()`.
- Siembra: Edge Function `demo-seed` (código en `supabase/functions/demo-seed/`). Solo corre con un boleto de un solo uso:
  el operador inserta `sha256(boleto)` en `supabase_migrations.pruva_seed_ticket` (con caducidad) y llama a la función con
  la cabecera `x-demo-seed-ticket`. La clave de servicio nunca sale de Supabase.
  La versión 3 desplegada (2026-10-16, Fase A, D-A-04) es una copia reducida del núcleo que **solo
  actualiza tiendas existentes** (banner del hero si cambió y host) y **nunca toca el perfil sanitario ni
  las reglas**. Para crear una tienda nueva hay que desplegar `seed-core.mjs` completo del repositorio, y
  con el perfil pendiente sus suplementos no se publican. Las ilustraciones se bajan del commit `0ceb19f`.
- El cron de Vercel Hobby es diario (`vercel.json`); volver a `* * * * *` al pasar a Pro (N-4).
