// Настройки сервера «сколько живут сессии» (22.12) на настоящих сокетах: hello несёт settings и объявляет возможность
// server.settings; cmd:server.settings → ack { settings }; .set — сразу к таймерам простоя (спокойная сессия гасится,
// сообщение будит) и в файл (переживает рестарт supervisor'а: новый процесс с другим умолчанием из env читает файл);
// диапазон 0…24 ч — иначе SCHEMA; 0 — никогда.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expectMode } from '../../../test/fs.js';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, type Frame } from '@perimeter/protocol';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { ServerSettingsStore } from './serverSettings.js';
import { WssServer } from './wss.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Client {
  frames: Frame[] = [];
  private pending = new Map<string, Array<(f: Frame) => void>>();
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Frame;
      this.frames.push(f);
      const t = 'type' in f ? f.type : undefined;
      if (!t) return;
      const list = this.pending.get(t);
      if (list && list.length) { const resolve = list.shift()!; resolve(f); if (!list.length) this.pending.delete(t); }
    });
  }
  send(f: unknown): void { this.ws.send(JSON.stringify(f)); }
  private typeOf(f: Frame): string | undefined { return 'type' in f ? f.type : undefined; }
  async wait<T = Frame>(type: string, ms = 4000): Promise<T> {
    const found = this.frames.find((f) => this.typeOf(f) === type);
    if (found) return found as T;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`нет кадра ${type}; есть: ${this.frames.map((f) => this.typeOf(f)).join(',')}`)), ms);
      const list = this.pending.get(type) ?? [];
      list.push((f) => { clearTimeout(timer); resolve(f as T); });
      this.pending.set(type, list);
    });
  }
  close(): void { this.ws.close(); }
}

async function connect(port: number): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
  return new Client(ws);
}

type Reply = Frame & { id: string; ok: boolean; code?: string; message?: string; data?: Record<string, unknown> };
const running: Array<() => Promise<void>> = [];
const dirs: string[] = [];
afterEach(async () => { for (const stop of running.splice(0)) await stop(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

const mark = (c: Client): number => c.frames.length;
async function waitReply(c: Client, id: string, ms = 4000): Promise<Reply> {
  const end = Date.now() + ms;
  for (;;) {
    const r = c.frames.find((x) => 'id' in x && x.id === id) as Reply | undefined;
    if (r) return r;
    if (Date.now() > end) throw new Error(`нет ответа ${id}; есть: ${c.frames.map((x) => ('id' in x ? x.id : 'type' in x ? x.type : '?')).join(',')}`);
    await sleep(10);
  }
}
/** Первый кадр типа type, пришедший после отметки from (state — нужное состояние). */
async function waitState(c: Client, from: number, state: string, ms = 4000): Promise<Frame & { sessionId?: string; state: string }> {
  const end = Date.now() + ms;
  for (;;) {
    const f = c.frames.slice(from).find((x) => 'type' in x && x.type === 'event:session.state' && (x as { state?: string }).state === state) as Frame & { sessionId?: string; state: string } | undefined;
    if (f) return f;
    if (Date.now() > end) throw new Error(`не дождался состояния ${state}; есть: ${c.frames.slice(from).map((x) => ('type' in x ? x.type : x.id) + ('state' in x ? `:${String(x.state)}` : '')).join(',')}`);
    await sleep(10);
  }
}

/** Фабрика-мок: процесс поднялся, init; на каждую реплику — итог хода (сессия возвращается в idle); живёт до остановки. */
function livingFactory(started: () => void): NonNullable<SessionCreateOptions['factory']> {
  return (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks) => {
    started();
    const received: SdkUserInput[] = [];
    let closed = false;
    void (async () => { for await (const x of input) received.push(x); })().catch(() => undefined);
    return {
      [Symbol.asyncIterator]: async function* () {
        yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
        let n = 0;
        while (!closed) {
          while (received.length <= n) { if (closed) return; await sleep(5); }
          n++;
          yield { type: 'result', subtype: 'success', total_cost_usd: 0, num_turns: 1, duration_ms: 1 } as SdkMsg;
        }
      },
      interrupt: async () => undefined,
      close: async () => { closed = true; },
    };
  };
}

describe('cmd:server.settings на настоящих сокетах', () => {
  it('hello несёт settings (умолчание менеджера — из env) и объявляет server.settings; get → ack { settings }', async () => {
    const manager = new SessionManager(15 * 60_000);
    const server = new WssServer(manager, { port: 0, sessionFactory: () => { throw new Error('сессии не заводятся'); } });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    const hello = await c.wait<Frame & { settings?: { idleTimeoutMs: number } }>('event:hello');
    expect(hello.settings).toEqual({ idleTimeoutMs: 900_000 });
    const ack = await waitReply(c, 'h');
    expect((ack.data?.['features'] as string[]).slice(0, 3)).toEqual(['ping', 'delegate-settings', 'server.settings']);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'g1', type: 'cmd:server.settings' });
    const g1 = await waitReply(c, 'g1');
    expect(g1).toMatchObject({ ok: true, data: { settings: { idleTimeoutMs: 900_000 } } });
    c.close();
  });

  it('set применяется сразу: спокойная сессия гасится новым коротким пределом, сообщение будит; ack — новые settings; 0 — никогда', async () => {
    const started: number[] = [];
    const manager = new SessionManager(60_000);
    const server = new WssServer(manager, { port: 0, sessionFactory: () => livingFactory(() => started.push(Date.now())) });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c, 'h');
    let m = mark(c);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', cwd: '/tmp/x' });
    const n = await waitReply(c, 'n');
    const sid = String(n.data?.['sessionId']);
    const idle = await waitState(c, m, 'idle');
    expect(idle.sessionId).toBe(sid);
    await sleep(100);
    // укоротили до 300 мс: сессия простаивает уже 100 мс — гасится через ~200 мс, а не через 300 и не через 60 с
    m = mark(c);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 's1', type: 'cmd:server.settings.set', idleTimeoutMs: 300 });
    const s1 = await waitReply(c, 's1');
    expect(s1).toMatchObject({ ok: true, data: { settings: { idleTimeoutMs: 300 } } });
    expect(manager.idleTimeout).toBe(300);
    const dead = await waitState(c, m, 'dead', 3000);
    expect(dead.sessionId).toBe(sid);
    expect(started.length).toBe(1);
    // сообщение будит: respawn с тем же пределом
    m = mark(c);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'msg', type: 'cmd:message.send', text: 'привет' });
    await waitReply(c, 'msg');
    await waitState(c, m, 'idle');
    expect(started.length).toBe(2);
    // никогда: 0 — таймеры сняты, спокойная живёт
    m = mark(c);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 's0', type: 'cmd:server.settings.set', idleTimeoutMs: 0 });
    expect(await waitReply(c, 's0')).toMatchObject({ ok: true, data: { settings: { idleTimeoutMs: 0 } } });
    expect(manager.idleTimeout).toBe(0);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'g', type: 'cmd:server.settings' });
    expect(await waitReply(c, 'g')).toMatchObject({ data: { settings: { idleTimeoutMs: 0 } } });
    // пустая правка — ничего не меняет
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'se', type: 'cmd:server.settings.set' });
    expect(await waitReply(c, 'se')).toMatchObject({ data: { settings: { idleTimeoutMs: 0 } } });
    // сессия спокойна и жива: ещё 400 мс — ни одного нового состояния
    await sleep(400);
    expect(c.frames.slice(m).some((x) => 'type' in x && x.type === 'event:session.state')).toBe(false);
    expect(manager.get(sid)?.state).toBe('idle');
    c.close();
  });

  it('переживает рестарт: файл (0600) важнее умолчания из env нового процесса; файл в данных — server-settings.json', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'srv-wss-')); dirs.push(dir);
    const file = join(dir, 'server-settings.json');
    // первый процесс: умолчание 15 мин из env; правка — 2 ч → файл
    const m1 = new SessionManager(15 * 60_000);
    const s1 = new WssServer(m1, { port: 0, serverSettings: new ServerSettingsStore(file, { idleTimeoutMs: 15 * 60_000 }, () => undefined), sessionFactory: () => { throw new Error('нет'); } });
    const p1 = await s1.start();
    const c1 = await connect(p1);
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c1, 'h');
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 's', type: 'cmd:server.settings.set', idleTimeoutMs: 2 * 60 * 60_000 });
    expect(await waitReply(c1, 's')).toMatchObject({ data: { settings: { idleTimeoutMs: 7_200_000 } } });
    expect(m1.idleTimeout).toBe(7_200_000);
    c1.close();
    await s1.stop();
    running.pop();
    expect(existsSync(file)).toBe(true);
    expectMode(file, 0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ idleTimeoutMs: 7_200_000 });
    // рестарт: умолчание из env другое (5 мин) — но файл важнее: hello и get дают 2 ч, менеджер работает с ним
    const m2 = new SessionManager(5 * 60_000);
    const s2 = new WssServer(m2, { port: 0, serverSettings: new ServerSettingsStore(file, { idleTimeoutMs: 5 * 60_000 }, () => undefined), sessionFactory: () => { throw new Error('нет'); } });
    const p2 = await s2.start();
    running.push(() => s2.stop());
    const c2 = await connect(p2);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    const hello = await c2.wait<Frame & { settings?: { idleTimeoutMs: number } }>('event:hello');
    expect(hello.settings).toEqual({ idleTimeoutMs: 7_200_000 });
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'g', type: 'cmd:server.settings' });
    expect(await waitReply(c2, 'g')).toMatchObject({ data: { settings: { idleTimeoutMs: 7_200_000 } } });
    expect(m2.idleTimeout).toBe(7_200_000);
    c2.close();
  });

  it('диапазон 0…24 ч: 24 ч и 0 проходят, 24 ч + 1 мс, −1, дробь и строка — SCHEMA (кадр отвергнут до обработчика)', async () => {
    const manager = new SessionManager(0);
    const server = new WssServer(manager, { port: 0, sessionFactory: () => { throw new Error('нет'); } });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c, 'h');
    let i = 0;
    for (const [v, ok] of [[86_400_000, true], [0, true], [1, true], [86_400_001, false], [-1, false], [1500.5, false], ['15', false], [null, false]] as Array<[unknown, boolean]>) {
      const id = `r${++i}`;
      c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id, type: 'cmd:server.settings.set', idleTimeoutMs: v });
      const r = await waitReply(c, id);
      if (ok) expect(r, String(v)).toMatchObject({ ok: true });
      else expect(r, String(v)).toMatchObject({ ok: false, code: 'SCHEMA' });
    }
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'g', type: 'cmd:server.settings' });
    // последний валидный (1 мс) и остался: отвергнутые ничего не меняли
    expect(await waitReply(c, 'g')).toMatchObject({ data: { settings: { idleTimeoutMs: 1 } } });
    c.close();
  });
});
