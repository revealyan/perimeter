// Поиск по подставному corpus'у: все слова запроса (от двух букв) должны найтись в тексте документа; в сниппете
// совпадения подсвечиваются (`mark`), инлайн-код остаётся пилюлей.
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
