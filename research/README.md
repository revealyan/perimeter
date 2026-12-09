# Research — сверенные факты о чужих инструментах

Разборы (recon): что можно извлечь из CLI агентов и как они себя ведут. Только факты с пометками об источнике;
проекты — в `docs/design/`, решения — в `docs/decisions.md`.

| Файл | Про что | Версия |
|---|---|---|
| `claude-cli-recon.md` | Claude Code CLI: поверхности интеграции, stream-json, daemon, SDK, файлы на диске | 2.1.229 |
| `codex-recon.md` | `codex app-server` — JSON-RPC по stdio: нити, ходы, разрешения, аккаунт и лимиты, конфиг, родные субагенты, перенос из Claude Code | 0.174.0 |
| `gemini-cli-recon.md` | Gemini CLI: headless, ACP-режим, сессии на диске, субагенты, хуки, песочница | 0.72.0 |
| `acp-recon.md` | Agent Client Protocol: схема, реестр агентов, адаптеры; OpenCode для ориентира | SDK 2.12.1 |
| `auto-mode-gateway.md` | Авто-режим Claude Code за шлюзом (z.ai): серверная проверка, запасной классификатор, диалог, качество | 2.1.319 / 2.1.337 |

Проект подключения Codex, Gemini и любого ACP-агента к supervisor'у — `docs/design/harness.md`.

## Пометки

**[доки]** — официальная документация, **[код]** — исходник в репозитории (файл на `main`), **[бандл]** —
собранный npm-пакет конкретной версии, **[реестр]** — метаданные npm / GitHub API, **?** — надо проверить на бинарнике.

В `claude-cli-recon.md` пометки другие: **[лок.]** — проверено на живом CLI, **[доки]**, **[комьюнити]** — неофициальные наблюдения.

## Как сверено

Всё сверено 06.12.2026, без установки бинарников на сервер: доки — raw-файлы репозиториев, код — файлы протокола,
Gemini — бандл `bundle/gemini.js` пакета 0.72.0 (не минифицирован, yargs и zod-схемы читаются).

## Версии на дату **[реестр]**

`@openai/codex` 0.174.0 (latest, 05.12; в репозитории — alpha 0.176.0),
`@google/gemini-cli` 0.72.0 (latest; preview 0.73.0-preview.2, nightly 20261205 — проект жив, слух libraries.io
«заменён на Antigravity CLI в июне 2026» неверен: в реестре ACP это два разных агента), `@agentclientprotocol/sdk`
2.12.1, `codex-acp` 2.13.0, `claude-agent-acp` 0.115.0, `opencode-ai` 1.19.6. Для сравнения: Agent SDK 0.3.337 /
Claude Code 2.1.337 (наш движок).

---

## 1. Главное в двенадцать строк

1. У Codex есть официальный **`codex app-server`** — JSON-RPC 2.0 по stdio, тот же сервер, на котором работает
   расширение VS Code. По возможностям шире нашего пути к Claude: список/чтение/форк/поиск нитей, родные субагенты
   с дочерними нитями, ревью, цели, лимиты аккаунта, вход по коду устройства без браузера на сервере.
2. Модель процессов другая: **один процесс держит много нитей**. «Сессия уснула» = нить выгружена из памяти,
   возобновление — `thread/resume` без подъёма процесса (время — замерить).
3. У Gemini CLI **нет двунаправленного stream-json** (0 упоминаний `--input-format` в бандле). Единственный живой
   управляемый режим — **ACP** (`gemini --acp`): один процесс, много сессий, разрешения, режимы, модели.
4. ACP — открытый протокол «редактор ↔ агент», в реестре **45 агентов** (OpenCode, Copilot, Cursor, Kiro, Qwen,
   Kimi, GLM Agent, goose…). Claude и Codex подключаются к нему адаптерами. Значит «любой другой харнес» — это
   один универсальный адаптер ACP.
5. У всех трёх теперь есть **родные субагенты** (Claude: Task/Agent и команды; Codex: `spawn_agent` и дочерние нити;
   Gemini: локальные и удалённые A2A-субагенты) — в дереве сессий они должны быть видны как дети.
6. z.ai даёт **официальный рецепт для Codex**: Responses API `https://api.z.ai/api/v1`, `wire_api = "responses"`.
   GLM-подписка владельца работает во всех трёх харнессах.
7. Форматы истории у всех разные и нигде не гарантированы → Perimeter выгодно хранить **свою нормализованную ленту**.
8. Очередь реплик посреди хода: Codex подтверждает принятие (`turn/steer` → `turnId`), Claude — нет (сверка по
   транскрипту), ACP — вообще без подмешивания (один промпт на сессию). Для каждого харнеса своя стратегия.
9. Вход без браузера на сервере: Codex — код устройства; Gemini — ключ API или Vertex; Claude — токен подписки.
10. Правила проекта — один файл на три харнеса: `CLAUDE.md` ← `AGENTS.md` (Codex умеет импортировать сам),
    `GEMINI.md` импортирует его строкой `@CLAUDE.md`.
11. Схему протокола Codex можно **сгенерировать из бинарника** (`generate-ts` / `generate-json-schema`) — готовый
    сторож дрейфа при апгрейде.
12. Чего нет ни у кого: «продолжить ту же сессию в другом харнессе». Только через вводную для нового агента.

---

## 2. Сводка: что нужно Perimeter — где это есть

| Потребность | Claude Code (SDK) | Codex app-server | Gemini CLI (ACP) |
|---|---|---|---|
| живой управляемый канал | процесс на сессию, stream-json | процесс на аккаунт, JSON-RPC | процесс на аккаунт, JSON-RPC |
| id сессии известен | после первого хода (`system/init`) | сразу (`thread/start`) | сразу (`session/new`) |
| возобновить после рестарта | `--resume` (подъём процесса, ~0,4 с) | `thread/resume` | `session/load` |
| форк | `forkSession` | `thread/fork` | нет |
| список чужих сессий | `~/.claude/projects/*.jsonl` | `thread/list` (+поиск) | `--list-sessions`, файлы `chats/` |
| прочитать историю | транскрипт JSONL (внутр. формат) | `thread/read`, `thread/turns/list` | только файлы `chats/` |
| подмешать в ход | очередь CLI, подтверждения нет | `turn/steer` → `turnId` | нет (один промпт) |
| прервать ход | interrupt | `turn/interrupt` | `session/cancel` |
| разрешения | карточка на инструмент | команда / правка / сеть / MCP | `request_permission` |
| вопросы пользователю | AskUserQuestion | `requestUserInput` (1–3) | инструмент `ask_user` (1–4); как приходит по ACP — ? |
| режимы | 6 режимов | политика + песочница | default / auto_edit / yolo / plan |
| модель и усилие на ходу | да / да | модель — на ход; усилие — из списка модели | `unstable_setSessionModel` |
| заполнение контекста | `getContextUsage` + разбивка | `tokenUsage/updated` + окно | `usage_update {used, size}` |
| сжать сейчас | репликой `/compact` | `thread/compact/start` | репликой `/compress` — ? |
| окно автосжатия | при старте процесса | оверлеем конфига нити — ? | `model.compressionThreshold` |
| деньги за ход | да | нет (токены) | `cost` в `usage_update` |
| лимиты аккаунта | подписка / z.ai | `account/rateLimits/*` | нет |
| картинки на вход | да | url / путь | да |
| родные субагенты | Task/Agent, команды | дочерние нити | локальные + A2A |
| вход без браузера | токен подписки | ключ, **код устройства** | ключ API, Vertex |
| изоляция аккаунтов | `CLAUDE_CONFIG_DIR` | `CODEX_HOME` | только `HOME` / память процесса |
| песочница | режимы разрешений | не описана на найденных страницах — ? | Docker/Podman на Linux |

---

## 3. Проверить на бинарнике (до и в ходе первого среза)

1. Codex 0.174.0: `codex mcp-server` (инструменты, `conversationId`), `thread/rollback` или `thread/revert`,
   поведение `externalAgentConfig/import SESSIONS`, `dynamicTools` + `item/tool/call`, принимают ли `image.url`
   data-URL, окно автосжатия оверлеем `config` на `thread/start`, приходят ли `thread/started` для нитей
   субагентов, память процесса и время `thread/resume`, Linux-песочница на ядре VPS.
2. Gemini 0.72.0: работает ли `--acp` вместе с `--fake-responses` (стенд без токенов), поведение `session/prompt`
  во время активного промпта, что происходит с сессией при `session/load` дважды, вход `oauth-personal` в ACP на
   сервере без браузера (`NO_BROWSER`), формат файлов `chats/session-*.json` (для «Вне Perimeter»), жив ли
   «IDE mode» в ACP (дифы через сервер-компаньон).
3. z.ai + Codex: рецепт из доков против env-ключа; размышления `glm-5.4` через Responses.
4. ACP-агенты не из большого трёх (OpenCode, Copilot): что реально отдают из `sessionCapabilities`.

---

## Источники

Внешние источники — в конце каждого разбора. По коду Периметра:

- Наш код: `packages/supervisor/src/{supervisor,delegate,pool}.ts`, `session/{engine,manager,sdk,types}.ts`,
  `packages/protocol/src/frames.ts`, `apps/desktop/renderer/src/lib/providers.ts`; прежний разбор Claude —
  `research/claude-cli-recon.md`.
