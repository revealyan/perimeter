// H2.2 через сокет: сессия Gemini на поддельном ACP-агенте (scripts/fake-acp-agent.mjs) — session.new с рантаймом,
// паспорт с id сессии и режимами до первого хода, кадры текста/размышлений/run_shell_command/write_file с дифом,
// контекст (event:session.usage) и итог со стоимостью, остановка через session/cancel, ход с ошибкой и stopReason,
// общий процесс на аккаунт, журнал ленты на ресинке, смерть и пробуждение через session/load. Новый файл: wss.spec.ts,
// wss-harness.spec.ts и wss-codex.spec.ts не правятся.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { vi } from 'vitest';
// Мигал под нагрузкой всего набора (18–21.12: падал почти в каждом полном прогоне, отдельно всегда зелёный):
// сценарий длинный — паспорт, ход, interrupt,(cancel), закрытие карточки, idle, второй ход — и на настоящих сокетах
// не укладывается в 5 с по умолчанию, когда 230 файлов идут параллельно. Логика не менялась.
vi.setConfig({ testTimeout: 30_000 });
import WebSocket from 'ws';
import { EventSchema, PROTOCOL_VERSION, isEvent, parseFrame, type Event, type Frame } from '@perimeter/protocol';
import { SessionManager } from './session/manager.js';
import { HarnessRegistry } from './harness/registry.js';
import { AcpRuntimes, type AcpRuntime } from './harness/acp/runtime.js';
import { ProfileRegistry } from './profiles.js';
import { WssServer } from './wss.js';
import { FeedJournal } from './feed/journal.js';
import type { TranscriptItem } from './transcript.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake-acp-agent.mjs');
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
/** Дождаться кадра сессии по условию (например, открытого вызова инструмента). */
async function untilFrame(c: Client, sid: string, test: (f: Event) => boolean, what: string, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!c.frames.some((f) => isEvent(f) && f.sessionId === sid && test(f))) {
    if (Date.now() > end) throw new Error(`не дождались: ${what}`);
    await sleep(15);
  }
}

async function until<T extends Event['type']>(c: Client, type: T, sid: string, n = 1, ms = 10_000): Promise<Array<Extract<Event, { type: T }>>> {
  const end = Date.now() + ms;
  while (c.of(type, sid).length < n) {
    if (Date.now() > end) throw new Error(`не дождались ${type} × ${n} у ${sid}`);
    await sleep(15);
  }
  return c.of(type, sid);
}

type Params = Record<string, unknown>;
type J = { ts: number; dir: 'in' | 'out'; kind: string; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown };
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
  runtimes: AcpRuntimes;
  port: number;
}
const stands: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of stands.splice(0)) await stop(); });

/** Стенд: менеджер, реестр харнесов с установленным поддельным Gemini, профиль-аккаунт gemini, рантайм на его папке FAKE_ACP_HOME. */
async function stand(opts: { feed?: boolean; env?: Record<string, string>; bin?: string } = {}): Promise<Stand> {
  const home = mkdtempSync(join(tmpdir(), 'wss-acp-'));
  const manager = new SessionManager(0, { maxLive: 1 });
  const runtimes = new AcpRuntimes({
    bin: BIN,
    env: () => ({ FAKE_ACP_HOME: home, FAKE_ACP_TICK_MS: '5', FAKE_ACP_LONG_MS: '400', FAKE_ACP_NAME: 'gemini-cli', ...opts.env }),
    idleMs: 0,
    onStderr: () => undefined, // stderr процесса шёл бы в журнал supervisor'а с префиксом [gemini] — тесту не нужен
  });
  const harnesses = new HarnessRegistry({ env: { PERIMETER_GEMINI_BIN: opts.bin ?? `node "${FAKE}"` }, sdkVersion: () => undefined });
  const profiles = new ProfileRegistry([{ name: 'gemini', displayName: 'Gemini · Google', description: 'gemini.google.com', model: 'gemini-2.5-pro' }]);
  const server = new WssServer(manager, {
    port: 0, profiles, harnesses, runtimes,
    // журнал ленты (H0.4) — у Gemini нет читаемой истории по ACP: ресинк идёт из него
    ...(opts.feed ? { feedJournal: new FeedJournal(join(home, 'feeds')) } : {}),
    // аккаунт «gemini» — сессии Gemini (окно harness не шлёт); Claude-аккаунты — как раньше
    harnessOfProfile: (p) => (p === 'gemini' ? 'gemini' : undefined),
    sessionFactory: () => { throw new Error('сессия Gemini — фабрика Claude не нужна'); },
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

const MODES = [{ id: 'default', name: 'Default' }, { id: 'auto_edit', name: 'Auto Edit' }, { id: 'yolo', name: 'Yolo' }, { id: 'plan', name: 'Plan' }];

describe('первая сессия Gemini через сокет (H2.2)', () => {
  it('session.new {harness: gemini} → сразу session.init с id сессии, режимами и idle, до хода; в сводке harness без provider; кадры проходят схему', async () => {
    const s = await stand();
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const hello = c.of('event:hello')[0]!;
    expect(hello.harnesses?.find((h) => h.id === 'gemini')).toMatchObject({ installed: true, caps: { topology: 'server-per-account', modes: 'acp' } });

    const made = await c.req({ type: 'cmd:session.new', name: 'gemini: обзор папки', profile: 'gemini', harness: 'gemini', cwd: s.home, model: 'gemini-2.5-pro' });
    expect(made.ok).toBe(true);
    const sid = String(made.data?.['sessionId']);
    const init = (await until(c, 'event:session.init', sid))[0]!;
    expect(init).toMatchObject({
      type: 'event:session.init', sessionId: sid, harness: 'gemini', model: 'gemini-2.5-pro', permissionMode: 'default', tools: [], mcpServers: [], modes: MODES,
      claudeSessionId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(init).not.toHaveProperty('provider');
    // паспорту — seq, порядок в потоке сессии без дыр; ничего не отвергнуто схемой
    const seqs = c.frames.filter(isEvent).filter((f) => f.sessionId === sid).map((f) => f.seq);
    expect(seqs).toEqual([...new Set(seqs)].sort((a, b) => a - b));
    expect(c.of('event:error', sid)).toEqual([]);

    // до первого хода: idle, паспорт с id сессии ACP — в сводке то же; harness есть, provider не пишется
    await until(c, 'event:session.state', sid, 2);
    const list = await c.req({ type: 'cmd:session.list' });
    const summary = (list.data?.['sessions'] as Array<Record<string, unknown>>).find((x) => x['id'] === sid)!;
    expect(summary).toMatchObject({ state: 'idle', harness: 'gemini', profile: 'gemini', claudeSessionId: init.claudeSessionId });
    expect(summary).not.toHaveProperty('provider');
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts: 1, seq: 0, type: 'event:session.created', session: summary }).success).toBe(true);
    expect(s.manager.get(sid)).toMatchObject({ state: 'idle', harness: 'gemini', claudeSessionId: init.claudeSessionId });
    expect(s.manager.get(sid)?.provider).toBeUndefined();
    expect(s.manager.liveCount()).toBe(0); // рантайм — не процесс claude

    // ход: размышления, текст, run_shell_command и write_file с дифом (виден с карточки, до результата), итог
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Сделай обзор папки' });
    const result = (await until(c, 'event:turn.result', sid))[0];
    expect(result).toMatchObject({ type: 'event:turn.result', subtype: 'success', totalCostUsd: 0.0021, durationMs: expect.any(Number) });
    expect(c.of('event:stream.delta', sid).some((f) => f.kind === 'thinking')).toBe(true);
    expect(c.of('event:stream.delta', sid).some((f) => f.kind === 'text')).toBe(true);
    const toolUses = (evs: Array<Event>) => evs.map((f) => (f.type === 'event:message.assistant' ? f.block : null)).filter((b): b is Extract<typeof b, { type: 'tool_use' }> => b?.type === 'tool_use');
    const tools = toolUses(c.of('event:message.assistant', sid));
    expect(tools).toEqual([
      expect.objectContaining({ type: 'tool_use', name: 'run_shell_command', input: { command: 'ls -la' } }),
      expect.objectContaining({ type: 'tool_use', name: 'write_file', input: { file_path: 'src/app.ts', content: expect.stringContaining('greet'), diff: { path: 'src/app.ts', oldText: expect.stringContaining('${name}`'), newText: expect.stringContaining('${name}!') } } }),
    ]);
    const results = c.of('event:message.user', sid);
    expect(results[0]).toMatchObject({ toolUseId: tools[0]!.id, result: { output: expect.stringContaining('README.md'), exitCode: 0 } });
    expect(results[1]).toMatchObject({ toolUseId: tools[1]!.id, result: { written: true } });
    expect(c.of('event:message.assistant', sid).some((f) => f.block.type === 'thinking' && f.block.thinking.includes('Пользователь просит обзор'))).toBe(true);
    expect(c.of('event:message.assistant', sid).some((f) => f.block.type === 'text' && f.block.text.includes('небольшой проект на Node'))).toBe(true);
    // контекст: токены окна и стоимость — отдельным кадром, до итога
    const order = c.frames.filter(isEvent).filter((f) => f.sessionId === sid).map((f) => f.type);
    expect(order.indexOf('event:session.usage')).toBeGreaterThan(order.lastIndexOf('event:message.assistant'));
    expect(order.indexOf('event:session.usage')).toBeLessThan(order.indexOf('event:turn.result'));
    expect(c.of('event:session.usage', sid)).toEqual([expect.objectContaining({ type: 'event:session.usage', used: 1200, size: 1_048_576, costUsd: 0.0021 })]);
    await until(c, 'event:session.state', sid, 4);
    expect(s.manager.get(sid)).toMatchObject({ state: 'idle' });
    expect(c.of('event:error', sid)).toEqual([]);
    // журнал поддельного: одно рукопожатие, один session/new с cwd, один session/prompt с текстом
    expect(sent(s.home, 'initialize')).toHaveLength(1);
    expect(sent(s.home, 'session/new').map((e) => e.params as Params)).toEqual([expect.objectContaining({ cwd: s.home, mcpServers: [] })]);
    expect(sent(s.home, 'session/prompt').map((e) => (e.params as Params)['prompt'])).toEqual([[{ type: 'text', text: 'Сделай обзор папки' }]]);
    expectValid(c);
    c.close();
  });

  it('карточка вызова приходит с tool_call, до результата: в потоке tool_use раньше результата этого же вызова', async () => {
    const s = await stand();
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', profile: 'gemini', harness: 'gemini', cwd: s.home });
    const sid = String(made.data?.['sessionId']);
    await until(c, 'event:session.init', sid);
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Обзор папки' });
    await until(c, 'event:turn.result', sid);
    const flow = c.frames.filter(isEvent).filter((f) => f.sessionId === sid);
    const first = flow.findIndex((f) => f.type === 'event:message.assistant' && f.block.type === 'tool_use');
    const done = flow.findIndex((f) => f.type === 'event:message.user');
    const activity = flow.findIndex((f) => f.type === 'event:stream.delta' && f.kind === 'input_json' && f.tool === 'run_shell_command');
    expect(activity).toBeGreaterThan(-1); // «выполняет run_shell_command…»
    expect(first).toBeGreaterThan(activity);
    expect(done).toBeGreaterThan(first);
    expectValid(c);
    c.close();
  });

  it('cmd:interrupt → session/cancel → «остановлено» (interrupted), агент отвечает cancelled; следующая реплика — новый ход', async () => {
    const s = await stand({ env: { FAKE_ACP_LONG_MS: '60000' } });
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', profile: 'gemini', harness: 'gemini', cwd: s.home });
    const sid = String(made.data?.['sessionId']);
    await until(c, 'event:session.init', sid);
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Долго что-то делай' });
    await until(c, 'event:stream.delta', sid, 3);
    expect(s.manager.get(sid)?.state).toBe('working');
    // вызов инструмента должен быть открыт к моменту прерывания — иначе закрывать нечего и «прервано» не придёт;
    // под нагрузкой (windows-latest, релизы 0.3.35/0.3.40) interrupt обгонял tool_call
    await untilFrame(c, sid, (f) => f.type === 'event:message.assistant' && f.block?.type === 'tool_use', 'открытый вызов инструмента');
    const stop = await c.req({ type: 'cmd:interrupt', sessionId: sid });
    expect(stop.ok).toBe(true);
    const result = (await until(c, 'event:turn.result', sid))[0];
    expect(result).toMatchObject({ type: 'event:turn.result', subtype: 'interrupted', interrupted: true });
    expect(result).not.toHaveProperty('isError');
    expect(c.of('event:session.state', sid).map((f) => f.state)).toContain('interrupted');
    // инструмент в работе агент не завершил: карточку закрываем сами — «прервано», не «выполняется» навсегда и не ошибка.
    // Закрытие карточки приходит после «остановлено» и не всегда раньше следующей строки теста — дожидаться (10.12: 2 из 6 прогонов)
    const cut = (await until(c, 'event:message.user', sid))[0]!;
    expect(cut).toMatchObject({ toolUseId: expect.any(String), result: { stdout: '', stderr: '', interrupted: true } });
    expect(cut.isError).toBeUndefined();
    await until(c, 'event:session.state', sid, 5);
    expect(s.manager.get(sid)?.state).toBe('idle');
    // на проводе: cancel ушёл раньше ответа на промпт, и ответ — cancelled
    const j = journal(s.home);
    const cancelAt = j.findIndex((e) => e.dir === 'in' && e.method === 'session/cancel');
    const answeredAt = j.findIndex((e, i) => i > cancelAt && e.dir === 'out' && e.method === 'session/prompt' && (e.result as Params)['stopReason'] === 'cancelled');
    expect(cancelAt).toBeGreaterThan(-1);
    expect(answeredAt).toBeGreaterThan(cancelAt);
    expect((j[cancelAt]!.params as Params)['sessionId']).toBe(s.manager.get(sid)!.claudeSessionId);
    // следующая реплика — новый ход в той же сессии
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Обзор папки' });
    await until(c, 'event:turn.result', sid, 2);
    expect(sent(s.home, 'session/prompt')).toHaveLength(2);
    expect(c.of('event:error', sid)).toEqual([]);
    expectValid(c);
    c.close();
  });

  it('«ошибк» → ход с ошибкой и stopReason (max_turn_requests); «лимит» → контекст большим числом; сессия снова idle', async () => {
    const s = await stand();
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', profile: 'gemini', harness: 'gemini', cwd: s.home });
    const sid = String(made.data?.['sessionId']);
    await until(c, 'event:session.init', sid);
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Покажи ошибку' });
    const failed = (await until(c, 'event:turn.result', sid))[0];
    expect(failed).toMatchObject({ type: 'event:turn.result', subtype: 'failed', isError: true, stopReason: 'max_turn_requests', result: expect.stringContaining('max_turn_requests') });
    expect(failed).not.toHaveProperty('interrupted');
    expect(c.of('event:session.usage', sid)).toEqual([expect.objectContaining({ used: 1_040_000, size: 1_048_576 })]);
    await until(c, 'event:session.state', sid, 4);
    expect(s.manager.get(sid)?.state).toBe('idle');
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Покажи лимит' });
    await until(c, 'event:turn.result', sid, 2);
    expect(c.of('event:session.usage', sid).at(-1)).toMatchObject({ used: 990_000, size: 1_048_576, costUsd: 0.0842 });
    expectValid(c);
    c.close();
  });

  it('вторая сессия того же аккаунта — в том же процессе: одно рукопожатие, два session/new; ресинк — из журнала ленты', async () => {
    const s = await stand({ feed: true });
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    // харнес — из аккаунта: окно harness не шлёт
    const first = await c.req({ type: 'cmd:session.new', name: 'первая', profile: 'gemini', cwd: s.home });
    const a = String(first.data?.['sessionId']);
    const initA = (await until(c, 'event:session.init', a))[0]!;
    expect(initA.harness).toBe('gemini');
    await c.req({ type: 'cmd:message.send', sessionId: a, text: 'Обзор папки' });
    await until(c, 'event:turn.result', a);
    const second = await c.req({ type: 'cmd:session.new', name: 'вторая', profile: 'gemini', cwd: s.home });
    const b = String(second.data?.['sessionId']);
    const initB = (await until(c, 'event:session.init', b))[0]!;
    await c.req({ type: 'cmd:message.send', sessionId: b, text: 'Обзор ещё раз' });
    await until(c, 'event:turn.result', b);
    // один процесс на аккаунт: initialize один, session/new два, session/prompt по числу реплик
    await sleep(50);
    expect(journal(s.home).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(1);
    expect(sent(s.home, 'session/new')).toHaveLength(2);
    expect(sent(s.home, 'session/prompt').map((e) => (e.params as Params)['sessionId'])).toEqual([initA.claudeSessionId, initB.claudeSessionId]);
    expect(s.runtimes.liveCount()).toBe(1);
    expect(s.runtimes.forProfile('gemini')?.sessionCount).toBe(2);
    expect(initA.claudeSessionId).not.toBe(initB.claudeSessionId);

    // ресинк: лента Gemini — из журнала supervisor'а (H0.4), предметы те же, что видел первый клиент
    const fresh = await connect(s.port);
    const hello = await fresh.req({ type: 'cmd:hello', lastSeq: { [a]: 0 } });
    expect(hello.ok).toBe(true);
    const got = await fresh.req({ type: 'cmd:transcript.get', sessionId: a });
    const items = got.data?.['items'] as TranscriptItem[];
    expect(items.map((i) => i.kind)).toEqual(['user', 'thinking', 'text', 'tool-use', 'tool-use', 'text']);
    expect(items[0]).toMatchObject({ kind: 'user', data: { text: 'Обзор папки' } });
    expect(items[3]).toMatchObject({ kind: 'tool-use', data: { name: 'run_shell_command', input: { command: 'ls -la' }, done: true, isError: false } });
    expect((items[3]!.data['result'] as Params)['output']).toContain('README.md');
    expect(items[4]).toMatchObject({ kind: 'tool-use', data: { name: 'write_file', done: true, isError: false, input: { diff: { path: 'src/app.ts' } } } });
    expectValid(c);
    expectValid(fresh);
    c.close();
    fresh.close();
  });

  it('stop → dead и отписка; wake → session/load того же id; счётчик ссылок и процесс', async () => {
    const s = await stand();
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', name: 'gemini', profile: 'gemini', cwd: s.home });
    const sid = String(made.data?.['sessionId']);
    const init = (await until(c, 'event:session.init', sid))[0]!;
    expect(init).toMatchObject({ harness: 'gemini' });
    expect(s.manager.get(sid)).toMatchObject({ harness: 'gemini' });
    const rt = s.runtimes.forProfile('gemini') as AcpRuntime;
    expect(rt.sessionCount).toBe(1);
    const stop = await c.req({ type: 'cmd:session.stop', sessionId: sid });
    expect(stop.ok).toBe(true);
    await until(c, 'event:session.state', sid, 3);
    expect(s.manager.get(sid)).toMatchObject({ state: 'dead' });
    expect(rt.sessionCount).toBe(0);
    const woken = await c.req({ type: 'cmd:session.wake', sessionId: sid });
    expect(woken.data?.['result']).toBe('woken');
    const again = (await until(c, 'event:session.init', sid, 2))[1]!;
    expect(again).toMatchObject({ claudeSessionId: init.claudeSessionId, harness: 'gemini', modes: MODES });
    expect(sent(s.home, 'session/load').map((e) => e.params as Params)).toEqual([expect.objectContaining({ sessionId: init.claudeSessionId, cwd: s.home })]);
    expect(sent(s.home, 'session/new')).toHaveLength(1); // та же сессия, не новая
    expect(rt.sessionCount).toBe(1);
    expectValid(c);
    c.close();
  });

  it('смерть процесса агента: сессия dead с одним ENGINE_EXIT; сообщение поднимает новый процесс и session/load', async () => {
    const s = await stand();
    const c = await connect(s.port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    const made = await c.req({ type: 'cmd:session.new', profile: 'gemini', harness: 'gemini', cwd: s.home });
    const sid = String(made.data?.['sessionId']);
    const init = (await until(c, 'event:session.init', sid))[0]!;
    const rt = s.runtimes.forProfile('gemini')!;
    process.kill(rt.pid!, 'SIGKILL');
    await until(c, 'event:error', sid);
    await until(c, 'event:session.state', sid, 3);
    await sleep(50);
    expect(c.of('event:error', sid).map((f) => f.code)).toEqual(['ENGINE_EXIT']);
    expect(s.manager.get(sid)?.state).toBe('dead');
    expect(rt.alive).toBe(false);
    await c.req({ type: 'cmd:message.send', sessionId: sid, text: 'Обзор после смерти' });
    await until(c, 'event:turn.result', sid);
    expect(sent(s.home, 'session/load').map((e) => (e.params as Params)['sessionId'])).toEqual([init.claudeSessionId]);
    expect(journal(s.home).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(2);
    expect(s.manager.get(sid)).toMatchObject({ state: 'idle', claudeSessionId: init.claudeSessionId });
    expectValid(c);
    c.close();
  });

  it('без установленного бинарника — HARNESS_UNAVAILABLE до всяких изменений, сессия не заводится', async () => {
    const manager = new SessionManager();
    const profiles = new ProfileRegistry([{ name: 'gemini', displayName: 'Gemini', model: 'gemini-2.5-pro' }]);
    const runtimes = new AcpRuntimes({ bin: BIN, idleMs: 0 }); // процесс не поднимется: отказ раньше
    const server = new WssServer(manager, {
      port: 0, profiles,
      harnesses: new HarnessRegistry({ env: {}, sdkVersion: () => undefined }),
      harnessOfProfile: (p) => (p === 'gemini' ? 'gemini' : undefined),
      runtimes,
      sessionFactory: () => { throw new Error('не должно звать'); },
    });
    const port = await server.start();
    stands.push(async () => { await server.stop(); await runtimes.stop().catch(() => undefined); });
    const c = await connect(port);
    await c.req({ type: 'cmd:hello', lastSeq: {} });
    expect(c.of('event:hello')[0]!.harnesses?.find((h) => h.id === 'gemini')).toMatchObject({ installed: false });
    const made = await c.req({ type: 'cmd:session.new', profile: 'gemini' });
    expect(made).toMatchObject({ ok: false, code: 'HARNESS_UNAVAILABLE' });
    expect(made.message).toContain('не установлен');
    expect(manager.list()).toEqual([]);
    expect(runtimes.liveCount()).toBe(0);
    c.close();
  });
});
