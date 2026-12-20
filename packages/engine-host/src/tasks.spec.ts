// Задачи сессии (этап 3, Э3-7b): Claude-сессии хоста поднимаются с TaskCreate/TaskUpdate/TaskList/TaskGet в allowedTools
// (копия правила беты), PERIMETER_TASKS=0 — без них. Подставная фабрика (testkit.ts) проходит путь host-main.ts · launch
// с настоящим драйвером, хостом и хабом на сокетах: новая сессия и возрождение по resume видят allowedTools; выключено — нет.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import type { SdkSessionOptions } from '@perimeter/engine';
import { claudeLaunch, startEngineHost, TASK_TOOLS, taskTools, type EngineHost, type SessionDriver, type SessionSeed } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until, type FakeIo } from './testkit.js';

const cleanups: Array<() => Promise<void>> = [];
// ходы на таймерах и сокетах: запас против медленного CI (Windows)
const it = (name: string, fn: () => Promise<void> | void) => itRaw(name, fn, 25_000);
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); }, 15_000);

describe('taskTools: инструменты списка задач в Options фабрики Claude', () => {
  it('по умолчанию — allowedTools с TaskCreate/TaskUpdate/TaskList/TaskGet (та же константа, что в бете); PERIMETER_TASKS=0 — пусто, иное значение — включено', () => {
    expect([...TASK_TOOLS]).toEqual(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
    expect(taskTools({})).toEqual({ allowedTools: ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'] });
    expect(taskTools({ PERIMETER_TASKS: '0' })).toEqual({});
    expect(taskTools({ PERIMETER_TASKS: '0', OTHER: 'x' })).toEqual({});
    expect(taskTools({ PERIMETER_TASKS: '1' })).toEqual({ allowedTools: [...TASK_TOOLS] });
    expect(taskTools({ PERIMETER_TASKS: '' })).toEqual({ allowedTools: [...TASK_TOOLS] });
    // список — копия: правка не меняет константу
    taskTools({})['allowedTools']!.push('X');
    expect([...TASK_TOOLS]).toEqual(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
  });
});

describe('claudeLaunch: как host-main поднимает Claude Code сессии', () => {
  const deps = { envOf: (seed: SessionSeed) => ({ ACCOUNT: 'a', PROFILE: seed.profile ?? 'base' }), env: {} as Record<string, string | undefined> };

  it('новая сессия: папка, модель, режим, усилие, окно, окружение аккаунта и allowedTools с инструментами задач; resume — только у возрождения с claudeSessionId', () => {
    const launch = claudeLaunch(deps);
    const fresh = launch({ id: 's1', cwd: '/proj', model: 'glm-5.4', permissionMode: 'auto', effort: 'high', compactWindow: 200_000, profile: 'zai' }, false);
    expect(fresh).toEqual({
      cwd: '/proj', model: 'glm-5.4', permissionMode: 'auto', effort: 'high', window: 200_000,
      env: { ACCOUNT: 'a', PROFILE: 'zai' }, allowedTools: ['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet'],
    });
    // возрождение остывшей — resume по настоящему id сессии Claude, инструменты те же
    const resumed = launch({ id: 's1', cwd: '/proj', claudeSessionId: 'native-42' }, true);
    expect(resumed).toEqual({ cwd: '/proj', resume: 'native-42', env: { ACCOUNT: 'a', PROFILE: 'base' }, allowedTools: [...TASK_TOOLS] });
    // новая сессия не резюмируется, даже если seed уже знает прошлый id
    expect('resume' in launch({ id: 's1', cwd: '/proj', claudeSessionId: 'native-42' }, false)).toBe(false);
    // без модели и режима — полей нет (Claude Code решает сам)
    expect(Object.keys(launch({ id: 's2', cwd: '/proj' }, false)).sort()).toEqual(['allowedTools', 'cwd', 'env']);
  });

  it('делегирование (ЭП-1): третий аргумент launch — mcpServers родителю и readonly воркеру без ветки попадают в Options фабрики; без extra — полей нет', () => {
    const launch = claudeLaunch(deps);
    const server = { type: 'sdk' as const, name: 'perimeter', instance: {} };
    const parent = launch({ id: 's1', cwd: '/proj' }, false, { mcpServers: { perimeter: server as never } });
    expect(parent.mcpServers).toEqual({ perimeter: server });
    expect('readonly' in parent).toBe(false);
    const worker = launch({ id: 's2', cwd: '/proj', parentSessionId: 's1', claudeSessionId: 'n' }, true, { readonly: true });
    expect(worker).toMatchObject({ readonly: true, resume: 'n' });
    expect('mcpServers' in worker).toBe(false);
    expect(launch({ id: 's3', cwd: '/proj' }, false, {})).toEqual({ cwd: '/proj', env: { ACCOUNT: 'a', PROFILE: 'base' }, allowedTools: [...TASK_TOOLS] });
    expect(launch({ id: 's4', cwd: '/proj' }, false, undefined)).toEqual({ cwd: '/proj', env: { ACCOUNT: 'a', PROFILE: 'base' }, allowedTools: [...TASK_TOOLS] });
  });

  it('PERIMETER_TASKS=0 в окружении хоста — Claude-сессии без инструментов задач (новые и возрождённые)', () => {
    const launch = claudeLaunch({ ...deps, env: { PERIMETER_TASKS: '0' } });
    expect(launch({ id: 's1', cwd: '/proj' }, false)).toEqual({ cwd: '/proj', env: { ACCOUNT: 'a', PROFILE: 'base' } });
    expect('allowedTools' in launch({ id: 's1', cwd: '/proj', claudeSessionId: 'n' }, true)).toBe(false);
  });
});

describe('хост с задачами: подставная фабрика видит allowedTools у Claude-сессии', () => {
  interface Made { seed: SessionSeed; resume: boolean; opts: SdkSessionOptions }
  interface Rig { dir: string; token: string; url: string; host: EngineHost; driver: SessionDriver; made: Made[]; ios: FakeIo[]; hub: HubWithHost; client: TestClient }
  async function rig(env: Record<string, string | undefined>): Promise<Rig> {
    const dir = mkdtempSync(join(tmpdir(), 'engine-host-tasks-'));
    const token = randomBytes(8).toString('hex');
    const made: Made[] = [];
    const launch = claudeLaunch({ envOf: () => ({}), env });
    const ios: FakeIo[] = [];
    const started = await startEngineHost({
      port: 0, token,
      driver: {
        factory: (seed) => { const opts = launch(seed, false); made.push({ seed: { ...seed }, resume: false, opts }); const io = newIo(); ios.push(io); return fakeQuery(io, (x) => echo(x, { nativeId: 'native-1', dieAfter: 1 })); },
        resumeFactory: (seed) => { const opts = launch(seed, true); made.push({ seed: { ...seed }, resume: true, opts }); const io = newIo(); ios.push(io); return fakeQuery(io, echo); },
      },
    });
    cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } rmSync(dir, { recursive: true, force: true }); });
    const hub = await startHub({ port: 0, feedsDir: dir, version: '0.0.0-test', engine: { url: started.url, token } });
    cleanups.push(async () => { try { await hub.server.close(); } catch { /* уже остановлен */ } });
    const client = await TestClient.open(hub.server.url);
    await client.hello();
    cleanups.push(async () => { client.close(); });
    return { dir, token, ...started, made, ios, hub, client };
  }
  /** Процесс умер после итога хода: хост объявил dead (сводка в реестре хаба), клиенту ушёл кадр состояния. */
  const waitDead = (r: Rig, sid: string): Promise<void> =>
    until('процесс умер после итога хода', () => r.hub.registry.summary(sid)?.state === 'dead' && r.client.frames.some((f) => f['sessionId'] === sid && f['type'] === 'event:session.state' && f['state'] === 'dead'), 10_000);

  it('по умолчанию: новая Claude-сессия поднята с allowedTools = TASK_TOOLS; возрождение по resume — с ними же и с resume = claudeSessionId', async () => {
    const r = await rig({});
    const made = await r.client.cmd({ type: 'cmd:session.new', cwd: r.dir, model: 'claude-fake' });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    const sid = String((made['data'] as { sessionId: string }).sessionId);
    await until('фабрика новой сессии', () => r.made.length === 1);
    expect(r.made[0]!.resume).toBe(false);
    expect(r.made[0]!.opts.allowedTools).toEqual([...TASK_TOOLS]);
    expect(r.made[0]!.opts).toMatchObject({ cwd: r.dir, model: 'claude-fake' });
    expect(r.made[0]!.seed.id).toBe(sid);
    // реплика → ответ → процесс «умер» (dieAfter: 1) → dead; сообщение возрождает по resume — фабрика возобновления
    const ack = await r.client.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    expect(ack['ok'], JSON.stringify(ack)).toBe(true);
    expect((await r.client.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' }))['ok']).toBe(true);
    await waitDead(r, sid);
    expect((await r.client.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ещё' }))['ok']).toBe(true);
    await until('фабрика возобновления', () => r.made.length === 2);
    expect(r.made[1]!.resume).toBe(true);
    expect(r.made[1]!.opts).toMatchObject({ resume: 'native-1', allowedTools: [...TASK_TOOLS] });
    expect(r.made[1]!.seed.claudeSessionId).toBe('native-1');
  });

  it('PERIMETER_TASKS=0: та же сессия — фабрика без allowedTools, нового и возрождённого процесса', async () => {
    const r = await rig({ PERIMETER_TASKS: '0' });
    const made = await r.client.cmd({ type: 'cmd:session.new', cwd: r.dir, model: 'claude-fake' });
    expect(made['ok'], JSON.stringify(made)).toBe(true);
    const sid = String((made['data'] as { sessionId: string }).sessionId);
    await until('фабрика новой сессии', () => r.made.length === 1);
    expect('allowedTools' in r.made[0]!.opts).toBe(false);
    const ack = await r.client.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    expect(ack['ok'], JSON.stringify(ack)).toBe(true);
    expect((await r.client.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' }))['ok']).toBe(true);
    await waitDead(r, sid);
    expect((await r.client.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ещё' }))['ok']).toBe(true);
    await until('фабрика возобновления', () => r.made.length === 2);
    expect('allowedTools' in r.made[1]!.opts).toBe(false);
    expect(r.made[1]!.opts).toMatchObject({ resume: 'native-1' });
  });
});
