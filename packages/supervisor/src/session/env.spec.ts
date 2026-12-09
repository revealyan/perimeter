// Окружение аккаунта (ключ API, настройки авто-режима) — env процесса, читается только при подъёме. Смена
// окружения останавливает спокойные сессии аккаунта сразу, занятым не мешает — их процесс уходит под замену в
// конце хода или по Esc; реплика, пришедшая в такой момент, уходит уже в новый процесс, очередь ждущих — вперёд
// неё (владелец 09.12: «настройки изменились, но они не подхватятся — надо, чтоб процесс перезапустился»).
import { describe, expect, it } from 'vitest';
import { SessionManager } from './manager.js';
import type { EngineHooks } from './engine.js';
import type { QueryLike, SdkMsg, SdkUserInput } from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const textOf = (u: SdkUserInput): string => {
  const c = u.message.content;
  return typeof c === 'string' ? c : c.filter((b) => b.type === 'text').map((b) => b.text).join('');
};

type Proc = ReturnType<typeof proc>;

/**
 * Процесс-подставыш: inputs — что ему отправили; closed — ввод закрыт (процесс остановлен); emit — что он выдаёт.
 * ready — отвечает на initialize (как настоящий SDK): поднятый процесс сразу «готов», очередь ждущих уходит ему.
 */
function proc(opts: { ready?: boolean } = {}) {
  const inputs: string[] = [];
  const pending: SdkMsg[] = [];
  let closed = false;
  let wake: (() => void) | null = null;
  const factory = (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks): QueryLike => {
    void (async () => { for await (const u of input) inputs.push(textOf(u)); closed = true; })().catch(() => undefined);
    const q: QueryLike = {
      [Symbol.asyncIterator]: () => (async function* () {
        for (;;) {
          while (pending.length) yield pending.shift()!;
          await new Promise<void>((r) => { wake = r; });
          wake = null;
        }
      })(),
      interrupt: async () => undefined,
      ...(opts.ready ? { initializationResult: () => Promise.resolve({} as never) } : {}),
    };
    return q;
  };
  const emit = (m: SdkMsg) => { pending.push(m); wake?.(); };
  return { inputs, emit, factory, get closed() { return closed; } };
}

const init = (sid: string): SdkMsg => ({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'default', session_id: sid }) as SdkMsg;
const result = (): SdkMsg => ({ type: 'result', subtype: 'success' }) as SdkMsg;

/**
 * Менеджер с подставышами. Первый процесс сессии — create(); возрождённый — next(): отдаётся следующему
 * возрождению и возвращается, чтобы проверить, что в него пришло. spawns — id сессий, которые возрождали.
 */
function rig() {
  const m = new SessionManager();
  let queued: Proc | null = null;
  const spawns: string[] = [];
  const resumeFactory = (sid: string) => {
    spawns.push(sid);
    return (queued ?? proc()).factory;
  };
  const create = (id: string, profile?: string): Proc => {
    const p = proc();
    m.create({ id, name: id, factory: p.factory, resumeFactory, ...(profile !== undefined ? { profile } : {}) });
    return p;
  };
  /** процесс, который поднимется при следующем возрождении */
  const next = (opts: { ready?: boolean } = {}): Proc => { const p = proc(opts); queued = p; return p; };
  return { m, create, next, spawns };
}

/** Сессия поднята и готова: init пришёл, состояние idle. */
async function ready(m: SessionManager, p: Proc, id: string): Promise<void> {
  await sleep(10);
  p.emit(init(`claude-${id}`));
  await sleep(10);
  expect(m.get(id)?.state).toBe('idle');
}

describe('окружение аккаунта сменилось: процессы под замену', () => {
  it('спокойная сессия останавливается сразу и синхронно: реплика вслед поднимает новый процесс; чужой аккаунт и мёртвые не тронуты', async () => {
    const { m, create, next, spawns } = rig();
    const a = create('a', 'p1');
    const b = create('b', 'p2');
    const d = create('d', 'p1');
    await ready(m, a, 'a');
    await ready(m, b, 'b');
    await ready(m, d, 'd');
    await m.stop('d');

    expect(m.invalidateEnv('p1')).toEqual({ restarted: 1, busy: 0 });
    // состояние меняется тут же, а не после остановки процесса: окно сразу видит «ждёт запуска»,
    // реплика, пришедшая следом, не успеет уйти в останавливаемый процесс
    expect(m.get('a')?.state).toBe('dead');
    expect(m.get('b')?.state).toBe('idle');
    expect(m.get('d')?.state).toBe('dead');
    await sleep(10);
    expect(a.closed).toBe(true);
    expect(b.closed).toBe(false);

    const fresh = next();
    m.send('a', 'привет');
    expect(spawns).toEqual(['a']);
    await sleep(20);
    expect(a.inputs).toEqual([]);
    expect(fresh.inputs).toEqual(['привет']);
    expect(m.get('a')?.state).toBe('working');
    // у нового процесса уже текущее окружение: конец хода оставляет его на месте
    fresh.emit(init('claude-a'));
    fresh.emit(result());
    await sleep(10);
    expect(m.get('a')?.state).toBe('idle');
    expect(fresh.closed).toBe(false);
  });

  it('занятой не мешаем: процесс живёт до конца хода; конец хода — под замену, следующая реплика — в новый процесс', async () => {
    const { m, create, next, spawns } = rig();
    const a = create('a', 'p1');
    await ready(m, a, 'a');
    m.send('a', 'первое');
    await sleep(10);
    expect(m.get('a')?.state).toBe('working');

    expect(m.invalidateEnv('p1')).toEqual({ restarted: 0, busy: 1 });
    expect(m.get('a')?.state).toBe('working');
    await sleep(10);
    expect(a.closed).toBe(false);
    expect(spawns).toEqual([]);

    a.emit(result());
    await sleep(10);
    expect(a.closed).toBe(true);
    expect(m.get('a')?.state).toBe('dead'); // очередь пуста — ждёт запуска, процесс не греем
    expect(spawns).toEqual([]);

    const fresh = next();
    m.send('a', 'дальше');
    expect(spawns).toEqual(['a']);
    await sleep(20);
    expect(fresh.inputs).toEqual(['дальше']);
    expect(a.inputs).toEqual(['первое']);
    // в новом процессе метки нет: конец хода его не трогает
    fresh.emit(init('claude-a'));
    fresh.emit(result());
    await sleep(10);
    expect(m.get('a')?.state).toBe('idle');
    expect(fresh.closed).toBe(false);
  });

  it('по Esc занятой сессии со старым процессом — тоже под замену', async () => {
    const { m, create, next, spawns } = rig();
    const a = create('a', 'p1');
    await ready(m, a, 'a');
    m.send('a', 'первое');
    await sleep(10);
    m.invalidateEnv('p1');
    await m.interrupt('a');
    expect(m.get('a')?.state).toBe('dead');
    await sleep(10);
    expect(a.closed).toBe(true);
    const fresh = next();
    m.send('a', 'дальше');
    expect(spawns).toEqual(['a']);
    await sleep(20);
    expect(fresh.inputs).toEqual(['дальше']);
    expect(a.inputs).toEqual(['первое']);
  });

  it('конец хода с очередью: сессия поднимается сама, не взятая реплика уходит новому процессу', async () => {
    const { m, create, next, spawns } = rig();
    const a = create('a', 'p1');
    await ready(m, a, 'a');
    m.send('a', 'первое');
    await sleep(10);
    // реплика во время хода: в очереди сессии и отдана процессу, но тот её ещё не взял
    m.send('a', 'второе', undefined, { clientTag: 'q-2' });
    await sleep(10);
    expect(a.inputs).toEqual(['первое', 'второе']);
    expect(m.get('a')?.queue).toMatchObject([{ id: 'q-2', text: 'второе', sent: true }]);
    m.invalidateEnv('p1');
    // сверка с транскриптом: вторую реплику агент не брал
    m.queueTakenProbe = () => [];
    const fresh = next({ ready: true });

    a.emit(result());
    await sleep(20);
    expect(a.closed).toBe(true);
    // очередь не пуста — сама поднимается (иначе реплика повисла бы «ждёт запуска»), новый процесс готов и получил её
    expect(spawns).toEqual(['a']);
    expect(fresh.inputs).toEqual(['второе']);
    expect(m.get('a')?.state).toBe('working');
  });

  it('конец хода с очередью: взятую старым процессом реплику новый не повторяет', async () => {
    const { m, create, next, spawns } = rig();
    const a = create('a', 'p1');
    await ready(m, a, 'a');
    m.send('a', 'первое');
    await sleep(10);
    const ts = Date.now();
    m.send('a', 'второе', undefined, { clientTag: 'q-2' });
    m.invalidateEnv('p1');
    // транскрипт говорит: взял (запись есть)
    m.queueTakenProbe = () => [{ text: 'второе', ts: ts + 1000, images: null }];
    const fresh = next({ ready: true });

    a.emit(result());
    await sleep(20);
    expect(spawns).toEqual(['a']);
    expect(fresh.inputs).toEqual([]);
    expect(m.get('a')?.state).toBe('idle');
    expect(m.get('a')?.queue).toBeUndefined();
  });

  it('настройки сменились, пока сессия поднималась: реплика уходит уже в новый процесс', async () => {
    const { m, create, next, spawns } = rig();
    const a = create('a', 'p1'); // initializing: init ещё не пришёл
    expect(m.get('a')?.state).toBe('initializing');
    expect(m.invalidateEnv('p1')).toEqual({ restarted: 0, busy: 1 });
    const fresh = next();
    m.send('a', 'привет');
    expect(spawns).toEqual(['a']);
    await sleep(20);
    expect(a.inputs).toEqual([]);
    expect(a.closed).toBe(true);
    expect(fresh.inputs).toEqual(['привет']);
    expect(m.get('a')?.state).toBe('working');
  });

  it('устаревший процесс стал готовым без реплики — останавливается, сессия ждёт запуска', async () => {
    const { m, create, spawns } = rig();
    const a = create('a', 'p1');
    m.invalidateEnv('p1');
    a.emit(init('claude-a'));
    await sleep(10);
    expect(m.get('a')?.state).toBe('dead');
    expect(spawns).toEqual([]);
    expect(a.closed).toBe(true);
  });
});
