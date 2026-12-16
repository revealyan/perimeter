// Новая сессия — пустое состояние (кадр 3): слева карточка сред, в центре проект и композер, под проектом —
// список проектов. Реплика в композере заводит сессию в выбранном проекте и среде.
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
      <div className="dim" style={{ fontSize: 12, marginTop: 6 }}>Проекты и среды хаб пока не отдаёт — сессии заведутся в папке ниже.</div>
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
          {c.live ? (
            <label className="live-cwd">
              <span className="dim">Папка на сервере для новой сессии</span>
              <input className="mono" value={c.draftCwd} onChange={(e) => c.setDraftCwd(e.target.value)} placeholder="пусто — решит сервер" spellCheck={false} aria-label="Папка на сервере" />
            </label>
          ) : (<>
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
