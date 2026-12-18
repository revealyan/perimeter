// Живой прогон терминала в v2 (этап 3, Э3-2) двумя процессами из исходников: host-main.ts (терминалы — настоящие:
// node-pty → pty, иначе script/pipe; оболочка пользователя — из /etc/passwd, $SHELL у службы нет) и hub-main.ts во
// временных HOME и данных; клиенты — ws уровня 2 (пульт) и уровня 1 (старое окно). Шаги: сессия → cmd:term.open →
// вывод снаряда только этому клиенту (кадры seq 0) → `echo hi` → hi в выводе → resize → второй клиент attach → scrollback
// и дальнейший вывод → уровень 1: свой терминал, ввод, `exit` сам → event:term.exit с кодом → close первого → exit,
// pid снаряда умер → SIGTERM обоим по PID → порты свободны, снарядов с cwd во временной папке нет.
// Запуск (из корня репозитория): npx tsx packages/engine-host/scripts/e2e-terminal.ts     Код выхода 0 — всё сошлось.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-e2e-terminal-'));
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
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Снаряды стенда: процессы с cwd внутри временной папки (оболочка терминала открывается в папке проекта). */
function procsIn(dir: string): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try { if (readlinkSync(`/proc/${d}/cwd`).startsWith(dir)) out.push(Number(d)); } catch { /* чужой или ушёл */ }
  }
  return out;
}

const hostPort = await freePort();
const hubPort = await freePort();
// минимум окружения службы: PATH службы, без SHELL (host-main берёт оболочку из /etc/passwd), HOME и данные — временные
const baseEnv = {
  PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'),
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
  out(termId: string): string { return this.frames.filter((f) => f.type === 'event:term.output' && f['termId'] === termId).map((f) => String(f['data'])).join(''); }
  exit(termId: string): Frame | undefined { return this.frames.find((f) => f.type === 'event:term.exit' && f['termId'] === termId); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Frame): Record<string, unknown> => f.data ?? {};
const say = (f: Frame): string => (f.ok ? '' : `${f.code}: ${f.message}`);
const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]/g;
/** Вывод команды — слово отдельной строкой (эхо набора убрано; pty печатает с escape-последовательностями и \r\n). */
const printed = (text: string, word: string): boolean => text.replace(ansi, '').split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '' && !l.includes(`echo ${word}`) && !l.includes(`echo PT=${word}`)).includes(word);
/** Дождаться, пока шелл напечатает приглашение и замолчит (вывод есть и 250 мс тишины), не дольше 10 с. */
async function ready(c: Client, termId: string): Promise<void> {
  let last = -1;
  let quietSince = Date.now();
  const end = Date.now() + 10_000;
  while (Date.now() < end) {
    const n = c.out(termId).length;
    if (n !== last) { last = n; quietSince = Date.now(); }
    if (n > 0 && Date.now() - quietSince >= 250) return;
    await sleep(50);
  }
}

let host: ChildProcess | null = null;
let hub: ChildProcess | null = null;
let c: Client | null = null;
let old: Client | null = null;
let second: Client | null = null;
try {
  const startedHost = await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/);
  host = startedHost.proc;
  hub = (await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/)).proc;
  check('два процесса поднялись (host-main, hub-main)', true);
  // у службы нет $SHELL — host-main берёт оболочку из /etc/passwd по uid (строка в журнале) либо /bin/bash
  const shellNote = /\[host\] терминал: оболочка пользователя (\S+) \(из \/etc\/passwd\)/.exec(startedHost.out())?.[1];
  check('оболочка терминала службы: из /etc/passwd по uid (нет записи — bash/sh по умолчанию)', shellNote === undefined || shellNote.startsWith('/'), shellNote ?? 'записи в passwd нет — bash/sh');

  // возможности хоста попадают в ack тем, кто поздоровался после host.attach (хаб связывается с хостом с паузой 100 мс)
  let hello: Frame = { ok: false, code: 'NO_HELLO', message: 'рукопожатие не состоялось' };
  for (let i = 0; i < 50 && !(hello.ok && ((dataOf(hello)['features'] as string[] | undefined)?.includes('panels') ?? false)); i++) {
    c?.close();
    await sleep(200);
    c = await Client.open(`ws://127.0.0.1:${hubPort}`);
    hello = await c.hello(2);
  }
  if (!c) throw new Error('клиент уровня 2 не открылся');
  check('клиент уровня 2: ack proto 2, в features есть panels (host-main объявил хабу)', hello.ok === true && dataOf(hello)['proto'] === 2 && ((dataOf(hello)['features'] as string[] | undefined)?.includes('panels') ?? false), hello.ok ? `возможности: ${(dataOf(hello)['features'] as string[]).join(',')}` : say(hello));

  // сессия — в папке хранилища (проект не нужен: cwd в кадре)
  const proj = join(store, 'demo');
  mkdirSync(proj, { recursive: true });
  const opened = await c.cmd({ type: 'cmd:session.new', cwd: proj, name: 'Терминал' });
  const sid = String(dataOf(opened)['sessionId'] ?? '');
  check('cmd:session.new { cwd } → сессия в папке проекта', opened.ok === true && sid.length === 36, opened.ok ? sid : say(opened));

  // второй клиент уровня 2 — контроль адресности
  second = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await second.hello(2);

  const t = await c.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 100, rows: 30 });
  const termId = String(dataOf(t)['termId'] ?? '');
  const mode = String(dataOf(t)['mode'] ?? '');
  check('cmd:term.open → { termId, mode, shell, cwd }', t.ok === true && termId.length === 36 && (mode === 'pty' || mode === 'pipe') && typeof dataOf(t)['shell'] === 'string', t.ok ? `${mode} · ${String(dataOf(t)['shell'])} · cwd «${String(dataOf(t)['cwd'])}»` : say(t));
  await ready(c, termId);
  const frames = c.frames.filter((f) => f.type === 'event:term.output' && f['termId'] === termId);
  check('вывод снаряда — кадры event:term.output seq 0 без sessionId, только открывшему (второй клиент без attach — ничего)', frames.length > 0 && frames.every((f) => f['seq'] === 0 && f['sessionId'] === undefined) && second.out(termId) === '' && second.exit(termId) === undefined, `${frames.length} кадров у открывшего, ${second.frames.filter((f) => String(f.type).startsWith('event:term.')).length} у второго`);

  // pid снаряда и `echo hi` — как человек, после приглашения
  await c.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: 'echo PT=$$\r' });
  let pid = 0;
  for (let i = 0; i < 100 && pid === 0; i++) { pid = Number(/PT=(\d+)/.exec(c.out(termId).replace('echo PT=$$', ''))?.[1] ?? 0); if (pid === 0) await sleep(100); }
  check('`echo PT=$$` — pid снаряда из вывода, процесс жив', pid > 0 && alive(pid), String(pid));
  await c.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: 'echo hi\r' });
  for (let i = 0; i < 150 && !printed(c.out(termId), 'hi'); i++) await sleep(100);
  check('`echo hi` → hi отдельной строкой в выводе', printed(c.out(termId), 'hi'), JSON.stringify(c.out(termId).replace(ansi, '').slice(-120)));
  const rs = await c.cmd({ type: 'cmd:term.resize', sessionId: sid, termId, cols: 120, rows: 40 });
  check('cmd:term.resize → ok', rs.ok === true, say(rs));

  // второй клиент attach → scrollback с hi, дальше — тот же поток
  const att = await second.cmd({ type: 'cmd:term.attach', sessionId: sid, termId });
  const scroll = String(dataOf(att)['scrollback'] ?? '');
  check('второй клиент: cmd:term.attach → scrollback с hi и живой терминал', att.ok === true && /hi/.test(scroll.replace(ansi, '')) && dataOf(att)['alive'] === true, att.ok ? `${scroll.length} симв.` : say(att));
  await c.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: 'echo both\r' });
  for (let i = 0; i < 150 && !(printed(c.out(termId), 'both') && printed(second.out(termId), 'both')); i++) await sleep(100);
  check('после attach вывод приходит обоим подписчикам', printed(c.out(termId), 'both') && printed(second.out(termId), 'both'));
  second.close();
  second = null;
  await sleep(300);

  // уровень 1 (старое окно): свой терминал, ввод, шелл выходит сам → exit с кодом
  old = await Client.open(`ws://127.0.0.1:${hubPort}`);
  const h1 = await old.hello();
  check('уровень 1: ack на hello с panels', h1.ok === true && ((dataOf(h1)['features'] as string[] | undefined)?.includes('panels') ?? false), JSON.stringify(dataOf(h1)['features']));
  const mine = await old.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 80, rows: 24 });
  const mineId = String(dataOf(mine)['termId'] ?? '');
  await ready(old, mineId);
  await old.cmd({ type: 'cmd:term.input', sessionId: sid, termId: mineId, data: 'echo old-window\r' });
  for (let i = 0; i < 150 && !printed(old.out(mineId), 'old-window'); i++) await sleep(100);
  check('уровень 1: term.open и ввод → вывод только ему', mine.ok === true && printed(old.out(mineId), 'old-window') && c.out(mineId) === '', mine.ok ? String(dataOf(mine)['mode']) : say(mine));
  await old.cmd({ type: 'cmd:term.input', sessionId: sid, termId: mineId, data: 'exit 7\r' });
  for (let i = 0; i < 150 && old.exit(mineId) === undefined; i++) await sleep(100);
  check('шелл вышел сам (exit 7) → event:term.exit { code: 7 }', (old.exit(mineId)?.['code'] as unknown) === 7, JSON.stringify(old.exit(mineId)));
  const list1 = await old.cmd({ type: 'cmd:term.list', sessionId: sid });
  check('cmd:term.list уровня 1: оба терминала на месте, вышедший — alive:false, exitCode 7', list1.ok === true && (dataOf(list1)['terms'] as Array<{ termId: string; alive: boolean; exitCode?: number }>).some((x) => x.termId === mineId && !x.alive && x.exitCode === 7) === true, JSON.stringify(dataOf(list1)));
  old.close();
  old = null;

  // close первого → exit подписчику, снаряд умер
  const cl = await c.cmd({ type: 'cmd:term.close', sessionId: sid, termId });
  for (let i = 0; i < 150 && c.exit(termId) === undefined; i++) await sleep(100);
  for (let i = 0; i < 100 && alive(pid); i++) await sleep(100);
  check('cmd:term.close → event:term.exit, снаряд умер (pid)', cl.ok === true && c.exit(termId) !== undefined && !alive(pid), `${pid} · ${JSON.stringify(c.exit(termId))}`);
  c.close();
  c = null;
} catch (e) {
  failed = true;
  check('прогон дошёл до конца', false, e instanceof Error ? e.message : String(e));
} finally {
  c?.close();
  old?.close();
  second?.close();
  for (const proc of [hub, host]) if (proc) await down(proc);
  await sleep(500);
  const free = !(await portOpen(hostPort)) && !(await portOpen(hubPort));
  const left = procsIn(home);
  check('SIGTERM обоим по PID: процессы вышли, порты свободны, снарядов с cwd во временной папке нет (host.close → terminals.stopAll)', children.every((p) => p.exitCode !== null || p.signalCode !== null) && free && left.length === 0, `коды ${children.map((p) => `${p.exitCode ?? p.signalCode}`).join(', ')} · осталось процессов ${left.length}`);
  rmSync(home, { recursive: true, force: true });
  for (const [name, ok, info] of results) { if (!ok) failed = true; console.log(`${ok ? '  ok  ' : 'FAIL  '} ${name}${info ? ` — ${info}` : ''}`); }
  console.log(failed ? '\nИТОГ: не сошлось' : `\nИТОГ: всё сошлось (${results.length} проверок)`);
  process.exit(failed ? 1 : 0);
}
