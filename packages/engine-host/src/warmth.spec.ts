// Теплота по памяти: кого гасить при нехватке (порядок, пороги N и M), сколько памяти освобождать, вес сессии по
// реестру CLI, и в хосте — гаснет только спокойная, занятая работает дальше.
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import { evictUntilFree, pickForEviction, pidOfSession, rssOfPid, type WarmthCandidate } from './index.js';
import { startEngineHost, type EngineHost } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until, type FakeIo } from './testkit.js';

const it = (name: string, fn: () => Promise<void> | void) => itRaw(name, fn, 60_000);
const dirs: string[] = [];
afterEach(async () => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const MB = 1024 * 1024;
const c = (id: string, idleForMs: number, weightBytes?: number): WarmthCandidate => ({ id, idleForMs, ...(weightBytes !== undefined ? { weightBytes } : {}) });

describe('теплота по памяти: кого гасить', () => {
  it('простой меньше N — не кандидат; легче M (когда вес известен) — не кандидат; неизвестный вес — кандидат', () => {
    const o = { idleMs: 10 * 60_000, minWeightBytes: 500 * MB };
    expect(pickForEviction([c('свежая', 60_000, 900 * MB)], o)).toEqual([]);
    expect(pickForEviction([c('лёгкая', 20 * 60_000, 200 * MB)], o)).toEqual([]);
    expect(pickForEviction([c('тяжёлая', 20 * 60_000, 600 * MB), c('без веса', 11 * 60_000)], o)).toEqual(['тяжёлая', 'без веса']);
    expect(pickForEviction([c('лёгкая', 20 * 60_000, 200 * MB)], { idleMs: 1, minWeightBytes: undefined })).toEqual(['лёгкая']);
  });

  it('порядок: тяжелее — первым, при равном весе — кто дольше простаивает; неизвестный вес — за взвешенными, по давности', () => {
    const o = { idleMs: 0 };
    expect(pickForEviction([c('a', 5, 300), c('b', 9, 900), c('c', 7, 300), c('x', 20), c('y', 30)], o)).toEqual(['b', 'c', 'a', 'y', 'x']);
  });

  it('гасим по одному, пока свободно меньше порога; список пересобирается (погашенная больше не кандидат); память хватило — никого', async () => {
    const live = new Map([['a', c('a', 10, 900)], ['b', c('b', 10, 300)]]);
    const stopped: string[] = [];
    const mem = { free: 100 };
    const evicted = await evictUntilFree(() => [...live.values()], { idleMs: 0, minFreeBytes: 500, freeMem: () => mem.free, weightOf: () => undefined },
      async (id) => { stopped.push(id); live.delete(id); if (id === 'b') mem.free = 900; });
    expect(evicted).toEqual(['a', 'b']);
    expect(stopped).toEqual(['a', 'b']);
    mem.free = 1000;
    expect(await evictUntilFree(() => [c('z', 1)], { idleMs: 0, minFreeBytes: 500, freeMem: () => mem.free, weightOf: () => undefined }, async () => { throw new Error('не должны были'); })).toEqual([]);
    // гасить некого — выходим без ошибки
    mem.free = 0;
    expect(await evictUntilFree(() => [], { idleMs: 0, minFreeBytes: 500, freeMem: () => mem.free, weightOf: () => undefined }, async () => undefined)).toEqual([]);
  });
});

describe('вес сессии', () => {
  it('pid — по claudeSessionId из реестра CLI (<configDir>/sessions/<pid>.json); RSS — из /proc; не Linux — undefined', () => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-weight-')); dirs.push(dir);
    mkdirSync(join(dir, 'sessions'));
    writeFileSync(join(dir, 'sessions', `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'claude-42' }));
    writeFileSync(join(dir, 'sessions', '999999.json'), '{{{');
    writeFileSync(join(dir, 'sessions', '123.abc.key'), 'x');
    expect(pidOfSession('claude-42', dir)).toBe(process.pid);
    expect(pidOfSession('нет', dir)).toBeUndefined();
    expect(pidOfSession(undefined, dir)).toBeUndefined();
    expect(pidOfSession('claude-42', join(dir, 'нет-такой'))).toBeUndefined();
    const rss = rssOfPid(process.pid);
    if (process.platform === 'linux') expect(rss).toBeGreaterThan(1024 * 1024); // собственный процесс
    expect(rssOfPid(process.pid, 'win32')).toBeUndefined();
    expect(rssOfPid(999_999_999)).toBeUndefined();
  });
});

describe('теплота в хосте', () => {
  it('памяти не хватает: гаснет тяжёлая спокойная, лёгкая остаётся; занятая не гаснет; памяти хватило — больше никого', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'engine-warmth-')); dirs.push(dir);
    const token = randomBytes(8).toString('hex');
    const ios: FakeIo[] = [];
    let next: { steps: number; stepMs: number } = { steps: 1, stepMs: 5 };
    let heavy = '';
    let busy = '';
    // N сначала велико (пока сессии поднимаются, никого не гасим), после готовности уменьшаем — так исход не зависит
    // от того, сколько на медленном CI занимает подъём: иначе тяжёлая гаснет раньше, чем лёгкая станет готова
    const warmth = { idleMs: 3_600_000, minFreeBytes: 1000, checkMs: 30, minWeightBytes: 400 * MB, freeMem: () => 500, weightOf: (x: { id: string }) => (x.id === light ? 100 * MB : 900 * MB) };
    const { host, url } = await startEngineHost({
      port: 0, token,
      driver: {
        factory: () => { const io = newIo(); ios.push(io); const o = next; return fakeQuery(io, (x) => echo(x, o)); },
        // памяти «не хватает», пока тяжёлая жива; вес: тяжёлая и занятая — 900 МБ, лёгкая — 100 МБ (легче M = 400 МБ)
        warmth: Object.assign(warmth, { freeMem: () => (host.session(heavy)?.summary.state === 'dead' ? 5000 : 500) }),
      },
    });
    let light = '';
    const hub: HubWithHost = await startHub({ port: 0, feedsDir: dir, version: 't', engine: { url, token } });
    const client = await TestClient.open(hub.server.url);
    await client.hello();
    try {
      const mk = async (f: Record<string, unknown>) => String(((await client.cmd({ type: 'cmd:session.new', cwd: dir, model: 'm', ...f }))['data'] as { sessionId: string }).sessionId);
      next = { steps: 1, stepMs: 5 };
      heavy = await mk({ name: 'тяжёлая спокойная' });
      light = await mk({ name: 'лёгкая' });
      await until('обе готовы', () => host.session(heavy)?.summary.state === 'idle' && host.session(light)?.summary.state === 'idle', 20_000);
      next = { steps: 4000, stepMs: 15 };
      busy = await mk({ name: 'занятая' });
      await client.cmd({ type: 'cmd:session.subscribe', sessionId: busy });
      await client.cmd({ type: 'cmd:message.send', sessionId: busy, text: 'долгий ход' });
      await until('занятая работает', () => host.session(busy)?.summary.state === 'working', 20_000);
      warmth.idleMs = 400; // теперь простой считается от момента готовости — тяжёлая гаснет через ~0,4 с
      await until('тяжёлая погашена', () => host.session(heavy)?.summary.state === 'dead', 20_000);
      await new Promise((r) => setTimeout(r, 150));
      expect(host.session(light)?.summary.state).toBe('idle'); // легче M — не кандидат, хотя простаивает так же
      expect(host.session(busy)?.summary.state).toBe('working'); // занятая — никогда
      expect(ios[0]!.closed).toBe(1);
      expect(host.session(heavy)?.summary.state).toBe('dead');
    } finally {
      client.close();
      await hub.server.close();
      await host.close();
    }
  });
});
