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

## Перенос сессий из пульта v2 (Э2-7): цели в адресе страницы

Пульт v2 подключён к одному хабу; чтобы перенести сессию на другой сервер, ему нужны адреса остальных сред v2 — окно
передаёт их той же странице (`V2Console.tsx · v2ConsoleUrl(conn, envs)`): `&env=<имя записи>` (метка этой среды — подпись
«переехала из …» на цели) и `&targets=<urlencoded json [{id, name, wsUrl}]>` — все остальные включённые среды v2 с адресом
(`v2TransferTargets`): серверы v2 — туннель `ws://127.0.0.1:<localPort>`, «Этот компьютер» на v2 — `wsUrl` из вида V2Local,
только когда запущен; бета, выключенные и без адреса не едут. Пульт (`apps/web`, раздел «Перенос сессий») соединяется с целью
из того же webview — Origin `app://perimeter` для любого хаба локальное соединение со всеми правами, ключа не нужно. Без
`envs` (стенд, старый вызов) адрес как раньше. Адрес страницы меняется только когда меняется список целей (среда
добавилась/выключилась, локальная v2 запустилась/остановилась) — тогда webview перезагрузится; статус туннеля адрес не меняет
(порт подключения постоянен). Юнит-тесты — `renderer/src/connections.spec.ts` («адрес пульта с целями переноса»).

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
проверить `ss -ltnp | grep -E ":(5173|8791|8792|9333) "` и `pgrep -f "[X]vfb"`。

## Настройка «сколько живут сессии» (22.12): карточка «Сессии» и стенд `scripts/sessions-shot.mts`

Владелец: «на v1 нет всё ещё настройки сколько живут сессии, а очень бы хотелось» (исключение из «только фиксы»). Карточка
«Сессии» (`settings/SessionsSettings.tsx`) — на странице сервера беты и на странице «этого компьютера» (та же команда через
соединение среды): «Останавливать процесс после простоя» — 5 мин / 15 мин / 30 мин / 1 ч / 2 ч / 4 ч / никогда (0; значение
вне списка — «20 мин (своя)»), подсказка «Сессия и история остаются — сообщение разбудит». Протокол: `cmd:server.settings` →
`{ settings: { idleTimeoutMs } }`, `cmd:server.settings.set { idleTimeoutMs }` (0…24 ч, шаг — любая мс), `event:hello.settings`,
возможность `server.settings` в ack hello — команду шлём только объявившему (§2.3 п.3: старый supervisor выбрасывает
незнакомое молча); старый сервер на связи — «На сервере нет настройки — обновите supervisor», без связи — «Нет связи с
сервером». Supervisor: `~/.perimeter/server-settings.json` (0600, атомарно; `PERIMETER_SERVER_SETTINGS_FILE`), умолчание —
`PERIMETER_IDLE_TIMEOUT_MS`, файл важнее; правка — сразу: `SessionManager.setIdleTimeout` пересчитывает таймеры спокойных
сессий от момента простоя (перестоявшая гасится сразу). Клиент: `serverSettings()` / `setServerSettings()` (пустой ack →
`UNSUPPORTED`). Мост/IPC не нужен — рендерер ходит в supervisor сам.

Тесты: `settings/sessionsSettings.spec.tsx` (рендер в строку: варианты, значения, «никогда», старый сервер, без связи,
карточка на странице VPS и local), supervisor — `serverSettings.spec.ts` (хранилище, `setIdleTimeout` на таймерах),
`wss-server-settings.spec.ts` (сокеты: get/set/применение/переживание рестарта/диапазон).

Стенд — всё в одной команде (`npx tsx apps/desktop/scripts/sessions-shot.mts [порт cdp=9335] [папка] [--keep]`, ~2 мин):
часть А — Chromium без окна на vite окна (`:5173`, из `apps/desktop`) с демо-сервером стенда и заглушкой «старого supervisor'а»
(hello с `features` без `server.settings`, незнакомое — молча): «Полигон (демо)» — «15 мин» (умолчание стенда) → «1 ч» →
`cmd:server.settings` вторым сокетом отвечает 1 ч; «Старый сервер» — «На сервере нет настройки»; «Этот компьютер» — подсказка
«на этом компьютере»; часть Б — настоящий Electron под Xvfb (изолированный HOME, окно само запускает локальный supervisor
беты из исходников): «Этот компьютер» — 15 мин (env службы) → «30 мин» → `<HOME>/.perimeter/server-settings.json` (0600)
= 1800000 → перезагрузка окна — карточка помнит «30 мин» (файл важнее env) → «никогда» → файл 0. Снимки
`~/.cache/tmp/perimeter-stand/sessions/sessions-*.png` (со своей папкой — в `<папка>/shots`), смотреть глазами. Останавливает
всё по PID/группе (включая локальный supervisor окна), прод 8790 заблокирован сидами. В dev окно пишет реестр локальной
среды в `<репозиторий>/.local-state.json` — скрипт убирает.

## Сторож релизов (23.12): supervisor следит за тегом, итог — записью в ленте

Владелец: «всё делаем в v1»; слежка за релизом жила в сессии агента (`relwatch.py`) и дважды за сутки умирала вместе с её
процессом. Теперь следит **supervisor**: `packages/supervisor/src/watchers.ts` (`ReleaseWatchers`) опрашивает публичный API
GitHub (`actions/workflows/release.yml/runs?branch=<tag>` → пока `status != completed`; по завершении — `runs/<id>/jobs`,
для упавших — `check-runs/<job_id>/annotations` (до 10, с диффами Expected/Received), `releases/tags/<tag>` — ассеты с
размерами) и вписывает итог в сессию internal-репликой (`manager.send …, { internal: true, release }` — как итог воркера
делегирования): «собран: windows ✓ mac ✓, ассеты…» / «провал: джобы, шаги, аннотации» / «mac: раннер не выдан» словами.
Вебхуков нет — supervisor слушает только 127.0.0.1 за ssh-туннелем (инвариант 6). Лимит без токена 60 запросов/час:
опрос раз в 60 с (несколько сторожей — 90 с), 403/429 — отступ до `x-ratelimit-reset`; `GITHUB_TOKEN` окружения
supervisor'а — только лимиты, в лог не пишется. Сторожа переживают рестарт (`~/.perimeter/watchers.json`, 0600: тег,
сессия, runId), сессия удалена — заканчивает молча, итог — в журнал сервера.

Протокол (`packages/protocol/src/frames.ts`): `cmd:watch.release { sessionId, tag, sha? }` → ack `{ watch, existing }`
(err `SESSION_NOT_FOUND` / `WATCH_EXISTS` / `WATCH_LIMIT`), `cmd:watch.release.stop { tag }` (`WATCH_NOT_FOUND`),
`cmd:watch.list` → `{ watches }`, событие `event:watch { watch: { id, tag, sessionId, state, runId?, detail?, … } }` всем
прошедшим hello (seq 0); возможность `watch.release` в ack на hello — объявляет только supervisor беты. Internal-реплика
живым клиентам — кадром `event:message.user { text, internal: true, release?: { tag, url, ok } }` (без `toolUseId`) с seq
сессии; в журнале ленты — запись `u` с `internal`/`release` (кадр в журнал не идёт — без дубля).

Агенту — инструмент `mcp__perimeter__watch_release { tag }` (второй инструмент сервера `perimeter`, `delegate.ts`):
возвращает сразу («следит»), итог придёт в сессию отдельным сообщением и разбудит её. Без вопроса — имя в `allowedTools`
фабрики (`WATCH_TOOL_NAME`); `delegate_to_agent` остался `always_ask`. `CLAUDE.md` «Слежение» велит не запускать
`relwatch.py` и не опрашивать API руками. Репозиторий — `PERIMETER_RELEASE_REPO` → `repository.url` `apps/desktop/package.json`
(из исходников) → `revealyan/perimeter` (сборка сервера — один файл, package.json при ней нет).

Окно беты: internal-запись (`Feed.tsx · InternalBlock`) — не «ты»: пунктирная карточка, подпись «сторож · релиз v0.3.37»
(или «воркер «…»» для итога делегирования — теперь он тоже записью, не репликой человека), шапка `[сторож · релиз …]` не
повторяется, кнопка **«Открыть релиз»** (`openExternal`) и черта по исходу (зелёная/красная, `data-release`). Флаг
приходит кадром и журналом; по ресинку из транскрипта Claude его нет — `lib/feedModel.ts · releaseNoteOf` узнаёт по шапке
текста. `retryPrompt` internal-запись как реплику человека не повторяет. Строка «следит: …» на странице «Серверы» не делалась
(минимум по заданию — запись в ленте).

Тесты: supervisor — `watchers.spec.ts` (поддельный API — локальный http-сервер, настоящий `fetch`; идёт → успех с ассетами,
провал с аннотациями, mac не выдан, час не дождался, idempotent, stop, удалённая сессия, рестарт по файлу, 403/429/5xx,
аннотации 403 и токен, утилиты; в наборе тестов настоящий API не опрашивается — `baseUrl` обязателен, живой прогон —
`PERIMETER_WATCH_LIVE=1`), `wss-watch.spec.ts` (сокеты: ack, `event:watch`, internal-кадр в потоке сессии, ошибки),
`delegate.spec.ts` (обработчик инструмента напрямую, схема аргументов, конфиг сервера), `feed/journal.spec.ts` +
`feed/items.spec.ts` (запись с `release`, кадр — мимо журнала); protocol — `frames.spec.ts`; окно —
`components/internalNote.spec.tsx` (модель + рендер в строку), `supervisor.spec.ts` (живой кадр → запись в ленте).
Живой прогон: `/tmp/wt-8c65672f/live-watch.mts v0.3.34` — настоящий WssServer + настоящий API, 3 запроса, реплика
«собран» с 10 ассетами через 1,6 с. Стенд: демо-сервер с `DEMO_WATCH_API=<адрес поддельного API>` → `cmd:watch.release`
сокетом → снимок ленты с записью и кнопкой (сценарий открывает сессию и ждёт `.block.user.internal[data-release]`).

## Публичный адрес и вебхук GitHub (23.12): блок на странице сервера и стенды `scripts/hooks-stand.mts` / `scripts/public-shot.mts`

Владелец: «ssh канал подразумевает публичный ip, поэтому тут всё ок»; «ну тады делаем». У беты supervisor слушает только
127.0.0.1 за ssh-туннелем — GitHub не достучится. Установщик (`perimeter-server.sh public <домен>`, раздел «Публичный адрес
и вебхуки» в `docs/deploy.md`) ставит Caddy, наружу выпускает только `/hooks/*` → HTTP-слушатель supervisor'а
(`packages/supervisor/src/hooks.ts`: HMAC `X-Hub-Signature-256`, replay-защита, события → internal-реплики `[github · push · main]`
в подписанную сессию; сторож на опросе остаётся запасным — событие `workflow_run completed` по тегу со сторожем завершает его
той же репликой). Общий разбор прогона вынесен в `github.ts` (`runOutcome`): шапка зависит от источника — `[сторож · релиз …]` /
`[github · релиз …]`.

**Main**: `server-install.mjs` — `parseStatus` читает `public=`/`public_port=`/`caddy=`/`caddy_active=` (старый скрипт —
`publicDomain: ''`), методы `publicStatus` (из статуса), `publicEnable { domain?, sslip? }` (свой домен чистится `cleanDomain`
из v2-модуля — теперь и регистр схемы; `sslip` — запомненный домен подключения или `<имя>.<ip>.sslip.io` по адресу сервера),
`publicDisable`; скрипту уходят `public <домен> <пользователь> <порт>` / `public off <пользователь> <порт>` через stdin, ход —
`onServerLog`. `publicProbe(domain)` — «отвечает»: `GET https://<домен>/hooks/github` без подписи из main (кадр чужого
источника окну не виден) → `{ ok, status }`, хорошо — 401/404/405 (Caddy и слушатель на месте), 502 — Caddy не достучался.
IPC: `perimeter:public-status/-enable/-disable/-check/-sslip` (домен запоминается в подключении `publicDomain`, как у v2);
preload — `publicStatus/publicEnable/publicDisable/publicCheck/publicSslip`; сторож каналов (`ipc-channels.spec.mjs`) на месте.

**Окно**: `components/settings/PublicAddress.tsx` — две карточки на странице сервера беты (только VPS, старый интерфейс):
«Публичный адрес» (`PublicAddressCard`: выключен — свой домен + «Включить» и «Автоматический адрес» с готовым `<имя>.<ip>.sslip.io`;
включён — адрес, «отвечает (слушатель на месте)», служба Caddy, «Другой домен», «Выключить»; без установленного supervisor —
подсказка) и «Вебхук GitHub» (`GithubHookCard`: сессия-адресат, пять чекбоксов событий, «Подписать» → URL и **секрет один раз**
(«Скопировать URL»/«Скопировать секрет», предупреждение), ping «GitHub на связи» после настоящего ping, «Проверить ping»,
«Сохранить события», «Сменить секрет», «Отписать», свёрнутая инструкция «Как добавить вебхук в GitHub» — Payload URL,
Content type json, Secret, события). Клиент (`supervisor.ts`): `hooksGet/hooksSubscribe/hooksUnsubscribe/hooksRotateSecret` —
секрет читается из `github.secret` ack. Лента: `feedModel.ts` узнаёт шапку `[github · …]` как internal-запись — подпись
`github · push` / `github · релиз vX` (релиз — с кнопкой «Открыть релиз» и чертой по исходу), шапка не повторяется в теле.
Без Electron (стенд без подмены IPC) карточка «Публичный адрес» не рисуется — установщик доступен только из приложения.

Тесты: `components/settings/publicAddress.spec.tsx` (обе карточки: выключен/включён/отвечает/502, подписка/секрет/ping,
SSR в строку), `supervisor.spec.ts` (+`cmd:hooks.*` на фейковом сокете: секрет из `github.secret`, старый сервер —
`UNSUPPORTED`), `main/server-install.spec.mjs` (parseStatus public*, publicEnable/Disable/Status на поддельном ssh: домен
чистится, sslip по IP, две операции разом — отказ). Стенды: `npx tsx apps/desktop/scripts/hooks-stand.mts` — настоящий Caddy
(кэш стенда, `tls internal`, Caddyfile из `perimeter-server.sh caddyfile`) перед слушателем `GitHubHooks`: 404/405/401/200,
дубль доставки, заголовки, реплики в сессию — «всё сошлось: 18 проверок»; `npx tsx apps/desktop/scripts/public-shot.mts` —
страница сервера в Chromium без окна: демо-сервер с `DEMO_HOOKS_PORT`, IPC подменён Proxy (транспорт — настоящий WebSocket
страницы к демо-серверу, `public*` — правдоподобные ответы, `onConnections` — среда «Полигон (демо)»), «Подписать» → секрет
(43 знака), настоящий `POST ping` с HMAC на слушатель → «GitHub на связи», «Отписать» → `{ github: null }`; снимки
`~/.cache/tmp/perimeter-stand/public/{public-address-off,public-webhook-secret,public-webhook-pinged}.png` — глазами.

## Уведомления пульта через окно: кадр `perimeter:notify` моста (`scripts/notify-shot.mts`)

Пульт v2 в `<webview>` решает сам, когда человек должен узнать о конце хода или карточке разрешения, не глядя в окно
(правила, тексты и настройки — `apps/web/README.md`, «Уведомления»); уведомление ОС показывает окно — тот же
`ipcMain.handle('perimeter:notify')`, что у беты (`main/index.mjs`: `new Notification({ title, body }).show()` и строка
журнала `[notify] <заголовок> — <текст>` в stdout main — что показали, не секрет). Канал — мост Э3-4: пульт шлёт по порту
`{ id, type: 'perimeter:notify', title, body }`, окно отвечает `{ id, type, ok: true }` после `ipcM.notify(title, body)`
или отказом словами (`ok: false, reason: 'error'`): заголовок — непустая строка до 200 знаков (`NOTIFY_MAX`, пульт режет
так же), текст — строка до 200; `notify` в preload нет (старый preload) — «уведомления — только в приложении». В отличие
от проброса, `perimeter:notify` работает и для «этого компьютера» (`bridge=local`): уведомление про окно, не про среду.
Выключатель беты действует и на пульт: `localStorage['perimeter:notify'] === 'off'` в окне — preload не зовёт main.

Стенд — настоящий Electron 45 под Xvfb, изолированный HOME, без ssh:

```
npx tsx apps/desktop/scripts/notify-shot.mts [порт cdp=9334] [папка] [--keep]    # ~2 мин; код выхода 1 — что-то не сошлось
```

Скрипт сам: собирает `apps/web/dist`, поднимает стендовые хост с подставным движком и хаб (проект «demo», как
`apps/web/scripts/notify-shot.mts`), vite окна (`:5173`, если ещё не слушает) и Electron (`xvfb-run -a`). Через CDP: окно
с включённой локальной v2 (`local-enabled=on`, `local-product=v2`, `perimeter:notify` не выключен) само запускает
V2Local — webview с `bridge=local` монтируется при «запущен»; сессий в нём не заводим (это настоящий Claude Code
владельца): адрес webview переключается на стендовый хаб (`bridge=local` остаётся, dom-ready нового документа повторяет
handshake). Дальше: гость без фокуса (`document.hasFocus()` false, `Emulation.setFocusEmulationEnabled` не трогали) —
чужая сессия закончила ход → в stdout Electron `[notify] perimeter · уведомления — ход завершён`, в пульте тост с
«Открыть» → `setFocusEmulationEnabled(true)` + открыть ту же сессию: ход кончился → тост есть, строки `[notify]` нет →
фокус снят: `[notify] … — ход завершён · Проверил карточки приложений…` (первые слова итога из открытой ленты) → чужая
сессия спросила Edit: `[notify] perimeter · правка — ждёт разрешения: Edit`, тост-колокольчик → открыть её (хаб
перевыпускает карточку — второй строки нет) → ход, остановленный человеком (`interrupted: true`), — молча → прогон
протокола из гостя (синтетический dom-ready): notify без заголовка / длинный / текст не строка — отказ с id, forward →
`local`. 18 проверок, снимки `notify-e-1-тост-чужая / -2-окно / -3-тост-своя-без-фокуса / -4-тост-разрешение /
-5-карточка.png` в `~/.cache/tmp/perimeter-stand/notify-electron` (со своей папкой — в `<папка>/shots`). Всё
останавливает сам (окно закрывается — V2Local тоже; vite — группа процессов `npx → node vite`, Electron — группа),
проверяет, что порты 5173/8791/8792/9334 свободны и процессов нет. Под Xvfb без D-Bus уведомление ОС не показывается
(в журнале Chromium ошибки dbus) — строка `[notify]` в stdout говорит, что main его попросил показать.
Юнит-тесты моста — `renderer/src/lib/pultBridge.spec.ts` (кадр, лимиты, `local` зовёт notify, без notify — отказ).

## Проброс портов из пульта: мост окно ↔ webview (`scripts/ports-shot.mts`)

Карточка «Приложение» пульта в `<webview>` просит окно пробросить порт сервера (`perimeter:forward-port`), адрес
`http://127.0.0.1:<локальный>` открывается во внешнем браузере. Пульт — страница `app://perimeter` без preload, и
`window.parent.postMessage` в окно из него не доходит (гость webview — корень своего дерева фреймов), поэтому мост —
`MessagePort`: окно после `dom-ready` передаёт порт гостю (`lib/pultBridge.ts · attachPultBridge`, targetOrigin
`app://perimeter`), дальше запросы пульта и ответы окна идут только по порту. Адрес пульта получает `bridge=1&conn=<id>`
(сервер) или `bridge=local` («этот компьютер»). `<webview allowpopups>` + обработчик `setWindowOpenHandler` на каждом
webContents (`app.on('web-contents-created')` в main) — иначе `window.open` из пульта не открывался вовсе.

Стенд — всё в одной команде, настоящий Electron 45 под Xvfb, изолированный HOME, **настоящий ssh на localhost**:

```
npx tsx apps/desktop/scripts/ports-shot.mts [порт cdp=9333] [папка] [--keep]    # ~2 мин; код выхода 1 — что-то не сошлось
```

Скрипт сам: собирает `apps/web/dist`, поднимает свой `sshd` на свободном порту (host key и ключ клиента временные,
от текущего пользователя, без root), стендовые хост с подставным движком и хаб (сессия «Порты» в проекте, как
`apps/web/scripts/panels-shot.mts`), http-заглушку на 18999, vite окна (`:5173`, если ещё не слушает) и Electron
(`xvfb-run -a`, подставной `xdg-open` в PATH пишет адреса в лог). Через CDP: подключение `{ host: 127.0.0.1, port:
<sshd>, user, product: 'v2', remotePort: <хаб>, privateKey }` → туннель → пульт с `bridge=1` → карточка «Приложение»
с «Открыть здесь» на каждом порту → клик на :18999 → проброс через настоящий ssh (в окне `forwards()`, пульт открыл
адрес — CDP `Page.windowOpen` и `xdg-open`, GET через проброс отвечает заглушкой) → клик по адресу → «убрать» → порт
закрыт → sshd убит (всё дерево) → окно «нет связи», карточка «Нет связи с хабом», прогон протокола: отказ словами от
main, неверный порт, чужой тип → «Этот компьютер · v2» (V2Local): `bridge=local`, прогон протокола — `local` без IPC.
23 проверки, снимки `ports-1-app-card/-2-forwarded/-3-offline/-4-local.png` в `~/.cache/tmp/perimeter-stand/ports`
(со своей папкой — в `<папка>/shots`). Всё останавливает сам (окно закрывается — V2Local и туннели тоже; sshd —
деревом, vite — если поднял, Electron — группа), проверяет, что порты 8791/8792/9333 свободны и процессов нет.
Нужны `sshd` (`/usr/sbin/sshd`, `/run/sshd`), `ssh`, `ssh-keygen`, `xvfb-run`.

## Сервер беты с «новым интерфейсом»: пульт v2 на хабе-адаптере (Н2, `main/beta-hub.mjs`)

Адаптер «бета → хаб» (Н1, `packages/hub/src/beta-adapter.ts`) в приложении: хаб в режиме `PERIMETER_UPSTREAM` — ребёнок
main, по одному на среду (`BetaHubs` → `BetaHub` на id подключения VPS или `'local'`). Хаб запускается тем же `hub.mjs`,
что и v2 (`betaHubCommand`: packaged/npm — `<resources>/v2/hub.mjs`, dev — `node --import tsx packages/hub/scripts/hub-main.ts`),
окружение — `betaHubEnv`: `PERIMETER_UPSTREAM` (где бета: сервер — туннель подключения `ws://127.0.0.1:<localPort>`,
«этот компьютер» — локальный supervisor в режиме «порт», `ws://127.0.0.1:8791`), `PERIMETER_DATA=<userData>/beta-hub/<id среды>`
(`betaHubDataDir`, id — только слаг), `PERIMETER_HUB_PORT`, `PERIMETER_VERSION`, `PERIMETER_DEV_ORIGINS=1` только в dev;
наследованные переменные хаба/хоста гасим, PATH не трогаем (хаб в режиме адаптера ничего не порождает). Порт — 8793, занят —
свободный из 8793–8799 мимо зарезервированных и хабов других сред (`pickBetaHubPort`; выборы порта менеджер делает по очереди
и бронирует порт до статуса с адресом — два хаба, стартующие в одном тике, не возьмут один). Жизненный цикл — как `V2Local`
(один запуск за раз, «стоп» во время подготовки отменяет запуск, упал — перезапуск с паузей 1 с → 30 с, готовность — слушает
порт), только компонент один; адаптер к бете переподключается сам — рестарт хаба сессий не обрывает. Вид
`{ status, wsUrl, hubPort, upstream, version }` (статусы — строки V2Local). Отказ словами: «не запущен: подключению с новым
интерфейсом нужен транспорт «порт» (сейчас — «без портов»)» — stdio-канал адаптеру недоступен (кадры окна).

IPC: `betaHubStatus(connId)`, `startBetaHub(connId)`, `stopBetaHub(connId)`, `onBetaHubStatus(cb)` (событие вида с `connId`,
резолвится текущим списком — `perimeter:beta-hubs`, `dispose()` — отписаться); при загрузке окна main шлёт виды всех хабов;
выключенному и удалённому подключению хаб гасит main (`onChange` подключений), при выходе — `stopAll`. `PERIMETER_BETA_UPSTREAM`
в окружении запуска Electron — стенд: хаб локальной среды направляется на указанную бету (демо-сервер).

Окно (`renderer/src/connections.ts`): интерфейс среды беты — `betaUi(id)` (`perimeter:beta-ui` → `{ <id>: 'new' }`, по
умолчанию и без моста к хабу — `'old'`), `connections.setBetaUi(id, ui)`: `'new'` — хаб стартует (`startBetaHub`), запись
получает `ui: 'new'` и `hub` (последний вид из main, `setBetaHubView` по подписке), клиент беты к ней **не подключается**
(`App.tsx`: `c.ui !== 'new'`), рабочая область — `V2Console` на хабе-адаптере: `live` — адрес хаба из вида (`consoleWsUrl`:
для беты с новым интерфейсом — `conn.hub.wsUrl`, не туннель), `bridge=1&conn=<id>` (сервер: `perimeter:forward-port` работает
для любого подключения) или `bridge=local&conn=local` («этот компьютер»); webview открывается только при «запущен», до того —
статус хаба и «Запустить» (хаб-адаптеру). `'old'` — хаб останавливается, вид из записи уходит. App при старте и на каждое
изменение списка зовёт `startBetaHub` для включённых сред с новым интерфейсом (повторно безопасен). В сайдбаре беты такая
среда — строка «бета · новый UI · открыть пульт →» (клиент закрыт), целями переноса она не становится.

Настройки: страница сервера беты — `BetaUiPicker` «Интерфейс: старый | новый» (транспорт «без портов» — «новый» выключен
с подсказкой; карточки «Сессии»/«Ключи», которым нужен клиент беты, на новом интерфейсе заменены подсказкой); «Этот компьютер»
— `LocalProductPicker` из трёх: «бета | бета · новый UI | Perimeter v2» (`data-beta-ui`). **Локальная бета с новым
интерфейсом идёт в режиме «порт»** (решение: адаптеру нужен ws://, stdio — кадры stdin/stdout окна): при выборе
`ensureLocalPortTransport()` запоминает прежний транспорт (`perimeter:local-transport-saved`), ставит «порт» и перезапускает
supervisor с ним; на «бете» (старый) `restoreLocalTransport()` возвращает прежний (уход на v2 — только настройку, supervisor
и так гасится); «без портов» в `TransportPicker` под новым интерфейсом выключен. Включение локальной среды (`startLocal`)
с новым интерфейсом стартует supervisor с «порт» и хаб; выключение и уход на v2 хаб гасят. Порядок «бета · новый UI» с v2 —
сначала интерфейс (транспорт → «порт», только настройка: хост v2 держит 8791 — тот же порт, что локальная бета «порт»),
потом продукт; запись беты появляется в списке только после остановки v2 (`setLocalProduct('beta')`), и окно запускает
supervisor один раз и сразу с «порт». Намеренно закрытый клиент (v2, «новый UI») не даёт уведомления «связь оборвалась».

Тесты: `main/beta-hub.spec.mjs` (порты, команды, окружение и папка данных по id, prepare, жизненный цикл на фейковом spawn
и таймерах, менеджер — по одному хабу на среду, разные порты, бронь), `renderer/src/connections.spec.ts` («интерфейс сервера
беты»: настройка, хаб, локальный транспорт, v2, адрес пульта), `renderer/src/components/betaUi.spec.tsx` (пульт для сервера
и «этого компьютера» с новым интерфейсом, «Запустить», пикеры, сайдбар, страница серверов).

Стенд — настоящий Electron 45 под Xvfb, изолированный HOME, демо-сервер беты (`packages/supervisor/scripts/demo-server.ts`,
без Claude Code), хаб «этого компьютера» направлен на него (`PERIMETER_BETA_UPSTREAM`):

```
npx tsx apps/desktop/scripts/beta-ui-shot.mts [порт cdp=9336] [папка] [--keep]    # ~3 мин; код выхода 1 — что-то не сошлось
```

Скрипт сам: собирает `apps/web/dist`, поднимает демо-сервер (свой HOME, свободный порт), vite окна (`:5173`, если ещё не
слушает) и Electron (`xvfb-run -a`). Через CDP: старый интерфейс (сайдбар беты «Сессий нет», настройки «этого компьютера»:
три варианта, транспорт «без портов») → «бета · новый UI»: транспорт → «порт» (прежний запомнан), supervisor перезапущен и
слушает 8791, хаб «запущен · ws://127.0.0.1:8793» на демо-сервере, hello уровня 2 → ack, 6 демо-сессий, клиент беты не
подключён, данные в `<HOME>/.config/Perimeter/beta-hub/local` → пульт в webview (`live` — хаб, `bridge=local&conn=local`):
список демо-сессий, «деплой на VPS» с карточкой → «Разрешить», колонка «Изменения/Приложение», терминал (`echo`), поиск,
проекты, аккаунты → сайдбар со строкой «бета · новый UI · открыть пульт →» (хаб пережил перезагрузку окна) → «бета»: хаб
«остановлен», порт свободен, транспорт вернулся, клиент live, прежний вид → снова «бета · новый UI»: пульт. Снимки
`~/.cache/tmp/perimeter-stand/beta-ui/beta-ui-1-old … -13-new-again.png` (со своей папкой — в `<папка>/shots`), смотреть
глазами. Всё останавливает сам (демо-сервер — деревом, vite — если поднял, Electron — группа), проверяет порты, убирает
`.local-state.json` репозитория (dev-реестр локальной среды окна). Прод 8790 не трогается.
