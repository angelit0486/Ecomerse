# MM-001 · Matriz de 12 dominios

- **Base auditada:** rama `claude/ecommerce-regulated-platform-41vu1e` en el commit `9fd3e34` (en producción).
- **Comparada con:** `audit/spacestreet` en `f8d8334`.
- **Fecha:** 2026-12-08.

**Etiquetas:**

- **IMPLEMENTED_AND_TESTED:** existe en el código de producción y lo cubren pruebas que pasaron hoy.
- **IMPLEMENTED_UNVERIFIED:** existe y tiene pruebas contra simuladores, pero no está configurado u operando en producción.
- **PARTIALLY_IMPLEMENTED:** existe una parte útil, pero faltan piezas que el nombre del dominio promete.
- **DOCUMENTED_ONLY:** solo hay ADR o plan.
- **NOT_IMPLEMENTED:** no hay código.

**Pruebas que respaldan la matriz** (corridas hoy en `9fd3e34`; detalle en `PROJECT_STATE.md`):

- unitarias: 1,796 de 1,796;
- pgTAP: 160 archivos y 3,330 aserciones (PASS);
- integración: 468 de 468;
- `test:stack`: 29 de 29;
- E2E: ver `PROJECT_STATE.md`.

## Resumen

| #   | Dominio                   | Estado                                                      | Lo que falta para venderlo                                                                 |
| --- | ------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 1   | Core y Multi-tenancy      | IMPLEMENTED_AND_TESTED                                      | Producción comparte proyecto Supabase con staging, en el plan Free (ver SEC-P1-02)         |
| 2   | Product Intelligence      | PARTIALLY_IMPLEMENTED                                       | Solo reglas fijas (alertas, salud, calidad del catálogo); sin análisis de demanda ni precio |
| 3   | Supplier Hub              | PARTIALLY_IMPLEMENTED                                       | Un único adaptador `manual`; ninguna integración con proveedores por API                   |
| 4   | Catalog Engine            | IMPLEMENTED_AND_TESTED                                      | —                                                                                          |
| 5   | Store Factory             | IMPLEMENTED_AND_TESTED                                      | Alta autoservicio no aprobada (ADR-045)                                                    |
| 6   | Profit Engine             | PARTIALLY_IMPLEMENTED                                       | No descuenta comisiones de pago ni costo de envío; apagado por interruptor                 |
| 7   | Inventory                 | IMPLEMENTED_AND_TESTED                                      | PR #32 en borrador («Qué pedir» sugiere 0)                                                 |
| 8   | Order & Fulfillment       | IMPLEMENTED_AND_TESTED (núcleo) · paquetería PARTIALLY       | Guías Skydropx solo en `audit/skydropx-envios`, no en producción                           |
| 9   | Marketing & Sales         | PARTIALLY_IMPLEMENTED                                       | Promociones automáticas y mayoreo solo en el PR #37; sin campañas ni píxeles de medición   |
| 10  | Customer Ops              | IMPLEMENTED_AND_TESTED                                      | Enmascarar PII para roles de lectura (ADR-054) sin aprobar                                 |
| 11  | AI & Automation           | Automatización: IMPLEMENTED_AND_TESTED · IA: NOT_IMPLEMENTED | Cero código de IA; la cola corre una vez al día en Vercel Hobby                            |
| 12  | SaaS Billing & BI         | Billing: IMPLEMENTED_UNVERIFIED · BI: IMPLEMENTED_AND_TESTED | Producción no tiene ninguna variable `STRIPE_*`; los precios aprobados siguen en el PR #28  |

## Detalle por dominio

### 1. Core y Multi-tenancy: IMPLEMENTED_AND_TESTED

**Modelo:** Organización → Tienda, con roles por tienda y una consola de plataforma.

- `src/server/auth/store-context.ts:17` (`getStoreContext`);
- `src/server/auth/platform.ts:17` (`requirePlatformRole`);
- `src/server/auth/guards.ts:11` (`requireStaffSession` exige `aal2`).

**La autorización ocurre en la base.** `src/server/db/rpc.ts` («La autorización ocurre en la base») llama las RPC con el JWT del usuario.

**Metatests genéricos** en `supabase/tests/database/00_schema_security.test.sql` (17 aserciones). Exigen:

- RLS habilitado y forzado en toda tabla;
- `anon` sin privilegios;
- `search_path` vacío en las funciones `SECURITY DEFINER`;
- `service_role` sin acceso a tablas;
- el trigger `prevent_tenant_change`;
- FK compuestas con `store_id`;
- que toda RPC `SECURITY DEFINER` de `public` llegue a una guarda (líneas 176-192).

**Pruebas de aislamiento:**

- pgTAP: `05_tenant_isolation`, `04_authorization`, `06_tenancy_rpc`, `10_access_context`;
- integración: `tests/integration/window-isolation.test.ts`;
- E2E: `two-stores.spec.ts` y `multi-store.spec.ts`.

**Sin `USING (true)`:** la búsqueda de `using (true)` en `supabase/migrations` solo encuentra el comentario de `20261006000400_rls_policies.sql:10`.

### 2. Product Intelligence: PARTIALLY_IMPLEMENTED

Lo que existe son reglas deterministas:

- tarjetas del inicio (`src/lib/dashboard/home-insights.ts`, que dice «sin ceros engañosos»);
- alertas de la tienda (`src/lib/store-alerts/alerts.ts`, pgTAP `143_store_alerts`);
- salud de la tienda (`src/lib/store-health/checks.ts`, página `admin/[storeHandle]/salud`, pgTAP `132_store_health`);
- calidad del catálogo (`63_catalog_quality`);
- revisión antes de publicar (`productos/revision/publish-ready.tsx`);
- léxico de búsqueda (`139_search_lexicon`).

Lo que no existe:

- análisis de demanda o tendencia por producto;
- recomendaciones de precio;
- detección de productos ganadores;
- cualquier modelo predictivo.

### 3. Supplier Hub: PARTIALLY_IMPLEMENTED

**Lo que hay:**

- alta de proveedores, listas por CSV y plazos (migraciones `20261018000700` a `20261018001100`);
- despacho directo por proveedor al confirmarse el pago (ADR-025; `supabase/migrations/20261018000800_supplier_orders.sql:1-12` y `src/server/orders/supplier-orders.ts`).

**Pruebas:** pgTAP `64_suppliers`, `65_supplier_orders`, `66_supplier_csv` y `67_inventory_supplier_totals`; E2E `tests/e2e/suppliers.spec.ts`.

**Lo que falta:** `src/server/suppliers/provider.ts:11` define `export type SupplierAdapter = "manual"`, el único adaptador. Disponibilidad, envío del pedido y estado se capturan a mano (`ManualStepRequired`, línea 40). No hay conector con ningún proveedor real.

### 4. Catalog Engine: IMPLEMENTED_AND_TESTED

**Funciones:**

- productos con variantes, categorías con foto, marcas, atributos y porciones;
- ofertas programadas, publicación programada, historial y etiquetas;
- importación CSV y por lotes (`src/server/imports/*`) y fotos por enlace.

**Pruebas:**

- pgTAP: `15_catalog_tables`, `16_catalog_rpc`, `49_attributes`, `71_product_management`, `73_bulk_catalog_edits`, `76_scheduled_publish`, `77_scheduled_sales`, `101`, `107`, `145`, `147`, `149` y `150`;
- integración: `import-5k.test.ts`, `import-batch-18k.test.ts` y `catalog-csv-roundtrip.test.ts`;
- E2E: `catalog.spec.ts`, `imports.spec.ts`, `import-batch.spec.ts` y `product-management.spec.ts`.

### 5. Store Factory: IMPLEMENTED_AND_TESTED

**Funciones:**

- alta de organización y tienda desde la consola (`platform/organizaciones/nueva`) y desde el panel (`admin/tiendas/nueva`);
- plantillas por giro, copia de estructura y temas con versiones;
- dominio propio y guía de lanzamiento.

**Pruebas:** pgTAP `85_store_templates`, `87_custom_domains`, `90_platform_add_store`, `91_store_copy_structure`, `99_org_create_store`, `137_store_creation_defaults` y `34_store_launch`; E2E `org-create-store.spec.ts`, `onboarding.spec.ts`, `launch.spec.ts` y `custom-domain.spec.ts`.

**Fuera de alcance por decisión:** el alta autoservicio (ADR-045, no aprobado; `docs/audit/PRUVA_MASTER_STATE_REPORT.md`, capítulo 02).

### 6. Profit Engine: PARTIALLY_IMPLEMENTED

**Lo que hay:**

- el reporte de utilidad bruta `public.profit_report()` (`supabase/migrations/20261110000300_profit_report.sql`);
- la página `admin/[storeHandle]/rentabilidad/page.tsx` (314 líneas), que se comporta bien sin costos capturados (líneas 77-118).

**Pruebas:** pgTAP `138_profit_report` y `60_catalog_csv_cost`; `rentabilidad/page.test.tsx`; E2E `profit-report.spec.ts`.

**Límites:**

- La migración, en la línea 20, dice: «NO incluye comisiones del medio de pago ni costo de envío». Para tiendas propias que operan con margen, falta la utilidad neta.
- Está detrás del interruptor `profit_report` (`page.tsx:51`): apagado, responde 404.
- `_shared/panel-flags.ts:12` convierte un error de la base en «apagado», así que un fallo también se ve como 404 (ver UX-07).
- No hay simulador de precio ni margen objetivo por producto.

### 7. Inventory: IMPLEMENTED_AND_TESTED

**Funciones:**

- movimientos solo vía `app.apply_inventory_movement` (regla 10);
- reposición sugerida (`src/server/inventory/replenishment.ts`, con su prueba);
- stock bajo (`74_duplicate_and_low_stock`).

**Pruebas:** pgTAP `20_inventory`; integración `inventory-concurrency.test.ts` y `variant-limit-concurrency.test.ts`; E2E `inventory.spec.ts` e `inventory-quick.spec.ts`.

**Pendiente:** el PR #32 (borrador, base `producto/orden-10`) corrige que «Qué pedir» sugiera 0 junto a «Stock bajo». No está en producción.

### 8. Order & Fulfillment: IMPLEMENTED_AND_TESTED en el núcleo; paquetería PARTIALLY_IMPLEMENTED

**Núcleo:**

- carrito, cálculo y pedido con idempotencia (pgTAP `27_calculate_cart` y `28_place_order`; integración `golden-cart`, `checkout-concurrency` y `order-chaos`);
- pagos con webhook verificado (`68_mercadopago`; integración `mercadopago-webhook` y `stripe-webhook`);
- reembolsos (`32_fulfillment_refunds` y `refunds-job`);
- devoluciones (`131_returns`), impresión de pedidos (`127`) y recoger en tienda (`152` y `155`).

**E2E:** `checkout.spec.ts`, `mercadopago-checkout.spec.ts`, `order-ops.spec.ts` y `returns.spec.ts`.

**Paquetería:**

- Producción solo tiene zonas y tarifas fijas.
- La cotización en vivo y la guía automática de Skydropx (ADR-074, etapas 1-3) están en `audit/skydropx-envios` en `4117968`, fuera de producción. El escaneo de secretos de esa rama falla (ver `PROJECT_STATE.md`).
- El rastreo (etapa 4) no existe.

**Dinero real:** el propietario reporta que Mercado Pago funciona en Space Street; esta auditoría no lo verificó (UNVERIFIED).

### 9. Marketing & Sales: PARTIALLY_IMPLEMENTED

**Lo que hay:**

- descuentos con código (`public.discounts` y `public.discount_redemptions`);
- ofertas programadas (`77_scheduled_sales`, `productos/ofertas`);
- recuperación de carritos (`112_cart_recovery`, integración `cart-recovery`, E2E `cart-recovery.spec.ts`);
- opiniones (`69_product_reviews`, `reviews.spec.ts`);
- compartir con QR (`share-qr.spec.ts`) y JSON-LD (`_components/json-ld.tsx`).

**Lo que falta:**

- Promociones automáticas y mayoreo: PR #37 (ADR-070), con 23 commits fuera de producción.
- Píxeles o analítica de marketing: buscar `gtag|fbq|pixel` en `src` no encuentra ninguna integración, solo enlaces sociales del tema.
- Campañas de correo o boletín.

**Recordatorios de pago y de opinión:** existen solo en `audit/spacestreet` (ADR-075).

### 10. Customer Ops: IMPLEMENTED_AND_TESTED

**Funciones:**

- clientes en el panel (`38_customers_admin`, `customers.spec.ts`);
- cuentas del comprador con código (`37_customer_accounts`, `account.spec.ts`);
- devoluciones;
- anonimización y purga (`111` y `120`; integración `store-anonymization` y `anonymized-purge`);
- retención de datos (`130`);
- soporte de plataforma (`08_support_rpc`);
- WhatsApp (`whatsapp-orders.spec.ts` y `whatsapp-order-ticket.spec.ts`).

**Sin resolver:** el riesgo R-04 (`docs/audit/RIESGOS.md`): un rol de solo lectura ve la PII completa. ADR-054 sigue propuesto.

### 11. AI & Automation: automatización IMPLEMENTED_AND_TESTED; IA NOT_IMPLEMENTED

**Automatización:**

- cola con reintentos, HMAC y trabajos muertos (pgTAP `02_jobs` y `100_dead_jobs_console`; integración `jobs.test.ts`, `queue-cadence.test.ts` y `runner-pg-cron-signature.test.ts`);
- resumen semanal (`128`), recuperación de carritos y retención de datos.

**IA:** buscar `openai|anthropic|llm|embedding` en `src` y `package.json` da 0 resultados.

**Cadencia real:** `vercel.json` programa `/api/jobs/run` a las `0 12 * * *` (una vez al día). El runner por minuto con `pg_cron` existe como plantilla y no está aplicado (`docs/plan/PENDIENTES-DEL-PROPIETARIO.md`, paso B).

### 12. SaaS Billing & BI: billing IMPLEMENTED_UNVERIFIED; BI IMPLEMENTED_AND_TESTED

**Billing:**

- Código: Stripe Billing (`src/server/billing/stripe-billing.ts`: `createSubscriptionCheckout`, `changeSubscriptionPlan` y `handleBillingWebhook`) y el webhook `/api/webhooks/billing/stripe`.
- Pruebas: pgTAP `103`, `109`, `110`, `113` y `153`; integración `stripe-billing.test.ts`; E2E `billing-card.spec.ts` y `plans.spec.ts`, contra un Stripe simulado.
- En producción, según los nombres de variables de Vercel consultados el 2026-12-08 (sin leer valores), **no existe ninguna `STRIPE_*`**. `stripeBilling()` devuelve `null` y el webhook responde 404 (`route.ts:20`). Nadie puede pagar un plan hoy.
- Los precios aprobados (ADR-068) están en el PR #28, en borrador.

**BI:** la consola tiene métricas (`platform/metricas/page.tsx`, pgTAP `108_platform_metrics`, integración `platform-metrics.test.ts`) y «Mis clientes» (`156_platform_store_overview`).
