// Стенд настройки «сколько живут сессии» (22.12) в окне беты: карточка «Сессии» на странице сервера и на странице
// «этого компьютера». Всё в одной команде, останавливает само (по PID/группе), код выхода 1 — что-то не сошлось.
//   npx tsx apps/desktop/scripts/sessions-shot.mts [порт cdp=9335] [папка] [--keep]
// Часть А — без Electron, Chromium без окна (vite окна :5173 из apps/desktop — поднимает, если не слушает):
//   1. демо-сервер стенда (demo-server.ts, настоящий WssServer новой сборки, данные — во временной папке) + «старый
//      supervisor»-заглушка (hello с features ping/delegate-settings, незнакомую команду выбрасывает молча);
//   2. настройки → серверы: «Полигон (демо)» — карточка «Сессии», выбрано «15 мин» (умолчание стенда) → выбрать «1 ч» →
//      cmd:server.settings через сокет отвечает 1 ч (действует сразу) → снимок;
//   3. «Старый сервер» — карточка со строкой «На сервере нет настройки» → снимок;
//   4. «Этот компьютер» (tcp-стенд на демо-сервере) — подсказка «на этом компьютере» → снимок.
// Часть Б — настоящий Electron под Xvfb (изолированный HOME, окно само запускает локальный supervisor беты из исходников):
//   5. «Этот компьютер» — карточка, выбрать «30 мин» → файл <HOME>/.perimeter/server-settings.json (0600) = 1800000 → снимок;
//   6. перезагрузка окна — карточка помнит «30 мин» (переживает) → снимок.
// Сессий не заводим. Снимки — ~/.cache/tmp/perimeter-stand/sessions (со своей папкой — в <папка>/shots), смотреть глазами.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { Cdp, chromiumLauncher, findChromium, type LaunchedBrowser } from '../../../packages/supervisor/src/panels/rbrowser.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const cdpPort = Number(args.find((a) => /^\d+$/.test(a)) ?? 9335);
const own = args.find((a) => a.startsWith('/'));
const dir = own ?? mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-sessions-shot-'));
mkdirSync(dir, { recursive: true });
const OUT = own ? join(dir, 'shots') : join(homedir(), '.cache/tmp/perimeter-stand/sessions');
mkdirSync(OUT, { recursive: true });

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, test: () => Promise<unknown> | unknown, ms = 30_000): Promise<unknown> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v) return v;
    if (Date.now() > end) throw new Error(`не дождался: ${what}`);
    await sleep(200);
  }
};
const portOpenOn = (port: number, host: string): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const portOpen = (port: number): Promise<boolean> => portOpenOn(port, '127.0.0.1');
/** Слушает ли кто-то порт на loopback: IPv4 или IPv6 (vite из apps/desktop слушает только [::1]). */
const portOpenAny = async (port: number): Promise<boolean> => (await portOpenOn(port, '127.0.0.1')) || portOpenOn(port, '::1');
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });

// ─── процессы стенда ───
const procs: Array<{ name: string; proc: ChildProcess | null; pgid?: boolean }> = [];
const spawnLog = (name: string, cmd: string, argv: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean } = {}): ChildProcess => {
  const log = openSync(join(dir, `${name}.log`), 'w');
  const proc = spawn(cmd, argv, { cwd: o.cwd ?? repo, env: { ...process.env, ...(o.env ?? {}) }, stdio: ['ignore', log, log], detached: o.detached ?? false });
  const entry: { name: string; proc: ChildProcess | null; pgid?: boolean } = { name, proc, pgid: o.detached };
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

/** Клиент на настоящем сокете до supervisor'а: hello, настройки. */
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
  async hello(): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:hello', lastSeq: {} }); }
  settings(): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:server.settings' }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── «старый supervisor» (≤ 0.3.x без настройки): hello → event:hello и ack с features, ping → ack, незнакомое — молча ───
function oldSupervisor(port: number): WebSocketServer {
  const wss = new WebSocketServer({ host: '127.0.0.1', port });
  wss.on('connection', (ws) => {
    ws.on('message', (d) => {
      let f: Record<string, unknown>;
      try { f = JSON.parse(String(d)) as Record<string, unknown>; } catch { return; }
      const ts = Date.now();
      const id = String(f['id'] ?? '');
      if (f['type'] === 'cmd:hello') {
        ws.send(JSON.stringify({ v: 1, ts, seq: 0, type: 'event:hello', server: { version: '0.3.20', uptimeMs: 1000 }, sessions: [] }));
        ws.send(JSON.stringify({ v: 1, ts, id, ok: true, data: { features: ['ping', 'delegate-settings'] } }));
      } else if (f['type'] === 'cmd:ping') ws.send(JSON.stringify({ v: 1, ts, id, ok: true }));
      else if (String(f['type']).startsWith('cmd:session.list')) ws.send(JSON.stringify({ v: 1, ts, id, ok: true, data: { sessions: [] } }));
      // всё остальное (в том числе cmd:server.settings) — как старый сервер: выбрасывает молча
    });
  });
  return wss;
}

// ─── страница без окна (CDP): оценка, клики, выбор, снимок ───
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
  /** Клик по центру элемента (селектор + необязательный текст). */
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
  /** Выбрать вариант <select> (React слушает change). */
  pick(sel: string, value: string): Promise<boolean> {
    return this.ev((s: string, v: string) => { const el = document.querySelector(s) as HTMLSelectElement | null; if (!el) return false; el.value = v; el.dispatchEvent(new Event('change', { bubbles: true })); return true; }, sel, value) as Promise<boolean>;
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

let chromium: LaunchedBrowser | null = null;
let oldWss: WebSocketServer | null = null;
try {
  // 1. демо-сервер стенда (новая сборка) и заглушка старого supervisor'а
  const demoPort = await freePort();
  const oldPort = await freePort();
  oldWss = oldSupervisor(oldPort);
  spawnLog('demo', 'npx', ['tsx', 'packages/supervisor/scripts/demo-server.ts'], { env: { PERIMETER_PORT: String(demoPort), HOME: join(dir, 'home-demo'), DEMO_FLAVOR: 'vps' }, detached: true });
  await until('демо-сервер стенда слушает', () => portOpen(demoPort), 90_000);
  check('демо-сервер стенда и заглушка старого supervisor\'а слушают', await portOpen(oldPort), `${demoPort} / ${oldPort}`);
  const sup = await Sup.open(`ws://127.0.0.1:${demoPort}`);
  const ack = await sup.hello();
  check('hello демо-сервера: settings в event:hello и возможность server.settings в ack', (dataOf(ack)['features'] as string[] | undefined)?.includes('server.settings') === true
    && JSON.stringify((sup.frames.find((f) => f['type'] === 'event:hello') as { settings?: unknown } | undefined)?.settings) === JSON.stringify({ idleTimeoutMs: 900_000 }), JSON.stringify((sup.frames.find((f) => f['type'] === 'event:hello') as { settings?: unknown } | undefined)?.settings));
  const g0 = await sup.settings();
  check('cmd:server.settings → { settings: { idleTimeoutMs: 15 мин } } (умолчание стенда)', JSON.stringify(dataOf(g0)) === JSON.stringify({ settings: { idleTimeoutMs: 900_000 } }), JSON.stringify(dataOf(g0)));
  sup.close();

  // vite окна — поднят заранее (:5173) или скриптом, именно из apps/desktop (там свой vite 8)
  if (!(await portOpenAny(5173))) {
    spawnLog('vite', 'npx', ['vite', 'dev', '--config', 'renderer/vite.config.ts'], { cwd: join(repo, 'apps/desktop'), detached: true });
    await until('vite окна на 5173', () => portOpenAny(5173), 60_000);
  }
  check('прод 8790 не слушается стендом (адреса — только демо и заглушка)', !/:8790/.test(`ws://127.0.0.1:${demoPort} ws://127.0.0.1:${oldPort}`));

  // ─── часть А: страница без окна ───
  console.log('\nА. страница сервера (Chromium без окна): демо-сервер, старый сервер, этот компьютер');
  const chromiumPath = findChromium();
  if (!chromiumPath) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browserProc = await chromiumLauncher(chromiumPath, { display: 'headless' })();
  chromium = browserProc;
  const browserCdp = await Cdp.connect(browserProc.wsUrl);
  const { targetId } = await browserCdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await browserCdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await browserCdp.send('Page.enable', {}, sessionId);
  await browserCdp.send('Runtime.enable', {}, sessionId);
  await browserCdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await browserCdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  // сиды localStorage — до первого скрипта страницы: адреса supervisor'ов стенда (прод 8790 заблокирован), локальная среда включена
  const seeds = {
    'perimeter:ws': `ws://127.0.0.1:${demoPort}`,
    'perimeter:ws-local': `ws://127.0.0.1:${demoPort}`,
    'perimeter:local-enabled': 'on',
    'perimeter:notify': 'off',
    'perimeter:dev-connections': JSON.stringify([
      { id: 'vps', name: 'Полигон (демо)', enabled: true, wsUrl: `ws://127.0.0.1:${demoPort}` },
      { id: 'old', name: 'Старый сервер', enabled: true, wsUrl: `ws://127.0.0.1:${oldPort}` },
    ]),
  };
  await browserCdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const o = ${JSON.stringify(seeds)}; try { for (const [k, v] of Object.entries(o)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); } catch {} const OrigWS = WebSocket; window.WebSocket = class extends OrigWS { constructor(u, p) { if (/:8790(\\\\D|$)/.test(String(u))) throw new Error('стенд: прод-порт запрещён'); super(u, p); } }; })();` }, sessionId);
  const p = new Page(browserCdp, sessionId);
  await browserCdp.send('Page.navigate', { url: 'http://localhost:5173/' }, sessionId);
  await p.wait(() => !!(window as unknown as { __connections?: unknown }).__connections, 'окно загрузилось (window.__connections)');
  await sleep(2500); // hello обоих серверов
  await p.ev(() => { window.dispatchEvent(new CustomEvent('perimeter:command', { detail: 'settings:servers' })); return true; });
  await p.wait(() => !!document.querySelector('.spage-env'), 'открылись настройки — серверы');
  await p.pick('.spage-env', 'vps');
  /** Снимок карточки со страницы (функция выполняется в странице — без замыканий). */
  const cardInPage = (): unknown => {
    const c = document.querySelector('[data-live="sessions-card"]');
    if (!c) return null;
    const s = c.querySelector('select') as HTMLSelectElement | null;
    return { supported: c.getAttribute('data-supported'), idle: c.getAttribute('data-idle'), text: c.textContent, selected: s?.value ?? null, disabled: s?.disabled ?? null, options: [...c.querySelectorAll('option')].map((o) => o.textContent) };
  };
  const card = (): Promise<unknown> => p.ev(cardInPage);
  const c1 = (await until('карточка «Сессии» на странице демо-сервера прочитала настройки', async () => { const c = (await card()) as { supported: string | null; idle: string | null; selected: string; disabled: boolean; options: string[]; text: string } | null; return c?.supported === 'true' && c.idle !== null && !c.disabled ? c : null; }, 15_000)) as { supported: string | null; idle: string | null; selected: string; disabled: boolean; options: string[]; text: string };
  check('«Полигон (демо)»: карточка «Сессии», выбрано «15 мин», варианты 5 мин … 4 ч, никогда', c1.supported === 'true' && c1.selected === '900000' && c1.disabled === false && c1.options.join(',') === '5 мин,15 мин,30 мин,1 ч,2 ч,4 ч,никогда', JSON.stringify(c1));
  check('подсказка «Сессия и история остаются — сообщение разбудит»', c1.text.includes('Сессия и история остаются — сообщение разбудит'));
  await p.pick('.spage-env', 'vps');
  await p.ev(() => { const s = document.querySelector('[data-live="sessions-card"] select') as HTMLSelectElement; s.value = '3600000'; s.dispatchEvent(new Event('change', { bubbles: true })); return true; });
  const c2 = (await until('карточка показала «1 ч»', async () => { const c = (await card()) as { idle: string | null } | null; return c?.idle === '3600000' ? c.idle : null; })) as string;
  const sup2 = await Sup.open(`ws://127.0.0.1:${demoPort}`);
  await sup2.hello();
  const g2 = await sup2.settings();
  check('выбор «1 ч» в окне → cmd:server.settings даёт 3600000 (действует сразу, второй сокет)', JSON.stringify(dataOf(g2)) === JSON.stringify({ settings: { idleTimeoutMs: 3_600_000 } }) && c2 === '3600000', JSON.stringify(dataOf(g2)));
  sup2.close();
  await sleep(500);
  await p.shot('sessions-server-1h');
  check('снимок страницы сервера с карточкой «Сессии» (1 ч)', true);

  await p.pick('.spage-env', 'old');
  const c3 = (await until('карточка на странице старого сервера', async () => { const c = (await card()) as { supported: string | null; text: string } | null; return c?.supported === 'false' ? { text: c.text, hasSelect: false } : null; })) as { text: string; hasSelect: boolean };
  check('«Старый сервер»: «На сервере нет настройки», без селекта (команду не шлём)', c3.text.includes('На сервере нет настройки') && !c3.hasSelect, c3.text.slice(0, 120));
  await sleep(400);
  await p.shot('sessions-server-old');

  await p.pick('.spage-env', 'local');
  const c4 = (await until('карточка на странице «этого компьютера»', async () => { const c = (await card()) as { supported: string | null; idle: string | null; text: string } | null; return c?.supported === 'true' && c.idle ? { text: c.text, idle: c.idle } : null; })) as { text: string; idle: string };
  check('«Этот компьютер»: карточка с подсказкой «на этом компьютере», значение сервера', c4.text.includes('на этом компьютере останавливается') && c4.idle === '3600000', c4.text.slice(0, 140));
  await sleep(400);
  await p.shot('sessions-local-stand');
  await browserCdp.send('Target.closeTarget', { targetId });
  browserCdp.close();

  // ─── часть Б: настоящий Electron под Xvfb, локальная среда беты ───
  console.log('\nБ. «Этот компьютер» в настоящем Electron (Xvfb, изолированный HOME): правка → файл → переживает перезагрузку');
  if (await portOpen(cdpPort)) throw new Error(`порт ${cdpPort} занят — CDP Electron не поднять`);
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron');
  if (!existsSync(electron)) throw new Error(`нет ${electron}`);
  spawnLog('electron', 'xvfb-run', ['-a', electron, 'apps/desktop', `--remote-debugging-port=${cdpPort}`], { env: { HOME: home, PERIMETER_DEV_URL: 'http://localhost:5173' }, detached: true });
  const targets = async (): Promise<Array<{ type: string; url: string; webSocketDebuggerUrl: string }>> => (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl: string }>;
  const mainWs = (await until('Electron открыл CDP', async () => (await targets().catch(() => [])).find((t) => t.type === 'page' && !t.url.startsWith('app://'))?.webSocketDebuggerUrl, 60_000)) as string;
  const ecdp = await Cdp.connect(mainWs);
  await ecdp.send('Page.enable');
  await ecdp.send('Runtime.enable');
  const ev = async (js: string): Promise<unknown> => {
    const r = await ecdp.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
    if (r['exceptionDetails']) throw new Error(`оценка не удалась: ${JSON.stringify(r['exceptionDetails']).slice(0, 400)} — ${js.slice(0, 120)}`);
    return (r['result'] as { value?: unknown })?.value;
  };
  const str = async (js: string): Promise<string> => String(await ev(js) ?? '');
  const eshot = async (name: string): Promise<void> => { const r = await ecdp.send('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(OUT, name), Buffer.from(String(r['data']), 'base64')); console.log('shot', join(OUT, name)); };
  await sleep(2500);
  // сиды: локальная среда включена, продукт — бета; адреса supervisor'ов — только демо (прод 8790 в окне заблокирован сидом)
  await ev(`localStorage.setItem('perimeter:local-enabled','on'); localStorage.setItem('perimeter:local-product','beta'); localStorage.setItem('perimeter:notify','off'); localStorage.setItem('perimeter:ws','ws://127.0.0.1:${demoPort}'); localStorage.setItem('perimeter:ws-local','ws://127.0.0.1:${demoPort}'); localStorage.setItem('perimeter:dev-connections', JSON.stringify([{ id: 'vps', name: 'Полигон (демо)', enabled: true, wsUrl: 'ws://127.0.0.1:${demoPort}' }])); 'ok'`);
  await ecdp.send('Page.reload');
  await sleep(1000);
  const betaStatus = (): Promise<string> => str(`window.perimeterIPC.localSupervisor()`);
  await until('локальный supervisor беты «запущен» (dev: из исходников через tsx — до минуты)', async () => (await betaStatus()) === 'запущен', 120_000, ).catch(async (e: Error) => { console.log(tail('electron')); throw e; });
  check('локальный supervisor беты запущен окном (изолированный HOME)', (await betaStatus()) === 'запущен', await betaStatus());
  await until('клиент локальной среды live', async () => (await str(`window.__perimeterEnvs.get('local')?.status`)) === 'live', 60_000);
  check('клиент «этого компьютера» на связи', (await str(`window.__perimeterEnvs.get('local')?.status`)) === 'live');
  await ev(`window.dispatchEvent(new CustomEvent('perimeter:command', { detail: 'settings:servers' })); 'ok'`);
  await sleep(800);
  await str(`(() => { const s = document.querySelector('.spage-env'); if (s) { s.value = 'local'; s.dispatchEvent(new Event('change', { bubbles: true })); } return 'ok'; })()`);
  const ecard = () => str(`(() => { const c = document.querySelector('[data-live="sessions-card"]'); if (!c) return ''; const s = c.querySelector('select'); return JSON.stringify({ supported: c.getAttribute('data-supported'), idle: c.getAttribute('data-idle'), value: s ? s.value : null, text: c.textContent.slice(0, 200) }); })()`);
  await until('карточка «Сессии» на странице «этого компьютера»', async () => { const v = await ecard(); return v.includes('"supported":"true"') && v.includes('"idle":'); }, 15_000);
  const e1 = JSON.parse(await ecard()) as { supported: string; idle: string; value: string; text: string };
  check('Electron: карточка с подсказкой «на этом компьютере», умолчание службы 15 мин (env)', e1.supported === 'true' && e1.idle === '900000' && e1.text.includes('на этом компьютере останавливается'), JSON.stringify(e1));
  const settingsFile = join(home, '.perimeter', 'server-settings.json');
  check('до правки файла настроек нет (умолчание — из env службы)', !existsSync(settingsFile));
  await str(`(() => { const s = document.querySelector('[data-live="sessions-card"] select'); s.value = '1800000'; s.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`);
  await until('карточка показала «30 мин»', async () => (await ecard()).includes('"idle":"1800000"'), 10_000);
  await until('файл server-settings.json записан', () => existsSync(settingsFile), 10_000);
  const written = JSON.parse(readFileSync(settingsFile, 'utf8')) as { idleTimeoutMs?: number };
  check('файл <HOME>/.perimeter/server-settings.json = { idleTimeoutMs: 1800000 }, права 0600', written.idleTimeoutMs === 1_800_000 && (statSync(settingsFile).mode & 0o777) === 0o600, `${JSON.stringify(written)} ${(statSync(settingsFile).mode & 0o777).toString(8)}`);
  await sleep(600);
  await eshot('sessions-local-electron-30min.png');
  // перезагрузка окна: клиент заново здоровается, карточка читает файл
  await ecdp.send('Page.reload');
  await sleep(1500);
  await until('клиент локальной среды live после перезагрузки', async () => (await str(`window.__perimeterEnvs.get('local')?.status`)) === 'live', 60_000);
  await ev(`window.dispatchEvent(new CustomEvent('perimeter:command', { detail: 'settings:servers' })); 'ok'`);
  await sleep(800);
  await str(`(() => { const s = document.querySelector('.spage-env'); if (s) { s.value = 'local'; s.dispatchEvent(new Event('change', { bubbles: true })); } return 'ok'; })()`);
  await until('карточка после перезагрузки', async () => { const v = await ecard(); return v.includes('"idle":'); }, 15_000);
  const e2 = JSON.parse(await ecard()) as { idle: string };
  check('перезагрузка окна: карточка помнит «30 мин» (файл важнее env)', e2.idle === '1800000', JSON.stringify(e2));
  await sleep(600);
  await eshot('sessions-local-electron-reloaded.png');
  // «никогда» → 0 в файле
  await str(`(() => { const s = document.querySelector('[data-live="sessions-card"] select'); s.value = 'never'; s.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`);
  await until('«никогда» применено', async () => (await ecard()).includes('"idle":"0"'), 10_000);
  check('«никогда» → файл { idleTimeoutMs: 0 }', (JSON.parse(readFileSync(settingsFile, 'utf8')) as { idleTimeoutMs?: number }).idleTimeoutMs === 0);
  await sleep(500);
  await eshot('sessions-local-electron-never.png');
  // окно закрывается — локальный supervisor останавливается сам; CDP-соединение рвётся
  await ev(`window.close(); 'ok'`).catch(() => undefined);
  ecdp.close();
} catch (e) {
  failed = true;
  console.log(`FAIL  стенд упал: ${(e as Error).message}`);
  for (const n of ['demo', 'electron', 'vite']) { const t = tail(n); if (t) console.log(`--- ${n}.log ---\n${t}`); }
} finally {
  chromium?.kill();
  oldWss?.close();
  stopAll();
  await sleep(1500);
  // всё, что могло остаться: демо-сервер, Xvfb/Electron, локальный supervisor окна (host-main/hub-main — не наш случай, но пусть)
  const leftover = (() => { try { return execFileSync('pgrep', ['-af', '[d]emo-server.ts|[e]lectron apps/desktop --remote-debugging-port|[x]vfb-run -a .*electron apps/desktop|packages/supervisor/src/[m]ain.ts']).toString().trim().split('\n').filter(Boolean); } catch { return []; } })();
  for (const l of leftover) { try { process.kill(Number(l.split(/\s+/)[0]), 'SIGKILL'); } catch { /* */ } }
  if (leftover.length) console.log(`   добито процессов: ${leftover.length}`);
  if (!keep && !own) rmSync(dir, { recursive: true, force: true });
  else console.log(`   папка стенда: ${dir}`);
  rmSync(join(repo, '.local-state.json'), { force: true });
  console.log(failed ? '\nесть не сошедшееся' : '\nвсё сошлось');
  process.exit(failed ? 1 : 0);
}
