# Review Guidelines

## Extractores: informar todo, nunca fallar en silencio

Regla general: **un extractor debe informar cualquier cosa que no esté bien.**
Nunca debe fallar en silencio ni decir "no hay datos" cuando en realidad es un
error.

### Por qué

Los extractores se monitorean y corrigen de forma automatizada. Un problema
informado (warning o error) se puede detectar, analizar y arreglar
automáticamente. Un problema silencioso produce datos incompletos o faltantes
que nadie nota.

### Niveles

- **Error fatal (lanzar excepción):** el resultado no es confiable.
  Ej.: cambió la estructura del HTML/PDF, no se encuentra el archivo dentro de
  una página que sí existe, archivo inválido, filas con datos en formato
  inesperado, totales que no cuadran, `transform` vacío teniendo archivo fuente.
- **Warning (log explícito):** el resultado es usable pero hay algo anómalo.
  Ej.: un reintento fue necesario, una columna opcional no vino, un valor
  atípico pero válido.
- **Sin datos (`null`):** solo cuando la fuente realmente todavía no publicó el
  período. Nunca usar `null` para tapar un error.
