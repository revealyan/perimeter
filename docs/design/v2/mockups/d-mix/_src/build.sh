#!/bin/bash
# Сборка D «Смесь»: mix.css из частей, index.html из модулей
set -e
D=/home/perimeter/projects/perimeter/.perimeter/wt/c83afdb9/docs/design/v2/mockups/d-mix
cat parts/10-tokens.css parts/15-icons.css parts/20-frame.css parts/30-feed.css parts/40-panels.css parts/50-tasks-search.css parts/60-settings.css parts/70-phone.css > "$D/mix.css"
node build.mjs "$D/index.html"
wc -c "$D/mix.css" "$D/index.html"
