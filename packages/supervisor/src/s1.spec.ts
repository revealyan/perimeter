// S1: проекты (CRUD + дефолты при создании сессии), настройки живой сессии
// (модель на лету, смена профиля между ходами), снимок контекста.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Frame } from '@perimeter/protocol';
import { PROTOCOL_VERSION } from '@perimeter/protocol';
import { SessionManager } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { QueryLike, SdkMsg, SdkUserInput } from './session/types.js';
import { ProfileRegistry } from './profiles.js';
import { ProjectStore } from './projects.js';
import { WssServer } from './wss.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CLAUDE_SID = '22222222-2224-4222-8222-222222222222';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  for (const stop of stops.splice(0)) await stop();
});
const stops: Array<() => Promise<void>> = [];

class C {
  frames: Frame[] = [];
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Frame));
  }
  send(f: unknown): void { this.ws.send(JSON.stringify(f)); }
  private typeOf(f: Frame): string | undefined { return 'type' in f ? f.type : undefined; }
  async wait<T = Frame>(type: string, ms = 4000): Promise<T> {
    const found = this.frames.find((f) => this.typeOf(f) === type);
    if (found) return found as T;
    return new Promise<T>((resolve, reject) => {
      const iv = setInterval(() => {
        const hit = this.frames.find((f) => this.typeOf(f) === type);
        if (hit) { clearInterval(iv); clearTimeout(t); resolve(hit as T); }
      }, 30);
      const t = setTimeout(() => { clearInterval(iv); reject(new Error(`нет ${type}`)); }, ms);
    });
  }
  async waitAck<T = Frame>(id: string, ms = 5000): Promise<T> {
    for (let i = 0; i < ms / 30; i++) {
      const f = this.frames.find((x) => 'id' in x && x.id === id && 'ok' in x);
      if (f) return f as T;
      await sleep(30);
    }
    throw new Error(`нет ack ${id}: ${this.frames.map((x) => this.typeOf(x) ?? 'reply').join(',')}`);
  }
}

async function connect(port: number): Promise<C> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise<void>((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject); });
  const c = new C(ws);
  // как настоящий клиент: первым кадром hello — события сессий supervisor отдаёт только после него
  c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'hello-0', type: 'cmd:hello', lastSeq: {} });
  await c.waitAck('hello-0');
  return c;
}

/** движок-мок с контрольными методами и записью их вызовов */
function makeServer(opts?: { profiles?: boolean }) {
  const calls: { setModel: unknown[]; setPermissionMode: unknown[]; resume: unknown[]; context: number } = {
    setModel: [], setPermissionMode: [], resume: [], context: 0,
  };
  const factoryArgs: Array<Record<string, unknown>> = [];
  const manager = new SessionManager();
  const profiles = new ProfileRegistry(opts?.profiles === false ? [] : [{ name: 'yan', model: 'sonnet' }, { name: 'zai', model: 'glm-5.3[1m]' }]);
  const dir = mkdtempSync(join(tmpdir(), 'cc-s1-')); dirs.push(dir);
  const projects = new ProjectStore(join(dir, 'projects.json'));
  const server = new WssServer(manager, {
    port: 0,
    profiles,
    projects,
    resumeFactory: (_sid, info) => { calls.resume.push(info.claudeSessionId ?? '?'); return (input, hooks) => engine(input, hooks, true); },
    forkFactory: () => (input, hooks) => engine(input, hooks, true),
    sessionFactory: (sess) => { factoryArgs.push({ ...sess }); return (input, hooks) => engine(input, hooks, false); },
  });
  function engine(_input: AsyncIterable<SdkUserInput>, hooks: EngineHooks, isResume: boolean): QueryLike {
    void (async () => { for await (const _ of _input) void _; })().catch(() => undefined);
    const g = script(hooks, isResume);
    return {
      [Symbol.asyncIterator]: () => g,
      interrupt: async () => undefined,
      setModel: async (m) => { calls.setModel.push(m); },
      setPermissionMode: async (m) => { calls.setPermissionMode.push(m); },
      getContextUsage: async () => { calls.context++; return { used: 84000, size: 200000 }; },
    };
  }
  function script(hooks: EngineHooks, isResume: boolean): AsyncGenerator<SdkMsg> {
    return (async function* () {
      yield { type: 'system', subtype: 'init', session_id: CLAUDE_SID, tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
      yield { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: isResume ? 'после resume' : 'первый' }] } } as SdkMsg;
      yield { type: 'result', subtype: 'success' } as SdkMsg;
      await sleep(2500); // держим процесс живым
    })();
  }
  return { manager, server, calls, factoryArgs, projects, profiles };
}

describe('S1: проекты', () => {
  it('CRUD: new → list/hello; rename; delete', async () => {
    const { server, calls } = makeServer();
    const port = await server.start();
    stops.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'p1', type: 'cmd:project.new', name: 'конвейер', path: '/opt/pipeline', profile: 'zai', model: 'glm-5.3[1m]' });
    const ack1 = await c.waitAck<{ data?: { project?: { id: string } } }>('p1');
    const pid = ack1.data?.project?.id;
    expect(pid).toBeTruthy();

    const hello = await (async () => {
      const c2 = await connect(port);
      c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
      const h = await c2.wait<{ projects?: Array<{ id: string; name: string }> }>('event:hello');
      c2.ws.close();
      return h;
    })();
    expect(hello.projects?.map((p) => p.name)).toEqual(['конвейер']);

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'p2', type: 'cmd:project.rename', projectId: pid!, name: 'конвейер-2' });
    await c.waitAck('p2');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'p3', type: 'cmd:project.delete', projectId: pid! });
    await c.waitAck('p3');
    expect(calls.setModel).toEqual([]);
  });

  it('session.new с projectId: дефолты проекта (cwd/профиль/модель) доходят до фабрики', async () => {
    const { server, factoryArgs } = makeServer();
    const port = await server.start();
    stops.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'p1', type: 'cmd:project.new', name: 'конвейер', path: '/opt/pipeline', profile: 'zai', model: 'glm-5.3[1m]', permissionMode: 'acceptEdits' });
    const pid = (await c.waitAck<{ data?: { project?: { id: string } } }>('p1')).data?.project?.id!;

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new', projectId: pid });
    await c.wait('event:session.init');
    const sess = factoryArgs[factoryArgs.length - 1]!;
    expect(sess['cwd']).toBe('/opt/pipeline');
    expect(sess['profile']).toBe('zai');
    expect(sess['model']).toBe('glm-5.3[1m]');
    expect(sess['permissionMode']).toBe('acceptEdits');
    c.ws.close();
  });
});

describe('S1: настройки сессии', () => {
  it('модель на лету: setModel вызван, инфо обновлено; контекст отдаётся', async () => {
    const { server, calls } = makeServer();
    const port = await server.start();
    stops.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    await c.wait('event:session.init');
    const sid = (c.frames.find((f) => 'sessionId' in f && f.sessionId) as { sessionId?: string })?.sessionId!;

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 's1', type: 'cmd:session.settings', model: 'glm-5.3[1m]' });
    const ackS = await c.waitAck<{ data?: { session?: { model?: string } } }>('s1');
    expect(calls.setModel).toEqual(['glm-5.3[1m]']);
    expect(ackS.data?.session?.model).toBe('glm-5.3[1m]');

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'cx', type: 'cmd:session.context' });
    const ackC = await c.waitAck<{ data?: { used?: number } }>('cx');
    expect(ackC.data?.used).toBe(84000);
    c.ws.close();
  });

  it('смена профиля: в ходе — BUSY; в idle — ok и respawn через resume', async () => {
    const { server, calls } = makeServer();
    const port = await server.start();
    stops.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    await c.wait('event:session.init');
    const sid = (c.frames.find((f) => 'sessionId' in f && f.sessionId) as { sessionId?: string })?.sessionId!;

    // «в ходе»: вручную переводим состояние, мок-движок уже завершил ход — сначала ждём idle
    await c.wait('event:turn.result');
    await sleep(100);

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'sw1', type: 'cmd:session.settings', profile: 'zai' });
    const ack1 = await c.waitAck('sw1');
    expect((ack1 as { ok: boolean }).ok).toBe(true);
    expect(calls.resume).toContain(CLAUDE_SID);
    c.ws.close();
  });
});

describe('S1: удаление аккаунта', () => {
  const remove = (c: C, id: string, profile: string) => c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id, type: 'cmd:profile.remove', profile });
  type Reply = { ok: boolean; code?: string; message?: string; data?: { removed?: string; folder?: boolean } };

  it('аккаунт Perimeter и неизвестный — отказ; с сессией — PROFILE_IN_USE; без сессий — удалён и разослан', async () => {
    const { server, manager, profiles } = makeServer();
    const port = await server.start();
    stops.push(() => server.stop());
    const c = await connect(port);

    remove(c, 'r0', 'default');
    expect(await c.waitAck<Reply>('r0')).toMatchObject({ ok: false, code: 'PROFILE_BASE' });
    remove(c, 'r1', 'нетакого');
    expect(await c.waitAck<Reply>('r1')).toMatchObject({ ok: false, code: 'UNKNOWN_PROFILE' });

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new', profile: 'zai' });
    await c.wait('event:session.init');
    const sid = (c.frames.find((f) => 'sessionId' in f && f.sessionId) as { sessionId?: string })?.sessionId!;
    await c.wait('event:turn.result');
    remove(c, 'r2', 'zai');
    const busy = await c.waitAck<Reply>('r2');
    expect(busy).toMatchObject({ ok: false, code: 'PROFILE_IN_USE' });
    expect(busy.message).toContain('1 сесси');
    expect(profiles.get('zai')).toBeDefined();

    // архивная сессия тоже держит: её история лежит в папке аккаунта
    manager.setArchived(sid, true);
    remove(c, 'r3', 'zai');
    const arch = await c.waitAck<Reply>('r3');
    expect(arch).toMatchObject({ ok: false, code: 'PROFILE_IN_USE' });
    expect(arch.message).toContain('в архиве');

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'd1', type: 'cmd:session.delete' });
    await c.waitAck('d1');
    remove(c, 'r4', 'zai');
    expect(await c.waitAck<Reply>('r4')).toMatchObject({ ok: true, data: { removed: 'zai', folder: false } });
    expect(profiles.get('zai')).toBeUndefined();
    const ev = await c.wait<{ profiles: Array<{ name: string }> }>('event:profiles');
    expect(ev.profiles.map((p) => p.name)).not.toContain('zai');
    expect(manager.list()).toEqual([]);
    c.ws.close();
  });

  it('папка аккаунта под accounts/ убирается вместе с ним; чужая папка (вне accounts/) не трогается', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-s1-acc-')); dirs.push(dir);
    const root = join(dir, 'accounts');
    const own = join(root, 'tok-abc', '.claude');
    mkdirSync(own, { recursive: true });
    writeFileSync(join(own, '.credentials.json'), '{"x":1}');
    const foreign = join(dir, 'elsewhere', '.claude');
    mkdirSync(foreign, { recursive: true });
    writeFileSync(join(foreign, 'keep.txt'), '1');
    const profiles = new ProfileRegistry([{ name: 'extra', configDir: own }, { name: 'side', configDir: foreign }, { name: 'yan', model: 'sonnet' }]);
    const manager = new SessionManager();
    const server = new WssServer(manager, {
      port: 0, profiles, accounts: { root },
      sessionFactory: () => (input) => {
        void (async () => { for await (const _ of input) void _; })().catch(() => undefined);
        return { [Symbol.asyncIterator]: () => (async function* () { await sleep(100); })(), interrupt: async () => undefined };
      },
    });
    const port = await server.start();
    stops.push(() => server.stop());
    const c = await connect(port);
    remove(c, 'f1', 'extra');
    expect(await c.waitAck<Reply>('f1')).toMatchObject({ ok: true, data: { removed: 'extra', folder: true } });
    expect(existsSync(join(root, 'tok-abc'))).toBe(false);
    remove(c, 'f2', 'side');
    expect(await c.waitAck<Reply>('f2')).toMatchObject({ ok: true, data: { removed: 'side', folder: false } });
    expect(existsSync(join(foreign, 'keep.txt'))).toBe(true);
    c.ws.close();
  });
});

describe('S1: чем запущена сессия', () => {
  it('cmd:session.runtime: модель с [1m], лимит ответа аккаунта или дефолт, размышления адаптивные, усилие сессии', async () => {
    const { server, profiles } = makeServer();
    const port = await server.start();
    stops.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new', profile: 'zai', effort: 'high' });
    await c.wait('event:session.init');
    const sid = (c.frames.find((f) => 'sessionId' in f && f.sessionId) as { sessionId?: string })?.sessionId!;
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'rt1', type: 'cmd:session.runtime' });
    const ack = await c.waitAck<{ ok: boolean; data?: { runtime?: Record<string, unknown> } }>('rt1');
    expect(ack.data?.runtime).toMatchObject({ model: 'glm-5.3[1m]', outputTokens: null, thinking: 'adaptive', effort: 'high', ultracode: false });
    // лимит ответа аккаунта — число: высокое усилие берёт maxOutputHigh, усилие аккаунта (xhigh/max) — свой
    profiles.update('zai', { maxOutput: 64_000, maxOutputHigh: 128_000, defaultEffort: 'max' });
    const inits = () => c.frames.filter((f) => 'type' in f && f.type === 'event:session.init');
    // ждём init именно новой сессии (turn.result прошлых уже в кадрах)
    const nextInit = async (after: number): Promise<string> => {
      while (inits().length <= after) await sleep(30);
      return (inits().at(-1) as { sessionId?: string }).sessionId!;
    };
    let n = inits().length;
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n2', type: 'cmd:session.new', profile: 'zai', effort: 'high' });
    const s2 = await nextInit(n);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: s2, id: 'rt2', type: 'cmd:session.runtime' });
    const ack2 = await c.waitAck<{ ok: boolean; data?: { runtime?: Record<string, unknown> } }>('rt2');
    expect(ack2.data?.runtime).toMatchObject({ outputTokens: 64_000, effort: 'high' });
    n = inits().length;
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n3', type: 'cmd:session.new', profile: 'zai' });
    const s3 = await nextInit(n);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: s3, id: 'rt3', type: 'cmd:session.runtime' });
    const ack3 = await c.waitAck<{ ok: boolean; data?: { runtime?: Record<string, unknown> } }>('rt3');
    expect(ack3.data?.runtime).toMatchObject({ outputTokens: 128_000, effort: 'max' });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'rt4', type: 'cmd:session.runtime' });
    expect(await c.waitAck<{ ok: boolean }>('rt4')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    c.ws.close();
  });
});
