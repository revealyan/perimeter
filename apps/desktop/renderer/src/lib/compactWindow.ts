// Окно автокомпакта (autoCompactWindow Claude Code): когда контекст подходит к нему, история сжимается в выжимку.
// Для длинных окон (glm с 1M) владелец ставит 400–600K — чтобы сессия не «сгорала» на огромном контексте.
// Чьё окно у сессии: сессия → модель (своя — окно в названии; запись в списке аккаунта) → аккаунт (остальным
// моделям) → сам Claude Code (у края окна модели). Считает supervisor (autoCompact в сводке сессии) — здесь
// только подписи и варианты. Claude Code читает окно только при старте процесса: смена у идущей сессии — между
// ходами (процесс перезапускается с той же историей).
import { tokensLabel } from './outputLimit';

export const COMPACT_STEPS = [200_000, 300_000, 400_000, 500_000, 600_000, 800_000] as const;

export interface CompactOption { value: number | null; label: string }

/** Откуда окно; window отсутствует — только у Claude Code (сам решает, у края окна модели). */
export interface CompactEffective {
  source: 'session' | 'model' | 'account' | 'claude';
  window?: number;
}

/** Варианты: первый — «чужое» (defaultLabel) + шаги; нестандартное текущее — тоже в списке. */
export function compactOptions(current: number | undefined, defaultLabel: string): CompactOption[] {
  const steps: number[] = [...COMPACT_STEPS];
  if (current !== undefined && !steps.includes(current)) steps.push(current);
  steps.sort((a, b) => a - b);
  return [{ value: null, label: defaultLabel }, ...steps.map((n) => ({ value: n, label: tokensLabel(n) }))];
}

const withWindow = (word: string, w: number | undefined): string => `${word}${w !== undefined ? ` (${tokensLabel(w)})` : ''}`;

/** Подпись уровня выше — куда достанется сессия/модель без своего окна: «как у модели (400K)». */
export function inheritedLabel(e: CompactEffective): string {
  if (e.source === 'model') return withWindow('как у модели', e.window);
  if (e.source === 'account') return withWindow('как у аккаунта', e.window);
  return 'как у Claude Code';
}

/** Чьё окно — словами (без самого окна). */
export function sourceLabel(e: CompactEffective | undefined): string {
  if (!e) return 'решает Claude Code';
  if (e.source === 'session') return 'задано у сессии';
  if (e.source === 'model') return 'задано у модели';
  if (e.source === 'account') return 'задано у аккаунта';
  return 'решает Claude Code — сжатие у края окна модели';
}

/** Окончательное окно одной строкой для подсказки: «400K — задано у модели». */
export function effectiveLabel(e: CompactEffective | undefined): string {
  return e?.window !== undefined ? `${tokensLabel(e.window)} — ${sourceLabel(e)}` : sourceLabel(e);
}

/** Новая карта «модель → окно»: window null — убрать у модели. */
export function withModelWindow(map: Record<string, number> | undefined, id: string, window: number | null): Record<string, number> {
  const out: Record<string, number> = { ...(map ?? {}) };
  if (window === null) delete out[id];
  else out[id] = window;
  return out;
}

/** Подпись «без своего окна» для сессии: чьё достанется — считает supervisor; старый без autoCompact — по аккаунту. */
export function inheritedCompactLabel(session: { autoCompact?: { inherited: CompactEffective } }, profile: { compactWindow?: number } | undefined): string {
  const inh = session.autoCompact?.inherited;
  if (inh) return inheritedLabel(inh);
  return inheritedLabel(profile?.compactWindow !== undefined ? { source: 'account', window: profile.compactWindow } : { source: 'claude' });
}
