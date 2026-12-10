// Сайдбар: разделы, фильтр по средам, список сессий по проектам, внизу — настройки.
import type { ReactNode } from 'react';
import type { EnvFilter, Nav, Project, SessionRow } from '../data/types';
import { timeLabel } from '../data/mock';
import { cx } from '../lib/cx';
import { Icon, type IconName } from './Icon';

interface SidebarProps {
  projects: Project[];
  loose: SessionRow[];
  activeId: string | null;
  filter: EnvFilter;
  nav: Nav | null;
  onNav: (n: Nav) => void;
  onFilter: (f: EnvFilter) => void;
  onPick: (s: SessionRow) => void;
}

const NAV: Array<{ id: Nav; icon: IconName; label: string; badge?: number }> = [
  { id: 'new', icon: 'edit', label: 'Новая сессия' },
  { id: 'tasks', icon: 'tasks', label: 'Задачи', badge: 3 },
  { id: 'kb', icon: 'kb', label: 'База знаний' },
  { id: 'search', icon: 'search', label: 'Поиск' },
];

/** Статус строки: точка у работающей, «ждёт»/«разрешить» у той, что ждёт человека. */
function Status({ state, waitLabel }: { state: SessionRow['state']; waitLabel: string }) {
  if (state === 'run') return <span className="st"><i className="dot"></i></span>;
  if (state === 'wait') return <span className="st w"><i className="dot"></i>{waitLabel}</span>;
  return null;
}

export function Sidebar({ projects, loose, activeId, filter, nav, onNav, onFilter, onPick }: SidebarProps) {
  const all = [...loose, ...projects.flatMap((p) => p.sessions)];
  const count = (env: 'here' | 'vps') => all.filter((r) => r.env === env).length;
  const keep = (e: 'here' | 'vps') => filter === 'all' || filter === e;
  const chip = (k: EnvFilter, label: string, dot?: boolean) => (
    <button key={k} type="button" className={cx('chip', filter === k && 'on')} onClick={() => onFilter(k)} aria-pressed={filter === k}>
      {dot && <i className="dot"></i>}{label}
    </button>
  );
  return (
    <aside className="side">
      <button type="button" className="stg" aria-label="Скрыть сайдбар" title="Скрыть сайдбар"><Icon n="panel" /></button>
      <nav className="snav" aria-label="Разделы">
        {NAV.map(({ id, icon, label, badge }) => (
          <button key={id} type="button" className={cx('sni', nav === id && 'on')} aria-current={nav === id ? 'page' : undefined} onClick={() => onNav(id)}>
            <Icon n={icon} />{label}{badge !== undefined && <><span className="sp"></span><span className="pill n">{badge}</span></>}
          </button>
        ))}
      </nav>
      <div className="sdiv"></div>
      <div className="scap">
        Сессии<span className="sp"></span>
        <span className="chips" role="group" aria-label="Среда">
          {chip('all', `Все ${all.length}`)}
          {chip('here', 'Здесь', true)}
          {chip('vps', 'VPS', true)}
        </span>
      </div>
      <div className="plist">
        {keep('vps') && loose.map((s) => (
          <button key={s.id} type="button" className="srow need" onClick={() => onPick(s)}>
            <span className="nm">{s.name}</span><Status state={s.state} waitLabel="ждёт" /><span className="tm">{timeLabel(s.time)}</span>
          </button>
        ))}
        {projects.map((p) => {
          const rows = p.sessions.filter((r) => keep(r.env));
          if (!rows.length) return null;
          const body: ReactNode[] = [
            <div key={`${p.id}-h`} className="proj"><Icon n="folder" />{p.name}<span className="n">{rows.length}</span></div>,
            ...rows.map((s) => (
              <button key={s.id} type="button" className={cx('srow', s.id === activeId && 'on')} aria-current={s.id === activeId ? 'true' : undefined}
                title={`${s.name} · ${s.model}`} onClick={() => onPick(s)}>
                <span className="nm">{s.name}</span><Status state={s.state} waitLabel="разрешить" /><span className="evm">{s.env === 'vps' ? 'VPS' : 'здесь'}</span><span className="tm">{timeLabel(s.time)}</span>
              </button>
            )),
          ];
          return <div key={p.id}>{body}</div>;
        })}
        <div className="more">Показать ещё</div>
      </div>
      <button type="button" className="spill"><Icon n="set" />Настройки<Icon n="r" s className="ic-r" /></button>
    </aside>
  );
}
