# Recon: ACP (Agent Client Protocol) — «любой другой харнес» одной дверью (06.12.2026)

Зачем: после Claude Code, Codex и Gemini не писать по адаптеру на каждый CLI — остальных подключает ACP.
Здесь только факты; как встроить — `docs/design/harness.md` (адаптер ACP — срез 6), сводка и пометки —
`research/README.md`.

Источники: [schema](https://agentclientprotocol.com/protocol/schema), [реестр](https://agentclientprotocol.com/get-started/registry) **[доки]**, репозитории `agentclientprotocol/*` **[реестр]** (все правились 04–06.12.2026).

## 1. Протокол (schema на сайте; PROTOCOL_VERSION = 1 в SDK)

Клиент → агент: `initialize` (`clientCapabilities {fs {readTextFile, writeTextFile}, terminal, elicitation…}`,
`clientInfo`, `protocolVersion`), `authenticate {methodId}`, `logout`, `session/new {cwd, mcpServers,
additionalDirectories?, systemPrompt?}` → `{sessionId, configOptions?, modes?}` (может ответить `auth_required`
`-32000`), `session/load {sessionId, cwd, mcpServers}`, `session/resume`, `session/list {cursor, cwd}`,
`session/close`, `session/delete`, `session/prompt {sessionId, prompt: ContentBlock[]}` → `{stopReason}` (`end_turn
| max_tokens | max_turn_requests | refusal | cancelled`), `session/cancel`, `session/set_mode {modeId}`,
`session/set_config_option`; расширения — `ExtRequest` / `ExtNotification`; отмена запроса — `$/cancel_request`.

Агент → клиент: `session/update` (`user_message_chunk`, `agent_message_chunk`, `agent_thought_chunk`,
`tool_call` / `tool_call_update` — `toolCallId`, `title`, `kind`, `status (pending | in_progress | completed |
failed)`, `content` (`content` | `diff {path, newText, oldText}` | `terminal` | `session`), `locations`,
`rawInput`, `rawOutput`; `plan` — `entries [{content, priority, status}]`, `plan_update`, `plan_removed`;
`available_commands_update`; `current_mode_update`; `config_option_update`; `session_info_update {title, updatedAt}`;
`usage_update {used, size, cost {amount, currency} | null}`; `notice`; `compaction_update`, `compaction_summary_chunk`;
`subagent_update {sessionId, title, cwd, state, capabilities}`; `session_message` / `session_message_chunk`
(`senderSessionId` → `recipientSessionId` — **сообщения между сессиями** уже в протоколе),
`session/request_permission {toolCall, options: PermissionOption[]}` → `{outcome: {selected {optionId}} | cancelled}`;
варианты опций: `allow_once`, `allow_always`, `reject_once`, `reject_always`;
`fs/read_text_file`, `fs/write_text_file`; `terminal/create | kill | output | wait_for_exit | release`;
`elicitation/create` (форма или url), `elicitation/complete`.

Возможности агента: `loadSession`, `promptCapabilities {image, audio, embeddedContext}` (текст и `resource_link`
обязательны всегда), `mcpCapabilities {http, sse}`, `sessionCapabilities {list, resume, close, delete,
systemPrompt, additionalDirectories}` (`fork` в схеме не найден, хотя OpenCode его заявляет). Аутентификация:
`authMethods` типа `env_var`, `terminal` или свой метод агента.

## 2. Реестр

46 записей (45 агентов; `registry.json`, `v1/latest`), включая: Gemini CLI, OpenCode, GitHub Copilot, Cursor,
Kiro CLI, Qwen Code, Kimi Code, MiniMax Code, Mistral Vibe, GLM Agent (комьюнити-обёртка над GLM: форк и
персистентность сессий), goose, Cline, Amp, Factory Droid, Junie, Devin, DeepAgents, Google Antigravity.
Адаптеры: Claude Agent (`agentclientprotocol/claude-agent-acp`, «Use Claude Agent SDK from any ACP client»),
Codex (`agentclientprotocol/codex-acp`), Amp, pi.

## 3. OpenCode (для ориентира) **[доки]**

`opencode acp` — родной ACP-агент по stdio: изображения, разрешения `once | always | reject` с дифом, режим =
выбор агента, модели `provider/model` с суффиксом усилия, `loadSession`, возможности `close`, `delete`, `fork`,
`list`, `resume`, `additionalDirectories`, вопросы через elicitation, сжатие, `usage_update`, обновления
дочерних сессий. Каталог провайдеров — models.dev; есть провайдер «Claude Agent» (локальный Claude Code).

---

## Источники

- ACP: agentclientprotocol.com (schema, registry); репозитории `agentclientprotocol/{agent-client-protocol,
  registry, codex-acp, claude-agent-acp}`; opencode.ai/docs/acp, /docs/providers.
