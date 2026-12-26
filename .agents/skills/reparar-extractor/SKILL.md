---
name: reparar-extractor
description: Cómo reparar un extractor desactualizado o sin data en open-extract y recuperar su serie histórica validada contra la fuente oficial. Usar al trabajar en cualquier país pendiente de docs/estado-extractores.md.
---

# Reparar un extractor

**Objetivo:** reparar un extractor desactualizado o sin data (pendiente en `docs/estado-extractores.md` o el que indique el usuario) y recuperar su serie completa, validada contra la fuente oficial.

`tesla-data` es solo referencia histórica de lectura (para backfill inicial y validar meses previos); no se modifica ni se abren PRs allí.

## 1. Diagnóstico

- Revisar qué meses existen (histórico en `tesla-data` y lo ya cargado en producción) vs. el último mes publicado en la fuente, detectando huecos.
- Probar `download()` para los meses faltantes.
- Si devuelve `null` o falla, inspeccionar qué cambió en la fuente (HTML o selectores, texto de botones, nombre de archivo, listado truncado a meses recientes, inestabilidad del sitio).

## 2. Criterios de reparación

- Arreglar `download()` para que funcione con el último mes y, si es posible, con cualquier fecha histórica.
- Si el período aún no está publicado, debe devolver `null`, no fallar.
- Si el sitio es inestable: usar User-Agent de navegador, reintentos y verificar que el archivo llegó completo.
- Si el extractor estaba deshabilitado o sin tablas en PostgreSQL, habilitarlo y agregar su migración SQL.

## 3. Validación

**Archivos crudos (`download`):**
- Si la fuente permite re-descargar meses ya existentes, deben quedar idénticos byte a byte.
- Cada archivo nuevo debe indicar en su contenido el mes y año correctos, mantener el mismo tipo y estructura que los anteriores, y no estar duplicado (hash distinto).
- El mes siguiente al último publicado debe devolver `null`.

**Transformación (`transform`):**
- Reindexar en local y verificar que los meses históricos coinciden exactamente con las cifras previas de `tesla-data`.
- Para los meses nuevos, leer el archivo crudo con una herramienta independiente en Python (`pdftotext`, `openpyxl`, `xlrd`) y comparar fila a fila contra PostgreSQL, cuadrando totales y subtotales de la fuente.
- Si hay diferencias (filas perdidas, filas basura, cambio de formato), arreglar `transform` sin alterar los meses que ya estaban bien.

## 4. Aprobación y cierre

- **Antes de cambiar código o cargar data:** reportar al usuario qué falta, qué falla y la propuesta, y esperar aprobación.
- **PR:** rama nueva desde `main` en `open-extract` con el fix, la migración (si aplica), los números de la validación y la fila del país actualizada en `docs/estado-extractores.md`. No mergear sin autorización.
- **Post-merge:** cargar el histórico y los meses nuevos en producción, y verificar conteos y último mes en PostgreSQL.

## Reglas

- Conservar las cifras exactas publicadas por la fuente.
- Documentar los hallazgos no corregidos en `docs/estado-extractores.md` (o en comentarios del extractor).
