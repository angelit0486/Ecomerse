#!/usr/bin/env node
// =============================================================================
// Lógica del ensayo de la cadena de PRs (MM-011, Parte B2).
//
// Funciones puras (se prueban en tests/unit/cadena.test.ts) y un CLI mínimo que
// usa ensayo-cadena.sh:
//   node verificar-cadena.mjs url-local            → 0 si CADENA_DATABASE_URL es local
//   node verificar-cadena.mjs estatico <dir-ant|-> <dir> <ancestro:si|no|na>
//                                                  → JSON con las comprobaciones
//   node verificar-cadena.mjs conflictos <json> [pr] → JSON con clase y resolución
//   node verificar-cadena.mjs lineas <marcas> <ours> <theirs> <salida>
//                                                  → resuelve un archivo de líneas de
//                                                    migración y lista lo que falte
//   node verificar-cadena.mjs informe <json>       → Markdown del informe
//
// Solo lee archivos de los directorios temporales que le pasa el script. Nunca
// imprime variables de entorno ni la cadena de conexión.
// =============================================================================
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const TS = /^(\d{14})_[A-Za-z0-9_]+\.sql$/;

export const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/**
 * Hosts aceptados: solo la máquina local. `localhost.evil.com` y `user@host` no.
 * Se rechaza cualquier parámetro de consulta o fragmento: libpq acepta `?host=`,
 * `?hostaddr=` y `?service=`, que mandarían la conexión a otro servidor aunque
 * el host de la URL sea `localhost` (MM-013 A.2).
 */
export function isLocalDatabaseUrl(raw) {
  const text = String(raw ?? "");
  let url;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return false;
  if (url.search !== "" || url.hash !== "" || /[?#]/.test(text)) return false;
  const host = url.hostname.toLowerCase();
  if (host === "") return false;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
}

/**
 * Extrae los hechos de un paso a partir del contenido de sus archivos.
 * `files.migrations` y `files.reversas`: { nombre: contenido }. Los demás, texto o null.
 */
export function parseStep(files) {
  const migrations = Object.entries(files.migrations ?? {})
    .filter(([name]) => TS.test(name))
    .map(([name, content]) => ({
      name,
      ts: name.slice(0, 14),
      sha: sha256(content),
      version:
        /function\s+public\.app_schema_version\(\)[\s\S]*?select\s+'(\d{14})'/i.exec(
          content,
        )?.[1] ?? null,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const rehearsal = files.rehearsal ?? "";
  const manifest = {};
  for (const m of rehearsal.matchAll(/"(\d{14}_[A-Za-z0-9_]+\.sql) ([0-9a-f]{64})"/g))
    manifest[m[1]] = m[2];
  const newer = [
    ...(files.comprobar ?? "").matchAll(/"(\d{14})\|(scripts\/ops\/reversa\/[^|"]+)\|(\d{14})"/g),
  ].map((m) => ({ ts: m[1], path: m[2], prev: m[3] }));
  const reversaLocks = {};
  for (const [name, content] of Object.entries(files.reversas ?? {}))
    reversaLocks[`scripts/ops/reversa/${name}`] =
      /app_schema_version\(\),\s*''\)\s*<>\s*'(\d{14})'/.exec(content)?.[1] ?? null;
  return {
    migrations,
    expected:
      /EXPECTED_SCHEMA_VERSION\s*=\s*"(\d{14})"/.exec(files.schemaVersion ?? "")?.[1] ?? null,
    rehearsalFinal:
      /check "versión final" "select public\.app_schema_version\(\)" "(\d{14})"/.exec(
        rehearsal,
      )?.[1] ?? null,
    despues:
      /public\.app_schema_version\(\)\s*=\s*'(\d{14})'/.exec(files.despues ?? "")?.[1] ?? null,
    manifest,
    newer,
    reversaLocks,
  };
}

const check = (id, ok, detail = "") => ({ id, ok, detail });

/**
 * Comprobaciones estáticas de un paso frente al anterior (`prev` null para la base).
 * `ancestor`: true/false si la rama anterior es ancestro de esta; null si no aplica.
 */
export function checkStep(prev, cur, { ancestor = null } = {}) {
  const out = [];
  if (ancestor !== null)
    out.push(
      check("ancestro", ancestor, ancestor ? "" : "la rama anterior no es ancestro de esta"),
    );

  const prevNames = new Set((prev?.migrations ?? []).map((m) => m.name));
  const added = prev ? cur.migrations.filter((m) => !prevNames.has(m.name)) : [];
  const prevMax = (prev?.migrations ?? []).reduce((a, m) => (m.ts > a ? m.ts : a), "");

  // Orden: marcas únicas y las nuevas estrictamente posteriores a todas las anteriores.
  const seen = new Map();
  const dups = [];
  for (const m of cur.migrations) {
    if (seen.has(m.ts)) dups.push(`${seen.get(m.ts)} y ${m.name}`);
    else seen.set(m.ts, m.name);
  }
  const early = added.filter((m) => m.ts <= prevMax).map((m) => m.name);
  out.push(
    check(
      "orden",
      dups.length === 0 && early.length === 0,
      [
        dups.length ? `marcas duplicadas: ${dups.join("; ")}` : "",
        early.length ? `no posteriores a ${prevMax}: ${early.join(", ")}` : "",
      ]
        .filter(Boolean)
        .join(". "),
    ),
  );

  // Versión: la última migración manda en los cuatro lugares.
  const last = cur.migrations.at(-1);
  const where = {
    EXPECTED_SCHEMA_VERSION: cur.expected,
    "app_schema_version() de la migración": last?.version ?? null,
    "versión final de migration-rehearsal.sh": cur.rehearsalFinal,
    "ventana/02-despues.sql": cur.despues,
  };
  const bad = Object.entries(where)
    .filter(([, v]) => v !== last?.ts)
    .map(([k, v]) => `${k} = ${v ?? "(no encontrada)"}`);
  out.push(
    check(
      "version",
      Boolean(last) && bad.length === 0,
      bad.length ? `esperada ${last?.ts}: ${bad.join(", ")}` : (last?.ts ?? ""),
    ),
  );

  // Reversas y NEWER de las migraciones nuevas del paso.
  const order = cur.migrations.map((m) => m.ts);
  const rev = [];
  for (const m of added) {
    const path = `scripts/ops/reversa/${m.name.replace(/\.sql$/, "")}.reversa.sql`;
    if (!(path in cur.reversaLocks)) rev.push(`${m.name}: falta ${path}`);
    else if (cur.reversaLocks[path] !== m.ts)
      rev.push(
        `${m.name}: el candado de la reversa es ${cur.reversaLocks[path] ?? "(sin candado)"}`,
      );
    const prevTs = order[order.indexOf(m.ts) - 1] ?? null;
    const line = cur.newer.find((n) => n.ts === m.ts);
    if (!line) rev.push(`${m.name}: falta su línea en NEWER`);
    else if (line.path !== path) rev.push(`${m.name}: NEWER apunta a ${line.path}`);
    else if (line.prev !== prevTs)
      rev.push(`${m.name}: NEWER dice versión anterior ${line.prev}, debe ser ${prevTs}`);
  }
  if (prev) out.push(check("reversas", rev.length === 0, rev.join(". ")));

  // sha256: el manifiesto del ensayo coincide y cubre las nuevas.
  const shaErr = [];
  const byName = new Map(cur.migrations.map((m) => [m.name, m]));
  for (const [name, sha] of Object.entries(cur.manifest)) {
    const m = byName.get(name);
    if (!m) shaErr.push(`${name}: está en el manifiesto y no existe`);
    else if (m.sha !== sha)
      shaErr.push(`${name}: sha256 ${m.sha.slice(0, 12)} ≠ manifiesto ${sha.slice(0, 12)}`);
  }
  for (const m of added)
    if (!(m.name in cur.manifest)) shaErr.push(`${m.name}: falta en el manifiesto`);
  out.push(check("sha256", shaErr.length === 0, shaErr.join(". ")));

  // Solo agrega: ninguna migración existente cambió ni desapareció.
  if (prev) {
    const changed = [];
    for (const m of prev.migrations) {
      const now = byName.get(m.name);
      if (!now) changed.push(`${m.name}: desapareció`);
      else if (now.sha !== m.sha) changed.push(`${m.name}: cambió`);
    }
    out.push(check("inmutables", changed.length === 0, changed.join(". ")));
  }
  return {
    added: added.map((m) => ({ name: m.name, sha12: m.sha.slice(0, 12) })),
    version: last?.ts ?? null,
    checks: out,
  };
}

const PIN_FILES = /^supabase\/tests\/database\/[^/]+\.test\.sql$/;
const MIGRATION_LINE_FILES = new Set([
  "scripts/ops/migration-rehearsal.sh",
  "scripts/ops/reversa/comprobar-0400.sh",
  "scripts/ops/ventana/02-despues.sql",
  // Lista de tipos de job de la ventana: también se conservan todas las líneas.
  "scripts/ops/ventana/01-antes.sql",
]);
const KEEP_46 = new Set([
  "src/server/billing/stripe-billing.test.ts",
  "src/server/payments/readiness.test.ts",
  "src/app/platform/salud/page.test.tsx",
]);

/**
 * Clase de un conflicto con regla en docs/operacion/orden-de-fusion.md, o null.
 * `hunks`: el texto entre marcas de conflicto (para las pgTAP, solo cuenta si
 * el choque es por la versión fijada).
 */
export function classifyConflict(path, hunks = "") {
  if (path === "src/server/db/schema-version.ts") return "version-mas-nueva";
  if (PIN_FILES.test(path)) {
    const lines = hunks.split("\n").filter((l) => l && !/^(<{7}|={7}|>{7})/.test(l));
    return lines.length > 0 && lines.every((l) => /app_schema_version|\d{14}/.test(l))
      ? "version-mas-nueva"
      : null;
  }
  if (MIGRATION_LINE_FILES.has(path)) return "lineas-de-migracion";
  if (path === ".gitleaksignore") return "union";
  if (KEEP_46.has(path)) return "version-de-46";
  return null;
}

/**
 * Cómo resolver un conflicto en el simulacro, según su clase (las reglas de
 * docs/operacion/orden-de-fusion.md): la versión de la rama que entra
 * («theirs»), la acumulada («ours») o la unión de líneas. Sin regla, la que
 * entra (el paso ya queda en rojo).
 */
export function resolveConflict(clase, pr) {
  if (clase === "union") return "union";
  if (clase === "lineas-de-migracion") return "lineas";
  if (clase === "version-de-46")
    return pr !== null && pr !== undefined && pr < 46 ? "ours" : "theirs";
  return "theirs";
}

/** Una línea de migración: su archivo (ensayo, ventana) o su entrada en NEWER. */
export const MIGRATION_LINE = /\d{14}_[A-Za-z0-9_]+\.sql|"\d{14}\|scripts\/ops\/reversa\//;
const JOB_TYPE = /'[a-z_]+\.[a-z_.]+'/g;
const lineTs = (l) => /(\d{14})/.exec(l)?.[1] ?? "";

/**
 * Resuelve las marcas de conflicto de un archivo de «líneas de migración»
 * (salida de `git merge-file -p`): unión de las líneas de migración de los dos
 * lados, sin duplicados y en el orden del archivo (ascendente en el ensayo,
 * descendente en NEWER), y el resto de líneas (versión final, listas de tipos
 * de job) del lado que entra, que es el PR más nuevo. Una unión ciega
 * (`--union`) dejaría dos «versión final» y dos versiones en la ventana.
 */
export function resolveMigrationLines(merged) {
  // Orden del archivo (ascendente o descendente) según la versión que entra
  // completa: contexto más el lado «theirs» de cada conflicto.
  const theirsView = [];
  {
    let st = null;
    for (const line of merged.split("\n")) {
      if (st === null && /^<{7}/.test(line)) st = "ours";
      else if (st === "ours" && /^\|{7}/.test(line)) st = "base";
      else if ((st === "ours" || st === "base") && /^={7}$/.test(line)) st = "theirs";
      else if (st === "theirs" && /^>{7}/.test(line)) st = null;
      else if (st === null || st === "theirs") {
        if (MIGRATION_LINE.test(line)) theirsView.push(line);
      }
    }
  }
  const desc = theirsView.length > 1 && lineTs(theirsView[0]) > lineTs(theirsView.at(-1));
  const out = [];
  let state = null;
  let ours = [];
  let theirs = [];
  let hunks = 0;
  for (const line of merged.split("\n")) {
    if (state === null && /^<{7}/.test(line)) {
      state = "ours";
      ours = [];
      theirs = [];
    } else if (state === "ours" && /^\|{7}/.test(line)) state = "base";
    else if ((state === "ours" || state === "base") && /^={7}$/.test(line)) state = "theirs";
    else if (state === "theirs" && /^>{7}/.test(line)) {
      out.push(...mergeHunk(ours, theirs, desc));
      hunks += 1;
      state = null;
    } else if (state === "ours") ours.push(line);
    else if (state === "theirs") theirs.push(line);
    else if (state === null) out.push(line);
  }
  return { text: out.join("\n"), hunks, unterminated: state !== null };
}

function mergeHunk(ours, theirs, desc) {
  const isMig = (l) => MIGRATION_LINE.test(l);
  const tMig = theirs.filter(isMig);
  const seen = new Set(tMig.map((l) => l.trim()));
  const extra = ours.filter((l) => isMig(l) && !seen.has(l.trim()));
  if (extra.length === 0) return theirs;
  const migs = [...tMig, ...extra].sort((a, b) =>
    desc ? lineTs(b).localeCompare(lineTs(a)) : lineTs(a).localeCompare(lineTs(b)),
  );
  const first = theirs.findIndex(isMig);
  if (first === -1) return [...theirs, ...migs];
  return [...theirs.slice(0, first), ...migs, ...theirs.slice(first).filter((l) => !isMig(l))];
}

/**
 * Lo que debe sobrevivir a la fusión de un archivo de líneas de migración:
 * cada línea de migración y cada tipo de job de cualquiera de los dos lados.
 * Devuelve las entradas que faltan en el resultado.
 */
export function missingMigrationEntries(oursText, theirsText, resultText) {
  const entries = new Set();
  for (const text of [oursText, theirsText]) {
    for (const line of text.split("\n")) if (MIGRATION_LINE.test(line)) entries.add(line.trim());
    for (const m of text.matchAll(JOB_TYPE)) entries.add(m[0]);
  }
  const resultLines = new Set(resultText.split("\n").map((l) => l.trim()));
  return [...entries].filter((e) =>
    e.startsWith("'") ? !resultText.includes(e) : !resultLines.has(e),
  );
}

export function checkConflicts(conflicts, pr = null) {
  const classified = conflicts.map((c) => {
    const clase = classifyConflict(c.path, c.hunks);
    return { path: c.path, clase, resolucion: resolveConflict(clase, pr) };
  });
  const unknown = classified.filter((c) => !c.clase).map((c) => c.path);
  return {
    classified,
    check: check(
      "fusion",
      unknown.length === 0,
      unknown.length
        ? `conflictos sin regla: ${unknown.join(", ")}`
        : classified.length
          ? `${classified.length} con regla`
          : "sin conflictos",
    ),
  };
}

const mark = (ok) => (ok ? "✔" : "✘");

/** Informe Markdown. `steps`: [{ pr, rama, base, estatico, db, fusion }]. */
export function renderReport(steps) {
  const lines = [
    "# Ensayo de la cadena de PRs",
    "",
    "Base de datos: base local. Ramas leídas de las referencias locales `origin/*`.",
    "",
  ];
  let allOk = true;
  for (const s of steps) {
    const checks = [
      ...(s.estatico?.checks ?? []),
      ...(s.db ? [s.db] : []),
      ...(s.fusion ? [s.fusion.check] : []),
      ...(s.fusionado ? [s.fusionado] : []),
      ...(s.lineas ? [s.lineas] : []),
    ];
    const ok = checks.every((c) => c.ok);
    allOk &&= ok;
    lines.push(
      `## ${mark(ok)} ${s.pr ? `#${s.pr}` : s.base ? "rama actual" : "base"} · \`${s.rama}\`${s.base ? ` → \`${s.base}\`` : ""}`,
      "",
    );
    const added = s.estatico?.added ?? [];
    lines.push(
      `Versión que deja: \`${s.estatico?.version ?? "?"}\`. Migraciones nuevas: ${added.length ? added.map((a) => `\`${a.name}\` (${a.sha12})`).join(", ") : "ninguna"}.`,
      "",
    );
    for (const c of checks) lines.push(`- ${mark(c.ok)} ${c.id}${c.detail ? `: ${c.detail}` : ""}`);
    for (const c of s.fusion?.classified ?? [])
      lines.push(`  - \`${c.path}\` → ${c.clase ?? "SIN REGLA"} (se toma: ${c.resolucion})`);
    lines.push("");
  }
  lines.push(`**Resultado: ${allOk ? "✔ todo en verde" : "✘ hay comprobaciones en rojo"}**`, "");
  return { markdown: lines.join("\n"), ok: allOk };
}

// ---------------------------------------------------------------------------
// CLI (lectura de los directorios temporales que exporta ensayo-cadena.sh).

function readDir(dir, filter) {
  if (!existsSync(dir)) return {};
  const out = {};
  for (const name of readdirSync(dir))
    if (filter(name)) out[name] = readFileSync(join(dir, name), "utf8");
  return out;
}
const readOpt = (p) => (existsSync(p) ? readFileSync(p, "utf8") : null);

export function collectStep(dir) {
  return parseStep({
    migrations: readDir(join(dir, "supabase/migrations"), (n) => n.endsWith(".sql")),
    reversas: readDir(join(dir, "scripts/ops/reversa"), (n) => n.endsWith(".reversa.sql")),
    schemaVersion: readOpt(join(dir, "src/server/db/schema-version.ts")),
    rehearsal: readOpt(join(dir, "scripts/ops/migration-rehearsal.sh")),
    despues: readOpt(join(dir, "scripts/ops/ventana/02-despues.sql")),
    comprobar: readOpt(join(dir, "scripts/ops/reversa/comprobar-0400.sh")),
  });
}

function main(argv) {
  const [cmd, ...args] = argv;
  if (cmd === "url-local") {
    const ok = isLocalDatabaseUrl(process.env.CADENA_DATABASE_URL);
    console.log(ok ? "base local" : "la base no es local (solo 127.0.0.1, localhost o ::1)");
    return ok ? 0 : 1;
  }
  if (cmd === "estatico") {
    const [prevDir, dir, anc] = args;
    const prev = prevDir && prevDir !== "-" ? collectStep(prevDir) : null;
    const ancestor = anc === "si" ? true : anc === "no" ? false : null;
    const res = checkStep(prev, collectStep(dir), { ancestor });
    res.migrations = collectStep(dir).migrations.map((m) => m.name);
    console.log(JSON.stringify(res));
    return 0;
  }
  if (cmd === "conflictos") {
    const pr = args[1] ? Number(args[1]) : null;
    console.log(JSON.stringify(checkConflicts(JSON.parse(readFileSync(args[0], "utf8")), pr)));
    return 0;
  }
  if (cmd === "lineas") {
    // lineas <fusion-con-marcas> <ours> <theirs> <salida>
    const [mergedPath, oursPath, theirsPath, outPath] = args;
    const res = resolveMigrationLines(readFileSync(mergedPath, "utf8"));
    writeFileSync(outPath, res.text);
    const faltan = missingMigrationEntries(
      readFileSync(oursPath, "utf8"),
      readFileSync(theirsPath, "utf8"),
      res.text,
    );
    console.log(JSON.stringify({ ok: !res.unterminated && faltan.length === 0, faltan }));
    return 0;
  }
  if (cmd === "informe") {
    const { markdown, ok } = renderReport(JSON.parse(readFileSync(args[0], "utf8")));
    console.log(markdown);
    return ok ? 0 : 1;
  }
  console.error("uso: verificar-cadena.mjs url-local|estatico|conflictos|lineas|informe …");
  return 2;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href)
  process.exitCode = main(process.argv.slice(2));
