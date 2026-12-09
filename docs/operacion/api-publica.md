# API pública: supuestos de operación

Complementa `docs/integraciones/api-v1.md` (guía para integradores). Aquí va lo que necesita saber quien opera la plataforma.

## IP del cliente y proxy de confianza

`requestIpHash` (`src/server/public-api/handler.ts`) decide a qué cubo del límite por IP va cada solicitud. Nunca guarda la IP: solo el sha256 de `ORDER_LINK_SECRET:ip`, igual que el pago.

Orden de preferencia:

1. `x-vercel-forwarded-for`: la pone el borde de Vercel y el cliente no la puede fijar.
2. La primera entrada de `x-forwarded-for`.
3. `x-real-ip`.
4. Sin ninguna, el texto `"unknown"`.

**Supuesto:** la aplicación solo recibe tráfico a través de Vercel. Si algún día se sirve detrás de otro proxy, o expuesta directamente, `x-forwarded-for` lo escribe el cliente y el límite por IP se puede evadir cambiando esa cabecera. Antes de cambiar de borde hay que revisar esta función.

## Bloqueo por IP compartida

- `system.api_auth_guard` se consulta **antes** de buscar la llave. Tras 60 autenticaciones fallidas en un minuto desde una IP, toda solicitud desde esa IP recibe `429` hasta el minuto siguiente, **también las que traen una llave válida**.
- Integraciones detrás de la misma salida (NAT, proxy corporativo, otra integración mal configurada) se afectan entre sí.
- Sin IP resoluble, todas las solicitudes caen en el cubo de `"unknown"`: un cliente que falla mucho bloquea a todos los que tampoco traen IP. Con Vercel delante no debería ocurrir; si aparece, revisar el borde.
- Los límites no cambian: 60 fallos por minuto por IP y 120 solicitudes por minuto por llave, con ventana fija por minuto de reloj.

## Si un comercio reporta `429` con una llave válida

1. Confirmar que no pasa de 120 solicitudes por minuto con esa llave.
2. Si no, lo más probable es que su IP de salida esté acumulando fallos de otra fuente. El bloqueo dura como máximo hasta el siguiente minuto.
