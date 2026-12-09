// H0.3 через сокет: hello.harnesses, session.new {harness} и HARNESS_UNAVAILABLE, cmd:harness.probe, поле harness
// у сессии в сводках и паспорте. Новый файл: wss.spec.ts не правится.

import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Frame } from '@perimeter/protocol';
import { PROTOCOL_VERSION } from '@perimeter/protocol';
import { SessionManager } from './session/manager.js';
import { HarnessRegistry } from './harness/registry.js';
import { CODEX_CAPS } from './harness/caps.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { WssServer } from './wss.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Client {
  frames: Frame[] = [];
  private n = 0;
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Frame));
  }
  async req(f: Record<string, unknown>, ms = 4000): Promise<{ ok: boolean; code?: string; message?: string; data?: Record<string, unknown> }> {
    const id = `r${++this.n}`;
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), id, ...f }));
    const end = Date.now() + ms;
    while (!this.frames.some((x) => 'id' in x && x.id === id && 'ok' in x)) {
      if (Date.now() > end) throw new Error(`нет ответа на ${String(f['type'])}`);
      await sleep(10);
    }
    return this.frames.find((x) => 'id' in x && x.id === id && 'ok' in x) as unknown as { ok: boolean; code?: string; message?: string; data?: Record<string, unknown> };
  }
  of(type: string): Frame[] {
    return this.frames.filter((f) => 'type' in f && f.type === type);
  }
  close(): void { this.ws.close(); }
}

async function connect(port: number): Promise<Client> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', reject);
  });
  return new Client(ws);
}

const running: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of running.splice(0)) await stop(); });

function queryLike(script: (hooks: EngineHooks) => AsyncGenerator<SdkMsg>) {
  return (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => {
    void (async () => { for await (const _ of input) void _; })().catch(() => undefined);
    return { [Symbol.asyncIterator]: () => script(hooks), interrupt: async () => undefined };
  };
}

describe('harnesses через сокет (H0.3)', () => {
  it('hello несёт harnesses: Claude установлен, Codex и Gemini до установщиков — нет; способности — из caps', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () { await sleep(500); }) });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const hello = c.of('event:hello')[0] as { harnesses?: Array<{ id: string; installed: boolean; caps: Record<string, unknown> }> };
    expect(hello.harnesses?.map((h) => [h.id, h.installed])).toEqual([['claude', true], ['codex', false], ['gemini', false]]);
    expect(hello.harnesses?.[0]?.caps).toMatchObject({ permissions: 'cards', queue: 'cli', reasoning: 'text', contextBreakdown: true });
    expect(hello.harnesses?.[1]?.caps).toMatchObject({ permissions: 'policy', queue: 'steer' });
    c.close();
  });

  it('cmd:session.new {harness}: незнакомый и неустановленный → HARNESS_UNAVAILABLE, сессия не заводится', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () { await sleep(300); }) });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const unknown = await c.req({ type: 'cmd:session.new', harness: 'клод' });
    expect(unknown).toMatchObject({ ok: false, code: 'HARNESS_UNAVAILABLE' });
    expect(unknown.message).toContain('не известен');
    const notInstalled = await c.req({ type: 'cmd:session.new', harness: 'codex' });
    expect(notInstalled).toMatchObject({ ok: false, code: 'HARNESS_UNAVAILABLE' });
    expect(notInstalled.message).toContain('не установлен');
    expect(manager.list()).toEqual([]);
    // без harness — как раньше
    const plain = await c.req({ type: 'cmd:session.new', name: 'claude' });
    expect(plain.ok).toBe(true);
    expect(manager.list().map((s) => [s.name, s.harness])).toEqual([['claude', undefined]]);
    c.close();
  });

  it('установленный (PERIMETER_CODEX_BIN) харнес принимается: harness в сводке сессии, в hello и в паспорте; init проходит схему', async () => {
    const manager = new SessionManager();
    const harnesses = new HarnessRegistry({ env: { PERIMETER_CODEX_BIN: 'node fake.mjs' }, sdkVersion: () => undefined });
    const server = new WssServer(manager, {
      port: 0, harnesses,
      sessionFactory: () => queryLike(async function* () {
        yield { type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [], model: 'm', permissionMode: 'default', session_id: 'c-1' } as SdkMsg;
        await sleep(600);
      }),
    });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', name: 'codex', harness: 'codex' });
    expect(made.ok).toBe(true);
    const sid = String(made.data?.['sessionId']);
    const init = await (async () => {
      for (let i = 0; i < 100 && c.of('event:session.init').length === 0; i++) await sleep(20);
      return c.of('event:session.init')[0];
    })();
    expect(init).toMatchObject({ type: 'event:session.init', sessionId: sid, harness: 'codex' });
    expect(c.of('event:error').filter((f) => 'code' in f && f.code === 'FRAME_SCHEMA')).toEqual([]);
    const list = await c.req({ type: 'cmd:session.list' });
    expect((list.data?.['sessions'] as Array<{ name: string; harness?: string; provider?: string }>).map((s) => [s.name, s.harness, s.provider])).toEqual([['codex', 'codex', undefined]]);
    expect(manager.snapshot()[0]).toMatchObject({ harness: 'codex' });
    c.close();
  });

  it('cmd:harness.probe: ack { harnesses } с версиями на месте; harness задан — только он (пусто, если не знает)', async () => {
    const manager = new SessionManager();
    const harnesses = new HarnessRegistry({
      env: { PERIMETER_CLAUDE_BIN: 'claude', PERIMETER_CODEX_BIN: 'node fake.mjs' },
      sdkVersion: () => '0.1.9',
      run: async (cmd) => (cmd === 'claude' ? { code: 0, stdout: '2.1.337 (Claude Code)\n', stderr: '' } : { code: 0, stdout: '', stderr: 'codex-cli 0.174.0\n' }),
    });
    const server = new WssServer(manager, { port: 0, harnesses, sessionFactory: () => { throw new Error('не нужно'); } });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const all = await c.req({ type: 'cmd:harness.probe' });
    expect(all.ok).toBe(true);
    expect((all.data?.['harnesses'] as Array<{ id: string; version?: string; installed: boolean; detail?: string }>)).toEqual([
      { id: 'claude', name: 'Claude Code', installed: true, version: '2.1.337', detail: "Agent SDK 0.1.9 · обновляется вместе с supervisor'ом", caps: expect.any(Object) },
      expect.objectContaining({ id: 'codex', installed: true, version: '0.174.0' }),
      expect.objectContaining({ id: 'gemini', installed: false }),
    ]);
    const one = await c.req({ type: 'cmd:harness.probe', harness: 'codex' });
    expect((one.data?.['harnesses'] as Array<{ id: string }>)).toEqual([expect.objectContaining({ id: 'codex', caps: CODEX_CAPS })]);
    const none = await c.req({ type: 'cmd:harness.probe', harness: 'acp:opencode' });
    expect(none.data?.['harnesses']).toEqual([]);
    c.close();
  });
});
