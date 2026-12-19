// Стенд «удалённый браузер в пульте» (этап 3, Э3-3): хост с подставным движком и настоящим Chromium (Linux с Xvfb —
// с окном на виртуальном экране, иначе headless; профиль — как у службы, <данные>/rb-profile во временной папке стенда),
// хаб с ProjectStore, dev-сервер пульта, http-заглушка (кнопка по центру кадра, поле, счётчик — кадры идут) и Chromium
// страницы пульта без окна. Сценарий: открыть сессию → палитра → карточка «Браузер» → Chromium на хосте запущен, первый
// кадр about:blank (снимок 1) → адрес заглушки + Enter → кадр страницы (снимок 2) → клик по кнопке на кадре (центр
// картинки) → заглушка нажала кнопку: адрес #button, текст изменился (снимок 3) → поле: клик и печать → «в поле: привет»
// (снимок 4) → ws-клиент без attach не получил ни кадра; уровень 1 attach — последний кадр → «Закрыть браузер» →
// «браузер закрыт · открыть заново» (снимок 5), Chromium и Xvfb хоста умерли → «открыть заново» → новый браузер с кадром
// (снимок 6) → всё остановлено: процессов браузера от стенда нет, временных профилей не осталось, порты свободны.
// Снимки — ~/.cache/tmp/perimeter-stand/browser, смотреть глазами.
//   npx tsx apps/web/scripts/browser-shot.mts      код выхода 0 — всё сошлось
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer as createNetServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium, findInPath } from '../../../packages/engine-host/src/panels/rbrowser.js';
import { ProjectStore, startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { RemoteBrowserManager, startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/browser');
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
    await this.mouse(pt.x, pt.y);
  }
  /** Клик по координатам страницы (как человек: press + release). */
  async mouse(x: number, y: number): Promise<void> {
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  /** Печать в сфокусированный элемент (keyDown с текстом на символ); '\\r' — Enter. */
  async type(text: string): Promise<void> {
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
  /** Центр картинки-кадра в карточке «Браузер» (или null — кадра нет). */
  frameCenter(): Promise<{ x: number; y: number; w: number; h: number } | null> {
    return this.ev(() => { const img = document.querySelector('[data-live="rb-frame"]') as HTMLImageElement | null; if (!img || !img.naturalWidth) return null; const r = img.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; });
  }
  /** Точка кадра (в координатах кадра W×H) → точка на странице. */
  async framePoint(fx: number, fy: number): Promise<{ x: number; y: number } | null> {
    return this.ev((ax: number, ay: number) => { const img = document.querySelector('[data-live="rb-frame"]') as HTMLImageElement | null; if (!img || !img.naturalWidth) return null; const r = img.getBoundingClientRect(); return { x: r.left + (ax / img.naturalWidth) * r.width, y: r.top + (ay / img.naturalHeight) * r.height }; }, fx, fy) as Promise<{ x: number; y: number } | null>;
  }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 150)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createNetServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });
/** Временные профили cc-rb-* во временной папке (браузер страницы пульта — с таким; после стенда новых не остаётся). */
const tmpProfiles = (): string[] => { const t = process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(); try { return readdirSync(t).filter((n) => n.startsWith('cc-rb-')).map((n) => join(t, n)); } catch { return []; } };
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Процессы, чья cwd — внутри папки; /proc/<pid>/cwd читается только для своих процессов. */
function procsIn(dir: string): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try { if (readlinkSync(`/proc/${d}/cwd`).startsWith(dir)) out.push(Number(d)); } catch { /* чужой или ушёл */ }
  }
  return out;
}
/** Дети этого процесса (PPid = наш pid) с признаком в командной строке: Chromium хоста, Xvfb. */
function childrenWith(marker: string): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try {
      if (!readFileSync(`/proc/${d}/status`, 'utf8').includes(`PPid:\t${process.pid}\n`)) continue;
      if (readFileSync(`/proc/${d}/cmdline`, 'utf8').includes(marker)) out.push(Number(d));
    } catch { /* чужой или ушёл */ }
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
  rb(type: 'event:rb.frame' | 'event:rb.state' | 'event:rb.exit', rbId: string): Array<Record<string, unknown>> { return this.frames.filter((f) => f['type'] === type && f['rbId'] === rbId); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── http-заглушка: кнопка по центру (клик по центру кадра), поле сверху, счётчик (кадры идут) ───────────────────
const STUB = `<!doctype html><html><head><meta charset="utf-8"><title>Стенд</title><style>
html,body{margin:0;height:100%;background:#e8f0fe;font:28px sans-serif;color:#123;overflow:hidden}
#b{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:60%;height:26%;font-size:34px;border-radius:14px;border:2px solid #3b6fd8;background:#fff;cursor:pointer}
#i{position:absolute;left:10%;top:8%;width:80%;height:11%;font-size:26px;padding:0 12px;border-radius:10px;border:2px solid #9ab}
#out{position:absolute;left:8%;right:8%;top:80%;white-space:normal;font-size:24px;font-weight:600;line-height:1.3}
</style></head><body>
<input id="i" placeholder="поле стенда">
<button id="b">Нажми меня</button>
<div id="out">счёт: <span id="n">0</span></div>
<script>
let n = 0;
setInterval(() => { n++; const el = document.getElementById('n'); if (el) el.textContent = n; }, 100);
document.getElementById('b').onclick = () => { document.getElementById('out').textContent = 'Кнопка нажата · счёт ' + n; location.hash = 'button'; };
document.getElementById('i').oninput = (e) => { document.getElementById('out').textContent = 'в поле: ' + e.target.value; location.hash = 'field:' + e.target.value; };
</script></body></html>`;

// ─── временные данные стенда ─────────────────────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-browser-shot-'));
const store = join(dir, 'store');
mkdirSync(join(dir, 'data'), { recursive: true });
const projectsFile = join(dir, 'data', 'projects.json');
// профиль браузера — как у службы (<данные>/rb-profile), здесь — во временной папке стенда
const rbProfile = join(dir, 'data', 'rb-profile');

const token = randomBytes(8).toString('hex');
const chromium = findChromium();
/** признак Chromium хоста в командной строке (браузер страницы пульта — другой: headless и временный профиль) */
const HOST_CHROME = `--user-data-dir=${rbProfile}`;
const xvfb = process.platform === 'linux' ? findInPath('Xvfb') : null;
if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
const rbrowser = new RemoteBrowserManager({ launcher: chromiumLauncher(chromium, { display: xvfb ? 'xvfb' : 'headless', profileDir: rbProfile }), idleMs: 60_000 });
if (process.env['RB_DEBUG'] === '1') {
  // отладка: какой ввод получает хост и что он шлёт в CDP
  const origInput = rbrowser.input.bind(rbrowser);
  rbrowser.input = async (id, i) => { console.log('  [rb] input', JSON.stringify(i)); return origInput(id, i); };
}
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io)), rbrowser } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
let stub: Server | null = null;
let pageDebug: ((why: string) => Promise<void>) | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
/** временные профили браузеров в папке TMPDIR до стенда — после стенда новых не остаётся */
const profilesBefore = new Set(tmpProfiles());

try {
  // http-заглушка на 127.0.0.1 (браузер хоста на этой же машине)
  stub = createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(STUB); });
  await new Promise<void>((r) => stub!.listen(0, '127.0.0.1', () => r()));
  const stubUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}/`;

  const hubPort = await freePort();
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  const projects = new ProjectStore(projectsFile, { defaultRoot: store, log: (l) => console.log('  [projects]', l) });
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, projects });
  await until('хаб связался с хостом', () => hub!.link.connected, 10000);

  // 1. проект «demo» → сессия в нём (ws-клиент уровня 2 — он же проверит адресность кадров)
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const hello = await c.hello();
  check('возможность rb объявлена хабом в ack на hello (Chromium на машине найден)', ((dataOf(hello)['features'] as string[]) ?? []).includes('rb'), JSON.stringify(dataOf(hello)['features']));
  const made = await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' });
  check('проект «demo» создан', made['ok'] === true, JSON.stringify(dataOf(made)).slice(0, 100));
  const demoId = String((dataOf(made)['project'] as { id: string }).id);
  const opened = await c.cmd({ type: 'cmd:session.new', projectId: demoId, name: 'Браузер' });
  check('сессия в проекте «demo» заведена', opened['ok'] === true, JSON.stringify(opened).slice(0, 120));
  const sid = String(dataOf(opened)['sessionId']);
  const none = await c.cmd({ type: 'cmd:rb.list' });
  check('браузеров на хосте нет (cmd:rb.list пуст)', none['ok'] === true && (dataOf(none)['browsers'] as unknown[]).length === 0, JSON.stringify(dataOf(none)));

  // 2. пульт: колонка → палитра → «Браузер»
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
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(-700), rb: document.querySelector('[data-live="rb"]')?.outerHTML.slice(0, 900) ?? null })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('browser-fail').catch(() => '');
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
    await p.wait(() => document.querySelector('[data-live="cards"]') !== null && document.querySelector('[data-live="diff"]') !== null, 'колонка карточек живой сессии', 30000);
    await sleep(500);
    await p.click('.cadd', 'Карточка');
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') !== null, 'палитра', 10000);
    const note = await p.ev(() => [...document.querySelectorAll('[aria-label="Добавить карточку"] .pi')].filter((e) => /Браузер/.test(e.textContent ?? '')).map((e) => [e.querySelector('span')?.textContent, e.getAttribute('data-live')])) as Array<[string, string | null]>;
    check('палитра: «Браузер» — живая, подпись «браузер на сервере», без пометки подставных', note.length === 1 && note[0]![0] === 'браузер на сервере' && note[0]![1] === null, JSON.stringify(note));
    await p.click('[aria-label="Добавить карточку"] .pi', 'Браузер');
    await p.wait(() => document.querySelector('[data-live="rb"]') !== null, 'карточка «Браузер» добавлена', 10000);
    await p.click('.cadd', 'Карточка'); // палитра закрывается
    await p.wait(() => document.querySelector('[aria-label="Добавить карточку"]') === null, 'палитра закрыта', 10000);
    // карточка запускает Chromium на хосте (about:blank), первый кадр в <img>
    await p.wait(() => document.querySelector('[data-live="rb"][data-phase="on"]') !== null, 'карточка «Браузер»: Chromium запущен', 40000);
    const rbId = (await p.ev(() => document.querySelector('[data-live="rb"]')?.getAttribute('data-url') ?? '')) as string;
    const list = await c.cmd({ type: 'cmd:rb.list' });
    const browsers = dataOf(list)['browsers'] as Array<{ rbId: string; url: string; width: number; height: number }>;
    check('хост: браузер карточки в списке (about:blank), Chromium хоста — процесс стенда', browsers.length === 1 && browsers[0]!.url === 'about:blank' && childrenWith(HOST_CHROME).length > 0, `${JSON.stringify(browsers)} · Chromium pids ${childrenWith(HOST_CHROME).length}`);
    await p.wait(() => document.querySelector('[data-live="rb-frame"]')?.getAttribute('src')?.startsWith('data:image/jpeg;base64,') === true, 'первый кадр (about:blank) в <img>', 30000);
    const frame0 = await p.ev(() => ({ frame: document.querySelector('[data-live="rb"]')?.getAttribute('data-frame'), phase: document.querySelector('[data-live="rb"]')?.getAttribute('data-phase') })) as { frame: string; phase: string };
    check('первый кадр: <img src=data:image/jpeg;base64>, размер кадра = окно сцены (320–… × 240–…)', frame0.phase === 'on' && /^\d+×\d+$/.test(frame0.frame), `${frame0.frame} · ${rbId}`);
    await sleep(400);
    await p.shot('browser-1-запущен-about-blank');

    // 3. адрес заглушки → Enter: кадр страницы-заглушки
    await p.click('[data-live="rb-url"]');
    await p.type(`${stubUrl}\r`);
    await p.wait((u: string) => (document.querySelector('[data-live="rb"]')?.getAttribute('data-url') ?? '') === u, 'адрес страницы — заглушка', 20000, stubUrl);
    await sleep(1200); // кадры идут (счётчик), карточка показывает самый свежий
    const frameSrc = (): Promise<string> => p.ev(() => document.querySelector('[data-live="rb-frame"]')?.getAttribute('src') ?? '') as Promise<string>;
    const src1 = await frameSrc();
    await until('кадры обновляются (счётчик заглушки)', async () => (await frameSrc()) !== src1, 10000);
    check('navigate по Enter: адрес в state, кадры обновляются', true);
    await sleep(300);
    await p.shot('browser-2-заглушка');

    // 4. клик по кнопке на кадре (центр картинки — кнопка заглушки по центру) → страница изменилась (#button, текст)
    const center = await p.frameCenter();
    check('кадр показан картинкой (натуральный размер > 0)', center !== null, JSON.stringify(center));
    await p.mouse(center!.x, center!.y);
    if (process.env['RB_DEBUG'] === '1') console.log('DBG focus after button:', await p.ev(() => document.activeElement?.outerHTML.slice(0, 120)));
    await p.wait(() => (document.querySelector('[data-live="rb"]')?.getAttribute('data-url') ?? '').endsWith('#button'), 'кнопка нажата: адрес страницы #button', 15000);
    await sleep(600);
    await p.shot('browser-3-кнопка-нажата');

    // 5. поле: клик по полю (кадр: центр поля — x 50 %, y 13,5 % его высоты — в пикселях кадра) и печать → «в поле: привет»
    const [fw, fh] = frame0.frame === '' ? [332, 300] : (await p.ev(() => document.querySelector('[data-live="rb"]')?.getAttribute('data-frame') ?? '') as string).split('×').map(Number);
    const field = await p.framePoint(fw! / 2, Math.round(fh! * 0.135));
    await p.mouse(field!.x, field!.y);
    await sleep(300);
    if (process.env['RB_DEBUG'] === '1') console.log('DBG focus after field:', await p.ev(() => document.activeElement?.outerHTML.slice(0, 120)));
    await p.type('привет');
    await p.wait(() => (document.querySelector('[data-live="rb"]')?.getAttribute('data-url') ?? '').includes('#field:'), 'печать в поле дошла: адрес #field:', 15000);
    await sleep(600);
    await p.shot('browser-4-поле');

    // 6. адресность: ws-клиент без attach не получил ни кадра; уровень 1 attach — последний кадр и state
    check('вывод адресный: ws-клиент без attach не получил ни кадра', c.rb('event:rb.frame', browsers[0]!.rbId).length === 0 && c.rb('event:rb.exit', browsers[0]!.rbId).length === 0, `${c.frames.filter((f) => String(f['type']).startsWith('event:rb.')).length} кадров`);
    const old = await Client.open(`ws://127.0.0.1:${hubPort}`);
    await old.hello(1);
    const att = await old.cmd({ type: 'cmd:rb.attach', rbId: browsers[0]!.rbId });
    await until('уровень 1: последний кадр сразу', () => old.rb('event:rb.frame', browsers[0]!.rbId).length > 0, 10000);
    check('уровень 1 (старое окно): attach → последний кадр сразу, state с адресом', att['ok'] === true && old.rb('event:rb.state', browsers[0]!.rbId).length > 0, JSON.stringify(dataOf(att)).slice(0, 100));

    // 7. «Закрыть браузер» → «браузер закрыт · открыть заново»; Chromium и Xvfb хоста умерли; exit пришёл уровню 1
    const chromePids = childrenWith(HOST_CHROME);
    const screens = childrenWith('Xvfb');
    await p.click('[aria-label="Браузер"] [aria-label="Закрыть браузер"]');
    await p.wait(() => document.querySelector('[data-live="rb"][data-phase="exited"]') !== null && document.querySelector('[data-live="rb-exited"]') !== null, 'браузер закрыт', 15000);
    await until('exit пришёл уровню 1', () => old.rb('event:rb.exit', browsers[0]!.rbId).length > 0, 10000);
    await until('Chromium хоста умер', () => chromePids.every((x) => !alive(x)), 10000);
    check('«Закрыть браузер»: карточка «браузер закрыт · открыть заново», exit подписчику уровня 1, Chromium и Xvfb хоста умерли', /браузер закрыт/.test(await p.text('[data-live="rb-exited"]')) && /открыть заново/.test(await p.text('[data-live="rb-exited"]')) && screens.every((x) => !alive(x)), `${chromePids.join(',')} · Xvfb ${screens.join(',')}`);
    check('профиль браузера пережил закрытие (куки/входы живут до явной уборки): папка на месте', readdirSync(rbProfile).length > 0, rbProfile);
    await sleep(400);
    await p.shot('browser-5-закрыт');

    // 8. «открыть заново» → новый браузер (другой rbId), кадр
    await p.click('[data-live="rb-exited"] .lnk2', 'открыть заново');
    await p.wait(() => document.querySelector('[data-live="rb"][data-phase="on"]') !== null && (document.querySelector('[data-live="rb-frame"]')?.getAttribute('src') ?? '').startsWith('data:image/jpeg'), 'новый браузер с кадром', 40000);
    const list2 = await c.cmd({ type: 'cmd:rb.list' });
    const b2 = (dataOf(list2)['browsers'] as Array<{ rbId: string }>)[0];
    check('«открыть заново»: новый браузер (другой rbId), about:blank, кадр', b2 !== undefined && b2.rbId !== browsers[0]!.rbId, `${browsers[0]!.rbId.slice(0, 8)} → ${b2?.rbId.slice(0, 8)}`);
    await sleep(300);
    await p.shot('browser-6-заново');
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));
  } catch (e) {
    if (pageDebug) await pageDebug(String((e as Error).message)).catch(() => undefined);
    throw e;
  } finally {
    if (cdp) { try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* уже */ } cdp.close(); }
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }
  c.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  if (stub) await new Promise<void>((r) => stub!.close(() => r()));
  await hub?.server.close().catch(() => undefined);
  // host.close() → panels.stop() → rbrowser.stopAll(): все браузеры гасятся, хост дожидается выхода (профиль убран — он во временной папке стенда)
  await host.close();
  await sleep(500);
  const left = childrenWith('Xvfb').concat(childrenWith(HOST_CHROME)).concat(childrenWith('--remote-debugging-port='));
  const procs = procsIn(dir);
  const profiles = tmpProfiles().filter((x) => !profilesBefore.has(x));
  check('всё остановлено: Chromium и Xvfb хоста умерли (host.close → stopAll), браузер страницы убран, процессов с cwd во временной папке нет, временных профилей не осталось', left.length === 0 && procs.length === 0 && profiles.length === 0, `браузеров ${left.length} · cwd ${procs.length} · профилей ${profiles.length}`);
  check('порты свободны: 5174 (dev-сервер)', !(await portOpen(5174)), '');
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
