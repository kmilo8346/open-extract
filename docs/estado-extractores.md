# Estado de los extractores

**Listo:** extractor reparado y validado, con data hasta el último mes publicado.
Cómo reparar: `.agents/skills/reparar-extractor/SKILL.md`.

| País          | Fuente                                                             | Estado    | Último mes en tesla-data | PRs / notas                                                                             |
| ------------- | ------------------------------------------------------------------ | --------- | ------------------------ | --------------------------------------------------------------------------------------- |
| Alemania      | kba                                                                | Listo     | 2026-10                  | extractors #3, data #9                                                                  |
| Australia     | thedriven                                                          | Listo     | 2026-11                  | reemplaza `electricvehiclecouncil`; 2024-01..2026-11 (35 meses, 4 tablas: marca, modelo 2025+, grupo 2026+, totales FCAI+EVC); 2024 sin tabla de modelos en la fuente; aviso en Sep–Nov 2026 por desfase en suma de The Driven |
| Austria       | statistik_provisional, statistik_total                             | Pendiente | 2025-04 / 2025-03        |                                                                                         |
| Bélgica       | febiac                                                             | Listo     | 2026-10                  | extractors #1, data #1                                                                  |
| Chequia       | sdacia                                                             | Listo     | 2026-10                  | data #2, #3                                                                             |
| Chile         | anac_informe_automotor                                             | Listo     | 2026-11                  | 2023-01..2026-11 (47 meses, 3.292 filas); pendiente futuro: `anac_informe_bajas_emisiones` |
| China         | cpca_monthly_analysis                                              | Listo     | 2026-11                  | reemplaza `cnev_*`; 2023-01..2026-11 (47 meses, 4 tablas); pendiente futuro: comunicado previo CPCA (días 2–4) |
| Corea del Sur | kaida                                                              | Listo     | 2026-10                  | data #7                                                                                 |
| Dinamarca     | mobility                                                           | Pendiente | 2025-03                  | diagnóstico inicial: extractor roto                                                     |
| España        | anfac                                                              | Listo     | 2026-10                  | extractors #5, data #11                                                                 |
| Europa        | acea                                                               | Listo     | 2026-10                  | jul-2026 no publicado por ACEA                                                          |
| Finlandia     | aut                                                                | Pendiente | 2025-04                  |                                                                                         |
| Francia       | pfa, pfa_brand                                                     | Listo     | 2026-10                  | extractors #4, data #10                                                                 |
| Grecia        | seaa                                                               | Listo     | 2026-10                  | data #4                                                                                 |
| Holanda       | bovag                                                              | Listo     | 2026-11                  | extractors #7, data #12; migrado a `/cijfers/verkoopcijfers-personenautos` (PDFs 2026+) |
| Hong Kong     | hkevdb                                                             | Listo     | 2026-10                  | data #5                                                                                 |
| Irlanda       | beepbeep                                                           | Pendiente | 2025-04                  |                                                                                         |
| Islandia      | samgongustofa                                                      | Pendiente | 2025-03                  |                                                                                         |
| Israel        | car_importers_evs                                                  | Listo     | 2026-10                  | extractors #8, data #13; meses de años anteriores (salvo diciembre) se descargan a mano |
| Italia        | unrae, unrae_brand                                                 | Listo     | 2026-11                  | paginación por tag anual + fallback listado general; `unrae_brand` soporta 6 cols (ene-2026+) |
| Japón         | jaia                                                               | Listo     | 2026-10                  | data #6                                                                                 |
| Luxemburgo    | lustat                                                             | Pendiente | 2025-03                  | diagnóstico inicial: extractor roto                                                     |
| Malasia       | datagov                                                            | Pendiente | 2025-03                  |                                                                                         |
| Noruega       | ofv, ofv_api                                                       | Listo     | 2026-10                  | ofv deshabilitado (Power BI hasta 2026-08); data #15                                    |
| Nueva Zelanda | mia, mia_model, mia_model_v2                                       | Pendiente | 2025-03                  |                                                                                         |
| Polonia       | pzpm                                                               | Pendiente | 2025-03                  | diagnóstico inicial: cambió el HTML                                                     |
| Portugal      | autoinforma                                                        | Pendiente | 2025-04                  |                                                                                         |
| Reino Unido   | smmt, smmt_model                                                   | Listo     | 2026-11                  | smmt: #12/#17; smmt_model: #14/#19 (completo 2025-04..2026-11 desde notas mensuales)     |
| Rumania       | apia                                                               | Pendiente | 2025-03                  |                                                                                         |
| Singapur      | lta                                                                | Pendiente | 2025-03                  |                                                                                         |
| Suecia        | mobilitysweden                                                     | Listo     | 2026-10                  | extractors #11, data #16                                                                |
| Suiza         | autoswiss                                                          | Listo     | 2026-10                  | extractors #9, data #14                                                                 |
| Tailandia     | evchu                                                              | Listo     | 2026-11                  | reemplaza `autolifethailand` (sin OpenAI/OCR); 2021-01..2026-11 (71 meses, 2.917 filas por modelo + 23 totales mensuales 2025-01..2026-11) |
| Turquía       | osd                                                                | Listo     | 2026-10                  | extractors #2, data #8                                                                  |
| USA           | motor_intelligence                                                 | Pendiente | 2025-04                  |                                                                                         |
