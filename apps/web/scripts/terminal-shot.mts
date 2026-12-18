// Стенд «терминал в пульте» (этап 3, Э3-2): хост с подставным движком (терминалы настоящие — node-pty, на машине без
// него — script/pipe), хаб с ProjectStore, dev-сервер пульта и Chromium без окна. Проект «demo» — папка сессии.
// Сценарий: открыть сессию → палитра → карточка «Терминал» → снаряд поднялся (xterm загрузился куском, приглашение) →
// ввести `echo привет && pwd` → на снимке выход с «привет» и путём проекта → pid снаряда (`echo $$`) → второй клиент
// (ws, уровень 1 — старое окно) attach → получает scrollback и дальнейший вывод → «Закрыть терминал» → сеанс завершён
// (снимок), снаряд умер (pid) → «заново» → новый снаряд (снимок) → уровень 1 открывает свой терминал, ввод, выход →
// всё остановлено: снарядов во временной папке не осталось (по cwd процессов), порты свободны.
// Снимки — ~/.cache/tmp/perimeter-stand/terminal, смотреть глазами.
//   npx tsx apps/web/scripts/terminal-shot.mts      код выхода 0 — всё сошлось
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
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
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/terminal');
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
    mkdirSync(OUT, { recursive: true });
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
  /** Печать в сфокусированный терминал (как keyboard.type puppeteer: keyDown с текстом на символ); '\\r' — Enter. */
  async type(text: string): Promise<void> {
    for (const ch of text) {
      if (ch === '\r') {
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' }, this.sessionId);
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }, this.sessionId);
        continue;
      }
      // виртуальный код — только буквам и цифрам (иначе '&' → VK_UP и bash вспоминает историю); прочим достаточно key/text
      const code = /[a-z0-9]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : undefined;
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) }, this.sessionId);
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) }, this.sessionId);
    }
  }
  /** Строки экрана xterm (DOM-рендерер): по строке буфера. */
  screen(): Promise<string> { return this.ev(() => [...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\n')); }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 150)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Сырой вывод pty без escape-последовательностей, по строкам (эхо набора `echo <слово>` убрано): строка вывода команды — точное слово. */
const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]/g;
function outputHas(text: string, word: string): boolean {
  return text.replace(ansi, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !/^echo /.test(l) && !l.endsWith(`echo ${word}`)).includes(word);
}
/** Процессы, чья cwd — внутри папки (снаряды терминала стенда); /proc/<pid>/cwd читается только для своих процессов. */
function procsIn(dir: string): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try { if (readlinkSync(`/proc/${d}/cwd`).startsWith(dir)) out.push(Number(d)); } catch { /* чужой или ушёл */ }
  }
  return out;
}

/** Клиент на настоящем сокете (уровень 2 или 1 — hello без proto). */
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
  out(termId: string): string { return this.frames.filter((f) => f['type'] === 'event:term.output' && f['termId'] === termId).map((f) => String(f['data'])).join(''); }
  exit(termId: string): Record<string, unknown> | undefined { return this.frames.find((f) => f['type'] === 'event:term.exit' && f['termId'] === termId); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── временные данные: хранилище проектов и файл проектов — в своей папке (как PERIMETER_PROJECTS_ROOT/FILE) ─────
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-terminal-shot-'));
const store = join(dir, 'store');
const projectsFile = join(dir, 'data', 'projects.json');
mkdirSync(join(dir, 'data'), { recursive: true });

const token = randomBytes(8).toString('hex');
// терминалы — настоящие: node-pty (есть на машине) → pty; иначе util-linux script → pty; иначе pipe. Окружение — этого процесса
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io)) } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
let pageDebug: ((why: string) => Promise<void>) | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
const pids: number[] = []; // снаряды, которых гасим и чью смерть проверяем

try {
  const hubPort = await freePort();
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  const projects = new ProjectStore(projectsFile, { defaultRoot: store, log: (l) => console.log('  [projects]', l) });
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, projects });

  // 1. проект «demo» (папка с файлом) → сессия в нём
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await c.hello();
  const made = await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' });
  check('проект «demo» создан (пустая папка под хранилищем)', made['ok'] === true, JSON.stringify(dataOf(made)).slice(0, 100));
  const demoId = String((dataOf(made)['project'] as { id: string }).id);
  const proj = join(store, 'demo');
  writeFileSync(join(proj, 'README.md'), '# demo\n');
  const opened = await c.cmd({ type: 'cmd:session.new', projectId: demoId, name: 'Терминал' });
  check('сессия в проекте «demo» заведена', opened['ok'] === true, JSON.stringify(opened).slice(0, 120));
  const sid = String(dataOf(opened)['sessionId']);
  const none = await c.cmd({ type: 'cmd:term.list', sessionId: sid });
  check('терминалов у сессии нет (cmd:term.list пуст)', none['ok'] === true && (dataOf(none)['terms'] as unknown[]).length === 0, JSON.stringify(dataOf(none)));

  // 2. пульт: колонка → палитра → «Терминал»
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
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(-700), term: document.querySelector('[data-live="term"]')?.outerHTML.slice(0, 600) ?? null, screen: [...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent).join('\\n').slice(0, 600) })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('terminal-fail').catch(() => '');
      console.log(`DBG ${why}: ${JSON.stringify(info)}\nDBG console: ${errors.join(' | ').slice(0, 600)}`);
    };
    cdp.on((e) => {
      if (e.sessionId !== s.sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });
    const resources: string[] = [];
    cdp.on((e) => { if (e.sessionId === s.sessionId && e.method === 'Network.requestWillBeSent') resources.push(String((e.params as { request: { url: string } }).request.url)); });
    await cdp.send('Network.enable', {}, s.sessionId);
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=session&id=${sid}` }, p.sessionId);
    await p.wait(() => document.querySelector('[data-live="cards"]') !== null && document.querySelector('[data-live="diff"]') !== null, 'колонка карточек живой сессии', 30000);
    await sleep(500);
    const beforeXterm = resources.some((u) => /xterm|addon-fit/.test(u));
    check('первый экран не тянет xterm (кусок не запрошен до карточки «Терминал»)', !beforeXterm, `${resources.length} запросов`);
    await p.click('.cadd', 'Карточка');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') !== null, 'палитра', 10000);
    const note = await p.ev(() => [...document.querySelectorAll('[aria-label="Добавить карточку"] .pi')].filter((e) => /Терминал/.test(e.textContent ?? '')).map((e) => [e.querySelector('span')?.textContent, e.getAttribute('data-live')])) as Array<[string, string | null]>;
    check('палитра: «Терминал» — живая, подпись «оболочка на сервере», без пометки подставных', note.length === 1 && note[0]![0] === 'оболочка на сервере' && note[0]![1] === null, JSON.stringify(note));
    await p.click('[aria-label="Добавить карточку"] .pi', 'Терминал');
    await p.wait(() => document.querySelector('[data-live="term"]') !== null, 'карточка «Терминал» добавлена', 10000);
    // палитра закрывается (перекрывает нижние карточки)
    await p.click('.cadd', 'Карточка');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') === null, 'палитра закрыта', 10000);
    await p.wait(() => document.querySelector('[data-live="term"][data-phase="live"]') !== null && document.querySelector('.term-live .xterm-rows') !== null, 'карточка «Терминал»: xterm загрузился, снаряд поднялся', 30000);
    await until('кусок xterm запрошен страницей', () => resources.some((u) => /xterm|addon-fit/.test(u)), 10000);
    const termId = await p.ev(() => document.querySelector('[data-live="term"]')?.getAttribute('data-term') ?? '') as string;
    const mode = await p.ev(() => document.querySelector('[data-live="term"]')?.getAttribute('data-mode') ?? '') as string;
    check('карточка «Терминал» живая: xterm подгружен куском, терминал открыт на хосте (mode из ответа), экран xterm в карточке', termId.length > 0 && (mode === 'pty' || mode === 'pipe'), `${termId.slice(0, 8)} · ${mode}`);
    const list = await c.cmd({ type: 'cmd:term.list', sessionId: sid });
    check('хост: терминал сессии в списке, alive, mode совпадает с карточкой', (dataOf(list)['terms'] as Array<{ termId: string; alive: boolean; mode: string }>)?.some((x) => x.termId === termId && x.alive && x.mode === mode) === true, JSON.stringify(dataOf(list)));
    // приглашение снаряда (pty: его печатает bash; pipe — хост) — ждём непустую строку экрана и вводим, как человек
    await p.wait(() => [...document.querySelectorAll('.term-live .xterm-rows > div')].some((r) => (r.textContent ?? '').trim() !== ''), 'приглашение снаряда на экране', 15000);
    await sleep(600);
    await p.click('.term-live');
    // 3. ввод: echo привет && pwd — как клавиатура
    await p.type('echo привет && pwd\r');
    await p.wait(() => /привет/.test([...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\n')), 'в терминале есть «привет»', 15000);
    // колонка узкая — строки экрана переносятся: сверяем по тексту без переносов
    const flat = (t: string): string => t.replace(/\r?\n/g, '');
    const screen1 = await p.screen();
    check('ввод дошёл: на экране «привет» и путь проекта (pwd)', /привет/.test(screen1) && flat(screen1).includes(proj), screen1.replace(/\n/g, ' ⏎ ').slice(-260));
    // вывод шёл только странице: ws-клиент уровня 2 без attach ничего не получал
    check('вывод адресный: ws-клиент без attach не получил ни кадра', c.out(termId) === '' && c.exit(termId) === undefined, `${c.frames.filter((f) => String(f['type']).startsWith('event:term.')).length} кадров`);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(400);
    await p.shot('terminal-1-оболочка-вывод');

    // 4. pid снаряда — из терминала
    // маркер без спецсимволов regex: набранная строка `echo PIDMARK$$` цифр не содержит, вывод bash — PIDMARK<pid>
    const marker = 'PIDMARK';
    await p.type(`echo ${marker}$$\r`);
    await p.wait((m: string) => new RegExp(`${m}(\\d+)`).test([...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('')), 'pid в экране', 15000, marker);
    const pid = Number(new RegExp(`${marker}(\\d+)`).exec(flat(await p.screen()))?.[1]);
    pids.push(pid);
    check('pid снаряда из `echo $$` жив', Number.isInteger(pid) && pid > 0 && alive(pid), String(pid));

    // 5. второй клиент — уровень 1 (старое окно): attach → scrollback с «привет», дальше — тот же вывод
    const old = await Client.open(`ws://127.0.0.1:${hubPort}`);
    await old.hello(1);
    const att = await old.cmd({ type: 'cmd:term.attach', sessionId: sid, termId });
    const scroll = String(dataOf(att)['scrollback'] ?? '');
    check('уровень 1: attach к терминалу страницы → scrollback с «привет» и путём', att['ok'] === true && /привет/.test(scroll) && scroll.replace(/\r?\n/g, '').includes(proj), scroll.replace(/\r?\n/g, ' ⏎ ').slice(-200));
    await p.type('echo from-page\r');
    let tail1 = '';
    await until('уровень 1 получает дальнейший вывод', () => { tail1 = old.out(termId); return outputHas(tail1, 'from-page'); }, 15000).catch((e: Error) => { throw new Error(`${e.message}; вывод уровня 1: ${JSON.stringify(tail1.slice(-400))}`); });
    check('уровень 1 прикреплён: строка, введённая на странице, пришла и ему', true);
    // ввод с уровня 1 → странице
    await old.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: 'echo from-old\r' });
    await p.wait(() => /from-old/.test([...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\n')), 'вывод ввода уровня 1 — на странице', 15000);
    check('ввод уровня 1 показан на странице (один терминал, два подписчика)', true);

    // 6. «Закрыть терминал» → exit → «сеанс завершён · заново»; снаряд умер
    await p.click('[aria-label="Терминал"] [aria-label="Закрыть терминал"]');
    await p.wait(() => document.querySelector('[data-live="term"][data-phase="exited"]') !== null && document.querySelector('[data-live="term-exited"]') !== null, 'сеанс завершён', 15000);
    await until('exit пришёл уровню 1', () => old.exit(termId) !== undefined, 10000);
    await until('снаряд умер (pid)', () => !alive(pid), 10000);
    check('«Закрыть»: процесс завершён (pid мёртв), exit пришёл обоим подписчикам, карточка — «сеанс завершён · заново»', !alive(pid) && old.exit(termId) !== undefined && /сеанс завершён/.test(await p.text('[data-live="term-exited"]')) && /заново/.test(await p.text('[data-live="term-exited"]')), `${pid} · ${JSON.stringify(old.exit(termId))}`);
    await sleep(400);
    await p.shot('terminal-2-сеанс-завершён');

    // 7. «заново» → новый снаряд, чистый экран, приглашение
    await p.click('[data-live="term-exited"] .lnk2', 'заново');
    await p.wait(() => document.querySelector('[data-live="term"][data-phase="live"]') !== null && (document.querySelector('[data-live="term"]')?.getAttribute('data-term') ?? '') !== '', 'новый снаряд', 20000);
    const term2 = await p.ev(() => document.querySelector('[data-live="term"]')?.getAttribute('data-term') ?? '') as string;
    await p.wait(() => (document.querySelector('[data-live="term"]')?.getAttribute('data-term') ?? '') === term2 && [...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('').includes('$'), 'приглашение нового снаряда', 15000).catch(() => undefined);
    await sleep(800);
    await p.click('.term-live');
    await p.type('echo zanovo\r');
    await p.wait(() => /zanovo/.test([...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\n')), 'вывод нового снаряда', 15000);
    check('«заново»: новый терминал (другой termId), старого вывода нет, ввод работает', term2 !== termId && term2.length > 0 && !(await p.screen()).includes('привет'), `${termId.slice(0, 8)} → ${term2.slice(0, 8)}`);
    await sleep(300);
    await p.shot('terminal-3-заново');
    const pids2 = await (async () => { await p.type(`echo ${marker}$$\r`); await sleep(800); const n = Number(new RegExp(`${marker}(\\d+)`).exec(flat(await p.screen()))?.[1]); return Number.isInteger(n) && n > 0 ? n : 0; })();
    if (pids2 > 0) pids.push(pids2);
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));
  } catch (e) {
    if (pageDebug) await pageDebug(String((e as Error).message)).catch(() => undefined);
    throw e;
  } finally {
    if (cdp) { try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* уже */ } cdp.close(); }
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }

  // 8. уровень 1 (старое окно): свой терминал — open → input → output → close → exit
  const old2 = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await old2.hello(1);
  const mine = await old2.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 80, rows: 24 });
  const mineId = String(dataOf(mine)['termId'] ?? '');
  await old2.cmd({ type: 'cmd:term.input', sessionId: sid, termId: mineId, data: 'echo old-window\r' });
  await until('уровень 1: вывод своего терминала', () => outputHas(old2.out(mineId), 'old-window'), 15000);
  const mineMode = String(dataOf(mine)['mode']);
  await old2.cmd({ type: 'cmd:term.close', sessionId: sid, termId: mineId });
  await until('уровень 1: exit своего терминала', () => old2.exit(mineId) !== undefined, 10000);
  check('уровень 1 (старое окно): term.open → input → output → close → exit, кадры seq 0', mine['ok'] === true && old2.exit(mineId) !== undefined && old2.frames.filter((f) => f['type'] === 'event:term.output').every((f) => f['seq'] === 0), `${mineMode} · ${JSON.stringify(old2.exit(mineId))}`);
  old2.close();
  c.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  // host.close() → terminals.stopAll(): снаряды гасятся деревьями
  await host.close();
  await sleep(500);
  const dead = pids.filter((x) => x > 0).every((x) => !alive(x));
  const left = procsIn(dir);
  check('всё остановлено: известные снаряды мертвы, процессов с cwd во временной папке нет (host.close → stopAll)', dead && left.length === 0, `pid ${pids.join(',')} · осталось ${left.length}`);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
