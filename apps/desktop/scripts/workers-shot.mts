// Стенд воркеров делегирования в сайдбаре старого окна (владелец 24.12: родитель «тж, хочу значит че…» и 12 воркеров с
// бейджами zai/zai-2 под ним). Всё в одной команде, останавливает само (по PID/группе), код выхода 1 — что-то не сошлось.
//   npx tsx apps/desktop/scripts/workers-shot.mts [папка] [--keep]
// Chromium без окна (как ui-shot.ts, но несколько снимков и проверок в одном сеансе), vite окна :5173 из apps/desktop
// (поднимает, если не слушает), демо-сервер беты (demo-server.ts, данные — во временной папке). Сценарий:
//   1. ws-клиент к демо-серверу: cmd:session.new — родитель «тж, хочу значит че…» и три воркера с parentSessionId и
//      agentOf (как их заводит delegate.ts), одному — «долго» (ходит);
//   2. сайдбар старого окна (открыта другая сессия): родитель свёрнут по умолчанию — шеврон слева от имени, счётчик «+3»,
//      «⟳ 1» (один работает), строк воркеров нет → снимок;
//   3. клик по шеврону → развёрнуто: три строки воркеров с бейджами «субагент · <аккаунт>», выбор записан в localStorage
//      по id родителя → снимок;
//   4. клик по строке воркера → шапка «субагент родителя тж, хочу значит че… →», клик по ней — лента родителя → снимок;
//   5. снова свернуть (выбор — false, и у активного родителя), новый воркер при свёрнутом — счётчик «+4» → снимок;
//   6. второй родитель с двумя воркерами без выбора: активен — развёрнуто по умолчанию; первый — свёрнут → снимок.
// Прод 8790 не трогается (сиды — только демо; WebSocket на 8790 в странице заблокирован). Снимки — ~/.cache/tmp/perimeter-stand/workers
// (со своей папкой — в <папка>/shots), смотреть глазами.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { Cdp, chromiumLauncher, findChromium, type LaunchedBrowser } from '../../../packages/supervisor/src/panels/rbrowser.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const own = args.find((a) => a.startsWith('/'));
const dir = own ?? mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-workers-shot-'));
mkdirSync(dir, { recursive: true });
const OUT = own ? join(dir, 'shots') : join(homedir(), '.cache/tmp/perimeter-stand/workers');
mkdirSync(OUT, { recursive: true });

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(what: string, test: () => Promise<T | false | null | undefined> | T | false | null | undefined, ms = 30_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v) return v as T;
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

/** Клиент уровня 1 на настоящем сокете до демо-сервера: hello, сессии. */
class Sup {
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
  static open(u: string): Promise<Sup> { return new Promise((res, rej) => { const ws = new WebSocket(u); ws.once('open', () => res(new Sup(ws))); ws.once('error', rej); }); }
  cmd(frame: object, ms = 15_000): Promise<Record<string, unknown>> {
    const id = `s${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, ms);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  async hello(): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:hello', lastSeq: {} }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── страница без окна (CDP): оценка, клики, снимок ───
type InPage = (...args: never[]) => unknown;
class Page {
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {}
  async ev(fn: InPage, ...a: unknown[]): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${a.map((x) => JSON.stringify(x)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async wait(fn: InPage, what: string, ms = 15_000, ...a: unknown[]): Promise<unknown> {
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
  /** Клик настоящей мышью по центру первого элемента (селектор + подстрока текста). */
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
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const PARENT = 'тж, хочу значит че…';
const PARENT2 = 'второй родитель';
const KEY = 'perimeter:parents-open';

let chromium: LaunchedBrowser | null = null;
try {
  // 1. демо-сервер стенда
  const demoPort = await freePort();
  spawnLog('demo', 'npx', ['tsx', 'packages/supervisor/scripts/demo-server.ts'], { env: { PERIMETER_PORT: String(demoPort), HOME: join(dir, 'home-demo'), DEMO_FLAVOR: 'vps', DEMO_FOREIGN: '0' }, detached: true });
  await until('демо-сервер стенда слушает', () => portOpen(demoPort), 90_000);
  check(`демо-сервер беты на 127.0.0.1:${demoPort} (сценарный движок, без Claude Code)`, await portOpen(demoPort));
  const sup = await Sup.open(`ws://127.0.0.1:${demoPort}`);
  await sup.hello();
  const projects = (dataOf(await sup.cmd({ type: 'cmd:project.list' }))['projects'] as Array<{ id: string; name: string }>) ?? [];
  const projectId = projects.find((p) => p.name === 'perimeter')?.id;
  const newSession = async (frame: Record<string, unknown>): Promise<string> => {
    const r = await sup.cmd({ type: 'cmd:session.new', ...(projectId ? { projectId } : {}), ...frame });
    if (r['ok'] !== true) throw new Error(`cmd:session.new отказал: ${JSON.stringify(r).slice(0, 200)}`);
    return String(dataOf(r)['sessionId']);
  };
  const parent = await newSession({ name: PARENT, profile: 'yan' });
  const workers: string[] = [];
  for (const [name, profile] of [['обзор ленты', 'zai'], ['правки стилей', 'yan'], ['сборка', 'zai']] as const) workers.push(await newSession({ name, profile, parentSessionId: parent, agentOf: 'delegate_to_agent' }));
  check('демо-сервер: родитель и три воркера с parentSessionId и agentOf (как заводит delegate.ts)', workers.length === 3 && workers.every((w) => w !== parent), `${parent} · ${workers.join(', ')}`);
  await sleep(900);
  await sup.cmd({ type: 'cmd:message.send', sessionId: workers[0]!, text: 'долго: сделай обзор ленты' });
  const list = (dataOf(await sup.cmd({ type: 'cmd:session.list' }))['sessions'] as Array<{ id: string; parentSessionId?: string }>) ?? [];
  check('в реестре у трёх сессий parentSessionId — родитель', list.filter((s) => s.parentSessionId === parent).length === 3, `${list.filter((s) => s.parentSessionId === parent).length}`);

  // vite окна — поднят заранее (:5173) или скриптом, именно из apps/desktop (там свой vite 8)
  if (!(await portOpenAny(5173))) {
    spawnLog('vite', 'npx', ['vite', 'dev', '--config', 'renderer/vite.config.ts'], { cwd: join(repo, 'apps/desktop'), detached: true });
    await until('vite окна на 5173', () => portOpenAny(5173), 60_000);
  }
  check('прод 8790 не слушается стендом (адрес — только демо)', !/:8790/.test(`ws://127.0.0.1:${demoPort}`));

  // 2. страница старого окна без окна
  console.log('\nстарое окно: сайдбар с родителем и воркерами');
  const chromiumPath = findChromium();
  if (!chromiumPath) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  chromium = await chromiumLauncher(chromiumPath, { display: 'headless' })();
  const browserCdp = await Cdp.connect(chromium.wsUrl);
  const { targetId } = await browserCdp.send('Target.createTarget', { url: 'about:blank' }) as { targetId: string };
  const { sessionId } = await browserCdp.send('Target.attachToTarget', { targetId, flatten: true }) as { sessionId: string };
  await browserCdp.send('Page.enable', {}, sessionId);
  await browserCdp.send('Runtime.enable', {}, sessionId);
  await browserCdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
  await browserCdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  // сиды localStorage — до первого скрипта страницы: адрес supervisor'а стенда (прод 8790 заблокирован), «этот компьютер» выключен — одна среда
  const seeds = {
    'perimeter:ws': `ws://127.0.0.1:${demoPort}`,
    'perimeter:local-enabled': 'off',
    'perimeter:notify': 'off',
    'perimeter:env': 'vps',
    'perimeter:dev-connections': JSON.stringify([{ id: 'vps', name: 'Полигон (демо)', enabled: true, wsUrl: `ws://127.0.0.1:${demoPort}` }]),
  };
  await browserCdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => { const o = ${JSON.stringify(seeds)}; try { for (const [k, v] of Object.entries(o)) localStorage.setItem(k, typeof v === 'string' ? v : JSON.stringify(v)); localStorage.removeItem('${KEY}'); } catch {} const OrigWS = WebSocket; window.WebSocket = class extends OrigWS { constructor(u, p) { if (/:8790(\\\\D|$)/.test(String(u))) throw new Error('стенд: прод-порт запрещён'); super(u, p); } }; })();` }, sessionId);
  const p = new Page(browserCdp, sessionId);
  await browserCdp.send('Page.navigate', { url: 'http://localhost:5173/' }, sessionId);
  await p.wait(() => !!(window as unknown as { __connections?: unknown }).__connections, 'окно загрузилось (window.__connections)');
  await p.wait(() => (window as unknown as { __perimeterEnvs?: Map<string, { status: string }> }).__perimeterEnvs?.get('vps')?.status === 'live', 'клиент демо-сервера live', 30_000);
  await p.wait(() => !!document.querySelector('.sidebar .pgroup .srow'), 'сайдбар: группы проектов со строками', 30_000);
  /** Снимок строки родителя: атрибуты свёртки, счётчик, пометка, шеврон, строки воркеров под ним, выбор в localStorage. */
  const rowState = (): Promise<{ kids: string | null; open: string | null; badge: string | null; working: string | null; fold: string | null; label: string | null; subs: Array<{ name: string; badge: string | null }>; stored: string | null }> =>
    p.ev((id: string) => {
      const row = document.querySelector(`.sidebar .srow[data-session="${id}"]`) as HTMLElement | null;
      if (!row) return { kids: null, open: null, badge: null, working: null, fold: null, label: null, subs: [], stored: null };
      const subs: Array<{ name: string; badge: string | null }> = [];
      let n = row.nextElementSibling;
      while (n && n.classList.contains('srow') && n.classList.contains('sub')) { subs.push({ name: n.querySelector('.srow-name')?.textContent ?? '', badge: n.querySelector('.srow-subagent')?.textContent ?? null }); n = n.nextElementSibling; }
      const fold = row.querySelector('.srow-fold') as HTMLElement | null;
      return { kids: row.getAttribute('data-kids'), open: row.getAttribute('data-kids-open'), badge: row.querySelector('.srow-kids')?.textContent ?? null, working: row.querySelector('.srow-kids-working')?.textContent ?? null, fold: fold ? fold.getAttribute('aria-expanded') : null, label: fold?.getAttribute('aria-label') ?? null, subs, stored: localStorage.getItem('perimeter:parents-open') };
    }, parent) as Promise<{ kids: string | null; open: string | null; badge: string | null; working: string | null; fold: string | null; label: string | null; subs: Array<{ name: string; badge: string | null }>; stored: string | null }>;
  await until('родитель с тремя воркерами в сайдбаре (data-kids=3)', async () => (await rowState()).kids === '3', 30_000);
  await sleep(800);
  const folded = await rowState();
  check('свёрнуто по умолчанию: строка родителя «тж, хочу значит че…» с шевроном слева от имени (aria-expanded=false, «Развернуть воркеров (3)»), счётчик «+3», «⟳ 1» (один в ходу); строк воркеров нет; выбора в localStorage нет', folded.open === 'false' && folded.badge === '+3' && folded.working === '⟳ 1' && folded.fold === 'false' && folded.label === 'Развернуть воркеров (3)' && folded.subs.length === 0 && folded.stored === null, JSON.stringify(folded));
  const counts = (await p.ev(() => [...document.querySelectorAll('.pgroup')].map((g) => `${g.querySelector('.pgroup-name')?.textContent}:${g.querySelector('.pgroup-count')?.textContent ?? ''}`).join(' | '))) as string;
  check('счётчик группы — без воркеров: perimeter 3 демо-строки + родитель = 4 (ждущий «деплой» — карточкой выше, три воркера не считаются)', counts.includes('perimeter:4'), counts);
  await p.shot('workers-1-collapsed');
  // 3. шеврон → развёрнуто
  await p.click(`.sidebar .srow[data-session="${parent}"] .srow-fold`);
  await until('развёрнуто шевроном (data-kids-open=true)', async () => (await rowState()).open === 'true', 5_000);
  await sleep(400);
  const opened = await rowState();
  check('шеврон → развёрнуто: три строки воркеров («обзор ленты», «правки стилей», «сборка») с компактными бейджами «◆ <аккаунт>», счётчика и пометки нет, шеврон «Свернуть воркеров (3)», выбор записан в localStorage по id родителя', opened.subs.length === 3 && opened.subs.map((s) => s.name).join('|') === 'обзор ленты|правки стилей|сборка' && opened.subs.every((s) => /^◆ /.test(s.badge ?? '')) && opened.badge === null && opened.working === null && opened.label === 'Свернуть воркеров (3)' && opened.stored === JSON.stringify({ [parent]: true }), JSON.stringify(opened));
  await p.shot('workers-2-open');
  // 4. строка воркера → шапка «субагент родителя … →» → клик — в родителя
  await p.click('.sidebar .srow.sub', 'обзор ленты');
  await p.wait(() => !!document.querySelector('.topbar-subagent[data-live="worker-of"]'), 'шапка воркера с «субагент родителя»', 15_000);
  const head = (await p.text('.topbar-subagent')).trim();
  check(`шапка воркера: «${head}» — кнопка в ленту родителя`, head === `субагент родителя ${PARENT}`, head);
  check('в шапке имя воркера, родитель — строкой-кнопкой (клик — в родителя)', (await p.text('.topbar-name')) === 'обзор ленты');
  await p.shot('workers-3-worker-header');
  await p.click('.topbar-subagent');
  await p.wait((n: string) => (document.querySelector('.topbar-name') as HTMLElement | null)?.textContent === n, 'клик по шапке — лента родителя', 15_000, PARENT);
  check('клик по «субагент родителя …» — открылась лента родителя; гнездо развёрнуто (выбор человека)', (await p.text('.topbar-name')) === PARENT && (await rowState()).open === 'true' && (await rowState()).subs.length === 3);
  await p.shot('workers-4-parent-feed');
  // 5. снова свернуть (выбор false, и у активного родителя); новый воркер при свёрнутом — счётчик «+4»
  await p.click(`.sidebar .srow[data-session="${parent}"] .srow-fold`);
  await until('свёрнуто снова', async () => (await rowState()).open === 'false', 5_000);
  const closed = await rowState();
  check('повторный шеврон — свёрнуто и у активного родителя, выбор записан ({ [id]: false })', closed.subs.length === 0 && closed.badge === '+3' && closed.stored === JSON.stringify({ [parent]: false }), JSON.stringify(closed));
  await newSession({ name: 'четвёртый', profile: 'yan', parentSessionId: parent, agentOf: 'delegate_to_agent' });
  await until('новый воркер при свёрнутом родителе — счётчик «+4»', async () => (await rowState()).kids === '4', 30_000);
  await sleep(1200); // четвёртый поднялся (initializing тоже считается работающим) и успокоился — работает по-прежнему один
  const grown = await rowState();
  check('новый воркер при свёрнутом родителе: счётчик вырос до «+4», пометка «⟳ 1» на месте, строк воркеров нет', grown.badge === '+4' && grown.working === '⟳ 1' && grown.subs.length === 0, JSON.stringify(grown));
  await p.shot('workers-5-grown');
  // 6. второй родитель с двумя воркерами (выбора нет): активен — развёрнуто по умолчанию; первый — свёрнут
  const parent2 = await newSession({ name: PARENT2, profile: 'yan' });
  for (const name of ['первый воркер', 'второй воркер']) await newSession({ name, profile: 'zai', parentSessionId: parent2, agentOf: 'delegate_to_agent' });
  await p.wait((id: string) => !!document.querySelector(`.sidebar .srow[data-session="${id}"][data-kids="2"]`), 'второй родитель с двумя воркерами в сайдбаре', 30_000, parent2);
  await p.click(`.sidebar .srow[data-session="${parent2}"] .srow-name`);
  await p.wait((n: string) => (document.querySelector('.topbar-name') as HTMLElement | null)?.textContent === n, 'открыт второй родитель', 15_000, PARENT2);
  await sleep(400);
  const second = (await p.ev((id: string) => { const row = document.querySelector(`.sidebar .srow[data-session="${id}"]`)!; let n = row.nextElementSibling; let subs = 0; while (n && n.classList.contains('srow') && n.classList.contains('sub')) { subs++; n = n.nextElementSibling; } return { open: row.getAttribute('data-kids-open'), subs, badge: row.querySelector('.srow-kids')?.textContent ?? null }; }, parent2)) as { open: string | null; subs: number; badge: string | null };
  const first = await rowState();
  check('умолчание: активный родитель с двумя детьми (выбора нет) — развёрнуто, обе строки воркеров видимы', second.open === 'true' && second.subs === 2 && second.badge === null, JSON.stringify(second));
  check('первый родитель — по-прежнему свёрнут (выбор человека), счётчик «+4»', first.open === 'false' && first.subs.length === 0 && first.badge === '+4', JSON.stringify(first));
  await p.ev(() => { document.querySelector('.pgroups')?.scrollTo({ top: 0 }); return true; });
  await sleep(400);
  await p.shot('workers-6-two-parents');
  await browserCdp.send('Target.closeTarget', { targetId });
  browserCdp.close();
  sup.close();
} catch (e) {
  failed = true;
  console.log(`FAIL  стенд упал: ${(e as Error).message}`);
  for (const n of ['demo', 'vite']) { const t = tail(n); if (t) console.log(`--- ${n}.log ---\n${t}`); }
} finally {
  chromium?.kill();
  stopAll();
  await sleep(1500);
  const leftover = (() => { try { return execFileSync('pgrep', ['-af', `[d]emo-server.ts`]).toString().trim().split('\n').filter((l) => l.includes(dir)); } catch { return []; } })();
  for (const l of leftover) { try { process.kill(Number(l.split(/\s+/)[0]), 'SIGKILL'); } catch { /* */ } }
  if (leftover.length) console.log(`   добито процессов: ${leftover.length}`);
  if (!keep && !own) rmSync(dir, { recursive: true, force: true });
  else console.log(`   папка стенда: ${dir}`);
  console.log(failed ? '\nесть не сошедшееся' : '\nвсё сошлось');
  console.log(`снимки: ${OUT}`);
  process.exit(failed ? 1 : 0);
}
