# Deuda técnica conocida

Registro de atajos aceptados a sabiendas. Cada entrada dice qué es, por qué se aceptó, qué la protege mientras tanto y cómo saldarla.

## Tres copias del cálculo de utilidad por pedido

**Qué es.** El cálculo de la utilidad de un pedido (costo de producto, comisión real o estimada, costo y cobro de envío, base de la utilidad neta) está escrito tres veces en SQL:

1. `public.profit_report` (definición vigente en la última migración que la reemplaza);
2. la base de la utilidad neta dentro del mismo reporte (`net_profit_basis`, MM-007);
3. `public.profit_by_channel` (MM-009, `20261213000200_profit_by_channel.sql`).

**Por qué se aceptó.** MM-009 pidió no cambiar la firma ni el resultado de `profit_report`. Copiar la lógica era el camino más seguro dentro de esa misión.

**Qué la protege.** La pgTAP `166` compara con números fijos el total de `profit_by_channel` contra `profit_report` (utilidad, comisiones y utilidad neta en su base). Si alguien cambia una copia y no la otra, esa prueba falla.

**Riesgo.** Una regla nueva (por ejemplo, otro tipo de comisión) hay que escribirla tres veces. Olvidar una la detecta la pgTAP 166 solo si sus datos ejercitan ese caso.

**Cómo saldarla (misión propia).**

1. Extraer una función interna `app.profit_order_rows(p_store_id, p_from, p_to)` que devuelva una fila por pedido con todas las columnas que hoy calculan las tres copias.
2. Reescribir `profit_report` y `profit_by_channel` como agregaciones sobre esa función, sin cambiar firmas ni resultados.
3. Mantener la pgTAP 166 y las de `profit_report` (138, 159 y siguientes) como candado de igualdad antes y después.
4. Medir el plan de consulta con un rango de 366 días para no empeorar el tiempo del reporte.

## Salto del buscador del encabezado en la primera carga (640 px)

**Qué es.** En la primera carga en frío a 640 px (el punto de corte `sm`), el buscador del encabezado aparece un instante en un segundo renglón y sube al primero (CLS medido: 0.053 en `nocturno`, tema con hora de corte). En cargas posteriores, y a 660, 680 y 700 px, el CLS es 0.004.

**Por qué se aceptó (MM-012).** La misión pedía arreglarlo solo si cabía en una o dos clases del encabezado y se podía cubrir con una prueba estable de CLS < 0.05 a 660 px. A 660 px ya pasa (0.004), y el salto a 640 px solo aparece con caché fría, así que una prueba que lo reproduzca sería inestable. El origen es el ancho del contenido del encabezado antes de que carguen las fuentes, no una clase suelta.

**Qué la protege.** Las pruebas de CLS de `storefront-look.spec.ts` (390 px, con y sin franja de hora de corte) siguen con su umbral de 0.05.

**Cómo saldarla.** Reservar el ancho de las acciones del encabezado (cuenta y carrito) o usar `size-adjust` en la fuente de respaldo para que el ancho no cambie al cargar; probarlo a 640 px con caché limpia (contexto nuevo de Playwright por medición).

## Franja de hora de corte: reserva de alto (MM-012, sin cambio)

Medido a 390 px: estado de un renglón 37–41 px; estado de dos renglones 61 px. La reserva actual `min-h-16` (64 px) difiere 3 px del estado más alto, por debajo del margen de 4 px que pedía la misión, así que se dejó como está.

## Pruebas inestables por tiempo (MM-013 A.6)

**`tests/integration/import-5k.test.ts` (vista previa de 5,000 filas, límite de 5 s).** Falló en una de las dos corridas de CI de #51 (7,481 ms) y pasó en la otra y al relanzarla. **Arreglado en MM-013:** el tiempo se mide dentro de la base con `clock_timestamp()` antes y después de `import_preview_changes`, sin contar la conexión, el cambio de rol ni el viaje de red. El límite de 5 s no cambió. Si vuelve a fallar con esta medición, el problema es de la función y no del runner.

**`tests/e2e/theme-personality.spec.ts:46` («apagado sin pestaña; encendido, la dueña elige, publica y la tienda cambia»).** Se reportó como inestable en la verificación de MM-011, pero no hay un rastro de la falla en las corridas a las que esta misión tiene acceso, y en las corridas locales completas de MM-012 y MM-013 pasó siempre. **No se cambió:** sin el rastro no se puede saber qué paso tarda (la navegación, la revalidación tras publicar o la lectura de los atributos `data-*`), y envolver todo en `expect.poll` sin saberlo podría ocultar un error real. Cuando vuelva a fallar en CI, guarda el rastro (`--trace on` solo para esa prueba) y anota aquí el paso. El umbral y la prueba siguen intactos.
