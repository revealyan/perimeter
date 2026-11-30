import { describe, expect, it, vi } from 'vitest';
import { applyServerQueue, clearQueued } from './queued';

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
});
