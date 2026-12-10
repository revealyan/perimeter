// Поиск: все слова запроса должны найтись, совпадения подсвечиваются, фильтры по виду и среде.
import { describe, expect, it } from 'vitest';
import type { SearchDoc } from '../data/types';
import { highlight, queryWords, searchDocs } from './search';

const D = (title: string, text: string, kind: SearchDoc['kind'], env: SearchDoc['env']): SearchDoc => ({ kind, title, text, snippet: [`…${text.slice(0, 12)}…`], meta: '', env });
const docs = [
  D('редизайн клиента', 'контекст в статусе берётся из usage', 'session', 'vps'),
  D('порты', 'контекст проброса портов', 'task', 'here'),
  D('статья', 'контекст и статус', 'kb', 'vps'),
];

describe('поиск', () => {
  it('слова запроса: латиница и кириллица, короче двух букв — пропускаются', () => {
    expect(queryWords('Контекст в статусе!')).toEqual(['контекст', 'статусе']);
    expect(queryWords('   ')).toEqual([]);
  });
  it('находятся документы со всеми словами; пустой запрос — ничего', () => {
    // «в» короче двух букв — не слово; «статус» ≠ «статусе» — совпадение точное
    expect(searchDocs(docs, 'контекст в статусе').map((h) => h.doc.title)).toEqual(['редизайн клиента']);
    expect(searchDocs(docs, 'контекст').map((h) => h.doc.title)).toEqual(['редизайн клиента', 'порты', 'статья']);
    expect(searchDocs(docs, '  ')).toEqual([]);
  });
  it('фильтры по виду и среде', () => {
    expect(searchDocs(docs, 'контекст', { kinds: ['task'] }).map((h) => h.doc.title)).toEqual(['порты']);
    expect(searchDocs(docs, 'контекст', { env: 'vps' }).map((h) => h.doc.title)).toEqual(['редизайн клиента', 'статья']);
  });
  it('подсветка: совпавшие слова — mark, инлайн-код остаётся пилюлей', () => {
    expect(highlight(['контекст в ', { code: 'status' }, ' и статус'], ['контекст', 'статус'])).toEqual([
      { text: 'контекст', hit: true, code: false }, { text: ' в ', hit: false, code: false }, { text: 'status', hit: false, code: true }, { text: ' и ', hit: false, code: false }, { text: 'статус', hit: true, code: false },
    ]);
  });
});
