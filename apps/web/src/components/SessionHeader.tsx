// Шапка сессии: название, проект, статус, справа — режим доступа, колонка карточек, «развернуть».
import { useRef, useState } from 'react';
import type { Mode } from '../data/types';
import { PROJECTS } from '../data/sessions';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon } from './Icon';
import { AnchoredMenu, MenuHead, MenuItem, MenuSep } from './Menu';

const MODES: Array<[Mode, string]> = [['normal', 'Normal'], ['auto', 'Авто'], ['accept', 'Принимать правки'], ['plan', 'План']];

export function SessionHeader() {
  const c = useConsole();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const mode = MODES.find(([id]) => id === c.mode)?.[1] ?? 'Normal';
  // живой режим: имя проекта — из списка хаба (у сводки только id)
  const project = (c.live && c.source ? c.source.projects : PROJECTS).find((p) => p.id === c.active?.project)?.name;
  const cardsOn = c.view.kind === 'session' ? c.cardsOn[c.view.id] : false;
  const active = c.active;
  return (
    <header className="mhead">
      <span className="ttl">{active?.name ?? 'Новая сессия'}</span>
      {project && <button type="button" className="pick">{project} <Icon n="d" s /></button>}
      {active?.state === 'run' && <span className="st"><i className="dot"></i>работает</span>}
      {active?.state === 'wait' && <span className="st w"><i className="dot"></i>ждёт разрешения</span>}
      <span className="sp"></span>
      {/* живой режим: режим доступа хаб не переключает, колонки карточек (данные хаб не отдаёт) нет — кнопок не показываем */}
      {!c.live && <button ref={ref} type="button" className="gbtn lite" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>{mode} <Icon n="d" /></button>}
      {!c.live && open && ref.current && (
        <AnchoredMenu anchor={ref.current} onClose={() => setOpen(false)} align="right" width={300} aria-label="Режим доступа">
          <MenuHead>Режим сессии</MenuHead>
          {MODES.map(([id, label]) => (
            <MenuItem key={id} hot={id === c.mode} onSelect={() => { c.setPick({ mode: id }); setOpen(false); }}>{label}</MenuItem>
          ))}
          <MenuSep />
          <MenuHead>Для новой сессии — из настроек аккаунта</MenuHead>
        </AnchoredMenu>
      )}
      {!c.live && <button type="button" className={cx('gbtn ic', cardsOn && 'on')} title="Колонка карточек" aria-label="Колонка карточек" aria-pressed={cardsOn} onClick={c.toggleCards}>
        <Icon n="panel" />
      </button>}
      {/* живой режим: сессию на сервере можно удалить (работающую хаб не отдаст — откажет) */}
      {c.live && active && (
        <button type="button" className="gbtn ic" title="Удалить сессию" aria-label="Удалить сессию" data-live="delete-session"
          onClick={() => { if (window.confirm(`Удалить сессию «${active.name}»? Переписка и журнал уйдут с сервера.`)) c.deleteSession(active.id); }}><Icon n="trash" /></button>
      )}
      <button type="button" className="gbtn ic" title="Развернуть" aria-label="Развернуть"><Icon n="max" /></button>
    </header>
  );
}
