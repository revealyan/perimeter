// Транспорт хаба на настоящих сокетах: инварианты 2–4, 6, 7, 10–14, 17, 18, 20 — рукопожатие уровней,
// Origin, догон после обрыва и рестарта, карточки, страницы, лимиты, пульс. Хост движков — подставной
// (dispatch стенда): настоящие движки и IPC — шаг 3 среза 1.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ENVELOPE_VERSION, FEED_QUEUE_TEXT_MAX, MAX_FRAME_BYTES, CLIENT_BUFFER_HARD_BYTES, CLOSE_CODES,
  feedPageDataSchema, queuedMessageSchemaV2, snapshotSchema, subscribeAckDataSchema,
  type FeedItem, type QueuedMessage, type SessionSummaryV2, type Snapshot,
} from '@perimeter/protocol';
import { queueFor, type Dispatch, type ReplyData, type SessionRegistry } from './hub.js';
import { AccountStore, parseModels } from './models.js';
import { mkdtempSync as mkTmp, writeFileSync as wf } from 'node:fs';
import type { Draft } from './stream.js';
import type { HubConn } from './hub.js';
import { Conn, startHubServer, tickConn, type HubServer, type HubServerOptions, type Wire } from './wss.js';

type Frame = Record<string, unknown>;

class Registry implements SessionRegistry {
  readonly sessions = new Map<string, SessionSummaryV2>();
  readonly queues = new Map<string, QueuedMessage[]>();
  readonly seqs = new Map<string, number>();
  add(extra: Partial<SessionSummaryV2> = {}): string {
    const id = randomUUID();
    this.sessions.set(id, { id, name: `Сессия ${this.sessions.size + 1}`, state: 'idle', ...extra });
    return id;
  }
  summary(id: string) { return this.sessions.get(id); }
  list() { return [...this.sessions.values()]; }
  queue(id: string) { return this.queues.get(id); }
  lastSeq(id: string) { return this.seqs.get(id); }
}

interface Stand { server: HubServer; dir: string; registry: Registry; peers: Peer[] }

interface Waiter { pred: (f: Frame) => boolean; what: string; resolve: (f: Frame) => void; timer: NodeJS.Timeout }
interface Watch { test: () => boolean; resolve: () => void; timer: NodeJS.Timeout }

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const types = (frames: Frame[]): string[] => frames.map((f) => String(f['type']));

/** Клиент на настоящем сокете: копит кадры, ждёт кадр или условие по накопленному. */
class Peer {
  readonly frames: Frame[] = [];
  closeInfo: { code: number; reason: string } | null = null;
  private readonly waiters = new Set<Waiter>();
  private readonly watches = new Set<Watch>();
  private nextId = 0;
  private resolveClosed: () => void = () => {};
  private readonly closedP: Promise<void>;
  private constructor(readonly ws: WebSocket) {
    this.closedP = new Promise((r) => { this.resolveClosed = r; });
    ws.on('message', (d: WebSocket.RawData) => {
      let f: Frame;
      try { f = JSON.parse(d.toString()) as Frame; } catch { f = { type: 'parse-error' }; }
      this.frames.push(f);
      for (const w of [...this.waiters]) if (w.pred(f)) { this.waiters.delete(w); clearTimeout(w.timer); w.resolve(f); }
      this.check();
    });
    ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      // ждущие не виснут: им уходит кадр-пометка, проверка в тесте его честно провалит
      for (const w of this.waiters) { clearTimeout(w.timer); w.resolve({ type: 'connection-closed', code }); }
      this.waiters.clear();
      for (const w of this.watches) { clearTimeout(w.timer); w.resolve(); }
      this.watches.clear();
      this.resolveClosed();
    });
    ws.on('error', () => { /* close придёт следом */ });
  }

  static open(url: string, headers: Record<string, string> = {}): Promise<Peer> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers, handshakeTimeout: 3000 });
      ws.once('open', () => resolve(new Peer(ws)));
      ws.once('error', (e) => reject(e));
    });
  }

  private state(): string {
    return `закрыт: ${JSON.stringify(this.closeInfo)}; кадров ${this.frames.length}, последние: ${types(this.frames.slice(-14)).join(', ')}`;
  }

  /** Первый кадр с индекса from, удовлетворяющий условию; уже пришедший — сразу. */
  until(pred: (f: Frame) => boolean, what: string, ms = 3000, from = 0): Promise<Frame> {
    const hit = this.frames.slice(from).find((f) => f['type'] !== 'connection-closed' && pred(f));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(w); reject(new Error(`не дождался: ${what}; ${this.state()}`)); }, ms);
      const w: Waiter = { pred, what, resolve, timer };
      this.waiters.add(w);
    });
  }

  /** Условие по накопленным кадрам (уже верно — сразу). */
  untilHas(test: () => boolean, what: string, ms = 3000): Promise<void> {
    if (test()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.watches.delete(w); reject(new Error(`не дождался: ${what}; ${this.state()}`)); }, ms);
      const w: Watch = { test, resolve, timer };
      this.watches.add(w);
    });
  }

  private check(): void {
    for (const w of [...this.watches]) if (w.test()) { this.watches.delete(w); clearTimeout(w.timer); w.resolve(); }
  }

  /** Команда и ответ на неё по id. */
  async cmd(frame: Frame): Promise<Frame> {
    const id = `t${++this.nextId}`;
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: Date.now(), id, ...frame }));
    return this.until((f) => f['id'] === id && 'ok' in f, `ответ на ${String(frame['type'])}`, 3000, from);
  }

  hello(o: { proto?: number; lastSeq?: Record<string, number> } = {}): Promise<Frame> {
    return this.cmd({ type: 'cmd:hello', lastSeq: o.lastSeq ?? {}, ...(o.proto !== undefined ? { proto: o.proto } : {}) });
  }

  subscribe(sessionId: string, o: { mode?: 'live' | 'watch'; since?: number } = {}): Promise<Frame> {
    return this.cmd({ type: 'cmd:session.subscribe', sessionId, ...(o.mode ? { mode: o.mode } : {}), ...(o.since !== undefined ? { since: o.since } : {}) });
  }

  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  feed(): Frame[] { return this.frames.filter((f) => String(f['type']).startsWith('event:feed.')); }
  items(): FeedItem[] { return this.of('event:feed.item').map((f) => f['item'] as FeedItem); }
  /** Стор клиента уровня 2: последняя версия каждого элемента. */
  store(): Map<string, FeedItem> { const m = new Map<string, FeedItem>(); for (const it of this.items()) m.set(it.id, it); return m; }
  /** Последний применённый seq сессии — какой клиент передаст в subscribe {since}. */
  lastSeqOf(sessionId: string): number {
    return Math.max(-1, ...this.frames.flatMap((f) => (f['sessionId'] === sessionId && typeof f['seq'] === 'number' ? [f['seq'] as number] : [])));
  }
  get closed(): Promise<void> { return this.closedP; }
  close(): void { try { this.ws.close(); } catch { /* уже закрыт */ } }
}

const stands: Stand[] = [];
afterEach(async () => {
  for (const s of stands.splice(0)) {
    for (const p of s.peers) p.close();
    await s.server.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

/**
 * Подставной хост движков: реплика — в журнал и в очередь сессии, ответ на карточку и стоп — кадрами потока.
 * Настоящий хост (шаг 3) делает то же по IPC.
 */
async function engine(f: Frame, client: HubConn, st: Stand): Promise<ReplyData> {
  const sid = String(f['sessionId'] ?? '');
  switch (f['type']) {
    case 'cmd:message.send': {
      const text = String(f['text']);
      const { itemId } = st.server.hub.user(sid, text);
      const images = Array.isArray(f['images']) ? (f['images'] as string[]) : undefined;
      const entry: QueuedMessage = { id: itemId, text, ts: Date.now(), sent: false, ...(images ? { images } : {}) };
      const queue = [...(st.registry.queues.get(sid) ?? []), entry];
      st.registry.queues.set(sid, queue);
      return { ok: true, data: { itemId, queue: queueFor(client.level, queue) ?? [] } };
    }
    case 'cmd:permission.respond':
      st.server.hub.emit(sid, { type: 'event:permission.result', requestId: String(f['requestId']), behavior: f['behavior'] as 'allow' | 'deny' });
      return { ok: true, data: {} };
    case 'cmd:session.stop':
      st.server.hub.emit(sid, { type: 'event:turn.result', subtype: 'success', interrupted: true, numTurns: 1, durationMs: 5 });
      return { ok: true, data: {} };
    default:
      return { ok: false, code: 'UNSUPPORTED', message: `стенд не умеет ${String(f['type'])}` };
  }
}

async function stand(o: Partial<HubServerOptions> & { dir?: string; registry?: Registry; withHost?: boolean } = {}): Promise<Stand> {
  const dir = o.dir ?? mkdtempSync(join(tmpdir(), 'hub-wss-'));
  const registry = o.registry ?? new Registry();
  const st = { dir, registry, peers: [] } as unknown as Stand;
  const { dir: _d, registry: _r, withHost, ...rest } = o;
  st.server = await startHubServer({
    port: 0, feedsDir: dir, version: '0.0.0-test', registry, onSeq: (s, q) => { registry.seqs.set(s, q); },
    ...rest,
    ...(withHost === false ? {} : { dispatch: (f, c) => engine(f, c, st) }),
  });
  stands.push(st);
  return st;
}

async function peer(st: Stand, headers: Record<string, string> = {}): Promise<Peer> {
  const p = await Peer.open(st.server.url, headers);
  st.peers.push(p);
  return p;
}

const msg = (messageId: string, block: { type: 'text'; text: string } | { type: 'thinking'; thinking: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }): Draft => ({ type: 'event:message.assistant', messageId, block });
const plain = (v: unknown): Record<string, unknown> => JSON.parse(JSON.stringify(v)) as Record<string, unknown>;
/** номер события: кадр стенда обязан пройти схему, иначе тест падает здесь */
const seqOf = (r: { ok: true; seq: number } | { ok: false; error: string }): number => { if (!r.ok) throw new Error(r.error); return r.seq; };

describe('транспорт хаба: рукопожатие и уровни', () => {
  it('уровень 2: до hello — тишина; event:hello без списков, ack с proto и возможностями; списки — командами (§3.1, §3.5)', async () => {
    const st = await stand();
    const sid = st.registry.add({ name: 'Порты' });
    const p = await peer(st);
    p.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: 1, id: 'x', type: 'cmd:session.list' }));
    p.ws.send(JSON.stringify({ v: 1, ts: 1, id: 'y', type: 'cmd:no-such-thing' }));
    await sleep(120);
    expect(p.frames).toHaveLength(0);
    const ack = await p.hello({ proto: 2 });
    expect(p.frames).toHaveLength(2);
    expect(p.frames[0]).toMatchObject({ v: ENVELOPE_VERSION, seq: 0, type: 'event:hello', server: { version: '0.0.0-test' } });
    expect('sessions' in p.frames[0]!).toBe(false);
    const data = ack['data'] as { proto: number; features: string[] };
    expect(data.proto).toBe(2);
    for (const f of ['ping', 'subscribe', 'snapshot', 'feed.versions', 'feed.pages', 'delta.batch', 'journal']) expect(data.features, f).toContain(f);
    expect(data.features).not.toContain('device.auth');
    expect(await p.cmd({ type: 'cmd:session.list' })).toMatchObject({ ok: true, data: { sessions: [{ id: sid, name: 'Порты' }] } });
    expect(await p.cmd({ type: 'cmd:profile.list' })).toMatchObject({ ok: true, data: { profiles: [] } });
    expect(await p.cmd({ type: 'cmd:ping' })).toMatchObject({ ok: true });
  });

  it('воркер делегирования (ЭП-1): parentSessionId/agentOf — в hello и session.created уровня 1 (вложенная строка сайдбара старого окна) и в created/list уровня 2: зеркало слов хоста не режет', async () => {
    const st = await stand();
    const parent = st.registry.add({ name: 'главная' });
    const old = await peer(st);
    await old.hello();
    const p = await peer(st);
    await p.hello({ proto: 2 });
    // хост завёл воркера: запись m → session.created обоим уровням
    const workerId = st.registry.add({ name: 'ремонт', agentOf: 'delegate_to_agent', parentSessionId: parent });
    const worker = st.registry.summary(workerId)!;
    st.server.hub.sessionChanged({ ...worker, queue: [] }, undefined);
    await old.until((f) => f['type'] === 'event:session.created' && (f['session'] as { id: string }).id === worker.id, 'created уровня 1');
    await p.until((f) => f['type'] === 'event:session.created' && (f['session'] as { id: string }).id === worker.id, 'created уровня 2');
    for (const peer2 of [old, p]) {
      const made = peer2.of('event:session.created').find((f) => (f['session'] as { id: string }).id === worker.id)!['session'] as Record<string, unknown>;
      expect(made).toMatchObject({ id: worker.id, name: 'ремонт', parentSessionId: parent, agentOf: 'delegate_to_agent' });
    }
    const list = (await p.cmd({ type: 'cmd:session.list' }))['data'] as { sessions: Array<Record<string, unknown>> };
    expect(list.sessions.find((s) => s['id'] === worker.id)).toMatchObject({ parentSessionId: parent, agentOf: 'delegate_to_agent' });
    // опоздавший клиент уровня 1 — воркер в hello с теми же полями
    const late = await peer(st);
    await late.hello();
    expect((late.frames[0]!['sessions'] as Array<Record<string, unknown>>).find((s) => s['id'] === worker.id)).toMatchObject({ parentSessionId: parent, agentOf: 'delegate_to_agent' });
    // изменение сведений воркера (имя) — updated уровня 2 с теми же полями
    st.server.hub.sessionChanged({ ...worker, name: 'ревизор', queue: [] }, { ...worker, queue: [] });
    await p.until((f) => f['type'] === 'event:session.updated' && (f['session'] as { id: string }).id === worker.id, 'updated уровня 2');
    const renamed = p.of('event:session.updated').find((f) => (f['session'] as { id: string }).id === workerId)!['session'] as Record<string, unknown>;
    expect(renamed).toMatchObject({ name: 'ревизор', parentSessionId: parent, agentOf: 'delegate_to_agent' });
  });

  it('модели аккаунта сервера: с файлом — в ack на hello (models, defaultModel) и возможность models; без файла — ничего этого нет', async () => {
    const st = await stand({ models: { models: [{ id: 'glm-5.4', label: 'GLM-5.4' }, { id: 'glm-4.6' }], defaultModel: 'glm-5.4' } });
    const p = await peer(st);
    const ack = await p.hello({ proto: 2 });
    expect(ack['data']).toMatchObject({ proto: 2, models: [{ id: 'glm-5.4', label: 'GLM-5.4' }, { id: 'glm-4.6' }], defaultModel: 'glm-5.4' });
    expect((ack['data'] as { features: string[] }).features).toContain('models');
    // уровень 1 — как прежде: только features
    const q = await peer(st);
    expect((await q.hello())['data']).toEqual({ features: ['ping', 'delegate-settings'] });
    const plain = await stand();
    const r = await peer(plain);
    const plainAck = await r.hello({ proto: 2 });
    expect((plainAck['data'] as { features: string[] }).features).not.toContain('models');
    expect((plainAck['data'] as Record<string, unknown>)['models']).toBeUndefined();
    expect(parseModels({ default: 'a', models: [{ id: 'a' }, { id: 'a' }, { id: '' }, 'junk'] })).toEqual({ models: [{ id: 'a' }], defaultModel: 'a' });
    expect(parseModels({ models: [{ id: 'x' }], default: 'nope' })).toEqual({ models: [{ id: 'x' }] });
    expect(parseModels([])).toBeUndefined();
  });
  it('хранилище аккаунта: профили из реестра — в ack на hello и в cmd:profile.list, без перезапуска хаба после account add; модели по умолчанию — рядом', async () => {
    const dir = mkTmp(join(tmpdir(), 'hub-account-'));
    const modelsFile = join(dir, 'models.json');
    const profilesFile = join(dir, 'profiles.json');
    wf(modelsFile, JSON.stringify({ default: 'glm-5.4', models: [{ id: 'glm-5.4' }] }));
    const account = new AccountStore({ modelsFile, profilesFile });
    const st = await stand({ account });
    const p = await peer(st);
    const first = await p.hello({ proto: 2 });
    expect(first['data']).toMatchObject({ models: [{ id: 'glm-5.4' }], defaultModel: 'glm-5.4' });
    expect((first['data'] as Record<string, unknown>)['profiles']).toBeUndefined();
    expect((first['data'] as { features: string[] }).features).toContain('profiles');
    // установщик дописал профиль (файл реестра изменился) — следующий hello уже с ним
    wf(profilesFile, JSON.stringify({ profiles: [{ name: 'zai', displayName: 'z.ai GLM', model: 'glm-5.4', models: [{ id: 'glm-5.4' }, { bad: 1 }] }, { name: 'Bad Name!' }, { name: 'zai' }] }));
    const second = await peer(st);
    const ack = await second.hello({ proto: 2 });
    expect((ack['data'] as { profiles?: unknown[] }).profiles).toEqual([{ name: 'zai', displayName: 'z.ai GLM', model: 'glm-5.4', models: [{ id: 'glm-5.4' }] }]);
    expect(await second.cmd({ type: 'cmd:profile.list' })).toMatchObject({ ok: true, data: { profiles: [{ name: 'zai' }] } });
    // уровень 1 — профили в event:hello, как в v1
    const old = await peer(st);
    await old.hello();
    const oldHello = old.frames.find((f) => f.type === 'event:hello');
    expect(old.frames.find((f) => f.type === 'event:hello')).toMatchObject({ type: 'event:hello', profiles: [{ name: 'zai' }] });
    // mtime не изменился — перечитывания нет; битый реестр — пусто
    expect(account.read().profiles.map((x) => x.name)).toEqual(['zai']);
    wf(profilesFile, '{ не json');
    expect(account.read().profiles).toEqual([]);
  });

  it('старый клиент на новом сервере: уровень 1 — hello со списками, полный поток с дельтами, ни одного кадра v2 (инвариант 20)', async () => {
    const st = await stand();
    const sid = st.registry.add({ name: 'Порты' });
    st.registry.queues.set(sid, [{ id: 'q0', text: 'в очереди', ts: 1, sent: false, images: ['AAAA'] }]);
    const p = await peer(st);
    const ack = await p.hello();
    expect(p.frames[0]).toMatchObject({ type: 'event:hello', sessions: [{ id: sid, name: 'Порты', queue: [{ id: 'q0', images: ['AAAA'] }] }] });
    const data = ack['data'] as Record<string, unknown>;
    expect(data).toEqual({ features: ['ping', 'delegate-settings'] });
    expect(await p.cmd({ type: 'cmd:session.list' })).toMatchObject({ ok: true, data: { sessions: [{ id: sid, queue: [{ id: 'q0', images: ['AAAA'] }] }] } });
    const hub = st.server.hub;
    hub.emit(sid, { type: 'event:session.state', state: 'working' });
    hub.delta(sid, 'text', 'Раз');
    hub.delta(sid, 'text', 'два');
    hub.emit(sid, msg('m1', { type: 'text', text: 'Раздва' }));
    hub.emit(sid, { type: 'event:permission.request', requestId: 'r1', toolName: 'Edit', input: { file_path: 'a.ts' } });
    hub.emit(sid, { type: 'event:turn.result', subtype: 'success', numTurns: 1, durationMs: 10 });
    await p.until((f) => f['type'] === 'event:turn.result', 'итог хода на уровне 1');
    expect(types(p.frames.slice(3))).toEqual(['event:session.state', 'event:stream.delta', 'event:stream.delta', 'event:message.assistant', 'event:permission.request', 'event:turn.result']);
    expect(p.feed()).toHaveLength(0);
    // команды уровня 2 на этом соединении не существуют; пинг — по features
    expect(await p.subscribe(sid)).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(await p.cmd({ type: 'cmd:snapshot.get', sessionId: sid })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(await p.cmd({ type: 'cmd:ping' })).toMatchObject({ ok: true });
  });

  it('уровень 2 без подписки: сигналы есть, ни одного кадра ленты; отписка — обратно к сигналам (инвариант 11)', async () => {
    const st = await stand();
    const sid = st.registry.add();
    const hub = st.server.hub;
    hub.user(sid, 'было до');
    const p = await peer(st);
    await p.hello({ proto: 2 });
    let mark = p.frames.length;
    hub.emit(sid, { type: 'event:session.state', state: 'working' });
    hub.delta(sid, 'text', 'печать');
    hub.emit(sid, msg('m1', { type: 'text', text: 'ответ' }));
    hub.emit(sid, { type: 'event:turn.result', subtype: 'success', numTurns: 1, durationMs: 1 });
    await p.until((f) => f['type'] === 'event:turn.result', 'итог хода', 3000, mark);
    expect(p.feed()).toHaveLength(0);
    expect(types(p.frames.slice(mark))).toEqual(['event:session.state', 'event:turn.result']);

    // без курсора сессия с историей — снапшот (клиент спросит его сам); лента живёт дальше
    expect((await p.subscribe(sid)).data).toMatchObject({ resume: { kind: 'snapshot', reason: 'no-cursor' } });
    await p.until((f) => f['type'] === 'event:session.updated', 'текущие факты', 3000, mark);
    expect(p.feed()).toHaveLength(0);
    mark = p.frames.length;
    hub.user(sid, 'подписчику');
    await p.until((f) => f['type'] === 'event:feed.item', 'элемент подписчику', 3000, mark);
    expect(p.items()).toHaveLength(1);

    await p.cmd({ type: 'cmd:session.unsubscribe', sessionId: sid });
    mark = p.frames.length;
    hub.user(sid, 'после отписки');
    hub.emit(sid, { type: 'event:session.state', state: 'idle' });
    await p.until((f) => f['type'] === 'event:session.state', 'сигнал после отписки', 3000, mark);
    expect(p.frames.slice(mark).map((f) => f['type'])).toEqual(['event:session.state']);
  });

  it('уровень 1: догон из ринга по lastSeq, дыра и «клиент впереди» — RESYNC_NEEDED, карточки перевыпуском новым seq; сосед уровня 2 видит перевыпуск сигналом (§4.3, §12.3)', async () => {
    const st = await stand();
    const sid = st.registry.add();
    const hub = st.server.hub;
    const v2 = await peer(st);
    await v2.hello({ proto: 2 });
    const seqs: number[] = [];
    for (let i = 0; i < 6; i++) seqs.push(seqOf(hub.emit(sid, msg(`m${i}`, { type: 'text', text: `ответ ${i}` }))));
    const card = { seq: seqOf(hub.emit(sid, { type: 'event:permission.request', requestId: 'r1', toolName: 'Edit', input: { file_path: 'a.ts' } })) };
    // старый клиент с lastSeq = третий ответ: получает остальное из ринга, карточку новым seq, ack последним
    const p = await peer(st);
    const ack = await p.hello({ lastSeq: { [sid]: seqs[2]!, 'не-uuid': 7 } });
    // из ринга — ответы и карточка с её номером (окно снимает дубль по requestId), следом — перевыпуск новым seq
    expect(p.frames).toHaveLength(7);
    expect(p.frames[6]).toBe(ack);
    expect(types(p.frames.slice(0, 6))).toEqual(['event:hello', 'event:message.assistant', 'event:message.assistant', 'event:message.assistant', 'event:permission.request', 'event:permission.request']);
    expect(p.frames.slice(1, 4).map((f) => f['seq'])).toEqual(seqs.slice(3));
    expect(p.frames.slice(4, 6).map((f) => f['seq'])).toEqual([card.seq, card.seq + 1]);
    expect(p.frames[5]).toMatchObject({ requestId: 'r1' });
    expect(ack).toMatchObject({ ok: true });
    // клиент уровня 2 получил тот же перевыпуск обычным сигналом — с новым номером
    await v2.untilHas(() => v2.of('event:permission.request').length === 2, 'перевыпуск на уровне 2');
    expect(v2.of('event:permission.request').map((f) => f['seq'])).toEqual([card.seq, card.seq + 1]);
    // клиент впереди сервера и курсор ниже начала ринга — ресинк из транскрипта
    const ahead = await peer(st);
    await ahead.hello({ lastSeq: { [sid]: 10_000 } });
    expect(ahead.of('event:error')).toMatchObject([{ code: 'RESYNC_NEEDED', sessionId: sid, seq: 0 }]);
    for (let i = 6; i < 2004; i++) hub.emit(sid, msg(`m${i}`, { type: 'text', text: 'x' }));
    const stale = await peer(st);
    await stale.hello({ lastSeq: { [sid]: seqs[2]! } });
    expect(stale.of('event:message.assistant')).toHaveLength(0);
    expect(stale.of('event:error').map((f) => f['code'])).toEqual(['RESYNC_NEEDED']);
  });
});

describe('подписка, догон и карточки', () => {
  it('подписка: ack, текущие факты (сводка, очередь числом, карточка с исходным seq), дальше события строго по seq (инвариант 10)', async () => {
    const st = await stand();
    const sid = st.registry.add({ state: 'waiting_permission' });
    st.registry.queues.set(sid, [{ id: 'q1', text: 'в очереди', ts: 1, sent: false, images: ['AAAA', 'BBBB'] }]);
    const hub = st.server.hub;
    hub.user(sid, 'первая');
    const card = { seq: seqOf(hub.emit(sid, { type: 'event:permission.request', requestId: 'r1', toolName: 'Bash', input: { command: 'npm test\necho ok' } })) };
    const p = await peer(st);
    await p.hello({ proto: 2 });
    const ack = await p.subscribe(sid);
    expect(ack['ok']).toBe(true);
    const data = plain(ack['data']);
    expect(subscribeAckDataSchema.safeParse(data).success).toBe(true);
    expect(data).toMatchObject({ sessionId: sid, mode: 'live', lastSeq: card.seq, resume: { kind: 'snapshot', reason: 'no-cursor' }, partial: null });
    await p.until((f) => f['type'] === 'event:permission.request', 'карточка текущим фактом', 3000, 3);
    const facts = p.frames.slice(3);
    expect(types(facts)).toEqual(['event:session.updated', 'event:session.queue', 'event:permission.request']);
    expect(facts[0]).toMatchObject({ seq: 0, session: { id: sid, state: 'waiting_permission', queue: [{ id: 'q1', images: 2, sent: false }] } });
    expect(facts[1]).toMatchObject({ seq: 0, sessionId: sid, queue: [{ id: 'q1', text: 'в очереди', images: 2 }] });
    expect(facts[2]).toMatchObject({ seq: card.seq, requestId: 'r1', kind: 'command', title: 'npm test', askedAt: expect.any(Number) });
    expect(JSON.stringify(facts[2])!.length).toBeLessThan(4_000);
    // без курсора — снапшот; карточки в нём — ссылками
    const snap = await p.cmd({ type: 'cmd:snapshot.get', sessionId: sid, limit: 10 });
    const snapshot = plain(snap['data']) as Snapshot;
    expect(snapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot).toMatchObject({ sessionId: sid, lastSeq: card.seq, permissions: [{ requestId: 'r1', seq: card.seq }] });
    expect(snapshot.items.map((i) => i.kind)).toEqual(['user']);
    // дальше — строго по seq, без пропусков: каждый номер события сессии дошёл
    const mark = p.frames.length;
    const expected: number[] = [];
    for (let i = 0; i < 5; i++) expected.push(hub.user(sid, `реплика ${i}`).seq);
    expected.push(seqOf(hub.emit(sid, { type: 'event:session.state', state: 'working' })));
    await p.untilHas(() => p.frames.slice(mark).length >= 6, 'шесть кадров подписчику');
    expect(p.frames.slice(mark).map((f) => f['seq'])).toEqual(expected);
  });

  it('обрыв посреди печати: subscribe {since} → догон из журнала без дельт; лента та же, что у клиента без обрыва (инварианты 3, 13)', async () => {
    const st = await stand();
    const sid = st.registry.add();
    const hub = st.server.hub;
    const a = await peer(st);
    await a.hello({ proto: 2 });
    await a.subscribe(sid);
    const b = await peer(st);
    await b.hello({ proto: 2 });
    await b.subscribe(sid);
    // ход: реплика, начало печати — B видит первый батч и обрывается
    hub.user(sid, 'собери');
    hub.emit(sid, { type: 'event:session.state', state: 'working' });
    hub.delta(sid, 'text', 'Раз');
    await b.untilHas(() => b.feed().some((f) => f['type'] === 'event:feed.delta'), 'первый батч дельт на B');
    const since = b.lastSeqOf(sid);
    const memory = b.store();
    b.close();
    await b.closed;
    // печать продолжается без B
    hub.delta(sid, 'text', 'два');
    hub.emit(sid, msg('m1', { type: 'text', text: 'Раздва' }));
    hub.emit(sid, msg('m1', { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }));
    hub.emit(sid, { type: 'event:message.user', toolUseId: 't1', toolName: 'Bash', result: 'a.ts' });
    hub.emit(sid, { type: 'event:turn.result', subtype: 'success', numTurns: 1, durationMs: 10 });
    await a.until((f) => f['type'] === 'event:turn.result', 'итог хода на A');
    const whole = a.store();
    // B вернулся с курсором: стор пережил обрыв (память + догон)
    const b2 = await peer(st);
    await b2.hello({ proto: 2 });
    const mark = b2.frames.length;
    const ack = await b2.subscribe(sid, { since });
    expect(ack['data']).toMatchObject({ mode: 'live', resume: { kind: 'catchup', fromSeq: since } });
    const end = await b2.until((f) => f['type'] === 'event:feed.sync' && f['phase'] === 'end', 'конец догона', 3000, mark);
    const catchup = b2.frames.slice(mark + 1, b2.frames.indexOf(end) + 1);
    expect(catchup[0]).toMatchObject({ type: 'event:feed.sync', phase: 'start', fromSeq: since, toSeq: end['toSeq'] });
    expect(catchup.filter((f) => f['type'] === 'event:feed.item').map((f) => (f['item'] as FeedItem).kind)).toEqual(['text', 'tool', 'turn']);
    expect(b2.feed().filter((f) => f['type'] === 'event:feed.delta')).toHaveLength(0);
    expect(b2.of('event:stream.delta')).toHaveLength(0);
    const rebuilt = new Map([...memory, ...b2.store()]);
    expect(Object.fromEntries(rebuilt)).toEqual(Object.fromEntries(whole));
    expect([...rebuilt.values()].map((i) => i.kind)).toEqual(['user', 'text', 'tool', 'turn']);
    // вызов инструмента — одна последняя версия (результат приклеен), не две
    expect(rebuilt.get('b5')).toMatchObject({ kind: 'tool', v: 2, data: { status: 'done' } });
    expect(a.feed().filter((f) => f['type'] === 'event:feed.delta').length).toBeGreaterThan(0);
  });

  it('карточки переживают обрыв: висящая — текущим фактом с исходным seq, отвеченная без клиента — элементом в догоне (инвариант 4)', async () => {
    const st = await stand();
    const sid = st.registry.add();
    const hub = st.server.hub;
    const a = await peer(st);
    await a.hello({ proto: 2 });
    await a.subscribe(sid);
    const b = await peer(st);
    await b.hello({ proto: 2 });
    await b.subscribe(sid);
    hub.emit(sid, msg('m0', { type: 'tool_use', id: 't0', name: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } }));
    hub.emit(sid, { type: 'event:permission.request', requestId: 'r1', toolName: 'Edit', input: { file_path: 'a.ts', old_string: 'a', new_string: 'b' } });
    await b.untilHas(() => b.of('event:permission.request').length === 1, 'карточка r1 на B');
    const since = b.lastSeqOf(sid);
    const memory = b.store();
    b.close();
    await b.closed;
    // пока B не было: A ответил на r1, агент сделал дело и спросил снова
    expect((await a.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: 'r1', behavior: 'allow' })).ok).toBe(true);
    hub.emit(sid, { type: 'event:message.user', toolUseId: 't0', toolName: 'Edit', result: { filePath: 'a.ts' } });
    hub.emit(sid, { type: 'event:permission.request', requestId: 'r2', toolName: 'Bash', input: { command: 'npm test' } });
    const b2 = await peer(st);
    await b2.hello({ proto: 2 });
    const mark = b2.frames.length;
    await b2.subscribe(sid, { since });
    const end = await b2.until((f) => f['type'] === 'event:feed.sync' && f['phase'] === 'end', 'конец догона', 3000, mark);
    // r1 — в догоне элементом «разрешено», карточкой не возвращается; r2 — текущим фактом с исходным seq
    const merged = new Map([...memory, ...b2.store()]);
    const permissions = [...merged.values()].filter((it) => it.kind === 'permission');
    expect(permissions).toMatchObject([{ data: { behavior: 'allow', toolName: 'Edit' } }]);
    const card2 = await b2.until((f) => f['type'] === 'event:permission.request', 'карточка r2 текущим фактом', 3000, b2.frames.indexOf(end));
    const after = b2.frames.slice(b2.frames.indexOf(end) + 1, b2.frames.indexOf(card2) + 1);
    expect(after.map((f) => f['requestId'] ?? f['type'])).toEqual(['event:session.updated', 'r2']);
    expect(card2).toMatchObject({ kind: 'command', title: 'npm test' });
    // B отвечает на r2: карточка снята у всех, повторная подписка карточек не приносит
    await b2.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: 'r2', behavior: 'deny' });
    await a.untilHas(() => a.of('event:permission.result').length === 2, 'снятие r2 на A');
    const mark2 = b2.frames.length;
    await b2.subscribe(sid);
    await b2.until((f) => f['type'] === 'event:session.updated', 'факты повторной подписки', 3000, mark2);
    await sleep(80);
    expect(b2.frames.slice(mark2).filter((f) => f['type'] === 'event:permission.request')).toHaveLength(0);
    expect([...new Map([...memory, ...b2.store()]).values()].map((it) => [it.kind, (it.data as Record<string, unknown>)['behavior']])).toEqual([['tool', undefined], ['permission', 'allow'], ['permission', 'deny']]);
  });

  it('watch: элементы без дельт; смена live → watch → live возвращает печать в ack (инвариант 17, §4.1)', async () => {
    const st = await stand();
    const sid = st.registry.add();
    const hub = st.server.hub;
    const p = await peer(st);
    await p.hello({ proto: 2 });
    await p.subscribe(sid);
    let mark = p.frames.length;
    hub.delta(sid, 'text', 'Раз');
    hub.emit(sid, msg('m1', { type: 'text', text: 'Раз' }));
    await p.until((f) => f['type'] === 'event:feed.item', 'блок live', 3000, mark);
    expect(p.feed().filter((f) => f['type'] === 'event:feed.delta')).toHaveLength(1);
    // фоновая вкладка: та же лента, печати не видно
    const beforeWatch = p.frames.length;
    const watch = await p.cmd({ type: 'cmd:session.subscribe', sessionId: sid, mode: 'watch' });
    expect(watch['data']).toMatchObject({ mode: 'watch', partial: null });
    await p.until((f) => f['type'] === 'event:session.updated', 'факты подписки watch', 3000, beforeWatch);
    mark = p.frames.length;
    hub.delta(sid, 'text', 'два');
    hub.emit(sid, msg('m2', { type: 'text', text: 'два' }));
    await p.until((f) => f['type'] === 'event:feed.item', 'блок watch', 3000, mark);
    expect(p.frames.slice(mark).map((f) => f['type'])).toEqual(['event:feed.item']);
    // вернулись: печать идёт — ack возвращает её целиком
    hub.delta(sid, 'text', 'три');
    const beforeLive = p.frames.length;
    const live = await p.cmd({ type: 'cmd:session.subscribe', sessionId: sid, mode: 'live' });
    expect(live['data']).toMatchObject({ mode: 'live', partial: { kind: 'text', text: 'три' } });
    await p.until((f) => f['type'] === 'event:session.updated', 'факты подписки live', 3000, beforeLive);
    hub.emit(sid, msg('m3', { type: 'text', text: 'три' }));
    await p.untilHas(() => p.items().length === 3, 'три элемента');
    expect(p.items().map((i) => i.data).filter((d) => 'text' in d).map((d) => (d as { text: string }).text)).toEqual(['Раз', 'два', 'три']);
  });
});

describe('снапшот, страницы, рестарт', () => {
  it('страницы по курсору: 250 элементов без дыр и наложений, каждая по схеме; страница без подписки — NOT_SUBSCRIBED (инварианты 8, 18)', async () => {
    const st = await stand();
    const sid = st.registry.add();
    const hub = st.server.hub;
    const p = await peer(st);
    await p.hello({ proto: 2 });
    expect(await p.cmd({ type: 'cmd:feed.page', sessionId: sid })).toMatchObject({ ok: false, code: 'NOT_SUBSCRIBED' });
    const ids: string[] = [];
    for (let i = 0; i < 250; i++) ids.push(hub.user(sid, `реплика ${i}: ${'текст '.repeat(20)}`).itemId);
    const ack = await p.subscribe(sid);
    expect((ack['data'] as { resume: { kind: string } }).resume.kind).toBe('snapshot');
    const snapshot = plain((await p.cmd({ type: 'cmd:snapshot.get', sessionId: sid, limit: 40 })).data) as Snapshot;
    expect(snapshotSchema.safeParse(snapshot).success).toBe(true);
    expect(snapshot.items.map((i) => i.id)).toEqual(ids.slice(-40));
    const seen: string[] = [...snapshot.items.map((i) => i.id)];
    let next = snapshot.next;
    let pages = 0;
    while (next !== null && pages < 20) {
      const raw = await p.cmd({ type: 'cmd:feed.page', sessionId: sid, before: next, limit: 100 });
      expect(Buffer.byteLength(JSON.stringify(raw), 'utf8')).toBeLessThanOrEqual(MAX_FRAME_BYTES);
      const page = plain(raw['data']);
      expect(feedPageDataSchema.safeParse(page).success).toBe(true);
      expect(page['lastSeq']).toBe(snapshot.lastSeq);
      seen.unshift(...(page['items'] as FeedItem[]).map((i) => i.id));
      next = page['next'] as string | null;
      pages++;
    }
    expect(next).toBeNull();
    expect(pages).toBeGreaterThan(1);
    expect(seen).toEqual(ids);
    // курсор не разбирается — ошибка, а не пустая страница; курсор старше всего — пустая страница
    expect(await p.cmd({ type: 'cmd:feed.page', sessionId: sid, before: 'мусор', limit: 10 })).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(await p.cmd({ type: 'cmd:feed.page', sessionId: sid, before: '0:none', limit: 10 })).toMatchObject({ ok: true, data: { items: [], next: null } });
    // обрезанный элемент — целиком, с offset
    const big = hub.user(sid, 'целиком '.repeat(4000)).itemId;
    expect(await p.cmd({ type: 'cmd:feed.item', sessionId: sid, itemId: big, part: 'text', offset: 16_000 })).toMatchObject({ ok: true, data: { sessionId: sid, itemId: big, part: 'text', offset: 16_000, total: 32_000, eof: true } });
    expect((((await p.cmd({ type: 'cmd:feed.item', sessionId: sid, itemId: big, part: 'text' }))['data'] as { chunk: string }).chunk)).toHaveLength(32_000);
  });

  it('рестарт хаба: клиент с курсором получает догон — те же id и версии, счётчик продолжает; потерянный хвост — снапшот с причиной (инварианты 2, 14)', async () => {
    const registry = new Registry();
    const sid = registry.add();
    const first = await stand({ registry });
    const hub = first.server.hub;
    const ids: string[] = [];
    for (let i = 0; i < 4; i++) ids.push(hub.user(sid, `реплика ${i}`).itemId);
    hub.emit(sid, msg('m1', { type: 'text', text: 'ответ' }));
    const p = await peer(first);
    await p.hello({ proto: 2 });
    await p.subscribe(sid);
    const shot = plain((await p.cmd({ type: 'cmd:snapshot.get', sessionId: sid })).data) as Snapshot;
    const memory = new Map(shot.items.map((i) => [i.id, i]));
    expect([...memory.values()].map((i) => i.kind)).toEqual(['user', 'user', 'user', 'user', 'text']);
    const since = shot.lastSeq;
    // события, которых клиент не видел, — и рестарт хаба
    const late = hub.user(sid, 'после обрыва').itemId;
    const lastSeq = hub.stream(sid).lastSeq;
    await first.server.close();
    const second = await stand({ registry, dir: first.dir });
    const p2 = await peer(second);
    await p2.hello({ proto: 2 });
    const ack = await p2.subscribe(sid, { since });
    expect(ack['data']).toMatchObject({ lastSeq, resume: { kind: 'catchup', fromSeq: since, toSeq: lastSeq } });
    await p2.until((f) => f['type'] === 'event:feed.sync' && f['phase'] === 'end', 'конец догона после рестарта');
    expect(p2.items().map((i) => i.id)).toEqual([late]);
    expect(shot.items.at(-1)).toMatchObject({ kind: 'text', data: { text: 'ответ' } });
    expect(p2.items()[0]).toMatchObject({ kind: 'user', v: 1, data: { text: 'после обрыва', status: 'queued' } });
    expect(Object.fromEntries(new Map([...memory, ...p2.store()]))).toEqual({ ...Object.fromEntries(memory), [late]: expect.objectContaining({ kind: 'user' }) });
    // номера не переиспользуются
    expect(second.server.hub.user(sid, 'новая').seq).toBe(lastSeq + 1);
    // потерянный хвост: реестр ушёл вперёд журнала — снапшот с причиной, никогда «потеря молча»
    const holeSid = registry.add();
    second.server.hub.user(holeSid, 'было');
    registry.seqs.set(holeSid, second.server.hub.stream(holeSid).lastSeq + 12);
    await second.server.close();
    const third = await stand({ registry, dir: first.dir });
    const p3 = await peer(third);
    await p3.hello({ proto: 2 });
    const holeAck = await p3.subscribe(holeSid, { since: 0 });
    expect(holeAck['data']).toMatchObject({ resume: { kind: 'snapshot', reason: 'hole' } });
    const snap = plain((await p3.cmd({ type: 'cmd:snapshot.get', sessionId: holeSid })).data) as Snapshot;
    expect(snap.items.map((i) => (i.data as { text: string }).text)).toEqual(['было']);
  });
});

describe('доступ, лимиты, ошибки', () => {
  it('Origin: чужой и страница localhost без devOrigins — 1008 до первой команды; за прокси без ключа — 1008; стенд и туннель — пущены (инварианты 6, 7)', async () => {
    const st = await stand();
    for (const origin of ['https://evil.example', 'http://localhost:5173', 'http://127.0.0.1:5174']) {
      const p = await peer(st, { Origin: origin });
      await p.closed;
      expect(p.closeInfo?.code, origin).toBe(1008);
      expect(p.frames).toHaveLength(0);
    }
    // метка обратного прокси: внешнее соединение без ключа устройства (срез 2) не принимается
    const via = await peer(st, { Origin: 'https://perimeter.example', 'X-Perimeter-Via': 'caddy' });
    await via.closed;
    expect(via.closeInfo?.code).toBe(1008);
    // туннель и окно приложения — без Origin; страница стенда — только с devOrigins
    for (const origin of [undefined, 'null', 'file://', 'app://perimeter']) {
      const p = await peer(st, origin ? { Origin: origin } : {});
      expect((await p.hello({ proto: 2 })).ok).toBe(true);
    }
    const dev = await stand({ devOrigins: true });
    const page = await peer(dev, { Origin: 'http://localhost:5173' });
    expect((await page.hello({ proto: 2 })).ok).toBe(true);
    expect(page.closeInfo).toBeNull();
    // только 127.0.0.1: с собственного внешнего адреса сервер не виден
    const outer = Object.values(networkInterfaces()).flat().find((n) => n?.family === 'IPv4' && !n.internal)?.address;
    if (outer) {
      await expect(Peer.open(`ws://${outer}:${st.server.port}`)).rejects.toThrow();
    }
  });

  it('лимит кадра: тяжелее 256 КБ — err FRAME_TOO_LARGE; кадр с картинками — исполнен; поток битых кадров — 4404 (§10.1)', async () => {
    const st = await stand();
    const sid = st.registry.add();
    const p = await peer(st);
    await p.hello({ proto: 2 });
    expect(await p.cmd({ type: 'cmd:profile.list', padding: 'x'.repeat(300_000) })).toMatchObject({ ok: false, code: 'FRAME_TOO_LARGE' });
    // реплика с картинкой тяжелее кадра ленты — обычное дело v1: она проходит
    const sent = await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'посмотри', images: ['A'.repeat(400_000)] });
    expect(sent).toMatchObject({ ok: true, data: { queue: [{ images: 1, sent: false }] } });
    // одиночный битый кадр не роняет соединение; поток — закрывает 4404
    p.ws.send('не json');
    p.ws.send('{"v":');
    expect(await p.cmd({ type: 'cmd:ping' })).toMatchObject({ ok: true });
    const bad = await peer(st);
    for (let i = 0; i < 20; i++) bad.ws.send('}');
    await bad.closed;
    expect(bad.closeInfo?.code).toBe(CLOSE_CODES.PROTOCOL_ERROR);
    for (let i = 0; i < 100 && st.server.hub.connected() !== 1; i++) await sleep(20);
    expect(st.server.hub.connected()).toBe(1);
  });

  it('ошибки: нет сессии — SESSION_NOT_FOUND; нет элемента — NOT_FOUND; больше 32 подписок — LIMIT; хост не умеет или не подключён — UNSUPPORTED', async () => {
    const st = await stand();
    const ghost = randomUUID();
    const p = await peer(st);
    await p.hello({ proto: 2 });
    for (const cmd of [{ type: 'cmd:session.subscribe' }, { type: 'cmd:snapshot.get' }, { type: 'cmd:feed.page' }, { type: 'cmd:feed.item', itemId: 'b1', part: 'text' }]) {
      expect(await p.cmd({ ...cmd, sessionId: ghost }), cmd.type).toMatchObject({ ok: false, code: 'SESSION_NOT_FOUND' });
    }
    const ids: string[] = [];
    for (let i = 0; i < 33; i++) ids.push(st.registry.add());
    for (const id of ids.slice(0, 32)) expect((await p.subscribe(id)).ok, id).toBe(true);
    expect(await p.subscribe(ids[32]!)).toMatchObject({ ok: false, code: 'LIMIT' });
    // повторная подписка на уже подписанную — не новая
    expect((await p.subscribe(ids[0]!)).ok).toBe(true);
    expect(await p.cmd({ type: 'cmd:session.rename', sessionId: ids[0]!, name: 'новое' })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    const sid = st.registry.add();
    expect(await p.cmd({ type: 'cmd:feed.item', sessionId: sid, itemId: 'b0', part: 'text' })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    // без хоста команды движка не исполняются, лента работает
    const bare = await stand({ withHost: false });
    const q = await peer(bare);
    await q.hello({ proto: 2 });
    const own = bare.registry.add();
    bare.server.hub.user(own, 'реплика');
    expect(await q.cmd({ type: 'cmd:message.send', sessionId: own, text: 'привет' })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect((await q.cmd({ type: 'cmd:snapshot.get', sessionId: own })).ok).toBe(true);
  });

  it('пульс и backpressure: молчащий дольше pongTimeout — оборван; буфер выше порога дольше grace — 4403; сброс буфера прощает (§10.2, §10.3)', () => {
    const pingMs = 100, pongMs = 400, grace = 300;
    /** фейковый сокет с журналом вызовов и управляемым буфером отправки */
    const fake = () => {
      const calls: string[] = [];
      const state = { buffered: 0 };
      const wire: Wire = {
        ping: () => calls.push('ping'), terminate: () => calls.push('terminate'),
        close: (code) => calls.push(`close:${code}`), get bufferedAmount() { return state.buffered; },
      };
      const conn = new Conn({} as never, 'local', 1, 1000);
      const tick = (t: number) => tickConn(wire, conn, t, pingMs, pongMs, grace, CLIENT_BUFFER_HARD_BYTES);
      return { calls, state, conn, tick };
    };
    // живой: пинг каждые 100 мс, pong приходит впритык — не порван
    const alive = fake();
    alive.tick(1099);
    expect(alive.calls).toEqual([]);
    alive.tick(1100);
    alive.conn.seenAt = 1100;
    alive.tick(1200);
    alive.conn.seenAt = 1499;
    alive.tick(1500);
    alive.tick(1599);
    expect(alive.calls).toEqual(['ping', 'ping', 'ping']);
    // мёртвый: 400 мс без pong — обрыв, new ping не шлётся
    const dead = fake();
    dead.tick(1100);
    dead.tick(1399);
    dead.tick(1400);
    // 1399: пинг по расписанию (299 мс с прошлого), жив; 1400: 400 мс без pong — обрыв
    expect(dead.calls).toEqual(['ping', 'ping', 'terminate']);
    // медленный: буфер выше порога непрерывно 300 мс — 4403
    const slow = fake();
    slow.state.buffered = CLIENT_BUFFER_HARD_BYTES + 1;
    slow.tick(1200);
    slow.conn.seenAt = 1300;
    slow.tick(1499);
    expect(slow.calls).toEqual(['ping', 'ping']);
    slow.tick(1500);
    expect(slow.calls.at(-1)).toBe(`close:${CLOSE_CODES.SLOW_CONSUMER}`);
    // выбрался из ямы и застрял снова: отсчёт grace начинается заново
    const stuck = fake();
    stuck.state.buffered = CLIENT_BUFFER_HARD_BYTES * 3;
    stuck.tick(1200);
    stuck.state.buffered = 0;
    stuck.tick(1299); // буфер пришёл в норму — долг прощён
    stuck.state.buffered = CLIENT_BUFFER_HARD_BYTES + 1;
    stuck.conn.seenAt = 1300;
    stuck.tick(1301); // снова выше порога: отсчёт grace с нуля
    stuck.tick(1600);
    expect(stuck.calls).not.toContain(`close:${CLOSE_CODES.SLOW_CONSUMER}`);
    stuck.tick(1601);
    expect(stuck.calls.at(-1)).toBe(`close:${CLOSE_CODES.SLOW_CONSUMER}`);
    // буфер ровно на пороге — ещё не переполнение
    const edge = fake();
    edge.state.buffered = CLIENT_BUFFER_HARD_BYTES;
    for (const t of [1100, 1200, 1300, 1400]) { edge.conn.seenAt = t; edge.tick(t); }
    expect(edge.calls).toEqual(['ping', 'ping', 'ping', 'ping']);
  });

  it('живой клиент под коротким пульсом остаётся на линии (настоящий pong)', async () => {
    const st = await stand({ pingMs: 40, pongTimeoutMs: 300 });
    const p = await peer(st);
    await p.hello({ proto: 2 });
    await sleep(450);
    expect(p.closeInfo).toBeNull();
    expect(await p.cmd({ type: 'cmd:ping' })).toMatchObject({ ok: true });
  });

});

describe('очередь на проводе', () => {
  it('очередь по уровню: уровню 1 — как в v1, с base64; уровню 2 — картинки числом и превью текста', () => {
    const q: QueuedMessage[] = [{ id: 'q1', text: 'коротко', ts: 5, sent: false, images: ['AAAA'] }, { id: 'q2', text: 'д'.repeat(2000), ts: 6, sent: true }];
    expect(queueFor(1, q)).toEqual(q);
    // очередь словами хоста v2 (числом): старому окну — без счётчика, число его схему уронило бы
    expect(queueFor(1, [{ id: 'q3', text: 'х', ts: 7, sent: false, images: 2, truncated: true }])).toEqual([{ id: 'q3', text: 'х', ts: 7, sent: false }]);
    expect(queueFor(2, [{ id: 'q3', text: 'х', ts: 7, sent: false, images: 2 }])).toEqual([{ id: 'q3', text: 'х', ts: 7, sent: false, images: 2 }]);
    const v2 = queueFor(2, q)!;
    expect(v2).toEqual([{ id: 'q1', text: 'коротко', ts: 5, sent: false, images: 1 }, { id: 'q2', text: 'д'.repeat(FEED_QUEUE_TEXT_MAX), truncated: true, ts: 6, sent: true }]);
    expect(queuedMessageSchemaV2.array().safeParse(v2).success).toBe(true);
    expect(queuedMessageSchemaV2.array().safeParse(queueFor(2, [{ ...q[0]!, images: [] }])).success).toBe(true);
    expect(queueFor(2, undefined)).toBeUndefined();
  });
});
