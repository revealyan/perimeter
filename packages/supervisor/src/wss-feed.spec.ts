// H0.4 через сокет: журнал ленты переживает рестарт supervisor'а. Сессия-заглушка с harness 'codex' на фабрике-моке:
// кадры → новый WssServer на том же реестре с ringCapacity: 5 → hello со старым lastSeq → RESYNC_NEEDED →
// transcript.get отдаёт предметы, совпадающие с тем, что видел первый клиент (кроме дельт). Сессия Claude — прежний путь.

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION } from '@perimeter/protocol';
import { SessionManager } from './session/manager.js';
import { FeedJournal } from './feed/journal.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { transcriptPath } from './transcript.js';
import { WssServer } from './wss.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Any = Record<string, unknown> & { type?: string; id?: string; ok?: boolean; code?: string; data?: Record<string, unknown>; sessionId?: string; seq?: number };

class Client {
  frames: Any[] = [];
  private n = 0;
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Any));
  }
  send(f: Record<string, unknown>): void { this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), ...f })); }
  async req(f: Record<string, unknown>, ms = 4000): Promise<Any> {
    const id = `r${++this.n}`;
    this.send({ id, ...f });
    const end = Date.now() + ms;
    while (!this.frames.some((x) => x.id === id && x.ok !== undefined)) {
      if (Date.now() > end) throw new Error(`нет ответа на ${String(f['type'])}`);
      await sleep(10);
    }
    return this.frames.find((x) => x.id === id && x.ok !== undefined)!;
  }
  async until(pred: () => boolean, ms = 4000, what = 'условие'): Promise<void> {
    const end = Date.now() + ms;
    while (!pred()) {
      if (Date.now() > end) throw new Error(`не дождались: ${what}; есть: ${this.frames.map((f) => f.type).join(',')}`);
      await sleep(15);
    }
  }
  of(type: string): Any[] {
    return this.frames.filter((f) => f.type === type);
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

function queryLike(script: (hooks: EngineHooks, input: AsyncIterable<SdkUserInput>) => AsyncGenerator<SdkMsg>) {
  return (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => ({ [Symbol.asyncIterator]: () => script(hooks, input), interrupt: async () => undefined });
}

/** Ждёт первую реплику человека — как настоящий CLI: ход начинается с сообщения, а не сам по себе. */
async function firstReply(input: AsyncIterable<SdkUserInput>): Promise<void> {
  for await (const m of input) if (m.type === 'user') return;
}

/** Кадров после итога хода: больше ринга второго сервера (5) — клиент, ушедший на итоге, получает дыру → RESYNC_NEEDED. */
const TAIL = 7;

/** Сигнал «хвост выдан целиком»: тест ждёт его, а не считает кадры по seq (под нагрузкой seq последнего кадра занят раньше, чем кадр дошёл до ринга). */
interface TailSignal { promise: Promise<void>; resolve: () => void }
function tailSignal(): TailSignal {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

/**
 * Ход «обзор»: паспорт, текст, вызов Bash, результат, итог; между ними — дельты, которых в ленте из истории нет.
 * afterReply: ход начинается после первой реплики человека (иначе под нагрузкой реплика попадает в журнал позже кадров);
 * без флага — через 30 мс после паспорта. onTail — вызван, когда выдан последний кадр серии после итога.
 */
function overview(opts: { afterReply?: boolean; onTail?: () => void } = {}): (hooks: EngineHooks, input: AsyncIterable<SdkUserInput>) => AsyncGenerator<SdkMsg> {
  return async function* (_hooks, input) {
    yield { type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [], model: 'm', permissionMode: 'default', session_id: 'c-1' } as SdkMsg;
    if (opts.afterReply) await firstReply(input);
    else await sleep(30);
    yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Смот' } } } as SdkMsg;
    yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'рю.' } } } as SdkMsg;
    yield { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'Смотрю.' }] } } as SdkMsg;
    yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"command":"ls"}' } } } as SdkMsg;
    yield { type: 'assistant', message: { id: 'm2', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } } as SdkMsg;
    yield { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'src\npackage.json' }] } } as SdkMsg;
    yield { type: 'result', subtype: 'success', num_turns: 1, duration_ms: 5 } as SdkMsg;
    // после ухода первого клиента ход продолжается: серия кадров глубже ринга второго сервера
    await sleep(1200);
    for (let i = 1; i <= TAIL; i++) {
      yield { type: 'assistant', message: { id: `tail-${i}`, content: [{ type: 'text', text: `хвост-${i}` }] } } as SdkMsg;
      await sleep(15);
    }
    opts.onTail?.();
    await sleep(4000);
  };
}

type Item = { kind: string; data: Record<string, unknown> };

/** Что живой клиент собрал бы в ленту из этих кадров (те же правила, что onEvent клиента). */
function itemsSeenByClient(frames: Any[]): Item[] {
  const items: Item[] = [];
  for (const f of frames) {
    if (f.type === 'event:message.assistant') {
      const b = f['block'] as { type: string; text?: string; id?: string; name?: string; input?: unknown };
      if (b.type === 'text') items.push({ kind: 'text', data: { text: b.text } });
      else items.push({ kind: 'tool-use', data: { id: b.id, name: b.name, input: b.input, result: undefined, isError: false, done: false } });
    } else if (f.type === 'event:message.user') {
      const target = [...items].reverse().find((it) => it.kind === 'tool-use' && it.data['id'] === f['toolUseId']);
      if (target) { target.data['result'] = f['result']; target.data['isError'] = f['isError'] === true; target.data['done'] = true; }
    }
  }
  return items;
}

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'feed-wss-')); dirs.push(d);
  return d;
};

describe('журнал ленты (H0.4)', () => {
  it('рестарт supervisor: hello со старым lastSeq → RESYNC_NEEDED, transcript.get отдаёт то, что видел первый клиент', async () => {
    const feeds = join(tmp(), 'feeds');
    const manager = new SessionManager();
    const server1 = new WssServer(manager, { port: 0, feedJournal: new FeedJournal(feeds), sessionFactory: () => queryLike(overview({ afterReply: true })) });
    // сброс журнала — тем же хуком, что персист реестра (supervisor.ts: там его ведёт таймер 200 мс)
    manager.setPersistHook(() => server1.flushFeeds());
    const port1 = await server1.start();
    let sid = '';
    let lastSeq = 0;
    let seen: Item[] = [];
    let tail: TailSignal = tailSignal();
    try {
      const c1 = await connect(port1);
      c1.send({ id: 'h1', type: 'cmd:hello', lastSeq: {} });
      await c1.req({ type: 'cmd:ping' });
      // сессия-заглушка с harness 'codex' на фабрике-моке
      tail = tailSignal();
      sid = manager.create({ name: 'codex', harness: 'codex', factory: queryLike(overview({ afterReply: true, onTail: tail.resolve })) });
      await c1.until(() => c1.of('event:session.init').some((f) => f.sessionId === sid));
      // реплика человека — как её шлёт окно (cmd:message.send с clientTag): в журнал — из менеджера
      c1.send({ id: 'm1', sessionId: sid, type: 'cmd:message.send', text: 'Сделай обзор клиента', clientTag: 'q-abc' });
      await c1.until(() => c1.of('event:turn.result').some((f) => f.sessionId === sid));
      const mine = c1.frames.filter((f) => f.sessionId === sid);
      lastSeq = Math.max(...mine.map((f) => f.seq ?? 0));
      expect(mine.some((f) => f.type === 'event:stream.delta')).toBe(true); // дельты были — в истории их нет
      seen = itemsSeenByClient(mine);
      expect(seen.map((it) => it.kind)).toEqual(['text', 'tool-use']);
      expect(seen[1]!.data['result']).toEqual('src\npackage.json');
      // по ходу: transcript.get отдаёт то же, что живой клиент видел в ленте
      const live = await c1.req({ sessionId: sid, type: 'cmd:transcript.get' });
      expect((live.data?.['items'] as Item[]).slice(1)).toEqual(seen);

      // рестарт supervisor'а: клиент ушёл, сервер остановлен (сброс на диске — в stop)
      c1.close();
      manager.setPersistHook(null);
    } finally {
      await server1.stop();
    }
    expect(existsSync(join(feeds, `${sid}.jsonl`))).toBe(true);

    // новый сервер на том же реестре, ринг 5: серия после итога (TAIL кадров) в него не влезает
    const server2 = new WssServer(manager, { port: 0, ringCapacity: 5, feedJournal: new FeedJournal(feeds), sessionFactory: () => queryLike(overview({ afterReply: true })) });
    const port2 = await server2.start();
    try {
      for (let i = 0; i < 300 && (manager.seqLast(sid) ?? 0) < lastSeq + TAIL; i++) await sleep(20);
      // серия выдана целиком и последний кадр дошёл до ринга (seq занимается раньше, чем кадр попадает в ринг)
      await Promise.race([tail.promise, sleep(8000).then(() => { throw new Error('хвост не выдан целиком'); })]);
      await sleep(150);
      expect(manager.seqLast(sid)!).toBeGreaterThanOrEqual(lastSeq + TAIL);
      const c2 = await connect(port2);
      c2.send({ id: 'h2', type: 'cmd:hello', lastSeq: { [sid]: lastSeq } });
      await c2.req({ type: 'cmd:ping' });
      expect(c2.of('event:error').find((f) => f.code === 'RESYNC_NEEDED' && f.sessionId === sid)).toBeDefined();

      const got = await c2.req({ sessionId: sid, type: 'cmd:transcript.get' });
      expect(got.ok).toBe(true);
      expect(got.data!['lastSeq']).toBeGreaterThanOrEqual(lastSeq + TAIL);
      const items = got.data?.['items'] as Item[];
      // реплика человека (её движок не эмитит) + то, что видел первый клиент, кроме дельт…
      expect(items.slice(0, 3)).toEqual([
        { kind: 'user', data: { text: 'Сделай обзор клиента' } },
        { kind: 'text', data: { text: 'Смотрю.' } },
        { kind: 'tool-use', data: { id: 't1', name: 'Bash', input: { command: 'ls' }, result: 'src\npackage.json', isError: false, done: true } },
      ]);
      expect(items.slice(1, 3)).toEqual(seen);
      // …и то, что прошло без клиента: серия целиком (журнал + хвост ринга, без дыр и дублей)
      expect(items.slice(3).map((it) => [it.kind, it.data['text']])).toEqual(
        Array.from({ length: TAIL }, (_, i) => ['text', `хвост-${i + 1}`]),
      );

      // session.delete удаляет файл журнала вместе с сессией (работающую не удаляем — сначала стоп)
      const busy = await c2.req({ sessionId: sid, type: 'cmd:session.delete' });
      expect(busy).toMatchObject({ ok: false, code: 'SESSION_BUSY' });
      await manager.stop(sid);
      const del = await c2.req({ sessionId: sid, type: 'cmd:session.delete' });
      expect(del.ok).toBe(true);
      expect(existsSync(join(feeds, `${sid}.jsonl`))).toBe(false);
      c2.close();
    } finally {
      await server2.stop();
    }
  });

  it('сессия Claude — прежний путь: из транскрипта, хотя журнал тоже пишется; harness ≠ claude без журнала — тоже транскрипт', async () => {
    const dir = tmp();
    const feeds = join(dir, 'feeds');
    const cfg = join(dir, 'claude');
    const prevCfg = process.env['CLAUDE_CONFIG_DIR'];
    process.env['CLAUDE_CONFIG_DIR'] = cfg;
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, feedJournal: new FeedJournal(feeds), sessionFactory: () => queryLike(overview()) });
    const port = await server.start();
    try {
      const c = await connect(port);
      c.send({ id: 'h', type: 'cmd:hello', lastSeq: {} });
      await c.req({ type: 'cmd:ping' });
      const sid = manager.create({ name: 'claude', cwd: '/opt/x', factory: queryLike(overview()) });
      await c.until(() => c.of('event:turn.result').some((f) => f.sessionId === sid));
      server.flushFeeds();
      // в журнале всё есть, но Claude читает транскрипт: файл даёт другую ленту — она и уходит
      const tp = transcriptPath(cfg, '/opt/x', 'c-1');
      mkdirSync(dirname(tp), { recursive: true });
      writeFileSync(tp, [JSON.stringify({ type: 'user', message: { role: 'user', content: 'из транскрипта' } })].join('\n'), 'utf8');
      const got = await c.req({ sessionId: sid, type: 'cmd:transcript.get' });
      expect(got.data?.['items']).toEqual([{ kind: 'user', data: { text: 'из транскрипта' } }]);

      // harness ≠ claude, журнала у сервера нет — путь тот же (транскрипт), не пусто и не ошибка
      const codexSid = manager.create({ name: 'codex', harness: 'codex', cwd: '/opt/x', factory: queryLike(overview()) });
      await c.until(() => c.of('event:session.init').some((f) => f.sessionId === codexSid));
      const serverNoJournal = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(overview()) });
      const port2 = await serverNoJournal.start();
      try {
        const c2 = await connect(port2);
        c2.send({ id: 'h2', type: 'cmd:hello', lastSeq: {} });
        await c2.req({ type: 'cmd:ping' });
        const viaTranscript = await c2.req({ sessionId: codexSid, type: 'cmd:transcript.get' });
        expect(viaTranscript.ok).toBe(true);
        expect(viaTranscript.data?.['items']).toEqual([{ kind: 'user', data: { text: 'из транскрипта' } }]);
        c2.close();
      } finally {
        await serverNoJournal.stop();
      }
      c.close();
    } finally {
      await server.stop();
      if (prevCfg === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = prevCfg;
    }
  });
});
