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

## Comparación con el periodo anterior (MM-014)

_Rentabilidad_ compara ingresos, utilidad, comisiones y utilidad neta con **los mismos N días justo antes** del rango elegido (7, 30, 90 días…). _Utilidad por canal_ agrega la columna «Utilidad neta vs. anterior» por canal. Es la misma cuenta del reporte para los dos periodos.

- **Sin porcentajes engañosos:** si el valor anterior es 0 o negativo, se muestra la diferencia en dinero («↑ +$150.00 vs. periodo anterior») en lugar de un porcentaje.
- **Sin datos en el periodo anterior:** si no hubo pedidos, lo dice; nunca compara contra un cero inventado. Si la lectura del periodo anterior falla, también lo dice.
- **Costos incompletos:** si en alguno de los dos periodos faltan costos, la comparación de la utilidad lleva la nota «Comparación con pedidos de costos completos».
- **Periodos de más de 366 días:** no hay comparación (el anterior pasaría del máximo del reporte) y el panel lo explica.
- Mismos permisos e interruptores que el reporte; sin permiso de ver costos no hay comparación.

## Alertas de rentabilidad (MM-014)

Con _Rentabilidad_ y _Salud de tu tienda_ encendidas, **«Qué atender hoy»** en Inicio avisa, solo a quien puede ver costos y analítica:

| Alerta                    | Cuándo aparece                                                                                                                                                                             | Urgencia   |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------- |
| «Utilidad neta negativa»  | La utilidad neta de los **últimos 30 días** es menor que $0, con **al menos 3 pedidos completos** (MM-016: una sola venta con envío caro ya no dispara la alerta urgente).                 | Urgente    |
| «Utilidad neta a la baja» | La utilidad neta de los últimos 30 días bajó **30 % o más** frente a los **30 días anteriores**, con **al menos 5 pedidos completos en cada periodo** y la utilidad anterior mayor que $0. | Importante |

- Solo cuentan los pedidos **con todos sus costos capturados** (la base de la utilidad neta): un pedido incompleto nunca dispara ni apaga una alerta.
- Con _Utilidad por canal_ encendida, la alerta de caída nombra **el canal con la mayor caída en dinero**.
- El porcentaje se redondea hacia abajo (nunca exagera la caída).
- Cada alerta enlaza a _Rentabilidad_ con los mismos 30 días.
- **Sin correos ni mensajes:** solo se muestran en el panel.
- Los umbrales (30 días, 30 %, 5 pedidos para la caída, 3 pedidos para la negativa) son constantes en `public.store_alerts` (`20261220000100_store_alerts_profit_tuning.sql`); son una propuesta y el propietario puede pedir ajustarlos. Pruebas en `supabase/tests/database/173_profit_alerts.test.sql` y `175_store_alerts_tuning.test.sql`.
- Desde MM-016 la función lee los pedidos de los 60 días **una sola vez** por llamada (antes, una vez más para el peor canal).

## Utilidad neta en Inicio (MM-015)

- Inicio muestra la tarjeta **«Utilidad neta»** del mismo periodo que las ventas (7, 30 o 90 días), con la misma cuenta que _Rentabilidad_ (`public.dashboard_profit`, sobre `app.profit_order_rows`): para el mismo rango da exactamente el mismo número.
- Trae la comparación con el periodo anterior (las mismas reglas que _Rentabilidad_), cuántos pedidos entran, cuántos quedan fuera por costos incompletos y si la comisión restada es real, estimada o una mezcla.
- «Ver rentabilidad» abre _Rentabilidad_ con el mismo rango.
- Solo aparece con _Rentabilidad_ encendida y para quien puede ver analítica y costos. Si la lectura falla, la tarjeta dice que no se pudo cargar y el resto de Inicio sigue.

## Productos con pérdida o margen bajo (MM-015)

- En _Rentabilidad_, la sección **«Productos con pérdida o margen bajo»** lista los productos vendidos en el periodo cuya utilidad de producto (ingresos − costo) es negativa o cuyo margen es **menor a 10 %**.
- Se ordenan por utilidad, de la más negativa a la mayor; se muestran hasta 20, con enlace a la ficha de cada producto.
- La utilidad aquí es **de producto**: no resta comisiones ni envío (esos se reparten por pedido, no por producto).
- Un producto entra solo si **todas** sus unidades vendidas tienen costo. Los que no, se cuentan aparte («N productos sin costo capturado») con enlace a su ficha para capturarlo.
- El umbral de 10 % es la constante `c_low_margin_bps = 1000` de `public.profit_products_at_risk` (`20261219000100_profit_dashboard.sql`); el propietario puede pedir ajustarlo. Pruebas en `supabase/tests/database/174_profit_dashboard.test.sql`.

## Mes a mes (MM-016)

_Rentabilidad → Ver mes a mes_ muestra los **últimos 12 meses**, del más antiguo al más reciente, con pedidos, ingresos, utilidad, comisiones, utilidad neta y la variación de la neta contra el mes anterior (las mismas reglas que la comparación con el periodo anterior: sin porcentajes engañosos, y «Sin datos en el periodo anterior» si el mes anterior no tuvo pedidos).

- **La misma cuenta que Rentabilidad.** `public.profit_monthly` llama a `public.profit_report` una vez por mes y devuelve cada resultado tal cual: para el mismo rango, los números son idénticos.
- **Zona horaria de la tienda.** Los meses se cortan a la medianoche local: un pedido pagado a las 23:30 del último día del mes cuenta en ese mes aunque en UTC ya sea el siguiente.
- **Mes en curso.** Va del día 1 a **hoy** (no al fin de mes), se marca «(en curso)» y la página dice cuántos días lleva. **Se compara contra los mismos días del mes anterior** (MM-017): si lleva 10 días, contra el 1 al 10 del mes anterior, y la celda dice «vs. los mismos 10 días del mes anterior». Si el mes anterior es más corto (31 → 28), se compara contra el mes anterior completo y el rótulo dice los días que de verdad se compararon. Si esa lectura falla, la celda muestra «—» y la página avisa «No se pudo comparar el mes en curso»; el resto de la tabla se muestra igual.
- **Meses sin pedidos.** No se comparan («—», nunca «↓ −100 %»); el mes siguiente dice «Sin datos en el periodo anterior».
- **Base de pedidos completos.** La utilidad neta de cada mes solo suma pedidos con todos sus costos capturados; si algún mes tiene pedidos incompletos, la página lo avisa.
- Las barras repiten la columna «Utilidad neta»; una pérdida lleva «−» y la palabra «pérdida», no solo otro color.
- Mismos permisos e interruptor que _Rentabilidad_ (`analytics.read`, `products.cost.read` y `profit_report`). No hay descarga en CSV mensual.

## Nunca se inventan datos

- Un pedido con envío y **sin** costo de envío capturado **no entra** en la utilidad neta. Se cuenta aparte y el panel avisa: «Faltan N pedidos sin costo de envío».
- La utilidad neta se marca como **incompleta** mientras falte algún costo de envío o algún costo de producto.
- Sin comisión configurada, la comisión es $0 y el panel dice «Sin configurar».

## Permisos

- **Ver:** quien puede ver costos (`products.cost.read`) y analítica.
- **Cambiar la comisión o capturar el costo de envío:** además, permiso de ajustes de la tienda (`store.update`).
- Ninguna tienda ve ni cambia los datos de otra (RLS forzado; pruebas en `supabase/tests/database/159_profit_net.test.sql`).

Detalle técnico: `supabase/migrations/20261209000100_profit_net.sql`, `20261211000100_profit_net_basis.sql` `20261212000200_real_payment_fees.sql` (pruebas en `164_real_payment_fees.test.sql`) `20261213000200_profit_by_channel.sql` `20261217000200_profit_order_rows.sql` (una sola copia del cálculo por pedido y la descarga CSV) `20261218000200_profit_alerts.sql` (alertas de rentabilidad) y `20261219000100_profit_dashboard.sql` (utilidad neta en Inicio y productos con pérdida).
