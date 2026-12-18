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

## Как проверить локальную v2 живьём (без Electron)

`npx tsx apps/desktop/scripts/v2-local-check.mts` (из корня репозитория, ~30–60 с; порты 18895/18896, можно задать
аргументами; `--keep` — оставить папку данных). Настоящий `V2Local` с настоящим prepare (dev-команды `node --import tsx
…host-main.ts` / `…hub-main.ts`), настоящий spawn, данные во временной папке, профили синтетические. Проверяет: порядок
хост → пароль → хаб и статус «запущен» с адресом; что на портах слушают наши процессы (`ss`); пароль и файл профиля 0600,
в реестре нет значения; клиент ws: hello уровня 2 → ack `proto: 2` с профилем, `cmd:session.list` → ок; `kill -9` хоста →
«упал (сигнал SIGKILL)» → перезапущен с новым PID, хаб тот же; `kill -9` хаба → перезапущен, hello снова проходит;
`stop()` → оба порта свободны. Код выхода 0 — всё сошлось. Юнит-тесты без процессов — `main/v2-local.spec.mjs`.

Скрипты снимков окна: `scripts/v2-shot.mts` (пульт v2 через CDP), стенд — см. CLAUDE.md в корне.
