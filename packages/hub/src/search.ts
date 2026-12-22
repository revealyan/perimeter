// Поиск по своим сессиям хаба (этап 3, Э3-7a): имена сессий и элементы ленты (реплики человека, ответы и
// размышления агента, ошибки и изложения сжатия, вызовы инструментов с их результатами — обрезанно) по словам.
// Спецификация — docs/design/v2/scope-v1.md §2 принцип 8, §3 «Поиск», §4; решения — research/team-data-search.md §7.
//
// Индекс инвертированный: слово → номера документов (документ — элемент ленты или имя сессии), поэтому запрос не
// сканирует тексты (бюджет §4 — 100 МБ текста меньше 300 мс). Строится лениво: при первом запросе читаются журналы
// `<данные>/feeds/<sessionId>.jsonl` всех сессий реестра (через тот же проектор, что лента: разбор один и тот же),
// дальше элементы приходят из потока по hook'у (SessionStream.onItem) — журнал пишет сам хаб, каждому элементу
// соответствует запись. Рестарт — снова ленивая перестройка из файлов: на реальных объёмах это секунды (замер —
// scripts/bench-search.ts и search.spec.ts), кэш на диске не нужен; хаб подогревает индекс в фоне после появления
// первой сессии (SearchIndex.warm). Секреты в сниппетах маскируются здесь же (maskSecrets) — на сервере, чтобы
// клиент не получал их даже мимо подсветки.
import { performance } from 'node:perf_hooks';
import {
  SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, SEARCH_SNIPPET_CHARS, SEARCH_SNIPPET_PARTS_MAX,
  type FeedItem, type JournalRecord, type SearchData, type SearchHit, type SearchKind, type SearchSnippetPart, type SessionSummaryV2,
} from '@perimeter/protocol';
import { readJournal } from './journal.js';
import { Projector } from './projector.js';

/* ─── слова ─── */

/** Слово: буквы, цифры и подчёркивание любой длины от двух знаков; всё остальное — разделители. */
const WORD = /[\p{L}\p{N}_]+/gu;
const WORD_CHAR = /[\p{L}\p{N}_]/u;
const MIN_WORD = 2;

/** Нормализация слова: нижний регистр, ё → е. Позиции в исходном тексте не меняются — их даёт токен, не слово. */
export function normalizeWord(w: string): string {
  const lw = w.toLowerCase();
  return lw.includes('ё') ? lw.replace(/ё/g, 'е') : lw;
}

export interface Token { w: string; at: number; len: number }

/** Слова текста с позициями (в исходном тексте), нормализованные. */
export function tokenize(text: string): Token[] {
  const out: Token[] = [];
  for (const m of text.matchAll(WORD)) {
    const raw = m[0];
    if (raw.length < MIN_WORD) continue;
    out.push({ w: normalizeWord(raw), at: m.index ?? 0, len: raw.length });
  }
  return out;
}

/** Слова запроса: нормализованные, без повторов. */
export function queryWords(q: string): string[] {
  return [...new Set(tokenize(q).map((t) => t.w))];
}

/**
 * Слово целиком в исходном тексте (для подсчёта и первой позиции): регистр — любой, ё и е — одно слово. Края —
 * по символам слова той же ширины, что у токенизатора.
 */
export function wordPattern(w: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${w.replace(/е/g, '[её]')})(?![\\p{L}\\p{N}_])`, 'giu');
}

/** Сколько раз слова запроса встретились в тексте и где первое (−1 — ни одного). */
export function matchStats(text: string, words: ReadonlySet<string>, pattern: (w: string) => RegExp = wordPattern): { matches: number; first: number } {
  let matches = 0;
  let first = -1;
  for (const w of words) {
    for (const m of text.matchAll(pattern(w))) {
      matches++;
      const at = m.index ?? 0;
      if (first < 0 || at < first) first = at;
    }
  }
  return { matches, first };
}

/* ─── маска секретов ─── */

type Rule = [RegExp, string | ((m: string) => string)];
const keepCase = (prefix: string): string => `${prefix}***`;
/** base64 случайных байтов: есть цифры и обе линии регистра — слова и пути такими не бывают. */
const base64ish = (m: string): string => (/\d/.test(m) && /[a-z]/.test(m) && /[A-Z]/.test(m) ? '***' : m);
/** Паттерны ключей и токенов, которые в транскриптах есть по определению (research §7.5): в сниппете — звёздочки. */
export const SECRET_RULES: readonly Rule[] = [
  // значение по метке: token/api_key/secret/password/пароль с «:» или «=» и значением от 8 знаков (без пробелов)
  [/([A-Za-zА-Яа-яЁё0-9_]*(?:token|api[_-]?key|secret|password|passwd|пароль)[A-Za-zА-Яа-яЁё0-9_]*)\s*[:=]\s*["']?[A-Za-zА-Яа-яЁё0-9._~+/=-]{8,}["']?/gi, '$1: ***'],
  [/\bsk-[A-Za-z0-9_-]{8,}/g, keepCase('sk-')], // OpenAI, Anthropic и подобные
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9]{16,}/g, (m) => keepCase(m.slice(0, m.indexOf('_') + 1).replace(/^github_/, 'github_pat_'))], // GitHub
  [/\bAKIA[0-9A-Z]{16}\b/g, keepCase('AKIA')], // AWS access key id
  [/\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, keepCase('eyJ')], // JWT
  [/\bAIza[0-9A-Za-z_-]{30,}/g, keepCase('AIza')], // Google API key
  [/\bxox[abposr]-[A-Za-z0-9-]{10,}/g, 'xox…'], // Slack
  [/\bglpat-[A-Za-z0-9_-]{16,}/g, 'glpat-***'], // GitLab
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/gi, '$1 ***'],
  [/\b[0-9a-fA-F]{32,}\b/g, '***'], // длинный hex: sha256, md5, идентификаторы ключей
  [/(?<![A-Za-z0-9_+/])[A-Za-z0-9+/]{32,}={0,2}(?![A-Za-z0-9_/+=])/g, base64ish], // base64 без метки
];

/** Секреты в тексте — звёздочками (для сниппетов поиска и не только: чистая функция). */
export function maskSecrets(text: string): string {
  let out = text;
  for (const [re, to] of SECRET_RULES) out = out.replace(re, to as string);
  return out;
}

/* ─── сниппет ─── */

/** Сколько знаков перед первым совпадением оставляем (остальное окно — после). */
const SNIPPET_BEFORE = Math.floor(SEARCH_SNIPPET_CHARS / 3);

/** Разметить совпавшие слова: части текста и совпадения (подряд идущий текст — одна часть). */
export function highlight(text: string, words: ReadonlySet<string>): SearchSnippetPart[] {
  const parts: SearchSnippetPart[] = [];
  let buf = '';
  let pos = 0;
  const flush = (): void => { if (buf !== '') { parts.push({ text: buf, hit: false }); buf = ''; } };
  for (const t of tokenize(text)) {
    if (!words.has(t.w)) continue;
    buf += text.slice(pos, t.at);
    flush();
    parts.push({ text: text.slice(t.at, t.at + t.len), hit: true });
    pos = t.at + t.len;
  }
  buf += text.slice(pos);
  flush();
  return parts;
}

/**
 * Окно вокруг первого совпадения (at — позиция в text): края — по границам слов любой длины (недописанное слово
 * на краю выбрасываем), маска секретов, whitespace — в пробел, многоточия на обрезах. Разметка — после маски:
 * замаскированное не подсвечивается как слово запроса.
 */
export function snippetAt(text: string, at: number, words: ReadonlySet<string>): SearchSnippetPart[] {
  const from0 = Math.max(0, at - SNIPPET_BEFORE);
  const to0 = Math.min(text.length, from0 + SEARCH_SNIPPET_CHARS);
  let from = Math.max(0, to0 - SEARCH_SNIPPET_CHARS);
  let to = to0;
  // края — по границам слов любой длины: недописанное слово на краю выбрасываем
  if (from > 0 && WORD_CHAR.test(text[from - 1]!) && WORD_CHAR.test(text[from]!)) {
    const m = /^[\p{L}\p{N}_]+/u.exec(text.slice(from, to));
    if (m) from += m[0].length;
  }
  if (to < text.length && WORD_CHAR.test(text[to - 1]!) && WORD_CHAR.test(text[to]!)) {
    const m = /[\p{L}\p{N}_]+$/u.exec(text.slice(from, to));
    if (m) to -= m[0].length;
  }
  const flat = maskSecrets(text.slice(from, to)).replace(/\s+/g, ' ').trim();
  if (flat === '') return [];
  const parts: SearchSnippetPart[] = [];
  // в начале — с пробелом: окно начинается на границе слова, без него «…слово» слипается
  if (from > 0) parts.push({ text: '… ', hit: false });
  parts.push(...highlight(flat, words));
  if (to < text.length) parts.push({ text: '…', hit: false });
  if (parts.length > SEARCH_SNIPPET_PARTS_MAX) parts.length = SEARCH_SNIPPET_PARTS_MAX;
  return parts;
}

/** Начало текста одной строкой — сниппет находки без позиции (имя сессии). */
export function headSnippet(text: string, words: ReadonlySet<string>): SearchSnippetPart[] {
  const flat = maskSecrets(text).replace(/\s+/g, ' ').trim().slice(0, SEARCH_SNIPPET_CHARS);
  const parts = highlight(flat, words);
  return parts.length > SEARCH_SNIPPET_PARTS_MAX ? parts.slice(0, SEARCH_SNIPPET_PARTS_MAX) : parts;
}

/* ─── документы ─── */

/** Сколько текста шага индексируется: ввод, живой вывод и результат — каждый своей длиной. */
export const STEP_INPUT_CHARS = 1000;
export const STEP_OUTPUT_CHARS = 4000;
export const STEP_RESULT_CHARS = 2000;
/** Имя сессии в индексе и в находке — не длиннее (реестр не режет). */
export const NAME_CHARS = 200;

/** Строка не длиннее n знаков. */
function clipText(v: unknown, n: number): string {
  return typeof v === 'string' ? v.slice(0, n) : '';
}

/** Строки полей объекта (на два уровня вглубь): команда, путь, содержимое — словами; нет строк — JSON; общий обрез. */
export function fieldText(v: unknown, n: number): string[] {
  if (v === undefined || v === null) return [];
  if (typeof v === 'string') return v.trim() === '' ? [] : [v.slice(0, n)];
  const out: string[] = [];
  let left = n;
  const walk = (x: unknown, depth: number): void => {
    // null в поле результата (originalFile: null у Edit, structuredPatch: null…) — не объект: пропускать, а не ронять индекс
    if (left <= 0 || depth > 2 || x === null || x === undefined) return;
    if (typeof x === 'string') { if (x.trim() !== '') { out.push(x.slice(0, left)); left -= x.length + 1; } return; }
    if (Array.isArray(x)) { for (const y of x) walk(y, depth + 1); return; }
    if (typeof x === 'object') for (const y of Object.values(x as Record<string, unknown>)) walk(y, depth + 1);
  };
  walk(v, 0);
  // нет строк — JSON (числа, булевы): иначе шаг без текста
  return out.length > 0 ? out : (JSON.stringify(v)?.slice(0, n) ?? '').trim() === '' ? [] : [JSON.stringify(v)!.slice(0, n)];
}

/** Что из элемента ленты идёт в индекс: вид находки и текст; undefined — служебное, не индексируется. */
function docOf(item: FeedItem): { kind: SearchKind; text: string } | undefined {
  switch (item.kind) {
    case 'user':
      // реплика делегирования и снятая из очереди в ленте не видны — их и не ищут
      if (item.data.internal === true || item.data.status === 'dropped') return undefined;
      return { kind: 'user', text: String(item.data.text) };
    case 'text':
    case 'thinking':
      return item.data.text.trim() === '' ? undefined : { kind: 'text', text: String(item.data.text) };
    case 'error':
      return { kind: 'text', text: String(item.data.text) };
    case 'compact': {
      const s = item.data.summary;
      return s !== undefined && s.trim() !== '' ? { kind: 'text', text: String(s) } : undefined;
    }
    case 'tool': {
      // команда или путь, имя инструмента, ввод, живой вывод и результат — обрезанно (research §7.1: результаты — обрезанно);
      // значения ввода и результата — словами (строки полей), не JSON с ключами: сниппет читается как текст
      const d = item.data;
      const title = d.title ?? '';
      const input = fieldText(d.input, STEP_INPUT_CHARS).filter((s) => s !== title);
      const text = [title, d.tool, ...input, clipText(d.output, STEP_OUTPUT_CHARS), ...fieldText(d.result, STEP_RESULT_CHARS)].filter((s) => s !== '').join('\n');
      return text === '' ? undefined : { kind: 'step', text };
    }
    default:
      return undefined; // turn, permission, subagent, notice — служебное
  }
}

interface Doc {
  sessionId: string;
  itemId?: string;
  kind: SearchKind;
  seq: number;
  ts: number;
  text: string;
  /** заменён новой версией элемента или снят: в индексе остаётся, в ответ не попадает */
  dead: boolean;
}

/** Имя сессии важнее реплики, реплика — ответа, шаг — последний (владелец: «совпадение имени > реплики > текст»). */
const KIND_RANK: Record<SearchKind, number> = { name: 0, user: 1, text: 2, step: 3 };
const KIND_LABEL: Record<SearchKind, string> = { name: 'Сессии', user: 'Реплики', text: 'Ответы', step: 'Шаги' };
export const searchKindLabel = (k: SearchKind): string => KIND_LABEL[k];

/**
 * Выбрать до limit документов, уже отсортированных по виду и свежести, так, чтобы каждый вид получил не меньше
 * квоты (ceil(limit / число видов)), а остаток лимита достался видам по порядку. Порядок выхода — как во входе.
 */
export function spreadByKind<T>(sorted: readonly T[], limit: number, kindOf: (t: T) => SearchKind): T[] {
  const byKind = new Map<SearchKind, T[]>();
  for (const t of sorted) { const k = kindOf(t); const arr = byKind.get(k); if (arr) arr.push(t); else byKind.set(k, [t]); }
  const groups = [...byKind.values()];
  const quota = Math.max(1, Math.ceil(limit / groups.length));
  const out = new Set<T>();
  for (const g of groups) for (const t of g.slice(0, quota)) { if (out.size >= limit) break; out.add(t); }
  if (out.size < limit) for (const g of groups) for (const t of g.slice(quota)) { if (out.size >= limit) break; out.add(t); }
  return sorted.filter((t) => out.has(t));
}

export interface SearchIndexOptions {
  feedsDir: string;
  /** реестр сводок: какие сессии искать, их имена и проекты */
  registry: { list(): SessionSummaryV2[]; summary(sessionId: string): SessionSummaryV2 | undefined };
  /** для tookMs; по умолчанию performance.now */
  now?: () => number;
}

/** Журнал сессии → элементы ленты тем же проектором, что и у потока (записи replay в stream.ts — без книжки потока). */
export function replayItems(records: JournalRecord[]): FeedItem[] {
  const p = new Projector();
  for (const rec of records) {
    if (rec.t === 'e') {
      const f = rec.f as { type: string } & Record<string, unknown>;
      if (f.type === 'event:feed.hole') continue;
      if (f.type === 'event:queue.status') { p.userStatus(rec.iv ?? { id: `b${rec.seq}`, v: 1 }, rec.seq, f['status'] as 'sent' | 'dropped'); continue; }
      p.apply(f as never, rec.iv);
      continue;
    }
    const status = rec.status === 'sent' || rec.status === 'dropped' ? rec.status : 'queued';
    p.user({ id: rec.iv?.id ?? `b${rec.seq}`, v: rec.iv?.v ?? 1 }, rec.seq, rec.ts, rec.text, { images: rec.images, internal: rec.internal, status });
  }
  return p.list();
}

export class SearchIndex {
  private readonly docs: Doc[] = [];
  /** слово → номера документов (повторы одного документа в слове возможны — на запросе схлопываются) */
  private readonly posts = new Map<string, number[]>();
  /** `${sessionId}\n${itemId}` → документ */
  private readonly byItem = new Map<string, number>();
  /** sessionId → документ имени */
  private readonly nameDoc = new Map<string, number>();
  /** время последнего элемента сессии — «обновлено» у находки по имени */
  private readonly lastTs = new Map<string, number>();
  /** сессии, прочитанные из журнала целиком: их новые элементы приходят по hook'у */
  private readonly known = new Set<string>();
  /** разогрев идёт (по сессии за так) */
  private warming = false;
  /** регулярки слов запроса — по слову, чтобы не собирать на каждой находке */
  private readonly patterns = new Map<string, RegExp>();
  private readonly now: () => number;

  constructor(private readonly o: SearchIndexOptions) {
    this.now = o.now ?? (() => performance.now());
  }

  /** Сессий в индексе (для тестов и стендов). */
  get size(): number { return this.known.size; }

  /**
   * Элемент ленты изменился или родился (hook потока). Сессию ещё не читали целиком — не трогаем: при первом
   * запросе журнал отдаст всё, включая этот элемент. Сессию удалили — тоже.
   */
  upsert(sessionId: string, item: FeedItem): void {
    if (!this.known.has(sessionId)) return;
    this.put(sessionId, item);
  }

  /** Сессия удалена: её документы больше не попадают в ответы. */
  drop(sessionId: string): void {
    if (!this.known.delete(sessionId)) return;
    for (const [key, id] of this.byItem) if (key.startsWith(`${sessionId}\n`)) { this.docs[id]!.dead = true; this.byItem.delete(key); }
    const n = this.nameDoc.get(sessionId);
    if (n !== undefined) { this.docs[n]!.dead = true; this.nameDoc.delete(sessionId); }
    this.lastTs.delete(sessionId);
  }

  /**
   * Актуализировать: новые сессии реестра — прочитать из журналов, удалённые — убрать, переименованные — перевыпустить
   * имя. Синхронно; вызывается перед запросом (первый запрос после рестарта платит за построение).
   */
  ensure(): void {
    const sessions = this.o.registry.list();
    for (const s of sessions) this.ensureSession(s);
    const live = new Set(sessions.map((s) => s.id));
    for (const sid of [...this.known]) if (!live.has(sid)) this.drop(sid);
  }

  /**
   * Разогрев: то же, что ensure(), но по сессии за так (setImmediate) — цикл хаба дышит между журналами. Хаб зовёт
   * его, когда появляется первая сессия; запрос, пришедший раньше конца, достраивает остальное синхронно (ensure).
   */
  warm(): void {
    if (this.warming) return;
    this.warming = true;
    const step = (): void => {
      const next = this.o.registry.list().find((s) => !this.known.has(s.id));
      if (next === undefined) { this.warming = false; this.ensureNames(); return; }
      this.ensureSession(next);
      setImmediate(step);
    };
    setImmediate(step);
  }

  private ensureSession(s: SessionSummaryV2): void {
    if (!this.known.has(s.id)) {
      this.known.add(s.id);
      for (const item of replayItems(readJournal(this.o.feedsDir, s.id).records)) this.put(s.id, item);
    }
    const n = this.nameDoc.get(s.id);
    const name = s.name.length > NAME_CHARS ? s.name.slice(0, NAME_CHARS) : s.name;
    if (n === undefined || this.docs[n]!.dead || this.docs[n]!.text !== name) this.putName(s, name);
  }

  /** Имена и удалённые — без чтения журналов (в конце разогрева). */
  private ensureNames(): void {
    const sessions = this.o.registry.list();
    for (const s of sessions) {
      const n = this.nameDoc.get(s.id);
      if (n === undefined) continue; // сессию ещё не читали — имя получит при чтении
      const name = s.name.length > NAME_CHARS ? s.name.slice(0, NAME_CHARS) : s.name;
      if (this.docs[n]!.dead || this.docs[n]!.text !== name) this.putName(s, name);
    }
    const live = new Set(sessions.map((s) => s.id));
    for (const sid of [...this.known]) if (!live.has(sid)) this.drop(sid);
  }

  /**
   * Слова запроса — все должны найтись в документе; порядок: имя, реплика, текст, шаг — внутри вида свежее раньше.
   * Лимит делится по видам: каждому виду с находками — не меньше `limit / число видов` (иначе частое слово в одной
   * болтливой сессии вытесняло бы шаги и имена за пределы страницы); остаток лимита — по рангу вида.
   */
  query(q: string, o: { kinds?: readonly SearchKind[]; limit?: number } = {}): SearchData {
    const t0 = this.now();
    const limit = Math.max(1, Math.min(o.limit ?? SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX));
    const words = queryWords(q);
    if (words.length === 0) return { results: [], truncated: false, tookMs: 0 };
    this.ensure();
    let cand: Set<number> | null = null;
    for (const w of words) {
      const arr = this.posts.get(w);
      const s = new Set<number>();
      if (arr) for (const id of arr) if (!this.docs[id]!.dead) s.add(id);
      if (cand === null) cand = s;
      else for (const id of cand) if (!s.has(id)) cand.delete(id);
      if (cand.size === 0) break;
    }
    const kinds = o.kinds !== undefined && o.kinds.length > 0 ? new Set(o.kinds) : undefined;
    const list = [...(cand ?? [])].filter((id) => kinds === undefined || kinds.has(this.docs[id]!.kind));
    list.sort((a, b) => KIND_RANK[this.docs[a]!.kind] - KIND_RANK[this.docs[b]!.kind] || this.docs[b]!.ts - this.docs[a]!.ts || this.docs[a]!.seq - this.docs[b]!.seq);
    const chosen = spreadByKind(list, limit, (id) => this.docs[id]!.kind);
    const set = new Set(words);
    const results = chosen.map((id) => this.hit(id, set)).filter((h): h is SearchHit => h !== undefined);
    return { results, truncated: list.length > chosen.length, tookMs: Math.max(0, Math.round(this.now() - t0)) };
  }

  /* ─── внутри ─── */

  private pattern(w: string): RegExp {
    let re = this.patterns.get(w);
    if (re === undefined) this.patterns.set(w, re = wordPattern(w));
    return re;
  }

  private hit(id: number, words: ReadonlySet<string>): SearchHit | undefined {
    const d = this.docs[id]!;
    const s = this.o.registry.summary(d.sessionId);
    if (!s) return undefined;
    const name = s.name.length > NAME_CHARS ? s.name.slice(0, NAME_CHARS) : s.name;
    const base = { sessionId: d.sessionId, name, ...(s.projectId !== undefined && s.projectId.length > 0 && s.projectId.length <= 80 ? { projectId: s.projectId } : {}) };
    const { matches, first } = matchStats(d.text, words, (w) => this.pattern(w));
    if (d.kind === 'name') return { ...base, kind: 'name', snippet: headSnippet(d.text, words), matches, updatedAt: this.lastTs.get(d.sessionId) ?? 0 };
    const snippet = first < 0 ? headSnippet(d.text, words) : snippetAt(d.text, first, words);
    return { ...base, kind: d.kind, snippet, matches, updatedAt: d.ts, seq: d.seq, ...(d.itemId !== undefined ? { itemId: d.itemId } : {}) };
  }

  private put(sessionId: string, item: FeedItem): void {
    const doc = docOf(item);
    const key = `${sessionId}\n${item.id}`;
    const cur = this.byItem.get(key);
    if (doc === undefined) {
      // служебное или снятая реплика: был документ — гасим
      if (cur !== undefined) { this.docs[cur]!.dead = true; this.byItem.delete(key); }
      return;
    }
    const live = cur !== undefined && !this.docs[cur]!.dead ? this.docs[cur]! : undefined;
    // текст тот же (статус реплики, время шага) — только позиция и время, постинги не трогаем
    if (live && live.kind === doc.kind && live.text === doc.text) { live.seq = item.seq; live.ts = item.ts; this.noteTs(sessionId, item.ts); return; }
    if (cur !== undefined) this.docs[cur]!.dead = true;
    const id = this.docs.length;
    this.docs.push({ sessionId, itemId: item.id, kind: doc.kind, seq: item.seq, ts: item.ts, text: doc.text, dead: false });
    this.byItem.set(key, id);
    this.noteTs(sessionId, item.ts);
    this.index(id, doc.text);
  }

  private noteTs(sessionId: string, ts: number): void {
    if (ts > (this.lastTs.get(sessionId) ?? 0)) this.lastTs.set(sessionId, ts);
  }

  private putName(s: SessionSummaryV2, text: string): void {
    const prev = this.nameDoc.get(s.id);
    if (prev !== undefined) this.docs[prev]!.dead = true; // переименование: прежнее имя больше не ищется
    const id = this.docs.length;
    this.docs.push({ sessionId: s.id, kind: 'name', seq: -1, ts: 0, text, dead: false });
    this.nameDoc.set(s.id, id);
    if (text.trim() !== '') this.index(id, text);
  }

  private index(id: number, text: string): void {
    // нижний регистр и ё → е один раз на весь текст: позиции здесь не нужны, только слова
    const low = text.toLowerCase().replace(/ё/g, 'е');
    const posts = this.posts;
    for (const m of low.matchAll(WORD)) {
      const raw = m[0];
      if (raw.length < MIN_WORD) continue;
      let arr = posts.get(raw);
      if (arr === undefined) posts.set(raw, arr = []);
      // подряд идущие повторы одного документа — один раз (разнесённые остаются: частоту считает ответ)
      if (arr[arr.length - 1] !== id) arr.push(id);
    }
  }
}
