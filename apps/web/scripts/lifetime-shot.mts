// Стенд «Сколько живут сессии» в пульте (22.12): хост с подставным движком (server.json — во временной папке, память —
// подкручивается), хаб, dev-сервер пульта и Chromium без окна. Сценарий:
//   1. «Настройки → Общие»: блок «Сколько живут сессии» после строки пула — никогда / 10 мин / 300 / 0 (умолчания env) → снимок;
//   2. выбрать «5 мин» и N «1 мин», порог 200 МБ → cmd:server.settings.set, файл server.json, хост отвечает тем же → снимок;
//   3. короткий простой протоколом (1 с — селект такого не предлагает, показывает «1 с (своё)»): спокойная сессия гасится
//      через ~1 с, сообщение будит → снимки;
//   4. «никогда» из пульта → файл idleMs 0;
//   5. телефон (узкий экран): блок только чтение с подсказкой → снимок.
// Снимки — ~/.cache/tmp/perimeter-stand/lifetime (со своей папкой — в <папка>/shots), смотреть глазами.
//   npx tsx apps/web/scripts/lifetime-shot.mts [папка]      код выхода 1 — что-то не сошлось
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { HostServerSettingsStore, startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const own = process.argv.slice(2).find((a) => a.startsWith('/'));
const dir = own ?? mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-lifetime-shot-'));
mkdirSync(join(dir, 'data'), { recursive: true });
/** Снимки: рядом с другими стендами (смотреть глазами); со своей папкой — в <папка>/shots. */
const OUT = own ? join(dir, 'shots') : join(homedir(), '.cache/tmp/perimeter-stand/lifetime');
mkdirSync(OUT, { recursive: true });

type InPage = (...args: never[]) => unknown;
class Page {
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {}
  async ev(fn: InPage, ...args: unknown[]): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async wait(fn: InPage, what: string, ms = 15000, ...args: unknown[]): Promise<unknown> {
    const end = Date.now() + ms;
    while (!(await this.ev(fn, ...args))) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 100)); }
    return this.ev(fn, ...args);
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
  /** Строку настройки по заголовку → элемент внутри неё. */
  async clickRow(title: string, inner: string): Promise<void> {
    const pt = await this.ev((t: string, i: string) => {
      const row = [...document.querySelectorAll('.set')].find((e) => (e.querySelector('b')?.textContent ?? '') === t);
      const el = row?.querySelector(i) as HTMLElement | null | undefined;
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, title, inner) as { x: number; y: number } | null;
    if (!pt) throw new Error(`нет строки «${title}» / ${inner}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  async escape(): Promise<void> {
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, this.sessionId);
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, this.sessionId);
  }
  /** Ввести текст в поле (выделить всё → напечатать). */
  async type(text: string): Promise<void> {
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const until = async (what: string, test: () => Promise<boolean | unknown> | boolean | unknown, ms = 30000): Promise<unknown> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v) return v;
    if (Date.now() > end) throw new Error(`не дождался: ${what}`);
    await new Promise((r) => setTimeout(r, 100));
  }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });

/** Клиент на настоящем сокете (уровень 2): сессия, реплика, настройки, состояния. */
class Client {
  readonly frames: Array<Record<string, unknown>> = [];
  private n = 0;
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      this.frames.push(f);
      if (this.frames.length > 3000) this.frames.splice(0, 1000);
      const p = typeof f['id'] === 'string' ? this.pending.get(f['id']) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f['id'] as string);
      p.res(f);
    });
  }
  static open(url: string): Promise<Client> { return new Promise((res, rej) => { const ws = new WebSocket(url); ws.once('open', () => res(new Client(ws))); ws.once('error', rej); }); }
  cmd(frame: object): Promise<Record<string, unknown>> {
    const id = `w${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  hello(): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, client: { name: 'lifetime-shot', version: '0' } }); }
  /** Последнее состояние сессии по кадрам event:session.state (подписку не ждём — уровень 2 шлёт их подписчикам, потому подписываемся в тесте). */
  stateOf(sid: string): string | undefined {
    const last = [...this.frames].reverse().find((f) => f['sessionId'] === sid && f['type'] === 'event:session.state');
    return typeof last?.['state'] === 'string' ? (last['state'] as string) : undefined;
  }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

let hub: HubWithHost | null = null;
let engineHost: EngineHost | null = null;
let vite: ChildProcess | null = null;
let chromium: { kill(): void } | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = ''): void => {
  results.push([name, ok, info]);
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${info ? ` — ${info}` : ''}`);
};

try {
  const settingsFile = join(dir, 'data', 'server.json');
  const mem = { free: 8 * 1024 * 1024 * 1024 };
  const lines: string[] = [];
  const log = (l: string) => { lines.push(l); };
  const token = randomBytes(8).toString('hex');
  const { host, url } = await startEngineHost({
    port: 0, token, log,
    driver: {
      factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 3, stepMs: 60 })),
      serverSettings: new HostServerSettingsStore(settingsFile, { idleMs: 0, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 }, log),
      warmth: { freeMem: () => mem.free, weightOf: () => undefined, checkMs: 50 },
      log,
    },
  });
  engineHost = host;
  const hubPort = await freePort();
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, log: (l) => undefined });
  await until('хаб представился хосту (attach с настройками)', () => hub!.link.connected && hub!.server.hub.settings !== undefined, 15000);
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const ack = await c.hello();
  check('ack hello уровня 2: возможность server.settings и settings из env (никогда / 10 мин / 300 / 0)', ((dataOf(ack)['features'] as string[]) ?? []).includes('server.settings') && JSON.stringify(dataOf(ack)['settings']) === JSON.stringify({ idleTimeoutMs: 0, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 }), `${JSON.stringify(dataOf(ack)['settings'])} ${(dataOf(ack)['features'] as string[] ?? []).join(',')}`);
  const made = await c.cmd({ type: 'cmd:session.new', cwd: join(dir, 'proj'), name: 'Долгожитель', model: 'claude-fake' });
  const sid = String(dataOf(made)['sessionId']);
  await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' });
  await until('ход кончился, сессия спокойна', () => c.stateOf(sid) === 'idle', 15000);
  check('сессия «Долгожитель» заведена и спокойна (никогда — процесс жив)', c.stateOf(sid) === 'idle');

  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);

  const chromiumPath = findChromium();
  if (!chromiumPath) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromiumPath, { display: 'headless' })();
  chromium = browser;
  const cdp = await Cdp.connect(browser.wsUrl);
  const open = async (width: number, height: number, mobile: boolean): Promise<Page> => {
    const t = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const s = (await cdp.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, s.sessionId);
    await cdp.send('Runtime.enable', {}, s.sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile }, s.sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
    return new Page(cdp, s.sessionId);
  };
  const live = `ws://127.0.0.1:${hubPort}`;

  // 1. «Настройки → Общие»: блок с умолчаниями
  console.log('\n1. «Настройки → Общие»: «Сколько живут сессии» — никогда / 10 мин / 300 / 0');
  const p = await open(1440, 900, false);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${encodeURIComponent(live)}&view=settings&section=general` }, p.sessionId);
  await p.wait(() => { const b = document.querySelector('[data-live="lifetime"]'); return b !== null && b.getAttribute('data-idle') !== null; }, 'блок «Сколько живут сессии» прочитан', 30000);
  const block = (): Promise<{ idle: string | null; warm: string | null; minFree: string | null; heavy: string | null; ro: boolean; sels: string[]; subs: string[]; inputs: string[]; err: string | null }> => p.ev(() => {
    const b = document.querySelector('[data-live="lifetime"]');
    return b ? { idle: b.getAttribute('data-idle'), warm: b.getAttribute('data-warm-idle'), minFree: b.getAttribute('data-min-free'), heavy: b.getAttribute('data-heavy'), ro: b.getAttribute('data-readonly') === 'true', sels: [...b.querySelectorAll('.sel')].map((e) => e.textContent ?? ''), subs: [...b.querySelectorAll('.set small')].map((e) => e.textContent ?? ''), inputs: [...b.querySelectorAll('input')].map((e) => (e as HTMLInputElement).value), err: document.querySelector('[data-live="lifetime-err"]')?.textContent ?? null } : null;
  });
  const b1 = (await block())!;
  const pageText = await p.text('.page');
  check('блок после строки пула, значения env: никогда / 10 мин / 300 / 0, подсказка «занятые не гаснут никогда; погашенная разбудится сообщением»', b1.idle === '0' && b1.warm === '600000' && b1.minFree === '300' && b1.heavy === '0' && b1.sels[0] === 'никогда' && b1.sels[1] === '10 мин' && JSON.stringify(b1.inputs) === '["300","0"]' && /занятые не гаснут никогда; погашенная разбудится сообщением/.test(pageText) && !b1.ro && b1.err === null, JSON.stringify(b1));
  await sleep(400);
  await p.shot('lifetime-1-общие-никогда');

  // 2. выбрать «5 мин», N «1 мин», порог 200 → хост и файл
  console.log('\n2. правки из пульта: «5 мин», N «1 мин», порог 200 МБ');
  await p.clickRow('Останавливать после простоя', '.sel');
  await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню простоя', 5000);
  const idleMenu = (await p.ev(() => [...document.querySelectorAll('[role="listbox"] .mi')].map((e) => e.textContent))) as string[];
  check('меню простоя: 5 мин … 4 ч, никогда', idleMenu.join('|') === '5 мин|15 мин|30 мин|1 ч|2 ч|4 ч|никогда', idleMenu.join('|'));
  await p.click('[role="listbox"] .mi', '5 мин');
  await until('файл: idleMs 300000', () => { try { return JSON.parse(readFileSync(settingsFile, 'utf8')).idleMs === 300_000; } catch { return false; } }, 10000);
  await p.clickRow('При нехватке памяти гасить спокойные после', '.sel');
  await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню N', 5000);
  await p.click('[role="listbox"] .mi', '1 мин');
  await until('файл: warmIdleMs 60000', () => { try { return JSON.parse(readFileSync(settingsFile, 'utf8')).warmIdleMs === 60_000; } catch { return false; } }, 10000);
  await p.clickRow('Свободной памяти меньше, МБ', 'input');
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 }, p.sessionId);
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', modifiers: 2, windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65 }, p.sessionId);
  await p.type('200');
  await p.clickRow('Не трогать тяжелее, МБ', 'input'); // blur первого поля — правка уходит
  await until('файл: warmMinFreeMb 200', () => { try { return JSON.parse(readFileSync(settingsFile, 'utf8')).warmMinFreeMb === 200; } catch { return false; } }, 10000);
  const file2 = JSON.parse(readFileSync(settingsFile, 'utf8')) as Record<string, number>;
  const viaHub = dataOf(await c.cmd({ type: 'cmd:server.settings' }))['settings'];
  check('server.json (0600) = { idleMs: 300000, warmIdleMs: 60000, warmMinFreeMb: 200, warmHeavyMb: 0 }; хост отвечает тем же', JSON.stringify(file2) === JSON.stringify({ idleMs: 300_000, warmIdleMs: 60_000, warmMinFreeMb: 200, warmHeavyMb: 0 }) && JSON.stringify(viaHub) === JSON.stringify({ idleTimeoutMs: 300_000, warmIdleMs: 60_000, warmMinFreeMb: 200, warmHeavyMb: 0 }) && (statSync(settingsFile).mode & 0o777) === 0o600, `${JSON.stringify(file2)} ${JSON.stringify(viaHub)}`);
  const b2 = (await block())!;
  check('блок показывает новые значения словами: «через 5 мин…», «простоявших не меньше 1 мин», поля 200 / 0, без ошибки', b2.idle === '300000' && b2.warm === '60000' && b2.minFree === '200' && b2.sels[0] === '5 мин' && b2.sels[1] === '1 мин' && JSON.stringify(b2.inputs) === '["200","0"]' && /через 5 мин без сообщений/.test(b2.subs[0] ?? '') && /не меньше 1 мин/.test(b2.subs[1] ?? '') && b2.err === null, JSON.stringify(b2));
  await sleep(400);
  await p.shot('lifetime-2-общие-5-мин');

  // 3. короткий простой протоколом: сессия гасится через ~1 с, сообщение будит
  console.log('\n3. срок на ходу: 1 с протоколом → спокойная сессия погашена, сообщение будит');
  const t0 = Date.now();
  await c.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 1000 });
  await until('сессия погашена (dead)', () => c.stateOf(sid) === 'dead', 5000);
  const took = Date.now() - t0;
  check(`сессия спокойна дольше нового срока → погашена сразу (~${took} мс с правки, не 1 с + простой)`, took < 1500, `${took} мс`);
  await p.wait(() => document.querySelector('[data-live="lifetime"]')?.getAttribute('data-idle') === '1000', 'блок: 1 с (своё)', 10000);
  const b3 = (await block())!;
  check('блок: «1 с (своё)» — значение вне списка показано своей строкой, селект не молчит', b3.sels[0] === '1 с (своё)', JSON.stringify(b3.sels));
  await sleep(600);
  await p.shot('lifetime-3-погашена');
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'проснись' });
  await until('возродилась и завершила ход', () => c.stateOf(sid) === 'idle', 15000);
  check('сообщение разбудило: dead → ход → idle (затем снова гасится через 1 с)', true);
  await until('снова погашена после хода', () => c.stateOf(sid) === 'dead', 5000);

  // 4. «никогда» из пульта
  console.log('\n4. «никогда» из пульта → файл idleMs 0');
  await p.clickRow('Останавливать после простоя', '.sel');
  await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню простоя (2)', 5000);
  await p.click('[role="listbox"] .mi', 'никогда');
  await until('файл: idleMs 0', () => { try { return JSON.parse(readFileSync(settingsFile, 'utf8')).idleMs === 0; } catch { return false; } }, 10000);
  check('«никогда» → server.json idleMs 0, блок: никогда', true);
  await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ещё раз' });
  await until('ход закончился', () => c.stateOf(sid) === 'idle', 15000);
  await sleep(1500);
  check('никогда: спокойная сессия живёт (1,5 с — не погашена)', c.stateOf(sid) === 'idle');
  c.close();

  // 5. телефон: только чтение
  console.log('\n5. телефон: блок только чтение');
  const ph = await open(390, 844, true);
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${encodeURIComponent(live)}&ptab=m&pscreen=settings` }, ph.sessionId);
  await sleep(4000);
  const phoneInfo = (await ph.ev(() => ({ phone: document.querySelector('.phone-mode') !== null, w: window.innerWidth, text: (document.body.innerText ?? '').slice(0, 300), pni: [...document.querySelectorAll('.pnav .pni')].map((e) => e.textContent) }))) as { phone: boolean; w: number; text: string; pni: string[] };
  console.log('   телефон:', JSON.stringify(phoneInfo));
  await ph.wait(() => [...document.querySelectorAll('.pnav .pni')].some((e) => (e.textContent ?? '').trim() === 'Общие'), 'экран настроек телефона с разделом «Общие»', 20000);
  await ph.click('.pnav .pni', 'Общие');
  await ph.wait(() => document.querySelector('[data-live="lifetime"][data-readonly="true"]') !== null && document.querySelector('[data-live="lifetime-ro"]') !== null, 'блок только чтение на телефоне', 15000);
  const pb = (await ph.ev(() => { const b = document.querySelector('[data-live="lifetime"]'); return b ? { sels: [...b.querySelectorAll('.sel')].map((e) => e.textContent ?? ''), dis: [...b.querySelectorAll('.sel')].map((e) => e.getAttribute('aria-disabled')), inputs: [...b.querySelectorAll('input')].map((e) => (e as HTMLInputElement).disabled), ro: document.querySelector('[data-live="lifetime-ro"]')?.textContent ?? null } : null; })) as { sels: string[]; dis: Array<string | null>; inputs: boolean[]; ro: string | null };
  check('телефон: четыре строки значениями (никогда / 1 мин / 200 / 0), всё выключено, подсказка «Только чтение»', pb.sels.join('|') === 'никогда|1 мин' && pb.dis.every((d) => d === 'true') && pb.inputs.every((x) => x) && /Только чтение/.test(pb.ro ?? ''), JSON.stringify(pb));
  await sleep(500);
  await ph.shot('lifetime-4-телефон-только-чтение');
  check('в журнале хоста строки [settings] о правках', lines.filter((l) => l.includes('[settings] sessions:')).length >= 3, lines.filter((l) => l.includes('[settings]')).join(' | ').slice(0, 300));
} catch (e) {
  check('стенд не упал', false, (e as Error).message);
} finally {
  chromium?.kill();
  if (hub) await hub.server.close().catch(() => undefined);
  if (engineHost) await engineHost.close().catch(() => undefined);
  if (vite?.pid) { try { process.kill(-vite.pid, 'SIGTERM'); } catch { /* уже */ } }
  await sleep(1000);
  // остатки — только dev-сервер пульта (свой процесс и оболочка, запустившая скрипт, в образец не попадают)
  const leftover = (() => { try { return execFileSync('pgrep', ['-af', '[s]cripts/stand.mjs']).toString().trim().split('\n').filter(Boolean); } catch { return []; } })();
  for (const l of leftover) { try { process.kill(Number(l.split(/\s+/)[0]), 'SIGKILL'); } catch { /* */ } }
  if (!own) rmSync(dir, { recursive: true, force: true });
  const failed = results.filter(([, ok]) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} сошлось${failed ? `, не сошлось: ${failed}` : ''}`);
  process.exit(failed ? 1 : 0);
}
