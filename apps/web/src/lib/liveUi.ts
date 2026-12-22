// Живой режим (данные хаба, не подставные): что показывать честно, чего в хабе ещё нет.
import { SECTIONS, type SectionId } from '../data/mock';
import type { AccessState } from '../data/live';
import type { HarnessInfo, ModelInfo, ProfileInfo } from '../lib/client';

/** Разделы настроек с настоящими данными (остальные пока подставные — в живом режиме скрыты). */
export const LIVE_SECTIONS: readonly SectionId[] = ['general', 'appearance', 'access', 'projects'];

/**
 * Разделы настроек для списка: живой режим — только с настоящими данными, подставный — все, кроме «Проектов» (их
 * отдаёт лишь хаб), «Субагентов» и «MCP». «Субагенты» (ЭП-2) — в живом режиме и только когда хост объявил делегирование
 * (возможность `delegate` в ack на hello): пока хост её не объявил, раздел скрыт. «Аккаунты и модели» (ЭП-4) — в живом
 * режиме, когда хост объявил управление аккаунтами (возможность `accounts`): без неё раздел — подставный, он скрыт.
 * «MCP» (ЭП-5) — только живой режим и возможность `mcp` (подставного кадра нет). «Ключи GitHub» (Н3) — живой режим и
 * возможность `keys` (cmd:keys.* исполняет бета или хост v2).
 */
export function visibleSections(live: boolean, o: { delegate?: boolean; accounts?: boolean; mcp?: boolean; keys?: boolean } = {}): typeof SECTIONS {
  return live
    ? SECTIONS.filter((s) => (LIVE_SECTIONS as readonly string[]).includes(s.id) || (s.id === 'agents' && o.delegate === true) || (s.id === 'accounts' && o.accounts === true) || (s.id === 'mcp' && o.mcp === true) || (s.id === 'keys' && o.keys === true))
    : SECTIONS.filter((s) => s.id !== 'projects' && s.id !== 'agents' && s.id !== 'mcp' && s.id !== 'keys');
}

/** Состояние входа — по-русски, для карточки сервера и шапки списка сессий. */
export function accessText(a: AccessState): string {
  switch (a) {
    case 'local': return 'на связи';
    case 'connecting': return 'подключаемся…';
    case 'ready': return 'на связи';
    case 'offline': return 'нет связи';
    case 'no-key': return 'не спарен';
    case 'unauthorized': return 'вход запрещён';
    case 'revoked': return 'устройство отозвано';
  }
}

/** Пульт открыт внутри приложения (app://perimeter): страница сама не знает адрес сервера — его передаёт приложение. */
export function isDesktopApp(): boolean {
  return location.protocol === 'app:';
}

/** Адрес сервера для карточек: с публичного адреса — из адреса страницы, в приложении — параметр `server` от него. */
export function serverLabel(): string {
  const fromApp = new URLSearchParams(location.search).get('server');
  return fromApp && fromApp.trim() ? fromApp.trim() : location.host;
}

/** Адреса живого режима, которые переходят в адрес страницы при смене экрана: адрес хаба, сервер от приложения, метка этой среды и цели переноса (env, targets), мост к окну (bridge, conn — Э3-4). */
export function liveUrlParams(): Record<string, string> {
  const q = new URLSearchParams(location.search);
  const out: Record<string, string> = {};
  for (const k of ['live', 'server', 'env', 'targets', 'bridge', 'conn']) { const v = q.get(k); if (v) out[k] = v; }
  return out;
}

/** Честная заглушка вместо подставного раздела: хаб этих данных пока не отдаёт. */
export const LIVE_EMPTY = {
  tasks: 'Доску задач проекта хаб ещё не отдаёт. План сессии — задачи, что агент составил в ленте (сделано, в работе, дальше), — карточкой «Задачи» в колонке сессии; на телефоне — «Ещё → Задачи».',
  kb: 'Базы знаний пока нет — разделы соберу из сессий, когда хаб их отдаёт.',
  search: 'Поиск появится вместе с задачами и базой знаний; сессии — списком слева.',
  sessions: 'Сессий пока нет — «Новая» заведёт первую на сервере, и она появится здесь.',
  notify: 'Уведомлений пока нет — запросы разрешения приходят в ленту сессии, а отдельной ленты уведомлений хаб ещё не отдаёт.',
};

/** Выбор модели/аккаунта для новой сессии в живом режиме: ключ пикера — «профиль::модель» (пустой профиль — аккаунт по умолчанию). */
export function pickKey(profile: string, model: string): string { return `${profile}::${model}`; }
export function parsePick(key: string): { profile?: string; model?: string } {
  const i = key.indexOf('::');
  const profile = key.slice(0, i);
  const model = key.slice(i + 2);
  return { ...(profile ? { profile } : {}), ...(model ? { model } : {}) };
}
export interface ModelChoice { key: string; label: string }
/**
 * Что предложить для новой сессии: модели аккаунта по умолчанию (просто модель; модель по умолчанию помечена), затем
 * модели каждого профиля («модель · профиль»). Нет ни моделей, ни профилей — выбора нет.
 */
export function modelChoices(o: { models?: readonly ModelInfo[]; defaultModel?: string; profiles?: readonly ProfileInfo[] }): ModelChoice[] {
  const out: ModelChoice[] = [];
  const seen = new Set<string>();
  const push = (profile: string, m: ModelInfo, isDefault: boolean, suffix: string): void => {
    const key = pickKey(profile, m.id);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ key, label: `${m.label ?? m.id}${suffix}${isDefault ? ' · по умолчанию' : ''}` });
  };
  for (const m of o.models ?? []) push('', m, m.id === o.defaultModel, '');
  for (const p of o.profiles ?? []) {
    const own = p.models ?? [];
    const list = own.length ? own : (p.model ? [{ id: p.model }] : []);
    for (const m of list) push(p.name, m, m.id === p.model, ` · ${p.displayName ?? p.name}`);
  }
  return out;
}

// ─── Харнесы (Э3-6): выбор для новой сессии и пометки в строках ───
/** Возможность сервера: харнесы codex / ACP в хосте движков (cmd:harness.probe, cmd:session.new { harness }). */
export const HARNESS_FEATURE = 'harness';

/** Что предложить для новой сессии: установленные харнесы сервера в его порядке (Claude первым); не установленные — тоже, с пометкой (выбрать нельзя). */
export function harnessChoices(harnesses: readonly HarnessInfo[]): Array<{ id: string; label: string; installed: boolean; version?: string; detail?: string }> {
  return harnesses.map((h) => ({ id: h.id, label: h.name, installed: h.installed, ...(h.version ? { version: h.version } : {}), ...(h.detail ? { detail: h.detail } : {}) }));
}

/** Имя харнеса по id для подписей: Claude — пусто (пометки нет), незнакомый — как есть. */
export function harnessLabel(id: string | null | undefined, harnesses: readonly HarnessInfo[]): string {
  if (!id || id === 'claude') return '';
  return harnesses.find((h) => h.id === id)?.name ?? (id.startsWith('acp:') ? id.slice(4) : id);
}
