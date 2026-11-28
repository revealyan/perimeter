// Строка «Контекст сжат» в ленте (/compact, автосжатие): событие event:context.compact или запись транскрипта.
// Чистые функции над данными элемента: заголовок, цифры (было → стало, сколько freed, за сколько), изложение.
import { clock } from './ru';

export interface CompactLineView {
  tone: 'ok' | 'bad';
  title: string;
  /** «965K → 18K · минус 98% · 1:56» */
  meta: string;
  /** изложение: что агент помнит дальше; нет — null */
  summary: string | null;
  /** текст ошибки, когда сжатие не вышло */
  error: string | null;
}

/** 965 149 → «965K», 17 826 → «17,8K», 2 569 → «2,6K», 1 200 000 → «1,2M». */
export function shortTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',').replace(',0', '')}M`;
  if (n >= 100_000) return `${Math.round(n / 1000)}K`;
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace('.', ',').replace(',0', '')}K`;
  return String(n);
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

/** Данные элемента ленты kind='compact' → что показать. */
export function compactLine(d: Record<string, unknown>): CompactLineView {
  const summary = typeof d['summary'] === 'string' && d['summary'].trim() !== '' ? d['summary'] : null;
  if (d['failed'] === true) {
    const error = typeof d['error'] === 'string' && d['error'].trim() !== '' ? d['error'] : null;
    return { tone: 'bad', title: 'Сжатие контекста не вышло', meta: '', summary, error };
  }
  const pre = num(d['preTokens']);
  const post = num(d['postTokens']);
  const ms = num(d['durationMs']);
  const parts: string[] = [];
  if (pre !== undefined && post !== undefined) {
    parts.push(`${shortTokens(pre)} → ${shortTokens(post)}`);
    if (pre > 0 && post < pre) parts.push(`минус ${Math.round((1 - post / pre) * 100)}%`);
  } else if (pre !== undefined) parts.push(`было ${shortTokens(pre)}`);
  else if (post !== undefined) parts.push(`стало ${shortTokens(post)}`);
  if (ms !== undefined && ms >= 1000) parts.push(clock(ms));
  return {
    tone: 'ok',
    title: d['trigger'] === 'auto' ? 'Контекст сжат сам — подошёл к окну автокомпакта' : 'Контекст сжат',
    meta: parts.join(' · '),
    summary,
    error: null,
  };
}

/** Строка активности, пока идёт сжатие: сколько уже. */
export function compactingText(at: number, now: number): string {
  const s = Math.max(0, Math.floor((now - at) / 1000));
  return `сжимаю контекст…${s >= 3 ? ` ${clock(now - at)}` : ''}`;
}
