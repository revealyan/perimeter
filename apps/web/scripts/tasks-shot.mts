// Стенд «задачи сессии» (этап 3, Э3-7b): настоящий хаб, хост с подставным движком — фабрика идёт путём host-main.ts
// (claudeLaunch: TaskCreate/TaskUpdate/TaskList/TaskGet в allowedTools — стенд это проверяет), движок — генератор
// сообщений SDK, как их даёт настоящий Claude Code (tool_use / tool_result). Сценарий: реплика «план» → TaskCreate ×4 и
// TaskUpdate ×3 (две сделаны, одна в работе) → карточка «Задачи» с группами и прогрессом «2 из 4» → ход продолжается →
// статусы обновились («3 из 4») → палитра (живая «Задачи · план сессии») → телефон «Ещё → Задачи» (тот же план) → сессия
// без плана — «Задач нет — агент ещё не составлял план» → телефон без сессии — подсказка. Снимки —
// ~/.cache/tmp/perimeter-stand/tasks, смотреть глазами.
//   npx tsx apps/web/scripts/tasks-shot.mts      код выхода 0 — всё сошлось
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { claudeLaunch, startEngineHost, TASK_TOOLS, type EngineHost } from '../../../packages/engine-host/src/index.js';
import type { SdkSessionOptions } from '../../../packages/engine/src/index.js';
import { fakeQuery, newIo, sleep, userText, type FakeIo } from '../../../packages/engine-host/src/testkit.js';
import type { SdkMsg } from '../../../packages/engine/src/session/types.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/tasks');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown;

/* ─── подставной движок: по словам реплики — свой ход (сообщения SDK, как у настоящего Claude Code) ─── */
const msg = (): string => `m-${randomBytes(4).toString('hex')}`;
const t = (text: string): SdkMsg => ({ type: 'assistant', message: { id: msg(), content: [{ type: 'text', text }] } }) as unknown as SdkMsg;
const call = (id: string, name: string, input: unknown): SdkMsg => ({ type: 'assistant', message: { id: msg(), content: [{ type: 'tool_use', id, name, input }] } }) as unknown as SdkMsg;
/** tool_result: content — как в SDK; tool_use_result — структурированный результат (его читает проектор). */
const done = (toolUseId: string, structured: unknown, content: unknown = [{ type: 'text', text: JSON.stringify(structured) }]): SdkMsg =>
  ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] }, tool_use_result: structured }) as unknown as SdkMsg;
const initMsg = (): SdkMsg => ({ type: 'system', subtype: 'init', tools: ['Bash', 'Read', 'Edit', ...TASK_TOOLS], mcp_servers: [], model: 'claude-fake', permissionMode: 'default' }) as unknown as SdkMsg;
const result = (text: string): SdkMsg => ({ type: 'result', subtype: 'success', result: text, num_turns: 1, duration_ms: 1200, total_cost_usd: 0.04 } as unknown as SdkMsg);

/** План стенда: четыре задачи, как их составил бы агент для «пересборки клиента». */
const TASKS = [
  { id: '1', subject: 'Найти причину в RightRail', activeForm: 'Ищу причину в RightRail' },
  { id: '2', subject: 'Правка и тесты', activeForm: 'Правлю и гоню тесты' },
  { id: '3', subject: 'Пересборка клиента', activeForm: 'Пересобираю клиент' },
  { id: '4', subject: 'Снимок стенда', activeForm: 'Делаю снимок стенда' },
];
async function* createTasks(io: FakeIo, from: number, to: number): AsyncGenerator<SdkMsg> {
  for (let i = from; i < to; i++) {
    const task = TASKS[i]!;
    yield call(`tu-create-${i}`, 'TaskCreate', { subject: task.subject, description: `Шаг ${i + 1} плана пересборки`, activeForm: task.activeForm });
    await sleep(120);
    yield done(`tu-create-${i}`, { task: { id: task.id, subject: task.subject, status: 'pending' } });
    await sleep(60);
  }
}
async function* updateTask(io: FakeIo, n: number, status: 'completed' | 'in_progress'): AsyncGenerator<SdkMsg> {
  yield call(`tu-update-${n}-${status}`, 'TaskUpdate', { taskId: String(n), status });
  await sleep(120);
  yield done(`tu-update-${n}-${status}`, { success: true, taskId: String(n), updatedFields: ['status'] });
  await sleep(60);
}

/** Ход «план»: текст, четыре создания, три правки (1 и 2 — сделаны, 3 — в работе), итог. */
async function* planTurn(io: FakeIo): AsyncGenerator<SdkMsg> {
  yield t('Составлю план пересборки: четыре задачи, начну с причины в RightRail.');
  await sleep(200);
  yield* createTasks(io, 0, 4);
  yield* updateTask(io, 1, 'completed');
  yield* updateTask(io, 2, 'completed');
  yield* updateTask(io, 3, 'in_progress');
  yield result('план составлен');
}
/** Ход «дальше»: третья сделана, четвёртая в работе. */
async function* nextTurn(io: FakeIo): AsyncGenerator<SdkMsg> {
  yield t('Пересборка прошла — закрываю третью задачу и перехожу к снимку стенда.');
  await sleep(200);
  yield* updateTask(io, 3, 'completed');
  yield* updateTask(io, 4, 'in_progress');
  yield result('продолжаю');
}
/** Ход без плана: просто ответ. */
async function* plainTurn(io: FakeIo): AsyncGenerator<SdkMsg> {
  yield t('Посмотрел — тут без плана: одна правка, делаю сразу.');
  await sleep(300);
  yield result('готово');
}

let inited = false;
async function* script(io: FakeIo): AsyncGenerator<SdkMsg> {
  let n = 0;
  for (;;) {
    while (io.received.length <= n) { if (io.closed) return; await sleep(5); }
    const text = userText(io.received[n]!);
    n++;
    if (!inited) { inited = true; yield initMsg(); }
    if (/^план/.test(text)) { yield* planTurn(io); continue; }
    if (/^дальше/.test(text)) { yield* nextTurn(io); continue; }
    yield* plainTurn(io);
  }
}

/* ─── стенд ─── */
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-tasks-shot-'));
const token = randomBytes(8).toString('hex');
/** Фабрика хоста — как в host-main.ts (launch → sdkFactory), только запрос — подставной: стенд видит allowedTools. */
const launch = claudeLaunch({ envOf: () => ({}) });
const launches: SdkSessionOptions[] = [];
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: (seed) => { const o = launch(seed, false); launches.push(o); return fakeQuery(newIo(), script); } } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };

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
  async click(sel: string, text?: string): Promise<void> {
    const pt = await this.ev((s: string, t: string | null) => {
      const els = [...document.querySelectorAll(s)].filter((e) => t === null || (e.textContent ?? '').includes(t));
      const el = els[0] as HTMLElement | undefined;
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel, text ?? null) as { x: number; y: number } | null;
    if (!pt) throw new Error(`нет элемента ${sel}${text ? ` с текстом «${text}»` : ''}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  /** Ввод в композер (textarea) и в поле поиска (input): фокус — как у человека, текст — сразу. */
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLTextAreaElement | HTMLInputElement | null; if (!el) return false; el.focus(); el.select(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 300));
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 200)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });

try {
  const hubPort = await freePort();
  hub = await startHub({ port: hubPort, feedsDir: dir, version: 't', engine: { url, token }, devOrigins: true });
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  let cdp: Cdp | null = null;
  const targets: string[] = [];
  try {
    cdp = await Cdp.connect(browser.wsUrl);
    const errors: string[] = [];
    const attach = async (w: number, h: number, mobile: boolean): Promise<Page> => {
      const t = (await cdp!.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      targets.push(t.targetId);
      const s = (await cdp!.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as { sessionId: string };
      await cdp!.send('Page.enable', {}, s.sessionId);
      await cdp!.send('Runtime.enable', {}, s.sessionId);
      if (mobile) {
        await cdp!.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } }, s.sessionId);
        await cdp!.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s.sessionId);
        await cdp!.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', acceptLanguage: 'ru-RU,ru;q=0.9', platform: 'iPhone' }, s.sessionId);
      } else {
        await cdp!.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, s.sessionId);
      }
      await cdp!.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
      const p = new Page(cdp!, s.sessionId);
      cdp!.on((e) => {
        if (e.sessionId !== s.sessionId) return;
        const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
        if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
        if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
      });
      return p;
    };
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    const base = 'http://127.0.0.1:5174';
    const p = await attach(1440, 900, false);
    const sidOf = (): Promise<string> => p.ev(() => new URLSearchParams(location.search).get('id') ?? '');
    const calm = (pp: Page): InPage => () => document.querySelector('.mhead .st') === null;
    const tasks = (pp: Page): Promise<{ state: string | null; done: string | null; total: string | null; groups: string[]; text: string; rows: number }> => pp.ev(() => {
      const card = document.querySelector('[data-live="tasks"]');
      return { state: card?.getAttribute('data-state') ?? null, done: card?.getAttribute('data-done') ?? null, total: card?.getAttribute('data-total') ?? null, groups: [...(card?.querySelectorAll('[data-group]') ?? [])].map((g) => `${g.getAttribute('data-group')}:${g.querySelector('.tg')?.textContent ?? ''}`), text: card?.textContent ?? '', rows: card?.querySelectorAll('.trow').length ?? 0 };
    });

    // 0. окно: пустой пульт, карточек нет (сессий нет)
    // view=new — экран «новая сессия» (без view пульт открыл бы первую сессию списка, когда она есть)
    await cdp.send('Page.navigate', { url: `${base}/?live=${live}&view=new` }, p.sessionId);
    await p.wait(() => !!document.querySelector('.win') && document.querySelectorAll('textarea').length > 0, 'пульт смонтирован', 60000);
    await p.ev(async () => { await document.fonts.ready; });
    await p.wait(() => { const t = document.querySelector('[data-live="server"]')?.textContent ?? ''; return /на связи/.test(t) && /сесси/.test(t); }, 'хаб на связи, список сессий получен', 30000);

    // 1. реплика «план»: новая сессия, ход составил план → карточка «Задачи» (в наборе по умолчанию) с группами и прогрессом
    await p.type('textarea.ctext', 'план: пересобери клиент по четырём шагам');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('.mhead .st') !== null, 'идёт ход', 20000);
    await p.wait(calm(p), 'ход закончился', 60000);
    await p.wait(() => document.querySelector('[data-live="tasks"]')?.getAttribute('data-state') === 'plan', 'карточка «Задачи» с планом', 15000);
    const sid = await sidOf();
    const plan1 = await tasks(p);
    check('реплика «план» → карточка «Задачи» живая: группы «Сделано · 2», «В работе · 1», «Дальше · 1», прогресс «2 из 4», строки-задачи', plan1.state === 'plan' && plan1.done === '2' && plan1.total === '4' && JSON.stringify(plan1.groups) === JSON.stringify(['done:Сделано2', 'doing:В работе1', 'next:Дальше1']) && plan1.rows === 4 && /Пересобираю клиент/.test(plan1.text) && /Найти причину в RightRail/.test(plan1.text), JSON.stringify(plan1));
    check('карточка «Задачи» — в наборе по умолчанию живой сессии, после «Изменения» и «Приложения»; прогресс плана — в шапке («2 из 4»)', await p.ev(() => JSON.stringify([...document.querySelectorAll('aside[aria-label="Карточки"] > section')].map((s) => s.getAttribute('aria-label'))) === JSON.stringify(['Изменения', 'Приложение', 'Задачи'])) && await p.text('section[aria-label="Задачи"] .c-h .n') === '2 из 4');
    // в ленте — одна группа шагов (Normal: три строки + «ещё 4 · развернуть»); развёрнутая — семь шагов «Задача · тема · создана | готово | в работе»
    const group0 = await p.ev(() => { const g = document.querySelector('[data-live="steps"]'); return { count: g?.getAttribute('data-count') ?? null, rows: g?.querySelectorAll('.step').length ?? 0, more: g?.querySelector('.moresteps')?.textContent ?? null }; });
    await p.click('[data-live="steps"] .sh');
    await p.wait(() => document.querySelectorAll('[data-live="steps"] .step').length === 7, 'группа шагов развёрнута', 5000);
    const feedSteps = await p.ev(() => [...document.querySelectorAll('[data-live="steps"] .step')].map((s) => s.textContent ?? '')) as string[];
    check('лента: вызовы Task* — группа шагов (Normal: 3 строки + «ещё 4»), развёрнутая — «Задача · <тема> · создана ×4 | готово ×2 | в работе ×1»', group0.count === '7' && group0.rows === 3 && /ещё 4/.test(group0.more ?? '') && feedSteps.filter((x) => /^Задача.+создана$/.test(x)).length === 4 && feedSteps.filter((x) => /#\dготово$/.test(x)).length === 2 && feedSteps.filter((x) => /#\dв работе$/.test(x)).length === 1, JSON.stringify({ group0, feedSteps }).slice(0, 400));
    await p.click('[data-live="steps"] .sh'); // свернуть обратно — снимок как в Normal
    // колонка карточек выше окна: промотать её вниз — карточка «Задачи» целиком в кадре
    await p.ev(() => { const col = document.querySelector('aside[aria-label="Карточки"]') as HTMLElement; col.scrollTop = col.scrollHeight; });
    await sleep(500);
    await p.shot('tasks-1-план');
    // хост поднял Claude-сессию с инструментами задач: фабрика (путь host-main) видит allowedTools
    check('хост: Claude-сессия поднята с allowedTools = TaskCreate/TaskUpdate/TaskList/TaskGet (claudeLaunch, как host-main.ts)', launches.length >= 1 && JSON.stringify(launches[0]!.allowedTools) === JSON.stringify([...TASK_TOOLS]) && launches[0]!.cwd !== undefined, JSON.stringify(launches.map((l) => l.allowedTools)));

    // 2. ход продолжается: «дальше» → третья сделана, четвёртая в работе → статусы в карточке обновились сами
    await p.type('textarea.ctext', 'дальше: закрой третью и начни снимок');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('.mhead .st') !== null, 'идёт второй ход', 20000);
    await p.wait(() => document.querySelector('[data-live="tasks"]')?.getAttribute('data-done') === '3', 'карточка обновилась по ходу', 60000);
    await p.wait(calm(p), 'второй ход закончился', 60000);
    const plan2 = await tasks(p);
    check('ход продолжается → статусы обновились по ленте: «3 из 4», «Сделано · 3», «В работе · 1» (четвёртая), «Дальше» ушло', plan2.done === '3' && plan2.total === '4' && JSON.stringify(plan2.groups) === JSON.stringify(['done:Сделано3', 'doing:В работе1']) && /Делаю снимок стенда/.test(plan2.text), JSON.stringify(plan2));
    await p.ev(() => { const col = document.querySelector('aside[aria-label="Карточки"]') as HTMLElement; col.scrollTop = col.scrollHeight; });
    await sleep(400);
    await p.shot('tasks-2-обновилось');

    // 3. палитра: «Задачи — план сессии» живая (без пометки подставных); убрать и вернуть карточку
    await p.click('button.cadd');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') !== null, 'палитра открыта', 5000);
    const palette = await p.ev(() => [...document.querySelectorAll('[aria-label="Добавить карточку"] .pi')].map((b) => ({ text: b.textContent ?? '', mock: b.hasAttribute('data-live') }))) as Array<{ text: string; mock: boolean }>;
    check('палитра: «Задачи · план сессии» — живая (без пометки подставных); подставные — только «Контекст» и «Журнал»', palette.some((x) => x.text === 'Задачиплан сессии' && !x.mock) && palette.filter((x) => x.mock).length === 2, JSON.stringify(palette));
    await p.shot('tasks-3-палитра');
    await p.click('button.cadd');
    await p.click('aside[aria-label="Карточки"] section[aria-label="Задачи"] .xb');
    await p.wait(() => document.querySelector('aside[aria-label="Карточки"] section[aria-label="Задачи"]') === null, 'карточка убрана', 5000);
    await p.click('button.cadd');
    await p.click('[aria-label="Добавить карточку"] .pi', 'Задачи');
    await p.wait(() => document.querySelector('[data-live="tasks"]')?.getAttribute('data-done') === '3', 'карточка вернулась из палитры с тем же планом', 5000);
    check('карточку можно убрать и вернуть из палитры — план на месте', true);
    await p.click('button.cadd');

    // 4. сессия без плана: новая реплика без слова «план» → «Задач нет — агент ещё не составлял план»
    await cdp.send('Page.navigate', { url: `${base}/?live=${live}&view=new` }, p.sessionId);
    await p.wait(() => !!document.querySelector('.win') && document.querySelectorAll('textarea').length > 0, 'пульт смонтирован (2)', 60000);
    await p.wait(() => { const t = document.querySelector('[data-live="server"]')?.textContent ?? ''; return /на связи/.test(t); }, 'хаб на связи (2)', 30000);
    await p.type('textarea.ctext', 'просто ответь без плана');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('.mhead .st') !== null, 'идёт ход без плана', 20000);
    await p.wait(calm(p), 'ход без плана закончился', 60000);
    await p.wait(() => document.querySelector('[data-live="tasks"]')?.getAttribute('data-state') === 'empty', 'карточка «Задачи» пустая', 15000);
    const empty = await tasks(p);
    check('сессия без плана: «Задач нет — агент ещё не составлял план» — словами, групп нет', empty.state === 'empty' && empty.rows === 0 && /Задач нет — агент ещё не составлял план/.test(empty.text), JSON.stringify(empty));
    await p.ev(() => { const col = document.querySelector('aside[aria-label="Карточки"]') as HTMLElement; col.scrollTop = col.scrollHeight; });
    await sleep(400);
    await p.shot('tasks-4-пусто');

    // 5. телефон: «Ещё → Задачи» — план той же сессии по адресу и по клику; без сессии — подсказка
    const phone = await attach(390, 844, true);
    await cdp.send('Page.navigate', { url: `${base}/?live=${live}&ptab=m&view=session&id=${sid}` }, phone.sessionId);
    await phone.wait(() => document.querySelector('[data-live="more-tasks"]') !== null, 'телефон: «Ещё»', 60000);
    await phone.ev(async () => { await document.fonts.ready; });
    await sleep(500);
    const more = await phone.ev(() => ({ item: document.querySelector('[data-live="more-tasks"]')?.textContent ?? '', progress: document.querySelector('[data-live="more-tasks-progress"]')?.textContent ?? null, pill: document.querySelector('[data-live="more-tasks"] .pill') !== null }));
    check('телефон, «Ещё»: пункт «Задачи» с прогрессом плана открытой сессии («3 из 4»), без пилюли доски', more.progress === '3 из 4' && more.pill === false && /Задачи/.test(more.item), JSON.stringify(more));
    await phone.shot('tasks-5-телефон-ещё');
    await phone.click('[data-live="more-tasks"]');
    await phone.wait(() => document.querySelector('[data-live="phone-tasks-screen"]')?.getAttribute('data-has-session') === '1', 'телефон: экран плана', 10000);
    await phone.wait(() => document.querySelector('[data-live="phone-tasks-screen"] [data-live="tasks"]')?.getAttribute('data-done') === '3', 'телефон: план 3 из 4', 15000);
    const ph = await phone.ev(() => ({ head: document.querySelector('.phead')?.textContent ?? '', heads: document.querySelectorAll('.phead').length, groups: [...document.querySelectorAll('[data-live="phone-tasks-screen"] [data-group]')].map((g) => `${g.getAttribute('data-group')}:${g.querySelectorAll('.trow').length}`), rows: document.querySelectorAll('[data-live="phone-tasks-screen"] .trow').length, text: document.querySelector('[data-live="phone-tasks-screen"]')?.textContent ?? '' }));
    check('телефон, «Ещё → Задачи»: тот же план — один заголовок «Задачи» с именем сессии и «3 из 4», группы «Сделано · 3 / В работе · 1», строки задач', ph.heads === 1 && /Задачи/.test(ph.head) && /3 из 4/.test(ph.head) && JSON.stringify(ph.groups) === JSON.stringify(['done:3', 'doing:1']) && ph.rows === 4 && /Делаю снимок стенда/.test(ph.text), JSON.stringify(ph));
    await sleep(400);
    await phone.shot('tasks-6-телефон-план');
    // по адресу — сразу экран
    await cdp.send('Page.navigate', { url: `${base}/?live=${live}&ptab=m&pscreen=tasks&view=session&id=${sid}` }, phone.sessionId);
    await phone.wait(() => document.querySelector('[data-live="phone-tasks-screen"] [data-live="tasks"]')?.getAttribute('data-done') === '3', 'телефон: ?pscreen=tasks открывает план сразу', 60000);
    check('телефон: адрес ?pscreen=tasks открывает план сразу (закладка, стенд)', true);
    // без сессии (view=new: последней открытой нет) — подсказка
    await cdp.send('Page.navigate', { url: `${base}/?live=${live}&ptab=m&pscreen=tasks&view=new` }, phone.sessionId);
    await phone.wait(() => document.querySelector('[data-live="phone-tasks-screen"]')?.getAttribute('data-has-session') === '0', 'телефон: план без сессии', 60000);
    check('телефон без открытой сессии: «Откройте сессию — её план покажется здесь» словами', /Откройте сессию/.test(await phone.text('[data-live="phone-tasks-screen"]')));
    await phone.shot('tasks-7-телефон-без-сессии');
    check('ошибок в консоли страниц нет', errors.length === 0, errors.join(' | ').slice(0, 400));
  } finally {
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
    for (const t of targets) { try { await cdp?.send('Target.closeTarget', { targetId: t }); } catch { /* уже закрыт */ } }
    cdp?.close();
  }
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  await host.close();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
