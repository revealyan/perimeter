// Ресинк ленты из транскрипта claude (~/.claude/projects/<слаг>/<sid>.jsonl).
// Схема записей внутренняя и меняется между версиями CLI (recon §5) — поэтому
// парсер терпимый: незнакомые строки пропускаем, не падаем.

import { closeSync, copyFileSync, createReadStream, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, join } from 'node:path';
import { cleanCompactSummary, userContentText } from './compactSummary.js';

/** Слаг пути проекта: не-буквенно-цифровые символы → '-' (правило Claude Code). */
export function projectSlug(cwd: string): string {
  return cwd.replace(/[^A-Za-z0-9]/g, '-');
}

export function transcriptPath(claudeConfigDir: string, cwd: string, sessionId: string): string {
  return join(claudeConfigDir, 'projects', projectSlug(cwd), `${sessionId}.jsonl`);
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
function readLines(fd: number, size: number, start: number, chunk: number, onLines: (lines: string[]) => void): number {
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

function withFile<T>(path: string, fn: (fd: number, size: number) => T, fallback: T): T {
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
 * Перенести транскрипт сессии в каталог другого профиля (у каждого аккаунта свой CLAUDE_CONFIG_DIR/projects):
 * без этого resume под новым аккаунтом не находит историю. true — файл скопирован.
 */
export function carryTranscript(fromConfigDir: string, toConfigDir: string, cwd: string, claudeSessionId: string): boolean {
  const from = transcriptPath(fromConfigDir, cwd, claudeSessionId);
  const to = transcriptPath(toConfigDir, cwd, claudeSessionId);
  if (from === to || !existsSync(from)) return false;
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to); // перезапись: при смене туда-обратно целевой файл старше исходного
  return true;
}

/**
 * Перенос в другую среду: переписать поле cwd верхнего уровня каждой записи транскрипта
 * на папку проекта здесь (клауде ищет историю по слагу cwd). Непарсящиеся строки — как есть.
 */
export function retargetTranscript(text: string, toCwd: string): string {
  const out: string[] = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue;
    try {
      const o = JSON.parse(line) as { cwd?: unknown };
      out.push(JSON.stringify(typeof o?.cwd === 'string' ? { ...o, cwd: toCwd } : o));
    } catch {
      out.push(line);
    }
  }
  return `${out.join('\n')}\n`;
}

/** Записать принятый транскрипт в каталог слага нового cwd; возвращает путь файла. */
export function writeTranscript(claudeConfigDir: string, cwd: string, claudeSessionId: string, text: string): string {
  const to = transcriptPath(claudeConfigDir, cwd, claudeSessionId);
  mkdirSync(dirname(to), { recursive: true });
  writeFileSync(to, text, 'utf8');
  return to;
}

/** Элемент ленты UI (совпадает по форме с FeedItem клиента). */
export interface TranscriptItem {
  kind: 'user' | 'text' | 'thinking' | 'tool-use' | 'tool-result' | 'state' | 'compact';
  data: Record<string, unknown>;
}

// Служебные user-строки, которые CLI пишет от имени пользователя, но это не реплики
// (замечены в живых транскриптах 2.1.x): напоминания, уведомления о фоновых задачах,
// вывод локальных/bash-команд, маркеры прерывания, саммари компакта.
const SERVICE_TEXT = [
  /^\s*<system-reminder>/,
  /^\s*<task-notification>/,
  /^\s*<local-command-(stdout|stderr|caveat)>/,
  /^\s*<bash-(input|stdout|stderr)>/,
  /^\s*<command-(stdout|stderr)>/,
  /^\s*<user-memory-input>/,
  /^\s*\[Request interrupted by user[^\]]*\]\s*$/,
  /^This session is being continued from a previous conversation/,
  /^Another Claude session sent a message:/,
];

const isServiceText = (t: string): boolean => SERVICE_TEXT.some((re) => re.test(t));

/** Слеш-команда, набранная пользователем: <command-name>/x</command-name>…<command-args>a</command-args> → «/x a». */
function slashCommandText(t: string): string | null {
  if (!/^\s*<command-(name|message)>/.test(t)) return null;
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(t)?.[1]?.trim();
  if (!name) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(t)?.[1]?.trim() ?? '';
  const cmd = name.startsWith('/') ? name : `/${name}`;
  return args ? `${cmd} ${args}` : cmd;
}

/** Текст пользовательского блока → то, что показать в ленте (null — служебное, не показывать). */
function userText(t: string): string | null {
  const cmd = slashCommandText(t);
  if (cmd !== null) return cmd;
  if (isServiceText(t)) return null;
  return t;
}

/**
 * Читает транскрипт и мапит в элементы ленты. afterUuid — продолжить после строки
 * с этим uuid (P0: отдаём хвост последних N элементов, лента восстанавливается целиком).
 */
export function readTranscriptItems(
  path: string,
  limit = 500,
  opts: { thinkingText?: (signature: string) => string | undefined } = {},
): { items: TranscriptItem[]; lines: number } | null {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch {
    return null;
  }
  const items: TranscriptItem[] = [];
  let lines = 0;
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (!t) continue;
    lines += 1;
    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(t) as Record<string, unknown>;
    } catch {
      continue;
    }
    // ветка субагента (в старых версиях CLI — в том же файле) в основную ленту не идёт
    if (obj['isSidechain'] === true) continue;
    const type = obj['type'];
    if (type === 'assistant' && obj['message'] && typeof obj['message'] === 'object') {
      const msg = obj['message'] as { content?: unknown; id?: string };
      if (!Array.isArray(msg.content)) continue;
      for (const b of msg.content as Array<Record<string, unknown>>) {
        if (b['type'] === 'text' && typeof b['text'] === 'string') {
          items.push({ kind: 'text', data: { text: b['text'] } });
        } else if (b['type'] === 'thinking' && typeof b['thinking'] === 'string') {
          // Claude Code пишет thinking без текста (только подпись) — текст из журнала supervisor'а;
          // не нашёлся — блок не показываем (пустое «размышления» — шум)
          const sig = typeof b['signature'] === 'string' ? b['signature'] : '';
          const text = b['thinking'] || (sig ? opts.thinkingText?.(sig) ?? '' : '');
          if (text) items.push({ kind: 'thinking', data: { text } });
        } else if (b['type'] === 'tool_use' && typeof b['name'] === 'string') {
          items.push({ kind: 'tool-use', data: { id: b['id'], name: b['name'], input: b['input'], result: undefined, isError: false, done: true } });
        }
      }
    } else if (type === 'system' && obj['subtype'] === 'compact_boundary') {
      // сжатие контекста: строка «Контекст сжат» с цифрами; изложение — следующей user-строкой (isCompactSummary)
      const md: Record<string, unknown> = typeof obj['compactMetadata'] === 'object' && obj['compactMetadata'] !== null
        ? (obj['compactMetadata'] as Record<string, unknown>)
        : {};
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
      const pre = num(md['preTokens'] ?? md['pre_tokens']);
      const post = num(md['postTokens'] ?? md['post_tokens']);
      const dur = num(md['durationMs'] ?? md['duration_ms']);
      items.push({
        kind: 'compact',
        data: {
          ...(md['trigger'] === 'manual' || md['trigger'] === 'auto' ? { trigger: md['trigger'] } : {}),
          ...(pre !== undefined ? { preTokens: pre } : {}),
          ...(post !== undefined ? { postTokens: post } : {}),
          ...(dur !== undefined ? { durationMs: dur } : {}),
        },
      });
    } else if (type === 'attachment' && obj['attachment'] && typeof obj['attachment'] === 'object') {
      // реплика, отправленная во время хода: CLI приклеивает её к результату инструмента и записывает ТОЛЬКО вложением
      // (user-строки нет — только queue-operation). Без этой ветки после ресинка ленты реплика пропадает (30.11).
      // Уведомления задач (commandMode task-notification) — служебные, в ленту не идут
      const a = obj['attachment'] as { type?: unknown; commandMode?: unknown; prompt?: unknown };
      if (a.type !== 'queued_command' || a.commandMode === 'task-notification') continue;
      const blocks = typeof a.prompt === 'string' ? [{ type: 'text', text: a.prompt }] : Array.isArray(a.prompt) ? (a.prompt as Array<Record<string, unknown>>) : [];
      const text: string[] = [];
      const images: string[] = [];
      for (const b of blocks) {
        if (b['type'] === 'text' && typeof b['text'] === 'string') {
          const shown = userText(b['text']);
          if (shown !== null && shown.trim() !== '') text.push(shown);
        }
        const src = (b as { source?: { type?: string; media_type?: string; data?: unknown } }).source;
        if (b['type'] === 'image' && src && src['type'] === 'base64' && typeof src['data'] === 'string') {
          images.push(`data:${src['media_type'] ?? 'image/png'};base64,${src['data']}`);
        }
      }
      if (text.length > 0 || images.length > 0) items.push({ kind: 'user', data: { text: text.join('\n'), ...(images.length > 0 ? { images } : {}) } });
    } else if (type === 'user' && obj['message'] && typeof obj['message'] === 'object') {
      const msg = obj['message'] as { content?: unknown };
      // изложение сжатия — под строкой «Контекст сжат» (что агент помнит дальше), не репликой
      if (obj['isCompactSummary'] === true) {
        const text = userContentText(msg.content);
        const summary = text !== null ? cleanCompactSummary(text) : null;
        const last = items[items.length - 1];
        if (last?.kind === 'compact' && summary !== null) last.data['summary'] = summary;
        continue;
      }
      // мета-строки (caveat, размеры картинок, сообщения других сессий) — не реплики
      if (obj['isMeta'] === true || obj['isVisibleInTranscriptOnly'] === true) continue;
      // набранная реплика: CLI пишет её строкой, а не массивом блоков
      if (typeof msg.content === 'string') {
        const text = userText(msg.content);
        if (text !== null && text.trim() !== '') items.push({ kind: 'user', data: { text } });
        continue;
      }
      if (!Array.isArray(msg.content)) continue;
      // обычное сообщение пользователя (текст + картинки) — картинки как картинки, не base64-текст
      const isToolFlow = (msg.content as Array<Record<string, unknown>>).some((b) => b['type'] === 'tool_result');
      if (!isToolFlow) {
        const text: string[] = [];
        const images: string[] = [];
        for (const b of msg.content as Array<Record<string, unknown>>) {
          if (b['type'] === 'text' && typeof b['text'] === 'string') {
            const shown = userText(b['text']);
            if (shown !== null && shown.trim() !== '') text.push(shown);
          }
          const src = (b as { source?: { type?: string; media_type?: string; data?: unknown } }).source;
          if (b['type'] === 'image' && src && src['type'] === 'base64' && typeof src['data'] === 'string') {
            images.push(`data:${src['media_type'] ?? 'image/png'};base64,${src['data']}`);
          }
        }
        if (text.length > 0 || images.length > 0) {
          items.push({ kind: 'user', data: { text: text.join('\n'), ...(images.length > 0 ? { images } : {}) } });
        }
        continue;
      }
      for (const b of msg.content as Array<Record<string, unknown>>) {
        if (b['type'] === 'tool_result' && typeof b['tool_use_id'] === 'string') {
          // приклеиваем к карточке вызова, как в живом потоке
          const target = [...items].reverse().find((it) => it.kind === 'tool-use' && it.data['id'] === b['tool_use_id']);
          if (target) {
            target.data['result'] = stripImages(obj['toolUseResult'] ?? b['content']);
            target.data['isError'] = b['is_error'] === true;
          } else {
            // toolUseId — чтобы картинку, вырезанную stripImages, можно было подтянуть по кнопке (cmd:transcript.image)
            items.push({ kind: 'tool-result', data: { isError: b['is_error'] === true, result: stripImages(obj['toolUseResult'] ?? b['content']), toolUseId: b['tool_use_id'] } });
          }
        }
      }
    }
    // прочие типы (system/summary/ai-title/mode/…) в ленту не идут
  }
  return { items: items.length > limit ? items.slice(-limit) : items, lines };
}

/**
 * Картинки в результатах инструментов (агент читает файл-картинку → её base64 целиком в истории, часто дублем
 * вложения) — главный вес transcript.get через туннель (~150 КБ/с до VPS). В подгрузке истории оставляем
 * только пометку «картинка, N байт»; в живой ленте картинки по-прежнему приходят как есть.
 */
export function stripImages(v: unknown, depth = 0): unknown {
  if (depth > 6 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => stripImages(x, depth + 1));
  const o = v as Record<string, unknown>;
  const src = o['source'] as Record<string, unknown> | undefined;
  if (o['type'] === 'image' && src && typeof src['data'] === 'string') {
    return { type: 'image', omitted: true, mediaType: typeof src['media_type'] === 'string' ? src['media_type'] : 'image/png', bytes: Math.round((src['data'] as string).length * 0.75) };
  }
  const file = o['file'] as Record<string, unknown> | undefined;
  if (o['type'] === 'image' && file && typeof file['base64'] === 'string') {
    const { base64, ...rest } = file;
    return { ...o, file: { ...rest, omitted: true, bytes: Math.round((base64 as string).length * 0.75) } };
  }
  return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, stripImages(x, depth + 1)]));
}

/**
 * Картинка из результата инструмента в транскрипте (её stripImages вырезает из transcript.get — она весит больше
 * всего остального): потоково до первой записи с tool_use_id, без загрузки файла целиком (транскрипты бывают по 100+ МБ).
 * Резолвится data URL или null — не нашлась.
 */
export function findToolResultImage(path: string, toolUseId: string): Promise<string | null> {
  return new Promise((resolve) => {
    if (!existsSync(path)) { resolve(null); return; }
    const dataUrl = (mediaType: unknown, data: unknown): string | null =>
      typeof data === 'string' && data !== '' ? `data:${typeof mediaType === 'string' ? mediaType : 'image/png'};base64,${data}` : null;
    const input = createReadStream(path, 'utf8');
    const rl = createInterface({ input, crlfDelay: Infinity });
    let done = false;
    const finish = (r: string | null) => { if (done) return; done = true; rl.close(); resolve(r); };
    rl.on('line', (line) => {
      // id встречается и в строке вызова (assistant/tool_use) — там нет картинки, отсеем разбором
      if (done || !line.includes(toolUseId)) return;
      try {
        const rec = JSON.parse(line) as { toolUseResult?: unknown; message?: { content?: unknown } };
        const content = rec.message?.content;
        if (!Array.isArray(content)) return;
        for (const b of content as Array<Record<string, unknown>>) {
          if (b['type'] !== 'tool_result' || b['tool_use_id'] !== toolUseId) continue;
          // содержимое блока: [{ type: 'image', source: { type: 'base64', data, media_type } }]
          const inner = Array.isArray(b['content']) ? (b['content'] as Array<Record<string, unknown>>) : [];
          for (const c of inner) {
            const src = c['source'] as Record<string, unknown> | undefined;
            if (c['type'] === 'image' && src && src['type'] === 'base64') {
              const url = dataUrl(src['media_type'], src['data']);
              if (url) { finish(url); return; }
            }
          }
          // Read картинки: CLI дублирует её в toolUseResult { type: 'image', file: { base64, type } }
          const tur = rec.toolUseResult as Record<string, unknown> | undefined;
          const file = tur && typeof tur === 'object' ? (tur['file'] as Record<string, unknown> | undefined) : undefined;
          if (tur?.['type'] === 'image' && file) {
            const url = dataUrl(file['type'] ?? file['media_type'], file['base64']);
            if (url) { finish(url); return; }
          }
        }
      } catch { /* битая строка — мимо */ }
    });
    rl.on('close', () => finish(null));
    input.on('error', () => finish(null));
  });
}
