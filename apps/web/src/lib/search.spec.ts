// Поиск: все слова запроса должны найтись, совпадения подсвечиваются, фильтры по виду и среде. Живой режим (Э3-7a):
// разбор ответа cmd:search.query, группы по виду, подписи, набор видов для команды.
import { describe, expect, it } from 'vitest';
import type { SearchHit as HubHit } from '@perimeter/protocol';
import type { SearchDoc } from '../data/types';
import { LIVE_GROUPS, groupHits, highlight, hitMeta, kindsFor, parseSearch, queryWords, searchDocs, snippetText, toggleKind } from './search';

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

describe('живой поиск (cmd:search.query)', () => {
  const sid = '11111111-1111-4111-8111-111111111111';
  const hit = (kind: HubHit['kind'], extra: Partial<HubHit> = {}): HubHit => ({ sessionId: sid, name: 'Редизайн клиента', projectId: 'p1', kind, snippet: [{ text: 'контекст ', hit: false }, { text: 'берётся', hit: true }], matches: 2, updatedAt: 1_700_000_000_000, seq: 41, itemId: 'b41', ...extra });

  it('ответ разбирается по схеме протокола; битый — пустой результат', () => {
    expect(parseSearch({ results: [hit('text')], truncated: true, tookMs: 3 })).toEqual({ results: [hit('text')], truncated: true, tookMs: 3 });
    expect(parseSearch({ results: [{ ...hit('text'), kind: 'notice' }], truncated: false, tookMs: 1 })).toEqual({ results: [], truncated: false, tookMs: 0 });
    expect(parseSearch(undefined)).toEqual({ results: [], truncated: false, tookMs: 0 });
  });
  it('группы — только непустые, в порядке «имя, реплика, текст, шаг»; внутри группы — как прислал сервер', () => {
    const groups = groupHits([hit('step'), hit('text'), hit('name', { itemId: undefined, seq: undefined }), hit('user'), hit('text', { itemId: 'b42' })]);
    expect(groups.map((g) => [g.kind, g.label, g.hits.length])).toEqual([['name', 'Сессии', 1], ['user', 'Реплики', 1], ['text', 'Ответы', 2], ['step', 'Шаги', 1]]);
    expect(groups[2]!.hits.map((h) => h.itemId)).toEqual(['b41', 'b42']);
    expect(groupHits([])).toEqual([]);
    expect(LIVE_GROUPS.map(([k]) => k)).toEqual(['name', 'user', 'text', 'step']);
  });
  it('подпись: имя · проект · время (у имени — без времени); сниппет одной строкой', () => {
    const names: Record<string, string> = { p1: 'demo' };
    expect(hitMeta(hit('text'), (id) => names[id ?? ''], () => '5 мин')).toBe('Редизайн клиента · demo · 5 мин');
    expect(hitMeta(hit('name', { projectId: undefined }), (id) => names[id ?? ''], () => '5 мин')).toBe('Редизайн клиента');
    expect(hitMeta(hit('text', { projectId: 'gone' }), (id) => names[id ?? ''] ?? 'проект удалён', () => '—')).toBe('Редизайн клиента · проект удалён · —');
    expect(snippetText(hit('text').snippet)).toBe('контекст берётся');
  });
  it('виды для команды: все или ни одного — без поля (сервер ищет везде); снятие последнего — снова все', () => {
    expect(kindsFor(new Set(['name', 'user', 'text', 'step']))).toBeUndefined();
    expect(kindsFor(new Set())).toBeUndefined();
    expect(kindsFor(new Set(['user', 'step']))).toEqual(['user', 'step']);
    expect(toggleKind(new Set(['name', 'user']), 'name')).toEqual(new Set(['user']));
    expect(toggleKind(new Set(['name']), 'name')).toEqual(new Set(['name', 'user', 'text', 'step']));
    expect(toggleKind(new Set(['name']), 'step')).toEqual(new Set(['name', 'step']));
  });
});
