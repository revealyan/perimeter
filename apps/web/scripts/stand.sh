#!/bin/bash
# Сверка кадра макета «Стекла» с состоянием пульта: снимок того и другого одним Chromium, попиксельное сравнение.
#   apps/web/scripts/stand.sh <кадр> <адрес пульта с параметрами> [тема=dark] [ширина=1440] [высота=900]
# Нужны запущенные: макет — node docs/design/v2/mockups/serve.mjs 8892; пульт — npm run web.
# Кадры g* в галерее всегда в палитре «Небо» (кадры t-* — в своей): пульт для сверки открывай с &palette=sky.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
S=${PERIMETER_STAND:-$HOME/.cache/tmp/perimeter-stand}; mkdir -p "$S"
frame=$1; url=$2; theme=${3:-dark}; w=${4:-1440}; h=${5:-900}
printf 'await document.fonts.ready; await sleep(150);\n' > "$S/fonts.js"
# ошибки сценария — на экран, строка «снимок: …» — нет
shot() { (cd "$ROOT" && npx tsx packages/supervisor/scripts/ui-shot.ts "$1" "$S/fonts.js" "$2" "$w" "$h" 2>&1 | grep -v '^снимок' || true); }
shot "http://127.0.0.1:8892/d3-glass/index.html?only=$frame&theme=$theme&zoom=1" "$S/m-$frame.png"
shot "$url" "$S/w-$frame.png"
# SHIFT="0,22" — кадр A стоит со сдвигом (галерея опускает рамку телефона на 22 px)
(cd "$ROOT" && npx tsx apps/web/scripts/imgdiff.mts "$S/m-$frame.png" "$S/w-$frame.png" ${SHIFT:+--shift "$SHIFT"} | head -16)
