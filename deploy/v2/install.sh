#!/bin/sh
# Perimeter v2 — установка одной командой с сервера (канал v2.0.0-pre…, GitHub Releases). Скачивает новейший релиз
# канала и его SHA256SUMS, сверяет архив, запускает установщик из релиза (perimeter-v2-server.sh install).
#   curl -fsSL https://raw.githubusercontent.com/revealyan/perimeter/main/deploy/v2/install.sh | sh -s -- --domain perimeter.example
#   --domain <имя>    публичный адрес пульта: HTTPS перед хабом, вход по ключу устройства (спаривание — по QR)
#   --user <имя>      пользователь службы (под root; по умолчанию perimeter); не под root — сам ssh-пользователь
#   --env-file <файл> окружение аккаунта Claude (ANTHROPIC_BASE_URL, ANTHROPIC_AUTH_TOKEN, …) — уйдёт в данные (0600)
#   --auto-update     таймер: раз в час проверять релизы канала и ставить, когда в сессиях не идут ходы
#   --tag <тег>       конкретный релиз (по умолчанию новейший v2.*); --help
# Нужно: systemd, curl или wget, tar, sha256sum; сервер качает Node с nodejs.org, Claude Code с npm, прокси с github.com.
set -eu

log() { printf '%s\n' "$*"; }
fail() { printf 'ОШИБКА: %s\n' "$*"; exit 1; }

REPO=revealyan/perimeter
domain=-; user=-; envfile=-; tag=; auto=0
while [ $# -gt 0 ]; do
  case $1 in
    --domain | --user | --env-file | --tag)
      key=${1#--}
      [ $# -ge 2 ] || fail "--$key: нужно значение"
      shift
      val=$1
      case $key in
        domain) domain=$val ;; user) user=$val ;; env-file) envfile=$val ;; tag) tag=$val ;;
      esac
      ;;
    --auto-update) auto=1 ;;
    --help | -h) sed -n '2,9p' "$0"; exit 0 ;;
    *) echo "не понимаю аргумент «$1» (--help)"; exit 2 ;;
  esac
  shift
done
# под root служба работает под своим пользователем (как у беты): по умолчанию perimeter; не под root — сам ssh-пользователь
if [ "$user" = - ] && [ "$(id -u)" = 0 ]; then user=perimeter; fi


fetch() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then wget -q -O "$2" "$1"
  else fail "нет ни curl, ни wget — поставьте один из них"
  fi
}
command -v tar >/dev/null 2>&1 || fail "нет tar"
command -v sha256sum >/dev/null 2>&1 || fail "нет sha256sum (coreutils)"

case $(uname -m) in
  x86_64 | amd64) arch=x64 ;;
  aarch64 | arm64) arch=arm64 ;;
  *) fail "архитектура $(uname -m) не поддерживается" ;;
esac
if [ "$arch" != x64 ]; then log "ВНИМАНИЕ: для arm64 в релизе не закреплён обратный прокси — вход снаружи (домен) будет недоступен, только ssh"; fi

stage=$(mktemp -d "${TMPDIR:-/tmp}/perimeter-v2-install.XXXXXX")
trap 'rm -rf "$stage"' EXIT

if [ -z "$tag" ]; then
  log "ищу новейший релиз v2…"
  fetch "https://api.github.com/repos/$REPO/releases?per_page=30" "$stage/releases.json"
  tag=$(grep -o '"tag_name": *"v2\.[0-9][^"]*"' "$stage/releases.json" | head -n 1 | cut -d'"' -f4 || true)
  [ -n "$tag" ] || fail "в github.com/$REPO нет ни одного релиза v2 (теги v2.*)"
fi
ver=${tag#v}
asset="perimeter-v2-$ver-linux-$arch.tar.gz"
base="https://github.com/$REPO/releases/download/$tag"
log "релиз $tag: качаю $asset…"
fetch "$base/$asset" "$stage/$asset" || fail "не скачался $base/$asset"
fetch "$base/SHA256SUMS" "$stage/SHA256SUMS" || fail "не скачался $base/SHA256SUMS"
want=$(grep " $asset\$" "$stage/SHA256SUMS" | cut -d' ' -f1 | head -n 1)
got=$(sha256sum "$stage/$asset" | cut -d' ' -f1)
[ -n "$want" ] || fail "в SHA256SUMS нет строки для $asset"
[ "$got" = "$want" ] || fail "контрольная сумма архива не сошлась (ждали $want, пришло $got)"
log "сумма сошлась: $got"
# архив — данные: распаковка системным tar в новую пустую папку
mkdir -p "$stage/rel"
tar -xzf "$stage/$asset" -C "$stage/rel"
[ -f "$stage/rel/perimeter-v2-server.sh" ] || fail "в архиве нет установщика perimeter-v2-server.sh"
if [ "$envfile" != - ] && [ ! -f "$envfile" ]; then fail "файла окружения аккаунта нет: $envfile"; fi

log ""
log "Ставлю Perimeter v2 $ver"
sh "$stage/rel/perimeter-v2-server.sh" install "$stage/rel" "$user" "$domain" "$envfile"
code=$?
if [ "$code" = 0 ] && [ "$auto" = 1 ]; then sh "$stage/rel/perimeter-v2-server.sh" autoupdate on; fi
log ""
if [ "$domain" != - ]; then
  log "Пульт: https://$domain — первое устройство спарьте командой pair (QR и код в терминале)."
else
  log "Домен не задан: вход только по ssh-туннелю. Чтобы открыть снаружи — установите ещё раз с --domain (данные останутся)."
fi
log "Обновление: perimeter-v2 update · статус: perimeter-v2 status"
exit $code
