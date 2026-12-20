// Хунки правки — форма structuredPatch SDK: сервер считает их один раз (спецификация §5.3), окно не делает LCS
// в рендере. Правка (Edit) — дифф старой и новой строки; запись файла (Write) — весь файл добавленными строками.
// Слишком большой дифф — без хунков, с пометкой truncated (целиком — cmd:feed.item, part: diff).
import { FEED_EDIT_MAX_BYTES, frameBytes } from '@perimeter/protocol';

export interface DiffLine { t: 'ctx' | 'del' | 'add'; text: string }
export interface Hunk { oldStart: number; oldLines: number; newStart: number; newLines: number; lines: DiffLine[] }
export interface EditInfo { path: string; hunks: Hunk[]; added: number; removed: number; truncated?: boolean }

/** старых × новых строк больше — дифф не считаем */
const MAX_CELLS = 4_000_000;
const CONTEXT = 3;
/** строк в хунах и самих хунков — как в схеме (editSchema) */
const MAX_HUNK_LINES = 5000;
const MAX_HUNKS = 2000;

/** Строки текста без переводов; завершающий перевод не создаёт пустой строки. */
export function linesOf(text: string): string[] {
  if (text === '') return [];
  const out = text.split('\n');
  if (out.length > 1 && out[out.length - 1] === '') out.pop();
  return out;
}

type Op = { t: 'ctx' | 'del' | 'add'; text: string };

/** Разница строк (LCS): общий контекст, удаления, добавления — по порядку старого текста. */
function diffOps(a: string[], b: string[]): Op[] | null {
  const n = a.length;
  const m = b.length;
  if ((n + 1) * (m + 1) > MAX_CELLS) return null;
  // длина наибольшей общей подпоследовательности суффиксов
  const w = m + 1;
  const lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i * w + j] = a[i] === b[j] ? lcs[(i + 1) * w + j + 1]! + 1 : Math.max(lcs[(i + 1) * w + j]!, lcs[i * w + j + 1]!);
    }
  }
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ t: 'ctx', text: a[i]! }); i++; j++; }
    else if (lcs[(i + 1) * w + j]! >= lcs[i * w + j + 1]!) { ops.push({ t: 'del', text: a[i]! }); i++; }
    else { ops.push({ t: 'add', text: b[j]! }); j++; }
  }
  for (; i < n; i++) ops.push({ t: 'del', text: a[i]! });
  for (; j < m; j++) ops.push({ t: 'add', text: b[j]! });
  return ops;
}

/**
 * Хунки из операций: каждая группа изменений — с CONTEXT строками контекста до и после; изменения ближе
 * чем 2×CONTEXT строк контекта — в один хунок (как в unified diff). Номера строк — с единицы.
 */
function toHunks(ops: Op[]): Hunk[] {
  const changeAt: number[] = [];
  ops.forEach((op, k) => { if (op.t !== 'ctx') changeAt.push(k); });
  const before = (k: number, not: Op['t']): number => ops.slice(0, k).filter((o) => o.t !== not).length;
  const hunks: Hunk[] = [];
  for (let g = 0; g < changeAt.length;) {
    let last = g;
    while (last + 1 < changeAt.length && changeAt[last + 1]! - changeAt[last]! - 1 <= 2 * CONTEXT) last++;
    const from = Math.max(0, changeAt[g]! - CONTEXT);
    const to = Math.min(ops.length, changeAt[last]! + 1 + CONTEXT);
    const lines = ops.slice(from, to);
    hunks.push({ oldStart: 1 + before(from, 'add'), oldLines: lines.filter((l) => l.t !== 'add').length, newStart: 1 + before(from, 'del'), newLines: lines.filter((l) => l.t !== 'del').length, lines });
    g = last + 1;
  }
  return hunks;
}

/** Правка одного файла: путь, хунки, счётчики; дифф не по силам — truncated без хунков. */
export function fileEdit(path: string, oldText: string, newText: string): EditInfo {
  const a = linesOf(oldText);
  const b = linesOf(newText);
  const ops = diffOps(a, b);
  if (ops === null) return { path, hunks: [], added: 0, removed: 0, truncated: true };
  const added = ops.filter((o) => o.t === 'add').length;
  const removed = ops.filter((o) => o.t === 'del').length;
  const all = toHunks(ops);
  // лимиты схемы: число хунков, строк в хуке и байт — режем хвост, помечаем
  let hunks = all.slice(0, MAX_HUNKS).map((h) => (h.lines.length > MAX_HUNK_LINES ? { ...h, lines: h.lines.slice(0, MAX_HUNK_LINES) } : h));
  let truncated = all.length > MAX_HUNKS || all.some((h, k) => k < hunks.length && h.lines.length > MAX_HUNK_LINES);
  while (hunks.length > 0 && frameBytes({ path, hunks, added, removed }) > FEED_EDIT_MAX_BYTES) {
    hunks = hunks.slice(0, -1);
    truncated = true;
  }
  return truncated ? { path, hunks, added, removed, truncated: true } : { path, hunks, added, removed };
}

/** Правка по вводу инструмента: Edit (old/new) и Write (файл целиком); остальные инструменты — не правка. */
export function editOf(tool: string, input: unknown): EditInfo | undefined {
  if (typeof input !== 'object' || input === null) return undefined;
  const i = input as Record<string, unknown>;
  // Codex: apply_patch {changes: [{path, kind, diff}]} — готовый unified diff по файлам; берём первый файл
  if (tool === 'apply_patch' && Array.isArray(i['changes'])) {
    for (const c of i['changes']) {
      const o = typeof c === 'object' && c !== null ? (c as Record<string, unknown>) : {};
      if (typeof o['path'] === 'string' && typeof o['diff'] === 'string') return unifiedEdit(o['path'], o['diff']);
    }
    return undefined;
  }
  const path = typeof i['file_path'] === 'string' ? i['file_path'] : typeof i['path'] === 'string' ? i['path'] : undefined;
  if (!path) return undefined;
  if (tool === 'Write' && typeof i['content'] === 'string') return fileEdit(path, '', i['content']);
  if (tool === 'Edit' && typeof i['old_string'] === 'string' && typeof i['new_string'] === 'string') return fileEdit(path, i['old_string'], i['new_string']);
  // ACP-агенты (Э3-6): tool_call несёт content.diff {path, oldText, newText} — та же правка старого на новое
  const d = i['diff'];
  if (typeof d === 'object' && d !== null) {
    const o = d as Record<string, unknown>;
    const dpath = typeof o['path'] === 'string' ? o['path'] : path;
    if (typeof o['oldText'] === 'string' && typeof o['newText'] === 'string') return fileEdit(dpath, o['oldText'], o['newText']);
  }
  return undefined;
}

/**
 * Unified diff (Codex apply_patch, карточки правок) → хунки той же формы, что structuredPatch SDK: заголовки
 * `@@ -a,b +c,d @@` задают номера, строки — контекст (` `), удалённые (`-`), добавленные (`+`). Заголовков нет —
 * весь диф одним хунком от первой строки; heavy → truncated без хунков.
 */
export function unifiedEdit(path: string, diff: string): EditInfo {
  const hunks: Hunk[] = [];
  let cur: Hunk | null = null;
  const hunkRe = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
  let added = 0;
  let removed = 0;
  let counted = false; // у текущего хунка номера из заголовка — строки их не наращивают
  for (const raw of diff.split('\n')) {
    const m = hunkRe.exec(raw);
    if (m) {
      cur = { oldStart: Number(m[1]), oldLines: Number(m[2] ?? 1), newStart: Number(m[3]), newLines: Number(m[4] ?? 1), lines: [] };
      counted = true;
      hunks.push(cur);
      continue;
    }
    if (raw.startsWith('--- ') || raw.startsWith('+++ ') || raw.startsWith('diff ') || raw.startsWith('index ') || raw === '') continue;
    if (cur === null) { cur = { oldStart: 1, oldLines: 0, newStart: 1, newLines: 0, lines: [] }; hunks.push(cur); counted = false; }
    const t = raw[0];
    const text = raw.slice(1);
    if (t === '+') { cur.lines.push({ t: 'add', text }); added++; if (!counted) cur.newLines++; }
    else if (t === '-') { cur.lines.push({ t: 'del', text }); removed++; if (!counted) cur.oldLines++; }
    else cur.lines.push({ t: 'ctx', text: raw.replace(/^ /, '') });
  }
  if (hunks.length === 0) return { path, hunks: [], added: 0, removed: 0 };
  const fit = (hs: Hunk[]): boolean => frameBytes({ path, hunks: hs, added, removed }) <= FEED_EDIT_MAX_BYTES && hs.every((h) => h.lines.length <= MAX_HUNK_LINES);
  let out = hunks.slice(0, MAX_HUNKS).map((h) => (h.lines.length > MAX_HUNK_LINES ? { ...h, lines: h.lines.slice(0, MAX_HUNK_LINES) } : h));
  let truncated = hunks.length > MAX_HUNKS || hunks.some((h) => h.lines.length > MAX_HUNK_LINES);
  while (out.length > 0 && !fit(out)) { out = out.slice(0, -1); truncated = true; }
  return truncated ? { path, hunks: out, added, removed, truncated: true } : { path, hunks: out, added, removed };
}
