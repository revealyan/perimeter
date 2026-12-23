// Помощники тестов хоста движков на настоящих сокетах: клиент уровня 2 (как в host.spec.ts) и подставной запрос
// движка — вместо query() из Agent SDK: сценарий — генератор сообщений SDK, ввод и хуки движка — в io.
import { WebSocket } from 'ws';
import type { EngineHooks, QueryLike, SdkMsg, SdkUserInput } from '@perimeter/engine';

type Frame = Record<string, unknown>;
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export async function until(what: string, test: () => boolean | Promise<boolean>, ms = 6000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await test())) {
    if (Date.now() > end) throw new Error(`не дождался: ${what}`);
    await sleep(10);
  }
}

/** Клиент уровня 2 на настоящем сокете: кадры — в frames, ответы на команды ищутся по id. */
export class TestClient {
  readonly frames: Frame[] = [];
  private n = 0;
  private constructor(readonly ws: WebSocket) { ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Frame)); }
  static async open(url: string): Promise<TestClient> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      ws.once('open', () => resolve(new TestClient(ws)));
      ws.once('error', reject);
    });
  }
  /** Послать кадр и дождаться ответа с тем же id (ack или err). */
  async cmd(frame: Frame, ms = 6000): Promise<Frame> {
    const id = `c${++this.n}`;
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ v: 1, ts: 1, id, ...frame }));
    await until(`ответ на ${String(frame['type'])}`, () => this.frames.slice(from).some((f) => f['id'] === id), ms);
    return this.frames.slice(from).find((f) => f['id'] === id)!;
  }
  hello(): Promise<Frame> { return this.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }); }
  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  /** стор: последняя версия каждого элемента по id */
  store(): Map<string, Record<string, unknown>> {
    const m = new Map<string, Record<string, unknown>>();
    for (const f of this.of('event:feed.item')) { const it = f['item'] as Record<string, unknown>; m.set(String(it['id']), it); }
    return m;
  }
  /** снапшот тоже кладётся в стор: клиент уровня 2 строит ленту из его хвоста (догон с курсора не несёт прежних элементов) */
  async shot(sessionId: string): Promise<void> {
    const reply = await this.cmd({ type: 'cmd:snapshot.get', sessionId });
    for (const it of (reply['data'] as { items: Record<string, unknown>[] }).items) this.frames.push({ type: 'event:feed.item', item: it });
  }
  items(kind: string): Record<string, unknown>[] { return [...this.store().values()].filter((i) => i['kind'] === kind); }
  lastSeq(sessionId: string): number { return Math.max(-1, ...this.frames.flatMap((f) => (f['sessionId'] === sessionId && typeof f['seq'] === 'number' ? [f['seq'] as number] : []))); }
  close(): void { this.ws.close(); }
}

/** Что подставной запрос увидел: ввод движка, хуки, счётчики, параметры сессии. */
export interface FakeIo {
  received: SdkUserInput[];
  hooks: EngineHooks | null;
  interrupted: number;
  /** запрос закрыт (движок остановлен) — сценарий заканчивает генератор */
  closed: number;
  models: string[];
  modes: string[];
  flags: Record<string, unknown>[];
  /** сколько ходов сценарий довёл до итога */
  turns: number;
}

export const newIo = (): FakeIo => ({ received: [], hooks: null, interrupted: 0, closed: 0, models: [], modes: [], flags: [], turns: 0 });

/** Текст реплики из ввода SDK (строка или блоки текста). */
export function userText(x: SdkUserInput): string {
  const c = x.message.content;
  return typeof c === 'string' ? c : c.map((b) => (b.type === 'text' ? b.text : '')).join('');
}

export const initMsg = (nativeId?: string): SdkMsg => ({
  type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'claude-fake', permissionMode: 'default', ...(nativeId ? { session_id: nativeId } : {}),
}) as SdkMsg;
export const textMsg = (id: string, text: string): SdkMsg => ({ type: 'assistant', message: { id, content: [{ type: 'text', text }] } }) as unknown as SdkMsg;
export const resultMsg = (text: string): SdkMsg => ({ type: 'result', subtype: 'success', result: text, num_turns: 1, duration_ms: 5 }) as unknown as SdkMsg;

export interface EchoOptions {
  /** блоков текста в ответе (по умолчанию 1) */
  steps?: number;
  stepMs?: number;
  /** перед ответом спросить разрешения через хук движка (инструмент Edit) */
  ask?: boolean;
  nativeId?: string;
  /** ответить на столько реплик и закончить — процесс «умер» */
  dieAfter?: number;
}

/** Сценарий: на каждую реплику — блоки текста и итог хода; первая реплика — после system/init. */
export async function* echo(io: FakeIo, o: EchoOptions = {}): AsyncGenerator<SdkMsg> {
  let n = 0;
  let inited = false;
  for (;;) {
    while (io.received.length <= n) {
      if (io.closed) return;
      await sleep(5);
    }
    const text = userText(io.received[n]!);
    n++;
    if (!inited) { inited = true; yield initMsg(o.nativeId); }
    if (o.ask) {
      const r = await io.hooks!.canUseTool('Edit', { file_path: '/proj/a.txt' });
      if (r.behavior !== 'allow') { yield resultMsg('отказ'); continue; }
    }
    for (let i = 0; i < (o.steps ?? 1); i++) {
      yield textMsg(`msg-${n}-${i}`, `ответ ${i} на «${text}»`);
      await sleep(o.stepMs ?? 5);
    }
    yield resultMsg(`готово: ${text}`);
    io.turns++;
    if (o.dieAfter !== undefined && n >= o.dieAfter) return;
  }
}

/** Подставной запрос движка: сценарий — генератор SDK-сообщений, контрольные методы пишут в io. */
export function fakeQuery(io: FakeIo, script: (io: FakeIo) => AsyncGenerator<SdkMsg>): (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => QueryLike {
  return (input, hooks) => {
    io.hooks = hooks;
    void (async () => { for await (const x of input) io.received.push(x); })().catch(() => undefined);
    return {
      [Symbol.asyncIterator]: () => script(io),
      interrupt: async () => { io.interrupted++; },
      close: async () => { io.closed++; },
      initializationResult: async () => undefined,
      setModel: async (m: string) => { io.models.push(m); },
      setPermissionMode: async (m: string) => { io.modes.push(m); },
      applyFlagSettings: async (s: Record<string, unknown>) => { io.flags.push(s); },
      getContextUsage: async () => ({ used_tokens: 10, context_window_size: 100 }),
    };
  };
}
