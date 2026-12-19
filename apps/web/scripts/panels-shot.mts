// Стенд «панели в пульте» (этап 3, Э3-1): хост с подставным движком (панели — настоящие: файлы, git, порты), хаб с
// ProjectStore, dev-сервер пульта и Chromium без окна. Проект «demo» — папка с файлами и настоящим git (изменённый и
// новый файл); сессия в проекте. Сценарий: колонка открыта с «Изменения» (файл M, новый) и «Приложение» (порты хаба,
// хоста и vite — ссылка для локального хаба) → клик по файлу в «Изменения» открывает его в «Файлах» → закрыть — папка
// файла, «..» — корень, вход в папку, просмотр файла → палитра: пять живых с подписью данных (Файлы, Изменения, Приложение, Терминал, Браузер — Э3-3), три подставные с пометкой
// → подставная карточка в живой колонке с подписью в шапке → уровень 1 (старое окно) читает тот же список.
// «Недоступно по правам» — юнит-тестом (components/cards.spec.tsx): страница dev-сервера соединяется без ключа.
// Снимки — ~/.cache/tmp/perimeter-stand/panels, смотреть глазами.
//   npx tsx apps/web/scripts/panels-shot.mts      код выхода 0 — всё сошлось
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { ProjectStore, startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/panels');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown;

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
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 200)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });

/** Клиент на настоящем сокете (уровень 2 или 1 — hello без proto): проекты, сессия, панели со стороны. */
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
  async hello(level: 1 | 2 = 2): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── временные данные: хранилище проектов и файл проектов — в своей папке (как PERIMETER_PROJECTS_ROOT/FILE) ─────
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-panels-shot-'));
const store = join(dir, 'store');
const projectsFile = join(dir, 'data', 'projects.json');
mkdirSync(join(dir, 'data'), { recursive: true });

const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 10, stepMs: 250, ask: true })) } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
let pageDebug: ((why: string) => Promise<void>) | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };

try {
  const hubPort = await freePort();
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  const projects = new ProjectStore(projectsFile, { defaultRoot: store, log: (l) => console.log('  [projects]', l) });
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, projects });

  // 1. проект «demo» (пустая папка в хранилище) → файлы и настоящий git: коммит, изменённый и новый файл
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await c.hello();
  const features = (dataOf(await c.hello())['features'] as string[]) ?? [];
  check('панель в ack на hello уровня 2: panels (хост объявил)', features.includes('panels'), features.join(','));
  const made = await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' });
  check('проект «demo» создан (пустая папка под хранилищем)', made['ok'] === true, JSON.stringify(dataOf(made)).slice(0, 100));
  const demoId = String((dataOf(made)['project'] as { id: string }).id);
  const proj = join(store, 'demo');
  mkdirSync(join(proj, 'src', 'inner'), { recursive: true });
  writeFileSync(join(proj, 'README.md'), '# demo\n\nПесочный проект стенда: панели пульта читают его папку.\n\n- файлы: cmd:fs.list / cmd:fs.read\n- изменения: cmd:git.status\n');
  writeFileSync(join(proj, '.gitignore'), 'node_modules\n');
  writeFileSync(join(proj, 'logo.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
  writeFileSync(join(proj, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(proj, 'src', 'b.ts'), 'export const b = 2;\n');
  writeFileSync(join(proj, 'src', 'inner', 'deep.txt'), 'глубже некуда\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: proj, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'stand@perimeter');
  git('config', 'user.name', 'Стенд');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-qm', 'init');
  writeFileSync(join(proj, 'src', 'a.ts'), 'export const a = 10; // изменено\n');
  writeFileSync(join(proj, 'src', 'new.ts'), 'export const fresh = true;\n');
  // сессия в проекте (движок подставной: без реплики — idle)
  const opened = await c.cmd({ type: 'cmd:session.new', projectId: demoId, name: 'Панели' });
  check('сессия в проекте «demo» заведена', opened['ok'] === true, JSON.stringify(opened).slice(0, 120));
  const sid = String(dataOf(opened)['sessionId']);
  const fromHost = await c.cmd({ type: 'cmd:fs.list', sessionId: sid });
  const hostNames = ((dataOf(fromHost)['entries'] as Array<{ name: string }>) ?? []).map((e) => e.name);
  check('хост отдаёт папку сессии со стороны (cmd:fs.list): .git, src, .gitignore, logo.bin, README.md', hostNames.join(',') === '.git,src,.gitignore,logo.bin,README.md', hostNames.join(','));

  // 2. пульт открывается на сессии: колонка с «Изменения» и «Приложение»
  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  let cdp: Cdp | null = null;
  let targetId = '';
  try {
    cdp = await Cdp.connect(browser.wsUrl);
    const t = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    targetId = t.targetId;
    const s = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, s.sessionId);
    await cdp.send('Runtime.enable', {}, s.sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s.sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
    const p = new Page(cdp, s.sessionId);
    const errors: string[] = [];
    pageDebug = async (why: string) => {
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(0, 600), cards: document.querySelectorAll('[data-live="cards"] > section').length, first: document.querySelector('[data-live="cards"] > section')?.outerHTML.slice(0, 900) ?? null })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('panels-fail').catch(() => '');
      console.log(`DBG ${why}: ${JSON.stringify(info)}\nDBG console: ${errors.join(' | ').slice(0, 600)}`);
    };
    cdp.on((e) => {
      if (e.sessionId !== s.sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=session&id=${sid}` }, p.sessionId);
    await p.wait(() => document.querySelector('[data-live="cards"]') !== null && document.querySelector('[data-live="diff"] [data-status]') !== null, 'колонка карточек с «Изменения» на данных хоста', 30000);
    await p.wait(() => document.querySelectorAll('[data-live="app"] [data-port]').length > 0, '«Приложение»: порты машины', 15000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(600);
    const column = await p.ev(() => ({
      cards: [...document.querySelectorAll('[data-live="cards"] > section')].map((e) => e.getAttribute('aria-label')),
      mock: [...document.querySelectorAll('[data-live="cards"] .c-h .n')].map((e) => e.textContent),
      diff: document.querySelector('[data-live="diff"]')?.textContent ?? '',
      rows: [...document.querySelectorAll('[data-live="diff"] .frow')].map((e) => [e.getAttribute('data-status'), e.textContent]),
      ports: [...document.querySelectorAll('[data-live="app"] [data-port]')].map((e) => Number(e.getAttribute('data-port'))),
      links: [...document.querySelectorAll('[data-live="port-open"]')].map((e) => (e as HTMLAnchorElement).getAttribute('href')),
      hint: document.querySelector('[data-live="app"] .fnote:last-child')?.textContent ?? '',
    })) as { cards: string[]; mock: string[]; diff: string; rows: Array<[string, string]>; ports: number[]; links: string[]; hint: string };
    check('колонка живой сессии: «Изменения» и «Приложение» (по умолчанию), в шапках нет подписи подставных', column.cards.join(',') === 'Изменения,Приложение' && column.mock.length === 0, JSON.stringify(column.cards));
    check('«Изменения»: ветка main, src/a.ts изменён (M), src/new.ts новый (??)', /main/.test(column.diff) && column.rows.some((r) => r[0] === 'M' && /a\.ts/.test(r[1] ?? '') && /src/.test(r[1] ?? '')) && column.rows.some((r) => r[0] === '??' && /new\.ts/.test(r[1] ?? '')) && column.rows.length === 2, JSON.stringify(column.rows));
    check('«Приложение»: порты хаба, хоста и vite стенда; локальному хабу — ссылки http://127.0.0.1:<порт>', column.ports.includes(hubPort) && column.ports.includes(Number(new URL(url).port)) && column.ports.includes(5174) && column.links.includes('http://127.0.0.1:5174') && /новой вкладкой/.test(column.hint), `${column.ports.join(',')} | ${column.links.length} ссылок`);
    await p.shot('panels-1-изменения-приложение');

    // 3. клик по файлу в «Изменения» → «Файлы» открывается на файле
    await p.click('[aria-label="Изменения"] .frow', 'a.ts');
    await p.wait(() => document.querySelector('[data-live="file"]')?.getAttribute('data-file') === 'src/a.ts' && /изменено/.test(document.querySelector('[data-live="file-text"]')?.textContent ?? ''), '«Файлы»: просмотр src/a.ts из «Изменений»', 15000);
    const fileView = await p.ev(() => ({ cards: [...document.querySelectorAll('[data-live="cards"] > section')].map((e) => e.getAttribute('aria-label')), meta: document.querySelector('[data-live="file"] .fmeta')?.textContent ?? '', text: document.querySelector('[data-live="file-text"]')?.textContent ?? '' }));
    check('файл из «Изменений» открыт в «Файлах»: карточка добавилась, текст файла и размер', fileView.cards.join(',') === 'Изменения,Приложение,Файлы' && /UTF-8/.test(fileView.meta) && fileView.text === 'export const a = 10; // изменено\n', `${fileView.cards.join(',')} | ${fileView.meta}`);
    await p.shot('panels-2-просмотр-файла');

    // 4. закрыть просмотр → папка файла (src); «..» → корень; вход в папку; просмотр из списка
    await p.click('[aria-label="Файлы"] [aria-label="Закрыть просмотр"]');
    await p.wait(() => document.querySelector('[data-live="files"]')?.getAttribute('data-path') === 'src', '«Файлы»: папка src', 15000);
    const srcList = await p.ev(() => ({ crumb: [...document.querySelectorAll('[aria-label="Файлы"] .crumb-i')].map((e) => e.textContent), rows: [...document.querySelectorAll('[data-live="files"] .frow')].map((e) => [e.getAttribute('data-kind'), e.getAttribute('aria-label')]), count: document.querySelector('[data-live="files-count"]')?.textContent ?? '' })) as { crumb: string[]; rows: Array<[string, string]>; count: string };
    check('список src: крошки demo / src, «..», inner (папка), a.ts, b.ts, new.ts; счётчик', srcList.crumb.join('/') === 'demo/src' && srcList.rows[0]?.[1] === 'На уровень выше' && srcList.rows.slice(1).map((r) => r[1]).join(',') === 'папка inner,файл a.ts,файл b.ts,файл new.ts' && /4 записи/.test(srcList.count), JSON.stringify(srcList));
    await p.shot('panels-3-файлы-папка');
    await p.click('[aria-label="Файлы"] [data-live="files-up"]');
    await p.wait(() => document.querySelector('[data-live="files"]')?.getAttribute('data-path') === '' && document.querySelector('[aria-label="Файлы"] [data-live="files-up"]') === null, '«Файлы»: корень без «..»', 15000);
    const rootList = await p.ev(() => [...document.querySelectorAll('[data-live="files"] .frow')].map((e) => e.getAttribute('aria-label')));
    check('корень: .git, src, .gitignore, logo.bin, README.md — «..» нет (выше cwd хост не пустит)', rootList.join(',') === 'папка .git,папка src,файл .gitignore,файл logo.bin,файл README.md', rootList.join(','));
    await p.click('[aria-label="Файлы"] .frow', 'README.md');
    await p.wait(() => (document.querySelector('[data-live="file-text"]')?.textContent ?? '').includes('Песочный проект'), 'просмотр README.md из списка', 15000);
    await p.click('[aria-label="Файлы"] [aria-label="Закрыть просмотр"]');
    await p.wait(() => document.querySelector('[data-live="files"]')?.getAttribute('data-path') === '' && document.querySelector('[aria-label="Файлы"] .frow') !== null, 'снова корень', 15000);
    await p.click('[aria-label="Файлы"] .frow', 'logo.bin');
    await p.wait(() => /Бинарный файл/.test(document.querySelector('[aria-label="Файлы"]')?.textContent ?? ''), 'бинарный файл — пометка без текста', 15000);
    check('бинарный файл (logo.bin): пометка, без текста', (await p.ev(() => document.querySelector('[data-live="file-text"]') === null)) === true);
    await p.click('[aria-label="Файлы"] [aria-label="Закрыть просмотр"]');
    await p.wait(() => document.querySelector('[data-live="files"]')?.getAttribute('data-path') === '' && document.querySelector('[aria-label="Файлы"] .frow') !== null, 'снова корень (после logo.bin)', 15000);
    await p.click('[aria-label="Файлы"] .frow', 'src');
    await p.wait(() => document.querySelector('[data-live="files"]')?.getAttribute('data-path') === 'src' && document.querySelector('[aria-label="Файлы"] .frow') !== null, 'вход в src', 15000);
    await p.click('[aria-label="Файлы"] .frow', 'inner');
    await p.wait(() => document.querySelector('[data-live="files"]')?.getAttribute('data-path') === 'src/inner' && document.querySelector('[aria-label="Файлы"] .frow') !== null, 'вход в inner', 15000);
    await p.click('[aria-label="Файлы"] .frow', 'deep.txt');
    await p.wait(() => (document.querySelector('[data-live="file-text"]')?.textContent ?? '') === 'глубже некуда\n', 'просмотр deep.txt', 15000);
    const deepCrumb = await p.text('[aria-label="Файлы"] .cbar .back');
    check('вход в папку inner и просмотр deep.txt: «назад» с именем файла', /deep\.txt/.test(deepCrumb), deepCrumb);
    await p.shot('panels-4-файлы-глубоко');

    // 5. палитра: живые — с подписью данных, подставные — с пометкой; подставная карточка в колонке — с подписью в шапке
    await p.click('[aria-label="Файлы"] [aria-label="Закрыть просмотр"]');
    await p.wait(() => document.querySelector('[data-live="files"]') !== null, 'список после закрытия', 15000);
    await p.click('.cadd', 'Карточка');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') !== null, 'палитра');
    const pal = await p.ev(() => [...document.querySelectorAll('[aria-label="Добавить карточку"] .pi')].map((e) => [e.querySelector('b')?.textContent, e.querySelector('span')?.textContent, e.getAttribute('data-live')])) as Array<[string, string, string | null]>;
    check('палитра: Файлы/Изменения/Приложение/Терминал/Браузер — подписи данных (Браузер — живая с Э3-3), Задачи/Контекст/Журнал — «подставные данные»', pal.filter((x) => x[2] === 'palette-mock').length === 3 && pal.filter((x) => x[2] === null).length === 5 && pal.some((x) => x[0] === 'Браузер' && x[1] === 'браузер на сервере' && x[2] === null) && pal.every((x) => (x[2] === 'palette-mock') === (x[1] === 'подставные данные')), JSON.stringify(pal));
    await p.shot('panels-5-палитра');
    await p.click('[aria-label="Добавить карточку"] .pi', 'Контекст');
    await p.wait(() => document.querySelector('[aria-label="Карточки"] > section[aria-label="Контекст"]') !== null, 'подставная карточка добавлена', 10000);
    // палитра закрывается (она перекрывает нижние карточки — клик по «×» попадал в её пункт «Журнал»)
    await p.click('.cadd', 'Карточка');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') === null, 'палитра закрыта', 10000);
    const spark = await p.ev(() => document.querySelector('[aria-label="Карточки"] > section[aria-label="Контекст"] .c-h')?.textContent ?? '');
    check('подставная карточка в живой колонке: подпись «подставные данные» в шапке', /Контекст/.test(spark) && /подставные данные/.test(spark), spark);
    // колонка прокручивается: карточка «Контекст» за нижним краем — после прокрутки видна
    await p.ev(() => { const col = document.querySelector('[data-live="cards"]'); if (col) col.scrollTop = col.scrollHeight; });
    await sleep(400);
    await p.shot('panels-6-подставная-карточка');
    const scrolled = await p.ev(() => { const col = document.querySelector('[data-live="cards"]') as HTMLElement | null; return col ? col.scrollTop > 0 : false; });
    check('колонка живых карточек прокручивается (карточек больше, чем влезает)', scrolled);
    await p.click('[aria-label="Карточки"] > section[aria-label="Контекст"] .xb');
    await p.wait(() => document.querySelector('[aria-label="Карточки"] > section[aria-label="Контекст"]') === null, 'подставная карточка убрана', 10000);
    check('подставная карточка убирается «×» как любые другие', (await p.ev(() => [...document.querySelectorAll('[aria-label="Карточки"] > section')].map((e) => e.getAttribute('aria-label')))).join(',') === 'Изменения,Приложение,Файлы');
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));
  } catch (e) {
    if (pageDebug) await pageDebug(String((e as Error).message)).catch(() => undefined);
    throw e;
  } finally {
    if (cdp) { try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* уже */ } cdp.close(); }
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }

  // 6. уровень 1 (старое окно): тот же список и статус — через тот же хаб
  const old = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const hello1 = await old.hello(1);
  const oldList = await old.cmd({ type: 'cmd:fs.list', sessionId: sid, path: 'src' });
  const oldGit = await old.cmd({ type: 'cmd:git.status', sessionId: sid });
  const oldNames = ((dataOf(oldList)['entries'] as Array<{ name: string }>) ?? []).map((e) => e.name);
  check('уровень 1 (старое окно): panels в ack на hello; cmd:fs.list src и cmd:git.status — та же форма, что уровню 2', (dataOf(hello1)['features'] as string[])?.includes('panels') === true && oldNames.join(',') === 'inner,a.ts,b.ts,new.ts' && (dataOf(oldGit)['files'] as unknown[]).length === 2, `${oldNames.join(',')} | ${JSON.stringify(dataOf(oldGit)['files']).slice(0, 120)}`);
  const stats = await old.cmd({ type: 'cmd:sys.stats' });
  check('cmd:sys.stats уровня 1: load1, cores, memTotal, memFree, uptimeSec, diskFree', stats['ok'] === true && ['cores', 'diskFree', 'load1', 'memFree', 'memTotal', 'uptimeSec'].every((k) => k in dataOf(stats)), Object.keys(dataOf(stats)).join(','));
  old.close();
  c.close();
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
