# Skydropx, etapa 1: conectar la cuenta (2026-12-03)

ADR-074 (`docs/DECISIONS.md`, sección 48). Rama `audit/skydropx-envios`, que Vercel no despliega.

## Qué hace

En Panel → Envíos aparece «Envíos automáticos con Skydropx». Desde ahí la tienda:

- **Conecta su cuenta.** Pega el Client ID y el Client Secret, de producción o de pruebas (sandbox).
  - Antes de guardarlas, el servidor pide un token a Skydropx. Si Skydropx no acepta las llaves, no se guarda nada y el mensaje dice qué revisar.
  - Las llaves se guardan cifradas. El panel solo vuelve a mostrar los últimos 4 caracteres del Client ID.
- **Dice desde dónde envía.** Nombre, teléfono, calle y número, colonia, CP, ciudad, estado (de la lista oficial) y referencias.
- **Da su paquete típico.** Largo, ancho, alto y peso.
- **Enciende dos interruptores:**
  - «Cotizar en el checkout»;
  - «Comprar la guía al confirmarse el pago».

  Los dos nacen apagados. No se pueden encender sin cuenta conectada y bodega completa; esa regla está en la base, no solo en la pantalla.

- **Desconecta la cuenta.** Pide confirmación, borra las llaves y apaga lo automático. Las guías ya compradas no cambian.

Esta etapa todavía **no cambia el checkout**: eso llega en la etapa 2.

## Estados de la pantalla

- **Sin permiso `shipping.manage`:** la sección no se muestra.
- **Sin conectar:** formulario de llaves con instrucciones de dónde encontrarlas.
- **Conectada:** cuenta …1234, ambiente y fecha de verificación. Opciones «Cambiar llaves» y «Desconectar».
- **Plataforma pausada** (kill switch de la bandera `skydropx_shipping`): aviso de que el checkout usa las tarifas fijas.
- **Error al cargar:** aviso visible con indicación de recargar. La sección no desaparece en silencio.
- **Errores de formulario:** el mensaje aparece en cada campo (bodega, medidas, peso, llaves). Si Skydropx no responde, el error dice que es del proveedor y no de las llaves.

## Archivos

- `supabase/migrations/20261203000100_skydropx_carrier.sql`:
  - tabla `public.store_carrier_settings` y tabla `system.carrier_credentials`;
  - validación `app.carrier_origin_valid`;
  - RPC del panel `shipping_carrier_get/save/disconnect`;
  - funciones del worker `system.carrier_connect` y `system.carrier_config`;
  - bandera `skydropx_shipping`.
- `supabase/tests/database/159_skydropx_carrier.test.sql`: 27 pruebas, con aislamiento entre las tiendas A y B.
- `src/server/shipping/skydropx-account.ts` y su prueba: verificar, cifrar, descifrar y traducir la bodega.
- `src/app/admin/[storeHandle]/envios/skydropx-actions.ts`, `skydropx-panel.tsx`, `page.tsx`.
- Convenciones de migración:
  - `EXPECTED_SCHEMA_VERSION` y las 10 pruebas fijadas a la versión;
  - `scripts/ops/ventana/02-despues.sql` y `scripts/ops/migration-rehearsal.sh` (con sha256);
  - `scripts/ops/reversa/comprobar-0400.sh` y la reversa `scripts/ops/reversa/20261203000100_skydropx_carrier.reversa.sql`.
- `docs/DECISIONS.md`: ADR-074.

## Evidencia (comandos ejecutados)

| Comando                                                     | Resultado                                                                                               |
| ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `pnpm verify` (con los valores ficticios de entorno del CI) | lint, formato y tipos OK; **1,808 de 1,808** pruebas unitarias en 210 archivos; build OK                |
| `pnpm db:test`                                              | pgTAP **3,357 de 3,357** en 161 archivos (antes 3,330; suben las 27 nuevas); integración **468 de 468** |

## Lo que no se pudo verificar

- **Skydropx real.** Sin llaves de la tienda, la conexión se probó con un Skydropx simulado.
- **El host de sandbox** (`sb-pro.skydropx.com`) sale de una copia de terceros [NO VERIFICADO].
- **`comprobar-0400.sh` no se corrió en esta etapa.** La reversa cumple las reglas que revisa `tests/unit/ventana-sql.test.ts`.
- **No hay E2E de la pantalla.** No hay stack local levantado en este contenedor.
