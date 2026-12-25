// Сайдбар: вверху — среда приложения («Этот компьютер ▾»: список сред окна, 25.12 — шапки окна нет, выбор здесь),
// разделы, фильтр по средам, сессии по проектам, внизу — настройки. В настройках список сессий
// сменяется разделами настроек (кадры 5, 6, 10–13). Живой режим: группы — по projectId сводок хаба, имена — из
// списка проектов хаба (cmd:project.list / event:projects); «Без проекта» — последней. Делегирование (ЭП-2):
// воркер — вложенной строкой под родителем с бейджем аккаунта, в счётчике группы не считается; воркер, ждущий
// разрешения, — в «Ждут тебя» с пометкой «субагент · родитель». Свёртка воркеров (24.12, владелец: родитель и 12
// воркеров под ним): по умолчанию свёрнуты — строка родителя со счётчиком «+N» и шевроном слева от имени; развёрнуты,
// когда активна дочерняя или активный родитель с немногими детьми; выбор шевроном помнится по id родителя; новые
// воркеры при свёрнутом растят счётчик, строка помечается «⟳ N»; строка воркера — компактный бейдж «◆ аккаунт» (ромб +
// акцент; полная формулировка «субагент · аккаунт» — в подсказке, карточке «Ждут тебя» и шапке воркера).
import { Fragment, useRef, useState, type ReactNode } from 'react';
import type { Nav, SessionRow } from '../data/types';
import { PROJECTS, timeLabel } from '../data/sessions';
import { sidebarProjects } from '../lib/projects';
import { harnessLabel, visibleSections } from '../lib/liveUi';
import { bridgeInfo } from '../lib/bridge';
import type { PultEnv } from '../lib/url';
import { cx } from '../lib/cx';
import { navOf } from '../lib/url';
import { archivedSessions, envCounts, loadParentsOpen, parentName, parentOpen, saveParentsOpen, sidebarGroups, subagentBadge, subagentLabel, urgentSessions, withParentOpen, workingCount } from '../lib/sessions';
import { useConsole } from '../app/Console';
import { Icon, type IconName } from './Icon';
import { AnchoredMenu, MenuHead, MenuItem } from './Menu';

const NAV: Array<{ id: Nav; icon: IconName; label: string; badge?: number }> = [
  { id: 'new', icon: 'edit', label: 'Новая сессия' },
  { id: 'tasks', icon: 'tasks', label: 'Задачи' },
  { id: 'kb', icon: 'kb', label: 'База знаний' },
  { id: 'search', icon: 'search', label: 'Поиск' },
];

/** Подпись среды в списке: только то, что объясняет разницу, — «· v2» у сервера v2; «без портов — старый интерфейс» — у заблокированной (серым). */
export function envNote(e: PultEnv): string | null {
  if (e.blocked) return 'без портов — старый интерфейс';
  if (e.product === 'v2' && !e.local) return 'v2';
  return null;
}

/** Иконка среды: «этот компьютер» — ноутбук, сервер — сервер. */
export const envIcon = (e: PultEnv): IconName => (e.local ? 'laptop' : 'server');

/**
 * Среда приложения — вверху сайдбара (на месте ветки/сервера кадров «Стекла»): «Этот компьютер ▾» открывает список сред
 * окна; выбор — мостом perimeter:env.switch, окно меняет активную среду (пульт той среды открывается вместо этого).
 * Сервер «без портов» (остался в старом интерфейсе) — серым с подсказкой, не выбирается. Список — от окна (адрес страницы
 * и событие моста); пуст (телефон, стенд) — строки нет.
 */
export function EnvPick({ envs, current }: { envs: readonly PultEnv[]; current: string | null }) {
  const c = useConsole();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  if (envs.length === 0) return null;
  const cur = envs.find((e) => e.id === current) ?? envs.find((e) => e.name === c.env) ?? null;
  return (
    <div className="senv" data-live="env-pick" data-env={cur?.id ?? ''}>
      <button ref={ref} type="button" className={cx('senv-btn', open && 'on')} aria-haspopup="menu" aria-expanded={open} aria-label={`Среда: ${cur?.name ?? 'неизвестна'}`} title="Среда приложения — какой компьютер или сервер открыт" onClick={() => setOpen((v) => !v)}>
        <Icon n={cur ? envIcon(cur) : 'server'} /><span className="pick-nm">{cur?.name ?? 'Среда'}</span> <Icon n="d" s />
      </button>
      {open && ref.current && (
        <AnchoredMenu anchor={ref.current} placement="bottom" width={300} onClose={() => setOpen(false)} aria-label="Среда приложения">
          <MenuHead>Компьютер или сервер, который открыт в окне</MenuHead>
          {envs.map((e) => {
            const note = envNote(e);
            // «без портов» — второй строкой (длинно для правого поля), «v2» — меткой справа
            const blocked = e.blocked === true;
            return <MenuItem key={e.id} icon={envIcon(e)} hot={e.id === cur?.id} right={blocked ? undefined : (note ?? undefined)} disabled={blocked} title={blocked ? 'Транспорт «без портов» — новый интерфейс ему недоступен; включите «порт» в настройках сервера' : undefined}
              onSelect={() => { setOpen(false); if (e.id !== cur?.id) c.switchEnv(e.id); }}>{e.name}{blocked && note && <span className="menu-hint">{note}</span>}</MenuItem>;
          })}
        </AnchoredMenu>
      )}
    </div>
  );
}

/** Бейдж аккаунта воркера (ЭП-2): имя профиля → displayName профиля хаба; профилей хаб не отдал — имя как есть; профиля нет — нечего показывать. */
export function workerAccount(s: Pick<SessionRow, 'profileId'>, profiles: ReadonlyArray<{ name: string; displayName?: string }>): string | null {
  if (!s.profileId) return null;
  return profiles.find((p) => p.name === s.profileId)?.displayName ?? s.profileId;
}

/**
 * Шеврон свёртки воркеров — только у родителя с воркерами, в пустом левом поле строки (имя не сдвигается): клик по нему
 * не выбирает строку (stopPropagation), выбор помнится по id родителя. Строка — <button>, поэтому шеврон — span с ролью
 * (вкладкой не доступен: свёртку переключают мышью, строка и так доступна).
 */
function Fold({ count, working, open, toggle }: { count: number; working: number; open: boolean; toggle: () => void }): ReactNode {
  if (count === 0) return null;
  return (
    <span
      className="fold"
      role="button"
      data-live="fold"
      aria-expanded={open}
      aria-label={open ? `Свернуть воркеров (${count})` : `Развернуть воркеров (${count})`}
      title={open ? 'Свернуть воркеров' : `Воркеров: ${count}${working > 0 ? ` · работают ${working}` : ''} — развернуть`}
      onClick={(e) => { e.stopPropagation(); toggle(); }}
    >
      <Icon n={open ? 'd' : 'r'} s />
    </span>
  );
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
  // свёрнутость воркеров под родителем: выбор человека (шеврон) помнится по id родителя; без выбора — умолчание parentOpen
  const [parentsOpen, setParentsOpen] = useState<Record<string, boolean>>(() => loadParentsOpen(localStorage));
  const toggleParent = (id: string, open: boolean): void => {
    const next = withParentOpen(parentsOpen, id, open);
    setParentsOpen(next);
    saveParentsOpen(localStorage, next);
  };
  const kidsOpen = (id: string, kids: SessionRow[]): boolean => parentOpen({ saved: parentsOpen[id], childActive: kids.some((w) => w.id === c.active?.id), parentActive: c.active?.id === id, children: kids.length });

  const chip = (k: 'all' | 'here' | 'vps', label: string, dot?: boolean): ReactNode => (
    <button key={k} type="button" className={cx('chip', c.filter === k && 'on')} onClick={() => c.setFilter(k)} aria-pressed={c.filter === k}>
      {dot && <i className="dot"></i>}{label}
    </button>
  );
  // какая среда открыта: id из адреса страницы (bridge=1&conn=<id> | bridge=local&conn=local); списка нет — строки нет
  const envs = c.envs;
  const currentEnv = envs.length > 0 ? (bridgeInfo() as { conn?: string } | null)?.conn ?? null : null;

  return (
    <aside className={cx('side', envs.length > 0 && 'has-env')}>
      <button type="button" className="stg" aria-label="Скрыть сайдбар" title="Скрыть сайдбар (Ctrl+B)" onClick={onHide}><Icon n="panel" /></button>
      <EnvPick envs={envs} current={currentEnv} />
      <nav className="snav" aria-label="Разделы">
        {NAV.map(({ id, icon, label, badge }) => (
          <button key={id} type="button" className={cx('sni', nav === id && 'on')} aria-current={nav === id ? 'page' : undefined} onClick={() => c.go({ kind: id })}>
            <Icon n={icon} />{label}{id === 'tasks' && taskCount > 0 && <><span className="sp"></span><span className="pill n">{taskCount}</span></>}
          </button>
        ))}
      </nav>
      <div className="sdiv"></div>
      {settings ? (
        <nav className="snav snav-sections" style={{ paddingTop: 2 }} aria-label="Разделы настроек">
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
                {/* воркер, ждущий разрешения (ЭП-2) — второй строкой «субагент · аккаунт · родитель», как в бете (строка становится двухстрочной) */}
                {s.parent !== undefined && <span className="evm subof" data-live="worker-of" data-worker-of={s.parent}>{subagentLabel(workerAccount(s, profiles))} · {parentName(c.sessions, s)}</span>}
              </button>
            ))}
            {groups.map(({ project, sessions, workers }) => (
              <div key={project.id} data-project-group={project.id}>
                <div className="proj"><Icon n="folder" />{project.name}<span className="n">{sessions.length}</span></div>
                {sessions.map((s) => {
                  // воркеры делегирования (ЭП-2) под родителем: свёрнуты (счётчик «+N», шеврон), пока их не развернут или не откроют дочь
                  const kids = workers.get(s.id) ?? [];
                  const open = kids.length > 0 && kidsOpen(s.id, kids);
                  const working = workingCount(kids);
                  return (
                  <Fragment key={s.id}>
                    <button type="button" className={cx('srow', s.id === c.active?.id && 'on', kids.length > 0 && 'parent')} aria-current={s.id === c.active?.id ? 'true' : undefined}
                      aria-expanded={kids.length > 0 ? open : undefined} data-kids={kids.length > 0 ? kids.length : undefined} data-kids-open={kids.length > 0 ? String(open) : undefined}
                      title={`${s.name} · ${s.model}${kids.length > 0 ? ` · воркеров: ${kids.length}` : ''}`} onClick={() => c.go({ kind: 'session', id: s.id })}>
                      <Fold count={kids.length} working={working} open={open} toggle={() => toggleParent(s.id, !open)} />
                      <span className="nm">{s.name}</span>
                      {kids.length > 0 && !open && <span className="badge kids" data-live="kids" data-count={kids.length} title={`Воркеров: ${kids.length}`}>+{kids.length}</span>}
                      {kids.length > 0 && !open && working > 0 && <span className="badge kids-working" data-live="kids-working" title={`Дети работают: ${working} из ${kids.length}`}>⟳ {working}</span>}
                      <Status state={s.state} waitLabel="разрешить" /><span className="evm" data-harness={c.live && s.harness ? s.harness : undefined}>{c.live ? `${harnessLabel(s.harness, c.source?.harnesses ?? [])}${s.harness && s.harness !== 'claude' ? ' · ' : ''}${s.model}` : s.env === 'vps' ? 'VPS' : 'здесь'}</span><span className="tm">{timeLabel(s.time)}</span>
                    </button>
                    {/* развёрнутые воркеры: вложенной строкой — отступ, имя, бейдж «◆ аккаунт» */}
                    {open && kids.map((w) => (
                      <button key={w.id} type="button" className={cx('srow sub', w.id === c.active?.id && 'on')} aria-current={w.id === c.active?.id ? 'true' : undefined} data-live="worker" data-worker-of={s.id}
                        title={`${w.name} · субагент родителя ${s.name} · ${w.model}`} onClick={() => c.go({ kind: 'session', id: w.id })}>
                        <span className="nm">{w.name}</span>
                        <span className="badge subagent" data-live="worker-account" data-account={workerAccount(w, profiles) ?? undefined} title={`${subagentLabel(workerAccount(w, profiles))} — воркер родителя «${s.name}»`}>{subagentBadge(workerAccount(w, profiles))}</span>
                        <span className="sp"></span><Status state={w.state} waitLabel="разрешить" /><span className="tm">{timeLabel(w.time)}</span>
                      </button>
                    ))}
                  </Fragment>
                  );
                })}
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
