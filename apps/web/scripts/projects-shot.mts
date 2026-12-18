// Стенд «проекты в пульте» (этап 2, Э2-5): настоящий хаб с ProjectStore (временные хранилище проектов и файл — те же,
// что PERIMETER_PROJECTS_ROOT / PERIMETER_PROJECTS_FILE у hub-main), хост с подставным движком, dev-сервер пульта и
// Chromium без окна. Сценарий: пульт открывается РАНЬШЕ хаба (Э2-3: webview раньше туннеля/хаба — подставной сессии из
// мока быть не должно, список придёт сам) → хаб поднят → «Проекты» из подсказки → проект «demo» через диалог → папка на
// диске → повтор «demo» → PROJECT_EXISTS словами → разворот строки → новая сессия с выбором «demo» → реплика → карточка
// разрешения → «Разрешить» → ответ; у сводки сессии projectId = demo → сайдбар с группой «demo» → телефон: новая сессия
// с выбором проекта → перезапуск хаба: пока пульт не подключён, второй клиент создаёт «extra» — пульт перечитал список
// сам. Снимки — ~/.cache/tmp/perimeter-stand/projects, смотреть глазами.
//   npx tsx apps/web/scripts/projects-shot.mts      код выхода 0 — всё сошлось
import { execSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/projects');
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
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLTextAreaElement | HTMLInputElement | null; if (!el) return false; el.focus(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 300));
    const value = await this.ev((q: string) => (document.querySelector(q) as HTMLTextAreaElement | HTMLInputElement | null)?.value ?? null, sel);
    if (value !== text) throw new Error(`текст не лёг в ${sel}: ${JSON.stringify(value)}`);
  }
  /** Нативный select — как выбирает человек: значение + change (React слушает change). */
  async select(sel: string, value: string): Promise<void> {
    const ok = await this.ev((q: string, v: string) => {
      const el = document.querySelector(q) as HTMLSelectElement | null;
      if (!el) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value === v;
    }, sel, value);
    if (!ok) throw new Error(`не выбралось ${value} в ${sel}`);
    await new Promise((r) => setTimeout(r, 300));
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

/** Клиент уровня 2 на настоящем сокете — смотреть на хаб со стороны (сводки, создание проекта мимо пульта). */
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
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── временные данные: хранилище проектов и файл проектов — в своей папке (как PERIMETER_PROJECTS_ROOT/FILE) ─────
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-projects-shot-'));
const store = join(dir, 'store');
const projectsFile = join(dir, 'data', 'projects.json');
mkdirSync(join(dir, 'data'), { recursive: true });

const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 10, stepMs: 250, ask: true })) } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
const upHub = async (port: number): Promise<HubWithHost> => {
  // ProjectStore тот же, что у hub-main (файл + корень); между перезапусками — тот же файл и хранилище
  const projects = new ProjectStore(projectsFile, { defaultRoot: store, log: (l) => console.log('  [projects]', l) });
  return startHub({ port, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, projects });
};

try {
  const hubPort = await freePort();
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  let cdp: Cdp | null = null;
  let targetId = '';
  let phoneTargetId = '';
  try {
    cdp = await Cdp.connect(browser.wsUrl);
    const attach = async (w: number, h: number, mobile: boolean): Promise<{ p: Page; id: string }> => {
      const t = (await cdp!.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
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
      return { p: new Page(cdp!, s.sessionId), id: t.targetId };
    };
    const errors: string[] = [];
    const watch = (p: Page): void => {
      // события консоли — по sessionId страницы
      const sid = p.sessionId;
      cdp!.on((e) => {
        if (e.sessionId !== sid) return;
        const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
        if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
        if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
      });
    };
    const { p, id } = await attach(1440, 900, false);
    targetId = id;
    watch(p);
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);

    // 1. пульт раньше хаба: по умолчанию адрес ?view=session&id=redesign — подставной ленты из мока быть не должно,
    //    вместо неё «новая сессия» с карточкой сервера и подсказкой «проектов нет»; никаких подставных сессий в сайдбаре
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}` }, p.sessionId);
    await p.wait(() => document.querySelector('.win') !== null && document.querySelector('[data-live="server"]') !== null, 'пульт смонтирован: «новая сессия» вместо подставной сессии');
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(800);
    const early = await p.ev(() => ({
      // строки сайдбара, кроме честной подсказки «Сессий пока нет»
      rows: [...document.querySelectorAll('.side .srow')].filter((e) => e.getAttribute('data-live') !== 'no-sessions').map((e) => e.textContent ?? ''), feed: document.querySelectorAll('.you, .agent, .perm').length,
      project: document.querySelector('[data-live="project"]')?.getAttribute('data-count'), link: document.querySelector('[data-live="projects-link"]') !== null,
      card: document.querySelector('[data-live="server"]')?.textContent ?? '', h1: document.querySelector('.empty h1')?.textContent ?? '', url: location.search,
    }));
    check('пульт открыт раньше хаба: подставной сессии и ленты из мока нет — «Новая сессия», сайдбар без подставных строк; адрес закладки не тронут', early.rows.length === 0 && early.feed === 0 && early.h1 === 'Новая сессия' && early.url.includes('live=') && !early.url.includes('view='), JSON.stringify(early).slice(0, 200));
    check('хаба нет: карточка сервера честно «подключаемся…», а не «на связи»', /подключаемся/.test(early.card) && !/на связи/.test(early.card), early.card.replace(/\s+/g, ' ').slice(0, 80));
    check('проектов нет (хаба нет): подсказка со ссылкой на «Проекты»', early.project === '0' && early.link === true, `count=${early.project} link=${early.link}`);
    await p.shot('projects-1-раньше-хаба');

    // 2. хаб поднят — пульт переподключается сам (клиент: 0,5 → 8 с), список перечитан, карточка сервера «на связи»
    hub = await upHub(hubPort);
    await p.wait(() => document.querySelector('[data-live="server"]')?.textContent?.includes('на связи') === true, 'карточка сервера «на связи»', 30_000);
    const side = await p.ev(() => document.querySelector('[data-live="server"]')?.textContent ?? '');
    check('хаб поднялся после пульта: пульт сам подключился и перечитал список (на связи, 0 сессий)', /на связи/.test(side) && /0 сессий/.test(side), side.replace(/\s+/g, ' ').slice(0, 120));
    await p.shot('projects-2-подключился');

    // 3. «Проекты» из подсказки → экран: пусто; «Добавить проект» → диалог: имя «demo» → превью «создам» → создан, папка на диске
    await p.click('[data-live="projects-link"]');
    await p.wait(() => document.querySelector('[data-live="projects"]') !== null && document.querySelector('[data-live="no-projects"]') !== null, 'экран «Проекты»: пока пусто');
    await p.wait(() => document.querySelector('.set .mono') !== null && (document.querySelector('.set .mono')?.textContent ?? '').includes('store'), 'хранилище из обзора', 20_000);
    await p.shot('projects-3-проекты-пусто');
    await p.click('[data-live="add-project"]');
    await p.wait(() => document.querySelector('[data-live="project-dialog"]') !== null, 'диалог «Добавить проект»');
    await p.type('[aria-label="Название проекта"]', 'demo');
    await p.wait(() => document.querySelector('[data-live="plan"]')?.getAttribute('data-plan') === 'create', 'превью: папки нет — создам');
    const planText = await p.text('[data-live="plan"]');
    check('диалог: превью из cmd:project.inspect — путь под хранилищем, «папки нет — создам»', planText.includes(join(store, 'demo')) && /создам/.test(planText), planText.slice(0, 100));
    await p.shot('projects-4-диалог');
    await p.click('[data-live="create-project"]');
    await p.wait(() => document.querySelector('[data-live="project-dialog"]') === null && document.querySelector('[data-project][data-exists="true"]') !== null, 'проект в таблице, папка есть', 20_000);
    check('проект «demo» создан через пульт: строка в таблице (папка есть), папка на диске', existsSync(join(store, 'demo')) && statSync(join(store, 'demo')).isDirectory());
    const toast = await p.text('.toast');
    check('тост: проект создан, путь', /создан/.test(toast) && toast.includes('demo'), toast.slice(0, 100));
    const fileRaw = JSON.parse(await (await import('node:fs/promises')).readFile(projectsFile, 'utf8')) as { projects: Array<{ name: string; path: string }> };
    check('файл проектов (PERIMETER_PROJECTS_FILE стенда): запись demo с путём <хранилище>/demo', fileRaw.projects.length === 1 && fileRaw.projects[0]?.name === 'demo' && fileRaw.projects[0]?.path === join(store, 'demo'));
    await sleep(500);
    await p.shot('projects-5-проекты-список');
    const demoId = await p.ev(() => document.querySelector('[data-project]')?.getAttribute('data-project') ?? '') as string;

    // 4. повтор «demo» → PROJECT_EXISTS словами, форма остаётся
    await p.click('[data-live="add-project"]');
    await p.wait(() => document.querySelector('[data-live="project-dialog"]') !== null, 'диалог снова');
    await p.type('[aria-label="Название проекта"]', 'demo');
    await p.wait(() => ['create', 'connect', 'clone', 'conflict'].includes(document.querySelector('[data-live="plan"]')?.getAttribute('data-plan') ?? ''), 'превью по повторному имени', 15_000);
    await sleep(600);
    const canClick = await p.ev(() => { const b = document.querySelector('[data-live="create-project"]') as HTMLButtonElement | null; return b ? !b.disabled : false; });
    if (canClick) await p.click('[data-live="create-project"]');
    await p.wait(() => document.querySelector('[data-live="project-dialog"] [role="alert"]') !== null, 'ошибка PROJECT_EXISTS в форме', 20_000);
    const err = await p.text('[data-live="project-dialog"] [role="alert"]');
    check('повтор имени: PROJECT_EXISTS словами в форме, диалог остаётся, проектов по-прежнему один', /уже есть/.test(err) && /другое имя/.test(err) && (await p.ev(() => document.querySelectorAll('[data-project]').length)) === 1, err.slice(0, 120));
    await p.shot('projects-6-ошибка-exists');
    await p.click('[data-live="project-dialog"] .btn.ghost', 'Отмена');
    await p.wait(() => document.querySelector('[data-live="project-dialog"]') === null, 'диалог закрыт');

    // 5. разворот строки: дефолты и папка (свежий inspect)
    await p.click(`[data-project="${demoId}"]`);
    await p.wait(() => document.querySelector('[data-live="project-detail"]')?.textContent?.includes('дефолты') === true, 'разворот строки', 20_000);
    await p.wait(() => /папка:/.test(document.querySelector('[data-live="project-detail"]')?.textContent ?? '') && /в хранилище/.test(document.querySelector('[data-live="project-detail"]')?.textContent ?? ''), 'сведения о папке из inspect', 20_000);
    const detail = await p.text('[data-live="project-detail"]');
    check('разворот: дефолты проекта, папка пустая · в хранилище, действия (переименовать, удалить)', /как у сессии/.test(detail) && /пустая/.test(detail) && /Переименовать/.test(detail) && /Удалить/.test(detail), detail.replace(/\s+/g, ' ').slice(0, 140));
    await p.shot('projects-7-разворот');

    // 6. новая сессия с выбором «demo»: пикер → меню → demo → путь; реплика → карточка разрешения → «Разрешить» → ответ
    await p.click('.sni', 'Новая сессия');
    await p.wait(() => document.querySelector('[data-live="project"]')?.getAttribute('data-count') === '1', 'в «новой сессии» — пикер с одним проектом');
    await p.click('[aria-label="Проект новой сессии"]');
    await p.wait(() => document.querySelector('[role="listbox"][aria-label="Проект новой сессии"]') !== null, 'меню проектов');
    const menuText = await p.text('[role="listbox"][aria-label="Проект новой сессии"]');
    check('меню проекта: demo (0 сессий), «Без проекта», «Проекты в настройках…»', /demo/.test(menuText) && /Без проекта/.test(menuText) && /Проекты в настройках/.test(menuText) && /0 сессий/.test(menuText), menuText.replace(/\s+/g, ' ').slice(0, 100));
    await p.shot('projects-8-выбор-проекта');
    await p.click('[role="listbox"][aria-label="Проект новой сессии"] .mi', 'demo');
    await p.wait((id) => document.querySelector('[data-live="project"]')?.getAttribute('data-project') === id, 'проект выбран', 15_000, demoId);
    const picked = await p.ev(() => ({ path: document.querySelector('.live-project-path')?.textContent ?? '', cwdField: document.querySelector('[aria-label="Папка на сервере"]') !== null }));
    check('выбран «demo»: путь проекта под именем, поле папки скрыто (её подставит хаб)', picked.path === join(store, 'demo') && picked.cwdField === false, JSON.stringify(picked));
    await p.shot('projects-9-проект-выбран');
    await p.type('textarea.ctext', 'поправь файл в demo');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelectorAll('.you').length === 1 && document.querySelectorAll('.perm').length === 1, 'реплика и карточка разрешения от движка', 30_000);
    await p.click('.perm button', 'Разрешить');
    await p.wait(() => document.querySelectorAll('.agent').length >= 1, 'ответ агента', 20_000);
    const agentText = await p.text('.agent');
    check('сессия в проекте «demo»: реплика → карточка разрешения → «Разрешить» → ответ движка', /ответ \d+ на «поправь файл в demo»/.test(agentText), agentText.slice(0, 80));
    const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
    await c.hello();
    const list = await c.cmd({ type: 'cmd:session.list' });
    const sessions = (dataOf(list)['sessions'] as Array<{ id: string; projectId?: string; cwd?: string }>) ?? [];
    check('у сводки сессии projectId = demo (хаб подставил папку проекта: иначе CWD_NOT_FOUND до хоста)', sessions.length === 1 && sessions[0]?.projectId === demoId, sessions.map((s) => `${s.id.slice(0, 8)}:${s.projectId ?? '-'}`).join(','));
    c.close();
    // сайдбар: группа «demo» с одной сессией; в шапке — проект
    await p.wait((sel) => document.querySelector(sel) !== null, 'сайдбар: группа demo с сессией', 15_000, `[data-project-group="${demoId}"] .srow`);
    const group = await p.text(`[data-project-group="${demoId}"] .proj`);
    const head = await p.text('.mhead');
    check('сайдбар: группа «demo» · 1; шапка сессии — с именем проекта', /demo/.test(group) && /1/.test(group) && /demo/.test(head), `${group.replace(/\s+/g, ' ')} | ${head.replace(/\s+/g, ' ').slice(0, 60)}`);
    await sleep(1200);
    await p.shot('projects-10-сессия-в-проекте');
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));

    // 7. телефон: новая сессия с выбором проекта (нативный список), сессии — группой «demo»
    const phone = await attach(390, 844, true);
    phoneTargetId = phone.id;
    watch(phone.p);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&ptab=s` }, phone.p.sessionId);
    await phone.p.wait(() => document.querySelector('.phone [data-project-group]')?.textContent?.includes('demo') === true, 'телефон: сессии группой «demo»');
    await phone.p.ev(async () => { await document.fonts.ready; });
    await phone.p.click('.phead .btn', 'Новая');
    await phone.p.wait(() => document.querySelector('[aria-label="Проект новой сессии"]') !== null, 'телефон: выбор проекта');
    const opts = await phone.p.ev(() => [...document.querySelectorAll('[aria-label="Проект новой сессии"] option')].map((o) => o.textContent));
    await phone.p.select('[aria-label="Проект новой сессии"]', demoId);
    const phonePicked = await phone.p.ev(() => ({ path: document.querySelector('.pproject-path')?.textContent ?? '', sub: document.querySelector('.phead .sub')?.textContent ?? '' }));
    check('телефон: «Без проекта» + demo в списке; выбрался demo — путь и имя в шапке', opts.includes('demo') && opts.includes('Без проекта') && phonePicked.path === join(store, 'demo') && /demo/.test(phonePicked.sub), `${opts.join('/')} | ${JSON.stringify(phonePicked)}`);
    await sleep(500);
    await phone.p.shot('projects-11-телефон-выбор');

    // 8. перезапуск хаба: пульт теряет связь; пока он переподключается, второй клиент создаёт «extra»; пульт перечитал сам
    await p.click('.spill', 'Настройки');
    await p.wait(() => document.querySelector('.snav [aria-label], .snav') !== null, 'разделы настроек', 10_000);
    await p.click('.snav .sni', 'Проекты');
    await p.wait(() => document.querySelectorAll('[data-project]').length === 1, 'экран «Проекты» с одним проектом');
    const oldHub = hub;
    hub = null;
    await oldHub.server.close();
    // сокеты закрываются с догоном (terminate через секунду) — порт уходит следом
    await until('хаб закрыт', async () => !(await portOpen(hubPort)), 10_000).catch(async (e: Error) => {
      console.log('DBG порт хаба после close():', await portOpen(hubPort), execSync('ss -ltnp 2>/dev/null | grep -E ":(8[0-9]{3}) " || true', { encoding: 'utf8' }).slice(0, 400));
      throw e;
    });
    hub = await upHub(hubPort);
    await until('хаб снова слушает', async () => portOpen(hubPort), 10_000);
    const c2 = await Client.open(`ws://127.0.0.1:${hubPort}`);
    await c2.hello();
    const made = await c2.cmd({ type: 'cmd:project.create', name: 'extra', source: 'empty', slug: 'extra' });
    c2.close();
    check('пока пульт не подключён, второй клиент создал «extra» (ok)', made['ok'] === true, JSON.stringify(dataOf(made)).slice(0, 80));
    await p.wait(() => document.querySelectorAll('[data-project]').length === 2 && (document.querySelector('[data-live="project-table"]')?.textContent ?? '').includes('extra') && (document.querySelector('[data-live="project-table"]')?.textContent ?? '').includes('есть'), 'пульт после перезапуска хаба: «extra» в списке, обзор обновлён', 45_000);
    check('перезапуск хаба: пульт переподключился и перечитал список проектов сам (без перезагрузки) — «extra» появился', true);
    await p.shot('projects-12-после-перезапуска');
    await cdp.send('Target.closeTarget', { targetId: phoneTargetId });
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
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
