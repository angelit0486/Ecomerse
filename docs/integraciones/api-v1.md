# API pública v1 y webhooks salientes

Para conectar herramientas externas (ERP, punto de venta, marketplaces) con una tienda sin darles acceso al panel. Introducido en MM-007.

- **Apagado por defecto.** Cada tienda lo enciende en _Ajustes → Funciones → API e integraciones_ (interruptor `public_api`). Con el interruptor apagado, las llaves responden `401` y no se generan eventos.
- **Solo lectura.** La API no crea pedidos ni cambia existencias.
- Las llaves y los destinos se administran en _Ajustes → Integraciones_. Hace falta el permiso `store.update`.

## Autenticación

```http
GET /api/v1/orders HTTP/1.1
Authorization: Bearer pruva_0123456789ab_EjemploFicticioNoEsUnaLlaveReal0000000000
```

- Forma de la llave: `pruva_<12 hex>_<43 caracteres base64url>`. El primer tramo (`pruva_<12 hex>`) es el **prefijo visible**; con él se busca la llave.
- La llave se muestra **una sola vez** al crearla. PRUVA guarda solo su sha256, y la compara en tiempo constante. Si se pierde, se revoca y se crea otra.
- La tienda sale **de la llave**: ninguna ruta recibe ni acepta un id de tienda.
- Una llave revocada deja de funcionar en la siguiente solicitud.
- Máximo 10 llaves activas por tienda.

### Alcances

| Alcance          | Rutas                                           |
| ---------------- | ----------------------------------------------- |
| `orders:read`    | `GET /api/v1/orders`, `GET /api/v1/orders/{id}` |
| `products:read`  | `GET /api/v1/products`                          |
| `inventory:read` | `GET /api/v1/inventory`                         |

### Límite de uso

- **Por llave:** 120 solicitudes por minuto. La ventana es **fija por minuto de reloj** (se reinicia al empezar cada minuto), no deslizante. Cuenta toda solicitud autenticada, también las que terminan en `404` o en error: la cuota se toma antes de leer los datos (MM-009).
- **Por IP, solo intentos fallidos:** después de 60 autenticaciones fallidas en un minuto desde la misma IP, esa IP recibe `429` sin que se busque ninguna llave hasta el minuto siguiente. Una llave válida no gasta esta cuota, pero **también recibe `429`** mientras su IP esté bloqueada: si tu integración comparte salida (NAT, proxy corporativo) con algo que manda llaves inválidas, ese bloqueo te alcanza.
- **Qué IP cuenta:** la que da el proxy de Vercel en `x-vercel-forwarded-for`; si no viene, la primera de `x-forwarded-for` y luego `x-real-ip`. Las solicitudes sin IP resoluble comparten un mismo cubo. Detalles y supuestos en `docs/operacion/api-publica.md`.

Al pasar cualquiera de los dos, `429` con `Retry-After: 60` y el mismo formato de error.

### Errores

Siempre el mismo formato, sin detalles internos:

```json
{
  "ok": false,
  "error": {
    "code": "unauthorized",
    "message": "Llave de API ausente, inválida o revocada.",
    "request_id": "…"
  }
}
```

| Código         | HTTP | Cuándo                                                      |
| -------------- | ---- | ----------------------------------------------------------- |
| `unauthorized` | 401  | Sin llave, llave inválida o revocada, o interruptor apagado |
| `forbidden`    | 403  | La llave no tiene el alcance                                |
| `not_found`    | 404  | El pedido no existe en la tienda de la llave                |
| `bad_request`  | 400  | `cursor` o `limit` inválidos                                |
| `rate_limited` | 429  | Límite de uso                                               |
| `internal`     | 500  | Error inesperado                                            |

## Paginación

`?limit=1..100` (50 por defecto) y `?cursor=<id>`. La respuesta trae `next_cursor`; es `null` en la última página. El orden es del más reciente al más antiguo.

```json
{ "ok": true, "data": [ … ], "next_cursor": "0191f3a0-0000-7000-8000-000000000001" }
```

## Qué datos salen

Todos los montos van en **centavos enteros** con su `currency`.

- **`GET /orders`:** `id`, `number`, `status`, `payment_status`, `fulfillment_status`, `currency`, `subtotal`, `discount_total`, `shipping_total`, `tax_total`, `total`, `placed_at`, `paid_at` y `cancelled_at`.
- **`GET /orders/{id}`:** lo mismo, más:
  - `customer_name`, `requires_shipping` y `shipping_address` (sin `phone`), que hacen falta para surtir el pedido;
  - `items`: `id`, `product_id`, `variant_id`, `sku`, `title`, `variant_title`, `quantity`, `unit_price`, `tax_amount`, `line_total`, `fulfilled_quantity` y `refunded_quantity`.
- **`GET /products`:** `id`, `title`, `slug`, `status`, `product_type`, `published_at`, `updated_at` y `variants` (`id`, `sku`, `barcode`, `price`, `compare_at_price`, `status`). Incluye borradores: la integración ve el catálogo completo, sin costos.
- **`GET /inventory`:** `variant_id`, `product_id`, `sku`, `track_inventory` y `available`.

**Nunca salen:**

- costos de producto ni datos de rentabilidad;
- datos de pago (proveedor, ids del procesador, tarjetas);
- correo ni teléfono del comprador;
- notas internas;
- datos de otra tienda.

## Webhooks salientes

Eventos disponibles: `order.paid`, `order.shipped` y `order.cancelled`.

- Se generan en la misma transacción que el cambio del pedido, solo si el interruptor está encendido y hay un destino activo suscrito.
- La entrega es **al menos una vez**: deduplica por el `id` del evento (cabecera `X-Pruva-Event-Id`). La base guarda `(endpoint_id, event_id)` como único, así que un evento no genera dos entregas al mismo destino; pero si el proceso se detiene justo después de enviar y antes de registrar el resultado, esa entrega se vuelve a enviar.
- Si un destino o la integración fallan al repartir el evento, el pedido se paga, se envía o se cancela igual: el reparto nunca revierte el cambio del pedido.
- Necesita la variable de plataforma `PAYMENT_CREDENTIALS_KEY`, que cifra el secreto de firma. Sin ella, los webhooks quedan desactivados, el panel lo indica por nombre y las llaves de API siguen funcionando.

### Formato

```http
POST /pruva/webhook HTTP/1.1
Content-Type: application/json
X-Pruva-Timestamp: 1700000000
X-Pruva-Signature: sha256=0ca0bb9c…
X-Pruva-Event-Id: 0191f3a0-0000-7000-8000-00000000e001
X-Pruva-Delivery-Id: 0191f3a0-0000-7000-8000-00000000d001

{"id":"<id del evento>","type":"order.paid","created_at":"…","store_id":"…","data":{"order":{ …mismos campos que GET /orders… }}}
```

### Verificar la firma

La firma es `HMAC-SHA256(secreto, "<X-Pruva-Timestamp>.<cuerpo crudo>")` en hexadecimal. El secreto (`whsec_…`) se muestra una vez al crear el destino.

Para verificarla:

1. Rechaza la solicitud si el timestamp se aleja más de 5 minutos de tu reloj.
2. Calcula el HMAC sobre el **cuerpo crudo**, antes de parsear el JSON.
3. Compáralo en tiempo constante.

Ejemplo en Node.js, con valores ficticios:

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, timestamp, signatureHeader, rawBody) {
  if (Math.abs(Date.now() / 1000 - Number(timestamp)) > 300) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex");
  const given = signatureHeader.replace(/^sha256=/, "");
  return (
    given.length === expected.length && timingSafeEqual(Buffer.from(given), Buffer.from(expected))
  );
}
```

Vector de prueba: con el secreto `whsec_prueba`, el timestamp `1700000000` y el cuerpo `{"a":1}`, la firma es `0ca0bb9c916989fb6c1d1eb729a180da30cb078b7cbe551c8f8da0ec452ac9db`. Las cabeceras `X-Pruva-Event-Id` (id del evento, igual en cada reintento) y `X-Pruva-Delivery-Id` (id de la entrega a ese destino) no entran en la firma.

### Rotar el secreto

En _Ajustes → Integraciones_, «Rotar secreto» genera uno nuevo y lo muestra **una sola vez**. Desde la siguiente entrega se firma con él y el anterior deja de servir, así que actualízalo en tu servidor de inmediato. La rotación queda en la auditoría, sin el secreto.

### Entrega y reintentos

- **Éxito:** cualquier respuesta `2xx`.
- **Fallo:** `3xx` (no se siguen redirecciones), `4xx`, `5xx`, error de red o más de 10 s.
- **Reintentos:** después de 1 min, 5 min, 30 min, 2 h y 6 h. Al sexto fallo la entrega queda `dead`.
- Desde el panel se puede reintentar a mano una entrega `failed` o `dead`, y también una `pending` que lleve más de 15 minutos vencida, siempre que su destino esté activo.
- **Sin `PAYMENT_CREDENTIALS_KEY`:** la entrega no se toma ni gasta intentos; se reprograma cada 15 minutos hasta que la variable exista.
- **Destino pausado o webhooks apagados:** la entrega no se reprograma y queda «Detenida». Vuelve a la cola, una sola vez y sin perder sus intentos, al reactivar el destino, al volver a encender la API pública en _Ajustes → Funciones_ (MM-015) o en el ajuste diario de mantenimiento (si los webhooks de la tienda están encendidos).
- **«Detenida» o «En cola»:** el panel dice «Detenida» solo si la entrega vencida no tiene ningún trabajo de entrega esperando; si ya tiene uno en cola o en curso, dice «En cola: se enviará en la próxima corrida de tareas» y no ofrece el reintento manual.
- **Retención:** las entregas `delivered` y `dead` de más de 90 días se borran en la limpieza diaria (ADR-060). Las `pending` y `failed` nunca se borran por antigüedad.

Protección SSRF:

- solo `https` al puerto 443, sin usuario ni contraseña en la URL;
- PRUVA resuelve el nombre y rechaza la entrega si **cualquier** dirección es privada, de loopback, link-local o de metadatos;
- se conecta a la IP ya validada;
- de la respuesta se leen como máximo 64 KB, y no se guarda.

El panel muestra, por entrega:

- el estado: en espera, entregado, falló o sin entregar;
- los intentos;
- el código de respuesta;
- un error corto, sin cuerpos ni secretos.
