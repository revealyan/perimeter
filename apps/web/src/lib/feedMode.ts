// Режим детализации ленты живых данных (Normal / Thinking / Verbose) — что видно в ленте и что раскрыто по
// умолчанию. Значение хранится в prefs (lib/theme.ts: perimeter:prefs), переключатель — в шапке сессии.
import type { FeedItem, FeedLevel } from '../data/types';

export const FEED_LEVELS: Array<[FeedLevel, string]> = [['normal', 'Normal'], ['thinking', 'Thinking'], ['verbose', 'Verbose']];
export const isFeedLevel = (v: unknown): v is FeedLevel => v === 'normal' || v === 'thinking' || v === 'verbose';

/** Видна ли запись в режиме: служебное (решения по карточкам, субагенты, итоги хода) — только в Verbose. */
export function visibleIn(item: FeedItem, level: FeedLevel): boolean {
  if (item.kind === 'notice') return level === 'verbose';
  return true;
}

/** Сколько шагов группы видно свёрнутой карточкой: Normal/Thinking — первые три (как на кадре макета: «12 шагов», 3 строки), Verbose — все. */
export function stepsShown(level: FeedLevel, total: number): number {
  return level === 'verbose' ? total : Math.min(3, total);
}

/** Размышление текстом сразу — в Thinking и Verbose; в Normal — строкой «Размышление · N с». */
export const thinkOpen = (level: FeedLevel): boolean => level !== 'normal';

/** Правки в шагах раскрыты сразу только в Verbose. */
export const diffOpen = (level: FeedLevel): boolean => level === 'verbose';

/** Делегирование (ЭП-2): карточка вызова (задача и результат текстом) и итог воркера развёрнуты сразу только в Verbose. */
export const delegateOpen = (level: FeedLevel): boolean => level === 'verbose';
export const workerResultOpen = (level: FeedLevel): boolean => level === 'verbose';

/** Подпись размышления в Normal: «Размышление · 8 с»; печатает — «Размышляет…»; длилось неизвестно сколько — «Размышление». */
export function thinkTitle(durationMs: number | undefined, typing: boolean | undefined): string {
  if (typing) return 'Размышляет…';
  if (durationMs === undefined || durationMs < 500) return 'Размышление';
  const s = Math.round(durationMs / 1000);
  return s === 0 ? 'Размышление · меньше секунды' : `Размышление · ${s} с`;
}
