# @perimeter/engine-host — хост движков (срез 1)

Половина supervisor'а v2, которая держит движки сессий. Хаб (`packages/hub`: сеть, реестр, журнал) — другой
процесс: обновление и падение хаба сессий не обрывают (`docs/design/v2/scope-v1.md` §2).

**Состояние — срез 1, шаги 4–7 (12.12):** в хосте настоящий движок — `SessionDriver` держит по `SessionEngine`
(`@perimeter/engine`) на сессию и исполняет команды клиентов; проверено на настоящем Claude Code через подставной
шлюз (`scripts/e2e-driver.ts`). Реестр хоста — на диске (`FileSeedStore`): после рестарта хоста сессии возвращаются
остывшими и возрождаются по `claudeSessionId`. Хост и хаб умеют идти отдельными процессами (`scripts/host-main.ts`,
`packages/hub/scripts/hub-main.ts`, шаблоны юнитов — `deploy/v2/`); проверено двумя настоящими процессами
(`scripts/e2e-two-processes.ts`). Теплота — по памяти (`warmth.ts`): при нехватке гасятся спокойные по старшинству,
занятые никогда. Своего релизного канала и установщика v2 ещё нет — юниты идут из исходников.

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
npm test packages/engine-host   # 30 тестов, на настоящих сокетах с настоящим хабом
npx tsx packages/engine-host/scripts/e2e-driver.ts            # живая проверка: настоящий Claude Code через подставной шлюз
npx tsx packages/engine-host/scripts/e2e-two-processes.ts     # то же двумя настоящими процессами: хост и хаб
```

## Два процесса

```bash
npx tsx packages/engine-host/scripts/host-main.ts   # канал на 127.0.0.1:8791, пароль — <данные>/host-token (создаёт)
npx tsx packages/hub/scripts/hub-main.ts            # клиенты на 127.0.0.1:8792, подключается к хосту сам
```

`PERIMETER_DATA` (по умолчанию `~/.perimeter-v2` — рядом с бетой, ей не мешает), `PERIMETER_HOST_PORT`,
`PERIMETER_HUB_PORT`, `PERIMETER_HOST_URL`, `PERIMETER_HOST_TOKEN_FILE`, `PERIMETER_IDLE_MS` (простой по таймеру,
по умолчанию выключен), `PERIMETER_WARM_IDLE_MS` / `PERIMETER_WARM_MIN_FREE_MB` / `PERIMETER_WARM_HEAVY_MB` (теплота:
N, порог свободной памяти, M). Пароль канала —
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

**Реестр на диске** (`registry.ts`): `<данные>/sessions.json`, `{ version: 1, sessions: [SessionSeed…] }`, права
0600, запись атомарная и с коалесценцией (200 мс; `flush()` — на остановке хоста). Пишется, когда меняются слова
хоста: создана, удалена, переименована, настройки, и когда из `system/init` пришёл `claudeSessionId`. Битый или не той
формы файл читается пустым и перезаписывается первым сохранением; записи без uuid и папки и чужие поля
отбрасываются. Это слова хоста — реестр хаба остаётся их зеркалом.

- **Поток.** Кадры движка — записи `e`, печать — `d`, реплика человека — `u` и сразу `q sent` (в занятой сессии —
  элемент «в очереди» и строка в сводке, «взята» — на конце хода), сведения — `m`: состояние (`event:session.state`
  кадром потока), имя, модель, усилие, очередь. Состояния выводятся из семантики кадров, как в менеджере беты
  (`session/manager.ts`): `initializing → idle ⇄ working → waiting_permission`, `interrupted`, `dead`.
- **Команды клиента** (хаб передаёт чужие ему команды хосту): `cmd:session.new`, `message.send`, `permission.respond`,
  `interrupt`, `session.settings` (модель, режим, усилие, окно; смена аккаунта — `UNSUPPORTED`), `session.context`,
  `session.wake` (`woken` | `alive`), `session.stop`, `session.rename`, `session.unqueue`, `session.delete`
  (запись `x`: хаб снимает сессию с реестра и убирает журнал). Остальное — `UNSUPPORTED`, чужая сессия —
  `SESSION_NOT_FOUND`, занятая — `SESSION_BUSY`.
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

## Приёмка среза 1 и чего не хватает

«Рестарт хаба посреди хода ничего не обрывает» — проверена (`host.spec.ts`): хаб закрывается посреди хода, движок
(скриптованный) доходит до конца не перезапускаясь, события за простой доходят из буфера, клиент с курсором
получает догон, в журнале каждая запись по одному разу. С настоящим движком то же проверено 12.12 (`driver.spec.ts`, `scripts/e2e-driver.ts`, двумя процессами — `scripts/e2e-two-processes.ts`).
Не сделано: свои бандлы, релизный канал и установщик v2 (юниты — шаблоны из исходников), профили аккаунтов в хосте
(сейчас аккаунт — окружение процесса), сверка взятия
реплик из очереди по транскрипту (очередь закрывается на конце хода — процесс, умерший сразу после итога хода,
не взяв реплику, её теряет), сессии без хоста в реестре хаба, Codex/ACP-харнесы в хосте (их рантаймы остались в
supervisor'е).
