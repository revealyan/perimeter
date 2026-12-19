// Стенд проброса портов из пульта в окне (Э3-4) — мост webview ↔ окно работает только в настоящем Electron:
// Electron 45 под Xvfb (xvfb-run -a, --remote-debugging-port), изолированный HOME (без подключений и профилей
// владельца), пульт — сборка apps/web/dist в <webview> (app://perimeter), окно — dev (vite :5173 из apps/desktop;
// поднят заранее или скриптом). Сервер v2 — настоящий ssh на localhost: свой sshd на свободном порту (host key, ключ
// клиента и authorized_keys — временные; sshd — от текущего пользователя, без root), за ним — стендовые хост с
// подставным движком и хаб (как apps/web/scripts/panels-shot.mts: проект «demo», сессия «Порты»; Claude Code не
// запускается), http-заглушка на 18999. Окну — подключение { host: 127.0.0.1, port: <sshd>, user, product: 'v2',
// remotePort: <хаб>, privateKey } → ssh-туннель → пульт с bridge=1&conn=<id>. Сценарий:
//   1. карточка «Приложение» на данных хоста: mode app — на каждом порту «Открыть здесь», ссылок нет → снимок;
//   2. «Открыть здесь» на :18999 → мост (MessagePort) → perimeter:forward-port → настоящий ssh-туннель → пульт открыл
//      http://127.0.0.1:<локальный> (CDP Page.windowOpen в webview; подставной xdg-open в PATH — main позвал
//      shell.openExternal), в окне forwards() — проброс, GET через проброс — ответ заглушки; карточка: адрес сюда,
//      «Здесь: :18999 → …», «проброшено 1» → снимок;
//   3. клик по адресу — windowOpen с тем же адресом; «убрать» → проброса нет, «Открыть здесь» вернулся;
//   4. sshd остановлен (всё дерево) → туннель оборван → карточка «Нет связи с хабом» → снимок; прогон протокола:
//      forward без туннеля → отказ словами от main (обёртка Electron снята), неверный порт → отказ, чужой тип — тишина;
//   5. «Этот компьютер · v2» (окно запускает V2Local: настоящий хост dev-режима, сессий не заводим) → пульт с
//      bridge=local&conn=local-v2; CDP-прогон протокола: в webview приёмник порта (Runtime.evaluate), окно повторяет
//      handshake (синтетический dom-ready на webview) → forward {port} → { ok: false, reason: 'local' }, forwards — [],
//      без единого IPC в окне → снимок.
// Всё останавливается по PID (окно закрывается само — V2Local и supervisor останавливаются; sshd, vite, Electron —
// по PID/группе), временная папка удаляется (--keep — оставить). Код выхода 1 — что-то не сошлось.
// Запуск (из корня репозитория): npx tsx apps/desktop/scripts/ports-shot.mts [порт cdp=9333] [папка] [--keep]
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createServer as createHttpServer, get } from 'node:http';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { Cdp } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { ProjectStore, startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const cdpPort = Number(args.find((a) => /^\d+$/.test(a)) ?? 9333);
/** Папка стенда: своя (аргумент — сохраняется со снимками в <папка>/shots) или временная в TMPDIR (удаляется в конце). */
const own = args.find((a) => a.startsWith('/'));
const dir = own ?? mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-ports-shot-'));
mkdirSync(dir, { recursive: true });
/** Снимки: рядом с другими стендами (смотреть глазами); со своей папкой — в <папка>/shots. */
const OUT = own ? join(dir, 'shots') : join(homedir(), '.cache/tmp/perimeter-stand/ports');
mkdirSync(OUT, { recursive: true });
const STUB_PORT = 18999;
const user = userInfo().username;

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, test: () => Promise<boolean | unknown> | boolean | unknown, ms = 30_000): Promise<unknown> => {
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
/** GET без keep-alive (новое соединение): после снятия проброса порт должен закрыться — переиспользованный сокет ответил бы и так. */
const httpText = (url: string): Promise<string> => new Promise((resolve, reject) => { get(url, { agent: false }, (res) => { let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve(`${res.statusCode} ${b}`)); }).on('error', reject); });

type Target = { type: string; url: string; webSocketDebuggerUrl: string };
const targets = async (): Promise<Target[]> => (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as Target[];
const evalIn = async (c: Cdp, js: string): Promise<unknown> => {
  const r = await c.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
  if (r['exceptionDetails']) throw new Error(`оценка не удалась: ${JSON.stringify(r['exceptionDetails']).slice(0, 400)} — ${js.slice(0, 120)}`);
  return (r['result'] as { value?: unknown })?.value;
};
type Forward = { connId: string; remotePort: number; localPort: number; url: string };

/** Клиент на настоящем сокете (уровень 2): проект и сессия стенда. */
class Client {
  private n = 0;
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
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
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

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
/** Убить процесс и его потомков (sshd -D обслуживает соединение ребёнком, тот уходит в свою сессию — группы мало). */
const killTree = (pid: number, signal: NodeJS.Signals): void => {
  const kids = (p: number): number[] => { try { return execFileSync('pgrep', ['-P', String(p)]).toString().trim().split('\n').filter(Boolean).map(Number); } catch { return []; } };
  for (const k of kids(pid)) killTree(k, signal);
  try { process.kill(pid, signal); } catch { /* уже вышел */ }
};
const stopAll = (): void => {
  for (const { name, proc, pgid } of procs.reverse()) {
    if (!proc || proc.exitCode !== null) continue;
    try {
      if (name === 'sshd' && proc.pid) killTree(proc.pid, 'SIGTERM');
      else if (pgid && proc.pid) process.kill(-proc.pid, 'SIGTERM'); else proc.kill('SIGTERM');
      console.log(`   остановлен ${name} (pid ${proc.pid})`);
    } catch { /* уже вышел */ }
  }
};

// http-заглушка: «приложение» на машине хоста, к которому пульт пробрасывает порт
let stubHits = 0;
const stub = createHttpServer().listen(STUB_PORT, '127.0.0.1');
stub.on('request', (_q, s) => { stubHits++; s.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }); s.end('stand stub: приложение машины хоста\n'); });

let hub: HubWithHost | null = null;
let engineHost: EngineHost | null = null;
let cdp: Cdp | null = null;
let wcdp: Cdp | null = null;
const closes: Array<() => Promise<void>> = [];
let viteStarted = false;

try {
  // сборка пульта (свежая) — окно отдаёт apps/web/dist схемой app://perimeter
  execFileSync('npx', ['vite', 'build'], { cwd: join(repo, 'apps/web'), stdio: 'ignore' });

  // sshd на localhost: временные ключи, вход текущим пользователем по ключу
  const sshDir = join(dir, 'ssh');
  rmSync(sshDir, { recursive: true, force: true }); // повторный запуск в ту же папку — ключи заводим заново
  mkdirSync(sshDir, { recursive: true });
  const sshKeygen = (f: string, comment: string): void => { execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', comment, '-f', f]); };
  sshKeygen(join(sshDir, 'host_ed25519'), 'ports-shot host');
  sshKeygen(join(sshDir, 'id_ed25519'), 'ports-shot client');
  writeFileSync(join(sshDir, 'authorized_keys'), readFileSync(`${sshDir}/id_ed25519.pub`, 'utf8'), { mode: 0o600 });
  const sshdPort = await freePort();
  writeFileSync(join(sshDir, 'sshd_config'), [
    `Port ${sshdPort}`, 'ListenAddress 127.0.0.1', `HostKey ${sshDir}/host_ed25519`, `PidFile ${sshDir}/sshd.pid`, `AuthorizedKeysFile ${sshDir}/authorized_keys`,
    'StrictModes no', 'UsePAM no', 'PasswordAuthentication no', 'KbdInteractiveAuthentication no', 'PubkeyAuthentication yes', `AllowUsers ${user}`, 'LogLevel VERBOSE', '',
  ].join('\n'));
  // sshd -D принимает соединения детьми (свои процессы): группа процессов — чтобы убить и их, а не только слушателя
  spawnLog('sshd', '/usr/sbin/sshd', ['-D', '-e', '-f', join(sshDir, 'sshd_config')], { detached: true });
  await until('sshd слушает', () => portOpen(sshdPort), 10_000);
  const sshProbe = execFileSync('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=no', '-o', `UserKnownHostsFile=${sshDir}/known_hosts`, '-i', join(sshDir, 'id_ed25519'), '-p', String(sshdPort), `${user}@127.0.0.1`, 'echo SSH_OK'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  check(`свой sshd на 127.0.0.1:${sshdPort}: вход по временному ключу (${user})`, sshProbe.trim() === 'SSH_OK', sshProbe.trim());

  // стендовые хост (подставной движок, панели настоящие) и хаб; проект «demo» и сессия «Порты»
  const token = randomBytes(8).toString('hex');
  const engine = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 10, stepMs: 250, ask: true })) } });
  engineHost = engine.host;
  const url = engine.url;
  const hubPort = await freePort();
  const store = join(dir, 'store');
  mkdirSync(join(dir, 'data'), { recursive: true });
  const projects = new ProjectStore(join(dir, 'data', 'projects.json'), { defaultRoot: store, log: () => undefined });
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, projects });
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await c.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 });
  const made = await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' });
  if (made['ok'] !== true) throw new Error(`проект «demo» не завёлся: ${JSON.stringify(made).slice(0, 300)}`);
  const demoId = String((dataOf(made)['project'] as { id: string }).id);
  const opened = await c.cmd({ type: 'cmd:session.new', projectId: demoId, name: 'Порты' });
  const sid = String(dataOf(opened)['sessionId']);
  c.close();
  check('стендовые хост и хаб подняты, сессия «Порты» в проекте «demo» заведена (движок подставной)', opened['ok'] === true && sid !== 'undefined', `${new URL(url).port} / ${hubPort}`);

  // vite окна: поднят заранее (:5173) или скриптом — именно из apps/desktop (там свой vite 8)
  if (!(await portOpenAny(5173))) {
    spawnLog('vite', 'npx', ['vite', 'dev', '--config', 'renderer/vite.config.ts'], { cwd: join(repo, 'apps/desktop') });
    await until('vite окна на 5173', () => portOpenAny(5173), 60_000);
    viteStarted = true;
  }
  // Electron под Xvfb: изолированный HOME, подставной xdg-open (shell.openExternal → лог адресов), CDP
  const home = join(dir, 'home');
  const bin = join(dir, 'bin');
  mkdirSync(home, { recursive: true });
  mkdirSync(bin, { recursive: true });
  const opensLog = join(dir, 'opens.log');
  writeFileSync(join(bin, 'xdg-open'), `#!/bin/sh\necho "$1" >> ${opensLog}\nexit 0\n`, { mode: 0o755 });
  const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron');
  if (!existsSync(electron)) throw new Error(`нет ${electron}`);
  spawnLog('electron', 'xvfb-run', ['-a', electron, 'apps/desktop', `--remote-debugging-port=${cdpPort}`], { env: { HOME: home, PATH: `${bin}:${process.env['PATH'] ?? ''}`, PERIMETER_DEV_URL: 'http://localhost:5173' }, detached: true });
  const mainWs = await until('Electron открыл CDP (главная страница)', async () => (await targets().catch(() => [])).find((t) => t.type === 'page' && !t.url.startsWith('app://'))?.webSocketDebuggerUrl, 60_000) as string;
  cdp = await Cdp.connect(mainWs);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await sleep(2500);
  const evalMain = async (js: string): Promise<unknown> => evalIn(cdp!, js);
  const str = async (js: string): Promise<string> => String(await evalMain(js) ?? '');
  /** Текущая цель webview (пульт) — своя на каждый webview-элемент. */
  const connectWebview = async (): Promise<Cdp> => {
    const t = await until('цель webview', async () => (await targets().catch(() => [])).find((x) => x.type === 'webview' && x.url.startsWith('app://')), 60_000) as Target;
    wcdp?.close();
    wcdp = await Cdp.connect(t.webSocketDebuggerUrl);
    await wcdp.send('Page.enable');
    await wcdp.send('Runtime.enable');
    return wcdp;
  };
  /** Page.windowOpen пульта — что пульт просил открыть (window.open / target=_blank). */
  let opens: string[] = [];
  const watchOpens = (w: Cdp): void => { opens = []; w.on((e) => { if (e.method === 'Page.windowOpen') opens.push(String((e.params as { url?: string }).url ?? '')); }); };
  const evalWv = async (js: string): Promise<unknown> => evalIn(wcdp!, js);
  /**
   * Прогон протокола моста из гостя (CDP): в webview ставится приёмник порта (Runtime.evaluate), затем окно повторяет
   * handshake — синтетический dom-ready на webview (Page.reload / смена src у webview-цели пересоздают документ мимо
   * скриптов CDP). Возвращает window.__probe после того, как накопились ответы с числовым id.
   */
  const probeProtocol = async (source: string, enough: (replies: Array<{ id: unknown }>) => boolean, what: string): Promise<string> => {
    await evalWv(source);
    await evalMain(`document.querySelector('webview').dispatchEvent(new Event('dom-ready')); 'ok'`);
    return (await until(what, async () => { try { const v = await evalWv(`JSON.stringify(window.__probe || null)`); const p = v ? (JSON.parse(v as string) as { replies: Array<{ id: unknown }> }) : null; return p && enough(p.replies) ? (v as string) : ''; } catch { return ''; } }, 30_000)) as string;
  };
  const shot = async (name: string): Promise<void> => {
    const r = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, name), Buffer.from(String(r['data']), 'base64'));
    console.log('shot', join(OUT, name));
  };

  // 1. изолированное окно: без локальной среды, одно подключение — «сервер v2» по ssh на localhost
  console.log('\n1. окно: подключение v2 к стенду через настоящий ssh');
  await evalMain(`localStorage.setItem('perimeter:local-enabled','off'); localStorage.setItem('perimeter:notify','off'); 'ok'`);
  const added = await evalMain(`window.perimeterIPC.addConnection(${JSON.stringify({ name: 'Стенд (ssh localhost)', host: '127.0.0.1', port: sshdPort, user, product: 'v2', remotePort: hubPort, privateKey: join(sshDir, 'id_ed25519') })}).then((c) => JSON.stringify(c))`) as string;
  const info = JSON.parse(added) as { id: string; status: string; wsUrl: string };
  const connId = info.id;
  await until('туннель подключения поднят («подключён»)', async () => (await str(`window.perimeterIPC.connections().then((l) => l.find((c) => c.id === ${JSON.stringify(connId)})?.status ?? '')`)) === 'подключён', 40_000);
  const tunnel = JSON.parse(await str(`window.perimeterIPC.connections().then((l) => JSON.stringify(l.find((c) => c.id === ${JSON.stringify(connId)})))`)) as { status: string; wsUrl: string; localPort: number };
  check('подключение по ssh: туннель поднят, адрес хаба — локальный порт', tunnel.status === 'подключён' && tunnel.wsUrl === `ws://127.0.0.1:${tunnel.localPort}`, `${tunnel.status} ${tunnel.wsUrl}`);
  await evalMain(`localStorage.setItem('perimeter:env', ${JSON.stringify(connId)}); 'ok'`);
  await cdp.send('Page.reload');
  await sleep(1500);
  await until('webview пульта готов', async () => (await str(`!!document.querySelector('webview.v2-webview.is-ready')`)) === 'true', 60_000);
  const src = await str(`document.querySelector('webview')?.getAttribute('src') || ''`);
  const q = new URL(src.replace('app://perimeter/index.html', 'http://x/')).searchParams;
  const wvAttrs = await str(`(() => { const w = document.querySelector('webview'); return JSON.stringify({ allowpopups: w?.getAttribute('allowpopups') ?? null, partition: w?.getAttribute('partition') }); })()`);
  const attrs = JSON.parse(wvAttrs) as { allowpopups: string | null; partition: string };
  check('адрес пульта: туннель, bridge=1, conn — id подключения; allowpopups; раздел хранения', q.get('live') === tunnel.wsUrl && q.get('bridge') === '1' && q.get('conn') === connId && attrs.allowpopups !== null && attrs.partition === `persist:v2-${connId}`, `${q.get('live')} | bridge=${q.get('bridge')} conn=${q.get('conn')} | ${wvAttrs}`);
  const w = await connectWebview();
  watchOpens(w);
  await until('пульт подключился к хабу через туннель (список сессий)', async () => /Порты/.test(String(await evalWv(`document.body ? document.body.innerText : ''`))), 60_000);
  // открыть сессию «Порты» — как по закладке ?view=session&id=… (в окне адрес задаёт V2Console; здесь — навигация внутри webview, dom-ready снова пришлёт порт)
  await evalWv(`(() => { const u = new URL(location.href); u.searchParams.set('view', 'session'); u.searchParams.set('id', ${JSON.stringify(sid)}); location.replace(u.href); return 'ok'; })()`);
  await until('карточка «Приложение» на данных хоста (mode app)', async () => (await evalWv(`document.querySelector('[data-live="app"]')?.getAttribute('data-mode')`)) === 'app' && (await evalWv(`document.querySelectorAll('[data-live="app"] [data-port]').length`)) !== 0, 60_000);
  await sleep(1200);
  const card = await evalWv(`(() => { const a = document.querySelector('[data-live="app"]'); return JSON.stringify({ ports: [...a.querySelectorAll('[data-port]')].map((e) => Number(e.getAttribute('data-port'))), fwd: a.querySelectorAll('[data-live="port-forward"]').length, links: a.querySelectorAll('[data-live="port-open"]').length, here: a.querySelector('[data-live="forwards"]')?.textContent ?? null, hint: a.querySelector('.fnote:last-child')?.textContent ?? '', rows: [...a.querySelectorAll('[data-port]')].map((e) => e.getAttribute('data-port') + ':' + e.querySelector('.st')?.textContent) }); })()`) as string;
  const cardInfo = JSON.parse(card) as { ports: number[]; fwd: number; links: number; here: string | null; hint: string; rows: string[] };
  check('карточка «Приложение»: mode app, на каждом порту «Открыть здесь», ссылок и проброшенных нет', cardInfo.ports.length > 0 && cardInfo.fwd === cardInfo.ports.length && cardInfo.links === 0 && cardInfo.here === null && cardInfo.rows.every((r) => /Открыть здесь$/.test(r)), `${cardInfo.ports.join(',')} | ${cardInfo.rows.slice(0, 3).join(' ; ')}`);
  check(`среди портов — заглушка :${STUB_PORT}, хаб и хост стенда`, cardInfo.ports.includes(STUB_PORT) && cardInfo.ports.includes(hubPort) && cardInfo.ports.includes(Number(new URL(url).port)), cardInfo.ports.join(','));
  check('подсказка: «Открыть здесь» пробрасывает порт через приложение', /пробрасывает порт/.test(cardInfo.hint), cardInfo.hint);
  await shot('ports-1-app-card.png');

  // 2. «Открыть здесь» на :18999 → мост → ssh-туннель → адрес открыт (window.open → main → внешний браузер)
  console.log('\n2. «Открыть здесь» :18999 → проброс через ssh → адрес открыт');
  const before = JSON.parse(await str(`window.perimeterIPC.forwards().then((l) => JSON.stringify(l))`)) as Forward[];
  await evalWv(`document.querySelector('[data-live="app"] [data-port="${STUB_PORT}"] [data-live="port-forward"]').click(); 'ok'`);
  const row = await until('строка :18999 — адрес сюда (проброшен)', async () => { const v = await evalWv(`(() => { const a = document.querySelector('[data-live="app"] [data-port="${STUB_PORT}"] [data-live="port-open"]'); return a ? a.getAttribute('data-local') : ''; })()`); return v !== '' ? v : ''; ; }, 30_000) as string;
  const localPort = Number(row);
  const url2 = `http://127.0.0.1:${localPort}`;
  await sleep(800);
  const after = JSON.parse(await str(`window.perimeterIPC.forwards().then((l) => JSON.stringify(l))`)) as Forward[];
  check('в окне появился проброс :18999 → локальный порт (perimeter:forward-port по мосту)', before.length === 0 && after.some((f) => f.connId === connId && f.remotePort === STUB_PORT && f.localPort === localPort && f.url === url2), JSON.stringify(after));
  const xdgOpens = (): string[] => { try { return readFileSync(opensLog, 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const norm = (u: string): string => { try { return new URL(u).href; } catch { return u; } };
  check('пульт открыл адрес здесь (window.open → обработчик main → внешний браузер: CDP windowOpen и подставной xdg-open)', opens.some((u) => norm(u) === norm(url2)) && xdgOpens().some((u) => norm(u) === norm(url2)), `${JSON.stringify(opens)} | xdg-open: ${JSON.stringify(xdgOpens())}`);
  const viaForward = await httpText(url2);
  check('GET через проброс → ssh → заглушка стенда отвечает', viaForward.includes('stand stub') && stubHits > 0, viaForward.replace(/\n/g, ''));
  const card2 = JSON.parse(await evalWv(`(() => { const a = document.querySelector('[data-live="app"]'); return JSON.stringify({ count: a.querySelector('.cbar .n')?.textContent ?? '', here: a.querySelector('[data-live="forwards"]')?.textContent ?? '', un: a.querySelectorAll('[data-live="port-unforward"]').length, fwd: a.querySelectorAll('[data-live="port-forward"]').length, busy: !!a.querySelector('[data-live="port-forwarding"]'), err: a.querySelector('[data-live="app-error"]')?.textContent ?? '' }); })()`) as string) as { count: string; here: string; un: number; fwd: number; busy: boolean; err: string };
  check('карточка: «N портов · 1 здесь», «Здесь: :18999 → 127.0.0.1:<порт>», убрать — в шапке и в строке, «пробрасываю…» ушло, ошибки нет', / · 1 здесь$/.test(card2.count) && card2.here.includes(`:18999`) && card2.here.includes(`127.0.0.1:${localPort}`) && card2.un === 2 && card2.fwd === cardInfo.ports.length - 1 && !card2.busy && card2.err === '', JSON.stringify(card2));
  await shot('ports-2-forwarded.png');
  // клик по адресу — та же ссылка без нового проброса
  opens = [];
  await evalWv(`document.querySelector('[data-live="app"] [data-port="${STUB_PORT}"] [data-live="port-open"]').click(); 'ok'`);
  await until('windowOpen по клику на адрес', () => opens.some((u) => new URL(u).href === new URL(url2).href), 10_000);
  const after2 = JSON.parse(await str(`window.perimeterIPC.forwards().then((l) => JSON.stringify(l))`)) as Forward[];
  check('клик по адресу «здесь» — открылся тот же адрес, второй проброс не заводился', after2.length === 1, `${JSON.stringify(opens)} | ${JSON.stringify(after2)}`);

  // 3. убрать проброс
  console.log('\n3. «убрать»');
  await evalWv(`document.querySelector('[data-live="app"] [data-port="${STUB_PORT}"] [data-live="port-unforward"]').click(); 'ok'`);
  await until('проброс снят в окне', async () => (await str(`window.perimeterIPC.forwards().then((l) => l.length)`)) === '0', 15_000);
  await until('карточка: строка :18999 — снова «Открыть здесь», шапки проброшенных нет', async () => (await evalWv(`!!document.querySelector('[data-live="app"] [data-port="${STUB_PORT}"] [data-live="port-forward"]') && !document.querySelector('[data-live="forwards"]')`)) === true, 15_000);
  check('проброс снят (unforward по мосту), карточка вернулась к кнопкам', true);
  const gone = await httpText(url2).then(() => 'отвечает', (e: Error) => e.message);
  check('локальный порт проброса закрыт (GET сюда — отказ)', gone !== 'отвечает', gone.slice(0, 60));

  // 4. sshd остановлен (всё дерево: сессии sshd живут в своих группах) → туннель оборван → пульт без связи; отказ main словами — прогоном протокола
  console.log('\n4. туннель оборван: пульт без связи, окно отказывает словами');
  const sshdEntry = procs.find((p) => p.name === 'sshd');
  // сначала дерево (pgrep -P), затем группа слушателя
  if (sshdEntry?.proc?.pid) { killTree(sshdEntry.proc.pid, 'SIGKILL'); try { process.kill(-sshdEntry.proc.pid, 'SIGKILL'); } catch { /* группа */ } }
  // обрыв: sshd умер — ssh2 видит close и пересобирает туннель, попытка к мёртвому порту — статус «нет связи: …»
  const connStatus = (): Promise<string> => str(`window.perimeterIPC.connections().then((l) => l.find((c) => c.id === ${JSON.stringify(connId)})?.status ?? '')`);
  const t0 = Date.now();
  try {
    await until('окно видит обрыв туннеля', async () => (await connStatus()) !== 'подключён', 60_000);
  } catch (e) {
    const st = await connStatus();
    const raw = await str(`window.perimeterIPC.onTunnelStatus(() => undefined)`);
    throw new Error(`${(e as Error).message} — статус ${JSON.stringify(st)}, raw ${JSON.stringify(raw)}, sshd-порт открыт: ${await portOpen(sshdPort)}`);
  }
  const broken = await connStatus();
  check('окно увидело обрыв туннеля (статус «нет связи: …»)', /нет связи/.test(broken), `${broken} за ${Math.round((Date.now() - t0) / 1000)} с`);
  await until('карточка «Приложение» без связи с хабом', async () => /Нет связи с хабом/.test(String(await evalWv(`document.querySelector('[data-live="cards"]')?.textContent ?? ''`))), 60_000);
  check('карточка: «Нет связи с хабом» вместо кнопок (пульт честно без связи)', true);
  await sleep(800);
  await shot('ports-3-offline.png');
  // прогон протокола: окно на forward отвечает словами main, на чушь — отказом с id, чужой тип и не-кадр — тишина
  await connectWebview();
  let probe4 = '';
  try {
    probe4 = await probeProtocol(`window.__probe = { replies: [] }; window.addEventListener('message', (e) => { if (e.source === window || !e.data || e.data.type !== 'perimeter:bridge:port' || !e.ports || !e.ports[0]) return; const p = e.ports[0]; p.onmessage = (ev) => { window.__probe.replies.push(ev.data); }; p.start(); p.postMessage({ id: 1, type: 'perimeter:forward', port: ${STUB_PORT} }); p.postMessage({ id: 2, type: 'perimeter:forward', port: 0 }); p.postMessage({ id: 3, type: 'perimeter:unforward', port: ${STUB_PORT} }); p.postMessage({ id: 4, type: 'perimeter:forwards' }); p.postMessage('junk'); p.postMessage({ id: 5, type: 'perimeter:run-cmd', port: 1 }); }); 'ok'`, (r) => r.filter((x) => typeof x.id === 'number').length >= 4, 'окно ответило на кадры пульта (туннель оборван)');
  } catch (e) {
    const diag = await evalWv(`JSON.stringify({ probe: window.__probe ?? null, href: location.href.slice(0, 120) })`).catch((x: unknown) => String(x));
    throw new Error(`${(e as Error).message} — ${String(diag)}`);
  }
  const r4 = (JSON.parse(probe4).replies as Array<{ id: number | null; type: string; ok: boolean; reason?: string; message?: string }>).filter((r): r is { id: number; type: string; ok: boolean; reason?: string; message?: string } => typeof r.id === 'number');
  const byId = (id: number): { id: number; type: string; ok: boolean; reason?: string; message?: string; removed?: boolean } | undefined => r4.find((r) => r.id === id);
  check('forward без туннеля → { ok: false, reason: error } словами main (обёртка Electron снята); неверный порт → отказ с id; unforward несуществующего — ok removed:false; forwards — ok []; чужой тип и не-кадр — тишина', byId(1)?.ok === false && byId(1)?.reason === 'error' && /туннель|подключен/i.test(byId(1)?.message ?? '') && !/Error invoking/.test(byId(1)?.message ?? '') && byId(2)?.ok === false && byId(2)?.message === 'неверный номер порта' && byId(3)?.ok === true && byId(3)?.removed === false && byId(4)?.ok === true && r4.length === 4, JSON.stringify(r4).slice(0, 400));
  const still = JSON.parse(await str(`window.perimeterIPC.forwards().then((l) => JSON.stringify(l))`)) as Forward[];
  check('проброса не появилось', still.length === 0, JSON.stringify(still));

  // 5. «Этот компьютер · v2»: bridge=local, CDP-прогон протокола (окно отвечает local без IPC)
  console.log('\n5. «Этот компьютер · v2»: bridge=local — окно отвечает local, без IPC');
  await evalMain(`localStorage.setItem('perimeter:local-enabled','on'); localStorage.setItem('perimeter:local-product','v2'); localStorage.setItem('perimeter:env','local-v2'); 'ok'`);
  await cdp.send('Page.reload');
  await sleep(1500);
  await until('V2Local «запущен · ws://…»', async () => (await str(`window.perimeterIPC.v2LocalStatus().then((v) => v.status)`)).startsWith('запущен · ws://'), 120_000);
  await until('webview пульта local-v2 готов', async () => (await str(`!!document.querySelector('webview.v2-webview.is-ready')`)) === 'true', 60_000);
  const srcLocal = await str(`document.querySelector('webview')?.getAttribute('src') || ''`);
  const ql = new URL(srcLocal.replace('app://perimeter/index.html', 'http://x/')).searchParams;
  const v2view = JSON.parse(await str(`window.perimeterIPC.v2LocalStatus().then((v) => JSON.stringify(v))`)) as { wsUrl: string };
  check('адрес пульта local-v2: хаб V2Local, bridge=local, conn=local-v2', ql.get('live') === v2view.wsUrl && ql.get('bridge') === 'local' && ql.get('conn') === 'local-v2', srcLocal.slice(0, 140));
  await connectWebview();
  let probe = '';
  try {
    probe = await probeProtocol(`window.__probe = { replies: [] }; window.addEventListener('message', (e) => { if (e.source === window || !e.data || e.data.type !== 'perimeter:bridge:port' || !e.ports || !e.ports[0]) return; const p = e.ports[0]; window.__probe.handshake = { conn: e.data.conn, local: e.data.local, origin: e.origin }; p.onmessage = (ev) => { window.__probe.replies.push(ev.data); }; p.start(); p.postMessage({ id: 1, type: 'perimeter:forward', port: ${STUB_PORT} }); p.postMessage({ id: 2, type: 'perimeter:forwards' }); p.postMessage({ id: 3, type: 'perimeter:unforward', port: ${STUB_PORT} }); p.postMessage('junk'); }); 'ok'`, (r) => r.filter((x) => typeof x.id === 'number').length >= 3, 'CDP-прогон: окно ответило на кадры пульта');
  } catch (e) {
    const diag = await evalWv(`JSON.stringify({ probe: window.__probe ?? null, href: location.href.slice(0, 120) })`).catch((x: unknown) => String(x));
    throw new Error(`${(e as Error).message} — ${String(diag)}`);
  }
  const pr = JSON.parse(probe) as { handshake: { conn: string; local: boolean; origin: string }; replies: Array<{ id: number; type: string; ok: boolean; reason?: string; forwards?: unknown[]; message?: string }> };
  check('handshake: conn local-v2, local:true, источник — окно (origin dev-сервера), порт передан', pr.handshake.conn === 'local-v2' && pr.handshake.local === true && pr.handshake.origin === 'http://localhost:5173', JSON.stringify(pr.handshake));
  const f1 = pr.replies.find((r) => r.id === 1);
  check('forward → { ok: false, reason: local } словами; unforward → local; forwards → ok []', f1?.ok === false && f1?.reason === 'local' && /Этот компьютер/.test(f1?.message ?? '') && pr.replies.find((r) => r.id === 3)?.reason === 'local' && pr.replies.find((r) => r.id === 2)?.ok === true && pr.replies.find((r) => r.id === 2)?.forwards?.length === 0, JSON.stringify(pr.replies).slice(0, 300));
  const localForwards = JSON.parse(await str(`window.perimeterIPC.forwards().then((l) => JSON.stringify(l))`)) as Forward[];
  check('в окне ни одного проброса (local не зовёт IPC)', localForwards.length === 0, JSON.stringify(localForwards));
  await until('пульт local-v2 подключился («Сессий пока нет»)', async () => /Сессий пока нет/.test(String(await evalWv(`document.body ? document.body.innerText : ''`))), 60_000);
  await sleep(1200);
  await shot('ports-4-local.png');

  // закрыть окно — Electron сам останавливает V2Local и туннели
  closes.push(async () => { try { await evalMain(`window.close(); 'ok'`); } catch { /* окно уже закрылось */ } });
} catch (e) {
  failed = true;
  console.log(`FAIL  сценарий прервался: ${(e as Error).message}`);
} finally {
  for (const c of closes.reverse()) await c().catch(() => undefined);
  // wcdp присваивается внутри connectWebview — для компилятора он всё ещё null, отдаём через параметр
  for (const c of [wcdp, cdp] as Array<Cdp | null>) { try { c?.close(); } catch { /* уже */ } }
  await sleep(2500);
  stopAll();
  await hub?.server.close().catch(() => undefined);
  try { await engineHost?.close(); } catch { /* уже */ }
  stub.close();
  // Electron и V2Local: окно закрылось само (before-quit останавливает V2Local и туннели); если что-то осталось —
  // показать и убить (сирот стенда не оставляем), vite — только если поднял скрипт
  await sleep(1500);
  const ports = viteStarted ? [5173, 8791, 8792, cdpPort] : [8791, 8792, cdpPort];
  const left = execFileSync('ss', ['-ltnp'], { encoding: 'utf8' }).split('\n').filter((l) => ports.some((p) => l.includes(`:${p} `)));
  const leftover = (() => { try { return execFileSync('pgrep', ['-af', '[x]vfb-run -a .*electron apps/desktop|[e]lectron apps/desktop --remote-debugging-port|[X]vfb :99|[h]ost-main.ts|[h]ub-main.ts']).toString().trim().split('\n').filter(Boolean); } catch { return []; } })();
  if (leftover.length > 0) {
    for (const l of leftover) { try { process.kill(Number(l.split(/\s+/)[0]), 'SIGKILL'); } catch { /* */ } }
    await sleep(500);
  }
  check('после стенда ни Electron, ни V2Local, ни Xvfb (порты свободны, процессов нет)', left.length === 0 && leftover.length === 0, `${left.join(' ; ').slice(0, 200)} | ${leftover.join(' ; ').slice(0, 200)}`);
  if (!keep) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } } else console.log(`папка стенда сохранена: ${dir}`);
}
console.log(failed ? '\nесть не сошедшееся' : '\nвсё сошлось');
process.exit(failed ? 1 : 0);
