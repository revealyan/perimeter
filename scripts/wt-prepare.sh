#!/bin/sh
# Подготовить worktree воркера (.perimeter/wt/<id>) к работе — запускать ИЗ worktree: sh scripts/wt-prepare.sh
#
# node_modules в worktree — папка с симлинками на основное дерево (зависимости там уже стоят), а workspace-пакеты
# @perimeter/* — те же симлинки, что в основном дереве: их цели относительные (../../packages/<имя>), и из worktree
# они смотрят на КОПИИ воркера. Иначе tsx и живые прогоны (e2e-скрипты, стенды) тянули бы хаб и движок основного
# дерева, пока воркер правит свои; typecheck и vitest смотрят на свои и так (paths в tsconfig, alias в vitest).
# Повторный запуск безвреден: существующие записи не трогает.
set -eu
wt=$(git rev-parse --show-toplevel)
root=$(git worktree list --porcelain | sed -n '1s/^worktree //p')
if [ "$wt" = "$root" ]; then echo "это основное дерево — не нужно" >&2; exit 0; fi

for d in . apps/desktop apps/web packages/supervisor packages/engine packages/hub packages/engine-host packages/protocol; do
  src="$root/$d/node_modules"
  [ -d "$src" ] || continue
  dst="$wt/$d/node_modules"
  # прежний симлинк на всё дерево основного — заменяем (иначе пакеты @perimeter/* смотрели бы мимо воркера)
  if [ -L "$dst" ]; then rm -f "$dst"; fi
  mkdir -p "$dst"
  for e in "$src"/* "$src"/.[!.]* "$src"/..?*; do
    n=$(basename "$e")
    { [ -e "$e" ] || [ -L "$e" ]; } || continue
    [ "$n" = ".package-lock.json" ] && continue
    { [ -e "$dst/$n" ] || [ -L "$dst/$n" ]; } && continue
    if [ "$n" = "@perimeter" ]; then
      mkdir -p "$dst/$n"
      for p in "$e"/*; do
        q="$dst/$n/$(basename "$p")"
        { [ -e "$q" ] || [ -L "$q" ]; } || cp -a "$p" "$q"
      done
    else
      ln -s "$e" "$dst/$n"
    fi
  done
done
echo "node_modules готовы: $wt (зависимости — из $root, пакеты @perimeter/* — копии worktree)"
