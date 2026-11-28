// Изложение после сжатия контекста (/compact, автосжатие): Claude Code подкладывает его агенту сообщением от имени
// пользователя («This session is being continued…»). В ленте показываем его под строкой «Контекст сжат» — что агент
// помнит дальше. Чистим служебное: вступление, <system-reminder>, хвостовые указания модели.

const LEAD = /^\s*This session is being continued from a previous conversation[^\n]*(?:\n[^\n]*The summary below[^\n]*)?/;

/** Текст — изложение сжатия (а не реплика человека). */
export function isCompactSummaryText(text: string): boolean {
  return LEAD.test(text);
}

/** Изложение без служебных частей; null — пусто (или это не изложение). */
export function cleanCompactSummary(text: string): string | null {
  if (!isCompactSummaryText(text)) return null;
  let t = text.replace(LEAD, '');
  t = t.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '');
  // хвост для модели: «If you need specific details…», «Continue the conversation…» — человеку не нужен.
  // Берём последний случай и только у конца текста: внутри изложения такая фраза — часть содержания
  const tail = t.lastIndexOf('\nIf you need specific details from before compaction');
  if (tail >= 0 && t.length - tail < 1500) t = t.slice(0, tail);
  else {
    const c = t.lastIndexOf('\nContinue the conversation from where');
    if (c >= 0 && t.length - c < 1500) t = t.slice(0, c);
  }
  t = t.replace(/^\s*Summary:\s*\n/, '').trim();
  return t === '' ? null : t;
}

/** Текст пользовательского сообщения SDK/транскрипта: строка или текстовые блоки. */
export function userContentText(content: unknown): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts = content
    .filter((b): b is { type: 'text'; text: string } => typeof b === 'object' && b !== null && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string')
    .map((b) => b.text);
  return parts.length > 0 ? parts.join('\n') : null;
}
