// Поиск по всему: сессии, задачи, база знаний; сниппеты с подсветкой, справа — среда, период и где искать.
// Живой режим (Э3-7a): cmd:search.query хаба — имена сессий, реплики, ответы и шаги; сниппет с подсветкой приходит
// с сервера (секреты замаскированы там же), клик открывает сессию и встаёт на элемент; «ещё» — тот же запрос с
// большим лимитом; честные состояния — нет связи, сервер без поиска, ничего не нашлось.
import { useMemo, useState } from 'react';
import type { SearchHit as HubHit } from '@perimeter/protocol';
import type { SearchKind } from '../data/types';
import { SEARCH_DOCS } from '../data/mock';
import { LIVE_EMPTY } from '../lib/liveUi';
import { groupHits, hitMeta, searchDocs, toggleKind, LIVE_GROUPS, LIVE_KINDS, SEARCH_LIMIT_MAX, SEARCH_PAGE, snippetText } from '../lib/search';
import { tookText, useLiveSearch } from '../lib/liveSearch';
import { ago } from '../lib/access';
import type { ItemJump } from '../app/Console';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon, type IconName } from '../components/Icon';

const DEFAULT_QUERY = 'контекст в статусе';
const GROUPS: Array<[SearchKind, string, IconName]> = [['session', 'Сессии', 'sessions'], ['task', 'Задачи', 'tasks'], ['kb', 'База знаний', 'kb']];
const ENVS: Array<['all' | 'here' | 'vps', string, IconName]> = [['all', 'Везде', 'env'], ['here', 'Здесь', 'laptop'], ['vps', 'VPS', 'server']];
const PERIODS = ['За неделю', 'За месяц', 'Всё время'];
export const GROUP_ICON: Record<HubHit['kind'], IconName> = { name: 'sessions', user: 'user', text: 'bot', step: 'act' };

/** Части сниппета сервера: совпавшие слова — mark. */
export function Snippet({ parts }: { parts: Array<{ text: string; hit: boolean }> }) {
  return <>{parts.map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</>;
}

export function SearchPage() {
  const c = useConsole();
  const [q, setQ] = useState(DEFAULT_QUERY);
  const [env, setEnv] = useState<'all' | 'here' | 'vps'>('all');
  const [period, setPeriod] = useState(PERIODS[0]!);
  const [kinds, setKinds] = useState<SearchKind[]>(['session', 'task', 'kb']);
  const hits = useMemo(() => searchDocs(SEARCH_DOCS, q, { env, kinds }), [q, env, kinds]);
  if (c.live) return <section className="page" data-live="search"><LiveSearch /></section>;
  const secs = (0.04 + hits.length * 0.011).toFixed(2).replace('.', ',');
  const count = (k: SearchKind): number => searchDocs(SEARCH_DOCS, q, { env, kinds: [k] }).length;
  const toggleKind = (k: SearchKind): void => setKinds((ks) => (ks.includes(k) ? ks.filter((x) => x !== k) : [...ks, k]));
  let firstSeen = false;
  return (
    <section className="page">
      <div className="srch">
        <Icon n="search" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по сессиям, задачам и базе знаний" aria-label="Поиск" autoFocus />
        <span className="sp"></span>
        <span className="dim" style={{ fontSize: 13 }}>{q.trim() ? `${hits.length} ${hits.length % 10 === 1 && hits.length % 100 !== 11 ? 'результат' : hits.length % 10 >= 2 && hits.length % 10 <= 4 && (hits.length % 100 < 10 || hits.length % 100 >= 20) ? 'результата' : 'результатов'} · ${secs} с` : ''}</span>
      </div>
      <div className="sres">
        <div>
          {!q.trim() && <div className="dim" style={{ padding: '18px 12px' }}>Напиши запрос — ищем по сессиям, задачам и базе знаний</div>}
          {q.trim() && hits.length === 0 && <div className="dim" style={{ padding: '18px 12px' }}>Ничего не нашлось. Попробуй другие слова или сними фильтры справа.</div>}
          {GROUPS.filter(([k]) => kinds.includes(k)).map(([k, label, icon]) => {
            const rows = hits.filter((h) => h.doc.kind === k);
            if (!rows.length) return null;
            return (
              <div className="sgroup" key={k}>
                <div className="gh"><Icon n={icon} s />{label}<span className="n">{count(k)}</span></div>
                {rows.map((h) => {
                  const on = !firstSeen;
                  firstSeen = true;
                  return (
                    <button type="button" className={cx('srow2', on && 'on')} key={h.doc.title} onClick={() => { const s = c.sessions.find((x) => x.name === h.doc.title); if (h.doc.kind === 'session' && s) c.go({ kind: 'session', id: s.id }); if (h.doc.kind === 'kb') c.go({ kind: 'kb' }); }}>
                      <div className="t">{h.doc.title}</div>
                      <div className="sn">{h.parts.map((p, i) => (p.code ? <code className="inl" key={i}>{p.text}</code> : p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</div>
                      <div className="meta">{h.doc.meta}</div>
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
        <div className="sfilt">
          <div className="fh">Среда</div>
          {ENVS.map(([id, label, icon]) => <button type="button" className={cx('frow', env === id && 'on')} key={id} onClick={() => setEnv(id)}><Icon n={icon} s />{label}<span className="n">{searchDocs(SEARCH_DOCS, q, { env: id, kinds }).length}</span></button>)}
          <div className="fh" style={{ marginTop: 12 }}>Период</div>
          {PERIODS.map((p) => <button type="button" className={cx('frow', period === p && 'on')} key={p} onClick={() => setPeriod(p)}>{p}</button>)}
          <div className="fh" style={{ marginTop: 12 }}>Где искать</div>
          {GROUPS.map(([k, label]) => <button type="button" className={cx('frow', kinds.includes(k) && 'on')} key={k} aria-pressed={kinds.includes(k)} onClick={() => toggleKind(k)}>{kinds.includes(k) && <Icon n="check" s />}{label}</button>)}
        </div>
      </div>
    </section>
  );
}

/** Строка находки живого поиска: имя сессии, сниппет с подсветкой, проект и время. */
export function LiveHitRow({ hit, projectName, onOpen }: { hit: HubHit; projectName: (id: string | undefined) => string | undefined; onOpen: (hit: HubHit) => void }) {
  const meta = hitMeta(hit, projectName, ago);
  return (
    <button type="button" className="srow2" data-live="hit" data-kind={hit.kind} data-session={hit.sessionId} data-item={hit.itemId ?? ''} onClick={() => onOpen(hit)} title={snippetText(hit.snippet)}>
      <div className="t">{hit.kind === 'name' ? <Snippet parts={hit.snippet} /> : hit.name}</div>
      {hit.kind !== 'name' && <div className="sn"><Snippet parts={hit.snippet} /></div>}
      <div className="meta">{meta}</div>
    </button>
  );
}

/** Живой поиск: имена, реплики, ответы и шаги сессий хаба. */
export function LiveSearch() {
  const c = useConsole();
  const source = c.source;
  const [q, setQ] = useState('');
  const [kinds, setKinds] = useState<ReadonlySet<HubHit['kind']>>(() => new Set(LIVE_KINDS));
  const [limit, setLimit] = useState(SEARCH_PAGE);
  const { access, online, ...r } = useLiveSearch(source, q, { kinds, limit });
  const can = source?.canSearch ?? false;
  const projects = source?.projects ?? [];
  const projectName = (id?: string): string | undefined => (id === undefined ? undefined : projects.find((p) => p.id === id)?.name ?? 'проект удалён');
  const groups = useMemo(() => (r.data ? groupHits(r.data.results) : []), [r.data]);
  const asked = q.trim() !== '';
  const count = r.data?.results.length ?? 0;
  const open = (hit: HubHit): void => c.go({ kind: 'session', id: hit.sessionId }, hit.itemId !== undefined ? { sessionId: hit.sessionId, itemId: hit.itemId } : null);
  const more = (): void => setLimit((l) => Math.min(SEARCH_LIMIT_MAX, l + SEARCH_PAGE));
  return (
    <div className="slive" data-live="live-search" data-access={access ?? 'none'} data-state={!online ? 'offline' : !can ? 'unsupported' : !asked ? 'idle' : r.loading ? 'loading' : r.error ? 'error' : count ? 'results' : 'empty'}>
      <div className="srch">
        <Icon n="search" />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Поиск по сессиям: имена, реплики, ответы, шаги" aria-label="Поиск" autoFocus />
        <span className="sp"></span>
        {r.loading && <span className="dim" style={{ fontSize: 13 }}>ищу…</span>}
        {!r.loading && r.data && asked && <span className="dim" style={{ fontSize: 13 }}>{`${count} ${count % 10 === 1 && count % 100 !== 11 ? 'результат' : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 10 || count % 100 >= 20) ? 'результата' : 'результатов'} · ${tookText(r.data.tookMs)}`}</span>}
      </div>
      <div className="sres">
        <div>
          {!online && <div className="dim" style={{ padding: '18px 12px' }} data-live="search-offline">Нет связи с сервером — поиск появится, когда соединение вернётся.</div>}
          {online && !can && <div className="dim" style={{ padding: '18px 12px' }} data-live="search-unsupported">{LIVE_EMPTY.search}</div>}
          {online && can && !asked && <div className="dim" style={{ padding: '18px 12px' }}>Напиши запрос — ищем по своим сессиям сервера: имена, реплики, ответы и шаги</div>}
          {online && can && asked && r.error && <div className="dim" style={{ padding: '18px 12px' }} role="alert">Поиск не удался: {r.error}</div>}
          {online && can && asked && !r.error && !r.loading && r.data && count === 0 && <div className="dim" style={{ padding: '18px 12px' }}>Ничего не нашлось. Попробуй другие слова или сними фильтры справа.</div>}
          {groups.map((g) => (
            <div className="sgroup" key={g.kind} data-group={g.kind}>
              <div className="gh"><Icon n={GROUP_ICON[g.kind]} s />{g.label}<span className="n">{g.hits.length}</span></div>
              {g.hits.map((h, i) => <LiveHitRow hit={h} key={`${h.sessionId}:${h.itemId ?? 'name'}:${i}`} projectName={projectName} onOpen={open} />)}
            </div>
          ))}
          {r.data && r.data.truncated && (
            <div className="smore">
              {limit < SEARCH_LIMIT_MAX
                ? <button type="button" className="lnkbtn" data-live="search-more" onClick={more}>Показать ещё</button>
                : <span className="dim">Показаны первые {SEARCH_LIMIT_MAX} — уточните запрос</span>}
            </div>
          )}
        </div>
        <div className="sfilt">
          <div className="fh">Где искать</div>
          {LIVE_GROUPS.map(([k, label]) => <button type="button" className={cx('frow', kinds.has(k) && 'on')} key={k} aria-pressed={kinds.has(k)} data-kind={k} onClick={() => setKinds((s) => toggleKind(s, k))}>{kinds.has(k) && <Icon n="check" s />}{label}</button>)}
          <div className="fh" style={{ marginTop: 12 }}>Что в индексе</div>
          <div className="dim" style={{ fontSize: 13, lineHeight: 1.45, padding: '0 10px' }}>Свои сессии этого сервера: имена, реплики, ответы и размышления, шаги с результатами — по словам, целиком. Секреты в сниппетах замаскированы.</div>
        </div>
      </div>
    </div>
  );
}
