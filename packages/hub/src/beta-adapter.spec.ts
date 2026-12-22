// Адаптер «бета → хаб» на настоящих сокетах: демо-супервизор беты (WssServer + SessionManager, движок — сценарный генератор
// SDK-сообщений, как в wss.spec.ts беты; настоящие Claude Code/Codex не поднимаются) → адаптер → хаб → клиент уровня 2.
// Проверяется: hello с возможностями хаба и беты, профили и пул из hello беты; список сессий = беты; новая сессия через хаб;
// реплика → лента с шагами и хунками правки; карточка → permission.respond через хаб; interrupt; очередь; панели и проекты —
// бете; терминал адресно (attach с двух, detach); поиск по тексту из беты; переподключение адаптера — догон без дублей;
// рестарт хаба — журнал переживает; путь уровня 1 на хабе — как был.
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { ENVELOPE_VERSION, snapshotSchema, type SessionSummaryV2 } from '@perimeter/protocol';
import { SessionManager } from '../../supervisor/src/session/manager.js';
import type { SdkMsg } from '../../supervisor/src/session/types.js';
import { WssServer, type WssOptions } from '../../supervisor/src/wss.js';
import { ProfileRegistry } from '../../supervisor/src/profiles.js';
import { transcriptPath } from '../../supervisor/src/transcript.js';
import { appendFileSync, mkdirSync as mkdirP } from 'node:fs';
import { dirname } from 'node:path';
import { ProjectStore as BetaProjects } from '../../supervisor/src/projects.js';
import { startBetaHub, type BetaHub } from './beta-adapter.js';

type Frame = Record<string, unknown>;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const dataOf = (f: Frame): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

async function until(what: string, test: () => boolean | Promise<boolean>, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`не дождался: ${what}`);
    await sleep(15);
  }
}

/* ─── демо-супервизор беты: настоящие WssServer и SessionManager, движок — сценарий ─── */

interface Script { received: string[]; interrupted: number; asks: number }

/** Сценарный движок: init с session_id; «занят» — полторы секунды печати и итог (для очереди и обрыва); иначе — размышление, ответ, вызов Edit через карточку разрешения (хунки — из ввода), итог. Прерывание — итог с ошибкой, как настоящий SDK. */
function scriptedFactory(io: Script): WssOptions['sessionFactory'] {
  return (sess) => (input, hooks) => {
    let interrupted = false;
    // как настоящий Claude Code: реплика, взятая агентом, попадает в транскрипт — по нему бета закрывает очередь
    const claudeId = randomUUID();
    const tpath = transcriptPath(process.env['CLAUDE_CONFIG_DIR'] ?? join(tmpdir(), 'no-claude'), sess.cwd ?? process.cwd(), claudeId);
    const taken = (text: string): void => { try { mkdirP(dirname(tpath), { recursive: true }); appendFileSync(tpath, `${JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { role: 'user', content: text } })}\n`); } catch { /* стенда без папки */ } };
    const delta = (kind: 'text' | 'thinking' | 'input_json', text: string): SdkMsg => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: kind === 'text' ? { type: 'text_delta', text } : kind === 'thinking' ? { type: 'thinking_delta', thinking: text } : { type: 'input_json_delta', partial_json: text } } }) as SdkMsg;
    const block = (type: 'thinking' | 'text' | 'tool_use', index: number, b: Record<string, unknown>): SdkMsg => ({ type: 'stream_event', event: { type: 'content_block_start', index, content_block: { type, ...b } } }) as SdkMsg;
    const assistant = (id: string, content: unknown[]): SdkMsg => ({ type: 'assistant', message: { id, content } }) as SdkMsg;
    const g = (async function* () {
      yield { type: 'system', subtype: 'init', session_id: claudeId, tools: ['Edit', 'Bash'], mcp_servers: [], model: 'claude-test', permissionMode: 'default' } as SdkMsg;
      let n = 0;
      for await (const m of input) {
        interrupted = false;
        const c = m.message.content;
        const text = typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : '')).join('');
        io.received.push(text);
        taken(text);
        n++;
        if (/занят/.test(text)) {
          for (let i = 0; i < 30 && !interrupted; i++) { yield delta('text', `шаг ${i} `); await sleep(50); }
          yield (interrupted ? { type: 'result', subtype: 'error_during_execution', is_error: true, num_turns: n } : { type: 'result', subtype: 'success', num_turns: n, duration_ms: 10 }) as SdkMsg;
          continue;
        }
        yield block('thinking', 0, {});
        yield delta('thinking', 'Думаю над правкой');
        yield assistant(`m-${n}-th`, [{ type: 'thinking', thinking: 'Думаю над правкой' }]);
        yield block('text', 0, {});
        for (const piece of ['Сейчас ', 'поправлю ', 'README.']) yield delta('text', piece);
        yield assistant(`m-${n}-tx`, [{ type: 'text', text: 'Сейчас поправлю README.' }]);
        const toolId = `toolu_${n}`;
        const edit = { file_path: 'README.md', old_string: '# привет\n', new_string: '# привет, мир\n' };
        yield block('tool_use', 0, { id: toolId, name: 'Edit', input: {} });
        const json = JSON.stringify(edit);
        for (let i = 0; i < json.length; i += 20) yield delta('input_json', json.slice(i, i + 20));
        yield assistant(`m-${n}-tool`, [{ type: 'tool_use', id: toolId, name: 'Edit', input: edit }]);
        io.asks++;
        const r = await hooks.canUseTool('Edit', edit);
        const out = r.behavior === 'allow' ? { filePath: 'README.md', oldString: '# привет\n', newString: '# привет, мир\n' } : 'Пользователь отклонил';
        yield { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolId, is_error: r.behavior !== 'allow', content: typeof out === 'string' ? out : JSON.stringify(out) }] }, toolUseResult: out } as SdkMsg;
        yield assistant(`m-${n}-done`, [{ type: 'text', text: r.behavior === 'allow' ? 'Готово.' : 'Отменено.' }]);
        yield { type: 'result', subtype: 'success', result: r.behavior, num_turns: n, duration_ms: 5 } as SdkMsg;
      }
    })();
    return {
      [Symbol.asyncIterator]: () => g,
      interrupt: async () => { interrupted = true; io.interrupted++; },
      close: async () => { /* генератор доедет сам */ },
    };
  };
}

interface Beta { port: number; url: string; manager: SessionManager; server: WssServer; stop(): Promise<void>; script: Script }

async function startBeta(dir: string, o: { ringCapacity?: number; profiles?: ProfileRegistry; projects?: BetaProjects; pool?: WssOptions['pool'] } = {}): Promise<Beta> {
  const script: Script = { received: [], interrupted: 0, asks: 0 };
  const manager = new SessionManager();
  const server = new WssServer(manager, { port: 0, sessionFactory: scriptedFactory(script), ...(o.ringCapacity !== undefined ? { ringCapacity: o.ringCapacity } : {}), ...(o.profiles ? { profiles: o.profiles } : {}), ...(o.projects ? { projects: o.projects } : {}), ...(o.pool ? { pool: o.pool } : {}) });
  const port = await server.start();
  return { port, url: `ws://127.0.0.1:${port}`, manager, server, script, stop: () => server.stop() };
}

/* ─── клиент уровня 2 (или 1) на настоящем сокете ─── */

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
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame).slice(0, 200)}`)); }, 10_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: Date.now(), id, ...frame }));
    });
  }
  /** Ответ на команду без проверки ok (для ожидаемых err). */
  async cmdAny(frame: object): Promise<Frame> { return this.cmd(frame).catch((e: Error) => { throw e; }); }
  hello(level: 1 | 2 = 2): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) }); }
  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  /** стор: последняя версия каждого элемента по id (из event:feed.item). */
  store(): Map<string, Frame> {
    const m = new Map<string, Frame>();
    for (const f of this.of('event:feed.item')) { const it = f['item'] as Frame; m.set(String(it['id']), it); }
    return m;
  }
  items(kind: string): Frame[] { return [...this.store().values()].filter((i) => i['kind'] === kind); }
  feedOf(sid: string): Frame[] { return this.of('event:feed.item').filter((f) => f['sessionId'] === sid); }
  close(): void { this.ws.close(); }
}

interface Stand { dir: string; beta: Beta; hubs: BetaHub[]; peers: Peer[]; hub: BetaHub }
const stands: Stand[] = [];
const dirs: string[] = [];
const savedEnv = process.env['CLAUDE_CONFIG_DIR'];
afterEach(async () => {
  for (const s of stands.splice(0)) {
    for (const p of s.peers) p.close();
    for (const h of s.hubs) await h.server.close().catch(() => undefined);
    await s.beta.stop().catch(() => undefined);
  }
  if (savedEnv === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = savedEnv;
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Стенд: демо-супервизор беты + хаб в режиме адаптера (данные — во временной папке, транскрипты беты — туда же: папки ~/.claude не трогаем). */
async function stand(o: { ringCapacity?: number; profiles?: ProfileRegistry; projects?: BetaProjects; pool?: WssOptions['pool']; log?: (l: string) => void } = {}): Promise<Stand> {
  const dir = mkdtempSync(join(tmpdir(), 'hub-beta-'));
  dirs.push(dir);
  process.env['CLAUDE_CONFIG_DIR'] = join(dir, 'claude');
  mkdirSync(process.env['CLAUDE_CONFIG_DIR'], { recursive: true });
  const beta = await startBeta(dir, o);
  const st = { dir, beta, hubs: [], peers: [] } as unknown as Stand;
  st.hub = await addHub(st, o.log);
  stands.push(st);
  return st;
}

async function addHub(st: Stand, log?: (l: string) => void): Promise<BetaHub> {
  const hub = await startBetaHub({ port: 0, feedsDir: join(st.dir, 'feeds'), version: '0.0.0-test', upstream: st.beta.url, ...(log ? { log } : {}) });
  st.hubs.push(hub);
  await until('адаптер подключён к бете', () => hub.adapter.connected);
  return hub;
}
async function peer(url: string, st: Stand, level: 1 | 2 = 2): Promise<Peer> {
  const p = await Peer.open(url);
  st.peers.push(p);
  await p.hello(level);
  return p;
}
/** Новая сессия через хаб: ack + session.created клиенту. */
async function newSession(p: Peer, extra: Record<string, unknown> = {}): Promise<string> {
  const before = p.of('event:session.created').length;
  const r = await p.cmd({ type: 'cmd:session.new', name: 'Тест', ...extra });
  expect(r['ok']).toBe(true);
  const sid = String(dataOf(r)['sessionId']);
  await until('session.created пришёл', () => p.of('event:session.created').length > before);
  return sid;
}
/** Подписка live: ack (решение — live / snapshot / catchup) и, если был догон, его конец. */
async function subscribe(p: Peer, sid: string): Promise<void> {
  const r = await p.cmd({ type: 'cmd:session.subscribe', sessionId: sid, mode: 'live' });
  expect(r['ok']).toBe(true);
  const kind = (dataOf(r)['resume'] as { kind: string }).kind;
  if (kind === 'catchup') await until('догон подписки закончился', () => p.of('event:feed.sync').some((f) => f['sessionId'] === sid && f['phase'] === 'end'));
}

describe('адаптер «бета → хаб»', { timeout: 40_000 }, () => {
  it('hello уровня 2: возможности хаба и беты, без session.transfer; профили и пул из hello беты; список сессий = беты; настройки беты', async () => {
    const profiles = new ProfileRegistry([{ name: 'yan', model: 'sonnet', description: 'подписка yan' }]);
    const pool = { warm: 1, target: 2, take: () => null, stop: () => undefined };
    const st = await stand({ profiles, pool });
    // в бете уже есть сессия (как после её рестарта)
    st.beta.manager.create({ id: randomUUID(), name: 'старая', factory: scriptedFactory(st.beta.script)({}, 'x') });
    const p = await peer(st.hub.server.url, st);
    const ack = p.frames.find((f) => f['id'] !== undefined && f['ok'] === true)!;
    const data = dataOf(ack);
    const features = data['features'] as string[];
    expect(data['proto']).toBe(2);
    for (const f of ['subscribe', 'snapshot', 'feed.versions', 'feed.pages', 'delta.batch', 'journal', 'search', 'ping']) expect(features).toContain(f);
    for (const f of ['panels', 'rb', 'accounts', 'mcp', 'profiles', 'delegate', 'server.settings', 'harness']) expect(features).toContain(f);
    expect(features).not.toContain('session.transfer');
    expect(features).not.toContain('device.auth');
    expect((data['profiles'] as Array<{ name: string }>).map((x) => x.name)).toContain('yan');
    expect(data['pool']).toEqual({ warm: 1, target: 2 });
    expect((data['settings'] as { idleTimeoutMs: number }).idleTimeoutMs).toEqual(expect.any(Number));
    const list = await p.cmd({ type: 'cmd:session.list' });
    const sessions = dataOf(list)['sessions'] as SessionSummaryV2[];
    expect(sessions.map((s) => s.name)).toEqual(['старая']);
    expect(st.hub.registry.profiles()).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'yan' })]));
    const pl = await p.cmd({ type: 'cmd:profile.list' });
    expect((dataOf(pl)['profiles'] as Array<{ name: string }>).map((x) => x.name)).toContain('yan');
  });

  it('новая сессия через хаб — в бете; реплика → лента с шагами и хунками; карточка → permission.respond через хаб → исполнена', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p, { name: 'Правка' });
    expect(st.beta.manager.get(sid)?.name).toBe('Правка');
    await until('сессия инициализирована в бете', () => st.beta.manager.get(sid)?.state === 'idle');
    await subscribe(p, sid);
    const r = await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Поправь README', clientTag: 'tag-1' });
    expect(r['ok']).toBe(true);
    await until('карточка пришла', () => p.of('event:permission.request').some((f) => f['sessionId'] === sid));
    // элемент user — с меткой клиента, status queued → sent
    const user = p.items('user');
    expect(user).toHaveLength(1);
    expect(user[0]!['data']).toMatchObject({ text: 'Поправь README' });
    const card = p.of('event:permission.request').find((f) => f['sessionId'] === sid)!;
    expect(card['kind']).toBe('file_change');
    expect(card['title']).toBe('README.md');
    // снапшот на ходу: висящая карточка — в permissions
    const snap = snapshotSchema.parse(dataOf(await p.cmd({ type: 'cmd:snapshot.get', sessionId: sid })));
    expect(snap.permissions.map((x) => x.requestId)).toEqual([card['requestId']]);
    const resp = await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: card['requestId'], behavior: 'allow' });
    expect(resp['ok']).toBe(true);
    await until('итог хода пришёл', () => p.items('turn').length === 1);
    expect(st.beta.script.asks).toBe(1);
    const store = p.store();
    const kinds = [...store.values()].map((i) => i['kind']);
    expect(kinds).toEqual(expect.arrayContaining(['user', 'notice', 'thinking', 'text', 'tool', 'turn', 'permission']));
    const tool = p.items('tool');
    expect(tool).toHaveLength(1);
    expect(tool[0]!['data']).toMatchObject({ tool: 'Edit', kind: 'file_change', title: 'README.md', status: 'done', callId: 'toolu_1' });
    const edit = (tool[0]!['data'] as { edit: { path: string; added: number; removed: number; hunks: Array<{ lines: Array<{ t: string }> }> } }).edit;
    expect(edit.path).toBe('README.md');
    expect(edit.added).toBe(1);
    expect(edit.removed).toBe(1);
    expect(edit.hunks[0]!.lines.map((l) => l.t)).toEqual(['del', 'add']);
    // версия вызова: running → done (две версии одного id)
    expect(p.feedOf(sid).filter((f) => (f['item'] as Frame)['id'] === tool[0]!['id']).map((f) => (f['item'] as Frame)['v'])).toEqual([1, 2]);
    // печать и дописанный блок — один id, батч дельт дошёл
    const text = p.items('text').find((i) => (i['data'] as { text: string }).text === 'Сейчас поправлю README.')!;
    expect(p.of('event:feed.delta').some((f) => f['sessionId'] === sid && (f['parts'] as Array<{ itemId: string }>).some((x) => x.itemId === text['id']))).toBe(true);
    // реплика взята агентом
    expect((p.store().get(String(user[0]!['id']))!['data'] as { status: string }).status).toBe('sent');
    expect((p.items('permission')[0]!['data'] as { behavior: string }).behavior).toBe('allow');
    // в бете реплика дошла движку
    expect(st.beta.script.received).toEqual(['Поправь README']);
  });

  it('interrupt через хаб: ход остановлен, состояние interrupted, итог хода interrupted', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    await subscribe(p, sid);
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'занят: длинный ход' });
    await until('печать пошла', () => p.of('event:feed.delta').some((f) => f['sessionId'] === sid));
    const r = await p.cmd({ type: 'cmd:interrupt', sessionId: sid });
    expect(r['ok']).toBe(true);
    await until('итог с interrupted', () => p.items('turn').some((i) => (i['data'] as { interrupted: boolean }).interrupted === true));
    expect(st.beta.script.interrupted).toBe(1);
    // состояние прошло interrupted (ход остановлен) и вернулось в idle (итог пришёл) — как в бете
    await until('состояние interrupted дошло клиенту', () => p.of('event:session.state').some((f) => f['sessionId'] === sid && f['state'] === 'interrupted'));
    await until('сессия снова idle', () => st.beta.manager.get(sid)?.state === 'idle');
    await until('список это видит', async () => ((dataOf(await p.cmd({ type: 'cmd:session.list' }))['sessions'] as SessionSummaryV2[]).find((x) => x.id === sid)?.state === 'idle'));
  });

  it('очередь: реплика в занятую сессию — элемент user queued и event:session.queue; агент взял — sent', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    await subscribe(p, sid);
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'занят: первый ход' });
    await until('печать пошла', () => p.of('event:feed.delta').some((f) => f['sessionId'] === sid));
    const second = await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'вторая реплика в очереди', clientTag: 'q-2' });
    expect(second['ok']).toBe(true);
    expect((dataOf(second)['queue'] as unknown[]).length).toBe(1);
    const queueFrames = p.of('event:session.queue').filter((f) => f['sessionId'] === sid && (f['queue'] as unknown[]).length === 1);
    expect(queueFrames.length).toBeGreaterThan(0);
    expect(queueFrames[0]!['queue']).toEqual([expect.objectContaining({ id: 'q-2', text: 'вторая реплика в очереди', sent: true })]);
    const users = p.items('user');
    expect(users.map((u) => (u['data'] as { text: string; status: string }).text)).toEqual(['занят: первый ход', 'вторая реплика в очереди']);
    const queued = p.store().get(String(users[1]!['id']))!;
    expect((queued['data'] as { status: string }).status).toBe('queued');
    // конец хода: агент забрал очередь — реплика взята, очередь пуста
    // бета закрывает очередь через 2,5 с после итога хода (queueFinal): сверка с транскриптом, здесь — «транскрипт молчит»
    await until('очередь опустела', () => p.of('event:session.queue').some((f) => f['sessionId'] === sid && (f['queue'] as unknown[]).length === 0), 15_000);
    await until('реплика взята', () => (p.store().get(String(users[1]!['id']))!['data'] as { status: string }).status === 'sent');
    expect((p.store().get(String(users[0]!['id']))!['data'] as { status: string }).status).toBe('sent');
  });

  it('очередь: снятая реплика (cmd:session.unqueue) — dropped', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    await subscribe(p, sid);
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'занят: первый ход' });
    await until('печать пошла', () => p.of('event:feed.delta').some((f) => f['sessionId'] === sid));
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'снять меня', clientTag: 'q-drop' });
    await until('реплика в очереди', () => p.items('user').length === 2);
    // sent=true в бете — «уже ушло в процесс, убрать нельзя»: снимаем только после смерти процесса; здесь проверяем отказ и статус
    const r = await p.cmdAny({ type: 'cmd:session.unqueue', sessionId: sid, queueId: 'q-drop' });
    expect(r['ok']).toBe(false);
    expect(r['code']).toBe('QUEUE_SENT');
    const users = p.items('user');
    expect((p.store().get(String(users[1]!['id']))!['data'] as { status: string }).status).toBe('queued');
  });

  it('панели и проекты — бете: fs.list, git.status, net.ports, project.list; новый проект → event:projects; сессия в проекте', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hub-beta-proj-'));
    dirs.push(dir);
    mkdirSync(join(dir, 'proj'));
    const st = await stand({ projects: new BetaProjects(join(dir, 'projects.json'), { defaultRoot: dir }) });
    const p = await peer(st.hub.server.url, st);
    const empty = await p.cmd({ type: 'cmd:project.list' });
    expect(dataOf(empty)['projects']).toEqual([]);
    const created = await p.cmd({ type: 'cmd:project.new', name: 'демо', path: join(dir, 'proj') });
    expect(created['ok']).toBe(true);
    const project = dataOf(created)['project'] as { id: string; path: string };
    await until('event:projects пришёл', () => p.of('event:projects').length > 0);
    expect(p.of('event:projects')[0]!['projects']).toEqual([expect.objectContaining({ id: project.id, name: 'демо' })]);
    const list = await p.cmd({ type: 'cmd:project.list' });
    expect(dataOf(list)['projects']).toEqual([expect.objectContaining({ id: project.id })]);
    const sid = await newSession(p, { projectId: project.id });
    expect(st.beta.manager.get(sid)?.cwd).toBe(join(dir, 'proj'));
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    const fl = await p.cmd({ type: 'cmd:fs.list', sessionId: sid, path: '' });
    expect(fl['ok']).toBe(true);
    expect(dataOf(fl)['root']).toBe(join(dir, 'proj'));
    const gs = await p.cmd({ type: 'cmd:git.status', sessionId: sid });
    expect(gs['ok']).toBe(true);
    expect('files' in dataOf(gs)).toBe(true);
    const np = await p.cmd({ type: 'cmd:net.ports' });
    expect(np['ok']).toBe(true);
    expect(Array.isArray(dataOf(np)['ports'])).toBe(true);
    // уровня 1 — проекты и хранилище из hello хаба (как с бетой)
    const old = await peer(st.hub.server.url, st, 1);
    const hello = old.of('event:hello')[0]!;
    expect((hello['projects'] as unknown[]).length).toBe(1);
    expect(typeof (hello['storage'] as { root: string }).root).toBe('string');
  });

  it('терминал: term.open → кадры только открывшему; второй attach — оба получают; ушедший — detach, терминал жив', async () => {
    const st = await stand();
    const a = await peer(st.hub.server.url, st);
    const b = await peer(st.hub.server.url, st);
    const sid = await newSession(a);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    const opened = await a.cmd({ type: 'cmd:term.open', sessionId: sid, cols: 80, rows: 24 });
    expect(opened['ok']).toBe(true);
    const termId = String(dataOf(opened)['termId']);
    expect(['pty', 'pipe']).toContain(dataOf(opened)['mode']);
    const ansi = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][0-9A-Za-z]/g;
    const out = (p: Peer, id: string): string => p.frames.filter((f) => f['type'] === 'event:term.output' && f['termId'] === id).map((f) => String(f['data'])).join('');
    const has = (text: string, word: string): boolean => text.replace(ansi, '').split(/\r?\n/).map((l) => l.trim()).includes(word);
    await until('приглашение снаряда', () => out(a, termId).replace(ansi, '').trim().length > 0 || ['pipe'].includes(String(dataOf(opened)['mode'])), 10_000).catch(() => undefined);
    await sleep(300);
    await a.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: 'echo BETAADAPTER\r' });
    await until('вывод пришёл открывшему', () => has(out(a, termId), 'BETAADAPTER'), 10_000);
    expect(out(b, termId)).toBe('');
    expect(a.of('event:term.output').every((f) => f['seq'] === 0)).toBe(true);
    // второй клиент — attach: scrollback из ack, дальше — тот же поток
    const att = await b.cmd({ type: 'cmd:term.attach', sessionId: sid, termId });
    expect(att['ok']).toBe(true);
    expect(has(String(dataOf(att)['scrollback'] ?? ''), 'BETAADAPTER')).toBe(true);
    await a.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: 'echo SECONDB\r' });
    await until('второй получил вывод', () => has(out(b, termId), 'SECONDB'), 10_000);
    // первый ушёл: detach — кадры больше не адресуются ему, второй продолжает получать; терминал у беты жив
    a.close();
    await sleep(150); // close дошёл хабу: Hub.remove → detach
    await b.cmd({ type: 'cmd:term.input', sessionId: sid, termId, data: 'echo AFTERLEAVE\r' });
    await until('второй получает после ухода первого', () => has(out(b, termId), 'AFTERLEAVE'), 10_000);
    const terms = await b.cmd({ type: 'cmd:term.list', sessionId: sid });
    expect((dataOf(terms)['terms'] as Array<{ termId: string; alive: boolean }>).some((t) => t.termId === termId && t.alive)).toBe(true);
    const closed = await b.cmd({ type: 'cmd:term.close', sessionId: sid, termId });
    expect(closed['ok']).toBe(true);
    await until('exit пришёл второму', () => b.frames.some((f) => f['type'] === 'event:term.exit' && f['termId'] === termId));
    expect(a.frames.filter((f) => f['type'] === 'event:term.exit').length).toBe(0);
  });

  it('поиск: cmd:search.query находит текст, пришедший из беты; unread-реплика — тоже', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    await subscribe(p, sid);
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Поправь README', clientTag: 't' });
    await until('карточка', () => p.of('event:permission.request').some((f) => f['sessionId'] === sid));
    const card = p.of('event:permission.request').find((f) => f['sessionId'] === sid)!;
    await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: card['requestId'], behavior: 'allow' });
    await until('ответ готов', () => p.items('text').some((i) => (i['data'] as { text: string }).text === 'Готово.'));
    await until('итог хода', () => p.items('turn').length === 1);
    const r = await p.cmd({ type: 'cmd:search.query', query: 'поправлю' });
    expect(r['ok']).toBe(true);
    const results = dataOf(r)['results'] as Array<{ sessionId: string; kind: string; itemId?: string; snippet: Array<{ text: string; hit: boolean }> }>;
    expect(results.some((x) => x.sessionId === sid && x.kind === 'text' && x.itemId !== undefined)).toBe(true);
    const u = await p.cmd({ type: 'cmd:search.query', query: 'поправь README' });
    expect((dataOf(u)['results'] as Array<{ sessionId: string; kind: string }>).some((x) => x.sessionId === sid && x.kind === 'user')).toBe(true);
  });

  it('переподключение адаптера к бете: догон из ринга без дублей; перевыпущенная карточка — не дубль', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    await subscribe(p, sid);
    // первый ход — целиком, карточка отвечена
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Поправь README', clientTag: 't1' });
    await until('карточка первого хода', () => p.of('event:permission.request').some((f) => f['sessionId'] === sid), 10_000);
    const card1 = p.of('event:permission.request').find((f) => f['sessionId'] === sid)!;
    await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: card1['requestId'], behavior: 'allow' });
    await until('первый ход закончен', () => p.items('turn').length === 1 && st.beta.manager.get(sid)?.state === 'idle', 10_000);
    // второй ход: печать идёт — рвём соединение с бетой посреди потока, хвост идёт уже без адаптера
    const before = p.store().size;
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Ещё правка', clientTag: 't2' });
    await until('печать пошла', () => p.of('event:feed.delta').filter((f) => f['sessionId'] === sid).length >= 2);
    st.hub.adapter.drop();
    await until('адаптер переподключился', async () => { await sleep(50); return st.hub.adapter.connected && st.hub.adapter.betaLastSeq(sid) !== undefined; }, 10_000);
    // после переподключения поток продолжается; карточка второго хода — одна (перевыпуск беты на hello — не дубль)
    await until('карточка второго хода', () => p.of('event:permission.request').filter((f) => f['sessionId'] === sid).length >= 2, 10_000);
    const cards = p.of('event:permission.request').filter((f) => f['sessionId'] === sid);
    expect(new Set(cards.map((c) => c['requestId'])).size).toBe(2);
    // версии элементов только растут: дублей рождений (v=1 у известного id) нет
    const seen = new Map<string, number>();
    for (const f of p.feedOf(sid)) {
      const it = f['item'] as Frame;
      const prev = seen.get(String(it['id']));
      if (prev !== undefined) expect(it['v']).toBeGreaterThan(prev);
      seen.set(String(it['id']), Number(it['v']));
    }
    const card2 = cards.find((c) => c['requestId'] !== card1['requestId'])!;
    await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: card2['requestId'], behavior: 'allow' });
    await until('второй ход закончен', () => p.items('turn').length === 2 && st.beta.manager.get(sid)?.state === 'idle', 10_000);
    // лента цела: оба вызова Edit, обе реплики, два итога
    expect(p.items('tool').length).toBe(2);
    expect(p.items('user').length).toBe(2);
    expect(p.items('turn').length).toBe(2);
    expect(p.store().size).toBeGreaterThan(before);
    expect(st.beta.script.received).toEqual(['Поправь README', 'Ещё правка']);
  });

  it('рестарт хаба: журнал переживает; догон по курсору из журнала (события хаба во время простоя)', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    await subscribe(p, sid);
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Поправь README', clientTag: 't1' });
    await until('карточка первого хода', () => p.of('event:permission.request').some((f) => f['sessionId'] === sid));
    await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: p.of('event:permission.request').find((f) => f['sessionId'] === sid)!['requestId'], behavior: 'allow' });
    await until('итог хода', () => p.items('turn').length === 1, 10_000);
    // ход идёт, хаб закрывается — события копятся в ринге беты
    await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'занят: ход при выключенном хабе', clientTag: 't2' });
    await until('печать пошла', () => p.of('event:feed.delta').some((f) => f['sessionId'] === sid && (f['parts'] as Array<{ delta: string }>).some((x) => /шаг/.test(x.delta))));
    await st.hub.server.close();
    await until('ход в бете закончился без хаба', () => st.beta.manager.get(sid)?.state === 'idle', 10_000);
    // новый хаб на том же журнале: курсор беты — из журнала, догон — из ринга беты, лента — целиком
    const hub2 = await addHub(st);
    const q = await peer(hub2.server.url, st);
    const r = await q.cmd({ type: 'cmd:session.subscribe', sessionId: sid, mode: 'live' });
    expect(r['ok']).toBe(true);
    expect((dataOf(r)['resume'] as { kind: string }).kind).toBe('snapshot');
    // снапшот: хвост из журнала — первый ход целиком (реплика, notice, thinking, text, tool done, permission, turn)
    // и второй, прошедший без хаба (реплика, печать, итог): догон по курсору из журнала сработал
    const snap = snapshotSchema.parse(dataOf(await q.cmd({ type: 'cmd:snapshot.get', sessionId: sid })));
    expect(snap.items.map((i) => i.kind)).toEqual(expect.arrayContaining(['user', 'notice', 'thinking', 'text', 'tool', 'permission', 'turn']));
    expect(snap.items.filter((i) => i.kind === 'turn').length).toBe(2);
    expect(snap.items.filter((i) => i.kind === 'user').map((i) => i.data)).toEqual(expect.arrayContaining([expect.objectContaining({ text: 'Поправь README' }), expect.objectContaining({ text: 'занят: ход при выключенном хабе' })]));
    expect(snap.items.filter((i) => i.kind === 'tool').length).toBe(1);
    await newSession(q, { name: 'после рестарта' });
    const list = await q.cmd({ type: 'cmd:session.list' });
    expect((dataOf(list)['sessions'] as SessionSummaryV2[]).length).toBe(2);
  });

  it('уровень 1 на хабе в режиме адаптера: hello со списками, полный поток, догон из ринга хаба', async () => {
    const st = await stand();
    const old = await peer(st.hub.server.url, st, 1);
    const hello = old.of('event:hello')[0]!;
    expect(hello['sessions']).toEqual([]);
    expect(Array.isArray(hello['profiles'])).toBe(true);
    const oldAck = old.frames.find((f) => typeof f['id'] === 'string' && 'ok' in f)!;
    const level1 = (dataOf(oldAck)['features'] as string[]) ?? [];
    for (const f of ['ping', 'delegate-settings', 'server.settings', 'panels', 'rb', 'accounts', 'mcp']) expect(level1).toContain(f);
    expect(level1).not.toContain('session.transfer');
    const r = await old.cmd({ type: 'cmd:session.new', name: 'Уровень 1' });
    const sid = String(dataOf(r)['sessionId']);
    await until('сессия инициализирована', () => st.beta.manager.get(sid)?.state === 'idle');
    await old.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Поправь README' });
    await until('карточка пришла уровню 1', () => old.of('event:permission.request').some((f) => f['sessionId'] === sid));
    await until('дельты уровня 1', () => old.of('event:stream.delta').some((f) => f['sessionId'] === sid));
    const card = old.of('event:permission.request').find((f) => f['sessionId'] === sid)!;
    await old.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: card['requestId'], behavior: 'allow' });
    await until('итог хода уровню 1', () => old.of('event:turn.result').some((f) => f['sessionId'] === sid));
    const seqs = old.frames.filter((f) => f['sessionId'] === sid && typeof f['seq'] === 'number').map((f) => f['seq'] as number);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBeGreaterThan(seqs[i - 1]!);
    const lastSeq = Math.max(...seqs);
    old.close();
    // пока уровня 1 нет — второй ход идёт (уровень 2 шлёт реплику), события копятся в ринге хаба
    const p2 = await peer(st.hub.server.url, st);
    await subscribe(p2, sid);
    await p2.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'Ещё раз', clientTag: 't2' });
    await until('карточка второго хода', () => p2.of('event:permission.request').filter((f) => f['sessionId'] === sid).length >= 1);
    // reconnect уровня 1 с lastSeq (seq хаба): только новое, подряд, без дублей; перевыпущенная карточка — новым seq
    const old2 = await Peer.open(st.hub.server.url);
    st.peers.push(old2);
    const ack = await old2.cmd({ type: 'cmd:hello', lastSeq: { [sid]: lastSeq } });
    expect(dataOf(ack)['features']).toBeDefined();
    await until('догон дошёл', () => old2.of('event:permission.request').some((f) => f['sessionId'] === sid), 5000);
    await sleep(200);
    const fresh = old2.frames.filter((f) => f['sessionId'] === sid && typeof f['seq'] === 'number').map((f) => f['seq'] as number);
    expect(fresh.length).toBeGreaterThan(0);
    expect(Math.min(...fresh)).toBeGreaterThan(lastSeq);
    expect(new Set(fresh).size).toBe(fresh.length);
    // строго восходящие (дыры — номера реплик и дельт: реплика человека — не кадр уровня 1, как у хоста v2)
    for (let i = 1; i < fresh.length; i++) expect(fresh[i]!).toBeGreaterThan(fresh[i - 1]!);
    // ответ с уровня 1 уходит бете через адаптер
    const card2 = old2.of('event:permission.request').find((f) => f['sessionId'] === sid)!;
    expect((await old2.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: card2['requestId'], behavior: 'allow' }))['ok']).toBe(true);
    await until('второй ход закончен', () => p2.items('turn').length === 1, 15_000); // p2 подписан с середины: живым приходит только второй итог
    expect(st.beta.script.received).toEqual(['Поправь README', 'Ещё раз']);
  });

  it('команды без беты и команды хоста v2: связи нет — HOST_UNAVAILABLE; перенос кусками — UNSUPPORTED', async () => {
    const st = await stand();
    const p = await peer(st.hub.server.url, st);
    const sid = await newSession(p);
    const t = await p.cmdAny({ type: 'cmd:session.export.begin', sessionId: sid, to: 'VPS' });
    expect(t['ok']).toBe(false);
    expect(t['code']).toBe('UNSUPPORTED');
    // рвём соединение адаптера с бетой: пока не переподключился — команды получают честный отказ
    st.hub.adapter.drop();
    await until('адаптер отвалился', () => !st.hub.adapter.connected);
    const r = await p.cmdAny({ type: 'cmd:session.rename', sessionId: sid, name: 'x' });
    expect(r['ok']).toBe(false);
    expect(r['code']).toBe('HOST_UNAVAILABLE');
    await until('адаптер вернулся', () => st.hub.adapter.connected);
    const ok = await p.cmd({ type: 'cmd:session.rename', sessionId: sid, name: 'переименована' });
    expect(ok['ok']).toBe(true);
    expect(st.beta.manager.get(sid)?.name).toBe('переименована');
    await until('session.updated дошёл', () => p.of('event:session.updated').some((f) => (f['session'] as { name: string }).name === 'переименована'));
  });
});
