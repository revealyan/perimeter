// Стенд «Публичный адрес» в окне беты (23.12): страница сервера — карточки «Публичный адрес» (статус от установщика: домен,
// «отвечает») и «Вебхук GitHub» (подписка: секрет один раз, копировать, события, ping). Без Electron: Chromium без окна,
// окно с vite (:5173 из apps/desktop), демо-сервер стенда с настоящим слушателем вебхуков (DEMO_HOOKS_PORT). IPC установщика
// подменяется сценарием (public-status → домен «отвечает»), подписка идёт настоящими cmd:hooks.* по сокету, ping — настоящий
// POST с HMAC на слушатель демо-сервера. Снимки — глазами. Всё останавливает по PID, код выхода 1 — что-то не сошлось.
//   npx tsx apps/desktop/scripts/public-shot.mts [папка снимков] [--keep]
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { createConnection, createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { Cdp, chromiumLauncher, findChromium, type LaunchedBrowser } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { signHookBody } from '../../../packages/supervisor/src/hooks.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const own = args.find((a) => a.startsWith('/'));
const dir = own ?? mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-public-shot-'));
mkdirSync(dir, { recursive: true });
const OUT = own ? join(dir, 'shots') : join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : homedir(), '.cache/tmp/perimeter-stand/public');
if (own || !process.env['TMPDIR']) mkdirSync(OUT, { recursive: true });
const DOMAIN = 'a1b2c3.185.119.17.62.sslip.io';

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, test: () => Promise<unknown> | unknown, ms = 30_000): Promise<unknown> => {
  const end = Date.now() + ms;
  for (;;) { const v = await test(); if (v) return v; if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(200); }
};
const portOpenOn = (port: number, host: string): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const portOpen = (port: number): Promise<boolean> => portOpenOn(port, '127.0.0.1');
/** vite из apps/desktop слушает только [::1] — проверяем оба */
const portOpenAny = async (port: number): Promise<boolean> => (await portOpenOn(port, '127.0.0.1')) || portOpenOn(port, '::1');
const freePort = (): Promise<number> => new Promise((resolve) => { const s = createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address() as { port: number }; s.close(() => resolve(port)); }); });

// ─── процессы стенда ───
const procs: Array<{ name: string; proc: ChildProcess | null; pgid?: boolean; ours: boolean }> = [];
const spawnLog = (name: string, cmd: string, argv: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean } = {}): ChildProcess => {
  const log = openSync(join(dir, `${name}.log`), 'w');
  const proc = spawn(cmd, argv, { cwd: o.cwd ?? repo, env: { ...process.env, ...(o.env ?? {}) }, stdio: ['ignore', log, log], detached: o.detached ?? false });
  const entry: { name: string; proc: ChildProcess | null; pgid?: boolean; ours: boolean } = { name, proc, pgid: o.detached, ours: true };
  procs.push(entry);
  proc.once('exit', () => { entry.proc = null; });
  return proc;
};
const stopAll = (): void => {
  for (const { name, proc, pgid } of procs.reverse()) {
    if (!proc || proc.exitCode !== null) continue;
    try {
      if (pgid && proc.pid) process.kill(-proc.pid, 'SIGTERM'); else proc.kill('SIGTERM');
      console.log(`   остановлен ${name} (pid ${proc.pid})`);
    } catch { /* уже вышел */ }
  }
};
const tail = (name: string): string => { try { return readFileSync(join(dir, `${name}.log`), 'utf8').split('\n').slice(-12).join('\n'); } catch { return ''; } };

/** Клиент на настоящем сокете до демо-сервера: hello, cmd:hooks.get. */
class Sup {
  private n = 0;
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  readonly frames: Array<Record<string, unknown>> = [];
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
  static open(u: string): Promise<Sup> { return new Promise((res, rej) => { const ws = new WebSocket(u); ws.once('open', () => res(new Sup(ws))); ws.once('error', rej); }); }
  cmd(frame: object, ms = 10_000): Promise<Record<string, unknown>> {
    const id = `s${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, ms);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  hello(): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:hello', lastSeq: {} }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── страница без окна (CDP) ───
type InPage = (...args: never[]) => unknown;
class Page {
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {}
  async ev(fn: InPage, ...a: unknown[]): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${a.map((x) => JSON.stringify(x)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async wait(fn: InPage, what: string, ms = 15000, ...a: unknown[]): Promise<unknown> {
    const end = Date.now() + ms;
    for (;;) { const v = await this.ev(fn, ...a); if (v) return v; if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(100); }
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
  pick(sel: string, value: string): Promise<boolean> {
    return this.ev((s: string, v: string) => { const el = document.querySelector(s) as HTMLSelectElement | null; if (!el) return false; el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); return true; }, sel, value) as Promise<boolean>;
  }
}
interface BlockView { on: string | null; probe: string | null; subscribed: string | null; url: string | null; pinged: string | null; secret: string | null; pingPill: string; sessions: string[] }
/** Снимок состояния блока (в странице — без замыканий). */
const blockInPage = (): BlockView | null => {
  const pub = document.querySelector('[data-live="public-address-card"]');
  const hook = document.querySelector('[data-live="github-hook-card"]');
  if (!pub || !hook) return null;
  return {
    on: pub.getAttribute('data-on'), probe: pub.querySelector('[data-probe]')?.textContent ?? null,
    subscribed: hook.getAttribute('data-subscribed'), url: hook.getAttribute('data-url'), pinged: hook.getAttribute('data-pinged'),
    secret: (hook.querySelector('[data-secret]') as HTMLElement | null)?.textContent ?? null,
    pingPill: [...hook.querySelectorAll('.ui-pill')].map((e) => e.textContent).join('|'),
    sessions: [...hook.querySelectorAll('select option')].map((o) => o.textContent),
  };
};

let chromium: LaunchedBrowser | null = null;
try {
  // 1. демо-сервер стенда с настоящим слушателем вебхуков
  const demoPort = await freePort();
  const hooksPort = await freePort();
  spawnLog('demo', 'npx', ['tsx', 'packages/supervisor/scripts/demo-server.ts'], { env: { PERIMETER_PORT: String(demoPort), DEMO_HOOKS_PORT: String(hooksPort), DEMO_HOOKS_URL: `https://${DOMAIN}/hooks/github`, HOME: join(dir, 'home-demo'), DEMO_FLAVOR: 'vps' }, detached: true });
  await until('демо-сервер стенда слушает', () => portOpen(demoPort), 90_000);
  await until('слушатель вебхуков демо-сервера слушает', () => portOpen(hooksPort), 20_000);
  const sup = await Sup.open(`ws://127.0.0.1:${demoPort}`);
  const ack = await sup.hello();
  check('демо-сервер: hello объявляет hooks, слушатель вебхуков поднялся', ((dataOf(ack)['features'] as string[] | undefined) ?? []).includes('hooks'), `${demoPort} / hooks ${hooksPort}`);
  const g0 = await sup.cmd({ type: 'cmd:hooks.get' });
  check('cmd:hooks.get до подписки → { github: null }', JSON.stringify(dataOf(g0)) === JSON.stringify({ github: null }), JSON.stringify(dataOf(g0)));

  // 2. vite окна — поднят заранее (:5173) или скриптом, именно из apps/desktop (там свой vite 8)
  const viteOurs = !(await portOpenAny(5173));
  if (viteOurs) {
    spawnLog('vite', 'npx', ['vite', 'dev', '--config', 'renderer/vite.config.ts'], { cwd: join(repo, 'apps/desktop'), detached: true });
    await until('vite окна на 5173', () => portOpenAny(5173), 60_000);
  }

  // 3. страница: сиды localStorage (прод 8790 заблокирован) + подмена IPC установщика (статус «домен отвечает»)
  console.log('\nстраница сервера (Chromium без окна): карточки «Публичный адрес» и «Вебхук GitHub»');
  const chromiumPath = findChromium();
  if (!chromiumPath) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browserProc = await chromiumLauncher(chromiumPath, { display: 'headless' })();
  chromium = browserProc;
  const browserCdp = await Cdp.connect(browserProc.wsUrl);
  const { targetId } = await browserCdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await browserCdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await browserCdp.send('Page.enable', {}, sessionId);
  await browserCdp.send('Runtime.enable', {}, sessionId);
  await browserCdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1400, deviceScaleFactor: 1, mobile: false }, sessionId);
  await browserCdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  const seeds = {
    'perimeter:ws': `ws://127.0.0.1:${demoPort}`,
    'perimeter:notify': 'off',
    'perimeter:local-enabled': 'off',
    'perimeter:dev-connections': JSON.stringify([{ id: 'vps', name: 'Полигон (демо)', enabled: true, wsUrl: `ws://127.0.0.1:${demoPort}`, publicDomain: DOMAIN }]),
  };
  // подмена IPC: транспорт сокета — настоящий WebSocket страницы к демо-серверу (как мост Electron), методы публичного
  // адреса — правдоподобными ответами, слушатели (on*) — гибридом, прочее — пустым ответом
  const fakeIpc = `(() => {
    const OrigWS0 = window.WebSocket;
    const url = 'ws://127.0.0.1:${demoPort}';
    const sockets = new Map(); const frameCbs = new Set(); const closeCbs = new Set();
    const open = (connId) => new Promise((resolve) => {
      const ws = new OrigWS0(url); sockets.set(connId, ws);
      ws.onopen = () => resolve({ ok: true, status: 'открыт' });
      ws.onerror = () => resolve({ ok: false, status: 'ошибка' });
      ws.onmessage = (e) => { for (const cb of frameCbs) cb(connId, String(e.data)); };
      ws.onclose = () => { sockets.delete(connId); for (const cb of closeCbs) cb(connId); };
    });
    window.perimeterIPC = new Proxy({
      transportOpen: (id) => open(id),
      transportReset: async (id) => { sockets.get(id)?.close(); sockets.delete(id); await open(id); return { ok: true }; },
      transportSend: (id, data) => { sockets.get(id)?.send(data); },
      onTransportFrame: (cb) => { frameCbs.add(cb); return () => frameCbs.delete(cb); },
      onTransportClose: (cb) => { closeCbs.add(cb); return () => closeCbs.delete(cb); },
      publicStatus: async () => ({ ok: true, publicDomain: ${JSON.stringify(DOMAIN)}, publicPort: 8797, caddy: true, caddyActive: 'active', managed: true, plan: 'ok' }),
      publicCheck: async () => ({ ok: true, status: 405 }),
      publicSslip: async () => ({ domain: ${JSON.stringify(DOMAIN)} }),
      publicEnable: async () => ({ ok: false, message: 'стенд: установщик не запускается', domain: '' }),
      publicDisable: async () => ({ ok: false, message: 'стенд: установщик не запускается' }),
      openExternal: async () => undefined,
      startLocalSupervisor: async () => 'запущен', stopLocalSupervisor: async () => 'остановлен', localSupervisor: async () => 'запущен',
    }, { get: (t, k) => {
    if (k in t) return t[k];
    const n = String(k);
    // слушатели как в preload — гибрид: функция отписки, промись текущего значения и dispose (все три конвенции)
    // onConnections — список сред как от main (иначе гибрид ответил бы [] и среда «Полигон» пропала бы); остальные on* — гибрид с []
    if (n.startsWith('on')) return () => { const f = () => undefined; const cur = n === 'onConnections' ? [{ id: 'vps', name: 'Полигон (демо)', kind: 'vps', enabled: true, wsUrl: url, host: '185.119.17.62', user: 'root', remotePort: 8790, serviceUser: 'perimeter', publicDomain: ${JSON.stringify(DOMAIN)} }] : n === 'onTunnelStatus' ? 'up' : []; f.then = (res) => Promise.resolve(cur).then(res); f.catch = () => undefined; f.dispose = () => undefined; return f; };
    return undefined; // прочего в мостовом объекте нет — окно живёт как без Electron
  } });
  })();`;
  await browserCdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const o = ${JSON.stringify(seeds)}; try { for (const [k, v] of Object.entries(o)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch {} const OrigWS = WebSocket; window.WebSocket = class extends OrigWS { constructor(u, p) { if (/:8790(\\\\D|$)/.test(String(u))) throw new Error('стенд: прод-порт запрещён'); super(u, p); } }; ${fakeIpc} })();` }, sessionId);
  const p = new Page(browserCdp, sessionId);
  await browserCdp.send('Page.navigate', { url: 'http://localhost:5173/' }, sessionId);
  await p.wait(() => !!(window as unknown as { __connections?: unknown }).__connections, 'окно загрузилось (window.__connections)');
  await sleep(2500);
  await p.ev(() => { window.dispatchEvent(new CustomEvent('perimeter:command', { detail: 'settings:servers' })); return true; });
  await p.wait(() => !!document.querySelector('.spage-env'), 'открылись настройки — серверы');
  await p.pick('.spage-env', 'vps');
  const block = (): Promise<BlockView | null> => p.ev(blockInPage) as Promise<BlockView | null>;
  const b1 = (await until('карточки прочитали: адрес включён, подписки нет', async () => { const b = await block(); return b && b.on === 'true' && b.probe?.includes('отвечает') && b.subscribed === 'false' ? b : null; }, 20_000).catch(async (e: Error) => {
    const dbg = await p.ev(() => ({ block: (document.querySelector('.public-address') as HTMLElement | null)?.innerText?.slice(0, 600) ?? null, env: [...document.querySelectorAll('.spage-env option')].map((o) => `${(o as HTMLOptionElement).value}:${o.textContent}`), hasIpc: typeof window.perimeterIPC?.publicStatus, cards: [...document.querySelectorAll('.ui-card')].map((c) => c.querySelector('.ui-h')?.textContent?.slice(0, 40)) }));
    await p.shot('debug-public');
    throw new Error(`${e.message}; отладка: ${JSON.stringify(dbg)}`);
  })) as BlockView;
  check('«Публичный адрес»: включён, домен и «отвечает» от установщика (GET /hooks/github → 405)', b1.probe?.includes('отвечает') === true, String(b1.probe));
  check('«Вебхук GitHub»: подписки нет, URL — публичный адрес, сессии сервера в селекте', b1.url === `https://${DOMAIN}/hooks/github` && (b1.sessions?.length ?? 0) > 0, JSON.stringify({ url: b1.url, sessions: b1.sessions }));
  await sleep(400);
  await p.shot('public-address-off');

  // 4. подписать (настоящие cmd:hooks.subscribe по сокету демо-сервера): секрет показан один раз
  await p.click('button[aria-label="Подписать"]');
  const b2 = (await until('подписка создана, секрет показан', async () => { const b = await block(); return b && b.subscribed === 'true' && b.secret ? b : null; }, 15_000).catch(async (e: Error) => {
    const dbg = await p.ev(() => ({ hook: (document.querySelector('[data-live="github-hook-card"]') as HTMLElement | null)?.innerText?.slice(0, 700) ?? null }));
    await p.shot('debug-subscribe');
    throw new Error(`${e.message}; отладка: ${JSON.stringify(dbg)}`);
  })) as BlockView;
  check('«Подписать» → cmd:hooks.subscribe: подписка есть, секрет показан (один раз), ping ждём', b2.secret?.length === 43 && b2.pinged === 'false', JSON.stringify({ len: b2.secret?.length, pinged: b2.pinged }));
  const g1 = await sup.cmd({ type: 'cmd:hooks.get' });
  const gh = dataOf(g1)['github'] as Record<string, unknown>;
  check('cmd:hooks.get (второй сокет): url, события, secretConfigured, сессия; секрета в нём нет', gh?.['url'] === `https://${DOMAIN}/hooks/github` && gh?.['secretConfigured'] === true && Array.isArray(gh?.['events']) && typeof gh?.['sessionId'] === 'string' && !JSON.stringify(gh).includes(b2.secret ?? '§'), JSON.stringify(gh));
  check('демо-сервер записал подписку (строка [hooks] в журнале)', readFileSync(join(dir, 'demo.log'), 'utf8').includes('[hooks] подписка создана'), tail('demo').split('\n').filter((l) => l.includes('[hooks]')).slice(-1).join(''));
  await sleep(400);
  await p.shot('public-webhook-secret');

  // 5. настоящий ping с HMAC на слушатель демо-сервера → «Проверить ping» → «GitHub на связи»; реплика [github · ping] в сессию
  const secret = b2.secret ?? '';
  const pingBody = JSON.stringify({ zen: 'ok', hook: { name: 'web' }, repository: { full_name: 'revealyan/perimeter' } });
  const code = await new Promise<number>((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port: hooksPort, path: '/hooks/github', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(pingBody)), 'x-github-event': 'ping', 'x-github-delivery': 'stand-ping-1', 'x-hub-signature-256': signHookBody(secret, pingBody) } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
    r.on('error', reject);
    r.end(pingBody);
  });
  check('POST ping с HMAC на слушатель демо-сервера → 200', code === 200, String(code));
  const g2 = await sup.cmd({ type: 'cmd:hooks.get' });
  check('после ping: pingedAt в подписке', typeof (dataOf(g2)['github'] as { pingedAt?: unknown } | undefined)?.['pingedAt'] === 'number');
  await p.click('button[aria-label="Проверить ping"]');
  const b3 = (await until('карточка узнала ping', async () => { const b = await block(); return b && b.pinged === 'true' ? b : null; }, 15_000)) as BlockView;
  check('«Проверить ping» → «GitHub на связи» со временем; секрет больше не показан', b3.pingPill.includes('GitHub на связи') && b3.secret === null, JSON.stringify({ pill: b3.pingPill, secret: b3.secret }));
  const internal = sup.frames.find((f) => f['type'] === 'event:message.user' && (f as { internal?: boolean }).internal === true && String((f as { text?: string }).text ?? '').startsWith('[github · ping]'));
  check('реплика [github · ping] ушла в сессию подписки (event:message.user internal)', internal !== undefined);
  await sleep(400);
  await p.shot('public-webhook-pinged');

  // 6. отписать → карточка вернулась к «Подписать», слушатель 404
  await p.click('button:not([aria-label])', 'Отписать');
  const b4 = (await until('отписались', async () => { const b = await block(); return b && b.subscribed === 'false' ? b : null; }, 15_000)) as BlockView;
  check('«Отписать» → подписки нет, селект сессий снова', b4.subscribed === 'false' && (b4.sessions?.length ?? 0) > 0);
  const g3 = await sup.cmd({ type: 'cmd:hooks.get' });
  check('cmd:hooks.get → { github: null }', JSON.stringify(dataOf(g3)) === JSON.stringify({ github: null }));
  sup.close();
  if (!keep) {
    if (chromium) { chromium.kill(); chromium = null; }
  }
} catch (e) {
  failed = true;
  console.log(`FAIL  стенд упал: ${(e as Error).message}`);
} finally {
  if (chromium) { try { chromium.kill(); } catch { /* уже */ } }
  stopAll();
  await sleep(500);
  for (const n of ['demo', 'vite']) { const t = tail(n); if (t && failed) console.log(`--- ${n}.log ---\n${t}`); }
  if (!keep) rmSync(dir, { recursive: true, force: true });
  else console.log(`папка стенда: ${dir}`);
}
console.log(failed ? 'не сошлось' : `всё сошлось; снимки: ${OUT}`);
process.exit(failed ? 1 : 0);
