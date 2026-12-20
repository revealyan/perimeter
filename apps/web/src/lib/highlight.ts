// Подсветка кода для диффа и code fence ленты: построчно, регулярным токенизатором, с кэшем по строке —
// растущий fence при печати подсвечивает только новые строки (ui-perf-measure.md: незакрытый fence целиком на
// каждом кадре — 19% времени окна). Классы — как в макете «Стекла»: kw / str / num / fn / cm.
import type { Token } from './markdown';

const KEYWORDS = new Set((
  'const let var function return if else for while do switch case break continue new export import from default class extends async await try catch finally throw ' +
  'typeof instanceof in of null undefined true false this void delete yield static get set interface type enum implements private public protected readonly as satisfies'
).split(' '));

const HEX = /#[0-9a-fA-F]{3,8}\b/;
const TOKEN = /(\/\/.*|#!.*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d[\d_]*(?:\.\d[\d_]*)?(?:e[+-]?\d+)?\b|\b0x[\da-fA-F]+\b)|(\b[A-Za-z_$][\w$]*\b)|(\s+|.)/g;

/** Комментарий с `#`: не hex-цвет (`#fff`, `#1a2b3c`) и не часть слова — bash, python, yaml. */
function hashComment(line: string, at: number): boolean {
  const rest = line.slice(at);
  if (HEX.test(rest)) return false;
  const before = at > 0 ? line[at - 1] : ' ';
  return !/[\w$]/.test(before ?? ' ');
}

/** Одна строка кода → токены [текст, класс]; без подсветки — один токен. */
export function highlightLine(line: string): Token[] {
  if (line === '') return [];
  const out: Token[] = [];
  const push = (text: string, cls?: string): void => {
    if (text === '') return;
    const last = out.at(-1);
    if (last && last[1] === cls) last[0] += text; else out.push(cls ? [text, cls] : [text]);
  };
  const re = new RegExp(TOKEN.source, 'g');
  let m: RegExpExecArray | null;
  let i = 0;
  while (i < line.length && line[i] === ' ') { push(' '); i++; }
  re.lastIndex = i;
  while ((m = re.exec(line)) !== null) {
    if (m[1] !== undefined) { push(m[1], 'cm'); continue; }
    if (m[2] !== undefined) { push(m[2], 'str'); continue; }
    if (m[3] !== undefined) { push(m[3], 'num'); continue; }
    if (m[4] !== undefined) {
      const word = m[4];
      const after = line[re.lastIndex];
      if (KEYWORDS.has(word)) push(word, 'kw');
      else if (after === '(' && !/^(if|for|while|switch|catch|return)$/.test(word)) push(word, 'fn');
      else push(word);
      continue;
    }
    const ch = m[5] ?? '';
    if (ch === '#' && hashComment(line, re.lastIndex - 1)) { push(line.slice(re.lastIndex - 1), 'cm'); break; }
    push(ch);
  }
  return out;
}

const CACHE = new Map<string, Token[]>();
const CACHE_MAX = 8000;

/** Строка с подсветкой — из кэша, если та же строка уже подсвечивалась (диффы повторяются, fence растёт). */
export function highlightCached(line: string): Token[] {
  const hit = CACHE.get(line);
  if (hit) return hit;
  const tokens = highlightLine(line);
  if (CACHE.size >= CACHE_MAX) CACHE.clear();
  CACHE.set(line, tokens);
  return tokens;
}

/** Многострочный код — построчно; для кэша норм. */
export function highlightCode(code: string): Token[][] {
  return code.split('\n').map(highlightCached);
}
