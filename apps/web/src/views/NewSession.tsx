// Новая сессия — пустое состояние (кадр 3): слева карточка сред, в центре проект и композер, под проектом —
// список проектов. Реплика в композере заводит сессию в выбранном проекте и среде.
// Живой режим: проект — из списка хаба (cmd:project.list / event:projects) или «Без проекта»; проектов нет —
// подсказка со ссылкой на «Проекты»; без проекта папку можно задать полем (иначе решает хаб).
import { useRef, useState, type ReactNode } from 'react';
import type { Env } from '../data/types';
import { PROJECTS, SESSIONS } from '../data/sessions';
import { accessText, serverLabel } from '../lib/liveUi';
import { rightsLabel } from '../lib/access';
import { byEnv } from '../lib/sessions';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon } from '../components/Icon';
import { Composer } from '../components/Composer';
import { Toast } from '../components/Toast';
import { useDismiss } from '../components/Menu';
import { AnchoredMenu, MenuItem, MenuHead, MenuSep } from '../components/Menu';

const plural = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'сессия' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'сессии' : 'сессий'}`;

/** Живой режим: карточка сервера — настоящий адрес, состояние входа, сессии и своё устройство; никаких подставных сред. */
function ServerCard() {
  const c = useConsole();
  const host = serverLabel();
  const access = c.source?.access ?? 'connecting';
  return (
    <div className="ecard" data-live="server">
      <div className="t">Сервер</div>
      <div className="row"><Icon n="server" /><span className="mono">{host}</span><span className="r">{plural(c.sessions.length)}</span></div>
      <div style={{ marginTop: 10, fontSize: 13 }}>{accessText(access)}{c.source?.device ? ` · вошли как «${c.source.device.name}» (${rightsLabel(c.source.device.rights)})` : ''}</div>
      <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>Проект — папка на сервере: сессия в нём получит её и дефолты проекта; без проекта — папку решит хаб.</div>
    </div>
  );
}

function EnvCard() {
  const c = useConsole();
  if (c.live) return <ServerCard />;
  const here = byEnv(c.sessions, 'here').length;
  const vps = byEnv(c.sessions, 'vps').length;
  const row = (env: Env, icon: 'laptop' | 'server', title: string, n: number): ReactNode => (
    <>
      <div className="row"><Icon n={icon} />{title}<span className="r">{plural(n)}</span></div>
    </>
  );
  const bar = (pct: string): ReactNode => <div className="bar"><i style={{ width: pct }}></i></div>;
  return (
    <div className="ecard">
      <div className="t">Среды</div>
      {'Обновлено только что · обе на связи'}
      {row('here', 'laptop', 'Здесь · ноутбук', here)}{bar('18%')}
      {row('vps', 'server', 'VPS · velohost', vps)}{bar('42%')}
      <div style={{ marginTop: 10, fontSize: 13 }}>{'Синк проектов в порядке · последний снапшот 14:03'}</div>
    </div>
  );
}

/** Список проектов для новой сессии: проекты хаба (с числом сессий), «Без проекта», ссылка на раздел «Проекты». */
export function ProjectMenu({ projects, current, sessions, onPick, onSettings }: {
  projects: ReadonlyArray<{ id: string; name: string }>;
  current: string | null;
  sessions: ReadonlyArray<{ project: string | null; urgent?: boolean }>;
  onPick: (id: string | null) => void;
  onSettings: () => void;
}) {
  return (
    <>
      <MenuHead>Проект новой сессии</MenuHead>
      {projects.map((p) => {
        const n = sessions.filter((s) => s.project === p.id && !s.urgent).length;
        return (
          <MenuItem key={p.id} icon="folder" hot={p.id === current} right={plural(n)} onSelect={() => onPick(p.id)}>{p.name}</MenuItem>
        );
      })}
      <MenuSep />
      <MenuItem icon="dash" hot={current === null} onSelect={() => onPick(null)}>Без проекта</MenuItem>
      <MenuItem icon="set" onSelect={onSettings}>Проекты в настройках…</MenuItem>
    </>
  );
}

/**
 * Живой режим: проект новой сессии — пикер с проектами хаба и «Без проекта»; проектов нет — подсказка со ссылкой
 * на раздел «Проекты». Выбранный проект — папка сессии (и дефолты) у хаба; без проекта — поле папки, как раньше.
 */
export function LiveProjectPick() {
  const c = useConsole();
  const projects = c.source?.projects ?? [];
  const [open, setOpen] = useState(false);
  const pick = useRef<HTMLButtonElement>(null);
  const name = projects.find((p) => p.id === c.liveProject)?.name;
  const path = projects.find((p) => p.id === c.liveProject)?.path;
  if (projects.length === 0) {
    return (
      <p className="live-project none dim" data-live="project" data-count="0">
        Проектов на сервере нет — <button type="button" className="lnk" data-live="projects-link" onClick={() => c.go({ kind: 'settings', section: 'projects' })}>добавить в «Проекты»</button>; сессия заведётся без проекта
      </p>
    );
  }
  return (
    <div className="live-project" data-live="project" data-count={projects.length} data-project={c.liveProject ?? ''}>
      <button ref={pick} type="button" className="pick" aria-haspopup="listbox" aria-expanded={open} aria-label="Проект новой сессии" onClick={() => setOpen((v) => !v)}>
        <Icon n="folder" />{name ?? 'Без проекта'} <Icon n="d" />
      </button>
      {path && <div className="dim live-project-path" title={path}>{path}</div>}
      {open && pick.current && (
        <AnchoredMenu anchor={pick.current} align="center" onClose={() => setOpen(false)} role="listbox" aria-label="Проект новой сессии" width={300}>
          <ProjectMenu projects={projects} current={c.liveProject} sessions={c.sessions} onPick={(id) => { c.setLiveProject(id); setOpen(false); }} onSettings={() => { setOpen(false); c.go({ kind: 'settings', section: 'projects' }); }} />
        </AnchoredMenu>
      )}
    </div>
  );
}

export function NewSession() {
  const c = useConsole();
  const [open, setOpen] = useState(true);
  const pop = useRef<HTMLDivElement>(null);
  const pick = useRef<HTMLButtonElement>(null);
  useDismiss(pop, () => setOpen(false), pick);
  const project = PROJECTS.find((p) => p.id === c.draft.project);
  return (
    <section className="chat">
      <header className="mhead">
        <span className="sp"></span>
        {!c.live && <button type="button" className="gbtn lite">{c.mode === 'normal' ? 'Normal' : c.mode === 'auto' ? 'Авто' : c.mode === 'accept' ? 'Правки' : 'План'} <Icon n="d" /></button>}
        {!c.live && <button type="button" className="gbtn ic on" title="Колонка карточек" aria-label="Колонка карточек" aria-pressed="true"><Icon n="panel" /></button>}
        <button type="button" className="gbtn ic" title="Развернуть" aria-label="Развернуть"><Icon n="max" /></button>
      </header>
      <div className="feed emptyhost">
        <div className="empty">
          <EnvCard />
          <div className="logo" data-low>P</div>
          <h1>Новая сессия</h1>
          {c.live ? (<>
            <LiveProjectPick />
            {/* без проекта папку можно назвать; с проектом её подставит хаб */}
            {c.liveProject === null && (
              <label className="live-cwd">
                <span className="dim">Папка на сервере для новой сессии</span>
                <input className="mono" value={c.draftCwd} onChange={(e) => c.setDraftCwd(e.target.value)} placeholder="пусто — решит сервер" spellCheck={false} aria-label="Папка на сервере" />
              </label>
            )}
          </>) : (<>
          <button ref={pick} type="button" className="pick" aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{project?.name ?? 'проект'} <Icon n="d" /></button>
          {open && (
            <div className="pop ppop" ref={pop} role="listbox" aria-label="Проект">
              {PROJECTS.map((p) => (
                <button key={p.id} type="button" className={cx('mi', p.id === c.draft.project && 'hot')} role="option" aria-selected={p.id === c.draft.project}
                  onClick={() => { c.setDraft({ project: p.id }); setOpen(false); }}>
                  <Icon n="folder" /><b>{p.name}</b><span className="r">{p.remote ? `github · ${SESSIONS.filter((s) => s.project === p.id && !s.urgent).length}` : 'без git'}</span>
                </button>
              ))}
              <div className="msep"></div>
              <button type="button" className="mi" onClick={() => setOpen(false)}><Icon n="plus" /><b>Другой проект…</b></button>
            </div>
          )}</>) }
        </div>
      </div>
      <Composer mode="draft" />
      <Toast />
    </section>
  );
}
