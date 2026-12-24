// Шапка сессии: название, проект, статус, справа — режим доступа, колонка карточек, «развернуть»; в живом режиме —
// режим детализации ленты Normal / Thinking / Verbose (Э3-5, запоминается), удалить и «…» (перенос на другой сервер,
// Э2-7: цель — из сред, переданных приложением; право admin, возможность хоста); колонка карточек в живом режиме
// открыта по умолчанию (Э3-1: «Изменения» и «Приложение» на данных хоста); воркер делегирования (ЭП-2, 24.12 — явно) —
// «субагент родителя <имя> →» кнопкой в сессию родителя.
import { useRef, useState } from 'react';
import type { Mode } from '../data/types';
import { FEED_LEVELS } from '../lib/feedMode';
import type { FeedLevel } from '../data/types';
import { PROJECTS } from '../data/sessions';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon } from './Icon';
import { AnchoredMenu, MenuHead, MenuItem, MenuSep } from './Menu';
import { TransferDialog } from './TransferDialog';
import { TRANSFER_FEATURE } from '../lib/transfer';
import { harnessLabel } from '../lib/liveUi';

const MODES: Array<[Mode, string]> = [['normal', 'Normal'], ['auto', 'Авто'], ['accept', 'Принимать правки'], ['plan', 'План']];

/** Можно ли предложить перенос: живой режим, цели от приложения, право admin и возможность хоста session.transfer. */
export function canTransfer(c: { live: boolean; targets: readonly unknown[]; source: { can(r: 'admin'): boolean; features: readonly string[] } | null }): boolean {
  return c.live && c.targets.length > 0 && c.source !== null && c.source.can('admin') && c.source.features.includes(TRANSFER_FEATURE);
}

export function SessionHeader() {
  const c = useConsole();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [transfer, setTransfer] = useState(false);
  const mode = MODES.find(([id]) => id === c.mode)?.[1] ?? 'Normal';
  // живой режим: режим доступа хаб не переключает — его место занимает режим детализации ленты
  const levelRef = useRef<HTMLButtonElement>(null);
  const [levelOpen, setLevelOpen] = useState(false);
  const levelLabel = FEED_LEVELS.find(([id]) => id === c.prefs.feedLevel)?.[1] ?? 'Normal';
  // живой режим: имя проекта — из списка хаба (у сводки только id)
  const project = (c.live && c.source ? c.source.projects : PROJECTS).find((p) => p.id === c.active?.project)?.name;
  const cardsOn = c.view.kind === 'session' ? (c.cardsOn[c.view.id] ?? c.live) : false;
  const active = c.active;
  const transferable = active !== null && canTransfer(c);
  // перенос удался: сессия здесь — в архиве; открыта первая живая или «новая сессия»
  const afterTransfer = (): void => {
    setTransfer(false);
    const next = c.source?.sessions.find((s) => s.archived !== true && s.id !== active?.id);
    c.go(next ? { kind: 'session', id: next.id } : { kind: 'new' });
  };
  return (
    <header className="mhead">
      <span className="ttl">{active?.name ?? 'Новая сессия'}</span>
      {project && <button type="button" className="pick">{project} <Icon n="d" s /></button>}
      {/* воркер делегирования (ЭП-2, 24.12 — явно): «субагент родителя <имя> →» — кнопка в ленту родителя; родителя нет в списке — «родитель скрыт» */}
      {active?.parent !== undefined && (
        <button type="button" className="pick worker-of" data-live="worker-of" data-worker-of={active.parent} title="Сессию завёл родитель инструментом delegate_to_agent — открыть его ленту" onClick={() => c.go({ kind: 'session', id: active.parent! })}>
          <Icon n="branch" s />субагент родителя {c.sessions.find((s) => s.id === active.parent)?.name ?? 'родитель скрыт'} <Icon n="arrow" s />
        </button>
      )}
      {/* харнес (Э3-6): сессия не на Claude — пометка в шапке (кто крутит) */}
      {active?.harness && active.harness !== 'claude' && <span className="pick harness-tag" data-live="harness" data-harness={active.harness} title={`Сессию крутит ${harnessLabel(active.harness, c.source?.harnesses ?? [])} — модели, режимы и разрешения его`}><Icon n="bot" s />{harnessLabel(active.harness, c.source?.harnesses ?? [])}</span>}
      {active?.state === 'run' && <span className="st"><i className="dot"></i>работает</span>}
      {active?.state === 'wait' && <span className="st w"><i className="dot"></i>ждёт разрешения</span>}
      <span className="sp"></span>
      {c.live && (
        <>
          <button ref={levelRef} type="button" className="gbtn lite" aria-haspopup="menu" aria-expanded={levelOpen} data-live="feed-level" title="Режим ленты: Normal — размышление строкой и шаги группой; Thinking — с размышлениями; Verbose — всё, включая служебное" onClick={() => setLevelOpen((v) => !v)}>{levelLabel} <Icon n="d" /></button>
          {levelOpen && levelRef.current && (
            <AnchoredMenu anchor={levelRef.current} onClose={() => setLevelOpen(false)} align="right" width={340} aria-label="Режим ленты">
              <MenuHead>Режим ленты</MenuHead>
              {FEED_LEVELS.map(([id, label]) => (
                <MenuItem key={id} hot={id === c.prefs.feedLevel} onSelect={() => { c.setPrefs({ feedLevel: id as FeedLevel }); setLevelOpen(false); }}>{label}</MenuItem>
              ))}
              <MenuSep />
              <MenuHead>Normal — шаги группой, правки свёрнуты, размышление строкой<br />Thinking — с текстом размышлений<br />Verbose — всё, включая служебное</MenuHead>
            </AnchoredMenu>
          )}
        </>
      )}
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
      <button type="button" className={cx('gbtn ic', cardsOn && 'on')} title="Колонка карточек" aria-label="Колонка карточек" aria-pressed={cardsOn} onClick={c.toggleCards}>
        <Icon n="panel" />
      </button>
      {/* живой режим: сессию на сервере можно удалить (работающую хаб не отдаст — откажет) */}
      {c.live && active && (
        <button type="button" className="gbtn ic" title="Удалить сессию" aria-label="Удалить сессию" data-live="delete-session"
          onClick={() => { if (window.confirm(`Удалить сессию «${active.name}»? Переписка и журнал уйдут с сервера.`)) c.deleteSession(active.id); }}><Icon n="trash" /></button>
      )}
      {/* живой режим: «…» — перенос на другой сервер, когда приложением переданы цели и есть право (Э2-7); телефону целей не передают */}
      {c.live && transferable && (
        <button ref={moreRef} type="button" className="gbtn ic" title="Действия с сессией" aria-label="Действия с сессией" aria-haspopup="menu" aria-expanded={more} data-live="session-menu"
          onClick={() => setMore((v) => !v)}><Icon n="more" /></button>
      )}
      {more && moreRef.current && active && (
        <AnchoredMenu anchor={moreRef.current} onClose={() => setMore(false)} align="right" width={340} aria-label="Действия с сессией">
          <MenuHead>{active.name}</MenuHead>
          <MenuItem icon="server" onSelect={() => { setMore(false); setTransfer(true); }}>Перенести на другой сервер…</MenuItem>
        </AnchoredMenu>
      )}
      {transfer && active && c.source && (
        <TransferDialog session={active} onClose={() => setTransfer(false)} onDone={afterTransfer} />
      )}
      <button type="button" className="gbtn ic" title="Развернуть" aria-label="Развернуть"><Icon n="max" /></button>
    </header>
  );
}
