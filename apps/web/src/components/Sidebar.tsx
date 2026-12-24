// Сайдбар: разделы, фильтр по средам, сессии по проектам, внизу — настройки. В настройках список сессий
// сменяется разделами настроек (кадры 5, 6, 10–13). Живой режим: группы — по projectId сводок хаба, имена — из
// списка проектов хаба (cmd:project.list / event:projects); «Без проекта» — последней. Делегирование (ЭП-2):
// воркер — вложенной строкой под родителем с бейджем аккаунта, в счётчике группы не считается; воркер, ждущий
// разрешения, — в «Ждут тебя» с пометкой «сабагент · родитель».
import { Fragment, type ReactNode } from 'react';
import type { Nav, SessionRow } from '../data/types';
import { PROJECTS, timeLabel } from '../data/sessions';
import { sidebarProjects } from '../lib/projects';
import { harnessLabel, visibleSections } from '../lib/liveUi';
import { cx } from '../lib/cx';
import { navOf } from '../lib/url';
import { archivedSessions, envCounts, parentName, sidebarGroups, urgentSessions } from '../lib/sessions';
import { useConsole } from '../app/Console';
import { Icon, type IconName } from './Icon';

const NAV: Array<{ id: Nav; icon: IconName; label: string; badge?: number }> = [
  { id: 'new', icon: 'edit', label: 'Новая сессия' },
  { id: 'tasks', icon: 'tasks', label: 'Задачи' },
  { id: 'kb', icon: 'kb', label: 'База знаний' },
  { id: 'search', icon: 'search', label: 'Поиск' },
];

/** Бейдж аккаунта воркера (ЭП-2): имя профиля → displayName профиля хаба; профилей хаб не отдал — имя как есть; профиля нет — нечего показывать. */
export function workerAccount(s: Pick<SessionRow, 'profileId'>, profiles: ReadonlyArray<{ name: string; displayName?: string }>): string | null {
  if (!s.profileId) return null;
  return profiles.find((p) => p.name === s.profileId)?.displayName ?? s.profileId;
}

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
  // разделы «Субагенты» (ЭП-2), «Аккаунты и модели» (ЭП-4) и «MCP» (ЭП-5) — только когда хост объявил возможность
  const sections = visibleSections(c.live, { delegate: c.source?.canDelegate ?? false, accounts: c.source?.canAccounts ?? false, mcp: c.source?.canMcp ?? false, keys: c.source?.canKeys ?? false });
  const taskCount = c.tasks.reduce((sum, col) => sum + col.tasks.length, 0);
  const profiles = c.source?.profiles ?? [];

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
              <button key={s.id} type="button" className={cx('srow need', s.parent !== undefined && 'worker')} onClick={() => c.go({ kind: 'session', id: s.id })}>
                <span className="nm">{s.name}</span><Status state={s.state} waitLabel="ждёт" />
                {c.live && s.harness && s.harness !== 'claude' && <span className="evm" data-harness={s.harness}>{harnessLabel(s.harness, c.source?.harnesses ?? [])}</span>}<span className="tm">{timeLabel(s.time)}</span>
                {/* воркер, ждущий разрешения (ЭП-2) — второй строкой «сабагент · родитель», как в бете (строка становится двухстрочной) */}
                {s.parent !== undefined && <span className="evm subof" data-live="worker-of" data-worker-of={s.parent}>сабагент · {parentName(c.sessions, s)}</span>}
              </button>
            ))}
            {groups.map(({ project, sessions, workers }) => (
              <div key={project.id} data-project-group={project.id}>
                <div className="proj"><Icon n="folder" />{project.name}<span className="n">{sessions.length}</span></div>
                {sessions.map((s) => (
                  <Fragment key={s.id}>
                    <button type="button" className={cx('srow', s.id === c.active?.id && 'on')} aria-current={s.id === c.active?.id ? 'true' : undefined}
                      title={`${s.name} · ${s.model}`} onClick={() => c.go({ kind: 'session', id: s.id })}>
                      <span className="nm">{s.name}</span><Status state={s.state} waitLabel="разрешить" /><span className="evm" data-harness={c.live && s.harness ? s.harness : undefined}>{c.live ? `${harnessLabel(s.harness, c.source?.harnesses ?? [])}${s.harness && s.harness !== 'claude' ? ' · ' : ''}${s.model}` : s.env === 'vps' ? 'VPS' : 'здесь'}</span><span className="tm">{timeLabel(s.time)}</span>
                    </button>
                    {/* воркеры делегирования (ЭП-2): вложенной строкой под родителем — отступ, имя, бейдж аккаунта */}
                    {(workers.get(s.id) ?? []).map((w) => (
                      <button key={w.id} type="button" className={cx('srow sub', w.id === c.active?.id && 'on')} aria-current={w.id === c.active?.id ? 'true' : undefined} data-live="worker" data-worker-of={s.id}
                        title={`${w.name} · воркер · ${w.model}`} onClick={() => c.go({ kind: 'session', id: w.id })}>
                        <span className="nm">{w.name}</span>
                        {workerAccount(w, profiles) !== null && <span className="badge" data-live="worker-account" title="аккаунт воркера">{workerAccount(w, profiles)}</span>}
                        <span className="sp"></span><Status state={w.state} waitLabel="разрешить" /><span className="tm">{timeLabel(w.time)}</span>
                      </button>
                    ))}
                  </Fragment>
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
            {/* живой режим, сессий нет: пока хаб не ответил — «загружаются», без связи — так и скажем, иначе — как заводить первую */}
            {c.live && c.sessions.length === 0 && (
              <div className="srow dim" style={{ cursor: 'default' }} data-live={c.source?.access === 'connecting' ? 'no-sessions-loading' : c.source?.access === 'offline' ? 'no-sessions-offline' : 'no-sessions'}>
                {c.source?.access === 'connecting' ? 'Сессии загружаются…' : c.source?.access === 'offline' ? 'Нет связи с сервером — сессии появятся, когда она вернётся' : 'Сессий пока нет — «Новая сессия» заведёт первую'}
              </div>
            )}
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
