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

/** Tope de elementos de `textArrayLiteral` (los filtros del listado usan hasta 20). */
export const TEXT_ARRAY_MAX = 20;

/**
 * Literal de arreglo de Postgres para un parámetro `::text[]` (`{"a","b"}`), por
 * la misma razón que `uuidArrayLiteral` (MM-004). Cada elemento va entre comillas
 * dobles, con `\` y `"` escapados: así comas, llaves, espacios o la palabra `NULL`
 * llegan como texto y nunca cambian la forma del arreglo. Rechaza elementos vacíos
 * o que no sean texto y más de `TEXT_ARRAY_MAX` elementos.
 */
export function textArrayLiteral(values: readonly unknown[]): string {
  if (values.length > TEXT_ARRAY_MAX) {
    throw new TypeError(`textArrayLiteral: más de ${TEXT_ARRAY_MAX} elementos`);
  }
  const quoted = values.map((value) => {
    if (typeof value !== "string" || value.length === 0) {
      throw new TypeError("textArrayLiteral: elemento vacío o que no es texto");
    }
    return `"${value.replace(/[\\"]/g, (c) => `\\${c}`)}"`;
  });
  return `{${quoted.join(",")}}`;
}
