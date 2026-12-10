# Deuda técnica conocida

Registro de atajos aceptados a sabiendas. Cada entrada dice qué es, por qué se aceptó, qué la protege mientras tanto y cómo saldarla.

## Tres copias del cálculo de utilidad por pedido — saldada en MM-013

El cálculo de la utilidad de un pedido estaba escrito tres veces en SQL (`profit_report`, su base de la utilidad neta y `profit_by_channel`). MM-013 (`20261217000200_profit_order_rows.sql`) lo dejó en una sola copia:

- `app.profit_line_rows(store, start, end)`: una fila por renglón de pedido (venta conservada, valor cancelado, costo del día de la venta).
- `app.profit_order_rows(store, start, end, real_fees)`: una fila por pedido pagado y no cancelado, con ingresos, costo, reembolsos, envío, comisión (real o estimada) y canal.
- `profit_report`, `profit_by_channel` y la descarga CSV (`profit_export_rows`) son agregaciones sobre esas funciones, sin cambios de firma ni de resultado.

**Candado:** `171_profit_order_rows.test.sql` guarda los resultados exactos que daban las definiciones anteriores (con la comisión real apagada y encendida) y los compara con las nuevas. Si una regla nueva cambia un número, esa prueba lo detecta; la 166 sigue comparando canales contra el reporte.

## Salto del buscador del encabezado en la primera carga (640 px)

**Qué es.** En la primera carga en frío a 640 px (el punto de corte `sm`), el buscador del encabezado aparece un instante en un segundo renglón y sube al primero (CLS medido: 0.053 en `nocturno`, tema con hora de corte). En cargas posteriores, y a 660, 680 y 700 px, el CLS es 0.004.

**Por qué se aceptó (MM-012).** La misión pedía arreglarlo solo si cabía en una o dos clases del encabezado y se podía cubrir con una prueba estable de CLS < 0.05 a 660 px. A 660 px ya pasa (0.004), y el salto a 640 px solo aparece con caché fría, así que una prueba que lo reproduzca sería inestable. El origen es el ancho del contenido del encabezado antes de que carguen las fuentes, no una clase suelta.

**Qué la protege.** Las pruebas de CLS de `storefront-look.spec.ts` (390 px, con y sin franja de hora de corte) siguen con su umbral de 0.05.

**Cómo saldarla.** Reservar el ancho de las acciones del encabezado (cuenta y carrito) o usar `size-adjust` en la fuente de respaldo para que el ancho no cambie al cargar; probarlo a 640 px con caché limpia (contexto nuevo de Playwright por medición).

## Franja de hora de corte: reserva de alto (MM-012, sin cambio)

Medido a 390 px: estado de un renglón 37–41 px; estado de dos renglones 61 px. La reserva actual `min-h-16` (64 px) difiere 3 px del estado más alto, por debajo del margen de 4 px que pedía la misión, así que se dejó como está.

## Pruebas inestables por tiempo (MM-013 A.6)

**`tests/integration/import-5k.test.ts` (vista previa de 5,000 filas, límite de 5 s).** Falló en una de las dos corridas de CI de #51 (7,481 ms) y pasó en la otra y al relanzarla. **Arreglado en MM-013:** el tiempo se mide dentro de la base con `clock_timestamp()` antes y después de `import_preview_changes`, sin contar la conexión, el cambio de rol ni el viaje de red. El límite de 5 s no cambió. Si vuelve a fallar con esta medición, el problema es de la función y no del runner.

**Seguimiento en MM-015 A.5.** En #53 (`195140b`) volvió a fallar en una de las dos corridas (8,771 ms) aun con `clock_timestamp()`: el `select clock_timestamp()` previo era otra sentencia, así que la medida seguía incluyendo un viaje de red y la espera del runner entre las dos sentencias. Ahora se toma el «Execution Time» de `explain (analyze, timing off)` de la misma llamada a `import_preview_changes`: solo cuenta lo que la función tarda dentro de la base. El límite de 5 s no cambió. En local la función tarda unos 200 ms con o sin `ANALYZE`; no se pudo reproducir la lentitud del runner.

**Sigue abierto (MM-015).** El único relanzamiento de #53 (`195140b`) volvió a fallar: 10,072 ms medidos ya **dentro** de la base con `clock_timestamp()`. Así que la lentitud es de la función en el runner, no de la red. Lo que se sabe:

- Es bimodal: cuando falla tarda 7.5–10 s; cuando pasa, unos 200 ms. Apunta a un cambio de plan, no a una lentitud pareja del runner.
- JIT no lo explica solo. Las consultas internas (`app.import_find_variant`, 5,000 llamadas) cuestan menos de 100 y nunca se compilan. Si la consulta principal cruza el umbral (100,000), en local le suma unos 460 ms (211 → 670 ms), no 10 s.
- Forzar JIT en todas las consultas (`jit_above_cost = 0`) la lleva a más de 120 s, pero eso no pasa con la configuración por defecto.
- Las 5,000 llamadas a `app.import_find_variant` (una consulta por variante, sin `store_id` en el filtro) son el punto débil: cualquier mal plan se multiplica por 5,000.

**Propuesta (misión propia, con migración):** reemplazar la búsqueda fila por fila en `import_preview_changes` por un `join` único contra `product_variants` por `(store_id, product_id, sku)`, y dejar `app.import_find_variant` solo para las filas sin SKU. Mientras tanto la prueba sigue con su límite de 5 s, sin cambios.

**Seguimiento en MM-016 A.6.** En #55 (`9586024`) falló otra vez en la corrida `pull_request` (8,099 ms, ya con el «Execution Time» de `explain analyze`) y pasó en la corrida `push` del mismo commit. Van tres valores en CI: 8,771, 10,071 y 8,099 ms; en local, unos 200 ms. Sin evidencia de la causa no se agregó ningún `analyze` a la preparación. **Lo que cambió:** si la vista previa pasa de 5 s, el mensaje del fallo trae `explain (analyze, buffers)` de la misma llamada y, de las tablas que lee (`import_jobs`, `import_job_rows`, `products`, `product_variants`, opciones, `inventory_levels`, `inventory_locations`), `n_live_tup`, `n_dead_tup`, `last_analyze` y `last_autoanalyze` de `pg_stat_user_tables`. En local, al terminar la carga, `import_job_rows` nunca se ha analizado (14,000 vivas, 13,987 muertas) y `products` tiene 36,798 tuplas muertas; ahí sigue tardando ~200 ms, así que eso solo no prueba la causa. La próxima falla en CI dirá si las estadísticas estaban viejas; solo entonces se justifica un `analyze` en la preparación de la prueba. El límite de 5 s no cambió.

**Resuelto en MM-017 A.1: la causa era JIT.** Medido en la base local (PostgreSQL 16) con la misma carga que la prueba:

| Vista previa (5,000 filas)                                    | Sin estadísticas | Con `analyze`                            | Con `jit = off`                          |
| ------------------------------------------------------------- | ---------------- | ---------------------------------------- | ---------------------------------------- |
| Función anterior (5,000 llamadas a `app.import_find_variant`) | 187–227 ms       | 211–214 ms (274–306 ms en otra medición) | 187–206 ms (238–240 ms con estadísticas) |
| Función nueva (`join` en línea por SKU)                       | 43–50 ms         | 33–40 ms                                 | 42–43 ms                                 |

- Con estadísticas al día el planificador estima 100 filas por `jsonb_array_elements` y el costo de la consulta principal (~1.24 millones) pasa los umbrales de JIT (`jit_above_cost`, y también los de _inline_ y optimización, 500,000). Compilar le suma ~200 ms en local (31 funciones, «Timing Total» 202 ms de 235 ms) y bastante más en un runner compartido. Sin estadísticas estima 1 fila y no compila: de ahí lo bimodal en CI, según si el autovacuum ya analizó `import_job_rows` antes de la vista previa (lo confirma el diagnóstico de MM-016: `last_autoanalyze` con valor en la corrida que falló).
- Las estadísticas viejas **no** eran la causa: sin `analyze` la función nueva tarda 43–50 ms. Por eso no se agregó `analyze` a la preparación de la prueba.
- La búsqueda por SKU dentro de la función usa el índice `product_variants_signature_uq` (`product_id = $1`, filtro `sku = $2`) con plan genérico: 0.017–0.019 ms por llamada. Las 5,000 llamadas costaban por la sobrecarga de una función `security definer` que no se puede «inlinear», no por un mal plan.
- **Arreglo** (`20261221000100_import_preview_set_based.sql`): misma firma, permisos, claves y orden de ejemplos; las variantes con SKU se buscan con un `join lateral` en línea y solo las filas sin SKU siguen por `app.import_find_variant`; la función lleva `set jit = off` (una consulta de catálogo de una tienda nunca gana con JIT). El candado `177_import_preview_set_based.test.sql` compara el JSON completo con el capturado antes de la migración, con y sin permiso de existencias. El límite de 5 s no cambió.
- Si falla otra vez, el mensaje trae ahora el plan genérico de la búsqueda por SKU (`plan_cache_mode = force_generic_plan`), que es lo que `explain` no muestra de dentro de la función.

**¿JIT también en `import_commit`? (MM-018 A.3, medido, sin cambio).** `system.import_commit` (la confirmación del job `import.commit`) concentra la mayor parte de los ~62 s de `import-5k`. En local, con la prueba «aplica todo en una transacción» (5,000 filas, 2 llamadas) y medido dentro de la base con `pg_stat_user_functions`: `jit = on` 17,990 / 16,115 / 16,031 ms; `jit = off` 17,640 / 19,718 / 18,089 ms.
Apagar JIT no lo baja (si acaso lo sube), así que no se agregó `set jit = off`: el costo es el trabajo de escritura (productos, variantes, opciones, inventario), no la compilación.
Si se quiere acelerar, el siguiente paso es perfilar las sentencias de escritura de `import_commit`, no el planificador.

**`tests/e2e/theme-personality.spec.ts:46` («apagado sin pestaña; encendido, la dueña elige, publica y la tienda cambia»).** Se reportó como inestable en la verificación de MM-011, pero no hay un rastro de la falla en las corridas a las que esta misión tiene acceso, y en las corridas locales completas de MM-012 y MM-013 pasó siempre. **No se cambió:** sin el rastro no se puede saber qué paso tarda (la navegación, la revalidación tras publicar o la lectura de los atributos `data-*`), y envolver todo en `expect.poll` sin saberlo podría ocultar un error real. Cuando vuelva a fallar en CI, guarda el rastro (`--trace on` solo para esa prueba) y anota aquí el paso. El umbral y la prueba siguen intactos.

**`tests/e2e/import-publish.spec.ts:32` («Publicado: sí» publica los que cumplen).** Falló en la corrida `pull_request` de #52 (`affe1bc`): el aviso «Publicación» no apareció en los 90 s de `toPass`. La otra corrida del mismo commit pasó, igual que el único reintento, y en corridas de MM-005 ya había fallado igual. **Causa:** la prueba llamaba a `runJobs()` en cada intento y después recargaba con solo 3 s para ver el texto. El ejecutor atiende la cola **compartida** con el resto de la suite (un job por reclamo, hasta 45 s por pasada), así que con atraso en la cola los 90 s alcanzaban para dos intentos, y cada uno terminaba con una recarga de 3 s. **Arreglado en MM-014 A.7:** la prueba espera el estado en la base (los trabajos de **esta** tienda terminados y la taza publicada), corre el ejecutor solo mientras a esta tienda le quedan trabajos y revisa la pantalla una vez al final. El plazo total sigue siendo de 90 s y las aserciones no cambiaron.

## Prueba 19 de `29_payments_expiry` (MM-013, diagnosticada en MM-015 A.1)

**Síntoma.** En las dos corridas de CI de `17855d4` (#53), «con un intento abierto se devuelve el mismo» dio `have: false, want: true`. El archivo era idéntico en `mm-011`, `mm-012` y `mm-013`, y pasó en las tres corridas de `mm-012`.

**Causa.** La prueba crea el pago fallido y el reintento abierto **en la misma transacción**, así que los dos tienen el mismo `created_at` (`now()` es fijo dentro de una transacción). `storefront.retry_payment` toma «el último intento» con `order by created_at desc limit 1`: con el empate, PostgreSQL puede devolver cualquiera de los dos, y si devuelve el fallido responde `replayed: false`. Cambios de plan (estadísticas, otras filas en la tabla) bastan para voltear el orden, por eso dependía de la rama.

**No es una regresión.** El código de pagos no cambió, y en producción cada intento es su propia transacción con su propio `created_at`: no hay empates.

**Arreglo (#53, `195140b`, incluido en MM-014 y MM-015).** La prueba fecha el pago fallido un segundo antes. `retry_payment` y la regla que comprueba la prueba no cambiaron.

**MM-016 A.7 (a).** Sigue documentado y sin cambio de código: `storefront.retry_payment` ordena por `created_at desc limit 1`, y dos intentos creados en la misma transacción empatan. En producción cada intento es su propia transacción, así que no empatan. No se cambió `retry_payment`.

## Periodo de gracia de los latidos (MM-014 A.1, documentado en MM-016 A.7)

El periodo de gracia de `system.ops_health()` para tareas sin latido (36 h → `degraded`, 72 h → `fail`) se cuenta desde `system.ops_meta.installed_at`: el momento en que se aplicó la migración de MM-014, **no** desde cada despliegue. Un despliegue posterior no reinicia la gracia: si una tarea diaria deja de correr semanas después de instalada, `ops_health` la marca sin esperar 36 h. Si algún día se necesita gracia por despliegue, haría falta registrar la hora del despliegue (por ejemplo, en el arranque del runner), y eso es una misión aparte.
