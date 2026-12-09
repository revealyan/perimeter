// H1.2 через сокет: сессия Codex на поддельном app-server (scripts/fake-codex-app-server.mjs) — session.new с рантаймом,
// паспорт нити до первого хода, кадры текста/размышлений/shell/apply_patch, итог, общий процесс на аккаунт, журнал ленты
// на ресинке, остановка и пробуждение. Новый файл: wss.spec.ts и wss-harness.spec.ts не правятся.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { EventSchema, PROTOCOL_VERSION, isEvent, parseFrame, type Event, type Frame } from '@perimeter/protocol';
import { SessionManager } from './session/manager.js';
import { HarnessRegistry } from './harness/registry.js';
import { CodexRuntimes } from './harness/codex/runtime.js';
import { ProfileRegistry } from './profiles.js';
import { WssServer } from './wss.js';
import { FeedJournal } from './feed/journal.js';
import type { TranscriptItem } from './transcript.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake-codex-app-server.mjs');
const BIN = [process.execPath, FAKE];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class Client {
  frames: Frame[] = [];
  private n = 0;
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Frame));
  }
  async req(f: Record<string, unknown>, ms = 8000): Promise<{ ok: boolean; code?: string; message?: string; data?: Record<string, unknown> }> {
    const id = `r${++this.n}`;
    this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), id, ...f }));
    const end = Date.now() + ms;
    while (!this.frames.some((x) => 'id' in x && x.id === id && ('ok' in x || 'code' in x))) {
      if (Date.now() > end) throw new Error(`нет ответа на ${String(f['type'])}`);
      await sleep(10);
    }
    return this.frames.find((x) => 'id' in x && x.id === id && ('ok' in x || 'code' in x)) as unknown as { ok: boolean; code?: string; message?: string; data?: Record<string, unknown> };
  }
  /** Кадры-события типа (и сессии). */
  of<T extends Event['type']>(type: T, sid?: string): Array<Extract<Event, { type: T }>> {
    return this.frames.filter((f): f is Extract<Event, { type: T }> => isEvent(f) && f.type === type && (sid === undefined || f.sessionId === sid));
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

/** Ждать, пока у сессии не накопится n кадров типа. */
async function until<T extends Event['type']>(c: Client, type: T, sid: string, n = 1, ms = 10_000): Promise<Array<Extract<Event, { type: T }>>> {
  const end = Date.now() + ms;
  while (c.of(type, sid).length < n) {
    if (Date.now() > end) throw new Error(`не дождались ${type} × ${n} у ${sid}`);
    await sleep(15);
  }
  return c.of(type, sid);
}
type Of<T extends Event['type']> = Extract<Event, { type: T }>;

type Params = Record<string, unknown>;
type J = { dir: 'in' | 'out'; kind: string; method?: string; params?: unknown };
/** Журнал поддельного: всё пришедшее и ушедшее — что реально побывало на проводе. */
function journal(home: string): J[] {
  const file = join(home, 'fake-journal.jsonl');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (!text.endsWith('\n')) lines.pop();
  return lines.filter(Boolean).map((l) => JSON.parse(l) as J);
}
const sent = (home: string, method: string) => journal(home).filter((e) => e.dir === 'in' && e.method === method);

interface Stand {
  home: string;
  server: WssServer;
  manager: SessionManager;
  runtimes: CodexRuntimes;
  port: number;
}
const stands: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of stands.splice(0)) await stop(); });

/** Стенд: менеджер, реестр харнесов с установленным поддельным Codex, профиль-аккаунт codex, рантайм на его CODEX_HOME. */
async function stand(opts: { harnessOfProfile?: boolean; feed?: boolean } = {}): Promise<Stand> {
  const home = mkdtempSync(join(tmpdir(), 'wss-codex-'));
  const manager = new SessionManager(0, { maxLive: 1 });
  const runtimes = new CodexRuntimes({
    codexHome: (profile) => (profile === 'codex' ? home : undefined),
    bin: BIN, env: { FAKE_CODEX_TICK_MS: '5' }, idleMs: 0,
    onStderr: () => undefined, // stderr процесса шёл бы в журнал supervisor'а с префиксом [codex] — тесту не нужен
  });
  const harnesses = new HarnessRegistry({ env: { PERIMETER_CODEX_BIN: `node "${FAKE}"` }, sdkVersion: () => undefined });
  const profiles = new ProfileRegistry([{ name: 'codex', displayName: 'Codex · ChatGPT', description: 'chatgpt.com', model: 'gpt-5-codex' }]);
  const server = new WssServer(manager, {
    port: 0, profiles, harnesses, runtimes,
    // журнал ленты (H0.4) — у Codex нет своего читателя транскриптов: ресинк идёт из него
    ...(opts.feed ? { feedJournal: new FeedJournal(join(home, 'feeds')) } : {}),
    ...(opts.harnessOfProfile ? { harnessOfProfile: (p) => (p === 'codex' ? 'codex' : undefined) } : {}),
    sessionFactory: () => { throw new Error('сессия Codex — фабрика Claude не нужна'); },
  });
  const port = await server.start();
  stands.push(async () => {
    await server.stop();
    await runtimes.stop().catch(() => undefined);
    rmSync(home, { recursive: true, force: true });
  });
  return { home, server, manager, runtimes, port };
}

/** Все кадры стенда проходят схему протокола — как у клиента (parseFrame). */
function expectValid(c: Client): void {
  for (const f of c.frames) {
    const r = parseFrame(f);
    expect(r.ok, `${'type' in f ? f.type : 'ack'}: ${JSON.stringify(f).slice(0, 200)}`).toBe(true);
  }
}

describe('первая нить Codex через сокет (H1.2)', () => {
  it('session.new {harness: codex} → сразу session.init с id нити и idle, до хода; в сводке provider и harness; кадры проходят схему', async () => {
    const s = await stand();
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const hello = c.of('event:hello')[0]!;
    expect(hello.harnesses?.find((h) => h.id === 'codex')).toMatchObject({ installed: true, caps: { topology: 'server-per-account' } });

    const made = await c.req({ type: 'cmd:session.new', name: 'codex', profile: 'codex', harness: 'codex', cwd: s.home, model: 'gpt-5-codex' });
    expect(made.ok).toBe(true);
    const sid = String(made.data?.['sessionId']);
    const init = (await until(c, 'event:session.init', sid))[0]!;
    expect(init).toMatchObject({
      type: 'event:session.init', sessionId: sid, harness: 'codex', model: 'gpt-5-codex', tools: [], mcpServers: [], claudeSessionId: expect.any(String),
    });
    // паспорту — seq, порядок в потоке сессии без дыр; ничего не отвергнуто схемой
    const seqs = c.frames.filter(isEvent).filter((f) => f.sessionId === sid).map((f) => f.seq);
    expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
    expect(c.of('event:error', sid)).toEqual([]);

    // до первого хода: idle, паспорт с id нити — в сводке то же
    await until(c, 'event:session.state', sid, 2);
    const list = await c.req({ type: 'cmd:session.list' });
    const summary = (list.data?.['sessions'] as Array<Record<string, unknown>>).find((x) => x['id'] === sid)!;
    expect(summary).toMatchObject({ state: 'idle', provider: 'codex', harness: 'codex', profile: 'codex', claudeSessionId: init.claudeSessionId });
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts: 1, seq: 0, type: 'event:session.created', session: summary }).success).toBe(true);
    expect(s.manager.liveCount()).toBe(0); // рантайм — не процесс claude

    // ход: размышления сводкой, текст, shell и apply_patch с результатами, итог
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Сделай обзор папки и наложи патч' });
    const result = (await until(c, 'event:turn.result', sid))[0];
    expect(result).toMatchObject({ type: 'event:turn.result', subtype: 'success' }); // как у Claude: окно судит об успехе по success
    expect(c.of('event:stream.delta', sid).some((f) => f.kind === 'thinking')).toBe(true);
    expect(c.of('event:stream.delta', sid).some((f) => f.kind === 'text')).toBe(true);
    const toolUses = (evs: Of<'event:message.assistant'>[]) => evs.map((f) => f.block).filter((b): b is Extract<typeof b, { type: 'tool_use' }> => b.type === 'tool_use');
    const tools = toolUses(c.of('event:message.assistant', sid));
    expect(tools).toEqual([
      expect.objectContaining({ type: 'tool_use', name: 'shell', input: { command: 'ls -la', cwd: s.home } }),
      expect.objectContaining({ type: 'tool_use', name: 'apply_patch', input: { changes: [{ path: 'src/app.ts', kind: 'update', diff: expect.stringContaining('@@') }] } }),
    ]);
    const results = c.of('event:message.user', sid);
    expect(results[0]).toMatchObject({ toolUseId: tools[0]!.id, result: { output: expect.stringContaining('README.md'), exitCode: 0, durationMs: expect.any(Number) } });
    expect(results[1]).toMatchObject({ toolUseId: tools[1]!.id, result: { status: 'completed' } });
    expect(c.of('event:message.assistant', sid).some((f) => f.block.type === 'thinking')).toBe(true);
    expect(c.of('event:message.assistant', sid).some((f) => f.block.type === 'text' && f.block.text.includes('правка применена'))).toBe(true);
    await until(c, 'event:session.state', sid, 4);
    expect(s.manager.get(sid)).toMatchObject({ state: 'idle' });
    // журнал поддельного: один thread/start с cwd и моделью, один turn/start с текстом
    expect(sent(s.home, 'thread/start').map((e) => e.params as Params)).toEqual([expect.objectContaining({ cwd: s.home, model: 'gpt-5-codex' })]);
    expect(sent(s.home, 'turn/start').map((e) => (e.params as Params)['input'])).toEqual([[{ type: 'text', text: 'Сделай обзор папки и наложи патч' }]]);
    expect(sent(s.home, 'initialize')).toHaveLength(1);
    expectValid(c);
    c.close();
  });

  it('вторая сессия того же аккаунта — в том же процессе: одно рукопожатие в журнале поддельного, две нити; ресинк — из журнала ленты', async () => {
    const s = await stand({ feed: true });
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const first = await c.req({ type: 'cmd:session.new', name: 'первая', profile: 'codex', harness: 'codex', cwd: s.home });
    const a = String(first.data?.['sessionId']);
    await until(c, 'event:session.init', a);
    await c.req({ type: 'cmd:message.send', sessionId: a, text: 'Обзор папки' });
    await until(c, 'event:turn.result', a);
    const second = await c.req({ type: 'cmd:session.new', name: 'вторая', profile: 'codex', harness: 'codex', cwd: s.home });
    const b = String(second.data?.['sessionId']);
    const initB = (await until(c, 'event:session.init', b))[0]!;
    await c.req({ type: 'cmd:message.send', sessionId: b, text: 'Обзор ещё раз' });
    await until(c, 'event:turn.result', b);
    // один процесс на аккаунт: initialize один, thread/start два, turn/start по числу реплик
    await sleep(50);
    expect(journal(s.home).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(1);
    expect(sent(s.home, 'thread/start')).toHaveLength(2);
    expect(sent(s.home, 'turn/start')).toHaveLength(2);
    const initA = c.of('event:session.init', a)[0]!;
    // каждая реплика — в свою нить
    expect(sent(s.home, 'turn/start').map((e) => (e.params as Params)['threadId']))
      .toEqual([initA.claudeSessionId, initB.claudeSessionId]);
    expect(s.runtimes.liveCount()).toBe(1);
    expect(s.runtimes.forProfile('codex')?.threadCount).toBe(2);

    // ресинк: лента Codex — из журнала supervisor'а (H0.4), предметы те же, что видел первый клиент
    const fresh = await connect(s.port);
    const hello = await fresh.req({ type: 'cmd:hello', lastSeq: { [a]: 0 } });
    expect(hello.ok).toBe(true);
    const got = await fresh.req({ type: 'cmd:transcript.get', sessionId: a });
    const items = got.data?.['items'] as TranscriptItem[];
    expect(items.map((i) => i.kind)).toEqual(['user', 'thinking', 'text', 'tool-use', 'text']);
    expect(items[0]).toMatchObject({ kind: 'user', data: { text: 'Обзор папки' } });
    expect(items[3]).toMatchObject({ kind: 'tool-use', data: { name: 'shell', input: { command: 'ls -la' }, done: true, isError: false } });
    expect((items[3]!.data['result'] as Params)['output']).toContain('README.md');
    expectValid(c);
    expectValid(fresh);
    c.close();
    fresh.close();
  });

  it('stop → dead и отписка; wake → respawn с thread/resume того же id; счётчик ссылок и процесс', async () => {
    const s = await stand({ harnessOfProfile: true });
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    // харнес — из аккаунта: окно harness не шлёт
    const made = await c.req({ type: 'cmd:session.new', name: 'codex', profile: 'codex', cwd: s.home });
    const sid = String(made.data?.['sessionId']);
    const init = (await until(c, 'event:session.init', sid))[0]!;
    expect(init).toMatchObject({ harness: 'codex' });
    expect(s.manager.get(sid)).toMatchObject({ harness: 'codex', provider: 'codex' });
    const rt = s.runtimes.forProfile('codex')!;
    expect(rt.threadCount).toBe(1);
    const stop = await c.req({ type: 'cmd:session.stop', sessionId: sid });
    expect(stop.ok).toBe(true);
    await until(c, 'event:session.state', sid, 3);
    expect(s.manager.get(sid)).toMatchObject({ state: 'dead' });
    expect(rt.threadCount).toBe(0);
    expect(sent(s.home, 'thread/unsubscribe')).toHaveLength(1);
    const woken = await c.req({ type: 'cmd:session.wake', sessionId: sid });
    expect(woken.data?.['result']).toBe('woken');
    const again = (await until(c, 'event:session.init', sid, 2))[1]!;
    expect(again).toMatchObject({ claudeSessionId: init.claudeSessionId, harness: 'codex' });
    expect(sent(s.home, 'thread/resume').map((e) => (e.params as Params)['threadId'])).toEqual([init.claudeSessionId]);
    expect(rt.threadCount).toBe(1);
    expectValid(c);
    c.close();
  });

  it('смерть процесса app-server: сессия dead с одним ENGINE_EXIT; сообщение поднимает новый процесс и thread/resume', async () => {
    const s = await stand();
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', name: 'codex', profile: 'codex', harness: 'codex', cwd: s.home });
    const sid = String(made.data?.['sessionId']);
    const init = (await until(c, 'event:session.init', sid))[0]!;
    const rt = s.runtimes.forProfile('codex')!;
    process.kill(rt.pid!, 'SIGKILL');
    await until(c, 'event:error', sid);
    await until(c, 'event:session.state', sid, 3);
    await sleep(50);
    expect(c.of('event:error', sid).map((f) => f.code)).toEqual(['ENGINE_EXIT']);
    expect(s.manager.get(sid)?.state).toBe('dead');
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Обзор после смерти' });
    await until(c, 'event:turn.result', sid);
    expect(sent(s.home, 'thread/resume').map((e) => (e.params as Params)['threadId'])).toEqual([init.claudeSessionId]);
    expect(journal(s.home).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(2);
    expect(s.manager.get(sid)).toMatchObject({ state: 'idle', claudeSessionId: init.claudeSessionId });
    expectValid(c);
    c.close();
  });

  it('без рантайма у харнеса — sessionFactory, как раньше (тест H0.3 не сломан): harness есть, provider не подставляем', async () => {
    const manager = new SessionManager();
    let factoryCalls = 0;
    const profiles = new ProfileRegistry([{ name: 'codex', displayName: 'Codex', model: 'gpt-5-codex' }]);
    const server = new WssServer(manager, {
      port: 0, profiles,
      harnesses: new HarnessRegistry({ env: { PERIMETER_CODEX_BIN: `node "${FAKE}"` }, sdkVersion: () => undefined }),
      harnessOfProfile: (p) => (p === 'codex' ? 'codex' : undefined),
      sessionFactory: () => { factoryCalls++; return () => ({ [Symbol.asyncIterator]: () => (async function* () { await sleep(300); })(), interrupt: async () => undefined }); },
    });
    const port = await server.start();
    stands.push(() => server.stop());
    const c = await connect(port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', name: 'codex', profile: 'codex' });
    expect(made.ok).toBe(true);
    expect(factoryCalls).toBe(1);
    expect(manager.get(String(made.data?.['sessionId']))).toMatchObject({ harness: 'codex' });
    expect(manager.get(String(made.data?.['sessionId']))?.provider).toBeUndefined(); // рантайма не было — провайдер не наш
    expect(manager.liveCount()).toBe(1);
    c.close();
  });

  it('аккаунт Codex без установленного бинарника — HARNESS_UNAVAILABLE до всяких изменений, сессия не заводится', async () => {
    const manager = new SessionManager();
    const profiles = new ProfileRegistry([{ name: 'codex', displayName: 'Codex', model: 'gpt-5-codex' }]);
    const server = new WssServer(manager, {
      port: 0, profiles,
      harnesses: new HarnessRegistry({ env: {}, sdkVersion: () => undefined }),
      harnessOfProfile: (p) => (p === 'codex' ? 'codex' : undefined),
      runtimes: new CodexRuntimes({ codexHome: () => undefined, bin: BIN }),
      sessionFactory: () => { throw new Error('не должно звать'); },
    });
    const port = await server.start();
    stands.push(() => server.stop());
    const c = await connect(port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', name: 'codex', profile: 'codex' });
    expect(made).toMatchObject({ ok: false, code: 'HARNESS_UNAVAILABLE' });
    expect(made.message).toContain('не установлен');
    expect(manager.list()).toEqual([]);
    c.close();
  });
});
