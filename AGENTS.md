# Agent Guidelines

## Extractores: informar todo, nunca fallar en silencio

Al crear o modificar un extractor, **debe informar cualquier cosa que no esté
bien.** Nunca fallar en silencio ni devolver "no hay datos" cuando en realidad
es un error.

Los extractores se monitorean y corrigen de forma automatizada: un warning o
error informado permite detectar y arreglar el problema automáticamente; un
fallo silencioso deja datos faltantes que nadie nota.

Niveles:

- **Error fatal (lanzar excepción):** el resultado no es confiable (cambio de
  estructura de la fuente, archivo inválido, datos con formato inesperado,
  totales que no cuadran, `transform` vacío teniendo archivo fuente).
- **Warning (log explícito):** el resultado es usable pero hay algo anómalo.
- **Sin datos (`null`):** solo si la fuente aún no publicó el período.

Todo mensaje debe incluir extractor, período (`year-month`), URL o archivo y el
valor problemático. Evitar `catch` vacíos y `return null`/`[]`/`break` ante
casos inesperados. Si la fuente publica totales, validar que la suma cuadre.
