// Лента живого режима — стенд и замеры бюджета (этап 3, Э3-5): настоящий хаб и хост движков, движок — сценарный
// (генератор сообщений SDK, как их даёт настоящий Claude Code: дельты stream_event, готовые блоки, tool_use /
// tool_result, compact_boundary и изложение), dev-сервер пульта и настоящий Chromium без окна. Замеры — как в
// docs/design/v2/research/ui-perf-measure.md: интервалы requestAnimationFrame, PerformanceObserver longtask,
// коммиты и рендеры компонентов (крючок React DevTools — React 19 в dev сам регистрируется в нём), ввод при потоке,
// куча и узлы DOM. Сценарии движка — по словам реплики:
//   «поток»   — размышление дельтами → 200 блоков текста дельтами (заголовки, списки, code fence) → Write (ввод
//               дельтами input_json), Bash, Read, Edit с хунками (считает проектор), компакция с изложением → итог;
//   «длинная» — 10 000 элементов подряд (текст, Bash, результат), затем печать дельтами до остановки;
//   «чужая»   — как «поток», в другой сессии.
//   npx tsx apps/web/scripts/feed-shot.mts                    снимки: ~/.cache/tmp/perimeter-stand/feed
//   FEED_SHOT_URL=http://127.0.0.1:5175 npx tsx …            прод-сборка (vite build + preview): числа без StrictMode
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { fakeQuery, newIo, sleep, type FakeIo } from '../../../packages/engine-host/src/testkit.js';
import type { SdkMsg } from '../../../packages/engine/src/session/types.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/feed');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown;

// ─── сценарный движок: сообщения SDK, как их даёт настоящий Claude Code ──────────────────────────────────────

/** Ход прервал человек (Esc) — сценарий заканчивает генератор итогом «остановлен», как SDK. */
class Stopped extends Error {}
async function pause(io: FakeIo, ms: number): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (io.closed) throw new Stopped();
    if (io.interrupted > 0) throw new Stopped();
    if (Date.now() >= end) return;
    await sleep(Math.min(5, end - Date.now()));
  }
}
const t = (text: string): SdkMsg => ({ type: 'assistant', message: { id: `m-${randomBytes(4).toString('hex')}`, content: [{ type: 'text', text }] } }) as unknown as SdkMsg;
const think = (text: string): SdkMsg => ({ type: 'assistant', message: { id: `m-${randomBytes(4).toString('hex')}`, content: [{ type: 'thinking', thinking: text, signature: 'sig' }] } }) as unknown as SdkMsg;
const ev = (event: Record<string, unknown>): SdkMsg => ({ type: 'stream_event', parent_tool_use_id: null, event }) as unknown as SdkMsg;
const start = (type: string): SdkMsg => ev({ type: 'content_block_start', index: 0, content_block: { type } });
const textDelta = (text: string): SdkMsg => ev({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });
const thinkDelta = (thinking: string): SdkMsg => ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking } });
const jsonDelta = (partial_json: string): SdkMsg => ev({ type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json } });
const stop = (): SdkMsg => ev({ type: 'content_block_stop', index: 0 });
const call = (name: string, input: unknown): SdkMsg => ({ type: 'assistant', message: { id: `m-${randomBytes(4).toString('hex')}`, content: [{ type: 'tool_use', id: `tu-${randomBytes(4).toString('hex')}`, name, input }] } }) as unknown as SdkMsg;
/** tool_result: content — как в SDK; tool_use_result — структурированный результат (его читает окно). */
const done = (toolUseId: string, structured: unknown, content: unknown = [{ type: 'text', text: typeof structured === 'string' ? structured : JSON.stringify(structured) }]): SdkMsg =>
  ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] }, tool_use_result: structured }) as unknown as SdkMsg;
const initMsg = (): SdkMsg => ({ type: 'system', subtype: 'init', tools: ['Bash', 'Read', 'Edit', 'Write', 'Glob', 'Grep'], mcp_servers: [], model: 'claude-fake', permissionMode: 'default' }) as unknown as SdkMsg;

/** Текст блока — по кругу: абзац с инлайн-кодом, заголовок со списком, code fence. */
const WORDS = 'сборка тест стенда снимок журнал протокол хаб движок пульт лента карточка сценарий поток дельта кадр бюджет память рендер шаг правка команда файл строка'.split(' ');
function blockText(i: number): string {
  const w = (k: number): string => WORDS[(i * 7 + k * 3) % WORDS.length]!;
  if (i % 5 === 4) return `**Блок ${i}.** ${w(0)} ${w(1)} ${w(2)} — \`${w(3)}.ts\` и \`${w(4)}\`, затем ${w(5)}.`;
  if (i % 5 === 2) return `### ${i}. ${w(0)} ${w(1)}\n\n- ${w(2)} и ${w(3)}\n- ${w(4)}: ${w(5)} ${w(6)} ${w(7)} ${w(8)} ${w(9)}\n- ${w(10)}`;
  if (i % 5 === 0) return `\`\`\`ts\n// блок ${i}\nconst ${w(1)} = ${i};\nexport function ${w(2)}(x: number): number {\n  return x + ${w(1)}; // ${w(3)}\n}\n\`\`\``;
  return `${w(0)} ${w(1)} ${w(2)} ${w(3)} ${w(4)}, ${w(5)} ${w(6)} — ${w(7)} ${w(8)} ${w(9)} ${w(10)}. ${w(11)} ${w(12)} ${w(13)} ${w(14)} ${w(15)} ${w(16)} ${w(17)}.`;
}

/** 1×1 PNG (base64 без префикса) — реплика с картинкой: сервер даёт счётчик. */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
/** Схема в ответе — data URL (markdown-картинка → лайтбокс). */
const SCHEMA = `data:image/svg+xml;utf8,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='360' height='200'><rect width='360' height='200' rx='14' fill='#7c8cff'/><text x='22' y='110' font-size='26' fill='white'>Схема потока</text></svg>")}`;
const EDIT_FILE = 'packages/demo/src/app.ts';
const EDIT_OLD = 'export function greet(name: string): string {\n  return `Привет, ${name}`;\n}\n';
const EDIT_NEW = 'export function greet(name: string, punct = "!"): string {\n  const who = name.trim() || "мир";\n  return `Привет, ${who}${punct}`;\n}\n';

/** Печать текста дельтами: по piece символов раз в stepMs; в конце — готовый блок. */
async function* streamText(io: FakeIo, text: string, piece = 18, stepMs = 6): AsyncGenerator<SdkMsg> {
  yield start('text');
  for (let at = 0; at < text.length; at += piece) { yield textDelta(text.slice(at, at + piece)); await pause(io, stepMs); }
  yield stop();
  yield t(text);
}

/** Сценарий «поток»: один ход целиком. */
async function* streamTurn(io: FakeIo): AsyncGenerator<SdkMsg> {
  // размышление дельтами
  yield start('thinking');
  const thought = 'Пользователь просит показать поток. Начну с размышления, потом длинный ответ, потом вызовы инструментов и компакцию — чтобы лента прошла все виды записей.';
  for (let at = 0; at < thought.length; at += 9) { yield thinkDelta(thought.slice(at, at + 9)); await pause(io, 14); }
  yield stop();
  yield think(thought);
  // 200 блоков текста дельтами — один с картинкой (markdown → лайтбокс)
  for (let i = 1; i <= 200; i++) { yield* streamText(io, i === 100 ? `Вот схема потока — от дельты до записи:\n\n![схема потока](${SCHEMA})` : blockText(i)); await pause(io, 12); }
  // Write: ввод пишется дельтами (в ленте — «готовит Write…»), затем вызов и результат
  const content = `// записанный файл\nexport const answer = 42;\n`;
  yield start('tool_use');
  yield jsonDelta('');
  const json = JSON.stringify({ file_path: 'packages/demo/src/written.ts', content });
  for (let at = 0; at < json.length; at += 12) { yield jsonDelta(json.slice(at, at + 12)); await pause(io, 8); }
  yield stop();
  const w = call('Write', { file_path: 'packages/demo/src/written.ts', content });
  const wId = (w as { message: { content: Array<{ id: string }> } }).message.content[0]!.id;
  yield w;
  await pause(io, 80);
  yield done(wId, { type: 'create', filePath: 'packages/demo/src/written.ts', content, structuredPatch: [], origialFile: null });
  // Bash
  const b = call('Bash', { command: 'npm test -- demo', description: 'Прогнать тесты демо-пакета' });
  const bId = (b as { message: { content: Array<{ id: string }> } }).message.content[0]!.id;
  yield b;
  await pause(io, 180);
  yield done(bId, { stdout: '> vitest run demo\n\n ✓ demo (12 tests) 41ms\n Test Files  1 passed (1)\n      Tests  12 passed (12)\n', stderr: '', interrupted: false, isImage: false });
  // Read
  const r = call('Read', { file_path: EDIT_FILE, offset: 1, limit: 12 });
  const rId = (r as { message: { content: Array<{ id: string }> } }).message.content[0]!.id;
  yield r;
  await pause(io, 60);
  yield done(rId, { type: 'text', file: { filePath: EDIT_FILE, content: EDIT_OLD, numLines: 3, startLine: 1, totalLines: 3 } });
  // Edit — хунки считает проектор хаба из old_string / new_string
  const e = call('Edit', { file_path: EDIT_FILE, old_string: EDIT_OLD, new_string: EDIT_NEW, replace_all: false });
  const eId = (e as { message: { content: Array<{ id: string }> } }).message.content[0]!.id;
  yield e;
  await pause(io, 50);
  yield done(eId, { filePath: EDIT_FILE, oldString: EDIT_OLD, newString: EDIT_NEW, originalFile: EDIT_OLD, structuredPatch: [] });
  yield* streamText(io, 'Правки внесены, тесты зелёные — 12 из 12. Дальше контекст подойдёт к окну, и я сожму его сам.', 14, 8);
  // компакция: граница с цифрами и изложение сообщением «от имени пользователя»
  yield { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 186_420, post_tokens: 14_210, duration_ms: 74_000 } } as unknown as SdkMsg;
  await pause(io, 40);
  yield { type: 'user', message: { content: `This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.\n\nSummary:\n\n## 1. Primary Request and Intent\n   - Показать поток ленты: размышление, длинный ответ, вызовы инструментов, компакцию.\n\n## 2. Key Technical Concepts\n   - проектор хаба считает хунки правок из \`old_string\` / \`new_string\`.\n   - дельты печатаются в элемент с его id, готовый блок заменяет его по версии.\n\n## 3. Files and Code\n   - \`packages/demo/src/app.ts\`: \`greet(name, punct)\`.` } } as unknown as SdkMsg;
  yield* streamText(io, 'Контекст сжат — продолжаю с изложением. Итог: поток показан.', 12, 10);
  yield { type: 'result', subtype: 'success', result: 'поток показан', num_turns: 2, duration_ms: 9000, total_cost_usd: 0.312 } as unknown as SdkMsg;
}

/** Бесконечная печать дельтами — до остановки (Esc). */
async function* forever(io: FakeIo): AsyncGenerator<SdkMsg> {
  for (let i = 1; ; i++) { yield* streamText(io, `Живой блок ${i}: ${blockText(i + 7)}`, 16, 9); await pause(io, 30); }
}

/** Длинная лента: 10 000 элементов подряд (5 000 итераций «текст + вызов Bash с результатом» — вызов один элемент в двух версиях) — история, которую открывают страницами. */
async function* longFeed(io: FakeIo): AsyncGenerator<SdkMsg> {
  for (let i = 1; i <= 5000; i++) {
    yield t(`Строка истории ${i}. ${blockText(i)}`);
    const b = call('Bash', { command: `echo step-${i} && ls -la demo/${i}`, description: `Шаг ${i} длинной истории` });
    const bId = (b as { message: { content: Array<{ id: string }> } }).message.content[0]!.id;
    yield b;
    yield done(bId, { stdout: `step-${i}\ntotal 4\n-rw-r--r-- demo/${i}.txt\n`, stderr: '', interrupted: false });
    if (i % 20 === 0) await pause(io, 3);
  }
  yield* forever(io);
}

/** Сценарий: на каждую реплику — по словам; прерывание — итог «остановлен», как SDK после Esc. */
async function* script(io: FakeIo): AsyncGenerator<SdkMsg> {
  let n = 0;
  let inited = false;
  for (;;) {
    while (io.received.length <= n) { if (io.closed) return; await sleep(5); }
    const c = io.received[n]!.message.content;
    const text = typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : '')).join('');
    n++;
    if (!inited) { inited = true; yield initMsg(); }
    try {
      if (/^длинная/.test(text)) { yield* longFeed(io); continue; }
      if (/^чужая/.test(text)) { yield* streamTurn(io); continue; }
      yield* streamTurn(io);
    } catch (e) {
      if (!(e instanceof Stopped)) throw e;
      io.interrupted = Math.max(0, io.interrupted - 1);
      yield { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'interrupted by user', num_turns: 1, duration_ms: 10 } as unknown as SdkMsg;
      continue;
    }
  }
}

// ─── страница, датчики ──────────────────────────────────────────────────────────────────────────────────────

class Page {
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {}
  async ev(fn: InPage, ...args: unknown[]): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async wait(fn: InPage, what: string, ms = 15000, ...args: unknown[]): Promise<void> {
    const end = Date.now() + ms;
    while (!(await this.ev(fn, ...args))) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 100)); }
  }
  async shot(label: string): Promise<string> {
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.sessionId)) as { data: string };
    const file = join(OUT, `${label}.png`);
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  async click(sel: string, text?: string, nth = 0): Promise<void> {
    const pt = await this.ev((s: string, t: string | null, n: number) => {
      const els = [...document.querySelectorAll(s)].filter((e) => t === null || (e.textContent ?? '').includes(t));
      const el = els[n] as HTMLElement | undefined;
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel, text ?? null, nth) as { x: number; y: number } | null;
    if (!pt) throw new Error(`нет элемента ${sel}${text ? ` с текстом «${text}»` : ''}${nth ? ` №${nth + 1}` : ''}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLTextAreaElement | null; if (!el) return false; el.focus(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 300));
  }
  /** Клавиша (keydown + символ): событие → следующий кадр по Event Timing (запись придёт после кадра — ждём). */
  async key(key: string, text?: string): Promise<number> {
    const base = { key, code: `Key${key.toUpperCase()}`, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0), nativeVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, ...(text ? { text, unmodifiedText: text } : {}) }, this.sessionId);
    if (text) await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base }, this.sessionId);
    await new Promise((r) => setTimeout(r, 80));
    return await this.ev(() => { const P = (window as unknown as { __pm: { events: Array<{ d: number; proc: number; wait: number }>; evLast?: unknown } }).__pm; const e = P.events.at(-1); P.evLast = e ? { d: e.d, proc: e.proc, wait: e.wait } : null; return e ? e.d : -1; });
  }
  /** Последнее событие ввода: обработка (мс) и ожидание начала обработки. */
  inputDetail(): Promise<{ d: number; proc: number; wait: number } | null> { return this.ev(() => (window as unknown as { __pm: { evLast?: unknown } }).__pm.evLast as never); }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
  /** Выражение строкой (без сериализации функции: tsx оборачивает колбэки в __name, которого нет в прод-странице). */
  evalString(expr: string): Promise<any> {
    return this.cdp.send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }, this.sessionId).then((r) => {
      const x = r as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
      if (x.exceptionDetails) throw new Error(`страница бросила: ${x.exceptionDetails.exception?.description ?? x.exceptionDetails.text}`);
      return x.result?.value;
    });
  }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 200)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });

/** Датчики в странице (до первого скрипта): интервалы rAF, long task, коммиты и рендеры компонентов через крючок React DevTools. */
const SENSORS = `(() => {
  const P = (window.__pm = { on: false, frames: [], long: [], events: [], commits: 0 });
  // headless без GPU выдаёт кадр только при damage: постоянная compositor-анимация (transform, без layout/paint)
  // держит vsync честным — интервалы rAF тогда показывают реальные пропуски, а не «нечего рисовать»
  const spin = document.createElement('div');
  spin.style.cssText = 'position:fixed;left:-10px;top:-10px;width:8px;height:8px;pointer-events:none;animation:__pmspin 1s linear infinite';
  const style = document.createElement('style');
  style.textContent = '@keyframes __pmspin{from{transform:rotate(0)}to{transform:rotate(360deg)}}';
  document.addEventListener('DOMContentLoaded', () => { document.head.appendChild(style); document.body.appendChild(spin); });
  let last = performance.now();
  const tick = (now) => { const d = now - last; last = now; if (P.on && d > 0 && d < 5000) P.frames.push(d); requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (P.on) P.long.push({ t: e.startTime, d: e.duration }); }).observe({ type: 'longtask', buffered: false }); } catch {}
  // Event Timing: длительность нажатия = событие → следующий кадр после обработчиков (самая честная «задержка ввода»)
  // обработка (обработчики) и ожидание кадра — отдельно: budget «ввод < 16 мс» судят по обработке + один кадр
  try { new PerformanceObserver((l) => { for (const e of l.getEntries()) if (P.on && (e.name === 'keydown' || e.name === 'input')) P.events.push({ name: e.name, d: e.duration, proc: e.processingEnd - e.processingStart, wait: e.processingStart - e.startTime }); }).observe({ type: 'event', durationThreshold: 16, buffered: false }); } catch {}
  // крючок React DevTools: только число коммитов (обход дерева волокон сам стоил бы 4% кадра); React 19 регистрируется и в dev, и в проде
  let id = 1;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true, renderers: new Map(), isDisabled: false,
    inject: () => id++, onCommitFiberRoot: () => { if (P.on) P.commits++; }, onCommitFiberUnmount() {}, onPostCommitFiberRoot() {},
  };
})();`;

interface Metrics { frames: number[]; long: Array<{ d: number }>; commits: number; ms: number }
const startM = (p: Page): Promise<void> => p.ev(() => { const P = (window as unknown as { __pm: { frames: number[]; long: unknown[]; commits: number; on: boolean; t0: number } }).__pm; P.frames = []; P.long = []; P.commits = 0; P.on = true; P.t0 = performance.now(); });
const stopM = async (p: Page): Promise<Metrics> => {
  const m = await p.ev(() => { const P = (window as unknown as { __pm: { on: boolean; frames: number[]; long: unknown[]; commits: number; t0: number } }).__pm; P.on = false; return { frames: P.frames, long: P.long, commits: P.commits, ms: performance.now() - P.t0 }; });
  return m as Metrics;
};
const q = (xs: number[], k: number): number => { if (xs.length === 0) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * k))]!; };
/** Время кадра: rAF-интервалы минус пустые кадры ожидания (16,7 мс — это не работа, а vsync): считаем и занятость. */
const frameReport = (m: Metrics): string => {
  const busy = m.frames.filter((d) => d > 17.5);
  const over8 = busy.filter((d) => d > 8 + 16.7);
  const fps = m.frames.length / (m.ms / 1000);
  const long = m.long.length;
  const longMs = m.long.reduce((n, x) => n + x.d, 0);
  const worst = m.long.reduce((a, x) => Math.max(a, x.d), 0);
  return `fps ${fps.toFixed(0)} · кадр p50 ${q(m.frames, 0.5).toFixed(1)} / p95 ${q(m.frames, 0.95).toFixed(1)} / max ${Math.max(0, ...m.frames).toFixed(1)} мс · кадров >8 мс работы ${over8.length} (p95 ${q(over8, 0.95).toFixed(1)}) · long task ${long} (сумма ${longMs.toFixed(0)} мс, худший ${worst.toFixed(0)}) · коммитов ${m.commits} (${(m.commits / (m.ms / 1000)).toFixed(1)}/с)`;
};
/** Память рендерера: куча JS и узлы DOM — по CDP; RSS процесса рендерера — из SystemInfo и /proc (бюджет «рендерер < 150 МБ» судят по процессу). */
const heap = async (cdp: Cdp, sid: string): Promise<string> => {
  const h = (await cdp.send('Runtime.getHeapUsage', {}, sid)) as { usedSize: number; totalSize: number };
  const d = (await cdp.send('Memory.getDOMCounters', {}, sid)) as { nodes: number; jsEventListeners: number };
  let rss = '';
  try {
    const procs = (await cdp.send('SystemInfo.getProcessInfo', {}, undefined)) as { processInfo: Array<{ type: string; id: number }> };
    // страница — самый тяжёлый из renderer-процессов (в headless есть и запасные)
    const rssOf = (pid: number): number => { try { return Number(/VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, 'utf8'))?.[1] ?? 0); } catch { return 0; } };
    const rsses = procs.processInfo.filter((p) => p.type === 'renderer').map((p) => rssOf(p.id)).sort((a, b) => b - a);
    if (rsses.length) rss = ` · RSS страницы ${(rsses[0]! / 1024).toFixed(0)} МБ (всего renderer-процессов ${rsses.length})`;
  } catch { /* без SystemInfo — только куча */ }
  return `JS ${(h.usedSize / 1048576).toFixed(1)} МБ (заявлено ${(h.totalSize / 1048576).toFixed(0)}) · узлов DOM ${d.nodes} · слушателей ${d.jsEventListeners}${rss}`;
};

/** Клиент уровня 2 на настоящем сокете — смотреть на хаб со стороны (чужой поток, состояние сессий). */
class Client {
  readonly frames: Array<Record<string, unknown>> = [];
  private n = 0;
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      this.frames.push(f);
      const p = typeof f['id'] === 'string' ? this.pending.get(f['id']) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f['id'] as string);
      p.res(f);
    });
  }
  static open(url: string): Promise<Client> {
    return new Promise((res, rej) => { const ws = new WebSocket(url); ws.once('open', () => res(new Client(ws))); ws.once('error', rej); });
  }
  cmd(frame: object): Promise<Record<string, unknown>> {
    const id = `w${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  async hello(): Promise<void> { await this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} }); }
  close(): void { this.ws.close(); }
}


/** Разбор трейса: суммарное время по категориям главного потока (мс × число событий; принудительные layout отдельно). */
function traceSummary(raw: string): string {
  const events: Array<{ name: string; ph: string; dur?: number; args?: { data?: { forced?: string; frame?: string } } }> = [];
  for (const part of raw.split('][').filter(Boolean)) { try { const arr = JSON.parse(part.startsWith('[') ? part : `[${part}]`) as Array<Record<string, unknown>>; for (const e of arr) if (e && typeof e === 'object' && typeof e['name'] === 'string') events.push(e as never); } catch { /* кусок без массива */ } }
  const cat = new Map<string, { n: number; us: number; forced?: number }>();
  for (const e of events) {
    if (e.ph !== 'X' || typeof e.dur !== 'number') continue;
    const name = ['Layout', 'UpdateLayoutTree', 'PrePaint', 'Paint', 'Layerize', 'CommitPaintFrame', 'FunctionCall', 'TimerFire', 'EventDispatch', 'v8.run', 'MinorGC', 'MajorGC', 'HitTest', 'ScrollLayer'].includes(e.name) ? e.name : e.name === 'RunTask' ? 'RunTask' : null;
    if (!name) continue;
    const c = (cat.get(name) ?? { n: 0, us: 0 });
    c.n++; c.us += e.dur;
    if (name === 'Layout' && e.args?.data?.forced) c.forced = (c.forced ?? 0) + 1;
    cat.set(name, c);
  }
  const busyUs = [...cat.entries()].filter(([k]) => k !== 'RunTask').reduce((n, [, v]) => n + v.us, 0);
  // композитор/растер (категории cc/viz/gpu): summed по имени, топ-8
  const other = new Map<string, { n: number; us: number }>();
  if (process.env['FEED_SHOT_TRACE_CC']) for (const e of events) {
    if (e.ph !== 'X' || typeof e.dur !== 'number' || e.dur < 2000) continue;
    if (/^(RunTask|FunctionCall|EventDispatch|UpdateLayoutTree|PrePaint|Paint|Layerize|ScrollLayer|Layout|HitTest)$/.test(e.name)) continue;
    const c = (other.get(e.name) ?? { n: 0, us: 0 });
    c.n++; c.us += e.dur;
    other.set(e.name, c);
  }
  return `[занято ${(busyUs / 1000).toFixed(0)} мс] ` + [...cat.entries()].sort((a, b) => b[1].us - a[1].us).filter(([k]) => k !== 'RunTask').map(([k, v]) => `${k} ${(v.us / 1000).toFixed(0)}мс×${v.n}${v.forced ? ` (принудительных ${v.forced})` : ''}`).join(' | ') + (other.size ? ` || композитор: ${[...other.entries()].sort((a, b) => b[1].us - a[1].us).slice(0, 8).map(([k, v]) => `${k} ${(v.us / 1000).toFixed(0)}мс×${v.n}`).join(' | ')}` : '');
}

/** Трейс во время действия: `Tracing.start` → действие → разбор. */
async function traceAround(cdp: Cdp, sessionId: string, label: string, action: () => Promise<void>, notes: string[]): Promise<void> {
  await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', ...(process.env['FEED_SHOT_TRACE_CC'] ? ['cc', 'viz', 'gpu'] : [])], recordMode: 'recordContinuously' } }, sessionId);
  await action();
  const done = new Promise<string>((resolve) => {
    let chunks = '';
    cdp.on((e) => { if (e.method === 'Tracing.dataCollected') chunks += JSON.stringify((e.params as { value?: unknown[] }).value ?? []); if (e.method === 'Tracing.tracingComplete') resolve(chunks); });
  });
  await cdp.send('Tracing.end', {}, sessionId);
  notes.push(`${label}: ${traceSummary(await done)}`);
}

/** Трейс (layout / style / paint / скрипт за 3 с) и CPU-профиль главного потока во время потока: чем занят кадр. */
async function profile3s(cdp: Cdp, p: Page, sessionId: string, label: string): Promise<void> {
  await startM(p);
  await traceAround(cdp, sessionId, `${label} трейс 3 с`, () => new Promise<void>((r) => setTimeout(r, 3000)), notes);
  await stopM(p);
  // профиль главного потока: 3 с потока, собственное время по функциям
  await cdp.send('Profiler.enable', {}, sessionId);
  await cdp.send('Profiler.setSamplingInterval', { interval: 200 }, sessionId);
  await cdp.send('Profiler.start', {}, sessionId);
  await new Promise((r) => setTimeout(r, 3000));
  const { profile } = (await cdp.send('Profiler.stop', {}, sessionId)) as { profile: { nodes: Array<{ id: number; callFrame: { functionName: string; url: string }; children?: number[] }>; samples: number[]; timeDeltas: number[] } };
  const self = new Map<number, number>();
  profile.samples.forEach((id, i) => self.set(id, (self.get(id) ?? 0) + (profile.timeDeltas[i] ?? 0)));
  const byFn = new Map<string, number>();
  const urlOf = new Map(profile.nodes.map((n) => [n.id, n]));
  for (const [id, us] of self) { const n = urlOf.get(id); if (!n) continue; const f = n.callFrame.functionName || '(anon)'; const u = n.callFrame.url.replace(/^.*\/(src\/|node_modules\/)/, '$1').slice(0, 60); const k = `${f} @ ${u}`; byFn.set(k, (byFn.get(k) ?? 0) + us); }
  const top = [...byFn.entries()].sort((a, b) => b[1] - a[1]).slice(0, 18).map(([k, us]) => `${k} ${(us / 1000).toFixed(0)}мс`);
  const totalUs = [...self.values()].reduce((a, b) => a + b, 0);
  notes.push(`${label} профиль 3 с (самостоятельное время, всего ${(totalUs / 1000).toFixed(0)} мс): ${top.join(' | ')}`);
  const m = await stopM(p);
  const busy = (m.long.reduce((n, x) => n + x.d, 0));
  void busy;
}

// ─── стенд ────────────────────────────────────────────────────────────────────────────────────────────────────

const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-feed-shot-'));
const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), script) } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
const base = process.env['FEED_SHOT_URL'] ?? 'http://127.0.0.1:5174';
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
const notes: string[] = [];
try {
  hub = await startHub({ port: 0, feedsDir: dir, version: 't', engine: { url, token }, devOrigins: true });
  const hubPort = Number(new URL(hub.server.url).port);
  const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
  if (!process.env['FEED_SHOT_URL']) {
    vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
    await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  } else await until(`пульт на ${base}`, () => fetch(base).then((r) => r.ok, () => false), 30000);

  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  try {
    const cdp = await Cdp.connect(browser.wsUrl);
    const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: SENSORS }, sessionId);
    const p = new Page(cdp, sessionId);
    const errors: string[] = [];
    const logs: string[] = [];
    cdp.on((e) => {
      if (e.sessionId !== sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'debug') logs.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });
    await cdp.send('Page.navigate', { url: `${base}/?live=${live}` }, sessionId);
    await p.wait(() => !!document.querySelector('.win') && document.querySelectorAll('textarea').length > 0, 'пульт смонтирован', 60000);
    await p.ev(async () => { await document.fonts.ready; });
    // хаб на связи и список сессий получен: реплика с холодной страницы не должна уйти раньше готовности (гонка стенда)
    await p.wait(() => { const t = document.querySelector('[data-live="server"]')?.textContent ?? ''; return /на связи/.test(t) && /сесси/.test(t); }, 'хаб на связи, список сессий получен', 30000);
    await cdp.send('HeapProfiler.collectGarbage', {}, sessionId);
    notes.push(`0 пустой пульт (сессий нет): ${await heap(cdp, sessionId)}`);

    if (process.env['FEED_SHOT_GLASS'] === 'off') await p.ev(() => { document.documentElement.dataset['glass'] = 'off'; });
    // ── A. поток на короткой ленте: новая сессия «поток», датчики — с отправки до итога хода ──
    const sidOf = (): Promise<string> => p.ev(() => new URLSearchParams(location.search).get('id'));
    await p.type('textarea.ctext', 'поток: покажи ленту во всех видах');
    await startM(p);
    await p.click('[aria-label="Отправить"]');
    try {
      await p.wait(() => document.querySelectorAll('.steps').length >= 1, 'карточка шагов в ленте', 60000);
    } catch (e) {
      await p.shot('feed-dbg-нет-шагов');
      const info = await p.ev(() => ({ count: document.querySelector('.feed')?.getAttribute('data-feed-count'), last: (document.querySelector('.fcol')?.lastElementChild?.className ?? '') + ' | ' + (document.querySelector('.fcol')?.lastElementChild?.textContent ?? '').slice(0, 160), state: document.querySelector('.mhead .st')?.textContent ?? null, errors: (window as unknown as { __pm?: { errs?: string[] } }).__pm?.errs ?? null }));
      console.log('DBG', JSON.stringify(info), 'ошибки', JSON.stringify(errors).slice(0, 600));
      throw e;
    }
    const streamA = await stopM(p);
    const sidA = await sidOf();
    notes.push(`A поток (лента — один ход, ${streamA.ms.toFixed(0)} мс): ${frameReport(streamA)}`);
    await p.wait(() => document.querySelector('.mhead .st') === null, 'ход закончился (шапка спокойна)', 30000);
    await new Promise((r) => setTimeout(r, 500));
    const kindsA = await p.ev(() => [...document.querySelectorAll('.fcol > *')].map((e) => e.className.split(' ')[0]));
    notes.push(`A записи ленты: ${JSON.stringify(kindsA.reduce((m: Record<string, number>, k: string) => { m[k] = (m[k] ?? 0) + 1; return m; }, {}))}`);
    await p.shot('feed-a-поток-конец');
    const ws = hub.server.url.replace(/^http/, 'ws');
    const c2 = await Client.open(ws);
    await c2.hello();
    /** Сторонний клиент: завести сессию и отправить реплику (чужой поток, длинная лента). */
    const made = async (text: string): Promise<string> => {
      const r = await c2.cmd({ type: 'cmd:session.new', name: text.slice(0, 20), cwd: dir });
      const id = String((r['data'] as { sessionId?: unknown })?.sessionId ?? '');
      await c2.cmd({ type: 'cmd:message.send', sessionId: id, text });
      return id;
    };
    // FEED_SHOT_C_ONLY=1 — только фаза C (длинная лента), без A2/S/B: отладка подгрузки и прокрутки
    if (!process.env['FEED_SHOT_C_ONLY']) {
    // A2: ввод при потоке — вторая реплика в этой же сессии (поток), 20 нажатий в композер; реплика вдогонку — в очередь
    await p.type('textarea.ctext', 'ещё раз: покажи поток');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('.mhead .st') !== null, 'идёт ход', 15000);
    await new Promise((r) => setTimeout(r, 1500));
    await startM(p);
    await p.ev(() => { const el = document.querySelector('textarea.ctext') as HTMLTextAreaElement; el.focus(); });
    const lat: number[] = [];
    for (let i = 0; i < 20; i++) { lat.push(await p.key('a', 'a')); await new Promise((r) => setTimeout(r, 90)); }
    const inputA = await stopM(p);
    const latS = [...lat].sort((a, b) => a - b);
    const slowA = lat.filter((x) => x >= 16).length;
    const evs = (await p.ev(() => (window as unknown as { __pm: { events: unknown[] } }).__pm.events)) as Array<{ d: number; proc: number; wait: number }>;
    const procS = evs.map((e) => e.proc).sort((a, b) => a - b);
    const waitS = evs.map((e) => e.wait).sort((a, b) => a - b);
    notes.push(`A2 ввод при потоке (Event Timing, 20 нажатий): обработка p50 ${q(procS, 0.5).toFixed(0)} / max ${Math.max(0, ...procS).toFixed(0)} мс, ожидание начала p50 ${q(waitS, 0.5).toFixed(0)} / max ${Math.max(0, ...waitS).toFixed(0)} мс, событие → кадр p50 ${latS[10]!.toFixed(0)} / p90 ${latS[18]!.toFixed(0)} / max ${latS[19]!.toFixed(0)} мс (запись только ≥ 16 мс: ${evs.length} из 20); поток в это время: ${frameReport(inputA)}`);
    // печать с кареткой: снимок, пока агент печатает
    await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.scrollTop = f.scrollHeight; });
    await new Promise((r) => setTimeout(r, 200));
    await p.shot('feed-1-печать-каретка');
    // A5: короткая лента — трейс и профиль во время нового хода (ход долгий, окно 3 + 3 с в середине); стоп — через хаб (Esc — в фазе S)
    await p.type('textarea.ctext', 'ещё один ход для профиля');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('.mhead .st') !== null, 'идёт ход', 15000);
    await new Promise((r) => setTimeout(r, 1500));
    await profile3s(cdp, p, sessionId, 'A5 короткая лента');
    await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.scrollTop = f.scrollHeight; });
    await new Promise((r) => setTimeout(r, 150));
    await p.shot('feed-1-печать-каретка');
    await c2.cmd({ type: 'cmd:interrupt', sessionId: sidA });
    await new Promise((r) => setTimeout(r, 800));
    await p.wait(() => document.querySelector('.mhead .st') === null, 'ход остановлен', 15000);
    notes.push(`A куча после двух ходов: ${await heap(cdp, sessionId)}`);

    // ── B. чужой поток: открыта сессия A (спокойна), пишут две другие — лента не перерисовывается ──
    const sidC = await made('чужая: поток в другой сессии');
    const sidD = await made('чужая: ещё один');
    await new Promise((r) => setTimeout(r, 1200));
    await startM(p);
    await new Promise((r) => setTimeout(r, 4000));
    const alien = await stopM(p);
    notes.push(`B чужой поток (открыта сессия A, пишут две другие, 4 с): ${frameReport(alien)}`);
    check('чужой поток не перерисовывает открытую ленту', alien.commits <= 2, `коммитов ${alien.commits}, кадров >8 мс работы ${alien.frames.filter((d) => d > 8 + 16.7).length}`);
    check('чужой поток: ни одного long task', alien.long.length === 0, `long task ${alien.long.length}, худший ${Math.max(0, ...alien.long.map((x) => x.d)).toFixed(0)} мс`);

    // ── S. снимки и проверки нового интерфейса: падение не роняет замены (для «до» на исходном пульте)
    try {
    // ход идёт (реплика «ещё раз») — реплика вдогонку встаёт «в очередь»; Esc останавливает ход — тихая строка «остановлено»
    await p.type('textarea.ctext', 'ещё раз: покажи поток');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('.mhead .st') !== null, 'идёт ход', 15000);
    await new Promise((r) => setTimeout(r, 1500));
    // A3: реплика вдогонку — «в очереди» внизу ленты с кнопкой «убрать»; убрать — реплика снята
    await p.type('textarea.ctext', 'а реплика вдогонку');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('[data-live="queued"]') !== null, 'реплика в очереди', 15000);
    await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.scrollTop = f.scrollHeight; });
    await new Promise((r) => setTimeout(r, 300));
    await p.shot('feed-2-очередь');
    // реплика уже у движка (агент прочитает на следующем шаге): «убрать» нет — хост ответит QUEUE_SENT; убрать можно только ждущую запуска
    const qInfo = await p.ev(() => { const q = document.querySelector('[data-live="queued"]')!; return { text: q.textContent ?? '', remove: q.querySelector('[aria-label="Убрать из очереди"]') !== null, title: q.getAttribute('title') }; });
    check('реплика вдогонку встала «в очереди» внизу ленты; у движка она уже — убрать нельзя, подсказка словами', /в очереди/.test(qInfo.text) && qInfo.remove === false && /следующем шаге/.test(qInfo.title ?? ''), JSON.stringify(qInfo));
    // A4: Esc — остановить ход; запись «остановлено» тихой строкой
    await p.ev(() => { const el = document.querySelector('textarea.ctext') as HTMLTextAreaElement; el.focus(); });
    await p.key('Escape');
    await new Promise((r) => setTimeout(r, 800));
    await p.wait(() => document.querySelector('.mhead .st') === null, 'ход остановлен', 15000);
    const afterEsc = await p.text('.fcol');
    check('Esc останавливает ход — в ленте тихая строка «остановлено»', /остановлено/.test(afterEsc), afterEsc.slice(-120).replace(/\s+/g, ' '));
    await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.scrollTop = f.scrollHeight; });
    await new Promise((r) => setTimeout(r, 300));
    await p.shot('feed-3-остановлено');
    // ── S. снимки по видам записей (сессия A): шаги свёрнуты/развёрнуты, дифф, результат, размышление, режимы, компакция, лайтбокс ──
    const scrollTopOf = (sel: string): Promise<void> => p.ev((s: string) => { const el = document.querySelector(s) as HTMLElement | null; if (el) el.scrollIntoView({ block: 'start' }); }, sel);
    await p.wait(() => document.querySelectorAll('[data-live="steps"]').length >= 1, 'карточка шагов в ленте', 10000);
    // первая карточка шагов (ход A): Write, Bash, Read, Edit — Normal: три шага + «ещё 1»
    await p.ev(() => { const cards = document.querySelectorAll('[data-live="steps"]'); (cards[0] as HTMLElement).scrollIntoView({ block: 'center' }); });
    await new Promise((r) => setTimeout(r, 300));
    const card0 = await p.ev(() => { const c = document.querySelectorAll('[data-live="steps"]')[0] as HTMLElement; return { count: c.dataset['count'], rows: c.querySelectorAll('.step').length, more: c.querySelector('.moresteps')?.textContent ?? null, head: c.querySelector('.sh')?.textContent ?? '' }; });
    check('Normal: карточка шагов свёрнута — три строки и «ещё 1 · развернуть»', card0.count === '4' && card0.rows === 3 && /ещё 1/.test(card0.more ?? ''), JSON.stringify(card0));
    await p.shot('feed-4-шаги-свёрнуто');
    await p.click('[data-live="steps"] .sh');
    await p.wait(() => document.querySelectorAll('[data-live="steps"]')[0]!.querySelectorAll('.step').length === 4, 'группа развёрнута', 5000);
    check('клик по шапке разворачивает группу — все четыре шага', true);
    await p.shot('feed-5-шаги-развёрнуто');
    // шаг Read → содержимое (первый с app.ts), затем Edit (второй) → дифф по хункам с подсветкой (хунки посчитал проектор хаба)
    await p.click('[data-live="steps"] .step', 'src/app.ts', 0);
    await p.wait(() => document.querySelector('[data-live="steps"] .step-pre') !== null, 'содержимое Read', 5000);
    check('чтение: клик по шагу разворачивает содержимое файла', /export function greet/.test(await p.text('[data-live="steps"] .step-pre')));
    await p.click('[data-live="steps"] .step', 'src/app.ts', 0); // свернуть
    await p.click('[data-live="steps"] .step', 'src/app.ts', 1);
    await p.wait(() => document.querySelector('[data-live="steps"] .diff') !== null, 'дифф правки', 5000);
    const diffInfo = await p.ev(() => { const d = document.querySelector('[data-live="steps"] .diff')!; return { lines: d.querySelectorAll('.dl').length, add: d.querySelectorAll('.dl.add').length, del: d.querySelectorAll('.dl.del').length, kw: d.querySelectorAll('.kw').length, text: d.textContent ?? '' }; });
    check('правка: клик по шагу разворачивает дифф по хункам (сервер) с подсветкой', diffInfo.add >= 3 && diffInfo.del >= 1 && diffInfo.kw >= 1 && diffInfo.lines === diffInfo.add + diffInfo.del + 1 && /punct/.test(diffInfo.text), JSON.stringify(diffInfo));
    await p.shot('feed-6-дифф');
    // шаг Bash → вывод (stdout), «Показать целиком» — у обрезанного результата (longFeed в сценарии C даёт truncation; здесь результат короткий)
    await p.click('[data-live="steps"] .step', 'npm test');
    await p.wait(() => document.querySelector('[data-live="steps"] .step-pre') !== null, 'вывод команды', 5000);
    check('команда: клик по шагу разворачивает вывод (stdout)', /12 passed/.test(await p.text('[data-live="steps"] .step-pre')));
    await p.shot('feed-7-вывод');
    // Read → содержимое, шаг Write → весь файл добавленными (счётчик +2)
    await p.click('[data-live="steps"] .step', 'src/written.ts');
    await new Promise((r) => setTimeout(r, 200));
    const writeRes = await p.ev(() => [...document.querySelectorAll('[data-live="steps"] .step')].map((s) => s.textContent ?? '').find((x) => x.includes('written.ts')) ?? '');
    check('Write в ленте — «Запись · …/written.ts · +2»', /Запись/.test(writeRes) && /\+2/.test(writeRes), writeRes);
    // размышление: Normal — строка «Размышление · N с», клик — текст
    const thinkRow = await p.ev(() => document.querySelector('.think[aria-expanded="false"]')?.textContent ?? null);
    check('Normal: размышление — свёрнутая строка', thinkRow !== null && /Размышл/.test(thinkRow), thinkRow ?? '');
    await p.click('.think[aria-expanded="false"]');
    await p.wait(() => document.querySelector('.think.open') !== null, 'размышление развёрнуто', 5000);
    await p.shot('feed-8-размышление');
    // режимы: Thinking — размышления текстом сразу; Verbose — все шаги, правки раскрыты, служебное (итог хода, решение по карточке)
    await p.click('[data-live="feed-level"]');
    await p.wait(() => document.querySelector('[aria-label="Режим ленты"]') !== null, 'меню режима', 5000);
    await p.shot('feed-9-режим-меню');
    await p.click('[aria-label="Режим ленты"] [role="menuitem"]', 'Thinking');
    await p.wait(() => document.querySelector('.feed')!.getAttribute('data-feed-level') === 'thinking', 'режим Thinking', 5000);
    const thinking = await p.ev(() => ({ open: document.querySelectorAll('.think.open').length, closed: document.querySelectorAll('.think[aria-expanded="false"]').length, notice: document.querySelectorAll('.notice').length }));
    check('Thinking: все размышления текстом, служебное скрыто', thinking.open >= 2 && thinking.closed === 0 && thinking.notice === 0, JSON.stringify(thinking));
    await p.ev(() => { (document.querySelector('.think.open') as HTMLElement).scrollIntoView({ block: 'center' }); });
    await new Promise((r) => setTimeout(r, 300));
    await p.shot('feed-10-thinking');
    await p.click('[data-live="feed-level"]');
    await p.wait(() => document.querySelector('[aria-label="Режим ленты"]') !== null, 'меню режима', 5000);
    await p.click('[aria-label="Режим ленты"] [role="menuitem"]', 'Verbose');
    await p.wait(() => document.querySelector('.feed')!.getAttribute('data-feed-level') === 'verbose', 'режим Verbose', 5000);
    const verbose = await p.ev(() => ({ notice: document.querySelectorAll('.notice').length, more: document.querySelectorAll('.moresteps').length, diffs: document.querySelectorAll('.stepw.open .diff').length }));
    check('Verbose: служебные записи (итог хода, решение по карточке), все шаги, правки раскрыты', verbose.notice >= 2 && verbose.more === 0 && verbose.diffs >= 1, JSON.stringify(verbose));
    await p.ev(() => { const n = document.querySelector('.notice'); (n as HTMLElement | null)?.scrollIntoView({ block: 'center' }); });
    await new Promise((r) => setTimeout(r, 300));
    await p.shot('feed-11-verbose');
    // режим запоминается: перезагрузка страницы — Verbose остался
    const href = await p.ev(() => location.href);
    await cdp.send('Page.navigate', { url: href }, sessionId); // чистая загрузка адреса (как закладка), не reload
    try {
      // снапшот — хвост ленты (до 50 записей): шаги и картинка старше, их догонит «Раньше» ниже
      await p.wait(() => Number(document.querySelector('.feed')?.getAttribute('data-feed-count') ?? 0) > 0, 'лента после перезагрузки', 30000);
      for (let i = 0; i < 60 && !(await p.ev(() => document.querySelector('.agent img.mdimg') !== null)); i++) {
        if (await p.ev(() => document.querySelector('[aria-label="Загрузить раньше"]') === null)) break;
        if (await p.ev(() => !/читаю/.test(document.querySelector('[aria-label="Загрузить раньше"]')?.textContent ?? ''))) await p.click('[aria-label="Загрузить раньше"]');
        await new Promise((r) => setTimeout(r, 600));
      }
      await p.wait(() => document.querySelector('.agent img.mdimg') !== null, 'картинка ответа подгружена «Раньше»', 15000);
      await p.wait(() => document.querySelector('[data-live="steps"]') !== null, 'шаги подгружены «Раньше»', 15000);
    } catch (e) {
      await p.shot('feed-dbg-после-перезагрузки');
      const info = await p.ev(() => ({ url: location.search, count: document.querySelector('.feed')?.getAttribute('data-feed-count') ?? null, head: document.querySelector('.mhead')?.textContent ?? null, body: (document.body.innerText ?? '').slice(0, 300) }));
      console.log('DBG после перезагрузки', JSON.stringify(info), 'ошибки', JSON.stringify(errors).slice(0, 500));
      throw e;
    }
    const kept = await p.ev(() => document.querySelector('.feed')?.getAttribute('data-feed-level'));
    check('режим ленты запоминается (перезагрузка страницы)', kept === 'verbose', `стал ${kept}`);
    await p.click('[data-live="feed-level"]');
    await p.wait(() => document.querySelector('[aria-label="Режим ленты"]') !== null, 'меню режима', 5000);
    await p.click('[aria-label="Режим ленты"] [role="menuitem"]', 'Normal');
    await p.wait(() => document.querySelector('.feed')!.getAttribute('data-feed-level') === 'normal', 'режим Normal', 5000);
    // компакция: запись с итогом, разворот изложения
    await p.ev(() => { (document.querySelector('.compact') as HTMLElement).scrollIntoView({ block: 'center' }); });
    const compactText = await p.text('.compact .cline');
    check('компакция — запись «Контекст сжат сам…» с цифрами', /Контекст сжат/.test(compactText) && /186K → 14,2K · минус 92% · 1:14/.test(compactText), compactText);
    await p.shot('feed-12-компакция');
    await p.click('.compact .ctoggle');
    await p.wait(() => document.querySelector('.compact .csum') !== null, 'изложение', 5000);
    check('компакция: разворот изложения (markdown)', /Primary Request/.test(await p.text('.compact .csum')));
    await p.shot('feed-13-компакция-изложение');
    // картинка в ответе — клик → лайтбокс на весь экран; Esc — закрыть
    await p.ev(() => { (document.querySelector('.agent img.mdimg') as HTMLElement).scrollIntoView({ block: 'center' }); });
    await new Promise((r) => setTimeout(r, 300));
    await p.click('.agent img.mdimg');
    await p.wait(() => document.querySelector('.lightbox img') !== null, 'лайтбокс', 5000);
    await p.shot('feed-14-лайтбокс');
    await p.key('Escape');
    await p.wait(() => document.querySelector('.lightbox') === null, 'лайтбокс закрыт', 5000);
    check('картинка ответа: клик — на весь экран (портал в body), Esc — закрыть', true);
    // реплика с картинками: счётчик от сервера (сами картинки хаб не отдаёт)
    await c2.cmd({ type: 'cmd:message.send', sessionId: sidA, text: 'с картинками', images: [PNG] });
    await p.wait(() => document.querySelector('.you .qtag.imgs') !== null, 'реплика со счётчиком картинок', 15000);
    await p.ev(() => { (document.querySelector('.you .qtag.imgs') as HTMLElement).scrollIntoView({ block: 'center' }); });
    await new Promise((r) => setTimeout(r, 300));
    await p.shot('feed-15-реплика-картинки');
    check('реплика с картинкой — счётчик «1 картинка» (картинки сервер не отдаёт)', /1 картинка/.test(await p.text('.you .qtag.imgs')));
    await p.ev(() => { const el = document.querySelector('textarea.ctext') as HTMLTextAreaElement; el.focus(); });
    await p.key('Escape');
    await new Promise((r) => setTimeout(r, 800));
    } catch (e) {
      check('фаза снимков (карточка шагов, режимы, компакция, лайтбокс, очередь)', false, String((e as Error).message).slice(0, 200));
      await p.shot('feed-dbg-фаза-снимков');
      const info = await p.ev(() => ({ count: document.querySelector('.feed')?.getAttribute('data-feed-count'), older: document.querySelector('[aria-label="Загрузить раньше"]')?.textContent ?? null, agents: document.querySelectorAll('.agent').length, steps: document.querySelectorAll('[data-live="steps"]').length, imgs: document.querySelectorAll('.agent img.mdimg').length, schema: [...document.querySelectorAll('.agent')].filter((a) => (a.textContent ?? '').includes('схема потока')).length, level: document.querySelector('.feed')?.getAttribute('data-feed-level') }));
      console.log('DBG фаза снимков', JSON.stringify(info), 'ошибки', JSON.stringify(errors).slice(0, 400));
    }
    } // !FEED_SHOT_C_ONLY
    // ── C. длинная лента: сессия «длинная» — 10 000 элементов, поток продолжается ──
    const sidB = await made('длинная лента');
    const t0 = Date.now();
    // ждать, пока хаб накопит историю: снапшот сторонним клиентом — элементов в хвосте и есть ли «раньше»
    for (;;) {
      const r = await c2.cmd({ type: 'cmd:session.subscribe', sessionId: sidB, mode: 'watch' });
      if (r['ok']) break;
      await new Promise((r) => setTimeout(r, 200));
    }
    await until('10 000 элементов в модели хаба (страницы ленты)', async () => {
      let n = 0;
      let before: string | undefined;
      for (let i = 0; i < 60; i++) {
        const r = await c2.cmd({ type: 'cmd:feed.page', sessionId: sidB, limit: 200, ...(before ? { before } : {}) });
        const d = r['data'] as { items: unknown[]; next: string | null };
        n += d.items.length;
        if (!d.next) return n >= 10_000;
        before = d.next;
      }
      return false;
    }, 180000);
    notes.push(`C история собрана в хабе за ${((Date.now() - t0) / 1000).toFixed(1)} с`);
    await cdp.send('Page.navigate', { url: `${base}/?live=${live}&view=session&id=${sidB}` }, sessionId);
    await p.wait(() => document.querySelectorAll('.fcol > *').length > 0, 'длинная лента открылась (снапшот)', 60000);
    await p.ev(async () => { await document.fonts.ready; });
    // открытие сессии — вниз (25.12, владелец: «при открытии сессии всё в начале или середине, доскролливать приходится»):
    // после открытия лента внизу и держится там, пока идёт поток (3 с, 10 с), — прокрутки человеком не было
    const atBottom = (): Promise<{ top: number; max: number; stuck: string; down: boolean }> => p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; return { top: Math.round(f.scrollTop), max: Math.round(f.scrollHeight - f.clientHeight), stuck: document.querySelector('.feedwrap')?.getAttribute('data-stuck') ?? '', down: document.querySelector('.feed-down') !== null }; });
    const feedOpen0 = await atBottom();
    check('длинная лента: после открытия — внизу (последняя запись над композером), прилипание держится, кнопки «вниз» нет', feedOpen0.stuck === '1' && Math.abs(feedOpen0.max - feedOpen0.top) < 4 && !feedOpen0.down, JSON.stringify(feedOpen0));
    await new Promise((r) => setTimeout(r, 3000));
    const feedOpen3 = await atBottom();
    check('длинная лента: через 3 с потока — всё ещё внизу (лента растёт вниз, прокрутка следует)', feedOpen3.stuck === '1' && Math.abs(feedOpen3.max - feedOpen3.top) < 4, JSON.stringify(feedOpen3));
    await new Promise((r) => setTimeout(r, 7000));
    const feedOpen10 = await atBottom();
    check('длинная лента: через 10 с — внизу', feedOpen10.stuck === '1' && Math.abs(feedOpen10.max - feedOpen10.top) < 4, JSON.stringify(feedOpen10));
    await p.shot('feed-c-открытие-внизу');
    // колесо вверх — прилипание отпущено, кнопка «вниз»; клик — снова вниз
    await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); f.scrollTop = f.scrollTop - 400; });
    await new Promise((r) => setTimeout(r, 400));
    const feedUp = await atBottom();
    check('длинная лента: прокрутка вверх — прилипание отпущено (data-stuck 0), появилась кнопка «вниз»', feedUp.stuck === '0' && feedUp.down && feedUp.top < feedUp.max, JSON.stringify(feedUp));
    await p.ev(() => { (document.querySelector('.feed-down') as HTMLElement | null)?.click(); });
    await new Promise((r) => setTimeout(r, 400));
    const feedBack = await atBottom();
    check('длинная лента: кнопка «вниз» — снова внизу, прилипание вернулось', feedBack.stuck === '1' && Math.abs(feedBack.max - feedBack.top) < 4 && !feedBack.down, JSON.stringify(feedBack));
    // дальше стенду нужна прокрутка руками (A/B, подгрузка страниц кверху): уезжаем вверх и оставляем прилипание отпущенным
    await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true })); f.scrollTop = Math.max(0, f.scrollTop - 400); });
    await new Promise((r) => setTimeout(r, 400));
    const feedUp2 = await atBottom();
    check('длинная лента: снова прокрутка вверх — прилипание отпущено (стенд дальше листает руками)', feedUp2.stuck === '0', JSON.stringify(feedUp2));
    const open0 = Date.now();
    const countItems = (): Promise<number> => p.ev(() => document.querySelectorAll('.fchunk > *').length);
    // A/B среды: та же прокрутка на короткой ленте (снапшот, до подгрузки истории) — сколько стоит кадр без длинной ленты
    const scrollOnce = async (): Promise<{ fps: number; p50: number; p95: number; max: number }> => {
      await startM(p);
      await p.evalString(`new Promise((resolve) => { const f = document.querySelector('.feed'); f.scrollTop = 0; let i = 0; const step = () => { i++; f.scrollTop = i < 120 ? i * 20 : (240 - i) * 20; if (i < 240) requestAnimationFrame(step); else resolve(1); }; requestAnimationFrame(step); })`);
      const m = await stopM(p);
      return { fps: m.frames.length / (m.ms / 1000), p50: q(m.frames, 0.5), p95: q(m.frames, 0.95), max: Math.max(0, ...m.frames) };
    };
    const short0 = await countItems();
    const ab = await scrollOnce();
    notes.push(`C A/B: прокрутка короткой ленты (${short0} блоков, та же страница, стекло off): fps ${ab.fps.toFixed(0)} · кадр p50 ${ab.p50.toFixed(1)} / p95 ${ab.p95.toFixed(1)} / max ${ab.max.toFixed(1)} мс`);
    // «всю историю» пульт подгружает страницами кверху (кнопка «Раньше» в кадре — страницы идут подряд), пока курсор не исчерпан
    await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.scrollTop = 0; });
    const growth: number[] = [await countItems()];
    for (let i = 0; i < 600; i++) {
      await p.ev(() => { const f = document.querySelector('.feed') as HTMLElement; f.scrollTop = 0; }); // человек листает кверху
      await new Promise((r) => setTimeout(r, 100));
      const m = await countItems();
      if (m !== growth.at(-1)) growth.push(m);
      if (await p.ev(() => document.querySelector('[aria-label="Загрузить раньше"]') === null)) break;
    }
    const loadMs = Date.now() - open0;
    const total = await countItems();
    notes.push(`C длинная лента: в DOM ${total} блоков (подгрузка: ${growth.slice(0, 6).join(' → ')} → … → ${growth.at(-1)}, ${growth.length} шагов), ${loadMs} мс`);
    check('вся история подгружена страницами — 10 000 элементов в модели', Number(await p.ev(() => document.querySelector('.feed')?.getAttribute('data-feed-count') ?? '0')) >= 10_000, `элементов ${await p.ev(() => document.querySelector('.feed')?.getAttribute('data-feed-count') ?? '?')}`);
    notes.push(`C модель: элементов в источнике ${await p.ev(() => (document.querySelector('.feed')?.getAttribute('data-feed-count') ?? '?'))}, чанков ${await p.ev(() => document.querySelectorAll('.fchunk').length)}, «Раньше» ещё есть: ${await p.ev(() => document.querySelector('[aria-label="Загрузить раньше"]') !== null)}`);
    // FPS при прокрутке: 240 кадров вниз по 40 px, затем вверх
    await startM(p);
    await traceAround(cdp, sessionId, 'C прокрутка 480 кадров', async () => {
    const scroll = (await p.evalString(`new Promise((resolve) => {
      const f = document.querySelector('.feed');
      f.scrollTop = 0;
      let i = 0;
      const step = () => { i++; f.scrollTop = i < 240 ? i * 40 : (480 - i) * 40; if (i < 480) requestAnimationFrame(step); else resolve(f.scrollTop); };
      requestAnimationFrame(step);
    })`)) as number;
    notes.push(`C прокрутка: scrollTop в конце ${Math.round(scroll)}`);
    }, notes);
    const scrollM = await stopM(p);
    notes.push(`C прокрутка длинной ленты (480 кадров по 40 px, вниз и вверх): ${frameReport(scrollM)}`);
    // ввод при потоке на длинной ленте: движок печатает (forever) — 20 нажатий
    const streaming = await p.ev(() => document.querySelector('.mhead .st') !== null);
    check('длинная лента: поток продолжается (ход идёт)', streaming === true);
    await startM(p);
    await p.ev(() => { const el = document.querySelector('textarea.ctext') as HTMLTextAreaElement; el.focus(); });
    const latL: number[] = [];
    for (let i = 0; i < 20; i++) { latL.push(await p.key('a', 'a')); await new Promise((r) => setTimeout(r, 90)); }
    const inputL = await stopM(p);
    const latLS = [...latL].sort((a, b) => a - b);
    const evsL = (await p.ev(() => (window as unknown as { __pm: { events: unknown[] } }).__pm.events)) as Array<{ d: number; proc: number; wait: number }>;
    const procL = evsL.map((e) => e.proc).sort((a, b) => a - b);
    const waitL = evsL.map((e) => e.wait).sort((a, b) => a - b);
    notes.push(`C ввод при потоке на длинной ленте: обработка p50 ${q(procL, 0.5).toFixed(0)} / max ${Math.max(0, ...procL).toFixed(0)} мс, ожидание начала p50 ${q(waitL, 0.5).toFixed(0)} / max ${Math.max(0, ...waitL).toFixed(0)} мс, событие → кадр p50 ${latLS[10]!.toFixed(0)} / p90 ${latLS[18]!.toFixed(0)} / max ${latLS[19]!.toFixed(0)} мс; поток: ${frameReport(inputL)}`);
    await p.shot('feed-c-длинная');
    // память: минута потока на длинной ленте, затем куча (перед — принудительная сборка мусора не звать: как в жизни)
    await startM(p);
    await new Promise((r) => setTimeout(r, 60_000));
    const minuteM = await stopM(p);
    notes.push(`C минута потока на длинной ленте: ${frameReport(minuteM)}`);
    notes.push(`C куча после минуты потока: ${await heap(cdp, sessionId)}`);
    await cdp.send('HeapProfiler.collectGarbage', {}, sessionId);
    notes.push(`C куча после сборки мусора: ${await heap(cdp, sessionId)}`);
    // остановить: Esc
    await p.ev(() => { const el = document.querySelector('textarea.ctext') as HTMLTextAreaElement; el.focus(); });
    await p.key('Escape');
    await new Promise((r) => setTimeout(r, 800));
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 400));
    c2.close();
    await cdp.send('Target.closeTarget', { targetId });
    cdp.close();
  } finally {
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  await host.close();
  rmSync(dir, { recursive: true, force: true });
}
for (const n of notes) console.log(`• ${n}`);
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
