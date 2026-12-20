// Живой поиск (Э3-7a): последовательность запросов — поздний ответ на прежний запрос отбрасывается, тот же запрос
// с другими видами держит прежние находки до новых, отказ — словами без кода; сервер без возможности не спрашивают.
import { describe, expect, it } from 'vitest';
import type { SearchData, SearchKind } from '@perimeter/protocol';
import type { LiveSource } from '../data/live';
import { errorText, searchOnline, tookText, SearchRunner, type LiveSearchState } from './liveSearch';
import { ClientError } from './client';

const data = (n: number, truncated = false): SearchData => ({ results: new Array(n).fill({ sessionId: '11111111-1111-4111-8111-111111111111', name: 'x', kind: 'text', snippet: [], matches: 1, updatedAt: 1 }), truncated, tookMs: n });

function rig(o: { canSearch?: boolean; fail?: Error } = {}) {
  const calls: Array<{ q: string; kinds?: SearchKind[]; limit: number }> = [];
  const pending: Array<{ resolve: (d: SearchData) => void; reject: (e: Error) => void }> = [];
  const source = {
    canSearch: o.canSearch ?? true,
    access: 'local',
    search: (q: string, r: { kinds?: SearchKind[]; limit: number }) => { calls.push({ q, ...r }); return new Promise<SearchData>((resolve, reject) => pending.push({ resolve, reject: reject })); },
  } as unknown as LiveSource;
  let state: LiveSearchState = { ask: '', data: null, loading: false, error: null };
  const runner = new SearchRunner(source, (u) => { state = u(state); });
  return { runner, calls, pending, state: () => state, source };
}
/** Ответ/отказ обещания — микрозадача: даём ей выполниться. */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('SearchRunner', () => {
  it('вопрос идёт с видами и лимитом; пока ответ не пришёл — «ищу»; ответ — данные', async () => {
    const r = rig();
    r.runner.ask('контекст', { kinds: new Set(['user', 'step']), limit: 30 });
    expect(r.calls).toEqual([{ q: 'контекст', kinds: ['user', 'step'], limit: 30 }]);
    expect(r.state()).toMatchObject({ ask: 'контекст', loading: true, data: null, error: null });
    r.pending[0]!.resolve(data(2, true));
    await flush();
    expect(r.state()).toEqual({ ask: 'контекст', data: data(2, true), loading: false, error: null });
  });
  it('поздний ответ на прежний запрос отбрасывается; тот же запрос (сменили вид, «ещё») — прежние находки остаются до новых', async () => {
    const r = rig();
    r.runner.ask('первый', { kinds: new Set(), limit: 30 });
    r.runner.ask('второй', { kinds: new Set(), limit: 30 });
    r.pending[1]!.resolve(data(5));
    await flush();
    expect(r.state().data).toEqual(data(5));
    r.pending[0]!.resolve(data(1));
    await flush();
    expect(r.state().data).toEqual(data(5)); // первый опоздал — не затирает
    // «ещё»: тот же вопрос, лимит больше — старые данные на экране, пока идёт запрос
    r.runner.ask('второй', { kinds: new Set(), limit: 60 });
    expect(r.calls.at(-1)).toMatchObject({ q: 'второй', limit: 60 });
    expect(r.state()).toMatchObject({ ask: 'второй', loading: true, data: data(5) });
    r.pending[2]!.resolve(data(9, true));
    await flush();
    expect(r.state().data).toEqual(data(9, true));
  });
  it('отказ — словами без кода; пустой запрос и сервер без возможности не спрашивают', async () => {
    const r = rig();
    r.runner.ask('', { kinds: new Set(), limit: 30 });
    expect(r.calls).toEqual([]);
    r.runner.ask('x', { kinds: new Set(), limit: 30 });
    r.pending[0]!.reject(new ClientError('UNAUTHORIZED', 'устройству «Телефон» не положено право «read» для cmd:search.query'));
    await flush();
    expect(r.state()).toEqual({ ask: 'x', data: null, loading: false, error: 'устройству «Телефон» не положено право «read» для cmd:search.query' });
    expect(errorText(new Error('TIMEOUT: сервер не ответил'))).toBe('сервер не ответил');
    expect(errorText('CLOSED: соединение оборвалось')).toBe('соединение оборвалось');
    const off = rig({ canSearch: false });
    off.runner.ask('x', { kinds: new Set(), limit: 30 });
    expect(off.calls).toEqual([]);
    expect(off.state()).toEqual({ ask: '', data: null, loading: false, error: null });
  });
  it('подпись времени и состояние связи', () => {
    expect(tookText(12)).toBe('12 мс');
    expect(tookText(1234)).toBe('1,2 с');
    expect(searchOnline({ access: 'local' } as LiveSource)).toBe(true);
    expect(searchOnline({ access: 'ready' } as LiveSource)).toBe(true);
    expect(searchOnline({ access: 'offline' } as LiveSource)).toBe(false);
    expect(searchOnline({ access: 'connecting' } as LiveSource)).toBe(false);
    expect(searchOnline(null)).toBe(false);
  });
});
