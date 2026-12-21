// Пул тёплых процессов в драйвере (ЭП-6) — на настоящих сокетах (хост + хаб + клиент) с подставной фабрикой движка и
// подставным пулом (PoolLike): сессия взяла тёплый слот (take при session.new, холодная фабрика не звалась), пул пуст —
// холодно, POOL_SIZE=0 (пула нет) — холодно и в hello/статусе поля pool нет, pool {warm, target} — в ack hello и
// cmd:sys.stats, изменение warm — записью host.pool (новый hello видит свежее), profile.update/add/remove → reset,
// делегирующий родитель и воркер без ветки — холодно, wake (resume) — холодно, остановка хоста гасит пул.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import { ProfileEnvs, ProfileService, ProfileStore, startEngineHost, type EngineHost, type EngineQueryFactory, type PoolLike, type SessionDriver, type SessionDriverOptions, type SessionSeed } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until, type FakeIo } from './testkit.js';

const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 25_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

/** Подставной пул: take пишет книгу учёта и отдаёт подставной запрос, пока есть тёплые; warm/target — как скажет тест. */
class FakePool implements PoolLike {
  warm: number;
  readonly target: number;
  stopped = false;
  readonly takes: Array<{ seed: SessionSeed }> = [];
  readonly resets: Array<string | undefined> = [];
  readonly listeners = new Set<() => void>();
  /** каждый подставной запрос: с какими сведениями поднимался */
  readonly ios: FakeIo[] = [];
  constructor(warm = 1, readonly targetOverride?: number) { this.warm = warm; this.target = targetOverride ?? warm; }
  take(seed: SessionSeed): EngineQueryFactory | null {
    this.takes.push({ seed: { ...seed } });
    if (this.warm === 0) return null;
    this.warm--;
    const io = newIo();
    this.ios.push(io);
    setTimeout(() => this.changed(), 0);
    return fakeQuery(io, (x) => echo(x, { nativeId: 'warm-native' }));
  }
  reset(profile: string | undefined): void { this.resets.push(profile); this.changed(); }
  watch(fn: () => void): void { this.listeners.add(fn); }
  changed(): void { for (const fn of [...this.listeners]) fn(); }
  stop(): void { this.stopped = true; this.warm = 0; this.changed(); }
}

interface Made { seed: SessionSeed; resume: boolean }
interface Rig {
  dir: string; token: string; url: string; host: EngineHost; driver: SessionDriver;
  /** холодные запуски (фабрика и resumeFactory) */
  made: Made[];
  pool: FakePool | null;
  opts: SessionDriverOptions;
}

async function rig(o: { pool?: FakePool; delegateOff?: boolean; accounts?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'engine-pool-'));
  const token = randomBytes(8).toString('hex');
  const made: Made[] = [];
  const cold = (resume: boolean) => (seed: SessionSeed) => {
    made.push({ seed: { ...seed }, resume });
    return fakeQuery(newIo(), (x) => echo(x, { nativeId: 'cold-native' }));
  };
  let accounts: ProfileService | undefined;
  if (o.accounts) {
    const store = new ProfileStore({ registryFile: join(dir, 'profiles.json') });
    const envs = new ProfileEnvs({ registryFile: join(dir, 'profiles.json'), dir: store.dir });
    accounts = new ProfileService({
      store, envs, dataDir: dir, sharedConfigDir: dir, baseEnv: { PATH: process.env['PATH'] ?? '', HOME: dir, ANTHROPIC_API_KEY: 'service-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' },
      checkKey: async () => ({ ok: true, ms: 1 }), modelsFetcher: async () => ({ models: [{ id: 'm1', label: 'M' }], from: 'provider' as const }),
    });
  }
  const opts: SessionDriverOptions = {
    factory: cold(false), resumeFactory: cold(true),
    ...(o.pool ? { pool: o.pool } : {}),
    ...(o.delegateOff ? { delegate: { env: { PERIMETER_DELEGATE: '0' } } } : {}),
    ...(accounts ? { accounts } : {}),
  };
  const started = await startEngineHost({ port: 0, token, driver: opts });
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже */ } rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { dir, token, ...started, made, pool: o.pool ?? null, opts };
}

async function hubFor(r: Rig): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: r.dir, version: '0.0.0-test', engine: { url: r.url, token: r.token } });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже */ } });
  // клиент не должен опередить канал хаб→хост: host.attach (с pool) должен дойти до первого hello
  await until('канал хаб→хост', () => started.link.connected);
  return started;
}

type HelloClient = TestClient & { helloAck: Record<string, unknown> };
async function client(url: string): Promise<HelloClient> {
  const c = await TestClient.open(url);
  const hello = await c.hello();
  cleanups.push(async () => { c.close(); });
  return Object.assign(c, { helloAck: hello }) as HelloClient;
}

async function newSession(c: TestClient, r: Rig, f: Record<string, unknown> = {}): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.dir, model: 'claude-fake', ...f });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  return String((reply['data'] as { sessionId: string }).sessionId);
}

const data = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] ?? {}) as Record<string, unknown>;

describe('пул тёплых процессов в драйвере (ЭП-6)', () => {
  it('пула нет (PERIMETER_POOL_SIZE=0): новая сессия — холодная фабрика; в ack hello и cmd:sys.stats поля pool нет', async () => {
    const r = await rig({ delegateOff: true });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    expect(data(c.helloAck)['pool']).toBeUndefined();
    const sid = await newSession(c, r);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    expect(r.made).toHaveLength(1);
    const stats = await c.cmd({ type: 'cmd:sys.stats' });
    expect(stats['ok']).toBe(true);
    expect(data(stats)['pool']).toBeUndefined();
  });

  it('тёплый слот: session.new → take(seed), холодная фабрика не звалась, сессия готова; pool {warm, target} — в ack hello и cmd:sys.stats', async () => {
    const pool = new FakePool(1, 1);
    const r = await rig({ pool, delegateOff: true });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    // host.attach понёс сводку до первого клиента
    expect(data(c.helloAck)['pool']).toEqual({ warm: 1, target: 1 });
    const sid = await newSession(c, r, { name: 'Тёплая' });
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    expect(pool.takes).toHaveLength(1);
    expect(pool.takes[0]!.seed).toMatchObject({ id: sid, name: 'Тёплая', cwd: r.dir, model: 'claude-fake' });
    expect(r.made).toHaveLength(0); // холодная фабрика не звалась
    expect(pool.ios).toHaveLength(1);
    // слот забран — пул дозаправится (подставной не дозаправляет): warm 0 из 1
    await until('host.pool дошёл хабу', async () => { const again = await TestClient.open(hub.server.url); try { const h = await again.hello(); return JSON.stringify(data(h)['pool']) === JSON.stringify({ warm: 0, target: 1 }); } finally { again.close(); } });
    const stats = await c.cmd({ type: 'cmd:sys.stats', sessionId: sid });
    expect(data(stats)['pool']).toEqual({ warm: 0, target: 1 });
    expect(Object.keys(data(stats)).sort()).toEqual(['cores', 'diskFree', 'load1', 'memFree', 'memTotal', 'pool', 'uptimeSec']);
    // реплика — в тёплый процесс, ответ — клиенту
    await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' });
    await until('итог хода', () => c.of('event:turn.result').length === 1);
    expect(pool.ios[0]!.received).toHaveLength(1);
    expect(r.made).toHaveLength(0);
  });

  it('пул опустел: take вернул null — сессия холодной фабрикой (книга take ведётся)', async () => {
    const pool = new FakePool(0, 1);
    const r = await rig({ pool, delegateOff: true });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const sid = await newSession(c, r);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    expect(pool.takes).toHaveLength(1);
    expect(r.made).toHaveLength(1);
  });

  it('изменение warm — записью host.pool: новый клиент видит в ack hello свежее', async () => {
    const pool = new FakePool(0, 2);
    const r = await rig({ pool, delegateOff: true });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    expect(data(c.helloAck)['pool']).toEqual({ warm: 0, target: 2 });
    pool.warm = 2;
    pool.changed();
    await until('хаб узнал', async () => { const q = await TestClient.open(hub.server.url); try { const h = await q.hello(); return JSON.stringify(data(h)['pool']) === JSON.stringify({ warm: 2, target: 2 }); } finally { q.close(); } });
    expect(data(await c.cmd({ type: 'cmd:sys.stats' }))['pool']).toEqual({ warm: 2, target: 2 });
    c.close();
    const c1 = await TestClient.open(hub.server.url);
    cleanups.push(async () => { c1.close(); });
    await c1.cmd({ type: 'cmd:hello', lastSeq: {} }); // уровень 1: pool — в event:hello
    expect(c1.of('event:hello')[0]!['pool']).toEqual({ warm: 2, target: 2 });
  });

  it('делегирующий родитель — холодно (in-process MCP на тёплом слоте не переустанавливается); воркер без ветки (read-only) — холодно', async () => {
    const pool = new FakePool(3, 3);
    const r = await rig({ pool });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const parent = await newSession(c, r);
    await until('готова', () => hub.registry.summary(parent)?.state === 'idle');
    expect(pool.takes).toHaveLength(0);
    expect(r.made).toHaveLength(1);
    const worker = await newSession(c, r, { parentSessionId: parent, agentOf: 'delegate_to_agent' });
    await until('воркер готов', () => hub.registry.summary(worker)?.state === 'idle');
    expect(pool.takes).toHaveLength(0);
    expect(r.made).toHaveLength(2);
  });

  it('возобновление остывшей с историей (wake → resume) — холодно resumeFactory, слот не забирает; остывшая без claudeSessionId — тёплый слот допустим', async () => {
    const pool = new FakePool(2, 2);
    const r = await rig({ pool, delegateOff: true });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const sid = await newSession(c, r);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ход' });
    await until('итог (init принёс claudeSessionId)', () => c.of('event:turn.result').length === 1 && r.driver.seeds()[0]?.claudeSessionId === 'warm-native');
    expect(pool.takes).toHaveLength(1);
    await c.cmd({ type: 'cmd:session.stop', sessionId: sid });
    await until('dead', () => hub.registry.summary(sid)?.state === 'dead');
    const woken = await c.cmd({ type: 'cmd:session.wake', sessionId: sid });
    expect(data(woken)['result']).toBe('woken');
    await until('снова готова', () => hub.registry.summary(sid)?.state === 'idle');
    expect(r.made).toHaveLength(1); // resume — холодной resumeFactory
    expect(r.made[0]).toMatchObject({ seed: { id: sid, claudeSessionId: 'warm-native' }, resume: true });
    expect(pool.takes).toHaveLength(1);
    // остывшая без родного id (процесс умер до init): возрождается как новая — тёплый слот уместен
    const bare = randomUUID();
    r.driver.restore([{ id: bare, cwd: r.dir }]);
    await until('в реестре хаба', () => hub.registry.summary(bare)?.state === 'dead');
    expect(data(await c.cmd({ type: 'cmd:session.wake', sessionId: bare }))['result']).toBe('woken');
    await until('готова', () => hub.registry.summary(bare)?.state === 'idle');
    expect(pool.takes).toHaveLength(2);
    expect(r.made).toHaveLength(1);
  });

  it('profile.update (tasks/nativeAgents, ключ) → reset профиля; profile.add → reset; profile.remove → reset', async () => {
    const pool = new FakePool(1, 1);
    const r = await rig({ pool, delegateOff: true, accounts: true });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const add = await c.cmd({ type: 'cmd:profile.add', name: 'yan', displayName: 'Ян', template: 'anthropic', apiKey: 'good-key-123' });
    expect(add['ok'], JSON.stringify(add)).toBe(true);
    expect(pool.resets).toEqual(['yan']); // новый аккаунт — завести слот (если PERIMETER_POOL_PROFILES покрывает)
    const up = await c.cmd({ type: 'cmd:profile.update', profile: 'yan', tasks: false });
    expect(up['ok'], JSON.stringify(up)).toBe(true);
    expect(pool.resets).toEqual(['yan', 'yan']);
    await c.cmd({ type: 'cmd:profile.update', profile: 'yan', displayName: 'Ян 2' });
    expect(pool.resets).toEqual(['yan', 'yan']); // имя — не env и не инструменты: слот жив
    await c.cmd({ type: 'cmd:profile.update', profile: 'yan', apiKey: 'good-key-456' });
    expect(pool.resets).toEqual(['yan', 'yan', 'yan']);
    await c.cmd({ type: 'cmd:profile.update', profile: 'yan', nativeAgents: true });
    expect(pool.resets).toEqual(['yan', 'yan', 'yan', 'yan']);
    const rm = await c.cmd({ type: 'cmd:profile.remove', profile: 'yan' });
    expect(rm['ok'], JSON.stringify(rm)).toBe(true);
    expect(pool.resets).toEqual(['yan', 'yan', 'yan', 'yan', 'yan']);
  });

  it('остановка хоста гасит пул (stop)', async () => {
    const pool = new FakePool(1, 1);
    const r = await rig({ pool, delegateOff: true });
    await hubFor(r);
    expect(pool.stopped).toBe(false);
    await r.host.close();
    expect(pool.stopped).toBe(true);
  });
});
