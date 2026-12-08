import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// MM-003: `ignoreCommand` es una lista de permitidos. Vercel omite el build cuando
// el comando sale en 0 y lo construye cuando sale en 1. Solo la rama de producción
// y `main` construyen; cualquier otra rama (vistas previas) no, porque hoy las
// vistas previas comparten base y secretos con producción.
const config = JSON.parse(readFileSync(join(process.cwd(), "vercel.json"), "utf8")) as {
  ignoreCommand: string;
  crons: unknown[];
};

function run(ref: string | undefined): number | null {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "" };
  if (ref !== undefined) env.VERCEL_GIT_COMMIT_REF = ref;
  return spawnSync("sh", ["-c", config.ignoreCommand], { env: env as unknown as NodeJS.ProcessEnv })
    .status;
}

describe("vercel.json ignoreCommand", () => {
  it.each(["claude/ecommerce-regulated-platform-41vu1e", "main"])(
    "construye %s (exit 1)",
    (ref) => {
      expect(run(ref)).toBe(1);
    },
  );

  it.each([
    "dependabot/x",
    "mm-003/entornos",
    "audit/x",
    "producto/x",
    "feat/x",
    "fix/x",
    "main-2",
    "claude/ecommerce-regulated-platform-41vu1e-x",
    "",
  ])("omite %j (exit 0)", (ref) => {
    expect(run(ref)).toBe(0);
  });

  it("omite cuando la variable no existe (exit 0)", () => {
    expect(run(undefined)).toBe(0);
  });

  it("conserva el cron diario", () => {
    expect(config.crons).toEqual([{ path: "/api/jobs/run", schedule: "0 12 * * *" }]);
  });
});
