// Markdown живой ленты: разбор блоков и инлайна, подсветка с кэшем, абзацы для телефона; кэш разбора по тексту.
import { describe, expect, it } from 'vitest';
import { markdown, markdownPlain, paragraphsOf, parseInline, parseMarkdown } from './markdown';
import { highlightCached, highlightLine } from './highlight';

describe('parseMarkdown: блоки', () => {
  it('абзацы, заголовки, списки (в т.ч. нумерованные и с переносами строк), code fence, цитата, линия', () => {
    const b = parseMarkdown('# Заголовок\n\nПервый абзац\nперенос строки.\n\n- пункт один\n- пункт два\n  продолжение\n\n1. первый\n2. второй\n\n```ts\nconst a = 1;\n```\n\n> цитата\n\n---\n\nхвост');
    expect(b.map((x) => x.t)).toEqual(['h', 'p', 'ul', 'ol', 'code', 'quote', 'hr', 'p']);
    expect(b[0]).toMatchObject({ level: 1, inl: ['Заголовок'] });
    expect(b[1]).toEqual({ t: 'p', inl: ['Первый абзац перенос строки.'] });
    expect(b[2]).toMatchObject({ items: [['пункт один'], ['пункт два продолжение']] });
    expect(b[4]).toMatchObject({ lang: 'ts', lines: ['const a = 1;'] });
    expect(b[5]).toEqual({ t: 'quote', inl: ['цитата'] });
  });
  it('печать: незакрытый fence — код до конца текста; пустой текст — пусто; CRLF — как LF', () => {
    expect(parseMarkdown('текст\n```py\nprint(1)\n')[1]).toMatchObject({ t: 'code', lang: 'py', lines: ['print(1)'] });
    expect(parseMarkdown('')).toEqual([]);
    expect(parseMarkdown('a\r\n\r\nb').map((x) => x.t)).toEqual(['p', 'p']);
  });
});

describe('parseInline: инлайн', () => {
  it('код, картинки, ссылки, жирный, курсив, голые адреса', () => {
    expect(parseInline('читает `usedPercentage`, а SDK отдаёт `percentage`.')).toEqual(['читает ', { k: 'code', s: 'usedPercentage' }, ', а SDK отдаёт ', { k: 'code', s: 'percentage' }, '.']);
    expect(parseInline('![схема](https://x/y.png) и [ссылка](https://a.b) и **жирный** и *курсив* и _тоже_')).toEqual([
      { k: 'img', src: 'https://x/y.png', alt: 'схема' }, ' и ', { k: 'a', href: 'https://a.b', inl: ['ссылка'] }, ' и ', { k: 'b', inl: ['жирный'] }, ' и ', { k: 'i', inl: ['курсив'] }, ' и ', { k: 'i', inl: ['тоже'] },
    ]);
    expect(parseInline('см. https://example.com/x?y=1.')).toEqual(['см. ', { k: 'a', href: 'https://example.com/x?y=1', inl: ['https://example.com/x?y=1'] }, '.']);
    expect(parseInline('2 * 3 * 4 — не курсив')).toEqual(['2 * 3 * 4 — не курсив']);
  });
  it('картинка data URL — как картинка; markdownPlain — текст без разметки; paragraphsOf — абзацы с пилюлями кода', () => {
    expect(parseInline('![x](data:image/png;base64,AAAA)')[0]).toMatchObject({ k: 'img', src: 'data:image/png;base64,AAAA' });
    expect(markdownPlain('## Заголовок\n\nТекст `кода` и **жирный**\n\n- пункт')).toBe('Заголовок\n\nТекст кода и жирный\n\nпункт');
    expect(paragraphsOf('Абзац `код`\n\n- список\n- второй')).toEqual([['Абзац ', { code: 'код' }], ['\n', '• ', 'список', '\n', '• ', 'второй', '\n']]);
    expect(paragraphsOf('')).toEqual([[]]);
  });
  it('разбор кэшируется по тексту: тот же текст — тот же массив блоков', () => {
    const a = markdown('кэш **проверка**');
    expect(markdown('кэш **проверка**')).toBe(a);
    expect(markdown('другой')).not.toBe(a);
  });
});

describe('highlight: подсветка кода', () => {
  it('ключевые слова, строки, числа, вызовы, комментарии; пустая строка — пусто; кэш по строке', () => {
    expect(highlightLine("const raw = d['usedPercentage']; // комментарий")).toEqual([['const', 'kw'], [' raw = d['], ["'usedPercentage'", 'str'], [']; '], ['// комментарий', 'cm']]);
    expect(highlightLine('if (fn(x)) return null;')).toEqual([['if', 'kw'], [' ('], ['fn', 'fn'], ['(x)) '], ['return', 'kw'], [' '], ['null', 'kw'], [';']]);
    expect(highlightLine('return 42;')).toEqual([['return', 'kw'], [' '], ['42', 'num'], [';']]);
    expect(highlightLine('')).toEqual([]);
    expect(highlightLine('  # не цвет, а комментарий')).toEqual([['  '], ['# не цвет, а комментарий', 'cm']]);
    expect(highlightLine('color: #fff;').some((t) => t[1] === 'cm')).toBe(false); // hex-цвет — не комментарий
    expect(highlightCached('x')).toBe(highlightCached('x'));
  });
});
