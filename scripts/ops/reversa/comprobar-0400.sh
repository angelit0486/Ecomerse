#!/usr/bin/env bash
# =============================================================================
# Comprueba la reversa de la migración 0400, SOLO en PostgreSQL local:
#   1. La app compatible con 0300 (a730989) espera 20261113000300 y no usa nada
#      de 0400; la app actual sí lo usa (por eso no sirve sobre 0300).
#   2. El candado de la reversa rechaza, sin cambiar nada, cada caso de trabajo
#      en curso: parte aplicándose, lote detenido a medias por la app vieja,
#      publicación en curso.
#   3. La conciliación documentada (app.import_batch_advance) destraba el lote.
#   4. Con la base drenada la reversa corre, cancela las partes sin aplicar y deja
#      el esquema idéntico (pg_dump -s) al de una base hasta 20261113000300.
#   5. Correrla otra vez, o sobre otra versión, se rechaza.
#   6. La sentencia que la app actual ejecuta en cada importación falla sobre 0300.
#   0. (2026-11-17, issue #18) Migraciones posteriores a 0400: la base con TODAS
#      llega a la versión más nueva; ahí la reversa de 0400 se RECHAZA sin cambiar
#      nada (su candado no se toca). Las reversas posteriores (NEWER, de la más
#      nueva a la más vieja) corren cada una sobre su versión, su segunda corrida
#      se rechaza, y al final el esquema es idéntico al de una base hasta
#      20261113000400. Solo entonces siguen las pruebas 2–6 de la reversa de 0400.
# Prueba el esquema y las condiciones; no recupera los datos que la reversa borra.
# Uso: bash scripts/ops/reversa/comprobar-0400.sh
# =============================================================================
set -euo pipefail
cd "$(dirname "$0")/../../.."
export PGHOST=${PGHOST:-localhost} PGUSER=${PGUSER:-postgres} PGPASSWORD=${PGPASSWORD:-postgres}
case "$PGHOST" in localhost|127.0.0.1|/*) ;; *) echo "✗ Solo contra PostgreSQL local" >&2; exit 1 ;; esac
REV=scripts/ops/reversa/20261113000400_import_batches.reversa.sql
OLD_APP=a730989
# Reversas de las migraciones posteriores a 0400, de la más nueva a la más vieja:
# «versión de la base antes de correrla | archivo | versión en que la deja».
NEWER=(
  "20261222000100|scripts/ops/reversa/20261222000100_integrations_status_fixes.reversa.sql|20261221000200"
  "20261221000200|scripts/ops/reversa/20261221000200_integrations_status.reversa.sql|20261221000100"
  "20261221000100|scripts/ops/reversa/20261221000100_import_preview_set_based.reversa.sql|20261220000200"
  "20261220000200|scripts/ops/reversa/20261220000200_profit_monthly.reversa.sql|20261220000100"
  "20261220000100|scripts/ops/reversa/20261220000100_store_alerts_profit_tuning.reversa.sql|20261219000100"
  "20261219000100|scripts/ops/reversa/20261219000100_profit_dashboard.reversa.sql|20261218000200"
  "20261218000200|scripts/ops/reversa/20261218000200_profit_alerts.reversa.sql|20261218000100"
  "20261218000100|scripts/ops/reversa/20261218000100_ops_fixes.reversa.sql|20261217000200"
  "20261217000200|scripts/ops/reversa/20261217000200_profit_order_rows.reversa.sql|20261217000100"
  "20261217000100|scripts/ops/reversa/20261217000100_webhook_resume_pending.reversa.sql|20261216000200"
  "20261216000200|scripts/ops/reversa/20261216000200_ops_observability.reversa.sql|20261216000100"
  "20261216000100|scripts/ops/reversa/20261216000100_plan_features_new_stores.reversa.sql|20261215000100"
  "20261215000100|scripts/ops/reversa/20261215000100_webhook_postpone_fix.reversa.sql|20261214000100"
  "20261214000100|scripts/ops/reversa/20261214000100_plan_features.reversa.sql|20261213000200"
  "20261213000200|scripts/ops/reversa/20261213000200_profit_by_channel.reversa.sql|20261213000100"
  "20261213000100|scripts/ops/reversa/20261213000100_public_api_fixes.reversa.sql|20261212000200"
  "20261212000200|scripts/ops/reversa/20261212000200_real_payment_fees.reversa.sql|20261212000100"
  "20261212000100|scripts/ops/reversa/20261212000100_safety_margin_fixes.reversa.sql|20261211000200"
  "20261211000200|scripts/ops/reversa/20261211000200_public_api.reversa.sql|20261211000100"
  "20261211000100|scripts/ops/reversa/20261211000100_profit_net_basis.reversa.sql|20261210000200"
  "20261210000200|scripts/ops/reversa/20261210000200_safety_margin.reversa.sql|20261210000100"
  "20261210000100|scripts/ops/reversa/20261210000100_reconcile_store_id.reversa.sql|20261209000100"
  "20261209000100|scripts/ops/reversa/20261209000100_profit_net.reversa.sql|20261127000100"
  "20261127000100|scripts/ops/reversa/20261127000100_platform_overview_set_based.reversa.sql|20261126000200"
  "20261126000200|scripts/ops/reversa/20261126000200_store_visits.reversa.sql|20261126000100"
  "20261126000100|scripts/ops/reversa/20261126000100_platform_store_overview.reversa.sql|20261119000100"
  "20261119000100|scripts/ops/reversa/20261119000100_order_whatsapp_handoff_flag.reversa.sql|20261117000600"
  "20261117000600|scripts/ops/reversa/20261117000600_manual_payment_hold.reversa.sql|20261117000500"
  "20261117000500|scripts/ops/reversa/20261117000500_plan_setup_fee.reversa.sql|20261117000400"
  "20261117000400|scripts/ops/reversa/20261117000400_order_email_pickup.reversa.sql|20261117000300"
  "20261117000300|scripts/ops/reversa/20261117000300_staff_mfa_attempts.reversa.sql|20261117000200"
  "20261117000200|scripts/ops/reversa/20261117000200_import_parts_2500.reversa.sql|20261117000100"
  "20261117000100|scripts/ops/reversa/20261117000100_import_commit_speed.reversa.sql|20261116000100"
  "20261116000100|scripts/ops/reversa/20261116000100_home_control_center.reversa.sql|20261113000400"
)
A=pruva_rev_hasta_0300; B=pruva_rev_con_reversa; C=pruva_rev_hasta_0400
WORK=$(mktemp -d); trap 'rm -rf "$WORK"; for d in "$A" "$B" "$C"; do dropdb --if-exists "$d" 2>/dev/null; done' EXIT
p() { psql -X -q -v ON_ERROR_STOP=1 -d "$1" "${@:2}"; }
q() { psql -X -q -At -v ON_ERROR_STOP=1 -d "$B" -c "$1"; }
fail() { echo "✗ $*" >&2; exit 1; }

# --- 1. Compatibilidad de la app (git, sin red) -------------------------------
git cat-file -e "$OLD_APP^{commit}" 2>/dev/null || fail "No está el commit $OLD_APP (¿clon superficial?)"
git show "$OLD_APP:src/server/db/schema-version.ts" | grep -q 'EXPECTED_SCHEMA_VERSION = "20261113000300"' \
  || fail "$OLD_APP no espera 20261113000300"
OBJS=(import_batches import_batch_after_part imports_batch_create imports_create_part imports_batch_commit
      imports_batch_cancel imports_batch_new_categories imports_batch_accept_categories resume_stuck_publish_runs
      batch_id part_number part_fingerprint resumes)
for o in "${OBJS[@]}"; do
  if git grep -q -w -e "$o" "$OLD_APP" -- src; then fail "$OLD_APP usa $o (objeto de 0400)"; fi
done
git grep -q -w -e import_batch_after_part HEAD -- src/server/imports/handlers.ts \
  || fail "Se esperaba que la app actual llame a import_batch_after_part"
echo "✓ App: $OLD_APP espera 20261113000300 y no usa ninguno de los ${#OBJS[@]} objetos de 0400; la actual sí los usa"

# --- Bases: A hasta 0300; C hasta 0400; B con TODAS ----------------------------
for db in "$A" "$B" "$C"; do
  dropdb --if-exists "$db"; createdb "$db"
  for f in scripts/db/supabase-shim.sql scripts/db/supabase-shim-auth.sql scripts/db/supabase-shim-storage.sql scripts/db/supabase-shim-storage-grants.sql; do p "$db" -f "$f" > /dev/null; done
done
for f in supabase/migrations/*.sql; do
  v=$(basename "$f" | cut -d_ -f1)
  if [[ "$v" < 20261113000400 ]]; then p "$A" -1 -f "$f" > /dev/null; fi
  if [[ ! "$v" > 20261113000400 ]]; then p "$C" -1 -f "$f" > /dev/null; fi
  p "$B" -1 -f "$f" > /dev/null
done
[ "$(psql -X -At -d "$A" -c 'select public.app_schema_version()')" = 20261113000300 ] || fail "A no quedó en 0300"
[ "$(psql -X -At -d "$C" -c 'select public.app_schema_version()')" = 20261113000400 ] || fail "C no quedó en 0400"

dump() { pg_dump -s --no-owner -d "$1" | grep -vE '^--|^$|^\\(un)?restrict ' | sort; }

# --- 0. Orden de reversa: primero las posteriores a 0400 ------------------------
if [ "${#NEWER[@]}" -gt 0 ]; then
  top=${NEWER[0]%%|*}
  [ "$(q 'select public.app_schema_version()')" = "$top" ] || fail "B no quedó en $top (¿falta una reversa en NEWER?)"
  dump "$B" > "$WORK/b0.sql"
  out=$(psql -X -q -1 -v ON_ERROR_STOP=1 -d "$B" -f "$REV" 2>&1) && fail "La reversa de 0400 corrió sobre $top"
  grep -q "La base está en $top" <<<"$out" || { echo "$out" >&2; fail "0400 sobre $top: motivo inesperado"; }
  dump "$B" > "$WORK/b1.sql"; diff -q "$WORK/b0.sql" "$WORK/b1.sql" > /dev/null || fail "La reversa de 0400 rechazada cambió el esquema"
  echo "✓ Candado: la reversa de 0400 sobre $top → rechazada sin cambios (primero van las posteriores)"
  for entry in "${NEWER[@]}"; do
    IFS='|' read -r from file to <<<"$entry"
    [ "$(q 'select public.app_schema_version()')" = "$from" ] || fail "$file: la base no está en $from"
    psql -X -q -1 -v ON_ERROR_STOP=1 -d "$B" -f "$file" > /dev/null
    [ "$(q 'select public.app_schema_version()')" = "$to" ] || fail "$file no dejó la versión en $to"
    out=$(psql -X -q -1 -v ON_ERROR_STOP=1 -d "$B" -f "$file" 2>&1) && fail "$file corrió dos veces"
    grep -q "La base está en $to" <<<"$out" || { echo "$out" >&2; fail "$file otra vez: motivo inesperado"; }
    echo "✓ Reversa $from → $to; su segunda corrida se rechaza"
  done
  dump "$C" > "$WORK/c.sql"; dump "$B" > "$WORK/b2.sql"
  if diff -q "$WORK/c.sql" "$WORK/b2.sql" > /dev/null; then
    echo "✓ Tras las reversas posteriores: esquema idéntico al de 20261113000400 ($(wc -l < "$WORK/c.sql") líneas, con permisos)"
  else
    diff "$WORK/c.sql" "$WORK/b2.sql" | head -30; fail "Tras las reversas posteriores el esquema difiere del de 0400"
  fi
fi

# Datos sintéticos: una tienda, un lote de 1 parte aplicándose (con su trabajo),
# un lote detenido con una parte validada sin aplicar y una publicación en cola.
p "$B" > /dev/null <<'SQL'
insert into public.plans (key, name) values ('rev_plan', 'rev_plan') on conflict (key) do nothing;
insert into public.plan_entitlements (plan_id, key, value_int)
  select id, k, 10 from public.plans, unnest(array['max_stores', 'max_staff', 'max_products']) k where key = 'rev_plan'
  on conflict (plan_id, key) do nothing;
insert into public.organizations (id, name, slug, country)
  values ('00000000-0000-7000-8000-00000000a001', 'Reversa', 'org-reversa', 'MX');
insert into public.subscriptions (organization_id, plan_id, status)
  select '00000000-0000-7000-8000-00000000a001', id, 'active' from public.plans where key = 'rev_plan';
insert into public.stores (id, organization_id, name, handle, currency, country, timezone)
  values ('00000000-0000-7000-8000-00000000a002', '00000000-0000-7000-8000-00000000a001', 'Reversa', 'reversa',
          'MXN', 'MX', 'America/Mexico_City');
insert into auth.users (id, email) values ('00000000-0000-7000-8000-00000000a003', 'owner@reversa.test');
insert into public.organization_members (organization_id, user_id, role)
  values ('00000000-0000-7000-8000-00000000a001', '00000000-0000-7000-8000-00000000a003', 'org_owner');
insert into public.import_batches (id, store_id, file_name, mode, total_rows, parts_count, part_rows,
                                   part_fingerprints, file_fingerprint, status, requested_by, commit_requested_by)
values ('00000000-0000-7000-8000-00000000b001', '00000000-0000-7000-8000-00000000a002', 'uno.csv', 'create_only',
        1, 1, '{1}', array[repeat('a', 64)], repeat('a', 64), 'running',
        '00000000-0000-7000-8000-00000000a003', '00000000-0000-7000-8000-00000000a003'),
       ('00000000-0000-7000-8000-00000000b002', '00000000-0000-7000-8000-00000000a002', 'dos.csv', 'create_only',
        1, 1, '{1}', array[repeat('b', 64)], repeat('b', 64), 'stopped',
        '00000000-0000-7000-8000-00000000a003', '00000000-0000-7000-8000-00000000a003');
insert into public.import_jobs (id, store_id, type, mode, status, file_name, requested_by, commit_requested_by,
                                commit_requested_at, columns, needs, totals, batch_id, part_number, part_fingerprint)
values ('00000000-0000-7000-8000-00000000c001', '00000000-0000-7000-8000-00000000a002', 'products', 'create_only',
        'committing', 'uno.csv', '00000000-0000-7000-8000-00000000a003', '00000000-0000-7000-8000-00000000a003', now(),
        array['handle', 'title'], array['imports.run'], '{"rows": 1, "errors": 0}',
        '00000000-0000-7000-8000-00000000b001', 1, repeat('a', 64)),
       ('00000000-0000-7000-8000-00000000c002', '00000000-0000-7000-8000-00000000a002', 'products', 'create_only',
        'validated', 'dos.csv', '00000000-0000-7000-8000-00000000a003', null, null,
        array['handle', 'title'], array['imports.run'], '{"rows": 1, "errors": 0}',
        '00000000-0000-7000-8000-00000000b002', 1, repeat('b', 64));
select app.enqueue_job('import.commit', '{"import_job_id": "00000000-0000-7000-8000-00000000c001"}',
                       '00000000-0000-7000-8000-00000000a002', 'import.commit:00000000-0000-7000-8000-00000000c001',
                       now(), 3);
insert into public.publish_runs (id, store_id, import_job_id, requested_by, status)
  values ('00000000-0000-7000-8000-00000000d001', '00000000-0000-7000-8000-00000000a002',
          '00000000-0000-7000-8000-00000000c002', '00000000-0000-7000-8000-00000000a003', 'queued');
select app.enqueue_job('catalog.publish_run', '{"run_id": "00000000-0000-7000-8000-00000000d001"}',
                       '00000000-0000-7000-8000-00000000a002', 'catalog.publish_run:00000000-0000-7000-8000-00000000d001',
                       now(), 5);
SQL

# Corre la reversa como lo indica el runbook; debe rechazarse con cada motivo y
# dejar la base intacta (versión 0400, tabla de lotes, datos sin tocar).
fingerprint() { q "select md5(string_agg(t, '|' order by t)) from (
  select format('%s:%s:%s', id, status, batch_id) t from public.import_jobs
  union all select format('%s:%s', id, status) from public.import_batches
  union all select format('%s:%s', id, status) from public.publish_runs
  union all select format('%s:%s', id, status) from system.jobs) s"; }
expect_blocked() {
  local label=$1; shift
  local before; before=$(fingerprint)
  local out
  if out=$(psql -X -q -1 -v ON_ERROR_STOP=1 -d "$B" -f "$REV" 2>&1); then fail "$label: la reversa corrió"; fi
  grep -q 'reversa_bloqueada' <<<"$out" || { echo "$out" >&2; fail "$label: falló por otra causa"; }
  for want in "$@"; do grep -q -- "$want" <<<"$out" || { echo "$out" >&2; fail "$label: falta el motivo «$want»"; }; done
  [ "$(q 'select public.app_schema_version()')" = 20261113000400 ] || fail "$label: cambió la versión"
  [ -n "$(q "select to_regclass('public.import_batches')")" ] || fail "$label: borró import_batches"
  [ "$(fingerprint)" = "$before" ] || fail "$label: cambió datos"
  echo "✓ Candado: $label → rechazada sin cambios"
}

# --- 2. El candado -------------------------------------------------------------
expect_blocked "parte aplicándose con su trabajo en cola" \
  "1 lote(s) aplicándose" "1 parte(s) de lote validándose o aplicándose" \
  "1 trabajo(s) import.commit de partes" "1 publicación(es) en curso" "1 trabajo(s) catalog.publish_run"

# La publicación termina (drenada con la app 0400).
q "update public.publish_runs set status = 'completed' where id = '00000000-0000-7000-8000-00000000d001';
   update system.jobs set status = 'succeeded', finished_at = now() where type = 'catalog.publish_run'" > /dev/null
# La app vieja (a730989) aplica la parte, pero no avanza el lote: queda «running».
q "update public.import_jobs set status = 'completed' where id = '00000000-0000-7000-8000-00000000c001';
   update system.jobs set status = 'succeeded', finished_at = now() where type = 'import.commit'" > /dev/null
expect_blocked "lote a medias tras aplicar una parte con la app vieja" "1 lote(s) aplicándose"

# --- 3. Conciliación documentada (runbook §9.4) -------------------------------
[ "$(q "select app.import_batch_advance('00000000-0000-7000-8000-00000000b001')")" = completed ] \
  || fail "La conciliación no completó el lote"
echo "✓ Conciliación: app.import_batch_advance completa el lote cuya única parte ya estaba aplicada"

# --- 4. Reversa con la base drenada -------------------------------------------
psql -X -q -1 -v ON_ERROR_STOP=1 -d "$B" -f "$REV" > /dev/null
[ "$(q 'select public.app_schema_version()')" = 20261113000300 ] || fail "La versión no quedó en 0300"
[ "$(q "select status from public.import_jobs where id = '00000000-0000-7000-8000-00000000c002'")" = cancelled ] \
  || fail "La parte validada sin aplicar no quedó cancelada"
[ "$(q "select status from public.import_jobs where id = '00000000-0000-7000-8000-00000000c001'")" = completed ] \
  || fail "La parte aplicada cambió de estado"
echo "✓ Reversa drenada: versión 20261113000300; parte sin aplicar cancelada; la aplicada sigue aplicada"

dump "$A" > "$WORK/a.sql"; dump "$B" > "$WORK/b.sql"
if diff -q "$WORK/a.sql" "$WORK/b.sql" > /dev/null; then
  echo "✓ Tras la reversa, el esquema es idéntico al de 20261113000300 ($(wc -l < "$WORK/a.sql") líneas, con permisos)"
else
  diff "$WORK/a.sql" "$WORK/b.sql" | head -30; fail "El esquema difiere"
fi

# --- 5. Repetirla se rechaza ---------------------------------------------------
out=$(psql -X -q -1 -v ON_ERROR_STOP=1 -d "$B" -f "$REV" 2>&1) && fail "La reversa corrió dos veces"
grep -q 'La base está en 20261113000300' <<<"$out" || { echo "$out" >&2; fail "Segunda corrida: motivo inesperado"; }
echo "✓ Candado: segunda corrida sobre 0300 → rechazada"

# --- 6. La app actual no sirve sobre 0300 --------------------------------------
out=$(psql -X -q -v ON_ERROR_STOP=1 -d "$B" -c "select system.import_batch_after_part(gen_random_uuid())" 2>&1) \
  && fail "import_batch_after_part sigue existiendo"
grep -q 'does not exist' <<<"$out" || { echo "$out" >&2; fail "Error inesperado"; }
echo "✓ Sobre 0300 falla system.import_batch_after_part, que la app actual ejecuta en cada importación"
