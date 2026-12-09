# Стори харнесов: срезы 0, 1, 2 и 6

Проект — `docs/design/harness.md`; факты о Codex, Gemini и ACP — `research/` (имена методов и полей только
оттуда); формат — как `docs/stories-ux.md`: каждая стори — вертикаль protocol → supervisor → desktop, с тестами и
снимками. Кода здесь нет — только план.

Базовая линия 06.12.2026: a700f2a, `npm test` — 879 тестов в 107 файлах, зелёные; ни одна стори не начата.

## 0. Как читать

**Принятые развилки** (`harness.md` §19 — по рекомендациям, постановка этой задачи): Gemini — только через ACP;
свой ACP-агент — срез 6; своя лента — в срезе 0; шина — stdio MCP-сервер (срез 3, здесь не расписан); один
Gemini-аккаунт на среду; шаблон «z.ai для Codex» — делаем.

**Ограничение.** Настоящие `codex` и `gemini` на сервер не ставят — только установщик с релизом. Поэтому:

- срезы проверяются на поддельных. Поддельные бинарники — `packages/supervisor/scripts/fake-codex-app-server.mjs` и
  `fake-acp-agent.mjs`, как `fake-claude.mjs`; сценарий по слову в сообщении — как `scriptedFactory` в
  `demo-server.ts` («разреш», «вопрос», «ошибк», иначе обзор). На стенд подсунуть через `PERIMETER_CODEX_BIN` /
  `PERIMETER_GEMINI_BIN` — «node путь/к/скрипту», по образцу `PERIMETER_CLAUDE_BIN` (`resolveClaudeBin`,
  `accounts.ts:29`);
- на настоящих — отдельные задачи R0–R5 (§5), «на стенде во временной папке». В каждой стори написано, что на них
  остаётся.

**Правила для каждой стори.**

- В конце — зелёные `npm run typecheck` и `npm test`. Новые spec-файлы — под `packages/*/src/`,
  `apps/desktop/renderer/src/`, `apps/desktop/main/` (такой include у vitest).
- Протокол — только аддитивно: `PROTOCOL_VERSION` не трогаем; новые значения — в новых полях, не в старых enum
  (строгий enum в старом клиенте стоит целого `hello`).
- Новый кадр или команда — три места в `packages/protocol/src/frames.ts`: схема, `KNOWN_EVENT_TYPES` /
  `KNOWN_CMD_TYPES`, объединение. Менеджер проверяет каждый кадр по `EventSchema` до выдачи `seq` — кадра нет в
  схеме → `FRAME_SCHEMA`.
- Существующие файлы не переезжают: `session/sdk.ts`, `session/types.ts`, `pool.ts`, `transcript.ts`,
  `thinkingStore.ts`, `profiles.ts`, `accounts.ts`, `mcp.ts` остаются на месте (их импортируют тесты,
  `supervisor.ts`, `demo-server.ts`). Новое — в `harness/` и `feed/`:

```
packages/supervisor/src/
  harness/types.ts      HarnessEvent, HarnessSession, HarnessRuntime, HarnessCaps, PermissionAsk
  harness/caps.ts       способности: CLAUDE_CAPS, CODEX_CAPS, GEMINI_CAPS
  harness/registry.ts   реестр: id → способности, версия, installed
  harness/rpc.ts        общее ядро JSON-RPC по stdio (Codex и ACP)
  harness/claude/       input.ts, mapping.ts, adapter.ts
  harness/codex/        client.ts, runtime.ts, mapping.ts, models.ts, accounts.ts
  harness/acp/          client.ts, runtime.ts, mapping.ts, custom.ts
  harness/gemini/       специфика Gemini: режимы, модель, вход, --list-sessions, порог хранения
  feed/journal.ts, feed/items.ts
packages/supervisor/scripts/fake-codex-app-server.mjs, fake-acp-agent.mjs
```

**Порядок и параллельность.** Срез 0 — строго по порядку: H0.1 → H0.2 → H0.3 → H0.4. H1.1 не зависит ни от чего и
идёт параллельно со срезом 0. После H0.4 две дорожки идут рядом: Codex (H1.2 → H1.3, H1.4, H1.5, H1.6 → H1.7 → H1.8
→ H1.9, H1.10) и ACP/Gemini (H2.1 → H2.2 → H2.3, H2.4, H2.5 → H2.6, H2.7, H2.8, H2.9, H2.10). H2.2 ждёт H1.2 и
H2.5 ждёт H1.4 — общий шов рантайма в менеджере. Срез 6 — после H2.5. Три общих файла на две дорожки
(`frames.ts`, `components/SessionPickers.tsx`, `build-server.mjs`): кто второй — тот делает rebase.

**Стенд (проверено 06.12).**

```
# из apps/desktop:
npx vite dev --config renderer/vite.config.ts            # :5173
# из корня:
HOME=<временная папка> PERIMETER_PORT=8899 npx tsx packages/supervisor/scripts/demo-server.ts
SHOT_LS='{"perimeter:ws":"ws://127.0.0.1:8899","perimeter:ws-local":"ws://127.0.0.1:8899","perimeter:theme":"dark"}' \
  npx tsx packages/supervisor/scripts/ui-shot.ts http://localhost:5173 <сценарий.js> <снимок.png> 1440 900
```

- Светлая тема — `"perimeter:theme":"light"` (ключ `THEME_KEY` в `apps/desktop/renderer/src/lib/theme.ts`).
- `ui-shot` печатает `сценарий: {…}` — то, что вернул сценарий, — и снимает кадр **после** всего тела сценария:
  карточку снимать сценарием без клика по ней.
- `ui-shot` отказывается снимать прод `8790` (нужен `SHOT_ALLOW_PROD=1`) — стенд только против 8899.
- Демо-сервер каждый старт делает чистые данные во временную папку: «пережил рестарт» на демо не проверить — это
  тесты (`wss.spec.ts`).
- Останавливать по PID: `ss -ltnp | grep ":8899 "` (процесс называется `MainThread`).
- Эталоны «до» для среза 0: «обзор» (новая сессия → «Сделай обзор клиента» → ждать `idle` → вернуть снимок
  состояния) и «карточка» (→ «разреш: …» → ждать `waiting_permission` → вернуть подписи кнопок, без клика).
  Сравнение — по JSON из `сценарий:` плюс глазами на PNG. Нынешняя карточка: `[Y] Разрешить · [N] Отклонить · [A]
  Дальше не спрашивать (Bash)`.

## 1. Срез 0 — шов (4 стори)

Срез целиком — чистый рефакторинг: после каждой стори окно то же, кадры те же.

### H0.1. Золотой эталон движка и первый шов

**Пользователь получает.** Ничего видимого. Это страховка и самый первый шаг: длинный сценарий SDK-сообщений,
прогнанный через `SessionManager`, даёт ровно тот список кадров протокола, что записан сегодня, — до того, как
движок начнут разбирать. В рабочем коде меняется одна функция.

- **protocol:** без изменений.
- **supervisor:** новые `packages/supervisor/src/session/engine.golden.spec.ts` и фикстура `engine.golden.json`
  рядом (читается `readFileSync`). Сценарий — на фабрике-моке, как `managerWith` в `engine.spec.ts`. Две серии:
  (1) `system/init` → дельты текста и thinking → `assistant` с блоками text/thinking/tool_use → `canUseTool`
  (разрешить с `updatedPermissions`) → `user` с результатом инструмента → `stream_event` с `parent_tool_use_id`
  (ветка субагента) и её закрытие → `api_retry` → `status compacting` → `compact_boundary` → изложение сообщением
  от имени пользователя → `result` с `usage`; (2) второй ход: `canUseTool` → отказ → `interrupt()` → `result`.
  Перед сравнением `ts`, `sessionId` и `requestId` заменяются порядковыми (`requestId` — `randomUUID()`,
  `engine.ts:215`). `GOLDEN_UPDATE=1 npx vitest run <файл>` пишет фикстуру, обычный прогон сравнивает.
  Единственная правка прода: сборка `SdkUserInput` из `send()` (`engine.ts:115–134`) уезжает как есть в чистую
  функцию `toSdkUserInput(text, images)` — `packages/supervisor/src/harness/claude/input.ts`.
- **desktop:** без изменений.

**Тесты:** сам золотой тест. Новые `harness/claude/input.spec.ts`: текст; текст с картинками; полный data-URL →
свой `media_type`; чистый base64 → `image/png`; пустая картинка отброшена. Существующие 879 — без единой правки.

**Снимки:** код ведёт себя так же, но здесь снимаются эталоны «обзор» и «карточка» в обеих темах — критерий для
H0.2–H0.4. После правки — те же два сценария: JSON состояния совпал, глазами картинка та же.

**Задачи:**
- [ ] Поднять стенд, снять эталоны: «обзор» и «карточка», dark и light; сохранить JSON и PNG.
- [ ] Написать `engine.golden.spec.ts`: две серии сценария, нормализация `ts`/`sessionId`/`requestId`, режим записи.
- [ ] Записать `engine.golden.json` на нетронутом движке; глазами проверить все 12 видов кадров движка (кроме
      `event:error`): `session.init`, `stream.delta`, `message.assistant`, `message.user`, `permission.request`,
      `permission.result`, `turn.result`, `subagent.start/message/stop`, `api.retry`, `context.compact`.
- [ ] Вынести `toSdkUserInput` в `harness/claude/input.ts`, `engine.send()` зовёт её; написать `input.spec.ts`.
- [ ] `npm test` (879 без правок + золотой + новый spec), `npm run typecheck`.
- [ ] Стенд: два сценария, обе темы, сравнить с эталоном.

**Зависимости:** нет.

### H0.2. Нейтральный движок и адаптер Claude

**Пользователь получает.** То же окно и то же поведение — ничего видимого не меняется. Но движок сессии перестаёт
знать про Agent SDK: он ест нейтральные события `HarnessEvent`, а маппинг SDK уехал в адаптер Claude. Это шов, в
который дальше вставляют Codex и ACP, не трогая движок.

- **protocol:** без изменений.
- **supervisor:** новые `packages/supervisor/src/harness/types.ts` (`HarnessEvent`, `HarnessSession`,
  `PermissionAsk`; типы `HarnessCaps` и `HarnessRuntime` — только типы), `harness/claude/mapping.ts` (чистые
  функции `SdkMsg → HarnessEvent[]`), `harness/claude/adapter.ts` (`wrapQuery`: оборачивает `QueryLike` и хуки
  движка в `HarnessSession`; `send` — через `toSdkUserInput`). `session/engine.ts` сохраняет публичный API
  (`EngineOptions.factory`, `send`, `respondPermission`, `setModel`, `setPermissionMode`, `applyFlags`, `context`,
  `interrupt`, `stop`) и читает только `HarnessSession.events`: карточки с таймаутом и отменой, флаг прерывания,
  сжатие, `onThinking`/`onRateLimit`/`onReady` — как сегодня. Контракт — §5 с уточнениями приложения А.
- **desktop:** без изменений.

**Тесты:** 879 зелёные без единой правки (ни утверждений, ни импортов) + золотой H0.1 зелёный. Новые:
`harness/claude/mapping.spec.ts` (таблица: каждый вид `SdkMsg` → события), `harness/claude/adapter.spec.ts`
(`respondPermission` снимает промис и отвечает `PermissionResult` как `toSdkPermission`, `session/sdk.ts:15`;
`interrupt`; `close`).

**Снимки:** «обзор» и «карточка разрешения» в обеих темах — JSON состояния совпал с эталоном H0.1, глазами картинка
та же.

**Задачи:**
- [ ] `harness/types.ts`: типы по §5 + приложение А.
- [ ] `harness/claude/mapping.ts`: перенести `handleInit/Assistant/User/StreamEvent/Result/Retry/Status/CompactBoundary`
      и нормализацию блоков (`normalizeBlock`, `extractToolResult` — `engine.ts:506,519`; `cleanCompactSummary`,
      `userContentText` — уже в `compactSummary.ts`) как чистые функции; состояние стрима (`streamThinking`,
      `openSubagents`, `awaitSummary`, `compacting`) — в объект состояния адаптера.
- [ ] `harness/claude/adapter.ts`: `wrapQuery` — события, `send`, `interrupt`, `respondPermission`, `ready`
      (`initializationResult`), `applyFlags`, `context`.
- [ ] `session/engine.ts`: заменить `handle*` циклом по `HarnessEvent`; карточки, таймаут, отмена, `stop` — прежние.
- [ ] Новые spec; `npm test` (879 без правок, золотой), `npm run typecheck`.
- [ ] Стенд: два сценария, обе темы, сравнить с эталоном.

**Зависимости:** H0.1.

### H0.3. Способности с сервера: `hello.harnesses` и поле `harness`

**Пользователь получает.** Пока ничего видимого: Claude один. Но окно больше не решает «что умеет провайдер» по
зашитой таблице — способности приходят с сервера, и у сессии появляется поле `harness` («кто крутит»). Старый
клиент с новым supervisor и новый клиент со старым работают как раньше.

- **protocol** (`packages/protocol/src/frames.ts`): `harnessCapsSchema` — все поля §5 необязательные (неизвестные
  ключи zod отбрасывает); `harnessInfoSchema {id, name, version?, installed, detail?, caps}`; `eventHello` +
  `harnesses?`; `sessionSummary` + `harness?` (`provider` не трогаем: новые значения — только здесь);
  `eventSessionInit` + `harness?`; `cmd:session.new` + `harness?` (для тестов и демо; окно харнес не шлёт — он
  выводится из аккаунта); новая `cmd:harness.probe {harness?}` → ack `{harnesses}`.
- **supervisor:** `harness/caps.ts` — `CLAUDE_CAPS` по нынешнему поведению (`topology: 'process-per-session'`,
  `queue: 'cli'`, `permissions: 'cards'`, `permissionOptions`, `questions`, `modes: 'claude'`,
  `compactTrigger: 'message'`, `turnDiff: false`, `childThreads: false`, `rulesFiles: ['CLAUDE.md']`, …),
  `CODEX_CAPS` и `GEMINI_CAPS` по разборам (до срезов 1–2 `installed: false`; уточняет каждая следующая сторя).
  `harness/registry.ts`: `list()` → `hello.harnesses`; версия Claude — как в `envProbe.ts`; `PERIMETER_CODEX_BIN` /
  `PERIMETER_GEMINI_BIN` — по образцу `resolveClaudeBin`; бинарника нет → `installed: false`. Реестр сессий:
  `harness?` в `SessionInfo` и `SavedSession` (`session/manager.ts`), `state-store.ts` читает `harness`
  (`OPTIONAL_STRINGS`), `publicSession` (`wss.ts`) отдаёт `harness` в `sessionSummary`. `cmd:session.new
  {harness}` с незнакомым или неустановленным харнесом → err `HARNESS_UNAVAILABLE`.
- **desktop:** `apps/desktop/renderer/src/supervisor.ts` хранит `hello.harnesses`, `SessionView.harness?`;
  `lib/providers.ts`: новая `harnessOf(session, harnesses)` — способности из `hello.harnesses`, нет — запасная
  `PROVIDERS`; `providerOf`, `has`, `ProviderSlot` без изменений. Три места, где спрашивают провайдера
  (`components/PanelTabs.tsx:173`, `lib/providerSlot.tsx`, клиентский `supervisor.ts:1702`), переходят на
  `harnessOf`.

**Тесты:** `packages/protocol/src/frames.spec.ts` — `hello` с `harnesses` и без разбирается, неизвестные ключи
способностей отбрасываются, `sessionSummary` с `harness: 'gemini'` проходит, а с `provider: 'gemini'`
отвергается; `wss.spec.ts` — в `hello` есть `harnesses`, `cmd:session.new {harness: 'codex'}` →
`HARNESS_UNAVAILABLE`, `cmd:harness.probe`; `state-store.spec.ts` — `harness` переживает запись/чтение;
`lib/providers.spec.ts` и клиентский spec — способности с сервера важнее таблицы, старый supervisor без
`harnesses` → таблица.

**Снимки:** «Контекст» (правая панель) и «Инструменты» в обеих темах — без изменений против эталона.

**Задачи:**
- [ ] protocol: схемы `harnesses` / `harness`, `cmd:harness.probe`; тесты `frames.spec.ts`.
- [ ] `harness/caps.ts`, `harness/registry.ts` (версия, `installed`, запасной бинарник из переменных окружения).
- [ ] Реестр: `harness?` в `SessionInfo`/`SavedSession`, чтение в `state-store.ts`, отдача в `publicSession`.
- [ ] `wss.ts`: `hello.harnesses`, `cmd:harness.probe`, `HARNESS_UNAVAILABLE`; тесты `wss.spec.ts`.
- [ ] desktop: клиент хранит `harnesses`; `harnessOf`; три места на неё; тесты.
- [ ] `npm test`, `npm run typecheck`; снимки-эталоны.

**Зависимости:** H0.2.

**Решено попутно** (бэклог, «состояния `error` и `waiting_input` объявлены, но не ставятся»): остаётся как сегодня —
упавший ход даёт `idle` с карточкой ошибки в ленте, вопрос агента — `waiting_permission`. Вопросы Codex и Gemini
едут тем же путём (H1.3, H2.4), отдельных состояний не появляется.

### H0.4. Свой журнал ленты

**Пользователь получает.** Для Claude — ничего видимого. Появляется то, без чего Codex и Gemini не смогут показать
ленту после обрыва или при открытии старой сессии: supervisor сам пишет журнал событий каждой сессии
(`~/.perimeter/feeds/<sessionId>.jsonl`) и умеет собирать из него ленту для `transcript.get`.

- **protocol:** без изменений — `cmd:transcript.get` отвечает прежним `{sessionId, items, lastSeq}`.
- **supervisor:** `feed/journal.ts` — запись в точке ринга (`onManagerEvent`, `wss.ts:379`): всё, что попадает в
  ринг с `sessionId`, кроме дельт, терминала и браузера (фильтр как в `manager.ts:739`) и кроме
  `event:permission.request` (висящие карточки приходят в `hello` заново — `sendPendingPermissions`). Сброс на
  диск — тем же хуком, что персист реестра (`setPersistHook`, 200 мс). Картинки в результатах вырезаются
  (`stripImages`, `transcript.ts:357`), полезность больше 256 КБ обрезается с пометкой. Реплики человека движок
  не эмитит (`engine.ts:418`) — журнал получает их отдельной записью из `manager.send()` (`manager.ts:549`,
  новый хук; `internal`-реплики делегирования — тоже). `feed/items.ts` — журнал → `TranscriptItem[]` тех же
  видов, что `readTranscriptItems` (`user`, `text`, `thinking`, `tool-use`, `tool-result`, `compact`).
  `cmd:transcript.get` (`wss.ts:1441`): у сессии с `harness ≠ claude` — журнал плюс хвост ринга после последнего
  `seq` журнала; у Claude — как сегодня, по транскрипту. `cmd:session.delete` удаляет файл журнала.
- **desktop:** без изменений.

**Тесты:** `feed/journal.spec.ts` (фильтр, вырезание картинок, обрезка, чтение, стык «журнал → ринг» без дублей и
дыр), `feed/items.spec.ts`; `wss.spec.ts` — сессия-заглушка с `harness: 'codex'` на фабрике-моке: кадры → новый
`WssServer` на том же реестре с `ringCapacity: 5` → `hello` со старым `lastSeq` → `RESYNC_NEEDED` →
`transcript.get` отдаёт предметы, совпадающие с тем, что видел первый клиент (кроме дельт); сессия Claude —
прежний путь. e2e на поддельном не нужен — поддельных ещё нет.

**Снимки:** «обзор» и «карточка» в обеих темах — как эталон. Переживание рестарта — тестом (демо стартует с чистыми
данными).

**Задачи:**
- [ ] `feed/journal.ts`: фильтр кадров, буфер, сброс рядом с персистом реестра, вырезание картинок и обрезка.
- [ ] Хук менеджера на реплики человека (`send()`, `flushQueue`): запись `{type: 'user', text, images, ts, internal?}`.
- [ ] `feed/items.ts`: журнал → предметы ленты.
- [ ] `wss.ts`: чтение журнала в `cmd:transcript.get` для `harness ≠ claude`; удаление в `cmd:session.delete`.
- [ ] Тесты `feed/*.spec.ts` и сценарий ресинка в `wss.spec.ts`.
- [ ] `npm test`, `npm run typecheck`; снимки-эталоны.

**Зависимости:** H0.3.

## 2. Срез 1 — Codex (10 стори)

Все стори, кроме H1.9, проверяются на поддельном `codex app-server`. Строка «на настоящий бинарник» — что
уточняется в задачах R (§5) и потом правится в этой стори.

### H1.1. Клиент `codex app-server` и поддельный app-server

**Пользователь получает.** Ничего видимого — фундамент Codex: клиент JSON-RPC по stdio и поддельный
`codex app-server`, на котором проверяются все следующие стори без установки настоящего бинарника.

- **protocol:** без изменений.
- **supervisor:** `harness/rpc.ts` — общее ядро JSON-RPC по stdio для Codex и ACP: процесс, JSONL (строка —
  сообщение), корреляция `id`, уведомления, запросы сервера → клиенту (реестр обработчиков по методу), таймауты,
  смерть процесса → все ожидающие отвергаются (`dead`), stderr — строками в `onStderr`, чужая строка пропускается;
  заголовок `jsonrpc` необязателен (Codex его опускает, ACP — нет). `harness/codex/client.ts`: запуск
  `codex app-server` (бинарь — `PERIMETER_CODEX_BIN` или `@openai/codex-<os>-<arch>` из зависимостей), env
  `CODEX_HOME`; рукопожатие `initialize {clientInfo {name: 'perimeter', version}, capabilities: {experimentalApi:
  true}}` → ответ, затем уведомление `initialized`; до него любой запрос — ошибка.
- **scripts:** `packages/supervisor/scripts/fake-codex-app-server.mjs` — поддельный app-server: `--version` →
  `codex-cli 0.174.0`; отвечает на `initialize`, `thread/start|resume|fork|read|list|unsubscribe`,
  `turn/start|steer|interrupt|compact/start`, `model/list`, `account/read|login/start|login/completed|rateLimits/read`,
  `config/batchWrite`, `mcpServerStatus/list`, `serverRequest/resolved`. Сценарий — по слову в тексте первого
  `turn/start`: «разреш» — `item/commandExecution/requestApproval`; «правк» — `fileChange` с дифами и
  `item/fileChange/requestApproval`; «сеть» — запрос с `networkApprovalContext`; «вопрос» —
  `item/tool/requestUserInput`; «закрыл» — сам шлёт `serverRequest/resolved`; «долго» — ход на минуту с
  `item/commandExecution/outputDelta`; «ошибк» — `turn/completed` failed с `codexErrorInfo: UsageLimitExceeded`;
  «план» — `turn/plan/updated`; «диф» — `turn/diff/updated`; «сжат» — элемент `contextCompaction`; «дочерн» —
  `collabAgentToolCall` и `subAgentActivity`; иначе — обзор: `item/agentMessage/delta`,
  `item/reasoning/summaryTextDelta`, `commandExecution`, `agentMessage`, `thread/tokenUsage/updated`. Нити хранит
  в JSON внутри `CODEX_HOME` — `thread/resume` переживает рестарт процесса в тестах. Каждое принятое решение и
  ответ пишет в журнал внутри `CODEX_HOME` — так тесты сверяют, что реально ушло.
- **desktop:** без изменений.

**Тесты:** `harness/rpc.spec.ts` — ответ, уведомление, запрос сервера, таймаут, смерть процесса, битая строка;
`harness/codex/client.spec.ts` против поддельного, как `accounts.spec.ts` против `fake-claude.mjs`: рукопожатие,
запрос после смерти процесса → `dead`, stderr в журнале.

**Снимки:** нет — окно не меняется.

**Задачи:**
- [ ] `harness/rpc.ts` + `rpc.spec.ts`.
- [ ] `fake-codex-app-server.mjs`: рукопожатие, нити, ходы, сценарии по слову, журнал решений.
- [ ] `harness/codex/client.ts` + `client.spec.ts` против поддельного.
- [ ] `npm test`, `npm run typecheck`.

**Зависимости:** нет — можно вести параллельно со срезом 0.

### H1.2. Рантайм на аккаунт и первая нить Codex

**Пользователь получает.** На стенде с поддельным app-server заводится сессия Codex: в поле ввода выбирается
аккаунт Codex, первое сообщение открывает нить, в ленте идут сводки размышлений, текст, вызовы `shell` и
`apply_patch` с результатами, итог хода. Одна нить — не процесс: app-server один на аккаунт, вторая сессия того же
аккаунта открывается в нём же.

- **protocol:** нового сверх H0.3 нет. У Codex-сессии `sessionSummary` несёт и `provider: 'codex'` (старый клиент
  его знает), и `harness: 'codex'`; `event:session.init` приходит сразу при открытии нити, до первого хода:
  `harness: 'codex'`, `claudeSessionId` = id нити, `model`, `tools: []`, `mcpServers: []` (заполнит H2.9).
- **supervisor:** рантайм в менеджере (`HarnessRuntime` — типы с H0.2): `SessionCreateOptions.runtime?` рядом с
  `factory` (тесты и Claude остаются на `factory`); `launch()` и `respawn()` (`manager.ts:670,525`) сессии с
  рантаймом передают в движок его: `engine.start()` ждёт `runtime.open({profile, cwd, nativeId})`, всё это время
  сессия `initializing`; `stop()` → `session.close()` (отписка) и
  `runtime.release()`; `liveCount()` считает только `process-per-session` — рантаймы отдельным лимитом (один на
  аккаунт), простой N минут → процесс гаснет, все его живые сессии → `dead`. `harness/codex/runtime.ts`: процесс
  app-server на аккаунт (папка аккаунта — это `CODEX_HOME`), счётчик ссылок. `harness/codex/mapping.ts` — минимум:
  `thread/start` → `ready {nativeId}`; `item/agentMessage/delta` → дельта текста;
  `item/reasoning/summaryTextDelta` → дельта размышлений; `item/started` команды, правки или MCP-вызова → строка
  активности «выполняет…»; `item/completed`: `agentMessage` → текст, `commandExecution` → вызов `shell {command,
  cwd}` и результат `{output, exitCode, durationMs}`, `fileChange` → `apply_patch {changes}` и результат,
  `mcpToolCall` → `mcp__<server>__<tool>`, `webSearch` и `imageView` → вызовы с теми же именами; `turn/completed` →
  `turn.end` (`completed` → итог хода, `interrupted` → «остановлено», `failed` → итог с ошибкой). Незнакомый
  элемент — общий вызов инструмента. Разрешения, очередь, токены, сжатие, план, диф, живой вывод, дети — в
  следующих сторях. Картинки на вход: data-URL → `image {url}`. stderr → строки в журнал supervisor'а с префиксом
  `[codex]`.
- **desktop:** общая лента показывает незнакомые инструменты общим форматтером (`lib/toolFormat.ts`) — правок нет.

**Тесты:** `harness/codex/mapping.spec.ts` — таблица: каждое уведомление → события. e2e на поддельном
(`wss.spec.ts`): `cmd:session.new {profile: <codex>, harness: 'codex'}` → сразу `event:session.init {harness:
'codex', claudeSessionId}` и состояние `idle` → `cmd:message.send` → кадры текста, размышлений, `shell`,
`apply_patch` → `event:turn.result`; вторая сессия того же аккаунта → в журнале поддельного одно рукопожатие
(процесс общий).

**Снимки:** лента сессии Codex (обзор): размышления сводкой, `shell`, `apply_patch`, итог; «Новая сессия» с
аккаунтом Codex в пикере — обе темы.

**Задачи:**
- [ ] protocol: Codex-сессия отдаёт `provider` и `harness`; тест схемы.
- [ ] менеджер: `runtime?` в `SessionCreateOptions`, `open`/`release`, `liveCount()` без рантаймных сессий, гашение
      по простою.
- [ ] `harness/codex/runtime.ts`: процесс на аккаунт, счётчик ссылок.
- [ ] `harness/codex/mapping.ts` (минимум) + `mapping.spec.ts`.
- [ ] `demo-server.ts`: демо-профиль Codex, движок — поддельный (`PERIMETER_CODEX_BIN`).
- [ ] e2e в `wss.spec.ts`; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H0.2, H0.3, H0.4, H1.1.

**На настоящий бинарник (R1):** принимает ли `image.url` data-URL (нет — писать во временный файл и слать
`localImage {path}`); память процесса и время `thread/resume` — цифры для лимитов; поля ответа `thread/start`.

### H1.3. Карточки с вариантами, вопросы агенту, закрытие запроса самим Codex

**Пользователь получает.** Codex просит разрешение на команду или правку — в ленте карточка с вариантами прямо от
Codex: «Разрешить · До конца сессии · Отклонить»; правка — с дифом; вопрос агенту (1–3, со свободным ответом и
таймаутом) — той же карточкой вопроса, что у Claude. Если Codex сам закрыл запрос, карточка гаснет с пояснением.

- **protocol:** `event:permission.request` + `kind?` (`command | file_change | network | mcp | question | tool`),
  `title?`, `options?: [{id, label, description?}]`, `diffs?: [{path, diff}]`, `timeoutMs?`, `turnId?`,
  `allowOther?`; у `questions` варианты могут быть пустыми (`options.min(0)`); `cmd:permission.respond` +
  `decision?` (id варианта), `answers?`; `event:permission.result` с `behavior: 'timeout'` и `reason` — когда
  харнес закрыл запрос сам.
- **supervisor:** `HarnessSession.respondPermission(requestId, answer)` — нейтральный ответ (приложение А):
  `{decision, answers?}` для вариантов или `{behavior: 'allow' | 'deny'}` для Claude (адаптер переводит его в
  `PermissionResult`, как сегодня). Движок: таймаут и остановка отвечают вариантом `decline`. Маппинг:
  `item/commandExecution/requestApproval` → `kind: 'command'`, `toolName: 'shell'`, `input {command, cwd}`,
  варианты из `availableDecisions` (нет — `accept` «Разрешить», `acceptForSession` «До конца сессии», `decline`
  «Отклонить»); `networkApprovalContext` → `kind: 'network'` (хост и протокол в `title`);
  `item/fileChange/requestApproval` → `kind: 'file_change'`, `toolName: 'apply_patch'`, `diffs` из элемента
  `fileChange` (`changes[].path/diff`); `item/tool/requestUserInput` → `questions` (`isOther` → `allowOther`,
  `autoResolutionMs` → `timeoutMs`); подтверждение MCP-приложения через `tool/requestUserInput` (Accept / Decline /
  Cancel) → `kind: 'mcp'` с вариантами; `serverRequest/resolved {threadId, requestId}` → `permission.expire` —
  карточка закрыта с причиной «Codex закрыл запрос».
- **desktop:** `components/Ask.tsx`: есть `card.options` — кнопки из них (подписи с сервера, клавиши Y/N/A по
  порядку), `kind` — заголовок, `diffs` — `DiffView`, `allowOther` — поле свободного ответа, `timeoutMs` — отсчёт
  «агент ждёт до…»; клиент: `respondPermission(..., {decision, answers})`. Карточка в сайдбаре «Ждут тебя»
  (`components/Sidebar.tsx`) — первые два варианта кнопками.

**Тесты:** `harness/codex/mapping.spec.ts` — запрос → карточка (варианты, дифы, вопросы). e2e на поддельном:
«разреш» → карточка с тремя вариантами → ответ `acceptForSession` → в журнале поддельного записано решение, ход
продолжается; «закрыл» → `event:permission.result {behavior: 'timeout'}`, карточки нет; «вопрос» → карточка с
вопросами → `answers` → в журнале поддельного ответы; «правк» → в карточке `diffs`; «сеть» → `kind: 'network'`.
Таймаут нашей стороны (`permissionTimeoutMs`) → `decline`.

**Снимки:** карточка «Разрешить команду? shell» с `[Y] Разрешить · [N] Отклонить · [A] До конца сессии`; карточка
правки с дифом; карточка вопроса со свободным ответом и отсчётом; сайдбар с этой карточкой — обе темы.

**Задачи:**
- [ ] protocol: поля карточки, `decision`/`answers`; тесты `frames.spec.ts`.
- [ ] приложение А: `respondPermission(requestId, answer)`; адаптер Claude и движок дают прежний результат.
- [ ] маппинг: запросы → карточки, `serverRequest/resolved` → `permission.expire`; `mapping.spec.ts`.
- [ ] desktop: `Ask.tsx`, `Sidebar.tsx`, клиент.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.2.

**На настоящий бинарник (R1):** форма запроса `item/tool/requestUserInput` и подтверждения приложений; когда
приходит `serverRequest/resolved` против ответа клиента.

### H1.4. Очередь `steer`, остановка, сон и пробуждение, `resume`

**Пользователь получает.** Сессия Codex живёт как Claude: реплика среди хода подмешивается в ход (строка очереди
гаснет сразу, не ждёт конца), Esc тихо останавливает, надолго брошенная «остывает», а сообщение будит её без потери
истории — и после смерти процесса, и после рестарта supervisor'а.

- **protocol:** без изменений — очередь как сегодня (`event:session.queue`).
- **supervisor:** менеджер берёт способ очереди из `caps.queue`. Для `steer`: реплика среди хода идёт
  `turn/steer {threadId, input, expectedTurnId}`; ответ `{turnId}` = принята → строка очереди снята; ошибка «хода
  нет» → `turn/start`. Сверка с транскриптом (`queueTakenProbe`, `manager.ts:876`) таким сессиям не нужна — движок
  сообщает взятие реплики событием `queue.taken {clientTag}` (приложение А). `cmd:interrupt` → `turn/interrupt
  {threadId, turnId}` → `turn/completed status: interrupted` → `event:turn.result {interrupted: true}` →
  «остановлено». Сон: N минут простоя → `thread/unsubscribe`, сессия → `dead` («остывшая»); рантайм гаснет по
  своему простою (H1.2), его живые сессии → `dead`. Пробуждение: `cmd:session.wake` и `send()` мёртвой → `respawn()`
  → `runtime.open({nativeId})` → `thread/resume {threadId}` — без подъёма процесса, если жив; после рестарта
  supervisor'а — так же по `claudeSessionId` из реестра. Смерть процесса app-server → все его сессии `dead`. stderr →
  журнал.
- **desktop:** без изменений — строка очереди, «остановлено», подсказка «напишите — проснётся с историей» уже есть
  (`lib/queued.ts`, `lib/wake.ts`).

**Тесты:** `mapping.spec.ts` — статусы `turn/completed` → `turn.end`. e2e на поддельном: «долго» → второе
сообщение среди хода → в журнале поддельного `turn/steer` с `expectedTurnId`, очередь пуста до конца хода;
`cmd:interrupt` → `event:turn.result {interrupted: true}` и состояние `interrupted`; таймер простоя (в тесте —
миллисекунды) → `thread/unsubscribe`, состояние `dead`; `cmd:session.wake` → `thread/resume`, `idle`; убийство
процесса поддельного → все сессии аккаунта `dead` → сообщение → новый процесс и `thread/resume` по сохранённому id.

**Снимки:** строка очереди среди хода и её исчезновение после `steer`; «остановлено» после Esc; остывшая сессия с
подсказкой — обе темы.

**Задачи:**
- [ ] приложение А: `clientTag?` во входе `send`, событие `queue.taken`; движок → хук менеджера.
- [ ] менеджер: способ очереди по `caps.queue`, снятие строки по `queue.taken`.
- [ ] адаптер: `turn/steer` среди хода, «хода нет» → `turn/start`; `turn/interrupt`.
- [ ] сон и пробуждение: `thread/unsubscribe`, `wake()`/`respawn()` → `thread/resume`; смерть процесса; stderr.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.2.

**На настоящий бинарник (R1):** код и текст ошибки `turn/steer` без активного хода; поведение после
`thread/unsubscribe` (сколько держится нить).

### H1.5. Модели и усилия, политика и песочница

**Пользователь получает.** У сессии Codex вместо шести режимов Claude — два селекта в поле ввода: политика
(`on-request` / `never`) и песочница (`read-only` / `workspace-write` / `danger-full-access`); модель и усилие —
списком от Codex: модели аккаунта и усилия конкретной модели с пояснениями.

- **protocol:** `modelInfoSchema` + `effortOptions?: [{id, label?, description?}]` — усилия харнеса произвольными
  строками (у Codex бывают `ultra`, которого нет в `EffortLevelSchema`; расширять старый enum нельзя), `efforts`
  остаётся только для значений `EffortLevelSchema`; `eventSessionInit` + `models?: ModelInfoFrame[]`;
  `sessionSummary` + `policy?: {approval, sandbox}`; `cmd:session.new` и `cmd:session.settings` + `policy?`,
  `effortId?: string` (усилие вне enum).
- **supervisor:** `harness/codex/models.ts`: `model/list` → `ModelInfoFrame[]` (`id` → `id`, `label` →
  `displayName`, `description`, `effortOptions` — все `supportedReasoningEfforts [{reasoningEffort, description}]`);
  `cmd:profile.models` для Codex-аккаунта спрашивает app-server через рантайм аккаунта. Настройки сессии
  (`model`, `effortId`, `policy`) адаптер запоминает и шлёт в `turn/start {model, effort, approvalPolicy,
  sandboxPolicy}` следующего хода (настройки хода становятся умолчаниями нити). «Правки без спроса» на демо —
  `workspace-write` + `on-request`.
- **desktop:** `components/SessionPickers.tsx`: при `caps.modes === 'policy'` вместо режима — два селекта; меню
  усилия — из `effortOptions` модели (`lib/modelsModel.ts`, `effortsFor`); `lib/composerModel.ts`.

**Тесты:** `harness/codex/models.spec.ts` — `model/list` → `ModelInfoFrame` (`ultra` не попадает в `efforts`, полнота
`effortOptions`). e2e на поддельном: `cmd:session.settings {model, effortId, policy}` → в журнале поддельного
`turn/start` с `model`, `effort`, `approvalPolicy`, `sandboxPolicy`; `policy` в `sessionSummary`.

**Снимки:** поле ввода с двумя селектами; открытое меню моделей Codex и меню усилий с пояснениями — обе темы.

**Задачи:**
- [ ] protocol: `effortOptions`, `effortId`, `models?`, `policy?`; тесты.
- [ ] `harness/codex/models.ts` + `models.spec.ts`; `cmd:profile.models` для Codex.
- [ ] адаптер: `setModel` / `setEffort` / `setMode` → параметры следующего `turn/start`.
- [ ] desktop: два селекта, усилия из `effortOptions`.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.2 (настоящему `cmd:profile.models` нужен аккаунт из H1.7; на поддельном — демо-профиль).

**На настоящий бинарник (R1):** `effort` в `turn/start` для усилий вне списка (`ultra`); что в `model/list` для
своего шлюза.

### H1.6. Контекст и ход: кольцо, сжатие, живой вывод, план, диф, ошибки

**Пользователь получает.** В подвале у сессии Codex — кольцо контекста по токенам; «Сжать сейчас» работает; вывод
длинной команды идёт в ленту потоком; план Codex — в «Задачи» и строку над полем ввода; «+N −M за ход» — из
готового дифа Codex; упавший ход объяснён по коду ошибки: «лимит исчерпан», «окно контекста — сжать», «сеть».

- **protocol:** новые кадры `event:session.usage {used, size, costUsd?}`, `event:tool.output {toolUseId, chunk}`,
  `event:turn.diff {diff}`, `event:turn.plan {steps}`; `event:turn.result` + `errorCode?`, `stopReason?`; новая
  `cmd:session.compact {sessionId}` — Claude продолжает репликой `/compact`, Codex зовёт RPC: окно шлёт одну
  команду на всех.
- **supervisor:** `thread/tokenUsage/updated` → `usage {used, size}` (`size` = `model_context_window`; `used` —
  `total` или `last`, сверить на бинарнике); `HarnessSession.context()` отдаёт последние показания;
  `thread/compact/start` → `compact()`; прогресс и элемент `contextCompaction` → кадры `context.compact` (start →
  done). Окно автосжатия — оверлей `config` на `thread/start` (`model_auto_compact_token_limit`) — включается
  после проверки на бинарнике. `item/commandExecution/outputDelta` → `tool.output`; `turn/plan/updated` → `plan`;
  `turn/diff/updated` → `diff`; `turn/completed` failed → `turn.end {status: 'failed', error: {message, code:
  codexErrorInfo}}`.
- **desktop:** `components/context/ContextUsage.tsx` и кольцо в статус-баре читают `event:session.usage`;
  `lib/feedModel.ts` и `components/Feed.tsx`: к незакрытому вызову инструмента дописывается `tool.output`;
  `components/TaskStrip.tsx` и `lib/planView.ts` — план из `event:turn.plan`; счётчик за ход — из `event:turn.diff`;
  `lib/apiErrors.ts` — тексты и кнопки для `UsageLimitExceeded` (лимит аккаунта), `ContextWindowExceeded` (сжать),
  `HttpConnectionFailed` (сеть); клиент `compact()` шлёт `cmd:session.compact`.

**Тесты:** `mapping.spec.ts` — каждое уведомление → событие. e2e на поддельном: «долго» → кадры `tool.output` до
результата; «план» → `event:turn.plan`; «диф» → `event:turn.diff`; «сжат» → `context.compact` start/done;
`cmd:session.compact` → в журнале поддельного `thread/compact/start`; «ошибк» → `event:turn.result {errorCode:
'UsageLimitExceeded'}`; `cmd:session.context` → `{used, size}` после `tokenUsage/updated`; у Claude
`cmd:session.compact` → реплика `/compact` (как сегодня).

**Снимки:** кольцо с токенами Codex в подвале; «сжимаю контекст»; шаг с живым выводом; «Задачи» из плана; карточка
ошибки «лимит исчерпан» — обе темы.

**Задачи:**
- [ ] protocol: четыре кадра, `errorCode`/`stopReason`, `cmd:session.compact`; тесты.
- [ ] маппинг: `tokenUsage`, `outputDelta`, план, диф, `turn/completed` failed.
- [ ] `compact()` → `thread/compact/start`; `context()`; `cmd:session.compact` (Claude — `/compact`).
- [ ] desktop: кольцо и «Контекст», живой вывод, «Задачи», счётчик за ход, `apiErrors.ts`, `compact()`.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.2.

**На настоящий бинарник (R1):** `used` — `total` или `last`; окно автосжатия оверлеем `config` на `thread/start`
(после проверки у `CODEX_CAPS.compactWindow` появляется смысл и окно уходит в адаптер).

### H1.7. Аккаунт Codex: вход ключом и кодом устройства, лимиты, шаблон z.ai

**Пользователь получает.** В «Аккаунты и модели» — группа Codex: аккаунт заводится ключом API или кодом устройства
(ссылка и код показываются в окне, серверу браузер не нужен), показывает тариф и окна лимитов; шаблон «z.ai для
Codex» — та же подписка третьим харнесом (в окне появляется только после проверки на настоящем бинарнике).

- **protocol:** `profileInfo` + `harness?`; `cmd:profile.login.start` + `method?: 'browser' | 'apiKey' |
  'deviceCode'`, `apiKey?` (для Codex `width` и `height` не нужны — становятся необязательными);
  `event:profile.login` + `code?` (код устройства); `usageInfoSchema`: `source` становится необязательным, +
  `harness?: string` (новые источники лимитов не в enum).
- **supervisor:** `profiles.ts`: `Profile.harness?` (нет — `claude`); у Codex-аккаунта папка `accounts/<slug>` — это
  `CODEX_HOME` (`config.toml`, `auth.json`, сессии). `harness/codex/accounts.ts`: `account/login/start` с вариантом
  `apiKey` (поле `apiKey`) или `chatgptDeviceCode` → `verificationUrl` и `userCode` в `event:profile.login {state:
  'waiting', url, code}`; завершение — `account/login/completed {loginId, success, error}`; `account/read
  {refreshToken?}` → `{account: apiKey | chatgpt {email, planType} | …}` → `profile.auth`; `account/rateLimits/read`
  → `rateLimits {limitId, primary {usedPercent, windowDurationMins, resetsAt}, secondary …}` → окна лимитов для
  `cmd:profile.usage`. Шаблон `zai-codex` в `KEY_TEMPLATES`: в `config.toml` аккаунта — `model_provider = "ZAI"`,
  `model = "glm-5.4"`, `model_reasoning_effort = "max"`, `model_catalog_json = "~/.codex/models.json"` (и сам
  `models.json` с `supports_reasoning_summaries: true`), `[model_providers.ZAI]`: `name = "ZAI"`,
  `base_url = "https://api.z.ai/api/v1"`, `wire_api = "responses"`, `env_key = "ZAI_API_KEY"` — ключ в env
  аккаунта, не в файле (`experimental_bearer_token` не используем). Шаблон скрыт в интерфейсе, пока не пройдёт R3.
- **desktop:** `components/AccountsSettings.tsx`, `components/AddAccountDialog.tsx`: группы по харнесу; «Добавить
  аккаунт» предлагает типы только установленных харнесов; для Codex — «ключ API», «код устройства», шаблон z.ai
  (скрыт до R3); диалог кода устройства: ссылка, код с «копировать», ожидание; карточка аккаунта: тариф, окна
  лимитов (`components/UsageBars.tsx`, `lib/usageModel.ts`).

**Тесты:** `profiles.spec.ts` — Codex-аккаунт переживает запись/чтение, папка = `CODEX_HOME`. e2e на поддельном:
добавить аккаунт с ключом → `cmd:profile.check` → `account/read` → вошёл; вход кодом устройства →
`event:profile.login {url, code}` → поддельный шлёт `account/login/completed` → вошёл; `cmd:profile.usage` → окна;
шаблон пишет `config.toml` без ключа. В вывод теста ключи не попадают.

**Снимки:** «Аккаунты и модели» с группой Codex; диалог кода устройства; карточка лимитов — обе темы.

**Задачи:**
- [ ] protocol: `harness` у профиля, `method`/`apiKey` входа, `code` события, `usageInfo.harness`; тесты.
- [ ] `profiles.ts`: `Profile.harness?`, папка аккаунта как `CODEX_HOME`.
- [ ] `harness/codex/accounts.ts`: вход ключом и кодом устройства, `account/read`, лимиты.
- [ ] шаблон `zai-codex` (`config.toml` + `models.json` без ключа), скрыт до R3.
- [ ] desktop: группы по харнесам, диалог кода устройства, окна лимитов.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H0.3, H1.2.

**На настоящий бинарник (R1, R3):** форма параметров вариантов `account/login/start` — по схеме бинарника
(`codex app-server generate-json-schema`); рецепт z.ai против ключа через env; размышления `glm-5.4` через Responses.

### H1.8. Fork и «Вне Perimeter»

**Пользователь получает.** Нить, начатая в терминале `codex`, находится поиском и заводится с историей; свою нить
можно разветвить — копия истории в новой сессии.

- **protocol:** `cmd:sessions.search` + `harness?` (ответ — те же строки `FoundSession`, `account` = аккаунт
  Codex); `cmd:sessions.adopt` + `harness?`, а `claudeSessionId` перестаёт требовать UUID (id нити Codex может быть
  не UUID — проверить на бинарнике).
- **supervisor:** `harness/codex/accounts.ts`: `thread/list {cwd?, sourceKinds: [cli, vscode, exec], searchTerm?}`
  по аккаунту (нужен живой app-server — рантайм аккаунта; результат кэшируется на минуту) → строки списка.
  Подбор: запись реестра с `harness: 'codex'` и `claudeSessionId` = id нити; история — `thread/read {threadId,
  includeTurns: true}` → элементы тем же маппингом, один раз при подборе пишутся в журнал ленты (H0.4) и дальше
  читаются оттуда; картинки из истории — `thread/items/read` для `cmd:transcript.image`. `cmd:session.fork` →
  `thread/fork {threadId}` → новая нить (`forkedFromId`) → новая сессия.
- **desktop:** `components/SessionSearch.tsx`, `lib/foreignScan.ts`, `lib/foreignAdopt.ts` — чужие сессии Codex
  рядом с Claude; пункт «Форк — копия истории» в меню сессии (`components/Sidebar.tsx`) — как у Claude.

**Тесты:** `mapping.spec.ts` — `thread/read` с ходами → элементы ленты. e2e на поддельном: поддельный при старте
кладёт во `CODEX_HOME` чужую нить (источник `cli`) → `cmd:sessions.search {foreign: true, harness: 'codex'}`
находит → `cmd:sessions.adopt` → `cmd:transcript.get` отдаёт историю → сообщение продолжает нить
(`thread/resume`); `cmd:session.fork` → в журнале поддельного `thread/fork`, у новой сессии свой
`claudeSessionId`.

**Снимки:** «Вне Perimeter» с нитями Codex; открытая подобранная нить с историей; пункт «Форк — копия истории» — обе
темы.

**Задачи:**
- [ ] protocol: `harness?` в поиске и подборе, не-UUID id; тесты.
- [ ] `thread/list` → строки списка; подбор → запись реестра.
- [ ] история: `thread/read` → журнал; `thread/items/read` → `cmd:transcript.image`.
- [ ] `cmd:session.fork` → `thread/fork`.
- [ ] desktop: поиск и «Ветвить».
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.4, H0.4.

**На настоящий бинарник (R1):** формат id нити; `thread/rollback` или `thread/revert` в 0.174.0 (для истории —
просто знать, в срезе не используется).

### H1.9. Установка Codex и «Окружение»

**Пользователь получает.** В «Окружении» — строка Codex: установлен или нет, версия; в «Возможностях сервера» —
группа Codex. На прод бинарник появляется только с релизом, через установщик.

- **protocol:** `EnvFeatureId` + `'codex'` (`packages/protocol/src/env.ts`).
- **supervisor:** `packages/supervisor/scripts/build-server.mjs` — `@openai/codex` с платформенными
  `@openai/codex-<os>-<arch>` в `optionalDependencies` сервера (из lock) и в `manifest.json`; в сборку «Этот
  компьютер» (`LOCAL_SDK_PACKAGES`). `packages/supervisor/server/perimeter-server.sh` — `feature_codex=ok|missing`
  (бинарь в `node_modules`). `envProbe.ts` — строка `codex`: версия, установлен, песочница (требования к ядру
  Linux не описаны — R4). `harness/registry.ts` ищет бинарь в зависимостях supervisor'а. В релиз — после R1.
- **desktop:** `apps/desktop/main/server-install.mjs`: `FEATURES` + `'codex'` → «Возможности сервера»;
  `components/EnvPage.tsx`, `lib/envSections.ts`, `lib/envNames.ts` — колонка Codex.

**Тесты:** `build-server.spec.ts` (в сборке есть пакеты Codex и манифест), `envProbe.spec.ts` (строка `codex`),
`server-install.spec.mjs` (фича `codex`). Вручную, не на проде: `node packages/supervisor/scripts/build-server.mjs`
→ `npm ci --prefix <временная папка>` → бинарь на месте.

**Снимки:** «Окружение» со строкой Codex; «Возможности сервера» с группой Codex — обе темы.

**Задачи:**
- [ ] protocol: `EnvFeatureId` + `'codex'`.
- [ ] `build-server.mjs`: пакеты Codex в сборку сервера, манифест, «Этот компьютер»; `perimeter-server.sh`:
      `feature_codex`.
- [ ] `harness/registry.ts`, `envProbe.ts`: строка Codex.
- [ ] desktop: `FEATURES`, «Возможности сервера», «Окружение».
- [ ] Тесты трёх spec; проверка вручную во временной папке; снимки, обе темы.

**Зависимости:** H0.3, H1.1.

**На настоящий бинарник (R4):** Linux-песочница на ядре VPS и в docker-стеке разработки; Codex на «Этом
компьютере» с Windows (в требованиях WSL2, пакеты win32 в npm есть).

### H1.10. Родные субагенты Codex

**Пользователь получает.** Дочерние нити Codex (субагенты) видны в сайдбаре под родителем — только посмотреть:
Codex не принимает ввод в нитях субагентов.

- **protocol:** новый кадр `event:session.child {phase, nativeId, parentNativeId?, title?, status?}`;
  `sessionSummary` + `childOf?`.
- **supervisor:** маппинг: `collabAgentToolCall` (`newThreadId`, `prompt`, `agentStatus`) и `subAgentActivity`
  (`started | interacted | interrupted | completed`) → `child {phase, nativeId, title, status}`; дочерняя нить —
  отдельная нить (`parentThreadId`, `canAcceptDirectInput: false`). Открытие ребёнка — сессия с `harness: 'codex'`,
  `claudeSessionId` = id нити, `childOf` = родитель, без права ввода; история — `thread/read` (H1.8).
- **desktop:** `components/Sidebar.tsx` — вложенные строки под родителем; `components/Composer.tsx` — закрытое
  поле ввода у ребёнка с подписью «Codex не принимает ввод в нити субагентов».

**Тесты:** `mapping.spec.ts`. e2e на поддельном: «дочерн» → кадры `event:session.child` (start → update → stop);
открыть ребёнка → история, ввод отвергается.

**Снимки:** сайдбар с вложенными строками; открытая нить ребёнка только на чтение — обе темы.

**Задачи:**
- [ ] protocol: `event:session.child`, `childOf`; тесты.
- [ ] маппинг: `collabAgentToolCall`, `subAgentActivity` → `child`.
- [ ] реестр: дочерняя сессия только на чтение.
- [ ] desktop: вложенные строки, закрытое поле ввода.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.2, H1.8. Не блокирует срезы 2 и 6.

**На настоящий бинарник (R1):** приходят ли `thread/started` для нитей субагентов (подписка на события ребёнка).

## 3. Срез 2 — Gemini через ACP (10 стори)

Все стори, кроме H2.10, проверяются на поддельном ACP-агенте. Каждая правка маппинга после настоящего `gemini --acp`
(задача R2) идёт в ту же сторю.

### H2.1. ACP-клиент и поддельный ACP-агент

**Пользователь получает.** Ничего видимого — фундамент для Gemini и своих агентов: клиент ACP и поддельный
ACP-агент, на котором проверяются следующие стори без установки Gemini CLI.

- **protocol:** без изменений.
- **supervisor:** `harness/acp/client.ts` на ядре `harness/rpc.ts` (H1.1): JSON-RPC 2.0; `initialize
  {clientCapabilities, clientInfo, protocolVersion}` — объявляем только то, что поддерживаем (без `fs`, без
  `terminal`, без `elicitation`) → `{protocolVersion, agentInfo {name, version}, authMethods, agentCapabilities}`;
  `session/new` может ответить `auth_required` (`-32000`); запросы агента → клиенту: `session/request_permission`
  (H2.4), остальные (`fs/read_text_file`, `fs/write_text_file`, `terminal/*`, `elicitation/create`) — ответ «не
  поддерживаю»; отмена запроса — `$/cancel_request`. Без зависимости от `@agentclientprotocol/sdk`: zod-схемы
  только на читаемые поля, незнакомое пропускается.
- **scripts:** `packages/supervisor/scripts/fake-acp-agent.mjs` — поддельный ACP-агент. Сценарий по слову в первом
  промпте: «разреш» → `session/request_permission` с вариантами; «диф» → `tool_call` с `content.diff`; «вопрос» →
  вопрос инструмента `ask_user` — два предположения о форме (R2): `elicitation/create` или `request_permission` на
  `ask_user` с `rawInput.questions` (переключатель env); «долго»; «отмена» → `stopReason: cancelled`; «ошибк» →
  `max_turn_requests`; «план» → `plan`; «лимит» → `usage_update {used, size, cost}`; «сжат» → `compaction_update` и
  `compaction_summary_chunk`; «дочерн» → `subagent_update`; иначе — обзор: `agent_thought_chunk`,
  `agent_message_chunk`, `tool_call` и `tool_call_update` (`run_shell_command`, `write_file` с дифом),
  `current_mode_update`. Через env: `FAKE_ACP_AUTH=1` — `auth_required` на `session/new` до `authenticate`;
  `FAKE_ACP_NAME` — имя в `agentInfo` (на стенде — `gemini-cli`); `FAKE_ACP_HOME` — папка с сессиями (`session/load`
  работает после рестарта). Решения и ответы пишет в журнал.
- **desktop:** без изменений.

**Тесты:** `harness/acp/client.spec.ts` против поддельного: рукопожатие, `auth_required`, запрос агента →
обработчик, ответ «не поддерживаю» на чужие методы, отмена, смерть процесса.

**Снимки:** нет.

**Задачи:**
- [ ] `fake-acp-agent.mjs`: рукопожатие, сессии, промпт, сценарии по слову, журнал решений.
- [ ] `harness/acp/client.ts` + `client.spec.ts`.
- [ ] `npm test`, `npm run typecheck`.

**Зависимости:** H1.1 (только `harness/rpc.ts`).

### H2.2. Рантайм Gemini и первая сессия

**Пользователь получает.** На стенде с поддельным агентом заводится сессия Gemini: первое сообщение открывает
сессию ACP, в ленте — размышления, текст, вызовы `run_shell_command` и `write_file` (диф виден сразу), план, итог
хода с токенами и стоимостью.

- **protocol:** `eventSessionInit` + `modes?: [{id, name}]` (из `availableModes`); у Gemini-сессии `harness:
  'gemini'`, `claudeSessionId` = `sessionId` ACP; `provider` не пишется — его enum только `claude | codex`.
- **supervisor:** `harness/acp/runtime.ts` — рантайм из H1.2 с процессом `<бинарь> --acp` (`PERIMETER_GEMINI_BIN`,
  иначе `gemini` из зависимостей): `session/new {cwd, mcpServers}` → `ready {nativeId: sessionId, modes}`; ход —
  `session/prompt {sessionId, prompt: [{type: 'text', text}, {type: 'image', …}]}`; `session/cancel`. Маппинг
  (`harness/acp/mapping.ts`): `agent_message_chunk` → дельта текста, концом сообщения — итоговый блок `assistant`
  (для журнала); `agent_thought_chunk` → размышления; `tool_call` → «выполняет…» и вызов инструмента (`name`,
  `rawInput`), `content.diff` — сразу в карточку; `tool_call_update` (`status: completed | failed`) → результат
  (`rawOutput`, `isError`); `plan` → `plan`; `usage_update {used, size, cost}` → `usage {used, size, costUsd}`.
  Ответ `session/prompt` → `turn.end`: `end_turn` → ход завершён, `cancelled` → «остановлено», иначе — ход с
  ошибкой и `stopReason` (`max_tokens | max_turn_requests | refusal`).
- **desktop:** без изменений (общая лента).

**Тесты:** `harness/acp/mapping.spec.ts` — таблица. e2e на поддельном: `cmd:session.new {harness: 'gemini'}` →
`event:session.init` → `cmd:message.send` → кадры → `event:turn.result` и `event:session.usage {used, size,
costUsd}`; `cmd:interrupt` → `session/cancel` → «остановлено».

**Снимки:** лента сессии Gemini (обзор): размышления, `run_shell_command`, `write_file` с дифом, итог — обе темы.

**Задачи:**
- [ ] protocol: `modes?` в `session.init`; Gemini-сессия без `provider`; тест схемы.
- [ ] `harness/acp/runtime.ts` поверх рантайма из H1.2.
- [ ] `harness/acp/mapping.ts` + `mapping.spec.ts`.
- [ ] `demo-server.ts`: демо-профиль Gemini, движок — поддельный (`PERIMETER_GEMINI_BIN`).
- [ ] e2e в `wss.spec.ts`; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.2, H2.1, H0.3, H0.4.

**На настоящий бинарник (R2):** форма `prompt` с картинкой (`promptCapabilities.image`); что присылает Gemini в
`session/new` (`modes`, `models`).

### H2.3. Режимы и модель

**Пользователь получает.** У сессии Gemini в поле ввода — режимы из самой Gemini (`default`, `auto_edit`, `yolo`,
`plan`) и её модели; выбор действует сразу.

- **protocol:** `cmd:session.new` и `cmd:session.settings` + `modeId?: string` (строка, не enum: у каждого агента
  ACP свои режимы); `eventSessionInit` + `models?: ModelInfoFrame[]` (поле появилось в H1.5 — здесь наполняется
  Gemini).
- **supervisor:** `HarnessSession.setMode(modeId)` → `session/set_mode {modeId}`; `setModel` →
  `unstable_setSessionModel {modelId}`; `current_mode_update` → сессия меняет `permissionMode`; `models.availableModels`
  из `session/new` → модели профиля `gemini` (`cmd:profile.models`).
- **desktop:** `components/SessionPickers.tsx`: при `caps.modes === 'acp'` меню режимов — из `event:session.init.modes`,
  меню моделей — из `event:session.init.models`; `lib/composerModel.ts`.

**Тесты:** `mapping.spec.ts` — `current_mode_update` → смена режима. e2e на поддельном: `cmd:session.settings
{modeId: 'yolo'}` → в журнале поддельного `session/set_mode`; `cmd:session.settings {model}` →
`unstable_setSessionModel`.

**Снимки:** меню режимов Gemini (четыре) и меню моделей — обе темы.

**Задачи:**
- [ ] protocol: `modeId?`; тесты.
- [ ] адаптер: `set_mode`, `unstable_setSessionModel`, `current_mode_update`; `mapping.spec.ts`.
- [ ] desktop: меню режимов и моделей ACP.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H2.2. Общий с H1.5 файл `components/SessionPickers.tsx`: кто второй — делает rebase.

**На настоящий бинарник (R2):** состав `availableModes` и `availableModels` у настоящей Gemini.

### H2.4. Разрешения с вариантами и вопрос `ask_user`

**Пользователь получает.** Gemini просит разрешение на `run_shell_command` или `write_file` — карточка с
вариантами «Разрешить · Всегда разрешать · Отклонить · Всегда отклонять», правка — с дифом; инструмент `ask_user` —
карточка вопроса.

- **protocol:** без изменений сверх H1.3.
- **supervisor:** маппинг: `session/request_permission {toolCall, options}` → `permission.ask {toolName, title,
  input: rawInput, diffs: content.diff, options}` (`allow_once` «Разрешить», `allow_always` «Всегда разрешать»,
  `reject_once` «Отклонить», `reject_always` «Всегда отклонять»); ответ → `{outcome: {selected {optionId}}}`;
  отмена промпта → `{outcome: {cancelled}}` → `permission.expire`; MCP-инструмент — `toolCall._meta["gemini-cli"].mcp`
  (`server_name`, `tool_name`) → `toolName: mcp__<server>__<tool>`. Вопрос: как `ask_user` приходит по ACP —
  неизвестно (R2); поддельный покрывает оба предположения (H2.1), в маппинг попадает подтверждённое.
- **desktop:** карточка H1.3 — без правок (варианты и подписи с сервера).

**Тесты:** `mapping.spec.ts` — варианты, диф, MCP-имя. e2e на поддельном: «разреш» → карточка с четырьмя
вариантами → `allow_always` → в журнале поддельного `{outcome: {selected {optionId: 'allow_always'}}}`; «диф» →
карточка с дифом; «отмена» среди ожидания → карточка погашена; «вопрос» → карточка вопроса → ответ доходит.

**Снимки:** карточка с четырьмя вариантами; карточка `write_file` с дифом; карточка вопроса — обе темы.

**Задачи:**
- [ ] маппинг: `request_permission` → карточка, ответ, отмена промпта, MCP-имя; `mapping.spec.ts`.
- [ ] маппинг вопроса `ask_user` — по подтверждённой форме (после R2); `mapping.spec.ts`.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.3, H2.2.

**На настоящий бинарник (R2):** форма вопроса `ask_user` по ACP; запрос `request_permission` для MCP-инструмента.

### H2.5. Очередь до конца промпта, остановка, `session/load`, пробуждение

**Пользователь получает.** Реплика, отправленная среди ответа Gemini, честно ждёт в очереди до конца промпта и
уходит следующей (её можно убрать); Esc останавливает; брошенная сессия «остывает», сообщение будит её через
`session/load` с историей из нашего журнала; то же после рестарта supervisor'а.

- **protocol:** без изменений.
- **supervisor:** менеджер: у сессии с `caps.queue === 'client'` реплика среди хода не уходит агенту — остаётся в
  очереди с `sent: false` (убрать можно), концом хода (`turn.end` → `idle`) — `flushQueue()` (сейчас вызывается
  только из `send()` и `onReady` — `manager.ts:558,697`). `session/prompt` среди активного промпта не шлём никогда.
  `session/cancel` → `cancelled` → «остановлено». Сна у ACP нет: простоявшая без ходов сессия гаснет вместе с
  процессом (`dead`). Пробуждение и рестарт supervisor'а: `runtime.open({nativeId})` → `session/load {sessionId,
  cwd, mcpServers}`; историю отдаёт журнал (H0.4) — `session/load` возвращает только режимы и опции.
- **desktop:** без изменений (строка очереди, «остановлено», подсказка остывшей — как у Claude).

**Тесты:** e2e на поддельном: «долго» → второе сообщение → в очереди с `sent: false`, агенту не ушло (в журнале
поддельного один `session/prompt`) → конец промпта → ушло вторым; `cmd:session.unqueue` до отправки — можно;
`cmd:interrupt` → `session/cancel` → «остановлено»; убийство процесса → `dead` → сообщение → новый процесс и
`session/load` с сохранённым id.

**Снимки:** строка очереди среди ответа; «остановлено»; остывшая сессия с подсказкой — обе темы.

**Задачи:**
- [ ] менеджер: очередь `client` — не слать среди хода, `flushQueue()` на конце хода.
- [ ] адаптер: `session/cancel`, `session/load` при пробуждении.
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.4, H2.2.

**На настоящий бинарник (R2):** поведение `session/prompt` во время активного промпта; что с сессией при
`session/load` дважды.

### H2.6. Сжатие репликой, порог хранения, контекст

**Пользователь получает.** «Сжать сейчас» у Gemini шлёт `/compress` репликой, в ленте видно сжатие; кольцо
контекста — токены и стоимость за ход; история сессий не исчезает через 30 дней — Perimeter поднимает порог
хранения и показывает это в карточке аккаунта.

- **protocol:** без изменений (`cmd:session.compact`, `event:session.usage` — H1.6).
- **supervisor:** `harness/gemini/`: `compact()` — реплика `/compress` обычным `session/prompt`; `compaction_update`
  → `event:context.compact` (start → done), `compaction_summary_chunk` — изложение. Порог хранения: в
  `~/.gemini/settings.json` пользователя службы — `general.sessionRetention.maxAge` (по умолчанию `30d`)
  поднимается до года: резервная копия файла, чужие ключи сохраняются, битый файл не трогаем; результат виден в
  карточке аккаунта («хранить историю: 365d, было 30d») и отключается там же.
- **desktop:** карточка аккаунта Gemini — строка «хранить историю» с переключателем
  (`components/AccountsSettings.tsx`).

**Тесты:** unit — чтение и правка `settings.json` (чужие ключи на месте, битый файл не тронут, резервная копия).
e2e на поддельном: `cmd:session.compact` → в журнале поддельного промпт `/compress`; «сжат» → `context.compact`
start/done.

**Снимки:** «сжимаю контекст»; кольцо со стоимостью; карточка аккаунта с порогом хранения — обе темы.

**Задачи:**
- [ ] `compact()` → реплика `/compress`; маппинг `compaction_update`, `compaction_summary_chunk`; `mapping.spec.ts`.
- [ ] порог хранения: чтение и правка `settings.json`, резервная копия.
- [ ] desktop: переключатель в карточке аккаунта.
- [ ] unit и e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.6, H2.2, H2.7.

**На настоящий бинарник (R2):** работает ли `/compress` репликой в ACP; `model.compressionThreshold` — где живёт.

### H2.7. Вход и аккаунт «Gemini»

**Пользователь получает.** Один аккаунт Gemini на среду: ключ Gemini API, Vertex (переменные окружения), свой шлюз
«протокола Google» или вход в Google ссылкой и кодом — без браузера на сервере. В «Аккаунты и модели» — группа
«Gemini».

- **protocol:** `cmd:profile.login.start` + `method: 'geminiKey' | 'geminiOAuth' | 'gateway'`, `apiKey?`,
  `gateway?: {baseUrl, headers}`; `event:profile.login` — как есть (`url`, `code`).
- **supervisor:** `profiles.ts`: профиль `gemini` с `harness: 'gemini'`, без папки — Gemini читает `~/.gemini`
  пользователя службы (переменной вроде `CODEX_HOME` нет). `initialize` → `authMethods`: `gemini-api-key`
  (`_meta["api-key"]`), Vertex (env `GOOGLE_CLOUD_PROJECT`), `ai-api-gateway` (`_meta["gateway"] = {baseUrl,
  headers}`, `protocol: "google"`), `oauth-personal` (`NO_BROWSER` — ссылкой и кодом). `authenticate {methodId,
  _meta}` — ключ и шлюз живут в памяти процесса; пишется `security.auth.selectedType` в настройки пользователя —
  показать в карточке. Окружение процесса: `GEMINI_API_KEY`, `GOOGLE_GEMINI_BASE_URL`, `GEMINI_SANDBOX`, `NO_BROWSER`.
- **desktop:** `components/AddAccountDialog.tsx`: «Gemini» — четыре способа; диалог входа в Google (ссылка, код);
  группа «Gemini» в `components/AccountsSettings.tsx`.

**Тесты:** e2e на поддельном с `FAKE_ACP_AUTH=1`: без входа → `auth_required` → сессия падает с подсказкой
«войдите в Gemini»; ключ → `authenticate {methodId: 'gemini-api-key', _meta: {'api-key': …}}` → работает; шлюз →
`_meta.gateway`. В вывод теста ключи не попадают.

**Снимки:** «Добавить аккаунт → Gemini» (четыре способа); диалог входа в Google; группа «Gemini» — обе темы.

**Задачи:**
- [ ] protocol: `method`, `apiKey`, `gateway` входа; тесты.
- [ ] профиль `gemini` без папки; окружение процесса.
- [ ] `authenticate`: ключ, шлюз, `oauth-personal`.
- [ ] desktop: четыре способа, диалог входа, группа «Gemini».
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.7 (группировка по харнесам), H2.2.

**На настоящий бинарник (R2):** вход `oauth-personal` на сервере без браузера (`NO_BROWSER`) — как ссылка и код
приходят через ACP; id и `_meta` способа Vertex.

### H2.8. «Вне Perimeter» у Gemini

**Пользователь получает.** Сессии Gemini, начатые в терминале в этой папке, находятся поиском и заводятся —
продолжаются на месте; история до подбора показывается, только если формат файлов удастся прочитать (R2).

- **protocol:** `cmd:sessions.search {foreign: true, harness: 'gemini'}`; `cmd:sessions.adopt` + `harness?`.
- **supervisor:** `harness/gemini/`: разовый `gemini --list-sessions` в `cwd` проекта (одноразовый запуск CLI, не
  ACP-процесс) и файлы `~/.gemini/tmp/<хеш-пути>/chats/session-*.json` → строки `FoundSession`. Подбор — запись
  реестра с `claudeSessionId` = `sessionId` → `session/load` (H2.5). История: читатель `chats/session-*.json` —
  формат внутренний, терпимый разбор; пока не проверено на настоящем — подобранная сессия начинается с пустой ленты
  и пометки «история до подбора — в терминале».
- **desktop:** `components/SessionSearch.tsx` — сессии Gemini рядом с Claude и Codex; пометка в ленте.

**Тесты:** unit — читатель на синтетическом образце (чужие поля игнорируются, битый файл пропущен). e2e на
поддельном: файлы «чужих» сессий в `FAKE_ACP_HOME` → поиск находит → подбор → `session/load`.

**Снимки:** «Вне Perimeter» с сессиями Gemini; открытая подобранная — обе темы.

**Задачи:**
- [ ] protocol: `harness?` у поиска и подбора; тесты.
- [ ] `--list-sessions` и файлы `chats/` → строки списка.
- [ ] подбор → `session/load`; читатель истории и пометка.
- [ ] desktop: список и пометка.
- [ ] unit и e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H2.5, H2.7.

**На настоящий бинарник (R2):** формат `chats/session-*.json` — после проверки читатель включается.

### H2.9. MCP-серверы в Codex и Gemini

**Пользователь получает.** Настройка MCP из Perimeter работает для Codex (пишет в `config.toml` аккаунта, без рук)
и для Gemini (серверы передаются в `session/new`, без записи в файлы); общий каталог серверов — один на все харнесы.

- **protocol:** `cmd:mcp.list`, `cmd:mcp.add`, `cmd:mcp.remove`, `cmd:mcp.login.start` — те же команды, для
  Codex-аккаунта работают через app-server; ack без изменений.
- **supervisor:** Codex (`harness/codex/accounts.ts`): `[mcp_servers.<name>]` в `config.toml` аккаунта —
  `config/batchWrite {edits: [{keyPath, value, mergeStrategy}]}`, пока процесс жив; `mcpServerStatus/list {detail:
  toolsAndAuthOnly}` → `cmd:mcp.list` и `mcpServers` в `event:session.init`; вход — `mcpServer/oauth/login`
  (`authorizationUrl`) → `mcpServer/oauthLogin/completed`. Gemini: `mcpServers` в `session/new` и `session/load` из
  списка профиля (наши http/sse/stdio → ACP `mcpServers`); вход в MCP-серверы у Gemini — вне этой стори (в разборах
  нет). Общие `mcpShared.ts`, `mcpCatalog.ts` — без изменений.
- **desktop:** `components/McpSettings.tsx`, `components/McpInstall.tsx` — вкладка MCP у аккаунта Codex и Gemini.

**Тесты:** e2e на поддельных: Codex — добавить сервер аккаунту → в `CODEX_HOME` поддельного есть
`[mcp_servers.<name>]`; Gemini — в `session/new` поддельного пришёл `mcpServers`.

**Снимки:** вкладка «MCP» у аккаунта Codex и Gemini — обе темы.

**Задачи:**
- [ ] Codex: запись в `config.toml`, `mcpServerStatus/list`, `mcpServers` в `session.init`, вход OAuth.
- [ ] Gemini: `mcpServers` в `session/new` и `session/load`.
- [ ] desktop: вкладка MCP у обоих.
- [ ] e2e на поддельных; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H1.7, H2.2.

**На настоящий бинарник (R1):** нужны ли методы `mcpServerStatus/*` и `config/batchWrite` под `experimentalApi`.

### H2.10. Установка Gemini CLI и «Окружение»

**Пользователь получает.** В «Окружении» — строка Gemini CLI: версия и песочница (на Linux — только Docker/Podman);
в «Возможностях сервера» — группа Gemini CLI.

- **protocol:** `EnvFeatureId` + `'gemini'`.
- **supervisor:** `packages/supervisor/scripts/build-server.mjs` — `@google/gemini-cli` (пин `0.72.0`, Node-бандл без
  платформенного бинарника) в сборку сервера и «Этот компьютер»; `packages/supervisor/server/perimeter-server.sh` —
  `feature_gemini`; `envProbe.ts` — строка `gemini`: версия, песочница (`GEMINI_SANDBOX`, Docker/Podman). Сторож
  дрейфа: версия пинована; перед повышением — прогон e2e стенда (R2) на новой версии. В релиз — после R2.
- **desktop:** `apps/desktop/main/server-install.mjs`: `FEATURES` + `'gemini'`; `components/EnvPage.tsx` — строка.

**Тесты:** `build-server.spec.ts`, `envProbe.spec.ts`, `server-install.spec.mjs`. Вручную, не на проде — как в
H1.9: сборка → `npm ci --prefix <временная папка>` → бандл на месте.

**Снимки:** «Окружение» со строками Codex и Gemini; «Возможности сервера» — обе темы.

**Задачи:**
- [ ] protocol: `EnvFeatureId` + `'gemini'`.
- [ ] `build-server.mjs`, `perimeter-server.sh`: пакет, `feature_gemini`.
- [ ] `envProbe.ts`: строка `gemini` с песочницей.
- [ ] desktop: `FEATURES`, «Возможности сервера», «Окружение».
- [ ] Тесты трёх spec; проверка вручную во временной папке; снимки, обе темы.

**Зависимости:** H0.3, H2.2. Общий с H1.9 файл `build-server.mjs`: кто второй — делает rebase.

**На настоящий бинарник (R2, R4):** Node нужной версии для бандла; песочница Docker/Podman на VPS.

## 4. Срез 6 — свой ACP-агент (2 стори)

### H6.1. Свой ACP-агент: запись в настройках

**Пользователь получает.** В настройках — «Харнесы»: любой ACP-агент добавляется записью «имя, команда, аргументы»
(например, `opencode acp`); «Проверить» показывает версию и способности агента или хвост ошибки; после проверки
агент появляется в «Новой сессии» — сессия работает как у Gemini.

- **protocol:** новые команды `cmd:harness.list`, `cmd:harness.add {id, name, command, args?, env?}`,
  `cmd:harness.remove {id}`, `cmd:harness.test {id | candidate}` → ack `{agentInfo, protocolVersion, authMethods,
  agentCapabilities}` или err с хвостом stderr; `hello.harnesses` пополняется `acp:<id>`; у сессии `harness:
  'acp:<id>'`.
- **supervisor:** `harness/acp/custom.ts` — `~/.perimeter/harnesses.json` `{version: 1, agents: [{id, name, command,
  args?, env?, enabled}]}` (id — `^[a-z0-9][a-z0-9-]{0,31}$`). Способности — из `agentCapabilities`: `loadSession` →
  возобновление после рестарта; `sessionCapabilities.list` → «Вне Perimeter»; `promptCapabilities.image` →
  картинки; `mcpCapabilities.http` / `sse` → MCP. `installed` = последний `initialize` прошёл (таймаут 15 с).
  Рантайм — один процесс на запись (H1.2), без аккаунта: `cmd:session.new {harness: 'acp:<id>', cwd}`. Вход
  `env_var` — значения из `env` записи; `terminal` — подсказка «войдите в терминале».
- **desktop:** «Настройки → Харнесы» (`components/settings/SettingsPage.tsx`, новая вкладка): список, форма,
  «Проверить» — карточка с версией и способностями, ошибка — хвост stderr. Секреты в `env` — как ключи аккаунтов: в
  окно только последние символы.

**Тесты:** `harness/acp/custom.spec.ts` — запись/чтение/нормализация файла, способности из `agentCapabilities`. e2e
на поддельном (`fake-acp-agent.mjs` как «свой агент»): добавить → `cmd:harness.test` → ack с `agentInfo`;
`cmd:session.new` → промпт → ход; `env` записи доходит до процесса.

**Снимки:** «Харнесы» с работающим агентом и с ошибкой (хвост stderr) — обе темы.

**Задачи:**
- [ ] protocol: четыре команды; тесты.
- [ ] `harness/acp/custom.ts`: файл, способности из `agentCapabilities`, рантайм на запись.
- [ ] desktop: вкладка «Харнесы», форма, «Проверить».
- [ ] e2e на поддельном; `npm test`, `npm run typecheck`; снимки, обе темы.

**Зависимости:** H0.3, H2.1–H2.5.

**На настоящий бинарник (R5):** что реально отдают `sessionCapabilities` другие агенты (fork в схеме не найден, хотя
OpenCode его заявляет).

### H6.2. Карточка в «Окружении» и проверка на `opencode acp`

**Пользователь получает.** В «Окружении» — карточка на каждый свой агент: имя, версия, состояние (работает / не
проверен / ошибка последней проверки), способности списком, кнопка «Проверить снова».

- **protocol:** `cmd:env.probe` (`packages/protocol/src/env.ts`) + `agents: [{id, name, version?, state,
  capabilities[]}]`.
- **supervisor:** `envProbe.ts` — карточки своих агентов по последней проверке; `cmd:harness.test` — повтор.
- **desktop:** `components/EnvPage.tsx`, `lib/envSections.ts` — карточки.

**Тесты:** `envProbe.spec.ts` — карточки из `harnesses.json` и последней проверки; e2e на поддельном — карточка
работающего и упавшего агента.

**Снимки:** «Окружение» с карточками — обе темы.

**Задачи:**
- [ ] protocol: `agents` в `cmd:env.probe`.
- [ ] `envProbe.ts`: карточки своих агентов.
- [ ] desktop: карточки в «Окружении».
- [ ] Тесты; `npm test`, `npm run typecheck`; снимки, обе темы.
- [ ] R5: `opencode acp` во временной папке стенда — initialize, способности, вопросы через elicitation,
      `usage_update`, субагенты; результаты — в `research/README.md` §3 и в способностях `acp:<id>`.

**Зависимости:** H6.1, H2.10.

## 5. Задачи на настоящих бинарниках (во временной папке стенда)

Правило то же: на прод — только установщик. Бинарник живёт только в папке стенда (`npm ci --prefix <временная
папка>` из сборки сервера), `HOME` — стенда. Каждая задача: прогон → отличия от предположений → правка в сторях
(строки «на настоящий бинарник») и пометка в `research/README.md` §3. Выводы по форме запросов — в разборы
(`research/codex-recon.md`, `research/gemini-cli-recon.md`, `research/acp-recon.md`).

| # | Задача | Что делать | Куда попадает |
|---|---|---|---|
| R0 | Стенд настоящих бинарников | Временная папка, `HOME` стенда, бинарники 0.174.0 и 0.72.0 в папку; снять схему Codex (`codex app-server generate-json-schema --out`) и выписать формы вариантов входа; решить, чем отвечает модель (развилка ниже) | все R; `research/codex-recon.md` |
| R1 | Codex: нить → ход → элементы → разрешение → steer → interrupt → рестарт → `resume` | Живой цикл против шлюза; попутно: data-URL в `image.url`, окно автосжатия оверлеем `config` на `thread/start`, `thread/started` для нитей субагентов, память процесса и время `thread/resume`, `used` — `total` или `last`, ошибки `turn/steer` без хода, форма `requestUserInput`, `mcpServerStatus/*` и `config/batchWrite` под `experimentalApi`, id нити и `thread/rollback`/`revert`; записать без встраивания: `codex mcp-server`, `externalAgentConfig/import SESSIONS`, `dynamicTools` | H1.2–H1.8, H1.10, H2.9 |
| R2 | Gemini: сессия → промпт → вызовы → разрешение → отмена → рестарт → `session/load` | `--acp` вместе с `--fake-responses` (стенд без токенов); попутно: `session/prompt` среди промпта, `session/load` дважды, `oauth-personal` без браузера (`NO_BROWSER`), формат `chats/session-*.json`, как приходит `ask_user`, `/compress` репликой, жив ли «IDE mode» | H2.2–H2.8, H2.10 |
| R3 | z.ai + Codex | Рецепт из доков против ключа через `env_key`; размышления `glm-5.4` через Responses | H1.7 (открывает шаблон) |
| R4 | Песочницы и Windows | Linux-песочница Codex на ядре VPS и в docker-стеке разработки; Gemini — Docker/Podman; Codex на «Этом компьютере» с Windows | H1.9, H2.10 |
| R5 | `opencode acp` | Что реально отдают `sessionCapabilities`; elicitation-вопросы; `usage_update`; субагенты; fork | H6.1, H6.2; `research/acp-recon.md` |

**Чем отвечает модель на стенде настоящих бинарников** — развилка владельца: (а) ключ z.ai владельца — расход
подписки, нужно явное «да»; (б) без токенов: Gemini — `--fake-responses <файл>` (если работает с `--acp`, R2), Codex
— сестра `fake-gateway.ts` для Responses API, но формат ответов в `research/` нет: сначала один раз записать
настоящий ответ через логирующий шлюз (ключ не печатать и не коммитить).

## 6. Сводная таблица

| Сторя | Срез | Чем проверяется | Что остаётся на настоящий бинарник |
|---|---|---|---|
| H0.1 Золотой эталон и первый шов | 0 | золотой тест; 879 без правок; эталоны стенда | — |
| H0.2 Нейтральный движок и адаптер Claude | 0 | 879 без правок; золотой; spec маппинга; эталоны стенда | — |
| H0.3 `hello.harnesses` и поле `harness` | 0 | spec протокола, `wss.spec.ts`, `state-store.spec.ts`; снимки без изменений | версии бинарников — R0 |
| H0.4 Свой журнал ленты | 0 | `feed/*.spec.ts`; сценарий ресинка в `wss.spec.ts` | — |
| H1.1 Клиент app-server и поддельный | 1 | `rpc.spec.ts`, `client.spec.ts` против поддельного | всё остальное — R1 |
| H1.2 Рантайм на аккаунт, первая нить | 1 | таблица маппинга; e2e «обзор» на поддельном; снимки ленты | data-URL, память, время resume — R1 |
| H1.3 Карточки с вариантами, вопросы | 1 | маппинг запросов; e2e «разреш», «вопрос», «правк», «закрыл»; снимки карточек | формы `requestUserInput` — R1 |
| H1.4 Очередь `steer`, сон, `resume` | 1 | маппинг статусов; e2e «долго», interrupt, сон, смерть процесса; снимки | ошибки `steer`, поведение после отписки — R1 |
| H1.5 Модели, усилия, политика | 1 | `models.spec.ts`; e2e настроек на поддельном; снимки селектов | `ultra` в `turn/start`, `model/list` у шлюза — R1 |
| H1.6 Контекст и ход | 1 | маппинг уведомлений; e2e «долго», «план», «диф», «сжат», «ошибк»; снимки | `used` total/last, окно автосжатия — R1 |
| H1.7 Аккаунт Codex, вход, лимиты | 1 | `profiles.spec.ts`; e2e входа и лимитов на поддельном; снимки | форма входа — R1; рецепт z.ai — R3 |
| H1.8 Fork и «Вне Perimeter» | 1 | маппинг `thread/read`; e2e поиска, подбора, форка; снимки | формат id нити — R1 |
| H1.9 Установка и «Окружение» | 1 | три spec; `npm ci` во временной папке; снимки | песочница, Windows — R4 |
| H1.10 Родные субагенты | 1 | маппинг; e2e «дочерн»; снимки | `thread/started` детей — R1 |
| H2.1 ACP-клиент и поддельный агент | 2 | `client.spec.ts` против поддельного | — |
| H2.2 Рантайм Gemini, первая сессия | 2 | таблица маппинга; e2e «обзор»; снимки ленты | форма промпта с картинкой — R2 |
| H2.3 Режимы и модель | 2 | маппинг `current_mode_update`; e2e смен; снимки меню | состав режимов и моделей — R2 |
| H2.4 Разрешения и `ask_user` | 2 | маппинг; e2e «разреш», «диф», «отмена», «вопрос»; снимки | форма `ask_user` — R2 |
| H2.5 Очередь `client`, `session/load` | 2 | e2e «долго», отмена, смерть процесса; снимки | промпт среди промпта, `load` дважды — R2 |
| H2.6 Сжатие, порог хранения | 2 | unit `settings.json`; e2e «сжат»; снимки | `/compress` в ACP — R2 |
| H2.7 Вход и аккаунт «Gemini» | 2 | e2e с `FAKE_ACP_AUTH=1`; снимки | `oauth-personal` без браузера, Vertex — R2 |
| H2.8 «Вне Perimeter» | 2 | unit читателя; e2e поиска и подбора; снимки | формат `chats/` — R2 |
| H2.9 MCP в Codex и Gemini | 2 | e2e обоих поддельных; снимки вкладки | `experimentalApi` у MCP-методов — R1 |
| H2.10 Установка и «Окружение» | 2 | три spec; `npm ci` во временной папке; снимки | Node, Docker/Podman — R2, R4 |
| H6.1 Свой ACP-агент: запись | 6 | `custom.spec.ts`; e2e на поддельном; снимки | `sessionCapabilities` — R5 |
| H6.2 Карточка в «Окружении», `opencode acp` | 6 | `envProbe.spec.ts`; e2e; снимки | сам `opencode acp` — R5 |

## 7. «Проверить на бинарнике» из `research/README.md` §3 — привязка

| Пункт §3 | Задача | Сторя |
|---|---|---|
| 1. `codex mcp-server` (инструменты, `conversationId`) | R1 — только записать, что есть в 0.174.0 | вне этих срезов (инструменты Периметра, `harness.md` §14.5) |
| 1. `thread/rollback` или `thread/revert` | R1 | H1.8 (знать), сама функция — потом |
| 1. `externalAgentConfig/import SESSIONS` | R1 — записать поведение | вне этих срезов (переезд, срез 4) |
| 1. `dynamicTools` + `item/tool/call` | R1 — записать наличие | вне этих срезов (§14.5) |
| 1. принимают ли `image.url` data-URL | R1 | H1.2 |
| 1. окно автосжатия оверлеем `config` на `thread/start` | R1 | H1.6 |
| 1. приходят ли `thread/started` для нитей субагентов | R1 | H1.10 |
| 1. память процесса и время `thread/resume` | R1 | H1.2, H1.4 |
| 1. Linux-песочница на ядре VPS | R4 | H1.9 |
| 2. `--acp` вместе с `--fake-responses` | R0, R2 | все Gemini-стори (стенд без токенов) |
| 2. `session/prompt` во время активного промпта | R2 | H2.5 |
| 2. `session/load` дважды | R2 | H2.5 |
| 2. вход `oauth-personal` без браузера (`NO_BROWSER`) | R2 | H2.7 |
| 2. формат файлов `chats/session-*.json` | R2 | H2.8 |
| 2. жив ли «IDE mode» в ACP | R2 | вне этих срезов (дифы Gemini в панели, §14.7) |
| 3. z.ai + Codex: рецепт против env-ключа; размышления `glm-5.4` | R3 | H1.7 |
| 4. ACP-агенты не из большого трёх: что отдают `sessionCapabilities` | R5 | H6.1, H6.2 |

## 8. Что остаётся на потом

- **Claude читает журнал первым.** В H0.4 журнал пишется для всех, а читается только у `harness ≠ claude`. Перевод
  Claude — отдельная сторя после срезов 1–2, со сверкой на стенде двух раздач одной сессии (журнал и транскрипт).
- **`nativeId` в реестре.** На проводе и в реестре поле остаётся `claudeSessionId` (для Codex там id нити, для
  Gemini — `sessionId`): весь механизм resume/очереди/форка уже keyed на него. Переименование — механическая правка,
  не блокирует ни одну сторю.
- **Срезы 3–5** (`harness.md` §16): шина, переиспользование сессий, арена, продолжение по квоте, кросс-ревью.
- **Codex:** `thread/goal`, родное ревью, привязки к pull request, откат хода (§14). **Gemini:** несколько
  аккаунтов через свой `HOME`, дифы в панели «Изменения».

## Приложение А. Уточнения к `harness.md` §5

Без них адаптер Claude не воспроизводит нынешние кадры, а менеджер не узнаёт о реплике, взятой Codex'ом.

1. **События.** В `HarnessEvent` не хватало `thinking {signature, text}` (журнал `thinking.log` — хук
   `onThinking`) и `subagent {phase: 'start' | 'message' | 'stop', parentToolUseId}` (кадры `event:subagent.*` у
   Claude; событие `child` из §5 — это кадр `event:session.child` для Codex, другое).
2. **Ответ на карточку.** В `HarnessSession` нет метода ответа. Добавляется
   `respondPermission(requestId, answer)` — нейтральный ответ: `{decision, answers?}` (варианты харнеса) или
   `{behavior: 'allow' | 'deny', updatedInput?, updatedPermissions?}` (Claude).
3. **Очередь.** У `send` во входе появляется `clientTag?`, в событиях — `queue.taken {clientTag}`: у Claude взятие
   реплики сверяется по транскрипту, у Codex — ответом `turn/steer`, у ACP её и нет (очередь `client`).
4. **Способности.** В `HarnessCaps` нет `reasoning: 'text' | 'summary'`, а в нынешней `ProviderCaps`
   (`apps/desktop/renderer/src/lib/providers.ts`) оно есть — добавляется, иначе окно потеряет признак при переходе
   на `hello.harnesses`.
5. **Рантайм.** `HarnessRuntime.open(ctx)` вызывается и для возобновления (`nativeId` задан → `thread/resume` /
   `session/load`); `release()` — на сессию, не на процесс; смерть процесса — событие `dead` во всех сессиях
   рантайма.

