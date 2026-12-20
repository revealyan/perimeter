// Сайдбар: разделы, фильтр по средам, сессии по проектам, внизу — настройки. В настройках список сессий
// сменяется разделами настроек (кадры 5, 6, 10–13). Живой режим: группы — по projectId сводок хаба, имена — из
// списка проектов хаба (cmd:project.list / event:projects); «Без проекта» — последней.
import type { ReactNode } from 'react';
import type { Nav, SessionRow } from '../data/types';
import { PROJECTS, timeLabel } from '../data/sessions';
import { sidebarProjects } from '../lib/projects';
import { harnessLabel, visibleSections } from '../lib/liveUi';
import { cx } from '../lib/cx';
import { navOf } from '../lib/url';
import { archivedSessions, envCounts, sidebarGroups, urgentSessions } from '../lib/sessions';
import { useConsole } from '../app/Console';
import { Icon, type IconName } from './Icon';

const NAV: Array<{ id: Nav; icon: IconName; label: string; badge?: number }> = [
  { id: 'new', icon: 'edit', label: 'Новая сессия' },
  { id: 'tasks', icon: 'tasks', label: 'Задачи' },
  { id: 'kb', icon: 'kb', label: 'База знаний' },
  { id: 'search', icon: 'search', label: 'Поиск' },
];

/** Статус строки: точка у работающей, «ждёт»/«разрешить» у той, что ждёт человека. */
function Status({ state, waitLabel }: { state: SessionRow['state']; waitLabel: string }) {
  if (state === 'run') return <span className="st"><i className="dot"></i></span>;
  if (state === 'wait') return <span className="st w"><i className="dot"></i>{waitLabel}</span>;
  return null;
}

export function Sidebar({ onHide }: { onHide: () => void }) {
  const c = useConsole();
  const section = c.view.kind === 'settings' ? c.view.section : null;
  const settings = section !== null;
  const nav = navOf(c.view);
  // живой режим: проекты — список хаба (имена групп), сессии вне списка проектов и без проекта — в конце
  const groups = sidebarGroups(c.sessions, c.live && c.source ? sidebarProjects(c.source.projects) : PROJECTS, c.filter, { projectless: c.live });
  const urgent = urgentSessions(c.sessions, c.filter);
  // переехавшие на другой сервер — архивной группой внизу (живой режим; в подставных таких нет)
  const archived = c.live ? archivedSessions(c.sessions, c.filter) : [];
  const n = envCounts(c.sessions);
  const sections = visibleSections(c.live);
  const taskCount = c.tasks.reduce((sum, col) => sum + col.tasks.length, 0);

  const chip = (k: 'all' | 'here' | 'vps', label: string, dot?: boolean): ReactNode => (
    <button key={k} type="button" className={cx('chip', c.filter === k && 'on')} onClick={() => c.setFilter(k)} aria-pressed={c.filter === k}>
      {dot && <i className="dot"></i>}{label}
    </button>
  );

  return (
    <aside className="side">
      <button type="button" className="stg" aria-label="Скрыть сайдбар" title="Скрыть сайдбар (Ctrl+B)" onClick={onHide}><Icon n="panel" /></button>
      <nav className="snav" aria-label="Разделы">
        {NAV.map(({ id, icon, label, badge }) => (
          <button key={id} type="button" className={cx('sni', nav === id && 'on')} aria-current={nav === id ? 'page' : undefined} onClick={() => c.go({ kind: id })}>
            <Icon n={icon} />{label}{id === 'tasks' && taskCount > 0 && <><span className="sp"></span><span className="pill n">{taskCount}</span></>}
          </button>
        ))}
      </nav>
      <div className="sdiv"></div>
      {settings ? (
        <nav className="snav" style={{ paddingTop: 2 }} aria-label="Разделы настроек">
          {sections.map((s) => (
            <button key={s.id} type="button" className={cx('sni', section === s.id && 'on')} aria-current={section === s.id ? 'page' : undefined} onClick={() => c.go({ kind: 'settings', section: s.id })}>
              <Icon n={s.icon as IconName} />{s.name}
            </button>
          ))}
        </nav>
      ) : (
        <>
          <div className="scap">
            Сессии<span className="sp"></span>
            {!c.live && (
              <span className="chips" role="group" aria-label="Среда">
                {chip('all', `Все ${n.all}`)}{chip('here', 'Здесь', true)}{chip('vps', 'VPS', true)}
              </span>
            )}
          </div>
          <div className="plist">
            {urgent.map((s) => (
              <button key={s.id} type="button" className="srow need" onClick={() => c.go({ kind: 'session', id: s.id })}>
                <span className="nm">{s.name}</span><Status state={s.state} waitLabel="ждёт" />{c.live && s.harness && s.harness !== 'claude' && <span className="evm" data-harness={s.harness}>{harnessLabel(s.harness, c.source?.harnesses ?? [])}</span>}<span className="tm">{timeLabel(s.time)}</span>
              </button>
            ))}
            {groups.map(({ project, sessions }) => (
              <div key={project.id} data-project-group={project.id}>
                <div className="proj"><Icon n="folder" />{project.name}<span className="n">{sessions.length}</span></div>
                {sessions.map((s) => (
                  <button key={s.id} type="button" className={cx('srow', s.id === c.active?.id && 'on')} aria-current={s.id === c.active?.id ? 'true' : undefined}
                    title={`${s.name} · ${s.model}`} onClick={() => c.go({ kind: 'session', id: s.id })}>
                    <span className="nm">{s.name}</span><Status state={s.state} waitLabel="разрешить" /><span className="evm" data-harness={c.live && s.harness ? s.harness : undefined}>{c.live ? `${harnessLabel(s.harness, c.source?.harnesses ?? [])}${s.harness && s.harness !== 'claude' ? ' · ' : ''}${s.model}` : s.env === 'vps' ? 'VPS' : 'здесь'}</span><span className="tm">{timeLabel(s.time)}</span>
                  </button>
                ))}
              </div>
            ))}
            {/* живой режим: сессии, переехавшие на другой сервер (Э2-7), — внизу, тусклые, с пометкой куда */}
            {archived.length > 0 && (
              <div className="scap" style={{ marginTop: 6 }} data-live="archive">Архив<span className="sp"></span><span className="dim">{archived.length}</span></div>
            )}
            {archived.map((s) => (
              <button key={s.id} type="button" className={cx('srow archived', s.id === c.active?.id && 'on')} aria-current={s.id === c.active?.id ? 'true' : undefined} data-live="archived-session"
                title={`Переехала на ${s.movedTo ?? 'другой сервер'}${s.movedTo === undefined ? ' — в архиве' : ''}`} onClick={() => c.go({ kind: 'session', id: s.id })}>
                <span className="nm">{s.name}</span><span className="evm"><Icon n="arrow" s /> {s.movedTo ?? 'в архиве'}</span>
              </button>
            ))}
            {c.live && c.sessions.length === 0 && <div className="srow dim" style={{ cursor: 'default' }} data-live="no-sessions">Сессий пока нет — «Новая сессия» заведёт первую</div>}
            {!c.live && <div className="more">Показать ещё</div>}
          </div>
        </>
      )}
      <button type="button" className={cx('spill', settings && 'on')} onClick={() => c.go(settings ? { kind: 'session', id: c.lastSessionId } : { kind: 'settings', section: 'general' })}>
        <Icon n="set" />Настройки<Icon n="r" s className="ic-r" />
      </button>
    </aside>
  );
}
