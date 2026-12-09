/** Tipos de verificar-cadena.mjs (MM-011 B2) para las pruebas en TypeScript. */
export interface StepFiles {
  migrations?: Record<string, string>;
  reversas?: Record<string, string>;
  schemaVersion?: string | null;
  rehearsal?: string | null;
  despues?: string | null;
  comprobar?: string | null;
}
export interface StepFacts {
  migrations: { name: string; ts: string; sha: string; version: string | null }[];
  expected: string | null;
  rehearsalFinal: string | null;
  despues: string | null;
  manifest: Record<string, string>;
  newer: { ts: string; path: string; prev: string }[];
  reversaLocks: Record<string, string | null>;
}
export interface Check {
  id: string;
  ok: boolean;
  detail: string;
}
export function sha256(text: string): string;
export function isLocalDatabaseUrl(raw: unknown): boolean;
export function parseStep(files: StepFiles): StepFacts;
export function checkStep(
  prev: StepFacts | null,
  cur: StepFacts,
  opts?: { ancestor?: boolean | null },
): { added: { name: string; sha12: string }[]; version: string | null; checks: Check[] };
export function classifyConflict(path: string, hunks?: string): string | null;
export function resolveConflict(
  clase: string | null,
  pr: number | null,
): "theirs" | "ours" | "union" | "lineas";
export const MIGRATION_LINE: RegExp;
export function resolveMigrationLines(merged: string): {
  text: string;
  hunks: number;
  unterminated: boolean;
};
export function missingMigrationEntries(
  oursText: string,
  theirsText: string,
  resultText: string,
): string[];
export function checkConflicts(
  conflicts: { path: string; hunks?: string }[],
  pr?: number | null,
): { classified: { path: string; clase: string | null; resolucion: string }[]; check: Check };
export function renderReport(steps: unknown[]): { markdown: string; ok: boolean };
