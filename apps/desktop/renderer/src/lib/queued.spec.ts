import { describe, expect, it, vi } from 'vitest';
import type { FeedItem } from '../supervisor';
import { retryPrompt } from './feedModel';
import { applyServerQueue, clearQueued, confirmSent } from './queued';

const item = (kind: string, data: Record<string, unknown>) => ({ id: Math.random().toString(), kind, data, ts: 1 }) as never;

describe('реплика «в очереди» во время хода', () => {
  it('ответ агента на текущий шаг не снимает пометку; после результата инструмента — снимает; конец хода — снимает всё', () => {
    const q = item('user', { text: 'два', queued: true });
    const s = { items: [item('user', { text: 'раз' }), q] };
    clearQueued(s, true); // ответ ещё по старому запросу
    expect((q as { data: Record<string, unknown> }).data['queued']).toBe(true);
    (q as { data: Record<string, unknown> }).data['queuedArmed'] = true; // результат инструмента ушёл
    clearQueued(s, true); // следующий ответ — уже с репликой
    expect((q as { data: Record<string, unknown> }).data['queued']).toBeUndefined();
    const q2 = item('user', { text: 'три', queued: true });
    clearQueued({ items: [q2] }, false);
    expect((q2 as { data: Record<string, unknown> }).data['queued']).toBeUndefined();
  });

  it('взятая реплика встаёт туда, где агент её прочитал: после того, что он успел написать по старому запросу', () => {
    const a = item('user', { text: 'раз' });
    const q = item('user', { text: 'два', queued: true, queuedArmed: true });
    const old = item('text', { text: 'ответ на «раз», писался, пока «два» ждала' });
    const s = { items: [a, q, old] };
    clearQueued(s, true);
    expect(s.items.map((i: { data: Record<string, unknown> }) => i.data['text'])).toEqual(['раз', 'ответ на «раз», писался, пока «два» ждала', 'два']);
  });

  it('серверная очередь старше эвристики: реплику из event:session.queue clearQueued не снимает', () => {
    const q = item('user', { text: 'два', queued: true, queuedArmed: true });
    const s = { items: [item('text', { text: 'ответ' }), q], queue: [{ id: (q as { id: string }).id, text: 'два', ts: 1, sent: true }] };
    clearQueued(s, false); // конец хода — а реплика всё ещё в очереди сервера
    expect((q as { data: Record<string, unknown> }).data['queued']).toBe(true);
  });

  it('applyServerQueue: взятое сервером снимается и едет в конец, новое — возвращается в ленту «в очереди»', () => {
    vi.useFakeTimers();
    const now = Date.now();
    const a = item('user', { text: 'раз', ts: now - 10_000 });
    const taken = item('user', { text: 'взята', queued: true, ts: now - 10_000 });
    const fresh = { id: 'fresh', kind: 'user', data: { text: 'свежая локальная', queued: true } as Record<string, unknown>, ts: now };
    const s = { items: [a, taken, fresh] };
    applyServerQueue(s, [{ id: 'fresh', text: 'свежая локальная', ts: now, sent: true }, { id: 'q-new', text: 'после открытия окна', ts: 1, sent: false }]);
    // «свежая локальная» уже в очереди сервера (по метке clientTag) — осталась на месте, без дубля; «взята» уехала в конец
    expect(s.items.map((i) => i.data['text'])).toEqual(['раз', 'свежая локальная', 'взята', 'после открытия окна']);
    expect(s.items.at(-1)).toMatchObject({ id: 'q-new', kind: 'user', data: { queued: true, queuedSent: false } });
    expect((s as { queue?: unknown[] }).queue).toHaveLength(2);
    vi.useRealTimers();
  });

  it('о взятии узнали поздно (рестарт supervisor): после реплики ход закончился и пошли следующие — она встаёт в конец того хода, за итогом, а не под чужими ответами; «Повторить» её не предлагает', () => {
    vi.useFakeTimers();
    const now = Date.now();
    const at = (kind: FeedItem['kind'], data: Record<string, unknown>, ts: number): FeedItem => ({ id: Math.random().toString(), kind, data, ts });
    const label = (i: FeedItem) => (i.kind === 'user' || i.kind === 'text' ? String(i.data['text']) : i.kind);
    const q = at('user', { text: 'два', queued: true }, now - 50_000);
    const s = { items: [
      at('user', { text: 'раз' }, now - 60_000), q,
      at('text', { text: 'ответ на «раз»' }, now - 40_000),
      at('turn', { subtype: 'success' }, now - 30_000),
      at('user', { text: 'три' }, now - 20_000),
      at('text', { text: 'ответ на «три»' }, now - 10_000),
    ] };
    applyServerQueue(s, []); // hello после рестарта: очередь сервера пуста — реплика давно взята
    expect(s.items.map(label)).toEqual(['раз', 'ответ на «раз»', 'turn', 'два', 'три', 'ответ на «три»']);
    expect(q.data['taken']).toBe(true);
    expect(retryPrompt({ items: s.items })).toBeNull();
    // лента после ресинка без итогов ходов: граница — следующая реплика человека
    const q2 = at('user', { text: 'два', queued: true }, now - 50_000);
    const s2 = { items: [at('user', { text: 'раз' }, now - 60_000), q2, at('text', { text: 'ответ на «раз»' }, now - 40_000), at('user', { text: 'три' }, now - 20_000)] };
    applyServerQueue(s2, []);
    expect(s2.items.map(label)).toEqual(['раз', 'ответ на «раз»', 'два', 'три']);
    vi.useRealTimers();
  });
  it('сервер знает реплику (была в его кадре очереди) — «в очереди» снято сразу, без льготы: Esc → interrupt, и агент берёт её через секунду (владелец 01.12)', () => {
    vi.useFakeTimers();
    const now = Date.now();
    const at = (kind: FeedItem['kind'], data: Record<string, unknown>, ts: number): FeedItem => ({ id: Math.random().toString(), kind, data, ts });
    const q = at('user', { text: 'вторая', queued: true, queuedSent: true }, now - 3000);
    const s = { items: [at('user', { text: 'раз' }, now - 60_000), q] };
    // кадр очереди с ней: сервер принял — запомнили
    applyServerQueue(s, [{ id: q.id, text: 'вторая', ts: now - 3000, sent: true }]);
    expect(q.data['queuedAck']).toBe(true);
    // через секунду сервер подтверждает взятие — раньше кадр игнорировался до истечения 5 с, и «в очереди» висело весь ответ
    vi.advanceTimersByTime(1000);
    applyServerQueue(s, []);
    expect(q.data['queued']).toBeUndefined();
    expect(q.data['taken']).toBe(true);
    // а ещё не подтверждённая сервером локальная реплика льготу сохраняет: кадр мог быть старше отправки
    const fresh = at('user', { text: 'свежая', queued: true }, now);
    const s2 = { items: [at('user', { text: 'раз' }, now - 60_000), fresh] };
    applyServerQueue(s2, []);
    expect(fresh.data['queued']).toBe(true);
    vi.useRealTimers();
  });

  it('ответ на отправку: реплика в очереди сервера — держим; нет — ушла агенту напрямую, «в очереди» снято на месте, без «взято»', () => {
    vi.useFakeTimers();
    const now = Date.now();
    let n = 0;
    const at = (kind: FeedItem['kind'], data: Record<string, unknown>, ts: number): FeedItem => ({ id: `q-${++n}`, kind, data, ts });
    const s = { items: [at('user', { text: 'раз' }, now - 1000)] };
    const inQ = at('user', { text: 'в очереди', queued: true, queuedSent: true }, now);
    s.items.push(inQ);
    confirmSent(s, inQ.id, [{ id: inQ.id, text: 'в очереди', ts: now, sent: true }]);
    expect(inQ.data['queued']).toBe(true);
    expect(inQ.data['queuedAck']).toBe(true);
    const s2 = { items: [at('user', { text: 'раз' }, now - 1000)] };
    const direct = at('user', { text: 'напрямую', queued: true, queuedSent: true }, now);
    s2.items.push(direct);
    confirmSent(s2, direct.id, []);
    expect(direct.data['queued']).toBeUndefined();
    expect(direct.data['taken']).toBeUndefined();
    expect(s2.items.at(-1)).toBe(direct);
    vi.useRealTimers();
  });
});
