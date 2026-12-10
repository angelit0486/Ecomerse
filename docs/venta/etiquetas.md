# Etiquetas con código de barras

Desde la ficha de un producto, **Imprimir etiquetas** abre una hoja lista para imprimir con una
etiqueta por presentación que tenga código de barras. El enlace solo aparece si al menos una
presentación tiene código, y la página pide el permiso de ver productos (`products.read`).

## Qué se imprime

Cada etiqueta lleva el nombre del producto y de la presentación, el SKU, el precio y el código de
barras con su número debajo. El código sale del campo «Código de barras» de cada presentación (el
mismo que se edita en la ficha o se carga por importación); la plataforma no genera ni asigna
códigos.

- **EAN-13**: si el código tiene 13 dígitos y su dígito verificador es correcto.
- **Code 128**: cualquier otro código válido (de 4 a 32 letras, dígitos o guiones).

Las presentaciones sin código, o con uno que no se puede dibujar, aparecen en una lista aparte
(«N presentaciones sin código de barras») con un enlace a la ficha para agregarlo.

## Formatos y límites

| Formato | Tamaño                            |
| ------- | --------------------------------- |
| Rollo   | 50 × 25 mm, una etiqueta por fila |
| Hoja A4 | 3 × 8 etiquetas de 70 × 37 mm     |

- De 1 a 50 copias por presentación (un valor fuera de rango vuelve a 1).
- Máximo 240 etiquetas por impresión; si se pasa, la página lo dice y no imprime.
- El botón **Imprimir** usa la impresión del navegador: al imprimir se ocultan el menú, el
  formulario y las listas. No se genera PDF; si hace falta uno, se elige «Guardar como PDF» en el
  diálogo del navegador.
- Imprime al 100 % (sin «ajustar a la página») para que las medidas coincidan con el papel.

## Lo que no hace

- No lee códigos: escanearlos requiere un lector de códigos de barras del propietario.
- No imprime etiquetas de varios productos a la vez.
- No cambia inventario, precios ni códigos.
