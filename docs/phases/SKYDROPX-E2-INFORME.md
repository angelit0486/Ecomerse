# Skydropx, etapa 2: cotización en vivo en el checkout (2026-12-03)

ADR-074 (`docs/DECISIONS.md`, sección 48). Rama `audit/skydropx-envios`, que Vercel no despliega.

## Qué ve el comprador

1. Escribe su dirección y pulsa «Calcular envío».
2. Si la tienda encendió «Cotizar en el checkout», aparecen las paqueterías con su precio real para ese CP, de la más barata a la más cara. Por ejemplo: «Estafeta · Terrestre · 4 días — $125.00». También aparecen «recoger en tienda» y el envío gratis, si ya lo alcanzó.
3. Queda preseleccionada la más barata. Al cambiar de opción, el total se recalcula en la base al momento.
4. Si Skydropx falla, tarda más de 8 s o no tiene tarifas para ese CP, ve las tarifas fijas de la tienda, como hoy. El checkout nunca se queda sin envío por culpa del proveedor.

## Garantías

- **El precio lo pone la base (regla 8).** El navegador solo manda el id de la cotización. `cart_set_details` solo acepta cotizaciones vigentes de ese mismo carrito, y el total sale de la fila que guardó el servidor.
- **Aislamiento.** Una cotización de otro carrito, de otra tienda, vencida o reemplazada se rechaza. El gateway de la tienda no puede leer ni crear cotizaciones; solo el worker.
- **Sin red dentro de transacciones (§44.10).** La llamada a Skydropx ocurre entre dos llamadas cortas a la base.
- **El pedido guarda lo necesario para la guía.** La foto inmutable del envío lleva paquetería, servicio, `provider_rate_id` y `quotation_id`.
- **Límites.** 2 minutos de espera tras un fallo y 8 consultas por carrito y hora.
- **Kill switch.** Con la bandera `skydropx_shipping` apagada no se ofrecen cotizaciones.

## Archivos

- `supabase/migrations/20261203000200_skydropx_live_quotes.sql`:
  - tablas `shipping_quote_requests` y `shipping_quotes`, y la columna `carts.shipping_quote_id`;
  - funciones `app.carrier_live_enabled` y `app.carrier_quote_options`;
  - `app.calculate_cart` y `storefront.cart_set_details` redefinidas;
  - funciones del worker `system.carrier_quote_request` y `system.carrier_save_quotes`.
- `supabase/tests/database/160_skydropx_live_quotes.test.sql`: 26 pruebas con dos tiendas y dos carritos.
- `src/server/shipping/live-quotes.ts` y su prueba (7 casos con Skydropx simulado).
- `src/server/storefront/live-quotes.ts`.
- `src/app/%5Fstore/[storeId]/carrito/actions.ts` y la prueba `checkout-rate.test.ts` (4 casos nuevos).
- `src/server/storefront/cart.ts`, `src/lib/checkout/shipping.ts` y `checkout-form.tsx`: tipo `carrier` y «4 días» en lugar de «4–4 días».
- Reversa `scripts/ops/reversa/20261203000200_skydropx_live_quotes.reversa.sql`, el ensayo con sha256, la ventana y las versiones fijadas.

## Evidencia

| Comando                                                     | Resultado                                                                                                                                   |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm verify` (con los valores ficticios de entorno del CI) | lint, formato y tipos OK; **1,820 de 1,820** pruebas unitarias en 211 archivos (12 nuevas); build OK                                        |
| `pnpm db:test`                                              | pgTAP **3,383 de 3,383** en 162 archivos (26 nuevas); integración **468 de 468**                                                            |
| `bash scripts/ops/reversa/comprobar-0400.sh`                | 23 comprobaciones OK. Las reversas de 0200 y 0100 corren en orden, su segunda corrida se rechaza y el esquema final es idéntico al esperado |

En el primer intento falló el metatest de índices de llaves foráneas. Se agregaron `shipping_quotes(store_id, cart_id)` y `carts(store_id, shipping_quote_id)`. Para la comprobación de reversas se completó la historia del clon (`git fetch --unshallow`, solo lectura).

## Lo que no se pudo verificar

- **Skydropx real.** La cotización se probó con un Skydropx simulado. Sin llaves de sandbox no se confirmaron el envoltorio `quotation`, el host de sandbox ni los tiempos reales de `is_completed`.
- **E2E del checkout.** No se corrió contra el stack local.
