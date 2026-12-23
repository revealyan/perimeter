// Интеграционные инварианты WSS (p0-design §5): seq без дыр (1), догон после обрыва (3),
// разрешение через сокет (4), неизвестный кадр игнорируется (5), хост 127.0.0.1 (6).

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import type { Frame } from '@perimeter/protocol';
import { PROTOCOL_VERSION } from '@perimeter/protocol';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import { transcriptPath } from './transcript.js';
import type { EngineHooks } from './session/engine.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { ProfileRegistry } from './profiles.js';
import { WssServer } from './wss.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const PARENT_SID = '4265f11d-e860-47ad-9b54-306e22e68390';

class Client {
  frames: Frame[] = [];
  private pending = new Map<string, Array<(f: Frame) => void>>();
  constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Frame;
      this.frames.push(f);
      const t = this.typeOf(f);
      if (!t) return;
      const list = this.pending.get(t);
      if (list && list.length) {
        const resolve = list.shift()!;
        resolve(f);
        if (!list.length) this.pending.delete(t);
      }
    });
  }
  send(f: unknown): void { this.ws.send(JSON.stringify(f)); }
  private typeOf(f: Frame): string | undefined {
    return 'type' in f ? f.type : undefined;
  }
  async wait<T = Frame>(type: string, ms = 4000): Promise<T> {
    const found = this.frames.find((f) => this.typeOf(f) === type);
    if (found) return found as T;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`нет кадра ${type}; есть: ${this.frames.map((f) => this.typeOf(f)).join(',')}`)), ms);
      const list = this.pending.get(type) ?? [];
      list.push((f) => { clearTimeout(timer); resolve(f as T); });
      this.pending.set(type, list);
    });
  }
  ackOf(id: string): Frame | undefined {
    return this.frames.find((f) => 'id' in f && f.id === id);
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

/** Фабрика-мок: возвращает QueryLike (генератор сценария + interrupt). */
function queryLike(script: (hooks: EngineHooks) => AsyncGenerator<SdkMsg>) {
  return (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => {
    void (async () => { for await (const _ of input) void _; })().catch(() => undefined);
    const g = script(hooks);
    return {
      [Symbol.asyncIterator]: () => g,
      interrupt: async () => undefined,
      close: async () => { /* генератор доедет сам */ },
    };
  };
}

describe('WSS-сервер', () => {
  it('инварианты 1/3/5/6: hello, поток, обрыв → догон без потерь, неизвестный кадр игнорируется, хост 127.0.0.1', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () {
      yield { type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
      // темп как у живого хода: обрыв ловит середину, хвост идёт уже без клиента
      for (let i = 0; i < 5; i++) {
        await sleep(80);
        yield { type: 'assistant', message: { id: `msg_${i}`, content: [{ type: 'text', text: `кусок-${i}` }] } } as SdkMsg;
      }
      await sleep(80);
      yield { type: 'result', subtype: 'success', total_cost_usd: 0.01, num_turns: 1, duration_ms: 10 } as SdkMsg;
      await sleep(1500); // держим процесс живым, пока тест переподключается
    }) });
    const port = await server.start();
    running.push(() => server.stop());

    // инвариант 6: слушаем только loopback
    expect(port).toBeGreaterThan(0);
    expect(server.boundHost).toBe('127.0.0.1');

    const c1 = await connect(port);
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c1.wait('event:hello');

    // неизвестный кадр не роняет и не отвечает (инвариант 5)
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'f1', type: 'cmd:из-будущего' });
    await sleep(150);
    expect(c1.frames.some((f) => 'id' in f && f.id === 'f1')).toBe(false);

    // создаём сессию
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new', name: 'тест' });
    const ack = await c1.wait('event:session.state'); // initializing
    expect((ack as { type?: string }).type).toBe('event:session.state');

    // ловим первые 3 события сессии и рвём соединение
    await c1.wait('event:message.assistant');
    await sleep(50);
    const seenBefore = c1.frames.filter((f) => 'type' in f && f.type === 'event:message.assistant');
    const sidFrame = c1.frames.find((f) => 'sessionId' in f && f.sessionId);
    const sid = (sidFrame as { sessionId?: string })?.sessionId ?? '';
    expect(sid).not.toBe('');
    const lastSeq = Math.max(...c1.frames.filter((f) => 'seq' in f).map((f) => (f as { seq: number }).seq));
    c1.close();

    await sleep(300); // пусть накопится хвост

    // переподключаемся с догоном (инвариант 3)
    const c2 = await connect(port);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: { [sid]: lastSeq } });
    await c2.wait('event:hello');
    await c2.wait('event:turn.result');
    await sleep(100);

    const all = c2.frames.filter((f) => 'seq' in f && (f as { sessionId?: string }).sessionId === sid);
    const seqs = all.map((f) => (f as { seq: number }).seq);
    // без дыр и строго восходящие
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1]! + 1);
    // всё, что было до обрыва, не дублируется
    expect(seqs[0]).toBe(lastSeq + 1);
    // суммарно видны те же события, что шли живьём + хвост
    const assistantTotal = c2.frames.filter((f) => 'type' in f && f.type === 'event:message.assistant').length;
    expect(assistantTotal).toBeGreaterThanOrEqual(5 - seenBefore.length);
    c2.close();
  });

  it('RESYNC_NEEDED при дыре глубже ринг-буфера', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, ringCapacity: 4, sessionFactory: () => queryLike(async function* () {
      yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
      for (let i = 0; i < 10; i++) {
        yield { type: 'assistant', message: { id: `m${i}`, content: [{ type: 'text', text: `${i}` }] } } as SdkMsg;
      }
      await sleep(1500);
    }) });
    const port = await server.start();
    running.push(() => server.stop());

    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c.wait('event:hello');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    await c.wait('event:message.assistant');
    const sidFrame = c.frames.find((f) => 'sessionId' in f && f.sessionId);
    const sid = (sidFrame as { sessionId?: string })?.sessionId ?? '';
    c.close();

    await sleep(300);
    const c2 = await connect(port);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: { [sid]: 0 } });
    const errFrame = await c2.wait('event:error');
    expect((errFrame as { code?: string }).code).toBe('RESYNC_NEEDED');
    c2.close();
  });

  it('мультиакк: профиль доходит до фабрики,Unknown профиль отклоняется,hello отдаёт профили', async () => {
    const manager = new SessionManager();
    const factoryArgs: Array<Record<string, unknown>> = [];
    const profiles = new ProfileRegistry([
      { name: 'yan', model: 'sonnet', description: 'подписка yan' },
      { name: 'acc2', configDir: '/home/yan/.perimeter/accounts/acc2/.claude' },
    ]);
    const server = new WssServer(manager, {
      port: 0,
      profiles,
      sessionFactory: (sess) => {
        factoryArgs.push({ ...sess });
        return queryLike(async function* () {
          yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
          await sleep(800);
        });
      },
    });
    const port = await server.start();
    running.push(() => server.stop());

    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    const hello = await c.wait('event:hello');
    const prof = (hello as unknown as { profiles?: Array<{ name: string }> }).profiles ?? [];
    // + аккаунт самого supervisor'а (сессии без профиля) — `default`
    expect(prof.map((p) => p.name)).toEqual(['yan', 'acc2', 'default']);

    // сессия под профилем
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new', profile: 'yan' });
    await c.wait('event:session.state');
    expect(factoryArgs.some((a) => a['profile'] === 'yan')).toBe(true);

    // Unknown профиль → err
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n2', type: 'cmd:session.new', profile: 'нет' });
    await sleep(150);
    const reply = c.frames.find((x) => 'id' in x && x.id === 'n2' && 'ok' in x) as unknown as { code?: string };
    expect(reply?.code).toBe('UNKNOWN_PROFILE');
    c.close();
  });

  it('автокомпакт: сводка сессии (new/settings/list) говорит чьё окно — модель, сессия или аккаунт', async () => {
    const manager = new SessionManager();
    const profiles = new ProfileRegistry([
      { name: 'zai', model: 'glm-5.4', long: ['glm-5.4'], compact: { 'glm-5.4': 400_000 }, compactWindow: 300_000 },
    ]);
    const server = new WssServer(manager, {
      port: 0,
      profiles,
      sessionFactory: () => queryLike(async function* () {
        yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
        await sleep(1500);
      }),
    });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    type Sess = { autoCompact?: unknown; compactWindow?: number };
    type Ack = { ok?: boolean; code?: string; data?: { sessionId?: string; session?: Sess; sessions?: Array<{ id: string } & Sess> } };
    const ackOf = async (id: string): Promise<Ack> => {
      for (let i = 0; i < 80 && !c.ackOf(id); i++) await sleep(25);
      return c.ackOf(id) as Ack;
    };

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c.wait('event:hello');

    // модель со своим окном
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new', profile: 'zai' });
    const a1 = await ackOf('n1');
    expect(a1.ok).toBe(true);
    const sid = a1.data?.sessionId ?? '';
    const created = c.frames.find((f) => 'type' in f && f.type === 'event:session.created') as { session?: Sess } | undefined;
    expect(created?.session?.autoCompact).toEqual({ source: 'model', window: 400_000, inherited: { source: 'model', window: 400_000 } });

    // своё окно сессии — важнее; «без своего» — окно модели
    await sleep(1200); // init → idle: настройки занятой сессии не принимаются
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 's1', type: 'cmd:session.settings', sessionId: sid, compactWindow: 500_000 });
    const a2 = await ackOf('s1');
    expect(a2.ok).toBe(true);
    expect(a2.data?.session?.compactWindow).toBe(500_000);
    expect(a2.data?.session?.autoCompact).toEqual({ source: 'session', window: 500_000, inherited: { source: 'model', window: 400_000 } });

    // окно у модели сняли — без своего сессия осталась бы с окном аккаунта
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'p1', type: 'cmd:profile.update', profile: 'zai', compact: {} });
    expect((await ackOf('p1')).ok).toBe(true);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'l1', type: 'cmd:session.list' });
    const a3 = await ackOf('l1');
    expect(a3.data?.sessions?.find((x) => x.id === sid)?.autoCompact).toEqual({ source: 'session', window: 500_000, inherited: { source: 'account', window: 300_000 } });
    c.close();
  });

  it('сессия из Claude Desktop (вкладка Code): поиск видит её в папке Desktop, заведение копирует транскрипт в аккаунт Perimeter', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-desk-'));
    const cfg = mkdtempSync(join(tmpdir(), 'cc-cfg-'));
    // корень папки Desktop зависит от системы: Windows — %APPDATA%, иначе — XDG_CONFIG_HOME
    const rootKey = process.platform === 'win32' ? 'APPDATA' : 'XDG_CONFIG_HOME';
    const prevRoot = process.env[rootKey];
    const prevCfg = process.env['CLAUDE_CONFIG_DIR'];
    const appData = join(home, 'appdata');
    mkdirSync(appData, { recursive: true });
    process.env[rootKey] = appData;
    process.env['CLAUDE_CONFIG_DIR'] = cfg;
    try {
      const sid = '33333333-3333-4333-8333-333333333333';
      const proj = join(home, 'proj');
      mkdirSync(proj, { recursive: true });
      const desktop = join(appData, 'Claude', 'claude-code-sessions', 'acct-1');
      const src = transcriptPath(desktop, proj, sid);
      mkdirSync(dirname(src), { recursive: true });
      writeFileSync(src, [
        JSON.stringify({ type: 'user', cwd: proj, message: { role: 'user', content: 'сделай красиво' } }),
        JSON.stringify({ type: 'assistant', cwd: proj, message: { role: 'assistant', content: [{ type: 'text', text: 'делаю' }] } }),
        JSON.stringify({ type: 'ai-title', aiTitle: 'красота' }),
      ].join('\n'));
      const manager = new SessionManager();
      const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () { await sleep(800); }) });
      const port = await server.start();
      running.push(() => server.stop());
      const c = await connect(port);
      type Ack = { ok?: boolean; data?: Record<string, unknown> };
      const reply = async (id: string): Promise<Ack> => {
        for (let i = 0; i < 200 && !c.ackOf(id); i++) await sleep(25);
        return c.ackOf(id) as Ack;
      };
      c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
      await reply('h1');
      c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'q', type: 'cmd:sessions.search', query: 'красота', foreign: true });
      const found = ((await reply('q')).data?.['sessions'] as Array<{ claudeSessionId: string; account: string; cwd: string | null; title: string }>) ?? [];
      expect(found.map((x) => [x.claudeSessionId, x.account, x.cwd])).toEqual([[sid, 'desktop', proj]]);
      c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'a', type: 'cmd:sessions.adopt', account: 'desktop', claudeSessionId: sid });
      const ack = await reply('a');
      expect(ack.ok).toBe(true);
      // Claude Code возьмёт историю только из папки аккаунта Perimeter — транскрипт скопирован; оригинал Desktop на месте
      expect(existsSync(transcriptPath(cfg, proj, sid))).toBe(true);
      expect(existsSync(src)).toBe(true);
      expect(manager.list().map((x) => [x.claudeSessionId, x.cwd, x.profile])).toEqual([[sid, proj, undefined]]);
      c.close();
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(cfg, { recursive: true, force: true });
      if (prevRoot === undefined) delete process.env[rootKey]; else process.env[rootKey] = prevRoot;
      if (prevCfg === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = prevCfg;
    }
  });

  it('провайдер сессии уходит клиенту: заданный — как есть, у остальных поля нет (значит Claude Code)', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () { await sleep(800); }) });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    type Ack = { ok?: boolean; data?: { sessionId?: string; sessions?: Array<{ name: string; provider?: string }> } };
    const reply = async (id: string): Promise<Ack> => {
      for (let i = 0; i < 200 && !c.ackOf(id); i++) await sleep(25);
      return c.ackOf(id) as Ack;
    };
    // провайдера задаёт движок при создании (Codex-движок — codex); сессии без поля — записанные раньше
    manager.create({ name: 'codex', provider: 'codex', factory: queryLike(async function* () { await sleep(800); }) });
    manager.create({ name: 'старая', factory: queryLike(async function* () { await sleep(800); }) });
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await reply('h1');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'l1', type: 'cmd:session.list' });
    const list = (await reply('l1')).data?.sessions ?? [];
    expect(list.map((x) => [x.name, x.provider])).toEqual([['codex', 'codex'], ['старая', undefined]]);
    c.close();
  });

  it('инвариант 4: карточка разрешения и ответ уходят через сокет; pending ждёт реконнекта', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* (hooks) {
      yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'default' } as SdkMsg;
      const decision = hooks.canUseTool('Bash', { command: 'npm test' });
      yield { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'жду одобрения' }] } } as SdkMsg;
      const r = await decision;
      yield { type: 'result', subtype: 'success', result: r.behavior } as SdkMsg;
      await sleep(1000);
    }) });
    const port = await server.start();
    running.push(() => server.stop());

    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c.wait('event:hello');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    const req = await c.wait('event:permission.request');
    const sid = (req as { sessionId?: string }).sessionId ?? '';
    const requestId = (req as { requestId: string }).requestId;

    // рвём соединение ДО ответа — запрос висит (pending)
    c.close();
    await sleep(150);

    // реконнект, догон, ответ
    const c2 = await connect(port);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: {} });
    await c2.wait('event:hello');
    // карточка всё ещё видна в списке сессий с needs
    const hello = c2.frames.find((f) => 'type' in f && f.type === 'event:hello') as { sessions?: Array<{ state?: string }> } | undefined;
    expect(hello?.sessions?.[0]?.state).toBe('waiting_permission');

    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'p1', type: 'cmd:permission.respond', requestId, behavior: 'allow' });
    const doneFrame = await c2.wait('event:turn.result');
    expect((doneFrame as { result?: string }).result).toBe('allow');
    c2.close();
  });
});

// ─── аудит WSS: живучесть демона, порядок кадров при hello, карточки свежему клиенту, ресинк ─────

const AUDIT_CLAUDE_SID = '66666666-6664-4666-8666-666666666666';
const auditInit = (): SdkMsg => ({ type: 'system', subtype: 'init', session_id: AUDIT_CLAUDE_SID, tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' });

async function waitReply(c: Client, id: string, ms = 3000): Promise<{ ok: boolean; code?: string; data?: Record<string, unknown> }> {
  for (let i = 0; i < ms / 20; i++) {
    const f = c.frames.find((x) => 'id' in x && x.id === id && 'ok' in x);
    if (f) return f as unknown as { ok: boolean; code?: string; data?: Record<string, unknown> };
    await sleep(20);
  }
  throw new Error(`нет ответа на ${id}`);
}

const sidOf = (c: Client): string => (c.frames.find((f) => 'sessionId' in f && f.sessionId) as { sessionId?: string } | undefined)?.sessionId ?? '';
const framesOf = (c: Client, sid: string) => c.frames.filter((f) => 'seq' in f && (f as { sessionId?: string }).sessionId === sid) as Array<Frame & { seq: number; type: string }>;

describe('аудит WSS', () => {
  it('ошибка внутри команды не роняет демон: permission.respond по несуществующей сессии → err', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () { yield auditInit(); await sleep(300); }) });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await c.wait('event:hello');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '77777777-7777-4777-8777-777777777777', id: 'p1', type: 'cmd:permission.respond', requestId: 'нет', behavior: 'allow' });
    const r = await waitReply(c, 'p1');
    expect(r.ok).toBe(false);
    // демон жив и отвечает дальше
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'l1', type: 'cmd:session.list' });
    expect((await waitReply(c, 'l1')).ok).toBe(true);
    c.close();
  });

  it('до hello клиент не получает событий сессий: догон идёт строго по порядку, без дублей', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () {
      yield auditInit();
      for (let i = 0; i < 40; i++) {
        await sleep(15);
        yield { type: 'assistant', message: { id: `m${i}`, content: [{ type: 'text', text: `${i}` }] } } as SdkMsg;
      }
      await sleep(1000);
    }) });
    const port = await server.start();
    running.push(() => server.stop());

    const c1 = await connect(port);
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c1.wait('event:hello');
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    await c1.wait('event:message.assistant');
    await sleep(60);
    const sid = sidOf(c1);
    const lastSeq = Math.max(...framesOf(c1, sid).map((f) => f.seq));
    c1.close();

    // реконнект через туннель: между open и hello — RTT, ход в это время стримит
    const c2 = await connect(port);
    await sleep(120);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: { [sid]: lastSeq } });
    await c2.wait('event:hello');
    await sleep(150);
    const helloAt = c2.frames.findIndex((f) => 'type' in f && f.type === 'event:hello');
    expect(c2.frames.slice(0, helloAt).filter((f) => (f as { sessionId?: string }).sessionId === sid)).toEqual([]);
    const seqs = framesOf(c2, sid).map((f) => f.seq);
    expect(seqs[0]).toBe(lastSeq + 1);
    for (let i = 1; i < seqs.length; i++) expect(seqs[i]).toBe(seqs[i - 1]! + 1);
    c2.close();
  });

  it('висящая карточка разрешения досылается на hello — и тому, чей lastSeq её покрывает, и свежему клиенту; ответ двигает сессию дальше', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* (hooks) {
      yield auditInit();
      const r = await hooks.canUseTool('Bash', { command: 'rm -rf dist' });
      yield { type: 'result', subtype: 'success', result: r.behavior } as SdkMsg;
      await sleep(1000);
    }) });
    const port = await server.start();
    running.push(() => server.stop());

    const c1 = await connect(port);
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c1.wait('event:hello');
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    const req1 = await c1.wait<{ requestId: string; seq: number; sessionId: string }>('event:permission.request');
    const sid = req1.sessionId;
    c1.close();
    await sleep(50);

    // клиент, чей lastSeq покрывает карточку (окно переоткрылось из кэша: карточки в кэше нет) — получает её снова:
    // новый seq (со старым клиент отбросил бы кадр как дубль догона), тот же requestId — дубль снимается по нему.
    // 07.12: раньше такому клиенту карточку не досылали — сессия «ждёт разрешения» без карточки
    const c3 = await connect(port);
    c3.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h3', type: 'cmd:hello', lastSeq: { [sid]: req1.seq } });
    const again = await c3.wait<{ requestId: string; seq: number }>('event:permission.request');
    expect(again.requestId).toBe(req1.requestId);
    expect(again.seq).toBe(req1.seq + 1);
    await waitReply(c3, 'h3');
    expect(c3.frames.filter((f) => 'type' in f && f.type === 'event:permission.request')).toHaveLength(1);

    // свежий клиент (перезапуск приложения): lastSeq пустой — карточка приходит и ему (следующим seq)
    const c2 = await connect(port);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: {} });
    const req2 = await c2.wait<{ requestId: string; seq: number }>('event:permission.request');
    expect(req2.requestId).toBe(req1.requestId);
    expect(req2.seq).toBe(again.seq + 1);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'p1', type: 'cmd:permission.respond', requestId: req2.requestId, behavior: 'allow' });
    const done = await c2.wait<{ result?: string }>('event:turn.result');
    expect(done.result).toBe('allow');
    c2.close();
    c3.close();
  });

  it('hello с lastSeq = seq карточки → карточка пришла; подключённый клиент получает тот же дубль без дыры в seq; после ответа hello её не шлёт', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* (hooks) {
      yield auditInit();
      const r = await hooks.canUseTool('Bash', { command: 'rm -rf dist' });
      yield { type: 'result', subtype: 'success', result: r.behavior } as SdkMsg;
      await sleep(1500);
    }) });
    const port = await server.start();
    running.push(() => server.stop());

    const c1 = await connect(port);
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c1.wait('event:hello');
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    const req1 = await c1.wait<{ requestId: string; seq: number; sessionId: string }>('event:permission.request');
    const sid = req1.sessionId;
    await waitReply(c1, 'n1');
    const before = framesOf(c1, sid).map((f) => f.seq);

    // окно переоткрылось из кэша: lastSeq кэша покрывает карточку, а самой карточки в кэше нет
    const c2 = await connect(port);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: { [sid]: req1.seq } });
    const again = await c2.wait<{ requestId: string; seq: number }>('event:permission.request');
    expect(again.requestId).toBe(req1.requestId);
    expect(again.seq).toBe(req1.seq + 1);
    await waitReply(c2, 'h2');
    // от сессии не пришло ничего, кроме карточки: догон пуст (клиент ничего не пропустил), дублей нет
    expect(framesOf(c2, sid).map((f) => [f.seq, f.type])).toEqual([[again.seq, 'event:permission.request']]);

    // первый клиент (всё ещё подключён) получил тот же кадр — поток сессии без дыр и строго восходящий
    for (let i = 0; i < 100 && framesOf(c1, sid).length <= before.length; i++) await sleep(20);
    const seqs1 = framesOf(c1, sid).map((f) => f.seq);
    expect(seqs1).toEqual([...before, again.seq]);
    for (let i = 1; i < seqs1.length; i++) expect(seqs1[i]).toBe(seqs1[i - 1]! + 1);

    // следующий hello (lastSeq покрывает уже и перевод) — карточка приходит ещё раз, следующим номером
    const c3 = await connect(port);
    c3.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h3', type: 'cmd:hello', lastSeq: { [sid]: again.seq } });
    const again2 = await c3.wait<{ requestId: string; seq: number }>('event:permission.request');
    expect(again2.requestId).toBe(req1.requestId);
    expect(again2.seq).toBe(again.seq + 1);

    // ответили (с третьего клиента) → карточка снята, ход дошёл до итога
    c3.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'p1', type: 'cmd:permission.respond', requestId: req1.requestId, behavior: 'allow' });
    const done = await c3.wait<{ result?: string }>('event:turn.result');
    expect(done.result).toBe('allow');

    // после ответа hello карточку не досылает
    const c4 = await connect(port);
    c4.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h4', type: 'cmd:hello', lastSeq: { [sid]: Math.max(...framesOf(c3, sid).map((f) => f.seq)) } });
    await waitReply(c4, 'h4');
    await sleep(100);
    expect(framesOf(c4, sid)).toEqual([]);
    c1.close(); c2.close(); c3.close(); c4.close();
  });

  it('RESYNC_NEEDED (дыра глубже буфера): висящая карточка всё равно досылается — транскрипт её не содержит', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, ringCapacity: 4, sessionFactory: () => queryLike(async function* (hooks) {
      yield auditInit();
      for (let i = 0; i < 10; i++) {
        yield { type: 'assistant', message: { id: `m${i}`, content: [{ type: 'text', text: `${i}` }] } } as SdkMsg;
      }
      const r = await hooks.canUseTool('Bash', { command: 'rm -rf dist' });
      yield { type: 'result', subtype: 'success', result: r.behavior } as SdkMsg;
      await sleep(1500);
    }) });
    const port = await server.start();
    running.push(() => server.stop());

    const c1 = await connect(port);
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c1.wait('event:hello');
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n1', type: 'cmd:session.new' });
    const req1 = await c1.wait<{ requestId: string; seq: number; sessionId: string }>('event:permission.request');
    c1.close();

    const c2 = await connect(port);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: { [req1.sessionId]: 0 } });
    const err = await c2.wait<{ code?: string }>('event:error');
    expect(err.code).toBe('RESYNC_NEEDED');
    const again = await c2.wait<{ requestId: string; seq: number }>('event:permission.request');
    expect(again.requestId).toBe(req1.requestId);
    expect(again.seq).toBeGreaterThan(req1.seq);
    c2.close();
  });

  it('после рестарта клиент «впереди» сервера (персист отстал) → RESYNC_NEEDED; неизвестные сессии игнорируются', async () => {
    const manager = new SessionManager();
    const sid = '88888888-8888-4888-8888-888888888888';
    manager.restore([{ id: sid, name: 'до рестарта', claudeSessionId: AUDIT_CLAUDE_SID, cwd: '/opt/x', lastSeq: 5 }], undefined);
    const server = new WssServer(manager, { port: 0, sessionFactory: () => queryLike(async function* () { yield auditInit(); }) });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: { [sid]: 9, 'не-uuid': 3 } });
    await waitReply(c, 'h');
    const errs = c.frames.filter((f) => 'type' in f && f.type === 'event:error') as Array<{ code: string; sessionId?: string }>;
    expect(errs.map((e) => [e.code, e.sessionId])).toEqual([['RESYNC_NEEDED', sid]]);
    c.close();
  });
});

describe('аудит WSS: транскрипты и профили', () => {
  const tmpDirs: string[] = [];
  afterEach(() => { for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

  const writeTranscript = (cfg: string, cwd: string, lines: unknown[]) => {
    const p = transcriptPath(cfg, cwd, AUDIT_CLAUDE_SID);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, lines.map((l) => JSON.stringify(l)).join('\n'), 'utf8');
  };

  it('transcript.get: до init и без файла — ack с пустой лентой; транскрипт ищется в CLAUDE_CONFIG_DIR профиля', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'cc-cfg-')); tmpDirs.push(cfg);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const manager = new SessionManager();
    const server = new WssServer(manager, {
      port: 0,
      profiles: new ProfileRegistry([{ name: 'acc2', configDir: cfg }]),
      sessionFactory: () => queryLike(async function* () { await gate; yield auditInit(); await sleep(800); }),
    });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c, 'h');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', profile: 'acc2', cwd: '/opt/x' });
    const sid = String((await waitReply(c, 'n')).data?.['sessionId']);

    // ещё не было ни одного сообщения: claudeSessionId нет
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 't1', type: 'cmd:transcript.get' });
    const t1 = await waitReply(c, 't1');
    expect(t1.ok).toBe(true);
    expect(t1.data?.['items']).toEqual([]);

    // init прошёл, но файла ещё нет
    release();
    await c.wait('event:session.init');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 't2', type: 'cmd:transcript.get' });
    const t2 = await waitReply(c, 't2');
    expect(t2.ok).toBe(true);
    expect(t2.data?.['items']).toEqual([]);

    // файл в каталоге профиля (а не в ~/.claude supervisor'а)
    writeTranscript(cfg, '/opt/x', [
      { type: 'user', message: { role: 'user', content: 'привет' } },
      { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'здравствуй' }] } },
    ]);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 't3', type: 'cmd:transcript.get' });
    const t3 = await waitReply(c, 't3');
    expect((t3.data?.['items'] as unknown[]).length).toBe(2);
    c.close();
  });

  it('ack на hello объявляет возможности (features: ping) — клиент пускает пульс только по нему; cmd:ping → пустой ack', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'cc-cfg-')); tmpDirs.push(cfg);
    const manager = new SessionManager();
    const server = new WssServer(manager, {
      port: 0,
      profiles: new ProfileRegistry([{ name: 'acc2', configDir: cfg }]),
      sessionFactory: () => { throw new Error('сессии не заводятся'); },
    });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    // ack на hello — последним кадром рукопожатия: после event:hello, догона и карточек
    const h = await waitReply(c, 'h');
    expect(h.ok).toBe(true);
    expect(h.data).toEqual({ features: ['ping', 'delegate-settings', 'server.settings', 'watch.release', 'hooks'] });
    expect(c.frames.at(-1)).toMatchObject({ id: 'h', ok: true });
    // до этого от сервера пришёл только event:hello
    expect(c.frames.slice(0, -1).map((f) => ('type' in f ? f.type : f.id))).toEqual(['event:hello']);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'p1', type: 'cmd:ping' });
    const p = await waitReply(c, 'p1');
    expect(p.ok).toBe(true);
    expect(p.data).toBeUndefined();
    c.close();
  });

  it('transcript.image: вырезанная из transcript.get картинка результата приходит по требованию — одной командой', async () => {
    const cfg = mkdtempSync(join(tmpdir(), 'cc-cfg-')); tmpDirs.push(cfg);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const manager = new SessionManager();
    const server = new WssServer(manager, {
      port: 0,
      profiles: new ProfileRegistry([{ name: 'acc2', configDir: cfg }]),
      sessionFactory: () => queryLike(async function* () { await gate; yield auditInit(); await sleep(800); }),
    });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c, 'h');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', profile: 'acc2', cwd: '/opt/x' });
    const sid = String((await waitReply(c, 'n')).data?.['sessionId']);
    release();
    await c.wait('event:session.init');
    writeTranscript(cfg, '/opt/x', [
      { type: 'assistant', message: { id: 'm', content: [{ type: 'tool_use', id: 'toolu_img', name: 'Read', input: { file_path: '/a.png' } }] } },
      { type: 'user', toolUseResult: { type: 'image', file: { base64: 'QUJD', type: 'image/png' } }, message: { role: 'user', content: [{ tool_use_id: 'toolu_img', type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } }] }] } },
    ]);
    // в transcript.get картинки нет (вес) — она приходит отдельно
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'i1', type: 'cmd:transcript.image', toolUseId: 'toolu_img' });
    const i1 = await waitReply(c, 'i1');
    expect(i1.ok).toBe(true);
    expect(i1.data?.['src']).toBe('data:image/png;base64,QUJD');
    // нет такого вызова — не ошибка, просто пусто
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 'i2', type: 'cmd:transcript.image', toolUseId: 'toolu_nope' });
    const i2 = await waitReply(c, 'i2');
    expect(i2.ok).toBe(true);
    expect(i2.data?.['src']).toBeUndefined();
    // чужой id сессии — отказ
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: '00000000-0000-4000-8000-000000000000', id: 'i3', type: 'cmd:transcript.image', toolUseId: 'toolu_img' });
    const i3 = await waitReply(c, 'i3');
    expect(i3.ok).toBe(false);
    expect((i3 as { code?: string }).code).toBe('SESSION_NOT_FOUND');
    c.close();
  });

  it('смена аккаунта: транскрипт переезжает в каталог нового профиля, модель уходит в respawn, а не в старый процесс', async () => {
    const cfgA = mkdtempSync(join(tmpdir(), 'cc-cfgA-')); tmpDirs.push(cfgA);
    const cfgB = mkdtempSync(join(tmpdir(), 'cc-cfgB-')); tmpDirs.push(cfgB);
    const setModelCalls: string[] = [];
    const resumed: Array<{ profile?: string; model?: string; claudeSessionId?: string }> = [];
    const engine = (): SessionCreateOptions['factory'] => (input, _hooks) => {
      void (async () => { for await (const _ of input) void _; })().catch(() => undefined);
      const g = (async function* () {
        yield auditInit();
        yield { type: 'result', subtype: 'success' } as SdkMsg;
        await sleep(800);
      })();
      return {
        [Symbol.asyncIterator]: () => g,
        interrupt: async () => undefined,
        close: async () => undefined,
        setModel: async (m: string) => { setModelCalls.push(m); },
      };
    };
    const manager = new SessionManager();
    const server = new WssServer(manager, {
      port: 0,
      profiles: new ProfileRegistry([{ name: 'a', configDir: cfgA }, { name: 'b', configDir: cfgB }]),
      sessionFactory: () => engine(),
      resumeFactory: (_sid, info) => {
        resumed.push({
          ...(info.profile !== undefined ? { profile: info.profile } : {}),
          ...(info.model !== undefined ? { model: info.model } : {}),
          ...(info.claudeSessionId !== undefined ? { claudeSessionId: info.claudeSessionId } : {}),
        });
        return engine();
      },
    });
    const port = await server.start();
    running.push(() => server.stop());
    const c = await connect(port);
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', lastSeq: {} });
    await waitReply(c, 'h');
    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', profile: 'a', cwd: '/opt/x' });
    const sid = String((await waitReply(c, 'n')).data?.['sessionId']);
    await c.wait('event:turn.result');
    await sleep(30);
    writeTranscript(cfgA, '/opt/x', [{ type: 'user', message: { role: 'user', content: 'история аккаунта a' } }]);

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 's', type: 'cmd:session.settings', profile: 'b', model: 'glm-5.3[1m]' });
    const r = await waitReply(c, 's');
    expect(r.ok).toBe(true);
    expect(existsSync(transcriptPath(cfgB, '/opt/x', AUDIT_CLAUDE_SID))).toBe(true);
    expect(setModelCalls).toEqual([]);
    expect(resumed).toEqual([{ profile: 'b', model: 'glm-5.3[1m]', claudeSessionId: AUDIT_CLAUDE_SID }]);

    c.send({ v: PROTOCOL_VERSION, ts: Date.now(), sessionId: sid, id: 't', type: 'cmd:transcript.get' });
    const t = await waitReply(c, 't');
    expect((t.data?.['items'] as Array<{ data: { text?: string } }>).map((i) => i.data.text)).toEqual(['история аккаунта a']);
    c.close();
  });

  it('новая сессия — event:session.created всем клиентам (seq 0), hello несёт parentSessionId', async () => {
    const manager = new SessionManager();
    const server = new WssServer(manager, { port: 0, sessionFactory: (_sess, _id) => queryLike(async function* () {
      yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'default' } as SdkMsg;
      await sleep(1500);
    }) });
    const port = await server.start();
    running.push(() => server.stop());
    const c1 = await connect(port);
    c1.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h1', type: 'cmd:hello', lastSeq: {} });
    await c1.wait('event:hello');
    const c2 = await connect(port);
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h2', type: 'cmd:hello', lastSeq: {} });
    await c2.wait('event:hello');

    // второй клиент создаёт сессию → первый (уже подключённый) узнаёт о ней без hello
    c2.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', name: 'воркер', parentSessionId: PARENT_SID });
    const ack = await waitReply(c2, 'n');
    const sid = String(ack.data?.['sessionId']);
    const created = await c1.wait('event:session.created');
    expect(created).toMatchObject({ seq: 0, session: { id: sid, name: 'воркер', parentSessionId: PARENT_SID } });

    // hello после этого несёт родителя (вложенность переживает переподключение)
    const c3 = await connect(port);
    c3.send({ v: PROTOCOL_VERSION, ts: Date.now(), id: 'h3', type: 'cmd:hello', lastSeq: {} });
    const hello = await c3.wait('event:hello');
    expect((hello as { sessions?: unknown[] }).sessions).toEqual(expect.arrayContaining([expect.objectContaining({ id: sid, parentSessionId: PARENT_SID })]));
    c1.close(); c2.close(); c3.close();
  });
});
