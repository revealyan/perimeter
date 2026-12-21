// Вызовы инструментов живой ленты — чистые функции над элементом tool хаба (проектор уже посчитал хунки правки,
//-preview ввода и результата на проводе): глагол, цель (путь сокращается), краткий итог словами для колонки
// «итог» («61 файл», «строки 1–12», «+6 −2», «готово · 6 с»), текст результата для разворота (вывод Bash,
// содержимое Read, JSON иного), дифф по хункам с подсветкой. Копия логики беты (toolFormat.ts, feedModel.ts).
import type { DiffLine, FeedStep } from '../data/types';
import { highlightCached } from './highlight';
import { contentText, DELEGATE_TOOL } from './delegate';

const asObj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
const count = (n: number, one: string, few: string, many: string): string => (n % 10 === 1 && n % 100 !== 11 ? `${n} ${one}` : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? `${n} ${few}` : `${n} ${many}`);
const clip = (s: string, n: number): string => { const t = s.trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** Последние сегменты пути: «…/components/RightRail.tsx». */
export function shortPath(p: string, keep = 3): string {
  const parts = p.split(/[\\/]/).filter(Boolean);
  if (parts.length <= keep) return p;
  return `…/${parts.slice(-keep).join('/')}`;
}

export const sec = (ms: number | undefined): string => (ms === undefined ? '' : ms < 1000 ? `${ms} мс` : ms < 60_000 ? `${Math.round(ms / 1000)} с` : `${Math.floor(ms / 60_000)} мин ${Math.round((ms % 60_000) / 1000)} с`);

/** Глагол по имени инструмента: «Команда», «Чтение», «Правка»… */
export function toolLabel(tool: string): string {
  const known: Record<string, string> = {
    Bash: 'Команда', BashOutput: 'Команда', KillShell: 'Команда', Read: 'Чтение', Edit: 'Правка', MultiEdit: 'Правка', Write: 'Запись', NotebookEdit: 'Правка',
    Glob: 'Поиск', Grep: 'Поиск', WebSearch: 'Поиск в сети', WebFetch: 'Страница', TodoWrite: 'Задачи', Task: 'Субагент', Agent: 'Субагент', AskUserQuestion: 'Вопрос',
    // список задач (TaskCreate/TaskUpdate…, Э3-7b): строкой ленты — что за задача и что с ней, как в бете
    TaskCreate: 'Задача', TaskUpdate: 'Задача', TaskList: 'Задачи', TaskGet: 'Задача',
    // делегирование (ЭП-2): в ленте родителя — своя карточка (lib/delegate.ts), здесь — глагол для строки шага (поиск, телефон)
    [DELEGATE_TOOL]: 'Воркер',
  };
  if (known[tool]) return known[tool]!;
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (m) return `${m[1]} · ${m[2]!.replace(/_/g, ' ')}`;
  return tool;
}

/** Цель строки шага: путь файла — сокращённо, команда/шаблон/url — первая строка до 120 знаков; иное — имя. */
export function stepTarget(tool: string, input: unknown, title: string | undefined): string {
  const i = asObj(input) ?? {};
  // у поиска главное — шаблон (путь — каталог, второстепенно)
  const searching = tool === 'Glob' || tool === 'Grep';
  const file = searching ? '' : str(i['file_path']) || str(i['path']) || str(i['notebook_path']);
  if (file) return shortPath(file);
  if (title) return title.length > 120 ? `${title.slice(0, 119)}…` : title;
  // у задачи главное — тема (описание — второстепенно)
  const own = (tool === 'TaskCreate' || tool === 'TaskUpdate' ? str(i['subject']) : '') || str(i['command']) || str(i['pattern']) || str(i['url']) || str(i['query']) || str(i['description']) || str(i['subject']);
  if (own) { const first = own.split('\n')[0]!.trim(); return first.length > 120 ? `${first.slice(0, 119)}…` : first; }
  // список задач: правка/чтение по id — «#3», список — «список», новая без темы — «новая»
  if (tool === 'TaskUpdate' || tool === 'TaskGet') return str(i['taskId']) ? `#${str(i['taskId'])}` : 'задача';
  if (tool === 'TaskList') return 'список';
  if (tool === 'TaskCreate') return 'новая';
  // воркер делегирования: имя воркера, нет — первые слова задачи (как в бете: цель — аккаунт, пояснение — имя)
  if (tool === DELEGATE_TOOL) { const first = str(i['prompt']).split('\n')[0]!.trim(); return first.length > 120 ? `${first.slice(0, 119)}…` : first || 'сабагент'; }
  void tool;
  return JSON.stringify(input ?? {}).slice(0, 120);
}

/** Краткий итог колонки «итог»: [текст, класс]. Правка — счётчики строк; вызов идёт — «идёт»; ошибка — её первая строка. */
export function stepResult(tool: string, input: unknown, result: unknown, status: 'running' | 'done' | 'error', durationMs?: number): FeedStep['res'] {
  if (status === 'running') return [['идёт', 'run']];
  const time: Array<[string, ('add' | 'del')?]> = durationMs !== undefined && durationMs >= 50 ? [[' · '], [sec(durationMs)]] : [];
  if (status === 'error') { const t = firstText(result) || 'ошибка'; return [[clip(t, 72), 'err']]; }
  const r = asObj(result);
  if (r?.['interrupted'] === true) return [['прервано', 'dim']];
  switch (tool) {
    case 'Edit': case 'MultiEdit': case 'Write': case 'NotebookEdit':
      return []; // счётчики правки — у самой записи (res домешивается в toConsoleItems)
    case 'Glob': {
      const n = num(r?.['numFiles']) ?? (Array.isArray(r?.['filenames']) ? (r!['filenames'] as unknown[]).length : undefined);
      return n === undefined ? [['ok', 'ok'], ...time] : [[n === 0 ? 'ничего' : count(n, 'файл', 'файла', 'файлов'), 'dim'], ...time];
    }
    case 'Grep': {
      const lines = num(r?.['numLines']);
      if (r?.['mode'] === 'content' && lines !== undefined) return [[lines === 0 ? 'нет совпадений' : count(lines, 'совпадение', 'совпадения', 'совпадений'), 'dim'], ...time];
      const n = num(r?.['numFiles']) ?? (Array.isArray(r?.['filenames']) ? (r!['filenames'] as unknown[]).length : undefined);
      return n === undefined ? [['ok', 'ok'], ...time] : [[n === 0 ? 'нет совпадений' : count(n, 'файл', 'файла', 'файлов'), 'dim'], ...time];
    }
    case 'Read': {
      if (r?.['type'] === 'image') return [['картинка', 'dim'], ...time];
      const f = asObj(r?.['file']);
      const start = num(f?.['startLine']);
      const n = num(f?.['numLines']);
      if (start !== undefined && n !== undefined) return [[n <= 1 ? `строка ${start}` : `строки ${start}–${start + n - 1}`, 'dim'], ...time];
      return [['ok', 'ok'], ...time];
    }
    case 'Bash': case 'BashOutput': {
      const out = str(r?.['stdout']).split('\n').filter((l) => l.trim() !== '');
      const last = out.at(-1)?.trim();
      return last ? [[clip(last, 60), 'dim'], ...time] : [['готово', 'ok'], ...time];
    }
    case 'WebFetch': return [['загружено', 'dim'], ...time];
    case 'WebSearch': return [['найдено', 'dim'], ...time];
    case 'Task': case 'Agent': return [['закончил', 'ok'], ...time];
    case 'TodoWrite': { const n = Array.isArray(r?.['newTodos']) ? (r!['newTodos'] as unknown[]).length : undefined; return n === undefined ? [['ok', 'ok']] : [[count(n, 'пункт', 'пункта', 'пунктов'), 'dim']]; }
    // список задач (Э3-7b): создана; правка — новым статусом; список — числом задач
    case 'TaskCreate': return [['создана', 'dim']];
    case 'TaskUpdate': { const st = str(asObj(input)?.['status']); return [[st === 'completed' ? 'готово' : st === 'in_progress' ? 'в работе' : st === 'deleted' ? 'убрана' : 'обновлена', st === 'completed' ? 'ok' : 'dim']]; }
    case 'TaskList': { const n = Array.isArray(r?.['tasks']) ? (r!['tasks'] as unknown[]).length : undefined; return n === undefined ? [['ok', 'ok']] : [[count(n, 'задача', 'задачи', 'задач'), 'dim']]; }
    case 'TaskGet': return [['прочитана', 'dim']];
    case 'AskUserQuestion': return [['отвечено', 'ok']];
    // делегирование: воркер запущен (итог придёт отдельной репликой) — «запущен»
    case DELEGATE_TOOL: return [['запущен', 'ok'], ...time];
    default: {
      void input;
      return [['ok', 'ok'], ...time];
    }
  }
}

function firstText(v: unknown): string {
  if (typeof v === 'string') return v.split('\n')[0] ?? '';
  if (Array.isArray(v)) { for (const b of v) { const t = firstText(b); if (t) return t; } return ''; }
  const o = asObj(v);
  if (!o) return '';
  const first = (x: unknown): string => (typeof x === 'string' ? x.split('\n')[0] ?? '' : firstText(x));
  return first(o['error']) || first(o['message']) || first(o['stderr']) || first(o['text']) || first(o['content']);
}

const compact = (v: unknown, max = 4000): string => {
  let s: string;
  try { s = typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? String(v); } catch { s = String(v); }
  return s.length > max ? `${s.slice(0, max)}\n… (обрезано до ${max} знаков)` : s;
};

/** Текст результата для разворота шага; картинка (data URL) — отдельно. */
export function stepResultText(tool: string, result: unknown, output: string | undefined, status: 'running' | 'done' | 'error', isError = false): { text?: string; image?: string; title?: string } {
  if (status === 'running' && output) return { text: output, title: 'вывод' };
  if (result === undefined || result === null || result === '') return status === 'running' ? { text: '' } : isError ? { text: 'ошибка без текста' } : {};
  if (typeof result === 'string') {
    const img = /data:(image\/[a-z+]+);base64,([A-Za-z0-9+/=]+)/.exec(result);
    if (img) return { image: img[0] };
    return { text: result };
  }
  const r = asObj(result);
  if (r && ('stdout' in r || 'stderr' in r)) {
    const parts = [str(r['stdout']), str(r['stderr']) ? `— stderr —\n${str(r['stderr'])}` : ''].filter(Boolean).join('\n');
    return { text: r['interrupted'] === true ? `${parts}\n— прервано —`.trim() : parts, title: 'вывод' };
  }
  // итог MCP-инструмента (CallToolResult): текст content-блоков, как в бете, — не JSON
  if (Array.isArray(r?.['content'])) return { text: contentText(result) || compact(result) };
  switch (tool) {
    case 'Read': { const f = asObj(r?.['file']); if (f && str(f['base64'])) return { image: `data:${str(f['type']) || 'image/png'};base64,${str(f['base64'])}` }; if (f && typeof f['content'] === 'string') return { text: str(f['content']), title: `${str(f['filePath'])} · ${f['numLines'] ?? '?'} строк` }; break; }
    case 'Glob': case 'Grep': {
      if (Array.isArray(r?.['filenames'])) return { text: (r['filenames'] as unknown[]).map(str).join('\n'), title: `${(r['filenames'] as unknown[]).length} файлов` };
      if (typeof r?.['content'] === 'string') return { text: r['content'] };
      break;
    }
    case 'Edit': case 'MultiEdit': case 'Write': {
      const keys = ['filePath', 'oldString', 'newString', 'originalFile', 'content', 'type'];
      return { text: compact(Object.fromEntries(keys.filter((k) => r?.[k] !== undefined).map((k) => [k, r![k]])), 6000) };
    }
    default: break;
  }
  if (Array.isArray(result)) {
    const texts = (result as unknown[]).map((b) => { const o = asObj(b); return o?.['type'] === 'text' ? str(o['text']) : ''; }).filter(Boolean);
    if (texts.length) return { text: texts.join('\n\n') };
  }
  return { text: compact(result) };
}

/** Дифф из хунков проектора (форма structuredPatch): номера строк — от начала хунка, код — с подсветкой. */
export function diffOf(hunks: Array<{ oldStart: number; newStart: number; lines: Array<{ t: string; text: string }> }>): DiffLine[] {
  const out: DiffLine[] = [];
  for (const h of hunks) {
    let a = h.oldStart;
    let b = h.newStart;
    for (const l of h.lines) {
      if (l.t === 'ctx') out.push({ a: String(a++), b: String(b++), sign: ' ', tokens: highlightCached(l.text) });
      else if (l.t === 'del') out.push({ a: String(a++), b: null, sign: '−', kind: 'del', tokens: highlightCached(l.text) });
      else out.push({ a: null, b: String(b++), sign: '+', kind: 'add', tokens: highlightCached(l.text) });
    }
  }
  return out;
}

/** Превью JSON на проводе (строки обрезаны, тяжёлое — {omitted}) → строка для поиска. */
export const previewText = (v: unknown): string => {
  if (typeof v === 'string') return v;
  if (v === undefined) return '';
  try { return JSON.stringify(v); } catch { return String(v); }
};
