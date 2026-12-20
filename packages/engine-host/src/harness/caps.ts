// Способности харнесов (harness.md §5, уточнения — приложение А к stories-harness.md): клиент спрашивает их
// вместо «если codex». Уходят клиенту в event:hello.harnesses (H0.3). CLAUDE_CAPS — по нынешнему поведению движка;
// CODEX и GEMINI — по разборам research/: до срезов 1–2 предварительные, уточняет каждая следующая сторя.

import type { HarnessCaps } from '@perimeter/engine';

export const HARNESS_IDS = ['claude', 'codex', 'gemini'] as const;
export type KnownHarnessId = (typeof HARNESS_IDS)[number];

/** Как называем в интерфейсе. acp:<id> — свой ACP-агент (срез 6): имя — id агента. */
export function harnessName(id: string): string {
  if (id === 'claude') return 'Claude Code';
  if (id === 'codex') return 'Codex';
  if (id === 'gemini') return 'Gemini CLI';
  return id.startsWith('acp:') ? id.slice(4) : id;
}

/** Нынешний движок: процесс на сессию, очередь CLI, карточка на инструмент, сжатие репликой /compact. */
export const CLAUDE_CAPS: HarnessCaps = {
  topology: 'process-per-session',
  nativeIdAtOpen: false,          // id приходит с system/init — после первой реплики
  fork: true, listForeign: true, readHistory: true,   // forkSession; ~/.claude/projects/*.jsonl
  queue: 'cli',
  permissions: 'cards',
  permissionOptions: true,        // «дальше не спрашивать» — updatedPermissions
  questions: true,                // AskUserQuestion
  modes: 'claude',
  modelLive: true, effortLive: true, effortFromProvider: false,
  contextUsage: true, contextBreakdown: true, contextWindow: true,
  compactNow: true, compactWindow: true, compactTrigger: 'message',
  cost: true, limits: true,
  images: true, liveToolOutput: false, turnDiff: false, plan: true,
  nativeSubagents: true, childThreads: false,
  rulesFiles: ['CLAUDE.md'],
  reasoning: 'text',
};

/**
 * codex app-server (research/codex-recon.md): один процесс на аккаунт, очередь через turn/steer, политика и
 * песочница вместо карточек, готовый диф за ход, дочерние нити как отдельные сессии. Уточняют H1.2–H1.10.
 */
export const CODEX_CAPS: HarnessCaps = {
  topology: 'server-per-account',
  nativeIdAtOpen: true,           // thread/start отвечает id
  fork: true, listForeign: true, readHistory: true,   // thread/fork, thread/list, thread/read
  queue: 'steer',
  permissions: 'policy',
  permissionOptions: true,        // accept / acceptForSession / decline…
  questions: true,                // requestUserInput
  modes: 'policy',
  modelLive: true, effortLive: true, effortFromProvider: true,   // model/list.supportedReasoningEfforts
  contextUsage: true, contextBreakdown: false, contextWindow: true,
  compactNow: true, compactWindow: false, compactTrigger: 'rpc',  // thread/compact/start
  cost: false, limits: true,      // только токены; account/rateLimits
  images: true, liveToolOutput: true, turnDiff: true, plan: true,
  nativeSubagents: true, childThreads: true,
  rulesFiles: ['AGENTS.md'],
  reasoning: 'summary',
};

/**
 * gemini --acp (research/gemini-cli-recon.md, research/acp-recon.md): один процесс на аккаунт, подмешивания в
 * промпт нет (очередь держит supervisor), разрешения и режимы — из ACP. Уточняют H2.2–H2.10.
 */
export const GEMINI_CAPS: HarnessCaps = {
  topology: 'server-per-account',
  nativeIdAtOpen: true,           // session/new
  fork: false, listForeign: true, readHistory: true,  // --list-sessions; файлы chats/
  queue: 'client',
  permissions: 'acp',
  permissionOptions: true,        // варианты request_permission
  questions: true,                // инструмент ask_user
  modes: 'acp',
  modelLive: true, effortLive: false, effortFromProvider: false,
  contextUsage: true, contextBreakdown: false, contextWindow: true,   // usage_update {used, size}
  compactNow: true, compactWindow: true, compactTrigger: 'message',   // /compress репликой; compressionThreshold
  cost: true, limits: false,      // cost в usage_update; лимитов аккаунта нет
  images: true, liveToolOutput: false, turnDiff: false, plan: false,
  nativeSubagents: true, childThreads: false,
  rulesFiles: ['GEMINI.md'],
  reasoning: 'text',              // agent_thought_chunk — текстом
};

const KNOWN: Record<KnownHarnessId, HarnessCaps> = { claude: CLAUDE_CAPS, codex: CODEX_CAPS, gemini: GEMINI_CAPS };

/** Способности по id; acp:<id> — пока как Gemini (тот же адаптер ACP; свои sessionCapabilities — срез 6). */
export function capsOf(id: string): HarnessCaps {
  if (id === 'claude' || id === 'codex' || id === 'gemini') return KNOWN[id];
  return GEMINI_CAPS;
}
