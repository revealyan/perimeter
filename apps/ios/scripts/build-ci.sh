#!/bin/bash
# Сборка оболочки iPhone на GitHub-раннере macOS (Xcode там есть) без подписи: компилируем SwiftPM-пакет под iOS,
# собираем .app с Info.plist и зипуем в .ipa (Payload/…). Такой .ipa ставит на телефон xtool (подпишет личной
# командой Apple ID и поставит по USB — без Mac и без платного аккаунта разработчика) или Sideloadly.
set -euo pipefail
cd "$(dirname "$0")/../PerimeterShell"
xcodebuild -version
swift --version 2>&1 | head -2
rm -rf build
set +e
xcodebuild -scheme PerimeterShell -destination 'generic/platform=iOS' -configuration Release -derivedDataPath build CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO build > build.log 2>&1
rc=$?
set -e
grep -E "error:|warning: .*PerimeterApp" build.log | sort -u | head -40 || true
tail -3 build.log
[ "$rc" = 0 ] || { echo "ОШИБКА: xcodebuild завершился с кодом $rc"; exit 1; }
BIN=$(find build/Build/Products -type f -name PerimeterShell | head -1)
[ -n "$BIN" ] && [ -x "$BIN" ] || { echo "ОШИБКА: бинарника нет"; find build -name PerimeterShell | head; exit 1; }
echo "бинарник: $BIN ($(stat -f%z "$BIN") байт), $(file "$BIN" | cut -c1-160)"
APP=build/PerimeterShell.app
mkdir -p "$APP"
cp "$BIN" "$APP/PerimeterShell"
cp Resources/Info.plist "$APP/Info.plist"
mkdir -p build/Payload
mv "$APP" build/Payload/
(cd build && zip -qr PerimeterShell-unsigned.ipa Payload)
ls -la build/PerimeterShell-unsigned.ipa
echo "готово: build/PerimeterShell-unsigned.ipa"
