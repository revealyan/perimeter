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
