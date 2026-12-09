# Recon: Gemini CLI — поверхность интеграции (@google/gemini-cli 0.72.0, 06.12.2026)

Зачем: третий движок Периметра. Главное: двунаправленного stream-json у CLI нет, живой управляемый режим
один — ACP. Здесь только факты; как встроить — `docs/design/harness.md`, сводка и пометки — `research/README.md`.

Источники: `docs/` репозитория google-gemini/gemini-cli (`main`) **[доки]**, бандл `bundle/gemini.js` **[бандл]**.

## 1. Headless

- `gemini -p "<промпт>"` — без TTY; `--prompt` «добавляется к вводу из stdin, принудительно неинтерактивно».
  `-i` — выполнить и остаться в интерактиве.
- `--output-format text | json | stream-json` (`-o`). JSON: `{response, stats, error}`. Stream-json: события
  `init` (id сессии, модель), `message`, `tool_use`, `tool_result`, `error`, `result` (статистика, токены по моделям).
  Коды выхода: `0`, `1`, `42` (ввод), `53` (лимит ходов).
- **Двунаправленного ввода нет**: флага `--input-format` в бандле нет вообще. Подмешать реплику в идущий ход
  можно только в интерактивном TUI.
- Скрытые флаги для стенда **[бандл]**: `--fake-responses <файл>` (подставные ответы модели), `--record-responses`
  (записать настоящие), `--fake-responses-non-strict`, `--raw-output`.
- Служебные команды: `gemini mcp add | remove | list`, `gemini extensions …`, `gemini skills …`, `gemini hooks …`,
  `gemini migrate --from-claude` (перенос хуков Claude Code), `gemini gemma …` (локальный Gemma для маршрутизации).

## 2. Флаги запуска **[бандл, yargs]**

`--model/-m`, `--prompt/-p`, `--prompt-interactive/-i`, `--skip-trust` (доверять папке), `--worktree/-w <имя>`
(своя копия репозитория; нужна настройка `experimental.worktrees: true`), `--sandbox/-s`,
`--approval-mode default | auto_edit | yolo | plan` (`plan` — только чтение), `--yolo` (устарел),
`--policy`, `--admin-policy` (TOML-файлы правил), `--acp` (**родной**; `--experimental-acp` — устаревший алиас),
`--allowed-mcp-server-names`, `--allowed-tools` (устарел — вместо него Policy Engine), `--extensions/-e`,
`--list-models`, `--resume/-r latest | индекс | uuid`, `--session-file <json>` (загрузить сессию из файла),
`--session-id <uuid>` (**начать сессию с заданным id**), `--list-sessions`, `--delete-session <индекс>`,
`--include-directories`, `--screen-reader`, `--output-format/-o`.

Модели-алиасы **[доки]**: `auto` (по умолчанию), `pro`, `flash`, `flash-lite`.

## 3. ACP-режим (`gemini --acp`)

JSON-RPC 2.0 по stdio; в бандле лежит `@agentclientprotocol/sdk` (zod-схемы читаются). Реализовано агентом:

| Метод | Что делает |
|---|---|
| `initialize` | → `protocolVersion`, `agentInfo {name: "gemini-cli", version}`, `authMethods`: вход в Google (`oauth-personal`), ключ Gemini API (`gemini-api-key`, `_meta["api-key"]`), Vertex AI, свой шлюз (`ai-api-gateway`, `_meta["gateway"] = {baseUrl, headers}`, `protocol: "google"`); `agentCapabilities`: `loadSession: true`, промпт — `image`, `audio`, `embeddedContext`; MCP — `http`, `sse` |
| `authenticate {methodId, _meta}` | ключ или шлюз **в памяти процесса**; пишет `security.auth.selectedType` в пользовательские настройки |
| `session/new {cwd, mcpServers}` | → `{sessionId (uuid), modes: {availableModes, currentModeId}, models: {availableModels, currentModelId}}`; **MCP-серверы передаёт клиент** — без записи в файлы |
| `session/load {sessionId, cwd, mcpServers}` | загрузить сохранённую сессию (проверка `/^[a-zA-Z0-9-_]+$/`) |
| `session/prompt`, `session/cancel` | ход и отмена |
| `session/set_mode {modeId}` | режим подтверждений (из `availableModes`) |
| `unstable_setSessionModel {modelId}` | сменить модель сессии |

Не реализовано агентом (в SDK есть как `unstable_`): `session/fork`, `session/resume`, `session/close`,
`session/list`. Историю сессии по ACP **прочитать нельзя** — `session/load` возвращает только режимы и опции.

Уведомления `session/update`: `user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`, `tool_call`
(+`content` с дифом), `tool_call_update`, `plan`, `available_commands_update`, `current_mode_update`, `usage_update`.

Разрешения: `session/request_permission {toolCall, options}` с вариантами `allow_once`, `allow_always`,
`reject_once`, `reject_always`; для MCP-инструмента источник — в `toolCall._meta["gemini-cli"].mcp`
(`server_name`, `tool_name`).

Клиент может объявить возможности `fs` (чтение/запись файлов **через клиента**) и `terminal`.

Процесс один на все сессии (`Map` сессий в памяти). Настройки и данные — `os.homedir() + "/.gemini"`; переменной
вроде `CLAUDE_CONFIG_DIR`/`CODEX_HOME` **нет** (в бандле `GEMINI_DIR` — это константа имени папки) → изоляция
аккаунтов только через `HOME` либо через `authenticate` в памяти своего процесса.

## 4. Сессии на диске

- `~/.gemini/tmp/<хеш-пути-проекта>/chats/`, сессии принадлежат проекту (смена папки = другая история).
  Сохраняется всё: реплики, ответы, вызовы инструментов с вводом и выводом, токены, размышления.
- `--resume latest | <индекс> | <uuid>`; в интерактиве `/resume` — браузер сессий (превью, поиск),
  `/resume save <имя>` / `/resume list` / `/resume resume <имя>` — **именованные точки ветвления**.
- **Автоочистка по умолчанию: 30 дней** (`general.sessionRetention {enabled: true, maxAge: "30d", maxCount,
  minRetention: "1d"}`) — сессиями Perimeter на Gemini старше месяца CLI распорядится сам, если не поднять порог.
- `model.maxSessionTurns` — лимит ходов сессии; вне интерактива — выход с ошибкой.
- Чекпоинты (`general.checkpointing.enabled: true`; флаг `--checkpointing` удалён в 0.11.0): теневой git
  `~/.gemini/history/<хеш>` + JSON в `~/.gemini/tmp/<хеш>/checkpoints`; `/restore [<файл>]` возвращает файлы,
  историю и заново предлагает вызов инструмента. `/rewind` — откат разговора и/или правок.

## 5. Субагенты

- Локальные (`docs/core/subagents.md`): файлы `.gemini/agents/*.md`, `~/.gemini/agents/*.md` с YAML-шапкой
  (`name`, `description`, `kind: local | remote`, `tools` с шаблонами `*`, `mcp_*`, `mcp_<server>_*`, `mcpServers`
  для агента, `model`, `temperature`, `max_turns` (30), `timeout_mins` (10)); тело файла — системный промпт.
  Встроенные: `codebase_investigator`, `cli_help`, `generalist`, `browser_agent` (выключен; Chrome ≥ 144,
  `chrome-devtools-mcp` внутри). `@имя` в начале промпта — позвать конкретного. Рекурсия запрещена:
  субагент не видит других субагентов. Выключение — `experimental.enableAgents: false`.
- Удалённые — **A2A** (`kind: remote`, `agent_card_url` или `agent_card_json`, `auth`): Gemini CLI умеет
  делегировать задачи любому A2A-агенту на сервере.
- В ленте субагент виден как вызов инструмента с его именем и обновлениями статуса.

## 6. Хуки, правила, расширения

- Хуки: `hooksConfig.enabled`; события `BeforeTool`, `AfterTool`, `BeforeAgent`, `AfterAgent`, `Notification`,
  `SessionStart`, `SessionEnd`, `PreCompress`, `BeforeModel`, `AfterModel`, `BeforeToolSelection`.
- Policy Engine: TOML `[[rules]]` — `toolName`, `commandPrefix`, `action (allow | deny | ask)`, `subagent`,
  `deny_message`; файлы — `--policy`, `--admin-policy`.
- MCP: `gemini mcp add <имя> <команда> [--env K=V] [--scope user | project] [--include-tools …]`,
  `--transport http`; в `settings.json` — `mcpServers`.
- Переменные: `GEMINI_API_KEY`, `GEMINI_MODEL`, `GOOGLE_CLOUD_PROJECT` (или `_ID`), `GOOGLE_GEMINI_BASE_URL`
  (только для ключа API и Vertex), `GEMINI_SANDBOX = true | docker | podman | sandbox-exec | runsc | lxc`,
  `NO_BROWSER` (вход по ссылке и коду без браузера); `security.auth.selectedType`, `model.compressionThreshold`.
- Песочница: macOS Seatbelt; Linux — только Docker/Podman, gVisor `runsc`, LXC (эксп.); встроенной нет.
- Режим плана (`--approval-mode plan`) — чтение без правок.
- «IDE mode»: Gemini CLI ищет сервер-компаньон IDE — **MCP over HTTP** на динамическом порту, файл обнаружения
  `$TMPDIR/gemini-ide-<uid>/gemini-ide-server-<pid>-<port>.json` (`port`, `workspacePath`, `authToken`, `ideInfo`) или
  переменная `GEMINI_CLI_IDE_SERVER_PORT`; сервер даёт `ide/contextUpdate` (открытые файлы, выделение) и интерфейс
  дифов: инструменты `openDiff {filePath, newContent}`, `closeDiff`, уведомления `ide/diffAccepted`,
  `ide/diffRejected` — правки показываются в «IDE» и принимаются там (спецификация от 17.11.2026).
- `GEMINI.md` умеет импортировать файлы строкой `@./file.md` (`@/абсолютный/путь`) — можно сослаться на
  `CLAUDE.md`.

---

## Источники

- Gemini: github.com/google-gemini/gemini-cli `docs/` (`cli/{headless,acp-mode,session-management,checkpointing,
  rewind,cli-reference,plan-mode,sandbox,model-routing}.md`, `core/{subagents,remote-agents}.md`,
  `reference/{configuration,policy-engine,memport}.md`, `hooks/reference.md`, `ide-integration/ide-companion-spec.md`);
  бандл `@google/gemini-cli@0.72.0/bundle/gemini.js`.
