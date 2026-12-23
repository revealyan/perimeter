// Вебхук GitHub на настоящих сокетах (23.12): hello объявляет hooks; cmd:hooks.get → { github: null }; cmd:hooks.subscribe
// с sessionId в шапке → ack { github: { secret, … }, created } (секрет один раз); событие POST /hooks/github на слушателе
// (настоящий http) → internal-реплика в поток сессии (event:message.user { text, internal }); get без секрета;
// rotateSecret — новый секрет один раз; unsubscribe → null; ошибки словами (SESSION_NOT_FOUND, HOOKS_NOT_CONFIGURED, SCHEMA).
import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, type Frame } from '@perimeter/protocol';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { WssServer } from './wss.js';
import { GitHubHooks, signHookBody } from './hooks.js';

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
  async wait<T = Frame>(type: string, ms = 4000): Promise<T> {
    const found = this.frames.find((f) => 'type' in f && f.type === type);
    if (found) return found as T;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`нет кадра ${type}; есть: ${this.frames.map((f) => ('type' in f ? f.type : 'reply')).join(',')}`)), ms);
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
afterEach(async () => { for (const stop of running.splice(0)) await stop(); });

async function waitReply(c: Client, id: string, ms = 4000): Promise<Reply> {
  const end = Date.now() + ms;
  for (;;) {
    const r = c.frames.find((x) => 'id' in x && x.id === id) as Reply | undefined;
    if (r) return r;
    if (Date.now() > end) throw new Error(`нет ответа ${id}; есть: ${c.frames.map((x) => ('id' in x ? x.id : 'type' in x ? x.type : '?')).join(',')}`);
    await sleep(10);
  }
}
/** Кадр, удовлетворяющий предикату, пришедший после отметки from. */
async function waitFrame(c: Client, from: number, pred: (f: Frame) => boolean, what: string, ms = 4000): Promise<Frame> {
  const end = Date.now() + ms;
  for (;;) {
    const f = c.frames.slice(from).find(pred);
    if (f) return f;
    if (Date.now() > end) throw new Error(`не дождался: ${what}; есть: ${c.frames.slice(from).map((x) => ('type' in x ? x.type : 'reply')).join(',')}`);
    await sleep(10);
  }
}

/** Фабрика-мок: init; на каждую реплику — итог хода; тексты реплик — в inputs. */
function livingFactory(inputs: string[]): NonNullable<SessionCreateOptions['factory']> {
  return (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks) => {
    const received: SdkUserInput[] = [];
    let closed = false;
    void (async () => {
      for await (const x of input) { received.push(x); const c = x.message.content; inputs.push(typeof c === 'string' ? c : JSON.stringify(c)); }
    })().catch(() => undefined);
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

function post(port: number, body: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/hooks/github', method: 'POST', headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), ...headers } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
    req.on('error', reject);
    req.end(body);
  });
}

describe('cmd:hooks.* на настоящих сокетах', () => {
  it('hello объявляет hooks; get → null; subscribe с сессией → секрет один раз + created; событие GitHub → internal-реплика в поток сессии; get/rotate/unsubscribe — формы ack', async () => {
    const manager = new SessionManager(0);
    const inputs: string[] = [];
    const hooks = new GitHubHooks({ manager, port: 0, url: 'https://perimeter.example/hooks/github', log: () => undefined });
    const hooksPort = await hooks.start();
    if (hooksPort === null) throw new Error('слушатель не поднялся');
    const server = new WssServer(manager, { port: 0, hooks, sessionFactory: () => livingFactory(inputs) });
    const port = await server.start();
    running.push(async () => { await server.stop(); await hooks.stop(); });
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await c.wait('event:hello');
    const ack = await waitReply(c, 'h');
    expect((ack.data?.['features'] as string[]).slice(0, 5)).toEqual(['ping', 'delegate-settings', 'server.settings', 'watch.release', 'hooks']);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'g0', type: 'cmd:hooks.get' });
    expect(await waitReply(c, 'g0')).toMatchObject({ ok: true, data: { github: null } });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'r0', type: 'cmd:hooks.rotateSecret' });
    expect(await waitReply(c, 'r0')).toMatchObject({ ok: false, code: 'HOOKS_NOT_CONFIGURED' });
    // сессия и подписка: sessionId — в шапке кадра
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', cwd: '/tmp/x', name: 'разработка' });
    const n = await waitReply(c, 'n');
    const sid = String(n.data?.['sessionId']);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 's1', type: 'cmd:hooks.subscribe', events: ['push', 'issues'] });
    const s1 = await waitReply(c, 's1');
    expect(s1.ok).toBe(true);
    const g1 = s1.data?.['github'] as Record<string, unknown>;
    expect(s1.data?.['created']).toBe(true);
    expect(g1).toMatchObject({ url: 'https://perimeter.example/hooks/github', events: ['push', 'issues'], secretConfigured: true, sessionId: sid });
    const secret = String(g1['secret']);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // повторно — того же секрета в ответе нет
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 's2', type: 'cmd:hooks.subscribe' });
    const s2 = await waitReply(c, 's2');
    expect(s2.data?.['created']).toBe(false);
    expect((s2.data?.['github'] as Record<string, unknown>)['secret']).toBeUndefined();
    // событие из GitHub → реплика в сессию (internal), с seq сессии
    let m = c.frames.length;
    const body = JSON.stringify({ action: 'opened', issue: { number: 7, title: 'Не собирается', user: { login: 'yan' }, html_url: 'https://github.com/revealyan/perimeter/issues/7' }, repository: { full_name: 'revealyan/perimeter' } });
    expect(await post(hooksPort, body, { 'x-github-event': 'issues', 'x-github-delivery': 'd-1', 'x-hub-signature-256': signHookBody(secret, body) })).toBe(200);
    const internal = await waitFrame(c, m, (f) => 'type' in f && f.type === 'event:message.user' && (f as { internal?: boolean }).internal === true, 'internal-реплика');
    const msg = internal as unknown as { sessionId: string; seq: number; text: string; internal: boolean; release?: unknown };
    expect(msg.sessionId).toBe(sid);
    expect(msg.internal).toBe(true);
    expect(msg.release).toBeUndefined();
    expect(msg.text).toContain('[github · issues · #7 · opened]');
    for (let i = 0; i < 40 && inputs.length === 0; i++) await sleep(25);
    expect(inputs[0]).toContain('#7 Не собирается — @yan');
    // неверная подпись — 401, реплики нет
    m = c.frames.length;
    expect(await post(hooksPort, body, { 'x-github-event': 'issues', 'x-github-delivery': 'd-2', 'x-hub-signature-256': 'sha256=' + '0'.repeat(64) })).toBe(401);
    await sleep(120);
    expect(c.frames.slice(m).some((f) => 'type' in f && f.type === 'event:message.user')).toBe(false);
    // get — статус без секрета; ping учтён
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'g1', type: 'cmd:hooks.get' });
    expect(await waitReply(c, 'g1')).toMatchObject({ ok: true, data: { github: { url: 'https://perimeter.example/hooks/github', events: ['push', 'issues'], secretConfigured: true, sessionId: sid } } });
    expect(JSON.stringify((await waitReply(c, 'g1')).data)).not.toContain(secret);
    // rotate — новый секрет один раз; старый больше не проходит
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'r1', type: 'cmd:hooks.rotateSecret' });
    const r1 = await waitReply(c, 'r1');
    const rotated = String((r1.data?.['github'] as Record<string, unknown>)['secret']);
    expect(rotated).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(rotated).not.toBe(secret);
    expect(await post(hooksPort, body, { 'x-github-event': 'issues', 'x-github-delivery': 'd-3', 'x-hub-signature-256': signHookBody(secret, body) })).toBe(401);
    expect(await post(hooksPort, body, { 'x-github-event': 'issues', 'x-github-delivery': 'd-4', 'x-hub-signature-256': signHookBody(rotated, body) })).toBe(200);
    // unsubscribe → null; слушатель пуст
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'u', type: 'cmd:hooks.unsubscribe' });
    expect(await waitReply(c, 'u')).toMatchObject({ ok: true, data: { github: null } });
    expect(await post(hooksPort, body, { 'x-github-event': 'issues', 'x-github-delivery': 'd-5', 'x-hub-signature-256': signHookBody(rotated, body) })).toBe(404);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'g2', type: 'cmd:hooks.get' });
    expect(await waitReply(c, 'g2')).toMatchObject({ ok: true, data: { github: null } });
    c.close();
  });

  it('ошибки словами: без sessionId — SESSION_NOT_FOUND; чужая сессия — SESSION_NOT_FOUND; мусорный url — HOOKS_BAD_URL; событие не из списка — SCHEMA; до hello команда не принимается', async () => {
    const manager = new SessionManager(0);
    const hooks = new GitHubHooks({ manager, port: 0, log: () => undefined });
    const server = new WssServer(manager, { port: 0, hooks, sessionFactory: () => { throw new Error('сессии не заводятся'); } });
    const port = await server.start();
    running.push(async () => { await server.stop(); });
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c, 'h');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'a', type: 'cmd:hooks.subscribe' });
    expect(await waitReply(c, 'a')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND', message: expect.stringContaining('нужен sessionId') });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'b', type: 'cmd:hooks.subscribe' });
    expect(await waitReply(c, 'b')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'c', type: 'cmd:hooks.subscribe', url: 'ftp://x' });
    expect(await waitReply(c, 'c')).toMatchObject({ ok: false, code: 'HOOKS_BAD_URL' });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'd', type: 'cmd:hooks.subscribe', events: ['ping'] });
    expect(await waitReply(c, 'd')).toMatchObject({ ok: false, code: 'SCHEMA' });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'e', type: 'cmd:hooks.subscribe', events: [] });
    expect(await waitReply(c, 'e')).toMatchObject({ ok: false, code: 'SCHEMA' });
    c.close();
  });
});
