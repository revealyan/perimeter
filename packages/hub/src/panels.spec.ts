// Панели с потоком в хабе (этап 3, Э3-2: терминал; Э3-3: удалённый браузер): команда панели уходит хосту (dispatch) с
// соединением клиента, кадр host.panel маршрутизируется тому соединению и только ему (уровни 1 и 2), медленному клиенту
// вывод пропускается (§10.2: терминал — 8 МБ, кадр браузера — 2 МБ; кадр по подтверждению reliable — не пропускается),
// вышедшему — false; клиент ушёл — detach его id хосту (только если он слал команды панелей), в том числе при оборванном
// канале (уйдёт после переподключения — hostlink.ts, проверено panels-term.spec.ts хоста). Настоящие сокеты; хост —
// подставной (dispatch стенда), как в wss.spec.ts; канал host.panel с reliable — через настоящий hostlink и подставной
// WebSocket-сервер хоста.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ENVELOPE_VERSION, type Event, type SessionSummaryV2 } from '@perimeter/protocol';
import { RB_BACKPRESSURE_BYTES, TERM_BACKPRESSURE_BYTES, Hub, isPanelStreamCmd, type Dispatch, type HubConn, type SessionRegistry } from './hub.js';
import { startHub } from './hostlink.js';
import { startHubServer, type HubServer } from './wss.js';

type Frame = Record<string, unknown>;

class Registry implements SessionRegistry {
  readonly sessions = new Map<string, SessionSummaryV2>();
  constructor() { const id = '11111111-1111-4111-8111-111111111111'; this.sessions.set(id, { id, name: 'Терминал', state: 'idle', needs: null }); }
  summary(id: string) { return this.sessions.get(id); }
  list() { return [...this.sessions.values()]; }
  queue() { return undefined; }
  lastSeq() { return undefined; }
}

/** Клиент на настоящем сокете: копит кадры, ответ на команду — по id. */
class Peer {
  readonly frames: Frame[] = [];
  private n = 0;
  private pending = new Map<string, { res: (f: Frame) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Frame;
      this.frames.push(f);
      const p = typeof f['id'] === 'string' ? this.pending.get(f['id']) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f['id'] as string);
      p.res(f);
    });
  }
  static open(url: string): Promise<Peer> {
    return new Promise((res, rej) => { const ws = new WebSocket(url); ws.once('open', () => res(new Peer(ws))); ws.once('error', rej); });
  }
  cmd(frame: object): Promise<Frame> {
    const id = `p${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 3000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: Date.now(), id, ...frame }));
    });
  }
  hello(level: 1 | 2 = 2): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) }); }
  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  close(): void { this.ws.close(); }
}

interface Stand { server: HubServer; dir: string; peers: Peer[]; detached: string[]; dispatched: Array<{ f: Frame; c: HubConn }> }
const stands: Stand[] = [];
const dirs: string[] = [];
const feedDir = (): string => { const d = mkdtempSync(join(tmpdir(), 'hub-panels-')); dirs.push(d); return d; };
afterEach(async () => {
  for (const s of stands.splice(0)) { for (const p of s.peers) p.close(); await s.server.close(); rmSync(s.dir, { recursive: true, force: true }); }
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const SID = '11111111-1111-4111-8111-111111111111';
const output = (termId: string, data: string): Event => ({ v: 1, ts: 1, seq: 0, type: 'event:term.output', termId, data });
const exit = (termId: string, code: number | null): Event => ({ v: 1, ts: 1, seq: 0, type: 'event:term.exit', termId, code });

/** Хаб с подставным хостом: команды панелей запоминаются с соединением клиента (dispatch), detach — в стенде. */
async function stand(o: { dispatch?: Dispatch } = {}): Promise<Stand> {
  const dir = feedDir();
  const st = { dir, peers: [], detached: [], dispatched: [] } as unknown as Stand;
  const base: Dispatch = async (f, c) => {
    st.dispatched.push({ f, c });
    // подставной хост: open → termId-1, и тут же «вывод» подписчику — через настоящий маршрут hub.panel
    if (f['type'] === 'cmd:term.open') { st.server.hub.panel(c.id, { ...output('term-1', 'приглашение') }); return { ok: true, data: { termId: 'term-1', mode: 'pipe', shell: '/bin/sh', cwd: '' } }; }
    return { ok: true };
  };
  st.server = await startHubServer({
    port: 0, feedsDir: dir, version: '0.0.0-test', registry: new Registry(),
    dispatch: o.dispatch ?? base,
    detach: (id) => { st.detached.push(id); },
  });
  stands.push(st);
  return st;
}
async function peer(st: Stand): Promise<Peer> { const p = await Peer.open(st.server.url); st.peers.push(p); return p; }

describe('хаб: панель с потоком (терминал, удалённый браузер)', () => {
  it('команда панели уходит хосту с соединением клиента; host.panel (hub.panel) — только этому соединению, обоим уровням, кадр как есть', async () => {
    const st = await stand();
    const a = await peer(st);
    await a.hello();
    const b = await peer(st);
    await b.hello(1);
    const old = await peer(st);
    await old.hello(1);
    const r = await a.cmd({ type: 'cmd:term.open', sessionId: SID, cols: 80, rows: 24 });
    expect(r).toMatchObject({ ok: true, data: { termId: 'term-1' } });
    expect(st.dispatched).toHaveLength(1);
    expect(st.dispatched[0]!.f).toMatchObject({ type: 'cmd:term.open', sessionId: SID, cols: 80, rows: 24 });
    expect(st.dispatched[0]!.c.id).toMatch(/^c\d+$/);
    // кадр пришёл только открывшему (уровень 2), в форме v1 с seq 0 и без sessionId
    await vi.waitFor(() => expect(a.of('event:term.output')).toHaveLength(1));
    expect(a.of('event:term.output')[0]).toEqual(output('term-1', 'приглашение'));
    expect(b.of('event:term.output')).toEqual([]);
    expect(old.of('event:term.output')).toEqual([]);
    // уровню 1 — тот же кадр, когда он подписан
    expect(st.server.hub.panel(st.dispatched[0]!.c.id, { ...exit('term-1', 0) })).toBe(true);
    await vi.waitFor(() => expect(a.of('event:term.exit')).toHaveLength(1));
    expect(a.of('event:term.exit')[0]).toEqual(exit('term-1', 0));
    expect(b.of('event:term.exit')).toEqual([]);
  });

  it('клиента нет (ушёл / не проходил рукопожатие / чужой id) — false, кадр никому', async () => {
    const st = await stand();
    const a = await peer(st);
    await a.hello();
    await a.cmd({ type: 'cmd:term.list', sessionId: SID });
    const id = st.dispatched[0]!.c.id;
    expect(st.server.hub.panel('нет-такого', { ...output('x', 'y') })).toBe(false);
    // соединение есть, но hello ещё не прошло: кадры панелей — только прошедшим рукопожатие
    const silent = await peer(st);
    const hub = st.server.hub as unknown as { conns: Map<string, HubConn> };
    const silentId = [...hub.conns.keys()].at(-1)!;
    expect(silentId).not.toBe(id);
    expect(st.server.hub.panel(silentId, { ...output('term-1', 'y') })).toBe(false);
    await new Promise((r) => setTimeout(r, 50));
    expect(silent.frames).toEqual([]);
    expect(st.server.hub.panel(id, { ...output('term-1', 'ок') })).toBe(true);
    await vi.waitFor(() => expect(a.of('event:term.output')).toHaveLength(1));
    a.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(st.server.hub.panel(id, { ...output('term-1', 'позже') })).toBe(false);
  });

  it('медленный клиент: вывод пропускается (буфер выше порога, догон — attach), выход — доставляется всегда', async () => {
    const hub = new Hub({ feedsDir: feedDir(), version: 't', registry: new Registry() });
    const frames: Frame[] = [];
    let buffer = 0;
    const c: HubConn = { id: 'c1', level: 2, send: (f) => { frames.push(f); }, bufferedBytes: () => buffer };
    hub.add(c);
    await hub.command(c, { v: 1, ts: 1, id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {} });
    expect(hub.panel('c1', { ...output('t', 'a') })).toBe(true);
    buffer = TERM_BACKPRESSURE_BYTES + 1;
    expect(hub.panel('c1', { ...output('t', 'b') })).toBe(true);
    expect(hub.panel('c1', { ...exit('t', 1) })).toBe(true);
    buffer = TERM_BACKPRESSURE_BYTES;
    expect(hub.panel('c1', { ...output('t', 'c') })).toBe(true);
    expect(frames.filter((f) => f['type'] === 'event:term.output').map((f) => f['data'])).toEqual(['a', 'c']);
    expect(frames.filter((f) => f['type'] === 'event:term.exit')).toHaveLength(1);
    expect(TERM_BACKPRESSURE_BYTES).toBe(8 * 1024 * 1024);
  });

  // ─── удалённый браузер (Э3-3): кадры event:rb.frame/state/exit тем же маршрутом ───
  const rbFrame = (rbId: string, data: string): Event => ({ v: 1, ts: 1, seq: 0, type: 'event:rb.frame', rbId, data, width: 640, height: 480 });
  const rbState = (rbId: string, url: string): Event => ({ v: 1, ts: 1, seq: 0, type: 'event:rb.state', rbId, url, title: '', loading: false });
  const rbExit = (rbId: string): Event => ({ v: 1, ts: 1, seq: 0, type: 'event:rb.exit', rbId });

  it('медленный клиент: кадр браузера пропускается выше 2 МБ (как в бете), кадр по подтверждению (reliable) — доставляется, state и exit — всегда', async () => {
    const hub = new Hub({ feedsDir: feedDir(), version: 't', registry: new Registry() });
    const frames: Frame[] = [];
    let buffer = 0;
    const c: HubConn = { id: 'c1', level: 2, send: (f) => { frames.push(f); }, bufferedBytes: () => buffer };
    hub.add(c);
    await hub.command(c, { v: 1, ts: 1, id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {} });
    expect(hub.panel('c1', { ...rbFrame('r', 'a') })).toBe(true);
    buffer = RB_BACKPRESSURE_BYTES + 1;
    expect(hub.panel('c1', { ...rbFrame('r', 'b') })).toBe(true); // пропущен
    expect(hub.panel('c1', { ...rbFrame('r', 'b-reliable') }, true)).toBe(true); // надёжный — доставлен
    expect(hub.panel('c1', { ...rbState('r', 'https://x') })).toBe(true);
    expect(hub.panel('c1', { ...rbExit('r') })).toBe(true);
    buffer = RB_BACKPRESSURE_BYTES;
    expect(hub.panel('c1', { ...rbFrame('r', 'c') })).toBe(true);
    expect(frames.filter((f) => String(f['type']).startsWith('event:rb.')).map((f) => [String(f['type']), String(f['data'] ?? f['url'] ?? '')])).toEqual([
      ['event:rb.frame', 'a'], ['event:rb.frame', 'b-reliable'], ['event:rb.state', 'https://x'], ['event:rb.exit', ''], ['event:rb.frame', 'c'],
    ]);
    expect(RB_BACKPRESSURE_BYTES).toBe(2 * 1024 * 1024);
  });

  it('кадр браузера от хоста (host.panel через настоящий канал): reliable доходит до маршрута — кадр по подтверждению клиенту, остальным — как есть', async () => {
    // подставной хост движков: настоящий WebSocket-сервер канала — принимает hub.hello, отвечает host.attach, шлёт host.panel
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    const port = (wss.address() as { port: number }).port;
    const seen: Array<{ type: string; client?: string }> = [];
    let sock: WebSocket | null = null;
    wss.on('connection', (ws) => {
      sock = ws;
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as { type: string };
        seen.push({ type: m.type, ...('client' in m ? { client: String(m.client) } : {}) });
        if (m.type === 'hub.hello') ws.send(JSON.stringify({ v: 1, ts: 1, type: 'host.attach', hostId: 'h1', version: 't', features: ['panels', 'rb'], sessions: [] }));
      });
    });
    const push = (frame: Record<string, unknown>): void => { sock?.send(JSON.stringify(frame)); };
    try {
      const dir = feedDir();
      // startHub (hostlink.ts): хаб с настоящим каналом к хосту — здесь им служит подставной WebSocket-сервер
      const { server } = await startHub({ port: 0, feedsDir: dir, version: '0.0.0-test', engine: { url: `ws://127.0.0.1:${port}`, token: 't' } });
      try {
        await vi.waitFor(() => expect(seen.some((s) => s.type === 'hub.hello')).toBe(true));
        const a = await Peer.open(server.url);
        try {
          const hello = await a.hello();
          expect((hello['data'] as { features: string[] }).features).toEqual(expect.arrayContaining(['panels', 'rb']));
          // команда браузера ушла хосту с подписчиком
          void a.cmd({ type: 'cmd:rb.open', width: 640, height: 480 });
          await vi.waitFor(() => expect(seen.some((s) => s.type === 'hub.command' && s.client !== undefined)).toBe(true));
          const client = seen.find((s) => s.type === 'hub.command')!.client!;
          // хост шлёт кадр по подтверждению (reliable) и обычный — оба доходят соединению-подписчику
          push({ v: 1, ts: 1, type: 'host.panel', client, frame: rbFrame('r1', 'jpg-1'), reliable: true });
          push({ v: 1, ts: 1, type: 'host.panel', client, frame: rbState('r1', 'https://example.com') });
          push({ v: 1, ts: 1, type: 'host.panel', client, frame: rbExit('r1') });
          await vi.waitFor(() => expect(a.of('event:rb.exit')).toHaveLength(1));
          expect(a.of('event:rb.frame')).toEqual([rbFrame('r1', 'jpg-1')]);
          expect(a.of('event:rb.state')).toEqual([rbState('r1', 'https://example.com')]);
          expect(a.frames.filter((f) => f['type'] === 'event:rb.frame')[0]!['reliable']).toBeUndefined(); // флаг — канальный, клиенту не идёт
        } finally { a.close(); }
      } finally { await server.close(); rmSync(dir, { recursive: true, force: true }); }
    } finally { for (const c of wss.clients) c.terminate(); await new Promise<void>((r) => wss.close(() => r())); }
  });

  it('клиент ушёл → detach его id хосту, только если он слал команды панелей с потоком; повторный hello того же соединения — подписчики панелей помнят', async () => {
    const st = await stand();
    const a = await peer(st);
    await a.hello();
    const b = await peer(st);
    await b.hello();
    await b.cmd({ type: 'cmd:session.list' }); // панелей не касался
    await a.cmd({ type: 'cmd:term.open', sessionId: SID, cols: 80, rows: 24 });
    const aId = st.dispatched[0]!.c.id;
    b.close();
    await new Promise((r) => setTimeout(r, 100));
    expect(st.detached).toEqual([]);
    a.close();
    await vi.waitFor(() => expect(st.detached).toEqual([aId]));
    // идентификатор команды панели с потоком — по префиксу
    expect(isPanelStreamCmd('cmd:term.open')).toBe(true);
    expect(isPanelStreamCmd('cmd:term.attach')).toBe(true);
    expect(isPanelStreamCmd('cmd:rb.open')).toBe(true);
    expect(isPanelStreamCmd('cmd:fs.list')).toBe(false);
    expect(isPanelStreamCmd('cmd:session.new')).toBe(false);
    expect(isPanelStreamCmd(undefined)).toBe(false);
  });
});
