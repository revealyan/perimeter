// Живой прогон удалённого браузера в v2 (этап 3, Э3-3) двумя процессами из исходников: host-main.ts (браузер —
// настоящий Chromium этой машины, Linux с Xvfb — с окном на виртуальном экране; профиль — PERIMETER_RB_PROFILE во
// временной папке, не профиль беты) и hub-main.ts во временных HOME и данных; клиенты — ws уровня 2 (пульт) и
// уровня 1 (старое окно). Шаги: hello с возможностью rb → cmd:rb.open about:blank → кадры только этому клиенту
// (seq 0) → ack двигает поток → navigate на http-заглушку → state и кадр изменился → клик по центру нажимает кнопку
// (адрес страницы #button) → resize 800×600 → второй клиент attach → последний кадр → close → event:rb.exit, Chromium
// и Xvfb умерли → уровень 1: open → кадры → close → exit → SIGTERM обоим по PID → сирот Chromium/Xvfb нет, порты
// свободны, временных профилей не осталось.
// Запуск (из корня репозитория): npx tsx packages/engine-host/scripts/e2e-rb.ts     Код выхода 0 — всё сошлось.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect, createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const tmp = process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir();
const home = mkdtempSync(join(tmp, 'pm-e2e-rb-'));
const data = join(home, 'data');
const store = join(home, 'store');
mkdirSync(data, { recursive: true });
const rbProfile = join(data, 'rb-profile'); // как у службы: <данные>/rb-profile
/** временные профили cc-rb-* в TMPDIR до прогона — после прогона новых не остаётся */
const profilesBefore = new Set(readdirSync(tmp).filter((n) => n.startsWith('cc-rb-')));

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createNetServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => {
  const s = connect({ port, host: '127.0.0.1' });
  s.once('connect', () => { s.destroy(); resolve(true); });
  s.once('error', () => resolve(false));
  s.setTimeout(1000, () => { s.destroy(); resolve(false); });
});
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Процессы на машине с признаком в командной строке (Chromium хоста — по его профилю; Xvfb). */
function procsWith(marker: string): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d)) continue;
    try { if (readFileSync(`/proc/${d}/cmdline`, 'utf8').includes(marker)) out.push(Number(d)); } catch { /* чужой или ушёл */ }
  }
  return out;
}
const tmpProfiles = (): string[] => readdirSync(tmp).filter((n) => n.startsWith('cc-rb-') && !profilesBefore.has(n));
/** Xvfb-экраны на машине до прогона (чужие сессии) — после прогона новых быть не должно */
const xvfbBefore = new Set(procsWith('Xvfb :'));

// ─── http-заглушка: кнопка по центру кадра (клик → location.hash = button), счётчик ─────────────────────────
const STUB = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#e8f0fe;font:28px sans-serif}
#b{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%);width:60%;height:26%;font-size:34px}
#out{position:absolute;left:10%;top:80%}
</style></head><body><button id="b">Нажми меня</button><div id="out">счёт: <span id="n">0</span></div>
<script>let n=0;setInterval(()=>{n++;document.getElementById('n').textContent=n},100);
document.getElementById('b').onclick=()=>{location.hash='button'};</script></body></html>`;
const stub = createServer((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); res.end(STUB); });
await new Promise<void>((r) => stub.listen(0, '127.0.0.1', () => r()));
const stubUrl = `http://127.0.0.1:${(stub.address() as { port: number }).port}/`;

const hostPort = await freePort();
const hubPort = await freePort();
// минимум окружения службы: PATH службы, HOME и данные — временные; профиль браузера — во временных данных
const baseEnv = { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'), PERIMETER_DATA: data, PERIMETER_PROJECTS_ROOT: store, PERIMETER_IDLE_MS: '0', PERIMETER_RB_PROFILE: rbProfile };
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

type Frame = Record<string, unknown> & { id?: string; type?: string; ok?: boolean; code?: string; message?: string; data?: Record<string, unknown> };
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
  rb(type: string, rbId: string): Frame[] { return this.frames.filter((f) => f.type === type && f['rbId'] === rbId); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Frame): Record<string, unknown> => f.data ?? {};
const say = (f: Frame): string => (f.ok ? '' : `${f.code}: ${f.message}`);
const until = async (what: string, test: () => boolean | Promise<boolean>, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(100); }
};

let host: ChildProcess | null = null;
let hub: ChildProcess | null = null;
const clients: Client[] = [];
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;
  check('два процесса поднялись (host-main, hub-main)', true);

  // клиент уровня 2 (пульт): hello после того, как хаб связался с хостом — в ack возможности хоста
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  clients.push(c);
  let hello: Frame = { ok: false, code: 'NO_HELLO', message: 'рукопожатие не состоялось' };
  for (let i = 0; i < 50 && !(hello.ok && ((dataOf(hello)['features'] as string[] | undefined)?.includes('rb') ?? false)); i++) { hello = await c.hello(2); await sleep(200); }
  check('hello уровня 2: возможность rb объявлена (Chromium на машине найден, хост attach к хабу)', hello.ok === true && (dataOf(hello)['features'] as string[]).includes('rb'), JSON.stringify(dataOf(hello)['features']));

  const other = await Client.open(`ws://127.0.0.1:${hubPort}`);
  clients.push(other);
  await other.hello(2);

  // open about:blank с подтверждением кадров → кадры только этому клиенту
  const open = await c.cmd({ type: 'cmd:rb.open', width: 640, height: 480, ackFrames: true });
  check('cmd:rb.open → ack {rbId, url: about:blank, title}', open.ok === true && dataOf(open)['url'] === 'about:blank', say(open));
  const rbId = String(dataOf(open)['rbId']);
  await until('первый кадр', () => c.rb('event:rb.frame', rbId).length === 1);
  const f0 = c.rb('event:rb.frame', rbId)[0]!;
  check('кадр: event:rb.frame seq 0, без sessionId, JPEG base64 640×480', f0['seq'] === 0 && f0['sessionId'] === undefined && f0['width'] === 640 && f0['height'] === 480 && String(f0['data']).length > 100, `${String(f0['data']).length} симв.`);
  await sleep(300);
  check('кадры адресные: второй клиент без attach не получил ни кадра', other.rb('event:rb.frame', rbId).length === 0 && other.rb('event:rb.state', rbId).length === 0);
  check('cmd:rb.list — браузер в списке', ((dataOf(await c.cmd({ type: 'cmd:rb.list' }))['browsers'] as unknown[]) ?? []).length === 1);
  // Chromium хоста — процесс с профилем PERIMETER_RB_PROFILE
  const chrome = procsWith(`--user-data-dir=${rbProfile}`);
  check('Chromium хоста запущен с профилем PERIMETER_RB_PROFILE (постоянный, не профиль беты)', chrome.length > 0, `${chrome.length} процессов`);

  // navigate → state с адресом, кадр изменился
  const nav = await c.cmd({ type: 'cmd:rb.navigate', rbId, url: stubUrl });
  check('cmd:rb.navigate → ок; state с адресом заглушки', nav.ok === true && await until('state', () => c.rb('event:rb.state', rbId).some((f) => f['url'] === stubUrl), 15000).then(() => true, () => false), say(nav));
  await until('кадр изменился (страница два)', () => c.rb('event:rb.frame', rbId).at(-1)!['data'] !== f0['data']);
  check('кадр изменился после navigate', true);
  // ack двигает: без ack новых кадров нет (страница анимируется), ack → следующий
  await c.cmd({ type: 'cmd:rb.ack', rbId });
  const n1 = c.rb('event:rb.frame', rbId).length;
  await until('новый кадр после ack', () => c.rb('event:rb.frame', rbId).length > n1);
  await sleep(500);
  const n2 = c.rb('event:rb.frame', rbId).length;
  await c.cmd({ type: 'cmd:rb.ack', rbId });
  await until('ещё кадр после ack', () => c.rb('event:rb.frame', rbId).length > n2);
  check('cmd:rb.ack двигает поток: без подтверждения новых кадров нет, после — следующий', n2 === n1 + 1, `${n1} → ${n2}`);

  // клик по центру (320, 240) — кнопка: адрес страницы #button
  await c.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'mouse', type: 'down', x: 320, y: 240, button: 'left', clickCount: 1 } });
  await c.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'mouse', type: 'up', x: 320, y: 240, button: 'left', clickCount: 1 } });
  await until('кнопка нажата (#button)', () => c.rb('event:rb.state', rbId).some((f) => String(f['url']).endsWith('#button')), 15000);
  check('cmd:rb.input: клик по центру нажал кнопку заглушки (адрес страницы #button)', true);

  // resize → кадр 800×600
  const rs = await c.cmd({ type: 'cmd:rb.resize', rbId, width: 800, height: 600 });
  await until('кадр 800×600', () => c.rb('event:rb.frame', rbId).at(-1)!['width'] === 800 && c.rb('event:rb.frame', rbId).at(-1)!['height'] === 600);
  check('cmd:rb.resize → следующий кадр 800×600, список с новым размером', rs.ok === true && ((dataOf(await c.cmd({ type: 'cmd:rb.list' }))['browsers'] as Array<{ width: number }>)[0]?.width === 800), say(rs));

  // второй клиент attach → последний кадр сразу и state
  const att = await other.cmd({ type: 'cmd:rb.attach', rbId });
  check('второй клиент: cmd:rb.attach → последний кадр сразу и state', att.ok === true && await until('кадр второму', () => other.rb('event:rb.frame', rbId).length > 0, 10000).then(() => true, () => false) && other.rb('event:rb.state', rbId).length > 0, say(att));

  // close → exit обоим, Chromium и Xvfb умерли
  const cl = await c.cmd({ type: 'cmd:rb.close', rbId });
  await until('exit обоим', () => c.rb('event:rb.exit', rbId).length > 0 && other.rb('event:rb.exit', rbId).length > 0);
  await until('Chromium умер', () => chrome.every((p) => !alive(p)), 15000);
  check('cmd:rb.close → event:rb.exit обоим подписчикам; Chromium хоста вышел', cl.ok === true && chrome.every((p) => !alive(p)), say(cl));
  check('rb.list пуст после закрытия', ((dataOf(await c.cmd({ type: 'cmd:rb.list' }))['browsers'] as unknown[]) ?? []).length === 0);
  check('после закрытия attach → RB_NOT_FOUND', (await other.cmd({ type: 'cmd:rb.attach', rbId })).code === 'RB_NOT_FOUND');

  // уровень 1 (старое окно): open → кадры → close → exit
  const old = await Client.open(`ws://127.0.0.1:${hubPort}`);
  clients.push(old);
  await old.hello(1);
  const o1 = await old.cmd({ type: 'cmd:rb.open', width: 800, height: 600 });
  const oldId = String(dataOf(o1)['rbId']);
  await until('кадр уровня 1', () => old.rb('event:rb.frame', oldId).length > 0, 20000);
  await old.cmd({ type: 'cmd:rb.close', rbId: oldId });
  await until('exit уровня 1', () => old.rb('event:rb.exit', oldId).length > 0);
  check('уровень 1 (старое окно): rb.open → кадры seq 0 → close → rb.exit', o1.ok === true && old.rb('event:rb.frame', oldId).every((f) => f['seq'] === 0), say(o1));
  await until('Chromium уровня 1 вышел', () => procsWith(`--user-data-dir=${rbProfile}`).every((p) => !alive(p)), 15000);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  for (const cl of clients) cl.close();
  if (host) await down(host);
  if (hub) await down(hub);
  await new Promise<void>((r) => stub.close(() => r()));
  await sleep(500);
  const left = procsWith(`--user-data-dir=${rbProfile}`).concat(procsWith('Xvfb :').filter((p) => !xvfbBefore.has(p)));
  const profiles = tmpProfiles();
  check('SIGTERM по PID: сирот Chromium и Xvfb нет, порт хоста свободен, временных профилей не осталось', left.length === 0 && !(await portOpen(hostPort)) && profiles.length === 0, `процессов ${left.length} · профилей ${profiles.length}`);
  rmSync(home, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
