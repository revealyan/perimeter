// Журнал ленты (H0.4): supervisor сам пишет кадры каждой сессии — <данные>/feeds/<sessionId>.jsonl. Без него
// Codex и Gemini не покажут ленту после обрыва глубже ринга или при открытии старой сессии: своего читателя
// транскриптов у них нет (harness.md §11). Пишется то, что попадает в ринг, без дельт, терминала, браузера и висящих
// карточек (те приходят в hello заново); реплики человека — отдельной записью из менеджера (движок их не эмитит).
// Сброс на диск — тем же хуком, что персист реестра (коалесценция 200 мс): окно потери при kill -9 то же.

import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, ReleaseNote } from '@perimeter/protocol';
import { RingBuffer } from '../ringbuffer.js';
import { stripImages } from '../transcript.js';
import type { UserReply } from '../session/manager.js';

/** Кадр ринга с его seq: хвост ринга после ресинка — кадры с seq больше последнего в журнале. */
export interface FrameRecord {
  t: 'e';
  seq: number;
  ts: number;
  f: Event;
}

/** Реплика человека: время, текст, картинки; internal — делегирование/сторож, не человек; clientTag — метка от окна. */
export interface UserRecord {
  t: 'u';
  ts: number;
  text: string;
  images?: string[];
  /** картинок было столько, но реплика не влезла в лимит — в истории без них */
  imagesDropped?: number;
  internal?: boolean;
  /** internal-реплика — итог сторожа релиза: тег/страница/исход (для записи в ленте с кнопкой) */
  release?: ReleaseNote;
  clientTag?: string;
}

export type FeedRecord = FrameRecord | UserRecord;

/** Полезность записи больше этой — обрезается с пометкой: журнал не должен расти от одного огромного вывода. */
export const FEED_RECORD_MAX_BYTES = 256 * 1024;
/** Строки длиннее этой режутся первыми — до общего лимита обычно хватает. */
const LONG_STRING = 16 * 1024;
/** id сессии в имени файла: только символы самого id, ничего из пути */
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

/**
 * Что из потока сессии идёт в журнал: тот же фильтр, что перед сверкой очереди (manager.ts), минус карточки
 * разрешений — висящие приходят клиенту в hello заново (sendPendingPermissions), в истории им не место.
 */
export function journaled(e: Event): boolean {
  if (e.sessionId === undefined) return false;
  // internal-реплика живым клиентам кадром (manager.emitInternal), а в журнале она — записью 'u' из userReplySink:
  // кадр здесь дал бы дубль по ресинку
  if (e.type === 'event:message.user' && e.internal === true) return false;
  switch (e.type) {
    case 'event:stream.delta':      // дельты — на порядки тяжелее всего остального, лента собирается из готовых блоков
    case 'event:term.output':       // терминал и браузер — не лента (адресуются по termId/rbId, seq 0)
    case 'event:rb.frame':
    case 'event:permission.request':
      return false;
    default:
      return true;
  }
}

/** Строки длиннее LONG_STRING — с пометкой, чтобы лента честно говорила «обрезано». */
function clampStrings(v: unknown, depth = 0): unknown {
  if (depth > 12) return v;
  if (typeof v === 'string') {
    return v.length > LONG_STRING ? `${v.slice(0, LONG_STRING)}…[журнал: обрезано, всего ${v.length} символов]` : v;
  }
  if (Array.isArray(v)) return v.map((x) => clampStrings(x, depth + 1));
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, clampStrings(x, depth + 1)]));
  return v;
}

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8');
/** Пометка вместо полезности: размер — исходной, чтобы было видно, сколько не сохранено. */
const omitted = (size: number): Record<string, unknown> => ({ omitted: true, bytes: size, note: 'журнал ленты: полезность больше 256 КБ, в истории не хранится' });

/**
 * Кадр → запись: картинки в результатах и во вводе вызовов вырезаются (как transcript.get: сами картинки — по
 * требованию), полезность больше 256 КБ обрезается с пометкой — сначала длинные строки, не хватило — вся полезность.
 */
export function prepareFrame(e: Event): FeedRecord {
  let f: Event = e;
  if (f.type === 'event:message.user' && f.result !== undefined) f = { ...f, result: stripImages(f.result) };
  else if (f.type === 'event:message.assistant' && f.block.type === 'tool_use' && f.block.input !== undefined) f = { ...f, block: { ...f.block, input: stripImages(f.block.input) } };
  const size = bytes(f);
  if (size > FEED_RECORD_MAX_BYTES) {
    const clamped = clampStrings(f) as Event;
    if (bytes(clamped) <= FEED_RECORD_MAX_BYTES) {
      f = clamped;
    } else if (f.type === 'event:message.user' && f.result !== undefined) {
      f = { ...f, result: omitted(size) };
    } else if (f.type === 'event:message.assistant' && f.block.type === 'tool_use' && f.block.input !== undefined) {
      f = { ...f, block: { ...f.block, input: omitted(size) } };
    } else {
      f = clamped; // некуда класть пометку (прочие кадры таких размеров не бывает) — как есть, обрезанным
    }
  }
  return { t: 'e', seq: e.seq, ts: e.ts, f };
}

/** Строка журнала → запись; не того вида (битая, из другой версии) — null, читатель её пропускает. */
export function parseRecord(line: string): FeedRecord | null {
  let r: unknown;
  try {
    r = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof r !== 'object' || r === null) return null;
  const o = r as Record<string, unknown>;
  if (o['t'] === 'u') {
    if (typeof o['text'] !== 'string' || typeof o['ts'] !== 'number') return null;
    const out: UserRecord = { t: 'u', text: o['text'], ts: o['ts'] };
    if (Array.isArray(o['images']) && o['images'].every((x) => typeof x === 'string')) out.images = o['images'] as string[];
    if (typeof o['imagesDropped'] === 'number') out.imagesDropped = o['imagesDropped'];
    if (o['internal'] === true) out.internal = true;
    const rel = o['release'];
    if (typeof rel === 'object' && rel !== null && !Array.isArray(rel) && typeof (rel as ReleaseNote)['tag'] === 'string' && typeof (rel as ReleaseNote)['url'] === 'string' && typeof (rel as ReleaseNote)['ok'] === 'boolean') {
      out.release = { tag: (rel as ReleaseNote).tag, url: (rel as ReleaseNote).url, ok: (rel as ReleaseNote).ok };
    }
    if (typeof o['clientTag'] === 'string' && o['clientTag'] !== '') out.clientTag = o['clientTag'];
    return out;
  }
  if (o['t'] !== 'e' || typeof o['seq'] !== 'number' || typeof o['ts'] !== 'number') return null;
  const f = o['f'];
  if (typeof f !== 'object' || f === null || typeof (f as { type?: unknown }).type !== 'string') return null;
  return { t: 'e', seq: o['seq'], ts: o['ts'], f: f as Event };
}

/** Последний seq кадра в записях журнала; пусто — null (хвост ринга тогда весь). */
export function lastSeqOf(records: FeedRecord[]): number | null {
  let last: number | null = null;
  for (const r of records) if (r.t === 'e' && (last === null || r.seq > last)) last = r.seq;
  return last;
}

/**
 * Хвост ринга после журнала — кадры с seq больше последнего кадра журнала (и только идущие в журнал): так кадры,
 * пришедшие после последнего сброса, попадают в ленту по одному разу и ни один не теряется. Журнал пуст — весь ринг;
 * ринг не вмещает (после журнала прошло больше capacity кадров) или его нет — пусто: лента из одного журнала.
 */
export function ringTail(records: FeedRecord[], ring: RingBuffer<Event> | undefined): Event[] {
  if (!ring || ring.oldestSeq === null) return [];
  const last = lastSeqOf(records);
  const since = ring.since(last === null ? ring.oldestSeq - 1 : last);
  return since === null ? [] : since.filter(journaled);
}

export class FeedJournal {
  /** несброшенные строки по сессиям */
  private buffers = new Map<string, string[]>();
  /** запись в журнал не должна ронять поток кадров, но и молчать нельзя: первый отказ — в журнал сервера */
  private warned = false;

  constructor(readonly dir: string) {}

  private file(sessionId: string): string | null {
    return SAFE_ID.test(sessionId) ? join(this.dir, `${sessionId}.jsonl`) : null;
  }

  /** Кадр потока сессии → буфер; мимо журнала — то, что journaled отсекает. */
  frame(sessionId: string, e: Event): void {
    if (!journaled(e)) return;
    this.push(sessionId, JSON.stringify(prepareFrame(e)));
  }

  /** Реплика человека (userReplySink менеджера): картинки на входе бывают мегабайтными — не влезла в лимит реплика остаётся без них, с пометкой. */
  user(sessionId: string, r: UserReply): void {
    const rec: UserRecord = { t: 'u', ts: r.ts, text: r.text, ...(r.images && r.images.length ? { images: [...r.images] } : {}), ...(r.internal ? { internal: true } : {}), ...(r.release ? { release: { ...r.release } } : {}), ...(r.clientTag ? { clientTag: r.clientTag } : {}) };
    let line = JSON.stringify(rec);
    if (Buffer.byteLength(line, 'utf8') > FEED_RECORD_MAX_BYTES && rec.images) {
      const { images, ...rest } = rec;
      line = JSON.stringify({ ...rest, imagesDropped: images.length });
    }
    this.push(sessionId, line);
  }

  private push(sessionId: string, line: string): void {
    const file = this.file(sessionId);
    if (!file) return;
    let buf = this.buffers.get(sessionId);
    if (!buf) {
      buf = [];
      this.buffers.set(sessionId, buf);
    }
    buf.push(line);
  }

  /** Сброс буферов на диск — зовёт персист реестра (тот же таймер) и остановка сервера. */
  flush(): void {
    if (this.buffers.size === 0) return;
    const pending = [...this.buffers.entries()];
    this.buffers.clear();
    try {
      mkdirSync(this.dir, { recursive: true });
    } catch (err) {
      this.warn(err);
      return;
    }
    for (const [sessionId, lines] of pending) {
      const file = this.file(sessionId);
      if (!file) continue;
      try {
        appendFileSync(file, `${lines.join('\n')}\n`, 'utf8');
      } catch (err) {
        this.warn(err);
      }
    }
  }

  /** Есть ли что-то у сессии: буфер или файл. */
  has(sessionId: string): boolean {
    if (this.buffers.has(sessionId)) return true;
    const file = this.file(sessionId);
    return file !== null && existsSync(file);
  }

  /** Журнал сессии целиком (файл + несброшенный буфер); нет файла — пусто. */
  read(sessionId: string): FeedRecord[] {
    const out: FeedRecord[] = [];
    const file = this.file(sessionId);
    if (file !== null && existsSync(file)) {
      let raw: string;
      try {
        raw = readFileSync(file, 'utf8');
      } catch {
        raw = '';
      }
      for (const line of raw.split('\n')) {
        const t = line.trim();
        if (t === '') continue;
        const r = parseRecord(t);
        if (r) out.push(r);
      }
    }
    for (const line of this.buffers.get(sessionId) ?? []) {
      const r = parseRecord(line);
      if (r) out.push(r);
    }
    return out;
  }

  /** Удаление сессии — удаление её истории (как транскрипта у Claude). */
  remove(sessionId: string): void {
    this.buffers.delete(sessionId);
    const file = this.file(sessionId);
    if (file === null) return;
    try {
      rmSync(file, { force: true });
    } catch (err) {
      this.warn(err);
    }
  }

  private warn(err: unknown): void {
    if (this.warned) return;
    this.warned = true;
    console.error(`[feed] журнал ленты не записан (${String((err as Error)?.message ?? err).slice(0, 200)}) — дальше молчу`);
  }
}
