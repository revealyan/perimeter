// Поиск по всему: сессии, задачи, база знаний; сниппеты с подсветкой, справа — среда, период и где искать.
import { useMemo, useState } from 'react';
import type { SearchKind } from '../data/types';
import { SEARCH_DOCS } from '../data/mock';
import { LiveEmpty } from '../components/LiveEmpty';
import { LIVE_EMPTY } from '../lib/liveUi';
import { searchDocs } from '../lib/search';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon, type IconName } from '../components/Icon';

const DEFAULT_QUERY = 'контекст в статусе';
const GROUPS: Array<[SearchKind, string, IconName]> = [['session', 'Сессии', 'sessions'], ['task', 'Задачи', 'tasks'], ['kb', 'База знаний', 'kb']];
const ENVS: Array<['all' | 'here' | 'vps', string, IconName]> = [['all', 'Везде', 'env'], ['here', 'Здесь', 'laptop'], ['vps', 'VPS', 'server']];
const PERIODS = ['За неделю', 'За месяц', 'Всё время'];

export function SearchPage() {
  const c = useConsole();
  const [q, setQ] = useState(DEFAULT_QUERY);
  const [env, setEnv] = useState<'all' | 'here' | 'vps'>('all');
  const [period, setPeriod] = useState(PERIODS[0]!);
  const [kinds, setKinds] = useState<SearchKind[]>(['session', 'task', 'kb']);
  const hits = useMemo(() => searchDocs(SEARCH_DOCS, q, { env, kinds }), [q, env, kinds]);
  if (c.live) return <section className="page"><LiveEmpty title="Поиск" text={LIVE_EMPTY.search} /></section>;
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
