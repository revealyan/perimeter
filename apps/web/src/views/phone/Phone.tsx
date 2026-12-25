// Телефон · PWA (до 640px): та же раскладка, что кадры М1–М3 — сессии, лента с разрешением, задачи, «Ещё».
// Внизу — стеклянные вкладки; колонки карточек и кольца контекста нет. ?chrome=1 — рамка с «островком» и строкой
// состояния, как на кадрах (для сверки), в настоящем PWA её нет.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { FeedItem } from '../../data/types';
import { SEARCH_DOCS, SECTIONS, kbPagesAfter, type SectionId } from '../../data/mock';
import { PROJECTS, timeLabel } from '../../data/sessions';
import { archivedSessions, byEnv, envCounts, parentName, sidebarGroups, urgentSessions } from '../../lib/sessions';
import { accountLabel, canStop, phaseLabel, workerResultTitle } from '../../lib/delegate';
import { workerAccount } from '../../components/Sidebar';
import { sidebarProjects } from '../../lib/projects';
import { LIVE_EMPTY, accessText, harnessChoices, HARNESS_FEATURE, harnessLabel, modelChoices, serverLabel, visibleSections } from '../../lib/liveUi';
import { ago, rightsLabel } from '../../lib/access';
import { LiveEmpty } from '../../components/LiveEmpty';
import { groupHits, searchDocs, toggleKind, LIVE_GROUPS, LIVE_KINDS, SEARCH_LIMIT_MAX, SEARCH_PAGE } from '../../lib/search';
import { tookText, useLiveSearch } from '../../lib/liveSearch';
import { scrollToItem } from '../../lib/jump';
import { progressText } from '../../lib/sessionTasks';
import { cx } from '../../lib/cx';
import { useConsole, useFeed, type ItemJump } from '../../app/Console';
import { PhoneProvider } from '../../app/layout';
import { tasksSubtitle, TasksPhoneView, useSessionPlan } from '../../components/LiveTasksCard';
import { useStickyBottom } from '../../components/Feed';
import { GROUP_ICON, LiveHitRow } from '../SearchPage';
import type { SearchHit as HubHit } from '@perimeter/protocol';
import { Markdown } from '../../lib/markdown';
import { Icon, type IconName } from '../../components/Icon';
import { Rich } from '../../components/Rich';
import { Toast } from '../../components/Toast';
import { SettingsPage } from '../SettingsPage';

type PTab = 's' | 'f' | 't' | 'm';
const TABS: Array<{ id: PTab; icon: IconName; label: string; badge?: number }> = [
  { id: 's', icon: 'sessions', label: 'Сессии' },
  { id: 'f', icon: 'act', label: 'Лента' },
  { id: 't', icon: 'tasks', label: 'Задачи', badge: 3 },
  { id: 'm', icon: 'more', label: 'Ещё' },
];
const MODE: Record<string, string> = { normal: 'Normal', auto: 'Авто', accept: 'Правки', plan: 'План' };
const MODEL: Record<string, string> = { sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku' };
const plural = (n: number): string => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'сессия' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'сессии' : 'сессий'}`;
const dotOk = <i className="dot" style={{ background: 'var(--ok)' }}></i>;
const dotOff = <i className="dot" style={{ background: 'var(--warn)' }}></i>;

/* строка состояния — только для сверки с кадрами */
const SIG = '<svg viewBox="0 0 18 12" width="18" height="12" fill="currentColor"><rect x="0" y="7" width="3" height="5" rx="1"/><rect x="5" y="5" width="3" height="7" rx="1"/><rect x="10" y="2.5" width="3" height="9.5" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>';
const WIFI = '<svg viewBox="0 0 16 12" width="16" height="12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M1.5 4.4a9.5 9.5 0 0 1 13 0M4.5 7.6a5.5 5.5 0 0 1 7 0"/><circle cx="8" cy="10.6" r="1.2" fill="currentColor" stroke="none"/></svg>';
const BAT = '<svg viewBox="0 0 25 12" width="25" height="12"><rect x=".5" y=".5" width="21" height="11" rx="3.5" fill="none" stroke="currentColor" opacity=".45"/><rect x="2" y="2" width="15" height="8" rx="2" fill="currentColor"/><rect x="22.5" y="4" width="2" height="4" rx="1" fill="currentColor" opacity=".45"/></svg>';

function PHeader({ title, sub, right, back }: { title: string; sub?: ReactNode; right?: ReactNode; back?: () => void }) {
  // с кнопкой «назад» — компактный заголовок (кадр М2): кнопка, название и подпись, действие справа
  return (
    <div className="phead">
      {back && <button type="button" className="gbtn ic" style={{ width: 34, height: 34 }} aria-label="Назад" onClick={back}><Icon n="r" s /></button>}
      {back ? <div className="tt"><b>{title}</b>{sub && <div className="sub">{sub}</div>}</div> : <div><h1>{title}</h1>{sub && <div className="sub">{sub}</div>}</div>}
      {back ? right : <><span className="sp"></span>{right}</>}
    </div>
  );
}

function PRow({ s, on, onClick, sub }: { s: { id: string; name: string; env: string; model: string; time: string; state: string; archived?: boolean; movedTo?: string; profileId?: string }; on: boolean; onClick: () => void; sub?: boolean }) {
  const c = useConsole();
  // воркер делегирования (ЭП-2): вложенная строка под родителем с бейджем аккаунта
  const account = sub ? workerAccount(s, c.source?.profiles ?? []) : null;
  return (
    <button type="button" className={cx('prow', on && 'on', s.archived && 'archived', sub && 'sub')} aria-current={on ? 'true' : undefined} data-live={sub ? 'worker' : s.archived ? 'archived-session' : undefined} onClick={onClick}>
      <span className="nm">{s.name}</span>
      {account !== null && <span className="badge" data-live="worker-account">{account}</span>}
      {s.state === 'run' && <span className="st"><i className="dot"></i></span>}
      {s.state === 'wait' && <span className="st w"><i className="dot"></i>ждёт</span>}
      {/* переехавшая на другой сервер (Э2-7) — «→ куда» вместо модели; воркер без своей модели — только бейдж аккаунта (дубль «zai» не нужен) */}
      {!(sub && (s.model === '' || s.model === s.profileId)) && <span className="evm">{s.archived ? <><Icon n="arrow" s /> {s.movedTo ?? 'в архиве'}</> : c.live ? s.model : s.env === 'vps' ? 'VPS' : 'здесь'}</span>}<span className="tm">{timeLabel(s.time)}</span>
    </button>
  );
}

function PSessions({ onOpen, onCreate }: { onOpen: (id: string) => void; onCreate: () => void }) {
  const c = useConsole();
  const n = envCounts(c.sessions);
  // живой режим: группы — по projectId сводок, имена — из списка проектов хаба; «Без проекта» — в конце
  const groups = sidebarGroups(c.sessions, c.live && c.source ? sidebarProjects(c.source.projects) : PROJECTS, c.filter, { projectless: c.live });
  const chip = (k: 'all' | 'here' | 'vps', label: string, dot?: boolean) => (
    <button type="button" className={cx('pchip', c.filter === k && 'on')} key={k} onClick={() => c.setFilter(k)}>{dot && <i className="dot"></i>}{label}</button>
  );
  return (
    <>
      <PHeader title="Сессии" sub={<span>{c.live ? (c.source?.access === 'ready' || c.source?.access === 'local' ? dotOk : dotOff) : dotOk} {c.live ? accessText(c.source?.access ?? 'connecting') : byEnv(c.sessions, 'vps').length ? 'VPS на связи' : 'VPS не на связи'} · {plural(c.sessions.length)}</span>}
        right={<button type="button" className="btn primary" style={{ height: 34, padding: '0 14px' }} onClick={onCreate}><Icon n="plus" s />Новая</button>} />
      <div className="pbody">
        <div className="pchips">{chip('all', `Все ${n.all}`)}{!c.live && <>{chip('here', `Здесь ${n.here}`, true)}{chip('vps', `VPS ${n.vps}`, true)}</>}</div>
        <div className="plist">
          {c.live && c.sessions.length === 0 && <LiveEmpty title="Сессии" text={LIVE_EMPTY.sessions} />}
          {/* воркер, ждущий разрешения (ЭП-2), — в «Ждут тебя» с пометкой «субагент · родитель» */}
          {urgentSessions(c.sessions, c.filter).map((s) => (
            <button type="button" className="prow" style={{ paddingLeft: 10 }} key={s.id} onClick={() => onOpen(s.id)}><span className="nm">{s.name}</span>{s.parent !== undefined && <span className="evm subof" data-live="worker-of" data-worker-of={s.parent}>субагент · {parentName(c.sessions, s)}</span>}<span className="st w"><i className="dot"></i>ждёт</span><span className="tm">{timeLabel(s.time)}</span></button>
          ))}
          {groups.map(({ project, sessions, workers }) => (
            <div className="pgroup" key={project.id} data-project-group={project.id}>
              <div className="pproj"><Icon n="folder" />{project.name}<span className="n">{sessions.length}</span></div>
              {sessions.map((s) => [
                <PRow key={s.id} s={s} on={s.id === c.active?.id} onClick={() => onOpen(s.id)} />,
                ...(workers.get(s.id) ?? []).map((w) => <PRow key={w.id} s={w} on={w.id === c.active?.id} onClick={() => onOpen(w.id)} sub />),
              ])}
            </div>
          ))}
          {/* живой режим: переехавшие на другой сервер — внизу, тусклые, «→ куда» (переносить с телефона нельзя — целей нет) */}
          {c.live && archivedSessions(c.sessions, c.filter).map((s) => <PRow key={s.id} s={s} on={s.id === c.active?.id} onClick={() => onOpen(s.id)} />)}
        </div>
      </div>
    </>
  );
}

/** Живой режим, телефон: проект новой сессии — нативный выбор над композером; проектов нет — ссылка на «Проекты». */
function PProjectPick({ onProjects }: { onProjects: () => void }) {
  const c = useConsole();
  const projects = c.source?.projects ?? [];
  if (projects.length === 0) {
    return (
      <div className="pagent dim" data-live="project" data-count="0">Проектов на сервере нет — <button type="button" className="lnk" data-live="projects-link" onClick={onProjects}>добавить в «Проекты»</button>; сессия заведётся без проекта</div>
    );
  }
  const current = projects.find((p) => p.id === c.liveProject);
  return (
    <label className="live-cwd pproject" data-live="project" data-count={projects.length} data-project={c.liveProject ?? ''}>
      <span className="dim">Проект новой сессии</span>
      <select className="pick" aria-label="Проект новой сессии" value={c.liveProject ?? ''} onChange={(e) => c.setLiveProject(e.target.value || null)}>
        <option value="">Без проекта</option>
        {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
      {current && <span className="dim pproject-path">{current.path}</span>}
      <button type="button" className="lnk" onClick={onProjects}>Проекты в настройках…</button>
    </label>
  );
}

function PComposer({ mode, onSent }: { mode: 'session' | 'draft'; onSent: () => void }) {
  const c = useConsole();
  const [value, setValue] = useState('');
  // «новая сессия» на телефоне заводит сессию, а не пишет в открытую
  const send = (): void => { if (!value.trim()) return; if (mode === 'draft') c.startSession(value); else c.send(value); setValue(''); onSent(); };
  return (
    <div className="pcomp">
      <div className="pcbox">
        <textarea className="ctext" rows={1} value={value} placeholder={mode === 'draft' ? 'Начать новую сессию…' : 'Написать агенту…'} aria-label="Сообщение агенту"
          onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        <div className="pcbar">
          {/* живой режим: вложения и режим хаб не выбирает — подставные пикеры не показываем; слева настоящая модель:
              в сессии — её «аккаунт · модель», в новой — выбор из моделей аккаунта сервера */}
          {c.live ? (mode === 'session'
            ? (c.active && <span className="dim" style={{ fontSize: 12.5 }} data-harness={c.active.harness}>{c.active.harness && c.active.harness !== 'claude' ? `${harnessLabel(c.active.harness, c.source?.harnesses ?? [])} · ` : ''}{c.active.model}</span>)
            : (<>
              {/* харнес (Э3-6): Claude · codex · свои ACP-агенты — из harnesses сервера ( telephone — нативный выбор) */}
              {c.source?.features.includes(HARNESS_FEATURE) && harnessChoices(c.source.harnesses).some((h) => h.id !== 'claude') && (
                <select className="pick live-harness" aria-label="Харнес новой сессии" data-live="harness" value={c.liveHarness ?? 'claude'} onChange={(e) => c.setLiveHarness(e.target.value === 'claude' ? null : e.target.value)}>
                  {harnessChoices(c.source.harnesses).map((h) => <option key={h.id} value={h.id} disabled={!h.installed}>{h.label}{h.installed ? '' : ' — не установлен'}</option>)}
                </select>
              )}
              {modelChoices({ models: c.source?.models ?? [], defaultModel: c.source?.defaultModel, profiles: c.source?.profiles ?? [] }).length > 0 && (
                <select className="pick live-model" aria-label="Модель и аккаунт новой сессии" value={c.livePick ?? ''} onChange={(e) => c.setLivePick(e.target.value || null)}>
                  <option value="">По умолчанию</option>
                  {modelChoices({ models: c.source?.models ?? [], defaultModel: c.source?.defaultModel, profiles: c.source?.profiles ?? [] }).map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>
              )}
            </>)) : (<>
            <button type="button" className="plus" aria-label="Прикрепить"><Icon n="plus" /></button>
            <span className="pick"><Icon n="spark" />{MODEL[c.model]} <Icon n="d" /></span>
            <span className="pick"><Icon n="shield" />Авто <Icon n="d" /></span>
          </>)}
          <span className="sp"></span>
          <button type="button" className={cx('send', value.trim() && 'on')} aria-label="Отправить" disabled={!value.trim()} onClick={send}><Icon n="up" /></button>
        </div>
      </div>
    </div>
  );
}

function PFeedItem({ item, onResolve }: { item: FeedItem; onResolve: (item: Extract<FeedItem, { kind: 'permission' }>, r: 'allow' | 'deny') => void }) {
  const c = useConsole();
  // id элемента хаба — на корне записи: переход из поиска (Э3-7a) находит её в ленте телефона
  const fid = 'id' in item && item.id !== undefined ? { 'data-feed-id': item.id } : {};
  // делегирование (ЭП-2): карточка вызова — воркер, аккаунт, статус, «Открыть ленту» и «Стоп» (без права записи — подсказка)
  if (item.kind === 'delegate') {
    const live = item.phase === 'starting' || item.phase === 'running' || item.phase === 'waiting';
    return (
      <div className={cx('pdlgc', item.phase)} data-live="delegate" data-phase={item.phase} data-worker={item.workerId} {...fid}>
        <div className="ph"><Icon n="bot" s /><b>Воркер «{item.name}»</b><span className="acct">{accountLabel(item.account, c.source?.profiles ?? [])}</span><span className={cx('st', live && 'run')}><i className="dot"></i>{phaseLabel(item.phase, item.gone)}</span></div>
        <div className="task">{item.prompt.split('\n')[0]}</div>
        {item.workerId !== undefined && !item.gone && (
          <div className="pa">
            <button type="button" className="pbtn sec" data-live="delegate-open" onClick={() => c.go({ kind: 'session', id: item.workerId! })}>Открыть ленту</button>
            {canStop(item.phase) && (c.source?.can('write')
              ? <button type="button" className="pbtn sec" data-live="delegate-stop" onClick={() => c.interrupt(item.workerId!)}>Стоп</button>
              : <button type="button" className="pbtn sec" disabled title="Остановить воркера нельзя: у этого устройства нет права записи">Стоп</button>)}
          </div>
        )}
        {item.result && item.status === 'error' && <div className="dres">{item.result}</div>}
      </div>
    );
  }
  // итог воркера (ЭП-2): внутренняя реплика родителю — текст и сводка правок открыты
  if (item.kind === 'worker-result') return (
    <div className={cx('pagent pwres', item.failed && 'bad')} role="note" data-live="worker-result" {...fid}>
      <div className="ph"><span className="ttl"><Icon n="bot" s />{workerResultTitle(item)}{item.pending && <span className="dim"> · ещё работает</span>}</span>{item.workerId && <button type="button" className="lnkbtn" data-live="worker-result-open" onClick={() => c.go({ kind: 'session', id: item.workerId! })}>Открыть ленту</button>}</div>
      {item.text && <Markdown text={item.text} />}
      {!item.text && !item.changes && <div className="dim" style={{ fontSize: 13.5 }}>Без текста — ход воркера остановлен до ответа.</div>}
      {item.changes && <div className="wch"><Icon n="branch" s /><span>{item.changes.summary}</span></div>}
    </div>
  );
  if (item.kind === 'you') return (
    <div className="pme" data-status={item.status} {...fid}>
      {item.md !== undefined ? <Markdown text={item.md} /> : item.paragraphs.map((p, i) => <span key={i}><Rich parts={p} />{i < item.paragraphs.length - 1 ? ' ' : ''}</span>)}
      {(item.images ?? 0) > 0 && <span className="qtag imgs"><Icon n="img" s />{item.images}</span>}
      {item.status === 'queued' && <span className="qtag queued">в очереди</span>}
    </div>
  );
  // живые данные: размышление — только текстом (Thinking/Verbose), строку «Размышление · N с» на телефоне не показываем
  if (item.kind === 'think') return item.id === undefined ? null : <div className="pthink" {...fid}>{item.typing ? 'Размышляет…' : <Markdown text={item.md ?? ''} />}</div>;
  if (item.kind === 'handoff') return <div className="pagent dim">{'Переехала из VPS · файлы снапшотом за '}{item.snapshot}{', ветка '}<code className="inl">{item.branch}</code></div>;
  if (item.kind === 'moved') return <div className="pagent dim" role="note" data-live="moved-from">Сессия переехала из «{item.from}» — история и настройки с собой; работа продолжается здесь.</div>;
  if (item.kind === 'compact') return <div className="pagent dim pcompact" role="note" {...fid}>{item.title}{item.meta ? ` · ${item.meta}` : ''}{item.failed && item.error ? ` · ${item.error}` : ''}</div>;
  if (item.kind === 'stop') return <div className="pquiet" {...fid}>остановлено</div>;
  if (item.kind === 'error') return <div className="perr" role="alert" {...fid}>{item.text}</div>;
  if (item.kind === 'notice') return null;
  if (item.kind === 'steps') {
    return (
      <div className="psteps" {...fid}>
        <div className="sh"><Icon n="d" s />{item.title}<span className="r">{item.meta.replace(/^· /, '')}</span></div>
        {item.steps.slice(0, 2).map((s, i) => (
          <div className="pstep" key={i} data-feed-id={s.itemId}><span>{s.tool}</span><span className="o">{s.target.replace(/^.*\/(?=[^/]+$)/, '…/')}</span><span className="res">{s.res.map(([t, cls]) => (cls ? <b key={t} className={cls}>{t}</b> : t))}</span></div>
        ))}
      </div>
    );
  }
  if (item.kind === 'agent') {
    if (item.md !== undefined) return <div className="pagent" {...fid}><Markdown text={item.md} typing={item.typing} /></div>;
    return <div className="pagent" {...fid}>{item.paragraphs.map((p, i) => <span key={i}><Rich parts={p} />{item.typing && i === item.paragraphs.length - 1 && <span className="caret"></span>}{i < item.paragraphs.length - 1 ? ' ' : ''}</span>)}</div>;
  }
  if (item.kind !== 'permission') return null;
  return (
    <div className="pperm" role="alertdialog" aria-label={item.title} {...fid}>
      <div className="ph"><Icon n="warn" />{item.title}<span className="tag">{item.tag}</span><span className="when">{item.when.replace(/^ждёт /, '')}</span></div>
      <div className="cmd">{'$ '}{item.command}</div>
      <p className="why">{item.why}</p>
      <button type="button" className="pbtn" onClick={() => onResolve(item, 'allow')}>Разрешить</button>
      <button type="button" className="pbtn sec" onClick={() => onResolve(item, 'deny')}>Отклонить</button>
    </div>
  );
}

function PTasks({ onOpen }: { onOpen: (id: string) => void }) {
  const c = useConsole();
  return (
    <>
      <PHeader title="Задачи" sub={<span>{c.tasks.reduce((sum, col) => sum + col.tasks.length, 0)} открытых</span>} />
      <div className="pbody pscroll">
        {c.live && c.tasks.length === 0 && <LiveEmpty title="Задачи" text={LIVE_EMPTY.tasks} />}
        <div style={{ padding: '0 16px' }}>
          {c.tasks.map((col) => (
            <div className="psteps" key={col.id}>
              <div className="sh">{col.title}<span className="r">{col.tasks.length}</span></div>
              {col.tasks.map((t) => (
                <button type="button" className="pstep" key={t.id} onClick={() => { const s = c.sessions.find((x) => x.id === t.sessionId) ?? c.sessions.find((x) => x.name === t.session); if (s) onOpen(s.id); }}>
                  <span className={cx('ag', t.agent?.color)}>{t.agent?.name ?? '—'}</span><span className="o">{t.title}</span><span className="res">{t.time}</span>
                </button>
              ))}
            </div>
          ))}
        </div>
      </div>
    </>
  );
}

function PKb() {
  const c = useConsole();
  const [pageId, setPageId] = useState<string | null>(null);
  if (c.live) return <><PHeader title="База знаний" back={() => undefined} /><div className="pbody pscroll"><LiveEmpty title="База знаний" text={LIVE_EMPTY.kb} /></div></>;
  const pages = kbPagesAfter(c.kbDraft);
  const page = pages.find((p) => p.id === pageId);
  if (!page) {
    return (
      <>
        <PHeader title="База знаний" back={() => setPageId('client')} />
        <div className="pbody pscroll">
          <div className="pnav">
            {pages.map((p) => (
              <button type="button" className="pni" key={p.id} onClick={() => setPageId(p.id)}><Icon n={p.draft ? 'draft' : 'md'} />{p.name}<span className="sp"></span><span className="r">{p.mark ?? (p.scope === 'common' ? 'общее' : '')}</span></button>
            ))}
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      <PHeader title={page.name} back={() => setPageId(null)} />
      <div className="pbody pscroll">
        <div className="kbart" style={{ padding: '0 16px 20px' }}>
          <div className="meta">{'Обновлена '}{page.updated}{page.mark === 'старт' ? ' · агент получает на старте' : ''}</div>
          {page.body.map((b, i) => (<div key={i}>{b.h2 && <h2>{b.h2}</h2>}{b.p && <p><Rich parts={b.p} /></p>}{b.ul && <ul>{b.ul.map((li, k) => <li key={k}><Rich parts={li} /></li>)}</ul>}</div>))}
        </div>
      </div>
    </>
  );
}

function PSearch({ onOpen, back }: { onOpen: (id: string, jump?: ItemJump | null) => void; back?: () => void }) {
  const c = useConsole();
  const [q, setQ] = useState('');
  const hits = searchDocs(SEARCH_DOCS, q);
  if (c.live) return <PLiveSearch onOpen={onOpen} back={back} />;
  return (
    <>
      <PHeader title="Поиск" back={back} />
      <div className="pbody pscroll" style={{ padding: '4px 16px 110px' }}>
        <div className="srch"><Icon n="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Сессии, задачи, база знаний" aria-label="Поиск" autoFocus /><span className="sp"></span></div>
        <div style={{ marginTop: 6 }}>
          {q.trim() && hits.length === 0 && <div className="dim" style={{ padding: '14px 12px' }}>Ничего не нашлось</div>}
          {hits.map((h) => (
            <button type="button" className="srow2" key={h.doc.title + h.doc.kind} onClick={() => { const s = c.sessions.find((x) => x.name === h.doc.title); if (h.doc.kind === 'session' && s) onOpen(s.id); }}>
              <div className="t">{h.doc.title}</div>
              <div className="sn">{h.parts.map((p, i) => (p.code ? <code className="inl" key={i}>{p.text}</code> : p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</div>
              <div className="meta">{h.doc.meta}</div>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}

/** Живой поиск на телефоне (Э3-7a): тот же cmd:search.query — строка, виды чипами, находки с подсветкой, «ещё». */
function PLiveSearch({ onOpen, back }: { onOpen: (id: string, jump?: ItemJump | null) => void; back?: () => void }) {
  const c = useConsole();
  const source = c.source;
  const [q, setQ] = useState('');
  const [kinds, setKinds] = useState<ReadonlySet<HubHit['kind']>>(() => new Set(LIVE_KINDS));
  const [limit, setLimit] = useState(SEARCH_PAGE);
  const { online, ...r } = useLiveSearch(source, q, { kinds, limit });
  const can = source?.canSearch ?? false;
  const projects = source?.projects ?? [];
  const projectName = (id?: string): string | undefined => (id === undefined ? undefined : projects.find((p) => p.id === id)?.name ?? 'проект удалён');
  const groups = groupHits(r.data?.results ?? []);
  const asked = q.trim() !== '';
  const count = r.data?.results.length ?? 0;
  const open = (hit: HubHit): void => onOpen(hit.sessionId, hit.itemId !== undefined ? { sessionId: hit.sessionId, itemId: hit.itemId } : null);
  return (
    <>
      <PHeader title="Поиск" back={back} sub={<span>{online ? dotOk : dotOff} {c.live ? accessText(source?.access ?? 'connecting') : ''}</span>} />
      <div className="pbody pscroll" style={{ padding: '4px 16px 110px' }} data-live="live-search" data-state={!online ? 'offline' : !can ? 'unsupported' : !asked ? 'idle' : r.loading ? 'loading' : r.error ? 'error' : count ? 'results' : 'empty'}>
        <div className="srch"><Icon n="search" /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Сессии: имена, реплики, ответы, шаги" aria-label="Поиск" autoFocus /><span className="sp"></span>{r.loading && <span className="dim" style={{ fontSize: 13 }}>ищу…</span>}</div>
        <div className="pchips" style={{ padding: '8px 0 0' }}>
          {LIVE_GROUPS.map(([k, label]) => <button type="button" className={cx('pchip', kinds.has(k) && 'on')} key={k} aria-pressed={kinds.has(k)} data-kind={k} onClick={() => setKinds((s) => toggleKind(s, k))}>{label}</button>)}
        </div>
        <div style={{ marginTop: 6 }}>
          {!online && <div className="dim" style={{ padding: '14px 12px' }} data-live="search-offline">Нет связи с сервером — поиск появится, когда соединение вернётся.</div>}
          {online && !can && <div className="dim" style={{ padding: '14px 12px' }} data-live="search-unsupported">{LIVE_EMPTY.search}</div>}
          {online && can && asked && r.error && <div className="dim" style={{ padding: '14px 12px' }} role="alert">Поиск не удался: {r.error}</div>}
          {online && can && asked && !r.error && !r.loading && r.data && count === 0 && <div className="dim" style={{ padding: '14px 12px' }}>Ничего не нашлось. Попробуй другие слова или сними фильтры.</div>}
          {r.data && !r.loading && count > 0 && <div className="dim" style={{ padding: '8px 12px 0', fontSize: 12.5 }}>{`${count} ${count % 10 === 1 && count % 100 !== 11 ? 'результат' : count % 10 >= 2 && count % 10 <= 4 && (count % 100 < 10 || count % 100 >= 20) ? 'результата' : 'результатов'} · ${tookText(r.data.tookMs)}`}</div>}
          {groups.map((g) => (
            <div className="sgroup" key={g.kind} data-group={g.kind}>
              <div className="gh"><Icon n={GROUP_ICON[g.kind]} s />{g.label}<span className="n">{g.hits.length}</span></div>
              {g.hits.map((h, i) => <LiveHitRow hit={h} key={`${h.sessionId}:${h.itemId ?? 'name'}:${i}`} projectName={projectName} onOpen={open} />)}
            </div>
          ))}
          {r.data && r.data.truncated && (
            <div className="smore">
              {limit < SEARCH_LIMIT_MAX
                ? <button type="button" className="lnkbtn" data-live="search-more" onClick={() => setLimit((l) => Math.min(SEARCH_LIMIT_MAX, l + SEARCH_PAGE))}>Показать ещё</button>
                : <span className="dim">Показаны первые {SEARCH_LIMIT_MAX} — уточните запрос</span>}
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/** Настройки на телефоне: список разделов → раздел; разделом управляет «Ещё» (ссылка «Проекты» из новой сессии открывает его сразу). */
function PSettings({ section, setSection }: { section: SectionId | null; setSection: (s: SectionId | null) => void }) {
  const c = useConsole();
  const sections = visibleSections(c.live, { delegate: c.source?.canDelegate ?? false, accounts: c.source?.canAccounts ?? false, mcp: c.source?.canMcp ?? false, keys: c.source?.canKeys ?? false });
  if (!section) {
    return (
      <>
        <PHeader title="Настройки" back={() => setSection('general')} />
        <div className="pbody pscroll">
          <div className="pnav">
            {sections.map((s) => (
              <button type="button" className="pni" key={s.id} onClick={() => setSection(s.id)}><Icon n={s.icon as IconName} />{s.name}</button>
            ))}
          </div>
        </div>
      </>
    );
  }
  return (
    <>
      <PHeader title={SECTIONS.find((s) => s.id === section)?.name ?? ''} back={() => setSection(null)} />
      <div className="pbody pscroll page-scroll"><SettingsPage section={section} readOnly /></div>
    </>
  );
}

type MoreScreen = 'kb' | 'search' | 'notif' | 'settings' | 'tasks' | null;
/** Экран «Ещё» по адресу (?pscreen=search, ?pscreen=tasks): закладка и стенд открывают его сразу. */
const MORE_SCREENS: ReadonlyArray<NonNullable<MoreScreen>> = ['kb', 'search', 'notif', 'settings', 'tasks'];
const parseMoreScreen = (v: string | null): MoreScreen => (v !== null && (MORE_SCREENS as readonly string[]).includes(v) ? (v as NonNullable<MoreScreen>) : null);

/** Живой режим (Э3-7b): «Ещё → Задачи» — план открытой сессии (той же сессии, что вкладка «Ленты»), группами и с прогрессом. */
function PSessionTasks({ back }: { back: () => void }) {
  const c = useConsole();
  const id = c.view.kind === 'session' ? c.view.id : c.lastSessionId;
  const row = c.sessions.find((s) => s.id === id);
  // лента открыта? — план читает источник, если сессия ещё не открыта (пришли по адресу с pscreen=tasks) — открыть
  useEffect(() => {
    if (row && c.source && !c.source.isOpen(row.id)) void c.source.open(row.id).catch(() => undefined);
  }, [row, c.source]);
  const plan = useSessionPlan(c.live && row ? row.id : null);
  return (
    <>
      <PHeader title="Задачи" back={back} sub={<span data-live="phone-tasks-sub">{tasksSubtitle(plan, row?.name)}</span>} />
      <div className="pbody pscroll" style={{ padding: '0 0 110px' }} data-live="phone-tasks-screen" data-has-session={row ? '1' : '0'}>
        {!row && <div className="dim" style={{ padding: '14px 16px' }} data-live="tasks" data-state="no-session">Откройте сессию — её план покажется здесь: агент ведёт список задач (что сделано, что в работе, что дальше).</div>}
        {row && <TasksPhoneView plan={plan} note={plan === null && c.source?.isReady(row.id) === false ? 'Лента сессии ещё загружается…' : undefined} />}
      </div>
    </>
  );
}

function PMore({ go, onOpen, screen, setScreen, section, setSection }: { go: (t: PTab) => void; onOpen: (id: string, jump?: ItemJump | null) => void; screen: MoreScreen; setScreen: (s: MoreScreen) => void; section: SectionId | null; setSection: (s: SectionId | null) => void }) {
  const c = useConsole();
  // живой режим: у открытой сессии есть план — справа у пункта «Задачи» прогресс «2 из 4»
  const planSid = c.live ? (c.view.kind === 'session' ? c.view.id : c.lastSessionId || null) : null;
  const plan = useSessionPlan(planSid);
  if (screen === 'kb') return <PKb />;
  if (screen === 'search') return <PSearch onOpen={onOpen} back={() => setScreen(null)} />;
  if (screen === 'notif') return <><PHeader title="Уведомления" back={() => setScreen(null)} /><div className="pbody pscroll"><LiveEmpty title="Уведомления" text={LIVE_EMPTY.notify} /></div></>;
  if (screen === 'settings') return <PSettings section={section} setSection={setSection} />;
  if (screen === 'tasks' && c.live) return <PSessionTasks back={() => setScreen(null)} />;
  return (
    <>
      <PHeader title="Ещё" sub={<span>{dotOk} {c.live ? accessText(c.source?.access ?? 'connecting') : '2 среды на связи · синк в порядке'}</span>} />
      <div className="pbody pscroll">
        {c.live ? (
          <div className="pcard" data-live="server">
            <div className="t">Сервер</div><span className="mono">{serverLabel()}</span>
            <div className="row"><Icon n="server" />Сессии<span className="r">{plural(c.sessions.length)}</span></div>
            {c.source?.device && <div className="row"><Icon n="phone" /><span>Вошли как «{c.source.device.name}»<span className="dim"> · {rightsLabel(c.source.device.rights)}</span></span></div>}
          </div>
        ) : (
        <div className="pcard">
          <div className="t">Среды</div>{'Сессии и синк проектов · обновлено только что'}
          <div className="row"><Icon n="laptop" />Здесь · ноутбук<span className="r">{plural(byEnv(c.sessions, 'here').length)}</span></div><div className="bar"><i style={{ width: '18%' }}></i></div>
          <div className="row"><Icon n="server" />VPS · velohost<span className="r">{plural(byEnv(c.sessions, 'vps').length)}</span></div><div className="bar"><i style={{ width: '42%' }}></i></div>
        </div>
        )}
        <div className="pnav">
          {/* живой режим (Э3-7b): «Задачи» — план открытой сессии (доска задач проекта — отдельный шаг, срез 7); подставный — вкладка доски */}
          <button type="button" className="pni" data-live="more-tasks" onClick={() => (c.live ? setScreen('tasks') : go('t'))}><Icon n="tasks" />Задачи{!c.live && <><span className="sp"></span><span className="r"><span className="pill n">3</span></span></>}{c.live && plan && plan.total > 0 && <><span className="sp"></span><span className="r" data-live="more-tasks-progress">{progressText(plan)}</span></>}</button>
          <button type="button" className="pni" onClick={() => setScreen('kb')}><Icon n="kb" />База знаний{!c.live && <><span className="sp"></span><span className="r">{kbPagesAfter(c.kbDraft).length} страниц</span></>}</button>
          <button type="button" className="pni" onClick={() => setScreen('search')}><Icon n="search" />Поиск</button>
          <button type="button" className="pni" onClick={() => (c.live ? setScreen('notif') : c.showToast('Новых уведомлений нет'))}><Icon n="bell" />Уведомления{!c.live && <><span className="sp"></span><span className="r">2 новых</span></>}</button>
          <button type="button" className="pni" onClick={() => { setSection(null); setScreen('settings'); }}><Icon n="set" />Настройки</button>
        </div>
      </div>
    </>
  );
}

export function Phone({ chrome }: { chrome: boolean }) {
  const c = useConsole();
  const taskCount = c.tasks.reduce((sum, col) => sum + col.tasks.length, 0);
  const [tab, setTab] = useState<PTab>(() => (['s', 'f', 't', 'm'] as const).find((x) => x === new URLSearchParams(location.search).get('ptab')) ?? 's');
  const [draft, setDraft] = useState(false);
  const [moreScreen, setMoreScreen] = useState<MoreScreen>(() => parseMoreScreen(new URLSearchParams(location.search).get('pscreen')));
  const [settingsSection, setSettingsSection] = useState<SectionId | null>(null);
  const pfeedRef = useState(() => ({ current: null as HTMLDivElement | null }))[0];
  const pcolRef = useRef<HTMLDivElement>(null);
  const open = (id: string, jump?: ItemJump | null): void => { c.go({ kind: 'session', id }, jump); setTab('f'); };
  // «Ещё → Настройки → раздел» одной ссылкой (из новой сессии — «Проекты», когда проектов на сервере нет)
  const openSettings = (section: SectionId): void => { setSettingsSection(section); setMoreScreen('settings'); setDraft(false); setTab('m'); };
  const id = c.view.kind === 'session' ? c.view.id : c.lastSessionId;
  const row = c.sessions.find((s) => s.id === id);
  const data = c.data[id];
  // лента: в живом режиме — из источника по подписке (печать не перерисовывает весь телефон), в подставном — из состояния
  const liveFeed = useFeed(c.live && tab === 'f' && row ? id : null);
  const feed = c.live ? liveFeed : (data?.feed ?? []);
  const liveProject = c.live ? (c.source?.projects ?? []).find((p) => p.id === c.liveProject)?.name : undefined;
  // новое в ленте (запись или ещё напечатанная строка) — лента вниз, сообщение всегда видно над композером; прилипание (25.12,
  // как в окне: lib Feed useStickyBottom) держится, пока человек не уедет вверх, — шрифты, картинки и рост контента не уводят низ.
  // Из поиска (Э3-7a) — встать на элемент: пока снапшот не применён — ждать, элемента нет — подгрузить страницу истории,
  // история кончилась — просто открыть
  const feedShown = tab === 'f' && (draft || row !== undefined);
  const last = feed.at(-1);
  const feedSignal = `${feed.length}:${last ? ('id' in last && last.id ? last.id : '') : ''}:${(last as { typing?: boolean } | undefined)?.typing === true}`;
  const { stuck, toBottom } = useStickyBottom(pfeedRef, feedSignal, { key: id, hold: c.jump !== null, content: pcolRef, active: feedShown });
  useEffect(() => { if (feedShown) toBottom(); }, [feedShown, toBottom]);
  useEffect(() => {
    const el = pfeedRef.current;
    if (!el || tab !== 'f') return;
    const jump = c.jump;
    if (c.live && jump && row && jump.sessionId === row.id && c.source) {
      if (!c.source.isReady(row.id)) return;
      if (scrollToItem(jump.itemId)) { c.clearJump(); return; }
      if (c.source.hasOlder(row.id)) { void c.source.loadOlder(row.id).catch(() => c.clearJump()); return; }
      c.clearJump();
    }
  }, [feed, tab, c.jump, c.live, c.source, c.clearJump, row]);
  return (
    <PhoneProvider>
    <div className={cx('phone', chrome && 'has-chrome')}>
      {chrome && (
        <>
          <div className="island"></div>
          <div className="pstat"><span>9:41</span><div className="r"><span dangerouslySetInnerHTML={{ __html: SIG }} /><span dangerouslySetInnerHTML={{ __html: WIFI }} /><span dangerouslySetInnerHTML={{ __html: BAT }} /></div></div>
        </>
      )}
      {tab === 's' && <PSessions onOpen={open} onCreate={() => { setDraft(true); setTab('f'); }} />}
      {tab === 'f' && !draft && row && data && (
        <>
          <PHeader title={row.name} back={() => setTab('s')} sub={c.live ? `${row.parent !== undefined ? `субагент родителя ${parentName(c.sessions, row)} · ` : ''}${row.harness && row.harness !== 'claude' ? `${harnessLabel(row.harness, c.source?.harnesses ?? [])} · ` : ''}${row.model} · ${row.state === 'run' ? 'работает' : row.state === 'wait' ? 'ждёт разрешения' : 'спокойна'}` : `${row.project ?? ''} · ${row.env === 'vps' ? 'VPS' : 'здесь'} · ${row.state === 'run' ? 'работает' : row.state === 'wait' ? 'ждёт разрешения' : 'спокойна'}`}
            right={c.live
              ? <button type="button" className="gbtn ic" style={{ width: 34, height: 34 }} title="Удалить сессию" aria-label="Удалить сессию" data-live="delete-session"
                  onClick={() => { if (window.confirm(`Удалить сессию «${row.name}»? Переписка и журнал уйдут с сервера.`)) c.deleteSession(row.id); }}><Icon n="trash" s /></button>
              : <span className="btn ghost" style={{ padding: '0 8px' }}><Icon n="spark" s />{MODE[c.mode] ?? 'Normal'} <Icon n="d" s /></span>} />
          <div className="pbody">
            <div className="pfeed" ref={pfeedRef} data-stuck={stuck ? '1' : '0'}>
              <div className="pcol" ref={pcolRef}>
                {(feed.length ? feed : [{ kind: 'you' as const, paragraphs: [['Напиши агенту — лента пустая']] }]).map((item, i) => (
                  <PFeedItem key={'id' in item && item.id !== undefined ? item.id : `k${i}`} item={item} onResolve={(it, r) => c.resolvePermission(it, r)} />
                ))}
              </div>
            </div>
            {!stuck && feed.length > 0 && <button type="button" className="feed-down pfeed-down" aria-label="Вниз" title="К последнему сообщению" data-live="feed-down" onClick={toBottom}><Icon n="d" /></button>}
            <PComposer mode="session" onSent={() => undefined} />
          </div>
        </>
      )}
      {tab === 'f' && (draft || !row) && (
        <>
          <PHeader title="Новая сессия" back={() => { setDraft(false); if (!c.sessions.some((s) => s.id === id)) setTab('s'); }} sub={c.live ? (liveProject ?? (c.draftCwd.trim() || 'без проекта')) : `${PROJECTS.find((p) => p.id === c.draft.project)?.name ?? ''} · ${c.draft.env === 'vps' ? 'VPS' : 'здесь'}`} />
          <div className="pbody"><div className="pfeed">{c.live ? (<>
            {/* живой режим: проект — из списка хаба или «Без проекта»; без проекта папку можно назвать */}
            <PProjectPick onProjects={() => openSettings('projects')} />
            {c.liveProject === null && (
              <label className="live-cwd" style={{ alignItems: 'stretch', margin: '8px 0 0' }}>
                <span className="dim">Папка на сервере для новой сессии</span>
                <input className="mono" value={c.draftCwd} onChange={(e) => c.setDraftCwd(e.target.value)} placeholder="пусто — решит сервер" spellCheck={false} aria-label="Папка на сервере" />
              </label>
            )}
          </>) : <div className="pagent dim">{'Реплика в композере заведёт сессию в выбранном проекте и среде'}</div>}</div><PComposer mode="draft" onSent={() => { setDraft(false); setTab('f'); }} /></div>
        </>
      )}
      {tab === 't' && <PTasks onOpen={open} />}
      {tab === 'm' && <PMore go={setTab} onOpen={open} screen={moreScreen} setScreen={setMoreScreen} section={settingsSection} setSection={setSettingsSection} />}
      <Toast />
      <div className="ptabs" role="tablist">
        {/* «Новая сессия» открыта из вкладки «Сессии» — подсвечена она, а не «Лента» */}
        {TABS.map(({ id: t, icon, label, badge }) => {
          const on = draft && tab === 'f' ? t === 's' : tab === t;
          return (
            <button type="button" key={t} role="tab" aria-selected={on} className={cx('ptab', on && 'on')} onClick={() => { setTab(t); setDraft(false); }}><Icon n={icon} />{label}{(c.live ? (t === 't' ? taskCount : 0) : badge ?? 0) > 0 && <span className="b">{t === 't' && c.live ? taskCount : badge}</span>}</button>
          );
        })}
      </div>
    </div>
    </PhoneProvider>
  );
}
