# Skydropx, etapa 3: guía automática al confirmarse el pago (2026-12-03)

ADR-074 (`docs/DECISIONS.md`, sección 48). Rama `audit/skydropx-envios`, que Vercel no despliega.

## Qué hace

Si el comprador eligió una paquetería de Skydropx y la tienda encendió «Comprar la guía al confirmarse el pago», cuando el pedido pasa a **pagado** pasa esto, sin que nadie toque nada:

1. Se encola la compra de la guía, una sola por pedido. Da igual cómo se confirmó el pago: webhook de Mercado Pago, reconciliación o pago manual.
2. El servidor compra la guía en Skydropx con la tarifa que eligió el comprador, desde la bodega de la tienda hasta la dirección del pedido.
3. Con el número de guía y la etiqueta, el pedido queda **enviado**:
   - se descuenta el inventario;
   - el pedido pasa a «surtido»;
   - el cliente recibe el correo «va en camino» que ya existía.
4. En el pedido, el panel muestra la guía: paquetería, número, cuánto costó, **Descargar etiqueta (PDF)** y **Rastrear**.

En Envíos hay además un formulario de **Carta Porte** (clave SAT del producto y del embalaje). Si se llena, se manda con cada guía.

## Cómo se evita pagar una guía dos veces

- Justo antes de llamar a Skydropx, la guía se marca «comprando». Solo una ejecución puede hacerlo.
- **Sin respuesta de Skydropx** (red, tiempo o error 5xx): no se sabe si cobró. La guía queda en «revisar en Skydropx», el pedido pide atención y **no se reintenta sola**.
- **Rechazo claro** (error 4xx): Skydropx no cobró.
  - Probablemente venció la tarifa (valen 24 h): se vuelve a cotizar y se compra **el mismo servicio de la misma paquetería**, una sola vez.
  - Si ese servicio ya no existe, la guía falla sin comprar otra.
- **Guía creada sin etiqueta todavía:** se guarda el número de envío de Skydropx y el job vuelve después **solo a consultarla**, nunca a comprar otra.
- **«Volver a comprar la guía»:**
  - lo ve quien tiene permiso de surtir (`orders.fulfill`);
  - tras un resultado incierto, pide confirmar que ya se revisó Skydropx;
  - nunca aparece si Skydropx ya dio número de envío.

## Cuándo no se compra (y el panel lo explica)

- El envío ya se había registrado a mano.
- El pedido lo despacha un proveedor.
- El pedido se canceló.
- La compra automática estaba apagada.
- Se eligió una tarifa fija.

## Estados en el panel

| Estado              | Qué ve el comerciante                                                                                                             |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| En cola / comprando | «Comprando la guía en Skydropx»                                                                                                   |
| Esperando etiqueta  | «Guía comprada; Skydropx todavía está generando la etiqueta»                                                                      |
| Lista               | paquetería, número, costo, etiqueta y rastreo                                                                                     |
| Falló               | la causa (saldo o rechazo, llaves, servicio ya no disponible, falta teléfono del cliente, dirección) y «Volver a comprar la guía» |
| Revisar             | «No supimos si Skydropx compró la guía; revisa antes de reintentar»                                                               |
| Sin comprar         | el motivo                                                                                                                         |
| Error al cargar     | aviso visible; el resto del pedido sigue en pantalla                                                                              |

## Archivos

- `supabase/migrations/20261203000300_skydropx_labels.sql`:
  - tabla `public.shipping_labels`, con RLS forzado, sin grants y sin borrado;
  - trigger que encola la compra al pagarse;
  - funciones del worker `system.carrier_label_context`, `carrier_label_mark_purchasing` y `carrier_label_save`;
  - funciones del panel `orders_shipping_label`, `orders_retry_shipping_label` y `shipping_carrier_save_carta_porte`;
  - columnas de Carta Porte.
- `supabase/tests/database/161_skydropx_labels.test.sql`: 38 pruebas, con aislamiento entre las tiendas A y B.
- `src/server/shipping/skydropx.ts`: `createShipment`, `getShipment` y `parseShipment`.
- `src/server/shipping/labels.ts` y `handlers.ts`, más el registro en `src/server/jobs/registry.ts`: el job `shipping.purchase_label`.
- `src/lib/shipping/label-status.ts`: textos y reglas de reintento del panel.
- Panel:
  - `pedidos/[orderId]/page.tsx`, `pedidos/actions.ts` y `pedidos/order-forms.tsx` (sección «Guía de Skydropx»);
  - `envios/skydropx-panel.tsx` y `envios/skydropx-actions.ts` (Carta Porte).
- Pruebas unitarias: `labels.test.ts` (10), `skydropx.test.ts` (+4) y `label-status.test.ts` (3).
- Convenciones de migración:
  - `EXPECTED_SCHEMA_VERSION` y las pruebas fijadas a la versión;
  - `scripts/ops/ventana/01-antes.sql` y `02-despues.sql` (con el tipo de job nuevo);
  - `scripts/ops/migration-rehearsal.sh` (con sha256);
  - `scripts/ops/reversa/comprobar-0400.sh` y la reversa `scripts/ops/reversa/20261203000300_skydropx_labels.reversa.sql`.
- `docs/DECISIONS.md`: ADR-074, apartado E3.

## Evidencia (comandos ejecutados)

| Comando                                                     | Resultado                                                                                                              |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify` (con los valores ficticios de entorno del CI) | lint, formato y tipos OK; **1,838 de 1,838** pruebas unitarias en 213 archivos; build OK                               |
| `pnpm db:test`                                              | pgTAP **3,421 de 3,421** en 163 archivos (antes 3,383; suben las 38 nuevas); integración **468 de 468**                |
| `bash scripts/ops/reversa/comprobar-0400.sh`                | **24 de 24** comprobaciones OK (sube y baja cada migración; la reversa nueva deja el esquema exacto de 20261203000200) |

## Lo que no se pudo verificar

- **Skydropx real.** El cuerpo y la respuesta de `POST /api/v1/shipments` y de `GET /api/v1/shipments/{id}` siguen [NO VERIFICADO]: la documentación oficial se corta antes. Todo se probó con un Skydropx simulado. El lector acepta las dos formas probables de la respuesta.
- **Carta Porte.** No sé si Skydropx la exige para todas las paqueterías ni con qué nombres exactos de campo.
- **Antes de encender «Comprar la guía» con dinero real**, hace falta una compra de prueba con las llaves **sandbox** de Skydropx, guardadas en el entorno con el formulario seguro y nunca en el chat.
- **La etiqueta** se guarda como el enlace que da Skydropx; no se copia a nuestro almacenamiento. Si ese enlace vence, se descarga desde la cuenta de Skydropx.
- **No hay E2E de la pantalla:** no hay stack local levantado en este contenedor.
