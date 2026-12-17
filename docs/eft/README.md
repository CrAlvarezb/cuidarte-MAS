# Iteración EFT (examen transversal ISY1102) · Cuidarte+ v2.0

Nueva iteración del control de calidad, seguridad y cumplimiento normativo frente al **ERS v2.0**.
La versión entregada para el examen se evaluó tal como viene: no se modificó el código de la aplicación.

| Qué | Dónde |
|---|---|
| Informe del encargo | `Informe_EFT_CuidarteMAS.pdf` |
| Presentación (10 min, 3 integrantes) | `Presentacion_EFT_CuidarteMAS.pptx` |
| Guía de defensa | `Guia_defensa_EFT_CuidarteMAS.pdf` |
| 56 casos del ERS v2.0 (API, roles, seguridad, normativos) | `tests/api/eft.test.mjs` |
| 7 casos de rendimiento y 200 usuarios concurrentes | `tests/api/eft-performance.test.mjs` |
| 10 casos de interfaz (axe-core, compatibilidad, flujos) | `docs/eft/ui_tests.py` |
| Iteración completa con un comando | `docs/eft/ejecutar_iteracion.sh` |
| Análisis estático | `sonar-project.properties` |

```bash
docker compose up -d          # frontend :3333 · API :4444/docs · PostgreSQL :15442
cd tests && npm run test:eft && npm run test:eft-performance
```

Resultado (17-12-2026): 74 casos nuevos, 34 aprobados, 39 fallidos y 1 parcial; 14 de 49 requisitos del
ERS v2.0 cumplidos; 28 incidentes (5 críticos). La regresión de la EP5 da 29/45, igual que antes.
Las suites EFT se ejecutan en cada push dentro de `ci.yml`.
