// Настоящий движок в хосте (срез 1, шаг 4): SessionDriver + настоящий хост + настоящий хаб на настоящих сокетах;
// вместо Claude Code — подставной запрос (testkit.ts): сценарий — генератор сообщений SDK, как их отдаёт query().
// Команды клиента идут путём продукта: клиент → хаб (dispatch) → канал → хост → движок; поток — обратно в журнал.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, type HubWithHost } from '@perimeter/hub';
import type { SdkMsg, TakenMessage } from '@perimeter/engine';
import { FileSeedStore, SessionDriver, startEngineHost, type EngineHost, type SessionSeed, type SessionDriverOptions } from './index.js';
import { echo, fakeQuery, initMsg, newIo, resultMsg, sleep, TestClient, textMsg, until, userText, type EchoOptions, type FakeIo } from './testkit.js';

interface Made { seed: SessionSeed; resume: boolean; io: FakeIo }
interface Rig {
  dir: string;
  token: string;
  host: EngineHost;
  driver: SessionDriver;
  url: string;
  /** каждый подставной запрос: с какими сведениями поднимался */
  made: Made[];
  /** сценарий следующего нового запроса; дальше — по id сессии (возобновление тем же сценарием) */
  next: { script: (io: FakeIo) => AsyncGenerator<SdkMsg> } | undefined;
  /** опции драйвера — тот же драйвер (книги учёта) поднимет и перезапущенный хост */
  driverOpts: SessionDriverOptions;
  /** сценарий возобновления для следующей новой сессии (по умолчанию — тот же, что у нового процесса) */
  resumeWith: ((io: FakeIo) => AsyncGenerator<SdkMsg>) | undefined;
  scripts: Map<string, (io: FakeIo) => AsyncGenerator<SdkMsg>>;
}

// ходы на таймерах и сокетах: запас против медленного CI (Windows)
const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 25_000);

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

async function rig(o: { idleTimeoutMs?: number; store?: boolean; probe?: (sessionId: string, fromTs: number, full?: boolean) => TakenMessage[] } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'engine-driver-'));
  const token = randomBytes(8).toString('hex');
  const r: Rig = { dir, token, made: [], next: undefined, resumeWith: undefined, scripts: new Map(), driverOpts: {} } as unknown as Rig;
  const make = (resume: boolean) => (seed: SessionSeed) => {
    const plain = (io: FakeIo) => echo(io);
    const script = resume ? (r.scripts.get(seed.id) ?? plain) : (r.next?.script ?? plain);
    if (!resume) r.scripts.set(seed.id, r.resumeWith ?? script); // новый процесс умер — возобновление идёт своим сценарием
    r.next = undefined;
    const io = newIo();
    r.made.push({ seed: { ...seed }, resume, io });
    return fakeQuery(io, script);
  };
  r.driverOpts = {
    factory: make(false), resumeFactory: make(true),
    ...(o.idleTimeoutMs !== undefined ? { idleTimeoutMs: o.idleTimeoutMs } : {}),
    ...(o.store ? { store: new FileSeedStore(join(dir, 'sessions.json'), 0) } : {}),
    ...(o.probe ? { queueTakenProbe: o.probe } : {}),
  };
  const started = await startEngineHost({ port: 0, token, driver: r.driverOpts });
  Object.assign(r, started);
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } rmSync(dir, { recursive: true, force: true }); });
  return r;
}

async function hubFor(r: Rig): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: r.dir, version: '0.0.0-test', engine: { url: r.url, token: r.token } });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже остановлен */ } });
  return started;
}

async function newSession(r: Rig, c: TestClient, f: Record<string, unknown> = {}): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.dir, model: 'claude-fake', ...f });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  return String((reply['data'] as { sessionId: string }).sessionId);
}

async function subscribe(c: TestClient, sid: string, since?: number): Promise<Record<string, unknown>> {
  const ack = await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid, ...(since !== undefined ? { since } : {}) });
  expect(ack['ok'], JSON.stringify(ack)).toBe(true);
  return ack;
}

/** Сценарий «умер сразу после итога хода»: ответил началом, дождался ещё n реплик в очередь, итог — и процесс ушёл. */
const dieAfterTurn = (received: number, nativeId: string) => async function* (io: FakeIo): AsyncGenerator<SdkMsg> {
  while (io.received.length < 1) { if (io.closed) return; await sleep(5); }
  yield initMsg(nativeId);
  yield textMsg('msg-1', 'начало ответа');
  while (io.received.length < received) { if (io.closed) return; await sleep(5); }
  await sleep(100);
  yield resultMsg('готово');
  return;
};

const journal = (r: Rig, sid: string): Array<Record<string, unknown>> =>
  readFileSync(join(r.dir, `${sid}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as Record<string, unknown>);
const blocks = (lines: Array<Record<string, unknown>>): number => lines.filter((l) => (l['f'] as { type?: string } | undefined)?.type === 'event:message.assistant').length;

describe('SessionDriver: команды клиентов и поток сессии через хаб', () => {
  it('новая сессия: запускается → готова; хаб знает её, клиенту — created и updated; в списке она одна', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c, { name: 'Разбор' });
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    expect(hub.registry.summary(sid)).toMatchObject({ id: sid, name: 'Разбор', model: 'claude-fake', state: 'idle', needs: null });
    await until('created дошёл', () => c.of('event:session.created').length > 0);
    const created = c.of('event:session.created').at(-1)!['session'] as Record<string, unknown>;
    expect(created).toMatchObject({ id: sid, name: 'Разбор', state: 'initializing' });
    await until('updated: готова', () => c.of('event:session.updated').some((f) => (f['session'] as Record<string, unknown>)?.state === 'idle'));
    const list = await c.cmd({ type: 'cmd:session.list' });
    expect(((list['data'] as { sessions: Array<{ id: string }> }).sessions).map((s) => s.id)).toEqual([sid]);
    expect(r.made).toHaveLength(1);
    expect(r.made[0]!.seed).toMatchObject({ id: sid, name: 'Разбор', cwd: r.dir, model: 'claude-fake' });
    c.close();
  });

  it('реплика → ответ: реплика «взята», блок текста, итог хода; состояния working → idle; журнал без повторов', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await subscribe(c, sid);
    const reply = await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' });
    expect(reply['ok'], JSON.stringify(reply)).toBe(true);
    await until('итог хода', () => c.of('event:turn.result').length === 1);
    await until('свободна', () => hub.registry.summary(sid)?.state === 'idle');
    expect(c.items('user')).toEqual([expect.objectContaining({ kind: 'user', data: expect.objectContaining({ text: 'привет', status: 'sent' }) })]);
    expect(c.items('text').map((i) => (i['data'] as { text: string }).text)).toEqual(['ответ 0 на «привет»']);
    expect(c.items('turn')).toHaveLength(1);
    expect(c.of('event:session.state').map((f) => f['state']).slice(-2)).toEqual(['working', 'idle']);
    expect(userText(r.made[0]!.io.received[0]!)).toBe('привет');
    const lines = journal(r, sid);
    const seqs = lines.map((l) => l['seq'] as number);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(lines.map((l) => l['t'])).toContain('u');
    expect(blocks(lines)).toBe(1);
    c.close();
  });

  it('карточка разрешения: пришла клиенту, сессия ждёт; ответ уходит движку, ход доходит до конца', async () => {
    const r = await rig();
    r.next = { script: (io) => echo(io, { ask: true }) };
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'правь' });
    await until('карточка', () => c.of('event:permission.request').length === 1);
    expect(hub.registry.summary(sid)).toMatchObject({ state: 'waiting_permission', needs: 'разрешение: Edit' });
    const requestId = String(c.of('event:permission.request')[0]!['requestId']);
    expect((await c.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId, behavior: 'allow' }))['ok']).toBe(true);
    await until('итог хода', () => c.of('event:turn.result').length === 1);
    await until('свободна', () => hub.registry.summary(sid)?.state === 'idle');
    expect(c.of('event:session.state').map((f) => f['state']).slice(-4)).toEqual(['working', 'waiting_permission', 'working', 'idle']);
    expect((await c.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId, behavior: 'allow' }))['code']).toBe('PERMISSION_NOT_FOUND');
    c.close();
  });

  it('очередь: реплика в занятой сессии — в сводке и элементом «в очереди»; на конце хода — взята, очередь пуста', async () => {
    const r = await rig();
    r.next = { script: (io) => echo(io, { steps: 30, stepMs: 15 }) };
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'первая' });
    await until('ход идёт', () => c.items('text').length >= 1);
    const second = await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'вторая', clientTag: 'q-2' });
    const queue = (second['data'] as { queue?: Array<Record<string, unknown>> }).queue;
    expect(queue).toEqual([expect.objectContaining({ id: 'q-2', text: 'вторая', sent: true })]);
    expect(hub.registry.queue(sid)).toEqual([expect.objectContaining({ id: 'q-2' })]);
    expect(c.items('user').find((i) => (i['data'] as { text: string }).text === 'вторая')?.['data']).toMatchObject({ status: 'queued' });
    await until('второй ход кончился', () => c.of('event:turn.result').length === 2, 8000);
    await until('очередь пуста', () => hub.registry.queue(sid) === undefined);
    // реестр хаба — в процессе, а кадр «взята» идёт клиенту по сокету: ждём кадр, а не проверяем сразу
    await until('реплика «вторая» отмечена взятой', () => (c.items('user').find((i) => (i['data'] as { text: string }).text === 'вторая')?.['data'] as { status?: string } | undefined)?.status === 'sent');
    expect(c.items('text').map((i) => (i['data'] as { text: string }).text).filter((t) => t.endsWith('на «вторая»'))).toHaveLength(30);
    c.close();
  });

  it('процесс умер сразу после итога хода, не взяв реплику из очереди: она не теряется — снова ждёт запуска и уходит новому процессу', async () => {
    const r = await rig();
    r.next = { script: dieAfterTurn(2, 'claude-5') };
    r.resumeWith = (io) => echo(io, { nativeId: 'claude-5' });
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'первая' });
    await until('ход идёт', () => c.items('text').length >= 1);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ждущая', clientTag: 'later' });
    await until('в очереди', () => hub.registry.queue(sid)?.some((x) => x.id === 'later' && x.sent === true) === true);
    await until('процесс умер', () => hub.registry.summary(sid)?.state === 'dead');
    await until('снова ждёт запуска', () => hub.registry.queue(sid)?.some((x) => x.id === 'later' && x.sent === false) === true);
    await c.cmd({ type: 'cmd:session.wake', sessionId: sid });
    // реплика уходит новому процессу, когда тот готов (onReady) — после ответа на wake: ждём, а не проверяем сразу
    await until('новый процесс получил реплику из очереди', () => r.made[1]!.io.received.length === 1, 8000);
    expect(r.made[1]!.io.received.map(userText)).toEqual(['ждущая']);
    await until('реплика из очереди отвечена', () => c.items('turn').length === 1, 8000);
    c.close();
  });

  it('сверка с транскриптом: взятая агентом реплика уходит из очереди и помечается взятой, не взятая — ждёт', async () => {
    const taken: TakenMessage[] = [];
    const r = await rig({ probe: (_sid, fromTs) => taken.filter((t) => t.ts >= fromTs) });
    r.next = { script: (io) => echo(io, { steps: 400, stepMs: 15, nativeId: 'claude-6' }) };
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'первая' });
    await until('ход идёт', () => c.items('text').length >= 1);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'вторая', clientTag: 'a' });
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'третья', clientTag: 'b' });
    await until('обе в очереди', () => hub.registry.queue(sid)?.length === 2);
    const status = (text: string): unknown => c.items('user').find((i) => (i['data'] as { text: string }).text === text)?.['data'];
    expect([status('вторая'), status('третья')]).toEqual([expect.objectContaining({ status: 'queued' }), expect.objectContaining({ status: 'queued' })]);
    taken.push({ text: 'вторая', images: 0, ts: Date.now() }); // агент взял первую из очереди (записал в транскрипт)
    await until('взята ушла из очереди', () => JSON.stringify(hub.registry.queue(sid)?.map((x) => x.id)) === '["b"]');
    await until('отмечена взятой', () => (status('вторая') as { status?: string } | undefined)?.status === 'sent');
    expect(status('третья')).toMatchObject({ status: 'queued' });
    taken.push({ text: 'третья', images: 0, ts: Date.now() });
    await until('очередь пуста', () => hub.registry.queue(sid) === undefined);
    await until('вторая отмечена взятой', () => (status('третья') as { status?: string } | undefined)?.status === 'sent');
    c.close();
  });

  it('перед повтором ждущих реплик: взятые до смерти процесса не повторяются (полный проход транскрипта)', async () => {
    const taken: TakenMessage[] = [];
    const r = await rig({ probe: (_sid, fromTs, full) => (full ? takenAll : taken).filter((t) => t.ts >= fromTs) });
    const takenAll: TakenMessage[] = [];
    r.next = { script: dieAfterTurn(3, 'claude-8') };
    r.resumeWith = (io) => echo(io, { nativeId: 'claude-8' });
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'первая' });
    await until('ход идёт', () => c.items('text').length >= 1);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'взята', clientTag: 'x' });
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'не взята', clientTag: 'y' });
    await until('процесс умер', () => hub.registry.summary(sid)?.state === 'dead');
    // агент успел взять «взята» до смерти процесса — знает только полный проход транскрипта
    takenAll.push({ text: 'взята', images: 0, ts: Date.now() });
    await c.cmd({ type: 'cmd:session.wake', sessionId: sid });
    await until('новый процесс получил оставшуюся', () => r.made[1]!.io.received.map(userText).length === 1, 8000);
    expect(r.made[1]!.io.received.map(userText)).toEqual(['не взята']);
    await until('очередь пуста', () => hub.registry.queue(sid) === undefined);
    c.close();
  });

  it('рестарт хаба посреди хода: движок не перезапускался, клиент с курсором догоняется, в журнале каждая запись одна', async () => {
    const r = await rig();
    const steps = 40;
    r.next = { script: (io) => echo(io, { steps, stepMs: 15 }) };
    const first = await hubFor(r);
    const c1 = await TestClient.open(first.server.url);
    await c1.hello();
    const sid = await newSession(r, c1);
    await subscribe(c1, sid);
    await c1.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'длинный ход' });
    await until('начало хода', () => c1.items('text').length >= 5);
    const cursor = c1.lastSeq(sid);
    await first.server.close();
    await until('ход дошел до конца без хаба', () => r.made[0]!.io.turns === 1, 8000);
    expect(r.made).toHaveLength(1);
    const second = await hubFor(r);
    const c2 = await TestClient.open(second.server.url);
    await c2.hello();
    const ack = await c2.cmd({ type: 'cmd:session.subscribe', sessionId: sid, since: cursor });
    expect((ack['data'] as { resume: { kind: string } }).resume.kind).toBe('catchup');
    await until('догон: итог хода', () => c2.of('event:turn.result').length === 1);
    await until('в реестре свободна', () => second.registry.summary(sid)?.state === 'idle');
    await c2.shot(sid); // догон с курсора несёт только новое; вся лента — снапшотом, как делает окно
    expect(c2.items('text')).toHaveLength(steps);
    const lines = journal(r, sid);
    expect(blocks(lines)).toBe(steps);
    const seqs = lines.map((l) => l['seq'] as number);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(r.made).toHaveLength(1);
    c2.close();
  });

  it('процесс умер → dead; сообщение возрождает по resume: фабрика возобновления получает claudeSessionId и отвечает новым процессом', async () => {
    const r = await rig();
    r.next = { script: (io) => echo(io, { nativeId: 'claude-1', dieAfter: 1 }) };
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'раз' });
    await until('процесс умер', () => hub.registry.summary(sid)?.state === 'dead', 8000);
    await until('итог дошёл клиенту', () => c.of('event:turn.result').length === 1);
    r.scripts.set(sid, (io) => echo(io, { nativeId: 'claude-1' })); // новый процесс — обычный сценарий, не умирает
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'два' });
    await until('второй ответ', () => c.items('turn').length === 2, 8000);
    await until('свободна', () => hub.registry.summary(sid)?.state === 'idle');
    expect(r.made).toHaveLength(2);
    expect(r.made[1]).toMatchObject({ resume: true, seed: expect.objectContaining({ claudeSessionId: 'claude-1' }) });
    expect(r.made[0]!.io.closed).toBeGreaterThanOrEqual(0);
    expect(r.made[1]!.io.received.map(userText)).toEqual(['два']);
    expect(c.of('event:session.state').map((f) => f['state']).slice(-6)).toEqual(['working', 'idle', 'dead', 'initializing', 'working', 'idle']);
    c.close();
  });

  it('процесс умер посреди хода, а реплика была в очереди: снова «ждёт запуска»; wake поднимает — она уходит агенту первой', async () => {
    const r = await rig();
    r.next = { script: async function* (io) {
      while (io.received.length < 1) { if (io.closed) return; await sleep(5); }
      yield initMsg('claude-9');
      yield textMsg('msg-1', 'начало ответа');
      while (io.received.length < 2) { if (io.closed) return; await sleep(5); } // вторая реплика пришла в очередь
      await sleep(100);
      return; // процесс умер посреди хода — до итога
    } };
    r.resumeWith = (io) => echo(io, { nativeId: 'claude-9' });
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'первая' });
    await until('ход идёт', () => c.items('text').length >= 1);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ждущая', clientTag: 'later' });
    await until('процесс умер', () => hub.registry.summary(sid)?.state === 'dead');
    await until('очередь ждёт запуска', () => hub.registry.queue(sid) !== undefined);
    expect(hub.registry.queue(sid)).toEqual([expect.objectContaining({ id: 'later', sent: false })]);
    const woken = await c.cmd({ type: 'cmd:session.wake', sessionId: sid });
    expect((woken['data'] as { result: string }).result).toBe('woken');
    expect(r.made[1]).toMatchObject({ resume: true, seed: expect.objectContaining({ claudeSessionId: 'claude-9' }) });
    expect(r.made[1]!.io.received.map(userText)).toEqual(['ждущая']);
    // реплика уходит новому процессу, когда тот готов (onReady) — после ответа на wake: ждём, а не проверяем сразу
    await until('новый процесс получил реплику из очереди', () => r.made[1]!.io.received.length === 1, 8000);
    expect(r.made[1]!.io.received.map(userText)).toEqual(['ждущая']);
    await until('реплика из очереди отвечена', () => c.items('turn').length === 1, 8000);
    await until('очередь пуста', () => hub.registry.queue(sid) === undefined);
    // реестр хаба — в процессе, а кадр «взята» идёт клиенту по сокету: ждём кадр, а не проверяем сразу
    await until('реплика «ждущая» отмечена взятой', () => (c.items('user').find((i) => (i['data'] as { text: string }).text === 'ждущая')?.['data'] as { status?: string } | undefined)?.status === 'sent');
    c.close();
  });

  it('простой гасит процесс (dead), сообщение поднимает снова; stop, rename, настройки и контекст — через хаб', async () => {
    const r = await rig({ idleTimeoutMs: 150 });
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await until('погасла по простому', () => hub.registry.summary(sid)?.state === 'dead');
    const renamed = await c.cmd({ type: 'cmd:session.rename', sessionId: sid, name: 'Имя' });
    expect(renamed['ok']).toBe(true);
    expect(hub.registry.summary(sid)?.name).toBe('Имя');
    expect((await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'вставай' }))['ok']).toBe(true);
    await until('ответила после подъёма', () => c.items('turn').length === 1);
    const set = await c.cmd({ type: 'cmd:session.settings', sessionId: sid, model: 'claude-next', effort: 'high', ultracode: false, permissionMode: 'acceptEdits' });
    expect(set['ok'], JSON.stringify(set)).toBe(true);
    const io = r.made.at(-1)!.io;
    expect(io.models).toEqual(['claude-next']);
    expect(io.modes).toEqual(['acceptEdits']);
    expect(io.flags.at(-1)).toMatchObject({ effortLevel: 'high', ultracode: false });
    expect(hub.registry.summary(sid)).toMatchObject({ model: 'claude-next', effort: 'high', permissionMode: 'acceptEdits' });
    const ctx = await c.cmd({ type: 'cmd:session.context', sessionId: sid });
    expect(ctx['data']).toMatchObject({ context_window_size: 100 });
    expect((await c.cmd({ type: 'cmd:interrupt', sessionId: sid }))['ok']).toBe(true);
    expect((await c.cmd({ type: 'cmd:session.stop', sessionId: sid }))['ok']).toBe(true);
    expect(hub.registry.summary(sid)?.state).toBe('dead');
    c.close();
  });

  it('удаление: занятую не удалить; спокойная уходит из реестра хаба, клиенту — session.deleted, журнал убран', async () => {
    const r = await rig();
    r.next = { script: (io) => echo(io, { steps: 30, stepMs: 15 }) };
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ход' });
    await until('журнал есть и ход идёт', () => c.items('text').length >= 1);
    expect((await c.cmd({ type: 'cmd:session.delete', sessionId: sid }))['code']).toBe('SESSION_BUSY');
    expect(hub.registry.summary(sid)?.id).toBe(sid);
    await until('ход кончился', () => c.of('event:turn.result').length === 1);
    const del = await c.cmd({ type: 'cmd:session.delete', sessionId: sid });
    expect(del['ok'], JSON.stringify(del)).toBe(true);
    await until('удалена из реестра', () => hub.registry.summary(sid) === undefined);
    expect(c.of('event:session.deleted').map((f) => f['sessionId'])).toContain(sid);
    expect(existsSync(join(r.dir, `${sid}.jsonl`))).toBe(false);
    expect((await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'куда' }))['code']).toBe('SESSION_NOT_FOUND');
    expect(r.driver.seeds().map((x) => x.id)).not.toContain(sid);
    expect((await c.cmd({ type: 'cmd:session.list' }))['data']).toEqual({ sessions: [] });
    c.close();
  });

  it('хост перезапущен, хаб жив: сессия вернулась из реестра остывшей — записи нового воплощения хоста применяются', async () => {
    const r = await rig({ store: true });
    r.next = { script: (io) => echo(io, { nativeId: 'claude-r', steps: 5 }) }; // первый хост оставит по сессии >20 записей
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    const sid = await newSession(r, c);
    await subscribe(c, sid);
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'до рестарта' });
    await until('первый ход', () => c.of('event:turn.result').length === 1);
    await until('свободна', () => hub.registry.summary(sid)?.state === 'idle');
    const port = Number(new URL(r.url).port);
    await r.host.close();
    // тот же порт и тот же реестр: хаб переподключается сам, сессия — та же, номера источника — с начала
    const again = await startEngineHost({ port, token: r.token, driver: r.driverOpts });
    cleanups.push(async () => { try { await again.host.close(); } catch { /* уже остановлен */ } });
    expect(again.driver.load()).toBe(1);
    await until('хаб переподключился', () => hub.link.connected);
    await until('в реестре хаба — остывшая (слово нового хоста)', () => hub.registry.summary(sid)?.state === 'dead');
    expect((await c.cmd({ type: 'cmd:session.wake', sessionId: sid }))['data']).toEqual({ result: 'woken' });
    await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'после рестарта' });
    await until('второй ход', () => c.frames.filter((f) => f['type'] === 'event:turn.result' && f['sessionId'] === sid).length === 2, 8000);
    await until('свободна', () => hub.registry.summary(sid)?.state === 'idle');
    expect(r.made.at(-1)).toMatchObject({ resume: true, seed: expect.objectContaining({ id: sid, claudeSessionId: 'claude-r' }) }); // id взят из реестра
    // записи нового воплощения с малыми номерами не пропущены: реплика второго хода и его состояния дошли клиенту
    const since = c.frames.filter((f) => f['sessionId'] === sid);
    expect(c.items('user').map((i) => (i['data'] as { text: string }).text)).toEqual(['до рестарта', 'после рестарта']);
    expect(since.filter((f) => f['type'] === 'event:session.state').map((f) => f['state']).slice(-4)).toEqual(['initializing', 'idle', 'working', 'idle']);
    c.close();
  });

  it('отказы: чужая сессия — SESSION_NOT_FOUND, команда не движка — UNSUPPORTED; хост закрывается без сирот', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    expect((await c.cmd({ type: 'cmd:message.send', sessionId: '11111111-1111-4111-8111-111111111111', text: 'эй' }))['code']).toBe('SESSION_NOT_FOUND');
    expect((await c.cmd({ type: 'cmd:session.settings', sessionId: '11111111-1111-4111-8111-111111111111', model: 'm' }))['code']).toBe('SESSION_NOT_FOUND');
    expect((await c.cmd({ type: 'cmd:migrate.inventory' }))['code']).toBe('UNSUPPORTED'); // команда не движка (хост её не знает; cmd:env.probe с ЭП-7 хост исполняет — parity-driver.spec)
    // браузер (Э3-3) хост знает, но на хосте без браузера (опция rbrowser не задана) — RB_UNAVAILABLE, не UNSUPPORTED
    expect((await c.cmd({ type: 'cmd:rb.list' }))['code']).toBe('RB_UNAVAILABLE');
    const sid = await newSession(r, c);
    await until('готова', () => hub.registry.summary(sid)?.state === 'idle');
    await r.host.close();
    await until('движок остановлен', () => r.made[0]!.io.closed === 1);
    c.close();
  });
});
