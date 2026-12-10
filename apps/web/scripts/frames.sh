#!/bin/bash
# Сверка пульта со всеми кадрами макета «Стекла» одним прогоном: расхождение по кадру — и не выросло ли оно
# против записанного (10.12, срез 2). Упавший кадр — «ВЫШЕ»: смотреть снимки m-<кадр>.png и w-<кадр>.png глазами.
# Снимок пульта должен получиться свежим — нет нового, скрипт останавливается (10.12: адрес без хоста дал «норму»
# по вчерашним снимкам).
#
#   apps/web/scripts/frames.sh                 все кадры
#   apps/web/scripts/frames.sh g7 gm3          выбранные
#
# Нужны запущенные: макет — node docs/design/v2/mockups/serve.mjs 8892; пульт — npm run web.
# Кадры g* в галерее всегда в палитре «Небо» (t-* — в своей): пульт открывается с palette=sky.
# Снимки кадров — m-<кадр>.png (макет) и w-<кадр>.png (пульт) — в $PERIMETER_STAND (по умолчанию ~/.cache/tmp/perimeter-stand).
#
# Чему равно расхождение у принятых кадров (это не ошибка вёрстки, а разница содержания):
#   g2   0,9 %  — на кадре «редизайн клиента» без карточки разрешения; в пульте спокойная лента только у другой
#                сессии («стенд ленты») — расходятся заголовок и строки списка
#   g5   1,4 %  — счётчики сессий посчитаны из списка, а не написаны как на кадре
#   g8   4,3 %  — в поиске живые результаты подставного корпуса (и время поиска — другое на каждом прогоне)
#   g10–13 ~0,5 % — в сайдбаре на один раздел больше («Голос»), строки ниже сдвинуты
#   gm1  4,2 %  — на телефоне другой набор строк (живой список)
#   gm2  20 %   — на телефоне другая сессия (та, где есть карточка разрешения)
#   t-beta 0,03 % — светофоры окна и дуга кольца контекста (в галерее у всех кадров один id="rg")
# кадр|тема|ширина|высота|сдвиг|адрес на пульте|было (%)
ROWS=(
  "t-beta|dark|1440|900||/?theme=dark|0.05"
  "g2|dark|1440|900||/?view=session&id=stand&edit=1&palette=sky|0.95"
  "g3|dark|1440|900||/?view=new&palette=sky|0.80"
  "g4|dark|1440|900||/?view=session&id=ports&popover=env&palette=sky|0.45"
  "g4b|dark|1440|900||/?moved=1&palette=sky|0.25"
  "g5|dark|1440|900||/?view=settings&section=envs&palette=sky|1.55"
  "g6|dark|1440|900||/?view=settings&section=appearance&palette=sky|0.70"
  "g7|dark|1440|900||/?view=tasks&palette=sky|0.45"
  "g7b|dark|1440|900||/?view=tasks&dialog=1&palette=sky|0.55"
  "g8|dark|1440|900||/?view=search&palette=sky|4.80"
  "g9|dark|1440|900||/?view=kb&palette=sky|0.25"
  "g10|dark|1440|900||/?view=settings&section=accounts&palette=sky|0.70"
  "g11|dark|1440|900||/?view=settings&section=access&palette=sky|0.70"
  "g12|dark|1440|900||/?view=settings&section=archive&palette=sky|0.70"
  "g13|dark|1440|900||/?view=settings&section=status&palette=sky|0.70"
  "gm1|dark|390|866|0,22|/?ptab=s&chrome=1&palette=sky|4.60"
  "gm2|dark|390|866|0,22|/?view=session&id=deploy-vps&ptab=f&chrome=1&palette=sky|20.2"
  "gm3|dark|390|866|0,22|/?ptab=m&chrome=1&palette=sky|1.20"
)
set -uo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
S=${PERIMETER_STAND:-$HOME/.cache/tmp/perimeter-stand}
WEB=${E2E_URL:-http://127.0.0.1:5174}

only=("$@")
printf '%-7s %-5s %-9s %8s %8s  %s\n' кадр тема размер было стало итог
bad=0
for row in "${ROWS[@]}"; do
  IFS='|' read -r frame theme w h shift url base <<< "$row"
  if [ ${#only[@]} -gt 0 ] && ! printf '%s\n' "${only[@]}" | grep -qx "$frame"; then continue; fi
  out=$(SHIFT="$shift" "$HERE/stand.sh" "$frame" "$WEB$url" "$theme" "$w" "$h" 2>&1)
  line=$(printf '%s\n' "$out" | grep -m1 '^различаются' || true)
  if [ -z "$line" ]; then
    printf '%-7s %-5s %-9s %8s %8s  %s\n' "$frame" "$theme" "${w}x${h}" "$base" — «не снялось»; printf '%s\n' "$out" | head -3; bad=1; continue
  fi
  now=$(printf '%s' "$line" | sed -E 's/.*\(([0-9.]+) %\).*/\1/')
  # запас 0,15 п.п. — сглаживание шрифтов от прогона к прогону
  if awk -v a="$base" -v b="$now" 'BEGIN { exit (b > a + 0.15) }'; then verdict=ок; else verdict='ВЫШЕ — смотреть'; bad=1; fi
  printf '%-7s %-5s %-9s %8s %8s  %s\n' "$frame" "$theme" "${w}x${h}" "$base" "$now" "$verdict"
done
exit $bad
