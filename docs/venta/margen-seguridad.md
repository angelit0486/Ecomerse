# Margen de seguridad (Rentabilidad)

Desde MM-006, el panel de **Rentabilidad** puede vigilar el margen de cada producto a la venta y avisar (o pausar) cuando queda por debajo de un mínimo. Sirve sobre todo en dropshipping: si el proveedor sube el costo y el precio no cambia, la tienda vende con pérdida sin darse cuenta.

Está **apagado por defecto** y se enciende por tienda con el interruptor `safety_margin` (_Configuración → Funciones_). Vive dentro de Rentabilidad, así que también necesita `profit_report` encendido: sin él (desde MM-008) el escaneo diario no avisa ni pausa nada y los ajustes no se pueden leer ni cambiar. Reactivar sí funciona aunque Rentabilidad esté apagada.

## La fórmula

Una vez al día (job `catalog.safety_margin`, encolado por el mantenimiento diario), por cada variante activa de un producto activo, en centavos enteros:

```
precio sin impuesto = precio − impuesto incluido     (solo si la tienda tiene precios con impuesto)
impuesto incluido   = redondeo bancario(precio × tasa / (10000 + tasa))   (misma regla que el carrito)
margen (pb)         = piso((precio sin impuesto − costo) × 10000 / precio sin impuesto)
```

- El margen se expresa en puntos base (2000 pb = 20 %). Se redondea hacia abajo: ante la duda, el sistema avisa.
- Si el margen queda **por debajo del mínimo** que configuraste, la variante entra a la lista «Productos bajo el margen mínimo».
  - Motivo **«Subió el costo»** si el costo actual es mayor que el de su última venta.
  - Motivo **«Margen bajo el mínimo»** en cualquier otro caso.
- **Precio 0:** no hay margen que calcular; no se evalúa ni se pausa.
- **Sin costo capturado:** no se evalúa y se cuenta aparte («N variantes a la venta no tienen costo capturado»). Nunca se inventa un costo.

## Avisar o pausar

- **Sin «Pausar automáticamente»** (por defecto): solo aparece el aviso en la lista. El producto sigue a la venta.
- **Con «Pausar automáticamente»:** el producto pasa de _activo_ a _borrador_, deja de verse en la tienda y queda registro en la auditoría (`product.safety_paused`). Una misma variante no se pausa dos veces mientras su pausa siga abierta.
- **Si enciendes «Pausar automáticamente» con avisos abiertos:** en el siguiente escaneo, cada aviso se vuelve a calcular con el costo, el precio y el mínimo **actuales**. Si sigue bajo el mínimo, se pausa (borrador y auditoría). Si ya no lo está, el aviso se cierra y el producto no se toca.

## Avisos que se cierran solos

El escaneo cierra, sin tocar ningún producto:

- los avisos cuyo producto o variante ya no está activo o fue borrado;
- las pausas cuyo producto ya no está en borrador (lo republicaste desde el editor). Si el costo o el precio no cambian, no vuelve a pausarlo; si cambian y el margen baja de nuevo, vuelve a avisar.

## Reactivar es manual

PRUVA **nunca reactiva un producto por su cuenta**. Desde la lista, quien tenga el permiso de publicar productos pulsa «Reactivar»:

- si el producto estaba pausado, vuelve a publicarse con las mismas validaciones que la publicación manual;
- la pausa o el aviso se cierran; si el costo y el precio no cambian, el sistema no vuelve a avisar por lo mismo (la tienda ya lo aceptó). Si cambian, vuelve a revisarse. Si **subes el margen mínimo** por encima del que tenía al aceptarlo, también se vuelve a revisar.

## Límites

- **«Agotado» solo aplica al inventario propio.** Todavía no hay integración con el stock del proveedor (CJ, Dropi…), así que el caso «el proveedor se quedó sin existencias» queda fuera hasta tener ese adaptador.
- El sistema **no cambia precios**. Solo avisa o pausa; subir el precio lo decides tú.
- Permisos: ver la lista requiere ver costos; configurar el margen requiere editar la tienda; reactivar requiere publicar productos.
