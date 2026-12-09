# Recon: Codex app-server — поверхность интеграции (@openai/codex 0.174.0, 06.12.2026)

Зачем: второй движок Периметра после Claude Code — тот же сервер, на котором работает расширение VS Code.
Здесь только факты о том, чем управлять; как встроить — `docs/design/harness.md`. Сводка «потребность → где есть»
по трём харнессам, пометки об источниках и список непроверенного — `research/README.md`.

Источник: [developers.openai.com/codex/app-server](https://developers.openai.com/codex/app-server) **[доки]**,
`codex-rs/app-server/README.md` (на `main` — журнал изменений поверх страницы) и
`codex-rs/app-server-protocol/src/protocol/v2/*.rs` **[код]**.

## 1. Запуск и транспорт

- `codex app-server` — по умолчанию stdio, JSONL (одна строка — одно сообщение), заголовок `jsonrpc` на проводе
  опускается. `--listen ws://IP:PORT` (экспериментально, без гарантий; аутентификация `--ws-auth capability-token
  --ws-token-file …` или `signed-bearer-token`), `--listen unix://`, `--listen off`.
- Схему своей версии можно снять с бинарника: `codex app-server generate-ts --out ./schemas`,
  `generate-json-schema --out …` — «каждый вывод относится к той версии Codex, которую вы запустили».
- Процесс — Rust-бинарь (пакет `@openai/codex`: `bin/codex.js`-лаунчер + платформенные optionalDependencies
  `@openai/codex-<os>-<arch>`, Node ≥ 16) **[реестр]**. Память — ? (замерить на стенде).

## 2. Рукопожатие

- `initialize {clientInfo: {name, title, version}, capabilities: {experimentalApi?: bool,
  optOutNotificationMethods?: string[]}}` → ответ, затем уведомление `initialized`. До этого любой запрос — ошибка.
- `experimentalApi: true` открывает экспериментальные методы и поля (иначе «requires experimentalApi capability»).
- `clientInfo.name` должен идентифицировать клиент (OpenAI ведёт список клиентов для compliance-логов; для
  корпоративных интеграций просят связаться).

## 3. Нити (thread)

| Метод | Что даёт |
|---|---|
| `thread/start` | новая нить; параметры: `model`, `modelProviderId`, `cwd`, `approvalPolicy`, `approvalsReviewer`, `sandbox`, `config` (карта переопределений ключей конфига), `serviceName`, `baseInstructions`, `developerInstructions`, `ephemeral`, `historyMode`, `dynamicTools` (эксп.) **[код]**. Ответ `{thread: {id, sessionId, preview, ephemeral, modelProvider, createdAt…}}` + уведомление `thread/started`; клиент автоматически подписывается на события нити |
| `thread/resume` | `{threadId}` + те же переопределения; `excludeTurns`, `initialTurnsPage`. `history: [ResponseItem]` помечено «FOR CODEX CLOUD — DO NOT USE» **[код]** |
| `thread/fork` | `{threadId}` → новая нить с копией истории, `forkedFromId` |
| `thread/read` | нить без загрузки; `includeTurns: true` — вся история |
| `thread/list` | постранично; фильтры `modelProviders`, `sourceKinds` (`cli`, `vscode`, `exec`, `appServer`, `subAgent`, `subAgentReview`, `subAgentCompact`, `subAgentThreadSpawn`, `subAgentOther`, `unknown`), `archived`, `cwd`, `searchTerm`, `parentThreadId` (эксп.), `includedThreadIds`/`excludedThreadIds`, `currentAccountOnly` |
| `thread/turns/list` | история ходов постранично, `itemsView: notLoaded \| summary \| full`, `sortDirection`, `backwardsCursor` |
| `thread/loaded/list` | нити в памяти |
| `thread/name/set`, `thread/metadata/update` (`gitInfo`) | имя нити, метаданные |
| `thread/goal/set \| get \| clear` | цель нити: `objective`, `status`, `tokenBudget`, `tokensUsed`, `timeUsedSeconds` |
| `thread/archive`, `thread/unarchive`, `thread/delete` | архив (и дочерние нити), восстановление, удаление |
| `thread/unsubscribe` | отписка; последний подписчик → нить выгружается через **30 минут** простоя → `thread/closed` |
| `thread/compact/start` | сжатие истории; прогресс — `turn/*`, `item/*`, элемент `contextCompaction` |
| `thread/shellCommand` | команда человека вне песочницы; при активном ходе — дополнение к ходу |
| `thread/inject_items` | дописать сырые Responses-элементы в историю **без хода** (эксп.) |
| `thread/search`, `thread/search/stream` | поиск по сохранённым нитям (эксп.) |
| `thread/settings/update`, `turn/settings/update` | окружения нити/хода |
| `thread/attachment/*`, `thread/section/*`, `thread/readState/*`, `thread/memory/read` | привязки (например, к pull request), разделы, состояние прочтения, сводка памяти (эксп.) |
| `thread/rollback` | на странице описан (`numTurns`); README `main`: **удалён**, вместо него `thread/revert` для постраничных нитей — ? что в 0.174.0 |

Уведомления: `thread/started`, `thread/status/changed` (`notLoaded | idle | systemError | active {activeFlags:
waitingOnApproval…}`), `thread/closed`, `thread/archived`, `thread/unarchived`, `thread/name/updated`.

Поля нити **[код, thread_data.rs]**: `id`, `sessionId` (корень дерева; у форка — id родителя), `forkedFromId`,
`parentThreadId`, `attachedToThreadId`, `preview`, `ephemeral`, `modelProvider`, `model`, `reasoningEffort`,
`createdAt`, `updatedAt`, `recencyAt`, `status`, `path` (файл rollout), `cwd`, `cliVersion`, `source`,
`canAcceptDirectInput` (у нитей субагентов — нельзя), `section`, `projectId`, `historyMode`.

## 4. Ходы (turn)

- `turn/start {threadId, input, cwd?, approvalPolicy?, sandboxPolicy?, model?, effort?, summary?, outputSchema?,
  collaborationMode?, …}` → `{turn: {id, status: "inProgress", items: [], error: null}}`. Настройки хода становятся
  умолчаниями нити (`outputSchema` — только на ход).
- Элементы ввода: `text`, `image` (url), `localImage` (путь), `skill`, `mention`; в коде есть и `audio`,
  `localAudio` **[код]**.
- `turn/steer {threadId, input, expectedTurnId}` → `{turnId}`: **добавить ввод в идущий ход**, нового хода нет,
  переопределений уровня хода не принимает. Ошибка, если активного хода нет.
- `turn/interrupt {threadId, turnId}` → `{}`, ход заканчивается `status: "interrupted"`.
- Уведомления: `turn/started`, `turn/completed` (`completed | interrupted | failed`; ошибка
  `{message, codexErrorInfo?, additionalDetails?}`; у `codexErrorInfo` бывает `httpStatusCode`;
  значения: `ContextWindowExceeded`, `UsageLimitExceeded`, `HttpConnectionFailed`,
  `ResponseStreamConnectionFailed`, `ResponseStreamDisconnected`, `ResponseTooManyFailedAttempts`,
  `BadRequest`, `Unauthorized`, `SandboxError`, `InternalServerError`, `Other`), `turn/diff/updated`
  (готовый агрегированный unified diff за ход), `turn/plan/updated` (`plan: [{step, status: pending |
  inProgress | completed}]`, `explanation`), `thread/tokenUsage/updated`, `error`.

## 5. Элементы и дельты

`ThreadItem` — размеченное объединение **[код, item.rs]**: `userMessage`, `agentMessage` (`text`, `phase:
commentary | final_answer`), `plan`, `reasoning` (`summary`, `content`), `commandExecution` (`command`, `cwd`,
`status`, `commandActions`, `aggregatedOutput`, `exitCode`, `durationMs`), `fileChange` (`changes: [{path, kind:
add | delete | update, diff}]`, `status`), `mcpToolCall` (`server`, `tool`, `status`, `arguments`, `result`,
`error`), `dynamicToolCall`, `collabAgentToolCall`, `subAgentActivity`, `webSearch`, `imageView`,
`enteredReviewMode`, `exitedReviewMode`, `contextCompaction`, `hookPrompt`, `functionCallOutput`. У каждого
элемента `id`, `startedAtMs`, `completedAtMs`.

Жизненный цикл: `item/started` (полный элемент, `inProgress`) → дельты → `item/completed` (итог, истина).

Дельты: `item/agentMessage/delta`, `item/plan/delta`, `item/reasoning/summaryTextDelta` (+`summaryIndex`),
`item/reasoning/summaryPartAdded`, `item/reasoning/textDelta` (сырой текст — «когда умеет модель»),
`item/commandExecution/outputDelta` (живой вывод команды).

История: `thread/read {includeTurns}` и `thread/turns/list` отдают те же `ThreadItem`; `deferOutput` позволяет не
таскать тяжёлые выводы, а потом взять их `thread/items/read`.

## 6. Разрешения и вопросы

Сервер сам присылает запросы клиенту (JSON-RPC request), клиент отвечает решением:

| Запрос | Поля | Решения |
|---|---|---|
| `item/commandExecution/requestApproval` | `itemId`, `threadId`, `turnId`, `reason?`, `command?`, `cwd?`, `commandActions?`, `proposedExecpolicyAmendment?`, `networkApprovalContext?` (запрос на доступ к хосту, не на команду), `availableDecisions?` | `accept`, `acceptForSession`, `decline`, `cancel`, `{acceptWithExecpolicyAmendment: {…}}` |
| `item/fileChange/requestApproval` | `itemId`, `threadId`, `turnId`, `reason?`, `grantRoot?`; сам элемент `fileChange` с дифами уже пришёл в `item/started` | `accept`, `acceptForSession`, `decline`, `cancel` |
| `item/tool/requestUserInput` | 1–3 вопроса, у варианта `isOther` (свободный ответ), `autoResolutionMs` (таймаут) | ответы на вопросы |
| подтверждение MCP-инструмента (apps) | через `tool/requestUserInput` с Accept / Decline / Cancel | — |

`serverRequest/resolved {threadId, requestId}` — запрос закрыт (ответили, зачистили из-за конца/старта хода) →
погасить карточку. `thread/status/changed` с `activeFlags: ["waitingOnApproval"]` — состояние «стоит на разрешении».

Режим «политика + песочница» вместо карточки на каждый инструмент: `approvalPolicy` (`on-request | never |
granular {sandboxApproval, rules, mcpElicitations, requestPermissions, skillApproval}`), `approvalsReviewer
(user | auto_review)`, `sandboxPolicy` (`read-only | workspace-write | danger-full-access | externalSandbox`;
`writableRoots`, `networkAccess`, `readOnlyAccess`).

## 7. Аккаунт, лимиты, использование

- `account/read {refreshToken?}` → `{account: apiKey | chatgpt {email, planType} | amazonBedrock | gcp | null,
  requiresOpenaiAuth}` (+ `userId`, `workspaceRouting`).
- `account/login/start`: `apiKey` (`{apiKey}`), `chatgpt` (браузер; `authUrl` с возвратом на `localhost:<port>`),
  **`chatgptDeviceCode`** (`verificationUrl`, `userCode` — входит владелец у себя, серверу браузер не нужен),
  `chatgptAuthTokens` (токенами хоста, эксп.). Завершение — `account/login/completed {loginId, success, error}`;
  `account/login/cancel`, `account/logout`, `account/updated {authMode, planType}`.
- `account/rateLimits/read` → `rateLimits {limitId, primary {usedPercent, windowDurationMins, resetsAt}, secondary
  …}`, `rateLimitsByLimitId`, `rateLimitResetCredits {availableCount}`; уведомление `account/rateLimits/updated`.
  Для своего шлюза — `usage_url` (`/v1/usage/me`, месячный лимит в $). `account/usage/read` — сводка токенов.
- Стоимость хода в долларах — **нет**, только токены (`thread/tokenUsage/updated`: `total`, `last`,
  `model_context_window`).

## 8. Модели и провайдеры

- `model/list {includeHidden?, limit?}` → `id`, `model`, `displayName`, `hidden`, `defaultReasoningEffort`,
  `supportedReasoningEfforts [{reasoningEffort, description}]`, `inputModalities`, `isDefault`, `upgrade`.
- `modelProvider/list` (OpenAI + `[model_providers.<id>]`), `modelProvider/config/write`, `modelProvider/default/set`
  (свой шлюз заводится RPC без правки файла) — README `main`.
- Усилия: `low, medium, high, xhigh, max, ultra` — зависит от модели.

## 9. MCP, скиллы, плагины, приложения

- `mcpServerStatus/list {detail: full | toolsAndAuthOnly, threadId?, serverName?}` — серверы, инструменты, ресурсы,
  статус входа; `mcpServer/oauth/login` (`authorizationUrl` → `mcpServer/oauthLogin/completed`),
  `mcpServer/resource/read`, `mcpServer/tool/call`, `config/mcpServer/reload`,
  `mcpServer/startupStatus/updated`.
- `skills/list {cwds, forceReload}`, `skills/config/write`, уведомление `skills/changed`; `plugin/list | read |
  install | uninstall`, `app/list` (коннекторы; вызов — `$slug` + элемент `mention`).

## 10. Конфигурация

- `config/read {includeLayers?}`, `config/value/write {keyPath, value, mergeStrategy}`,
  `config/batchWrite {edits: [{keyPath, value, mergeStrategy}]}` — атомарно в `config.toml` пользователя.
- `configRequirements/read` — требования из `requirements.toml` / MDM (что нельзя менять).
- `fs/readFile`, `writeFile`, `createDirectory`, `getMetadata`, `readDirectory`, `remove`, `copy`, `watch` (+`fs/changed`).

## 11. Родные субагенты (мультиагент)

- Документация **[доки, subagents]**: `[agents]` — `enabled` (по умолчанию true), `maxConcurrentThreadsPerSession`,
  `defaultSubagentModel`, `defaultSubagentReasoningEffort`, `interruptMessage`; роли `[agents.<name>] description,
  configFile`; файлы агентов `~/.codex/agents/*.toml`, `.codex/agents/*.toml` (обязательны `name`, `description`,
  `developerInstructions`; нельзя менять песочницу/политику/MCP). Встроенные: `default`, `worker`, `explorer`.
- Инструменты мультиагента **[доки, config-reference]**: `spawn_agent`, `send_input`, `resume_agent`, `wait_agent`,
  `close_agent` (`[features] multi_agent`, stable, включён). В протоколе **[код]**: `CollabAgentTool` = `spawnAgent`,
  `sendInput`, `resumeAgent`, `wait`, `closeAgent`, `sendMessage`, `followupTask`, `interruptAgent`, `listAgents`;
  элемент `collabAgentToolCall` (`senderThreadId`, `receiverThreadId`, `newThreadId`, `prompt`, `agentStatus`),
  `subAgentActivity` (`started | interacted | interrupted | completed`); статусы агента `pendingInit | running |
  interrupted | completed | errored | shutdown | notFound`. Субагент — **отдельная нить** (`parentThreadId`,
  `canAcceptDirectInput: false`); `thread/archive`/`delete` трогают и дочерние.

## 12. Ревью, процессы, прочее

- `review/start {threadId, delivery: inline | detached, target: uncommittedChanges | baseBranch | commit | custom}` →
  ход ревью с элементами `enteredReviewMode` / `exitedReviewMode` (итоговый текст ревью).
- `command/exec` — команда под песочницей сервера без нити (`tty`, `streamStdoutStderr`, `timeoutMs`) +
  `command/exec/write | resize | terminate`; `process/spawn`, `writeStdin`, `resizePty`, `kill` (эксп., вне песочницы).
- «Управляемые команды» (`decision = "prompt-user"` в `requirements.toml`): запрос `kind: "humanCommand"`,
  только `accept | decline | cancel` (клиент должен инициализироваться с `requiredHumanApproval: true`).

## 13. Перенос из Claude Code

`externalAgentConfig/detect {includeHome, cwds}` → что можно перевести; `externalAgentConfig/import
{migrationItems, source: "claude-code"}` → `importId`, уведомления `…/progress`, `…/completed`; типы: `AGENTS_MD`,
`CONFIG`, `SKILLS`, `PLUGINS`, `MCP_SERVER_CONFIG`, `SUBAGENTS`, `HOOKS`, `COMMANDS`, **`SESSIONS`**. Пример из
доков: `CLAUDE.md` → `AGENTS.md`, `~/.claude/skills` → `~/.agents/skills`; истории прошлых импортов —
`externalAgentConfig/import/readHistories`. Что именно делает `SESSIONS` с транскриптами Claude — ?

## 14. Другие поверхности Codex

- `codex mcp-server` — Codex **как MCP-сервер** с инструментами `codex` и `codex-reply` (продолжить разговор по
  `conversationId`). На странице MCP не описан; известен по issues репозитория (#3712, #8388, #8580: в ответе
  первого инструмента нет `conversationId`, второй ход не продолжить; задача выполняется «молча») — ? на 0.174.0.
- `@openai/codex-sdk` 0.174.0 **[реестр]**: тонкая обёртка — поднимает CLI, обменивается JSONL по stdio; нити
  лежат в `~/.codex/sessions`; `resumeThread`, `runStreamed`, `outputSchema`; передаёт `--config key=value`
  (переопределения без правки файлов) и `CODEX_API_KEY`.
- `codex exec` — одноходовый headless (для CI).

## 15. Вокруг протокола: конфиг, вход, песочница

Источник: [config-reference](https://learn.chatgpt.com/docs/config-file/config-reference), [mcp](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), [z.ai → Codex](https://docs.z.ai/devpack/tool/codex) **[доки]**.

- Каталог пользователя — `$CODEX_HOME` (по умолчанию `~/.codex`): `config.toml`, профили **файлами**
  (`codex --profile work` → `$CODEX_HOME/work.config.toml`), `log_dir`, `memories/`, `sqlite_home` (база состояния
  агентных задач), `history.persistence = save-all | none` (`history.jsonl`), `cliAuthCredentialsStore =
  file | keyring | auto | ephemeral`. Путь к `auth.json` и каталогу сессий на странице не назван.
- `[model_providers.<id>]`: `name`, `base_url`, `wire_api` (**только `responses`**), `env_key`,
  `experimental_bearer_token` (не рекомендуется), `http_headers`, `env_http_headers`, `query_params`,
  `requires_openai_auth`, `request_max_retries`, `stream_max_retries`, `stream_idle_timeout_ms`,
  `supports_websockets`, `model_catalog_url`, `gateway_oauth.*`; сверху `model_provider = "<id>"` (только в
  пользовательском конфиге). Зарезервированы `openai`, `ollama`, `lmstudio`.
- `approval_policy`: `on-request | never | granular{…}` (`untrusted` не поддерживается, `on-failure` устарел);
  `sandbox_mode`: `read-only | workspace-write | danger-full-access`; `model_reasoning_effort`; `model_context_window`,
  `model_auto_compact_token_limit` (+`…_scope`, `model_post_turn_compact_threshold_percent`) — **окно автосжатия
  настраивается**, в том числе оверлеем `config` на `thread/start`.
- `notify` (команда с JSON), `hooks` (события: `PreModelRequest`, `PostModelRequest`, `PreToolUse`,
  `PermissionRequest`, `PostToolUse`, `PreCompact`, `PostCompact`, `SessionStart`, `SessionEnd`, `SubagentStart`,
  `SubagentStop`, `UserPromptSubmit`, `Stop`, `Interrupt`; включаются `[features] hooks`).
- `projects.<path>.trust_level = trusted | untrusted` — недоверенный проект пропускает свой `.codex/` слой.
- `[features]`: `multi_agent` (stable), `goals` (stable), `memories` (выкл), `apps`, `plugins`, `remote_plugin`,
  `fast_mode`, `hooks`.
- MCP: `[mcp_servers.<name>]` — `command`, `args`, `env`, `env_vars`, `cwd` (stdio) или `url`, `auth`,
  `bearer_token_env_var`, `http_headers`, `env_http_headers`, `http_headers_helper` (HTTP); `enabled`, `required`,
  `startup_timeout_sec` (10), `tool_timeout_sec` (60), `enabled_tools`, `disabled_tools`,
  `default_tools_approval_mode (auto | prompt | writes | approve)`, `tools.<tool>.approval_mode`,
  `tools.<tool>.output_token_limit`. Команды: `codex mcp add <name> [--env K=V] -- <command>`, `codex mcp list`,
  `codex mcp login <name> [--no-browser]`.
- **z.ai для Codex** (официально): `model_provider = "ZAI"`, `model = "glm-5.4"`, `model_reasoning_effort = "max"`,
  `model_catalog_json = "~/.codex/models.json"` (объявляет `glm-5.4`, `supports_reasoning_summaries: true`),
  `[model_providers.ZAI] name = "ZAI"`, `base_url = "https://api.z.ai/api/v1"`, `experimental_bearer_token = "<ключ>"`,
  `wire_api = "responses"`. Для Perimeter ключ лучше держать в env и ставить `env_key`.
- Песочница Linux на найденных страницах **не описана** (какие требования к ядру, что в Docker без её поддержки) — ?
  выяснить на стенде.

---

## Источники

- Codex: developers.openai.com/codex/app-server; learn.chatgpt.com/docs/config-file/config-reference,
  /docs/agent-configuration/subagents, /docs/extend/mcp; github.com/openai/codex — `codex-rs/app-server/README.md`,
  `codex-rs/app-server-protocol/src/protocol/v2/{thread,thread_data,turn,item}.rs`; unpkg `@openai/codex@0.174.0`,
  `@openai/codex-sdk`; issues #3712, #8388, #8580.
- z.ai: docs.z.ai/devpack/tool/codex.
