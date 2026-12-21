#!/bin/sh
# Установщик Perimeter v2 на сервере (срез «бандлы и установщик»). Едет в архиве релиза; запускает его загрузочный
# install.sh (одна команда с сервера), команда `perimeter-v2 update` или человек руками:
#   sh perimeter-v2-server.sh status                        — что стоит (строки ключ=значение)
#   sh perimeter-v2-server.sh install <папка релиза> <пользователь|-> <домен|-> [файл окружения аккаунта|-]
#   sh perimeter-v2-server.sh update [--yes] [--tag <тег>]  — новейший релиз канала (v2.0.0-pre…) → install
#   sh perimeter-v2-server.sh rollback                      — прежняя версия (previous)
#   sh perimeter-v2-server.sh account <файл окружения|-> [файл моделей|->] — аккаунт для сессий (data/account.env, 0600; «-» — убрать) и модели (data/models.json); перезапускает host и хаб
#   sh perimeter-v2-server.sh account add <имя> <файл окружения> [файл моделей|->] [описание] · account remove <имя> · account list — профили аккаунтов (несколько на сервере)
#   sh perimeter-v2-server.sh uninstall-plan                — что уйдёт и сколько весит (только читает)
#   sh perimeter-v2-server.sh uninstall <данные 0|1> <сухой 0|1>
#   sh perimeter-v2-server.sh autoupdate on|off             — таймер: раз в час `update` (новее есть и ходы не идут — ставит)
# Под root — системные службы с User=<пользователь> (нет такого — создаётся); не под root — службы systemd самого
# пользователя (переживают выход из ssh с linger). Root службой не бывает.
# Раскладка у пользователя службы, ~/.perimeter-v2/:
#   app/<версия>/  hub.mjs host.mjs pair.mjs update.mjs, package.json + node_modules (Claude Code и node-pty — npm ci;
#                  node-pty без gcc/make/python3 не собрался — терминал запасным путём),
#                  node → ../../runtime/node-v<N>-linux-<arch>, web/ (пульт), perimeter-v2-server.sh
#   runtime/       свой Node с nodejs.org (sha256 закреплён в релизе)
#   caddy/         обратный прокси (официальный релиз, две контрольные суммы)
#   current → app/<версия>, previous → app/<версия> (откат)
#   data/          сессии, ленты, реестр устройств, пароль канала, окружение аккаунта
#   bin/perimeter-v2  команды: status · pair · devices · revoke · update · rollback · account · uninstall
# Три службы: perimeter-v2-host (движки, 8791), perimeter-v2-hub (клиенты, 8792) — обе только на 127.0.0.1;
# perimeter-v2-proxy (80/443) — только с доменом: HTTPS перед хабом и статикой пульта.
# Вывод — строки по-русски; «ОШИБКА: …» — отказ (код выхода не 0). Свои переменные службе — в
# <юнит>.service.d/*.conf (переносятся через обновления) или файлом окружения аккаунта при установке.
set -eu

BASE_NAME=.perimeter-v2
U_HOST=perimeter-v2-host
U_HUB=perimeter-v2-hub
U_PROXY=perimeter-v2-proxy
U_UPDATE=perimeter-v2-update
# порты только на 127.0.0.1; переменные — для стенда (установщик на другой паре портов рядом с настоящим)
HOST_PORT=${PERIMETER_HOST_PORT:-8791}
HUB_PORT=${PERIMETER_HUB_PORT:-8792}
BUSY_STATES='creating initializing working waiting_permission waiting_input'
RELEASE_FILES='hub.mjs host.mjs pair.mjs update.mjs package.json package-lock.json manifest.json build.env perimeter-v2-server.sh Caddyfile'
# только для проверок скрипта (временная домашняя папка): приложение и ssh-сеанс эту переменную не задают
TEST_HOME=${PERIMETER_V2_HOME:-}
NO_SYSTEMD=${PERIMETER_V2_NO_SYSTEMD:-}

log() { printf '%s\n' "$*"; }
fail() { printf 'ОШИБКА: %s\n' "$*"; exit 1; }

# MODE (system|user), SVC, SVC_HOME, BASE, UNIT_DIR — по аргументу и тому, кто запустил скрипт
setup() {
  if [ "$(id -u)" = 0 ]; then
    MODE=system
    UNIT_DIR=/etc/systemd/system
    SVC=${1:-}
    if [ -z "$SVC" ] || [ "$SVC" = - ]; then
      SVC=$(sed -n 's/^User=//p' "$UNIT_DIR/$U_HOST.service" 2>/dev/null | head -n 1 || true)
    fi
    if [ -z "$SVC" ]; then fail "под root нужно имя пользователя службы: install <папка> <пользователь> … (root службой не бывает)"; fi
    # на сервере уже стоит Perimeter v2 (юнит с User=) — продолжаем под его пользователем, какое бы имя ни передали:
    # иначе рядом с первой установкой завелась бы вторая (16.12: приложение попросило perimeter, а стоял perimeterv2)
    if [ -f "$UNIT_DIR/$U_HOST.service" ]; then
      cur=$(sed -n 's/^User=//p' "$UNIT_DIR/$U_HOST.service" 2>/dev/null | head -n 1 || true)
      if [ -n "$cur" ] && [ "$cur" != "$SVC" ]; then log "Perimeter v2 здесь уже стоит под пользователем $cur — продолжаю под ним"; SVC=$cur; fi
    fi
    if ! getent passwd "$SVC" >/dev/null 2>&1; then
      useradd -m -s /bin/bash "$SVC" || fail "пользователя $SVC нет и создать не вышло"
      log "создан пользователь службы $SVC"
    fi
  else
    MODE=user
    SVC=$(id -un)
    # на сервере стоит системная установка — командует ею root (sudo), а не пользователь службы или ssh-пользователь
    if [ -f /etc/systemd/system/$U_HOST.service ]; then
      hint_home=$(sed -n 's/^WorkingDirectory=//p' /etc/systemd/system/$U_HOST.service 2>/dev/null | head -n 1 || true)
      fail "Perimeter v2 на этом сервере — системные службы (/etc/systemd/system/$U_HOST.service); команда — от root: sudo ${hint_home:-~}/$BASE_NAME/bin/perimeter-v2 ${cmd_name:-status}"
    fi
    if [ -n "${1:-}" ] && [ "$1" != - ] && [ "$1" != "$SVC" ]; then
      fail "вход не под root: служба работает только под $SVC, а не под $1"
    fi
    UNIT_DIR=${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user
    # в ssh-команде без сеанса systemd переменной может не быть
    if [ -z "${XDG_RUNTIME_DIR:-}" ]; then XDG_RUNTIME_DIR=/run/user/$(id -u); export XDG_RUNTIME_DIR; fi
  fi
  SVC_HOME=$(getent passwd "$SVC" | cut -d: -f6 || true)
  if [ -n "$TEST_HOME" ]; then SVC_HOME=$TEST_HOME; fi
  BASE=$SVC_HOME/$BASE_NAME
}

sysd() {
  [ -n "$NO_SYSTEMD" ] && return 0
  if [ "$MODE" = system ]; then systemctl "$@" </dev/null; else systemctl --user "$@" </dev/null; fi
}

journal_tail() {
  [ -n "$NO_SYSTEMD" ] && return 0
  if [ "$MODE" = system ]; then journalctl -u "$1" -n 12 --no-pager -o cat </dev/null 2>/dev/null || true
  else journalctl --user -u "$1" -n 12 --no-pager -o cat </dev/null 2>/dev/null || true
  fi
}

# команда от имени пользователя службы (под root — через runuser, иначе как есть)
as_svc() {
  if [ "$MODE" = system ]; then
    command -v runuser >/dev/null 2>&1 || fail "нет runuser (util-linux) — не могу действовать от имени $SVC"
    runuser -u "$SVC" -- env HOME="$SVC_HOME" ${TEST_HOME:+PERIMETER_V2_HOME=$TEST_HOME} "$@"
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

# кто отвечает на 127.0.0.1:<порт>: строка 1 — версия хаба (event:hello → server.version), строка 2 — сессий в работе
hello() {
  [ -n "$1" ] && [ -x "$1" ] || return 1
  "$1" -e '
    const ws = new WebSocket("ws://127.0.0.1:" + process.argv[1]);
    const busyStates = process.argv[2].split(" ");
    const t = setTimeout(() => process.exit(2), 4000);
    let version = "", listed = false;
    ws.onopen = () => ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: "install-check", type: "cmd:hello", proto: 2, lastSeq: {} }));
    ws.onmessage = (e) => {
      let f;
      try { f = JSON.parse(String(e.data)); } catch { return; }
      if (f.type === "event:hello") { version = (f.server || {}).version || ""; return; }
      if (f.id === "install-check" && f.ok && !listed) { listed = true; ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: "install-list", type: "cmd:session.list" })); return; }
      if (f.id === "install-list") {
        const busy = ((f.data || {}).sessions || []).filter((s) => busyStates.includes(s.state)).length;
        console.log(version + "\n" + busy);
        clearTimeout(t);
        ws.close();
        process.exit(0);
      }
    };
    ws.onerror = () => process.exit(1);
  ' "$2" "$BUSY_STATES" </dev/null 2>/dev/null
}

# ждать до N полусекунд, пока на порту не ответит хаб нужной версии (пусто — любой)
wait_version() {
  i=0
  while [ "$i" -lt "$1" ]; do
    i=$((i + 1))
    sleep 0.5
    got=$(hello "$(any_node || true)" "$2" | sed -n 1p || true)
    if [ -n "$got" ]; then
      if [ -z "${3:-}" ] || [ "$got" = "$3" ]; then return 0; fi
    fi
  done
  return 1
}

domain_current() {
  if [ -f "$BASE/proxy.env" ]; then sed -n 's/^PERIMETER_DOMAIN=//p' "$BASE/proxy.env" | head -n 1; fi
}

# одна установка за раз; зависшая блокировка старше часа снимается; вложенный вызов (update → install) — уже под ней
lock() {
  if [ "${LOCK_HELD:-}" = 1 ]; then return 0; fi
  mkdir -p "$BASE"
  # каталог — пользователя службы: подготовку версии и данные пишет он, root раскладывает только ссылки и юниты
  if [ "$MODE" = system ]; then chown "$SVC:" "$BASE"; fi
  if ! mkdir "$BASE/.lock" 2>/dev/null; then
    if [ -n "$(find "$BASE/.lock" -maxdepth 0 -mmin +60 2>/dev/null)" ]; then
      rmdir "$BASE/.lock"; mkdir "$BASE/.lock"
    else
      fail "на сервере уже идёт установка (если нет — удалите $BASE/.lock)"
    fi
  fi
  LOCK_HELD=1
  trap 'rmdir "$BASE/.lock" 2>/dev/null || true' EXIT
}

# current → $1, previous → $2 (пусто — убрать previous)
link_to() {
  ln -sfn "app/$1" "$BASE/current.new"
  mv -Tf "$BASE/current.new" "$BASE/current"
  if [ -n "${2:-}" ]; then
    ln -sfn "app/$2" "$BASE/previous.new"
    mv -Tf "$BASE/previous.new" "$BASE/previous"
  else
    rm -f "$BASE/previous"
  fi
  if [ "$MODE" = system ]; then
    chown -h "$SVC:" "$BASE/current"
    if [ -L "$BASE/previous" ]; then chown -h "$SVC:" "$BASE/previous"; fi
  fi
}

# не поднявшаяся версия (если на неё уже ничто не ссылается) — прочь
drop_failed() {
  if [ "$(readlink "$BASE/current" 2>/dev/null || true)" != "app/$1" ] && [ "$(readlink "$BASE/previous" 2>/dev/null || true)" != "app/$1" ]; then
    rm -rf "${BASE:?}/app/$1"
    log "неудачная версия $1 удалена"
  fi
}

# старые версии (кроме current и previous) и неиспользуемые Node — прочь
cleanup() {
  c=$(readlink "$BASE/current" 2>/dev/null || true); c=${c#app/}
  p=$(readlink "$BASE/previous" 2>/dev/null || true); p=${p#app/}
  for d in "$BASE"/app/*; do
    [ -d "$d" ] || continue
    n=$(basename "$d")
    if [ "$n" = "$c" ] || [ "$n" = "$p" ]; then continue; fi
    rm -rf "$d"
    log "удалена старая версия $n"
  done
  keep=" $(basename "$(readlink "$BASE/app/$c/node" 2>/dev/null || echo -)") $(basename "$(readlink "$BASE/app/$p/node" 2>/dev/null || echo -)") "
  for r in "$BASE"/runtime/*; do
    [ -d "$r" ] || continue
    n=$(basename "$r")
    case $keep in *" $n "*) continue ;; esac
    rm -rf "$r"
    log "удалён неиспользуемый $n"
  done
}

check_linger() {
  l=$(loginctl show-user "$SVC" -p Linger --value 2>/dev/null || echo no)
  if [ "$l" = yes ]; then return 0; fi
  loginctl enable-linger "$SVC" >/dev/null 2>&1 || true
  l=$(loginctl show-user "$SVC" -p Linger --value 2>/dev/null || echo no)
  if [ "$l" = yes ]; then log "linger включён — службы живут без входа по ssh"
  else log "ВНИМАНИЕ: linger выключен — службы остановятся после выхода из ssh; один раз под root: loginctl enable-linger $SVC"
  fi
}

# ─── юниты ────────────────────────────────────────────────────────────────────────────────────────────────────

# служебные Environment= нынешнего юнита — не переносить (их пишет установщик); прочие (окружение аккаунта,
# PATH) — переносить: их добавлял человек или прежняя установка
keep_env() {
  if [ -f "$UNIT_DIR/$1.service" ]; then
    grep '^Environment=' "$UNIT_DIR/$1.service" | grep -v -e '^Environment=PERIMETER_' -e '^Environment=XDG_' -e '^Environment=HOME=' || true
  fi
}

# PATH всегда есть (Claude Code зовёт git и прочее); строка Environment=PATH= из прежнего юнита важнее
with_path() {
  case $1 in *Environment=PATH=*) printf '%s' "$1" ;; *) printf 'Environment=PATH=/usr/local/bin:/usr/bin:/bin\n%s' "$1" ;; esac
}

# юнит службы. ENV — Environment= строки через перевод строки; EXTRA — прочие строки [Service] через перевод строки.
# Файл переписывается установщиком; свои переменные — в <юнит>.service.d/*.conf (устанавливает человек).
write_unit() {
  name=$1; desc=$2; after=$3; exec=$4; ENV=$5; EXTRA=${6:-}
  file=$UNIT_DIR/$name.service
  if [ "$MODE" = system ]; then wanted=multi-user.target; else wanted=default.target; fi
  mkdir -p "$(dirname "$file")"
  new=$file.new
  {
    printf '%s\n' "# $desc — ставит и обновляет установщик Perimeter v2. Файл переписывается им;" \
      "# свои переменные — в $name.service.d/*.conf." "[Unit]" "Description=$desc" "After=$after" "Wants=$after" "" "[Service]" "Type=simple"
    if [ "$MODE" = system ]; then printf '%s\n' "User=$SVC"; fi
    printf '%s\n' "WorkingDirectory=$SVC_HOME" "Environment=HOME=$SVC_HOME"
    printf '%s\n' "$ENV"
    printf '%s\n' "ExecStart=$exec" "Restart=always" "RestartSec=3"
    [ -n "$EXTRA" ] && printf '%s\n' "$EXTRA"
    printf '%s\n' "" "[Install]" "WantedBy=$wanted"
  } >"$new"
  if [ -f "$file" ] && cmp -s "$new" "$file"; then
    rm -f "$new"
  else
    mv "$new" "$file"
    chmod 644 "$file"
    log "юнит записан: $file"
  fi
}

write_units() {
  ver=$1; domain=$2; envfile=$3
  if [ -f "$envfile" ]; then
    install -m 600 "$envfile" "$BASE/data/account.env"
    chown "$SVC:" "$BASE/data/account.env" 2>/dev/null || true
    log "окружение аккаунта: $BASE/data/account.env (0600)"
  elif [ "$envfile" != - ]; then
    fail "файла окружения аккаунта нет: $envfile"
  fi
  # окружение аккаунта — drop-in, переживает переписывание юнита
  if [ -f "$BASE/data/account.env" ]; then
    mkdir -p "$UNIT_DIR/$U_HOST.service.d"
    printf '%s\n' "[Service]" "EnvironmentFile=$BASE/data/account.env" >"$UNIT_DIR/$U_HOST.service.d/90-account.conf"
  fi
  host_extra="KillMode=control-group
RestartStopSec=5"
  # свои переменные прокси (например, токен DNS-провайдера для сертификатов через DNS-challenge) — в этом файле
  proxy_extra="EnvironmentFile=-$BASE/proxy.extra.env
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=$BASE
ProtectHome=read-only"
  if [ "$MODE" = system ]; then
    proxy_extra="AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
$proxy_extra"
  fi
  hub_common="Environment=PERIMETER_DATA=$BASE/data
Environment=PERIMETER_HUB_PORT=$HUB_PORT
Environment=PERIMETER_HOST_URL=ws://127.0.0.1:$HOST_PORT
Environment=PERIMETER_HOST_TOKEN_FILE=$BASE/data/host-token
Environment=PERIMETER_DEVICES_FILE=$BASE/data/devices.json
Environment=PERIMETER_MODELS_FILE=$BASE/data/models.json
Environment=PERIMETER_PROFILES_FILE=$BASE/data/profiles.json
Environment=PERIMETER_VERSION=$ver
$(with_path "$(keep_env "$U_HUB")")"
  if [ -n "$domain" ] && [ "$domain" != - ]; then
    hub_env="Environment=PERIMETER_PUBLIC_ORIGIN=https://$domain
$hub_common"
  else
    hub_env=$hub_common
  fi
  write_unit "$U_HOST" "Perimeter v2 engine host (движки сессий, реестр)" "network-online.target" \
    "$BASE/current/node/bin/node $BASE/current/host.mjs" \
    "Environment=PERIMETER_DATA=$BASE/data
Environment=PERIMETER_PROFILES_FILE=$BASE/data/profiles.json
Environment=PERIMETER_PROFILES_DIR=$BASE/data/profiles
Environment=PERIMETER_HOST_PORT=$HOST_PORT
Environment=PERIMETER_HOST_TOKEN_FILE=$BASE/data/host-token
Environment=PERIMETER_VERSION=$ver
$(with_path "$(keep_env "$U_HOST")")" "$host_extra"
  write_unit "$U_HUB" "Perimeter v2 hub (клиенты, реестр, журнал ленты)" "$U_HOST.service network-online.target" \
    "$BASE/current/node/bin/node $BASE/current/hub.mjs" "$hub_env"
  if [ -n "$domain" ] && [ "$domain" != - ]; then
    proxy_kept=$(keep_env "$U_PROXY" | grep -v '^Environment=XDG_' || true)
    write_unit "$U_PROXY" "Perimeter v2 proxy (HTTPS: пульт и сокет хаба)" "$U_HUB.service" \
      "$BASE/caddy/caddy run --config $BASE/Caddyfile --adapter caddyfile" \
      "Environment=XDG_DATA_HOME=$BASE/caddy/data
Environment=XDG_CONFIG_HOME=$BASE/caddy/config
Environment=XDG_CACHE_HOME=$BASE/caddy/cache
Environment=PERIMETER_DOMAIN=$domain
Environment=PERIMETER_WEB_ROOT=$BASE/current/web
Environment=PERIMETER_HUB_ADDR=127.0.0.1:$HUB_PORT
$proxy_kept" "$proxy_extra"
    cp "$BASE/current/Caddyfile" "$BASE/Caddyfile"
    printf '%s\n' "PERIMETER_DOMAIN=$domain" "PERIMETER_WEB_ROOT=$BASE/current/web" "PERIMETER_HUB_ADDR=127.0.0.1:$HUB_PORT" >"$BASE/proxy.env"
  else
    rm -f "$UNIT_DIR/$U_PROXY.service"
    rm -f "$BASE/proxy.env"
  fi
}

enable_units() {
  sysd daemon-reload
  for u in $U_HOST $U_HUB; do sysd enable "$u" >/dev/null 2>&1 || true; done
  if [ -f "$UNIT_DIR/$U_PROXY.service" ]; then sysd enable "$U_PROXY" >/dev/null 2>&1 || true; fi
}

start_units() {
  if [ -n "$NO_SYSTEMD" ]; then log "юниты записаны, но не запущены (PERIMETER_V2_NO_SYSTEMD)"; return 0; fi
  # юниты только что переписаны (откат, возврат при неудачном обновлении): без reload systemd перезапустит по старым
  sysd daemon-reload
  sysd restart "$U_HOST"
  # пароль канала создаёт хост первым запуском: даём ему до 15 с, чтобы хаб не перезапускался лишний раз
  i=0
  while [ "$i" -lt 30 ] && [ ! -s "$BASE/data/host-token" ]; do i=$((i + 1)); sleep 0.5; done
  sysd restart "$U_HUB"
  if [ -f "$UNIT_DIR/$U_PROXY.service" ]; then sysd restart "$U_PROXY" || true; fi
}

# прокси: под обычным пользователем порты 80/443 — только с правом на них (setcap один раз под root)
proxy_ports_hint() {
  [ -f "$UNIT_DIR/$U_PROXY.service" ] || return 0
  [ "$MODE" = user ] || return 0
  if command -v getcap >/dev/null 2>&1 && getcap "$BASE/caddy/caddy" 2>/dev/null | grep -q cap_net_bind_service; then return 0; fi
  setcap cap_net_bind_service=+ep "$BASE/caddy/caddy" >/dev/null 2>&1 && { log "прокси дано право на порты 80/443 (setcap)"; return 0; }
  log "ВНИМАНИЕ: прокси не откроет 80/443 — у $SVC нет на них права; один раз под root: setcap cap_net_bind_service=+ep $BASE/caddy/caddy"
}

check_proxy() {
  domain=$(domain_current)
  [ -n "$domain" ] || return 0
  [ -n "$NO_SYSTEMD" ] && return 0
  command -v curl >/dev/null 2>&1 || { log "нет curl — ответ прокси не проверяю"; return 0; }
  # в домене может быть порт (стенд: localhost:8443) — curl --resolve хочет хост и порт порознь
  host=$domain; port=443
  case $domain in *:*) host=${domain%:*}; port=${domain#*:} ;; esac
  i=0
  while [ "$i" -lt 40 ]; do
    i=$((i + 1))
    code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 5 --resolve "$host:$port:127.0.0.1" "https://$domain/pair" 2>/dev/null || true)
    if [ "$code" = 200 ]; then log "пульт отвечает снаружи: https://$domain (сертификат получен)"; return 0; fi
    sleep 1.5
  done
  log "ВНИМАНИЕ: https://$domain не ответил за минуту — смотрите журнал прокси ниже; частые причины: домен ещё не указывает на сервер, закрыты 80/443, нет права на порты"
  journal_tail "$U_PROXY"
}

# ─── команды ───────────────────────────────────────────────────────────────────────────────────────────────────

# ─── удалённый браузер (Э3-3): какие пакеты нужны ───────────────────────────────────────────────────────────
# Chromium на машине хоста запускается самим хостом (panels/rbrowser.ts): Linux с Xvfb — с окном на виртуальном
# экране (сайты за Cloudflare не принимают headless), иначе headless; Xvfb поднимает хост, в юнит DISPLAY не пишем.
# Пакеты — как «features» установщика беты (perimeter-server.sh): apt install chromium xvfb fonts-dejavu-core
# (Ubuntu: chromium — только snap, под службой не стартует — браузер руками, docs/deploy.md «Удалённый браузер»).

os_id() { (. /etc/os-release 2>/dev/null; printf '%s' "${ID:-}"); }

# не-snap браузер в PATH (chromium, chromium-browser, google-chrome, google-chrome-stable, chrome-headless-shell);
# PERIMETER_CHROMIUM — явный путь (его же читает хост); snap-обёртка не считается — под службой не стартует
find_browser() {
  if [ -n "${PERIMETER_CHROMIUM:-}" ] && [ -x "$PERIMETER_CHROMIUM" ]; then printf '%s' "$PERIMETER_CHROMIUM"; return 0; fi
  for b in chromium chromium-browser google-chrome google-chrome-stable chrome-headless-shell; do
    p=$(command -v "$b" 2>/dev/null || true)
    case $p in '' | /snap/*) ;; *) printf '%s' "$p"; return 0 ;; esac
  done
  if [ -n "$SVC_HOME" ] && [ -x "$SVC_HOME/.local/bin/chrome-headless-shell" ]; then printf '%s' "$SVC_HOME/.local/bin/chrome-headless-shell"; fi
  return 0
}

cmd_status() {
  setup "${1:-}"
  log "mode=$MODE"
  log "ssh_user=$(id -un)"
  log "svc_user=$SVC"
  log "svc_home=$SVC_HOME"
  log "base=$BASE"
  log "arch=$(uname -m)"
  if command -v systemctl >/dev/null 2>&1; then log "systemd=yes"; else log "systemd=no"; fi
  for u in $U_HOST $U_HUB $U_PROXY; do
    if [ -f "$UNIT_DIR/$u.service" ]; then log "unit_$u=yes"; else log "unit_$u=no"; fi
  done
  log "active_host=$(sysd is-active "$U_HOST" 2>/dev/null || true)"
  log "active_hub=$(sysd is-active "$U_HUB" 2>/dev/null || true)"
  log "active_proxy=$(sysd is-active "$U_PROXY" 2>/dev/null || true)"
  log "current=$(readlink "$BASE/current" 2>/dev/null || true)"
  log "previous=$(readlink "$BASE/previous" 2>/dev/null || true)"
  log "domain=$(domain_current)"
  if [ -f "$BASE/data/account.env" ]; then log "account=yes"; else log "account=no"; fi
  if [ -f "$BASE/data/models.json" ]; then log "models=yes"; else log "models=no"; fi
  log "profiles=$("$(any_node || true)" -e 'try{const r=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Array.isArray(r.profiles)?r.profiles.length:0)}catch{console.log(0)}' "$BASE/data/profiles.json" 2>/dev/null || echo 0)"
  if [ -f "$UNIT_DIR/$U_UPDATE.timer" ]; then log "autoupdate=on"; else log "autoupdate=off"; fi
  if [ "$MODE" = user ]; then log "linger=$(loginctl show-user "$SVC" -p Linger --value 2>/dev/null || echo unknown)"; fi
  # системные пакеты полного функционала: git — клон проектов, gcc/make/python3 — сборка node-pty (терминал с настоящим pty),
  # xvfb и chromium — удалённый браузер (Э3-3: Chromium на машине хоста с окном на виртуальном экране)
  missing=
  pkgcheck() { command -v "$2" >/dev/null 2>&1 || missing="$missing $1"; }
  pkgcheck git git
  pkgcheck gcc gcc
  pkgcheck make make
  pkgcheck python3 python3
  pkgcheck xvfb Xvfb
  # браузер: chromium / chromium-browser / google-chrome / chrome-headless-shell; snap-обёртка (Ubuntu) под службой не стартует — не считается
  if [ -z "$(find_browser)" ]; then missing="$missing chromium"; fi
  log "packages_missing=${missing# }"
  if command -v apt-get >/dev/null 2>&1; then log "pkg_manager=apt"; else log "pkg_manager=none"; fi
  case "$(os_id)" in ubuntu) log "browser_note=в Ubuntu chromium — только snap, под службой он не стартует: поставьте не-snap браузер (Google Chrome или chrome-headless-shell в ~/.local/bin) или PERIMETER_CHROMIUM=путь"; esac
  out=$(hello "$(any_node || true)" "$HUB_PORT" || true)
  log "running=$(printf '%s\n' "$out" | sed -n 1p)"
  log "busy=$(printf '%s\n' "$out" | sed -n 2p)"
}

# под пользователем службы: Node, папка версии, npm ci (Claude Code), прокси
cmd_prepare() {
  stage=$1
  [ -f "$stage/build.env" ] || fail "в $stage нет build.env — это не папка релиза"
  . "$stage/build.env"
  [ -n "$TEST_HOME" ] || BASE=$HOME/$BASE_NAME
  detect_arch
  case $ARCH in x64) want=$NODE_SHA256_X64 ;; arm64) want=$NODE_SHA256_ARM64 ;; esac
  rt=node-v$NODE_VERSION-linux-$ARCH
  node_dir=$BASE/runtime/$rt
  mkdir -p "$BASE/runtime" "$BASE/app" "$BASE/data"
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
  dir=$BASE/app/$VERSION
  if [ -f "$dir/.ok" ]; then
    log "версия $VERSION уже разложена — беру её"
  else
    rm -rf "$dir.tmp"
    mkdir -p "$dir.tmp"
    for f in $RELEASE_FILES; do cp "$stage/$f" "$dir.tmp/$f"; done
    cp -R "$stage/web" "$dir.tmp/web"
    chmod 755 "$dir.tmp/perimeter-v2-server.sh"
    ln -s "../../runtime/$rt" "$dir.tmp/node"
    log "Claude Code и node-pty: npm ci (около 340 МБ, качает сервер)…"
    if ! (cd "$dir.tmp" && PATH="$node_dir/bin:$PATH" "$node_dir/bin/npm" ci --omit=dev --no-audit --no-fund --loglevel=error </dev/null 2>&1); then
      rm -rf "$dir.tmp"; fail "npm ci не прошёл"
    fi
    cc=$dir.tmp/node_modules/@anthropic-ai/claude-agent-sdk-linux-$ARCH/claude
    [ -x "$cc" ] || { rm -rf "$dir.tmp"; fail "Claude Code для linux-$ARCH не поставился (нет $cc)"; }
    log "Claude Code $(timeout 30 "$cc" --version </dev/null 2>/dev/null | head -n 1 || echo '?')"
    # node-pty — optional: без gcc/make/python3 его install-скрипт не собрался, npm ci прошёл мимо — терминал запасным путём
    # (util-linux script или pipe); сборка есть, но модуля нет (gyp споткнулся) и make в системе — повторяем сборку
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
  fi
  # обратный прокси — официальный бинарь, закреплённый в релизе; нужен только с доменом, кладём заранее
  if [ "$ARCH" != x64 ]; then log "прокси: для $ARCH бинарь в релизе не закреплён — вход снаружи (домен) недоступен"; return 0; fi
  if [ -x "$BASE/caddy/caddy" ] && [ "$(cat "$BASE/caddy/VERSION" 2>/dev/null || true)" = "$CADDY_VERSION" ]; then
    log "прокси Caddy $CADDY_VERSION уже есть"
  else
    name=caddy_${CADDY_VERSION}_linux_amd64.tar.gz
    base="https://github.com/caddyserver/caddy/releases/download/v$CADDY_VERSION"
    if [ -n "${PERIMETER_CADDY_TGZ:-}" ] && [ -f "$PERIMETER_CADDY_TGZ" ]; then
      cp "$PERIMETER_CADDY_TGZ" "$BASE/caddy.tgz"
      log "прокси Caddy $CADDY_VERSION: архив из $PERIMETER_CADDY_TGZ"
    else
      log "прокси Caddy $CADDY_VERSION: качаю с github.com…"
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
    log "прокси Caddy $CADDY_VERSION поставлен"
  fi
}

# команды на сервере одним словом: status · pair · devices · revoke · update · rollback · uninstall-plan · uninstall
write_shim() {
  mkdir -p "$BASE/bin"
  cat >"$BASE/bin/perimeter-v2" <<EOF
#!/bin/sh
# Perimeter v2 на этом сервере. Команды:
#   perimeter-v2 status                     что стоит и работает
#   perimeter-v2 pair [имя устройства]      спарить устройство по QR (ссылка и код — здесь, подтверждение — «y»)
#   perimeter-v2 link [имя]                 только ссылка и код, без ожидания
#   perimeter-v2 devices                    список устройств
#   perimeter-v2 revoke <отпечаток|имя>     отозвать устройство — соединения закрываются сразу
#   perimeter-v2 update                     новейший релиз канала (v2.0.0-pre…)
#   perimeter-v2 rollback                   прежняя версия
#   perimeter-v2 account <файл|-> [модели|->] аккаунт для сессий (файл окружения, 0600) и модели ({ default?, models }) или убрать («-»)
#   perimeter-v2 account add <имя> <файл> [модели|->] [описание]   профиль аккаунта (несколько аккаунтов на сервере)
#   perimeter-v2 account remove <имя> | account list
#   perimeter-v2 autoupdate on|off          таймер: раз в час проверять релизы и ставить, когда свободно
#   perimeter-v2 uninstall-plan | uninstall что уйдёт с сервера | убрать Perimeter v2
BASE=\$(cd "\$(dirname "\$0")/.." && pwd)
cmd=\${1:-status}
[ \$# -gt 0 ] && shift
case \$cmd in
  pair | link | devices | revoke) exec "\$BASE/current/node/bin/node" "\$BASE/current/pair.mjs" "\$cmd" "\$@" ;;
  help | --help) sed -n '2,10p' "\$0"; exit 0 ;;
  # всё остальное — установщику текущей версии (он сам знает свои команды и печатает подсказку): обновление
  # запускает прежний установщик, и «белый список» команд в shim'е отставал бы на версию
  *) exec sh "\$BASE/current/perimeter-v2-server.sh" "\$cmd" "\$@" ;;
esac
EOF
  chmod 755 "$BASE/bin/perimeter-v2"
  log "команды: $BASE/bin/perimeter-v2 (status · pair · devices · revoke · update · rollback · uninstall)"
}

cmd_install() {
  stage=$1
  user=${2:--}
  domain=${3:--}
  envfile=${4:--}
  [ -f "$stage/build.env" ] || fail "первый аргумент — папка релиза (с build.env), а не «$stage»"
  setup "$user"
  lock
  . "$stage/build.env"
  was=$(readlink "$BASE/current" 2>/dev/null || true); was=${was#app/}
  if [ -n "$was" ] && [ "$was" = "$VERSION" ] && [ -f "$BASE/app/$was/.ok" ]; then
    log "версия $VERSION уже разложена"
  else
    # установка и подготовка — от имени пользователя службы; переключение и юниты — от того, кто запустил
    if [ "$MODE" = system ]; then
      # сцена релиза пользователю службы может быть нечитаема (загрузчик кладёт её в /tmp с правами root, или /root):
      # работаем с копией в его каталоге; архив прокси (стенд) — туда же
      rm -rf "$BASE/.stage"
      cp -R "$stage" "$BASE/.stage"
      if [ -n "${PERIMETER_CADDY_TGZ:-}" ] && [ -f "$PERIMETER_CADDY_TGZ" ]; then cp "$PERIMETER_CADDY_TGZ" "$BASE/.stage/caddy.tgz"; PERIMETER_CADDY_TGZ=$BASE/.stage/caddy.tgz; fi
      chown -R "$SVC:" "$BASE/.stage"
      PERIMETER_CADDY_TGZ=${PERIMETER_CADDY_TGZ:-} as_svc sh "$BASE/.stage/perimeter-v2-server.sh" prepare "$BASE/.stage"
      rm -rf "$BASE/.stage"
    else
      cmd_prepare "$stage"
    fi
  fi
  # прежняя версия (для отката): до обновления — та, что стояла; та же версия заново (приложение переподключилось и
  # «обновило» повторно) — прежняя не трогается, иначе повторный install той же версии сжигал путь отката
  prev=""
  if [ -n "$was" ] && [ "$was" != "$VERSION" ]; then prev=$was
  elif [ "$was" = "$VERSION" ]; then prev=$(readlink "$BASE/previous" 2>/dev/null || true); prev=${prev#app/}
  fi
  link_to "$VERSION" "$prev"
  # домен убрали (-): проксирующую службу гасим, прежний домен оставляем, если новый не задан
  cur_domain=$(domain_current)
  if [ "$domain" = - ] && [ -n "$cur_domain" ]; then domain=$cur_domain; fi
  write_units "$VERSION" "$domain" "$envfile"
  write_shim
  enable_units
  start_units
  if [ -n "$NO_SYSTEMD" ]; then cleanup; log "готово (без запуска): $BASE, версия $VERSION"; return 0; fi
  if ! wait_version 60 "$HUB_PORT" "$VERSION"; then
    log "хаб не ответил нужной версией за 30 с — журнал:"
    journal_tail "$U_HUB"
    journal_tail "$U_HOST"
    if [ -n "$was" ] && [ "$was" != "$VERSION" ]; then
      log "возвращаю прежнюю версию $was"
      link_to "$was" ""
      write_units "$was" "$domain" -
      start_units
      wait_version 60 "$HUB_PORT" "$was" || true
      drop_failed "$VERSION"
      fail "новая версия не поднялась — откатил на $was"
    fi
    drop_failed "$VERSION"
    fail "хаб не поднялся"
  fi
  log "хаб $VERSION отвечает на 127.0.0.1:$HUB_PORT"
  [ "$MODE" = user ] && check_linger
  proxy_ports_hint
  check_proxy
  cleanup
  log "готово: Perimeter v2 $VERSION · данные $BASE/data"
  log "первое устройство: $BASE/bin/perimeter-v2 pair — QR и код прямо в терминале"
}

cmd_rollback() {
  setup "${1:-}"
  was=$(readlink "$BASE/previous" 2>/dev/null || true); was=${was#app/}
  [ -n "$was" ] || fail "откатывать не на что: прежней версии нет"
  cur=$(readlink "$BASE/current" 2>/dev/null || true); cur=${cur#app/}
  lock
  link_to "$was" "$cur"
  # домен — какой был: юнит прокси и публичный адрес хаба переживают откат
  domain=$(domain_current); [ -n "$domain" ] || domain=-
  write_units "$was" "$domain" -
  start_units
  if [ -n "$NO_SYSTEMD" ]; then log "откатилось на $was (без запуска — PERIMETER_V2_NO_SYSTEMD)"; return 0; fi
  wait_version 60 "$HUB_PORT" "$was" || fail "прежняя версия $was не ответила"
  log "откатилось на $was"
}

cmd_update() {
  yes=0; tag=
  while [ $# -gt 0 ]; do
    case $1 in --yes) yes=1 ;; --tag) shift; tag=${1:-} ;; esac
    shift
  done
  setup
  [ -x "$BASE/current/node/bin/node" ] || fail "Perimeter v2 здесь не установлен"
  cur=$(readlink "$BASE/current" 2>/dev/null || true); cur=${cur#app/}
  lock
  log "ищу новее $cur в релизах (теги v2.0.0-pre…)…"
  set +e
  "$BASE/current/node/bin/node" "$BASE/current/update.mjs" --current "$cur" --to "$BASE/.update" ${tag:+--tag "$tag"}
  code=$?
  set -e
  [ "$code" = 10 ] && { log "новее нет: $cur — последняя"; return 0; }
  [ "$code" = 0 ] || fail "не получилось скачать релиз (код $code)"
  # ходы в сессиях не обрываем: обновление ждёт их конца (повтор — командой ещё раз или таймером)
  busy=$(hello "$BASE/current/node/bin/node" "$HUB_PORT" | sed -n 2p || true)
  if [ "${busy:-0}" != 0 ] && [ "$yes" != 1 ]; then
    log "ОТЛОЖЕНО: в сессиях идут ходы ($busy) — обновится, когда закончатся (perimeter-v2 update ещё раз)"
    return 0
  fi
  if [ "${busy:-0}" != 0 ]; then log "ВНИМАНИЕ: обновляю при идущих ходах (--yes): хост перезапустится, ходы будут остановлены"; fi
  # ставит установщик НОВОЙ версии: юниты, shim и их переменные — её (прежний знал бы только прежние: так после
  # обновления юниты оставались без новых переменных, а shim — без новых команд); блокировку держит этот процесс
  LOCK_HELD=1 sh "$BASE/.update/perimeter-v2-server.sh" install "$BASE/.update" - -
  rm -rf "$BASE/.update"
}

# автообновление с канала: таймер раз в час зовёт `update` — новее есть и в сессиях не идут ходы → ставит; идёт ход —
# в следующий раз. Под root служба таймера работает от root (только root пишет системные юниты и перезапускает службы).
cmd_autoupdate() {
  mode=${1:-status}
  setup
  timer=$UNIT_DIR/$U_UPDATE.timer
  case $mode in
    on)
      mkdir -p "$(dirname "$timer")"
      as=
      if [ "$MODE" = system ]; then as="User=root"; fi
      printf '%s\n' "# Perimeter v2 — автообновление с канала (v2.0.0-pre…). Ставит и убирает: perimeter-v2 autoupdate on|off." \
        "[Unit]" "Description=Perimeter v2 update timer (проверка релизов канала)" "" "[Timer]" "OnCalendar=hourly" "RandomizedDelaySec=15m" "Persistent=true" "" \
        "[Install]" "WantedBy=timers.target" >"$timer"
      printf '%s\n' "[Unit]" "Description=Perimeter v2 update (новее есть и ходы не идут — ставит)" "After=network-online.target" "Wants=network-online.target" "" \
        "[Service]" "Type=oneshot" ${as:+"$as"} "ExecStart=/bin/sh $BASE/current/perimeter-v2-server.sh update" >"$UNIT_DIR/$U_UPDATE.service"
      chmod 644 "$timer" "$UNIT_DIR/$U_UPDATE.service"
      sysd daemon-reload
      sysd enable --now "$U_UPDATE.timer" >/dev/null 2>&1 || true
      if [ -n "$NO_SYSTEMD" ]; then log "автообновление: таймер записан ($timer), но не включён (PERIMETER_V2_NO_SYSTEMD)"; return 0; fi
      log "автообновление включено: раз в час проверяю релизы канала; новее есть и в сессиях не идут ходы — поставлю"
      ;;
    off)
      sysd disable --now "$U_UPDATE.timer" >/dev/null 2>&1 || true
      rm -f "$timer" "$UNIT_DIR/$U_UPDATE.service"
      sysd daemon-reload
      log "автообновление выключено"
      ;;
    status)
      if [ -f "$timer" ]; then log "autoupdate=on"; else log "autoupdate=off"; fi
      ;;
    *) fail "autoupdate on|off" ;;
  esac
}

# аккаунт для сессий: по умолчанию — data/account.env (0600, пользователь службы) + drop-in юнита хоста и файл моделей
# (→ data/models.json, хаб отдаёт список в рукопожатии); «-» — убрать. Профили (несколько аккаунтов на сервере):
#   account add <имя> <файл окружения> [файл моделей|-] [описание] — реестр data/profiles.json (без секретов: имя,
#   описание, модели), env → data/profiles/<имя>.env (0600) — читает хост при запуске сессии с профилем;
#   account remove <имя> · account list. Меняют юниты/файлы — перезапускают host и хаб; при идущих ходах отказывают.
cmd_account() {
  case "${1:-}" in
    add) shift; account_add "$@" ;;
    remove) shift; account_remove "$@" ;;
    list) shift; account_list "$@" ;;
    *) account_default "$@" ;;
  esac
}

# файл — JSON (иначе — не 0)
json_ok() { "$(any_node || true)" -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$1" 2>/dev/null; }

# сменить аккаунт/профили при идущих ходах нельзя: host перезапустится и остановит движки
account_busy_guard() {
  busy=$(hello "$(any_node || true)" "$HUB_PORT" | sed -n 2p || true)
  if [ "${busy:-0}" != 0 ]; then fail "в сессиях идут ходы ($busy) — аккаунт сменю, когда они закончатся"; fi
}

# юниты/файлы аккаунта переписаны — host и хаб перезапуск (модели и профили читают при старте; телефоны переподключаются сами)
account_restart() {
  if [ -n "$NO_SYSTEMD" ]; then log "аккаунт записан, юниты не перезапущены (PERIMETER_V2_NO_SYSTEMD)"; return 0; fi
  sysd daemon-reload
  sysd restart "$U_HOST"
  sysd restart "$U_HUB"
  sleep 1
  log "host=$(sysd is-active "$U_HOST" 2>/dev/null || true) hub=$(sysd is-active "$U_HUB" 2>/dev/null || true)"
}

account_add() {
  pname=${1:-}; envfile=${2:-}; modelfile=${3:--}; desc=${4:-}
  setup "${5:-}"
  ver=$(readlink "$BASE/current" 2>/dev/null || true); ver=${ver#app/}
  [ -n "$ver" ] || fail "Perimeter v2 здесь не установлен — сначала install"
  echo "$pname" | grep -Eq '^[a-z0-9][a-z0-9_-]{0,39}$' || fail "имя профиля — слаг из латиницы, цифр, - и _ (до 40 знаков): $pname"
  [ -f "$envfile" ] || fail "файла окружения аккаунта нет: $envfile"
  if [ "$modelfile" != - ]; then [ -f "$modelfile" ] || fail "файла моделей нет: $modelfile"; json_ok "$modelfile" || fail "файл моделей — не JSON: $modelfile"; fi
  account_busy_guard
  lock
  mkdir -p "$BASE/data/profiles"; chmod 700 "$BASE/data/profiles"
  install -m 600 "$envfile" "$BASE/data/profiles/$pname.env"
  if [ "$modelfile" != - ]; then install -m 644 "$modelfile" "$BASE/data/profiles/$pname.models.json"; else rm -f "$BASE/data/profiles/$pname.models.json"; fi
  chown -R "$SVC:" "$BASE/data/profiles" 2>/dev/null || true
  # реестр — без секретов: имя, описание, модель по умолчанию и модели (из файла моделей); флаги записи (tasks, delegate,
  # nativeAgents, ultracode, outputTokens, compactWindow — правились из окна, cmd:profile.update) при повторном add сохраняются
  "$(any_node || true)" - "$BASE/data/profiles.json" "$pname" "$desc" "$BASE/data/profiles/$pname.models.json" <<'NODE' || fail "не получилось записать реестр профилей"
const [,, file, name, desc, modelsFile] = process.argv;
const fs = require('fs');
let reg = { profiles: [] };
try { reg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* реестра ещё нет */ }
if (!reg || !Array.isArray(reg.profiles)) reg = { profiles: [] };
const prev = reg.profiles.find((p) => p && p.name === name) || {};
const entry = { ...prev, name, ...(desc ? { displayName: desc.slice(0, 60), description: desc.slice(0, 200) } : {}), models: [] };
delete entry.model; delete entry.modelsAt; delete entry.modelsFrom;
if (fs.existsSync(modelsFile)) {
  const m = JSON.parse(fs.readFileSync(modelsFile, 'utf8'));
  if (Array.isArray(m.models)) {
    const seen = new Set();
    entry.models = m.models.filter((x) => x && typeof x.id === 'string' && !seen.has(x.id) && seen.add(x.id)).map((x) => ({ id: x.id, ...(typeof x.label === 'string' ? { label: x.label } : {}), ...(typeof x.description === 'string' ? { description: String(x.description).slice(0, 200) } : {}) }));
  }
  if (typeof m.default === 'string') entry.model = m.default;
}
reg.profiles = [...reg.profiles.filter((p) => p && p.name !== name), entry];
fs.writeFileSync(file + '.new', JSON.stringify(reg, null, 2) + '\n', { mode: 0o644 });
fs.renameSync(file + '.new', file);
NODE
  # реестр читает хаб под пользователем службы: 0644 и его владелец — каким бы ни был umask вызвавшего (ssh с umask 077 давал 0600)
  chmod 644 "$BASE/data/profiles.json" 2>/dev/null || true
  chown "$SVC:" "$BASE/data/profiles.json" 2>/dev/null || true
  # юниты — с переменными профилей: их пишет установщик текущей версии (после update юниты могли остаться от прежней)
  domain=$(domain_current); domain=${domain:--}
  write_units "$ver" "$domain" -
  account_restart
  log "готово: профиль «$pname» на сервере — сессии с ним заведутся"
}

account_remove() {
  pname=${1:-}
  setup "${2:-}"
  [ -n "$pname" ] || fail "account remove <имя профиля>"
  account_busy_guard
  lock
  rm -f "$BASE/data/profiles/$pname.env" "$BASE/data/profiles/$pname.models.json"
  if [ -f "$BASE/data/profiles.json" ]; then
    "$(any_node || true)" - "$BASE/data/profiles.json" "$pname" <<'NODE' || fail "не получилось поправить реестр профилей"
const [,, file, name] = process.argv;
const fs = require('fs');
const reg = JSON.parse(fs.readFileSync(file, 'utf8'));
reg.profiles = (Array.isArray(reg.profiles) ? reg.profiles : []).filter((p) => p && p.name !== name);
fs.writeFileSync(file + '.new', JSON.stringify(reg, null, 2) + '\n', { mode: 0o644 });
fs.renameSync(file + '.new', file);
NODE
    chmod 644 "$BASE/data/profiles.json" 2>/dev/null || true
    chown "$SVC:" "$BASE/data/profiles.json" 2>/dev/null || true
  fi
  domain=$(domain_current); domain=${domain:--}
  write_units "$(readlink "$BASE/current" 2>/dev/null | sed 's|^app/||')" "$domain" -
  account_restart
  log "готово: профиль «$pname» убран с сервера (сессии с ним больше не заводятся)"
}

account_list() {
  setup "${1:-}"
  if [ -f "$BASE/data/account.env" ]; then log "default=аккаунт по умолчанию"; else log "default=нет"; fi
  if [ -f "$BASE/data/profiles.json" ]; then
    "$(any_node || true)" - "$BASE/data/profiles.json" <<'NODE'
const reg = JSON.parse(require('fs').readFileSync(process.argv[2], 'utf8'));
for (const p of reg.profiles ?? []) console.log(`profile=${p.name}\tdescription=${p.displayName ?? ''}\tmodel=${p.model ?? ''}\tmodels=${Array.isArray(p.models) ? p.models.length : 0}`);
NODE
  fi
  return 0
}

# аккаунт по умолчанию (без профиля): data/account.env (0600, пользователь службы) + drop-in юнита хоста; «-» — убрать.
# Второй аргумент — файл моделей ({ default?, models: [{id, …}] }) → data/models.json (хаб отдаёт список в рукопожатии;
# «-» — убрать). Перезапускает host и хаб — при идущих ходах отказывает.
account_default() {
  envfile=${1:--}
  modelfile=${2:--}
  setup "${3:-}"
  ver=$(readlink "$BASE/current" 2>/dev/null || true); ver=${ver#app/}
  [ -n "$ver" ] || fail "Perimeter v2 здесь не установлен — сначала install"
  if [ "$envfile" != - ] && [ ! -f "$envfile" ]; then fail "файла окружения аккаунта нет: $envfile"; fi
  if [ "$modelfile" != - ] && [ ! -f "$modelfile" ]; then fail "файла моделей нет: $modelfile"; fi
  if [ "$modelfile" != - ]; then json_ok "$modelfile" || fail "файл моделей — не JSON: $modelfile"; fi
  account_busy_guard
  lock
  if [ "$envfile" = - ]; then
    rm -f "$BASE/data/account.env" "$UNIT_DIR/$U_HOST.service.d/90-account.conf"
    rmdir "$UNIT_DIR/$U_HOST.service.d" 2>/dev/null || true
    log "аккаунт убран: $BASE/data/account.env удалён (новые сессии не заведутся, пока не передать аккаунт)"
  else
    log "файл окружения аккаунта: $(grep -c '=' "$envfile" || true) строк(и) — значения не печатаю"
  fi
  if [ "$modelfile" = - ]; then
    rm -f "$BASE/data/models.json"
  else
    install -m 644 "$modelfile" "$BASE/data/models.json"
    log "модели аккаунта: $BASE/data/models.json"
  fi
  domain=$(domain_current); domain=${domain:--}
  write_units "$ver" "$domain" "$envfile"
  account_restart
  if [ -f "$BASE/data/account.env" ]; then log "готово: аккаунт на сервере — сессии заведутся"; else log "готово: аккаунта на сервере нет"; fi
}

cmd_uninstall_plan() {
  setup "${1:-}"
  log "base=$BASE"
  if [ -d "$BASE" ]; then
    log "size=$(du -sh "$BASE" 2>/dev/null | cut -f1 || echo '?')"
    log "sessions=$([ -f "$BASE/data/sessions.json" ] && printf 1 || printf 0)"
    log "feeds=$([ -d "$BASE/data/feeds" ] && ls "$BASE/data/feeds" 2>/dev/null | wc -l || printf 0)"
    log "devices=$([ -f "$BASE/data/devices.json" ] && printf 1 || printf 0)"
    log "account=$([ -f "$BASE/data/account.env" ] && printf 1 || printf 0)"
    log "profiles=$([ -f "$BASE/data/profiles.json" ] && printf 1 || printf 0)"
  fi
  for u in $U_HOST $U_HUB $U_PROXY; do log "unit_$u=$([ -f "$UNIT_DIR/$u.service" ] && echo yes || echo no)"; done
  out=$(hello "$(any_node || true)" "$HUB_PORT" || true)
  log "busy=$(printf '%s\n' "$out" | sed -n 2p)"
  log "always=службы perimeter-v2-host, perimeter-v2-hub, perimeter-v2-proxy и их юниты; каталог $BASE/app, runtime, caddy; пароль канала; реестр устройств"
  log "optional=данные (реестр сессий, журналы лент, окружение аккаунта account.env) — флажком"
}

cmd_uninstall() {
  keep_data=$1; dry=$2
  setup "${3:-}"
  busy=$(hello "$(any_node || true)" "$HUB_PORT" | sed -n 2p || true)
  if [ "${busy:-0}" != 0 ]; then fail "в сессиях идут ходы ($busy) — дождитесь конца или остановите их"; fi
  if [ "$dry" = 1 ]; then
    log "сухой прогон: остановлю и уберу службы perimeter-v2-host, perimeter-v2-hub, perimeter-v2-proxy, юниты $UNIT_DIR/perimeter-v2-*.service и каталоги $BASE/app, $BASE/runtime, $BASE/caddy, $BASE/bin, файлы Caddyfile и proxy.env"
    [ "$keep_data" = 1 ] && log "данные останутся: $BASE/data и proxy.extra.env" || log "данные удалятся: $BASE/data (реестр сессий, журналы лент, реестр устройств, пароль канала) и proxy.extra.env"
    return 0
  fi
  for u in $U_PROXY $U_HUB $U_HOST; do sysd disable "$u" >/dev/null 2>&1 || true; sysd stop "$u" >/dev/null 2>&1 || true; done
  rm -f "$UNIT_DIR"/perimeter-v2-*.service "$UNIT_DIR"/perimeter-v2-*.timer
  rm -rf "$UNIT_DIR/perimeter-v2-host.service.d"
  sysd daemon-reload
  if [ "$MODE" = user ] && [ -z "$NO_SYSTEMD" ]; then sysd reset-failed >/dev/null 2>&1 || true; fi
  rm -rf "$BASE/app" "$BASE/runtime" "$BASE/caddy" "$BASE/bin" "$BASE/.update" "$BASE/.stage"
  rm -f "$BASE/Caddyfile" "$BASE/proxy.env" "$BASE/current" "$BASE/previous"
  if [ "$keep_data" = 1 ]; then log "данные оставлены: $BASE/data"; else rm -rf "$BASE/data" "$BASE/proxy.extra.env"; fi
  rmdir "$BASE" 2>/dev/null || true
  log "Perimeter v2 убран с сервера."
  if [ "$MODE" = system ] && getent passwd "$SVC" >/dev/null 2>&1; then log "пользователь службы $SVC оставлен ($SVC_HOME) — если больше не нужен: userdel -r $SVC"; fi
}

cmd_name=${1:-}
case ${1:-} in
  status) shift; cmd_status "$@" ;;
  prepare) shift; cmd_prepare "$@" ;;
  install) shift; cmd_install "$@" ;;
  update) shift; cmd_update "$@" ;;
  rollback) shift; cmd_rollback "$@" ;;
  account) shift; cmd_account "$@" ;;
  uninstall-plan) shift; cmd_uninstall_plan "$@" ;;
  uninstall) shift; [ $# -ge 2 ] || fail "uninstall <данные 0|1> <сухой 0|1>"; cmd_uninstall "$@" ;;
  autoupdate) shift; cmd_autoupdate "$@" ;;
  *) sed -n '2,22p' "$0"; exit 2 ;;
esac
