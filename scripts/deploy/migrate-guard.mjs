// =============================================================================
// ¿Debe este build aplicar migraciones? (T-10 / S-05, auditoría Orden 01)
//
// `pnpm build` corre migrate.mjs antes de `next build`. Sin esta guarda, si algún
// día se define MIGRATION_DATABASE_URL en el entorno Preview de Vercel (o en
// «todos los entornos»), CUALQUIER rama que se despliegue —un PR sin revisar o
// uno de Dependabot— aplicaría sus migraciones a la base de staging.
//
// Regla:
//   - Sin MIGRATION_DATABASE_URL: nunca (como siempre: local y CI).
//   - En Vercel: solo el despliegue de PRODUCCIÓN del proyecto (VERCEL_ENV =
//     production), que es la rama de despliegue. Las vistas previas nunca.
//   - Fuera de Vercel (`pnpm deploy:migrate` desde una máquina de confianza):
//     solo con la confirmación explícita PRUVA_MIGRATIONS_CONFIRM=production
//     (MM-003). Sin ella sale en 0 sin conectarse: una MIGRATION_DATABASE_URL
//     olvidada en una terminal o en un .env local ya no migra producción.
//
// Función pura para poder probarla sin base de datos.
// =============================================================================

/** Variables que Vercel define en sus builds; con cualquiera se asume Vercel. */
const VERCEL_MARKERS = ["VERCEL", "VERCEL_ENV", "VERCEL_URL", "VERCEL_GIT_COMMIT_REF"];

/** Confirmación explícita para migrar fuera de Vercel (valor exacto). */
const CONFIRM_VALUE = "production";

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ run: boolean, reason: string }}
 */
export function migrationDecision(env) {
  if (!env.MIGRATION_DATABASE_URL) {
    return { run: false, reason: "Sin MIGRATION_DATABASE_URL: no se aplican migraciones." };
  }
  const onVercel = VERCEL_MARKERS.some((name) => Boolean(env[name]));
  if (!onVercel) {
    if (env.PRUVA_MIGRATIONS_CONFIRM === CONFIRM_VALUE) {
      return {
        run: true,
        reason:
          "Fuera de Vercel con PRUVA_MIGRATIONS_CONFIRM=production: se aplican las migraciones pendientes.",
      };
    }
    return {
      run: false,
      reason:
        "Fuera de Vercel sin confirmación: no se aplican migraciones. " +
        "Para migrar a propósito, define PRUVA_MIGRATIONS_CONFIRM=production (MM-003).",
    };
  }
  if (env.VERCEL_ENV === "production") {
    return { run: true, reason: "Despliegue de producción en Vercel: se aplican las migraciones." };
  }
  const branch = env.VERCEL_GIT_COMMIT_REF || "desconocida";
  const where = env.VERCEL_ENV || "sin VERCEL_ENV";
  return {
    run: false,
    reason:
      `Vista previa en Vercel (${where}, rama ${branch}): no se aplican migraciones. ` +
      "Solo el despliegue de producción del proyecto migra (T-10).",
  };
}
