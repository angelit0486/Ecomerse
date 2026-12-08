# MM-001 · Auditoría UX y visual

- **Fecha:** 2026-12-08.
- **Código:** `9fd3e34`.

## Cómo se midió

- **Dónde:** app compilada (`pnpm build` y `pnpm start`) contra el stack local (`pnpm stack up`), con variables de CI ficticias.
- **Por qué no producción:** los dominios no se pudieron abrir desde este entorno (`ERR_TUNNEL_CONNECTION_FAILED` en el proxy). La apariencia real de Space Street y Alien Demon con sus temas y fotos queda **UNVERIFIED**.
- **Datos:** un guion de Playwright creó 2 tiendas en la base local:
  - una con 6 productos, costos, existencias (una agotada) y 3 pedidos (2 pagados);
  - otra vacía.
- **Cuenta:** dueña con 2FA real (código por Mailpit + TOTP).
- **Qué se registró por página:** HTTP, CLS, LCP, scroll horizontal, `h1` y violaciones de **axe-core 4.10** (`wcag2a`, `wcag2aa`, `wcag21aa`).
- **Tamaños:** escritorio 1366×900 y celular 390×844, a escala 1.
- **Navegador:** Chromium 158 (el de CI es el 141).
- **Archivos:** 50 capturas en `capturas/`; datos crudos en `capturas/resultados.json`.

**Límites de la medición:**

- Las LCP locales (44-216 ms) **no representan producción**: no hay red, CDN ni fotos reales.
- Los estados de error (`error.tsx`) no se pudieron provocar sin cambiar código ni romper la base; se revisaron solo en código.

## Resultado de las 25 pantallas × 2 tamaños

| #   | Pantalla                            | HTTP    | CLS       | Scroll horizontal | axe                     | Captura                               |
| --- | ----------------------------------- | ------- | --------- | ----------------- | ----------------------- | ------------------------------------- |
| 01  | Panel · tus tiendas                 | 200     | 0         | No                | 0                       | `01-admin-tiendas*.png`               |
| 02  | Panel · inicio con ventas           | 200     | 0         | No                | 0                       | `02-admin-inicio*.png`                |
| 03  | Panel · inicio de tienda vacía      | 200     | 0         | No                | 0                       | `03-admin-inicio-vacia*.png`          |
| 04  | Productos                           | 200     | 0         | No                | 0                       | `04-admin-productos*.png`             |
| 05  | Productos (vacío)                   | 200     | 0         | No                | 0                       | `05-admin-productos-vacio*.png`       |
| 06  | Pedidos                             | 200     | 0         | No                | 0                       | `06-admin-pedidos*.png`               |
| 07  | Pedidos (vacío)                     | 200     | 0         | No                | 0                       | `07-admin-pedidos-vacio*.png`         |
| 08  | Detalle de pedido                   | 200     | 0         | No                | 0                       | `08-admin-pedido-detalle*.png`        |
| 09  | Rentabilidad                        | 200     | 0 / 0.001 | No                | **1 serious (celular)** | `09-admin-rentabilidad*.png`          |
| 10  | Rentabilidad con la función apagada | **404** | 0         | No                | 0                       | `10-admin-rentabilidad-apagada*.png`  |
| 11  | Inventario                          | 200     | 0         | No                | 0                       | `11-admin-inventario*.png`            |
| 12  | Panel · tienda inexistente          | 404     | 0         | No                | 0                       | `12-admin-tienda-inexistente*.png`    |
| 13  | Consola · organizaciones            | 200     | 0         | No                | 0                       | `13-consola-plataforma*.png`          |
| 14  | Consola · métricas                  | 200     | 0         | No                | **1 moderate**          | `14-consola-metricas*.png`            |
| 15  | Consola · planes                    | 200     | 0         | No                | 0                       | `15-consola-planes*.png`              |
| 16  | Tienda · inicio                     | 200     | 0         | No                | 0                       | `16-tienda-inicio*.png`               |
| 17  | Tienda · inicio vacía               | 200     | 0         | No                | 0                       | `17-tienda-inicio-vacia*.png`         |
| 18  | Tienda · productos                  | 200     | 0         | No                | 0                       | `18-tienda-productos*.png`            |
| 19  | Tienda · ficha                      | 200     | 0         | No                | 0                       | `19-tienda-ficha*.png`                |
| 20  | Tienda · ficha agotada              | 200     | 0         | No                | 0                       | `20-tienda-ficha-agotado*.png`        |
| 21  | Carrito vacío                       | 200     | 0         | No                | 0                       | `21-tienda-carrito-vacio*.png`        |
| 22  | Checkout sin carrito                | 200     | 0         | No                | 0                       | `22-tienda-checkout-sin-carrito*.png` |
| 23  | Tienda · 404                        | 404     | 0         | No                | 0                       | `23-tienda-404*.png`                  |
| 24  | Carrito con producto                | 200     | 0 / 0.001 | No                | 0                       | `24-tienda-carrito*.png`              |
| 25  | Checkout                            | 200     | 0         | No                | 0                       | `25-tienda-checkout*.png`             |

**Lo que está bien** (con evidencia):

- 0 páginas con scroll horizontal en 390 px.
- 0 violaciones axe _critical_.
- CLS ≤ 0.001 en el tema base.
- Estados vacíos con texto útil:
  - `05` invita a agregar productos;
  - `17` dice «Muy pronto encontrarás aquí nuestros productos»;
  - `21` y `22` redirigen a «Tu carrito está vacío».
- El inicio del panel (`02`) explica cada cifra («Sin ventas en el periodo anterior», «Nada por debajo de su mínimo…»), sin ceros engañosos.
- Rentabilidad (`09`) declara que no descuenta comisiones ni envío.
- El checkout (`25`) muestra «Total sin envío» y «+ envío» en el botón, sin prometer un total que no conoce.

Las pruebas E2E del repositorio cubren además 198 flujos, todos en verde (`PROJECT_STATE.md` §2).

## Top problemas UX y visuales

Ordenados por impacto en ventas.

| ID    | Severidad | Problema                                                                                                                                                                                                                                                                                                                                                                                    | Evidencia                                                                                                                                       |
| ----- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| UX-01 | **Alta**  | **Sin estado de carga en ninguna ruta.** Hay 0 archivos `loading.tsx` en 86 páginas (56 del panel, 11 de la consola y 19 de la tienda) y un solo `<Suspense>`. Con una consulta lenta, el comprador ve la página anterior congelada hasta 30 s y luego un error: en producción hubo 237 cortes «Task timed out after 30 seconds» con 48 usuarios afectados en 7 días, todos en `/_store/*`. | `find src/app -name loading.tsx` → 0; `PROJECT_STATE.md` §4. Sin captura: no se reproduce en local.                                             |
| UX-02 | **Alta**  | **Ficha de producto con error intermitente** por `malformed array literal` en `rating_summaries`: el comprador ve la página de error de la tienda en lugar del producto.                                                                                                                                                                                                                    | `PROJECT_STATE.md` §4 (2 casos el 2026-12-08), `src/server/storefront/catalog.ts:507`                                                           |
| UX-03 | Media     | **Salto de diseño en el tema «nocturno»**: CLS de 0.257 a 0.264 cuando el pie de página baja de y=0 a y=824 al llegar el contenido. Es intermitente: en esta corrida local `storefront-look.spec.ts` pasó.                                                                                                                                                                                  | CI: job `140375786593` (en `9fd3e34`) y job `141949020092`                                                                                      |
| UX-04 | Media     | **Rentabilidad en celular recorta la tabla «Por producto»**: la columna Margen queda fuera y la región desplazable no recibe foco con teclado (axe `scrollable-region-focusable`, _serious_).                                                                                                                                                                                               | `capturas/09-admin-rentabilidad-movil.png`; `resultados.json`                                                                                   |
| UX-05 | Media     | **Los 404 del panel sacan a la dueña del panel.** Una función apagada (`10`) o una tienda inexistente (`12`) muestran el 404 genérico, sin menú y con «Ir al inicio». No dice que la función está apagada ni dónde encenderla.                                                                                                                                                              | `capturas/10-admin-rentabilidad-apagada.png`, `capturas/12-admin-tienda-inexistente.png`; solo existe `not-found.tsx` en la raíz y en la tienda |
| UX-06 | Media     | **Los estados de error no se distinguen de «no existe»**: si falla la lectura de banderas, `panelFlagEnabled` devuelve `false` y la página responde 404 (ver UX-05) en lugar de un error con reintento.                                                                                                                                                                                     | `src/app/admin/[storeHandle]/_shared/panel-flags.ts:12`, `src/app/admin/[storeHandle]/rentabilidad/page.tsx:51`                                 |
| UX-07 | Media     | Igual que UX-06, pero para cada función del panel protegida por bandera (rentabilidad, apariencia y otras). Es la referencia de `FEATURE_MATRIX.md` dominio 6. Prioridad en BL-20.                                                                                                                                                                                                          | `grep -rn panelFlagEnabled src/app`                                                                                                             |
| UX-08 | Baja      | **Colores fijos**: 45 valores hex en 8 archivos de `src/app`. La mayoría está justificada: la paleta permitida de `goal-chips.tsx` (22), el selector de color de Apariencia (12), el QR de `share-tools.tsx` y el verde oficial de WhatsApp en `layout.tsx:302`. Conviene moverlos a tokens nombrados.                                                                                      | `grep -rEo "#[0-9a-fA-F]{6}" src/app --include=*.tsx`                                                                                           |
| UX-09 | Baja      | **Consola · métricas**: dos `section` con el mismo nombre accesible (axe `landmark-unique`, _moderate_).                                                                                                                                                                                                                                                                                    | `capturas/14-consola-metricas.png`; selector `section[aria-labelledby="top"]`                                                                   |
| UX-10 | Baja      | **Pedidos en celular**: los filtros se parten en dos renglones con un hueco grande entre ellos («Todos / Por surtir / Requieren atención» y «Pendientes de pago / Pagados / Cancelados»). Se lee como dos menús distintos.                                                                                                                                                                  | `capturas/06-admin-pedidos-movil.png`                                                                                                           |
| UX-11 | Baja      | **Detalle de pedido**: subtotal, envío y total se alinean a media pantalla, no con la columna de precios de los productos.                                                                                                                                                                                                                                                                  | `capturas/08-admin-pedido-detalle.png`                                                                                                          |
| UX-12 | Baja      | **Tarjeta «Agotado»**: sin botón «Agregar», el precio baja al fondo y queda desalineado respecto a las tarjetas vecinas.                                                                                                                                                                                                                                                                    | `capturas/16-tienda-inicio.png` (Sudadera con capucha)                                                                                          |
| UX-13 | Baja      | **Tienda vacía**: muestra «Ver todos», que lleva a un catálogo vacío.                                                                                                                                                                                                                                                                                                                       | `capturas/17-tienda-inicio-vacia.png`                                                                                                           |
| UX-14 | Baja      | **Rentabilidad**: «Menos otros reembolsos −$0.00»; un cero con signo menos se lee raro.                                                                                                                                                                                                                                                                                                     | `capturas/09-admin-rentabilidad.png`                                                                                                            |

## Consistencia del sistema de diseño

- **Panel y consola:** comparten encabezado, menú lateral, botones de contorno y tarjetas de cifra (`02`, `09`, `13`).
  - En celular el menú lateral se vuelve pestañas «Inicio / Pedidos / Productos / Menú» (`06-…-movil`).
  - Coherente; sin desbordes.
- **Tienda:** el tema base usa su propio sistema (tipografía display, botón primario azul y pie oscuro), separado del panel por diseño (white-label).
  - Las ilustraciones de producto sin foto (`16`) evitan huecos vacíos.
- **Accesibilidad:**
  - 2 hallazgos axe en 50 pantallas (UX-04 y UX-09);
  - `h1` único y descriptivo en todas;
  - etiquetas visibles en todos los campos del checkout (`25`).
  - **No verificado:** lector de pantalla real, contraste de los temas «nocturno» y de comerciantes, y navegación completa con teclado.

## Lo no verificado

- Apariencia en producción (Space Street y Alien Demon): proxy sin acceso.
- LCP y CLS reales en celular con red móvil: sin datos de campo (no hay RUM ni Speed Insights en el proyecto; **UNVERIFIED**).
- Pantallas de error (`error.tsx`) renderizadas: no se pudo provocar el fallo sin tocar código o base.
- Temas distintos del base en las capturas: el CLS del tema nocturno se toma de CI.
