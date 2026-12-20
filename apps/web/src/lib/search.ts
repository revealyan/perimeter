// Поиск: подставной corpus (сессии, задачи, база знаний — режим макета) и живые данные хаба (Э3-7a: cmd:search.query —
// имена сессий, реплики, ответы и шаги; сниппет с подсветкой приходит с сервера, секреты замаскированы там же).
// Подставный: все слова запроса (от двух букв) должны найтись в тексте документа; в сниппете совпадения
// подсвечиваются (`mark`), инлайн-код остаётся пилюлей.
import { searchDataSchema, type SearchData, type SearchHit as HubSearchHit, type SearchKind as HubSearchKind, type SearchSnippetPart } from '@perimeter/protocol';
import type { InlinePart, SearchDoc, SearchKind } from '../data/types';

export const queryWords = (q: string): string[] =>
  q.toLowerCase().split(/[^a-zа-яё0-9_]+/i).filter((w) => w.length >= 2);

/** Часть сниппета с разметкой: текст, совпадение (mark) или пилюля инлайн-кода. */
export interface SnipPart {
  text: string;
  hit: boolean;
  code: boolean;
}

/** Разметить совпадения со словами запроса. */
export function highlight(parts: InlinePart[], words: string[]): SnipPart[] {
  const out: SnipPart[] = [];
  const push = (text: string): void => {
    const lower = text.toLowerCase();
    let from = 0;
    while (from < text.length) {
      let at = -1;
      let len = 0;
      // самое раннее совпадение среди слов
      for (const w of words) {
        const i = lower.indexOf(w, from);
        if (i >= 0 && (at < 0 || i < at)) { at = i; len = w.length; }
      }
      if (at < 0) { out.push({ text: text.slice(from), hit: false, code: false }); break; }
      if (at > from) out.push({ text: text.slice(from, at), hit: false, code: false });
      out.push({ text: text.slice(at, at + len), hit: true, code: false });
      from = at + len;
    }
  };
  for (const p of parts) {
    if (typeof p === 'string') push(p);
    else out.push({ text: p.code, hit: false, code: true });
  }
  return out;
}

export interface SearchOpts {
  kinds?: SearchKind[];
  env?: 'all' | 'here' | 'vps';
}

export interface SearchHit {
  doc: SearchDoc;
  parts: SnipPart[];
  first: boolean;
}

export function searchDocs(docs: SearchDoc[], q: string, o: SearchOpts = {}): SearchHit[] {
  const words = queryWords(q);
  if (!words.length) return [];
  return docs
    .filter((d) => (o.kinds === undefined || o.kinds.includes(d.kind)) && (o.env === undefined || o.env === 'all' || d.env === o.env))
    .map((d) => ({ doc: d, hay: `${d.title} ${d.text}`.toLowerCase() }))
    .filter(({ hay }) => words.every((w) => hay.includes(w)))
    .map(({ doc }) => ({ doc, parts: highlight(doc.snippet, words), first: false }));
}

/* ─── живой режим (Э3-7a): cmd:search.query ─── */

/** Возможность сервера: поиск по своим сессиям (хаб объявляет сам, без хоста). */
export const SEARCH_FEATURE = 'search';
/** «Показать ещё»: шаг лимита и потолок протокола (дальше — уточнить запрос). */
export const SEARCH_PAGE = 30;
export const SEARCH_LIMIT_MAX = 100;
export const SEARCH_DEBOUNCE_MS = 250;

/** Группы находок по виду — в порядке сервера (имя, реплика, текст, шаг). */
export const LIVE_GROUPS: ReadonlyArray<[HubSearchKind, string]> = [['name', 'Сессии'], ['user', 'Реплики'], ['text', 'Ответы'], ['step', 'Шаги']];
export const LIVE_KINDS: readonly HubSearchKind[] = LIVE_GROUPS.map(([k]) => k);

/** Ответ cmd:search.query — по схеме протокола; что-то не так — пустой результат (пульт не падает на чужом ответе). */
export function parseSearch(data: unknown): SearchData {
  const r = searchDataSchema.safeParse(data);
  return r.success ? r.data : { results: [], truncated: false, tookMs: 0 };
}

export interface HitGroup { kind: HubSearchKind; label: string; hits: HubSearchHit[] }

/** Находки по группам: только непустые, в порядке «имя, реплика, текст, шаг». */
export function groupHits(hits: HubSearchHit[]): HitGroup[] {
  return LIVE_GROUPS.flatMap(([kind, label]) => {
    const rows = hits.filter((h) => h.kind === kind);
    return rows.length ? [{ kind, label, hits: rows }] : [];
  });
}

/** Сниппет находки одной строкой (для тестов и подписей): без многоточий-частей — как есть. */
export const snippetText = (parts: SearchSnippetPart[]): string => parts.map((p) => p.text).join('');

/** Подпись под сниппетом: имя сессии · проект · время. */
export function hitMeta(hit: HubSearchHit, projectName: (id: string | undefined) => string | undefined, ago: (ts: number) => string): string {
  const project = projectName(hit.projectId);
  return [hit.name, project, hit.kind === 'name' ? '' : ago(hit.updatedAt)].filter((s) => s !== undefined && s !== '').join(' · ');
}

/** Выбранные виды для команд: все выбраны или ни одного — поле не шлём (сервер ищет везде). */
export function kindsFor(selected: ReadonlySet<HubSearchKind>): HubSearchKind[] | undefined {
  return selected.size === 0 || selected.size === LIVE_KINDS.length ? undefined : LIVE_KINDS.filter((k) => selected.has(k));
}

/** Обновление набора видов: пустой выбор — снова все (иначе «ничего» выглядит как поломка). */
export function toggleKind(selected: ReadonlySet<HubSearchKind>, k: HubSearchKind): Set<HubSearchKind> {
  const next = new Set(selected);
  if (next.has(k)) next.delete(k); else next.add(k);
  return next.size === 0 ? new Set(LIVE_KINDS) : next;
}
