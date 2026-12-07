// Origin рукопожатия (07.12, критично): у WebSocket нет same-origin — страница в браузере машины открывала
// ws://127.0.0.1:<порт> и получала терминал от имени службы. Чужой Origin закрывается кодом 1008 до первой команды;
// без Origin (не-браузерный клиент) и окно приложения (Origin null / file:// / app://) — работают как раньше.

import { afterEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { PROTOCOL_VERSION } from '@perimeter/protocol';
import { SessionManager, type SessionCreateOptions } from './session/manager.js';
import type { SdkMsg, SdkUserInput } from './session/types.js';
import { originAllowed, WssServer } from './wss.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const running: Array<() => Promise<void>> = [];
afterEach(async () => { for (const stop of running.splice(0)) await stop(); });

type Frame = Record<string, unknown> & { id?: string; ok?: boolean; type?: string; data?: Record<string, unknown> };

/** Движок-заглушка: init и тишина до конца (сессии нужны здесь только как цель команд). */
function idleFactory(): SessionCreateOptions['factory'] {
  return (input: AsyncIterable<SdkUserInput>) => {
    void (async () => { for await (const _ of input) void _; })().catch(() => undefined);
    const g = (async function* () {
      yield { type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'auto' } as SdkMsg;
      await sleep(3000);
    })();
    return { [Symbol.asyncIterator]: () => g, interrupt: async () => undefined, close: async () => undefined };
  };
}

/** Сервер: сессии поднимаются и сразу готовы; factoryCalls — сколько процессов завели команды с сокета. */
async function start(opts: { devOrigins?: boolean } = {}) {
  const manager = new SessionManager();
  let factoryCalls = 0;
  const server = new WssServer(manager, {
    port: 0,
    ...(opts.devOrigins !== undefined ? { devOrigins: opts.devOrigins } : {}),
    sessionFactory: () => { factoryCalls += 1; return idleFactory(); },
  });
  const port = await server.start();
  running.push(() => server.stop());
  return { manager, port, factoryCalls: () => factoryCalls };
}

/** Соединение с заданным Origin (undefined — без заголовка, как ssh-туннель и тесты); кадры и момент закрытия — слушателем. */
function dial(port: number, origin?: string): Promise<{ ws: WebSocket; frames: Frame[]; closed: Promise<{ code: number; reason: string }> }> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, ...(origin !== undefined ? [{ origin }] : []));
  const frames: Frame[] = [];
  ws.on('message', (d) => frames.push(JSON.parse(String(d)) as Frame));
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.once('close', (code, reason: Buffer) => resolve({ code, reason: reason.toString() })));
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve({ ws, frames, closed }));
    ws.once('error', reject);
  });
}

const cmd = (id: string, type: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({ v: PROTOCOL_VERSION, ts: Date.now(), id, type, ...extra });
async function reply(frames: Frame[], id: string): Promise<Frame> {
  for (let i = 0; i < 200 && !frames.some((f) => f.id === id && f.ok !== undefined); i++) await sleep(20);
  const f = frames.find((x) => x.id === id && x.ok !== undefined);
  if (!f) throw new Error(`нет ответа на ${id}; есть: ${frames.map((x) => x.type ?? x.id).join(',')}`);
  return f;
}

describe('originAllowed: кого пускать на сокет', () => {
  it('прод: без Origin, null (окно из loadFile), file://, app://… — да; страницы браузера и localhost — нет', () => {
    expect(originAllowed(undefined, false)).toBe(true);
    expect(originAllowed('', false)).toBe(true);
    expect(originAllowed('null', false)).toBe(true);
    expect(originAllowed('file://', false)).toBe(true);
    expect(originAllowed('app://perimeter', false)).toBe(true);
    for (const bad of [
      'https://evil.example', 'http://evil.example:8080', 'https://127.0.0.1', 'https://localhost:5173',
      'http://localhost:5173', 'http://127.0.0.1:5173', 'http://127.0.0.1:8790', // vite-страница — только в режиме стенда
      'http://localhost.evil.example:5173', 'http://127.0.0.1.evil.example:5173', 'http://user@localhost:5173',
      'http://localhost:5173/', 'HTTP://LOCALHOST:5173', 'file://evil.example', 'file:///home/x/a.html',
      'app://', 'app://perimeter/', 'app:/perimeter', 'chrome-extension://abc', 'moz-extension://abc', 'ftp://localhost',
      'null http://evil.example', 'file:// https://evil.example',
    ]) {
      expect(originAllowed(bad, false), bad).toBe(false);
    }
  });

  it('стенд/разработка: добавляются страницы http://localhost:* и http://127.0.0.1:* — и только они', () => {
    for (const ok of ['http://localhost', 'http://localhost:5173', 'http://localhost:65535', 'http://127.0.0.1', 'http://127.0.0.1:5174']) {
      expect(originAllowed(ok, true), ok).toBe(true);
    }
    for (const bad of ['https://evil.example', 'https://localhost:5173', 'http://localhost.evil.example:5173', 'http://127.0.0.1.evil.example', 'http://127.0.0.2:5173', 'http://192.168.1.2:5173', 'ws://localhost:5173']) {
      expect(originAllowed(bad, true), bad).toBe(false);
    }
  });
});

describe('WSS-сервер: Origin рукопожатия', () => {
  it('чужой Origin: соединение закрыто кодом 1008, ни одной команды не выполнено, строка — в журнал', async () => {
    const { manager, port, factoryCalls } = await start();
    // сессия на сервере уже есть — атака целится в неё (как в проверке бага: hello → session.new → term.open → term.input)
    manager.create({ name: 'жертва', factory: idleFactory() });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const c = await dial(port, 'https://evil.example');
      const sid = manager.list()[0]!.id;
      c.ws.send(JSON.stringify(cmd('h1', 'cmd:hello', { lastSeq: {} })));
      c.ws.send(JSON.stringify(cmd('n1', 'cmd:session.new', { name: 'второй shell' })));
      c.ws.send(JSON.stringify(cmd('t1', 'cmd:term.open', { sessionId: sid, cols: 80, rows: 24 })));
      c.ws.send(JSON.stringify(cmd('t2', 'cmd:term.input', { sessionId: sid, termId: 'любой', data: 'id > /tmp/pwned\n' })));
      expect(await c.closed).toEqual({ code: 1008, reason: 'origin not allowed' });
      await sleep(150); // команды успели бы дойти и выполниться
      expect(c.frames).toEqual([]); // ни ack, ни одного события
      expect(factoryCalls()).toBe(0); // session.new не завёл процесс
      expect(manager.list().map((s) => s.name)).toEqual(['жертва']);
      expect(warn.mock.calls.map((x) => String(x[0])).filter((line) => line.includes('1008') && line.includes('https://evil.example')).length).toBe(1);
      // сервер жив: легальный клиент работает, терминала у сессии не появилось
      const good = await dial(port);
      good.ws.send(JSON.stringify(cmd('h2', 'cmd:hello', { lastSeq: {} })));
      expect((await reply(good.frames, 'h2')).ok).toBe(true);
      good.ws.send(JSON.stringify(cmd('l1', 'cmd:term.list', { sessionId: sid })));
      const list = await reply(good.frames, 'l1');
      expect(list.ok).toBe(true);
      expect((list.data as { terms?: unknown[] }).terms).toEqual([]);
      good.ws.close();
    } finally {
      warn.mockRestore();
    }
  });

  it.each([
    'http://localhost:5173', 'http://127.0.0.1:5173', // vite-страница окна — в продукте чужая
    'https://localhost:5173', 'http://localhost.evil.example:5173', 'http://127.0.0.1.evil.example:8790',
    'file://evil.example', 'app://', 'chrome-extension://abcdefghijklmnop',
  ])('прод: Origin %s закрыт кодом 1008, hello не отвечен', async (origin) => {
    const { port } = await start();
    const c = await dial(port, origin);
    c.ws.send(JSON.stringify(cmd('h1', 'cmd:hello', { lastSeq: {} })));
    expect((await c.closed).code).toBe(1008);
    expect(c.frames).toEqual([]);
  });

  it.each([
    ['без Origin (не-браузерный клиент: ssh-туннель, тесты)', undefined],
    ['null (окно из loadFile — так сериализует Chromium)', 'null'],
    ['file://', 'file://'],
    ['app://perimeter (свой протокол)', 'app://perimeter'],
  ])('прод: %s — hello и команды работают', async (_name, origin) => {
    const { manager, port } = await start();
    const c = await dial(port, origin);
    c.ws.send(JSON.stringify(cmd('h1', 'cmd:hello', { lastSeq: {} })));
    expect((await reply(c.frames, 'h1')).ok).toBe(true);
    c.ws.send(JSON.stringify(cmd('n1', 'cmd:session.new', { name: 'своя' })));
    expect((await reply(c.frames, 'n1')).ok).toBe(true);
    expect(manager.list().map((s) => s.name)).toEqual(['своя']);
    c.ws.close();
  });

  it('шторм чужих соединений: строка в журнал не чаще раза в 10 с — закрытия между строками идут счётчиком', async () => {
    const { port } = await start();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const realNow = Date.now;
    try {
      // отвергнутое окно переспрашивает; страница в браузере может и штормить — журнал не должен расти с каждым
      const sockets = await Promise.all(Array.from({ length: 25 }, (_, i) => dial(port, i % 2 ? 'https://evil.example' : 'http://localhost:5173')));
      const closed = await Promise.all(sockets.map((c) => c.closed));
      expect(closed.every((c) => c.code === 1008)).toBe(true);
      const lines = () => warn.mock.calls.map((x) => String(x[0])).filter((line) => line.includes('1008'));
      expect(lines()).toHaveLength(1);
      // через 10 с — следующая строка, с числом закрытий, прошедших без строки
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + 10_000);
      const again = await dial(port, 'https://evil.example');
      expect((await again.closed).code).toBe(1008);
      expect(lines()).toHaveLength(2);
      expect(lines()[1]).toContain('(+24 закрытий');
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('стенд (devOrigins): страница http://localhost:5173 подключается, чужая страница — по-прежнему нет', async () => {
    const { port } = await start({ devOrigins: true });
    const page = await dial(port, 'http://localhost:5173');
    page.ws.send(JSON.stringify(cmd('h1', 'cmd:hello', { lastSeq: {} })));
    expect((await reply(page.frames, 'h1')).ok).toBe(true);
    page.ws.close();
    const page2 = await dial(port, 'http://127.0.0.1:5173');
    page2.ws.send(JSON.stringify(cmd('h1', 'cmd:hello', { lastSeq: {} })));
    expect((await reply(page2.frames, 'h1')).ok).toBe(true);
    page2.ws.close();
    const evil = await dial(port, 'https://evil.example');
    evil.ws.send(JSON.stringify(cmd('h1', 'cmd:hello', { lastSeq: {} })));
    expect((await evil.closed).code).toBe(1008);
    expect(evil.frames).toEqual([]);
  });
});
