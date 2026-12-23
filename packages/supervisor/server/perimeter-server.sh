#!/bin/sh
# Установщик supervisor'а perimeter на сервере (АДР 004). Его кладёт и запускает приложение по ssh:
#   sh perimeter-server.sh status   [пользователь] [порт]          — что стоит (строки ключ=значение)
#   sh perimeter-server.sh install  <папка сборки> <пользователь> <порт> — поставить версию из папки, переключить службу
#   sh perimeter-server.sh rollback [пользователь] [порт]          — вернуть прошлую версию (previous)
#   sh perimeter-server.sh uninstall-plan [пользователь] [порт] [ключ приложения] — что уйдёт с сервера и сколько весит (только читает)
#   sh perimeter-server.sh uninstall <проекты 0|1> <claude 0|1> <docker 0|1> <сухой 0|1> <ключ|-> [пользователь] [порт] — убрать Perimeter с сервера
#   sh perimeter-server.sh public <домен|off> [пользователь] [порт] — публичный адрес (23.12): Caddy с TLS, наружу только /hooks/* → слушатель вебхуков supervisor'а; off — снять
#   sh perimeter-server.sh caddyfile <домен> <порт слушателя> — только печатает Caddyfile публичного адреса (стенд)
# Под root — системная служба perimeter с User=<пользователь> (нет такого — создаётся; пусто — берётся из юнита);
# не под root — служба systemd самого пользователя (переживает выход из ssh только с linger). Root службой не бывает.
# Раскладка у пользователя службы, ~/.perimeter/server/:
#   <версия>/  supervisor.mjs, start.sh, node → ../runtime/node-v<N>-linux-<arch>, node_modules (Claude Code, node-pty)
#   runtime/   свой Node с nodejs.org (sha256 сверяется с закреплённым в сборке)
#   current → <версия>, previous → <версия> (откат)
#   caddy/ Caddy (бинарь) и caddy-data/ (сертификаты), Caddyfile, public.env — публичный адрес (public)
# Вывод — строки по-русски для окна приложения; «ОШИБКА: …» — причина отказа (код выхода не 0).
set -eu

UNIT=perimeter
# публичный адрес (23.12): служба Caddy перед слушателем вебхуков supervisor'а
CADDY_UNIT=perimeter-caddy
# закреплённый Caddy — как в установщике v2 (deploy/v2/caddy.json: версия и sha256 архива linux_amd64 из официального релиза)
CADDY_VERSION=2.11.9
CADDY_SHA256=5b8cb7faf8726a2028ad96a66e54e6e81e8f361bc6175e5d22bbd997cc5177fb
# порт слушателя вебхуков supervisor'а (PERIMETER_HOOKS_PORT; занят — следующий свободный)
HOOKS_PORT_DEFAULT=8797
BUSY_STATES='creating initializing working waiting_permission waiting_input'

log() { printf '%s\n' "$*"; }
fail() { printf 'ОШИБКА: %s\n' "$*"; exit 1; }

# MODE (system|user), SVC, SVC_HOME, BASE, UNIT_FILE — по аргументу и тому, кто запустил скрипт
setup() {
  if [ "$(id -u)" = 0 ]; then
    MODE=system
    UNIT_FILE=/etc/systemd/system/$UNIT.service
    SVC=${1:-}
    if [ -z "$SVC" ] && [ -f "$UNIT_FILE" ]; then SVC=$(sed -n 's/^User=//p' "$UNIT_FILE" | head -n 1); fi
  else
    MODE=user
    SVC=$(id -un)
    if [ -n "${1:-}" ] && [ "$1" != "$SVC" ]; then
      fail "вход не под root: служба работает только под $SVC, а не под $1"
    fi
    UNIT_FILE=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT.service
    # в ssh-команде без сеанса systemd переменной может не быть
    if [ -z "${XDG_RUNTIME_DIR:-}" ]; then XDG_RUNTIME_DIR=/run/user/$(id -u); export XDG_RUNTIME_DIR; fi
  fi
  CADDY_UNIT_FILE=$(dirname "$UNIT_FILE")/$CADDY_UNIT.service
  SVC_HOME=
  if [ -n "$SVC" ]; then SVC_HOME=$(getent passwd "$SVC" | cut -d: -f6 || true); fi
  # только для проверок скрипта (временная домашняя папка): приложение и ssh-сеанс эту переменную не задают
  if [ -n "${PERIMETER_SVC_HOME:-}" ]; then SVC_HOME=$PERIMETER_SVC_HOME; fi
  BASE=
  if [ -n "$SVC_HOME" ]; then BASE=$SVC_HOME/.perimeter/server; fi
}

sysd() {
  if [ "$MODE" = system ]; then systemctl "$@"; else systemctl --user "$@"; fi
}

# команда от имени пользователя службы (под root — через runuser, иначе как есть)
as_svc() {
  if [ "$MODE" = system ]; then
    command -v runuser >/dev/null 2>&1 || fail "нет runuser (util-linux) — не могу действовать от имени $SVC"
    runuser -u "$SVC" -- "$@"
  else
    "$@"
  fi
}

detect_arch() {
  case $(uname -m) in
    x86_64 | amd64) ARCH=x64 ;;
    aarch64 | arm64) ARCH=arm64 ;;
    *) fail "архитектура $(uname -m) не поддерживается (нужна x86_64 или aarch64)" ;;
  esac
}

fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else fail "нет ни curl, ни wget — не на чем скачать $1"
  fi
}

# любой Node с WebSocket (22+) для проверки: свой текущей версии, свой любой, системный
any_node() {
  for n in "$BASE/current/node/bin/node" "$BASE"/runtime/*/bin/node "$(command -v node 2>/dev/null || true)"; do
    if [ -n "$n" ] && [ -x "$n" ]; then printf '%s\n' "$n"; return 0; fi
  done
  return 1
}

# кто отвечает на 127.0.0.1:<порт> (cmd:hello): строка 1 — версия supervisor'а, строка 2 — сколько сессий в работе
hello() {
  [ -n "$1" ] && [ -x "$1" ] || return 1
  "$1" -e '
    const ws = new WebSocket("ws://127.0.0.1:" + process.argv[1]);
    const busyStates = process.argv[2].split(" ");
    const t = setTimeout(() => process.exit(2), 3000);
    ws.onopen = () => ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: "install-check", type: "cmd:hello", lastSeq: {} }));
    ws.onmessage = (e) => {
      let f;
      try { f = JSON.parse(String(e.data)); } catch { return; }
      if (f.type !== "event:hello") return;
      const busy = (f.sessions || []).filter((s) => busyStates.includes(s.state)).length;
      console.log(f.server.version + "\n" + busy);
      clearTimeout(t);
      ws.close();
      process.exit(0);
    };
    ws.onerror = () => process.exit(1);
  ' "$2" "$BUSY_STATES" </dev/null 2>/dev/null
}

# ждать до 30 с, пока на порту не ответит supervisor нужной версии (пусто — любой)
wait_version() {
  i=0
  while [ "$i" -lt 60 ]; do
    i=$((i + 1))
    sleep 0.5
    got=$(hello "$1" "$2" | sed -n 1p || true)
    if [ -n "$got" ]; then
      if [ -z "$3" ] || [ "$got" = "$3" ]; then return 0; fi
    fi
  done
  return 1
}

journal_tail() {
  if [ "$MODE" = system ]; then journalctl -u "$UNIT" -n 15 --no-pager -o cat </dev/null 2>/dev/null || true
  else journalctl --user -u "$UNIT" -n 15 --no-pager -o cat </dev/null 2>/dev/null || true
  fi
}

# current → $1, previous → $2 (пусто — убрать previous)
link_to() {
  ln -sfn "$1" "$BASE/current.new"
  mv -Tf "$BASE/current.new" "$BASE/current"
  if [ -n "${2:-}" ]; then
    ln -sfn "$2" "$BASE/previous.new"
    mv -Tf "$BASE/previous.new" "$BASE/previous"
  else
    rm -f "$BASE/previous"
  fi
  if [ "$MODE" = system ]; then
    chown -h "$SVC:" "$BASE/current"
    if [ -L "$BASE/previous" ]; then chown -h "$SVC:" "$BASE/previous"; fi
  fi
}

# не поднявшаяся версия (если на неё уже ничто не ссылается) — прочь: 400 МБ на диске
drop_failed() {
  if [ "$(readlink "$BASE/current" 2>/dev/null || true)" != "$1" ] && [ "$(readlink "$BASE/previous" 2>/dev/null || true)" != "$1" ]; then
    rm -rf "${BASE:?}/$1"
    log "неудачная версия $1 удалена"
  fi
}

# одна установка за раз; зависшая блокировка старше часа снимается
lock() {
  if ! mkdir "$BASE/.lock" 2>/dev/null; then
    if [ -n "$(find "$BASE/.lock" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then
      rmdir "$BASE/.lock"
      mkdir "$BASE/.lock"
    else
      fail "на сервере уже идёт установка (если нет — удалите $BASE/.lock)"
    fi
  fi
  trap 'rmdir "$BASE/.lock" 2>/dev/null || true' EXIT
}

# юнит службы: порт и адрес — от приложения, прочие Environment= прежнего юнита переносятся; переменные публичного
# адреса (PERIMETER_HOOKS_*) — из public.env (их пишет `public`), а не из прежнего юнита
write_unit() {
  extra=
  if [ -f "$UNIT_FILE" ]; then
    extra=$(grep '^Environment=' "$UNIT_FILE" | grep -v -e '^Environment=PERIMETER_PORT=' -e '^Environment=PERIMETER_HOST=' -e '^Environment=PERIMETER_HOOKS_' || true)
  fi
  hooks_env=
  hdomain=$(public_domain)
  if [ -n "$hdomain" ]; then
    hooks_env="Environment=PERIMETER_HOOKS_PORT=$(public_port)
Environment=PERIMETER_HOOKS_URL=https://$hdomain/hooks/github"
  fi
  case $extra in
    *Environment=PATH=*) ;;
    *) extra="Environment=PATH=/usr/local/bin:/usr/bin:/bin${extra:+
$extra}" ;;
  esac
  if [ "$MODE" = system ]; then wanted=multi-user.target; else wanted=default.target; fi
  mkdir -p "$(dirname "$UNIT_FILE")"
  new=$UNIT_FILE.new
  {
    printf '%s\n' "# perimeter supervisor — ставит и обновляет приложение perimeter (АДР 004)." \
      "# Файл переписывается установщиком; свои переменные — в $UNIT.service.d/*.conf." \
      "[Unit]" "Description=perimeter supervisor (Claude Code sessions)" \
      "After=network-online.target" "Wants=network-online.target" "" "[Service]" "Type=simple"
    if [ "$MODE" = system ]; then printf '%s\n' "User=$SVC"; fi
    printf '%s\n' "WorkingDirectory=$SVC_HOME" "Environment=PERIMETER_PORT=$1" "Environment=PERIMETER_HOST=127.0.0.1" ${hooks_env:+"$hooks_env"} "$extra" \
      "ExecStart=$BASE/current/start.sh" "Restart=always" "RestartSec=3" "KillMode=control-group" "" \
      "[Install]" "WantedBy=$wanted"
  } >"$new"
  if [ -f "$UNIT_FILE" ] && ! grep -q '/.perimeter/server/current/start.sh' "$UNIT_FILE" && [ ! -f "$UNIT_FILE.before-installer" ]; then
    cp "$UNIT_FILE" "$UNIT_FILE.before-installer"
    log "прежний юнит службы сохранён: $UNIT_FILE.before-installer"
  fi
  if [ -f "$UNIT_FILE" ] && cmp -s "$new" "$UNIT_FILE"; then
    rm -f "$new"
  else
    mv "$new" "$UNIT_FILE"
    chmod 644 "$UNIT_FILE"
    log "юнит службы записан: $UNIT_FILE"
  fi
  sysd daemon-reload
  sysd enable "$UNIT" >/dev/null 2>&1 || true
}

check_linger() {
  l=$(loginctl show-user "$SVC" -p Linger --value 2>/dev/null || echo no)
  if [ "$l" = yes ]; then return 0; fi
  loginctl enable-linger "$SVC" >/dev/null 2>&1 || true
  l=$(loginctl show-user "$SVC" -p Linger --value 2>/dev/null || echo no)
  if [ "$l" = yes ]; then log "linger включён — служба живёт без входа по ssh"
  else log "ВНИМАНИЕ: linger выключен — служба остановится после выхода из ssh; один раз под root: loginctl enable-linger $SVC"
  fi
}

# старые версии (кроме current и previous) и неиспользуемые Node — прочь
cleanup() {
  c=$(readlink "$BASE/current" 2>/dev/null || true)
  p=$(readlink "$BASE/previous" 2>/dev/null || true)
  for d in "$BASE"/*; do
    [ -d "$d" ] || continue
    n=$(basename "$d")
    case $n in runtime | current | previous) continue ;; esac
    if [ "$n" = "$c" ] || [ "$n" = "$p" ]; then continue; fi
    rm -rf "$d"
    log "удалена старая версия $n"
  done
  keep=" $(basename "$(readlink "$BASE/$c/node" 2>/dev/null || echo -)") $(basename "$(readlink "$BASE/$p/node" 2>/dev/null || echo -)") "
  for r in "$BASE"/runtime/*; do
    [ -d "$r" ] || continue
    n=$(basename "$r")
    case $keep in *" $n "*) continue ;; esac
    rm -rf "$r"
    log "удалён неиспользуемый $n"
  done
}

cmd_status() {
  setup "${1:-}"
  log "mode=$MODE"
  log "ssh_user=$(id -un)"
  log "svc_user=$SVC"
  log "svc_home=$SVC_HOME"
  log "arch=$(uname -m)"
  if command -v systemctl >/dev/null 2>&1; then log "systemd=yes"; else log "systemd=no"; fi
  # системные пакеты полного функционала: git — панель «Файлы»/клон проектов, xvfb — браузер на сервере
  # без галочки Cloudflare, gcc/make/python3 — сборка node-pty (терминал с настоящим pty)
  missing=
  pkgcheck() { command -v "$2" >/dev/null 2>&1 || missing="$missing $1"; }
  pkgcheck git git
  pkgcheck xvfb Xvfb
  pkgcheck gcc gcc
  pkgcheck make make
  pkgcheck python3 python3
  log "packages_missing=${missing# }"
  if command -v apt-get >/dev/null 2>&1; then log "pkg_manager=apt"; else log "pkg_manager=none"; fi
  features_status
  port=${2:-}
  if [ -f "$UNIT_FILE" ]; then
    log "unit=yes"
    log "unit_user=$(sed -n 's/^User=//p' "$UNIT_FILE" | head -n 1)"
    if grep -q '/.perimeter/server/current/start.sh' "$UNIT_FILE"; then log "unit_managed=yes"; else log "unit_managed=no"; fi
    if [ -z "$port" ]; then port=$(sed -n 's/^Environment=PERIMETER_PORT=//p' "$UNIT_FILE" | head -n 1); fi
  else
    log "unit=no"
  fi
  log "active=$(sysd is-active "$UNIT" 2>/dev/null </dev/null || true)"
  if [ -n "$BASE" ]; then
    log "current=$(readlink "$BASE/current" 2>/dev/null || true)"
    log "previous=$(readlink "$BASE/previous" 2>/dev/null || true)"
  fi
  if [ "$MODE" = user ]; then log "linger=$(loginctl show-user "$SVC" -p Linger --value 2>/dev/null || echo unknown)"; fi
  out=$(hello "$(any_node || true)" "${port:-8790}" || true)
  log "running=$(printf '%s\n' "$out" | sed -n 1p)"
  log "busy=$(printf '%s\n' "$out" | sed -n 2p)"
  # публичный адрес (23.12): домен (пусто — выключен), порт слушателя вебхуков, Caddy и его служба
  log "public=$(public_domain)"
  log "public_port=$(public_port)"
  if [ -n "$BASE" ] && [ -x "$BASE/caddy/caddy" ]; then log "caddy=yes"; else log "caddy=no"; fi
  log "caddy_active=$(sysd is-active "$CADDY_UNIT" 2>/dev/null </dev/null || true)"
}

# под пользователем службы: Node, папка версии, npm ci (Claude Code, node-pty)
cmd_prepare() {
  stage=$1
  . "$stage/server.env"
  BASE=$HOME/.perimeter/server
  detect_arch
  case $ARCH in x64) want=$NODE_SHA256_X64 ;; arm64) want=$NODE_SHA256_ARM64 ;; esac
  rt=node-v$NODE_VERSION-linux-$ARCH
  node_dir=$BASE/runtime/$rt
  mkdir -p "$BASE/runtime"
  if [ -x "$node_dir/bin/node" ]; then
    log "Node $NODE_VERSION уже есть"
  else
    log "Node $NODE_VERSION ($ARCH): качаю с nodejs.org…"
    tmp=$BASE/runtime/.$rt.tar.gz.$$
    if ! fetch "https://nodejs.org/dist/v$NODE_VERSION/$rt.tar.gz" "$tmp"; then rm -f "$tmp"; fail "не скачался Node $NODE_VERSION"; fi
    got=$(sha256sum "$tmp" | cut -d' ' -f1)
    if [ "$got" != "$want" ]; then rm -f "$tmp"; fail "контрольная сумма Node не совпала (ждали $want, пришло $got)"; fi
    rm -rf "$node_dir.tmp"
    mkdir -p "$node_dir.tmp"
    tar -xzf "$tmp" -C "$node_dir.tmp" --strip-components=1
    rm -f "$tmp"
    mv "$node_dir.tmp" "$node_dir"
    log "Node $NODE_VERSION поставлен"
  fi
  dir=$BASE/$VERSION
  if [ -f "$dir/.ok" ]; then
    log "версия $VERSION уже разложена — беру её"
    return 0
  fi
  rm -rf "$dir.tmp"
  mkdir -p "$dir.tmp"
  for f in supervisor.mjs package.json package-lock.json manifest.json server.env perimeter-server.sh start.sh stdio-relay.mjs; do
    cp "$stage/$f" "$dir.tmp/$f"
  done
  chmod 755 "$dir.tmp/start.sh"
  ln -s "../runtime/$rt" "$dir.tmp/node"
  log "Claude Code и node-pty: npm ci (Claude Code ~340 МБ, качает сервер)…"
  if ! (cd "$dir.tmp" && PATH="$node_dir/bin:$PATH" "$node_dir/bin/npm" ci --omit=dev --no-audit --no-fund --loglevel=error </dev/null 2>&1); then
    fail "npm ci не прошёл"
  fi
  cc=$dir.tmp/node_modules/@anthropic-ai/claude-agent-sdk-linux-$ARCH/claude
  [ -x "$cc" ] || fail "Claude Code для linux-$ARCH не поставился (нет $cc)"
  log "Claude Code $(timeout 30 "$cc" --version </dev/null 2>/dev/null | head -n 1 || echo '?')"
  pty=$dir.tmp/node_modules/node-pty/build/Release/pty.node
  if [ ! -f "$pty" ] && [ -d "$dir.tmp/node_modules/node-pty" ] && command -v make >/dev/null 2>&1; then
    (cd "$dir.tmp" && PATH="$node_dir/bin:$PATH" "$node_dir/bin/npm" rebuild node-pty --loglevel=error </dev/null 2>&1) || true
  fi
  if [ -f "$pty" ]; then log "node-pty собран — терминал с настоящим pty"
  else log "node-pty не собрался (нужны gcc, make, python3) — терминал пойдёт запасным путём"
  fi
  printf '%s\n' "$VERSION" >"$dir.tmp/.ok"
  mv "$dir.tmp" "$dir"
  log "версия $VERSION разложена"
}

cmd_install() {
  stage=$1
  setup "$2"
  port=$3
  [ -f "$stage/server.env" ] || fail "в $stage нет сборки"
  . "$stage/server.env"
  command -v systemctl >/dev/null 2>&1 || fail "на сервере нет systemd — службу не поставить"
  if [ "$MODE" = system ]; then
    [ -n "$SVC" ] || fail "не указан пользователь службы"
    [ "$SVC" != root ] || fail "supervisor не запускается под root — укажите обычного пользователя"
    if [ -z "$SVC_HOME" ]; then
      log "пользователя $SVC нет — создаю"
      useradd -m -s /bin/bash "$SVC"
      SVC_HOME=$(getent passwd "$SVC" | cut -d: -f6)
      BASE=$SVC_HOME/.perimeter/server
    fi
    chown -R "$SVC" "$stage"
  fi
  [ -n "$SVC_HOME" ] && [ -d "$SVC_HOME" ] || fail "у пользователя $SVC нет домашней папки"
  as_svc mkdir -p "$BASE"
  lock
  log "ставлю supervisor $VERSION: пользователь $SVC, служба $([ "$MODE" = system ] && echo системная || echo пользователя), порт $port"
  as_svc sh "$stage/perimeter-server.sh" prepare "$stage"
  old_cur=$(readlink "$BASE/current" 2>/dev/null || true)
  old_prev=$(readlink "$BASE/previous" 2>/dev/null || true)
  if [ -n "$old_cur" ] && [ "$old_cur" != "$VERSION" ]; then link_to "$VERSION" "$old_cur"; else link_to "$VERSION" "$old_prev"; fi
  write_unit "$port"
  log "перезапускаю службу $UNIT…"
  sysd restart "$UNIT"
  node=$BASE/current/node/bin/node
  if wait_version "$node" "$port" "$VERSION"; then
    log "готово: supervisor $VERSION отвечает на 127.0.0.1:$port"
    if [ "$MODE" = user ]; then check_linger; fi
    cleanup
    exit 0
  fi
  log "supervisor $VERSION не ответил за 30 с — последние строки журнала:"
  journal_tail
  if [ -n "$old_cur" ] && [ "$old_cur" != "$VERSION" ] && [ -f "$BASE/$old_cur/.ok" ]; then
    link_to "$old_cur" "$old_prev"
    sysd restart "$UNIT"
    drop_failed "$VERSION"
    if wait_version "$node" "$port" "$old_cur"; then fail "новая версия не поднялась — вернул прежнюю $old_cur"; fi
    fail "новая версия не поднялась, и прежняя $old_cur не отвечает — смотрите journalctl -u $UNIT"
  fi
  if [ -f "$UNIT_FILE.before-installer" ]; then
    rm -f "$BASE/current"
    cp "$UNIT_FILE.before-installer" "$UNIT_FILE"
    sysd daemon-reload
    sysd restart "$UNIT"
    drop_failed "$VERSION"
    if wait_version "$(any_node || true)" "$port" ""; then fail "новая версия не поднялась — вернул прежний юнит службы"; fi
    fail "новая версия не поднялась; прежний юнит службы вернул, но supervisor не отвечает"
  fi
  fail "supervisor $VERSION не поднялся, откатываться не на что"
}

cmd_rollback() {
  setup "${1:-}"
  port=${2:-}
  [ -n "$BASE" ] || fail "не знаю пользователя службы"
  if [ -z "$port" ] && [ -f "$UNIT_FILE" ]; then port=$(sed -n 's/^Environment=PERIMETER_PORT=//p' "$UNIT_FILE" | head -n 1); fi
  port=${port:-8790}
  cur=$(readlink "$BASE/current" 2>/dev/null || true)
  prev=$(readlink "$BASE/previous" 2>/dev/null || true)
  if [ -z "$prev" ] || [ ! -f "$BASE/$prev/.ok" ]; then fail "прошлой версии нет — откатываться не на что"; fi
  lock
  log "откат: $cur → $prev"
  link_to "$prev" "$cur"
  sysd restart "$UNIT"
  if wait_version "$BASE/current/node/bin/node" "$port" "$prev"; then
    log "готово: supervisor $prev отвечает на 127.0.0.1:$port (прошлая теперь — $cur)"
    exit 0
  fi
  journal_tail
  link_to "$cur" "$prev"
  sysd restart "$UNIT"
  fail "прошлая версия $prev не поднялась — вернул $cur"
}

# системные пакеты (git/xvfb/gcc/make/python3): root — ставит сразу, не-root — sudo без пароля,
# иначе — команда для рук. Только apt (Debian/Ubuntu); прочее — тоже командой для рук.
# Пакеты через apt: root — ставит, sudo -n — ставит, иначе — команда для рук.
apt_install() {
  manual="apt-get install -y $*"
  command -v apt-get >/dev/null 2>&1 || fail "пакеты ставятся не через apt — выполните на сервере: $manual"
  if [ "$(id -u)" = 0 ]; then
    log "обновляю список пакетов…"
    apt-get update -qq </dev/null || true
    log "ставлю пакеты: $*"
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@" </dev/null || fail "apt-get install не прошёл (строки выше); руками: $manual"
    log "пакеты поставлены: $*"
  elif sudo -n true </dev/null 2>/dev/null; then
    log "ставлю пакеты через sudo: $*"
    sudo -n apt-get update -qq </dev/null || true
    DEBIAN_FRONTEND=noninteractive sudo -n apt-get install -y --no-install-recommends "$@" </dev/null || fail "sudo apt-get install не прошёл (строки выше); руками: $manual"
    log "пакеты поставлены: $*"
  else
    fail "поставить может только root: выполните на сервере и повторите — $manual"
  fi
}

cmd_packages() {
  [ $# -gt 0 ] || fail "не указаны пакеты"
  apt_install "$@"
  log "готово: пакеты поставлены ($*)"
}

# ─── возможности сервера (группы): git · терминал · браузер · docker ─────────────────────────────────────────
# Пользователь выбирает не пакеты, а что ему нужно; статус — ok (есть) / missing (поставим кнопкой) /
# manual (только руками — с причиной в feature_<имя>_why).

os_id() { (. /etc/os-release 2>/dev/null; printf '%s' "${ID:-}"); }

find_browser() {
  for b in chromium google-chrome google-chrome-stable chrome-headless-shell; do
    p=$(command -v "$b" 2>/dev/null || true)
    case $p in '' | /snap/*) ;; *) printf '%s' "$p"; return 0 ;; esac
  done
  if [ -n "$SVC_HOME" ] && [ -x "$SVC_HOME/.local/bin/chrome-headless-shell" ]; then printf '%s' "$SVC_HOME/.local/bin/chrome-headless-shell"; fi
}

pty_built() {
  [ -n "$BASE" ] || return 1
  [ -f "$BASE/current/node_modules/node-pty/build/Release/pty.node" ] && return 0
  ls "$BASE"/current/node_modules/node-pty/prebuilds/linux-*/*.node >/dev/null 2>&1
}

features_status() {
  if command -v git >/dev/null 2>&1; then log "feature_git=ok"; else log "feature_git=missing"; fi
  if pty_built; then log "feature_terminal=ok"; else log "feature_terminal=missing"; fi
  br=$(find_browser)
  if [ -n "$br" ] && command -v Xvfb >/dev/null 2>&1; then
    log "feature_browser=ok"
  elif [ -z "$br" ] && [ "$(os_id)" = ubuntu ]; then
    log "feature_browser=manual"
    log "feature_browser_why=в Ubuntu chromium — только snap, а под службой он не стартует; браузер — вручную (docs/deploy.md, «Удалённый браузер»)"
  else
    log "feature_browser=missing"
  fi
  uid=$(id -u "$SVC" 2>/dev/null || true)
  # готов — только целиком: сокет, клиент docker и автозапуск службы пользователя (иначе повторный клик доделает)
  if [ -n "$uid" ] && [ -S "/run/user/$uid/docker.sock" ] && command -v docker >/dev/null 2>&1 \
    && [ -e "$SVC_HOME/.config/systemd/user/default.target.wants/docker.service" ]; then
    log "feature_docker=ok"
  elif [ "$MODE" != system ]; then
    log "feature_docker=manual"
    log "feature_docker_why=docker для агентов ставит root — подключитесь под root"
  elif ! command -v apt-get >/dev/null 2>&1; then
    log "feature_docker=manual"
    log "feature_docker_why=пакеты ставятся не через apt"
  else
    log "feature_docker=missing"
  fi
}

feature_terminal() {
  apt_install build-essential python3
  [ -n "$BASE" ] && [ -d "$BASE/current" ] || fail "supervisor ещё не установлен — сначала «Установить»"
  # node-pty — необязательный пакет: без компилятора npm ci его молча пропускает (папки нет вовсе), поэтому не rebuild,
  # а install по lock-файлу версии — доставит только недостающее (Claude Code заново не качает)
  log "ставлю node-pty (терминал с настоящим pty)…"
  as_svc env HOME="$SVC_HOME" PATH="$BASE/current/node/bin:/usr/bin:/bin" \
    sh -c "cd '$BASE/current' && npm install --no-save --no-audit --no-fund --foreground-scripts" </dev/null 2>&1 | tail -n 8 | sed 's/^/  /'
  pty_built || fail "node-pty не собрался (строки выше)"
  log "перезапускаю supervisor — терминал подхватит настоящий pty"
  sysd restart "$UNIT" </dev/null || fail "служба не перезапустилась"
  log "готово: терминал с настоящим pty"
}

feature_browser() {
  if [ "$(os_id)" = ubuntu ]; then
    fail "в Ubuntu chromium — только snap, под службой он не стартует; браузер — вручную: docs/deploy.md, «Удалённый браузер»"
  fi
  apt_install chromium xvfb fonts-dejavu-core
  log "готово: браузер на сервере (chromium) — откроется во вкладке «Браузер», перезапуск не нужен"
}

feature_docker() {
  [ "$MODE" = system ] || fail "docker для агентов ставит root — подключитесь под root"
  # клиент docker в Debian 13 — отдельный пакет docker-cli (в Ubuntu — внутри docker.io)
  dpkgs="docker.io rootlesskit uidmap slirp4netns dbus-user-session"
  if apt-cache show docker-cli >/dev/null 2>&1; then dpkgs="$dpkgs docker-cli"; fi
  # shellcheck disable=SC2086
  apt_install $dpkgs
  # системный dockerd (с правами root) агентам не нужен — только rootless под пользователем службы
  systemctl disable --now docker.service docker.socket >/dev/null 2>&1 </dev/null || true
  uid=$(id -u "$SVC")
  grep -q "^$SVC:" /etc/subuid 2>/dev/null || usermod --add-subuids 100000-165535 "$SVC"
  grep -q "^$SVC:" /etc/subgid 2>/dev/null || usermod --add-subgids 100000-165535 "$SVC"
  loginctl enable-linger "$SVC" </dev/null || fail "не включился linger для $SVC — без него docker пользователя не живёт без входа"
  i=0
  while [ ! -S "/run/user/$uid/bus" ] && [ $i -lt 40 ]; do sleep 0.25; i=$((i + 1)); done
  [ -S "/run/user/$uid/bus" ] || fail "не поднялся systemd пользователя $SVC (нужен dbus-user-session)"
  contrib=/usr/share/docker.io/contrib
  tool=$(command -v dockerd-rootless-setuptool.sh 2>/dev/null || printf '%s' "$contrib/dockerd-rootless-setuptool.sh")
  [ -f "$tool" ] || fail "нет dockerd-rootless-setuptool.sh (пакет docker.io)"
  log "настраиваю docker без root под $SVC…"
  runuser -u "$SVC" -- env HOME="$SVC_HOME" XDG_RUNTIME_DIR="/run/user/$uid" DBUS_SESSION_BUS_ADDRESS="unix:path=/run/user/$uid/bus" \
    PATH="$contrib:/usr/sbin:/usr/bin:/sbin:/bin" sh "$tool" install --skip-iptables </dev/null 2>&1 | tail -n 12 | sed 's/^/  /'
  # setuptool Debian проверяет себя клиентом из contrib (его там нет) и выходит до «enable» — доделываем сами
  uenv="HOME=$SVC_HOME XDG_RUNTIME_DIR=/run/user/$uid DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$uid/bus"
  # shellcheck disable=SC2086
  runuser -u "$SVC" -- env $uenv systemctl --user enable --now docker.service </dev/null >/dev/null 2>&1 || fail "не включилась служба docker пользователя $SVC"
  i=0
  while [ ! -S "/run/user/$uid/docker.sock" ] && [ $i -lt 40 ]; do sleep 0.25; i=$((i + 1)); done
  [ -S "/run/user/$uid/docker.sock" ] || fail "docker без root не поднялся (строки выше)"
  dk=$(command -v docker 2>/dev/null) || fail "нет клиента docker (пакет docker-cli)"
  v=$(runuser -u "$SVC" -- env HOME="$SVC_HOME" DOCKER_HOST="unix:///run/user/$uid/docker.sock" "$dk" version --format '{{.Server.Version}}' </dev/null 2>/dev/null || true)
  [ -n "$v" ] || fail "docker отвечает с ошибкой (строки выше)"
  log "готово: docker $v для агентов без root (DOCKER_HOST=unix:///run/user/$uid/docker.sock — supervisor передаёт его сессиям сам)"
}

cmd_feature() {
  name=${1:-}
  if [ $# -gt 0 ]; then shift; fi
  setup "${1:-}"
  # уже есть — ничего не трогаем (кнопка могла устареть: статус смотрели раньше)
  if features_status | grep -qx "feature_$name=ok"; then log "готово: уже есть ($name)"; return 0; fi
  case $name in
    git) apt_install git; log "готово: git" ;;
    terminal) feature_terminal ;;
    browser) feature_browser ;;
    docker) feature_docker ;;
    *) fail "неизвестная возможность «$name» (git | terminal | browser | docker)" ;;
  esac
}

# ─── публичный адрес (23.12, владелец: «ssh канал подразумевает публичный ip, поэтому тут всё ок») ─────────────
# Caddy перед supervisor'ом: HTTPS (Let's Encrypt, домен — свой или <ip>.sslip.io), наружу — ТОЛЬКО /hooks/* → слушатель
# вебхуков supervisor'а на 127.0.0.1:<PERIMETER_HOOKS_PORT> (подпись HMAC проверяет он). Сокет supervisor'а остаётся
# только на 127.0.0.1 за ssh-туннелем (инвариант 6). Служба Caddy — под пользователем службы, с правом на 80/443.
# Настройки — public.env (домен, порт слушателя): их читает write_unit (переменные в юнит supervisor'а) и status.

# что записано: PERIMETER_PUBLIC_DOMAIN / PERIMETER_HOOKS_PORT (пусто — публичный адрес выключен)
public_domain() {
  [ -f "$BASE/public.env" ] || return 0
  sed -n 's/^PERIMETER_PUBLIC_DOMAIN=//p' "$BASE/public.env" | head -n 1
}
public_port() {
  [ -f "$BASE/public.env" ] || return 0
  sed -n 's/^PERIMETER_HOOKS_PORT=//p' "$BASE/public.env" | head -n 1
}

# домен: строчные буквы/цифры/дефисы точками (a.b…), без пустых меток
valid_domain() {
  case $1 in '' | *[!a-z0-9.-]* | .* | -* | *. | *..* | *-.* | *-) return 1 ;; esac
  printf '%s' "$1" | grep -Eq '^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9]([a-z0-9-]*[a-z0-9])?$'
}

# кто-то слушает порт на этой машине (ss; нет ss — считаем свободным)
port_busy() {
  command -v ss >/dev/null 2>&1 || return 1
  ss -ltnH 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]$1\$"
}

# свободный порт слушателя вебхуков: preferred, занят — следующий (до 20 шагов)
pick_hooks_port() {
  p=$1
  i=0
  while [ "$i" -lt 20 ]; do
    if ! port_busy "$p"; then printf '%s' "$p"; return 0; fi
    p=$((p + 1)); i=$((i + 1))
  done
  return 1
}

# Caddyfile публичного адреса. PERIMETER_CADDY_GLOBAL — добавка в глобальный блок (только стенду: без прав на 80-й порт
# и без системного хранилища доверия); в продукте не задаётся. Шаблон один для продукта и стенда (как deploy/v2/Caddyfile).
caddyfile() {
  cat <<'CADDYFILE'
# Perimeter — публичный адрес беты (23.12). Ставит perimeter-server.sh public; файл переписывается им, руками не править.
# Наружу — ТОЛЬКО /hooks/* (вебхук GitHub) → слушатель supervisor'а на 127.0.0.1:__HOOKS_PORT__ (подпись HMAC-SHA256
# проверяет он); сокет supervisor'а наружу не смотрит (инвариант 6), всё прочее — 404. Сертификат — автоматический
# (Let's Encrypt): домен должен указывать на этот сервер, порты 80 и 443 открыты.
{
	admin off
	{$PERIMETER_CADDY_GLOBAL:}
}

__DOMAIN__ {
	encode

	handle /hooks/* {
		reverse_proxy 127.0.0.1:__HOOKS_PORT__
	}

	# всё остальное — как будто здесь ничего нет
	handle {
		respond 404
	}

	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "no-referrer"
		-Server
	}

	log {
		output stdout
		format console
	}
}
CADDYFILE
}

# Caddyfile с подставленными доменом ($1, строчными) и портом слушателя ($2) — на stdout (подстановка sed'ом, не heredoc:
# в шаблоне есть {$…} — синтаксис самого Caddy)
render_caddyfile() {
  caddyfile | sed -e "s/__DOMAIN__/$(printf '%s' "$1" | tr 'A-Z' 'a-z')/g" -e "s/__HOOKS_PORT__/$2/g"
}

# закреплённый Caddy — официальный бинарь (архив linux_amd64, sha256 сверяется); кладётся в <BASE>/caddy (бинарь) и
# <BASE>/caddy-data (сертификаты — переживают смену версии); PERIMETER_CADDY_TGZ — готовый архив (стенд), не качать
install_caddy() {
  [ "$ARCH" = x64 ] || fail "прокси Caddy: для $ARCH бинарь не закреплён — публичный адрес пока только на x86_64"
  if [ -x "$BASE/caddy/caddy" ] && [ "$(cat "$BASE/caddy/VERSION" 2>/dev/null || true)" = "$CADDY_VERSION" ]; then
    log "Caddy $CADDY_VERSION уже есть"
    return 0
  fi
  name=caddy_${CADDY_VERSION}_linux_amd64.tar.gz
  base="https://github.com/caddyserver/caddy/releases/download/v$CADDY_VERSION"
  if [ -n "${PERIMETER_CADDY_TGZ:-}" ] && [ -f "$PERIMETER_CADDY_TGZ" ]; then
    cp "$PERIMETER_CADDY_TGZ" "$BASE/caddy.tgz"
    log "Caddy $CADDY_VERSION: архив из $PERIMETER_CADDY_TGZ"
  else
    log "Caddy $CADDY_VERSION: качаю с github.com…"
    fetch "$base/$name" "$BASE/caddy.tgz" || { rm -f "$BASE/caddy.tgz"; fail "не скачался Caddy $CADDY_VERSION"; }
  fi
  got=$(sha256sum "$BASE/caddy.tgz" | cut -d' ' -f1)
  if [ "$got" != "$CADDY_SHA256" ]; then rm -f "$BASE/caddy.tgz"; fail "контрольная сумма Caddy не совпала (ждали $CADDY_SHA256, пришло $got)"; fi
  rm -rf "$BASE/caddy.tmp" && mkdir -p "$BASE/caddy.tmp"
  tar -xzf "$BASE/caddy.tgz" -C "$BASE/caddy.tmp" caddy
  rm -f "$BASE/caddy.tgz"
  chmod 755 "$BASE/caddy.tmp/caddy"
  printf '%s\n' "$CADDY_VERSION" >"$BASE/caddy.tmp/VERSION"
  rm -rf "$BASE/caddy" && mv "$BASE/caddy.tmp" "$BASE/caddy"
  mkdir -p "$BASE/caddy-data/data" "$BASE/caddy-data/config" "$BASE/caddy-data/cache"
  if [ "$MODE" = system ]; then chown -R "$SVC:" "$BASE/caddy" "$BASE/caddy-data"; fi
  log "Caddy $CADDY_VERSION поставлен"
}

write_caddyfile() {
  render_caddyfile "$1" "$2" >"$BASE/Caddyfile.new"
  mv "$BASE/Caddyfile.new" "$BASE/Caddyfile"
  chmod 644 "$BASE/Caddyfile"
  if [ "$MODE" = system ]; then chown "$SVC:" "$BASE/Caddyfile"; fi
  log "Caddyfile записан: $BASE/Caddyfile"
}

# юнит службы Caddy: под пользователем службы (system) или systemd самого пользователя; порты 80/443 — право CAP_NET_BIND_SERVICE
write_caddy_unit() {
  if [ "$MODE" = system ]; then
    wanted=multi-user.target
    caps="AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE"
  else
    wanted=default.target
    caps=
  fi
  mkdir -p "$(dirname "$CADDY_UNIT_FILE")"
  new=$CADDY_UNIT_FILE.new
  {
    printf '%s\n' "# Perimeter public address — Caddy перед слушателем вебхуков supervisor'а (23.12): HTTPS, наружу только /hooks/*." \
      "# Файл переписывается установщиком (perimeter-server.sh public); свои переменные — в $CADDY_UNIT.service.d/*.conf." \
      "[Unit]" "Description=Perimeter public address (Caddy: /hooks -> supervisor)" \
      "After=network-online.target $UNIT.service" "Wants=network-online.target $UNIT.service" "" "[Service]" "Type=simple"
    if [ "$MODE" = system ]; then printf '%s\n' "User=$SVC"; fi
    printf '%s\n' "Environment=XDG_DATA_HOME=$BASE/caddy-data/data" "Environment=XDG_CONFIG_HOME=$BASE/caddy-data/config" \
      "Environment=XDG_CACHE_HOME=$BASE/caddy-data/cache" \
      "ExecStart=$BASE/caddy/caddy run --config $BASE/Caddyfile --adapter caddyfile" "Restart=always" "RestartSec=3"
    [ -n "$caps" ] && printf '%s\n' "$caps"
    printf '%s\n' "NoNewPrivileges=true" "PrivateTmp=true" "ProtectSystem=strict" "ReadWritePaths=$BASE/caddy-data" \
      "ProtectHome=read-only" "" "[Install]" "WantedBy=$wanted"
  } >"$new"
  if [ -f "$CADDY_UNIT_FILE" ] && cmp -s "$new" "$CADDY_UNIT_FILE"; then
    rm -f "$new"
  else
    mv "$new" "$CADDY_UNIT_FILE"
    chmod 644 "$CADDY_UNIT_FILE"
    log "юнит Caddy записан: $CADDY_UNIT_FILE"
  fi
}

# под обычным пользователем порты 80/443 — только с правом на них (setcap один раз под root)
caddy_ports_hint() {
  [ "$MODE" = user ] || return 0
  if command -v getcap >/dev/null 2>&1 && getcap "$BASE/caddy/caddy" 2>/dev/null | grep -q cap_net_bind_service; then return 0; fi
  log "ВНИМАНИЕ: Caddy не откроет 80/443 — у $SVC нет на них права; один раз под root: setcap cap_net_bind_service=+ep $BASE/caddy/caddy"
}

# ждём до минуты: https://<домен>/hooks/github отвечает слушателем (401/404/405 — не Caddy и не 5xx) — сертификат получен
check_public() {
  command -v curl >/dev/null 2>&1 || { log "нет curl — ответ публичного адреса не проверяю"; return 0; }
  i=0
  while [ "$i" -lt 40 ]; do
    i=$((i + 1))
    code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 6 "https://$1/hooks/github" 2>/dev/null || true)
    case $code in 401 | 404 | 405) log "публичный адрес отвечает: https://$1 (сертификат получен, слушатель за Caddy)"; return 0 ;; esac
    sleep 1.5
  done
  log "ВНИМАНИЕ: https://$1 не ответил за минуту — смотрите журнал службы $CADDY_UNIT; частые причины: домен ещё не указывает на сервер, закрыты 80/443, нет права на порты"
  journal_tail "$CADDY_UNIT"
}

cmd_public() {
  what=${1:-}
  if [ $# -gt 0 ]; then shift; fi
  case $what in
    off) setup "${1:-}"; public_off; return 0 ;;
  esac
  domain=$(printf '%s' "$what" | tr 'A-Z' 'a-z')
  setup "${1:-}"
  valid_domain "$domain" || fail "домен «$what» не годится: строчные буквы, цифры, дефисы и точки (например perimeter.example или <ip>.sslip.io)"
  [ -n "$BASE" ] && [ -d "$BASE/current" ] || fail "supervisor ещё не установлен — сначала «Установить»"
  [ -f "$UNIT_FILE" ] || fail "юнит службы supervisor не найден — сначала «Установить»"
  command -v systemctl >/dev/null 2>&1 || fail "на сервере нет systemd — службу Caddy не поставить"
  port=$(sed -n 's/^Environment=PERIMETER_PORT=//p' "$UNIT_FILE" | head -n 1)
  port=${port:-8790}
  # порт слушателя вебхуков: прежний (за ним уже стоит Caddy и вебхук в GitHub) или первый свободный с 8797
  hport=$(public_port)
  [ -n "$hport" ] || hport=$(pick_hooks_port "$HOOKS_PORT_DEFAULT")
  [ -n "$hport" ] || fail "не нашёл свободного порта для слушателя вебхуков (8797–8816 заняты)"
  detect_arch
  lock
  log "публичный адрес: $domain (Caddy $CADDY_VERSION, слушатель вебхуков 127.0.0.1:$hport, служба $CADDY_UNIT под $SVC)"
  install_caddy
  write_caddyfile "$domain" "$hport"
  write_caddy_unit
  printf '%s\n' "PERIMETER_PUBLIC_DOMAIN=$domain" "PERIMETER_HOOKS_PORT=$hport" >"$BASE/public.env.new"
  mv "$BASE/public.env.new" "$BASE/public.env"
  chmod 644 "$BASE/public.env"
  if [ "$MODE" = system ]; then chown "$SVC:" "$BASE/public.env"; fi
  # юнит supervisor'а — с переменными слушателя (PERIMETER_HOOKS_PORT / URL); перезапуск — только supervisor
  write_unit "$port"
  log "перезапускаю службу $UNIT — слушатель вебхуков…"
  sysd restart "$UNIT"
  if ! wait_version "$BASE/current/node/bin/node" "$port" ""; then journal_tail; fail "supervisor не ответил после перезапуска — смотрите journalctl -u $UNIT"; fi
  caddy_ports_hint
  sysd enable "$CADDY_UNIT" >/dev/null 2>&1 || true
  sysd restart "$CADDY_UNIT" </dev/null || fail "служба $CADDY_UNIT не стартовала — смотрите journalctl -u $CADDY_UNIT"
  check_public "$domain"
  log "готово: публичный адрес https://$domain — наружу только /hooks/*; вебхук GitHub: https://$domain/hooks/github"
}

# public off: Caddy остановлен и убран (юнит, Caddyfile, public.env; бинарь остаётся), supervisor — без слушателя
public_off() {
  [ -n "$BASE" ] || fail "не знаю пользователя службы"
  if [ -z "$(public_domain)" ] && [ ! -f "$CADDY_UNIT_FILE" ]; then log "публичный адрес не включён"; return 0; fi
  lock
  sysd stop "$CADDY_UNIT" </dev/null >/dev/null 2>&1 || true
  sysd disable "$CADDY_UNIT" </dev/null >/dev/null 2>&1 || true
  rm -f "$CADDY_UNIT_FILE" "$BASE/Caddyfile" "$BASE/public.env"
  sysd daemon-reload
  log "Caddy остановлен, юнит и Caddyfile убраны"
  if [ -f "$UNIT_FILE" ] && [ -d "$BASE/current" ]; then
    port=$(sed -n 's/^Environment=PERIMETER_PORT=//p' "$UNIT_FILE" | head -n 1)
    write_unit "${port:-8790}"
    sysd restart "$UNIT" </dev/null || fail "служба $UNIT не перезапустилась"
    wait_version "$BASE/current/node/bin/node" "${port:-8790}" "" || fail "supervisor не ответил после перезапуска"
    log "служба $UNIT перезапущена — слушатель вебхуков погашен"
  fi
  log "готово: публичный адрес выключен — сокет supervisor'а снова только за ssh-туннелем"
}

# ─── убрать Perimeter с сервера («чистка после себя», владелец 29.11: «ушёл с впс и почисти всё») ──────────
# Убираем только своё: службу, ~/.perimeter (сессии, аккаунты, настройки, журнал, сборки), ключ приложения;
# галками — папки проектов, Claude Code пользователя службы (~/.claude), данные docker без root.
# Системное (пакеты, браузер, dockerd) и прочее в домашней папке не трогаем.
# Удалить папку можно только настоящую и строго внутри домашней папки пользователя службы.

# размер папки в байтах (КБ из du × 1024 — для окна хватает); нет папки — 0
dir_bytes() {
  if [ -d "$1" ]; then du -sk "$1" 2>/dev/null | awk '{print $1 * 1024}' | head -n 1; else printf '0\n'; fi
}

# папки проектов из ~/.perimeter/projects.json — по одной на строку; разбирает node из сборки (или системный),
# без node — грубо по тексту (файл с отступами: поле на своей строке)
project_paths() {
  f=$SVC_HOME/.perimeter/projects.json
  [ -f "$f" ] || return 0
  n=$(any_node || true)
  if [ -n "$n" ] && [ -x "$n" ]; then
    "$n" -e 'try{const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));for(const p of j.projects||[])if(typeof p.path==="string")console.log(p.path)}catch{}' "$f" </dev/null 2>/dev/null || true
    return 0
  fi
  tr ',' '\n' <"$f" | sed -n 's/.*"path": *"\([^"]*\)".*/\1/p'
}

removable_dir() {
  case $1 in
    "$SVC_HOME"/*) ;;
    *) return 1 ;;
  esac
  [ -d "$1" ] && [ ! -L "$1" ]
}

cmd_uninstall_plan() {
  setup "${1:-}"
  [ -n "$SVC_HOME" ] && [ "$SVC_HOME" != / ] || fail "не нашёл домашнюю папку пользователя службы ${SVC:-?}"
  key=${3:--}
  log "mode=$MODE"
  log "svc_user=$SVC"
  log "svc_home=$SVC_HOME"
  if command -v systemctl >/dev/null 2>&1; then log "systemd=yes"; else log "systemd=no"; fi
  if [ -f "$UNIT_FILE" ]; then
    log "unit=yes"
    if grep -q '/.perimeter/server/current/start.sh' "$UNIT_FILE"; then log "unit_managed=yes"; else log "unit_managed=no"; fi
  else
    log "unit=no"
  fi
  log "active=$(sysd is-active "$UNIT" 2>/dev/null </dev/null || true)"
  if [ -d "$SVC_HOME/.perimeter" ]; then log "data=yes"; else log "data=no"; fi
  log "data_bytes=$(dir_bytes "$SVC_HOME/.perimeter")"
  n=0
  bytes=0
  skipped=0
  while IFS= read -r p; do
    [ -n "$p" ] || continue
    if removable_dir "$p"; then
      n=$((n + 1))
      bytes=$((bytes + $(dir_bytes "$p")))
      log "project=$p"
    else
      skipped=$((skipped + 1))
      log "project_skip=$p"
    fi
  done <<EOF
$(project_paths)
EOF
  log "projects=$n"
  log "projects_bytes=$bytes"
  log "projects_skipped=$skipped"
  if [ -d "$SVC_HOME/.claude" ]; then log "claude_home=yes"; else log "claude_home=no"; fi
  log "claude_home_bytes=$(dir_bytes "$SVC_HOME/.claude")"
  if [ -d "$SVC_HOME/.local/share/docker" ]; then log "docker_data=yes"; else log "docker_data=no"; fi
  log "docker_bytes=$(dir_bytes "$SVC_HOME/.local/share/docker")"
  log "public=$(public_domain)"
  if [ "$key" != "-" ] && [ -f "$SVC_HOME/.ssh/authorized_keys" ] && grep -qxF -- "$key" "$SVC_HOME/.ssh/authorized_keys"; then log "app_key=yes"; else log "app_key=no"; fi
  out=$(hello "$(any_node || true)" "${2:-8790}" || true)
  log "running=$(printf '%s\n' "$out" | sed -n 1p)"
  b=$(printf '%s\n' "$out" | sed -n 2p)
  log "busy=${b:-unknown}"
}

# dry=1 — только перечислить, что сделаем (строками), ничего не меняя
cmd_uninstall() {
  projects=${1:-0}
  claude=${2:-0}
  docker=${3:-0}
  dry=${4:-0}
  key=${5:--}
  setup "${6:-}"
  for f in $projects $claude $docker $dry; do
    case $f in 0 | 1) ;; *) fail "флаги uninstall: 0 или 1" ;; esac
  done
  [ -n "$SVC_HOME" ] && [ "$SVC_HOME" != / ] || fail "не нашёл домашнюю папку пользователя службы ${SVC:-?}"
  # (проверка на настоящем сервере; во временной папке проверки скрипта системного юнита тут нет)
  if [ -z "${PERIMETER_SVC_HOME:-}" ] && [ "$MODE" != system ] && [ -f "/etc/systemd/system/$UNIT.service" ]; then
    fail "служба системная (ставили под root) — убрать её можно только тем же входом (root)"
  fi
  do_sysd() {
    if [ "$dry" = 1 ]; then log "сухой прогон: systemctl $*"; else sysd "$@" </dev/null >/dev/null 2>&1; fi
  }
  do_rm() {
    if [ "$dry" = 1 ]; then log "сухой прогон: удалить $1"; else rm -rf -- "$1"; fi
  }
  # список проектов — до удаления данных (projects.json в них)
  projects_list=$(project_paths)
  # 1. служба: остановить, выключить; наш юнит — убрать с файлом, чужой — файл оставить
  stopped=no
  if [ -f "$UNIT_FILE" ]; then
    managed=no
    if grep -q '/.perimeter/server/current/start.sh' "$UNIT_FILE"; then managed=yes; fi
    do_sysd stop "$UNIT" || true
    do_sysd disable "$UNIT" || true
    if [ "$managed" = yes ]; then
      do_rm "$UNIT_FILE"
      do_rm "$UNIT_FILE.before-installer"
      if [ "$dry" = 1 ]; then log "сухой прогон: daemon-reload"; else sysd daemon-reload </dev/null 2>/dev/null || true; fi
      stopped=yes
      log "служба остановлена, юнит убран"
    else
      log "служба остановлена и выключена; юнит не наш — файл оставлен: $UNIT_FILE"
    fi
  else
    log "юнита службы нет — нечего останавливать"
  fi
  # прокси публичного адреса (Caddy): служба и юнит — наш файл (переписывается установщиком)
  if [ -f "$CADDY_UNIT_FILE" ]; then
    do_sysd stop "$CADDY_UNIT" || true
    do_sysd disable "$CADDY_UNIT" || true
    do_rm "$CADDY_UNIT_FILE"
    if [ "$dry" = 1 ]; then log "сухой прогон: daemon-reload"; else sysd daemon-reload </dev/null 2>/dev/null || true; fi
    log "прокси публичного адреса остановлен, юнит убран"
  fi
  # 2. данные Perimeter
  if [ -d "$SVC_HOME/.perimeter" ]; then
    do_rm "$SVC_HOME/.perimeter"
    log "удалены данные Perimeter: $SVC_HOME/.perimeter"
  fi
  # 3. ключ приложения этого подключения (свой ключ владельца не трогаем — его сюда не передают)
  if [ "$key" != "-" ] && [ -f "$SVC_HOME/.ssh/authorized_keys" ] && grep -qxF -- "$key" "$SVC_HOME/.ssh/authorized_keys"; then
    if [ "$dry" = 1 ]; then
      log "сухой прогон: убрать ключ приложения из authorized_keys"
    else
      ak=$SVC_HOME/.ssh/authorized_keys
      tmp=$(mktemp "$SVC_HOME/.ssh/.authorized_keys.XXXXXX") || fail "не создать временный файл рядом с authorized_keys"
      grep -vxF -- "$key" "$ak" >"$tmp" || true
      cat "$tmp" >"$ak"
      rm -f "$tmp"
      chmod 600 "$ak"
      log "ключ приложения убран из authorized_keys"
    fi
  fi
  # 4. проекты — только настоящие папки строго внутри домашней
  if [ "$projects" = 1 ]; then
    n=0
    while IFS= read -r p; do
      [ -n "$p" ] || continue
      if removable_dir "$p"; then
        do_rm "$p"
        n=$((n + 1))
        log "удалён проект: $p"
      else
        log "пропущен (вне домашней папки пользователя службы или ссылка): $p"
      fi
    done <<EOF
$projects_list
EOF
    log "проектов удалено: $n"
  fi
  # 5. Claude Code пользователя службы — вход и история
  if [ "$claude" = 1 ] && [ -d "$SVC_HOME/.claude" ]; then
    do_rm "$SVC_HOME/.claude"
    log "удалён Claude Code пользователя службы: $SVC_HOME/.claude"
  fi
  # 6. docker без root: служба пользователя и данные
  if [ "$docker" = 1 ]; then
    if [ "$dry" = 1 ]; then
      log "сухой прогон: выключить службу docker пользователя"
    elif [ "$MODE" = user ]; then
      sysd disable --now docker.service </dev/null >/dev/null 2>&1 || true
    else
      runuser -u "$SVC" -- env XDG_RUNTIME_DIR="/run/user/$(id -u "$SVC")" systemctl --user disable --now docker.service </dev/null >/dev/null 2>&1 || true
    fi
    if [ -d "$SVC_HOME/.local/share/docker" ]; then
      do_rm "$SVC_HOME/.local/share/docker"
      log "удалены данные docker без root"
    fi
  fi
  # 7. linger включал установщик — выключаем (служба уходила)
  if [ "$stopped" = yes ] && [ "$MODE" = user ]; then
    if [ "$dry" = 1 ]; then log "сухой прогон: loginctl disable-linger $SVC"; else loginctl disable-linger "$SVC" </dev/null >/dev/null 2>&1 || true; fi
  fi
  if [ "$dry" = 1 ]; then log "готово: сухой прогон — ничего не удалено"; else log "готово: Perimeter убран с сервера"; fi
}

cmd=${1:-}
if [ $# -gt 0 ]; then shift; fi
case $cmd in
  status) cmd_status "$@" ;;
  install) cmd_install "$@" ;;
  prepare) cmd_prepare "$@" ;;
  rollback) cmd_rollback "$@" ;;
  packages) cmd_packages "$@" ;;
  feature) cmd_feature "$@" ;;
  uninstall-plan) cmd_uninstall_plan "$@" ;;
  uninstall) cmd_uninstall "$@" ;;
  public) cmd_public "$@" ;;
  caddyfile) render_caddyfile "${1:-example.com}" "${2:-$HOOKS_PORT_DEFAULT}" ;;
  *) fail "неизвестная команда «$cmd» (status | install | rollback | packages | feature | uninstall-plan | uninstall | public)" ;;
esac
