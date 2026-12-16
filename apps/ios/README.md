# Perimeter для iPhone — без Mac и Xcode

Пульт v2 (`apps/web`) — уже приложение: на iPhone «Поделиться → На экран „Домой“» даёт иконку, автономный вид и
свой ключ устройства (манифест, иконки и `apple-touch-icon` — в `apps/web/public`, иконки рисует
`apps/web/scripts/icons.mts`). Для того, чего PWA не умеет (push без Safari, свой экран входа, App Store), —
нативная оболочка `PerimeterShell/`: WKWebView вокруг пульта, адрес вводится один раз, ключ устройства живёт в
хранилище WebView.

## Как собирается без своего Mac

- **CI (этот репозиторий, публичный → GitHub-раннеры macOS бесплатны, Xcode на раннере есть):**
  `scripts/build-ci.sh` компилирует SwiftPM-пакет под iOS без подписи и зипует `PerimeterShell-unsigned.ipa`.
  Запускает workflow на ветке `probe/ios-*` (шаблон — в журнале решений 16.12); артефакт — `.ipa`.
- **xtool на своём компьютере (Linux или Windows через WSL, без Mac):** `xtool new` создаёт такой же SwiftPM-проект,
  `xtool auth` — вход Apple ID, `xtool setup` — SDK из Xcode.xip, `xtool dev` — сборка, подпись личной командой и
  установка на iPhone по USB; `xtool install <ipa>` ставит готовый `.ipa`. Платный аккаунт разработчика не нужен:
  бесплатная «личная команда» подписывает на 7 дней (потом — повторный `xtool dev`/`install`), не более 3 приложений.
- **Облачные сборки** (Expo EAS, Codemagic) и **Capacitor** — тоже без Mac, но для установки на телефон всё равно
  нужен аккаунт разработчика (TestFlight) или sideload (Sideloadly/AltStore, те же 7 дней).

## Что нужно от владельца, чтобы поставить на телефон сегодня

1. На компьютере с Windows — WSL (Ubuntu), в нём: `curl -fsSL https://xtool.sh/install | bash` (инструкция xtool),
   затем `xtool setup` (скачать Xcode.xip по ссылке из xtool — нужен только вход Apple ID) и `xtool auth`.
2. Подключить iPhone кабелем, доверять компьютеру; в `Настройки → Конфиденциальность и безопасность → Режим
   разработчика` включить режим разработчика (iOS 16+).
3. В папке `apps/ios/PerimeterShell`: `xtool dev` — соберёт, подпишет и поставит; или скачать `.ipa` из артефакта
   CI и `xtool install PerimeterShell-unsigned.ipa`.
4. Первый запуск: ввести адрес пульта (`https://…`), далее — спаривание по QR из приложения на компьютере.

App Store/TestFlight — только с платным аккаунтом разработчика (99 $/год); для себя достаточно шагов выше.
