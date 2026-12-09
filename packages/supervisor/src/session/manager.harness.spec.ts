// H0.3/H0.4 в менеджере: поле harness у сессии (реестр, снимок, restore, паспорт) и хук на реплики человека
// (журнал ленты их не получает от движка — engine их не эмитит).
import { describe, expect, it, vi } from 'vitest';
import type { Event } from '@perimeter/protocol';
import { SessionManager, type UserReply } from './manager.js';
import type { EngineHooks } from './engine.js';
import type { QueryLike, SdkMsg, SdkUserInput } from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Процесс-подставыш: inputs — что ему отправили; emit — что он выдаёт наружу. */
function proc() {
  const inputs: string[] = [];
  const pending: SdkMsg[] = [];
  let wake: (() => void) | null = null;
  const factory = (input: AsyncIterable<SdkUserInput>, _hooks: EngineHooks) => {
    void (async () => {
      for await (const u of input) {
        const c = u.message.content;
        inputs.push(typeof c === 'string' ? c : c.filter((b) => b.type === 'text').map((b) => b.text).join(''));
      }
    })().catch(() => undefined);
    const q: QueryLike = {
      [Symbol.asyncIterator]: () => (async function* () {
        for (;;) {
          while (pending.length) yield pending.shift()!;
          await new Promise<void>((r) => { wake = r; });
          wake = null;
        }
      })(),
      interrupt: async () => undefined,
    };
    return q;
  };
  const emit = (m: SdkMsg) => { pending.push(m); wake?.(); };
  return { inputs, emit, factory };
}

describe('harness сессии в реестре менеджера', () => {
  it('созданная с harness — в get/list/snapshot, переживает restore; без поля его нет (Claude, как раньше)', async () => {
    const p = proc();
    const m = new SessionManager();
    const id = m.create({ name: 'codex', harness: 'codex', factory: p.factory });
    const plain = m.create({ name: 'claude', factory: p.factory });
    await sleep(20);
    expect(m.get(id)).toMatchObject({ harness: 'codex' });
    expect(m.get(plain)).not.toHaveProperty('harness');
    const saved = m.snapshot();
    expect(saved.find((s) => s.id === id)).toMatchObject({ harness: 'codex' });
    expect(saved.find((s) => s.id === plain)).not.toHaveProperty('harness');
    const m2 = new SessionManager();
    m2.restore(saved, () => p.factory);
    expect(m2.get(id)).toMatchObject({ state: 'dead', harness: 'codex' });
    expect(m2.get(plain)).not.toHaveProperty('harness');
    await m.stop(id);
    await m.stop(plain);
  });

  it('паспорт сессии (event:session.init) несёт harness сессии; у Claude-сессии без поля кадр прежний', async () => {
    const p = proc();
    const m = new SessionManager();
    const events: Event[] = [];
    m.subscribe((e) => events.push(e));
    const id = m.create({ name: 'x', harness: 'gemini', factory: p.factory });
    await sleep(20);
    p.emit({ type: 'system', subtype: 'init', tools: ['Bash'], mcp_servers: [], model: 'm', permissionMode: 'default' } as SdkMsg);
    await sleep(30);
    const init = events.find((e) => e.type === 'event:session.init');
    expect(init).toMatchObject({ type: 'event:session.init', harness: 'gemini' });
    expect(events.filter((e) => e.type === 'event:error')).toEqual([]); // кадр прошёл схему
    const plain = m.create({ name: 'y', factory: p.factory });
    await sleep(20);
    events.length = 0;
    p.emit({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'default' } as SdkMsg);
    await sleep(30);
    const init2 = events.find((e) => e.type === 'event:session.init' && e.sessionId === plain);
    expect(init2).toBeDefined();
    expect(init2).not.toHaveProperty('harness');
    await m.stop(id);
    await m.stop(plain);
  });
});

describe('userReplySink: реплики человека уходят в журнал', () => {
  it('send() — одна запись: текст, картинки, clientTag; internal — с пометкой; хука нет — отправка как раньше', async () => {
    const p = proc();
    const m = new SessionManager();
    const got: Array<[string, UserReply]> = [];
    m.userReplySink = (sid, r) => got.push([sid, r]);
    const id = m.create({ name: 'r', factory: p.factory });
    await sleep(20);
    m.send(id, 'привет');
    m.send(id, 'с картинкой', ['data:image/png;base64,AAAA'], { clientTag: 'q-1' });
    m.send(id, 'итог воркера', undefined, { internal: true });
    expect(got.map(([sid, r]) => [sid === id, r.text, r.images, r.clientTag, r.internal])).toEqual([
      [true, 'привет', undefined, undefined, undefined],
      [true, 'с картинкой', ['data:image/png;base64,AAAA'], 'q-1', undefined],
      [true, 'итог воркера', undefined, undefined, true],
    ]);
    expect(typeof got[0]![1].ts).toBe('number');
    await m.stop(id);
    // упавший хук не мешает отправке — ошибка в журнал, реплика ушла
    const p2 = proc();
    const m2 = new SessionManager();
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    m2.userReplySink = () => { throw new Error('диск полный'); };
    const id2 = m2.create({ name: 'r2', factory: p2.factory });
    await sleep(20);
    m2.send(id2, 'всё равно уходит');
    await sleep(20);
    expect(p2.inputs).toEqual(['всё равно уходит']);
    expect(errSpy).toHaveBeenCalledTimes(1);
    errSpy.mockRestore();
    await m2.stop(id2);
  });

  it('flushQueue: ждавшая запуска реплика уходит агенту — запись с её временем и меткой очереди (дубль send() схлопнет журнал)', async () => {
    const p = proc();
    const m = new SessionManager();
    const got: UserReply[] = [];
    m.userReplySink = (_sid, r) => got.push(r);
    const id = m.create({ name: 'q', factory: p.factory });
    await sleep(20);
    p.emit({ type: 'system', subtype: 'init', tools: [], mcp_servers: [], model: 'm', permissionMode: 'default', session_id: 'c-1' } as SdkMsg);
    // ход идёт → реплика в очереди (sent), запись в журнале уже есть
    p.emit({ type: 'assistant', message: { id: 'a', content: [{ type: 'text', text: 'работаю' }] } } as SdkMsg);
    await sleep(20);
    m.send(id, 'ждущая', undefined, { clientTag: 'q-w' });
    expect(m.get(id)!.queue).toEqual([expect.objectContaining({ id: 'q-w', text: 'ждущая', sent: true })]);
    await m.stop(id);
    expect(m.get(id)).toMatchObject({ state: 'dead', queue: [{ text: 'ждущая', sent: false }] });
    got.length = 0;
    // рестарт: очередь из снимка — реплика ждёт запуска, сообщение будит
    const m2 = new SessionManager();
    const got2: UserReply[] = [];
    m2.userReplySink = (_sid, r) => got2.push(r);
    m2.restore(m.snapshot(), () => p.factory);
    m2.send(id, 'новое');
    await sleep(30);
    expect(p.inputs.slice(-2)).toEqual(['ждущая', 'новое']);
    expect(got2.map((r) => [r.text, r.clientTag])).toEqual([['ждущая', 'q-w'], ['новое', undefined]]);
    expect(got2[0]!.ts).toBeLessThanOrEqual(got2[1]!.ts);
    await m2.stop(id);
  });
});
