import { describe, expect, it } from "vitest";

import {
  checkConflicts,
  checkStep,
  classifyConflict,
  isLocalDatabaseUrl,
  missingMigrationEntries,
  parseStep,
  renderReport,
  resolveConflict,
  resolveMigrationLines,
  sha256,
  type StepFiles,
} from "../../scripts/ops/cadena/verificar-cadena.mjs";

/**
 * MM-011 B3: la lógica del ensayo de la cadena de PRs, con entradas simuladas
 * (sin red, sin gh, sin git ni base reales).
 */
const mig = (ts: string) =>
  `create or replace function public.app_schema_version() returns text language sql immutable\n` +
  `set search_path = ''\nas $$\n  select '${ts}'::text\n$$;\n`;
const reversa = (ts: string) =>
  `do $$ begin if coalesce(public.app_schema_version(), '') <> '${ts}' then raise exception 'x'; end if; end $$;`;

type Mig = { name: string; ts: string; prev: string };
type Files = {
  [K in keyof StepFiles]-?: K extends "migrations" | "reversas" ? Record<string, string> : string;
};
/** Un paso coherente con las migraciones dadas; `tweak` lo descompone a propósito. */
function step(migs: Mig[], tweak: (f: Files) => void = () => {}) {
  const files: Files = {
    migrations: Object.fromEntries(migs.map((m) => [m.name, mig(m.ts)])),
    reversas: Object.fromEntries(
      migs.map((m) => [m.name.replace(/\.sql$/, ".reversa.sql"), reversa(m.ts)]),
    ),
    schemaVersion: "",
    rehearsal: "",
    despues: "",
    comprobar: "",
  };
  const last = migs.at(-1)!.ts;
  files.schemaVersion = `export const EXPECTED_SCHEMA_VERSION = "${last}";`;
  files.rehearsal =
    `MANIFEST=(\n${migs.map((m) => `  "${m.name} ${sha256(files.migrations[m.name]!)}"`).join("\n")}\n)\n` +
    `check "versión final" "select public.app_schema_version()" "${last}"\n`;
  files.despues = `select public.app_schema_version() = '${last}' as ok;`;
  files.comprobar = `NEWER=(\n${[...migs]
    .reverse()
    .map(
      (m) =>
        `  "${m.ts}|scripts/ops/reversa/${m.name.replace(/\.sql$/, "")}.reversa.sql|${m.prev}"`,
    )
    .join("\n")}\n)`;
  tweak(files);
  return parseStep(files);
}

const A: Mig = {
  name: "20261209000100_profit_net.sql",
  ts: "20261209000100",
  prev: "20261127000100",
};
const B: Mig = { name: "20261210000100_reconcile.sql", ts: "20261210000100", prev: A.ts };
const C: Mig = { name: "20261210000200_safety.sql", ts: "20261210000200", prev: B.ts };
const failed = (r: ReturnType<typeof checkStep>) => r.checks.filter((c) => !c.ok).map((c) => c.id);

describe("comprobaciones estáticas de un paso", () => {
  it("una cadena coherente queda en verde", () => {
    const r = checkStep(step([A]), step([A, B, C]), { ancestor: true });
    expect(failed(r)).toEqual([]);
    expect(r.version).toBe(C.ts);
    expect(r.added.map((a) => a.name)).toEqual([B.name, C.name]);
  });

  it("rama anterior que no es ancestro", () => {
    expect(failed(checkStep(step([A]), step([A, B]), { ancestor: false }))).toEqual(["ancestro"]);
  });

  it("marca de tiempo no posterior a las del paso anterior", () => {
    const old: Mig = { name: "20261201000100_tarde.sql", ts: "20261201000100", prev: A.ts };
    const r = checkStep(step([A, B]), step([A, old, B]));
    expect(failed(r)).toContain("orden");
    expect(r.checks.find((c) => c.id === "orden")!.detail).toContain(old.name);
  });

  it("marcas de tiempo duplicadas", () => {
    const dup: Mig = { name: "20261210000100_otra.sql", ts: B.ts, prev: A.ts };
    expect(failed(checkStep(step([A]), step([A, B, dup])))).toContain("orden");
  });

  it.each([
    [
      "EXPECTED_SCHEMA_VERSION",
      (f: Files) => (f.schemaVersion = 'EXPECTED_SCHEMA_VERSION = "20261210000100"'),
    ],
    [
      "versión final",
      (f: Files) => (f.rehearsal = f.rehearsal.replace(/"\d{14}"\n$/, '"20261209000100"\n')),
    ],
    ["02-despues", (f: Files) => (f.despues = "public.app_schema_version() = '20261209000100'")],
    ["app_schema_version de la migración", (f: Files) => (f.migrations[C.name] = mig(B.ts))],
  ])("versión final que no coincide: %s", (_name, tweak) => {
    expect(failed(checkStep(step([A, B]), step([A, B, C], tweak)))).toContain("version");
  });

  it("falta la reversa o su candado no es el de la migración", () => {
    const sin = step([A, B], (f) => delete f.reversas["20261210000100_reconcile.reversa.sql"]);
    expect(failed(checkStep(step([A]), sin))).toEqual(["reversas"]);
    const mal = step(
      [A, B],
      (f) => (f.reversas["20261210000100_reconcile.reversa.sql"] = reversa(A.ts)),
    );
    expect(failed(checkStep(step([A]), mal))).toEqual(["reversas"]);
  });

  it("falta la línea en NEWER o su versión anterior es otra", () => {
    const sin = step(
      [A, B],
      (f) => (f.comprobar = f.comprobar.replace(/ {2}"20261210000100\|[^\n]*\n/, "")),
    );
    expect(failed(checkStep(step([A]), sin))).toEqual(["reversas"]);
    const mal = step(
      [A, B],
      (f) => (f.comprobar = f.comprobar.replace(`|${A.ts}"`, `|20261127000100"`)),
    );
    const r = checkStep(step([A]), mal);
    expect(failed(r)).toEqual(["reversas"]);
    expect(r.checks.find((c) => c.id === "reversas")!.detail).toContain(`debe ser ${A.ts}`);
  });

  it("sha256 distinto del manifiesto del ensayo, o migración nueva fuera de él", () => {
    const otro = step(
      [A, B],
      (f) => (f.rehearsal = f.rehearsal.replace(sha256(f.migrations[B.name]!), "0".repeat(64))),
    );
    expect(failed(checkStep(step([A]), otro))).toEqual(["sha256"]);
    const fuera = step(
      [A, B],
      (f) => (f.rehearsal = f.rehearsal.replace(/ {2}"20261210000100_[^\n]*\n/, "")),
    );
    expect(failed(checkStep(step([A]), fuera))).toEqual(["sha256"]);
  });

  it("una migración ya existente cambió o desapareció", () => {
    const cambiada = step([A, B], (f) => {
      f.migrations[A.name] += "\n-- retoque\n";
      f.rehearsal = f.rehearsal.replace(sha256(mig(A.ts)), sha256(f.migrations[A.name]!));
    });
    const r = checkStep(step([A]), cambiada);
    expect(failed(r)).toEqual(["inmutables"]);
    expect(r.checks.find((c) => c.id === "inmutables")!.detail).toBe(`${A.name}: cambió`);
  });
});

describe("conflictos del simulacro de fusión", () => {
  it("clasifica los archivos con regla", () => {
    expect(classifyConflict("src/server/db/schema-version.ts")).toBe("version-mas-nueva");
    expect(classifyConflict("scripts/ops/migration-rehearsal.sh")).toBe("lineas-de-migracion");
    expect(classifyConflict("scripts/ops/reversa/comprobar-0400.sh")).toBe("lineas-de-migracion");
    expect(classifyConflict("scripts/ops/ventana/02-despues.sql")).toBe("lineas-de-migracion");
    expect(classifyConflict(".gitleaksignore")).toBe("union");
    expect(classifyConflict("src/server/payments/readiness.test.ts")).toBe("version-de-46");
  });

  it("una pgTAP solo tiene regla si el choque es por la versión fijada", () => {
    const pin =
      "<<<<<<< HEAD\nselect is(public.app_schema_version(), '20261213000200');\n=======\nselect is(public.app_schema_version(), '20261214000100');\n>>>>>>> x";
    expect(classifyConflict("supabase/tests/database/98_schema_version.test.sql", pin)).toBe(
      "version-mas-nueva",
    );
    const logica = "<<<<<<< HEAD\nselect plan(10);\n=======\nselect plan(12);\n>>>>>>> x";
    expect(
      classifyConflict("supabase/tests/database/98_schema_version.test.sql", logica),
    ).toBeNull();
  });

  it("un conflicto fuera de las clases con regla es un error del plan", () => {
    const r = checkConflicts(
      [{ path: "src/server/db/schema-version.ts" }, { path: "src/app/page.tsx" }],
      47,
    );
    expect(r.check.ok).toBe(false);
    expect(r.check.detail).toContain("src/app/page.tsx");
    expect(checkConflicts([], 47).check).toEqual({
      id: "fusion",
      ok: true,
      detail: "sin conflictos",
    });
  });

  it("resuelve con la regla de cada clase", () => {
    expect(resolveConflict("version-mas-nueva", 47)).toBe("theirs");
    expect(resolveConflict("union", 47)).toBe("union");
    expect(resolveConflict("version-de-46", 46)).toBe("theirs");
    expect(resolveConflict("version-de-46", 45)).toBe("ours");
    expect(resolveConflict("lineas-de-migracion", 47)).toBe("lineas");
  });
});

describe("líneas de migración en el simulacro (MM-013 A.4)", () => {
  const newer = (ts: string, prev: string) =>
    `  "${ts}|scripts/ops/reversa/${ts}_x${ts.slice(-3)}.reversa.sql|${prev}"`;
  const base = ["NEWER=(", newer("20261215000100", "20261214000100"), ")", "fin"].join("\n");
  const ours = [
    "NEWER=(",
    newer("20261216000100", "20261215000100"),
    newer("20261215000100", "20261214000100"),
    ")",
    "fin",
  ].join("\n");
  const theirs = [
    "NEWER=(",
    newer("20261216000200", "20261216000100"),
    newer("20261215000100", "20261214000100"),
    ")",
    "fin",
  ].join("\n");
  const marcas = [
    "NEWER=(",
    "<<<<<<< ours",
    newer("20261216000100", "20261215000100"),
    "||||||| base",
    "=======",
    newer("20261216000200", "20261216000100"),
    ">>>>>>> theirs",
    newer("20261215000100", "20261214000100"),
    ")",
    "fin",
  ].join("\n");

  it("un conflicto en comprobar-0400.sh conserva las líneas de los dos lados, en orden", () => {
    const r = resolveMigrationLines(marcas);
    expect(r.hunks).toBe(1);
    expect(r.unterminated).toBe(false);
    expect(r.text.split("\n")).toEqual([
      "NEWER=(",
      newer("20261216000200", "20261216000100"),
      newer("20261216000100", "20261215000100"),
      newer("20261215000100", "20261214000100"),
      ")",
      "fin",
    ]);
    expect(missingMigrationEntries(ours, theirs, r.text)).toEqual([]);
    expect(base).toContain("NEWER");
  });

  it("tomar el archivo entero de un lado («theirs») pierde una línea y queda en rojo", () => {
    expect(missingMigrationEntries(ours, theirs, theirs)).toEqual([
      newer("20261216000100", "20261215000100").trim(),
    ]);
  });

  it("la versión final y los tipos de job salen del PR que entra, sin duplicar", () => {
    const merged = [
      "MIGS=(",
      '  "20261215000100_a.sql 11"',
      "<<<<<<< ours",
      '  "20261216000100_b.sql 22"',
      "=======",
      '  "20261216000200_c.sql 33"',
      ">>>>>>> theirs",
      ")",
      "<<<<<<< ours",
      'check "versión final" "select 1" "20261216000100"',
      "  'a.uno', 'b.dos'",
      "=======",
      'check "versión final" "select 1" "20261216000200"',
      "  'a.uno', 'b.dos', 'c.tres'",
      ">>>>>>> theirs",
    ].join("\n");
    const r = resolveMigrationLines(merged);
    expect(r.hunks).toBe(2);
    expect(r.text).toContain('"20261216000100_b.sql 22"');
    expect(r.text).toContain('"20261216000200_c.sql 33"');
    expect(r.text.match(/versión final/g)).toHaveLength(1);
    expect(r.text).toContain('"20261216000200"\n');
    expect(r.text.indexOf("_a.sql")).toBeLessThan(r.text.indexOf("_b.sql"));
    expect(r.text.indexOf("_b.sql")).toBeLessThan(r.text.indexOf("_c.sql"));
    // Un tipo de job de un lado que falte en el resultado también queda en rojo.
    expect(missingMigrationEntries("'a.uno', 'z.solo'", "'a.uno'", "'a.uno'")).toEqual([
      "'z.solo'",
    ]);
  });

  it("marcas sin cerrar se informan", () => {
    expect(resolveMigrationLines("<<<<<<< ours\nx\n=======\ny").unterminated).toBe(true);
  });
});

describe("solo base local", () => {
  it.each([
    "postgres://postgres:postgres@127.0.0.1:5432/postgres",
    "postgres://postgres:postgres@localhost:5432/postgres",
    "postgresql://postgres@[::1]:5432/postgres",
  ])("acepta %s", (url) => expect(isLocalDatabaseUrl(url)).toBe(true));

  it.each([
    "postgres://postgres:postgres@localhost.evil.com:5432/postgres",
    "postgres://localhost@db.example.com/postgres",
    "postgres://user@host/postgres",
    "postgres://127.0.0.1.nip.io/postgres",
    "postgres://10.0.0.5/postgres",
    // MM-013 A.2: libpq toma host, hostaddr y service de la consulta.
    "postgresql://postgres:x@localhost:5432/postgres?host=example.invalid",
    "postgresql://postgres:x@localhost:5432/postgres?hostaddr=10.0.0.5",
    "postgresql://postgres:x@localhost:5432/postgres?service=x",
    "postgresql:///postgres?host=example.invalid",
    "postgresql://postgres@localhost/postgres?sslmode=disable",
    "postgresql://postgres@localhost/postgres#frag",
    "postgresql://postgres@localhost/postgres?",
    "postgresql:///postgres",
    "https://localhost/",
    "localhost",
    "",
    undefined,
  ])("rechaza %s", (url) => expect(isLocalDatabaseUrl(url)).toBe(false));
});

describe("informe", () => {
  it("✔/✘ por paso y resultado global, sin cadenas de conexión", () => {
    const ok = {
      pr: 45,
      rama: "mm-005/x",
      base: "mm-004/y",
      estatico: checkStep(step([A]), step([A, B]), { ancestor: true }),
    };
    const bad = {
      pr: 46,
      rama: "mm-006/x",
      base: "mm-005/x",
      estatico: checkStep(step([A, B]), step([A, B]), { ancestor: false }),
    };
    const r = renderReport([ok, bad]);
    expect(r.ok).toBe(false);
    expect(r.markdown).toContain("## ✔ #45");
    expect(r.markdown).toContain("## ✘ #46");
    expect(r.markdown).toContain("✘ hay comprobaciones en rojo");
    expect(r.markdown).not.toMatch(/postgres:\/\//);
    expect(renderReport([ok]).ok).toBe(true);
  });
});
