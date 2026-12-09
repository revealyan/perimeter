# Харнесы: Codex, Gemini и любой ACP — как встроить в Perimeter (06.12.2026)

Статус: **проект, ждёт решений владельца по §19**. Факты о харнессах — `research/README.md` (сводка по трём
и список непроверенного) и разборы рядом: `codex-recon.md`, `gemini-cli-recon.md`, `acp-recon.md` (сверено
06.12.2026 по первоисточникам, без установки бинарников на сервер). Связанное: матрица возможностей и слоты —
`design-system.md` §4, открытые задачи — `backlog.md`.

Запрос владельца: «завести кодекс, джемини сли как инфру, чтоб можно было разный харнес юзать; продумать
переиспользование сессий, взаимодействие двух агентов и что ещё прикольно встроить».

Слова. **Харнес** (в коде и кадрах сегодня — `provider`) — кто крутит сессию: Claude Code, Codex, Gemini CLI.
**Провайдер** — у кого харнес берёт модель (Anthropic, z.ai, OpenAI, Google). Один харнес может ходить к разным
провайдерам: Codex умеет в GLM от z.ai по официальному рецепту, Claude Code у владельца уже ходит.

---

## 1. Чего хотим

1. Codex и Gemini CLI — как инфраструктура: ставятся продуктом (установщик на сервер, докачка движка на «Этом
   компьютере»), видны в «Окружении», у каждого свои аккаунты, модели, лимиты, MCP.
2. Любой следующий харнес — через один вход, без нового движка на каждого.
3. Сессии переиспользуются: возобновляются после всего, подбирают начатые вне Perimeter, ветвятся, передаются
   другому харнесу.
4. Два агента общаются независимо от того, кто они: делегирование, вопрос, ревью — между любыми двумя сессиями.
5. Поверх этого — то, чего нет ни у одного по отдельности: сравнение агентов, ревью чужим харнессом,
   продолжение по квоте.

---

## 2. Где Perimeter держится за Claude

Прочитано по коду; «что делать» — срезами из §16.

| Место | Что завязано на Claude | Что делать |
|---|---|---|
| `session/engine.ts` | маппинг `SdkMsg` → кадры (`stream_event`, `assistant`, `user`, `result`, `compact_boundary`, `rate_limit_event`); карточки через `canUseTool` + `AbortSignal` | движок ест нейтральные `HarnessEvent`; маппинг SDK уезжает в адаптер Claude |
| `session/sdk.ts`, `session/types.ts`, `pool.ts` | Agent SDK: `query()`, `prewarm`, путь к бинарю | остаются целиком — это и есть адаптер Claude |
| `session/manager.ts` | `claudeSessionId`; `resumeFactory`/`forkFactory` = новые процессы; сверка очереди по транскрипту (`queueTakenProbe`); сон и `maxLive` — про процессы | `nativeId`; стратегия очереди и сна — по способностям харнеса; лимит живых — про рантаймы |
| `supervisor.ts` | `buildOptions` (env профиля), `factoryFor` с in-process MCP делегирования, пул, `modelsFetcher`/`usageFetcher` через SDK | реестр харнессов: каждая часть — у своего адаптера |
| `profiles.ts`, `accounts.ts`, `mcp.ts` | профиль = `CLAUDE_CONFIG_DIR` + `ANTHROPIC_*`; вход `claude auth login`; MCP через `claude mcp` | у профиля поле `harness`; операции аккаунта — интерфейс адаптера |
| `transcript.ts`, `thinkingStore.ts`, `sessionSearch.ts` | транскрипт Claude: ресинк ленты, сверка очереди, «Вне Perimeter», картинки из истории | своя лента — источник ресинка для всех; транскрипт остаётся для adopt и очереди Claude |
| `delegate.ts` | `createSdkMcpServer` — инструмент делегирования живёт внутри процесса Claude | шина: stdio MCP-сервер `perimeter` + нейтральная логика |
| `protocol/src/frames.ts` | `providerIdSchema` = два значения; `claudeSessionId`; `usage.source` = два значения; карточка разрешений по форме `canUseTool`; `event:session.init` с полями Claude | аддитивные поля и события (§7) |
| рендерер: `lib/providers.ts`, `supervisor.ts`, `feedModel.ts`, `toolFormat.ts`, `AccountsSettings.tsx` | матрица возможностей зашита в клиенте; форматтеры по именам инструментов Claude (Bash, Read, Edit…); шаблоны Anthropic/z.ai | способности приходят с сервера; форматтеры по типам вызовов; аккаунты группами по харнесу |
| `migrate.ts`, `migrateImport.ts`, `migratePackage.ts` | пакет перевозит папки Claude-аккаунтов и транскрипты | + `~/.codex` и `~/.gemini` аккаунтов Perimeter |
| `envProbe.ts`, `perimeter-server.sh`, «Возможности сервера» | движок один — Claude Code | + Codex, Gemini CLI; версии пинуются |

Что не трогаем: менеджер сессий (реестр, `seq`, вывод состояний, очередь, персист), WSS-сервер, панели, клиентский
кэш — они уже работают с кадрами, а не с SDK.

---

## 3. Главные решения

1. **Нейтральная шина событий.** Движок сессии не знает про SDK: он получает `HarnessEvent` от адаптера и делает
   то, что делает сейчас (карточки, interrupt, флаги). Кадры в окно — прежние плюс добавки; `PROTOCOL_VERSION`
   не трогаем.
2. **Рантайм вместо процесса.** У Codex и Gemini один процесс держит много сессий. «Сессия уснула» = выгружена из
   памяти, пробуждение — RPC без подъёма процесса. Claude — вырожденный случай: рантайм на одну сессию, он же процесс.
3. **Своя лента.** Supervisor пишет нормализованный журнал событий каждой сессии. Ресинк после обрыва и открытие
   старой сессии одинаковы для всех харнессов; чужие форматы читаются, только когда подбираем чужую сессию.
4. **Шина агентов.** Один stdio MCP-сервер `perimeter` с делегированием и вопросами — его подключают все
   харнесы. In-process вариант для Claude остаётся транспортом, логика — общая.
5. **Codex — через app-server, Gemini — через ACP.** Тот же ACP-клиент — универсальный вход для остальных.
6. **Способности — с сервера.** `hello.harnesses[]` с матрицей; зашитая в клиенте `PROVIDERS` — запасная, на
   случай старого supervisor'а.
7. **Ничего руками.** Харнесы ставит продукт; версии пинуются в lock; схему Codex генерируем из бинарника и
   сравниваем при апгрейде.

---

## 4. Архитектура

```
окно ── кадры (protocol) ── WssServer ── SessionManager ── SessionEngine ── HarnessSession
                                                                             │ HarnessEvent
              ┌──────────────────────────────┴────────────────┐
        адаптер claude                              адаптеры codex и acp (gemini, свой агент)
   процесс на сессию (SDK, как сейчас)         рантайм на аккаунт
   пул тёплых, транскрипт, thinking.log        codex app-server │ gemini --acp │ <команда ACP>
              │                                                    │
              └──────────────── шина `perimeter` (stdio MCP) ─────┘
                                   делегирование, вопросы, ревью
```

Раскладка в `packages/supervisor/src/`:

```
harness/types.ts        HarnessEvent, HarnessSession, HarnessRuntime, HarnessCaps, HarnessAccount
harness/caps.ts         способности по умолчанию (уходят в hello.harnesses)
harness/registry.ts     id → адаптер; версии, probe
harness/claude/         sdk.ts, mapping.ts (маппинг SDK), transcript.ts, thinkingStore, pool, accounts, mcp
harness/codex/          client.ts (JSON-RPC по stdio), runtime.ts, mapping.ts, accounts.ts, models.ts
harness/acp/            client.ts (ACP-клиент), runtime.ts, mapping.ts
harness/gemini/         специфика ACP-агента Gemini: режимы, модели, /compress, --list-sessions, подставные ответы
bus/                    шина: инструменты + stdio MCP-сервер (вместо delegate.ts)
feed/                   свой журнал ленты
session/engine.ts       общий: ест HarnessEvent (карточки, interrupt, флаги — как сейчас)
```

---

## 5. Контракт харнеса

```ts
export type HarnessId = 'claude' | 'codex' | 'gemini' | `acp:${string}`;

/** Способности — их клиент спрашивает вместо «если codex». */
export interface HarnessCaps {
  topology: 'process-per-session' | 'server-per-account';
  nativeIdAtOpen: boolean;      // id сессии известен до первого хода
  fork: boolean; listForeign: boolean; readHistory: boolean;   // история без возобновления
  queue: 'cli' | 'steer' | 'client';                          // §11
  permissions: 'cards' | 'policy' | 'acp';
  permissionOptions: boolean;  // «до конца сессии» и прочие варианты ответа
  questions: boolean;
  modes: 'claude' | 'policy' | 'acp';                         // селект режимов в поле ввода
  modelLive: boolean; effortLive: boolean; effortFromProvider: boolean;
  contextUsage: boolean; contextBreakdown: boolean; contextWindow: boolean;
  compactNow: boolean; compactWindow: boolean; compactTrigger: 'message' | 'rpc';
  cost: boolean; limits: boolean;
  images: boolean; liveToolOutput: boolean; turnDiff: boolean; plan: boolean;
  nativeSubagents: boolean; childThreads: boolean;            // дети видны как отдельные сессии
  rulesFiles: string[];        // CLAUDE.md | AGENTS.md | GEMINI.md
}

/** Сессия — то, что движок получает вместо QueryLike. */
export interface HarnessSession {
  events: AsyncIterable<HarnessEvent>;
  send(input: { text: string; images?: string[]; turnId?: string }): Promise<void>;
  interrupt(): Promise<void>;
  setModel?(model: string): Promise<void>;
  /** режим Claude | политика и песочница | id режима ACP */
  setMode?(mode: unknown): Promise<void>;
  setEffort?(effort: string | null): Promise<void>;
  compact?(): Promise<void>;
  context?(): Promise<unknown>;
  /** отпустить сессию; рантайм живёт, пока нужны другие (для Claude — остановить процесс) */
  close(): Promise<void>;
}

/** Рантайм — процесс, который держит сессии (Claude: по одному на сессию). */
export interface HarnessRuntime {
  open(ctx: { profile: string; cwd: string; nativeId?: string; spawn: SpawnInfo }): Promise<HarnessSession>;
  release(): Promise<void>;        // сосчитали ссылки, простой → погасить
  fork?(nativeId: string): Promise<HarnessSession>;
}

/** Аккаунт харнеса — то, что profiles.ts сегодня делает руками для Claude. */
export interface HarnessAccountAdapter {
  probe(profile): Promise<{ loggedIn: boolean; info?: string }>;
  /** браузер на сервере / код устройства / ключ */
  login(profile, method: string, ui: LoginUi): Promise<void>;
  models(profile): Promise<ModelInfoFrame[]>;
  limits?(profile): Promise<UsageWindow[] | null>;
  /** список, добавить, удалить — в своём формате харнеса */
  mcp?(profile): Promise<McpAdapter>;
}
```

События — ровно то, что движку нужно для сегодняшних кадров:

```ts
export type HarnessEvent =
  | { type: 'ready'; nativeId?: string; model?: string; modes?: unknown; models?: unknown }
  | { type: 'turn.start'; turnId?: string }
  | { type: 'delta'; kind: 'text' | 'thinking' | 'tool_input'; delta: string; tool?: string }
  | { type: 'assistant'; messageId: string; block: ContentBlock }
  | { type: 'tool.result'; toolUseId: string; result?: unknown; isError?: boolean }
  | { type: 'tool.output'; toolUseId: string; chunk: string }              // живой вывод команды
  | { type: 'permission.ask'; requestId: string; request: PermissionAsk; cancel: () => void }
  | { type: 'permission.expire'; requestId: string; reason: string }
  | { type: 'plan'; steps: Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' }> }
  | { type: 'diff'; diff: string }
  | { type: 'usage'; used?: number; size?: number; costUsd?: number }
  | { type: 'limits'; windows: unknown }
  | { type: 'compact'; phase: 'start' | 'done' | 'failed'; preTokens?: number; postTokens?: number; summary?: string }
  | { type: 'retry'; attempt: number; maxRetries: number; delayMs: number; status: number | null; error: string }
  | { type: 'child'; phase: 'start' | 'update' | 'stop'; nativeId: string; title?: string; status?: string }
  | { type: 'turn.end'; status: 'completed' | 'interrupted' | 'failed'; error?: { message: string; code?: string } }
  | { type: 'notice'; text: string }
  | { type: 'dead'; reason: string };

export interface PermissionAsk {
  kind: 'tool' | 'command' | 'file_change' | 'network' | 'mcp' | 'question' | 'delegate';
  toolName: string; title?: string; input?: unknown;
  /** варианты ответа; нет — как сегодня («разрешить / отклонить») */
  options?: Array<{ id: string; label: string; description?: string }>;
  diffs?: Array<{ path: string; diff: string }>;
  questions?: Question[];      // как AskUserQuestion сегодня
  timeoutMs?: number;
}
```

Движок остаётся прежним по духу: копит незакрытые карточки, знает про interrupt, гасит карточки при остановке,
мапит события в кадры. Менеджер выводит состояния из кадров, как сейчас. Развилки — §19.

---

## 6. Топология и жизненный цикл

| | Claude | Codex | Gemini (ACP) |
|---|---|---|---|
| рантайм | процесс на сессию | `codex app-server` на аккаунт (`CODEX_HOME`) | `gemini --acp` на аккаунт |
| живая сессия | процесс | нить загружена в память | сессия в памяти процесса |
| «остыла» | процесс погашен, транскрипт на диске | отписка, сервер выгрузит нить через 30 минут | сессии в памяти, пока жив процесс |
| пробуждение | подъём процесса с `--resume`, ~0,4 с | `thread/resume` без подъёма процесса (время — замерить) | `session/load` |
| после рестарта supervisor'а | `--resume` (как сейчас) | `thread/resume` по сохранённому `nativeId` | `session/load` по `nativeId` |
| смерть процесса | сессия → `dead`, возродится сообщением | все сессии рантайма → `dead` | все сессии процесса → `dead` |
| лимит живых | `maxLive` по памяти (как сейчас) | один рантайм на аккаунт; простой процесса → погасить | то же |
| память | ~150–250 МБ на процесс | замерить на стенде | Node + бандл ~25 МБ на диске: замерить |

Правила. Для `server-per-account` рантайм гаснет после N минут без живых ходов и подписок (сессии «остывают» всей
пачкой и так же быстро поднимаются). `cmd:session.wake` = `thread/resume` / `session/load` заранее. Гашение одной
сессии не трогает рантайм, если в нём есть другие живые: `HarnessSession.close()` отпускает сессию, а не процесс.

Два следствия для кода: `manager.send()` мёртвой сессии делает `respawn()` → адаптер зовёт `resume`/`load`, а не
поднимает процесс; `liveCount()` считает процессы Claude, рантаймы идут отдельным лимитом (их не больше числа
аккаунтов).

---

## 7. Протокол: что добавляется

Всё аддитивно, номер версии не меняется. Неизвестные поля клиент отбрасывает (zod убирает лишние ключи),
неизвестные типы кадров игнорирует — та же прямая совместимость, что и раньше.

- **`sessionSummary.harness?: string`** — новое поле рядом с `provider` (`'claude' | 'codex' | 'gemini' |
  'acp:<id>'`). `provider` остаётся для совместимости и пишется только для claude/codex: новые значения в его
  enum не добавляем, иначе старый клиент отвергнет весь `hello` (в старом клиенте это строгий enum).
- **`event:hello.harnesses: [{id, name, version?, installed, caps}]`** — способности с сервера.
- **`event:session.init`**: + `harness?`, `modes?: [{id, name}]`, `models?: ModelInfoFrame[]`; родной id сессии
  едет в существующем поле `claudeSessionId` (это просто строка) — новое поле на проводе не нужно.
- **`event:permission.request`**: + `kind?`, `title?`, `options?`, `diffs?`, `timeoutMs?`, `turnId?`, `allowOther?`.
  **`cmd:permission.respond`**: + `decision?` (id варианта), `answers?`.
- **`event:permission.result`** с `behavior: 'timeout'` — когда харнес сам закрыл запрос (`serverRequest/resolved`
  в Codex, отмена промпта в ACP).
- **новые кадры**: `event:tool.output {toolUseId, chunk}` — вывод команды потоком; `event:session.usage {used,
  size, costUsd?}`; `event:turn.diff {diff}` — готовый диф за ход; `event:turn.plan {steps}` — план со статусами;
  `event:session.child {phase, nativeId, parentNativeId?, title?, status?}` — родные субагенты харнеса.
- **`event:turn.result`**: + `errorCode?` (Codex: `codexErrorInfo` — `UsageLimitExceeded`,
  `ContextWindowExceeded`, `HttpConnectionFailed`…), `stopReason?` (ACP: `refusal`, `max_turn_requests`).
- **`usageInfo`**: + `harness?: string` — новые источники лимитов не в enum.
- **`cmd:session.new` и `cmd:session.settings`**: + `harness?`, `policy?: {approval, sandbox}` (Codex),
  `modeId?` (ACP); **новые команды**: `cmd:harness.probe`, `cmd:harness.login.*`, `cmd:session.handoff`,
  `cmd:session.arena`, `cmd:bus.*` (настройки шины).

Пример карточки от Codex и фрагмент `hello`:

```json
{ "type": "event:permission.request", "requestId": "…", "kind": "command", "toolName": "shell",
  "title": "npm test", "input": { "command": "npm test", "cwd": "/home/perimeter/projects/perimeter" },
  "options": [
    { "id": "accept", "label": "Разрешить" },
    { "id": "acceptForSession", "label": "До конца сессии" },
    { "id": "decline", "label": "Отклонить" } ] }

{ "type": "event:hello", "harnesses": [
  { "id": "claude", "name": "Claude Code", "version": "2.1.337", "installed": true,
    "caps": { "topology": "process-per-session", "queue": "cli", "permissions": "cards", "cost": true } },
  { "id": "codex", "name": "Codex", "version": "0.174.0", "installed": true,
    "caps": { "topology": "server-per-account", "queue": "steer", "permissions": "policy", "turnDiff": true } },
  { "id": "gemini", "name": "Gemini CLI", "installed": false, "caps": { "queue": "client" } } ] }
```

---

## 8. Аккаунты, модели, лимиты, MCP

| | Claude | Codex | Gemini |
|---|---|---|---|
| изоляция аккаунта | папка `accounts/<slug>` → `CLAUDE_CONFIG_DIR` | папка → `CODEX_HOME` (`config.toml`, `auth.json`, сессии) | переменной нет (домашняя папка жёстко `~/.gemini`) → v1: один аккаунт на среду, как «аккаунт supervisor'а»; дальше — свой `HOME` с симлинками общего (приём уже есть у Claude) |
| вход | браузер на сервере, токен подписки, ключ | ключ API; ChatGPT — **код устройства** (ссылка и код показываем владельцу, серверу браузер не нужен) или браузер на сервере | ключ API, Vertex (env); «Sign in with Google» — ссылкой и кодом (`NO_BROWSER`); в ACP ключ и шлюз передаются в `authenticate` и живут в памяти процесса |
| модели | `supportedModels()`, `/v1/models` | `model/list` (усилия — списком от модели) | `session/new` → `models.availableModels`; `--list-models` |
| лимиты | подписка, z.ai | `account/rateLimits/read`: окна, процент, сброс, тариф, сбросы-кредиты | нет; только токены и стоимость за ход |
| провайдер моделей | env шлюза | `[model_providers.<id>]` в config.toml аккаунта; z.ai — по официальному рецепту (`base_url = https://api.z.ai/api/v1`, `wire_api = "responses"`), ключ через `env_key` | ключ Gemini API / Vertex / шлюз «протокола Google» |
| MCP | `claude mcp add -s user` | `config/batchWrite` в config.toml аккаунта (руки не нужны) | `gemini mcp add -s user` либо передача серверов в `session/new` без записи в файл |
| правила | `CLAUDE.md` | `AGENTS.md` (Codex умеет импортировать из Claude Code сам) | `GEMINI.md`, может сослаться на `CLAUDE.md` строкой `@CLAUDE.md` |

«Аккаунты и модели» группируются по харнесу; «Добавить аккаунт» предлагает типы только установленных харнессов.
Шаблон «z.ai для Codex» появляется после проверки рецепта на бинарнике (§16, срез 1).

---

## 9. Разрешения → карточки

| Ситуация | Claude | Codex | Gemini (ACP) |
|---|---|---|---|
| команда | карточка `Bash` | `item/commandExecution/requestApproval`: «Разрешить / До конца сессии / Отклонить» | `request_permission` на `run_shell_command` |
| правка файла | карточка Edit/Write или `acceptEdits` | `item/fileChange/requestApproval` с дифами и `grantRoot` | `write_file` / `replace` с дифом в `content` |
| доступ в сеть | — | отдельный запрос по `networkApprovalContext` (хост и протокол) | — |
| MCP-инструмент | карточка `mcp__…` | подтверждение apps (Accept / Decline / Cancel) | `request_permission` с именем сервера в `_meta` |
| вопрос | AskUserQuestion | `item/tool/requestUserInput`: 1–3 вопроса, свободный ответ, таймаут | инструмент `ask_user` (1–4 вопроса) — как он приходит по ACP, проверить |
| режимы | шесть режимов | два селекта: политика (`on-request` / `never`) и песочница (`read-only` / `workspace-write` / `danger-full-access`) | режимы из `availableModes`: `default`, `auto_edit`, `yolo`, `plan` |
| «всегда разрешать» | `updatedPermissions` | `acceptForSession` | `allow_always` |
| харнес закрыл запрос | отмена через `AbortSignal` | `serverRequest/resolved` | отмена промпта |

Состояния сессии не берём у харнеса (`thread/status/changed` в Codex игнорируем): менеджер выводит их из
наших кадров, как сегодня.

---

## 10. Лента → кадры

Общий принцип: чужой харнес мапится в кадры Claude-формы; имена инструментов другие, окно показывает незнакомые
общим форматтером (он уже есть). Поэтому лента, диф-панель и «Задачи» не переписываются.

**Codex.** `thread/start` → `ready` (`nativeId` = id нити; «запускается» → «готова» до первого хода, как у
разбуженной сессии Claude). `item/agentMessage/delta` → `stream.delta` текста; `item/reasoning/summaryTextDelta`
и `textDelta` → размышления. `item/started` команды, правки или MCP-вызова → «выполняет…» (как сегодня, строка
активности). `item/commandExecution/outputDelta` → `event:tool.output`. `item/completed`: `agentMessage` → текст;
`commandExecution` → вызов инструмента `shell {command, cwd}` и результат `{output, exitCode, durationMs}`;
`fileChange` → `apply_patch {changes}` и результат; `mcpToolCall` → `mcp__<server>__<tool>`; `webSearch`,
`imageView` → вызовы с теми же именами. `turn/plan/updated` → `event:turn.plan`; `turn/diff/updated` →
`event:turn.diff`; `thread/tokenUsage/updated` → `event:session.usage` (`size` = `modelContextWindow`; что считать
`used` — `total` или `last`, сверить на бинарнике). Элемент `contextCompaction` → `event:context.compact`.
`turn/completed` → `event:turn.result` (`interrupted` → тихий «остановлено», ошибка → `errorCode`).
`collabAgentToolCall` и `subAgentActivity` → `event:session.child`. Серверные запросы → карточки (§9).

**ACP (Gemini и любые другие).** `session/new` → `ready` (`nativeId`, режимы, модели). `agent_message_chunk` →
текст, `agent_thought_chunk` → размышления. `tool_call` в работе → «выполняет…», диф из `content.diff` показывается
сразу; `tool_call_update` завершился → вызов инструмента (`name`, `rawInput`) и результат (`rawOutput`).
`plan` → `event:turn.plan`; `usage_update` → `event:session.usage` (токены и стоимость). `request_permission` →
карточка с вариантами. Ответ `session/prompt`: `end_turn` → ход завершён, `cancelled` → «остановлено», иначе —
ход с ошибкой и кодом причины.

Имена инструментов Gemini: `run_shell_command`, `read_file`, `read_many_files`, `write_file`, `replace`, `glob`,
`grep_search`, `list_directory`, `google_web_search`, `web_fetch`, `write_todos`, `ask_user`, `enter_plan_mode`,
`exit_plan_mode`, `tracker_*`, `update_topic`, `activate_skill`.

Клиент: `lib/providers.ts` остаётся запасной матрицей; при наличии `hello.harnesses` окно берёт способности оттуда.
`ProviderSlot` и `has()` не меняются. «Задачи» у Codex и ACP — из `event:turn.plan` вместо проигрывания
TaskCreate/TaskUpdate.

---

## 11. Очередь реплик и своя лента

Очередь остаётся собственностью supervisor'а (решение 30.11), меняется только способ узнать, что агент взял реплику:

| `caps.queue` | Кто | Как |
|---|---|---|
| `cli` | Claude | как сейчас: реплика уходит в stdin, взятие сверяется по транскрипту |
| `steer` | Codex | идёт ход — `turn/steer` с `expectedTurnId`; ответ `turnId` = реплика принята («подмешана в ход»), снимается с очереди концом хода; хода нет — `turn/start` |
| `client` | Gemini, ACP | подмешивания нет (один промпт на сессию): реплика честно ждёт в очереди supervisor'а конца промпта и уходит следующей |

Тот же механизм решает доставку итога воркера родителю любого харнеса (§13).

**Своя лента.** Сегодня ресинк глубже ринга (2000 кадров — меньше одного длинного хода) читает транскрипт
Claude; у Codex и Gemini своего читателя нет, а формат файлов Gemini внутренний. Решение: supervisor пишет
`~/.perimeter/feeds/<sessionId>.jsonl` — все кадры сессии, кроме дельт, терминала и браузера (тот же фильтр, что
уже стоит перед сверкой очереди), с их `seq`. Пишется там же, где персист реестра (с той же коалесценцией).
`transcript.get`: ринг → свой журнал → для сессий Claude, начатых до журнала, прежний путь по транскрипту.
Размышления новых харнессов приходят текстом и попадают в журнал — журнал `thinking.log` им не нужен. Картинки в
результатах — как сегодня пометкой, сама картинка по запросу (`transcript.image`: Claude — из транскрипта, Codex —
`thread/items/read`). Журнал не растёт от дельт и снимков — на порядки легче транскрипта Claude.

---

## 12. Переиспользование сессий: пять смыслов

1. **Возобновление.** Перезапуск supervisor'а, простой, обрыв: у каждого харнеса свой `resume` (§6), у Perimeter —
   единое «остывшая → проснётся сообщением». Для Codex и Gemini это RPC без подъёма процесса.
2. **Чужие сессии.** «Вне Perimeter» ловит и их: Codex — `thread/list` по `cwd` (источники `cli`, `vscode`, `exec`),
   Gemini — `--list-sessions` и файлы `chats/` проекта. Заведение — запись в реестре с готовым `nativeId`, дальше
   `resume`/`load`; история для показа — у Codex `thread/read {includeTurns}`, у Gemini — файл сессии.
3. **Ветвление.** Форк — у Claude (`forkSession`) и Codex (`thread/fork`); у Gemini в ACP его нет. Шаблон
   «сессия как заготовка»: форк N раз с одной вводной на пачку однотипных задач — работает там, где есть форк.
4. **Эстафета — продолжить в другом харнессе.** Нативного «продолжить ту же сессию» нет ни у кого (в Codex
   `thread/resume {history}` помечен «DO NOT USE»; `externalAgentConfig/import SESSIONS` — проверить, что он делает
   с транскриптами Claude). Рабочий путь — **вводная**: `/handoff <харнес>` просит текущего агента написать
   самодостаточную передачу (цель и критерий готовности; что сделано — файлы, ветка, коммиты, незакоммиченное;
   состояние и следующие шаги; подводные камни и что не трогать; открытые вопросы), в новом харнесе заводится
   сессия того же проекта — в той же папке или в своей копии — и первой репликой получает вводную и ссылку на
   предшественника («нужен контекст — спроси через `ask`»). В обеих лентах плашки «продолжено в …» / «принято из
   …», как у переезда между средами. Обогащение для Codex — `thread/inject_items` с историей: на потом.
5. **Переезд между серверами.** Пакет везёт и папки Codex/Gemini аккаунтов Perimeter: `config.toml` с шлюзами
   (там может лежать ключ — архив с ключами это уже «как пароль»), сессии. Входы OAuth не возим — refresh-токены
   вращаются, два сервера выбьют друг друга (то же решение, что для Claude). У Gemini сессии привязаны к хешу
   пути проекта — при другой раскладке папок на цели они не найдутся: проверяется на стенде.

Отдельно: Gemini по умолчанию **чистит сессии старше 30 дней** (`general.sessionRetention`) — в настройках
аккаунта Perimeter поднимает порог, иначе история «остывшей» сессии исчезнет сама.

---

## 13. Взаимодействие агентов

**Уровни.**

- **Шина Perimeter — главный.** stdio MCP-сервер `perimeter` с инструментами:
  - `delegate({account, prompt, model?, name?})` — асинхронно: воркер-сессия того же проекта (в git — свой
    worktree, как сейчас), итог вернётся родителю сообщением;
  - `list_peers()` — сессии проекта: id, имя, харнес, состояние;
  - `send_message({session, text})` — реплика в чужую сессию;
  - `ask({session, question, timeout_s?})` — вопрос с ожиданием: ответ = итог следующего хода той сессии;
  - `review({target, account?})` — ревью изменений: Codex — родной `review/start`, иначе сессия-ревьюер только
    на чтение.

  Аккаунт теперь несёт харнес, поэтому «делегировать в Codex» или «спросить Gemini» — это выбор аккаунта, а не
  новая сущность. Карточка «Разрешить делегирование» — наша, одинаковая для всех: инструменты сервера
  `perimeter` в настройках харнеса разрешены (Claude — как сейчас; Codex — `tools.<tool>.approval_mode = auto`
  для сервера; Gemini — правило политики), а спрашивает сам обработчик в supervisor.
- **Родные субагенты харнеса — не мешаем.** Codex показывает детей отдельными нитями → `event:session.child` →
  вложенные строки в сайдбаре (просмотр; прямого ввода Codex им не даёт). Claude — как сейчас (`nativeAgents` на
  аккаунт). Gemini — как вызов инструмента.
- **Харнес как MCP-инструмент** (`codex mcp-server`: `codex`, `codex-reply`) — не берём: задача идёт молча,
  продолжение разговора сломано (issues #3712, #8388, #8580).
- **A2A** (Gemini умеет удалённых субагентов) — Perimeter как A2A-агент: идея на потом, нужен HTTP-слушатель.

**Доставка в занятого родителя** — по `caps.queue`: `steer` → `turn/steer`, `cli` → в stdin (как сейчас),
`client` → в очередь supervisor'а до конца промпта. Глубина делегирования остаётся 1.

**Шаблоны.** Ведущий и воркеры (N параллельных однотипных задач на другом аккаунте, чтобы беречь квоту — уже
работает внутри Claude, становится кросс-харнессным). Вопрос соседу: из сессии на GLM спросить Gemini с его
большим окном «что здесь делает X», не покидая сессии. Ревью чужим харнессом: Claude правит, Codex ревьюит
незакоммиченное — карточкой в ленте Claude, «исправить» возвращает замечания ему же. Эстафета (§12.4). Арена и
критик (§14). Планировщик и исполнитель: план в режиме `plan` одного харнеса, исполнение другим — на потом.

---

## 14. Что ещё встроить

По ценности для владельца; цена — размером среза в §16.

1. **Арена — один промпт в N агентов.** `cmd:session.arena`: GLM в Claude Code, GPT в Codex, Gemini — три ленты
   на один вопрос, страница «Сравнение» с ответами рядом, «продолжить в этой» и «собрать лучшее» (отдать все
   ответы одному агенту на синтез). Для `internal-benchmarks` — готовый прогон: одна задача, N исполнителей.
2. **Продолжение по квоте.** Ход упал по лимиту (z.ai 429/1113, Codex `UsageLimitExceeded`) → карточка: «ждать до
   сброса» (время из лимитов) или «продолжить в …» — список аккаунтов, у которых квота есть, → эстафета.
3. **Кросс-ревью кнопкой.** «Ревью в …» в шапке сессии: Codex — родное ревью ветки или незакоммиченного, любой
   другой — сессия-ревьюер только на чтение; замечания карточкой, «исправить» — обратно автору.
4. **Критик.** Настройка сессии «второй агент смотрит»: после каждого хода его итог и сводка правок уходят
   выбранному агенту, вердикт появляется в ленте блоком «со стороны»; по желанию — подмешивается автору следующим
   ходом.
5. **Инструменты Периметра для всех.** Тот же сервер `perimeter` отдаёт то, что есть только у нас: `ask_user`
   (вопрос карточкой в «Ждут тебя»), `open_file` (открыть файл в панели «Файлы» владельца), `forward_port`
   (пробросить dev-порт на компьютер владельца), снимок серверного браузера. У Codex для части этого есть
   `dynamicTools` — вызвать Perimeter без MCP: проверить.
6. **Правила — один файл на три харнеса.** `CLAUDE.md` как источник: `AGENTS.md` (импорт Codex или симлинк),
   `GEMINI.md` со строкой `@CLAUDE.md`; кнопка «перенести правила, скиллы, MCP» в настройках харнеса.
7. **Дифы Gemini в панели «Изменения».** Gemini CLI умеет «IDE mode»: правки показывает не в терминале, а в
   сервере-компаньоне (`openDiff`, принять / отклонить). Perimeter может изображать такой сервер — правки Gemini
   принимаются кнопкой в диф-панели. Проверить, жив ли этот режим под `--acp`.
8. **Цель сессии.** Codex: `thread/goal/set` с бюджетом токенов — карточка «цель · израсходовано». Для остальных —
   цель уровнем Perimeter (закреплённая строка над лентой).
9. **Сессия ↔ pull request.** Codex умеет привязки нити; Perimeter может для всех: карточка PR и статус проверок
   в шапке сессии.
10. **Доска лимитов по харнесам.** Кто из аккаунтов что съел за день и за проект.

---

## 15. Установка, «Окружение», переезд

- **Сервер.** Codex и Gemini CLI — движки с pinned-версиями: `build-server.mjs` собирает `package.json` сервера
  из явного списка (сегодня node-pty и Agent SDK с платформенными бинарями) — добавить оба пакета с их
  платформенными бинарниками, и установщик ставит их тем же `npm ci` по lock-файлу. «Возможности сервера» — новые
  группы «Codex» и «Gemini CLI».
- **Этот компьютер.** Докачка движка по платформе уже есть для Claude Code; в манифест добавляются codex (бинарь
  на платформу — `@openai/codex-<os>-<arch>`) и gemini (бандл, Node ≥ 20). Качаются при первом включении харнеса.
  Windows: в требованиях Codex указан WSL2, при этом пакеты win32 в npm есть и песочница Windows описана —
  проверить на стенде.
- **«Окружение».** Колонка на каждый харнес: установлен, версия, вход, песочница (Gemini на Linux — только
  Docker/Podman; требования Codex к ядру на найденных страницах не описаны — выяснить на стенде; без песочницы
  рассчитываем на карточки разрешений и политику). «Поставить» — на VPS; на своём компьютере — инструкция.
- **Дрейф протокола.** Codex меняется каждую неделю: версия pinned, при апгрейде `codex app-server
  generate-json-schema --out` в CI и сравнение с прошлой — упало, значит адаптер надо править. Для Gemini —
  прогон e2e стенда на новой версии до включения в сборку.
- **Переезд.** §12.5.

---

## 16. План по срезам и как проверяется каждый

Оценки грубые; каждый срез заканчивается зелёными `npm test` и `npm run typecheck` и снимками стенда.

**Срез 0 — подготовка: нейтральный движок и своя лента (≈1,5 дня).** `HarnessEvent`, общий движок, адаптер Claude (маппинг SDK
переехал из движка, поведение то же), `nativeId` в реестре (при чтении `state.json` понимает старое
`claudeSessionId`), `hello.harnesses`, поле `harness` в кадрах, свой журнал ленты с чтением в `transcript.get`.
Проверка: 879 тестов зелёные без правки утверждений (чистый рефакторинг); золотой тест «поданный набор SDK-кадров →
те же кадры протокола, что до правки»; тесты журнала (пишется, читается, стык с транскриптом Claude); демо
стенда и снимки «Контекст» в обеих темах не изменились.

**Срез 1 — Codex (≈4 дня).** Адаптер: клиент JSON-RPC по stdio, рантайм на аккаунт, маппинг, карточки с
вариантами и вопросы, очередь `steer`, сон и пробуждение, `resume`/`fork`, «Вне Perimeter» через `thread/list`,
модели `model/list`, лимиты, вход ключом и кодом устройства, `thread/compact/start`, журнал stderr. Пакет
`@openai/codex` в зависимостях, группы «Возможностей сервера», «Окружение». Окно: два селекта вместо режимов,
карточки с «До конца сессии», живой вывод команды, план из `turn/plan`, кольцо контекста, ошибки по `errorCode`,
аккаунты группой «Codex», шаблон z.ai. Проверка: поддельный app-server (сценарии по слову, как `fake-claude.mjs`)
+ таблицы маппинга на записях настоящего app-server; e2e на стенде — настоящий `codex app-server` во временной
`CODEX_HOME` против шлюза Responses (сестра `fake-gateway.ts`): нить → ход → элементы → разрешение → steer →
interrupt → рестарт → `resume`; demo-сценарий «codex» и снимки ленты, карточек, вопросов, кольца, аккаунтов в обеих
темах; здесь же проверка пунктов «Проверить на бинарнике» из `research/README.md` §3 (окно автосжатия
оверлеем, `dynamicTools`, `image` как data-URL, коды `thread/rollback`/`revert`), Linux-песочницы на ядре VPS
и рецепта z.ai.

**Срез 2 — Gemini через ACP (≈3 дня).** ACP-клиент и рантайм, специфика Gemini: режимы, `unstable_setSessionModel`,
«Вне Perimeter» через `--list-sessions`, `/compress` репликой, порог хранения сессий, вход ключом и OAuth ссылкой.
Окно: режимы из `availableModes`, вопрос `ask_user`. Проверка: поддельный ACP-агент; e2e на стенде с настоящим
`gemini --acp` и `--fake-responses` (скрытый флаг; если с ACP не работает — с ключом стенда): сессия → промпт →
вызовы → разрешение → отмена → рестарт → `session/load`; demo-сценарий «gemini» и снимки.

**Срез 3 — шина (≈2 дня).** stdio MCP-сервер `perimeter`, кросс-харнессное делегирование и `ask`, доставка итога
по `caps.queue`. Проверка: MCP-клиент в тестах против сервера; e2e на поддельных харнессах «Claude → Codex →
Gemini → ответ родителю»; демо «делегир» с воркером другого харнеса, снимки.

**Срез 4 — переиспользование (≈2 дня).** `/handoff`, плашки эстафеты, подбор чужих сессий Codex/Gemini, пакет
переезда с их папками. Проверка: тесты вводной и меток; на стенде — нить, начатая в терминале `codex`, появляется
в «Вне Perimeter» и заводится с историей; e2e-migrate с папками Codex и Gemini.

**Срез 5 — арена, продолжение по квоте, кросс-ревью, критик (≈3 дня).** Проверка: сценарии стенда на каждый
механизм, снимки страницы «Сравнение» и карточек.

**Срез 6 — свой ACP-агент (≈1,5 дня).** Запись в настройках: имя, команда, аргументы; способности — из
`initialize`. Проверка: e2e с `opencode acp` на стенде; карточка харнеса в «Окружении».

Настоящие бинарники на стенде живут только во временных папках стенда; на прод — через установщик.

---

## 17. Риски и как их держим

| Риск | Держим |
|---|---|
| Протокол Codex меняется каждую неделю (`thread/rollback` удалили, `personality` устарел, методы за `experimentalApi`) | версия в lock; схема из бинарника сравнивается при апгрейде; адаптер терпим: незнакомый элемент — общий вызов инструмента, незнакомый метод — в журнал |
| Gemini: ACP-методы `unstable_`, нет форка, списка и чтения истории; один процесс на сессии всех | опираемся только на стабильное; история — своя лента; после рестарта `session/load` |
| У Gemini нет изоляции аккаунтов и она чистит сессии за 30 дней | v1 — один аккаунт на среду; порог хранения поднимаем в настройках |
| Входы OAuth на двух серверах выбивают друг друга | не перевозим, как у Claude |
| Песочница: у Codex требования к ядру Linux не выяснены (в Docker может не быть), у Gemini на Linux — только Docker | «Окружение» показывает, что есть; без песочницы — карточки и политика; dev-стек в docker — проверить |
| Квоты размазались по харнесам | доска лимитов; продолжение по квоте (§14.2) |
| Память: по процессу на аккаунт | замер на стенде; простой рантайма гасит процесс |
| Секреты: ключи в `config.toml` Codex (рецепт z.ai кладёт ключ в файл) | ключ через `env_key` из env профиля; в окно — только последние символы; `config.toml` в пакете переезда — как пароль |
| Клиент старше supervisor'а | supervisor обновляется за приложением; новые значения — в новых полях, не в старых enum |

---

## 18. Чего не делать

- Не строить живые сессии на `codex exec` или Codex SDK — одноходовые; app-server и есть продукт.
- Не парсить rollout-файлы Codex для ленты — есть `thread/read` и `thread/turns/list`.
- Не скрейпить терминал Gemini и не делать по процессу на ход (`-p`): только ACP.
- Не переписывать ленту на item-протокол версии 2: маппинг в кадры Claude-формы дешевле и совместим.
- Не тащить A2A-сервер и «харнес как MCP-инструмент» в первую партию.
- Не ставить бинарники на прод руками — только установщик и докачка движка.

---

## 19. Развилки владельца

1. **Gemini — через ACP.** Альтернативы нет (двунаправленного stream-json у него нет). Рекомендация: да.
2. **Универсальный ACP-агент — сразу или потом?** Клиент всё равно пишется для Gemini. Рекомендация: проектируем
   сразу, выпускаем шестым срезом, после трёх основных.
3. **Своя лента** (журнал событий supervisor'ом). Без неё у Gemini нет ресинка после обрыва. Рекомендация: да,
   в срезе 0.
4. **Шина — stdio MCP-сервер вместо in-process SDK-сервера.** Один код для всех харнессов. Рекомендация: да.
5. **Порядок приколов.** Рекомендация: эстафета (без неё «разный харнес» — просто три списка сессий) → арена →
   кросс-ревью и продолжение по квоте → критик → инструменты Периметра → дифы Gemini в панели.
6. **Один Gemini-аккаунт на среду в первой версии** (у CLI нет изоляции). Рекомендация: да; несколько — своим
   `HOME` с симлинками общего, если понадобится.
7. **GLM в Codex по рецепту z.ai** — заводить шаблон аккаунта после проверки на стенде. Рекомендация: да, в
   срезе 1: та же подписка в третьем харнессе.

---

## Источники

Факты — в `research/`: `README.md` (главное, сводка «потребность → где есть», что проверить на бинарнике),
`codex-recon.md`, `gemini-cli-recon.md`, `acp-recon.md` — всё с пометками и ссылками. Код:
`packages/supervisor/src/{supervisor,delegate,pool,wss}.ts`, `session/{engine,manager,sdk,types}.ts`,
`packages/protocol/src/frames.ts`,
`apps/desktop/renderer/src/lib/providers.ts` и `toolFormat.ts`; решения 30.11 (провайдеры), 15–16.11 (делегирование),
30.11 (очередь у supervisor'а).
