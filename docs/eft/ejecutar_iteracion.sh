#!/usr/bin/env bash
# Iteración EFT de Cuidarte+ (ISY1102): ejecuta de una vez todas las pruebas automatizadas
# sobre un entorno limpio levantado con docker compose (guía "Levantamiento de imágenes en docker").
# Uso: bash ejecutar_iteracion.sh [--sin-reset]
set -euo pipefail
EFT="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$EFT/../.." && pwd)"
OUT="$EFT/evidencia/pruebas"
mkdir -p "$OUT"

if [[ "${1:-}" != "--sin-reset" ]]; then
  echo "== Entorno limpio: docker compose down -v && docker compose up -d"
  (cd "$REPO" && docker compose down -v >/dev/null 2>&1 || true)
  (cd "$REPO" && docker compose up -d)
fi
printf "Esperando la API"
for _ in $(seq 1 60); do curl -fs -o /dev/null http://localhost:4444/ && break; printf "."; sleep 2; done; echo " ✔"

cd "$REPO/tests"
for suite in functional security performance eft eft-performance; do
  echo "== Suite $suite"
  start=$(date +%s.%N)
  node --test --test-reporter=spec --test-reporter-destination="$OUT/$suite.txt" \
       --test-reporter=junit --test-reporter-destination="$OUT/$suite.xml" "api/$suite.test.mjs" || true
  echo "$(date +%s.%N) - $start" | bc > "$OUT/$suite.time"
  grep -E "^ℹ (tests|pass|fail)" "$OUT/$suite.txt" | tr '\n' ' '; echo
done

echo "== Lighthouse móvil (NFR-PERF-2)"
CHROME_PATH="${CHROME_PATH:-$(ls -d ~/.cache/ms-playwright/chromium-*/chrome-linux*/chrome | tail -1)}" \
  ${LIGHTHOUSE_BIN:-npx -y lighthouse@12} http://localhost:3333/login --quiet --chrome-flags="--headless=new --no-sandbox" \
  --form-factor=mobile --output=json --output=html --output-path="$EFT/evidencia/lighthouse-mobile" --locale=es || true

echo "== Interfaz: accesibilidad, compatibilidad y flujos (Playwright + axe-core)"
AXE="${AXE_PATH:-$(node -p "require.resolve('axe-core/axe.min.js')" 2>/dev/null || true)}"
python3 "$EFT/ui_tests.py" "$AXE" || true
date '+%d-%m-%Y %H:%M' > "$EFT/evidencia/fecha.txt"
echo "Listo: resultados en $OUT y $EFT/evidencia"
