#!/bin/bash
# Снимки кадров G «Стекло»: shoot.sh <round> [id ...]; по умолчанию все (g1 — тёмная, g1l — светлая, остальные — обе)
R=${1:-r1}; shift || true
OUT=~/.cache/tmp/d3g/shots/$R; mkdir -p "$OUT"
BASE=http://127.0.0.1:8892/d3-glass/index.html
shotp(){ (npx tsx docs/design/v2/mockups/d3-glass/_src/shot.mts "$BASE?only=$1&theme=$2&zoom=1" "$OUT/${1}${2/dk/d}.webp" 390 844 2>&1 | grep -v '^снимок' | grep -v '^$' || true); }
shot(){ (npx tsx docs/design/v2/mockups/d3-glass/_src/shot.mts "$BASE?only=$1&theme=$2&zoom=1" "$OUT/${1}${2/dk/d}.webp" 1440 900 2>&1 | grep -v '^снимок' | grep -v '^$' || true); }
for id in ${*:-g1 g1l g2 g3 g4 g4b g5 g6 g7 g7b g8 g9 g10 g11 g12 g13 gm1 gm2 gm3 t0 t-beta t-mint t-violet t-sunset t-rose t-lime t-graphite t-betal t-mintl t-sunsetl}; do
  case $id in gm*) shotp $id dark; shotp $id light;;
  g1|t0|t-beta|t-mint|t-violet|t-sunset|t-rose|t-lime|t-graphite) shot $id dark;; g1l|t-betal|t-mintl|t-sunsetl) shot $id light;; *) shot $id dark; shot $id light;; esac
done
ls -la "$OUT" | awk '{print $5, $9}' | column -t
