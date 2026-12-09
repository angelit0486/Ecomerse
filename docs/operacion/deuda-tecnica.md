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
