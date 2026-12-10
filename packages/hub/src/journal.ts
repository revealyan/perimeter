// Журнал ленты уровня 2 (спецификация §7.1): <данные>/feeds/<sessionId>.jsonl — append, по записи на строку.
// Пишется всё, что получает seq, кроме дельт, терминала и браузера; реплика человека — запись u со своим seq;
// карточка разрешения — тоже запись (перевыпуска карточек на уровне 2 нет). Запись несёт iv — id и версию
// элемента, который событие родило или изменило: так проекция после рестарта собирается теми же id.
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { JOURNAL_RECORD_MAX_BYTES, journalRecordSchema, type JournalRecord, type JournalState } from '@perimeter/protocol';

/** id сессии в имени файла: только символы самого id, ничего из пути */
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
/** строки длиннее режутся первыми — до общего лимита обычно хватает (как в журнале ленты H0.4) */
const LONG_STRING = 16 * 1024;
const bytes = (v: unknown): number => Buffer.byteLength(typeof v === 'string' ? v : JSON.stringify(v) ?? '', 'utf8');

export function journalPath(dir: string, sessionId: string): string {
  if (!SAFE_ID.test(sessionId)) throw new Error(`id сессии не годится для имени журнала: ${sessionId}`);
  return join(dir, `${sessionId}.jsonl`);
}

function clampStrings(v: unknown, depth = 0): unknown {
  if (depth > 12) return v;
  if (typeof v === 'string') return v.length > LONG_STRING ? `${v.slice(0, LONG_STRING)}…[журнал: обрезано, всего ${v.length} символов]` : v;
  if (Array.isArray(v)) return v.map((x) => clampStrings(x, depth + 1));
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, clampStrings(x, depth + 1)]));
  return v;
}

/** Запись одной строкой: длинные строки — с пометкой; тяжелее 256 КБ событие — без полезности, реплика — короче. */
export function toLine(rec: JournalRecord): string {
  if (rec.t === 'e') {
    const line = JSON.stringify({ ...rec, f: clampStrings(rec.f) });
    if (bytes(line) <= JOURNAL_RECORD_MAX_BYTES) return line;
    return JSON.stringify({ t: 'e', seq: rec.seq, ts: rec.ts, iv: rec.iv, f: { type: rec.f.type, omitted: true, bytes: bytes(rec.f), note: 'журнал ленты: полезность больше 256 КБ, не сохранена' } });
  }
  let text = rec.text.length > LONG_STRING ? `${rec.text.slice(0, LONG_STRING)}…[журнал: обрезано, всего ${rec.text.length} символов]` : rec.text;
  let line = JSON.stringify({ ...rec, text });
  while (bytes(line) > JOURNAL_RECORD_MAX_BYTES && text.length > 0) {
    text = `${text.slice(0, Math.floor(text.length / 2))}…[журнал: обрезано, всего ${rec.text.length} символов]`;
    line = JSON.stringify({ ...rec, text });
  }
  return line;
}

export function parseLine(line: string): JournalRecord | null {
  if (!line) return null;
  try {
    const r = journalRecordSchema.safeParse(JSON.parse(line));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

export interface Loaded {
  records: JournalRecord[];
  /** целые записи, seq по возрастанию — для догона и счёта «сколько ждать» */
  state: JournalState;
  /** последняя строка недописана (kill -9 посреди записи): отброшена, при следующей записи начинается с новой строки */
  torn: boolean;
}

export function readJournal(dir: string, sessionId: string): Loaded {
  const path = journalPath(dir, sessionId);
  if (!existsSync(path)) return { records: [], state: { ok: true, firstSeq: null, hole: null }, torn: false };
  const raw = readFileSync(path, 'utf8');
  if (raw === '') return { records: [], state: { ok: true, firstSeq: null, hole: null }, torn: false };
  const torn = !raw.endsWith('\n');
  const lines = raw.split('\n');
  if (lines[lines.length - 1] === '') lines.pop();
  const records: JournalRecord[] = [];
  let broken = 0;
  lines.forEach((line, i) => {
    const r = parseLine(line);
    if (r) records.push(r);
    else if (!(torn && i === lines.length - 1)) broken++;
  });
  records.sort((a, b) => a.seq - b.seq);
  const firstSeq = records.length ? records[0]!.seq : null;
  return { records, state: { ok: broken === 0, firstSeq, hole: null }, torn };
}

/** Продолжить оборванную строку на новой: иначе следующая запись приклеится к обрывку и обе пропадут. */
export function healJournal(dir: string, sessionId: string): void {
  const path = journalPath(dir, sessionId);
  if (!existsSync(path)) return;
  const size = statSync(path).size;
  if (size === 0) return;
  const fd = openSync(path, 'r');
  const last = Buffer.alloc(1);
  readSync(fd, last, 0, 1, size - 1);
  closeSync(fd);
  if (last[0] !== 10) appendFileSync(path, '\n');
}

export function appendJournal(dir: string, sessionId: string, rec: JournalRecord): void {
  mkdirSync(dir, { recursive: true });
  appendFileSync(journalPath(dir, sessionId), `${toLine(rec)}\n`);
}

export function deleteJournal(dir: string, sessionId: string): void {
  const path = journalPath(dir, sessionId);
  if (existsSync(path)) rmSync(path);
}
