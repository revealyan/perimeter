// Настройки сессии на лету (25.12, владелец: «не доработан выбор аккаунта, модели, эффорта и т.д. в инпуте сессии»):
// пикеры композера существующей сессии — как в старом окне (apps/desktop SessionPickers): «аккаунт · модель», усилие
// (если модель его знает), режим разрешений; всё — cmd:session.settings { profile?, model?, effort?, permissionMode? }.
// Что хаб умеет менять на ходу: модель и режим — сразу (со следующего шага), усилие — то же, аккаунт — только между
// ходами (занятой хаб отвечает BUSY словами → тост «для новых сессий»). Новая сессия — те же выборы уходят в cmd:session.new.
// Размышления (Thinking) — не настройка сессии, а режим ленты пульта (Normal / Thinking / Verbose в шапке).
import type { SessionState } from '../data/types';
import type { ModelInfo, ProfileInfo } from './client';

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const EFFORT_ORDER: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];
export const EFFORT_LABEL: Record<EffortLevel, string> = { low: 'низкое', medium: 'среднее', high: 'высокое', xhigh: 'очень высокое', max: 'максимальное' };

export interface ModeInfo { id: string; label: string; hint: string }
/** Режимы разрешений — как в старом окне (SessionPickers.MODES): подписи и подсказки те же. */
export const PERMISSION_MODES: readonly ModeInfo[] = [
  { id: 'default', label: 'Спрашивать', hint: 'каждое действие — с разрешения' },
  { id: 'acceptEdits', label: 'Правки без спроса', hint: 'файлы правит сам, команды — с разрешения' },
  { id: 'plan', label: 'План', hint: 'только читает и предлагает план' },
  { id: 'auto', label: 'Авто', hint: 'классификатор решает сам; на шлюзах (z.ai) может отказывать в действиях — тогда «Правки без спроса»; модель проверок — в настройках аккаунта' },
  { id: 'bypassPermissions', label: 'Без ограничений', hint: 'никаких вопросов вообще — опасно: rm -rf и push пройдут молча' },
];
/** Режим сессии, о котором сводка молчит (движок без сведений) — как в старом окне. */
export const DEFAULT_PERMISSION_MODE = 'acceptEdits';

export function modeLabel(id: string | undefined): string {
  return PERMISSION_MODES.find((m) => m.id === id)?.label ?? id ?? '—';
}

/** Усилие словами: undefined/null — «по умолчанию». */
export function effortLabel(e: string | null | undefined): string {
  return e ? (EFFORT_LABEL[e as EffortLevel] ?? e) : 'по умолчанию';
}

/** Подпись аккаунта: displayName, иначе имя. */
export const profileLabel = (p: Pick<ProfileInfo, 'name' | 'displayName'>): string => p.displayName?.trim() || p.name;

/** «sonnet[1m]» → «sonnet»: сессия может знать модель с окном, список аккаунта — без суффикса. */
export const baseModelId = (id: string): string => id.replace(/\[1m\]$/i, '').trim();

const COMMON_MODELS = ['sonnet', 'opus', 'haiku'];
/** Подсказки для аккаунтов, у которых список моделей ещё не получен (старый supervisor, шлюз). */
const MODEL_HINTS: Record<string, string[]> = { zai: ['glm-5.3', 'glm-5.3-flash'] };

/** Модели для выбора: список аккаунта; нет списка — модель по умолчанию и обычные имена (без сведений об усилии). */
export function profileModels(p: ProfileInfo | undefined): ModelInfo[] {
  if (p?.models && p.models.length > 0) return p.models;
  const ids = MODEL_HINTS[p?.name ?? ''] ?? [...(p?.model ? [p.model] : []), ...COMMON_MODELS];
  return [...new Set(ids)].map((id) => ({ id }));
}

/**
 * Модель сессии в списке аккаунта: сессия знает полный id (claude-sonnet-5-5), список — псевдоним (sonnet), или наоборот
 * (сводка хаба держит псевдоним, список аккаунта — полные имена): короткий псевдоним без дефисов ищем внутри полного id —
 * в любую сторону.
 */
export function findModel(p: ProfileInfo | undefined, modelId: string | undefined): ModelInfo | undefined {
  if (!modelId || !p) return undefined;
  const list = profileModels(p);
  const id = baseModelId(modelId).toLowerCase();
  const short = (s: string): boolean => !s.includes('-') && !s.includes('[');
  return list.find((m) => m.id.toLowerCase() === id)
    ?? list.find((m) => short(m.id) && id.includes(m.id.toLowerCase()))
    ?? list.find((m) => short(id) && m.id.toLowerCase().includes(id));
}

/** Уровни усилия модели сессии (по порядку): уровни модели из списка аккаунта; модель без сведений об уровнях при effortFallback аккаунта (шлюз не сообщает уровни — сервер предлагает стандартные) — стандартные; иначе пусто — выбора усилия нет. */
export function effortsFor(p: ProfileInfo | undefined, modelId: string | undefined): EffortLevel[] {
  const m = findModel(p, modelId ?? p?.model);
  if (m?.efforts && m.efforts.length > 0) return EFFORT_ORDER.filter((e) => m.efforts!.includes(e));
  if (m && p?.models && p.models.length > 0 && p.effortFallback === true) return [...EFFORT_ORDER];
  return [];
}

/** Подпись модели: label списка, иначе id. */
export const modelLabel = (m: ModelInfo | undefined, id: string | undefined): string => m?.label ?? (baseModelId(id ?? '') || 'модель по умолчанию');

/** Что у сессии сейчас (из строки списка) — для пикеров и сверки с выбором. */
export interface SessionSettings { profile?: string; model?: string; effort?: string; permissionMode?: string }
/** Патч для cmd:session.settings / cmd:session.new: только то, что меняется; null — менять нечего. */
export type SettingsPatch = { profile?: string; model?: string; effort?: EffortLevel | null; permissionMode?: string };

/** Разница выбранного и текущего: пусто (null) — выбор совпал с текущим, слать нечего. effort: undefined — не трогаем, null — «по умолчанию». */
export function settingsPatch(cur: SessionSettings, next: { profile?: string; model?: string; effort?: EffortLevel | null; permissionMode?: string }): SettingsPatch | null {
  const out: SettingsPatch = {};
  if (next.profile !== undefined && next.profile !== cur.profile) out.profile = next.profile;
  if (next.model !== undefined && baseModelId(next.model) !== baseModelId(cur.model ?? '')) out.model = next.model;
  if (next.effort !== undefined && next.effort !== (cur.effort ?? null)) out.effort = next.effort;
  if (next.permissionMode !== undefined && next.permissionMode !== (cur.permissionMode ?? DEFAULT_PERMISSION_MODE)) out.permissionMode = next.permissionMode;
  return Object.keys(out).length > 0 ? out : null;
}

/** Аккаунт меняется только между ходами (хаб: BUSY). */
export const busyForAccount = (state: SessionState | undefined): boolean => state === 'run' || state === 'wait' || state === 'load';

/** Отказ хаба словами: BUSY при смене аккаунта — «для новых сессий», иначе — текст хоста. */
export function settingsErrorText(e: unknown, patch: SettingsPatch | null): string {
  const raw = String((e as Error)?.message ?? e).replace(/^[A-Z_]+: /, '');
  if (patch?.profile !== undefined && /смена аккаунта|BUSY/i.test(String((e as Error)?.message ?? e))) return 'Аккаунт меняется только между ходами — дождитесь конца хода или нажмите «Стоп»; для новых сессий — выбор в «Новая сессия»';
  return `Настройки сессии не применились: ${raw.slice(0, 160)}`;
}
