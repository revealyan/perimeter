# @perimeter/engine-host — хост движков (срез 1)

Половина supervisor'а v2, которая держит движки сессий. Хаб (`packages/hub`: сеть, реестр, журнал) — другой
процесс: обновление и падение хаба сессий не обрывают (`docs/design/v2/scope-v1.md` §2).

**Состояние — срез 1, шаги 4–7 (12.12), этап 2 Э2-6 (18.12), этап 3 Э3-1 (18.12), Э3-2 терминал (19.12), ЭП-3 аккаунты (21.12), ЭП-5 MCP (21.12):** в хосте настоящий движок — `SessionDriver`
держит по `SessionEngine` (`@perimeter/engine`) на сессию и исполняет команды клиентов; проверено на настоящем Claude Code
через подставной шлюз (`scripts/e2e-driver.ts`). Реестр хоста — на диске (`FileSeedStore`): после рестарта хоста сессии
возвращаются остывшими и возрождаются по `claudeSessionId`. Хост и хаб умеют идти отдельными процессами
(`scripts/host-main.ts`, `packages/hub/scripts/hub-main.ts`, шаблоны юнитов — `deploy/v2/`); проверено двумя настоящими
процессами (`scripts/e2e-two-processes.ts`). Перенос сессий между серверами (`transfer.ts`, `git.ts`): экспорт/импорт
одним кадром (v1, старое окно) и кусками через ручку (v2) — семантика и коды беты; проверено тестами на настоящих сокетах
(`transfer.spec.ts`, 14 тестов) и живым прогоном двух хостов и двух хабов (`scripts/e2e-transfer.ts`, 27 проверок).
Панели (`panels/`, Э3-1): файлы, git, порты, нагрузка машины — копия беты, `cmd:fs.list/read`, `cmd:git.status`,
`cmd:net.ports`, `cmd:sys.stats` исполняет хост, форма и коды — беты (старому окну уровня 1 — без переделок); хост
объявляет хабу возможность `panels`; проверено `panels.spec.ts` (9, настоящие сокеты и хаб) и `scripts/e2e-panels.ts`
(двумя процессами, 18 проверок). Терминал (Э3-2) — панель с потоком: `cmd:term.*` исполняет хост, кадры
`event:term.output/exit` идут хабу записью `host.panel {client, frame}` вне потока сессий, подписчик — соединение
клиента (`hub.command.client`), ушёл — `hub.detach`; проверено `panels-term.spec.ts` (8), `panels/terminal.spec.ts`
(13, копия беты) и `scripts/e2e-terminal.ts` (двумя процессами, 17 проверок).
Теплота — по памяти (`warmth.ts`): при нехватке гасятся спокойные по старшинству, занятые никогда. Своего релизного
канала и установщика v2 ещё нет — юниты идут из исходников.

## Как это работает

- Хаб — арбитр `seq` и писатель журнала; хост — источник событий. Каждая запись потока сессии (кадр движка,
  печать, реплика человека, сводка) получает на хосте номер источника `n`. Хаб применяет записи по порядку,
  кладёт номер в журнал (`x` = `<id хоста>:<n>`) и подтверждает по `n` (`packages/protocol/src/host-link.ts`).
- Хаба нет — записи ждут в буфере (`SessionOutbox`): 20 000 записей и 32 МиБ на сессию; хвост печати схлопывается
  в одну запись с целым текстом; печатающий хвост не снимается подтверждением — хаб вернётся посреди печати и
  увидит её с начала. Хаб вернулся (пусть другой воплощение) — хост шлёт после курсора из журнала: ничего не
  теряется и не удваивается. Хаб повторил присланное (обрыв связи без рестарта) — хаб пропускает по `n`.
- Не влезло в буфер — старое приносится в жертву, на месте первого потерянного остаётся запись `gap`: хаб пишет
  в журнал `event:feed.hole`, у сессии `hole` — курсоры ниже получают снапшот с причиной. Номер `gap` — первый
  потерянный **после курсора хаба**: хаб мог успеть принять записи, чьи подтверждения не дошли (закрывался, пока
  применял), — тогда дыра по его курсору позже первой выпавшей из буфера, а ничего не потеряно — `gap` не шлём.
  Без этого дыра в журнале не отмечалась и блоки между курсором и уцелевшим молча пропадали (поймано на
  windows-latest; тесты — `host.spec.ts`, «переполнение, пока подтверждения не доходили»).
- Транспорт: WebSocket на `127.0.0.1`; хост — сервер, хаб подключается сам (пауза 100 мс → 3 с) под общим
  паролем канала (чужой — `4401`). Пароль задаёт тот, кто запускает, и в лог он не пишется.
- Команды клиентов (`cmd:message.send`, карточки, стоп…) хаб передаёт хосту (`hub.command` → `host.reply`);
  хоста нет — клиент получает `err HOST_UNAVAILABLE`, хост молчит дольше 30 с — `HOST_TIMEOUT`.

```ts
import { EngineHost } from '@perimeter/engine-host';
import { startHub } from '@perimeter/hub';

const host = new EngineHost({ port: 0, token, driver, outbox: { maxRecords: 20_000 } });
const { url } = await host.listen();
const s = host.open({ id: sessionId, name: 'Сессия', state: 'idle' });
host.delta(sessionId, 'text', 'печать');
host.event(sessionId, { type: 'event:message.assistant', messageId: 'm1', block: { type: 'text', text: 'ответ' } });
host.meta(sessionId, { state: 'idle' });

const hub = await startHub({ port: 8791, feedsDir: '<данные>/feeds', version: '0.4.0', engine: { url, token } });
```

`driver` — тот, кто исполняет команды и кормит хост потоком. Настоящий — `SessionDriver` (ниже); в тестах канала
его место занимает подставной движок (`host.spec.ts`).

```
npm test packages/engine-host   # на настоящих сокетах с настоящим хабом (panels.spec.ts — панели, panels-term.spec.ts — терминал)
npx tsx packages/engine-host/scripts/e2e-driver.ts            # живая проверка: настоящий Claude Code через подставной шлюз
npx tsx packages/engine-host/scripts/e2e-two-processes.ts     # то же двумя настоящими процессами: хост и хаб
npx tsx packages/engine-host/scripts/e2e-panels.ts            # панели двумя процессами: файлы, git, порты, нагрузка — уровни 2 и 1
npx tsx packages/engine-host/scripts/e2e-terminal.ts          # терминал двумя процессами: open/input/attach/exit/close, SIGTERM по PID
npx tsx packages/engine-host/scripts/e2e-profiles.ts          # аккаунты двумя процессами: add/list/update/remove, вход, токен, модели — уровни 2 и 1
```

## Два процесса

```bash
npx tsx packages/engine-host/scripts/host-main.ts   # канал на 127.0.0.1:8791, пароль — <данные>/host-token (создаёт)
npx tsx packages/hub/scripts/hub-main.ts            # клиенты на 127.0.0.1:8792, подключается к хосту сам
```

`PERIMETER_DATA` (по умолчанию `~/.perimeter-v2` — рядом с бетой, ей не мешает), `PERIMETER_HOST_PORT`,
`PERIMETER_HUB_PORT`, `PERIMETER_HOST_URL`, `PERIMETER_HOST_TOKEN_FILE`, `PERIMETER_IDLE_MS` (простой по таймеру,
по умолчанию выключен), `PERIMETER_WARM_IDLE_MS` / `PERIMETER_WARM_MIN_FREE_MB` / `PERIMETER_WARM_HEAVY_MB` (теплота:
N, порог свободной памяти, M) — эти четыре задают **умолчания**: настройка «Сколько живут сессии» в пульте
(`cmd:server.settings.set`, 22.12) пишет `<данные>/server.json` (0600; `PERIMETER_SERVER_FILE` — другой путь),
файл важнее env, правка действует сразу. Пароль канала —
файлом (0600): хост создаёт, хаб читает (`@perimeter/protocol`, `host-token.ts`). SIGTERM хосту гасит движки и
записывает реестр. Юниты systemd — шаблоны в `deploy/v2/` (из исходников до своего релизного канала; установщик
v2 — срез 2).

## Настоящий движок: `SessionDriver`

```ts
import { startEngineHost, type SessionSeed } from '@perimeter/engine-host';
import { sdkFactory } from '@perimeter/engine';

const { host, driver, url } = await startEngineHost({
  port: 0, token,
  driver: {
    // кто запускает Claude Code и с каким окружением — владелец хоста (аккаунты, модели)
    factory: (seed: SessionSeed) => sdkFactory({ cwd: seed.cwd, model: seed.model, env, permissionMode: seed.permissionMode }),
    // возрождение остывшей: resume по claudeSessionId (нет — та же фабрика)
    resumeFactory: (seed) => sdkFactory({ cwd: seed.cwd, model: seed.model, env, resume: seed.claudeSessionId }),
    idleTimeoutMs: 300_000,   // простой спокойной сессии до остановки процесса (0 — не гасить)
    onThinking: (sid, signature, text) => { /* журнал thinking */ },
    store: new FileSeedStore(join(dataDir, 'sessions.json')),   // реестр хоста на диске
  },
});
driver.load();                                    // сессии прошлого воплощения хоста — остывшими (dead)
const hub = await startHub({ feedsDir, engine: { url, token } });
driver.open({ id: randomUUID(), cwd, model: 'glm-5.4' });      // новая сессия (то же делает cmd:session.new)
driver.restore([{ id, cwd, claudeSessionId }]);                // известные иначе — остывшими, без процесса
```

**Задачи сессии** (этап 3, Э3-7b; `tasks.ts`): Claude-сессии поднимаются с `TaskCreate` / `TaskUpdate` / `TaskList` /
`TaskGet` в `allowedTools` — копия правила беты (`supervisor/src/session/tasks.ts`, `supervisor.ts · toolOptions`): в режиме
SDK Claude Code даёт эти инструменты только старым моделям, явное перечисление включает любой и не спрашивает разрешения.
`host-main.ts` собирает опции запуска функцией `claudeLaunch({ envOf, env })` (`launch(seed, resume, extra)` → `sdkFactory`), а не
в скрипте — подставная фабрика теста (`tasks.spec.ts`: драйвер, хост и хаб на сокетах) и стенда проходит тот же путь и видит
`allowedTools` у новой и возрождённой по resume сессии; `PERIMETER_TASKS=0` в окружении хоста — без них. Третий аргумент —
`LaunchExtras` драйвера (субагенты, см. ниже): `mcpServers` родителю, `readonly` воркеру без ветки. Харнесы codex / ACP
не затронуты (их сессии идут через рантайм, фабрика Claude не нужна). Нативные `Task`/`Agent` не прячутся: в бете их прячет
настройка `nativeAgents`, в v2 профили — только env, флага нет.

**Реестр на диске** (`registry.ts`): `<данные>/sessions.json`, `{ version: 1, sessions: [SessionSeed…] }`, права
0600, запись атомарная и с коалесценцией (200 мс; `flush()` — на остановке хоста). Пишется, когда меняются слова
хоста: создана, удалена, переименована, настройки, и когда из `system/init` пришёл `claudeSessionId`. Битый или не той
формы файл читается пустым и перезаписывается первым сохранением; записи без uuid и папки и чужие поля
отбрасываются. Это слова хоста — реестр хаба остаётся их зеркалом.

- **Поток.** Кадры движка — записи `e`, печать — `d`, реплика человека — `u` и сразу `q sent`. В занятой сессии
  реплика — элемент «в очереди» и строка в сводке; «взята» — когда транскрипт покажет, что агент её записал
  (`queueTakenProbe`, как в бете), без пробника — на конце хода. Очередь не закрывается в момент итога хода: процесс,
  умерший следом, не успев взять реплику, возвращает её в «ждёт запуска», и новый процесс повторяет только не взятые
  (полный проход транскрипта). Сведения — `m`: состояние (`event:session.state`
  кадром потока), имя, модель, усилие, очередь. Состояния выводятся из семантики кадров, как в менеджере беты
  (`session/manager.ts`): `initializing → idle ⇄ working → waiting_permission`, `interrupted`, `dead`.
- **Панели с потоком (Э3-2, терминал).** Команда панели приходит хосту с id соединения клиента (`hub.command.client`,
  `CommandContext.client`) — это подписчик: `PanelService.sinkOf(client)` даёт sink на клиента, `cmd:term.open/attach`
  подписывают его терминалу; `EngineHost.panel(client, frame)` шлёт кадры события хабу записью `host.panel`, хаб
  маршрутизирует их тому соединению. `hub.detach` → `driver.detach(client)`, другое воплощение хаба (`hub.hello.hubId`) →
  `detachAll`. Остановка/удаление сессии гасят её терминалы, `stop()` — все (`terminals.stopAll()`).
- **Команды клиента** (хаб передаёт чужие ему команды хосту): `cmd:session.new`, `message.send`, `permission.respond`,
  `interrupt`, `session.settings` (модель, режим, усилие, окно; смена аккаунта — `UNSUPPORTED`), `session.context`,
  `session.runtime` (чем запущена — ЭП-7), `session.wake` (`woken` | `alive`), `session.stop`, `session.rename`,
  `session.archive` (ЭП-7), `session.fork` (ЭП-7), `transcript.image` (ЭП-7), `session.unqueue`, `session.delete`
  (запись `x`: хаб снимает сессию с реестра и убирает журнал), перенос сессий — `session.export` / `session.import`
  (v1) и `session.export.begin|read|release` / `session.import.begin|chunk|commit` (v2, см. ниже), панели —
  `cmd:fs.list`, `cmd:fs.read`, `cmd:git.status`, `cmd:net.ports`, `cmd:sys.stats` (см. ниже), «С сервера» и «Окружение» —
  `cmd:keys.list|create|check`, `cmd:env.probe` (ЭП-7, см. ниже). Остальное —
  `UNSUPPORTED`, чужая сессия — `SESSION_NOT_FOUND`, занятая — `SESSION_BUSY`.
- **Порядок.** Записи, родившиеся командой, уходят хабу сразу, не дожидаясь окна батча (16 мс): ответ клиенту идёт
  после них — подписка вслед за `session.new` не получает `SESSION_NOT_FOUND`, очередь в ответе на реплику уже в
  реестре хаба.
- **Хаб объявляет изменения сведений всем** (§4.2, §9.3): новая сессия — `event:session.created`, изменение —
  `event:session.updated`, очередь — `event:session.queue`, удаление — `event:session.deleted` (уровню 1 — создание и
  очередь в форме v1).
- **Живая проверка** (`scripts/e2e-driver.ts`, настоящий CLI 2.1.319): реплика → ответ; карточка разрешения на
  настоящий `Edit` — «разрешить» через хаб, правка исполнена; рестарт хаба посреди хода — процесс один, клиент с
  курсором догоняется; stop → wake → реплика — возобновление настоящим CLI по `claudeSessionId`; удаление.
- **Двумя процессами** (`scripts/e2e-two-processes.ts`: `host-main.ts` и `hub-main.ts` — каждый своим процессом,
  настоящий CLI): реплика → ответ; `kill -9` хаба посреди хода — ход не прерван, запрос к шлюзу один; хаб вернулся —
  клиент с курсором догоняется, в журнале каждая запись одна; SIGTERM хосту — вышел сам; хост поднялся — сессия
  остывшей из реестра при живом хабе, wake возродил настоящим CLI, реплика отвечена.
- **Перенос сессий между серверами** (`scripts/e2e-transfer.ts`: источник и цель — два хоста и два хаба, каждый своим
  процессом, движок не запускается): v2 — `export.begin` → `read` кусками → `release` → на цели `import.begin/chunk/commit`
  с проектом и патчем → `session.created`, файл на месте с переписанным cwd, патч лёг; v1 — `cmd:session.export` →
  `cmd:session.import` уровнем 1 с именем проекта; отказы; SIGTERM всем по PID, каталоги переносов убраны (27 проверок).

## Перенос сессий между серверами (`transfer.ts`, `git.ts`, этап 2 Э2-6)

Семантика и коды — бета (`supervisor/src/wss.ts`, `cmd:session.export` / `cmd:session.import`): источник отдаёт
транскрипт с настройками и помечает сессию «переехала → <среда>», цель кладёт транскрипт в папку Claude Code своего
проекта и заводит сессию остывшей (`dead`) с `movedFrom`; клиентам — `session.created`. Работающую сессию (ход,
карточка, вопрос) не переносим — `SESSION_BUSY`; переносимую гасим (`idle`/`interrupted` → процесс остановлен, `dead`),
очередь реплик — прочь. Пометки живут в `SessionSeed` (`archived`, `movedTo`, `movedFrom` — и в реестре на диске) и в
сводке сессии (`event:session.updated`). Хост объявляет хабу возможность `session.transfer` (`host.attach.features`),
хаб — её в ack на hello.

| Форма | Кадры | Когда |
|---|---|---|
| **v1** (старое окно, этап 4: перенос с сервера беты на сервер v2) | `cmd:session.export { sessionId, to }` → `{ sessionId, transcript, headCommit, patch, untracked, meta }`; `cmd:session.import { name, claudeSessionId, transcript, movedFrom, project?, cwd?, projectId?, model?, permissionMode?, profile?, effort?, ultracode?, patch?, baseCommit? }` → `{ sessionId, session }` | транскрипт одним куском: до 64 МиБ на экспорте (`FRAME_TOO_LARGE` с подсказкой), на импорте — до потолка транспорта хаба (16 МиБ, кадр тяжёлый — `BULKY_COMMANDS`) |
| **v2** (пульт Э2-7, большие транскрипты) | `cmd:session.export.begin { sessionId, to }` → `{ handle, bytes, sha256, headCommit, patch?, patchOmitted?, untracked, meta, chunkMax }`; `cmd:session.export.read { handle, offset, length? }` → `{ data: base64, offset, bytes, eof }`; `cmd:session.export.release { handle }` → `{ released }`; `cmd:session.import.begin { name, claudeSessionId, bytes, sha256, projectId?/cwd?/project?, model?, permissionMode?, profile?, effort?, ultracode?, patch?, baseCommit?, untracked?, movedFrom }` → `{ handle, chunkMax }`; `cmd:session.import.chunk { handle, data: base64 }` → `{ received }`; `cmd:session.import.commit { handle }` → `{ sessionId, session }` | транскрипт до 1 ГиБ кусками по 128 КБ (`TRANSFER_CHUNK_MAX`, кадр ≈ 171 КБ — в обычный лимит 256 КБ); патч в `import.begin` — до 12 МиБ символов (кадр тяжёлый) |

`meta` экспорта — слова источника: сводка сессии (уже «переехавшая») плюс `claudeSessionId` и `cwd` (их нет в сводке;
то же читает старое окно из ответа v1). `headCommit` — HEAD папки источника (`null` — не git), `patch` —
`git diff HEAD --binary` незакоммиченных правок (`null`/нет — правок нет; тяжелее 12 МиБ — нет и `patchOmitted: true`),
`untracked` — новые файлы вне git (патчем не едут — цель предупреждает). На цели: профиль должен быть в профлях хоста
(`ProfileEnvs`, реестр `profiles.json`; нет реестра — аккаунт один, любое имя — `UNKNOWN_PROFILE`); патч — только на ту
же базу (`HEAD` цели = `baseCommit`, иначе `PATCH_BASE_MISMATCH` — уже на `import.begin`, и снова на `commit`), потом
`git apply --check` и `apply` (`PATCH_FAILED`); транскрипт — `<CLAUDE_CONFIG_DIR аккаунта>/projects/<слаг cwd>/<claudeSessionId>.jsonl`
с переписанным `cwd` каждой записи (`retargetTranscript`, потоково `retargetTranscriptFile` в `@perimeter/engine`;
не-JSON строки — как есть, пустые — уходят). Импорт досылается: `commit` раньше времени — `SIZE_MISMATCH { received, bytes }`,
ручка жива; лишние байты — `SIZE_MISMATCH`, ручка снята; сумма не сошлась — `SHA256_MISMATCH`, ручка снята.

**Проект на цели.** Хост проектов не знает: `cwd` и `projectId` подставляет хаб (`Hub.withImportProject`) — по имени
`project` (как в бете и старое окно: `ProjectStore.byName`; нет такого — `UNKNOWN_PROJECT` до хоста; без хранилища —
`NOT_CONFIGURED`) или по `projectId`; найденный проект даёт cwd (если клиент не прислал свой) и дефолты (аккаунт,
модель, режим) недостающим полям. Хосту имя не нужно: `project` в кадре, дошедшем до хоста, — `UNSUPPORTED` с подсказкой;
`projectId` без `cwd` — тоже (некуда класть транскрипт). Без проекта — `cwd` клиента, иначе cwd процесса хоста.

**Ручки** (`Transfers`): uuid, файлы в `<данные>/transfers/` (`PERIMETER_TRANSFERS_DIR`; каталог 0700, файлы 0600):
экспорт — `<handle>.jsonl` (копия транскрипта), импорт — `<handle>.part`. Живут ≤ `TRANSFER_TTL_MS` (60 мин;
`transferTtlMs` в тестах) и до `release`/`commit`; просроченная — `HANDLE_EXPIRED` (помнится 200 последних), отпущенная
или чужая — `HANDLE_UNKNOWN`; одновременно — не больше `TRANSFER_MAX` = 8 (`LIMIT`). При остановке хоста
(SIGTERM → `host.close()` → `driver.stop()`) файлы и каталог убираются; после SIGKILL — при следующем старте.
git — внедряемый `GitRunner` (`git.ts`, по умолчанию `realGit`: без запросов пароля, `GIT_SSH_COMMAND` в BatchMode;
`GIT_INFO_TIMEOUT_MS` = 30 с).

```ts
driver: { …,
  transfersDir: join(dataDir, 'transfers'),                         // файлы ручек
  profiles,                                                          // ProfileEnvs — сверка профиля цели
  claudeConfigDir: (profile) => profiles.envFor(profile)?.CLAUDE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
  git: realGit,                                                      // тесты подставляют свой
}
```

Коды: `SESSION_NOT_FOUND`, `SESSION_BUSY`, `EMPTY_SESSION` (нет `claudeSessionId` — истории нет), `NO_TRANSCRIPT`,
`UNKNOWN_PROJECT`, `UNKNOWN_PROFILE`, `PATCH_BASE_MISMATCH`, `PATCH_FAILED`, `IMPORT_FAILED`, `HANDLE_UNKNOWN`,
`HANDLE_EXPIRED`, `SIZE_MISMATCH`, `SHA256_MISMATCH` (все — в `ERROR_CODES_V2`); право на все команды переноса — `admin`,
как в бете. Чего нет: содержимого untracked-файлов (только список), задач/todos сессии (бета везёт их пакетом переезда
`migrate.*`, не здесь), проверки дубля по `claudeSessionId` (повторный v1-импорт заведёт вторую сессию — как в бете).
## Панели (`panels/`, этап 3, Э3-1 — файлы, git, порты, нагрузка; Э3-2 — терминал; Э3-3 — удалённый браузер)

Панели — операции на машине с папкой сессии, поэтому их исполняет хост, а не хаб: `packages/engine-host/src/panels/` —
копия `packages/supervisor/src/panels/{fs,git,ports,paths,errors,textEncoding,terminal,rbrowser,fake-cdp}.ts` беты со
спеками (дублирование принято до этапа 4). Корень путей — cwd сессии из её seed (`PanelService.
rootOf`: чужая сессия — `SESSION_NOT_FOUND`, без cwd — `NO_CWD`), всё пришедшее в кадре — относительно корня
(синтаксический и realpath-конфайнмент `paths.ts`: `..`, абсолютные пути, симлинк наружу — `OUTSIDE_ROOT`).

| Кадр (v1, обоим уровням) | Ответ | Кто |
|-|-|-|
| `cmd:fs.list { sessionId, path = '' }` | `{ root, path, entries: [{ name, kind: file|dir|link, size, mtimeMs }], truncated, total }` — папки сначала, скрытые видны, до 2000 записей | `fs.ts · listDir` |
| `cmd:fs.read { sessionId, path, maxBytes? ≤ 2 МБ }` | `{ path, size, mtimeMs, truncated, binary, content, encoding? }` — до 512 КБ по умолчанию; бинарный (нулевой байт в первых 8 КБ) — без текста; кодировка — BOM/UTF-8/Windows-1251/1252 (`textEncoding.ts`) | `fs.ts · readFileIn` |
| `cmd:git.status { sessionId }` | `{ root, branch, detached?, upstream?, ahead?, behind?, files: [{ path, status, xy, from? }], truncated? }` — `git status --porcelain=v1 -z --branch`, пути от папки сессии; не репозиторий — `branch: null` (не ошибка); git нет — `GIT_UNAVAILABLE`, таймаут 5 с — `GIT_TIMEOUT` | `git.ts` |
| `cmd:net.ports` | `{ ports: [{ port, host, process?, pid? }] }` — слушающие TCP машины хоста (Linux `ss -ltnpH` → `/proc/net/tcp`, Windows `netstat`/`tasklist`), только loopback и «все интерфейсы»; сессия в шапке не нужна | `ports.ts · listPorts` |
| `cmd:sys.stats { sessionId? }` | `{ load1, cores, memTotal, memFree, uptimeSec, diskFree? }` — как в бете; диск — cwd сессии, без сессии — `diskRoot` (host-main: `PERIMETER_PROJECTS_ROOT`, иначе `~/projects` — как у хаба), иначе `process.cwd()` | `index.ts · machineStats`, `freeDiskBytes` |

| `cmd:term.open { sessionId, cols, rows, cwd? }` | `{ termId, mode: pty|pipe, shell, cwd }` — снаряд в папке сессии (cwd — подпапка корня), подписчик — соединение клиента; данные — `event:term.output { termId, data }` / `event:term.exit { termId, code }` (seq 0, вне потока и журнала) только ему | `terminal.ts · TerminalManager.open` |
| `cmd:term.attach { termId, sessionId? }` | `{ …term, scrollback }` — второй клиент/реконнект: всё, что было до подписки, дальше — тот же поток | `terminal.ts · attach` |
| `cmd:term.list { sessionId? }` | `{ terms: [{ termId, shell, cwd, mode, alive, exitCode? }] }` — кроме закрываемых | `terminal.ts · list` |
| `cmd:term.input { termId, data, sessionId? }` / `cmd:term.resize { termId, cols, rows }` / `cmd:term.close { termId }` | — (вышедшему — `TERM_EXITED`; чужой — `TERM_NOT_FOUND`; close убивает дерево, подписчикам — exit) | `terminal.ts` |
| `cmd:rb.open { url?, width, height, quality?, ackFrames? }` | `{ rbId, url, title }` — вкладка Chromium на машине хоста (браузер — свойство машины, сессия не нужна), подписчик — соединение клиента; кадры `event:rb.frame { rbId, data: JPEG base64, width, height }` / `event:rb.state` / `event:rb.exit` (seq 0, вне потока и журнала) только ему и другим подписчикам | `rbrowser.ts · open` |
| `cmd:rb.list` | `{ browsers: [{ rbId, url, title, width, height }] }` — кроме закрываемых | `rbrowser.ts · list` |
| `cmd:rb.attach { rbId, ackFrames? }` | `{ rbId, url, title }` — второй клиент/реконнект: последний кадр сразу, дальше — тот же поток | `rbrowser.ts · attach` |
| `cmd:rb.ack { rbId }` | — (кадр показан: отпускает следующий — подписка с `ackFrames`; ответ хабу пустой, в бете ответа не было) | `rbrowser.ts · frameAck` |
| `cmd:rb.navigate { rbId, url? \| action?: back/forward/reload/stop }` / `cmd:rb.input { rbId, input }` (мышь/клавиши/скролл/вставка — `rbInputSchema`) / `cmd:rb.resize { rbId, width, height }` / `cmd:rb.close { rbId }` | — (чужой — `RB_NOT_FOUND`; `javascript:`/`data:`/`file:` — `RB_BAD_URL`; лимит вкладок — `RB_LIMIT`; close последней гасит процесс браузера, подписчикам — exit) | `rbrowser.ts` |

`PanelError` драйвер превращает в отказ `{ ok: false, code, message }` с тем же кодом (`driver.ts · panel`), прочее —
`INTERNAL`. Права — таблица протокола (`rightFor`: панели Э3-1 — чтение, терминал — `admin`, §3.4), их проверяет хаб до
хоста. Хост объявляет возможность `panels` в `host.attach.features` (`SessionDriver.features = ['session.transfer',
'panels']`), хаб — в ack на hello уровням 1 и 2, когда хост прислал (уровню 1 — после `ping`, `delegate-settings`;
старое окно незнакомые строки игнорирует). Остановка хоста — `panels.stop()` → `terminals.stopAll()` (гасит деревья
процессов, ждёт выхода ≤ 3 с).

**Терминал — панель с потоком (Э3-2).** Подписчик терминала — не сокет (как в бете), а соединение клиента хаба: хаб
передаёт хосту команду с `hub.command.client` (`CommandContext.client`), `PanelService.sinkOf(client)` даёт `ClientSink`
на клиента (по sink на клиента, несколько клиентов на одном терминале — каждый свой), кадры события хост шлёт хабу
записью `host.panel {client, frame}` (`EngineHost.panel`, вне потока сессий и без номера источника), хаб маршрутизирует
её соединению, пока оно живо (`Hub.panel`, медленному — вывод пропускается). Клиент ушёл — `hub.detach {client}` →
`driver.detach(client)` → `terminals.unsubscribe(sink)` (терминал живёт, без подписчиков гасится по простою 12 ч,
`PERIMETER_TERM_IDLE_MS`); хаб — другое воплощение (`hub.hello.hubId` сменился) — `detachAll`: id клиентов пошли заново.
Канал оборван в момент ухода — хаб шлёт detach после переподключения (`hostlink.ts · flushDetach`).
Бэкенды — беты: node-pty (optional, грузится лениво — из `node_modules` рядом с бандлом) → util-linux `script` → пайпы
с дисциплиной линии. Оболочка — пользователь службы: у юнита нет `$SHELL`, `resolveShell` берёт login-шелл из
`/etc/passwd` по uid (`loginShellOf`, host-main печатает его), PATH — службы; окружение снаряда — `TerminalManagerOptions.env`.
node-pty в сборках: серверный lock — optional (установщик после `npm ci` делает `npm rebuild node-pty` при `make`,
строки «собран — терминал с настоящим pty» / «не собрался — запасным путём», `status` — `packages_missing` gcc/make/python3);
бандл приложения — обычная зависимость, `prepare-pack` ставит с `--ignore-scripts` (готовые сборки darwin/win32 едут
в пакете, linux — pipe), чужие платформы и исходники убраны.

```ts
driver: { …,
  panels: new PanelService({ sessionCwd, ports, freeDisk, machine, terminals, rbrowser }),   // по умолчанию — свой, с cwd сессий драйвера; источники — для тестов
  terminals: new TerminalManager({ backend: 'pipe', idleMs: 400, env: () => process.env }), // терминалы сервиса по умолчанию (тесты — pipe и короткий простой; host-main — env службы + SHELL из passwd)
  rbrowser: new RemoteBrowserManager({ launcher: chromiumLauncher(undefined, { profileDir }) }), // браузер (Э3-3); нет опции — браузера на хосте нет: cmd:rb.* → RB_UNAVAILABLE, `rb` не объявляется
  rbAvailable: () => findChromium() !== null,                             // найден ли браузер — по этому объявляется `rb` (по умолчанию так; тесты подставляют)
  diskRoot: () => store,                                                 // где мерить диск cmd:sys.stats без сессии
}
```

**Удалённый браузер (Э3-3)** — `rbrowser.ts`, копия беты: один процесс Chromium на хост (ленивый старт, браузер ищется
при каждом запуске — поставили позже, перезапуск службы не нужен), каждый браузер — вкладка (target), ни одной вкладки —
процесс гасится; CDP-ретрансляция: картинка — кадры JPEG (`Page.startScreencast`), ввод — `Input.*`. Экран: Linux с Xvfb —
обычный Chromium с окном на виртуальном экране (сайты за Cloudflare не принимают headless за человека; `PERIMETER_CHROMIUM_DISPLAY`
auto|xvfb|headless), без Xvfb и на Windows/mac — headless; Xvfb поднимает сам хост (свободный номер :99–:199) и гасит вместе с
браузером, при выходе процесса хоста — все экраны синхронно (сирот не остаётся, `panels/xvfb-exit.spec.ts`). Подписчик —
соединение клиента хаба (тот же `ClientSink`, `send(raw, kind, reliable?)`), кадры уходят хабу записью `host.panel {client,
frame, reliable?}`: кадр по подтверждению (`ackFrames: true` — подписка пульта) хаб медленному клиенту не пропускает
(`RB_BACKPRESSURE_BYTES` 2 МБ, как в бете), обычный кадр выше порога пропускается, state/exit — всегда. Политика закрытия —
беты: только `close`, простой без подписчиков (`PERIMETER_RB_IDLE_MS`, по умолчанию 30 мин), падение браузера, остановка хоста
(«честное закрытие» scope-v1 §5 не вводил: браузер переживает уход карточки/реконнект — это и есть смысл профиля на сервере).
Профиль: `PERIMETER_RB_PROFILE` (host-main: иначе `<данные>/rb-profile` — профиль беты `~/.perimeter/rb-profile` не трогается),
«temp» — временный в `tmpdir()` (убирается по exit браузера; остатки прошлых запусков — `sweepTmpProfiles()` при старте хоста,
живые не трогает). Возможность `rb` хост объявляет хабу (`SessionDriver.features` — считается при каждом обращении: хаб
переподключился после установки Chromium — увидит без перезапуска хоста), только когда `findChromium()` нашёл браузер; без
браузера — `cmd:rb.*` → `RB_UNAVAILABLE` (код — `PanelError` беты, как `TERM_*`: в `ERROR_CODES_V2` панельные коды не
складывали). Отличия копии от беты: `stopAll()` дожидается выхода процесса браузера (≤ 3 с) — иначе процесс хоста (SIGTERM,
конец воркера тестов) завершался раньше `cleanup()`, и временный профиль оставался в tmp (та самая беда 30.11); при неудачном
запуске (`fail`: нет файла, sandbox, библиотеки) временный профиль убирается (в бете `exit` не приходит — оставался пустой
`cc-rb-*`); фейковый CDP отвечает на `Browser.close` выходом. Права — `rb.*` → `admin` (§3.4). Установщик v2: `status` →
`packages_missing` с `xvfb`/`chromium` (`deploy/v2/README.md`).

Проверено: `panels.spec.ts` (9, настоящие сокеты, настоящий хаб, подставная фабрика; папка сессии с настоящим git) —
список/чтение/статус/порты/нагрузка, конфайнмент, чужая сессия, уровень 1 получает то же, `panels` в ack обоих
уровней (и нет — когда хост без панелей), устройство с `read` читает / без — `UNAUTHORIZED`, свои источники и
`stop()`; спеки копии — 41. Живой прогон двумя процессами (`scripts/e2e-panels.ts`, 18 проверок): `host-main.ts` +
`hub-main.ts` во временных данных, клиент уровней 2 и 1. Терминал: `panels-term.spec.ts` (8, настоящие сокеты и хаб,
терминалы в pipe-режиме) — вывод только прикрепившему, attach со scrollback и дальше обоим, input/resize, close → exit
и снаряд умер (pid из `echo $$`), клиент отключился → `hub.detach` → отписан (оставшийся без подписчиков гасится по
простою), уровень 1 — те же кадры, `TERM_NOT_FOUND`/`TERM_EXITED`/`NO_CWD`, устройство без `admin` — `UNAUTHORIZED`
(с ним — терминал по ключу), другое воплощение хаба → `detachAll`, остановка хоста гасит снаряды; `panels/terminal.spec.ts`
(13, копия беты + оболочка из passwd); `scripts/e2e-terminal.ts` (двумя процессами, 17 проверок, настоящий pty, оболочка
службы из `/etc/passwd`). Браузер: `panels-rb.spec.ts` (12: **настоящий Chromium этой машины под Xvfb** через настоящий хаб —
кадры только открывшему, seq 0 вне журнала; navigate на http-заглушку → state и кадр изменился; клик по центру нажимает кнопку,
поле и печать доходят — видно по адресу страницы; кадры по подтверждению: без ack в пути один кадр, ack → следующий, каждому
подписчику своё; close → exit, Chromium и Xvfb умерли, временный профиль убран; два клиента, detach → отписка, без зрителей —
по простою; уровень 1; остановка хоста; без Chromium (`rbAvailable → false`) → `rb` не объявлен, `RB_UNAVAILABLE`; фейковый
CDP: оборона `BAD_REQUEST`, `RB_LIMIT`, отписка до ответа open; устройство без `admin` → `UNAUTHORIZED`; после каждого теста —
ни процессов браузера, ни профилей), `panels/rbrowser.spec.ts` (19, копия беты, включая живой Chromium), `panels/browser-lazy.spec.ts`,
`panels/xvfb-exit.spec.ts`, `hub/src/panels.spec.ts` (rb.frame: порог 2 МБ, reliable, канал `host.panel` через настоящий hostlink);
`scripts/e2e-rb.ts` (двумя процессами, 18 проверок, `PERIMETER_RB_PROFILE` во временной папке, SIGTERM по PID — сирот нет).
Пульт — `apps/web/README.md` («Панели», «Терминал», «Браузер»).

## Харнесы codex / ACP (`harness/`, этап 3 Э3-6)

Копия беты (`packages/supervisor/src/harness/`: `rpc.ts`, `caps.ts`, `registry.ts`, `codex/{client,mapping,runtime}.ts`,
`acp/{client,mapping,runtime}.ts` — со спеками и поддельными `scripts/fake-codex-app-server.mjs`, `fake-acp-agent.mjs`),
зависимости беты заменены на `harness/env.ts` (splitCmd, resolveClaudeBin, runEnv, версии). Логика та же, кроме карточек
разрешений: в бете H1.3/H2.4 не сделаны (рантаймы отвечали на запросы сервера `-32601`), здесь рантаймы ставят обработчики
(`client.onRequest`) — запрос → `permission.ask` с вариантами и правками, ответ человека (`respondPermission` с
`{ decision }` / `{ answers }`) → Codex своим решением, ACP — `{ outcome: { selected } }`; Codex закрыл запрос
(`serverRequest/resolved`) или агент отменил (`$/cancel_request` → abort) → `permission.expire`; карточка, погашенная
без ответа (таймаут UI, остановка движка) → отказ. Свои ACP-агенты `acp:<id>` — из `<данные>/harness.json`
(`harness/config.ts`, `PERIMETER_HARNESS_FILE`): `{ version: 1, agents: [{ id, name, command, env?, cwd? }] }`, реестр
перечитывает по mtime.

- **Драйвер** (`driver.ts`): `SessionDriverOptions.harnesses` (реестр) и `runtimes` (`HarnessRuntimes`: `codex | acp`).
  `session.new { harness }`: `claude`/нет поля — фабрика, как раньше; иначе реестр судит — незнакомый `UNKNOWN_HARNESS`,
  не установленный `HARNESS_UNAVAILABLE` словами (`harnessInstallHint`: «Codex не найден: задайте PERIMETER_CODEX_BIN…»),
  без рантайма у аккаунта — тоже словами. Движок поднимается на рантайме (`SessionEngine({ runtime, spawn })`): открытие
  нити асинхронное — всё это время `initializing`, присланные реплики ждут; `seed.claudeSessionId` — родной id нити →
  возобновление `thread/resume` / `session/load` (после смерти процесса — новый процесс и resume; остывшая сессия
  возрождается сообщением и `cmd:session.wake`, как у Claude). `provider: 'codex'` в сводке — старому окну уровня 1.
  `cmd:harness.probe { harness? }` → `{ harnesses }` (версии — `<bin> --version` на месте; для `acp:<id>` не спрашиваются).
  Возможность `harness` — в `features` хоста (ack hello уровней 1 и 2). `cmd:permission.respond { decision, answers }`.
  Кадр `event:session.init` не-Claude сессии несёт `harness` (как в бете).
- **host-main.ts**: `PERIMETER_CODEX_BIN`, `PERIMETER_GEMINI_BIN` («node путь/к/поддельному.mjs» для стенда), иначе codex —
  пакет из зависимостей / PATH, gemini — PATH; CODEX_HOME аккаунта — `<данные>/codex/<профиль>` (профиль может задать
  своим env); ACP-агентам — env аккаунта плюс env записи; stderr процессов — в журнал хоста `[codex]` / `[acp]`.
- **Чего нет** (как в бете): очередь `steer` (реплика среди хода — следующим ходом), `turn/plan`, `turn/diff`, живой вывод
  `tool.output`, дочерние нити — движок их не мапит (кадров в протоколе нет); режимы и политика Codex / режимы ACP —
  `setMode` есть у рантаймов, селектов в пульте нет; настоящий `codex`/`gemini` — только через установщик (R1/R2).
- Проверки: `harness/*.spec.ts` (117, копия беты + карточки), `driver-harness.spec.ts` (11: настоящие сокеты, настоящий
  хаб, поддельные app-server и ACP-агент: паспорт до хода, обзор, карточка → решение, interrupt, stop/wake/resume, смерть
  процесса, probe, уровень 1, UNKNOWN_HARNESS / HARNESS_UNAVAILABLE, gemini, acp:fake из harness.json, рантаймы по
  «харнес × профиль»), `scripts/e2e-harness.ts` (двумя процессами, 10 проверок), хаб — `projector-harness.spec.ts`.

## Субагенты — делегирование (`delegate.ts`, этап 3.5 ЭП-1)

Копия механики беты (`packages/supervisor/src/delegate.ts`) в драйвере хоста — паритет с ежедневной работой владельца на бете.
Сессия-родитель (Claude, без родителя, аккаунт без `delegate: false`) поднимается со встроенным in-process MCP-сервером
`perimeter` и инструментом `delegate_to_agent` (`Options.mcpServers` только этого query; к `.claude.json` аккаунта не пишется;
`createSdkMcpServer` — единственная зависимость от SDK, реэкспорт из `@perimeter/engine`). Обработчик знает id родителя
из фабрики (модели не доверяем), вызывает `delegateRun`:

- **Аккаунт и режим воркера** — как в бете (10.12): аргумент `account` (имя профиля `data/profiles.json`, или `displayName`, или
  начало имени) → иначе настройка сабагентов → иначе «как у родителя» (профиль и режим родителя; «Авто» у родителя — «Авто»
  у воркера). Настройки — `<данные>/delegate.json` рядом с `profiles.json` (`PERIMETER_DELEGATE_FILE`), `cmd:delegate.settings`
  / `cmd:delegate.settings.set` — маршруты хоста (исполняет `SessionDriver`, ответ и коды — формы беты: `{ account, mode }`,
  `BAD_MODE`), идут и уровню 1 (возможность `delegate-settings` в ack hello). Реестр профилей — `ProfileEnvs.views()`
  (`displayName`, `model`, `delegate`) и `delegateAllowed(name)`; файл перечитывается по mtime.
- **Воркер** — обычная сессия `SessionSeed` с `parentSessionId`, `agentOf: 'delegate_to_agent'` и `editable` (переживают
  рестарт хоста: `normalizeSeed` их хранит; иначе после рестарта воркер стал бы родителем и получил инструмент). В git-репозитории —
  свой worktree `makeWorktree` (`<корень>/.perimeter/wt/<id8>`, ветка `perimeter/w-<id8>`, папка скрыта из статуса родителя
  через `.git/info/exclude` — путь склеивается с корнем репозитория, git отдаёт его относительным), правит свободно; вне git —
  read-only в общей папке (`LaunchExtras.readonly` → `SdkSessionOptions.readonly`: write-инструменты отклоняются обёрткой
  `wrapReadonly`, режим `default` — команды с спроса). Воркер заведённого через `cmd:session.new { parentSessionId, agentOf }`
  хаб видит сразу: `session.created` (оба уровня) с `parentSessionId`/`agentOf` — старому окну уровня 1 нужна вложенная строка
  сайдбара (`Sidebar.tsx`, `envSections.ts` читают эти поля сводки), пульту уровня 2 — связь карточки с воркером. Удаление
  родителя воркеров не трогает (как в бете).
- **Итог** — родителю: по умолчанию инструмент возвращается сразу («запущен», родитель не ждёт — фон, как в бете с v0.3.21),
  итог первого хода воркера приезжает репликой `internal` (запись `u` с `internal: true` → элемент `user` с `internal` —
  «реплика делегирования, не человека: в ленте свёрнута», в очередь не встаёт, в поиск не попадает). `PERIMETER_DELEGATE_WAIT=1` —
  срез 1 беты: инструмент ждёт первый ход до `PERIMETER_DELEGATE_WAIT_MS` (30 мин) и возвращает текст + статистику (+ сводку
  правок ветки) в `tool_result`, дольше — «Задача ещё идёт» (не ошибка: родитель не ретраит), поздний итог — той же репликой.
  Фоновый предел наблюдения — `PERIMETER_DELEGATE_WATCH_MS` (2 ч), дольше — «работает дольше обычного». Воркера не убиваем.
- **Глубина 1**: воркеру MCP-сервер не ставится (`delegateToolOf` → undefined, `DELEGATE_DEPTH` от его имени), кодекс / ACP
  не затронуты. Карточка «Разрешить делегирование» (`always_ask`, kind `mcp`) — как в бете, в «Авто» — через классификатор
  (`setMcpPermissionModeOverride` в `sdk.ts`).
- **Доступ** (отличие от беты): по умолчанию включено для всех аккаунтов; выключение — запись профиля `"delegate": false` в
  `data/profiles.json` (инструмент не ставится ни одной сессии аккаунта, в описании инструмента его не предлагают) или
  `PERIMETER_DELEGATE=0` в окружении хоста — всем. Чего нет из беты: предупреждения о серверах (MCP) родителя, которых нет у
  воркера на другом аккаунте (`mcpNamesOf` — в v2 нет общего user-scope `.claude.json`, серверы — окружение профиля).
- **Драйвер**: `factory(seed, extra)` / `resumeFactory(seed, extra)` — второй аргумент `LaunchExtras` (`mcpServers`, `readonly`);
  `SessionDriver.watch(id, fn)` — наблюдатели кадров (делегирование ждёт ход воркера; `event:error ENGINE_*`, `session.state dead`,
  удаление воркера — неудача), `delegateToolOf(sessionId)` — обработчик инструмента для тестов и стенда (тот же, что получает
  Claude Code). `delegate.settings` нового воркера берутся при вызове.
- **Проверки**: `delegate.spec.ts` (24 — копия спеки беты, адаптированная: проверки, фон и waitFirstTurn, аккаунт и режим,
  хранилище, worktree на фейке и на настоящем git, описание и разбор аккаунта, `wrapReadonly`), `delegate-driver.spec.ts` (7 —
  настоящие сокеты, настоящий хаб, подставная фабрика: обработчик напрямую → `session.created` с `agentOf` обоим уровням, итог
  родителю в ленту и агенту, read-only вне git, worktree в git-репозитории с правками и сводкой, таймаут «ещё идёт», глубина 1,
  `delegate.settings` get/set на уровнях 2 и 1, `delegate: false` / `PERIMETER_DELEGATE=0` / без реестра, рестарт хоста),
  `registry.spec.ts`, `profiles.spec.ts`, `tasks.spec.ts`, `hub/src/wss.spec.ts` (зеркало полей), `protocol/frames.v2.spec.ts`.
- **Живая проверка** (`scripts/e2e-delegate.ts`: `host-main.ts` и `hub-main.ts` двумя процессами, настоящий Claude Code, шлюз
  подставной отдаёт `tool_use`): `delegate.settings` через хаб и файл; в паспорте родителя сервер `perimeter connected`, модель
  вызвала `mcp__perimeter__delegate_to_agent` → карточка → allow → `session.created` с `parentSessionId`/`agentOf` → tool_result
  «запущен» → воркер (настоящий CLI, без сервера делегирования) ответил → внутренняя реплика в ленте родителя, родитель сделал
  с ней ход; профиль с `delegate: false` — сервера в паспорте нет; hello уровня 1 с воркером; SIGTERM — воркер в `sessions.json`
  (11 проверок).

## Аккаунты — паритет с бетой (этап 3.5, ЭП-3; `profiles.ts`, `profileService.ts`, `accounts.ts`, `providerModels.ts`, `usage.ts`)

В бете аккаунты управляются из окна (`cmd:profile.*` в `supervisor/src/wss.ts`); в v2 до этого этапа профили клал только
установщик и приложение, хост умел читать env и один тумблер `delegate`. Теперь то же, что в бете, исполняет хост — старое окно
уровня 1 на хабе v2 управляет аккаунтами без переделок, пульт уровня 2 — через те же команды и `cmd:profile.list`.

**Единая форма записи** `data/profiles.json` — `protocol/profile.ts · ProfileRecord` (её читают и хаб, и хост; пишут
установщик, приложение и хост): `{ profiles: [{ name, displayName?, description?, model?, models?, modelsAt?, modelsFrom?,
tasks?, delegate?, nativeAgents?, ultracode?, outputTokens?: { default?, high? }, compactWindow? }] }`. Незнакомые поля записи
при записи сохраняются. Умолчания — как в бете: `tasks` да, `delegate` да (ЭП-1), `nativeAgents`/`ultracode` — Claude-аккаунтам да,
шлюзам (`ANTHROPIC_BASE_URL` вне anthropic.com) нет; `outputTokens` — лимит ответа по усилию (`default` обычно, `high` на xhigh и
выше → `CLAUDE_CODE_MAX_OUTPUT_TOKENS`). Секретов в реестре нет: окружение аккаунта — `data/profiles/<имя>.env` (KEY=VALUE,
0600), его читает только хост (`ProfileEnvs` — по mtime; `ProfileStore` — запись: атомарно, права сохраняются, битый реестр —
`ProfileFileError` до изменений). Установщик (`perimeter-v2 account add`) пишет ту же форму и при повторном add сохраняет флаги
записи (`tasks`, `delegate`, …), правленные из окна. Хаб (`models.ts · AccountProfile`) читает реестр сам — без env: в `event:hello`
уровня 1 и `cmd:profile.list` (оба уровня) есть флаги, но нет `keyHint`/`auth` — их знает только хост (полные сведения — в ack
команд и `event:profiles` от хоста).

**Команды хоста** (`ProfileService.command`, маршруты в `SessionDriver.exec`, обоим уровням, права — `rightFor`: чтение моделей и
лимитов `read`, остальное `admin`; хост объявляет возможность `accounts`, `PERIMETER_ACCOUNTS=0` — выключено):

| Кадр | Ответ | Коды |
|---|---|---|
| `cmd:profile.add { name, displayName?, template: anthropic\|zai\|custom\|claude-token, baseUrl?, apiKey, models? }` | `{ profile: profileInfo }`; запись реестра + env-файл 0600 (claude-token — своя папка `data/accounts/tok-*/.claude`, вход проверяется в фоне); без своих моделей — список у провайдера в фоне | `PROFILE_EXISTS`, `PROFILE_ADD_FAILED` |
| `cmd:profile.update { profile, displayName?, model?, models?, ultracode?, delegate?, nativeAgents?, tasks?, maxOutput?, maxOutputHigh?, compactWindow?, apiKey? }` | `{ profile, restarted?, busy? }`: флаги — в запись; `apiKey` — заменой env-файла (спокойные сессии аккаунта гаснут — следующее сообщение поднимет с новым env; занятые — счёт); `maxOutput*` — живым сессиям сразу (`applyFlags`); null убирает. Поля беты вне записи v2 (`long`, `custom`, `compact`, `defaultEffort`, `autoMode*`, `effortFallback`, `usage`) — молча игнорируются | `UNKNOWN_PROFILE`, `PROFILE_UPDATE_FAILED` |
| `cmd:profile.remove { profile }` | `{ removed, folder }` — пока у аккаунта есть хоть одна сессия (архив в том числе) нельзя; папка входа внутри `data/accounts/` убирается (`folder: true`), чужая — нет | `PROFILE_IN_USE`, `UNKNOWN_PROFILE`, `PROFILE_REMOVE_FAILED` |
| `cmd:profile.check { profile? \| template + apiKey (+ baseUrl, model) }` | `{ ok, ms, status?, message? }` — мини-запрос `max_tokens 1`; токен подписки — через сам Claude Code (`-p`, 1 ход) | `NO_KEY`, `NO_URL`, `UNKNOWN_PROFILE` |
| `cmd:profile.login.start { profile? \| name?, displayName?, width, height }` | `{ loginId, url?, rbId? }` → `event:profile.login` (starting → waiting (url, rbId или rbError) → verifying → done \| failed \| cancelled); новый аккаунт — папка `data/accounts/acc-*/.claude` (симлинки общего из общей папки службы), запись с почтой; над существующим без ключа — вход в его папку (без своей — в общую) | `LOGIN_NOT_NEEDED`, `PROFILE_EXISTS`, `UNKNOWN_PROFILE`, `LOGIN_FAILED` |
| `cmd:profile.login.code { loginId, code }` / `.cancel { loginId }` | `{}` | `LOGIN_FAILED` |
| `cmd:profile.token.start` / `.token.take { loginId }` | `{ loginId, url? }` / `{ token }` — `claude setup-token`, вывод перехватывается, токен отдаётся один раз, в событиях его нет | `NO_TOKEN`, `LOGIN_FAILED` |
| `cmd:profile.models { profile, refresh? }` | `{ profile }`: список записи; `refresh` — у провайдера (`/v1/models`, настоящие id), не ответил — у самого Claude Code (временный процесс с env профиля; у шлюза остаются только подменяемые слоты opus/sonnet/haiku) → в запись с `modelsAt`/`modelsFrom`, всем `event:profiles` | `UNKNOWN_PROFILE`, `MODELS_FAILED` |
| `cmd:profile.usage { profile, refresh? }` | `{ usage, note? }` — z.ai: квота по ключу; подписка Claude: `/usage` через Claude Code (недоступен — «появятся после первого хода», без повторных походов); ключ API — `usage: null` с пояснением; свежее минуты — из памяти; лимиты из ответов API в сессиях (`rate_limit_event` → `driver.onRateLimit`) — сразу всем `event:usage` | `UNKNOWN_PROFILE` |

Вход — как в бете: `claude auth login --claudeai` в PTY с `CLAUDE_CONFIG_DIR` аккаунта, браузер глушится (`BROWSER=true`:
ссылку открывает пульт кнопкой), при наличии Chromium на сервере хост сам открывает вкладку (rb) и подписчик ловит адрес
страницы-ответа Anthropic → код уходит в процесс сам; запасной путь — код руками. Окружение входа — без кредов службы
(`loginEnv`). Бинарь — `PERIMETER_CLAUDE_BIN` / `PERIMETER_CLI_PATH` / пакет SDK / PATH (`resolveClaudeBin`). Изменилось —
всем клиентам `event:profiles` / `event:usage` / `event:profile.login` записью канала `host.broadcast` (вне потока и журнала,
v1, seq 0; хаба нет — кадр пропадает, следующее hello даст текущее). После старта хост в фоне проверяет вход подписок
(`auth status`) и обновляет устаревшие auto-списки моделей (сутки).

**Запуск с флагами** (`tasks.ts · claudeLaunch`, то же для `host-main` и подставной фабрики): `tasks: false` → без `allowedTools`
с TaskCreate/TaskUpdate/TaskList/TaskGet (и `PERIMETER_TASKS=0` всем); `nativeAgents: false` → `disallowedTools: ['Task','Agent']`;
`ultracode: false` → `ultracodeKeyword: false` (флаг сессии не сработает); `outputTokens` по усилию сессии → `CLAUDE_CODE_MAX_OUTPUT_TOKENS`
оверлеем настроек, при смене усилия на ходу — лимит по новому усилию; окно компакта: сессия → аккаунт; модель по умолчанию —
запись, если клиент не выбрал; делегирование — как раньше (ЭП-1); `thinkingOption` — в самой фабрике SDK (`PERIMETER_THINKING_DISPLAY`).
**Изоляция кредов** (`accountLaunchEnv`): `Options.env` SDK заменяет окружение процесса целиком, поэтому наследуем окружение
хоста и кладём профиль поверх; аккаунт со своим env НЕ наследует ключ и адрес службы (`ACCOUNT_CRED_ENV` — урок 07.12: иначе
CLI кладёт в запрос оба заголовка и шлёт на адрес службы); аккаунт без своей `CLAUDE_CONFIG_DIR` получает оверлей запуска
(`routingEnv` → `launchSettings`, файл `data/launch/<id>.json`, 0600): маршрутизирующие ключи чужого `settings.json` общей папки
гасятся значениями аккаунта (нет — пустой строкой). Профиль с записью, но без env-файла — это аккаунт службы (окружение хоста
целиком, без оверлея). Временные процессы (модели, лимиты) идут с тем же окружением и оверлеем (`probeOptions`).

- **Проверки**: `profiles.spec.ts` (9: разбор env и записи с флагами, `ProfileEnvs` по mtime, умолчания флагов, шлюз, оверлей,
  изоляция), `profileStore.spec.ts` (5: запись/правка/удаление/модели/ключ, права, чужие поля, шаблоны), `accounts.spec.ts` (23 —
  копия беты: вход на поддельном Claude Code, токен, папки, проверка ключа), `providerModels.spec.ts` (5), `usage.spec.ts` (5),
  `profileService.spec.ts` (15: все команды без сокетов), `profile-driver.spec.ts` (7 — настоящие сокеты и хаб: add/list/update/remove
  уровнями 2 и 1, `event:profiles` обоим, флаги в `launch` подставной фабрикой, лимит при смене усилия, вход и токен, `profile.models`
  настоящим Claude Code через подставной шлюз), `tasks.spec.ts`.
- **Живая проверка** (`scripts/e2e-profiles.ts`, двумя процессами `host-main.ts` + `hub-main.ts`, настоящий Claude Code, шлюз
  подставной): аккаунты включены; hello уровня 2 с `accounts` и профилями; add/update/list/remove и отказы; уровень 1 — hello с
  флагами, list/update, `event:profiles`; `login.start` настоящим CLI (ссылка claude.ai, starting → waiting, вкладка rb) → cancel;
  `token.start` → NO_TOKEN → cancel; `profile.models refresh` настоящим CLI у шлюза; сессия под профилем → `PROFILE_IN_USE`;
  SIGTERM — вышел сам (13 проверок). `e2e-delegate.ts` по-прежнему зелёный.
- **Чего нет из беты**: синтетического аккаунта «По умолчанию» в списке (аккаунт службы — без записи; войти в него — `login.start`
  без profile в общую папку службы — создаёт новый аккаунт с записью, как в бете); полей `long`/`custom`/`compact`/`defaultEffort`/
  `autoMode*`/`effortFallback`/`usage` в записи (правки из старого окна игнорируются); MCP-команд аккаунта (`cmd:mcp.*`) — ЭП-5,
  сделано (раздел ниже); `keyHint`/`auth` в hello хаба (хаб env не читает — полные сведения в ack и `event:profiles` от хоста); тёплых процессов
  (`pool.reset`) — их в v2 нет.

## MCP-серверы аккаунтов — паритет с бетой (этап 3.5, ЭП-5; `mcp.ts`, `mcpShared.ts`, `mcpCatalog.ts`, `mcpService.ts`)

Копии беты `supervisor/src/{mcp,mcpShared,mcpCatalog}.ts` (user scope Claude Code: `claude mcp add-json -s user` / `remove` / `list`,
общий список с копией и шаблоном ключа `{{account-key}}`, каталог официального реестра) и поверх них `McpService` — то, что в бете
было обработчиками `wss.ts`: команды `cmd:mcp.*` (маршруты `SessionDriver.exec`, обоим уровням, право `admin` по таблице
протокола; хост объявляет возможность `mcp`; `PERIMETER_MCP=0` или без аккаунтов — команды отвечают `UNSUPPORTED`).
Аккаунты v2: «default» — аккаунт службы (папка — `CLAUDE_CONFIG_DIR` процесса хоста, иначе `~/.claude.json`; окружение — env
процесса + блок env из settings.json общей папки), записи реестра — env-файл (со своей `CLAUDE_CONFIG_DIR` — своя цель, без неё —
цель службы; подписка без входа — не цель, `all` — и она). Цели группируются по файлу настроек, как в бете.

| команда | ответ | коды |
|---|---|---|
| `cmd:mcp.list { profile }` | `{ servers: [{ name, transport, target, status, statusText, scope, headerNames?, envNames? }] }` — `claude mcp list` проверяет каждый сервер (до минуты); секреты клиенту не уходят — только имена | `UNKNOWN_PROFILE`, `MCP_FAILED` |
| `cmd:mcp.add { profile, name, config }` / `cmd:mcp.remove { profile, name }` | `{ servers }`; метка `{{account-key}}` в заголовках/переменных подставляется ключом аккаунта (HTTP — только серверам домена шлюза, команде — шлюзу `keyHost`) | `MCP_FAILED` (слова Claude Code без значений секретов), `UNKNOWN_PROFILE` |
| `cmd:mcp.shared { check? }` | `{ targets: [{ id, profiles }], servers: [{ …, accountKey, stored, on: { <цель>: { status, statusText } } }], other, presets? }` — без проверки статусы «unknown»; набор z.ai предлагается, пока каких-то серверов нет ни в копии, ни у кого | — |
| `cmd:mcp.toggle { profile, name, on }` | `{}` — включение из копии (`ensureStored`: снять с первого аккаунта, у кого есть — ключ аккаунта в шаблон), выключение — `claude mcp remove`, копия остаётся | `UNKNOWN_PROFILE`, `MCP_FAILED` |
| `cmd:mcp.shared.add { name, config, profiles? }` / `cmd:mcp.shared.remove { name }` | `{ results: [{ profile, ok, error? }] }` — всем целям (или перечисленным); remove — у кого был, копия убирается, когда у всех удалось | `MCP_FAILED` |
| `cmd:mcp.preset { preset: 'zai' }` | `{ added, results }` — недостающие серверы набора всем (у аккаунта z.ai — его собственный ключ, у остальных — ключ, с которым поставили) | `MCP_FAILED` |
| `cmd:mcp.catalog.search { query }` | `{ entries, skipped }` — реестр, два запроса, кэш 10 мин; `has` (npx/uvx/docker на машине хоста) помечает варианты `missing` | `CATALOG_FAILED` |
| `cmd:mcp.login.start { profile, name, width, height }` | `{ loginId, url?, rbId? }` → `event:profile.login` (LoginManager аккаунтов: `claude mcp login <имя> --no-browser`, вкладка браузера на сервере, проверка — по `mcp list`: сервер `connected`) | `UNKNOWN_PROFILE`, `LOGIN_FAILED` |

Крючки аккаунтов (`ProfileService.mcp`): новый аккаунт (`profile.add`, вход новым аккаунтом) получает общие серверы — все, что
включён хоть у одного другого (`syncSharedMcp`, фон), затем по шаблону `zai` — стандартный набор; смена ключа
(`profile.update { apiKey }`) → `rekeyMcp`: старый ключ в копиях общего списка сразу, в папках других аккаунтов — фоном
(`remove` + `add-json`, аккаунт, чей собственный старый ключ, не трогаем; в журнале — только имена). Изменилось — `event:mcp`
всем клиентам (`ProfileService.broadcast` → `host.broadcast`): кадр несёт `profile?`/`name?`, список клиент перечитывает.
Хаб ждёт медленные команды дольше (`hub/src/hostlink.ts · SLOW_COMMANDS_MS`, таймауты беты). Делегирование: `DelegateDeps.mcpNamesOf`
← `McpService.names(profile)` — воркеру на другом аккаунте tool_result перечисляет недостающие серверы родителя со ссылкой
`SETTINGS_MCP_LINK` (как в бете).

- **Проверки**: `mcp.spec.ts` (5 — разбор list, сведения без секретов, проверка конфига, add-json, папка службы),
  `mcpShared.spec.ts` (6), `mcpCatalog.spec.ts` (18) — копии беты; `mcpService.spec.ts` (12 — без сокетов: add/list/remove и
  «default», цели и подписка без входа, общий список и toggle, «всем» + новый аккаунт получает общие, набор z.ai, смена ключа,
  изоляция чужих ключей, каталог, вход OAuth на поддельном Claude Code); `mcp-driver.spec.ts` (3 — сокеты и настоящий хаб:
  уровни 2 и 1, `event:mcp` обоим, секреты не клиенту, UNSUPPORTED без сервиса, предупреждение делегирования).
- **Живая проверка** (`scripts/e2e-mcp.ts`, двумя процессами, настоящий Claude Code, шлюз подставной): хост объявил `mcp`;
  add/list/toggle/shared/remove уровнем 2 и list/preset уровнем 1; набор z.ai настоящим CLI у аккаунта z.ai; смена ключа →
  копии и папка с новым ключом (фон); каталог — настоящий реестр (24 записи); SIGTERM — вышел сам (17 проверок).
- **Чего нет из беты**: переезда пакета с `mcpShared` (`migrate.*` — ЭП-9); hello хаба возможностей `mcp` не знает до
  подключения хоста (как `accounts`).

## Пул тёплых процессов — паритет с бетой (этап 3.5, ЭП-6; `pool.ts`)

Копия `supervisor/src/pool.ts` (`PrewarmPool`, `ProfilePools`, `poolProfiles`), адаптированная к хосту: SDK `prewarm` /
`SpareProcess` (перепродажа из `@perimeter/engine`, АДР 002). По аккаунту греем N процессов заранее; новая Claude-сессия
забирает тёплый (`claim`) — init без старта процесса. Замер 21.12 на машине разработки (`scripts/e2e-pool.ts`, настоящий
Claude Code, шлюз подставной): от `cmd:session.new` до готовой сессии холодно ~305–325 мс → тёпло ~70–85 мс (4–5×);
на VPS холодный старт — секунды, выигрыш больше.

**Что где фиксируется.** На prewarm — то же, что холодный путь (`claudeLaunch` → `sdkOptions`, tasks.ts / engine): окружение
аккаунта (своя — без кредов службы), `TASK_TOOLS`, спрятанные нативные субагенты, режим размышлений, оверлей общей
`settings.json` (файл `launch/pool-<имя>.json`), путь к CLI, флаги стрима; `canUseTool` спэра — переходник, привязывается
к хукам движка в момент claim. На claim — параметры сессии из того же `claudeLaunch`: cwd, модель (по умолчанию —
аккаунта), режим разрешений, оверлей настроек (усилие, ultracode, лимит ответа).

**Холодно, как в бете** (`LaunchPool.take` → null, драйвер не зовёт пул): возобновление (wake/respawn с `claudeSessionId`
— claim не умеет resume; тёплый начал бы новую сессию без истории), окно компакта (своё или аккаунта — Claude Code берёт
его только при старте процесса), `bypassPermissions` (нужен `allowDangerouslySkipPermissions` на prewarm), родитель с
инструментом делегирования (in-process MCP фиксируется на prewarm, claim его не переустанавливает), воркер без ветки
(`read-only` — контракт холодной фабрики; в бета-пуле воркер брал тёплый слот без read-only — не повторяем).
**Внимание: в v2 делегирование включено по умолчанию для всех аккаунтов (в бете — выключено), поэтому при умолчаниях
каждая новая сессия — родитель с MCP и стартует холодно; тёплый путь для обычных сессий виден с `PERIMETER_DELEGATE=0`
или `delegate: false` у аккаунта.** Дальше — prewarm с сервером делегирования, чей `callerId` читается при вызове (в
`delegateTool` он читается в момент вызова — объект с геттером подошёл бы), и `setMcpPermissionModeOverride` на claim.

**Отказ claim** (нет папки, настройки проекта задают env/модель, режим не берётся, спэр умер) — SDK велит стартовать
`query()`: сессия стартует холодной фабрикой того же seed, реплики не теряются — вход движка уходит процессу через врата
(`AsyncQueue`), которые открываются только после принятого claim. `option_not_applied` (модель не принята, сессия идёт) —
сессия остаётся на спэре. Стоп во время claim — ждущие развязываются сразу, ничего не поднимается.

| переменная | по умолчанию | что значит |
|---|---|---|
| `PERIMETER_POOL_SIZE` | `0` (выкл) | тёплых процессов аккаунта службы; на VPS рекомендуем 1–2, каждый ~250 МБ |
| `PERIMETER_POOL_PROFILE_SIZE` | `1` | тёплых процессов на профиль (независимо от `POOL_SIZE`, как в бете) |
| `PERIMETER_POOL_PROFILES` | аккаунт службы | `all` — все из `profiles.json` (и добавленные позже: `profile.add` → слот), или список через запятую |
| `PERIMETER_POOL_MIN_FREE_MB` | `300` | liveLimits (будим заранее — держим в узде): свободно меньше — не греем, повтор через 30 с; сессии тем временем стартуют холодно |

`reset` слота профиля (`ProfileService` → мост `resetWarm`): смена ключа (`profile.update { apiKey }`), инструментов
(`tasks` / `nativeAgents` — фиксируются на старте процесса), `profile.add` (завести, если спецификация покрывает),
`profile.remove` (убрать). Имя, модель, лимит ответа, ultracode, окно — слот живёт (claim или холодный путь).
Остановка хоста гасит пул. Умерший запаркованный — заменяется; `prewarm` недоступен (старый CLI без `--await-claim`) —
одна строка журнала, новые сессии холодно, без горячего цикла.

**Сводка** `pool { warm, target }` (добавки по правилам §2): хост → хаб в `host.attach.pool` и записью `host.pool`
(изменилось); хаб отдаёт в `event:hello` уровня 1 (как бета) и в ack hello уровня 2; `cmd:sys.stats` хоста дополняет
`pool` (свежее). Пульт: «Настройки → Общие» — маленькая строка «Пул тёплых процессов: 1 из 2 готово» под сервером
(из ack hello, дальше `cmd:sys.stats` раз в 10 с, пока страница открыта); страницы статуса (ЭП-10) пока нет.

```ts
// host-main.ts
const pool = launchPool({ launch, profiles, size: Number(env['PERIMETER_POOL_SIZE'] ?? 0), profileSize: Number(env['PERIMETER_POOL_PROFILE_SIZE'] ?? 1), profileSpec: env['PERIMETER_POOL_PROFILES'], freeMem: freemem, minFreeBytes: 300 * 2 ** 20, log: console.log });
const { host, driver } = await startEngineHost({ …, driver: { …, pool } }); pool?.fill();
```

- **Проверки**: `pool.spec.ts` (22 — копия спеки беты: дозаправка, отказ prewarm, stop, canUseTool спэра, close забранного,
  дефолты claim, пул по аккаунтам, reset, `poolProfiles`; новое: оверлей claim (усилие/ultracode/лимит), памяти мало — не
  греем и пробуем позже, наблюдатель warm/target, врата и холодный fallback при отказе claim, `option_not_applied`, стоп во
  время claim, `launchPool` поверх claudeLaunch — host-level опции на prewarm, параметры сессии в claim, resume/окно/bypass —
  холодно, профили all/список); `pool-driver.spec.ts` (8 — сокеты, настоящий хаб, подставные пул и фабрика: тёплый слот
  при `session.new`, холодная фабрика не звалась, пула нет — холодно и без поля pool, пул опустел — холодно, `pool` в ack
  hello / `event:hello` уровня 1 / `cmd:sys.stats`, `host.pool` обновляет, родитель с делегированием и воркер без ветки —
  холодно, wake с историей — холодно, остывшая без `claudeSessionId` — тёплый слот, `profile.update/add/remove` → reset,
  stop гасит); `hub/src/hostlink.spec.ts` (2 — `host.attach.pool`/`host.pool` → hello уровней 1 и 2, обрыв канала — поля
  нет); `protocol/src/{host-link,frames.v2}.spec.ts` (кадры и ack с pool); пульт: `client.spec.ts` (pool из ack),
  `lib/panels.spec.ts` (`parseSysStats` с pool), `views/liveMode.spec.tsx` («Общие» — строка пула).
- **Живая проверка** (`scripts/e2e-pool.ts`, двумя процессами, настоящий Claude Code, шлюз подставной, два прохода — база
  `POOL_SIZE=0` и пул): хост поднял тёплые (строки `[pool] … тёплый процесс готов`: аккаунт службы и профиль zai из
  `POOL_PROFILES=all`), `pool {warm: 2, target: 2}` в ack hello и `cmd:sys.stats`; слот забран — следующая холодно (~314 мс),
  после дозаправки — тёпло (~71 мс); окно компакта — холодно; `profile.update { tasks: false }` → слот zai пересоздан.
- **Не перенесено из беты** (`liveLimits.ts` / `manager.ts`): лимит живых процессов при wake (`maxLive` по памяти машины,
`makeRoom` — гашение давно не тронутых простаивающих), `wakeIdleMs` (разбуженная без хода гасится раньше), `minFreeBytes`
при wake. В v2 теплота по памяти (`warmth.ts`), wake без лимита — как было до пула; пул ограничен размером и свободной
памятью (`PERIMETER_POOL_MIN_FREE_MB`).

## Мелкое от беты — паритет с бетой (этап 3.5, ЭП-7; `serverKeys.ts`, `envProbe.ts`, `dockerEnv.ts`, `transcript.ts`)

Шесть команд беты, которых хост v2 не знал (хаб отвечал `UNSUPPORTED`), — маршруты драйвера обоим уровням; формы и коды —
`supervisor/src/wss.ts`, чтобы старое окно (уровень 1) на хабе v2 работало без переделок. Права — как в протоколе
(`rightFor`: `keys.*` — admin, `env.probe` / `transcript.image` / `session.runtime` — read, `session.fork` / `archive` — write).
Хаб не менялся, кроме таймаутов медленным командам (`hostlink.ts · SLOW_COMMANDS_MS`: `env.probe` 60 с, `keys.check` 45 с,
`transcript.image` 120 с — клиент ждёт их столько же).

| команда | что делает хост | ответ / коды |
|---|---|---|
| `cmd:keys.list` | `~/.ssh` пользователя службы (`homedir()` процесса хоста): только `*.pub` с ключом; метка `github` — у того, что ssh возьмёт (`ssh -G github.com`) и у кого есть приватная часть; первым — он | `{ keys: SshKeyInfo[] }` |
| `cmd:keys.create` | `ssh-keygen -t ed25519 -N '' -C perimeter@<хост>`: `id_ed25519`, занят — `id_ed25519_perimeter`; каталог 0700 | `{ key }`; любая ошибка — `KEYS_FAILED` |
| `cmd:keys.check` | github.com нет в known_hosts — дописываем опубликованные ключи хоста (`GITHUB_HOST_KEYS`, не вслепую), `ssh -T -o BatchMode=yes -o StrictHostKeyChecking=yes git@github.com` | `{ ok, login?, message, hostKeysAdded }`; `KEYS_FAILED` |
| `cmd:session.fork` | новая сессия «форк · <имя>» с полями источника (папка, модель, режим, аккаунт, усилие, ultracode, окно, проект), `forkOf` = `claudeSessionId` источника, без своего id; поднимается сразу — `forkFactory` (host-main: `sdkFactory({ …launch(seed), resume: seed.forkOf, forkSession: true })`); новый `claudeSessionId` приходит с `system/init` | `{ sessionId }`; `FORK_IMPOSSIBLE` — сессии нет, у неё ещё нет `claudeSessionId`, нет `forkFactory`, харнес не Claude |
| `cmd:session.archive` | флаг `archived` в реестре, процесс не трогаем; вернуть из архива = отменить несостоявшийся переезд (`movedTo` уходит) | `{ session }` (как бета; уровень 2 — ещё и `event:session.updated` записью `m`); `SESSION_NOT_FOUND` |
| `cmd:transcript.image` | транскрипт профиля сессии (`transcriptPath(<CLAUDE_CONFIG_DIR аккаунта>, cwd, claudeSessionId)`) построчно до записи с `tool_use_id` — картинка результата инструмента (`tool_result.content[].source.base64` или дубль `toolUseResult.file.base64`) | `{ src }` data URL; нет истории / картинки — `{}`; чужая — `SESSION_NOT_FOUND` |
| `cmd:env.probe` | программы машины хоста (`claude --version` — тот же бинарь, что вход, `git`, `ssh -V`, `python3`, `gcc`/`make` (Linux), `docker --version` + `docker info` по сокету rootless, `chromium --version`, Xvfb в PATH, node-pty), ресурсы (`os`), `live { count, max }` — живые процессы сессий драйвера, лимита в v2 нет (`max: null`) | `EnvProbe` (`protocol/env.ts`); ошибка — `PROBE_FAILED` |
| `cmd:session.runtime` | чем запущена сессия — те же правила, что `claudeLaunch`: модель (сессия → запись аккаунта), окно автокомпакта (сессия → аккаунт → решает Claude Code), лимит ответа по усилию (`outputTokensFor`, xhigh и выше — `high`), размышления (`thinkingOption`: adaptive/summarized по `PERIMETER_THINKING_DISPLAY`), усилие (`null` — по умолчанию; в v2 у записи аккаунта нет `defaultEffort` беты), `ultracode` (включён **и** разрешён аккаунтом — `ProfileEnvs.ultracodeAllowed`), режим разрешений | `{ runtime: SessionRuntime }`; `SESSION_NOT_FOUND` |

Что важно знать:

- **Ключи — не в установщике.** Как в бете: ключ живёт в `~/.ssh` пользователя службы, установщик v2 ничего не делает;
  «С сервера» в настройках показывает открытые ключи, создаёт и проверяет вход в GitHub. Приватная часть хост не покидает
  (в ответах только `.pub`). Тесты подставляют `keys: { home, run }` (временная папка, фейк `ssh`/`ssh-keygen`).
- **Форк — холодно.** Тёплый слот пула форк не берёт (claim не умеет resume), как возобновление. Пока у форка нет своего
  `claudeSessionId` (процесс не дожил до `init`), остывшая возрождается снова форком (`forkOf` переживает рестарт хоста —
  `registry.ts`); с id — обычным resume. Codex/ACP-сессии не форкаются (`FORK_IMPOSSIBLE`): в бете такой форк ушёл бы
  в SDK с чужим id — не повторяем.
- **Запись `m` — слияние**, поэтому `publishSeed` шлёт необязательные поля, которых в seed больше нет, явно `undefined`
  (иначе после возврата из архива в сводке оставалось бы `archived` / `movedTo`; то же для сброшенных усилия и окна).
  Заодно поправлено (нашёл тест `session.runtime`): `cmd:session.settings { effort }` без поля `ultracode` сбрасывал
  ultracode сессии — теперь как в бете (`f.ultracode ?? cur.ultracode`).
- **Исходящий кадр хаба не ограничен** (проверено: `Conn.send` — только `JSON.stringify`; `BULKY_COMMANDS` — про входящие
  кадры до 16 МиБ; канал хост→хаб — `host.reply.data: unknown`, `maxPayload` ws-клиента хаба 100 МиБ по умолчанию;
  жёсткий порог 8 МиБ — лишь для буфера медленного клиента, разовый кадр не задевает). Картинка (`src`, base64) едет
  одним ack-кадром, как в бете; добавки не понадобились.
- Тексты подсказок пробы окружения — про v2 («обновляется вместе с хостом движков», «установщик Perimeter v2»), а не про
  supervisor'а беты; формы (`EnvTool`, `EnvProbe`) — те же.

```ts
// host-main.ts
driver: { …,
  forkFactory: (seed, extra) => { const opts = launch(seed, false, extra); return seed.forkOf === undefined ? sdkFactory(opts) : sdkFactory({ ...opts, resume: seed.forkOf, forkSession: true }); },
  // keys и probe — умолчания: ~/.ssh процесса хоста, настоящие ssh/ssh-keygen и программы машины (tests: keys: { home, run }, probe: { run, platform, has, pty, chromium, dockerHost })
}
```

- **Проверки**: `serverKeys.spec.ts` (5 — копия спеки беты: отпечаток как у `ssh-keygen -l`, список, создание, разбор
  ответа GitHub, known_hosts); `envProbe.spec.ts` (3 — копия: Linux-сервер с warn по Xvfb/docker, rootless docker,
  Windows без возможностей установщика); `transcript.spec.ts` (3 — `findToolResultImage`: блок в `tool_result` и дубль
  в `toolUseResult`, только `toolUseResult.file`, нет вызова / файла / картинки / битая строка — буквенная base64-заглушка);
  `parity-driver.spec.ts` (8 — сокеты, настоящий хаб, клиенты уровней 1 и 2, подставная фабрика: `keys.*` — пустой список
  без `~/.ssh`, создание `id_ed25519` → `id_ed25519_perimeter` → `KEYS_FAILED`, `keys.check` с дописанными ключами хоста и
  повторно без, приватная часть не в кадрах, ack проходит схему v1; `env.probe` — инструменты и `live.count` 0 → 1 → 0
  вокруг stop, `PROBE_FAILED`; `session.runtime` — аккаунт/свои/сброс/аккаунт службы/ultracode: false, чужая; `transcript.image`
  — до хода `{}`, после — `{ src }`, нет картинки — `{}`, чужая; `archive` — туда/обратно, `hello` уровня 1 с `archived`,
  `event:session.updated` уровню 2, export → возврат из архива снимает `movedTo`; `fork` — поля источника и `forkOf`,
  created обоим уровням, свой id из init, реестр на диске, отказы одним кодом (нет фабрики / нет истории / чужая / codex),
  пул: обычная берёт слот, форк — нет; форк без id после stop → wake — снова форком, с id — resume); `hub/src/hostlink.spec.ts`
  (+1 — таймауты трёх команд). Без маршрутов в драйвере все 8 драйверных — красные (`UNSUPPORTED`).
- **Не перенесено / не проверено**: `ensureDockerHost` (выставить `DOCKER_HOST` процессу — сессиям v2 никто не выставляет),
  `live.max` (лимит живых процессов беты), `defaultEffort` аккаунта; живой прогон с настоящим Claude Code (форк с
  настоящим `resume + forkSession`, `keys.check` против настоящего GitHub) — не делал, только подставные фабрики и фейки.

## Теплота по памяти (`warmth.ts`, `weight.ts`)

Принцип 6 (`scope-v1.md`): не по таймеру, а по памяти. Раз в `checkMs` (по умолчанию 30 с) хост смотрит на свободную
память; пока её меньше порога — гасит по одной спокойные сессии (`idle`, `interrupted`, `error`; занятые ходом,
карточкой, вопросом или сжатием не трогает никогда): только простоявшие не меньше N и тяжелее M, когда вес известен;
порядок — от тяжёлого к лёгкому, при равном весе — кто дольше простаивает, взвесить не удалось — за ними. Вес — RSS
процесса Claude Code: pid ищется по `claudeSessionId` в реестре самого CLI (`<CLAUDE_CONFIG_DIR>/sessions/<pid>.json`),
память — `/proc/<pid>/status` (не Linux — вес неизвестен, кандидат всё равно). Погашенная сессия — `dead` в реестре,
сообщение или wake поднимут по resume. Окно видит только значок подгрузки; подробный статус — страница настроек
(срез 4).

```ts
driver: { …, warmth: { idleMs: 600_000, minFreeBytes: 300 * 2 ** 20, minWeightBytes: 500 * 2 ** 20, freeMem: freeBytes, weightOf: (c) => sessionWeight(c.claudeSessionId, configDir) } }
```

## Сколько живут сессии — настройки хоста (`serverSettings.ts`, 22.12)

Владелец: «на v1 нет всё ещё настройки сколько живут сессии, а очень бы хотелось» (принцип 6: «N и M — в настройках»).
Одна настройка на все сессии хоста, действует сразу и переживает рестарт. Хранилище — `HostServerSettingsStore`:
`<данные>/server.json` (0600, атомарно) `{ idleMs, warmIdleMs, warmMinFreeMb, warmHeavyMb }`, умолчания —
`hostSettingsFromEnv` (четыре переменные выше), файл важнее env, битый — умолчание и строка в журнал. На проводе — форма
protocol (`serverSettingsSchema`: `idleTimeoutMs` + `warm*`; бета знает только `idleTimeoutMs`), пересчёт — `toWire` /
`applyWire`. Драйверу — `SessionDriverOptions.serverSettings` (нет — в памяти из прежних `idleTimeoutMs` / `warmth`,
как раньше); `warmth` в опциях теперь обязателен только памятью и весом (`freeMem`, `weightOf`), N / порог / M берёт из
хранилища.

Маршруты драйвера — обоим уровням, как бета: `cmd:server.settings` → `{ settings }`; `cmd:server.settings.set` (переданные
поля, диапазон как в схеме — иначе `SCHEMA` словами) → применяется сразу: простои — `setIdleTimeoutMs` пересчитывает
таймеры **уже спокойных** сессий от момента, как они успокоились (`Live.idleSince`: укоротили, а сессия перестояла — гасится
сразу, не получая ещё один срок; удлинили — ждёт; 0 — никогда), N / порог / M — копия `WarmthOptions` в драйвере, которую
правит `applySettings`, а `armWarmth` читает перед каждым шагом проверки. Правка — записью `host.settings` хабу,
`host.attach` несёт `settings` при представлении; хост объявляет возможность `server.settings` (`features`). Права в
хабе: чтение — `read`, правка — `admin`. Журнал хоста: `[settings] sessions: stop idle process after …`.

Тесты: `serverSettings.spec.ts` (файл/env/0600/диапазон, форма файла ↔ провода), `serverSettings-driver.spec.ts` (сокеты,
настоящий хаб: уровни 2 и 1, файл, таймеры простоя на ходу, теплота на ходу, рестарт хоста, hello/ack/`host.settings`,
право admin). Пульт и стенд — `apps/web/README.md`, «Сколько живут сессии».

## Приёмка среза 1 и чего не хватает

«Рестарт хаба посреди хода ничего не обрывает» — проверена (`host.spec.ts`): хаб закрывается посреди хода, движок
(скриптованный) доходит до конца не перезапускаясь, события за простой доходят из буфера, клиент с курсором
получает догон, в журнале каждая запись по одному разу. С настоящим движком то же проверено 12.12 (`driver.spec.ts`, `scripts/e2e-driver.ts`, двумя процессами — `scripts/e2e-two-processes.ts`).
Не сделано: свои бандлы, релизный канал и установщик v2 (юниты — шаблоны из исходников), очередь реплик не пишется в реестр на диске (рестарт хоста теряет
ждущие реплики; сверки с транскриптом при старте нет), сессии без хоста в реестре хаба, Codex/ACP-харнесы в хосте
(их рантаймы остались в supervisor'е).
