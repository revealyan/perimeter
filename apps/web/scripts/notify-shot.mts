// Стенд «уведомления» (этап 3, Э3-7c): настоящий хаб, хост с подставным движком (генератор сообщений SDK), dev-сервер
// пульта и настоящий Chromium без окна. Заглушки на странице (до скриптов): Notification API (в headless его нет:
// permission 'default', requestPermission → 'granted', показанное — в window.__notes) и document.hasFocus (headless-
// страница всегда «в фокусе», Emulation.setFocusEmulationEnabled это не меняет — проверено; возвращает window.__focus);
// окно приложения — подставное (настоящий MessageChannel из самой страницы: handshake-кадр с портом, ответы окна пишет
// тест). Настоящий фокус окна — Electron-стенд apps/desktop/scripts/notify-shot.mts. Сценарий:
//   1. пульт без моста, вкладка без фокуса: чужая сессия «уведомления»
//      закончила ход → тост «Ход завершён · уведомления» с «Открыть»; браузер ещё не разрешён — уведомления ОС нет;
//   2. «Открыть» в тосте → сессия открыта; вкладка в фокусе — свой ход кончился: тост «Ход завершён»,
//      уведомления нет («не перед глазами»); без фокуса — тост и уведомление «perimeter · уведомления — ход завершён · …»;
//   3. «Настройки → Общие → Уведомления»: три правила, «Уведомления браузера» — «ещё не разрешены» и кнопка «Разрешить» →
//      «разрешены» → уведомление браузера показано (заглушка); выключенное правило — без тоста → снимок;
//   4. чужая сессия спросила разрешение (Edit) → тост «Ждёт разрешения: Edit · …» с «Открыть» и уведомление
//      «ждёт разрешения: Edit» → снимок; открыть её (карточка перевыпущена хабом — дубля нет) → разрешить → ход чужой
//      завершён в открытой — только тост; ошибка хода → «Ход прерван · …» / «ход прерван · Ход упёрся в лимит шагов»;
//      ход, остановленный человеком, — молча;
//   5. окно приложения: адрес с bridge=1&conn, handshake из страницы → пульт шлёт { type: 'perimeter:notify', title, body }
//      по порту (заглушка окна отвечает ok), браузерное API не зовётся; в настройках — «окно приложения»; bridge=local — то же.
// Снимки — ~/.cache/tmp/perimeter-stand/notify, смотреть глазами.
//   npx tsx apps/web/scripts/notify-shot.mts      код выхода 0 — всё сошлось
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
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { fakeQuery, newIo, resultMsg, sleep, userText, type FakeIo } from '../../../packages/engine-host/src/testkit.js';
import type { SdkMsg } from '../../../packages/engine/src/session/types.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/notify');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown | Promise<unknown>;

/* ─── подставной движок: по словам реплики — свой ход ─── */
const msg = (): string => `m-${randomBytes(4).toString('hex')}`;
const t = (text: string): SdkMsg => ({ type: 'assistant', message: { id: msg(), content: [{ type: 'text', text }] } } as unknown as SdkMsg);
const initMsg = (): SdkMsg => ({ type: 'system', subtype: 'init', tools: ['Bash', 'Read', 'Edit'], mcp_servers: [], model: 'claude-fake', permissionMode: 'default' } as unknown as SdkMsg);
/** Ход прервал человек (Esc) — сценарий заканчивает генератор итогом «остановлен», как SDK. */
class Stopped extends Error {}
async function pause(io: FakeIo, ms: number): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (io.closed || io.interrupted > 0) throw new Stopped();
    if (Date.now() >= end) return;
    await sleep(Math.min(5, end - Date.now()));
  }
}
let inited = false;
async function* script(io: FakeIo): AsyncGenerator<SdkMsg> {
  let n = 0;
  for (;;) {
    while (io.received.length <= n) { if (io.closed) return; await sleep(5); }
    const text = userText(io.received[n]!);
    n++;
    if (!inited) { inited = true; yield initMsg(); }
    try {
      if (/^спроси/.test(text)) {
        // карточка разрешения (Edit): ждёт ответа человека; после «разрешить» — ответ и итог
        const r = await io.hooks!.canUseTool('Edit', { file_path: '/proj/a.txt', old_string: 'a', new_string: 'b' });
        if (r.behavior !== 'allow') { yield resultMsg('отказ'); continue; }
        yield t('Правку разрешили — внёс, тесты зелёные.');
        await pause(io, 150);
        yield resultMsg('готово');
        continue;
      }
      if (/^сбой/.test(text)) {
        yield t('Начал — и упёрся в лимит.');
        await pause(io, 100);
        yield { type: 'result', subtype: 'error_max_turns', is_error: true, result: 'Ход упёрся в лимит шагов', num_turns: 40, duration_ms: 900 } as unknown as SdkMsg;
        continue;
      }
      if (/^стоп/.test(text)) {
        try { for (let i = 1; ; i++) { yield t(`печатаю ${i}`); await pause(io, 150); } } catch (e) { if (!(e instanceof Stopped)) throw e; }
        io.interrupted = Math.max(0, io.interrupted - 1);
        yield { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'interrupted by user', num_turns: 1, duration_ms: 10 } as unknown as SdkMsg;
        continue;
      }
      yield t('Проверил карточки приложений на стенде — всё сошлось.');
      await pause(io, 200);
      yield resultMsg('готово');
    } catch (e) {
      if (!(e instanceof Stopped)) throw e;
      io.interrupted = Math.max(0, io.interrupted - 1);
      yield { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'interrupted by user', num_turns: 1, duration_ms: 10 } as unknown as SdkMsg;
    }
  }
}

/* ─── стенд ─── */
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-notify-shot-'));
const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), script) } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${info ? ` — ${info}` : ''}`); };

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
    console.log('shot', file);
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
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLTextAreaElement | HTMLInputElement | null; if (!el) return false; el.focus(); el.select(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 300));
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
  /** Выражение строкой (внутренние колбэки функций tsx оборачивает в __name — в странице его нет). */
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
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });

/**
 * Заглушки на странице (до скриптов): Notification API (headless его не показывает: permission 'default', requestPermission →
 * 'granted'; показанное — в window.__notes) и document.hasFocus (headless-страница всегда «в фокусе», CDP
 * Emulation.setFocusEmulationEnabled это не меняет — проверено на стенде): возвращает window.__focus (по умолчанию false).
 */
const FAKE_NOTIFICATION = `(() => {
  const notes = (window.__notes = []);
  window.__focus = false;
  Object.defineProperty(document, 'hasFocus', { value: () => window.__focus === true, configurable: true });
  // разрешение — как у браузера: переживает перезагрузку (localStorage стенда)
  class N {
    static permission = localStorage.getItem('__stand-notify-perm') === 'granted' ? 'granted' : 'default';
    static requestPermission() { N.permission = 'granted'; localStorage.setItem('__stand-notify-perm', 'granted'); return Promise.resolve('granted'); }
    // как в браузере: уведомление показывается при создании (show() в HTML5 API нет — оставлен заглушкой)
    constructor(title, o) { this.title = title; this.body = o && o.body; notes.push({ title, body: o && o.body }); }
    show() {}
  }
  Object.defineProperty(window, 'Notification', { value: N, configurable: true, writable: true });
})();`;

/** Клиент уровня 2 на настоящем сокете — сторонний: завести сессию, отправить реплику, ответить на карточку, остановить ход. */
class Client {
  private n = 0;
  readonly frames: Array<Record<string, unknown>> = [];
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      this.frames.push(f);
      if (this.frames.length > 2000) this.frames.splice(0, 1000);
      const p = typeof f['id'] === 'string' ? this.pending.get(f['id']) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f['id'] as string);
      p.res(f);
    });
  }
  static open(u: string): Promise<Client> { return new Promise((res, rej) => { const ws = new WebSocket(u); ws.once('open', () => res(new Client(ws))); ws.once('error', rej); }); }
  cmd(frame: object): Promise<Record<string, unknown>> {
    const id = `w${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  async hello(): Promise<void> { await this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, client: { name: 'notify-shot', version: '0' } }); }
  /** Ждать кадр типа с sessionId (уже пришедший — тоже; filter — уточнение, например state). */
  waitFor(type: string, sessionId: string, ms = 15000, filter: (f: Record<string, unknown>) => boolean = () => true): Promise<Record<string, unknown>> {
    const hit = () => this.frames.find((f) => f['type'] === type && f['sessionId'] === sessionId && filter(f));
    const got = hit();
    if (got) return Promise.resolve(got);
    return new Promise((res, rej) => {
      const on = (d: WebSocket.RawData): void => { const f = JSON.parse(String(d)) as Record<string, unknown>; if (f['type'] === type && f['sessionId'] === sessionId && filter(f)) { clearTimeout(timer); this.ws.off('message', on); res(f); } };
      const timer = setTimeout(() => { this.ws.off('message', on); rej(new Error(`нет кадра ${type} за ${ms} мс`)); }, ms);
      this.ws.on('message', on);
    });
  }
  close(): void { this.ws.close(); }
}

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
    const attach = async (): Promise<Page> => {
      const t = (await cdp!.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      targets.push(t.targetId);
      const s = (await cdp!.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as { sessionId: string };
      await cdp!.send('Page.enable', {}, s.sessionId);
      await cdp!.send('Runtime.enable', {}, s.sessionId);
      await cdp!.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s.sessionId);
      await cdp!.send('Page.addScriptToEvaluateOnNewDocument', { source: FAKE_NOTIFICATION }, s.sessionId);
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
    /** «Вкладка в фокусе / без фокуса» — заглушка document.hasFocus (см. FAKE_NOTIFICATION). */
    const focus = (on: boolean): Promise<unknown> => p.evalString(`window.__focus = ${on}; 'ok'`);
    const mount = async (p: Page, extra = ''): Promise<void> => {
      await cdp!.send('Page.navigate', { url: `${base}/?live=${live}${extra}` }, p.sessionId);
      await p.wait(() => !!document.querySelector('.win') && document.querySelectorAll('textarea').length > 0, 'пульт смонтирован', 60000);
      await p.ev(async () => { await document.fonts.ready; });
      await p.wait(() => { const x = document.querySelector('[data-live="server"]')?.textContent ?? ''; return /на связи/.test(x) && /сесси/.test(x); }, 'хаб на связи, список сессий получен', 30000);
    };
    const toast = (p: Page): Promise<{ text: string; open: string | null; icon: string | null } | null> => p.ev(() => { const el = document.querySelector('.toast'); return el ? { text: el.textContent ?? '', open: el.querySelector('button.undo:not([aria-label])')?.textContent ?? null, icon: el.getAttribute('data-toast') } : null; });
    const notes = (p: Page): Promise<Array<{ title: string; body: string }>> => p.evalString('window.__notes ?? []');
    const calm = (): InPage => () => document.querySelector('.mhead .st') === null;
    const sidOf = (p: Page): Promise<string> => p.ev(() => new URLSearchParams(location.search).get('id') ?? '');

    const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
    await c.hello();
    const made = async (name: string): Promise<string> => {
      const r = await c.cmd({ type: 'cmd:session.new', name, cwd: dir });
      const id = String((r['data'] as { sessionId?: unknown })?.sessionId ?? '');
      if (!id) throw new Error(`сессия «${name}» не завелась: ${JSON.stringify(r).slice(0, 200)}`);
      return id;
    };
    const send = (sessionId: string, text: string): Promise<Record<string, unknown>> => c.cmd({ type: 'cmd:message.send', sessionId, text });

    // 1. пульт без моста (view=new), вкладка без фокуса: чужая сессия закончила ход → тост с «Открыть»; браузер не разрешён — уведомления ОС нет
    console.log('\n1. чужая сессия: ход кончился, пульт не в фокусе');
    const p = await attach();
    await focus(false);
    await mount(p, '&view=new');
    const focused0 = await p.evalString('({ hidden: document.hidden, focus: document.hasFocus(), real: null })');
    check('вкладка без фокуса: document.hasFocus() false (заглушка: headless-страница всегда в фокусе), не скрыта', focused0.focus === false && focused0.hidden === false, JSON.stringify(focused0));
    const sidA = await made('уведомления');
    await send(sidA, 'ход: проверь карточки');
    await c.waitFor('event:turn.result', sidA);
    await p.wait(() => document.querySelector('.toast') !== null, 'тост о конце хода', 10000);
    const toast1 = await toast(p);
    check('чужая сессия, не в фокусе: тост «Ход завершён · уведомления» с «Открыть» (иконка ✓)', toast1?.text === 'Ход завершён · уведомленияОткрыть' && toast1.open === 'Открыть' && toast1.icon === 'check', JSON.stringify(toast1));
    check('браузер ещё не разрешал уведомления — уведомления ОС нет (только тост)', (await notes(p)).length === 0 && (await p.ev(() => Notification.permission)) === 'default');
    await sleep(300);
    await p.shot('notify-1-тост-чужая');
    // «Открыть» → сессия открыта (лента), тост погашен
    await p.click('.toast .undo', 'Открыть');
    await p.wait(() => document.querySelector('.toast') === null, 'тост закрыт после «Открыть»', 5000);
    await until('сессия открыта по адресу', async () => (await sidOf(p)) === sidA, 5000);
    await p.wait(() => document.querySelectorAll('.fcol > *').length > 0, 'лента сессии A', 15000);
    check('«Открыть» в тосте ведёт в сессию (лента загружена)', true);

    // 2. вкладка в фокусе, открыта своя сессия: ход кончился — только тост; без фокуса — тост и уведомление
    console.log('\n2. своя сессия: в фокусе — только тост; без фокуса — тост и уведомление ОС');
    await focus(true);
    await send(sidA, 'ход: ещё раз');
    await c.waitFor('event:turn.result', sidA);
    await p.wait(calm(), 'ход закончился', 15000);
    await p.wait(() => document.querySelector('.toast') !== null, 'тост о конце своего хода', 10000);
    const toast2 = await toast(p);
    check('своя сессия в фокусе: тост «Ход завершён» без имени и без «Открыть»; уведомления ОС нет (правило «не перед глазами»)', toast2?.text === 'Ход завершён' && toast2.open === null && (await notes(p)).length === 0, JSON.stringify(toast2));
    await sleep(300);
    await p.shot('notify-2-тост-своя');
    await p.ev(() => { (document.querySelector('.toast .ic-x') as HTMLElement).click(); });
    await p.wait(() => document.querySelector('.toast') === null, 'тост закрыт', 5000);
    await focus(false);
    await send(sidA, 'ход: в третий раз');
    await c.waitFor('event:turn.result', sidA);
    await p.wait(() => document.querySelector('.toast') !== null, 'тост о конце хода без фокуса', 10000);
    const toast3 = await toast(p);
    check('своя сессия без фокуса: тост «Ход завершён»', toast3?.text === 'Ход завершён' && (await notes(p)).length === 0, JSON.stringify(toast3));
    check('…но браузер ещё не разрешён — уведомления ОС по-прежнему нет (только тост)', (await notes(p)).length === 0);

    // 3. настройки: правила и разрешение браузера
    console.log('\n3. «Настройки → Общие → Уведомления»');
    await cdp!.send('Page.navigate', { url: `${base}/?live=${live}&view=settings&section=general` }, p.sessionId);
    await p.wait(() => document.querySelector('[data-live="general"]') !== null, 'страница «Общие»', 30000);
    const rows = await p.ev(() => ({ heads: [...document.querySelectorAll('.sec')].map((e) => e.textContent ?? ''), rows: [...document.querySelectorAll('.set .tt b')].map((e) => e.textContent ?? ''), switches: [...document.querySelectorAll('.set [role="switch"]')].map((e) => `${e.getAttribute('aria-label')}=${e.getAttribute('aria-checked')}`), perm: document.querySelector('[data-notify-permission]')?.getAttribute('data-notify-permission') ?? null, permText: document.querySelector('[data-notify-permission]')?.textContent ?? null, btn: [...document.querySelectorAll('.set button')].map((b) => b.textContent ?? '') }));
    check('раздел «Уведомления» в живом режиме: три правила включены, «Уведомления браузера» — ещё не разрешены, кнопка «Разрешить»', rows.heads.includes('Уведомления') && JSON.stringify(rows.switches) === JSON.stringify(['Уведомлять о конце хода=true', 'О карточках разрешения=true', 'Только когда пульт не перед глазами=true']) && rows.perm === 'default' && rows.permText === 'ещё не разрешены' && rows.btn.includes('Разрешить'), JSON.stringify(rows));
    await sleep(300);
    await p.shot('notify-3-настройки-до');
    await p.click('.set button', 'Разрешить');
    await p.wait(() => document.querySelector('[data-notify-permission]')?.getAttribute('data-notify-permission') === 'granted', 'разрешение получено', 5000);
    const afterAsk = await p.ev(() => ({ perm: document.querySelector('[data-notify-permission]')?.textContent ?? null, btn: [...document.querySelectorAll('.set button')].map((b) => b.textContent ?? '') }));
    check('«Разрешить» → Notification.requestPermission → «разрешены», кнопки больше нет', afterAsk.perm === 'разрешены' && !afterAsk.btn.includes('Разрешить'), JSON.stringify(afterAsk));
    // правило выключено — тоста нет; включено — снова есть (и теперь уведомление браузера)
    await p.click('.set [role="switch"][aria-label="Уведомлять о конце хода"]');
    await p.wait(() => document.querySelector('.set [role="switch"][aria-label="Уведомлять о конце хода"]')?.getAttribute('aria-checked') === 'false', 'правило выключено', 5000);
    await send(sidA, 'ход: правило выключено');
    await c.waitFor('event:turn.result', sidA);
    await sleep(1200);
    check('правило «Уведомлять о конце хода» выключено: ни тоста, ни уведомления', (await toast(p)) === null && (await notes(p)).length === 0);
    await p.click('.set [role="switch"][aria-label="Уведомлять о конце хода"]');
    await p.wait(() => document.querySelector('.set [role="switch"][aria-label="Уведомлять о конце хода"]')?.getAttribute('aria-checked') === 'true', 'правило включено', 5000);
    // правило запоминается: перезагрузка страницы (метка старого окна уходит) — настройки те же, разрешение — как у браузера
    await p.evalString(`window.__old = 1; 'ok'`);
    await cdp!.send('Page.reload', {}, p.sessionId);
    await p.wait(() => (window as unknown as { __old?: number }).__old === undefined && document.querySelector('[data-live="general"]') !== null && document.querySelectorAll('.set [role="switch"]').length > 0, 'страница «Общие» после перезагрузки', 30000);
    const kept = await p.ev(() => [...document.querySelectorAll('.set [role="switch"]')].map((e) => `${e.getAttribute('aria-label')}=${e.getAttribute('aria-checked')}`));
    check('настройки запоминаются (перезагрузка): правило включено, разрешение браузера сохранено', kept.includes('Уведомлять о конце хода=true') && (await p.ev(() => document.querySelector('[data-notify-permission]')?.getAttribute('data-notify-permission'))) === 'granted', JSON.stringify(kept));
    await sleep(300);
    await p.shot('notify-4-настройки-после');
    // теперь вне фокуса и в разделе настроек (другая «сессия») — ход чужой сессии: тост и уведомление браузера
    await send(sidA, 'ход: браузер разрешён');
    await c.waitFor('event:turn.result', sidA);
    await p.wait(() => document.querySelector('.toast') !== null, 'тост о конце хода', 10000);
    await sleep(800);
    await p.wait(() => (document.querySelector('.toast') !== null) && (window as unknown as { __notes?: unknown[] }).__notes!.length > 0, 'уведомление браузера', 5000);
    const n1 = await notes(p);
    check('разрешено и не перед глазами: уведомление браузера «perimeter · уведомления» / «ход завершён» + тост с «Открыть»', n1.length === 1 && n1[0]!.title === 'perimeter · уведомления' && n1[0]!.body === 'ход завершён', JSON.stringify(n1));
    await p.ev(() => { (document.querySelector('.toast .ic-x') as HTMLElement).click(); });

    // 4. карточка разрешения чужой сессии: тост «Ждёт разрешения: Edit · …», уведомление; перевыпуск при открытии — без дубля; ошибка хода; остановленный — молча
    console.log('\n4. карточка разрешения, ошибка хода, остановленный ход');
    const sidB = await made('правка');
    const done = send(sidB, 'спроси: правку a.txt');
    await c.waitFor('event:permission.request', sidB);
    await p.wait(() => document.querySelector('.toast') !== null, 'тост о карточке', 10000);
    const toastP = await toast(p);
    const nP = await notes(p);
    check('чужая сессия спросила разрешение: тост «Ждёт разрешения: Edit · правка» (колокольчик, «Открыть»), уведомление «ждёт разрешения: Edit»', toastP?.text === 'Ждёт разрешения: Edit · правкаОткрыть' && toastP.icon === 'bell' && nP.length === 2 && nP[1]!.title === 'perimeter · правка' && nP[1]!.body === 'ждёт разрешения: Edit', JSON.stringify({ toastP, nP: nP.slice(1) }));
    await sleep(300);
    await p.shot('notify-5-тост-разрешение');
    // открыть её: хаб досылает висящую карточку (перевыпуск, тот же requestId) — дубля тоста и уведомления нет
    await p.click('.toast .undo', 'Открыть');
    await until('сессия B открыта', async () => (await sidOf(p)) === sidB, 5000);
    await p.wait(() => [...document.querySelectorAll('.fcol button')].some((b) => b.textContent === 'Разрешить'), 'карточка разрешения в ленте', 15000);
    await sleep(1500);
    const toastAfterOpen = await toast(p);
    check('карточка перевыпущена при открытии сессии (тот же requestId): без второго тоста и уведомления (дедуп)', toastAfterOpen === null && (await notes(p)).length === 2, JSON.stringify(toastAfterOpen));
    // разрешить со стороны (другой клиент): ход завершился в открытой сессии без фокуса → тост «Ход завершён» и уведомление
    await c.cmd({ type: 'cmd:permission.respond', sessionId: sidB, requestId: (await c.waitFor('event:permission.request', sidB))['requestId'], behavior: 'allow' });
    await done;
    await c.waitFor('event:turn.result', sidB);
    await p.wait(() => document.querySelector('.toast') !== null, 'тост о конце хода B', 10000);
    await p.wait(() => (window as unknown as { __notes?: unknown[] }).__notes!.length > 2, 'уведомление о конце хода B', 5000);
    const nB = (await notes(p))[2];
    const toastB = await toast(p);
    check('разрешена — ход чужой завершён (открыта, без фокуса): тост «Ход завершён», уведомление «ход завершён · Правку разрешили — внёс, тесты зелёные.»', toastB?.text === 'Ход завершён' && nB?.body === 'ход завершён · Правку разрешили — внёс, тесты зелёные.', JSON.stringify({ toastB, nB }));
    await p.ev(() => { (document.querySelector('.toast .ic-x') as HTMLElement).click(); });
    await p.wait(() => document.querySelector('.toast') === null, 'тост закрыт', 5000);
    // ошибка хода
    await send(sidB, 'сбой: упрись в лимит');
    await c.waitFor('event:turn.result', sidB);
    await p.wait(() => document.querySelector('.toast[data-toast="warn"]') !== null, 'тост о прерванном ходе', 10000);
    await p.wait(() => (window as unknown as { __notes?: unknown[] }).__notes!.length > 3, 'уведомление о прерванном ходе', 5000);
    const nE = (await notes(p))[3];
    const toastE = await toast(p);
    check('ошибка хода: тост «Ход прерван» (⚠), уведомление «ход прерван · Ход упёрся в лимит шагов»', toastE?.text === 'Ход прерван' && toastE.icon === 'warn' && nE?.body === 'ход прерван · Ход упёрся в лимит шагов', JSON.stringify({ toastE, nE }));
    await sleep(300);
    await p.shot('notify-6-тост-прерван');
    await p.ev(() => { (document.querySelector('.toast .ic-x') as HTMLElement).click(); });
    await p.wait(() => document.querySelector('.toast') === null, 'тост закрыт', 5000);
    // остановленный человеком ход — молча
    c.frames.length = 0; // ждём именно новый кадр «работает» (старые состояния этой сессии — в буфере)
    await send(sidB, 'стоп: печатай пока не остановят');
    await c.waitFor('event:session.state', sidB, 10_000, (f) => f['state'] === 'working');
    await c.cmd({ type: 'cmd:interrupt', sessionId: sidB });
    const tr = await c.waitFor('event:turn.result', sidB);
    await sleep(1500);
    check('ход, остановленный человеком (interrupted: true), — ни тоста, ни уведомления', tr['interrupted'] === true && (await toast(p)) === null && (await notes(p)).length === 4, JSON.stringify({ interrupted: tr['interrupted'], notes: (await notes(p)).length }));

    // 5. окно приложения: bridge=1&conn — handshake из страницы (MessageChannel), уведомление — по порту, браузер не зовётся
    console.log('\n5. окно приложения (мост): perimeter:notify по порту, без браузерного API');
    for (const mode of ['1', 'local'] as const) {
      await cdp!.send('Page.navigate', { url: `${base}/?live=${live}&view=new&bridge=${mode}&conn=${mode === '1' ? 'c-stand' : 'local-v2'}` }, p.sessionId);
      await p.wait(() => !!document.querySelector('.win') && document.querySelectorAll('textarea').length > 0, 'пульт смонтирован (мост)', 60000);
      await p.wait(() => { const x = document.querySelector('[data-live="server"]')?.textContent ?? ''; return /на связи/.test(x); }, 'хаб на связи (мост)', 30000);
      // окно — подставное: настоящий MessageChannel, handshake-кадр «не от самого себя» (source null) с портом; ответы окна — в __bridge
      const handshake = await p.evalString(`(() => {
        const ch = new MessageChannel();
        window.__bridge = [];
        ch.port2.onmessage = (ev) => { const f = ev.data; window.__bridge.push(f); if (typeof f.id === 'number') ch.port2.postMessage({ id: f.id, type: f.type, ok: true }); };
        ch.port2.start();
        window.dispatchEvent(new MessageEvent('message', { data: { type: 'perimeter:bridge:port', conn: 'c-stand', local: false }, ports: [ch.port1] }));
        return 'ok';
      })()`);
      check(`bridge=${mode}: handshake-кадр с портом из страницы принят пультом`, handshake === 'ok');
      const before = (await notes(p)).length;
      const sidC = await made(`мост-${mode}`);
      await send(sidC, 'ход: через окно');
      await c.waitFor('event:turn.result', sidC);
      await p.wait(() => document.querySelector('.toast') !== null, 'тост о конце хода (мост)', 10000);
      await p.wait(() => ((window as unknown as { __bridge?: Array<{ type?: string }> }).__bridge ?? []).filter((f) => f.type === 'perimeter:notify').length > 0, 'кадр perimeter:notify по порту', 5000);
      const frames = (await p.evalString('window.__bridge')) as Array<{ id?: number; type: string; title?: string; body?: string }>;
      const nf = frames.find((f) => f.type === 'perimeter:notify');
      check(`bridge=${mode}: в приложении уведомление ушло окну по мосту { id, type: 'perimeter:notify', title, body }, браузерное API не звалось`, !!nf && typeof nf.id === 'number' && nf.title === `perimeter · мост-${mode}` && nf.body === 'ход завершён' && (await notes(p)).length === before, JSON.stringify(frames).slice(0, 300));
      if (mode === '1') {
        await cdp!.send('Page.navigate', { url: `${base}/?live=${live}&view=settings&section=general&bridge=1&conn=c-stand` }, p.sessionId);
        await p.wait(() => document.querySelector('[data-live="general"]') !== null, 'страница «Общие» (мост)', 30000);
        const inApp = await p.ev(() => ({ system: [...document.querySelectorAll('.set .tt b')].map((e) => e.textContent ?? ''), browser: !!document.querySelector('[data-notify-permission]') }));
        check('в приложении настройки: строка «Уведомления системы — окно приложения», строки про браузер нет', inApp.system.includes('Уведомления системы') && !inApp.browser, JSON.stringify(inApp));
        await sleep(300);
        await p.shot('notify-7-настройки-в-приложении');
      }
    }
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 400));
    c.close();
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
for (const [name, ok, info] of results.filter((r) => !r[1])) console.log(`✗ ${name}${info ? ` — ${info}` : ''}`);
console.log(`${results.filter((r) => r[1]).length}/${results.length} проверок сошлось; снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
