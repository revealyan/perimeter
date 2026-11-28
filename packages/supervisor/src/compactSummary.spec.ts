// Изложение после сжатия контекста: узнаём по вступлению, чистим служебное (вступление, system-reminder, хвост для модели).
import { describe, expect, it } from 'vitest';
import { cleanCompactSummary, isCompactSummaryText, userContentText } from './compactSummary.js';

const lead = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.';

describe('изложение сжатия', () => {
  it('узнаётся по вступлению; обычная реплика — не изложение', () => {
    expect(isCompactSummaryText(`${lead}\n\nSummary:\n1. …`)).toBe(true);
    expect(isCompactSummaryText('  ' + lead)).toBe(true);
    expect(isCompactSummaryText('почини кольцо контекста')).toBe(false);
    expect(isCompactSummaryText('')).toBe(false);
  });

  it('чистое: без вступления, system-reminder, строки Summary: и хвоста с указаниями модели', () => {
    const text = [
      lead,
      '',
      '<system-reminder>',
      '<tools-used-before-summary>Bash, Read</tools-used-before-summary>',
      '</system-reminder>',
      'Summary:',
      '1. Primary Request and Intent:',
      '   Сделать пульт.',
      '',
      '9. Optional Next Step:',
      '   Ждать.',
      '',
      'If you need specific details from before compaction (like exact code snippets, error messages, or content you generated), read the full transcript at: /home/x/.claude/projects/p/s.jsonl',
      'Continue the conversation from where it left off without asking the user any further questions.',
      'The messages after this summary are the most recent messages from before compaction, kept verbatim.',
    ].join('\n');
    expect(cleanCompactSummary(text)).toBe([
      '1. Primary Request and Intent:',
      '   Сделать пульт.',
      '',
      '9. Optional Next Step:',
      '   Ждать.',
    ].join('\n'));
  });

  it('фраза из хвоста внутри самого изложения не режет текст: режем только последний случай, у конца', () => {
    const body = '1. План:\n   If you need specific details from before compaction — смотри журнал.\n2. Итог: готово.';
    expect(cleanCompactSummary(`${lead}\n\nSummary:\n${body}`)).toBe(body);
  });

  it('пусто или не изложение — null', () => {
    expect(cleanCompactSummary('')).toBeNull();
    expect(cleanCompactSummary('просто текст')).toBeNull();
    expect(cleanCompactSummary(lead)).toBeNull();
    expect(cleanCompactSummary(`${lead}\n\n<system-reminder>\n<x>\n</system-reminder>`)).toBeNull();
  });

  it('текст пользовательского сообщения: строка или текстовые блоки', () => {
    expect(userContentText('привет')).toBe('привет');
    expect(userContentText([{ type: 'text', text: 'a' }, { type: 'image', source: {} }, { type: 'text', text: 'b' }])).toBe('a\nb');
    expect(userContentText([{ type: 'image', source: {} }])).toBeNull();
    expect(userContentText(undefined)).toBeNull();
  });
});
