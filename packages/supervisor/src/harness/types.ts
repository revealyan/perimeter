// Контракт харнеса (docs/design/harness.md §5 с уточнениями приложения А к stories-harness.md): нейтральные
// события, сессия, способности, рантайм. Движок сессии (session/engine.ts) знает только это — кто крутит
// сессию (Claude Code, Codex, ACP-агент), решает адаптер.

import type { ContentBlock, EffortLevel, Event, Question } from '@perimeter/protocol';
import type { SpawnInfo } from '../session/manager.js';

export type HarnessId = 'claude' | 'codex' | 'gemini' | `acp:${string}`;

/** Способности — их клиент спрашивает вместо «если codex». */
export interface HarnessCaps {
  topology: 'process-per-session' | 'server-per-account';
  nativeIdAtOpen: boolean;      // id сессии известен до первого хода
  fork: boolean; listForeign: boolean; readHistory: boolean;   // история без возобновления
  queue: 'cli' | 'steer' | 'client';                          // harness.md §11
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
  /** как модель показывает размышления (приложение А.4: есть в ProviderCaps окна — иначе потерялось бы при переходе на hello.harnesses) */
  reasoning: 'text' | 'summary';
}

/** Ввод человека: текст, картинки (data-URL или base64), метка реплики в ленте клиента (приложение А.3). */
export interface HarnessInput {
  text: string;
  images?: string[];
  clientTag?: string;
}

/** Ответ на карточку: варианты харнеса или форма Claude (updatedInput/updatedPermissions — контракт canUseTool SDK). */
export type PermissionAnswer =
  | { decision: string; answers?: Record<string, string> }
  | { behavior: 'allow' | 'deny'; updatedInput?: unknown; updatedPermissions?: unknown };

/** Флаги сессии Claude на лету (SDK applyFlagSettings): усилие, ultracode, лимит ответа. */
export interface ClaudeFlags {
  effortLevel: EffortLevel | null;
  ultracode: boolean;
  /** null — лимит ответа по умолчанию Claude Code; undefined — не менять */
  outputTokens?: number | null;
}

/** Метрики хода в кадре event:turn.result — той же формы. */
type TurnResultFrame = Extract<Event, { type: 'event:turn.result' }>;

/** События — ровно то, что движку нужно для сегодняшних кадров. */
export type HarnessEvent =
  /** процесс харнеса поднялся и готов принять ввод (Claude: initializationResult) — хук onReady, без кадра */
  | { type: 'ready'; nativeId?: string; model?: string; modes?: unknown; models?: unknown }
  /** паспорт окружения (Claude: system/init) → кадр event:session.init; родной id сессии едет в claudeSessionId */
  | {
      type: 'init'; nativeId?: string; model?: string; permissionMode?: string;
      tools?: string[]; mcpServers?: Array<{ name: string; status: string }>;
      slashCommands?: string[]; agents?: string[]; skills?: string[];
      /** режимы агента ACP (session/new → modes.availableModes) → кадр event:session.init.modes (H2.2) */
      modes?: Array<{ id: string; name?: string }>;
    }
  | { type: 'turn.start'; turnId?: string }
  | { type: 'delta'; kind: 'text' | 'thinking' | 'tool_input'; delta: string; tool?: string }
  /** текст thinking-блока с подписью (журнал thinking.log — хук onThinking; приложение А.1) */
  | { type: 'thinking'; signature: string; text: string }
  | { type: 'assistant'; messageId: string; block: ContentBlock }
  | { type: 'tool.result'; toolUseId: string; result?: unknown; isError?: boolean }
  | { type: 'tool.output'; toolUseId: string; chunk: string }              // живой вывод команды
  /** харнес спрашивает разрешения; cancel(message) — карточка погашена без ответа человека (таймаут, остановка) */
  | { type: 'permission.ask'; requestId: string; request: PermissionAsk; cancel: (message: string) => void }
  /** харнес сам закрыл запрос (отмена со стороны SDK, serverRequest/resolved у Codex): карточку в UI гасим */
  | { type: 'permission.expire'; requestId: string; reason: string }
  /** ветка субагента Claude (кадры event:subagent.*; событие child — родные субагенты Codex, другое) */
  | { type: 'subagent'; phase: 'start' | 'message' | 'stop'; parentToolUseId: string; kind?: 'text' | 'thinking' }
  /** агент взял реплику из очереди supervisor'а (приложение А.3; у Claude взятие сверяется по транскрипту) */
  | { type: 'queue.taken'; clientTag: string }
  | { type: 'plan'; steps: Array<{ step: string; status: 'pending' | 'in_progress' | 'completed' }> }
  | { type: 'diff'; diff: string }
  | { type: 'usage'; used?: number; size?: number; costUsd?: number }
  /** окна лимитов аккаунта (подписка Claude: rate_limit_event — хук onRateLimit) */
  | { type: 'limits'; windows: unknown }
  | {
      type: 'compact'; phase: 'start' | 'done' | 'failed' | 'summary';
      trigger?: 'manual' | 'auto'; preTokens?: number; postTokens?: number; durationMs?: number; error?: string; summary?: string;
    }
  | { type: 'retry'; attempt: number; maxRetries: number; delayMs: number; status: number | null; error: string }
  | { type: 'child'; phase: 'start' | 'update' | 'stop'; nativeId: string; title?: string; status?: string }
  | {
      type: 'turn.end'; status: 'completed' | 'interrupted' | 'failed'; error?: { message: string; code?: string };
      /** категория итога харнеса (Claude: success, error_during_execution…) — в кадр как есть */
      subtype?: string;
      /** метрики хода Claude — в кадр как есть */
      result?: string; costUsd?: number; usage?: TurnResultFrame['usage']; modelUsage?: TurnResultFrame['modelUsage'];
      numTurns?: number; durationMs?: number; permissionDenials?: number; apiErrorStatus?: number | null;
      /** причина остановки хода харнеса (ACP stopReason: max_tokens | max_turn_requests | refusal) — в кадр как есть */
      stopReason?: string;
    }
  | { type: 'notice'; text: string }
  /** ошибка уровня харнеса, сессия живёт (MAP_FAILED — сообщение SDK не разобрано) */
  | { type: 'error'; code: string; message: string }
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

/** Сессия — то, что движок получает вместо QueryLike. */
export interface HarnessSession {
  events: AsyncIterable<HarnessEvent>;
  /**
   * Синхронно, как engine.send(): менеджер не ждёт и рассчитывает на синхронные ошибки («движок не запущен»,
   * «очередь ввода закрыта»). Харнесу с асинхронной отправкой — своя очередь внутри.
   */
  send(input: HarnessInput): void;
  interrupt(): Promise<void>;
  /** Ответ на карточку; false = запроса нет (таймаутнут/отменён харнесом/чужой). */
  respondPermission(requestId: string, answer: PermissionAnswer): boolean;
  setModel?(model: string): Promise<void>;
  /** режим Claude | политика и песочница | id режима ACP */
  setMode?(mode: unknown): Promise<void>;
  setEffort?(effort: string | null): Promise<void>;
  /** усилие, ultracode и лимит ответа одним оверлеем настроек Claude Code */
  applyFlags?(flags: ClaudeFlags): Promise<void>;
  compact?(): Promise<void>;
  context?(): Promise<unknown>;
  /** отпустить сессию; рантайм живёт, пока нужны другие (для Claude — остановить процесс) */
  close(): Promise<void>;
}

/** Рантайм — процесс, который держит сессии (Claude: по одному на сессию). */
export interface HarnessRuntime {
  /** вызывается и для возобновления (nativeId задан → resume/load; приложение А.5) */
  open(ctx: { profile: string; cwd: string; nativeId?: string; spawn: SpawnInfo }): Promise<HarnessSession>;
  /** на сессию, не на процесс: сосчитали ссылки, простой → погасить. session — какую отпускают: одному процессу служат несколько */
  release(session?: HarnessSession): Promise<void>;
  fork?(nativeId: string): Promise<HarnessSession>;
}

/** Откуда менеджер и wss берут рантайм аккаунта: один на аккаунт (harness/codex/runtime.ts — CodexRuntimes). */
export interface HarnessRuntimes {
  /** рантайм харнеса на аккаунте; undefined — у аккаунта нет рантайма (сессию поднимет sessionFactory, как раньше) */
  get(harness: string, profile: string | undefined): HarnessRuntime | undefined;
  /** остановить все процессы (остановка supervisor'а) */
  stop(): Promise<void>;
}
