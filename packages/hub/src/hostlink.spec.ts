// Канал к хосту (hostlink.ts): таймауты команд — медленным (MCP: `claude mcp list` проверяет серверы до минуты,
// набор z.ai и «добавить всем» — по каждому аккаунту) свои, как в бете; остальным — общий. Подставной хост — настоящий
// WebSocket-сервер канала, который на команды не отвечает.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket, WebSocketServer } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hostCommandTimeoutMs, SLOW_COMMANDS_MS, startHub } from './hostlink.js';

const dirs: string[] = [];
const feedDir = (): string => { const d = mkdtempSync(join(tmpdir(), 'pm-hublink-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

class Peer {
  private n = 0;
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      const p = typeof f['id'] === 'string' ? this.pending.get(f['id']) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f['id'] as string);
      p.res(f);
    });
  }
  static open(url: string): Promise<Peer> { return new Promise((res, rej) => { const ws = new WebSocket(url); ws.once('open', () => res(new Peer(ws))); ws.once('error', rej); }); }
  cmd(frame: object, timeoutMs = 5000): Promise<Record<string, unknown>> {
    const id = `w${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.pending.delete(id); rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, timeoutMs);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: 1, id, ...frame }));
    });
  }
  hello(): Promise<Record<string, unknown>> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }); }
  close(): void { this.ws.close(); }
}

describe('таймауты команд хосту', () => {
  it('таблица: MCP-команды — как в бете (list/add/remove/toggle 120 с, shared 180 с, preset/shared.* 300 с, login.start 60 с, каталог 45 с); прочее — общий', () => {
    expect(SLOW_COMMANDS_MS['cmd:mcp.list']).toBe(120_000);
    expect(SLOW_COMMANDS_MS['cmd:mcp.shared']).toBe(180_000);
    expect(SLOW_COMMANDS_MS['cmd:mcp.preset']).toBe(300_000);
    expect(hostCommandTimeoutMs('cmd:mcp.add', 30_000)).toBe(120_000);
    expect(hostCommandTimeoutMs('cmd:profile.models', 30_000)).toBe(30_000);
    expect(hostCommandTimeoutMs(undefined, 30_000)).toBe(30_000);
    expect(hostCommandTimeoutMs('cmd:mcp.list', 45_000)).toBe(120_000); // медленной — её таймаут, не общий
  });

  it('мелкое от беты (ЭП-7): команды, где хост ждёт программы машины или читает большой транскрипт, — дольше общего (env.probe 60 с, keys.check 45 с, transcript.image 120 с); keys.list/create, fork, archive, runtime — общий', () => {
    expect(hostCommandTimeoutMs('cmd:env.probe', 30_000)).toBe(60_000);
    expect(hostCommandTimeoutMs('cmd:keys.check', 30_000)).toBe(45_000);
    expect(hostCommandTimeoutMs('cmd:transcript.image', 30_000)).toBe(120_000);
    for (const t of ['cmd:keys.list', 'cmd:keys.create', 'cmd:session.fork', 'cmd:session.archive', 'cmd:session.runtime']) expect(hostCommandTimeoutMs(t, 30_000)).toBe(30_000);
  });

  it('молчащий хост: обычная команда — HOST_TIMEOUT по общему таймауту; MCP — ждёт дольше (её таймаут), ответ позже общего — доходит', async () => {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    const port = (wss.address() as { port: number }).port;
    const host = { sock: null as WebSocket | null };
    const seen: string[] = [];
    wss.on('connection', (ws) => {
      host.sock = ws;
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as { type: string; id?: string; frame?: { type?: string } };
        if (m.type === 'hub.hello') ws.send(JSON.stringify({ v: 1, ts: 1, type: 'host.attach', hostId: 'h1', version: 't', features: ['mcp'], sessions: [] }));
        if (m.type === 'hub.command') { seen.push(m.frame?.type ?? ''); if (m.frame?.type === 'cmd:mcp.list') setTimeout(() => ws.send(JSON.stringify({ v: 1, ts: 2, type: 'host.reply', id: m.id, ok: true, data: { servers: [] } })), 400); }
      });
    });
    try {
      const { server } = await startHub({ port: 0, feedsDir: feedDir(), version: '0.0.0-test', engine: { url: `ws://127.0.0.1:${port}`, token: 't' }, link: { commandTimeoutMs: 150 } });
      try {
        await vi.waitFor(() => expect(host.sock !== null).toBe(true));
        const a = await Peer.open(server.url);
        try {
          await a.hello();
          const slow = await a.cmd({ type: 'cmd:sys.stats' }); // общий таймаут 150 мс
          expect(slow).toMatchObject({ ok: false, code: 'HOST_TIMEOUT' });
          const t0 = Date.now();
          const mcp = await a.cmd({ type: 'cmd:mcp.list', profile: 'default' }); // её таймаут 120 с: ответ через 400 мс — доходит
          expect(mcp).toMatchObject({ ok: true, data: { servers: [] } });
          expect(Date.now() - t0).toBeGreaterThanOrEqual(350);
          expect(seen).toEqual(expect.arrayContaining(['cmd:sys.stats', 'cmd:mcp.list']));
        } finally { a.close(); }
      } finally { await server.close().catch(() => undefined); }
    } finally { host.sock?.close(); await new Promise<void>((r) => wss.close(() => r())); }
  });
});

// Пул тёплых процессов (ЭП-6): хост говорит pool в host.attach и записью host.pool; хаб отдаёт его в event:hello уровня 1
// (как бета) и в ack hello уровня 2 (добавка); канал оборван — поля нет. Подставной хост — WebSocket-сервер канала.
describe('пул тёплых процессов: host.attach.pool / host.pool → hello', () => {
  /** Подставной хост: отвечает host.attach с pool, шлёт host.pool по команде теста, рвёт канал по команде. */
  async function fakeHost(attachPool?: { warm: number; target: number }): Promise<{ port: number; push: (pool: { warm: number; target: number }) => void; cut: () => void; close: () => Promise<void> }> {
    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', () => r()));
    const port = (wss.address() as { port: number }).port;
    let sock: WebSocket | null = null;
    wss.on('connection', (ws) => {
      sock = ws;
      ws.on('message', (raw) => {
        const m = JSON.parse(String(raw)) as { type: string };
        if (m.type === 'hub.hello') ws.send(JSON.stringify({ v: 1, ts: 1, type: 'host.attach', hostId: 'h1', version: 't', sessions: [], ...(attachPool ? { pool: attachPool } : {}) }));
      });
    });
    return {
      port,
      push: (pool) => { sock?.send(JSON.stringify({ v: 1, ts: 1, type: 'host.pool', pool })); },
      // канал оборван и хост не вернётся: сервер канала закрыт — переподключения хаба мимо
      cut: async () => { sock?.terminate(); sock = null; await new Promise<void>((r) => wss.close(() => r())); },
      close: async () => { for (const c of wss.clients) c.terminate(); if (wss.address()) await new Promise<void>((r) => wss.close(() => r())); },
    };
  }

  it('уровень 2: pool из host.attach — в ack hello; host.pool обновляет — следующий ack с новым; уровень 1 — в event:hello', async () => {
    const host = await fakeHost({ warm: 1, target: 2 });
    try {
      const { server, link } = await startHub({ port: 0, feedsDir: feedDir(), version: '0.0.0-test', engine: { url: `ws://127.0.0.1:${host.port}`, token: 't' }, link: { retryMs: [20, 50] } });
      try {
        await vi.waitFor(() => expect(link.connected).toBe(true));
        const a = await Peer.open(server.url);
        try {
          expect(((await a.hello())['data'] as { pool?: unknown })['pool']).toEqual({ warm: 1, target: 2 });
          host.push({ warm: 0, target: 2 }); // слот забрали сессией
          await vi.waitFor(() => expect(server.hub.pool).toEqual({ warm: 0, target: 2 }));
          expect(((await a.hello())['data'] as { pool?: unknown })['pool']).toEqual({ warm: 0, target: 2 });
          // уровень 1 (старое окно): pool — в event:hello, как в бете
          const frames: Record<string, unknown>[] = [];
          const old = await new Promise<WebSocket>((res, rej) => { const ws = new WebSocket(server.url); ws.once('open', () => res(ws)); ws.once('error', rej); });
          old.on('message', (d) => frames.push(JSON.parse(String(d)) as Record<string, unknown>));
          old.send(JSON.stringify({ v: 1, ts: 1, id: 'h1', type: 'cmd:hello', lastSeq: {} }));
          await vi.waitFor(() => expect(frames.some((f) => f['type'] === 'event:hello')).toBe(true));
          expect(frames.find((f) => f['type'] === 'event:hello')!['pool']).toEqual({ warm: 0, target: 2 });
          old.close();
          // канал оборван и хост не вернулся — тёплых процессов хоста больше нет для hello (снова появятся с новым attach)
          await host.cut();
          await vi.waitFor(() => expect(link.connected).toBe(false));
          expect(server.hub.pool).toBeUndefined();
          expect(((await a.hello())['data'] as { pool?: unknown })['pool']).toBeUndefined();
        } finally { a.close(); }
      } finally { await server.close().catch(() => undefined); }
    } finally { await host.close(); }
  });

  it('хост без пула (PERIMETER_POOL_SIZE=0): в ack hello и event:hello поля pool нет — как раньше', async () => {
    const host = await fakeHost();
    try {
      const { server, link } = await startHub({ port: 0, feedsDir: feedDir(), version: '0.0.0-test', engine: { url: `ws://127.0.0.1:${host.port}`, token: 't' } });
      try {
        await vi.waitFor(() => expect(link.connected).toBe(true));
        const a = await Peer.open(server.url);
        try {
          const ack = (await a.hello())['data'] as Record<string, unknown>;
          expect('pool' in ack).toBe(false);
        } finally { a.close(); }
        const frames: Record<string, unknown>[] = [];
        const old = await new Promise<WebSocket>((res, rej) => { const ws = new WebSocket(server.url); ws.once('open', () => res(ws)); ws.once('error', rej); });
        old.on('message', (d) => frames.push(JSON.parse(String(d)) as Record<string, unknown>));
        old.send(JSON.stringify({ v: 1, ts: 1, id: 'h1', type: 'cmd:hello', lastSeq: {} }));
        await vi.waitFor(() => expect(frames.some((f) => f['type'] === 'event:hello')).toBe(true));
        expect('pool' in frames.find((f) => f['type'] === 'event:hello')!).toBe(false);
        old.close();
      } finally { await server.close().catch(() => undefined); }
    } finally { await host.close(); }
  });
});
