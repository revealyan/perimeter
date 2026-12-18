# @perimeter/hub — хаб (срез 1)

Сеть, реестр, журнал ленты и проектор — половина supervisor'а v2, которая не держит движки (вторая — хост движков,
`packages/engine-host`): обновление и падение хаба не убивают сессии (`docs/design/v2/scope-v1.md` §2, срез 1).
Спецификация — `docs/design/v2/protocol-v2.md`.

**Состояние — срез 1, шаги 1–3, срез 2 «Доступ» и этап 2 «проекты — сервер», «перенос сессий — сервер»:** сервер уровня 2
на настоящих сокетах — рукопожатие, подписки, догон, снапшот, страницы, путь уровня 1 — канал к хосту движков
(`packages/engine-host`): реестр-зеркало, применение записей по номеру источника, подтверждения; вход снаружи по ключу
устройства, права, реестр на диске и спаривание по QR (13.12); проекты среды — `cmd:project.*`, `event:projects`,
`session.new { projectId }` (18.12, Э2-4); перенос сессий — кадры уходят хосту, тяжёлый кадр импорта одним куском
пропускается, проект по имени разрешается до хоста, возможность `session.transfer` объявляется от хоста (18.12, Э2-6).
Без хоста команды движка получает `dispatch`, которого дал владелец хаба.

## Состав

- `stream.ts` — `SessionStream`: арбитр `seq` (схема проверяется до выдачи номера), журнал на диске, проектор,
  подписки `live`/`watch`, батч дельт, догон из журнала без дельт, снапшот, страницы истории, куски элемента,
  пропуск дельт медленному клиенту (`gap`), полный поток уровню 1 (ринг 2000, перевыпуск карточек новым `seq`).
- `projector.ts` — поток событий v1 от движка → элементы ленты с версиями (`event:feed.item`): одна модель для всех
  харнесов. Печать и дописанный блок — один id; вызов инструмента — две версии; хунки правок считаются здесь.
- `hunks.ts` — хунки как `structuredPatch` SDK (Edit — дифф, Write — весь файл).
- `journal.ts` — `<данные>/feeds/<sessionId>.jsonl`: append, записи `e`/`u` с `iv` (id и версия элемента).
- `hub.ts` — `Hub`: протокол без сокетов. Рукопожатие уровней, маршрутизация команд (`cmd:session.subscribe`,
  `unsubscribe`, `snapshot.get`, `feed.page`, `feed.item`, `profile.list`, `session.list`, `ping`, `cmd:project.*`,
  `cmd:storage.set`), текущие факты после ack подписки, догон уровня 1, лимит подписок. Чужое (`cmd:message.send`,
  карточки, стоп, имя, панели, перенос сессий — `session.export*` / `session.import*`) — `dispatch` хоста; нет хоста —
  `err UNSUPPORTED`. До хоста хаб подставляет проект: `cmd:session.new { projectId }` и кадры импорта — по `projectId`
  или по имени `project` (`ProjectStore.byName`, как в бете: нет такого — `UNKNOWN_PROJECT`; без хранилища —
  `NOT_CONFIGURED`): путь проекта в `cwd` (если клиент не прислал) и дефолты недостающим полям. Тяжёлые кадры
  (`BULKY_COMMANDS`: `cmd:message.send` с картинками, `cmd:session.import` с транскриптом одним куском, `cmd:session.import.begin`
  с патчем правок) идут до `maxPayload` транспорта, остальные — до 256 КБ (`FRAME_TOO_LARGE`). Возможности хоста
  (`panels`, `rb`, `session.transfer`) приходят в `host.attach.features` и входят в `features` ack на hello
  (`Hub.hostFeaturesOf`). Реестр сессий (`summary`, `list`, `queue`, `lastSeq`) хабу даёт менеджер сессий, своего у хаба нет.
- `projects.ts` — `ProjectStore`: проекты среды (этап 2, Э2-4) — файл `<данные>/projects.json` того же формата, что у
  беты (`{ version: 1, projects: [{ id, name, path, profile?, model?, permissionMode? }], root? }`), 0600, атомарно;
  механика `cmd:project.*` и `cmd:storage.set` перенесена из беты без изменений (ответы и коды ошибок те же):
  список, новая запись с готовым путём, превью папки, создание (пустая / клон git / готовая), обзор, mkdir,
  переименование, удаление; корень хранилища — `PERIMETER_PROJECTS_ROOT`, иначе `~/projects`. git — через
  внедряемый `GitRunner`. Хаб слушает изменение списка (`listen`) и рассылает `event:projects`.
- `storage.ts` — git-помощники проектов (из `supervisor/src/storage.ts`): `realGit` (без запросов пароля), маскировка
  токенов в URL, проверка адреса, сведения о папке, план (create / clone / connect / conflict / missing),
  `ensureProjectDir`.
- `wss.ts` — `startHubServer`: WebSocket на `127.0.0.1`, Origin, вызов ключа устройства внешнему соединению,
  лимит кадра, backpressure, пульс.
- `devices.ts` — `DeviceRegistry` (реестр устройств: `<данные>/devices.json`, 0600, атомарно; отпечаток, публичный
  ключ, имя, права; `lastSeenAt` не чаще раза в 5 минут на диск) и `Pairing` (талоны спаривания: секрет ссылки, код
  сверки, TTL 5 минут, один `join` на талон). Спаривание — в памяти: не подтверждённый до рестарта талон умирает.
- `hostlink.ts` — сторона хаба в канале «хост ↔ хаб» (`packages/protocol/src/host-link.ts`): `HostLink`
  подключается к хосту сам, применяет записи потока по номеру источника (`x` в журнале), подтверждает, несёт
  команды хосту; `HostRegistry` — реестр-зеркало; `startHub` — хаб целиком. Запись `m` и список `attach` — в
  реестр-зеркало и клиентам (`Hub.sessionChanged`): новая сессия — `session.created` (в том числе импортированная
  хостом: остывшая, с `movedFrom`), изменение сведений — `session.updated` (и «переехала → …»/архив после экспорта),
  очередь — `session.queue`; запись `x` — сессия удалена: реестр, журнал, `session.deleted`. Возможности хоста из
  `host.attach.features` — в `features` ack на hello. Опция `projects` — хранилище проектов хаба.

## Как пользоваться

```ts
import { startHubServer } from '@perimeter/hub';

const server = await startHubServer({
  port: 8791, feedsDir: '<данные>/feeds', version: '0.4.0',
  registry,                                  // сводки, очереди, lastSeq — знает менеджер сессий
  dispatch: (frame, client) => engine(frame), // команды движка — хост; ответ {ok, data} | {ok:false, code, message}
  devOrigins: false,                         // стенд: пускать страницы с vite этой машины
  devices, pairing,                          // реестр устройств и спаривание (devices.ts); без них вход снаружи закрыт
  projects,                                  // хранилище проектов (ProjectStore, projects.ts); без него project.list пуст
  publicOrigin: 'https://периметр.домен',    // страницы с этого адреса за прокси входят по ключу; ссылка QR — с него
  onSeq: (sessionId, seq) => {},             // реестр запоминает lastSeq
});
server.hub.emit(sessionId, { type: 'event:session.state', state: 'working' }); // кадр потока от движка
server.hub.delta(sessionId, 'text', 'печать');
server.hub.user(sessionId, 'реплика человека', { clientTag });
```

## Что делает сервер (спецификация §3–§4, §7–§10, §12)

- **Рукопожатие.** `cmd:hello` с `proto: 2` → уровень 2: `event:hello` без списков, ack `{proto: 2, features}`.
  Без `proto` → уровень 1: `event:hello` со списками (очередь с base64), догон из ринга по `lastSeq` (не покрыл —
  `RESYNC_NEEDED`), карточки перевыпуском новым `seq`, ack `{features: ['ping', 'delegate-settings']}`. До hello
  команды молча игнорируются; незнакомые — тоже (как сервер v1).
- **Подписка.** ack → догон (`feed.sync start … feed.item … end`, без дельт) → текущие факты этому клиенту
  (`session.updated`, `session.queue` — картинки числом, висящие карточки с исходным `seq`).
- **Проекты (Э2-4).** Хаб исполняет сам — это не команды движка, без хоста работает. `cmd:project.list` →
  `{ projects }` (без хранилища — пусто); `cmd:project.new { name, path, profile?, model?, permissionMode? }` —
  запись с готовым путём (папки нет — создаётся); `cmd:project.inspect { source, slug? | path?, gitUrl? }` →
  `{ path, inStorage, exists, isDir, empty, git?, plan, reason? }`; `cmd:project.create { name, source: empty | git |
  existing, … }` → `{ project, action: created | cloned | connected, path }` (клон — до 10 минут); `cmd:project.scan`
  → `{ storage, projects, orphans }`; `cmd:project.mkdir { projectId }` → `{ project }`; `cmd:project.rename`,
  `cmd:project.delete { projectId }` → ack; `cmd:storage.set { root }` → `{ storage }`. Ошибки — как в бете:
  `UNKNOWN_PROJECT`, `PROJECT_EXISTS`, `PROJECT_PATH`, `STORAGE_PATH`, `GIT_URL`, `GIT_FAILED`, `UNKNOWN_PROFILE`
  (профиль дефолтов сверяется с аккаунтом сервера), без хранилища — `NOT_CONFIGURED`. Права — по таблице протокола
  (`list`, `inspect` — `read`; остальное — `write`; `storage.set` — `admin`), обоим уровням. Список изменился —
  `event:projects` (полный список, `seq: 0`) всем прошедшим рукопожатие; уровню 1 он незнаком (отбрасывает), поэтому
  старое окно берёт проекты из `event:hello` (`projects`, если не пуст; `storage`) и из ack — как с бетой.
  `cmd:session.new { projectId }`: хаб подставляет `cwd` проекта, если клиент не прислал, и дефолты проекта
  (`profile`, `model`, `permissionMode`) к незаданным полям; `projectId` остаётся в кадре — хост хранит его в реестре
  и сводке (`SessionSummaryV2.projectId`). Проекта нет — `UNKNOWN_PROJECT`, его папки нет — `CWD_NOT_FOUND` (до хоста).
  В приложении «Этот компьютер» задаёт `PERIMETER_PROJECTS_ROOT` как бета (`~/perimeter-projects`).
- **Доступ (§3.2–3.4).** Без Origin (`null`, `file://`, `app://`) и без метки прокси — локальный, доверие от
  транспорта, все права. Страница с localhost — только `devOrigins`. С меткой обратного прокси (`X-Perimeter-Via`,
  её ставит Caddy) — внешнее: Origin обязан быть равен `publicOrigin` (иначе `1008` до первой команды; адрес не задан —
  вход снаружи закрыт весь), дальше — только уровень 2 и только по ключу устройства: первый кадр сокета —
  `event:auth.challenge` (nonce на 60 с, один раз), `cmd:hello` с `auth: {device, nonce, alg: 'ES256', sig}` — подпись
  r‖s (или DER) публичным ключом устройства из реестра (`protocol/device.ts`). Любой отказ — `err UNAUTHORIZED` и `4401`;
  сокет без рукопожатия закрывается сам по истечении срока вызова. Права (`read`, `write`, `perm`, `admin`) — отказ
  `err UNAUTHORIZED` на команду, которой право не положено (`rightFor` в протоколе; чего в таблице нет — `admin`);
  отзыв — `4402` сразу и сверкой реестра на каждом кадре. С реестром хаб объявляет `device.auth`.
- **Спаривание.** `cmd:device.pair.start` (локальное соединение) → `{pairId, url, code, expiresAt}`: ссылка для QR
  `<publicOrigin>/pair#p=…&s=…` (секрет во фрагменте) и код сверки. Телефон: `cmd:device.pair.join` — единственная
  команда до hello — передаёт секрет и публичный ключ, один раз на талон, получает тот же код. Пульт видит
  `event:device.pair` (started / joined / confirmed / cancelled), владелец сверяет код и подтверждает:
  `cmd:device.pair.confirm {pairId, rights?}` → устройство в реестре с `read`, `write`, `perm` (`admin` не выдаётся —
  `UNSUPPORTED`). `cmd:device.list`, `cmd:device.revoke` (соединения устройства — `4402`), `cmd:device.pair.cancel`.
- **Лимиты.** Кадр тяжелее 256 КБ — `err FRAME_TOO_LARGE`; исключение — `cmd:message.send` с картинками (как в v1,
  до 16 МБ). Больше 32 подписок на соединение — `err LIMIT`. Поток битых кадров — `4404`.
- **Медленный и мёртвый клиент.** Буфер отправки > 1 МБ — дельты пропускаются (`gap`), > 8 МБ дольше 5 с — `4403`.
  Серверный пинг 20 с, нет pong 25 с — обрыв.

```
npm test packages/hub        # 15 тестов ядра + 16 на настоящих сокетах + 18 доступа (ключ, права, отзыв, спаривание) + 12 хранилища проектов + 9 проектов в хабе
npx tsx packages/hub/scripts/e2e-projects.ts  # два процесса из исходников (hub-main, host-main): проекты через ws — 19 проверок
npx tsx apps/web/scripts/pair-shot.mts   # со стороны пульта: церемония спаривания через настоящий прокси с TLS — 37 проверок
npx tsx packages/hub/scripts/e2e-pair.ts  # серверный CLI pair: ссылка и код из терминала, подтверждение, отзыв — 17 проверок
npx tsx packages/hub/scripts/e2e-install.ts  # установщик целиком (релиз, Node, npm ci, Caddy; без systemd) — 30 проверок, ~7 минут
```

## Сервер: установщик и команды (`deploy/v2/`)

Хаб и хост едут на сервер бандлами (`node deploy/v2/build.mjs`), ставит `perimeter-v2-server.sh` (одна команда с
сервера — `install.sh`; тег `v2.*` — релиз канала). У пользователя службы — `perimeter-v2`: `status`, `pair`
(первое устройство: `pair.ts` — QR и код сверки в терминале по ssh; ssh и есть доверенное соединение, как туннель),
`devices`, `revoke`, `update` (`update-main.ts` + `release-update.ts`: новейший пре-релиз, sha-256 по SHA256SUMS,
ждёт конца ходов), `rollback`, `autoupdate`. Подробности — `deploy/v2/README.md`.

## Решения

- Хост перезапущен при живом хабе: номера источника нового воплощения снова идут с 1 — счётчик «уже применённого»
  сбрасывается на новом `hostId` (иначе записи нового хоста молча пропускались до прежнего номера: поймано живым
  прогоном двух процессов; тест — `engine-host/src/driver.spec.ts`, «хост перезапущен, хаб жив»).

- Запись журнала несёт `iv` — иначе после рестарта элементы, рождённые печатью, получали бы другие id.
- Карточка разрешения на проводе — формой v2: чего не дал адаптер харнеса, хаб выводит сам (вид по инструменту,
  заголовок по вводу, `askedAt`); ввод тяжелее 32 КБ — превью с пометкой: кадр обязан влезть в 256 КБ. Уровень 1
  получает ту же карточку (добавки отбрасывает его схема).
- `event:hello` уровня 2 разбирается формой v2 (`eventHelloV2`, списки необязательные); от старого сервера списки
  разбираются как в v1.
- Из ринга уровня 1 приходит и карточка с её номером, и перевыпуск новым `seq` — как в 0.3.19 (окно снимает дубль
  по `requestId`).
- Подпись вызова — r‖s, а не DER, как стояло в черновике: так подписывает WebCrypto браузера и так записан ES256 в
  JOSE; DER сервер принимает тоже. Поймано по дороге (стенд живого режима): снапшот сессии без событий нёс
  `lastSeq: -1`, а схема снапшота требовала ≥ 0 — новорождённую сессию нельзя было открыть сразу после `session.new`;
  теперь −1 разрешён, как в ack подписки (тест в `hub.spec.ts` без правки красный).
- Локальному соединению вызов не нужен, повторный hello на нём — новое рукопожатие (как раньше); у внешнего одно
  рукопожатие на сокет: второй hello — `4401`.

## Чего пока нет

- Своих бандлов, релизного канала и установщика v2 (хаб как процесс — `scripts/hub-main.ts`, шаблон юнита —
  `deploy/v2/`), LRU по памяти. Настоящий движок в хосте и реестр хоста на диске есть с 12.12
  (`packages/engine-host`, `SessionDriver`, `FileSeedStore`). На пути уровня 1 нет `transcript.get` и панелей — они приходят с
  переносом ядра сессии.
- Лимита частоты команд на устройство и шага подтверждения `admin` (passkey, биометрия) — право `admin` спариванием
  не выдаётся. Изменение прав устройства — отзывом и новым спариванием. Талон спаривания в памяти: рестарт хаба
  обрывает не подтверждённое спаривание.
- Теста «медленный клиент на настоящем сокете»: мягкий порог проверен на ядре (`bufferedBytes` клиента), жёсткий —
  на фейке сокета (`tickConn`).
