// Чтение транскрипта Claude Code — реплики человека (общее для supervisor'а беты и хоста движков v2): кем агент
// уже завладел. Эха реплики в потоке SDK нет — очередь реплик сверяется с транскриптом. Схема записей внутренняя и
// меняется между версиями CLI (recon §5), поэтому парсер терпимый: незнакомые строки пропускаем, не падаем.

import { closeSync, createReadStream, createWriteStream, fstatSync, openSync, readSync } from 'node:fs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';

/** Слаг пути проекта: не-буквенно-цифровые символы → '-' (правило Claude Code). */
export function projectSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function transcriptPath(claudeConfigDir: string, cwd: string, sessionId: string): string {
  return join(claudeConfigDir, 'projects', projectSlug(cwd), `${sessionId}.jsonl`);
}

/**
 * Перенос в другую среду (общее для беты и хоста v2): переписать поле cwd верхнего уровня записи транскрипта на
 * папку проекта здесь — Claude Code ищет историю по слагу cwd. Непарсящаяся строка — как есть; запись без
 * строкового cwd (или не объект) — переписывается как есть.
 */
export function retargetLine(line: string, toCwd: string): string {
  try {
    const o = JSON.parse(line) as { cwd?: unknown };
    return JSON.stringify(typeof o?.cwd === 'string' ? { ...o, cwd: toCwd } : o);
  } catch {
    return line;
  }
}

/** Транскрипт одним куском (jsonl): пустые строки уходят, каждая запись — переписанным cwd; на выходе — с переводом строки в конце. */
export function retargetTranscript(text: string, toCwd: string): string {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    out.push(retargetLine(line, toCwd));
  }
  return `${out.join('\n')}\n`;
}

/**
 * Тот же перенос потоково — файл в файл (транскрипты бывают по сотне МБ): построчно, с уважением к backpressure.
 * Целевого файла не было или он перезаписан; неполная последняя строка источника (без перевода строки) едет как запись.
 */
export async function retargetTranscriptFile(src: string, dst: string, toCwd: string): Promise<void> {
  const rl = createInterface({ input: createReadStream(src, 'utf8'), crlfDelay: Infinity });
  const out = createWriteStream(dst, { encoding: 'utf8', mode: 0o600 });
  const closed = new Promise<void>((resolve, reject) => { out.on('error', reject); out.on('close', () => resolve()); });
  closed.catch(() => undefined); // ошибка записи ждёт своего await ниже, а не «unhandled rejection» до него
  try {
    for await (const line of rl) {
      if (line.trim() === '') continue;
      if (!out.write(`${retargetLine(line, toCwd)}\n`)) await new Promise<void>((resolve) => out.once('drain', resolve));
    }
    out.end();
  } catch (err) {
    out.destroy();
    throw err;
  }
  await closed;
}

/** Записать принятый транскрипт в каталог слага cwd (перенос одним куском); возвращает путь файла. */
export function writeTranscript(claudeConfigDir: string, cwd: string, claudeSessionId: string, text: string): string {
  const to = transcriptPath(claudeConfigDir, cwd, claudeSessionId);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, text, { encoding: 'utf8', mode: 0o600 });
  return to;
}

/**
 * Реплика, чем агент уже завладел — чем Claude Code записал в транскрипт, когда взял её (эха реплики в потоке SDK нет).
 * Из user-записи — текст и число картинок; из операции очереди Claude Code — только текст (images: null).
 */
export interface TakenMessage { text: string; images: number | null; ts: number }

/**
 * Одна запись транскрипта → взятая реплика или null. Два вида записей:
 * - user — реплика, начавшая новый ход (после конца хода);
 * - queue-operation с remove/dequeue — Claude Code забрал реплику из своей очереди: remove — приклеил к ходу
 *   (к результату инструмента, «absorbed_mid_turn»), dequeue — начал с неё ход. Записи user при этом НЕ бывает:
 *   реплика, отправленная во время хода, есть только здесь (30.11: «queued · 33 мин» висело вечно — сверка искала user).
 */
function takenFromLine(l: string): TakenMessage | null {
  let rec: Record<string, unknown>;
  try { rec = JSON.parse(l) as Record<string, unknown>; } catch { return null; }
  const ts = typeof rec['timestamp'] === 'string' ? Date.parse(rec['timestamp']) : Number.NaN;
  if (rec['type'] === 'queue-operation') {
    if ((rec['operation'] !== 'remove' && rec['operation'] !== 'dequeue') || typeof rec['content'] !== 'string') return null;
    return { text: rec['content'], images: null, ts };
  }
  if (rec['type'] !== 'user' || rec['isMeta'] === true) return null;
  const c = (rec['message'] as { content?: unknown } | undefined)?.content;
  if (typeof c === 'string') return { text: c, images: 0, ts };
  if (Array.isArray(c)) {
    const blocks = c.filter((b): b is { type: string; text?: string } => typeof b === 'object' && b !== null);
    return { text: blocks.filter((b) => b.type === 'text').map((b) => b.text ?? '').join('\n'), images: blocks.filter((b) => b.type === 'image').length, ts };
  }
  return null;
}

function takenFrom(lines: string[], fromTs: number): TakenMessage[] {
  const out: TakenMessage[] = [];
  for (const l of lines) {
    // дешёвый отсев: разбираем JSON только у записей двух нужных типов (остальное — ответы агента, блобы запросов)
    if (!l || (!l.includes('"user"') && !l.includes('queue-operation'))) continue;
    const t = takenFromLine(l);
    if (t && t.ts >= fromTs) out.push(t);
  }
  return out;
}

/** Целые строки файла с позиции start до конца; end — позиция сразу после последнего целого перевода строки. */
/**
 * Целые строки файла с позиции start до конца — порциями по chunk байт (файл бывает сотней мегабайтов); onLines получает
 * строки пачками. Возвращает позицию сразу после последнего целого перевода строки (недописанная строка — в следующий проход).
 */
export function readLines(fd: number, size: number, start: number, chunk: number, onLines: (lines: string[]) => void): number {
  const pre = start > 0 ? 1 : 0; // байт перед start: '\n' — строка с start целая
  let pos = start - pre;
  let carry: Buffer = Buffer.alloc(0);
  let end = start;
  let first = true;
  for (;;) {
    const len = Math.min(chunk, size - pos);
    if (len <= 0) break;
    const buf = Buffer.allocUnsafe(len);
    let got = 0;
    while (got < len) {
      const n = readSync(fd, buf, got, len - got, pos + got);
      if (n <= 0) break;
      got += n;
    }
    if (got === 0) break;
    pos += got;
    const data = carry.length ? Buffer.concat([carry, buf.subarray(0, got)]) : buf.subarray(0, got);
    const lastNl = data.lastIndexOf(0x0a);
    if (lastNl < 0) { carry = data; continue; }
    carry = data.subarray(lastNl + 1);
    end = pos - carry.length;
    const lines = data.subarray(0, lastNl).toString('utf8').split('\n');
    // байт перед start — не '\n': первый элемент — хвост недописанной раньше строки (пустой — граница, его парсер и так пропустит)
    if (first && pre && lines[0] !== '') lines.shift();
    first = false;
    onLines(lines);
  }
  return end;
}

export function withFile<T>(path: string, fn: (fd: number, size: number) => T, fallback: T): T {
  let fd: number;
  try { fd = openSync(path, 'r'); } catch { return fallback; }
  try { return fn(fd, fstatSync(fd).size); } finally { closeSync(fd); }
}

/** Реплики из последних bytes файла с момента fromTs (хвост фиксированного размера). */
export function recentUserMessages(path: string, fromTs: number, bytes = 512 * 1024): TakenMessage[] {
  return withFile(path, (fd, size) => {
    const out: TakenMessage[] = [];
    readLines(fd, size, Math.max(0, size - bytes), bytes, (ls) => out.push(...takenFrom(ls, fromTs)));
    return out;
  }, []);
}

/**
 * Реплики с момента fromTs из того, что дописано в файл с прошлого прохода (offset байт). Файл растёт на десятки
 * мегабайтов за ход (30.11: 105 МБ), и хвост фиксированного размера к концу хода уже не видит запись о реплике,
 * взятой в начале. За проход читается не больше max байт (иначе — последние max), потоком по 4 МБ; offset больше
 * размера файла — файл переписан (перенос профиля, retarget), читаем с начала. Возвращает новые реплики и границу
 * следующего прохода.
 */
export function scanTakenMessages(path: string, fromTs: number, offset = 0, max = 32 * 1024 * 1024): { items: TakenMessage[]; offset: number } {
  return withFile(path, (fd, size) => {
    let start = size < offset ? 0 : offset;
    if (size - start > max) start = size - max;
    const items: TakenMessage[] = [];
    const end = readLines(fd, size, start, 4 * 1024 * 1024, (ls) => items.push(...takenFrom(ls, fromTs)));
    return { items, offset: end };
  }, { items: [], offset: 0 });
}

/**
 * Реплика q — среди взятых агентом (taken): Claude Code приклеивает реплику из очереди к следующему инструментальному
 * сообщению и пишет её в транскрипт позже самой отправки — точное совпадение или реплика внутри более длинной записи;
 * окно — 10 минут. Картинки сверяем, только когда запись их знает (user); operation знает лишь текст.
 * imageCount — число картинок реплики, когда самих реплик нет (хост v2 хранит в очереди только число).
 */
export function takenHas(q: { text: string; ts: number; images?: string[]; imageCount?: number }, taken: TakenMessage[], used: Set<number>): boolean {
  const count = q.imageCount ?? q.images?.length ?? 0;
  const i = taken.findIndex((t, k) => !used.has(k) && t.ts >= q.ts - 600_000
    && (t.images === null || t.images === count)
    && (t.text === q.text || (t.text.length > q.text.length && t.text.includes(q.text))));
  if (i < 0) return false;
  used.add(i);
  return true;
}
