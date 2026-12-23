// Терминал в хосте движков (этап 3, Э3-2) на настоящих сокетах: хост с настоящим драйвером (Claude Code — подставная
// фабрика testkit.ts, терминалы — настоящий TerminalManager в режиме pipe с коротким простоем), настоящий хаб.
// Канал панелей: hub.command.client (подписчик) → host.panel (кадры event:term.output/exit, seq 0, вне потока и
// журнала сессии) → hub.detach (клиент ушёл). Проверки: данные снаряда — только прикрепившемуся; второй attach →
// scrollback и дальше оба; input/resize/close → exit и процесс умер (pid из `echo $$`); клиент отключился → хост
// отписал (второй продолжает получать; оставшийся без подписчиков терминал гасится по простою); уровень 1 — те же
// кадры; чужой termId → TERM_NOT_FOUND; сессия без cwd → NO_CWD; устройство без права → UNAUTHORIZED; другое
// воплощение хаба — detachAll; остановка хоста гасит терминалы.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { rmTmp, tmpDir } from '../../../test/fs.js';
import { DeviceRegistry, MemoryDeviceStore, startHub, type HubWithHost } from '@perimeter/hub';
import { ENVELOPE_VERSION, EventSchema, deviceFingerprint, exportDeviceKey, generateDeviceKey, rightFor, signDeviceNonce, type DeviceInfo } from '@perimeter/protocol';
import { EngineHost, PanelService, SessionDriver, TerminalManager, type EngineDriver } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until } from './testkit.js';

type Frame = Record<string, unknown>;
const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 40_000);
const ORIGIN = 'https://perimeter.example';
const VIA = { Origin: ORIGIN, 'X-Perimeter-Via': 'caddy' };
const data = (f: Frame): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** «hi» отдельной строкой — вывод команды, а не эхо набора «echo hi». */
const HI_LINE = /(^|\n)hi\r?\n/;

const cleanups: Array<() => Promise<void>> = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  // rmTmp: на Windows папка — cwd снарядов, после taskkill они выходят не сразу
  for (const d of dirs.splice(0)) await rmTmp(d);
});

interface Rig {
  dir: string;
  proj: string;
  token: string;
  host: EngineHost;
  driver: SessionDriver;
  url: string;
  /** что хост получил от хаба: контексты команд (тип, клиент) и отписки */
  seen: { cmds: Array<{ type: string; client: string | undefined }>; detached: string[]; detachAll: number };
}

/** Хост с настоящим драйвером: терминалы — pipe-режим с коротким простоем (гашение без подписчиков видно в тесте). */
async function rig(o: { panels?: PanelService; terminals?: TerminalManager } = {}): Promise<Rig> {
  const dir = tmpDir('engine-term-');
  dirs.push(dir);
  const proj = join(dir, 'proj');
  mkdirSync(proj);
  const token = randomBytes(8).toString('hex');
  const seen = { cmds: [] as Array<{ type: string; client: string | undefined }>, detached: [] as string[], detachAll: 0 };
  const driver = new SessionDriver({
    factory: () => fakeQuery(newIo(), (io) => echo(io)),
    terminals: o.terminals ?? new TerminalManager({ backend: 'pipe', idleMs: 400 }),
    ...(o.panels ? { panels: o.panels } : {}),
  });
  const spy: EngineDriver = {
    command: (sessionId, frame, ctx) => { seen.cmds.push({ type: String(frame['type']), client: ctx?.client }); return driver.command(sessionId, frame, ctx); },
    detach: (client) => { seen.detached.push(client); driver.detach(client); },
    detachAll: () => { seen.detachAll++; driver.detachAll(); },
    stop: () => driver.stop(),
    features: driver.features,
  };
  const host = new EngineHost({ port: 0, token, driver: spy });
  driver.attach(host);
  const { url } = await host.listen();
  cleanups.push(async () => { try { await host.close(); } catch { /* уже остановлен */ } });
  return { dir, proj, token, host, driver, url, seen };
}

async function hubFor(r: { dir: string; token: string; url: string }, o: { devices?: DeviceRegistry; publicOrigin?: string } = {}): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: join(r.dir, 'feeds'), version: '0.0.0-test', engine: { url: r.url, token: r.token }, ...(o.devices ? { devices: o.devices, publicOrigin: o.publicOrigin ?? ORIGIN } : {}) });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже остановлен */ } });
  return started;
}

/** Клиент уровня 2 (пульт) или 1 (старое окно: hello без proto). */
async function client(hub: HubWithHost, level: 1 | 2 = 2): Promise<TestClient> {
  const c = await TestClient.open(hub.server.url);
  const hello = await c.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) });
  expect(hello['ok'], JSON.stringify(hello)).toBe(true);
  return c;
}

async function newSession(r: Rig, c: TestClient, name = 'Терминал'): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.proj, name });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  return String(data(reply)['sessionId']);
}

const term = (c: { of(type: string): Frame[] }, type: 'event:term.output' | 'event:term.exit', termId: string): Frame[] => c.of(type).filter((f) => f['termId'] === termId);
const out = (c: { of(type: string): Frame[] }, termId: string): string => term(c, 'event:term.output', termId).map((f) => String(f['data'])).join('');
const exited = (c: { of(type: string): Frame[] }, termId: string): Frame | undefined => term(c, 'event:term.exit', termId)[0];
/** Дождаться, пока шелл договорит стартовое приглашение (вывод есть и 150 мс тишины; не дольше 5 с) — как человек. */
async function ready(c: { of(type: string): Frame[] }, termId: string): Promise<void> {
  const end = Date.now() + 5000;
  let last = -1;
  let quietSince = Date.now();
  while (Date.now() < end) {
    const n = term(c, 'event:term.output', termId).length;
    if (n !== last) { last = n; quietSince = Date.now(); }
    if (n > 0 && Date.now() - quietSince >= 150) return;
    await sleep(25);
  }
}
async function open(c: TestClient, sid: string): Promise<{ termId: string; mode: string; shell: string; cwd: string }> {
  const r = await c.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 100, rows: 30 });
  expect(r['ok'], JSON.stringify(r)).toBe(true);
  const d = data(r);
  return { termId: String(d['termId']), mode: String(d['mode']), shell: String(d['shell']), cwd: String(d['cwd']) };
}
/** Выражение «свой pid» в команде echo: POSIX-шелл — `$$`; powershell (pipe-режим на Windows) — `$PID` (автоматическая переменная). */
const PID_EXPR = process.platform === 'win32' ? '$PID' : '$$';
/** pid снаряда: `echo PID=<выражение>` — число из вывода (pipe-режим: эхо набора делает хост, строки — целые). */
async function shellPid(c: TestClient, sid: string, termId: string): Promise<number> {
  const cmd = `echo PID=${PID_EXPR}`;
  await c.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: `${cmd}\r` });
  let m: RegExpExecArray | null = null;
  await until('PID в выводе', () => (m = /PID=(\d+)/.exec(out(c, termId).replace(cmd, ''))) !== null);
  return Number(m![1]);
}
/** Все права устройства, кроме нужного: устройству без права right — UNAUTHORIZED. */
const DEVICE_RIGHTS_WITHOUT = (right: DeviceInfo['rights'][number]): DeviceInfo['rights'] => (['read', 'write', 'perm', 'admin'] as const).filter((x) => x !== right);
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

/** Соединение снаружи (за прокси): рукопожатие по ключу устройства. */
class Peer {
  readonly frames: Frame[] = [];
  private n = 0;
  private constructor(readonly ws: WebSocket) { ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Frame)); }
  static open(url: string, headers: Record<string, string> = {}): Promise<Peer> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers, handshakeTimeout: 3000 });
      ws.once('open', () => resolve(new Peer(ws)));
      ws.once('error', reject);
    });
  }
  async cmd(frame: Frame): Promise<Frame> {
    const id = `c${++this.n}`;
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: 1, id, ...frame }));
    await until(`ответ на ${String(frame['type'])}`, () => this.frames.slice(from).some((f) => f['id'] === id && 'ok' in f));
    return this.frames.slice(from).find((f) => f['id'] === id)!;
  }
  async authHello(keys: CryptoKeyPair, device: string): Promise<Frame> {
    await until('вызов рукопожатия', () => this.of('event:auth.challenge').length > 0);
    const nonce = String(this.of('event:auth.challenge')[0]!['nonce']);
    const sig = await signDeviceNonce(keys.privateKey, nonce);
    return this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device, nonce, alg: 'ES256', sig } });
  }
  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  close(): void { this.ws.close(); }
}

async function device(registry: DeviceRegistry, rights: DeviceInfo['rights'], name = 'Телефон'): Promise<{ keys: CryptoKeyPair; id: string }> {
  const keys = await generateDeviceKey();
  const pubkey = await exportDeviceKey(keys.publicKey);
  const id = await deviceFingerprint(pubkey);
  expect(registry.add({ id, name, platform: 'iOS · Safari', rights, pubkey }), 'реестр полон').not.toBeNull();
  return { keys, id };
}

describe('терминал хоста: канал панелей через настоящий хаб', () => {
  it('term.open → ack {termId, mode, shell, cwd}; вывод снаряда — только открывшему, кадры seq 0 без sessionId вне журнала сессии', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const a = await client(hub);
    const b = await client(hub);
    const sid = await newSession(r, a);
    const t = await open(a, sid);
    expect(t).toMatchObject({ mode: 'pipe', cwd: '' });
    // снаряд — что даёт resolveShell платформы: POSIX — шелл пользователя (bash/zsh/sh…), Windows — powershell.exe
    expect(t.shell).toMatch(process.platform === 'win32' ? /^(powershell|pwsh)(\.exe)?$/i : /sh$/);
    // хост получил id соединения клиента — подписчика (hello хаб не передаёт, session.new и term.open — с ним)
    expect(r.seen.cmds.map((x) => [x.type, x.client])).toEqual([['cmd:session.new', expect.stringMatching(/^c\d+$/)], ['cmd:term.open', expect.stringMatching(/^c\d+$/)]]);
    expect(r.seen.cmds[0]!.client).toBe(r.seen.cmds[1]!.client);
    // кадры — только A, и они проходят общую схему событий v1
    await until('приглашение у открывшего', () => out(a, t.termId).length > 0);
    for (const f of term(a, 'event:term.output', t.termId)) { expect(f['seq']).toBe(0); expect(f['sessionId']).toBeUndefined(); EventSchema.parse(f); }
    await sleep(150);
    expect(b.of('event:term.output')).toEqual([]);
    expect(b.of('event:term.exit')).toEqual([]);
    // в потоке и журнале сессии терминала нет
    expect(a.of('event:feed.item').some((f) => JSON.stringify(f).includes('term.output'))).toBe(false);
    const journal = readFileSync(join(r.dir, 'feeds', `${sid}.jsonl`), 'utf8');
    expect(journal).not.toContain('term.output');
    const list = await a.cmd({ type: 'cmd:term.list', sessionId: sid });
    expect(data(list)).toEqual({ terms: [{ termId: t.termId, shell: t.shell, cwd: '', mode: 'pipe', alive: true }] });
  });

  it('второй клиент attach → scrollback и дальше оба; input (echo hi → hi), resize; чужой termId и сессия — TERM_NOT_FOUND', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const a = await client(hub);
    const b = await client(hub);
    const sid = await newSession(r, a);
    const t = await open(a, sid);
    await ready(a, t.termId);
    expect((await a.cmd({ type: 'cmd:term.input', sessionId: sid, termId: t.termId, data: 'echo hi\r' })).ok).toBe(true);
    await until('hi у открывшего', () => HI_LINE.test(out(a, t.termId)));
    await sleep(100);
    expect(b.of('event:term.output')).toEqual([]);
    const att = await b.cmd({ type: 'cmd:term.attach', sessionId: sid, termId: t.termId });
    expect(att['ok'], JSON.stringify(att)).toBe(true);
    expect(data(att)).toMatchObject({ termId: t.termId, mode: 'pipe', alive: true, cwd: '' });
    expect(String(data(att)['scrollback'])).toMatch(HI_LINE);
    await sleep(100); // кадр вывода (host.panel) и ответ (host.reply) идут разными сокетами — ждём оба
    expect(String(data(att)['scrollback'])).toBe(out(a, t.termId)); // scrollback = всё, что видел открывший
    const before = out(b, t.termId);
    expect(before).toBe(''); // старое — только через scrollback
    expect((await b.cmd({ type: 'cmd:term.resize', sessionId: sid, termId: t.termId, cols: 120, rows: 40 })).ok).toBe(true);
    expect((await b.cmd({ type: 'cmd:term.input', sessionId: sid, termId: t.termId, data: 'echo bye\r' })).ok).toBe(true);
    await until('bye у обоих', () => /(^|\n)bye\r?\n/.test(out(a, t.termId)) && /(^|\n)bye\r?\n/.test(out(b, t.termId)));
    expect(HI_LINE.test(out(b, t.termId))).toBe(false);
    // чужой termId / чужая сессия в шапке — TERM_NOT_FOUND (как в бете); сессии нет — SESSION_NOT_FOUND
    expect(await a.cmd({ type: 'cmd:term.input', sessionId: sid, termId: 'нет-такого', data: 'x' })).toMatchObject({ ok: false, code: 'TERM_NOT_FOUND' });
    expect(await a.cmd({ type: 'cmd:term.attach', sessionId: sid, termId: 'нет-такого' })).toMatchObject({ ok: false, code: 'TERM_NOT_FOUND' });
    expect(await a.cmd({ type: 'cmd:term.input', sessionId: randomUUID(), termId: t.termId, data: 'x' })).toMatchObject({ ok: false, code: 'TERM_NOT_FOUND' });
    expect(await a.cmd({ type: 'cmd:term.open', sessionId: randomUUID(), cols: 80, rows: 24 })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    expect(await a.cmd({ type: 'cmd:term.list', sessionId: randomUUID() })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
  });

  it('close → event:term.exit и снаряд умер (pid из `echo $$`); вышедший сам — TERM_EXITED на ввод; list — alive:false', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const a = await client(hub);
    const sid = await newSession(r, a);
    const t = await open(a, sid);
    await ready(a, t.termId);
    const pid = await shellPid(a, sid, t.termId);
    expect(alive(pid)).toBe(true);
    expect((await a.cmd({ type: 'cmd:term.close', sessionId: sid, termId: t.termId })).ok).toBe(true);
    await until('exit', () => exited(a, t.termId) !== undefined, 10_000);
    const ex = exited(a, t.termId)!;
    expect(ex).toMatchObject({ seq: 0, termId: t.termId });
    expect(ex['sessionId']).toBeUndefined();
    expect(typeof ex['code'] === 'number' || ex['code'] === null).toBe(true);
    await until('снаряд умер', () => !alive(pid), 10_000);
    expect(data(await a.cmd({ type: 'cmd:term.list', sessionId: sid }))).toEqual({ terms: [] }); // закрываемый уже не виден
    // второй терминал: шелл вышел сам (exit 3) — exit с кодом, list — alive:false, ввод — TERM_EXITED
    const t2 = await open(a, sid);
    await ready(a, t2.termId);
    await a.cmd({ type: 'cmd:term.input', sessionId: sid, termId: t2.termId, data: 'exit 3\r' });
    await until('exit t2', () => exited(a, t2.termId) !== undefined, 10_000);
    expect(exited(a, t2.termId)!['code']).toBe(3);
    expect(data(await a.cmd({ type: 'cmd:term.list', sessionId: sid }))).toMatchObject({ terms: [{ termId: t2.termId, alive: false, exitCode: 3 }] });
    expect(await a.cmd({ type: 'cmd:term.input', sessionId: sid, termId: t2.termId, data: 'x' })).toMatchObject({ ok: false, code: 'TERM_EXITED' });
  });

  it('клиент отключился → hub.detach → хост отписал его: второй продолжает получать; оставшийся без подписчиков терминал гасится по простою', async () => {
    const r = await rig({ terminals: new TerminalManager({ backend: 'pipe', idleMs: 400 }) });
    const hub = await hubFor(r);
    const a = await client(hub);
    const b = await client(hub);
    const sid = await newSession(r, a);
    const t = await open(a, sid);
    const aId = r.seen.cmds.at(-1)!.client!; // A: cmd:term.open
    await ready(a, t.termId);
    await b.cmd({ type: 'cmd:term.attach', sessionId: sid, termId: t.termId });
    const bId = r.seen.cmds.at(-1)!.client!; // B: cmd:term.attach
    expect(aId).not.toBe(bId);
    // A уходит: хаб шлёт hub.detach с id его соединения — хост отписывает sink A
    a.close();
    await until('hub.detach дошёл до хоста', () => r.seen.detached.includes(aId));
    // B продолжает получать вывод того же терминала
    await b.cmd({ type: 'cmd:term.input', sessionId: sid, termId: t.termId, data: 'echo still-here\r' });
    await until('вывод у B после ухода A', () => /(^|\n)still-here\r?\n/.test(out(b, t.termId)), 15_000);
    expect(exited(b, t.termId)).toBeUndefined(); // терминал жив — подписчик есть
    // теперь терминал без подписчиков (B тоже ушёл) — гасится по простою: list от третьего клиента пуст
    b.close();
    await until('detach B', () => r.seen.detached.includes(bId));
    const d = await client(hub);
    await until('терминал без подписчиков погашен по простою', async () => (data(await d.cmd({ type: 'cmd:term.list', sessionId: sid }))['terms'] as unknown[]).length === 0, 10_000);
    expect(r.seen.detached).toEqual(expect.arrayContaining([aId, bId]));
    expect(r.seen.detached).toHaveLength(2); // третьего клиента detach не касается, пока он не ушёл
  });

  it('уровень 1 (старое окно): те же кадры — open, output, attach, input, exit — формой беты', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const old = await client(hub, 1);
    const sid = await newSession(r, old);
    const t = await open(old, sid);
    await ready(old, t.termId);
    await old.cmd({ type: 'cmd:term.input', sessionId: sid, termId: t.termId, data: 'echo hi\r' });
    // шапка сессии в attach/close не обязательна: termId один на машину хоста
    await until('hi у уровня 1', () => HI_LINE.test(out(old, t.termId)), 15_000);
    for (const f of old.of('event:term.output')) EventSchema.parse(f);
    const att = await old.cmd({ type: 'cmd:term.attach', termId: t.termId });
    expect(att['ok']).toBe(true);
    expect(String(data(att)['scrollback'])).toMatch(HI_LINE);
    expect((await old.cmd({ type: 'cmd:term.close', termId: t.termId })).ok).toBe(true);
    await until('exit у уровня 1', () => exited(old, t.termId) !== undefined, 10_000);
    EventSchema.parse(exited(old, t.termId));
    expect(old.of('event:term.exit')[0]).toMatchObject({ seq: 0, termId: t.termId });
  });

  it('сессия без cwd → NO_CWD на term.open; сессия остановлена/удалена — её терминалы гасятся (exit подписчику)', async () => {
    const cwds = new Map<string, string>();
    const panels = new PanelService({ sessionCwd: (id) => cwds.get(id) ?? null, terminals: new TerminalManager({ backend: 'pipe', idleMs: 0 }) });
    const r = await rig({ panels });
    const hub = await hubFor(r);
    const c = await client(hub);
    const sid = await newSession(r, c);
    expect(await c.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 80, rows: 24 })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' }); // сервис не знает сессию
    cwds.set(sid, '');
    expect(await c.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 80, rows: 24 })).toMatchObject({ ok: false, code: 'NO_CWD' });
    cwds.set(sid, r.proj);
    const t = await open(c, sid);
    await ready(c, t.termId);
    const t2 = await open(c, sid);
    await ready(c, t2.termId);
    // session.stop гасит терминалы сессии (как в бете): оба получают exit
    expect((await c.cmd({ type: 'cmd:session.stop', sessionId: sid })).ok).toBe(true);
    await until('exit обоих', () => exited(c, t.termId) !== undefined && exited(c, t2.termId) !== undefined, 10_000);
    await until('записи убраны', async () => (data(await c.cmd({ type: 'cmd:term.list', sessionId: sid }))['terms'] as unknown[]).length === 0, 5000);
    // удаление сессии с терминалом — то же
    const t3 = await open(c, sid);
    await ready(c, t3.termId);
    expect((await c.cmd({ type: 'cmd:session.delete', sessionId: sid })).ok).toBe(true);
    await until('exit t3', () => exited(c, t3.termId) !== undefined, 10_000);
  });

  it('устройство: право на term.open — по таблице протокола (rightFor); без него — UNAUTHORIZED {right, command}; с ним — терминал открывается по ключу', async () => {
    const devices = new DeviceRegistry(new MemoryDeviceStore());
    await devices.load();
    const r = await rig();
    const hub = await hubFor(r, { devices });
    const need = rightFor('cmd:term.open');
    expect(need).not.toBeNull();
    const reader = await device(devices, DEVICE_RIGHTS_WITHOUT(need!), 'Телефон');
    const phone = await Peer.open(hub.server.url, VIA);
    cleanups.push(async () => { phone.close(); });
    expect((await phone.authHello(reader.keys, reader.id)).ok).toBe(true);
    const c = await client(hub);
    const sid = await newSession(r, c);
    const before = r.seen.cmds.length;
    for (const f of [{ type: 'cmd:term.open', sessionId: sid, cols: 80, rows: 24 }, { type: 'cmd:term.list', sessionId: sid }]) {
      expect(await phone.cmd(f), JSON.stringify(f)).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: need, command: f.type } });
    }
    expect(r.seen.cmds.length).toBe(before); // до хоста команды не дошли
    // устройство с нужным правом (admin в таблице — см. §3.4) открывает терминал и получает вывод по ключу
    const admin = await device(devices, ['read', 'write', 'perm', 'admin'], 'Пульт владельца');
    const owner = await Peer.open(hub.server.url, VIA);
    cleanups.push(async () => { owner.close(); });
    expect((await owner.authHello(admin.keys, admin.id)).ok).toBe(true);
    const t = await owner.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 80, rows: 24 });
    expect(t['ok'], JSON.stringify(t)).toBe(true);
    const termId = String(data(t)['termId']);
    await until('вывод по ключу', () => owner.of('event:term.output').some((f) => f['termId'] === termId), 10_000);
    await owner.cmd({ type: 'cmd:term.close', sessionId: sid, termId });
    await until('exit по ключу', () => owner.of('event:term.exit').some((f) => f['termId'] === termId), 10_000);
  });

  it('другое воплощение хаба (hubId сменился) — хост отписывает всех подписчиков; остановка хоста гасит терминалы', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub);
    const sid = await newSession(r, c);
    const t = await open(c, sid);
    await ready(c, t.termId);
    expect(r.seen.detachAll).toBe(0);
    // второй хаб тем же паролем занимает место первого: host.attach с новым hubId → detachAll (id клиентов пошли заново)
    const hub2 = await hubFor(r);
    await until('второй хаб представился', () => hub2.link.connected);
    await until('detachAll', () => r.seen.detachAll === 1);
    expect(hub.link.connected).toBe(false);
    // прежний клиент больше не получает (его соединение — у прежнего хаба, канал которого закрыт)
    const c2 = await client(hub2);
    const l = await c2.cmd({ type: 'cmd:term.list', sessionId: sid });
    expect(data(l)['terms'] as unknown[]).toHaveLength(1); // терминал жив — пережил смену хаба
    await c2.cmd({ type: 'cmd:term.attach', sessionId: sid, termId: t.termId });
    // остановка хоста: терминалы гасятся (stopAll) — снаряд умер
    const pid = await shellPid(c2, sid, t.termId);
    expect(alive(pid)).toBe(true);
    await r.host.close();
    expect(alive(pid)).toBe(false);
  });
});

