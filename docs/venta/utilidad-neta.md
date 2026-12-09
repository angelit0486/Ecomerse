# Utilidad neta (Rentabilidad)

Desde MM-005, el panel de **Rentabilidad** (interruptor `profit_report`) muestra, además de la utilidad de producto, cuánto le queda de verdad a la tienda después de pagar la comisión de su medio de pago y el envío.

## La fórmula

Por pedido pagado en el periodo, sin los cancelados, en centavos enteros:

```
utilidad neta = utilidad de producto
              − comisión del medio de pago (real o estimada)
              − costo real del envío (capturado)
              + envío cobrado al cliente, sin impuesto
```

- **Utilidad de producto:** la de siempre. Es la venta con costo capturado, menos el costo de lo vendido, menos los reembolsos que no van ligados a un producto (incluido el reembolso del envío).
- **Comisión (estimada):** la tienda indica en _Rentabilidad → Comisión de tu medio de pago_ lo que le cobra su pasarela, como porcentaje más un monto fijo por pago (por ejemplo, 3.6 % + $4.00).
  - Se aplica a cada pago exitoso del pedido, con redondeo bancario.
  - Los pagos manuales (efectivo o transferencia) no llevan comisión.
  - **Es una estimación** salvo cuando la pasarela informa la comisión real (abajo). Si cambia tu tarifa, actualízala aquí.
  - Un reembolso no devuelve la comisión, igual que en las pasarelas.
- **Costo real del envío:** lo captura la tienda a mano en el detalle de cada pedido (_Pedidos → pedido → Costo real del envío_). Un pedido que no requiere envío (recoger en tienda, digital) cuenta como $0.
- **Envío cobrado sin impuesto:** si los precios de la tienda incluyen impuesto, el envío cobrado trae su impuesto dentro y se descuenta. El impuesto nunca es ganancia.

## Comisión real del procesador (MM-008)

Con el interruptor **«Comisión real del procesador»** (`real_payment_fees`, apagado por defecto; necesita Rentabilidad), PRUVA guarda la comisión que la pasarela dice haber cobrado en cada pago aprobado y la usa en lugar de la estimada.

- **Mercado Pago:** la suma de los renglones de `fee_details` del tipo `mercadopago_fee` que paga quien cobra (`fee_payer = collector`). Desde MM-010:
  - **Solo la comisión de Mercado Pago.** `application_fee` (la de una plataforma intermediaria) y cualquier otro tipo no cuentan; tampoco lo que paga el comprador (por ejemplo, meses sin intereses a su cargo).
  - **Lista vacía no es comisión de $0.** Mercado Pago manda `fee_details: []` mientras aún no calcula la comisión. Si no hay ningún renglón que cuente (lista vacía, solo del comprador o ausente), no se registra nada y el pago usa la estimada. Cuando un aviso posterior del mismo pago trae la comisión, se guarda entonces.
  - Un renglón `mercadopago_fee` del cobrador con importe 0 sí es una comisión real de $0.
- **Stripe:** el `fee` del movimiento de saldo del cargo (`balance_transaction`). En cargos directos de Stripe Connect incluye la comisión de Stripe y la de la plataforma, si la hay.
  - **Si Stripe no devuelve la comisión (MM-012):** la comisión se pide en una consulta aparte, _después_ de aplicar el pago. Si esa consulta falla por cualquier motivo (4xx, 5xx, límite de solicitudes o red), el pago ya quedó aplicado, el pago usa la estimada y en el registro queda solo el código del error.
  - **Mercado Pago sin aviso posterior (MM-012):** si el último aviso de un pago no traía comisión real (por ejemplo `fee_details: []`) y Mercado Pago no vuelve a avisar, el pago **se queda con la estimada**. No hay una consulta tardía que la complete. El contador `payments_without_real_fee` de _Consola → Salud → Operación_ cuenta los pagos aprobados con el interruptor encendido que siguen sin comisión real, para que el caso sea visible.
- **Real o estimada, pago por pago:** si un pago tiene comisión real, se usa esa; si no, la estimada de arriba. La tarjeta «Comisiones» dice «N de M pagos con comisión real; el resto, estimada».
- **Solo pagos nuevos:** cubre los pagos que lleguen (por aviso de la pasarela o por reconciliación) desde que se enciende. No se traen comisiones de pagos anteriores.
- **Nunca se inventa:** si la pasarela no informa la comisión, si el monto no se puede leer con certeza, o si no cuadra con el pago (otra tienda, otro proveedor, otra moneda, pago no aprobado, comisión mayor que el pago), no se guarda y ese pago sigue con la estimada.
- **Un fallo al guardarla no afecta el cobro:** el pago se aplica igual y solo queda un aviso en el registro (con ids, sin importes).
- Un reembolso no devuelve la comisión real, igual que la estimada.
- Al apagar el interruptor, el reporte vuelve a ser exactamente el de antes (todo estimado), aunque haya comisiones reales guardadas.

**El costo del envío sigue siendo manual:** todavía no se lee de ninguna paquetería.

## Por canal (MM-009)

Con el interruptor **«Utilidad por canal»** (`profit_by_channel`, apagado por defecto; necesita Rentabilidad), _Rentabilidad → Ver utilidad por canal_ muestra qué canal te deja dinero de verdad, con la misma cuenta que la utilidad neta.

- **Canales de hoy:** «Tienda en línea» (`storefront`), «Capturado en el panel» (`admin`) e «Integración» (`api`). El canal sale del pedido tal como se guardó: cuando CX entregue el **mostrador**, aparecerá solo, con su nombre sin traducir hasta que se le dé etiqueta. No hace falta migrar nada.
- **Columnas:** pedidos, ingresos, utilidad, comisiones, envío (costo real menos lo cobrado sin impuesto) y utilidad neta, más el total.
- **Qué pedidos cuentan:** pedidos e ingresos cuentan todo lo pagado y no cancelado del canal. Utilidad, comisiones, envío y utilidad neta solo suman los pedidos con todos sus costos capturados (los mismos que la utilidad neta del reporte), así que en cada renglón `utilidad − comisiones − envío = utilidad neta`.
- **Qué queda fuera:** los pedidos sin costo de envío capturado o con productos sin costo. El panel lo dice: «Solo suma pedidos con todos sus costos capturados: N pedidos quedan fuera».
- **Cuadra con el reporte:** la suma de los canales es el total, y el total es la utilidad neta del reporte, con la comisión real donde existe (pruebas en `166_profit_by_channel.test.sql`).

## Descarga en CSV (MM-013)

En _Rentabilidad_ y en _Utilidad por canal_, **«Descargar CSV»** baja el periodo que se ve en pantalla, para la dueña o su contador:

- **Por pedido:** pedido, fecha (zona horaria de la tienda), canal, ingresos, costo de producto, reembolsos, comisión de pago, si la comisión es real, envío cobrado sin impuesto, costo de envío, utilidad, utilidad neta y «costos completos». Un pedido con costos incompletos deja la utilidad (o la utilidad neta) **vacía**, nunca en cero.
- **Por canal:** los mismos renglones de la pantalla y el total.
- **Formato:** montos en pesos con dos decimales (calculados desde centavos, sin redondeos), UTF-8 con BOM para que Excel lea los acentos, y protección contra fórmulas.
- **Sin datos del cliente:** ni nombre, ni correo, ni teléfono, ni dirección.
- **Límites:** hasta 366 días y 20,000 pedidos por descarga; si se pasa, el panel pide un periodo más corto. Los mismos permisos e interruptores que la pantalla, y cada descarga queda en la auditoría (`export.requested`).
- **Cuadra con la pantalla:** la suma de las filas es el total del reporte (pruebas en `171_profit_order_rows.test.sql`).

## Nunca se inventan datos

- Un pedido con envío y **sin** costo de envío capturado **no entra** en la utilidad neta. Se cuenta aparte y el panel avisa: «Faltan N pedidos sin costo de envío».
- La utilidad neta se marca como **incompleta** mientras falte algún costo de envío o algún costo de producto.
- Sin comisión configurada, la comisión es $0 y el panel dice «Sin configurar».

## Permisos

- **Ver:** quien puede ver costos (`products.cost.read`) y analítica.
- **Cambiar la comisión o capturar el costo de envío:** además, permiso de ajustes de la tienda (`store.update`).
- Ninguna tienda ve ni cambia los datos de otra (RLS forzado; pruebas en `supabase/tests/database/159_profit_net.test.sql`).

Detalle técnico: `supabase/migrations/20261209000100_profit_net.sql`, `20261211000100_profit_net_basis.sql` `20261212000200_real_payment_fees.sql` (pruebas en `164_real_payment_fees.test.sql`) `20261213000200_profit_by_channel.sql` y `20261217000200_profit_order_rows.sql` (una sola copia del cálculo por pedido y la descarga CSV).
