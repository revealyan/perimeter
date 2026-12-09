#!/bin/bash
# Снимки кадров D «Смесь»: shoot.sh <round> [id ...]; по умолчанию — все кадры, светлая тема (+ d1d, m1d — тёмная, m1 — обе)
R=${1:-r1}; shift || true
OUT=~/.cache/tmp/dmix/shots/$R; mkdir -p "$OUT"
BASE=http://127.0.0.1:8893/d-mix/index.html
shot(){ # id theme w h
  (cd /home/perimeter/projects/perimeter && SHOT_FORMAT=webp npx tsx packages/supervisor/scripts/html-shot.ts "$BASE?only=$1&theme=$2&zoom=1" "$OUT/${1}${2/dk/d}.webp" "$3" "$4" 2>&1 | grep -v '^снимок' | grep -v '^$' || true)
}
ids="${*:-d1 d1d d1b d2 d3 d3b d4 d4b d5 d6 d7a d7b d8 m1 m2 m3 m4 m5 m6 m1d}"
for id in $ids; do
  case $id in
    m*) shot $id light 390 844; [ "$id" = m1 ] && shot m1 dark 390 844 ;;
    *)  shot $id light 1440 900; [ "$id" != d1 ] && [ "$id" != d1d ] && shot $id dark 1440 900 ;;
  esac
done
ls -la "$OUT" | awk '{print $5, $9}' | column -t
