// Провайдер агента — кто крутит сессию: Claude Code (через SDK) или Codex (через app-server). UI ветвится
// не на if-ах «если codex», а по возможностям: компонент спрашивает «умеет ли провайдер X» и показывает своё.
// Владелец 30.11: «в компонент встраивается тип провайдера: по умолчанию специфическая реализация, иначе общая,
// но общей может и не быть — у Codex нет детализации контекста, а у Claude есть».
// Матрица сверена с официальным протоколом Codex app-server (learn.chatgpt.com/docs/app-server, 30.11.2026).
// С H0.3 способности приходят с сервера (hello.harnesses, harnessOf); таблица ниже — запасная для старого supervisor.
// Чистые данные и функции — без React.

import type { HarnessInfo } from '@perimeter/protocol';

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
  /** id харнеса: claude | codex (таблица) либо gemini | acp:<id> — с сервера */
  id: string;
  /** как называем в интерфейсе */
  name: string;
  caps: ProviderCaps;
}

/** У кого можно спросить харнес: сессия (поле harness — новый supervisor, иначе provider), готовое описание или id. */
export type HarnessSubject = { harness?: string; provider?: string } | ProviderInfo | string;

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

const isInfo = (p: unknown): p is ProviderInfo => typeof p === 'object' && p !== null && 'caps' in p && typeof (p as { id?: unknown }).id === 'string';

const table = (id: string): ProviderInfo | undefined => (id === 'claude' ? CLAUDE : id === 'codex' ? CODEX : undefined);

/**
 * Провайдер по id или по уже готовому описанию (чтобы нельзя было ошибиться, передав не то); нет поля или незнакомое
 * значение (сессия со старого supervisor'а) — Claude Code.
 */
export function providerOf(p: ProviderId | ProviderInfo | string | null | undefined): ProviderInfo {
  if (isInfo(p)) return p;
  const id = typeof p === 'string' ? p : undefined;
  return (id !== undefined && table(id)) || CLAUDE;
}

/**
 * Харнес сессии: harness → provider → claude; готовое описание — его id. Описание узнаём по caps, не по id:
 * у вида сессии (SessionView) тоже есть id — uuid сессии, приняв его за харнес, «Контекст» терял реализацию Claude.
 */
export function harnessIdOf(s: HarnessSubject | null | undefined): string {
  if (typeof s === 'string') return s;
  if (!s) return 'claude';
  if (isInfo(s)) return s.id;
  return s.harness ?? s.provider ?? 'claude';
}

/**
 * Способности харнеса сессии: сервер (hello.harnesses) важнее зашитой таблицы — что сервер не прислал, берём из
 * таблицы по id. Нет harnesses (старый supervisor) или сервер харнес не знает — одна таблица; id таблице незнаком
 * (gemini, acp:<id>) — запасные способности Claude, но id и имя — сессии: слот выбирает реализацию по её id,
 * а «это не Claude» видно и без сервера. В caps — только те ключи, что знает окно.
 */
export function harnessOf(session: HarnessSubject | null | undefined, harnesses: readonly HarnessInfo[] | null | undefined): ProviderInfo {
  const id = harnessIdOf(session);
  const info = harnesses?.find((h) => h.id === id);
  const known = table(id);
  const fallback: ProviderInfo = known ?? { ...CLAUDE, id, name: id };
  if (!info) return fallback;
  const caps = { ...fallback.caps };
  for (const k of Object.keys(fallback.caps) as CapPath[]) {
    const v = (info.caps as Record<string, unknown>)[k];
    if (v !== undefined) caps[k] = v as never;
  }
  return { id: info.id, name: info.name, caps };
}

type CapPath = keyof ProviderCaps;

/** Умеет ли провайдер это: has(provider, 'contextBreakdown'). */
export function has(p: ProviderInfo | ProviderId | string | null | undefined, cap: CapPath): boolean {
  return providerOf(p).caps[cap] !== false;
}

/** Таблица возможностей — для документа и тестов: где провайдеры расходятся. */
export function capabilityDiff(): Array<{ cap: CapPath; claude: ProviderCaps[CapPath]; codex: ProviderCaps[CapPath] }> {
  return (Object.keys(CLAUDE.caps) as CapPath[]).map((cap) => ({ cap, claude: CLAUDE.caps[cap], codex: CODEX.caps[cap] }));
}
