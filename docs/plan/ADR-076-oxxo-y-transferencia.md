# ADR-076 — Volver a ofrecer OXXO y transferencia de Mercado Pago (opción B de ADR-059)

**Estado:** PROPUESTO, pendiente de aprobación del propietario (2026-12-11).
**Alcance de este documento:** solo decisión y diseño. **No se crea ninguna migración ni código hasta que se apruebe.**
**Contratos críticos que toca (GATE0 §43):** cobro (`PaymentProvider.capabilities.delayedMethods`, vencimiento del intento) e inventario (duración de la reserva). Por eso requiere ADR (GATE0 §44.21, CLAUDE.md).

Convención: **[Verificar]** marca lo que no se confirmó leyendo el código o la documentación oficial.

## 1. Problema

- ADR-059 (opción A, 2026-11-05) quitó OXXO, transferencia (SPEI) y cajero de la preferencia de Mercado Pago, porque el cobro vence con la reserva de existencias: 30 minutos por defecto (`reservation_ttl_minutes`, de 10 a 120). Un pago en efectivo o por transferencia tarda horas o días.
- Hoy el comprador que no tiene tarjeta solo puede usar la transferencia manual de la tienda (F-60).
- Lo que dice el mercado (fuentes públicas, octubre de 2026):
  - el 28 % de los compradores abandona la compra si no encuentra su forma de pago preferida (AMVO, presentado por Tiendanube; Xataka México, 2026-10-27);
  - el 10 % de las compras en línea todavía se paga en efectivo (BBVA) y las transferencias son el 14 % de los pagos (Tiendanube) (Xataka México, 2026-10-24);
  - Tiendanube ofrece OXXO con Pago Nube en todos sus planes.

## 2. Decisión propuesta

Opción B de ADR-059, **por tienda y apagada por omisión**:

1. **Interruptor por tienda** `deferred_payments` (Ajustes → Pagos): «Aceptar OXXO y transferencia de Mercado Pago». Apagado por omisión.
2. **Plazo propio para pagar**: ajuste `deferred_payment_hours`, de 24 a 72 h (48 por omisión).
3. **Preferencia de Mercado Pago**:
   - con el interruptor apagado, igual que hoy (`excluded_payment_types` con `ticket`, `bank_transfer` y `atm`);
   - encendido, sin excluir `ticket` ni `bank_transfer`, y con la fecha de vencimiento de los medios en efectivo (`date_of_expiration`) igual a la creación del intento más `deferred_payment_hours` **[Verificar el nombre exacto del campo en Checkout Pro]**;
   - `expiration_date_to` sigue igual: el comprador tiene los mismos minutos para **elegir** cómo pagar.
4. **Reserva extendida solo para ese intento**: cuando el webhook verificado (o la conciliación) trae el cobro en `pending` con un medio diferido, en la misma transacción que aplica el estado:
   - el intento y la reserva de existencias pasan a vencer en `creación + deferred_payment_hours`;
   - nunca se extiende por un mensaje sin verificar ni por el regreso del navegador;
   - se encola el correo «pendiente de pago» que ya existe (ADR-056), con la fecha límite.
5. **Vencimiento**: `orders.expire` ya libera la reserva al vencer; usa la nueva fecha sin otro cambio **[Verificar]**.
6. **Pago que llega tarde** (después de liberar la reserva): mismo camino que hoy para un cobro sin pedido vigente. Si hay existencias, se aplica; si no, se marca para reembolso y se avisa a la tienda **[Verificar el camino actual de ADR-056]**.
7. **Panel**: la lista de pedidos muestra «Esperando pago en OXXO» o «Esperando transferencia», con la fecha límite.
8. **Pie de la tienda**: el sello «OXXO» vuelve a mostrarse solo si el interruptor está encendido.

## 3. Riesgos y cómo se cubren

| Riesgo                                                         | Cobertura                                                                                                                 |
| -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Existencias apartadas hasta 72 h por fichas que nunca se pagan | Interruptor apagado por omisión; plazo configurable; el panel muestra cuántas piezas están apartadas por pagos pendientes |
| Cobro confirmado dos veces o por un monto distinto             | Sin cambios: firma del webhook, comparación de monto y moneda, idempotencia (regla 11)                                    |
| Pago tardío sin existencias                                    | Reembolso desde el panel con el flujo actual (F-65)                                                                       |
| Comisión más alta de OXXO para el comercio                     | La utilidad neta ya usa la comisión real del cobro (MM-008, #48)                                                          |

## 4. Lo que no entra

- CoDi/DiMo y otros proveedores (Stripe OXXO, Conekta).
- Recordatorios por WhatsApp (mejora aparte).
- Cambiar el flujo de tarjeta.

## 5. Plan de implementación (tras aprobar)

1. Migración forward-only: columnas `deferred_payments` y `deferred_payment_hours` en la tienda, función que extiende el intento y la reserva al recibir `pending` diferido, y su prueba pgTAP con aislamiento entre las tiendas A y B.
2. `src/server/payments/mercadopago.ts`: preferencia según el interruptor; `delayedMethods` según la tienda.
3. Panel (Ajustes → Pagos, lista y detalle del pedido) y pie de la tienda.
4. Pruebas: unitarias de la preferencia, integración del webhook `pending` → reserva extendida → pago → pedido pagado; vencimiento → reserva liberada; pago tardío.
5. Reversa del interruptor por tienda y bandera de plataforma con `kill_switch`.

## 6. Dependencias del propietario

- Credenciales reales de Mercado Pago (`docs/plan/PENDIENTES-DEL-PROPIETARIO.md`, paso C). Sin ellas todo se prueba con el simulador.
- Encender la bandera `payment_pending_email` para que salga el correo con la fecha límite.
