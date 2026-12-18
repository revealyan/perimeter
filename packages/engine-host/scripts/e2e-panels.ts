// Живой прогон панелей в v2 (этап 3, Э3-1): хаб и хост движков — два процесса из исходников (hub-main.ts,
// host-main.ts) во временных HOME, данных и хранилище проектов; клиенты — ws уровня 2 (пульт) и уровня 1 (старое
// окно). Шаги: проект «demo» с файлами и настоящим git → сессия в проекте (движок здесь не нужен: панели читают cwd
// сессии) → cmd:fs.list (корень и подпапка), cmd:fs.read, cmd:git.status (M и ??), cmd:net.ports (порты хаба и хоста),
// cmd:sys.stats; чужая сессия → SESSION_NOT_FOUND, `..` → OUTSIDE_ROOT; уровень 1 — то же и `panels` в ack;
// SIGTERM обоим по PID → порты свободны.
// Запуск (из корня репозитория): npx tsx packages/engine-host/scripts/e2e-panels.ts     Код выхода 0 — всё сошлось.
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-e2e-panels-'));
const data = join(home, 'data');
const store = join(home, 'store');
mkdirSync(data, { recursive: true });

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(1000, () => { s.destroy(); resolve(false); });
});
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const hostPort = await freePort();
const hubPort = await freePort();
// минимум окружения: никакого аккаунта, HOME и данные — временные; движку CLI не нужен — панели читают папку сессии
const baseEnv = {
  PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'),
  PERIMETER_DATA: data, PERIMETER_PROJECTS_ROOT: store, PERIMETER_IDLE_MS: '0',
};
const children: ChildProcess[] = [];
/** Поднять процесс и дождаться его строки готовности; возвращает накопленный вывод. */
const up = (script: string, env: Record<string, string>, ready: RegExp): Promise<{ proc: ChildProcess; out: () => string }> => {
  let text = '';
  const proc = spawn(process.execPath, [...process.execArgv, '--import', 'tsx', join(repo, script)], { cwd: repo, env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { text += d.toString(); });
  const t0 = Date.now();
  return (async () => {
    while (!ready.test(text)) {
      if (Date.now() - t0 > 90_000) throw new Error(`${script}: не поднялся за 90 с; вывод:\n${text}`);
      if (proc.exitCode !== null) throw new Error(`${script}: вышел с кодом ${proc.exitCode}; вывод:\n${text}`);
      await sleep(100);
    }
    return { proc, out: () => text };
  })();
};
const down = (proc: ChildProcess): Promise<void> => new Promise((resolve) => {
  if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
  proc.once('exit', () => resolve());
  proc.kill('SIGTERM');
});

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = ''): void => { results.push([name, ok, info]); };
let failed = false;

type Frame = Record<string, unknown> & { id?: string; type?: string; ok?: boolean; code?: string; message?: string; data?: Record<string, unknown> };
/** Клиент на настоящем сокете: кадры — в frames, ответ на команду — по id. */
class Client {
  readonly frames: Frame[] = [];
  private n = 0;
  private pending = new Map<string, { res: (f: Frame) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Frame;
      this.frames.push(f);
      const p = f.id ? this.pending.get(f.id) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f.id!);
      p.res(f);
    });
  }
  static open(url: string): Promise<Client> {
    return new Promise((res, rej) => {
      const ws = new WebSocket(url);
      ws.once('open', () => res(new Client(ws)));
      ws.once('error', rej);
    });
  }
  cmd(frame: object): Promise<Frame> {
    const id = `e${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  hello(proto?: number): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, ...(proto !== undefined ? { proto } : {}) }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Frame): Record<string, unknown> => f.data ?? {};
const names = (f: Frame): string => (dataOf(f)['entries'] as Array<{ name: string }> | undefined)?.map((e) => e.name).join(',') ?? '';
const say = (f: Frame): string => (f.ok ? '' : `${f.code}: ${f.message}`);

let host: ChildProcess | null = null;
let hub: ChildProcess | null = null;
let c: Client | null = null;
let old: Client | null = null;
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;
  check('два процесса поднялись (host-main, hub-main)', true);

  // возможности хоста попадают в ack на hello тем, кто поздоровался после host.attach (хаб связывается с хостом
  // с паузой 100 мс): ждём этого момента новым рукопожатием, как сделало бы переподключившееся окно
  let hello: Frame = { ok: false, code: 'NO_HELLO', message: 'рукопожатие не состоялось' };
  for (let i = 0; i < 50 && !(hello.ok && ((dataOf(hello)['features'] as string[] | undefined)?.includes('panels') ?? false)); i++) {
    c?.close();
    await sleep(200);
    c = await Client.open(`ws://127.0.0.1:${hubPort}`);
    hello = await c.hello(2);
  }
  if (!c) throw new Error('клиент уровня 2 не открылся');
  check('клиент уровня 2: hello → ack proto 2, в features есть panels (host-main объявил хабу)', hello.ok === true && dataOf(hello)['proto'] === 2 && ((dataOf(hello)['features'] as string[] | undefined)?.includes('panels') ?? false), hello.ok ? `возможности: ${(dataOf(hello)['features'] as string[]).join(',')}` : say(hello));

  // проект с файлами и настоящим git — как папка сессии
  const made = await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' });
  const project = dataOf(made)['project'] as { id: string; path: string } | undefined;
  check('cmd:project.create { source: empty } → папка под PERIMETER_PROJECTS_ROOT', made.ok === true && project?.path === join(store, 'demo'), made.ok ? String(project?.path) : say(made));
  const proj = project!.path;
  mkdirSync(join(proj, 'src', 'inner'), { recursive: true });
  writeFileSync(join(proj, 'README.md'), '# demo\n\nПапка сессии живого прогона.\n');
  writeFileSync(join(proj, '.hidden'), 'h');
  writeFileSync(join(proj, 'src', 'inner', 'deep.txt'), 'глубже\n');
  writeFileSync(join(proj, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(proj, 'src', 'b.ts'), 'export const b = 2;\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: proj, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'e2e@perimeter');
  git('config', 'user.name', 'e2e');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-qm', 'init');
  writeFileSync(join(proj, 'src', 'a.ts'), 'export const a = 10;\n');
  writeFileSync(join(proj, 'src', 'new.ts'), 'export const n = 0;\n');

  const opened = await c.cmd({ type: 'cmd:session.new', projectId: project!.id, name: 'Панели' });
  const sid = String(dataOf(opened)['sessionId'] ?? '');
  check('cmd:session.new { projectId } → сессия в папке проекта (хаб подставил cwd)', opened.ok === true && sid.length === 36, opened.ok ? sid : say(opened));

  const root = await c.cmd({ type: 'cmd:fs.list', sessionId: sid });
  check('cmd:fs.list (корень): .git, src, .hidden, README.md — root = cwd сессии, path пуст', root.ok === true && dataOf(root)['root'] === proj && dataOf(root)['path'] === '' && names(root) === '.git,src,.hidden,README.md', root.ok ? names(root) : say(root));
  const src = await c.cmd({ type: 'cmd:fs.list', sessionId: sid, path: 'src' });
  check('cmd:fs.list src: inner, a.ts, b.ts, new.ts', src.ok === true && dataOf(src)['path'] === 'src' && names(src) === 'inner,a.ts,b.ts,new.ts', src.ok ? names(src) : say(src));
  const deep = await c.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'src/inner/deep.txt' });
  check('cmd:fs.read src/inner/deep.txt → текст, utf-8', deep.ok === true && dataOf(deep)['content'] === 'глубже\n' && dataOf(deep)['encoding'] === 'utf-8' && dataOf(deep)['binary'] === false, deep.ok ? String(dataOf(deep)['content']) : say(deep));
  const st = await c.cmd({ type: 'cmd:git.status', sessionId: sid });
  const files = dataOf(st)['files'] as Array<{ path: string; status: string }> | undefined;
  check('cmd:git.status → main, src/a.ts (M) и src/new.ts (??)', st.ok === true && dataOf(st)['branch'] === 'main' && files?.length === 2 && files[0]?.path === 'src/a.ts' && files[0]?.status === 'M' && files[1]?.path === 'src/new.ts' && files[1]?.status === '??', st.ok ? JSON.stringify(files) : say(st));
  const ports = await c.cmd({ type: 'cmd:net.ports' });
  const list = dataOf(ports)['ports'] as Array<{ port: number; host: string }> | undefined;
  check('cmd:net.ports → { ports }: порты хаба и хоста прогона слушаются', ports.ok === true && Object.keys(dataOf(ports)).join(',') === 'ports' && (list?.some((p) => p.port === hubPort) ?? false) && (list?.some((p) => p.port === hostPort) ?? false), ports.ok ? `${list?.length} портов` : say(ports));
  const stats = await c.cmd({ type: 'cmd:sys.stats', sessionId: sid });
  check('cmd:sys.stats → load1, cores, memTotal, memFree, uptimeSec, diskFree (диск cwd сессии)', stats.ok === true && ['cores', 'diskFree', 'load1', 'memFree', 'memTotal', 'uptimeSec'].every((k) => k in dataOf(stats)) && (dataOf(stats)['cores'] as number) >= 1, stats.ok ? Object.keys(dataOf(stats)).join(',') : say(stats));
  const stranger = await c.cmd({ type: 'cmd:fs.list', sessionId: randomUUID() });
  check('чужая сессия → SESSION_NOT_FOUND', stranger.ok === false && stranger.code === 'SESSION_NOT_FOUND', say(stranger));
  const outside = await c.cmd({ type: 'cmd:fs.list', sessionId: sid, path: '..' });
  check('`..` → OUTSIDE_ROOT', outside.ok === false && outside.code === 'OUTSIDE_ROOT', say(outside));
  c.close();

  // старое окно (уровень 1): панели в ack и те же ответы
  old = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await old.hello(); // хост уже связан: первое рукопожатие уровня 1 — тоже с его возможностями
  const h1 = await old.hello();
  check('уровень 1: ack на hello с panels (и ping, delegate-settings)', h1.ok === true && ((dataOf(h1)['features'] as string[] | undefined)?.includes('panels') ?? false) && ((dataOf(h1)['features'] as string[]).includes('ping')), JSON.stringify(dataOf(h1)['features']));
  const root1 = await old.cmd({ type: 'cmd:fs.list', sessionId: sid });
  check('уровень 1: cmd:fs.list — тот же список', root1.ok === true && names(root1) === '.git,src,.hidden,README.md', root1.ok ? names(root1) : say(root1));
  const st1 = await old.cmd({ type: 'cmd:git.status', sessionId: sid });
  check('уровень 1: cmd:git.status — те же файлы', st1.ok === true && (dataOf(st1)['files'] as unknown[]).length === 2, st1.ok ? '' : say(st1));
  const ports1 = await old.cmd({ type: 'cmd:net.ports' });
  const stats1 = await old.cmd({ type: 'cmd:sys.stats' });
  check('уровень 1: cmd:net.ports и cmd:sys.stats — ок', ports1.ok === true && Array.isArray(dataOf(ports1)['ports']) && stats1.ok === true && 'diskFree' in dataOf(stats1), `${say(ports1)} ${say(stats1)}`);
  const out1 = await old.cmd({ type: 'cmd:fs.read', sessionId: sid, path: '../README.md' });
  check('уровень 1: чтение за корнем → OUTSIDE_ROOT', out1.ok === false && out1.code === 'OUTSIDE_ROOT', say(out1));
  old.close();
} catch (e) {
  failed = true;
  check('прогон дошёл до конца', false, e instanceof Error ? e.message : String(e));
} finally {
  c?.close();
  old?.close();
  for (const proc of [hub, host]) if (proc) await down(proc);
  await sleep(300);
  const free = !(await portOpen(hostPort)) && !(await portOpen(hubPort));
  check('SIGTERM обоим по PID: процессы вышли, порты свободны', children.every((p) => p.exitCode !== null || p.signalCode !== null) && free, `коды ${children.map((p) => `${p.exitCode ?? p.signalCode}`).join(', ')}`);
  rmSync(home, { recursive: true, force: true });
  for (const [name, ok, info] of results) { if (!ok) failed = true; console.log(`${ok ? '  ok  ' : 'FAIL  '} ${name}${info ? ` — ${info}` : ''}`); }
  console.log(failed ? '\nИТОГ: не сошлось' : `\nИТОГ: всё сошлось (${results.length} проверок)`);
  process.exit(failed ? 1 : 0);
}
