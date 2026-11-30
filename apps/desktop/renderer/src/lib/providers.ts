// Провайдер агента — кто крутит сессию: Claude Code (через SDK) или Codex (через app-server). UI ветвится
// не на if-ах «если codex», а по возможностям: компонент спрашивает «умеет ли провайдер X» и показывает своё.
// Владелец 30.11: «в компонент встраивается тип провайдера: по умолчанию специфическая реализация, иначе общая,
// но общей может и не быть — у Codex нет детализации контекста, а у Claude есть».
// Матрица сверена с официальным протоколом Codex app-server (learn.chatgpt.com/docs/app-server, 30.11.2026).
// Чистые данные и функции — без React.

export type ProviderId = 'claude' | 'codex';

export interface ProviderCaps {
  /** заполнение контекста в процентах (Claude: getContextUsage; Codex: thread/tokenUsage/updated) */
  contextUsage: boolean;
  /** из чего состоит контекст — по категориям (системный промпт, инструменты, история). У Codex не описано */
  contextBreakdown: boolean;
  /** сжать историю прямо сейчас (Claude: /compact; Codex: thread/compact/start) */
  compactNow: boolean;
  /** окно автосжатия задаётся из окна (Claude: autoCompactWindow; у Codex — только конфигом Codex) */
  compactWindow: boolean;
  /** размышления: text — текстом потоком, summary — сводками (Codex: item/reasoning/summaryTextDelta) */
  reasoning: 'text' | 'summary';
  /** уровни усилия присылает провайдер списком (Codex: model/list.supportedReasoningEfforts); иначе — наши */
  effortFromProvider: boolean;
  /** разрешения: cards — карточка на каждый инструмент; policy — политика + песочница и запросы на команду/правку */
  permissions: 'cards' | 'policy';
  /** готовый агрегированный диф за ход (Codex: turn/diff/updated); иначе собираем из правок инструментов */
  turnDiff: boolean;
  /** план шагами со статусами (Claude: TodoWrite; Codex: turn/plan/updated) */
  plan: boolean;
  /** лимиты аккаунта (Claude: подписка или шлюз; Codex: account/rateLimits) */
  limits: boolean;
  /** стоимость хода в долларах (у Codex — только токены) */
  cost: boolean;
}

export interface ProviderInfo {
  id: ProviderId;
  /** как называем в интерфейсе */
  name: string;
  caps: ProviderCaps;
}

const CLAUDE: ProviderInfo = {
  id: 'claude',
  name: 'Claude Code',
  caps: {
    contextUsage: true, contextBreakdown: true, compactNow: true, compactWindow: true,
    reasoning: 'text', effortFromProvider: false, permissions: 'cards', turnDiff: false,
    plan: true, limits: true, cost: true,
  },
};

const CODEX: ProviderInfo = {
  id: 'codex',
  name: 'Codex',
  caps: {
    contextUsage: true, contextBreakdown: false, compactNow: true, compactWindow: false,
    reasoning: 'summary', effortFromProvider: true, permissions: 'policy', turnDiff: true,
    plan: true, limits: true, cost: false,
  },
};

export const PROVIDERS: Record<ProviderId, ProviderInfo> = { claude: CLAUDE, codex: CODEX };

/**
 * Провайдер по id или по уже готовому описанию (чтобы нельзя было ошибиться, передав не то); нет поля или незнакомое
 * значение (сессия со старого supervisor'а) — Claude Code.
 */
export function providerOf(p: ProviderId | ProviderInfo | null | undefined): ProviderInfo {
  const id = typeof p === 'string' ? p : p?.id;
  return (id !== undefined && PROVIDERS[id]) || CLAUDE;
}

type CapPath = keyof ProviderCaps;

/** Умеет ли провайдер это: has(provider, 'contextBreakdown'). */
export function has(p: ProviderInfo | ProviderId | null | undefined, cap: CapPath): boolean {
  return providerOf(p).caps[cap] !== false;
}

/** Таблица возможностей — для документа и тестов: где провайдеры расходятся. */
export function capabilityDiff(): Array<{ cap: CapPath; claude: ProviderCaps[CapPath]; codex: ProviderCaps[CapPath] }> {
  return (Object.keys(CLAUDE.caps) as CapPath[]).map((cap) => ({ cap, claude: CLAUDE.caps[cap], codex: CODEX.caps[cap] }));
}
