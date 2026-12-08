const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Literal de arreglo de Postgres (`{a,b}`) para un parámetro `::uuid[]`.
 *
 * Por qué no un arreglo JS: postgres.js solo sabe convertirlo en `uuid[]`
 * después de leer los tipos de arreglo de la base (`fetch_types`) al conectar.
 * Si esa consulta inicial falla (p. ej. `statement_timeout` con la base lenta),
 * el arreglo viaja como texto `a,b,c` y la base responde `22P02 malformed array
 * literal` (producción, 2026-12-06 y 12-08; MM-001 BL-02). Un literal no depende
 * de ese estado. Solo acepta uuids en minúsculas: nada que escapar.
 */
export function uuidArrayLiteral(ids: readonly string[]): string {
  for (const id of ids) {
    if (!UUID_RE.test(id)) throw new TypeError("uuidArrayLiteral: valor que no es uuid");
  }
  return `{${ids.join(",")}}`;
}
