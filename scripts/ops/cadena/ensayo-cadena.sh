#!/usr/bin/env bash
# =============================================================================
# Ensayo de la cadena de PRs apilados (MM-011, Parte B2). Ver
# docs/operacion/orden-de-fusion.md.
#
# Para cada paso de scripts/ops/cadena/manifiesto.json, en orden:
#   1. Comprobaciones estáticas (sin base): ancestro, orden de migraciones,
#      versión del esquema en sus cuatro lugares, reversas y NEWER, sha256 del
#      ensayo de migraciones y que ninguna migración previa cambie.
#   2. Ensayo en base LOCAL: una base desechable recibe las migraciones de la
#      rama base y luego las nuevas de cada paso; tras cada paso,
#      public.app_schema_version() debe ser la versión que deja.
#   3. Simulacro de fusión: en un clon temporal, `git merge --no-commit --no-ff`
#      de cada rama sobre lo ya fusionado, en orden (como al fusionar los PRs).
#      Los conflictos deben ser de las clases con regla; se resuelven con esa
#      regla y el resultado debe quedar en la versión del paso. Los commits del
#      simulacro solo existen en el clon temporal, que se borra al terminar:
#      el repositorio no recibe ningún commit.
#
# Solo lectura sobre el repositorio: exporta archivos con `git archive` y hace
# el simulacro en un clon dentro de un directorio temporal. No hace fetch,
# push, merge en el repositorio ni llamadas a GitHub.
#
# Uso:
#   bash scripts/ops/cadena/ensayo-cadena.sh [--con-actual] [--sin-base]
#     --con-actual  agrega la rama actual (HEAD) como último paso.
#     --sin-base    solo comprobaciones estáticas y simulacro (no toca ninguna base).
# Base: CADENA_DATABASE_URL (por defecto postgres://postgres:postgres@localhost:5432/postgres).
#   Solo se acepta 127.0.0.1, localhost o ::1, sin parámetros de consulta (?host=,
#   ?hostaddr=, ?service=…) ni fragmento. Nunca se imprime. El script borra de su
#   entorno PGHOST, PGHOSTADDR, PGSERVICE, PGSERVICEFILE y PGPORT antes de llamar a
#   psql, para que ninguna variable de libpq lo desvíe de la URL ya comprobada.
# Antes: `git fetch origin` para tener las ramas al día (este script no lo hace).
# Salida: el informe Markdown en la salida estándar. El directorio temporal se
# borra al terminar. Código ≠ 0 si algo falla.
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/../../.."
REPO=$(pwd)
LOGIC="$REPO/scripts/ops/cadena/verificar-cadena.mjs"
MANIFEST="$REPO/scripts/ops/cadena/manifiesto.json"

CON_ACTUAL=0
USE_DB=1
for arg in "$@"; do
  case "$arg" in
    --con-actual) CON_ACTUAL=1 ;;
    --sin-base) USE_DB=0 ;;
    *) echo "✗ opción desconocida: $arg" >&2; exit 2 ;;
  esac
done

# libpq lee estas variables además de la URL; se borran para que solo cuente la
# URL comprobada (MM-013 A.2). Se eligió borrarlas, y no rechazarlas, porque es lo
# más simple y no depende de interpretar sus valores.
unset PGHOST PGHOSTADDR PGSERVICE PGSERVICEFILE PGPORT
export CADENA_DATABASE_URL="${CADENA_DATABASE_URL:-postgres://postgres:postgres@localhost:5432/postgres}"
if [ "$USE_DB" = 1 ]; then
  node "$LOGIC" url-local >/dev/null || { echo "✗ CADENA_DATABASE_URL no es una base local; no se ensaya nada" >&2; exit 3; }
fi

TMP=$(mktemp -d "${TMPDIR:-/tmp}/ensayo-cadena.XXXXXX")
DB="cadena_ensayo_$$"
DB_CREATED=0
ADMIN_URL="$CADENA_DATABASE_URL"
cleanup() {
  if [ "$DB_CREATED" = 1 ]; then psql -X -q -d "$ADMIN_URL" -c "drop database if exists $DB" >/dev/null 2>&1 || true; fi
  # Solo el directorio que creó mktemp; nada fuera de él.
  case "$TMP" in */ensayo-cadena.*) rm -rf -- "$TMP" ;; esac
}
trap cleanup EXIT

if [ "$USE_DB" = 1 ]; then
  psql -X -q -At -d "$ADMIN_URL" -c "select 1" >/dev/null 2>&1 \
    || { echo "✗ la base local no está disponible (¿PostgreSQL apagado?); no se ensaya nada" >&2; exit 4; }
fi

# Pasos: «pr|rama|base|ref», empezando por la rama base del manifiesto.
node -e '
  const m = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
  const rows = [["", m.base, "", "origin/" + m.base], ...m.pasos.map(p => [p.pr, p.rama, p.base, "origin/" + p.rama])];
  if (process.argv[2] === "1") rows.push(["", "(rama actual)", m.pasos.at(-1).rama, "HEAD"]);
  for (const r of rows) console.log(r.join("|"));
' "$MANIFEST" "$CON_ACTUAL" > "$TMP/pasos.tsv"

for ref in $(cut -d"|" -f4 "$TMP/pasos.tsv"); do
  git rev-parse --verify -q "$ref^{commit}" >/dev/null || { echo "✗ no existe la referencia $ref (¿falta git fetch origin?)" >&2; exit 5; }
done

export_step() { # ref dir
  mkdir -p "$2"
  local paths=()
  for p in supabase/migrations scripts/ops scripts/db src/server/db/schema-version.ts; do
    git cat-file -e "$1:$p" 2>/dev/null && paths+=("$p")
  done
  git archive "$1" -- "${paths[@]}" | tar -x -C "$2"
}

if [ "$USE_DB" = 1 ]; then
  psql -X -q -d "$ADMIN_URL" -c "create database $DB" >/dev/null
  DB_CREATED=1
  DB_URL=$(node -e 'const u = new URL(process.env.CADENA_DATABASE_URL); u.pathname = "/" + process.argv[1]; console.log(u.href)' "$DB")
fi
apply() { psql -X -q -v ON_ERROR_STOP=1 -d "$DB_URL" "$@" >>"$TMP/psql.log" 2>&1; }

# Clon temporal para el simulacro de fusión (sin red: lee el repositorio local).
git clone -q --shared --no-checkout "$REPO" "$TMP/sim"
git -C "$TMP/sim" fetch -q "$REPO" "+refs/remotes/origin/*:refs/remotes/src/*"
[ "$CON_ACTUAL" = 1 ] && git -C "$TMP/sim" fetch -q "$REPO" "+HEAD:refs/remotes/src/__actual"
sim_git() { git -C "$TMP/sim" -c user.name=ensayo -c user.email=ensayo@localhost -c commit.gpgsign=false "$@"; }
sim_ref() { [ "$1" = HEAD ] && echo "src/__actual" || echo "src/${1#origin/}"; }

echo "[" > "$TMP/pasos.json"
i=0
prev_dir="-"
prev_ref=""
first=1
while IFS="|" read -r pr rama base ref; do
  dir="$TMP/paso-$i"
  export_step "$ref" "$dir"
  echo "▸ paso $i: $rama" >&2

  anc=na
  if [ -n "$prev_ref" ]; then
    git merge-base --is-ancestor "$prev_ref" "$ref" && anc=si || anc=no
  fi
  node "$LOGIC" estatico "$prev_dir" "$dir" "$anc" > "$TMP/estatico-$i.json"

  # Ensayo en la base local.
  db_json=null
  if [ "$USE_DB" = 1 ]; then
    version=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).version ?? "")' "$TMP/estatico-$i.json")
    if [ "$i" = 0 ]; then
      todo=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).migrations.join("\n"))' "$TMP/estatico-$i.json")
      ok=true
      for f in supabase-shim.sql supabase-shim-auth.sql supabase-shim-storage.sql supabase-shim-storage-grants.sql; do
        apply -f "$dir/scripts/db/$f" || ok=false
      done
    else
      todo=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).added.map(a => a.name).join("\n"))' "$TMP/estatico-$i.json")
      ok=true
    fi
    failed=""
    if [ "$ok" = true ]; then
      for m in $todo; do
        apply -1 -f "$dir/supabase/migrations/$m" || { ok=false; failed="$m"; break; }
      done
    fi
    got=$(psql -X -q -At -d "$DB_URL" -c "select public.app_schema_version()" 2>/dev/null || echo "")
    db_json=$(node -e '
      const [ok, failed, got, want] = process.argv.slice(1);
      const pass = ok === "true" && got === want;
      const detail = ok !== "true" ? `falló al aplicar ${failed || "el shim"} (ver psql.log)` : `app_schema_version() = ${got || "(sin valor)"}` + (pass ? "" : `, esperada ${want}`);
      console.log(JSON.stringify({ id: "base-local", ok: pass, detail }));
    ' "$ok" "$failed" "$got" "$version")
  fi

  # Simulacro de fusión: la rama entra sobre lo ya fusionado (como al fusionar
  # los PRs en orden). Solo en el clon temporal; sus commits se borran con él.
  fusion_json=null
  fusionado_json=null
  lineas_json=null
  if [ -z "$prev_ref" ]; then
    git -C "$TMP/sim" checkout -q -f --detach "$(sim_ref "$ref")"
  else
    sim_git merge -q --no-commit --no-ff "$(sim_ref "$ref")" >/dev/null 2>&1 || true
    git -C "$TMP/sim" diff --name-only --diff-filter=U > "$TMP/conf-$i.txt" || true
    node -e '
      const fs = require("fs"), path = require("path");
      const [list, root] = process.argv.slice(1);
      const files = fs.readFileSync(list, "utf8").split("\n").filter(Boolean);
      const out = files.map(p => {
        let text = ""; try { text = fs.readFileSync(path.join(root, p), "utf8"); } catch {}
        const hunks = (text.match(/^<{7}[\s\S]*?^>{7}.*$/gm) || []).join("\n");
        return { path: p, hunks };
      });
      fs.writeFileSync(list + ".json", JSON.stringify(out));
    ' "$TMP/conf-$i.txt" "$TMP/sim"
    fusion_json=$(node "$LOGIC" conflictos "$TMP/conf-$i.txt.json" "$pr")
    # Resolver según la regla de cada clase para seguir con el siguiente paso.
    node -e 'for (const c of JSON.parse(process.argv[1]).classified) console.log(c.resolucion + "|" + c.path)' "$fusion_json" \
      | while IFS="|" read -r how p; do
          case "$how" in
            union)
              git -C "$TMP/sim" show ":1:$p" > "$TMP/u-base" 2>/dev/null || : > "$TMP/u-base"
              git -C "$TMP/sim" show ":2:$p" > "$TMP/u-ours"
              git -C "$TMP/sim" show ":3:$p" > "$TMP/u-theirs"
              git merge-file -q --union -p "$TMP/u-ours" "$TMP/u-base" "$TMP/u-theirs" > "$TMP/sim/$p" || true ;;
            lineas)
              # Unión de las líneas de migración de los dos lados (MM-013 A.4); el
              # resto (versión final, tipos de job) del PR que entra.
              git -C "$TMP/sim" show ":1:$p" > "$TMP/u-base" 2>/dev/null || : > "$TMP/u-base"
              git -C "$TMP/sim" show ":2:$p" > "$TMP/u-ours"
              git -C "$TMP/sim" show ":3:$p" > "$TMP/u-theirs"
              git merge-file -q -p "$TMP/u-ours" "$TMP/u-base" "$TMP/u-theirs" > "$TMP/u-marcas" || true
              node "$LOGIC" lineas "$TMP/u-marcas" "$TMP/u-ours" "$TMP/u-theirs" "$TMP/sim/$p" \
                | node -e 'const r = JSON.parse(require("fs").readFileSync(0, "utf8")); console.log(JSON.stringify({ path: process.argv[1], ...r }))' "$p" \
                >> "$TMP/lineas-$i.jsonl" ;;
            ours) git -C "$TMP/sim" checkout -q --ours -- "$p" ;;
            *) git -C "$TMP/sim" checkout -q --theirs -- "$p" ;;
          esac
          git -C "$TMP/sim" add -- "$p"
        done
    if git -C "$TMP/sim" rev-parse -q --verify MERGE_HEAD >/dev/null; then
      sim_git commit -q --no-verify -m "simulacro: fusiona $rama" >/dev/null
    fi
    # Ninguna línea de migración ni tipo de job de los dos lados se pierde.
    lineas_json=$(node -e '
      const fs = require("fs");
      const rows = fs.existsSync(process.argv[1])
        ? fs.readFileSync(process.argv[1], "utf8").split("\n").filter(Boolean).map(JSON.parse) : [];
      const bad = rows.filter(r => !r.ok);
      console.log(JSON.stringify(rows.length === 0 ? null : { id: "lineas-de-migracion", ok: bad.length === 0,
        detail: bad.length ? bad.map(r => `${r.path}: faltan ${r.faltan.join(", ") || "(marcas sin cerrar)"}`).join("; ")
                           : `${rows.length} archivo(s) con todas las líneas de los dos lados` }));
    ' "$TMP/lineas-$i.jsonl")
    # El resultado fusionado debe quedar coherente en su versión del esquema.
    node "$LOGIC" estatico - "$TMP/sim" na > "$TMP/fusionado-$i.json"
    fusionado_json=$(node -e '
      const r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
      const v = r.checks.find(c => c.id === "version");
      const want = process.argv[2];
      const ok = v.ok && r.version === want;
      console.log(JSON.stringify({ id: "estado-fusionado", ok,
        detail: ok ? `queda en ${r.version}` : `${v.detail || ""} (versión ${r.version}, esperada ${want})`.trim() }));
    ' "$TMP/fusionado-$i.json" "$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).version ?? "")' "$TMP/estatico-$i.json")")
  fi

  [ "$first" = 1 ] || echo "," >> "$TMP/pasos.json"
  first=0
  node -e '
    const [pr, rama, base, est, db, fu, fz, li] = process.argv.slice(1);
    console.log(JSON.stringify({ pr: pr ? Number(pr) : null, rama, base: base || null,
      estatico: JSON.parse(require("fs").readFileSync(est, "utf8")), db: JSON.parse(db),
      fusion: JSON.parse(fu), fusionado: JSON.parse(fz), lineas: JSON.parse(li) }));
  ' "$pr" "$rama" "$base" "$TMP/estatico-$i.json" "$db_json" "$fusion_json" "$fusionado_json" "$lineas_json" >> "$TMP/pasos.json"

  prev_dir="$dir"
  prev_ref="$ref"
  i=$((i + 1))
done < "$TMP/pasos.tsv"
echo "]" >> "$TMP/pasos.json"

# Los directorios de cada paso se borran al salir; el anterior debe vivir hasta aquí.
# El informe sale por la salida estándar; el directorio temporal se borra al salir.
set +e
node "$LOGIC" informe "$TMP/pasos.json"
status=$?
set -e
exit $status
