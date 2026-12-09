# Utilidad neta (Rentabilidad)

Desde MM-005, el panel de **Rentabilidad** (interruptor `profit_report`) muestra, además de la utilidad de producto, cuánto le queda de verdad a la tienda después de pagar la comisión de su medio de pago y el envío.

## La fórmula

Por pedido pagado en el periodo, sin los cancelados, en centavos enteros:

```
utilidad neta = utilidad de producto
              − comisión del medio de pago (estimada)
              − costo real del envío (capturado)
              + envío cobrado al cliente, sin impuesto
```

- **Utilidad de producto:** la de siempre. Es la venta con costo capturado, menos el costo de lo vendido, menos los reembolsos que no van ligados a un producto (incluido el reembolso del envío).
- **Comisión (estimada):** la tienda indica en _Rentabilidad → Comisión de tu medio de pago_ lo que le cobra su pasarela, como porcentaje más un monto fijo por pago (por ejemplo, 3.6 % + $4.00).
  - Se aplica a cada pago exitoso del pedido, con redondeo bancario.
  - Los pagos manuales (efectivo o transferencia) no llevan comisión.
  - **Es una estimación:** PRUVA no lee la comisión real de la pasarela. Si cambia tu tarifa, actualízala aquí.
  - Un reembolso no devuelve la comisión, igual que en las pasarelas.
- **Costo real del envío:** lo captura la tienda a mano en el detalle de cada pedido (_Pedidos → pedido → Costo real del envío_). Un pedido que no requiere envío (recoger en tienda, digital) cuenta como $0.
- **Envío cobrado sin impuesto:** si los precios de la tienda incluyen impuesto, el envío cobrado trae su impuesto dentro y se descuenta. El impuesto nunca es ganancia.

## Nunca se inventan datos

- Un pedido con envío y **sin** costo de envío capturado **no entra** en la utilidad neta. Se cuenta aparte y el panel avisa: «Faltan N pedidos sin costo de envío».
- La utilidad neta se marca como **incompleta** mientras falte algún costo de envío o algún costo de producto.
- Sin comisión configurada, la comisión es $0 y el panel dice «Sin configurar».

## Permisos

- **Ver:** quien puede ver costos (`products.cost.read`) y analítica.
- **Cambiar la comisión o capturar el costo de envío:** además, permiso de ajustes de la tienda (`store.update`).
- Ninguna tienda ve ni cambia los datos de otra (RLS forzado; pruebas en `supabase/tests/database/159_profit_net.test.sql`).

Detalle técnico: `supabase/migrations/20261209000100_profit_net.sql`.
