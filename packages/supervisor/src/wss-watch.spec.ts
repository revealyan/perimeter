// Сторожа релизов на настоящих сокетах (23.12): hello объявляет watch.release; cmd:watch.release { sessionId, tag } →
// ack { watch }, событие event:watch всем; по завершении прогона (поддельный API, настоящий fetch) в поток сессии приходит
// internal-реплика — event:message.user { text, internal: true, release } с seq сессии; cmd:watch.list; stop; ошибки словами.
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION, WATCH_FEATURE, type Frame, type ReleaseWatch } from '@perimeter/protocol';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { WssServer } from './wss.js';
import { ReleaseWatchers } from './watchers.js';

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

/** Поддельный API GitHub: прогон по тегу уже завершён успехом, ассеты — два файла. */
async function fakeGithub(): Promise<{ baseUrl: string; calls: () => number; stop: () => Promise<void> }> {
  let calls = 0;
  const server: Server = createServer((req, res) => {
    calls++;
    const p = req.url ?? '/';
    res.writeHead(200, { 'content-type': 'application/json' });
    if (p.includes('/runs?')) return res.end(JSON.stringify({ workflow_runs: [{ id: 7, head_branch: 'v0.3.34', head_sha: 'b'.repeat(40), name: 'release', status: 'completed', conclusion: 'success' }] }));
    if (p.includes('/jobs')) return res.end(JSON.stringify({ jobs: [{ id: 1, name: 'windows', conclusion: 'success', steps: [] }, { id: 2, name: 'mac', conclusion: 'success', steps: [] }, { id: 3, name: 'release', conclusion: 'success', steps: [] }] }));
    if (p.includes('/releases/tags/')) return res.end(JSON.stringify({ tag_name: 'v0.3.34', assets: [{ name: 'perimeter-setup-0.3.34.exe', size: 100_663_296 }, { name: 'latest.yml', size: 348 }] }));
    res.end('{}');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  if (typeof addr !== 'object' || addr === null) throw new Error('нет адреса');
  return { baseUrl: `http://127.0.0.1:${addr.port}`, calls: () => calls, stop: () => new Promise<void>((r) => server.close(() => r())) };
}

describe('cmd:watch.release на настоящих сокетах', () => {
  it('hello объявляет watch.release; команда с sessionId → ack { watch }, event:watch всем; завершённый прогон → internal-реплика в поток сессии (event:message.user с internal и seq), сессия её получила', async () => {
    const gh = await fakeGithub();
    const manager = new SessionManager(0);
    const inputs: string[] = [];
    const watchers = new ReleaseWatchers({ manager, repo: 'revealyan/perimeter', baseUrl: gh.baseUrl, pollMs: 30, log: () => undefined });
    const server = new WssServer(manager, { port: 0, watchers, sessionFactory: () => livingFactory(inputs) });
    const port = await server.start();
    running.push(async () => { await server.stop(); await gh.stop(); });
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    const hello = await c.wait<Frame & { features?: string[] }>('event:hello');
    expect('type' in hello && hello.type).toBe('event:hello');
    const ack = await waitReply(c, 'h');
    expect((ack.data?.['features'] as string[]).slice(0, 4)).toEqual(['ping', 'delegate-settings', 'server.settings', WATCH_FEATURE]);
    let m = c.frames.length;
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', cwd: '/tmp/x', name: 'разработка' });
    const n = await waitReply(c, 'n');
    const sid = String(n.data?.['sessionId']);
    await waitFrame(c, m, (f) => 'type' in f && f.type === 'event:session.state' && (f as { state?: string }).state === 'idle', 'idle');
    // поставить сторожа: ack сразу, событие — всем; первый опрос — сразу, прогон завершён → реплика в сессию
    m = c.frames.length;
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'w', type: 'cmd:watch.release', tag: 'v0.3.34' });
    const w = await waitReply(c, 'w');
    expect(w).toMatchObject({ ok: true, data: { existing: false, watch: { tag: 'v0.3.34', sessionId: sid, state: 'queued' } } });
    const states: string[] = [];
    const internal = await waitFrame(c, m, (f) => {
      if ('type' in f && f.type === 'event:watch') states.push(((f as { watch: ReleaseWatch }).watch.state));
      return 'type' in f && f.type === 'event:message.user' && (f as { internal?: boolean }).internal === true;
    }, 'internal-реплика');
    // состояние — по возрастанию без возвратов; подряд одинаковые сняты: второй «queued» — то же состояние с новым
    // detail (ошибка API или «прогона ещё нет» — событие клиенту уходит, сторож повторяет через опрос). Под
    // windows-latest релизы 0.3.39 и 0.3.47 падали здесь ровно на [queued, queued, success], хотя итог верный
    const statesUnique = states.filter((s, i) => i === 0 || s !== states[i - 1]);
    expect(statesUnique).toEqual(['queued', 'success']);
    const msg = internal as unknown as { sessionId: string; seq: number; text: string; internal: boolean; release: { tag: string; url: string; ok: boolean }; toolUseId?: string };
    expect(msg.sessionId).toBe(sid);
    expect(msg.internal).toBe(true);
    expect(msg.toolUseId).toBeUndefined();
    expect(typeof msg.seq).toBe('number');
    expect(msg.text).toContain('[сторож · релиз v0.3.34 · собран]');
    expect(msg.text).toContain('ассеты: perimeter-setup-0.3.34.exe · 96 МБ; latest.yml · 348 Б');
    expect(msg.release).toEqual({ tag: 'v0.3.34', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.34', ok: true });
    // реплика дошла агенту (фабрика получила) и разбудила сессию
    for (let i = 0; i < 40 && inputs.length === 0; i++) await sleep(25);
    expect(inputs[0]).toContain('v0.3.34 собран: windows ✓ mac ✓');
    expect(gh.calls()).toBe(3); // runs, jobs, release — и всё
    // сторож снят: список пуст; stop — WATCH_NOT_FOUND
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'l', type: 'cmd:watch.list' });
    expect(await waitReply(c, 'l')).toMatchObject({ ok: true, data: { watches: [] } });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 's', type: 'cmd:watch.release.stop', tag: 'v0.3.34' });
    expect(await waitReply(c, 's')).toMatchObject({ ok: false, code: 'WATCH_NOT_FOUND' });
    c.close();
  });

  it('ошибки словами: без sessionId — SESSION_NOT_FOUND; чужая сессия — SESSION_NOT_FOUND; не-тег — SCHEMA; stop/list — форма ack', async () => {
    const gh = await fakeGithub();
    const manager = new SessionManager(0);
    const watchers = new ReleaseWatchers({ manager, repo: 'revealyan/perimeter', baseUrl: gh.baseUrl, autoPoll: false, log: () => undefined });
    const server = new WssServer(manager, { port: 0, watchers, sessionFactory: () => { throw new Error('сессии не заводятся'); } });
    const port = await server.start();
    running.push(async () => { await server.stop(); await gh.stop(); });
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c, 'h');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'a', type: 'cmd:watch.release', tag: 'v0.3.34' });
    expect(await waitReply(c, 'a')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND', message: expect.stringContaining('нужен sessionId') });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'b', type: 'cmd:watch.release', tag: 'v0.3.34' });
    expect(await waitReply(c, 'b')).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'c', type: 'cmd:watch.release', tag: '0.3.34' });
    expect(await waitReply(c, 'c')).toMatchObject({ ok: false, code: 'SCHEMA' });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'd', type: 'cmd:watch.release', tag: 'v0.3.34', sha: 'abc' });
    expect(await waitReply(c, 'd')).toMatchObject({ ok: false, code: 'SCHEMA' });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'e', type: 'cmd:watch.list' });
    expect(await waitReply(c, 'e')).toMatchObject({ ok: true, data: { watches: [] } });
    expect(gh.calls()).toBe(0);
    c.close();
  });
});
