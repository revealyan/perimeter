// Проекты в хабе (этап 2, Э2-4) на настоящих сокетах: cmd:project.* и cmd:storage.set — ответы и коды ошибок как в бете
// (старое окно уровня 1 работает без переделок), event:projects — обоим уровням, права устройства на командах;
// cmd:session.new { projectId } — с настоящим хостом движков (подставная фабрика видит seed: папка проекта, projectId,
// дефолты) и с dispatch-заглушкой, которая помнит кадр (хаб без хоста проекты тоже отдаёт).
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ENVELOPE_VERSION, deviceFingerprint, eventProjects, exportDeviceKey, generateDeviceKey, projectInfoSchema, signDeviceNonce,
  type DeviceInfo, type SessionSummaryV2, type StorageInfoFrame,
} from '@perimeter/protocol';
import {
  AccountStore, DeviceRegistry, MemoryDeviceStore, ProjectStore, startHub, startHubServer,
  type GitRunner, type HubWithHost, type HubServer, type ProjectInfo, type SessionRegistry,
} from './index.js';
import { startEngineHost, type SessionSeed } from '../../engine-host/src/index.js';
import { echo, fakeQuery, newIo, until } from '../../engine-host/src/testkit.js';

type Frame = Record<string, unknown>;
const ORIGIN = 'https://perimeter.example';
const VIA = { Origin: ORIGIN, 'X-Perimeter-Via': 'caddy' };

/** git здесь не нужен: сведений о репозиториях тест не ждёт (папки без .git раннер не спрашивают). */
const noGit: GitRunner = async () => ({ code: 1, stdout: '', stderr: 'git нет в тесте', timedOut: false });

/** Клиент на настоящем сокете: копит кадры, отвечает на команды по id; снаружи — рукопожатие по ключу устройства. */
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
  /** Уровень 2 (пульт); без proto — уровень 1 (старое окно). */
  hello(level: 1 | 2 = 2): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) }); }
  /** Снаружи: первый кадр сокета — вызов; подписать его ключом устройства и представиться. */
  async authHello(keys: CryptoKeyPair, device: string): Promise<Frame> {
    await until('вызов рукопожатия', () => this.of('event:auth.challenge').length > 0);
    const nonce = String(this.of('event:auth.challenge')[0]!['nonce']);
    const sig = await signDeviceNonce(keys.privateKey, nonce);
    return this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device, nonce, alg: 'ES256', sig } });
  }
  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  /** event:projects — последние списки по порядку. */
  projectLists(): ProjectInfo[][] { return this.of('event:projects').map((f) => f['projects'] as ProjectInfo[]); }
  close(): void { this.ws.close(); }
}

/** Реестр сессий для хаба без хоста (startHubServer). */
class Registry implements SessionRegistry {
  readonly sessions = new Map<string, SessionSummaryV2>();
  summary(id: string) { return this.sessions.get(id); }
  list() { return [...this.sessions.values()]; }
  queue() { return undefined; }
  lastSeq() { return undefined; }
}

interface Rig {
  dir: string;
  root: string;
  /** папки хранилища — <dir>/projects, файл проектов — <dir>/data/projects.json (как в hub-main: данные отдельно) */
  file: string;
  projects: ProjectStore;
  hub: HubWithHost;
  /** что увидела подставная фабрика движка: seed каждой новой сессии */
  made: SessionSeed[];
  lines: string[];
  peers: Peer[];
}

const rigs: Rig[] = [];
const servers: HubServer[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const r of rigs.splice(0)) {
    for (const p of r.peers) p.close();
    await r.hub.server.close();
    rmSync(r.dir, { recursive: true, force: true });
  }
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Хаб с настоящим хостом движков (подставная фабрика — echo) и хранилищем проектов; аккаунт — реестр с профилем zai. */
async function rig(o: { devices?: DeviceRegistry; publicOrigin?: string } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'hub-projects-'));
  const lines: string[] = [];
  const log = (line: string): void => { lines.push(line); };
  const token = randomBytes(8).toString('hex');
  const made: SessionSeed[] = [];
  const started = await startEngineHost({
    port: 0, token, log,
    driver: { factory: (seed) => { made.push({ ...seed }); return fakeQuery(newIo(), (io) => echo(io)); } },
  });
  const profilesFile = join(dir, 'profiles.json');
  writeFileSync(profilesFile, JSON.stringify({ profiles: [{ name: 'zai', displayName: 'Z.AI' }] }));
  const account = new AccountStore({ profilesFile, log });
  const projects = new ProjectStore(join(dir, 'data', 'projects.json'), { defaultRoot: join(dir, 'projects'), git: noGit, log });
  const hub = await startHub({ port: 0, feedsDir: dir, version: '0.0.0-test', engine: { url: started.url, token }, projects, account, devices: o.devices, publicOrigin: o.publicOrigin, log });
  const r: Rig = { dir, root: join(dir, 'projects'), file: join(dir, 'data', 'projects.json'), projects, hub, made, lines, peers: [] };
  rigs.push(r);
  return r;
}

async function peer(r: Rig, level: 1 | 2 = 2): Promise<Peer> {
  const p = await Peer.open(r.hub.server.url);
  r.peers.push(p);
  expect((await p.hello(level))['ok'], JSON.stringify(p.frames)).toBe(true);
  return p;
}

/** Устройство в реестре с правами; возвращает ключи и отпечаток. */
async function device(registry: DeviceRegistry, rights: DeviceInfo['rights'], name = 'Телефон'): Promise<{ keys: CryptoKeyPair; id: string }> {
  const keys = await generateDeviceKey();
  const pubkey = await exportDeviceKey(keys.publicKey);
  const id = await deviceFingerprint(pubkey);
  expect(registry.add({ id, name, platform: 'iOS · Safari', rights, pubkey }), 'реестр полон').not.toBeNull();
  return { keys, id };
}

const data = (f: Frame): Record<string, unknown> => f['data'] as Record<string, unknown>;

describe('проекты: команды, события, старое окно уровня 1', () => {
  it('пусто: hello уровня 1 — без projects, со storage; уровня 2 — без списков; project.list → [] обоим; inspect — план create по slug', async () => {
    const r = await rig();
    const old = await peer(r, 1);
    const hello = old.of('event:hello')[0]!;
    expect(hello['projects']).toBeUndefined();
    expect(hello['storage']).toEqual({ root: r.root, exists: false });
    const modern = await peer(r);
    expect(modern.of('event:hello')[0]).toEqual({ v: 1, ts: expect.any(Number), seq: 0, type: 'event:hello', server: { version: '0.0.0-test', uptimeMs: expect.any(Number) } });
    expect(modern.of('event:hello')[0]!['storage']).toBeUndefined();
    expect(data(await old.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [] });
    expect(data(await modern.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [] });
    const ins = data(await modern.cmd({ type: 'cmd:project.inspect', source: 'empty', slug: 'demo' }));
    expect(ins).toEqual({ path: join(r.root, 'demo'), inStorage: true, exists: false, isDir: false, empty: true, plan: 'create' });
    expect(existsSync(r.file)).toBe(false); // чтения файл не создают
  });

  it('create: папка под хранилищем, ack { project, action, path }; event:projects — уровню 1 и 2, полным списком, по схеме; новый клиент видит список в hello и в project.list; scan', async () => {
    const r = await rig();
    const old = await peer(r, 1);
    const modern = await peer(r);
    const reply = await modern.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo', model: 'glm-5.4', permissionMode: 'plan', profile: 'zai' });
    expect(reply['ok'], JSON.stringify(reply)).toBe(true);
    const project = data(reply)['project'] as ProjectInfo;
    expect(data(reply)).toEqual({ project, action: 'created', path: join(r.root, 'demo') });
    expect(project).toEqual({ id: expect.any(String), name: 'demo', path: join(r.root, 'demo'), profile: 'zai', model: 'glm-5.4', permissionMode: 'plan' });
    expect(existsSync(join(r.root, 'demo'))).toBe(true);
    await until('event:projects дошёл обоим', () => old.projectLists().length === 1 && modern.projectLists().length === 1);
    for (const p of [old, modern]) {
      const f = p.of('event:projects')[0]!;
      expect(eventProjects.safeParse(f).success, JSON.stringify(f)).toBe(true);
      expect(f['projects']).toEqual([project]);
    }
    expect(readFileSync(r.file, 'utf8')).toContain('"name": "demo"');
    // клиент, подключившийся после: старое окно — списком в hello, пульт — командой
    const late = await peer(r, 1);
    expect(late.of('event:hello')[0]!['projects']).toEqual([project]);
    expect(late.of('event:hello')[0]!['storage']).toEqual({ root: r.root, exists: true, freeBytes: expect.any(Number) });
    const late2 = await peer(r);
    expect(data(await late2.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [project] });
    const scan = data(await late2.cmd({ type: 'cmd:project.scan' }));
    // обзор — без дефолтов (id, имя, путь, папка, хранилище, git) — как в бете
    expect(scan).toEqual({ storage: { root: r.root, exists: true, freeBytes: expect.any(Number) }, projects: [{ id: project.id, name: 'demo', path: join(r.root, 'demo'), exists: true, inStorage: true }], orphans: [] });
  });

  it('rename/delete/mkdir: ack без данных, UNKNOWN_PROJECT для чужого id, события после каждого изменения; папка остаётся, файл — без записи', async () => {
    const r = await rig();
    const c = await peer(r);
    const project = data(await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' }))['project'] as ProjectInfo;
    expect(await c.cmd({ type: 'cmd:project.rename', projectId: 'нет', name: 'x' })).toMatchObject({ ok: false, code: 'UNKNOWN_PROJECT', message: 'проекта нет нет' });
    expect(await c.cmd({ type: 'cmd:project.mkdir', projectId: 'нет' })).toMatchObject({ ok: false, code: 'UNKNOWN_PROJECT' });
    expect(c.projectLists()).toHaveLength(1);
    const renamed = await c.cmd({ type: 'cmd:project.rename', projectId: project.id, name: 'Демо' });
    expect(renamed).toEqual({ v: 1, ts: expect.any(Number), id: renamed['id'], ok: true });
    await until('событие переименования', () => c.projectLists().length === 2);
    expect(c.projectLists()[1]).toEqual([{ ...project, name: 'Демо' }]);
    const again = data(await c.cmd({ type: 'cmd:project.mkdir', projectId: project.id }))['project'];
    expect(again).toEqual({ ...project, name: 'Демо' });
    expect((await c.cmd({ type: 'cmd:project.delete', projectId: project.id }))['ok']).toBe(true);
    await until('событие удаления', () => c.projectLists().length === 3);
    expect(c.projectLists()[2]).toEqual([]);
    expect(data(await c.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [] });
    expect(existsSync(join(r.root, 'demo'))).toBe(true);
    expect(JSON.parse(readFileSync(r.file, 'utf8'))).toEqual({ version: 1, projects: [] });
    // mkdir не меняет список — события нет
    expect(c.projectLists()).toHaveLength(3);
  });

  it('project.new старого окна: папка создаётся, дефолты в записи, повтор имени не проверяется; UNKNOWN_PROFILE по аккаунту; storage.set — storage и корень в файле', async () => {
    const r = await rig();
    const old = await peer(r, 1);
    const bad = await old.cmd({ type: 'cmd:project.new', name: 'x', path: join(r.dir, 'x'), profile: 'nope' });
    expect(bad).toMatchObject({ ok: false, code: 'UNKNOWN_PROFILE', message: 'профиля «nope» нет' });
    const made = data(await old.cmd({ type: 'cmd:project.new', name: 'периметр', path: join(r.dir, 'периметр'), profile: 'zai', model: 'glm-5.4' }));
    expect(made['project']).toEqual({ id: expect.any(String), name: 'периметр', path: join(r.dir, 'периметр'), profile: 'zai', model: 'glm-5.4' });
    expect(existsSync(join(r.dir, 'периметр'))).toBe(true);
    const twin = await old.cmd({ type: 'cmd:project.new', name: 'периметр', path: join(r.dir, 'периметр') });
    expect(twin['ok'], JSON.stringify(twin)).toBe(true);
    expect((await old.cmd({ type: 'cmd:project.new', name: 'y', path: 'относительный' }))['code']).toBe('PROJECT_PATH');
    expect(r.projects.list()).toHaveLength(2);
    expect((await old.cmd({ type: 'cmd:storage.set', root: 'относительный' }))['code']).toBe('STORAGE_PATH');
    const store = join(r.dir, 'store');
    const st: StorageInfoFrame = data(await old.cmd({ type: 'cmd:storage.set', root: store }))['storage'] as StorageInfoFrame;
    expect(st).toEqual({ root: store, exists: true, freeBytes: expect.any(Number) });
    expect(JSON.parse(readFileSync(r.file, 'utf8')).root).toBe(store);
    expect(r.lines.some((l) => l.includes(`корень проектов: ${store}`))).toBe(true);
    const after = data(await old.cmd({ type: 'cmd:project.create', name: 'new-root', source: 'empty', slug: 'n' }));
    expect(after['path']).toBe(join(store, 'n'));
    expect(after['project']).toEqual({ id: expect.any(String), name: 'new-root', path: join(store, 'n') });
  });

  it('хранилища нет (хаб без projects): project.list — пусто, остальные — NOT_CONFIGURED, session.new с projectId уходит хосту как есть', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hub-projects-nop-'));
    dirs.push(dir);
    const seen: Frame[] = [];
    const registry = new Registry();
    const server = await startHubServer({
      port: 0, feedsDir: dir, version: '0.0.0-test', registry,
      dispatch: (f) => { seen.push(f); return { ok: true, data: { sessionId: randomUUID() } }; },
    });
    servers.push(server);
    const c = await Peer.open(server.url);
    await c.hello();
    expect(data(await c.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [] });
    for (const f of [{ type: 'cmd:project.new', name: 'x', path: dir }, { type: 'cmd:project.create', name: 'x', source: 'empty' as const, slug: 'x' }, { type: 'cmd:project.inspect', source: 'empty' as const, slug: 'x' }, { type: 'cmd:project.scan' }, { type: 'cmd:project.mkdir', projectId: 'x' }, { type: 'cmd:project.rename', projectId: 'x', name: 'y' }, { type: 'cmd:project.delete', projectId: 'x' }, { type: 'cmd:storage.set', root: dir }]) {
      expect(await c.cmd(f), f['type']).toMatchObject({ ok: false, code: 'NOT_CONFIGURED' });
    }
    expect((await c.cmd({ type: 'cmd:session.new', projectId: 'любой' }))['ok']).toBe(true);
    expect(seen[0]).toMatchObject({ type: 'cmd:session.new', projectId: 'любой' });
    expect(seen[0]!['cwd']).toBeUndefined();
    expect(c.of('event:hello')[0]!['storage']).toBeUndefined();
    c.close();
  });
});

describe('проекты: права устройства', () => {
  it('устройство с read: list и inspect — ок; create/new/rename/delete/mkdir/scan → UNAUTHORIZED { right: write }; storage.set → admin; событие всё равно приходит', async () => {
    const devices = new DeviceRegistry(new MemoryDeviceStore());
    await devices.load();
    const r = await rig({ devices, publicOrigin: ORIGIN });
    const phone = await device(devices, ['read']);
    const reader = await Peer.open(r.hub.server.url, VIA);
    r.peers.push(reader);
    const hello = await reader.authHello(phone.keys, phone.id);
    expect(hello).toMatchObject({ ok: true, data: { device: { rights: ['read'] } } });
    expect(data(await reader.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [] });
    expect((await reader.cmd({ type: 'cmd:project.inspect', source: 'empty', slug: 'x' }))['ok']).toBe(true);
    const commands: Frame[] = [
      { type: 'cmd:project.create', name: 'x', source: 'empty', slug: 'x' },
      { type: 'cmd:project.new', name: 'x', path: join(r.dir, 'x') },
      { type: 'cmd:project.rename', projectId: 'x', name: 'y' },
      { type: 'cmd:project.delete', projectId: 'x' },
      { type: 'cmd:project.mkdir', projectId: 'x' },
      { type: 'cmd:project.scan' },
    ];
    for (const f of commands) expect(await reader.cmd(f), String(f['type'])).toMatchObject({ ok: false, code: 'UNAUTHORIZED', message: expect.stringContaining('право «write»'), data: { right: 'write', command: f['type'] } });
    expect(await reader.cmd({ type: 'cmd:storage.set', root: r.dir })).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'admin', command: 'cmd:storage.set' } });
    expect(r.projects.list()).toEqual([]);
    // устройство с правом write создаёт проект; событие приходит и читателю (общий кадр всем прошедшим рукопожатие)
    const writerDev = await device(devices, ['read', 'write'], 'Пульт');
    const writer = await Peer.open(r.hub.server.url, VIA);
    r.peers.push(writer);
    expect((await writer.authHello(writerDev.keys, writerDev.id))['ok']).toBe(true);
    const made = await writer.cmd({ type: 'cmd:project.create', name: 'x', source: 'empty', slug: 'x' });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    await until('читателю пришёл список', () => reader.projectLists().length === 1);
    expect(reader.projectLists()[0]).toEqual([data(made)['project']]);
    expect(data(await reader.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [data(made)['project']] });
    expect(existsSync(join(r.root, 'x'))).toBe(true);
  });
});

describe('cmd:session.new { projectId }: папка проекта и его дефолты', () => {
  const newSession = (c: Peer, f: Frame = {}): Promise<Frame> => c.cmd({ type: 'cmd:session.new', name: 'В проекте', ...f });

  it('с настоящим хостом: без cwd — сессия в папке проекта, дефолты (аккаунт, модель, режим) подставились, projectId в сводке и session.created; свои поля клиента выигрывают', async () => {
    const r = await rig();
    const c = await peer(r);
    const project = data(await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo', profile: 'zai', model: 'glm-5.4', permissionMode: 'plan' }))['project'] as ProjectInfo;
    const reply = await newSession(c, { projectId: project.id });
    expect(reply['ok'], JSON.stringify(reply)).toBe(true);
    const sid = String(data(reply)['sessionId']);
    await until('хост поднял сессию', () => r.hub.registry.summary(sid)?.state === 'idle');
    expect(r.made[0]).toMatchObject({ id: sid, cwd: join(r.root, 'demo'), projectId: project.id, profile: 'zai', model: 'glm-5.4', permissionMode: 'plan' });
    expect(r.hub.registry.summary(sid)).toMatchObject({ id: sid, projectId: project.id, model: 'glm-5.4', permissionMode: 'plan', profile: 'zai' });
    expect(c.of('event:session.created')[0]!['session']).toMatchObject({ id: sid, projectId: project.id });
    expect(data(await c.cmd({ type: 'cmd:session.list' }))).toMatchObject({ sessions: [{ id: sid, projectId: project.id }] });
    // клиент прислал своё — дефолты проекта не затирают
    const own = await newSession(c, { projectId: project.id, cwd: r.dir, model: 'своя', permissionMode: 'default' });
    const sid2 = String(data(own)['sessionId']);
    expect(r.made[1]).toMatchObject({ id: sid2, cwd: r.dir, projectId: project.id, model: 'своя', permissionMode: 'default', profile: 'zai' });
    // без проекта — как раньше: cwd клиента
    const plain = await newSession(c, { cwd: r.dir });
    expect(r.made[2]).toMatchObject({ id: data(plain)['sessionId'], cwd: r.dir });
    expect(r.made[2]!['projectId']).toBeUndefined();
  });

  it('чужой projectId → UNKNOWN_PROJECT, хост ничего не получил; папку проекта удалили → CWD_NOT_FOUND; свой cwd с projectId — как прислал; mkdir возвращает проект в строй', async () => {
    const r = await rig();
    const c = await peer(r);
    expect(await newSession(c, { projectId: 'нет-такого' })).toMatchObject({ ok: false, code: 'UNKNOWN_PROJECT', message: 'проекта нет-такого нет' });
    expect(r.made).toHaveLength(0);
    const project = data(await c.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' }))['project'] as ProjectInfo;
    rmSync(join(r.root, 'demo'), { recursive: true });
    expect(await newSession(c, { projectId: project.id })).toMatchObject({ ok: false, code: 'CWD_NOT_FOUND', message: expect.stringContaining(join(r.root, 'demo')) });
    expect(r.made).toHaveLength(0);
    expect((await c.cmd({ type: 'cmd:project.mkdir', projectId: project.id }))['ok']).toBe(true);
    const ok = await newSession(c, { projectId: project.id });
    expect(ok['ok'], JSON.stringify(ok)).toBe(true);
    expect(r.made[0]).toMatchObject({ cwd: join(r.root, 'demo'), projectId: project.id });
  });

  it('маршрут с dispatch-заглушкой: хаб подставил cwd и дефолты до хоста, projectId остался; без dispatch — UNSUPPORTED; без хоста проекты работают', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hub-projects-stub-'));
    dirs.push(dir);
    const seen: Frame[] = [];
    const registry = new Registry();
    const projects = new ProjectStore(join(dir, 'projects.json'), { defaultRoot: join(dir, 'projects'), git: noGit });
    const server = await startHubServer({
      port: 0, feedsDir: dir, version: '0.0.0-test', registry, projects,
      dispatch: (f) => { seen.push(f); return { ok: true, data: { sessionId: randomUUID() } }; },
    });
    servers.push(server);
    // проект заведён прямо в хранилище, до подключения клиента: проверяется именно дополнение кадра до хоста
    const direct = projects.newProject({ name: 'demo', path: join(dir, 'demo'), model: 'glm-5.4' });
    const project = direct.ok ? direct.data.project : (undefined as never as ProjectInfo);
    const c = await Peer.open(server.url);
    await c.hello();
    await c.cmd({ type: 'cmd:session.new', projectId: project.id, name: 'В проекте' });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ type: 'cmd:session.new', id: expect.any(String), name: 'В проекте', projectId: project.id, cwd: join(dir, 'demo'), model: 'glm-5.4' });
    // второй — через маршрут, и заводящий сокет получает событие
    const made = data(await c.cmd({ type: 'cmd:project.new', name: 'второй', path: join(dir, 'второй'), permissionMode: 'plan' }))['project'] as ProjectInfo;
    expect(projectInfoSchema.safeParse(made).success).toBe(true);
    await until('событие о втором проекте', () => c.projectLists().length === 1);
    expect(c.projectLists()[0]).toEqual([project, made]);
    expect(data(await c.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [project, made] });
    c.close();
    await server.close();
    // хоста нет (dispatch не задан): проекты — работают, сессия — UNSUPPORTED, как любая команда движка
    const bare = await startHubServer({ port: 0, feedsDir: dir, version: '0.0.0-test', registry, projects });
    servers.push(bare);
    const b = await Peer.open(bare.url);
    await b.hello();
    expect(data(await b.cmd({ type: 'cmd:project.list' }))).toEqual({ projects: [project, made] });
    expect((await b.cmd({ type: 'cmd:project.create', name: 'третий', source: 'empty', slug: 'third' }))['ok']).toBe(true);
    expect(b.projectLists()).toHaveLength(1);
    expect(await b.cmd({ type: 'cmd:session.new', projectId: project.id })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    b.close();
  });
});
