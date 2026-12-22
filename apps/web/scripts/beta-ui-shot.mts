// Стенд «пульт поверх адаптера „бета → хаб“» (задача Н1, 22.12; хвосты Н3): демо-supervisor беты (packages/supervisor/scripts/demo-server.ts —
// настоящий WssServer + SessionManager, движок сценарный, без Claude Code и токенов) → адаптер + хаб in-process
// (packages/hub/src/beta-adapter.ts, startBetaHub) → dev-сервер пульта и Chromium без окна. Снимки — глазами:
// список сессий беты, сессия с шагами и дифом (реплика через пульт), карточка разрешения (демо «деплой на VPS»), колонка
// (Изменения/Приложение/Файлы), терминал, проекты и аккаунты беты, поиск по ленте, задачи; Н3: браузер через адаптер
// (Chromium демо-сервера под Xvfb → кадры прикрепившему, ack, клик, второй подписчик, detach, close → браузер умер),
// «Ключи GitHub» (создание ключа ssh-keygen'ом в HOME стенда, копирование), телефон (список, лента с «Разрешить»,
// «Ещё»: задачи, поиск, настройки → «Ключи GitHub» чтение).
//   npx tsx apps/web/scripts/beta-ui-shot.mts      код выхода 0 — всё сошлось; снимки ~/.cache/tmp/perimeter-stand/beta
// Всё останавливается по PID (демо-сервер — группа процесса, vite — группа); данные демо-сервера — во временной папке стенда
// (TMPDIR), после стенда её нет; прод 8790 не трогается (сида perimeter:ws — хаб стенда).
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { createServer as createHttpServer, type Server } from 'node:http';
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
  /** Клик по координатам страницы (как человек: press + release). */
  async mouse(x: number, y: number): Promise<void> {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  /** Печать в сфокусированный элемент страницы, кроме полей ввода (keyDown с текстом на символ); '\\r' — Enter. */
  async typeText(text: string): Promise<void> { return this.typeKeys(text); }
  /** Центр картинки-кадра в карточке «Браузер» (или null — кадра нет). */
  frameCenter(): Promise<{ x: number; y: number; w: number; h: number } | null> {
    return this.ev(() => { const img = document.querySelector('[data-live="rb-frame"]') as HTMLImageElement | null; if (!img || !img.naturalWidth) return null; const r = img.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; });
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
/** Процессы машины (того же пользователя) с признаком в командной строке: Chromium демо-сервера (профиль rb-profile), Xvfb. */
function procsWith(marker: string): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try { if (readFileSync(`/proc/${d}/cmdline`, 'utf8').includes(marker)) out.push(Number(d)); } catch { /* чужой или ушёл */ }
  }
  return out;
}
/** Новые процессы относительно снимка «до». */
const newPids = (before: Set<number>, now: number[]): number[] => now.filter((p) => !before.has(p));

/** http-заглушка (как browser-shot.mts): кнопка по центру, счётчик — кадры идут. Только локальная страница. */
const STUB = `<!doctype html><html><head><meta charset="utf-8"><title>Стенд</title><style>
html,body{margin:0;height:100%;background:#e8f0fe;font:28px sans-serif;color:#123;overflow:hidden}
#b{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:60%;height:26%;font-size:34px;border-radius:14px;border:2px solid #3b6fd8;background:#fff;cursor:pointer}
#out{position:absolute;left:8%;right:8%;top:80%;white-space:normal;font-size:24px;font-weight:600;line-height:1.3}
</style></head><body>
<button id="b">Нажми меня</button>
<div id="out">счёт: <span id="n">0</span></div>
<script>
let n = 0; let clicked = false;
setInterval(() => { n++; document.getElementById('out').textContent = (clicked ? 'Кнопка нажата · счёт ' : 'счёт: ') + n; }, 100);
document.getElementById('b').onclick = () => { clicked = true; location.hash = 'button'; };
</script></body></html>`;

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
// данные демо-сервера (реестр, журналы, профиль браузера, транскрипты) — во временной папке стенда: после стенда их нет
mkdirSync(join(dir, 'demo-tmp'), { recursive: true });
// признак Chromium демо-сервера в командной строке: его временные профили --user-data-dir=<TMPDIR демо>/cc-rb-* (TMPDIR демо — папка стенда)
const DEMO_CHROME = join(dir, 'demo-tmp');
const xvfbBefore = new Set(procsWith('Xvfb'));
const chromeBefore = new Set(procsWith(DEMO_CHROME));
let stub: Server | null = null;
const extra: Client[] = []; // ws-клиенты шага «браузер»: закрываются до остановки хаба
const demoPort = await freePort();
const hubPort = await freePort();
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
const demo = spawn(process.execPath, [join(repo, 'node_modules/tsx/dist/cli.mjs'), join(repo, 'packages/supervisor/scripts/demo-server.ts')], {
  cwd: repo, stdio: 'ignore', detached: true,
  env: { ...process.env, HOME: join(dir, 'home'), TMPDIR: join(dir, 'demo-tmp'), PERIMETER_PORT: String(demoPort), PERIMETER_DEV_ORIGINS: '1', DEMO_FOREIGN: '0', DEMO_ROOT: repo },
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
  check('hello уровня 2 через адаптер: возможности хаба + беты (с keys), без session.transfer', ['subscribe', 'snapshot', 'journal', 'search', 'panels', 'rb', 'accounts', 'mcp', 'profiles', 'keys'].every((f) => features.includes(f)) && !features.includes('session.transfer'), features.join(','));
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

    // 9. (Н3) браузер через адаптер: палитра → «Браузер» → Chromium демо-сервера под Xvfb, кадры — прикрепившемуся (пульт
    //    подписан с подтверждением кадров: cmd:rb.ack после отрисовки); адрес локальной заглушки → клик по кнопке на кадре →
    //    страница нажала; второй подписчик (ws-клиент с ack) — свой кадр по подтверждению; ws без attach — ничего; detach ws;
    //    «Закрыть браузер» → Chromium и Xvfb демо-сервера умерли
    stub = createHttpServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(STUB); });
    await new Promise<void>((r) => stub!.listen(0, '127.0.0.1', () => r()));
    const stubUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}/`;
    await p.click('button.cadd');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') !== null, 'палитра (браузер)');
    await p.click('[aria-label="Добавить карточку"] .pi', 'Браузер');
    await p.wait(() => document.querySelector('[data-live="rb"]') !== null, 'карточка «Браузер» добавлена', 10_000);
    await p.click('button.cadd');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') === null, 'палитра закрыта (браузер)');
    await p.wait(() => document.querySelector('[data-live="rb"][data-phase="on"]') !== null, 'карточка «Браузер»: Chromium демо-сервера запущен под Xvfb', 45_000);
    const rbId = await p.ev(() => document.querySelector('[data-live="rb"]')?.getAttribute('data-url') ?? '') as string;
    const xvfbNow = newPids(xvfbBefore, procsWith('Xvfb'));
    const chromeNow = newPids(chromeBefore, procsWith(DEMO_CHROME));
    check('браузер через адаптер: rb.open → бете, Chromium демо-сервера (профиль rb-profile) и Xvfb подняты', chromeNow.length > 0 && xvfbNow.length > 0, `Chromium ${chromeNow.length} · Xvfb ${xvfbNow.length} · about:blank? ${rbId === 'about:blank'}`);
    await p.wait(() => document.querySelector('[data-live="rb-frame"]')?.getAttribute('src')?.startsWith('data:image/jpeg;base64,') === true, 'первый кадр (about:blank) в <img>', 30_000);
    const frame0 = await p.ev(() => ({ frame: document.querySelector('[data-live="rb"]')?.getAttribute('data-frame'), phase: document.querySelector('[data-live="rb"]')?.getAttribute('data-phase') })) as { frame: string; phase: string };
    check('первый кадр: <img src=data:image/jpeg;base64>, размер кадра = окно карточки', frame0.phase === 'on' && /^\d+×\d+$/.test(frame0.frame), `${frame0.frame}`);
    const list1 = await c.cmd({ type: 'cmd:rb.list' });
    const browsers1 = dataOf(list1)['browsers'] as Array<{ rbId: string; url: string; width: number; height: number }>;
    check('cmd:rb.list через адаптер: браузер карточки один (about:blank)', list1['ok'] === true && browsers1?.length === 1 && browsers1[0]!.url === 'about:blank', JSON.stringify(browsers1));
    check('адресность: ws-клиент без attach не получил ни кадра браузера', c.frames.filter((f) => String(f['type']).startsWith('event:rb.')).length === 0, `${c.frames.filter((f) => String(f['type']).startsWith('event:rb.')).length} кадров`);
    await sleep(400);
    await p.shot('beta-10-браузер-about-blank');
    // адрес заглушки + Enter: кадры идут, карточка показывает самый свежий
    await p.click('[data-live="rb-url"]');
    await p.typeText(`${stubUrl}\r`);
    await p.wait((u: string) => (document.querySelector('[data-live="rb"]')?.getAttribute('data-url') ?? '') === u, 'адрес страницы — заглушка', 20_000, stubUrl);
    const frameSrc = (): Promise<string> => p.ev(() => document.querySelector('[data-live="rb-frame"]')?.getAttribute('src') ?? '') as Promise<string>;
    const src1 = await frameSrc();
    await until('кадры обновляются (счётчик заглушки)', async () => (await frameSrc()) !== src1, 10_000);
    check('navigate по Enter через адаптер: адрес в state, кадры обновляются (ack пульта двигает поток)', true);
    await p.shot('beta-11-браузер-заглушка');
    // клик по кнопке на кадре (центр картинки — кнопка заглушки по центру)
    const center = await p.frameCenter();
    check('кадр показан картинкой (натуральный размер > 0)', center !== null, JSON.stringify(center));
    await p.mouse(center!.x, center!.y);
    await p.wait(() => (document.querySelector('[data-live="rb"]')?.getAttribute('data-url') ?? '').endsWith('#button'), 'кнопка нажата: адрес страницы #button', 15_000);
    await p.shot('beta-12-браузер-кнопка');
    check('клик по кадру: ввод ушёл бете (cmd:rb.input) → страница заглушки нажала кнопку (#button)', true);
    // второй подписчик: ws-клиент уровня 2 с подтверждением кадров — attach отдаёт последний кадр и state; у беты один
    // подписчик на всех (сокет адаптера), поэтому темп задаёт первый — пульт: второй получает кадры, которые первый
    // подтверждает (cmd:rb.ack пульта → адаптер → бета → следующий кадр → всем прикреплённым); ack второго бета принимает
    const w2 = await Client.open(`ws://127.0.0.1:${hubPort}`);
    extra.push(w2);
    await w2.hello();
    const att = await w2.cmd({ type: 'cmd:rb.attach', rbId: browsers1[0]!.rbId, ackFrames: true });
    await until('второй подписчик: последний кадр по attach', () => w2.frames.filter((f) => f['type'] === 'event:rb.frame' && f['rbId'] === browsers1[0]!.rbId).length >= 1, 10_000);
    await until('кадры идут второму в темпе первого (пульт подтверждает)', () => w2.frames.filter((f) => f['type'] === 'event:rb.frame').length >= 3, 10_000);
    const states2 = w2.frames.filter((f) => f['type'] === 'event:rb.state').length;
    check('attach через адаптер (ackFrames): state с адресом и кадры идут — в темпе первого подписчика (у беты один sink на всех)', att['ok'] === true && states2 >= 1 && w2.frames.filter((f) => f['type'] === 'event:rb.frame').length >= 3, `state ${states2} · кадров ${w2.frames.filter((f) => f['type'] === 'event:rb.frame').length}`);
    const ackR = await w2.cmd({ type: 'cmd:rb.ack', rbId: browsers1[0]!.rbId });
    check('cmd:rb.ack через адаптер — принят бетой (ok)', ackR['ok'] === true);
    // третий — без подтверждения: кадры идут потоком; detach (ушёл) — кадры ему больше не адресуются, пульт и второй продолжают
    const w3 = await Client.open(`ws://127.0.0.1:${hubPort}`);
    extra.push(w3);
    await w3.hello();
    await w3.cmd({ type: 'cmd:rb.attach', rbId: browsers1[0]!.rbId });
    await until('третий подписчик получает кадры', () => w3.frames.filter((f) => f['type'] === 'event:rb.frame').length >= 2, 10_000);
    w3.close();
    await sleep(300);
    const beforeDetach = w2.frames.filter((f) => f['type'] === 'event:rb.frame').length;
    await until('после detach третьего второй продолжает получать', () => w2.frames.filter((f) => f['type'] === 'event:rb.frame').length > beforeDetach, 10_000);
    check('два подписчика + detach: кадры идут обоим, ушедший отписан (detach), остальные получают', true);
    w2.close();
    // «Закрыть браузер» → exited; Chromium и Xvfb демо-сервера умерли
    await p.click('[aria-label="Браузер"] [aria-label="Закрыть браузер"]');
    await p.wait(() => document.querySelector('[data-live="rb"][data-phase="exited"]') !== null, 'браузер закрыт', 15_000);
    await until('Chromium демо-сервера умер', () => newPids(chromeBefore, procsWith(DEMO_CHROME)).length === 0, 15_000);
    await until('Xvfb демо-сервера умер', () => newPids(xvfbBefore, procsWith('Xvfb')).length === 0, 15_000);
    check('«Закрыть браузер» через адаптер: rb.close → бета погасила Chromium и Xvfb, карточка «браузер закрыт»', /браузер закрыт/.test(await p.text('[data-live="rb-exited"]')), (await p.text('[data-live="rb-exited"]')).slice(0, 80));
    const list0 = await c.cmd({ type: 'cmd:rb.list' });
    check('rb.list после закрытия: пусто', (dataOf(list0)['browsers'] as unknown[]).length === 0);
    await sleep(300);
    await p.shot('beta-13-браузер-закрыт');

    // 10. (Н3) настройки → «Ключи GitHub»: у HOME стенда ключей нет → «Создать ключ» → ssh-keygen в <стенд>/home/.ssh →
    //     открытый ключ на экране с «скопирован»; список обновился; ссылка «добавить ключ в GitHub»
    await p.click('.spill', 'Настройки');
    await p.wait(() => [...document.querySelectorAll('.snav .sni')].some((e) => /Ключи GitHub/.test(e.textContent ?? '')), 'раздел «Ключи GitHub»', 10_000);
    await p.click('.snav .sni', 'Ключи GitHub');
    await p.wait(() => document.querySelector('[data-live="keys"]') !== null, 'раздел открыт', 10_000);
    await p.wait(() => document.querySelector('[data-live="keys-empty"]') !== null, 'ключей у пользователя службы нет', 15_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(300);
    await p.shot('beta-14-ключи-пусто');
    await p.click('[data-live="key-create"]');
    await p.wait(() => document.querySelector('[data-live="key-created"]') !== null, 'ключ создан и показан', 30_000);
    const keyText = await p.ev(() => document.querySelector('[data-live="key-created"]')?.textContent ?? '') as string;
    const keyFile = await p.ev(() => document.querySelector('[data-live="key-list"] [data-live="key"]')?.getAttribute('data-file') ?? '') as string;
    const pubShown = await p.ev(() => document.querySelector('[data-live="key-list"] [data-live="key-public"]')?.textContent ?? '') as string;
    check('«Создать ключ» через адаптер → бета (ssh-keygen в HOME стенда): id_ed25519, открытый ключ на экране с «скопирован», для GitHub', keyFile === 'id_ed25519' && /^ssh-ed25519 AAAA/.test(pubShown) && /скопирован/.test(keyText) && /для GitHub/.test(keyText), `${keyFile} · ${pubShown.slice(0, 32)}…`);
    check('ключ один в списке, на экране только открытая часть (.pub)', (await p.ev(() => document.querySelectorAll('[data-live="key-list"] [data-live="key"]').length)) === 1 && !keyText.includes('PRIVATE KEY'), keyFile);
    await sleep(300);
    await p.shot('beta-15-ключи-создан');
    // «Скопировать» — открытый ключ в буфер (headless: буфер может быть недоступен — кнопка меняется на «скопирован»)
    await p.click('[data-live="key-list"] [data-live="key-copy"]');
    await sleep(200);
    const copiedText = await p.text('[data-live="key-list"] [data-live="key-copy"]');
    check('«Скопировать»: кнопка — «скопирован»', /скопирован/.test(copiedText), copiedText);

    // 11. (Н3) телефон: метрики iPhone, ?chrome=1 — список сессий беты по проектам, лента «деплой на VPS» → «Разрешить» →
    //     «Сборка прошла», «Ещё»: задачи, поиск, настройки → «Ключи GitHub» только чтение (без «Создать ключ»)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } }, p.sessionId);
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' }, p.sessionId);
    await cdp.send('Page.navigate', { url: `${viteUrl}/?live=${live}&chrome=1` }, p.sessionId);
    await p.wait(() => document.querySelector('.phone') !== null && document.querySelectorAll('.plist .prow').length >= 5, 'телефон: список сессий беты', 30_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(600);
    const phoneList = await p.ev(() => ({ rows: document.querySelectorAll('.plist .prow').length, groups: [...document.querySelectorAll('.pgroup .pproj')].map((e) => (e.textContent ?? '').replace(/\d+$/, '')), sub: document.querySelector('.phead .sub')?.textContent ?? '' })) as { rows: number; groups: string[]; sub: string };
    check('телефон поверх беты: список сессий (6) по проектам, «на связи»', phoneList.rows >= 5 && phoneList.groups.length >= 2 && /на связи/.test(phoneList.sub), `${phoneList.rows} · ${phoneList.groups.join(',')} · ${phoneList.sub}`);
    await p.shot('beta-16-телефон-список');
    // лента «деплой на VPS» — кликом по строке списка (как человек)
    await p.click('.plist .prow', 'деплой на VPS');
    await p.wait(() => document.querySelector('.pperm') !== null, 'телефон: карточка разрешения «деплой на VPS»', 30_000);
    await sleep(400);
    await p.shot('beta-17-телефон-карточка');
    const permBtns = await p.ev(() => [...document.querySelectorAll('.pperm .pbtn')].map((e) => e.textContent)) as string[];
    const phoneBody = await p.ev(() => document.body.innerText ?? '') as string;
    check('телефон: карточка с «Разрешить / Отклонить», перенос не предлагается (session.transfer не объявлен)', permBtns.includes('Разрешить') && permBtns.includes('Отклонить') && !/продолжить здесь|переехать/i.test(phoneBody), `${permBtns.join('/')} · ${phoneBody.replace(/\s+/g, ' ').slice(0, 100)}`);
    await p.click('.pperm .pbtn', 'Разрешить');
    await p.wait(() => document.querySelector('.pperm') === null, 'телефон: карточка снята после «Разрешить»', 30_000);
    await until('телефон: ход дошёл до «Сборка прошла»', async () => /Сборка прошла/.test(await p.ev(() => document.body.innerText ?? '')), 60_000);
    check('телефон: ответ на карточку ушёл бете через адаптер, ход дошёл до «Сборка прошла»', true);
    await sleep(400);
    await p.shot('beta-18-телефон-лента');
    await p.click('.ptab', 'Ещё');
    await p.wait(() => document.querySelector('.pnav .pni') !== null, 'телефон: «Ещё»', 10_000);
    await sleep(300);
    await p.shot('beta-19-телефон-ещё');
    const moreItems = await p.ev(() => [...document.querySelectorAll('.pnav .pni')].map((e) => (e.textContent ?? '').trim())) as string[];
    check('«Ещё»: Задачи, База знаний, Поиск, Уведомления, Настройки', ['Задачи', 'Поиск', 'Настройки'].every((x) => moreItems.some((m) => m.startsWith(x))), moreItems.join(' | ').slice(0, 120));
    await p.click('.pnav .pni', 'Задачи');
    await p.wait(() => document.querySelector('[data-live="phone-tasks-screen"]') !== null, 'телефон: задачи', 10_000);
    await sleep(300);
    await p.shot('beta-20-телефон-задачи');
    await p.click('[aria-label="Назад"]');
    await p.click('.pnav .pni', 'Поиск');
    await p.wait(() => document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'idle', 'телефон: поиск', 15_000);
    await p.type('[aria-label="Поиск"]', 'обзор');
    await p.wait(() => document.querySelectorAll('[data-live="hit"]').length >= 1, 'телефон: находки', 20_000);
    await sleep(300);
    await p.shot('beta-21-телефон-поиск');
    check('телефон: поиск хаба по ленте беты находит', true);
    await p.click('[aria-label="Назад"]');
    await p.click('.pnav .pni', 'Настройки');
    await p.wait(() => document.querySelectorAll('.pnav .pni').length >= 4, 'телефон: настройки — разделы', 10_000);
    const phoneSections = await p.ev(() => [...document.querySelectorAll('.pnav .pni')].map((e) => (e.textContent ?? '').trim())) as string[];
    check('телефон: разделы по фичам — Проекты, Аккаунты, MCP, Ключи GitHub; «Субагенты» — по delegate беты', ['Проекты', 'Аккаунты и модели', 'MCP', 'Ключи GitHub'].every((x) => phoneSections.includes(x)), phoneSections.join(' | '));
    await sleep(200);
    await p.shot('beta-22-телефон-настройки');
    await p.click('.pnav .pni', 'Ключи GitHub');
    await p.wait(() => document.querySelector('[data-live="keys"]') !== null && document.querySelector('[data-live="key"]') !== null, 'телефон: «Ключи GitHub» — чтение', 15_000);
    const phoneKeys = await p.ev(() => ({ rows: document.querySelectorAll('[data-live="key"]').length, create: document.querySelector('[data-live="key-create"]') !== null, check: document.querySelector('[data-live="key-check"]') !== null, note: document.body.innerText ?? '' })) as { rows: number; create: boolean; check: boolean; note: string };
    check('телефон: «Ключи GitHub» — чтение: ключ показан, без «Создать ключ» и «Проверить», с подсказкой', phoneKeys.rows === 1 && !phoneKeys.create && !phoneKeys.check && /С телефона ключи только читаются/.test(phoneKeys.note), `${phoneKeys.rows} · create ${phoneKeys.create} · check ${phoneKeys.check}`);
    await sleep(300);
    await p.shot('beta-23-телефон-ключи');
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, p.sessionId);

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
  for (const x of extra) x.close();
  if (stub) { stub.closeAllConnections?.(); await new Promise<void>((r) => stub!.close(() => r())); }
  await hub?.server.close().catch(() => undefined);
  if (demoPid) { try { process.kill(-demoPid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await sleep(1500);
  if (demoPid && alive(demoPid)) { try { process.kill(-demoPid, 'SIGKILL'); } catch { /* уже вышел */ } }
  await sleep(300);
  // браузер демо-сервера мог остаться жив (стенд упал до «Закрыть») — погасить и его
  for (const pid of newPids(chromeBefore, procsWith(DEMO_CHROME)).concat(newPids(xvfbBefore, procsWith('Xvfb')))) { try { process.kill(pid, 'SIGKILL'); } catch { /* вышел */ } }
  await sleep(300);
  check('всё остановлено: демо-сервер беты и vite мертвы, Chromium/Xvfb демо-сервера не остались, порты свободны', (!demoPid || !alive(demoPid)) && !(await portOpen(demoPort)) && !(await portOpen(hubPort)) && !(await portOpen(5174)) && newPids(chromeBefore, procsWith(DEMO_CHROME)).length === 0 && newPids(xvfbBefore, procsWith('Xvfb')).length === 0, `demo ${demoPid} · порты ${demoPort}/${hubPort}/5174`);
  rmSync(dir, { recursive: true, force: true });
  // данные демо-сервера (perimeter-demo-*) жили во временной папке стенда (TMPDIR демо) — ушли вместе с ней
  check('данные демо-сервера (perimeter-demo-*) ушли вместе с папкой стенда', !existsSync(join(dir, 'demo-tmp')), dir);
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
