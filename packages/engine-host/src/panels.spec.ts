// Панели в хосте движков (этап 3, Э3-1) на настоящих сокетах: хост с настоящим драйвером (Claude Code — подставная
// фабрика testkit.ts), настоящий хаб; сессия — во временной папке с файлами и настоящим git (изменённый и новый
// файл). cmd:fs.list/read, cmd:git.status, cmd:net.ports, cmd:sys.stats — форма и коды беты: старому окну уровня 1
// ответ приходит тот же; чужая сессия — SESSION_NOT_FOUND; `panels` в ack на hello, когда хост объявил (и нет — когда
// хост без панелей); устройство с правом read читает панели, без права — UNAUTHORIZED.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe as describeRaw, expect, it as itRaw, vi } from 'vitest';
import { DeviceRegistry, MemoryDeviceStore, startHub, type HubWithHost } from '@perimeter/hub';
import { ENVELOPE_VERSION, deviceFingerprint, exportDeviceKey, generateDeviceKey, signDeviceNonce, type DeviceInfo } from '@perimeter/protocol';
import { EngineHost, PanelService, startEngineHost, type EngineDriver, type SessionDriver, type SessionDriverOptions } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until } from './testkit.js';

type Frame = Record<string, unknown>;
// ходы на сокетах и git: запас против медленного CI
const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 25_000);
const ORIGIN = 'https://perimeter.example';
const VIA = { Origin: ORIGIN, 'X-Perimeter-Via': 'caddy' };
const data = (f: Frame): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

let hasGit = true;
try { execFileSync('git', ['--version'], { stdio: 'ignore' }); } catch { hasGit = false; }
// папка сессии стенда — с настоящим git: без git файла нет
const describe = describeRaw.skipIf(!hasGit);

const cleanups: Array<() => Promise<void>> = [];
const dirs: string[] = [];
const savedCeiling = process.env.GIT_CEILING_DIRECTORIES;
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  if (savedCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
  else process.env.GIT_CEILING_DIRECTORIES = savedCeiling;
});

/** Проект сессии: файлы, подпапка, бинарник, скрытый; настоящий git — коммит, затем изменённый и новый файл. */
function fixture(): string {
  const dir = mkdtempSync(join(tmpdir(), 'engine-panels-'));
  dirs.push(dir);
  // git не должен найти репозиторий выше временной папки (например, ~ под git)
  process.env.GIT_CEILING_DIRECTORIES = dirname(dir);
  const proj = join(dir, 'proj');
  mkdirSync(join(proj, 'src', 'inner'), { recursive: true });
  writeFileSync(join(proj, 'README.md'), '# Демо\n\nПривет, мир\n');
  writeFileSync(join(proj, '.hidden'), 'h');
  writeFileSync(join(proj, 'logo.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
  writeFileSync(join(proj, 'src', 'inner', 'deep.txt'), 'глубже');
  writeFileSync(join(proj, 'src', 'b.ts'), 'export const b = 2;\n');
  writeFileSync(join(proj, 'src', 'a.ts'), 'export const a = 1;\n');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: proj, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 't');
  git('config', 'core.autocrlf', 'false');
  git('add', '-A');
  git('commit', '-qm', 'init');
  writeFileSync(join(proj, 'src', 'a.ts'), 'export const a = 10;\n'); // M
  writeFileSync(join(proj, 'src', 'new.txt'), 'новый\n'); // ??
  return proj;
}

interface Rig {
  dir: string;
  proj: string;
  token: string;
  host: EngineHost;
  driver: SessionDriver;
  url: string;
  /** cwd по id сессии — для внедрённого PanelService */
  cwds: Map<string, string>;
}

/** Хост с настоящим драйвером: панели по умолчанию (cwd сессий драйвера, настоящие ss/statfs/os) или свои источники. */
async function rig(o: { panels?: PanelService; driverOpts?: Partial<SessionDriverOptions>; proj?: string } = {}): Promise<Rig> {
  const proj = o.proj ?? fixture();
  const dir = dirname(proj);
  const token = randomBytes(8).toString('hex');
  const r = { dir, proj, token, cwds: new Map<string, string>() } as unknown as Rig;
  const started = await startEngineHost({
    port: 0, token,
    // delegate.env — пустое окружение: возможность `delegate` (ЭП-2) не зависит от PERIMETER_DELEGATE процесса тестов
    driver: { factory: () => fakeQuery(newIo(), (io) => echo(io)), delegate: { env: {} }, ...o.driverOpts, ...(o.panels ? { panels: o.panels } : {}) },
  });
  Object.assign(r, started);
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } });
  return r;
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

async function newSession(r: Rig, c: TestClient): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.proj, name: 'Панели' });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  const id = String(data(reply)['sessionId']);
  r.cwds.set(id, r.proj);
  return id;
}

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

describe('панели хоста: файлы, git, порты, нагрузка — через настоящий хаб', () => {
  it('cmd:fs.list: корень — cwd сессии, папки сначала, скрытые видны; подпапка; `..`, абсолютный путь и «..» внутри — OUTSIDE_ROOT; нет пути — NOT_FOUND', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub);
    const sid = await newSession(r, c);
    const root = await c.cmd({ type: 'cmd:fs.list', sessionId: sid });
    expect(root['ok'], JSON.stringify(root)).toBe(true);
    expect(data(root)).toMatchObject({ root: r.proj, path: '', truncated: false, total: 5 });
    const entries = data(root)['entries'] as Array<{ name: string; kind: string; size: number; mtimeMs: number }>;
    // .git — папка репозитория: скрытые показываем (как в бете)
    expect(entries.map((e) => [e.name, e.kind])).toEqual([['.git', 'dir'], ['src', 'dir'], ['.hidden', 'file'], ['logo.bin', 'file'], ['README.md', 'file']]);
    expect(entries.find((e) => e.name === 'README.md')).toMatchObject({ size: Buffer.byteLength('# Демо\n\nПривет, мир\n') });
    expect(entries.every((e) => e.mtimeMs > 0)).toBe(true);
    const sub = await c.cmd({ type: 'cmd:fs.list', sessionId: sid, path: 'src' });
    expect(data(sub)).toMatchObject({ path: 'src' });
    expect((data(sub)['entries'] as Array<{ name: string; kind: string }>).map((e) => [e.name, e.kind])).toEqual([['inner', 'dir'], ['a.ts', 'file'], ['b.ts', 'file'], ['new.txt', 'file']]);
    // `..` не выше корня — ни явно, ни внутри пути; абсолютный — тоже; форма отказа как в бете
    for (const path of ['..', 'src/..', 'src/inner/../../..', '/etc/passwd']) {
      expect(await c.cmd({ type: 'cmd:fs.list', sessionId: sid, path }), path).toMatchObject({ ok: false, code: 'OUTSIDE_ROOT', message: expect.stringContaining('вне папки сессии') });
    }
    expect(await c.cmd({ type: 'cmd:fs.list', sessionId: sid, path: 'нет' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(await c.cmd({ type: 'cmd:fs.list', sessionId: sid, path: 'README.md' })).toMatchObject({ ok: false, code: 'NOT_A_DIR' });
    expect(hub.server.hub.features()).toContain('panels');
  });

  it('cmd:fs.read: текст целиком с кодировкой, бинарный — без текста, обрезка по maxBytes, папка — NOT_A_FILE, симлинк наружу — OUTSIDE_ROOT', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub);
    const sid = await newSession(r, c);
    const text = await c.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'README.md' });
    expect(text['ok'], JSON.stringify(text)).toBe(true);
    expect(data(text)).toEqual({ path: 'README.md', size: Buffer.byteLength('# Демо\n\nПривет, мир\n'), mtimeMs: expect.any(Number), truncated: false, binary: false, content: '# Демо\n\nПривет, мир\n', encoding: 'utf-8' });
    // бинарный (нулевой байт в первых 8 КБ): binary без текста и без encoding, размер и время — честные
    expect(data(await c.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'logo.bin' }))).toEqual({ path: 'logo.bin', size: 7, mtimeMs: expect.any(Number), truncated: false, binary: true, content: '' });
    const cut = await c.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'src/a.ts', maxBytes: 5 });
    expect(data(cut)).toMatchObject({ path: 'src/a.ts', size: 21, truncated: true, binary: false, content: 'expor' });
    expect(await c.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'src' })).toMatchObject({ ok: false, code: 'NOT_A_FILE' });
    expect(await c.cmd({ type: 'cmd:fs.read', sessionId: sid, path: '../README.md' })).toMatchObject({ ok: false, code: 'OUTSIDE_ROOT' });
    expect(await c.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'nope.txt' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  });

  it('cmd:git.status: ветка, изменённый и новый файл (пути от папки сессии, porcelain); без сессии — SESSION_NOT_FOUND', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub);
    const sid = await newSession(r, c);
    const st = await c.cmd({ type: 'cmd:git.status', sessionId: sid });
    expect(st['ok'], JSON.stringify(st)).toBe(true);
    expect(data(st)).toEqual({ root: r.proj, branch: 'main', files: [{ path: 'src/a.ts', status: 'M', xy: ' M' }, { path: 'src/new.txt', status: '??', xy: '??' }] });
  });

  it('cmd:net.ports: { ports } — слушающие порты машины (хаб и хост стенда в списке), сессия не нужна; cmd:sys.stats: нагрузка и диск cwd сессии и без сессии', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub);
    const sid = await newSession(r, c);
    const ports = await c.cmd({ type: 'cmd:net.ports' });
    expect(ports['ok'], JSON.stringify(ports)).toBe(true);
    expect(Object.keys(data(ports))).toEqual(['ports']);
    const list = data(ports)['ports'] as Array<{ port: number; host: string; process?: string; pid?: number }>;
    const hubPort = Number(new URL(hub.server.url).port);
    const hostPort = Number(new URL(r.url).port);
    expect(list.some((p) => p.port === hubPort && p.host === '127.0.0.1')).toBe(true);
    expect(list.some((p) => p.port === hostPort)).toBe(true);
    expect(list.every((p) => Number.isInteger(p.port) && typeof p.host === 'string' && ['0.0.0.0', '::', '::1', '127.0.0.1'].includes(p.host) || /^127\./.test(p.host))).toBe(true);
    // с сессией — диск её cwd; без сессии — рабочая папка хоста; форма беты
    const withSid = await c.cmd({ type: 'cmd:sys.stats', sessionId: sid });
    expect(withSid['ok'], JSON.stringify(withSid)).toBe(true);
    expect(data(withSid)).toEqual({ load1: expect.any(Number), cores: expect.any(Number), memTotal: expect.any(Number), memFree: expect.any(Number), uptimeSec: expect.any(Number), diskFree: expect.any(Number) });
    const bare = await c.cmd({ type: 'cmd:sys.stats' });
    expect(Object.keys(data(bare)).sort()).toEqual(['cores', 'diskFree', 'load1', 'memFree', 'memTotal', 'uptimeSec']);
    expect(data(bare)['cores']).toBeGreaterThanOrEqual(1);
    expect(data(bare)['memFree']).toBeLessThanOrEqual(data(bare)['memTotal'] as number);
    // порты с шапкой сессии — та же машина (список целиком не сверяем: в параллели тесты открывают и закрывают свои порты)
    const again = data(await c.cmd({ type: 'cmd:net.ports', sessionId: sid }))['ports'] as Array<{ port: number; host: string }>;
    expect(again.some((p) => p.port === hubPort && p.host === '127.0.0.1')).toBe(true);
  });

  it('чужая сессия и сессия без шапки — SESSION_NOT_FOUND (файлы, чтение, git); порты и нагрузка работают и без сессии', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub);
    for (const f of [{ type: 'cmd:fs.list' }, { type: 'cmd:fs.list', sessionId: randomUUID() }, { type: 'cmd:fs.read', sessionId: randomUUID(), path: 'README.md' }, { type: 'cmd:git.status', sessionId: randomUUID() }]) {
      expect(await c.cmd(f), JSON.stringify(f)).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND', message: expect.stringContaining('нет сессии') });
    }
    expect((await c.cmd({ type: 'cmd:net.ports' }))['ok']).toBe(true);
    expect((await c.cmd({ type: 'cmd:sys.stats', sessionId: randomUUID() }))['ok']).toBe(true);
  });

  it('уровень 1 (старое окно): те же команды v1-схем — те же данные и коды, что уровню 2 и бете', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const old = await client(hub, 1);
    const sid = await newSession(r, old);
    const list = await old.cmd({ type: 'cmd:fs.list', sessionId: sid });
    expect(list['ok']).toBe(true);
    expect(data(list)).toMatchObject({ root: r.proj, path: '' });
    expect((data(list)['entries'] as unknown[]).map((e) => (e as { name: string }).name)).toEqual(['.git', 'src', '.hidden', 'logo.bin', 'README.md']);
    expect(data(await old.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'README.md' }))).toMatchObject({ path: 'README.md', binary: false, content: '# Демо\n\nПривет, мир\n', encoding: 'utf-8' });
    expect(await old.cmd({ type: 'cmd:fs.list', sessionId: sid, path: '..' })).toMatchObject({ ok: false, code: 'OUTSIDE_ROOT' });
    expect(await old.cmd({ type: 'cmd:fs.read', sessionId: randomUUID(), path: 'README.md' })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    expect(Array.isArray(data(await old.cmd({ type: 'cmd:net.ports' }))['ports'])).toBe(true);
    expect((await old.cmd({ type: 'cmd:sys.stats' }))['ok']).toBe(true);
    if (hasGit) expect(data(await old.cmd({ type: 'cmd:git.status', sessionId: sid }))).toMatchObject({ branch: 'main', files: [{ path: 'src/a.ts', status: 'M' }, { path: 'src/new.txt', status: '??' }] });
    // уровню 2 — то же самое (сравнение данных целиком)
    const c = await client(hub);
    expect(data(await c.cmd({ type: 'cmd:fs.list', sessionId: sid }))).toEqual(data(list));
  });

  it('panels в ack на hello уровней 1 и 2, когда хост объявил; хост без панелей — нет ни в ack, ни в features(), панели — UNSUPPORTED', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub);
    const hello2 = await c.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} });
    expect((data(hello2)['features'] as string[])).toEqual(expect.arrayContaining(['subscribe', 'session.transfer', 'panels']));
    expect(hub.server.hub.features()).toEqual(expect.arrayContaining(['panels', 'session.transfer']));
    const old = await client(hub, 1);
    const hello1 = await old.cmd({ type: 'cmd:hello', lastSeq: {} });
    // уровень 1 — v1-набор плюс возможности хоста: старое окно незнакомые строки игнорирует
    // delegate (ЭП-2) — делегирование включено по умолчанию: хост объявляет и его; server.settings (22.12) — хост исполняет, уровням 1 и 2
    expect(data(hello1)).toEqual({ features: ['ping', 'delegate-settings', 'server.settings', 'session.transfer', 'panels', 'delegate', 'keys'] }); // keys — ключи пользователя службы объявляет всегда (ЭП-7, Н3)
    // хост без панелей (подставной движок без features): ack и features() без panels
    const token = randomBytes(8).toString('hex');
    const bare = new EngineHost({ port: 0, token, driver: { command: async (): Promise<{ ok: false; code: string; message: string }> => ({ ok: false, code: 'UNSUPPORTED', message: 'стенд без панелей' }) } as EngineDriver });
    const { url } = await bare.listen();
    cleanups.push(async () => { await bare.close(); });
    const hub2 = await hubFor({ dir: r.dir, token, url });
    const c2 = await client(hub2);
    const hello = await c2.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} });
    expect(data(hello)['features']).not.toContain('panels');
    expect(hub2.server.hub.features()).not.toContain('panels');
    const old2 = await client(hub2, 1);
    expect(data(await old2.cmd({ type: 'cmd:hello', lastSeq: {} }))).toEqual({ features: ['ping', 'delegate-settings'] });
    expect(await c2.cmd({ type: 'cmd:fs.list', sessionId: randomUUID() })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
  });

  it('свои источники: порты и показатели — что дали; диск — по cwd сессии, без сессии — diskRoot, нет места — без diskFree; остановка хоста — panels.stop()', async () => {
    const proj = fixture();
    const store = join(dirname(proj), 'store');
    mkdirSync(store);
    const cwds = new Map<string, string>();
    // (сервис знает только зарегистрированные сессии — как тест их заводит)
    const panels = new PanelService({
      sessionCwd: (id) => cwds.get(id) ?? null,
      ports: async () => [{ port: 3000, host: '127.0.0.1', process: 'node', pid: 42 }],
      machine: () => ({ load1: 0.5, cores: 4, memTotal: 1000, memFree: 400, uptimeSec: 7 }),
      freeDisk: (root) => (root === proj ? 123_456 : root === store ? 999 : undefined),
    });
    const stop = vi.fn();
    panels.stop = stop;
    const r = await rig({ panels, driverOpts: { diskRoot: () => store }, proj });
    const hub = await hubFor(r);
    const c = await client(hub);
    const made = await c.cmd({ type: 'cmd:session.new', cwd: proj });
    const sid = String(data(made)['sessionId']);
    cwds.set(sid, proj);
    expect(data(await c.cmd({ type: 'cmd:net.ports' }))).toEqual({ ports: [{ port: 3000, host: '127.0.0.1', process: 'node', pid: 42 }] });
    expect(data(await c.cmd({ type: 'cmd:net.ports', sessionId: sid }))).toEqual({ ports: [{ port: 3000, host: '127.0.0.1', process: 'node', pid: 42 }] });
    expect(data(await c.cmd({ type: 'cmd:sys.stats', sessionId: sid }))).toEqual({ load1: 0.5, cores: 4, memTotal: 1000, memFree: 400, uptimeSec: 7, diskFree: 123_456 });
    expect(data(await c.cmd({ type: 'cmd:sys.stats' }))).toEqual({ load1: 0.5, cores: 4, memTotal: 1000, memFree: 400, uptimeSec: 7, diskFree: 999 });
    // cwd сессии панелям неизвестен (внедрённый сервис знает только зарегистрированные) — сессии нет
    expect(await c.cmd({ type: 'cmd:fs.list', sessionId: randomUUID() })).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    await r.host.close();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('устройство с правом read: файлы, git, порты, нагрузка читаются; без права read — UNAUTHORIZED { right: read }', async () => {
    const devices = new DeviceRegistry(new MemoryDeviceStore());
    await devices.load();
    const r = await rig();
    const hub = await hubFor(r, { devices });
    const phone = await device(devices, ['read']);
    const reader = await Peer.open(hub.server.url, VIA);
    cleanups.push(async () => { reader.close(); });
    const hello = await reader.authHello(phone.keys, phone.id);
    expect(hello).toMatchObject({ ok: true, data: { device: { rights: ['read'] }, features: expect.arrayContaining(['panels']) } });
    // сессию заводит локальный клиент (создание — право write), читатель её только смотрит
    const c = await client(hub);
    const sid = await newSession(r, c);
    expect(data(await reader.cmd({ type: 'cmd:fs.list', sessionId: sid }))).toMatchObject({ root: r.proj, path: '' });
    expect((await reader.cmd({ type: 'cmd:fs.read', sessionId: sid, path: 'README.md' }))['ok']).toBe(true);
    expect((await reader.cmd({ type: 'cmd:git.status', sessionId: sid }))['ok']).toBe(true);
    expect(Array.isArray(data(await reader.cmd({ type: 'cmd:net.ports' }))['ports'])).toBe(true);
    expect((await reader.cmd({ type: 'cmd:sys.stats' }))['ok']).toBe(true);
    // устройство только с правом write: чтение панелей — не его
    const writer = await device(devices, ['write'], 'Пульт');
    const w = await Peer.open(hub.server.url, VIA);
    cleanups.push(async () => { w.close(); });
    expect((await w.authHello(writer.keys, writer.id))['ok']).toBe(true);
    for (const f of [{ type: 'cmd:fs.list', sessionId: sid }, { type: 'cmd:fs.read', sessionId: sid, path: 'README.md' }, { type: 'cmd:git.status', sessionId: sid }, { type: 'cmd:net.ports' }, { type: 'cmd:sys.stats' }]) {
      expect(await w.cmd(f), JSON.stringify(f)).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'read', command: f['type'] } });
    }
  });
});
