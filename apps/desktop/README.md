# Приложение (Electron)

`main/index.mjs` — оболочка: окно (`preload.mjs` — мост `window.perimeterIPC`), подключения VPS со встроенными ssh-туннелями
(`connections.mjs`, `tunnel.mjs`), установщики сервера (`server-install*.mjs`), автообновление (`updater.mjs`). Логика
интерфейса — в `renderer/` (React). `npm run dev` — vite + electron из репозитория; `npm run dist` / `dist:mac` — сборка
(`prepare-pack` кладёт в `resources/` серверные бандлы, в том числе `v2/` — хост и хаб для своего компьютера).

## Локальная среда «Этот компьютер» — в main-процессе

Два поколения живут рядом, каждое — дочерние процессы main (`process.execPath` + `ELECTRON_RUN_AS_NODE=1`), статус строкой
в окно по IPC, один запуск за раз, «стоп» во время подготовки отменяет запуск, события чужого процесса не трогают текущий
(история про моргающий статус — в заголовке `main/local-sup.mjs`):

- **бета** — `main/local-sup.mjs` (`LocalSupervisor`): один процесс supervisor, транспорт stdio (кадры по stdin/stdout) или
  websocket на :8791; в packaged движок докачивается в профиль (`local-server.mjs`). IPC: `localSupervisor`,
  `startLocalSupervisor`, `stopLocalSupervisor`, `onLocalSupervisorStatus`.
- **v2** — `main/v2-local.mjs` (`V2Local`): хост движков и хаб как два процесса; порядок хост → файл пароля канала → хаб;
  готовность — хаб слушает порт; упал — перезапуск с паузей 1 с → 30 с, пока не остановили (хост и хаб по отдельности: хаб
  сам переподключается к хосту). Данные `<userData>/perimeter-v2`, порты 8791/8792 (заняты — свободные рядом), окружение —
  `v2Env` (переменные из заголовков `packages/engine-host/scripts/host-main.ts` и `packages/hub/scripts/hub-main.ts`;
  PATH детей дополнен Homebrew и `~/.local/bin` — окно macOS их не получает; `PERIMETER_DEV_ORIGINS=1` только в dev).
  Профили этого компьютера (`~/.perimeter/profiles.json`) при каждом старте синхронизируются в данные v2
  (`syncV2Account`: `profiles/<имя>.env` 0600, реестр без секретов — формат установщика `perimeter-v2 account add`); аккаунт
  по умолчанию — вход `claude` пользователя. CLI — докачанная бета (`PERIMETER_CLI_PATH`), иначе движок ищет сам.
  IPC: `v2LocalStatus`, `startV2Local`, `stopV2Local`, `onV2LocalStatus` — вид
  `{ status, wsUrl: 'ws://127.0.0.1:<хаб>' | null, hostPort, hubPort, version }`; статус: «не запущен», «запускается…»,
  «запущен · ws://…», «остановлен», «упал (код N): <последняя строка stderr>», «не запущен: …».

## Локальная среда v2 в окне («Этот компьютер · v2», Э2-3)

В окне «Этот компьютер» — двух поколений, в списке подключений одна запись: бета (`local`, supervisor) или v2
(`local-v2`, `renderer/src/connections.ts`: `LOCAL_V2`, `localProduct()`, `setLocalProduct()`). Продукт — localStorage
`perimeter:local-product` (`beta` | `v2`, по умолчанию бета: в пульте v2 инструментов беты пока нет); без моста к v2
(стенд без Electron, старое приложение) сохранённое «v2» не действует. Выбор — «Настройки → Серверы → Этот компьютер»
(`LocalProductPicker` в `settings/ConnForm.tsx`): при «v2» supervisor беты останавливается и запускаются хост и хаб
(`stopLocalSupervisor` → `startV2Local`), при «бете» — наоборот; выключение локальной среды (`setLocalEnabled(false)`)
останавливает и v2. Main при старте ничего не запускает — окно само зовёт `startV2Local()` при включённой среде
(`App.tsx`, эффект на `local-v2`; повторный вызов безопасен) и слушает `onV2LocalStatus`: статус и адрес хаба идут в
запись `local-v2` (`wsUrl` null, пока хаб не запущен). Клиент беты к `local-v2` не подключается — рабочая область
показывает пульт v2 (`V2Console.tsx`): `?live=ws://127.0.0.1:<хаб>` (Origin `app://perimeter` — локальное
соединение, хаб пускает без ключа), `server` — имя записи, раздел хранения `persist:v2-local-v2`; в шапке — статус
V2Local вместо «ssh ✓». Webview открывается **только при «запущен»**: пульт (`apps/web`) запрашивает список сессий
один раз при первой попытке соединения, и открывайся он раньше («запускается…», адрес уже есть) — оставался бы на
подставной сессии из мока; до того — статус, адрес и «Запустить» («не запущен» / «остановлен» / «упал» — перезапуск
не дожидаясь паузы). «Сервер» для локальной записи открывает настройки этого компьютера (не страницу VPS). В сайдбаре
беты — «Этот компьютер: Perimeter v2 · открыть пульт →»; в строке статуса «на связи» = хост и хаб запущены.

## Как проверить локальную v2 живьём (без Electron)

`npx tsx apps/desktop/scripts/v2-local-check.mts` (из корня репозитория, ~30–60 с; порты 18895/18896, можно задать
аргументами; `--keep` — оставить папку данных). Настоящий `V2Local` с настоящим prepare (dev-команды `node --import tsx
…host-main.ts` / `…hub-main.ts`), настоящий spawn, данные во временной папке, профили синтетические. Проверяет: порядок
хост → пароль → хаб и статус «запущен» с адресом; что на портах слушают наши процессы (`ss`); пароль и файл профиля 0600,
в реестре нет значения; клиент ws: hello уровня 2 → ack `proto: 2` с профилем, `cmd:session.list` → ок; `kill -9` хоста →
«упал (сигнал SIGKILL)» → перезапущен с новым PID, хаб тот же; `kill -9` хаба → перезапущен, hello снова проходит;
`stop()` → оба порта свободны. Код выхода 0 — всё сошлось. Юнит-тесты без процессов — `main/v2-local.spec.mjs`.

Скрипты снимков окна: `scripts/v2-shot.mts` (пульт v2 через CDP), стенд — см. CLAUDE.md в корне.

## Снимки окна с «этим компьютером» на v2 (`scripts/local-v2-shot.mts`)

Настоящий Electron под Xvfb (изолированный HOME — без подключений и профилей владельца; `--no-sandbox` не нужен):

```
cd apps/web && npx vite build && cd ../..          # пульт: dev-окно отдаёт apps/web/dist схемой app://perimeter
cd apps/desktop && npx vite dev --config renderer/vite.config.ts &      # :5173 — именно из apps/desktop (там свой vite 8)
Xvfb :77 -screen 0 1600x1000x24 -nolisten tcp &                           # PID запомнить (cd X && cmd & даёт PID подоболочки)
HOME=/tmp/wt-<id>/home DISPLAY=:77 node_modules/electron/dist/electron apps/desktop --remote-debugging-port=9333 &
npx tsx apps/desktop/scripts/local-v2-shot.mts 9333 <папка снимков>     # ~3 мин; код выхода 1 — что-то не сошлось
```

Сценарий через CDP: холодный старт окна с продуктом «v2» (в main ничего не запущено — окно само запускает хост и хаб,
кадр «запускается…» → «запущен» → пульт открылся на локальном хабе, порты слушают, hello → ack); стендовый VPS
(127.0.0.1:1, бета) — сайдбар со строкой «Этот компьютер: Perimeter v2 · открыть пульт →»; «открыть пульт →» → пульт
(«Сессий пока нет», композер); «Сервер» → настройки локальной среды; переключение на «бету» → v2 «остановлен», порты
8791/8792 свободны, supervisor беты «запущен»; обратно на «v2» → `stopV2Local` → «остановлен» + «Запустить» → снова
«запущен». Снимки: `local-v2-starting/-console/-sidebar/-settings/-stopped/-restarted.png`, `local-beta-settings.png`,
`local-beta-sidebar.png` (скриншот страницы включает `<webview>`). Сессий не заводит. После — остановить всё по PID,
проверить `ss -ltnp | grep -E ":(5173|8791|8792|9333) "` и `pgrep -f "[X]vfb"`.
