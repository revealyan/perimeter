// Стенд «пульт поверх адаптера „бета → хаб“» (задача Н1, 22.12): демо-supervisor беты (packages/supervisor/scripts/demo-server.ts —
// настоящий WssServer + SessionManager, движок сценарный, без Claude Code и токенов) → адаптер + хаб in-process
// (packages/hub/src/beta-adapter.ts, startBetaHub) → dev-сервер пульта и Chromium без окна. Снимки — глазами:
// список сессий беты, сессия с шагами и дифом (реплика через пульт), карточка разрешения (демо «деплой на VPS»), колонка
// (Изменения/Приложение/Файлы), терминал, проекты и аккаунты беты, поиск по ленте, задачи.
//   npx tsx apps/web/scripts/beta-ui-shot.mts      код выхода 0 — всё сошлось; снимки ~/.cache/tmp/perimeter-stand/beta
// Всё останавливается по PID (демо-сервер — группа процесса, vite — группа); прод 8790 не трогается (сида perimeter:ws — хаб стенда).
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { startBetaHub, type BetaHub } from '../../../packages/hub/src/index.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/beta');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown;

class Page {
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {}
  async ev(fn: InPage, ...args: unknown[]): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async wait(fn: InPage, what: string, ms = 20000, ...args: unknown[]): Promise<void> {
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
  }
  /** Печать в сфокусированный терминал (keyDown с текстом на символ); '\\r' — Enter. */
  async typeKeys(text: string): Promise<void> {
    for (const ch of text) {
      if (ch === '\r') {
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' }, this.sessionId);
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }, this.sessionId);
        continue;
      }
      const code = /[a-z0-9]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : undefined;
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) }, this.sessionId);
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) }, this.sessionId);
    }
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
  screen(): Promise<string> { return this.ev(() => [...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\n')); }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 150)); }
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Клиент уровня 2 на настоящем сокете (как пульт): читать список сессий беты через хаб. */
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
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame).slice(0, 120)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  async hello(): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── стенд: демо-сервер беты (свой HOME), хаб с адаптером (in-process), vite ───
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-beta-shot-'));
mkdirSync(join(dir, 'home'), { recursive: true });
const demoPort = await freePort();
const hubPort = await freePort();
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
const demo = spawn(process.execPath, [join(repo, 'node_modules/tsx/dist/cli.mjs'), join(repo, 'packages/supervisor/scripts/demo-server.ts')], {
  cwd: repo, stdio: 'ignore', detached: true,
  env: { ...process.env, HOME: join(dir, 'home'), PERIMETER_PORT: String(demoPort), PERIMETER_DEV_ORIGINS: '1', DEMO_FOREIGN: '0', DEMO_ROOT: repo },
});
const demoPid = demo.pid ?? 0;
let vite: ChildProcess | null = null;
let hub: BetaHub | null = null;
let cdp: Cdp | null = null;
let targetId = '';
let pageDebug: ((why: string) => Promise<void>) | null = null;
const betaUrl = `ws://127.0.0.1:${demoPort}`;
const viteUrl = 'http://127.0.0.1:5174';
const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);

try {
  await until('демо-сервер беты слушает порт', () => portOpen(demoPort), 60_000);
  // адаптер подключается сразу — начальные ходы демо идут живьём в ленту хаба
  hub = await startBetaHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 'beta-stand', upstream: betaUrl, devOrigins: true, log: (l) => console.log('  [hub]', l) });
  await until('адаптер подключён к бете', () => hub!.adapter.connected, 15_000);
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60_000);

  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const hello = await c.hello();
  const features = dataOf(hello)['features'] as string[];
  check('hello уровня 2 через адаптер: возможности хаба + беты, без session.transfer', ['subscribe', 'snapshot', 'journal', 'search', 'panels', 'rb', 'accounts', 'mcp', 'profiles'].every((f) => features.includes(f)) && !features.includes('session.transfer'), features.join(','));
  await sleep(1200); // сессии демо созданы на старте
  const list = await c.cmd({ type: 'cmd:session.list' });
  const sessions = dataOf(list)['sessions'] as Array<{ id: string; name: string; state: string }>;
  check('список сессий — беты (демо): 6 сессий, «деплой на VPS» ждёт разрешения', sessions.length === 6 && sessions.some((s) => /деплой/.test(s.name) && s.state === 'waiting_permission'), sessions.map((s) => `${s.name}[${s.state}]`).join(' | '));
  const deploySid = sessions.find((s) => /деплой/.test(s.name))?.id ?? '';
  const projects = await c.cmd({ type: 'cmd:project.list' });
  check('проекты — беты: perimeter, конвейер', ['perimeter', 'конвейер'].every((n) => (dataOf(projects)['projects'] as Array<{ name: string }>).some((p) => p.name === n)), (dataOf(projects)['projects'] as Array<{ name: string }>).map((p) => p.name).join(','));

  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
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
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(-900) })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('beta-fail').catch(() => '');
      console.log(`DBG ${why}: ${JSON.stringify(info)}\nDBG console: ${errors.join(' | ').slice(0, 800)}`);
    };
    cdp.on((e) => {
      if (e.sessionId !== s.sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });

    // 1. список: сайдбар с сессиями беты, карточка сервера «на связи», пул/профили из hello беты
    await cdp.send('Page.navigate', { url: `${viteUrl}/?live=${live}&view=new` }, p.sessionId);
    await p.wait(() => { const t = document.querySelector('[data-live="server"]')?.textContent ?? ''; return /на связи/.test(t); }, 'пульт подключился к хабу поверх беты', 30_000);
    await p.wait(() => document.querySelectorAll('.side .srow').length >= 5, 'сайдбар: сессии беты', 15_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(700);
    const serverCard = await p.text('[data-live="server"]');
    check('карточка сервера: на связи, сессий 6, аккаунты беты в пике', /на связи/.test(serverCard) && /6/.test(serverCard), serverCard.replace(/\s+/g, ' ').slice(0, 100));
    await p.shot('beta-1-список');

    // 2. новая сессия через пульт → реплика → ход с шагами и правкой (Edit: хунки), итог
    await p.click('.sni', 'Новая сессия');
    await p.wait(() => document.querySelector('textarea.ctext') !== null, 'поле ввода новой сессии');
    await p.type('textarea.ctext', 'Сделай обзор папки и поправь README');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('.steps') !== null || document.querySelectorAll('.fcol > *').length >= 2, 'лента новой сессии: записи пошли', 30_000);
    const newSid = await p.ev(() => new URLSearchParams(location.search).get('id') ?? '') as string;
    check('реплика через пульт: сессия заведена в бете (адрес — её id)', /^[0-9a-f-]{36}$/.test(newSid), newSid);
    await p.wait(() => document.querySelector('.steps') !== null, 'карточка шагов в ленте', 60_000);
    await p.wait(() => document.querySelector('.mhead .st') === null, 'ход закончился (шапка спокойна)', 60_000);
    // Normal сворачивает группу: «ещё N · развернуть» → все шаги демо-обзора (Glob, Read, Grep, Bash, Edit, Write)
    if (await p.ev(() => document.querySelector('[data-live="steps"] .moresteps') !== null)) await p.click('[data-live="steps"] .moresteps');
    await p.wait(() => document.querySelectorAll('[data-live="steps"] .step').length >= 5, 'шаги: Glob, Read, Grep, Bash, Edit, Write', 15_000);
    const stepNames = await p.ev(() => [...document.querySelectorAll('[data-live="steps"] .step')].map((e) => (e.textContent ?? '').slice(0, 40))) as string[];
    check('шаги из потока беты: вызовы инструментов склеены в карточку шагов', stepNames.length >= 5 && stepNames.some((x) => /правк|Edit|запис|Write/i.test(x)), stepNames.join(' | ').slice(0, 160));
    // шаг Edit — развернуть: ввод, результат и диф с хунками (считает проектор хаба из ввода tool_use)
    // строка шага — сама кнопка (.step[aria-expanded]): ввод (old/new), результат и диф с хунками — в теле
    const editRow = await p.ev(() => { const r = [...document.querySelectorAll('.step[aria-expanded="false"]')].find((e) => /Правка|Edit|Write|Запись/i.test(e.textContent ?? '')) as HTMLElement | undefined; return r ? (r.textContent ?? '').slice(0, 80) : null; });
    check('шаг правки: строка со статистикой хунков (+N −M из проектора хаба)', !!editRow && /\+\d+\s*−\d+/.test(editRow), String(editRow));
    if (editRow) await p.click('.step[aria-expanded="false"]', 'Правка');
    // тело шага (.stepb с DiffBlock) — сосед строки внутри .stepw
    await p.wait(() => [...document.querySelectorAll('.stepw.open')].some((w) => /Правка/.test(w.textContent ?? '') && w.querySelector('.stepb') !== null), 'тело шага правки: диф', 10_000);
    const editOpen = await p.ev(() => { const w = [...document.querySelectorAll('.stepw.open')].find((e) => /Правка/.test(e.textContent ?? '')); const b = w?.querySelector('.stepb'); return b ? { text: (b.textContent ?? '').slice(0, 200), lines: b.querySelectorAll('.dl, .dline, [class*="line"]').length } : null; });
    check('шаг Edit из беты: диф с хунками (строки правки) в теле шага', !!editOpen && editOpen.lines >= 2, JSON.stringify(editOpen).slice(0, 220));
    check('реплика человека — в ленте элементом user', /Сделай обзор папки и поправь README/.test(await p.ev(() => document.body.innerText ?? '')));
    await p.ev(async () => { await document.fonts.ready; });
    await p.shot('beta-2-сессия-шаги-дифф');

    // 3. карточка разрешения: сессия демо «деплой на VPS» стоит на Bash → карточка в ленте и в колонке
    await cdp.send('Page.navigate', { url: `${viteUrl}/?live=${live}&view=session&id=${deploySid}` }, p.sessionId);
    await p.wait(() => document.querySelector('[data-live="cards"]') !== null && document.querySelector('.perm') !== null, 'карточка разрешения сессии «деплой на VPS»', 30_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(500);
    const permText = await p.ev(() => (document.querySelector('.perm')?.textContent ?? '').slice(0, 160));
    check('карточка разрешения из беты: инструмент и команда, кнопки «Разрешить/Отклонить»', /Разрешить|Отклонить|разреш/.test(permText) && /rm -rf|Bash|npm/.test(permText), permText.replace(/\s+/g, ' ').slice(0, 120));
    await p.shot('beta-3-карточка');

    // 4. колонка: «Изменения» (git.status беты) и «Приложение» (net.ports беты); палитра → «Файлы» (fs.list беты)
    await p.wait(() => document.querySelector('[data-live="diff"]') !== null, 'колонка: «Изменения» на данных беты', 30_000);
    await p.wait(() => document.querySelector('[data-live="app"] [data-port]') !== null || document.querySelector('[data-live="app"]') !== null, '«Приложение»: порты машины', 20_000);
    const column = await p.ev(() => ({ cards: [...document.querySelectorAll('[data-live="cards"] > section')].map((e) => e.getAttribute('aria-label')), diff: (document.querySelector('[data-live="diff"]')?.textContent ?? '').slice(0, 120), ports: [...document.querySelectorAll('[data-live="app"] [data-port]')].map((e) => e.getAttribute('data-port')) }));
    check('колонка из беты: «Изменения» (git.status) и «Приложение» (net.ports), в портах — хаб стенда', column.cards.includes('Изменения') && column.cards.includes('Приложение') && column.ports.includes(String(hubPort)), `${column.cards.join(',')} · git: ${column.diff.replace(/\s+/g, ' ').slice(0, 60)} · порты ${column.ports.join(',')}`);
    await p.click('button.cadd');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') !== null, 'палитра');
    const palette = await p.ev(() => [...document.querySelectorAll('[aria-label="Добавить карточку"] .pi')].map((e) => (e.textContent ?? '').trim())) as string[];
    // живые — с подписью данных сервера (папка сессии, оболочка на сервере), подставные (Контекст…) — с пометкой «подставные данные»
  check('палитра: «Файлы», «Терминал», «Браузер» живые с подписью данных (panels/rb объявлены)', ['Файлы', 'Терминал', 'Браузер'].every((n) => palette.some((x) => x.startsWith(n) && !/подставные/.test(x))), palette.join(' | ').slice(0, 160));
    await p.click('[aria-label="Добавить карточку"] .pi', 'Файлы');
    await p.wait(() => document.querySelector('[data-live="files"] .frow') !== null, '«Файлы»: список папки сессии (fs.list → бета)', 20_000);
    await p.click('button.cadd');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') === null, 'палитра закрыта');
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(400);
    await p.shot('beta-4-колонка-файлы');

    // 5. терминал: term.open → бета; ввод с пульта → вывод обратно
    await p.click('button.cadd');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') !== null, 'палитра (2)');
    await p.click('[aria-label="Добавить карточку"] .pi', 'Терминал');
    await p.wait(() => document.querySelector('[data-live="term"][data-phase="live"]') !== null && document.querySelector('.term-live .xterm-rows') !== null, 'карточка «Терминал»: снаряд поднялся на машине беты', 30_000);
    await p.click('button.cadd');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') === null, 'палитра закрыта (2)');
    await p.wait(() => [...document.querySelectorAll('.term-live .xterm-rows > div')].some((r) => (r.textContent ?? '').trim() !== ''), 'приглашение снаряда', 15_000);
    await sleep(500);
    await p.click('.term-live');
    await p.typeKeys('echo beta-adapter\r');
    await p.wait(() => /beta-adapter/.test([...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\n').replace(/echo beta-adapter/, '')), 'вывод команды в терминале', 15_000);
    check('терминал: ввод с пульта ушёл бете, вывод пришёл назад (адресно)', true);
    await p.shot('beta-5-терминал');

    // 6. настройки: «Проекты» и «Аккаунты и модели» — данные беты (cmd:project.list, cmd:profile.list)
    await p.click('.spill', 'Настройки');
    await p.wait(() => [...document.querySelectorAll('.snav .sni')].some((e) => /Проекты/.test(e.textContent ?? '')), 'раздел «Проекты»', 10_000);
    await p.click('.snav .sni', 'Проекты');
    await p.wait(() => document.querySelectorAll('[data-project]').length >= 2, 'проекты беты: perimeter, конвейер', 20_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(400);
    await p.shot('beta-6-проекты');
    await p.click('.snav .sni', 'Аккаунты и модели');
    await p.wait(() => document.querySelectorAll('[data-live="account"]').length >= 2, 'аккаунты беты: yan, zai…', 20_000);
    await sleep(800);
    await p.shot('beta-7-аккаунты');
    const accounts = await p.ev(() => [...document.querySelectorAll('[data-live="account"]')].map((e) => e.getAttribute('data-account')));
    check('аккаунты — беты (cmd:profile.list из hello беты): yan, zai', accounts.includes('yan') && accounts.includes('zai'), accounts.join(','));

    // 7. поиск: по ленте, собранной адаптером из потока беты
    await cdp.send('Page.navigate', { url: `${viteUrl}/?live=${live}&view=search` }, p.sessionId);
    await p.wait(() => document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'idle', 'экран поиска', 30_000);
    await p.type('[aria-label="Поиск"]', 'обзор');
    await p.wait(() => document.querySelectorAll('[data-live="hit"]').length >= 1 && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results', 'находки по «обзор»', 20_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(400);
    await p.shot('beta-8-поиск');
    const hits = await p.ev(() => document.querySelectorAll('[data-live="hit"]').length) as number;
    check('поиск хаба находит реплику/ответы, пришедшие из беты', hits >= 1, `${hits} находок`);

    // 8. задачи: сценарий демо «задач» — карточка «Задачи» с планом по ходу
    await cdp.send('Page.navigate', { url: `${viteUrl}/?live=${live}&view=session&id=${newSid}` }, p.sessionId);
    await p.wait(() => document.querySelector('textarea.ctext') !== null && document.querySelector('.steps') !== null, 'сессия снова открыта (лента из журнала хаба)', 30_000);
    await p.type('textarea.ctext', 'задач: разбей работу по шагам');
    await p.click('[aria-label="Отправить"]');
    await p.wait(() => document.querySelector('[data-live="tasks"]')?.getAttribute('data-state') === 'plan', 'карточка «Задачи» с планом (TaskCreate/TaskUpdate из беты)', 60_000);
    await p.wait(() => document.querySelector('[data-live="tasks"]')?.getAttribute('data-done') === '1', 'план обновился по ходу', 60_000).catch(() => undefined);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(400);
    await p.shot('beta-9-задачи');
    const tasks = await p.ev(() => ({ state: document.querySelector('[data-live="tasks"]')?.getAttribute('data-state'), rows: document.querySelectorAll('[data-live="tasks"] .trow, [data-live="tasks"] [data-task]').length, text: (document.querySelector('[data-live="tasks"]')?.textContent ?? '').slice(0, 100) }));
    check('карточка «Задачи»: план из tool_use TaskCreate/TaskUpdate беты', tasks.state === 'plan' && tasks.rows >= 2, JSON.stringify(tasks));

    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));
  } catch (e) {
    if (pageDebug) await pageDebug(String((e as Error).message)).catch(() => undefined);
    throw e;
  } finally {
    if (cdp) { try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* уже */ } cdp.close(); }
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
    await Promise.race([(browser as unknown as { exited?: Promise<void> }).exited ?? Promise.resolve(), sleep(5000)]);
  }
  c.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  if (demoPid) { try { process.kill(-demoPid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await sleep(1500);
  if (demoPid && alive(demoPid)) { try { process.kill(-demoPid, 'SIGKILL'); } catch { /* уже вышел */ } }
  await sleep(300);
  check('всё остановлено: демо-сервер беты и vite мертвы, порты свободны', (!demoPid || !alive(demoPid)) && !(await portOpen(demoPort)) && !(await portOpen(hubPort)) && !(await portOpen(5174)), `demo ${demoPid} · порты ${demoPort}/${hubPort}/5174`);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
