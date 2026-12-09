#!/bin/bash
# Снимки кадров D2 «Парящая колонка»: shoot.sh <round> [id ...]; по умолчанию — все кадры в двух темах (e1 — светлая, e1d — тёмная)
R=${1:-r1}; shift || true
OUT=~/.cache/tmp/d2f/shots/$R; mkdir -p "$OUT"
BASE=http://127.0.0.1:8892/d2-float/index.html
shot(){ # id theme w h
  (cd /home/perimeter/projects/perimeter && npx tsx docs/design/v2/mockups/d2-float/_src/shot.mts "$BASE?only=$1&theme=$2&zoom=1" "$OUT/${1}${2/dk/d}.webp" "$3" "$4" 2>&1 | grep -v '^снимок' | grep -v '^$' || true)
}
ids="${*:-e1 e1d e2 e3 e4 e5 e9 e10 e5b e6 e6b e7 e8 em1 em2}"
for id in $ids; do
  case $id in
    em*) shot $id light 390 844; shot $id dark 390 844 ;;
    e4) shot $id light 1280 800; shot $id dark 1280 800 ;;
    *) shot $id light 1440 900; [ "$id" != e1 ] && [ "$id" != e1d ] && shot $id dark 1440 900 ;;
  esac
done
ls -la "$OUT" | awk '{print $5, $9}' | column -t
