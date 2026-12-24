// Сайдбар «Смесь» (шаг 4): проекты сверху — группы по имени через все среды; сервер — меткой на строке и фильтром
// «Все · velohost · ПК». Сверху общий «Ждут тебя» (ответ прямо в карточке), внизу общий архив.
// Строки по средам собирает layoutEnvs (ждущие, воркеры под родителем, архив), группы — mergedProjectGroups.
// Воркеры делегирования (владелец 24.12: родитель и 12 воркеров под ним): свёрнуты под родителем по умолчанию — одна
// строка родителя со счётчиком «+N» и шевроном (слева от имени); развёрнуты, когда активна дочерняя или активный родитель
// с немногими детьми; выбор шевроном помнится по id родителя; новые воркеры при свёрнутом растят счётчик, а строка
// помечается «⟳ N» (N работающих — имя родителя не вытесняется). Строка воркера — с компактным бейджем «◆ <аккаунт>»
// (ромб + акцент; полная формулировка «субагент · <аккаунт>» — в подсказке, карточке «Ждут тебя» и шапке воркера).
import { Fragment, useEffect, useRef, useState } from 'react';
import type { EnvId, ProfileInfo, SessionView, SupervisorClient, ClientSet } from '../supervisor';
import { envLabel, envShort, isRemote, profileLabel } from '../supervisor';
import { LOCAL, LOCAL_V2, connections, localEntry, localTransport } from '../connections';
import { groupOf, projectColor, waitingInfo, type GroupId } from '../lib/sessionGroups';
import { activityText } from '../lib/activity';
import { compactingText } from '../lib/compactLine';
import { loginNeeded } from '../lib/loginNeeded';
import { loadParentsOpen, parentOpen, saveParentsOpen, layoutEnvs, mergeProjects, mergedProjectGroups, withParentOpen, workingCount, type MergedGroup } from '../lib/envSections';
import { lastAction } from '../lib/feedModel';
import { STATE_LABEL, ago } from './labels';
import { Icon } from './Icon';
import { MultiLine, ProjectTag, usePopover } from './ui';
import { Button, Segmented } from './ds/kit';
import { localSupBusy } from '../lib/localSup';

const TRANSFER_TIP = 'история переедет, процесс здесь остановится';
/** фильтр по среде в ряду «Все · velohost · ПК»: id среды; '' — все */
const ENV_FILTER_KEY = 'perimeter:env-filter';
/** свёрнутые группы проектов; ключ — имя проекта ('' — без проекта) */
const GROUPS_CLOSED_KEY = 'perimeter:pgroups-closed';

/** Метка среды на карточке/строке (когда в списке обе среды). */
function EnvTag({ env }: { env: EnvId }) {
  return (
    <span className="env-tag" data-tip={envLabel(env)}>
      <Icon name={isRemote(env) ? 'server' : 'laptop'} size={12} />
      {envShort(env)}
    </span>
  );
}

/** Аккаунт воркера — подпись профиля (displayName), нет профиля — null. */
export function workerAccount(s: Pick<SessionView, 'profile'>, profiles: ProfileInfo[]): string | null {
  return s.profile ? profileLabel(profiles.find((p) => p.name === s.profile) ?? { name: s.profile }) : null;
}

/** Подпись воркера словами (карточка «Ждут тебя»): «субагент · <аккаунт>»; без своего аккаунта — «субагент». */
export function subagentLabel(s: Pick<SessionView, 'profile'>, profiles: ProfileInfo[]): { text: string; account: string | null } {
  const account = workerAccount(s, profiles);
  return { text: account ? `субагент · ${account}` : 'субагент', account };
}

/**
 * Бейдж строки воркера — компактный: «◆ <аккаунт>» (ромб — метка субагента, цвет — акцент), без своего аккаунта —
 * «◆ субагент»; в сайдбаре 290 px полная формулировка обрезалась до «субагент · z.ai · G…» и прятала имя воркера
 * (24.12, снимки стенда). Полная — в подсказке и в шапке воркера.
 */
export function subagentBadge(s: Pick<SessionView, 'profile'>, profiles: ProfileInfo[]): { text: string; account: string | null } {
  const account = workerAccount(s, profiles);
  return { text: account ? `◆ ${account}` : '◆ субагент', account };
}

/** Воркеры родителя в строке: счётчик, работающие, развёрнутость и переключатель (шеврон). */
interface Kids { count: number; working: number; open: boolean; toggle: () => void }

/** Шеврон свёртки воркеров — слот у каждой строки (точки и имена стоят в одну колонку); у родителя с детьми — кнопка. */
function Fold({ kids }: { kids?: Kids }) {
  if (!kids) return <span className="srow-fold ph" aria-hidden="true" />;
  return (
    <button
      type="button"
      className="srow-fold"
      aria-label={kids.open ? `Свернуть воркеров (${kids.count})` : `Развернуть воркеров (${kids.count})`}
      aria-expanded={kids.open}
      data-tip={kids.open ? 'Свернуть воркеров' : `Воркеров: ${kids.count}${kids.working > 0 ? ` · работают ${kids.working}` : ''} — развернуть`}
      onClick={(e) => { e.stopPropagation(); kids.toggle(); }}
    >
      <Icon name={kids.open ? 'chevronDown' : 'chevronRight'} size={12} />
    </button>
  );
}

/** Бейдж «◆ аккаунт» в строке воркера (родитель — для подсказки с полной формулировкой). */
function SubagentBadge({ s, client, parent }: { s: SessionView; client: SupervisorClient; parent?: SessionView }) {
  const b = subagentBadge(s, client.profiles);
  return <span className="srow-badge srow-subagent" data-tip={`${subagentLabel(s, client.profiles).text} — воркер родителя «${parent?.name ?? client.sessions.get(s.parentSessionId ?? '')?.name ?? 'родитель скрыт'}» (сессию завёл инструмент делегирования)`}>{b.text}</span>;
}

function SessionMenu({ s, client, onRename, onTransfer }: { s: SessionView; client: SupervisorClient; onRename: () => void; onTransfer?: () => void }) {
  const pop = usePopover();
  const [confirmDelete, setConfirmDelete] = useState(false);
  // переносим только спокойную сессию: ждущие аппрувы и середину хода не увезти
  const transferable = onTransfer !== undefined && (s.state === 'idle' || s.state === 'dead');
  return (
    <div className="row-menu-wrap" ref={pop.ref} onClick={(e) => e.stopPropagation()}>
      <button className="row-menu" aria-label="Действия с сессией" aria-haspopup="menu" aria-expanded={pop.open} onClick={() => pop.setOpen(!pop.open)}>
        <Icon name="more" />
      </button>
      {pop.open && (
        <div className="menu row-menu-pop" role="menu">
          <button role="menuitem" onClick={() => { pop.setOpen(false); onRename(); }}>Переименовать</button>
          <button role="menuitem" onClick={() => { pop.setOpen(false); void client.fork(s.id); }}>Форк — копия истории</button>
          {transferable
            ? <button role="menuitem" data-tip={TRANSFER_TIP} onClick={() => { pop.setOpen(false); onTransfer(); }}>Перенести в другую среду…</button>
            : <button role="menuitem" aria-disabled="true" className="is-disabled" data-tip="дождитесь конца хода — тогда перенесу">Перенести в другую среду…</button>}
          {s.state !== 'dead' && <button role="menuitem" onClick={() => { pop.setOpen(false); client.stopSession(s.id); }}>Остановить процесс</button>}
          <button role="menuitem" onClick={() => { pop.setOpen(false); client.archiveSession(s.id, !s.archived); }}>{s.archived ? 'Вернуть из архива' : 'В архив'}</button>
          {(s.state === 'idle' || s.state === 'dead') && (
            confirmDelete
              ? <button role="menuitem" className="danger-text" data-tip="Вместе с историей — возврата нет" onClick={() => { pop.setOpen(false); client.deleteSession(s.id); }}>Точно удалить с историей?</button>
              : <button role="menuitem" onClick={() => setConfirmDelete(true)}>Удалить…</button>
          )}
        </div>
      )}
    </div>
  );
}

/** Имя сессии с переименованием по двойному клику. */
function useRename(s: SessionView, client: SupervisorClient) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(s.name);
  const commit = () => {
    const t = draft.trim();
    if (t && t !== s.name) client.renameSession(s.id, t);
    setEditing(false);
  };
  const start = () => { setDraft(s.name); setEditing(true); };
  const node = editing ? (
    <input
      className="rename-input"
      value={draft}
      autoFocus
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setEditing(false);
      }}
    />
  ) : <span className="srow-name" onDoubleClick={(e) => { e.stopPropagation(); start(); }}>{s.name}</span>;
  return { node, start };
}

interface RowProps {
  s: SessionView;
  client: SupervisorClient;
  env: EnvId;
  /** в списке обе среды и фильтр «Все» — показываем метку среды */
  showEnv: boolean;
  active: boolean;
  onSelect: () => void;
  project?: string | undefined;
  /** перенос в другую среду (меню «⋯»); нет — среда одна/переносить некуда */
  onTransfer?: () => void;
  /** у родителя с воркерами: счётчик, свёртка, шеврон */
  kids?: Kids;
  /** строка воркера: её родитель (для бейджа «◆ аккаунт» с подсказкой) */
  parent?: SessionView;
}

/** Карточка «ждёт тебя»: что именно ждёт, ответ прямо здесь — в клиент среды этой сессии. */
function WaitingCard({ s, client, env, showEnv, active, onSelect, project, onTransfer }: RowProps) {
  const w = waitingInfo(s);
  const rename = useRename(s, client);
  const profile = s.profile ? profileLabel(client.profiles.find((p) => p.name === s.profile) ?? { name: s.profile }) : '';
  const since = s.permissions[0]?.at ?? s.lastActivity;
  const live = client.status === 'live';
  return (
    <div
      className={`wcard ${active ? 'active' : ''} ${live ? '' : 'off'}`}
      onClick={onSelect}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onSelect(); }}
    >
      <div className="wcard-head">
        <span className="wcard-ico"><Icon name={w.kind === 'question' ? 'question' : 'lock'} /></span>
        {rename.node}
        {showEnv && <EnvTag env={env} />}
        <span className="srow-time">{ago(since)}</span>
        <SessionMenu s={s} client={client} onRename={rename.start} onTransfer={onTransfer} />
      </div>
      <div className="srow-sub"><ProjectTag name={project} extra={profile ? <span className="dim"> · {profile}</span> : null} /></div>
      {s.parentSessionId !== undefined && (
        // воркер, ждущий разрешения: «субагент · <аккаунт> · родитель «имя»» — явно, а не только отступом
        <div className="srow-sub dim">{subagentLabel(s, client.profiles).text} · родитель «{client.sessions.get(s.parentSessionId)?.name ?? 'родитель скрыт'}»</div>
      )}
      {w.kind === 'permission' && (
        <>
          <div className="wcard-what">{w.title}</div>
          <div className="wcard-cmd mono"><MultiLine text={w.target} /></div>
          <div className="wcard-actions">
            <button className="btn tint sm" disabled={!live} onClick={(e) => { e.stopPropagation(); client.respondPermission(s.id, w.card.requestId, 'allow'); }}>Разрешить</button>
            <button className="btn ghost sm" onClick={(e) => { e.stopPropagation(); onSelect(); }}>Открыть</button>
          </div>
        </>
      )}
      {w.kind === 'question' && (
        <>
          <div className="wcard-what">Вопрос агента</div>
          <div className="wcard-q">«{w.question}»</div>
          <div className="wcard-actions wrap">
            {w.instant
              ? w.options.map((o) => (
                  <button key={o} className="btn tint sm" disabled={!live} onClick={(e) => { e.stopPropagation(); client.answerQuestions(s.id, w.card, { [w.card.questions![0]!.question]: o }); }}>{o}</button>
                ))
              : <button className="btn tint sm" onClick={(e) => { e.stopPropagation(); onSelect(); }}>Ответить</button>}
          </div>
        </>
      )}
      {w.kind === 'unknown' && <div className="wcard-what">{w.text}</div>}
      {!live && <div className="wcard-off dim">нет связи с «{envLabel(env)}» — ответить можно после переподключения</div>}
    </div>
  );
}

/**
 * Строка сессии в группе проекта: точка состояния, имя, метка среды (когда сред несколько), время. sub — воркер
 * делегирования: бейдж «◆ <аккаунт>»; kids — родитель с воркерами: шеврон, счётчик «+N», «⟳ N».
 */
function SessionRow({ s, client, env, showEnv, active, onSelect, onTransfer, group, sub, kids, parent }: RowProps & { group: GroupId; sub?: boolean }) {
  const rename = useRename(s, client);
  const live = client.status === 'live';
  return (
    <div
      className={`srow g-${group} st-${s.state} ${active ? 'active' : ''} ${sub ? 'sub' : ''} ${live ? '' : 'off'}`}
      onClick={onSelect}
      role="button"
      tabIndex={0}
      title={STATE_LABEL[s.state] ?? s.state}
      onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) onSelect(); }}
      draggable={onTransfer !== undefined && !sub && (s.state === 'idle' || s.state === 'dead')}
      onDragStart={(e) => { e.dataTransfer.setData('text/plain', `perimeter-transfer:${env}:${s.id}`); e.dataTransfer.effectAllowed = 'move'; }}
      data-session={s.id}
      {...(kids ? { 'data-kids': kids.count, 'data-kids-open': kids.open ? 'true' : 'false' } : {})}
      {...(sub ? { 'data-subagent': parent?.name ?? s.parentSessionId ?? '' } : {})}
    >
      <div className="srow-head">
        <Fold kids={kids} />
        <span className="srow-dot" />
        {rename.node}
        {kids && !kids.open && <span className="srow-badge srow-kids" data-tip={`Воркеров: ${kids.count}`}>+{kids.count}</span>}
        {kids && !kids.open && kids.working > 0 && <span className="srow-badge srow-kids-working" data-tip={`Дети работают: ${kids.working} из ${kids.count}`}>⟳ {kids.working}</span>}
        {sub && <SubagentBadge s={s} client={client} parent={parent} />}
        {showEnv && <EnvTag env={env} />}
        <span className="srow-time">{ago(s.lastActivity)}</span>
        <SessionMenu s={s} client={client} onRename={rename.start} onTransfer={onTransfer} />
      </div>
      {group === 'working' && (
        <>
          {/* пока модель пишет — то же, что строка активности в ленте («готовит Write…»), без счётчика тишины */}
          <div className="srow-sub"><span className="srow-action mono">{s.compacting ? compactingText(s.compacting.at, Date.now()) : s.activity ? activityText(s.activity, null, s.activity.at) : lastAction(s.items, s.printing)}</span></div>
          <div className="srow-progress" aria-hidden><span /></div>
        </>
      )}
    </div>
  );
}

/** Строка «среда без связи»: что случилось и «запустить» / «повторить». */
function EnvOffline({ env, client, localSup, named, onOpenV2 }: { env: EnvId; client: SupervisorClient; localSup: string; named: boolean; onOpenV2?: (env: EnvId) => void }) {
  const ipc = typeof window !== 'undefined' ? window.perimeterIPC : undefined;
  // «Этот компьютер · v2» в строке v2 длинно — ломается на «v2» хвостом; там пишем короче
  const who = env === LOCAL_V2 ? (named ? 'Этот компьютер: ' : '') : named ? `«${envLabel(env)}»: ` : '';
  const text = env === 'local' && localSup && localSup !== 'запущен'
    ? `${who}supervisor: ${localSup}`
    : client.status === 'connecting'
      ? `${who}подключаемся…`
      : connections.get(env)?.product === 'v2' ? `${who}Perimeter v2 — пульт открывается в рабочей области`
      : connections.get(env)?.ui === 'new' ? `${who}supervisor беты · новый интерфейс — пульт в рабочей области`
      : isRemote(env) ? `${who}нет связи — сессии на сервере продолжают работать` : `${who}нет связи с локальным supervisor`;
  // ставится/стартует — кнопки бесполезны (и мигали рядом с ходом установки): видна только строка хода
  const busy = env === 'local' && localSupBusy(localSup);
  const canStart = env === 'local' && ipc !== undefined && localSup !== 'запущен' && !busy;
  // сервер Perimeter v2 — и «этот компьютер» на v2 — не ходит по протоколу беты: его показывает пульт v2 в рабочей
  // области, тут кнопка «открыть пульт» (владелец 16.12: «клиента v2 UI не увидел в десктопе и не понял, как подключиться»);
  // сервер беты с «новым интерфейсом» (Н2) — тот же пульт на хабе-адаптере, клиент беты не подключается
  if (connections.get(env)?.product === 'v2') return <div className="env-offline" role="status"><span className="dim env-off" data-tip={text}>{who}Perimeter v2</span><button className="link-btn" onClick={() => onOpenV2?.(env)}>открыть пульт →</button></div>;
  if (connections.get(env)?.ui === 'new') return <div className="env-offline" role="status"><span className="dim env-off" data-tip={text}>{who}бета · новый UI</span><button className="link-btn" onClick={() => onOpenV2?.(env)}>открыть пульт →</button></div>;
  return (
    <div className="env-offline" role="status">
      {/* текст переносится: ход установки длинный («… · 45 из 153 МБ») */}
      <span className="warn-text env-off" data-tip={text}>{busy ? localSup : text}</span>
      {canStart && <button className="link-btn" onClick={() => void ipc?.startLocalSupervisor(localTransport())}>запустить</button>}
      {!busy && <button className="link-btn" onClick={() => client.reconnectNow()}>повторить</button>}
    </div>
  );
}

/** Сервер «без портов» под общим «новым» интерфейсом: остаётся в старом — строка над списком (среда и живая, и нет) с кнопкой в настройки сервера (транспорт). */
function EnvStdioOld({ env, named, onServerSettings }: { env: EnvId; named: boolean; onServerSettings?: (env: EnvId) => void }) {
  const who = named ? `«${envLabel(env)}»: ` : '';
  return (
    <div className="env-offline env-stdio-old" role="status" data-env={env} data-beta-ui-blocked="stdio">
      <span className="dim env-off" data-tip="Интерфейс приложения — «новый», но этому серверу нужен транспорт «порт»: переключите транспорт на «порт» в настройках сервера">{who}без портов — старый интерфейс</span>
      <button className="link-btn" onClick={() => onServerSettings?.(env)}>настройки сервера →</button>
    </div>
  );
}

export function Sidebar({ clients, envs, activeEnv, localSup, onSelect, onCreate, onNewProject, onAddConnection, onSync, onTransfer, onSearchAll, onSearchForeign, onLogin, onOpenV2, onServerSettings }: {
  clients: ClientSet;
  /** поиск по истории всех сессий (Ctrl+K) — палитра */
  onSearchAll?: () => void;
  /** поиск сразу с фильтром «вне Perimeter» — строка «Вне Perimeter · N» */
  onSearchForeign?: () => void;
  /** войти в аккаунт среды (свой компьютер без рабочего аккаунта) */
  onLogin?: (env: EnvId, profile: string) => void;
  /** включённые подключения (VPS…, этот компьютер) */
  envs: EnvId[];
  /** среда выбранной сессии */
  activeEnv: EnvId;
  /** статус локального supervisor'а из main (запускается…/запущен/упал…) */
  localSup?: string;
  onSelect: (env: EnvId, id: string) => void;
  /** новая сессия: среда и проект заранее (null — без проекта), если пришли из группы проекта */
  onCreate: (env?: EnvId, projectId?: string | null) => void;
  /** новый проект (в среде фильтра, если выбрана) */
  onNewProject: (env?: EnvId) => void;
  /** добавить подключение (VPS) — открывает настройки */
  onAddConnection: () => void;
  /** сервер Perimeter v2 из сайдбара — открыть его пульт в рабочей области */
  onOpenV2?: (env: EnvId) => void;
  /** сервер «без портов» под общим «новым» интерфейсом — его страница в настройках (переключить транспорт) */
  onServerSettings?: (env: EnvId) => void;
  onSync: (env: EnvId) => void;
  /** перенос сессии в другую среду (T-ряд): открывает диалог */
  onTransfer: (env: EnvId, sid: string) => void;
}) {
  const [showArchive, setShowArchive] = useState(false);
  const [envFilterRaw, setEnvFilterRaw] = useState<string>(() => localStorage.getItem(ENV_FILTER_KEY) ?? '');
  // среда из фильтра выключена или удалена — показываем все
  const envFilter: EnvId | undefined = envs.includes(envFilterRaw) ? envFilterRaw : undefined;
  const setEnvFilter = (e: string) => {
    setEnvFilterRaw(e);
    if (e) localStorage.setItem(ENV_FILTER_KEY, e);
    else localStorage.removeItem(ENV_FILTER_KEY);
  };
  // свёрнутые группы проектов
  const [closed, setClosed] = useState<Record<string, boolean>>(() => {
    try { return JSON.parse(localStorage.getItem(GROUPS_CLOSED_KEY) ?? '{}') as Record<string, boolean>; } catch { return {}; }
  });
  const toggleGroup = (key: string) => {
    const next = { ...closed, [key]: !closed[key] };
    if (!next[key]) delete next[key];
    setClosed(next);
    localStorage.setItem(GROUPS_CLOSED_KEY, JSON.stringify(next));
  };
  // свёрнутость воркеров под родителем: выбор человека (шеврон) помнится по id родителя; без выбора — умолчание parentOpen
  const [parentsOpen, setParentsOpen] = useState<Record<string, boolean>>(() => loadParentsOpen(localStorage));
  const toggleParent = (id: string, open: boolean) => {
    const next = withParentOpen(parentsOpen, id, open);
    setParentsOpen(next);
    saveParentsOpen(localStorage, next);
  };
  // архив раскрывается внизу прокрутки — показываем его
  const scrollRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => { if (showArchive) scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight }); }, [showArchive]);

  const shown = envFilter === undefined ? envs : [envFilter];
  const showEnv = shown.length > 1;
  const nameOf = (env: EnvId) => (s: SessionView) => (s.projectId ? clients.get(env).projects.find((p) => p.id === s.projectId)?.name : undefined);
  const layout = layoutEnvs(shown.map((env) => ({ env, sessions: clients.get(env).sessions.values(), projectName: nameOf(env) })));
  // группы проектов — через все показанные среды по имени; пустые тоже (у них «+»)
  const projects = mergeProjects(shown.map((env) => ({ env, projects: clients.get(env).projects })));
  const groups = mergedProjectGroups(layout.sections, (env, s) => nameOf(env)(s), projects, { includeEmpty: true });
  const secOf = (env: EnvId) => layout.sections.find((sec) => sec.env === env);
  const live = (env: EnvId) => clients.get(env).status === 'live';
  const anyLive = shown.some(live);
  const single = shown.length === 1 ? shown[0] : undefined;
  const props = (env: EnvId, s: SessionView): RowProps => ({
    s, env, showEnv,
    client: clients.get(env),
    active: env === activeEnv && clients.get(env).activeId === s.id,
    onSelect: () => onSelect(env, s.id),
    project: nameOf(env)(s),
    // среда одна или сессия-воркер — переноса нет
    ...(envs.length > 1 && s.parentSessionId === undefined ? { onTransfer: () => onTransfer(env, s.id) } : {}),
  });
  // счётчики фильтра сред — живые (не в архиве) сессии каждой среды, из кэша тоже
  const countOf = (env: EnvId) => [...clients.get(env).sessions.values()].filter((s) => !s.archived).length;
  const counts = new Map(envs.map((env) => [env, countOf(env)]));
  // чужие сессии Claude Code (были до Perimeter) — только у подключённых сред
  const foreignCount = shown.reduce((n, env) => n + (live(env) ? clients.get(env).foreign.length : 0), 0);
  // «+» у группы: среда фильтра → активная → первая, где проект есть
  const newIn = (g: MergedGroup<SessionView>) => {
    const env = envFilter !== undefined && g.ids[envFilter] !== undefined
      ? envFilter
      : envs.includes(activeEnv) && g.ids[activeEnv] !== undefined ? activeEnv : envs.find((e) => g.ids[e] !== undefined);
    onCreate(env, env !== undefined ? g.ids[env] ?? null : null);
  };

  // перетаскивание строки на сегмент другой среды (T-ряд): «Отпустите — перенесём»
  const [dropEnv, setDropEnv] = useState<EnvId | null>(null);
  const dropPayload = (e: React.DragEvent): { env: EnvId; sid: string } | null => {
    const m = /^perimeter-transfer:([^:]+):(.+)$/.exec(e.dataTransfer.getData('text/plain'));
    return m ? { env: m[1]!, sid: m[2]! } : null;
  };
  const segDrop = (env: EnvId) => ({
    className: dropEnv === env ? 'drop' : '',
    onDragOver: (e: React.DragEvent) => {
      const p = dropPayload(e);
      if (!p || p.env === env) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setDropEnv(env);
    },
    onDragLeave: () => setDropEnv((cur) => (cur === env ? null : cur)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setDropEnv(null);
      const p = dropPayload(e);
      if (p && p.env !== env) onTransfer(env, p.sid);
    },
  });

  return (
    <aside className="sidebar">
      {onSearchAll && (
        <button type="button" className="side-palette" onClick={onSearchAll} data-tip="Поиск: сессии, команды, настройки (Ctrl K)">
          <Icon name="search" size={14} />
          <span className="side-palette-ph">Сессия, команда…</span>
          <kbd>Ctrl K</kbd>
        </button>
      )}
      <div className="side-actions">
        <Button variant="primary" full icon="plus" className="side-new" data-key="Ctrl N" data-tip="Новая сессия" onClick={() => onCreate(envFilter)}>
          Новая сессия
          <kbd className="kbd-hint">Ctrl N</kbd>
        </Button>
        <button type="button" className="ui-btn secondary side-newproj" data-tip="Новый проект" aria-label="Новый проект" onClick={() => onNewProject(envFilter)}>
          <Icon name="folderPlus" size={14} />
        </button>
      </div>
      {envs.length > 1 && (
        <Segmented
          ariaLabel="Среда"
          items={[
            { key: '', label: 'Все', count: envs.reduce((n, e) => n + (counts.get(e) ?? 0), 0) },
            ...envs.map((env) => ({ key: env, label: envShort(env), count: counts.get(env) ?? 0, props: segDrop(env) })),
          ]}
          value={envFilter ?? ''}
          onChange={setEnvFilter}
        />
      )}

      <div className="side-scroll" ref={scrollRef}>
        {/* серверы «без портов» под общим «новым» интерфейсом — строкой над списком (живые тоже: клиент беты работает, пульт — нет);
            среды без связи — строкой над списком; их сессии (из кэша) остаются в группах, приглушённые */}
        {shown.filter((env) => connections.get(env)?.uiBlocked).map((env) => <EnvStdioOld key={env} env={env} named={shown.length > 1} onServerSettings={onServerSettings} />)}
        {shown.filter((env) => !live(env) && !connections.get(env)?.uiBlocked).map((env) => <EnvOffline key={env} env={env} client={clients.get(env)} localSup={localSup ?? ''} named={shown.length > 1} onOpenV2={onOpenV2} />)}
        {shown.map((env) => {
          const client = clients.get(env);
          const n = client.syncSuggestions.length;
          if (!live(env) || n === 0) return null;
          return (
            <button key={env} className="sync-banner" onClick={() => onSync(env)} data-tip="Проекты другой среды, которых здесь нет">
              <span>Из «{syncFrom(client)}»: {n} {n === 1 ? 'проект' : n < 5 ? 'проекта' : 'проектов'} без папки здесь</span>
              <span className="sync-banner-cta">Привязать</span>
            </button>
          );
        })}
        {shown.map((env) => {
          const client = clients.get(env);
          if (!live(env) || isRemote(env) || !onLogin) return null;
          const need = loginNeeded(client.profiles);
          return need && (
            <div key={env} className="login-card" role="status">
              <div><b>Claude Code здесь не вошёл</b></div>
              <div className="dim">Вход Claude Code Desktop хранится отдельно — войдите один раз через claude.ai, заодно войдёт и <span className="mono">claude</span> в терминале.</div>
              <button className="btn primary sm" onClick={() => onLogin(env, need.name)}>Войти через claude.ai</button>
            </div>
          );
        })}

        {layout.waiting.length > 0 && (
          <section className="sgroup g-waiting">
            <div className="sgroup-title" data-tip="Ctrl J — к следующей ждущей"><span className="sgroup-dot" />Ждут тебя · {layout.waiting.length}</div>
            {layout.waiting.map(({ env, s }) => <WaitingCard key={`${env}:${s.id}`} {...props(env, s)} />)}
          </section>
        )}

        <div className="pgroups">
          {groups.map((g) => {
            const isClosed = closed[g.key] === true;
            return (
              <div key={g.key} className="pgroup">
                <div
                  className="pgroup-head"
                  role="button"
                  tabIndex={0}
                  aria-expanded={!isClosed}
                  onClick={() => toggleGroup(g.key)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && e.target === e.currentTarget) toggleGroup(g.key); }}
                >
                  <Icon name={isClosed ? 'chevronRight' : 'chevronDown'} size={12} className="dim" />
                  <span className={`pgroup-sq${g.name ? '' : ' none'}`} style={g.name ? { background: projectColor(g.name) } : undefined} />
                  <span className="pgroup-name">{g.name ?? 'Без проекта'}</span>
                  {g.rows.length > 0 && <span className="pgroup-count">{g.rows.length}</span>}
                  <span className="spacer" />
                  <button
                    className="icon-btn sm pgroup-add"
                    data-tip={g.name ? `Новая сессия в «${g.name}»` : 'Новая сессия без проекта'}
                    aria-label={g.name ? `Новая сессия в проекте ${g.name}` : 'Новая сессия без проекта'}
                    onClick={(e) => { e.stopPropagation(); newIn(g); }}
                  >
                    <Icon name="plus" size={12} />
                  </button>
                </div>
                {!isClosed && g.rows.map(({ env, s, group }) => {
                  // воркеры делегирования под родителем: свёрнуты (счётчик «+N», шеврон), пока их не развернут или не откроют дочь
                  const kids = secOf(env)?.children.get(s.id) ?? [];
                  const activeId = clients.get(env).activeId;
                  const open = kids.length > 0 && parentOpen({ saved: parentsOpen[s.id], childActive: kids.some((w) => w.id === activeId), parentActive: activeId === s.id, children: kids.length });
                  return (
                    <Fragment key={`${env}:${s.id}`}>
                      <SessionRow
                        {...props(env, s)}
                        group={group}
                        {...(kids.length > 0 ? { kids: { count: kids.length, working: workingCount(kids), open, toggle: () => toggleParent(s.id, !open) } } : {})}
                      />
                      {open && kids.map((w) => <SessionRow key={w.id} {...props(env, w)} group={groupOf(w)} sub parent={s} />)}
                    </Fragment>
                  );
                })}
              </div>
            );
          })}
        </div>
        {layout.total === 0 && !anyLive && <div className="side-empty">Сессии появятся после подключения.</div>}
        {layout.total === 0 && anyLive && (
          <div className="side-empty">Сессий нет. <button className="link-btn" onClick={() => onCreate(envFilter)}>Создать</button>{single ? ` — ${isRemote(single) ? 'она будет жить на сервере.' : 'она будет жить на этом компьютере.'}` : '.'}</div>
        )}
        {layout.total > 0 && layout.sections.every((sec) => sec.rows.length === 0) && <div className="side-empty">Все сессии ждут ответа — выше.</div>}

        {foreignCount > 0 && (
          <button
            className="foreign-row"
            onClick={() => (onSearchForeign ?? onSearchAll)?.()}
            data-tip="Сессии Claude Code, запущенные напрямую — были до Perimeter или в терминале. Открыть поиск: завести в проект"
          >
            <Icon name="sparkles" size={14} />
            <span>Вне Perimeter</span>
            <span className="spacer" />
            <span className="dim">{foreignCount}</span>
            <Icon name="chevronRight" size={14} className="dim" />
          </button>
        )}
        {localEntry()?.enabled === false && (
          <div className="env-head off env-disabled">
            <Icon name="laptop" />
            <span className="env-name">Этот компьютер</span>
            <span className="dim">выключен</span>
            <span className="spacer" />
            <button className="link-btn" onClick={() => connections.setLocalEnabled(true)}>включить</button>
          </div>
        )}
        <button className="side-add-conn" onClick={onAddConnection} data-tip="Подключить ещё один VPS (ssh)">
          <Icon name="plus" size={14} /> Подключение
        </button>
        {showArchive && layout.archived.map(({ env, s }) => (
          <div
            key={`${env}:${s.id}`}
            className={`srow archived ${env === activeEnv && clients.get(env).activeId === s.id ? 'active' : ''}`}
            onClick={() => onSelect(env, s.id)}
            role="button"
            tabIndex={0}
          >
            <div className="srow-head">
              <span className="srow-dot" />
              <span className="srow-name">{s.name}</span>
              {s.movedTo !== undefined && <span className="srow-badge" data-tip="Сессия переехала в другую среду">→ {s.movedTo}</span>}
              <ProjectTag name={nameOf(env)(s)} />
              {showEnv && <EnvTag env={env} />}
              {s.movedTo === undefined && (
                <button className="row-menu" data-tip="Вернуть из архива" aria-label="Вернуть из архива" onClick={(e) => { e.stopPropagation(); clients.get(env).archiveSession(s.id, false); }}><Icon name="archiveRestore" /></button>
              )}
            </div>
          </div>
        ))}
      </div>
      {layout.archived.length > 0 && (
        <div className="side-foot">
          <button className="archive-toggle" onClick={() => setShowArchive(!showArchive)} aria-expanded={showArchive} data-tip={showArchive ? 'Свернуть архив' : 'Показать архив'}>
            <Icon name="archive" size={14} />
            <span>Архив</span>
            <span className="spacer" />
            <span className="dim">{layout.archived.length}</span>
            <Icon name={showArchive ? 'chevronDown' : 'chevronUp'} size={14} className="dim" />
          </button>
        </div>
      )}
    </aside>
  );
}

/** Откуда предложения синка: одна среда — её имя, несколько — «других подключений». */
function syncFrom(client: SupervisorClient): string {
  const from = [...new Set(client.syncSuggestions.map((x) => x.otherEnv))];
  return from.length === 1 ? envLabel(from[0]!) : 'других подключений';
}
