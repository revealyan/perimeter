// Стенд уведомлений в окне приложения (Э3-7c) — мост webview ↔ окно → perimeter:notify → main работает только в
// настоящем Electron: Electron 45 под Xvfb (xvfb-run -a, --remote-debugging-port), изолированный HOME, окно — dev (vite
// :5173 из apps/desktop), пульт — сборка apps/web/dist в <webview> (app://perimeter). Окно запускает локальную v2
// (V2Local, как в local-v2-shot) — webview с bridge=local монтируется только при «запущен»; сессий в ней не заводим
// (это настоящий Claude Code владельца): адрес webview переключается на стендовые хост с подставным движком и хаб
// (как apps/web/scripts/notify-shot.mts: проект «demo», сессии «уведомления» и «правка»), bridge=local остаётся — dom-ready
// нового документа повторяет handshake, пульт получает порт. Фокус гостя — CDP Emulation.setFocusEmulationEnabled
// (true — «пульт перед глазами», false — как есть: гость не в фокусе). Сценарий:
//   1. чужая сессия закончила ход, пульт без фокуса → в stdout Electron «[notify] perimeter · уведомления — ход завершён»
//      (окно → preload notify → main → уведомление ОС; строка журнала main), в пульте — тост с «Открыть» → снимок;
//   2. пульт в фокусе, открыта та же сессия: ход кончился → тост есть, строки [notify] нет («не перед глазами»);
//   3. без фокуса → [notify] с первыми словами итога («ход завершён · Проверил карточки…»);
//   4. чужая сессия спросила разрешение (Edit) → [notify] «ждёт разрешения: Edit», тост-колокольчик → снимок;
//   5. ход, остановленный человеком, — без [notify]; перевыпуск карточки при открытии сессии — без второй строки;
//   6. протокол моста прогоном (Runtime.evaluate в госте + синтетический dom-ready): notify без строк / длинный → отказ
//      с id, forward на local → local.
// Всё останавливается по PID (окно закрывается само — V2Local останавливается; vite и Electron — по PID/группе),
// временная папка удаляется (--keep — оставить). Код выхода 1 — что-то не сошлось.
// Запуск (из корня репозитория): npx tsx apps/desktop/scripts/notify-shot.mts [порт cdp=9334] [папка] [--keep]
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { Cdp } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { ProjectStore, startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { fakeQuery, newIo, resultMsg, sleep, userText, type FakeIo } from '../../../packages/engine-host/src/testkit.js';
import type { SdkMsg } from '../../../packages/engine/src/session/types.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const cdpPort = Number(args.find((a) => /^\d+$/.test(a)) ?? 9334);
/** Папка стенда: своя (аргумент — сохраняется со снимками в <папка>/shots) или временная в TMPDIR (удаляется в конце). */
const own = args.find((a) => a.startsWith('/'));
const dir = own ?? mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-notify-shot-'));
mkdirSync(dir, { recursive: true });
/** Снимки: рядом с другими стендами (смотреть глазами); со своей папкой — в <папка>/shots. */
const OUT = own ? join(dir, 'shots') : join(homedir(), '.cache/tmp/perimeter-stand/notify-electron');
mkdirSync(OUT, { recursive: true });

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};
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

type Target = { type: string; url: string; webSocketDebuggerUrl: string };
const targets = async (): Promise<Target[]> => (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as Target[];
const evalIn = async (c: Cdp, js: string): Promise<unknown> => {
  const r = await c.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
  if (r['exceptionDetails']) throw new Error(`оценка не удалась: ${JSON.stringify(r['exceptionDetails']).slice(0, 400)} — ${js.slice(0, 120)}`);
  return (r['result'] as { value?: unknown })?.value;
};

/* ─── подставной движок: по словам реплики — свой ход (как apps/web/scripts/notify-shot.mts) ─── */
const msg = (): string => `m-${randomBytes(4).toString('hex')}`;
const t = (text: string): SdkMsg => ({ type: 'assistant', message: { id: msg(), content: [{ type: 'text', text }] } } as unknown as SdkMsg);
const initMsg = (): SdkMsg => ({ type: 'system', subtype: 'init', tools: ['Bash', 'Read', 'Edit'], mcp_servers: [], model: 'claude-fake', permissionMode: 'default' } as unknown as SdkMsg);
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
        const r = await io.hooks!.canUseTool('Edit', { file_path: '/proj/a.txt', old_string: 'a', new_string: 'b' });
        if (r.behavior !== 'allow') { yield resultMsg('отказ'); continue; }
        yield t('Правку разрешили — внёс, тесты зелёные.');
        await pause(io, 150);
        yield resultMsg('готово');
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

/** Клиент уровня 2 на настоящем сокете: завести сессию, отправить реплику, ответить на карточку, остановить ход. */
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
  /** Ждать новый кадр типа с sessionId (буфер сначала чистится — ждём именно будущее). */
  waitFor(type: string, sessionId: string, ms = 15000, filter: (f: Record<string, unknown>) => boolean = () => true): Promise<Record<string, unknown>> {
    this.frames.length = 0;
    return new Promise((res, rej) => {
      const on = (d: WebSocket.RawData): void => { let f: Record<string, unknown>; try { f = JSON.parse(String(d)) as Record<string, unknown>; } catch { return; } if (f['type'] === type && f['sessionId'] === sessionId && filter(f)) { clearTimeout(timer); this.ws.off('message', on); res(f); } };
      const timer = setTimeout(() => { this.ws.off('message', on); rej(new Error(`нет кадра ${type} за ${ms} мс`)); }, ms);
      this.ws.on('message', on);
    });
  }
  close(): void { this.ws.close(); }
}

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
/** Строки [notify] из журнала Electron (stdout main). */
const notifyLines = (): string[] => { try { return readFileSync(join(dir, 'electron.log'), 'utf8').split('\n').filter((l) => l.includes('[notify]')); } catch { return []; } };

let hub: HubWithHost | null = null;
let engineHost: EngineHost | null = null;
let cdp: Cdp | null = null;
let wcdp: Cdp | null = null;
const closes: Array<() => Promise<void>> = [];
let viteStarted = false;

try {
  // сборка пульта (свежая) — окно отдаёт apps/web/dist схемой app://perimeter
  execFileSync('npx', ['vite', 'build'], { cwd: join(repo, 'apps/web'), stdio: 'ignore' });

  // стендовые хост (подставной движок) и хаб; проект «demo»
  const token = randomBytes(8).toString('hex');
  const engine = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), script) } });
  engineHost = engine.host;
  const url = engine.url;
  const hubPort = await freePort();
  mkdirSync(join(dir, 'data'), { recursive: true });
  const projects = new ProjectStore(join(dir, 'data', 'projects.json'), { defaultRoot: join(dir, 'store'), log: () => undefined });
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, projects });
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await c.hello();
  const made0 = await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' });
  if (made0['ok'] !== true) throw new Error(`проект «demo» не завёлся: ${JSON.stringify(made0).slice(0, 300)}`);
  const demoId = String(((made0['data'] as { project?: { id: string } })?.project)?.id);
  check('стендовые хост и хаб подняты (движок подставной), проект «demo» заведён', true, `${new URL(url).port} / ${hubPort}`);
  const made = async (name: string): Promise<string> => {
    const r = await c.cmd({ type: 'cmd:session.new', projectId: demoId, name });
    const id = String((r['data'] as { sessionId?: unknown })?.sessionId ?? '');
    if (!id) throw new Error(`сессия «${name}» не завелась: ${JSON.stringify(r).slice(0, 200)}`);
    return id;
  };
  const send = (sessionId: string, text: string): Promise<Record<string, unknown>> => c.cmd({ type: 'cmd:message.send', sessionId, text });

  // vite окна: поднят заранее (:5173) или скриптом — именно из apps/desktop (там свой vite 8)
  if (!(await portOpenAny(5173))) {
    // группа процессов: npx → node vite; останавливаем группу (иначе ребёнок vite остаётся на :5173 — найдено на стенде)
    spawnLog('vite', 'npx', ['vite', 'dev', '--config', 'renderer/vite.config.ts'], { cwd: join(repo, 'apps/desktop'), detached: true });
    await until('vite окна на 5173', () => portOpenAny(5173), 60_000);
    viteStarted = true;
  }
  // Electron под Xvfb: изолированный HOME, CDP
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron');
  if (!existsSync(electron)) throw new Error(`нет ${electron}`);
  spawnLog('electron', 'xvfb-run', ['-a', electron, 'apps/desktop', `--remote-debugging-port=${cdpPort}`], { env: { HOME: home, PERIMETER_DEV_URL: 'http://localhost:5173' }, detached: true });
  const mainWs = await until('Electron открыл CDP (главная страница)', async () => (await targets().catch(() => [])).find((t) => t.type === 'page' && !t.url.startsWith('app://'))?.webSocketDebuggerUrl, 60_000) as string;
  cdp = await Cdp.connect(mainWs);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await sleep(2500);
  const evalMain = async (js: string): Promise<unknown> => evalIn(cdp!, js);
  const str = async (js: string): Promise<string> => String(await evalMain(js) ?? '');
  /** Текущая цель webview (пульт) — своя на каждый webview-элемент/документ. */
  const connectWebview = async (): Promise<Cdp> => {
    const t = await until('цель webview', async () => (await targets().catch(() => [])).find((x) => x.type === 'webview' && x.url.startsWith('app://')), 60_000) as Target;
    wcdp?.close();
    wcdp = await Cdp.connect(t.webSocketDebuggerUrl);
    await wcdp.send('Page.enable');
    await wcdp.send('Runtime.enable');
    return wcdp;
  };
  const evalWv = async (js: string): Promise<unknown> => evalIn(wcdp!, js);
  const shotWv = async (name: string): Promise<void> => {
    const r = await wcdp!.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, name), Buffer.from(String(r['data']), 'base64'));
    console.log('shot', join(OUT, name));
  };
  const shotMain = async (name: string): Promise<void> => {
    const r = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, name), Buffer.from(String(r['data']), 'base64'));
    console.log('shot', join(OUT, name));
  };
  const attention = async (): Promise<{ hidden: boolean; focus: boolean }> => JSON.parse(String(await evalWv(`JSON.stringify({ hidden: document.hidden, focus: document.hasFocus() })`))) as { hidden: boolean; focus: boolean };
  const focus = async (on: boolean): Promise<void> => { await wcdp!.send('Emulation.setFocusEmulationEnabled', { enabled: on }); await sleep(200); };
  const toastText = async (): Promise<string> => String(await evalWv(`document.querySelector('.toast') ? document.querySelector('.toast').textContent : ''`) ?? '');

  // 1. окно: локальная v2 включена — окно само запускает хост и хаб (V2Local), webview с bridge=local монтируется при «запущен»
  console.log('\n1. окно: локальная v2, пульт с bridge=local переключён на стендовый хаб');
  await evalMain(`localStorage.setItem('perimeter:local-enabled','on'); localStorage.setItem('perimeter:local-product','v2'); localStorage.setItem('perimeter:env','local-v2'); localStorage.removeItem('perimeter:notify'); 'ok'`);
  await cdp.send('Page.reload');
  await until('V2Local «запущен · ws://…»', async () => (await str(`window.perimeterIPC.v2LocalStatus().then((v) => v.status)`)).startsWith('запущен · ws://'), 150_000);
  await until('webview пульта готов', async () => (await str(`!!document.querySelector('webview.v2-webview.is-ready')`)) === 'true', 60_000);
  const src0 = await str(`document.querySelector('webview')?.getAttribute('src') || ''`);
  check('адрес пульта от окна: bridge=local&conn=local-v2 (V2Local запущен, сессий в нём не заводим)', src0.includes('bridge=local') && src0.includes('conn=local-v2'), src0.slice(0, 120));
  // адрес webview — на стендовый хаб (тот же app://perimeter, bridge=local остаётся): новый документ → dom-ready → handshake
  const standSrc = `app://perimeter/index.html?live=${encodeURIComponent(`ws://127.0.0.1:${hubPort}`)}&server=${encodeURIComponent('Стенд (уведомления)')}&bridge=local&conn=local-v2`;
  await evalMain(`document.querySelector('webview').setAttribute('src', ${JSON.stringify(standSrc)}); 'ok'`);
  await sleep(1500);
  await until('webview готов на стенде', async () => (await str(`!!document.querySelector('webview.v2-webview.is-ready')`)) === 'true', 60_000);
  await connectWebview();
  await until('пульт подключился к стендовому хабу (список сессий)', async () => /Сессий пока нет|demo/.test(String(await evalWv(`document.body ? document.body.innerText : ''`))), 60_000);
  const src1 = await evalWv(`location.href`);
  check('пульт открыл стендовый хаб с bridge=local (адрес webview переключён)', String(src1).includes(`live=ws`) && String(src1).includes('bridge=local'), String(src1).slice(0, 140));
  const att0 = await attention();
  check('гость без фокуса (Emulation.setFocusEmulationEnabled не включали): document.hasFocus() false, не скрыт', att0.focus === false && att0.hidden === false, JSON.stringify(att0));

  // 2. чужая сессия закончила ход, пульт без фокуса → окно → main: [notify]; тост с «Открыть»
  console.log('\n2. чужая сессия: ход кончился, пульт не в фокусе → [notify] в stdout Electron');
  const sidA = await made('уведомления');
  const p1 = c.waitFor('event:turn.result', sidA);
  await send(sidA, 'ход: проверь карточки');
  await p1;
  const n1 = (await until('[notify] о конце хода в журнале Electron', () => notifyLines().find((l) => l.includes('уведомления — ход завершён')), 15_000).catch(() => '')) as string;
  check('[notify] perimeter · уведомления — ход завершён: мост → окно → preload notify → main (уведомление ОС)', /уведомления — ход завершён$/.test(n1), n1 || JSON.stringify(notifyLines()));
  await until('тост в пульте', async () => /Ход завершён · уведомления/.test(await toastText()), 10_000);
  check('тост в пульте «Ход завершён · уведомления» с «Открыть»', /Открыть/.test(await toastText()), await toastText());
  await sleep(300);
  await shotWv('notify-e-1-тост-чужая.png');
  await shotMain('notify-e-2-окно.png');

  // 3. пульт в фокусе, открыта та же сессия: ход кончился → тост есть, [notify] нет
  console.log('\n3. своя сессия в фокусе: только тост');
  await focus(true);
  const att1 = await attention();
  check('Emulation.setFocusEmulationEnabled true: document.hasFocus() true', att1.focus === true, JSON.stringify(att1));
  await evalWv(`(() => { const u = new URL(location.href); u.searchParams.set('view', 'session'); u.searchParams.set('id', ${JSON.stringify(sidA)}); location.replace(u.href); return 'ok'; })()`);
  await until('сессия A открыта в пульте', async () => (await evalWv(`new URLSearchParams(location.search).get('id')`)) === sidA, 15_000);
  await until('лента сессии A', async () => Number(await evalWv(`document.querySelectorAll('.fcol > *').length`)) > 0, 30_000);
  const att1b = await attention();
  check('после перехода в сессию фокус тот же (emulation держится на цели)', att1b.focus === true, JSON.stringify(att1b));
  const before3 = notifyLines().length;
  const p3 = c.waitFor('event:turn.result', sidA);
  await send(sidA, 'ход: в фокусе');
  await p3;
  await until('тост о конце своего хода', async () => (await toastText()) === 'Ход завершён', 10_000);
  await sleep(1500);
  check('пульт в фокусе, своя сессия: тост «Ход завершён» есть, строки [notify] нет («не перед глазами»)', notifyLines().length === before3 && (await toastText()) === 'Ход завершён', `${notifyLines().length - before3} новых строк [notify]`);
  await evalWv(`document.querySelector('.toast .ic-x').click(); 'ok'`);

  // 4. без фокуса: [notify] с первыми словами итога (лента открыта — текст известен)
  console.log('\n4. своя сессия без фокуса: [notify] с первыми словами итога');
  await focus(false);
  const att2 = await attention();
  check('фокус снят: document.hasFocus() false', att2.focus === false, JSON.stringify(att2));
  const p4 = c.waitFor('event:turn.result', sidA);
  await send(sidA, 'ход: без фокуса');
  await p4;
  const n4 = (await until('[notify] с первыми словами итога', () => notifyLines().find((l) => l.includes('ход завершён · Проверил карточки приложений')), 15_000).catch(() => '')) as string;
  check('[notify] perimeter · уведомления — ход завершён · Проверил карточки приложений на стенде — всё сошлось.', /уведомления — ход завершён · Проверил карточки приложений на стенде — всё сошлось\.$/.test(n4), n4 || JSON.stringify(notifyLines()));
  await shotWv('notify-e-3-тост-своя-без-фокуса.png');
  await evalWv(`document.querySelector('.toast .ic-x').click(); 'ok'`);

  // 5. чужая сессия спросила разрешение → [notify] «ждёт разрешения: Edit», тост-колокольчик; открыть её — карточка перевыпущена, дубля нет
  console.log('\n5. карточка разрешения чужой сессии');
  const sidB = await made('правка');
  const card5p = c.waitFor('event:permission.request', sidB);
  void send(sidB, 'спроси: правку a.txt');
  const card5 = await card5p;
  const n5 = (await until('[notify] о карточке', () => notifyLines().find((l) => l.includes('правка — ждёт разрешения: Edit')), 15_000).catch(() => '')) as string;
  check('[notify] perimeter · правка — ждёт разрешения: Edit', /правка — ждёт разрешения: Edit$/.test(n5), n5 || JSON.stringify(notifyLines()));
  await until('тост-колокольчик', async () => (await evalWv(`document.querySelector('.toast')?.getAttribute('data-toast')`)) === 'bell', 10_000);
  check('тост «Ждёт разрешения: Edit · правка» с колокольчиком и «Открыть»', /Ждёт разрешения: Edit · правка/.test(await toastText()) && /Открыть/.test(await toastText()), await toastText());
  await sleep(300);
  await shotWv('notify-e-4-тост-разрешение.png');
  const reqId = String(card5['requestId']);
  const beforeOpen = notifyLines().length;
  await evalWv(`document.querySelector('.toast .undo').click(); 'ok'`);
  await until('сессия B открыта', async () => (await evalWv(`new URLSearchParams(location.search).get('id')`)) === sidB, 15_000);
  await until('карточка разрешения в ленте', async () => /Разрешить/.test(String(await evalWv(`document.querySelector('.fcol')?.textContent ?? ''`))), 30_000);
  await sleep(1500);
  const linesAfterOpen = notifyLines().length;
  check('карточка перевыпущена при открытии сессии (тот же requestId): второй строки [notify] и второго тоста нет', linesAfterOpen === beforeOpen && (await toastText()) === '', `${linesAfterOpen - beforeOpen} новых строк [notify], тост: «${await toastText()}»`);
  await shotWv('notify-e-5-карточка.png');

  // 6. ход, остановленный человеком, — без [notify]
  console.log('\n6. остановленный человеком ход — молча');
  await c.cmd({ type: 'cmd:permission.respond', sessionId: sidB, requestId: reqId, behavior: 'allow' });
  await c.waitFor('event:turn.result', sidB);
  await sleep(1500);
  await evalWv(`document.querySelector('.toast .ic-x')?.click(); 'ok'`);
  const before6 = notifyLines().length;
  const working = c.waitFor('event:session.state', sidB, 10_000, (f) => f['state'] === 'working');
  await send(sidB, 'стоп: печатай пока не остановят');
  await working;
  await c.cmd({ type: 'cmd:interrupt', sessionId: sidB });
  const tr = await c.waitFor('event:turn.result', sidB);
  await sleep(1500);
  check('interrupted: true → ни [notify], ни тоста', tr['interrupted'] === true && notifyLines().length === before6 && (await toastText()) === '', JSON.stringify({ interrupted: tr['interrupted'], toast: await toastText() }));

  // 7. протокол моста прогоном из гостя: notify без строк / длинный → отказ с id; forward → local; затем «Разрешить» в ленте — ответ уходит хабу
  console.log('\n7. протокол моста: отказы словами, forward → local');
  const probe = await (async (): Promise<string> => {
    await evalWv(`window.__probe = { replies: [] }; window.addEventListener('message', (e) => { if (e.source === window || !e.data || e.data.type !== 'perimeter:bridge:port' || !e.ports || !e.ports[0]) return; const p = e.ports[0]; p.onmessage = (ev) => { window.__probe.replies.push(ev.data); }; p.start(); p.postMessage({ id: 1, type: 'perimeter:notify' }); p.postMessage({ id: 2, type: 'perimeter:notify', title: 'я'.repeat(201), body: '' }); p.postMessage({ id: 3, type: 'perimeter:notify', title: 't', body: 5 }); p.postMessage({ id: 4, type: 'perimeter:forward', port: 3000 }); }); 'ok'`);
    await evalMain(`document.querySelector('webview').dispatchEvent(new Event('dom-ready')); 'ok'`);
    return (await until('окно ответило на кадры пульта', async () => { try { const v = await evalWv(`JSON.stringify(window.__probe || null)`); const p = v ? (JSON.parse(v as string) as { replies: Array<{ id: unknown }> }) : null; return p && p.replies.filter((x) => typeof x.id === 'number').length >= 4 ? (v as string) : ''; } catch { return ''; } }, 30_000)) as string;
  })();
  const r7 = (JSON.parse(probe).replies as Array<{ id: number | null; type: string; ok: boolean; reason?: string; message?: string }>).filter((r): r is { id: number; type: string; ok: boolean; reason?: string; message?: string } => typeof r.id === 'number');
  const byId = (id: number) => r7.find((r) => r.id === id);
  check('notify без заголовка → отказ «заголовок уведомления — …», длинный заголовок → отказ, текст не строка → отказ, forward → local; в main ни одного лишнего [notify]', byId(1)?.ok === false && /заголовок уведомления/.test(byId(1)?.message ?? '') && byId(2)?.ok === false && byId(3)?.ok === false && /текст уведомления/.test(byId(3)?.message ?? '') && byId(4)?.ok === false && byId(4)?.reason === 'local' && notifyLines().length === before6, JSON.stringify(r7).slice(0, 400));
  // «Разрешить» не нажимали — карточка B снята ответом стенда; окно закрывается — Electron сам останавливает V2Local
  closes.push(async () => { try { await evalMain(`window.close(); 'ok'`); } catch { /* окно уже закрылось */ } });
} catch (e) {
  failed = true;
  console.log(`FAIL  сценарий прервался: ${(e as Error).message}`);
} finally {
  for (const cl of closes.reverse()) await cl().catch(() => undefined);
  for (const cl of [wcdp, cdp] as Array<Cdp | null>) { try { cl?.close(); } catch { /* уже */ } }
  await sleep(2500);
  stopAll();
  await hub?.server.close().catch(() => undefined);
  try { await engineHost?.close(); } catch { /* уже */ }
  await sleep(1500);
  // Electron и V2Local: окно закрылось само; если что-то осталось — показать и убить (сирот стенда не оставляем), vite — только если поднял скрипт
  const ports = viteStarted ? [5173, 8791, 8792, cdpPort] : [8791, 8792, cdpPort];
  await until('порты стенда свободны', () => execFileSync('ss', ['-ltnp'], { encoding: 'utf8' }).split('\n').every((l) => !ports.some((p) => l.includes(`:${p} `))), 10_000).catch(() => undefined);
  const left = execFileSync('ss', ['-ltnp'], { encoding: 'utf8' }).split('\n').filter((l) => ports.some((p) => l.includes(`:${p} `)));
  const leftover = (() => { try { return execFileSync('pgrep', ['-af', '[x]vfb-run -a .*electron apps/desktop|[e]lectron apps/desktop --remote-debugging-port|[h]ost-main.ts|[h]ub-main.ts']).toString().trim().split('\n').filter(Boolean); } catch { return []; } })();
  if (leftover.length > 0) {
    for (const l of leftover) { try { process.kill(Number(l.split(/\s+/)[0]), 'SIGKILL'); } catch { /* */ } }
    await sleep(500);
  }
  check('после стенда ни Electron, ни V2Local (порты свободны, процессов нет)', left.length === 0 && leftover.length === 0, `${left.join(' ; ').slice(0, 200)} | ${leftover.join(' ; ').slice(0, 200)}`);
  if (!keep) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* */ } } else console.log(`папка стенда сохранена: ${dir}`);
}
console.log(failed ? '\nесть не сошедшееся' : '\nвсё сошлось');
process.exit(failed ? 1 : 0);
