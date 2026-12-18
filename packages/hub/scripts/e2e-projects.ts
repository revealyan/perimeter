// Живой прогон проектов в v2 (этап 2, Э2-4): хаб и хост движков — два процесса из исходников (hub-main.ts,
// host-main.ts) во временных HOME, данных и хранилище проектов; клиент — ws уровня 2 (+ одно рукопожатие уровня 1).
// Шаги: project.list → пусто; create (пустая папка под PERIMETER_PROJECTS_ROOT) → event:projects; rename, delete →
// события; session.new с чужим projectId → UNKNOWN_PROJECT (до хоста: движок не запускается — с настоящим движком
// session.new здесь не гоняется, подстановка cwd проверена тестами hub-projects.spec.ts); scan, storage.set; файл
// проектов 0600 формой беты; SIGTERM обоим по PID → порты свободны.
// Запуск (из корня репозитория): npx tsx packages/hub/scripts/e2e-projects.ts     Код выхода 0 — всё сошлось.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-projects-'));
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
// минимум окружения: никакого аккаунта, HOME и данные — временные; движок здесь не запускается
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
  of(type: string): Frame[] { return this.frames.filter((f) => f.type === type); }
  async until(what: string, test: () => boolean, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while (!test()) {
      if (Date.now() > end) throw new Error(`не дождался: ${what}`);
      await sleep(20);
    }
  }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Frame): Record<string, unknown> => f.data ?? {};

let host: ChildProcess | null = null;
let hub: ChildProcess | null = null;
let c: Client | null = null;
let old: Client | null = null;
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт .*проектов 0/)).proc;
  check('два процесса поднялись; хаб начал работу с пустым хранилищем (проектов 0)', existsSync(join(data, 'host-token')));

  c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const hello = await c.hello(2);
  check('клиент уровня 2: hello → ack proto 2, хаб связан с хостом', hello.ok === true && dataOf(hello)['proto'] === 2, hello.ok ? `возможностей ${(dataOf(hello)['features'] as string[] | undefined)?.length}` : `${hello.code}: ${hello.message}`);

  const list0 = await c.cmd({ type: 'cmd:project.list' });
  check('cmd:project.list → { projects: [] }', list0.ok === true && JSON.stringify(dataOf(list0)) === '{"projects":[]}', JSON.stringify(dataOf(list0)));
  check('файла проектов ещё нет (чтение не создаёт)', !existsSync(join(data, 'projects.json')));

  const made = await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo', model: 'glm-5.4', permissionMode: 'plan' });
  const project = dataOf(made)['project'] as { id: string; path: string } | undefined;
  check('cmd:project.create { source: empty } → ok, action created, путь под PERIMETER_PROJECTS_ROOT', made.ok === true && dataOf(made)['action'] === 'created' && project?.path === join(store, 'demo'), project ? `${dataOf(made)['action']} ${project.path}` : `${made.code}: ${made.message}`);
  check('папка проекта создана на диске', project !== undefined && statSync(project.path).isDirectory());
  await c.until('event:projects после create', () => c!.of('event:projects').length === 1);
  const ev1 = c.of('event:projects')[0]!;
  check('event:projects пришёл: полный список с новым проектом (seq 0, вне потока)', JSON.stringify(ev1['projects']) === JSON.stringify([project]) && ev1['seq'] === 0, JSON.stringify(ev1['projects']));
  const file = join(data, 'projects.json');
  const raw = JSON.parse(readFileSync(file, 'utf8')) as { version: number; projects: unknown[] };
  check('файл проектов: <данные>/projects.json, 0600, { version: 1, projects } — форма беты', (statSync(file).mode & 0o777).toString(8) === '600' && raw.version === 1 && Array.isArray(raw.projects) && raw.projects.length === 1, `права ${(statSync(file).mode & 0o777).toString(8)}, записей ${raw.projects.length}`);

  const renamed = await c.cmd({ type: 'cmd:project.rename', projectId: project?.id ?? '', name: 'Демо' });
  await c.until('event:projects после rename', () => c!.of('event:projects').length === 2);
  const ev2 = c.of('event:projects')[1]!;
  check('cmd:project.rename → ok; event:projects с новым именем', renamed.ok === true && (ev2['projects'] as Array<{ name: string }>)[0]?.name === 'Демо', renamed.ok ? String((ev2['projects'] as Array<{ name: string }>)[0]?.name) : `${renamed.code}: ${renamed.message}`);

  const scan = await c.cmd({ type: 'cmd:project.scan' });
  const sd = dataOf(scan);
  check('cmd:project.scan → storage с корнем из PERIMETER_PROJECTS_ROOT, проект exists/inStorage, orphans пуст', scan.ok === true && JSON.stringify((sd['storage'] as { root: string })?.root) === JSON.stringify(store) && (sd['projects'] as Array<{ exists: boolean; inStorage: boolean }>)[0]?.exists === true && Array.isArray(sd['orphans']) && (sd['orphans'] as unknown[]).length === 0, JSON.stringify(sd['storage']));

  const newRoot = join(home, 'store2');
  const st = await c.cmd({ type: 'cmd:storage.set', root: newRoot });
  check('cmd:storage.set → storage с новым корнем (папка создана), корень — в файле', st.ok === true && JSON.stringify((dataOf(st)['storage'] as { root: string })?.root) === JSON.stringify(newRoot) && existsSync(newRoot) && (JSON.parse(readFileSync(file, 'utf8')) as { root?: string }).root === newRoot, JSON.stringify(dataOf(st)['storage']));

  const stranger = await c.cmd({ type: 'cmd:session.new', projectId: 'нет-такого' });
  check('session.new с чужим projectId → UNKNOWN_PROJECT (отказ в хабе, до хоста)', stranger.ok === false && stranger.code === 'UNKNOWN_PROJECT', `${stranger.code}: ${stranger.message}`);
  const bad = await c.cmd({ type: 'cmd:project.mkdir', projectId: 'нет-такого' });
  check('cmd:project.mkdir с чужим id → UNKNOWN_PROJECT', bad.ok === false && bad.code === 'UNKNOWN_PROJECT', `${bad.code}`);

  const del = await c.cmd({ type: 'cmd:project.delete', projectId: project?.id ?? '' });
  await c.until('event:projects после delete', () => c!.of('event:projects').length === 3);
  check('cmd:project.delete → ok; event:projects с пустым списком; папка осталась', del.ok === true && Array.isArray(c.of('event:projects')[2]!['projects']) && (c.of('event:projects')[2]!['projects'] as unknown[]).length === 0 && existsSync(join(store, 'demo')), del.ok ? '' : `${del.code}`);
  const list1 = await c.cmd({ type: 'cmd:project.list' });
  check('cmd:project.list после delete → пусто', list1.ok === true && (dataOf(list1)['projects'] as unknown[]).length === 0);
  c.close();

  // старое окно (уровень 1): hello несёт сведения о хранилище; проекты — списком, когда есть
  old = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const h1 = await old.hello();
  const helloFrame = old.of('event:hello')[0];
  check('уровень 1: event:hello со storage (корень — выбранный storage.set), без projects, когда их нет', h1.ok === true && JSON.stringify((helloFrame?.['storage'] as { root: string })?.root) === JSON.stringify(newRoot) && helloFrame?.['projects'] === undefined, JSON.stringify(helloFrame?.['storage']));
  const again = await old.cmd({ type: 'cmd:project.create', name: 'из-старого-окна', source: 'empty', slug: 'again' });
  check('уровень 1: cmd:project.create работает, папка — уже в новом хранилище', again.ok === true && JSON.stringify(dataOf(again)['path']) === JSON.stringify(join(newRoot, 'again')) && existsSync(join(newRoot, 'again')), again.ok ? String(dataOf(again)['path']) : `${again.code}: ${again.message}`);
  await old.until('event:projects уровню 1', () => old!.of('event:projects').length === 1);
  check('уровень 1: event:projects пришёл и старому соединению (одной формой)', (old.of('event:projects')[0]!['projects'] as unknown[]).length === 1);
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
