// Markdown ответа агента на живых данных: маленький разбор (заголовки, абзацы, списки, code fence, цитаты, линии,
// таблицы нет) и инлайн (код, жирный, курсив, ссылки, картинки) — без зависимостей; подсветка кода — lib/highlight.ts
// построчно с кэшем. Разбор кэшируется по тексту: при печати разбирается только меняющийся хвост текста (кэш
// абзацев не нужен — весь текст ≤ 16 КБ разбора за доли миллисекунды), а подсветка растущего fence — построчная.
// Незакрытый fence печатается как код до конца текста.
import { Fragment, type ReactNode } from 'react';
import { highlightCached } from './highlight';

/** [текст, класс] — как у DiffLine; класс — kw / str / num / fn / cm. */
export type Token = [string, string?];

export type Inl = string | { k: 'code'; s: string } | { k: 'b'; inl: Inl[] } | { k: 'i'; inl: Inl[] } | { k: 'a'; href: string; inl: Inl[] } | { k: 'img'; src: string; alt: string };
export type Block =
  | { t: 'p'; inl: Inl[] }
  | { t: 'h'; level: number; inl: Inl[] }
  | { t: 'ul'; items: Inl[][] }
  | { t: 'ol'; items: Inl[][] }
  | { t: 'code'; lang: string; lines: string[] }
  | { t: 'quote'; inl: Inl[] }
  | { t: 'hr' };

// курсив — только вокруг слова без пробелов по краям (иначе «2 * 3 * 4» становится курсивом)
const INLINE = /(`[^`\n]+`)|!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|\*\*([^*\n]+)\*\*|(^|[\s(])\*(?!\*)(\S(?:[^*\n]*\S)?)\*(?!\*)(?=[\s).,;:!?]|$)|(^|[\s(])_(?!_)(\S(?:[^_\n]*\S)?)_(?!_)(?=[\s).,;:!?]|$)|(https?:\/\/[^\s<>()\]]+)/g;

/** Инлайн-разбор: код, картинки, ссылки, жирный, курсив, голые адреса. */
export function parseInline(s: string): Inl[] {
  const out: Inl[] = [];
  let at = 0;
  const text = (to: number): void => { if (to > at) out.push(s.slice(at, to)); };
  const re = new RegExp(INLINE.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = re.exec(s)) !== null) {
    const start = m.index;
    if (m[1] !== undefined) { text(start); out.push({ k: 'code', s: m[1].slice(1, -1) }); at = re.lastIndex; continue; }
    if (m[2] !== undefined && m[3] !== undefined) { text(start); out.push({ k: 'img', src: m[3], alt: m[2] }); at = re.lastIndex; continue; }
    if (m[4] !== undefined && m[5] !== undefined) { text(start); out.push({ k: 'a', href: m[5], inl: parseInline(m[4]) }); at = re.lastIndex; continue; }
    if (m[6] !== undefined) { text(start); out.push({ k: 'b', inl: parseInline(m[6]) }); at = re.lastIndex; continue; }
    if (m[8] !== undefined) { text(start + m[7]!.length); out.push({ k: 'i', inl: parseInline(m[8]) }); at = re.lastIndex; continue; }
    if (m[10] !== undefined) { text(start + m[9]!.length); out.push({ k: 'i', inl: parseInline(m[10]) }); at = re.lastIndex; continue; }
    if (m[11] !== undefined) {
      // адрес в тексте: завершающая пунктуация — не часть ссылки
      const url = m[11].replace(/[.,;:!?)\]]+$/, '');
      text(start);
      out.push({ k: 'a', href: url, inl: [url] });
      at = re.lastIndex - (m[11].length - url.length);
      continue;
    }
  }
  text(s.length);
  return out;
}

const isBlank = (l: string): boolean => l.trim() === '';
const LIST = /^\s{0,3}([-*+]|\d+[.)])\s+(.*)$/;
const HEAD = /^(#{1,6})\s+(.*)$/;
const FENCE = /^\s{0,3}(```+|~~~+)\s*([\w+-]*)\s*$/;

/** Текст → блоки. Пустой текст — пустой список (каретка при печати рисуется в пустом абзаце). */
export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  const para: string[] = [];
  const flushPara = (): void => {
    if (para.length === 0) return;
    const s = para.join('\n').replace(/\n/g, ' ').trim();
    if (s !== '') out.push({ t: 'p', inl: parseInline(s) });
    para.length = 0;
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const f = FENCE.exec(line);
    if (f) {
      flushPara();
      const close = f[1]![0];
      const body: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        const l = lines[i]!;
        if (new RegExp(`^\\s{0,3}${close}{${f[1]!.length},}\\s*$`).test(l)) { closed = true; break; }
        body.push(l);
        i++;
      }
      // печать: незакрытый fence — код до конца текста (завершающий перевод строки не создаёт пустой строки)
      if (!closed && body.at(-1) === '') body.pop();
      out.push({ t: 'code', lang: f[2] ?? '', lines: body });
      i++;
      continue;
    }
    const h = HEAD.exec(line);
    if (h) { flushPara(); out.push({ t: 'h', level: h[1]!.length, inl: parseInline(h[2]!) }); i++; continue; }
    if (/^\s{0,3}((-{3,}|\*{3,}|_{3,})\s*)$/.test(line)) { flushPara(); out.push({ t: 'hr' }); i++; continue; }
    const li = LIST.exec(line);
    if (li) {
      flushPara();
      const ordered = /\d/.test(li[1]![0]!);
      const items: Inl[][] = [];
      while (i < lines.length) {
        const l = lines[i]!;
        const m = LIST.exec(l);
        if (!m) {
          // продолжение пункта: строка с отступом или пустая строка, за которой отступ
          if (/^\s{2,}\S/.test(l)) { items[items.length - 1] = parseInline([...plainOf(items.at(-1)!), l.trim()].join(' ')); i++; continue; }
          break;
        }
        items.push(parseInline(m[2]!));
        i++;
      }
      out.push({ t: ordered ? 'ol' : 'ul', items });
      continue;
    }
    if (/^\s{0,3}>\s?/.test(line)) {
      flushPara();
      const q: string[] = [];
      while (i < lines.length && /^\s{0,3}>\s?/.test(lines[i]!)) { q.push(lines[i]!.replace(/^\s{0,3}>\s?/, '')); i++; }
      out.push({ t: 'quote', inl: parseInline(q.join(' ').trim()) });
      continue;
    }
    if (isBlank(line)) { flushPara(); i++; continue; }
    para.push(line);
    i++;
  }
  flushPara();
  return out;
}
const plainOf = (xs: Inl[]): string[] => xs.map((x) => (typeof x === 'string' ? x : x.k === 'code' ? x.s : plainOf('inl' in x ? x.inl : []).join(''))).filter((s) => s !== '');

const CACHE = new Map<string, Block[]>();
const CACHE_MAX = 400;

/** Разбор с кэшем по тексту: готовые ответы не разбираются заново на каждом рендере соседей. */
export function markdown(text: string): Block[] {
  const hit = CACHE.get(text);
  if (hit) return hit;
  const blocks = parseMarkdown(text);
  if (CACHE.size >= CACHE_MAX) CACHE.clear();
  CACHE.set(text, blocks);
  return blocks;
}

/** Текст без разметки — для поиска и подписей. */
export function markdownPlain(text: string): string {
  const block = (b: Block): string => {
    if (b.t === 'code') return b.lines.join('\n');
    if (b.t === 'ul' || b.t === 'ol') return b.items.map(plainInl).join('\n');
    if (b.t === 'hr') return '';
    return plainInl(b.inl);
  };

  return markdown(text).map(block).join('\n\n');
}
export function plainInl(xs: Inl[]): string {
  return xs.map((x) => (typeof x === 'string' ? x : x.k === 'code' ? x.s : x.k === 'img' ? x.alt : plainInl(x.inl))).join('');
}

function Inline({ xs, onImage }: { xs: Inl[]; onImage?: (src: string, alt: string) => void }): ReactNode {
  return xs.map((x, i) => {
    if (typeof x === 'string') return <Fragment key={i}>{x}</Fragment>;
    if (x.k === 'code') return <code key={i} className="inl">{x.s}</code>;
    if (x.k === 'b') return <b key={i}><Inline xs={x.inl} onImage={onImage} /></b>;
    if (x.k === 'i') return <em key={i}><Inline xs={x.inl} onImage={onImage} /></em>;
    if (x.k === 'a') return <a key={i} href={x.href} target={/^https?:/i.test(x.href) ? '_blank' : undefined} rel="noreferrer"><Inline xs={x.inl} onImage={onImage} /></a>;
    return <img key={i} src={x.src} alt={x.alt} loading="lazy" className="mdimg" onClick={onImage ? () => onImage(x.src, x.alt) : undefined} />;
  });
}

/** Абзацы текста для `paragraphs` (телефон, поиск): блоки → инлайн-части (пилюля кода — {code}). */
export function paragraphsOf(text: string): Array<Array<string | { code: string }>> {
  const out: Array<Array<string | { code: string }>> = [];
  const walk = (xs: Inl[], into: Array<string | { code: string }>): void => {
    for (const x of xs) {
      if (typeof x === 'string') into.push(x);
      else if (x.k === 'code') into.push({ code: x.s });
      else if (x.k === 'img') into.push(x.alt);
      else walk(x.inl, into);
    }
  };
  for (const b of markdown(text)) {
    const one: Array<string | { code: string }> = [];
    if (b.t === 'p' || b.t === 'h' || b.t === 'quote') walk(b.inl, one);
    else if (b.t === 'code') one.push(b.lines.join('\n'));
    else if (b.t === 'ul' || b.t === 'ol') { one.push('\n'); for (const it of b.items) { one.push('• '); walk(it, one); one.push('\n'); } }
    if (one.length) out.push(one);
  }
  return out.length ? out : [[]];
}

/**
 * Markdown ленты: печать — каретка в конце последнего абзаца; картинки — кликом на весь экран (onImage).
 */
export function Markdown({ text, typing, onImage }: { text: string; typing?: boolean; onImage?: (src: string, alt: string) => void }) {
  const blocks = markdown(text);
  const caret = typing ? <span className="caret"></span> : null;
  let lastPara = -1;
  blocks.forEach((b, k) => { if (b.t === 'p') lastPara = k; });
  return (
    <>
      {blocks.length === 0 && caret}
      {blocks.map((b, k) => {
        if (b.t === 'p') return <p key={k}><Inline xs={b.inl} onImage={onImage} />{k === lastPara && caret}</p>;
        if (b.t === 'h') return k === blocks.length - 1 && typing
          ? <p key={k}><Inline xs={b.inl} onImage={onImage} />{caret}</p>
          : <h3 key={k} className={b.level !== undefined && b.level >= 4 ? 'h4' : undefined}><Inline xs={b.inl} onImage={onImage} /></h3>;
        if (b.t === 'ul' || b.t === 'ol') return (
          <ol key={k} className={b.t}>{b.items.map((it, j) => <li key={j}><Inline xs={it} onImage={onImage} />{typing && k === blocks.length - 1 && j === b.items.length - 1 && caret}</li>)}</ol>
        );
        if (b.t === 'code') return <pre key={k} className="code" data-lang={b.lang || undefined}><code>{b.lines.map((l, j) => <span key={j} className="cl">{tokens(l)}</span>)}</code></pre>;
        if (b.t === 'quote') return <blockquote key={k}><Inline xs={b.inl} onImage={onImage} /></blockquote>;
        return <hr key={k} />;
      })}
    </>
  );
}
function tokens(l: string): ReactNode {
  return highlightCached(l).map(([t, c], i) => (c ? <span key={i} className={c}>{t}</span> : t));
}
