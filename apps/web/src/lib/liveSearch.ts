// Живой поиск (Э3-7a): состояние экрана «Поиск» поверх источника — дебаунс ввода, один запрос в полёте (поздний ответ
// на старый запрос отбрасывается), при смене видов и лимита — тот же запрос заново. Логика запросов — в SearchRunner
// (без React: проверяется тестами), окно и телефон пользуются одним hook'ом.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { SearchData, SearchKind } from '@perimeter/protocol';
import type { AccessState, LiveSource } from '../data/live';
import { SEARCH_DEBOUNCE_MS, kindsFor } from './search';

export interface LiveSearchState {
  /** запрос, к которому относятся данные (пусто — ещё ничего не спрашивали) */
  ask: string;
  data: SearchData | null;
  loading: boolean;
  /** отказ сервера или обрыв — словами, без кода */
  error: string | null;
}

type Setter = (update: (prev: LiveSearchState) => LiveSearchState) => void;

/** Ответ хаба словами: код (CLOSED, TIMEOUT, UNAUTHORIZED…) — вон, сообщение — как есть. */
export function errorText(e: unknown): string {
  return String((e as Error)?.message ?? e).replace(/^[A-Z_]+: /, '');
}

/**
 * Последовательность запросов: спросили новое — прежний ответ (придёт поздно) отбрасывается; тот же запрос с другими
 * видами или лимитом — прежние находки остаются на экране до новых. Сервер без возможности `search` не спрашивают.
 */
export class SearchRunner {
  private seq = 0;
  constructor(private readonly source: LiveSource, private readonly set: Setter) {}

  ask(ask: string, o: { kinds: ReadonlySet<SearchKind>; limit: number }): void {
    if (ask === '' || !this.source.canSearch) return;
    const n = ++this.seq;
    this.set((prev) => ({ ask, data: prev.ask === ask ? prev.data : null, loading: true, error: null }));
    const k = kindsFor(o.kinds);
    this.source.search(ask, { ...(k !== undefined ? { kinds: k } : {}), limit: o.limit })
      .then((d) => { if (n === this.seq) this.set(() => ({ ask, data: d, loading: false, error: null })); },
        (e: unknown) => { if (n === this.seq) this.set(() => ({ ask, data: null, loading: false, error: errorText(e) })); });
  }
}

/** Значение с запаздыванием: пока печатают — не дёргаем сервер на каждую букву. */
export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}

/** Сколько искал сервер: «12 мс» или «1,2 с». */
export function tookText(ms: number): string {
  return ms < 1000 ? `${ms} мс` : `${(ms / 1000).toFixed(1).replace('.', ',')} с`;
}

/** Соединение, по которому можно спросить: локальное (туннель, стенд) на связи или устройство вошло. */
export function searchOnline(source: LiveSource | null): boolean {
  const a = source?.access;
  return a === 'local' || a === 'ready';
}

/**
 * Состояние связи как значение хранилища: экран поиска перерисовывается, когда соединение падает или возвращается
 * (список сессий при этом может не меняться — и пульт не перерисовал бы страницу).
 */
export function useAccess(source: LiveSource | null): AccessState | null {
  const sub = useCallback((fn: () => void) => (source ? source.subscribe(() => fn()) : () => undefined), [source]);
  const snap = useCallback(() => source?.access ?? null, [source]);
  return useSyncExternalStore(sub, snap, snap);
}

export function useLiveSearch(source: LiveSource | null, query: string, o: { kinds: ReadonlySet<SearchKind>; limit: number }): LiveSearchState & { access: AccessState | null; online: boolean } {
  const ask = useDebounced(query.trim(), SEARCH_DEBOUNCE_MS);
  const access = useAccess(source);
  const kinds = [...o.kinds].sort().join(',');
  const [state, setState] = useState<LiveSearchState>({ ask: '', data: null, loading: false, error: null });
  const set = useRef(setState);
  set.current = setState;
  const runner = useMemo(() => (source ? new SearchRunner(source, (u) => set.current(u)) : null), [source]);
  // o.kinds — множество: зависимость — его стабильная строка (kinds)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (runner) runner.ask(ask, { kinds: o.kinds, limit: o.limit }); }, [runner, ask, kinds, o.limit]);
  return { ...state, access, online: access === 'local' || access === 'ready' };
}
