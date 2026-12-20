// Реестр хоста на диске: файл (снимок, коалесценция, битый файл) и рестарт хоста — сессии возвращаются
// остывшими, wake возрождает по claudeSessionId из реестра.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import { echo, fakeQuery, newIo, sleep, TestClient, until, type FakeIo } from './testkit.js';
import { startEngineHost, type EngineHost, type SessionSeed } from './index.js';
import { FileSeedStore, normalizeSeed } from './registry.js';

const it = (name: string, fn: () => Promise<void> | void) => itRaw(name, fn, 25_000);
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'engine-registry-')); dirs.push(d); return d; };

const seed = (id: string, extra: Partial<SessionSeed> = {}): SessionSeed => ({ id, cwd: '/proj', ...extra });
const id1 = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222-2222-4222-8222-222222222222';

describe('FileSeedStore', () => {
  it('запись реестра → сведения сессии: чужие поля отбрасываются, без id (uuid) и папки — не сессия', () => {
    expect(normalizeSeed({ id: id1, cwd: '/p', name: 'Имя', model: 'm', effort: 'high', ultracode: true, compactWindow: 400_000, claudeSessionId: 'c-1', junk: 1, profile: 5 })).toEqual({
      id: id1, cwd: '/p', name: 'Имя', claudeSessionId: 'c-1', model: 'm', effort: 'high', ultracode: true, compactWindow: 400_000,
    });
    // воркер делегирования (ЭП-1): родитель, инструмент и право править переживают рестарт; родитель не uuid — отброшен
    expect(normalizeSeed({ id: id1, cwd: '/p', parentSessionId: id2, agentOf: 'delegate_to_agent', editable: true })).toEqual({ id: id1, cwd: '/p', parentSessionId: id2, agentOf: 'delegate_to_agent', editable: true });
    expect(normalizeSeed({ id: id1, cwd: '/p', parentSessionId: 'мимо', editable: 'yes' })).toEqual({ id: id1, cwd: '/p' });
    expect(normalizeSeed({ id: 'не-uuid', cwd: '/p' })).toBeNull();
    expect(normalizeSeed({ id: id1 })).toBeNull();
    expect(normalizeSeed(null)).toBeNull();
  });

  it('снимок пишется сразу и читается назад: файл 0600, без временных; нет файла и битый файл — пусто, битый не трогается', async () => {
    const dir = tmp();
    const file = join(dir, 'sub', 'sessions.json');
    const store = new FileSeedStore(file, 0);
    expect(store.load()).toEqual([]);
    store.save([seed(id1, { name: 'A', claudeSessionId: 'c-1' }), seed(id2, { model: 'm', effort: 'max' })]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, sessions: [{ id: id1, cwd: '/proj', name: 'A', claudeSessionId: 'c-1' }, { id: id2, cwd: '/proj', model: 'm', effort: 'max' }] });
    expect(new FileSeedStore(file).load()).toEqual([seed(id1, { name: 'A', claudeSessionId: 'c-1' }), seed(id2, { model: 'm', effort: 'max' })]);
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(dir, 'sub')).filter((f) => f.includes('.tmp'))).toEqual([]);
    // файл — копия: поменяли снимок после save — на диске прежний
    const later = [seed(id2)];
    store.save(later);
    later.push(seed(id1));
    expect(new FileSeedStore(file).load().map((s) => s.id)).toEqual([id2]);
    // пустой список — тоже снимок
    store.save([]);
    expect(new FileSeedStore(file).load()).toEqual([]);
    // битый и не той формы — пусто, файл на месте до первого сохранения
    const logs: string[] = [];
    writeFileSync(file, '{{{');
    expect(new FileSeedStore(file, 0, (l) => logs.push(l)).load()).toEqual([]);
    writeFileSync(file, JSON.stringify({ version: 2, sessions: [] }));
    expect(new FileSeedStore(file, 0, (l) => logs.push(l)).load()).toEqual([]);
    writeFileSync(file, JSON.stringify({ version: 1, sessions: [{ id: 'x' }, 5] }));
    expect(new FileSeedStore(file).load()).toEqual([]);
    expect(logs).toHaveLength(2);
    expect(readFileSync(file, 'utf8')).toContain('"version":1');
    expect(existsSync(join(dir, 'нет.json'))).toBe(false);
    expect(new FileSeedStore(join(dir, 'нет.json')).load()).toEqual([]);
  });

  it('коалесценция: записи в окне сливаются в одну и последнюю; flush — сразу', async () => {
    const file = join(tmp(), 'sessions.json');
    const store = new FileSeedStore(file, 80);
    store.save([seed(id1)]);
    store.save([seed(id1), seed(id2)]);
    expect(existsSync(file)).toBe(false);
    await sleep(200);
    expect(new FileSeedStore(file).load().map((s) => s.id)).toEqual([id1, id2]);
    const slow = new FileSeedStore(file, 60_000);
    slow.save([]);
    slow.flush();
    expect(existsSync(file)).toBe(true);
    expect(new FileSeedStore(file).load()).toEqual([]);
    slow.save([seed(id2)]);
    slow.flush();
    slow.flush();
    expect(new FileSeedStore(file).load().map((s) => s.id)).toEqual([id2]);
  });
});

describe('реестр хоста: рестарт хоста', () => {
  it('сессии возвращаются остывшими; wake возрождает по claudeSessionId из реестра; удалённая не возвращается', async () => {
    const dir = tmp();
    const token = randomBytes(8).toString('hex');
    const store = new FileSeedStore(join(dir, 'sessions.json'), 0);
    const made: Array<{ resume: boolean; seed: SessionSeed }> = [];
    const make = (resume: boolean) => (seed: SessionSeed) => {
      made.push({ resume, seed: { ...seed } });
      const io = newIo();
      return fakeQuery(io, (x) => echo(x, { nativeId: 'claude-7' }));
    };
    const hosts: EngineHost[] = [];
    const hubs: HubWithHost[] = [];
    const clients: TestClient[] = [];
    const start = async () => {
      const started = await startEngineHost({ port: 0, token, driver: { factory: make(false), resumeFactory: make(true), store } });
      hosts.push(started.host);
      return started;
    };
    const hubUp = async (url: string) => {
      const h = await startHub({ port: 0, feedsDir: dir, version: '0.0.0-test', engine: { url, token } });
      hubs.push(h);
      return h;
    };
    try {
      const first = await start();
      expect(first.driver.load()).toBe(0);
      let hub = await hubUp(first.url);
      let c = await TestClient.open(hub.server.url);
      clients.push(c);
      await c.hello();
      const sid = String(((await c.cmd({ type: 'cmd:session.new', cwd: dir, model: 'claude-fake', name: 'Рестарт' }))['data'] as { sessionId: string }).sessionId);
      await until('в реестре на диске', () => store.load().some((s) => s.id === sid));
      expect(store.load()[0]).toMatchObject({ id: sid, cwd: dir, model: 'claude-fake', name: 'Рестарт' });
      await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
      await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'раз' });
      await until('ход', () => c.of('event:turn.result').length === 1);
      await until('claudeSessionId в реестре', () => store.load().some((s) => s.id === sid && s.claudeSessionId === 'claude-7'));
      // рестарт хоста: тот же реестр — сессия остывшая, без процесса
      await hub.server.close();
      await first.host.close();
      expect(made).toHaveLength(1);
      const second = await start();
      expect(second.driver.load()).toBe(1);
      expect(made).toHaveLength(1);
      hub = await hubUp(second.url);
      c = await TestClient.open(hub.server.url);
      clients.push(c);
      await c.hello();
      expect(hub.registry.summary(sid)).toMatchObject({ id: sid, name: 'Рестарт', state: 'dead', model: 'claude-fake' });
      const woken = await c.cmd({ type: 'cmd:session.wake', sessionId: sid });
      expect((woken['data'] as { result: string }).result).toBe('woken');
      await until('возобновлена', () => hub.registry.summary(sid)?.state === 'idle');
      expect(made[1]).toMatchObject({ resume: true, seed: expect.objectContaining({ id: sid, claudeSessionId: 'claude-7', cwd: dir }) });
      await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
      await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'два' });
      await until('ответ после рестарта', () => c.items('turn').length === 1);
      expect((await c.cmd({ type: 'cmd:session.delete', sessionId: sid }))['ok']).toBe(true);
      await until('удалена из реестра на диске', () => store.load().length === 0);
      await second.host.close();
      const third = await start();
      expect(third.driver.load()).toBe(0);
    } finally {
      for (const c of clients) c.close();
      for (const h of hubs) await h.server.close().catch(() => undefined);
      for (const h of hosts) await h.close().catch(() => undefined);
    }
  });
});
