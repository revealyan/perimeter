// Состояние пульта: где мы, что открыто, сессии с лентами и колонками, тосты, настройки. Без supervisor'а лента
// живёт подставным агентом (lib/scripted.ts): реплика → шаги → ответ → карточка разрешения → результат.
import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Access, Card, CardKind, Effort, Env, Mode, TaskColumn, EnvFilter, FeedItem, FeedPermission, Model, SettingId, Settings, SessionRow, Toast } from '../data/types';
import { ACTIVE_SESSION_ID, CARDS, FEED_AFTER_MOVE, SESSIONS, dataFor, freshSession } from '../data/sessions';
import { TASK_COLUMNS } from '../data/mock';
import { loadSettings, saveSettings } from '../lib/settings';
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefs } from '../lib/notify';
import { parseEnvs, parseTargets, parseView, viewParams, type PultEnv, type TransferTarget, type View } from '../lib/url';
import { useNotifier, type NotifierHost } from './useNotifier';
import { usePrefs, type Prefs } from '../lib/theme';
import { appEnvs, applyAppEnvs, subscribeAppEnvs, subscribeAppToast, switchEnv as switchEnvBridge } from '../lib/bridge';
import { settingsErrorText, type SettingsPatch } from '../lib/sessionSettings';
import { liveUrlParams, parsePick, serverLabel } from '../lib/liveUi';
import { dirName } from '../lib/panels';
import { permissionTurn, turn, youItem, type Beat } from '../lib/scripted';
import type { Change, LiveSource, PendingPermission } from '../data/live';

/** Ответ на карточку харнеса (Э3-6): у карточки с вариантами — id выбранного (или первый разрешающий/отказной по allow/deny); у Claude — только behavior. */
export function pickDecisionId(item: Pick<FeedPermission, 'options'>, answer: 'allow' | 'deny' | 'always' | string): { behavior: 'allow' | 'deny'; id?: string } {
  const options = item.options ?? [];
  const deny = (id: string): boolean => /^(decline|reject|cancel|deny)/i.test(id);
  if (options.length === 0) return { behavior: answer === 'deny' ? 'deny' : 'allow' };
  if (answer === 'deny') { const hit = options.find((o) => deny(o.id)); return { behavior: 'deny', id: hit?.id ?? 'decline' }; }
  if (answer === 'allow' || answer === 'always') {
    const hit = answer === 'always' ? options.find((o) => /ForSession|always/i.test(o.id)) ?? options.find((o) => !deny(o.id)) : options.find((o) => !deny(o.id));
    return { behavior: 'allow', id: hit?.id ?? 'accept' };
  }
  const own = options.find((o) => o.id === answer);
  return { behavior: own && !deny(own.id) ? 'allow' : 'deny', id: answer };
}

/** Отказ хаба на session.new { harness } — словами (код UNKNOWN_HARNESS / HARNESS_UNAVAILABLE уже в сообщении хоста). */
export function harnessErrorText(e: unknown, harness: string | null): string {
  const raw = String((e as Error)?.message ?? e);
  const text = raw.replace(/^[A-Z_]+: /, '');
  return harness ? `Сессия «${harness}» не завелась: ${text.slice(0, 200)}` : `Не отправилось: ${text.slice(0, 160)}`;
}

export interface SessionData {
  feed: FeedItem[];
  cards: Card[];
}
/** Открытый поповер: среда, контекст, пикеры композера, режим доступа в шапке */
export type Popover = 'env' | 'ctx' | 'model' | 'effort' | 'access' | 'mode' | 'harness' | null;
type Picks = { model: Model; effort: Effort; access: Access; mode: Mode };
type Draft = { project: string; env: Env };

export interface State {
  view: View;
  filter: EnvFilter;
  sessions: SessionRow[];
  data: Record<string, SessionData>;
  /** колонка карточек открыта */
  cardsOn: Record<string, boolean>;
  /** настройка колонки: пунктир и палитра «Добавить карточку» */
  columnEdit: boolean;
  picks: Picks;
  popover: Popover;
  toast: Toast | null;
  /** новая сессия: проект и среда, с которыми она заведётся */
  draft: Draft;
  /** последняя открытая сессия — туда ведёт «Настройки», если нажать пилюлю ещё раз */
  lastSessionId: string;
  /** живой режим: папка на сервере для новой сессии (пусто — хаб решит сам) */
  draftCwd: string;
  /** живой режим: выбор для новой сессии — ключ «профиль::модель» (models/profiles аккаунта сервера); null — по умолчанию */
  livePick: string | null;
  /** живой режим: проект новой сессии (id из списка проектов хаба); null — без проекта (папку решает хаб или поле draftCwd) */
  liveProject: string | null;
  /** живой режим (Э3-6): харнес новой сессии — id из harnesses сервера (codex, gemini, acp:<id>); null — Claude */
  liveHarness: string | null;
  /** живой режим (25.12): усилие новой сессии — уровень модели или null (по умолчанию) */
  liveEffort: string | null;
  /** живой режим (25.12): режим разрешений новой сессии — id (default / acceptEdits / plan / auto / bypassPermissions); null — аккаунта */
  liveMode: string | null;
  /** доска задач */
  tasks: TaskColumn[];
  /** предложение агента — черновик раздела базы знаний */
  kbDraft: 'open' | 'accepted' | 'declined';
  /** строка, лента и колонка сессии до переезда «продолжить здесь» — их возвращает «Отменить» */
  stash: Record<string, { row: SessionRow; data: SessionData }>;
  /** перенос сессий (Э2-7): другие среды v2, до которых дотягивается окно приложения (параметр targets от него); пусто — переноса нет (телефон, стенд) */
  targets: TransferTarget[];
  /** метка этой среды (параметр env от приложения, иначе — адрес сервера): подпись «переехала из …» на цели */
  env: string;
  /** среды приложения для селектора сайдбара (25.12): из адреса страницы (envs) и события моста; пусто — телефон, стенд */
  envs: PultEnv[];
  /** живой режим, карточка «Файлы» (Э3-1): по сессии — открытая папка (относительно cwd) и файл для просмотра */
  files: Record<string, FilesView>;
  /** живой режим (Э3-7a): к какому элементу ленты встать, открыв сессию из поиска; null — открыть как обычно */
  jump: ItemJump | null;
}

/** Переход из поиска: сессия и элемент ленты, к которому проматываем (подгрузив страницы истории, если его нет). */
export interface ItemJump { sessionId: string; itemId: string }

/** Состояние «Файлов» сессии: папка относительно cwd ('' — корень), file — открытый для просмотра. */
export interface FilesView {
  path: string;
  file: string | null;
}

/** Карточки живой сессии по умолчанию (Э3-1): «Изменения» и «Приложение» на данных хоста; «Задачи» (Э3-7b) — план сессии из ленты, после «Приложения» (как на кадре «новая сессия»); «Файлы» — из палитры или кликом по файлу в «Изменениях». */
export const LIVE_CARDS: Card[] = [{ id: 'diff', kind: 'diff' }, { id: 'app', kind: 'app' }, { id: 'tasks', kind: 'tasks' }];
const liveCards = (): Card[] => LIVE_CARDS.map((c) => ({ ...c }));

/** «Файлы» живой сессии: открыть папку (путь относительно cwd; '' — корень), просмотр закрывается. */
export function openFolderIn(s: Pick<State, 'files'>, sessionId: string, path: string): Partial<State> {
  return { files: { ...s.files, [sessionId]: { path, file: null } } };
}
/** «Файлы» живой сессии: открыть файл для просмотра — в его папке; карточки «Файлы» не было — добавляется (из «Изменений»). */
export function openFileIn(s: Pick<State, 'files' | 'data'>, sessionId: string, path: string, now = Date.now()): Partial<State> {
  const d = s.data[sessionId];
  const cards = d && !d.cards.some((c) => c.kind === 'file') ? [...d.cards, { id: `c-file-${now.toString(36)}`, kind: 'file' as const }] : d?.cards;
  return {
    files: { ...s.files, [sessionId]: { path: dirName(path), file: path } },
    ...(d && cards ? { data: { ...s.data, [sessionId]: { ...d, cards } } } : {}),
  };
}
/** «Файлы» живой сессии: закрыть просмотр — остаёмся в папке файла. */
export function closeFileIn(s: Pick<State, 'files'>, sessionId: string): Partial<State> | null {
  const v = s.files[sessionId];
  return v ? { files: { ...s.files, [sessionId]: { ...v, file: null } } } : null;
}

export interface Console extends State, Picks {
  prefs: Prefs;
  settings: Settings;
  setPrefs: (patch: Partial<Prefs>) => void;
  setSetting: (id: SettingId, value: Settings[SettingId]) => void;
  /** открыть экран; jump — живой режим: элемент ленты сессии, к которому встать (из поиска), null — только открыть */
  go: (v: View, jump?: ItemJump | null) => void;
  setFilter: (f: EnvFilter) => void;
  setPopover: (p: Popover) => void;
  /** живой режим: открыть сессию и встать на элемент ленты (поиск); null — только открыть */
  clearJump: () => void;
  active: SessionRow | null;
  current: SessionData | null;
  /** реплика в открытую сессию */
  send: (text: string) => void;
  /** завести новую сессию с репликой — в выбранном проекте и среде (композер «новая сессия», в том числе на телефоне) */
  startSession: (text: string) => void;
  resolvePermission: (item: FeedPermission, answer: 'allow' | 'deny' | 'always' | string, answers?: Record<string, string>) => void;
  /** живой режим: удалить сессию на сервере (работающая не удалится — хаб откажет, покажу тост) */
  deleteSession: (sessionId: string) => void;
  /** живой режим: остановить ход (Esc, кнопка «Остановить») */
  interrupt: (sessionId: string) => void;
  toggleCards: () => void;
  setColumnEdit: (on: boolean) => void;
  removeCard: (cardId: string) => void;
  toggleCollapse: (cardId: string) => void;
  addCard: (kind: CardKind) => void;
  moveCard: (from: number, to: number) => void;
  /** живой режим, «Файлы»: открыть папку сессии (путь относительно cwd; '' — корень) */
  openFolder: (sessionId: string, path: string) => void;
  /** живой режим: открыть файл сессии для просмотра в «Файлах» (карточка «Файлы» добавляется, если её не было) */
  openFile: (sessionId: string, path: string) => void;
  /** живой режим: закрыть просмотр файла (остаёмся в его папке) */
  closeFile: (sessionId: string) => void;
  moveHere: () => void;
  undoMove: () => void;
  /** тост: текст, действие («Отменить»), уведомление о чужой сессии — «Открыть» и иконка по смыслу (Э3-7c) */
  showToast: (text: string, undoLabel?: string, extra?: Pick<Toast, 'open' | 'icon'>) => void;
  closeToast: () => void;
  setPick: (patch: Partial<Picks>) => void;
  setDraft: (patch: Partial<Draft>) => void;
  /** живой режим: папка на сервере, где заведётся новая сессия */
  setDraftCwd: (cwd: string) => void;
  /** живой режим: выбрать профиль/модель новой сессии (ключ «профиль::модель»; null — по умолчанию) */
  setLivePick: (pick: string | null) => void;
  /** живой режим: проект новой сессии (id из списка хаба; null — без проекта) */
  setLiveProject: (projectId: string | null) => void;
  /** живой режим (Э3-6): харнес новой сессии (id из harnesses сервера); null — Claude */
  setLiveHarness: (harness: string | null) => void;
  /** живой режим (25.12): усилие новой сессии (уровень модели | null — по умолчанию) */
  setLiveEffort: (effort: string | null) => void;
  /** живой режим (25.12): режим разрешений новой сессии (id | null — аккаунта) */
  setLiveMode: (mode: string | null) => void;
  /** живой режим (25.12): настройки открытой сессии на лету — cmd:session.settings (модель, усилие, режим — сразу; аккаунт — между ходами); отказ — тостом */
  setSessionSettings: (patch: SettingsPatch) => void;
  /** сменить активную среду окна приложения (селектор сред в сайдбаре; мост perimeter:env.switch); отказ — тостом */
  switchEnv: (id: string) => void;
  /** задача ушла агенту: завелась сессия с вводной, агент в ней начинает ход */
  assignTask: (taskId: string, agent: string, color: 'a' | 'b' | 'c', intro: string) => void;
  resolveKbDraft: (r: 'accepted' | 'declined') => void;
  /** живые данные (стенд: `?live=<адрес хаба>`; с публичного адреса — вход по ключу устройства): сессии и лента — из хаба */
  live: boolean;
  /** сам источник живых данных: устройства и спаривание (настройки → «Доступ»), состояние входа; подставный режим — null */
  source: LiveSource | null;
}

const SETTINGS_KEY = 'perimeter:settings';
const Ctx = createContext<Console | null>(null);

/** Название новой сессии — первые слова реплики. */
export function titleFrom(text: string): string {
  const words = text.replace(/[«»"]/g, '').trim().split(/\s+/).slice(0, 5).join(' ');
  return words.length > 34 ? `${words.slice(0, 33).trimEnd()}…` : words;
}

function initialData(): Record<string, SessionData> {
  const out: Record<string, SessionData> = {};
  for (const s of SESSIONS) out[s.id] = dataFor(s);
  return out;
}

/**
 * Сессия переезжает сюда: строка «переехала из VPS» в ленте, здесь она работает и никого не ждёт (карточка разрешения
 * осталась на VPS), старая спокойная копия — в списке следом, в своём проекте.
 */
export function moveTransform(s: State, id: string): Partial<State> | null {
  const row = s.sessions.find((x) => x.id === id);
  const data = s.data[id];
  if (!row || !data || row.env !== 'vps' || row.handoff) return null;
  const handoff = { env: 'vps' as const, host: 'velohost', snapshot: '14:03', branch: 'perimeter/s/8f2a' };
  const old: SessionRow = { ...row, id: `${id}-vps`, state: 'idle', time: 'сейчас', urgent: undefined };
  const moved: SessionRow = { ...row, env: 'here', handoff, state: 'run', urgent: undefined };
  const sessions: SessionRow[] = [];
  for (const x of s.sessions) if (x.id === id) sessions.push(moved, old); else if (x.id !== old.id) sessions.push(x);
  return {
    sessions,
    data: { ...s.data, [id]: { feed: [{ kind: 'handoff', ...handoff }, ...data.feed.filter((x) => x.kind !== 'handoff' && x.kind !== 'permission')], cards: data.cards.slice(0, 3) } },
    stash: { ...s.stash, [id]: { row, data } },
    popover: null,
  };
}

/** Отмена переезда: среда (и метка «переехала»), лента и колонка — как до него (карточка разрешения возвращается), старая копия уходит из списка, тост гаснет. */
export function undoTransform(s: State, id: string): Partial<State> | null {
  const row = s.sessions.find((x) => x.id === id);
  const d = s.data[id];
  if (!row?.handoff || !d) return null;
  const before = s.stash[id];
  const stash = { ...s.stash };
  delete stash[id];
  return {
    sessions: s.sessions.filter((x) => x.id !== `${id}-vps`).map((x) => (x.id === id && before ? before.row : x)),
    data: { ...s.data, [id]: before?.data ?? { ...d, feed: d.feed.filter((x) => x.kind !== 'handoff') } },
    stash,
    toast: null,
  };
}

function parseFilter(v: string | null): EnvFilter {
  return v === 'vps' || v === 'here' ? v : 'all';
}

/** Список сред из адреса страницы — в стор моста (подписчики селектора) и в состояние; пусто (телефон, стенд) — только в состояние, стор не трогаем. */
function seedEnvs(q: URLSearchParams): PultEnv[] {
  const envs = parseEnvs(q);
  if (envs.length > 0) applyAppEnvs(envs);
  return envs;
}

function initialState(live: LiveSource | null): State {
  const q = new URLSearchParams(location.search);
  const view = parseView(q, ACTIVE_SESSION_ID);
  // живой режим начинается без подставных сессий и лент: иначе адрес закладки (?view=session&id=redesign) открывал
  // подставную ленту из мока, пока хаб не подключился (webview раньше хаба — Э2-3); список и ленты придут из источника
  // (уже полученные строки источник отдаёт сразу — рендер в строку в тестах и повторное открытие вкладки)
  const s: State = {
    view,
    filter: parseFilter(q.get('filter')),
    // строки живого списка неизменяемы (источник создаёт новые объекты) — та же ссылка, что у источника: sync()
    // видит «список не менялся» и не перерисовывает пульт на каждый батч печати
    sessions: live ? live.sessions : SESSIONS.map((x) => ({ ...x })),
    // живой режим: у каждой известной сессии — стартовый набор карточек (Э3-1), ленты придут из источника
    data: live ? Object.fromEntries(live.sessions.map((x) => [x.id, { feed: [], cards: liveCards() }])) : initialData(),
    cardsOn: live ? {} : Object.fromEntries(SESSIONS.map((x) => [x.id, true])),
    columnEdit: q.get('edit') === '1',
    picks: { model: 'sonnet', effort: 'mid', access: 'auto', mode: 'normal' },
    popover: (['env', 'ctx', 'model', 'effort', 'access'] as const).find((p) => p === q.get('popover')) ?? null,
    toast: null,
    draft: { project: 'perimeter', env: 'vps' },
    // в живом режиме «последней сессии» из макета нет: адрес вида ?view=session&id=redesign не должен вести в несуществующую
    lastSessionId: view.kind === 'session' ? view.id : live ? '' : ACTIVE_SESSION_ID,
    tasks: live ? [] : TASK_COLUMNS.map((col) => ({ ...col, tasks: col.tasks.map((t) => ({ ...t })) })),
    kbDraft: 'open',
    stash: {},
    draftCwd: '',
    livePick: null,
    liveProject: null,
    liveHarness: null,
    liveEffort: null,
    liveMode: null,
    // цели переноса и метка этой среды — от приложения (адрес страницы); в подставном режиме целей нет
    targets: live ? parseTargets(q).targets : [],
    env: parseTargets(q).env ?? serverLabel(),
    // среды приложения (селектор сайдбара): стартовый список — из адреса, дальше — событием моста (стор bridge)
    envs: seedEnvs(q),
    files: {},
    jump: null,
  };
  // стенд: ?moved=1 — состояние «после переезда» (кадр 4b)
  if (q.get('moved') === '1' && view.kind === 'session') {
    // лента — как на кадре: разговор уже идёт после переезда, карточек три
    s.data[view.id] = { feed: FEED_AFTER_MOVE, cards: CARDS.slice(0, 3) };
    Object.assign(s, moveTransform(s, view.id));
    s.toast = { id: 1, text: 'Сессия продолжается здесь — старая осталась на VPS', undoLabel: 'Отменить' };
  }
  return s;
}

/* ───── подставной агент ───── */
/** Ход по долям: каждая доля — таймер от текущего момента. */
function useRunTurn(patchFeed: (id: string, fn: (feed: FeedItem[]) => FeedItem[]) => void) {
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const later = useCallback((ms: number, fn: () => void) => {
    const t = setTimeout(() => { timers.current.delete(t); fn(); }, ms);
    timers.current.add(t);
  }, []);
  // при размонтировании таймеры хода гасятся — иначе он допишет в ленту, которой уже нет
  useEffect(() => { const set = timers.current; return () => { for (const t of set) clearTimeout(t); }; }, []);
  const runTurn = useCallback((id: string, beats: Beat[]) => {
    for (const b of beats) later(b.at, () => patchFeed(id, b.feed));
  }, [later, patchFeed]);
  return runTurn;
}

/**
 * live — источник живых данных (стенд: `?live=<адрес хаба>`): список сессий и лента открытой сессии приходят из
 * хаба, реплики и ответы на карточки уходят туда же; подставной агент не играет. Остальные экраны (задачи, база
 * знаний, поиск, настройки) в этом режиме пока на подставных данных.
 */
export function ConsoleProvider({ children, live }: { children: ReactNode; live?: LiveSource }) {
  const [state, setState] = useState<State>(() => initialState(live ?? null));
  const [prefs, setPrefsRaw] = usePrefs();
  const [settings, setSettings] = useState<Settings>(() => loadSettings(localStorage.getItem(SETTINGS_KEY), document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'));
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  // функция-обновление может вернуть то же состояние — тогда и React получает тот же объект (без перерисовки)
  const patch = useCallback((fn: (s: State) => Partial<State> | null) => {
    setState((prev) => { const p = fn(prev); return p ? (p === prev ? prev : { ...prev, ...p }) : prev; });
  }, []);
  const patchFeed = useCallback((id: string, fn: (feed: FeedItem[]) => FeedItem[]) => {
    patch((s) => { const d = s.data[id]; return d ? { data: { ...s.data, [id]: { ...d, feed: fn(d.feed) } } } : null; });
  }, [patch]);
  const runTurn = useRunTurn(patchFeed);

  /** Адрес — без перезагрузки: по нему открывается то же состояние (стенд, закладки). */
  const syncUrl = useCallback((v: View) => {
    const params = new URLSearchParams(viewParams(v));
    // адрес живого хаба (и сервер от приложения) — через адрес страницы: смена экрана его не стирает (закладка, обновление)
    for (const [k, val] of Object.entries(liveUrlParams())) params.set(k, val);
    history.replaceState(null, '', `${location.pathname}${params ? `?${params}` : ''}`);
  }, []);
  const go = useCallback((v: View, jump?: ItemJump | null) => { patch((s) => ({ view: v, popover: null, lastSessionId: s.view.kind === 'session' ? s.view.id : s.lastSessionId, ...(jump !== undefined ? { jump } : {}) })); syncUrl(v); }, [patch, syncUrl]);
  const clearJump = useCallback(() => patch(() => ({ jump: null })), [patch]);

  // сторона эффектов (лента, сценарий, таймеры) — вне функций-обновлений состояния: в StrictMode они вызываются дважды
  const startSession = useCallback((raw: string) => {
    const text = raw.trim();
    if (!text) return;
    const fresh = freshSession(titleFrom(text), state.draft.project, state.draft.env, settings.newSessionAccount);
    patch((s) => ({ sessions: [fresh.row, ...s.sessions], data: { ...s.data, [fresh.row.id]: { feed: [youItem(text)], cards: fresh.cards } }, cardsOn: { ...s.cardsOn, [fresh.row.id]: true }, popover: null, view: { kind: 'session', id: fresh.row.id }, lastSessionId: fresh.row.id }));
    syncUrl({ kind: 'session', id: fresh.row.id });
    runTurn(fresh.row.id, turn(text));
  }, [state.draft, settings.newSessionAccount, patch, runTurn, syncUrl]);
  // ─── живые данные ───
  // список сессий — из источника по каждому его изменению; ленты живых сессий в состоянии пульта не лежат: Feed и
  // телефон читают их из источника (useFeed) — печать в своей ленте не перерисовывает весь пульт, чужой поток не
  // трогает открытую ленту. Ничего не изменилось (чужая лента, тот же список) — то же состояние, React не рисует.
  // Экран, на который смотрели, пропал из списка — первый из живых (или «новая сессия», пока их нет)
  useEffect(() => {
    if (!live) return;
    const sync = (change: Change = { rows: false, feeds: [] }) => patch((s) => {
      const sessions = live.sessions;
      let data = s.data;
      // новая для пульта сессия — со стартовым набором карточек (Э3-1: «Изменения» и «Приложение» на данных хоста)
      for (const x of sessions) if (!data[x.id]) data = { ...data, [x.id]: { feed: [], cards: liveCards() } };
      const cur = s.view.kind === 'session' ? s.view.id : null;
      // «экран исчез» — только когда список от хаба уже получен: при загрузке по ссылке на сессию первый синк раньше списка
      // принимал её за пропавшую и уводил на «новую сессию» (закладка/обновление страницы)
      const lost = live.loaded && cur !== null && !sessions.some((x) => x.id === cur);
      const view = lost ? (sessions[0] ? { kind: 'session' as const, id: sessions[0].id } : { kind: 'new' as const }) : s.view;
      // выбранный для новой сессии проект удалили (здесь или в другом окне) — новая сессия заведётся без проекта
      const liveProject = s.liveProject !== null && live.loaded && !live.projects.some((p) => p.id === s.liveProject) ? null : s.liveProject;
      if (data === s.data && sessions === s.sessions && view === s.view && liveProject === s.liveProject) return s;
      void change;
      return { sessions, data, ...(liveProject !== s.liveProject ? { liveProject } : {}), ...(view !== s.view ? { view, lastSessionId: view.kind === 'session' ? view.id : s.lastSessionId } : {}) };
    });
    const off = live.subscribe(sync);
    sync();
    return off;
  }, [live, patch]);
  const lookingAt = state.view.kind === 'session' ? state.view.id : null;
  const liveKnows = live?.sessions.some((x) => x.id === lookingAt) === true;
  useEffect(() => {
    if (live && lookingAt && liveKnows && !live.isOpen(lookingAt)) void live.open(lookingAt).catch(() => undefined);
  }, [live, lookingAt, liveKnows]);

  const send = useCallback((raw: string) => {
    const text = raw.trim();
    if (!text) return;
    if (live) {
      // живой режим: реплика уходит хабу и вернётся в ленту записью самого сервера
      const fail = (e: unknown) => patch(() => ({ toast: { id: Date.now(), text: `Не отправилось: ${String((e as Error)?.message ?? e).slice(0, 160)}` } }));
      // название — из первых слов реплики, как у подставной (иначе у сессии хаба останется «сессия-<id>»);
      // проект выбран — хаб сам подставит его папку и дефолты (папку вручную тогда не шлём)
      if (state.view.kind === 'new') {
        const pick = state.livePick ? parsePick(state.livePick) : {};
        const where = state.liveProject ? { projectId: state.liveProject } : state.draftCwd.trim() ? { cwd: state.draftCwd.trim() } : {};
        // харнес (Э3-6): Claude — без поля; иначе — выбранный (отказ хоста словами — тостом: «Codex не найден…»);
        // усилие и режим (25.12) — пикерами композера новой сессии
        const harness = state.liveHarness !== null && state.liveHarness !== 'claude' ? { harness: state.liveHarness } : {};
        const extra = { ...(state.liveEffort !== null ? { effort: state.liveEffort } : {}), ...(state.liveMode !== null ? { permissionMode: state.liveMode } : {}) };
        void live.create(text, { name: titleFrom(text), ...where, ...pick, ...harness, ...extra }).then((r) => go({ kind: 'session', id: r.sessionId }), (e: unknown) => fail(harnessErrorText(e, state.liveHarness)));
        return;
      }
      if (state.view.kind === 'session') void live.send(state.view.id, text).catch(fail);
      return;
    }
    // экран «новая сессия» заводит сессию; открытая сессия — получает реплику в ленту
    if (state.view.kind === 'new') { startSession(text); return; }
    if (state.view.kind === 'session') {
      patchFeed(state.view.id, (feed) => [...feed, youItem(text)]);
      runTurn(state.view.id, turn(text));
    }
  }, [state.view, state.liveProject, state.draftCwd, state.livePick, state.liveHarness, state.liveEffort, state.liveMode, patchFeed, runTurn, startSession, live, patch, go]);

  // настройки открытой сессии на лету (25.12): пикеры композера → cmd:session.settings; отказ хоста (аккаунт между ходами —
  // BUSY, модель без усилия — EFFORT_UNSUPPORTED…) — словами тостом
  const setSessionSettings = useCallback((next: SettingsPatch) => {
    if (!live || state.view.kind !== 'session') return;
    void live.sessionSettings(state.view.id, next).catch((e: unknown) => patch(() => ({ toast: { id: Date.now(), text: settingsErrorText(e, next), icon: 'warn' } })));
  }, [live, state.view, patch]);

  const deleteSession = useCallback((sessionId: string) => {
    if (!live) return;
    void live.deleteSession(sessionId).catch((e: unknown) => patch(() => ({ toast: { id: Date.now(), text: `Не удалилась: ${String((e as Error)?.message ?? e).replace(/^[A-Z_]+: /, '').slice(0, 120)}` } })));
  }, [live, patch]);
  const interrupt = useCallback((sessionId: string) => {
    if (!live) return;
    void live.interrupt(sessionId).catch((e: unknown) => patch(() => ({ toast: { id: Date.now(), text: `Не остановилось: ${String((e as Error)?.message ?? e).replace(/^[A-Z_]+: /, '').slice(0, 120)}` } })));
  }, [live, patch]);
  const resolvePermission = useCallback((item: FeedPermission, answer: 'allow' | 'deny' | 'always' | string, answers?: Record<string, string>) => {
    if (state.view.kind !== 'session') return;
    // живой режим: ответ уходит хабу по id запроса, карточку снимет сам сервер (permission.result); харнес (Э3-6) —
    // вариантом карточки: явный id (кнопка из options) или allow/deny → первый разрешающий/отказной вариант агента
    if (live) {
      const pending = item as Partial<PendingPermission>;
      const decision = pickDecisionId(item, answer);
      void live.respond(state.view.id, pending?.requestId ?? '', decision.behavior, decision.id, answers)
        .catch((e: unknown) => patch(() => ({ toast: { id: Date.now(), text: `Ответ не ушёл: ${String((e as Error)?.message ?? e).slice(0, 160)}` } })));
      return;
    }
    patchFeed(state.view.id, (feed) => feed.filter((x) => x !== item));
    runTurn(state.view.id, permissionTurn(item, answer === 'deny' ? 'deny' : 'allow'));
  }, [state.view, patchFeed, runTurn, live, patch]);

  const showToast = useCallback((text: string, undoLabel?: string, extra?: Pick<Toast, 'open' | 'icon'>) => patch(() => ({ toast: { id: Date.now(), text, undoLabel, ...extra } })), [patch]);
  // подсказка от окна приложения (первое включение нового интерфейса, 24.12) — тостом внутри пульта, а не уведомлением старого
  useEffect(() => subscribeAppToast((text) => patch(() => ({ toast: { id: Date.now(), text } }))), [patch]);
  // среды приложения (25.12): окно шлёт список событием моста после handshake и при изменении — селектор сайдбара в курсе
  useEffect(() => subscribeAppEnvs(() => patch((s) => { const envs = appEnvs(); return envs === s.envs ? s : { envs }; })), [patch]);
  // сменить среду окна: мост perimeter:env.switch (окно меняет активную среду — пульт той среды откроется); отказ — тостом
  const switchEnv = useCallback((id: string) => {
    void switchEnvBridge(id).then((r) => { if (r !== null && !r.ok) patch(() => ({ toast: { id: Date.now(), text: `Среда не переключилась: ${r.message ?? 'окно не ответило'}`, icon: 'warn' } })); }, () => patch(() => ({ toast: { id: Date.now(), text: 'Среда не переключилась — окно приложения не ответило.', icon: 'warn' } })));
  }, [patch]);

  // уведомления (Э3-7c): сигналы источника → тост (всегда) и уведомление ОС (окно по мосту или браузер) — правила
  // lib/notify.ts; хук читает настройки, открытую сессию и фокус на момент сигнала через ref
  const notifyHost = useRef<NotifierHost>({ prefs: DEFAULT_NOTIFY_PREFS, openSessionId: null, toast: () => undefined });
  notifyHost.current = {
    prefs: { notifyTurn: settings.notifyTurn, notifyPermission: settings.notifyPermission, notifyOnlyAway: settings.notifyOnlyAway },
    openSessionId: state.view.kind === 'session' ? state.view.id : null,
    toast: (d) => showToast(d.toast, undefined, { icon: d.icon, ...(d.other ? { open: d.sessionId } : {}) }),
  };
  useNotifier(live ?? null, notifyHost);

  const value: Console = {
    ...state, ...state.picks, prefs, settings, active: null, current: null,
    live: live != null,
    source: live ?? null,
    setPrefs: (p) => { setPrefsRaw(p); if (p.theme && settingsRef.current.themeMode !== 'system') setSettings((s) => ({ ...s, themeMode: p.theme! })); },
    setSetting: (id, v) => setSettings((s) => ({ ...s, [id]: v })),
    go,
    setFilter: (f) => patch(() => ({ filter: f })),
    setPopover: (p) => patch(() => ({ popover: p })),
    clearJump,
    send, startSession, resolvePermission, deleteSession, interrupt, showToast,
    closeToast: () => patch(() => ({ toast: null })),
    toggleCards: () => patch((s) => (s.view.kind === 'session' ? { cardsOn: { ...s.cardsOn, [s.view.id]: !s.cardsOn[s.view.id] } } : null)),
    setColumnEdit: (on) => patch(() => ({ columnEdit: on })),
    removeCard: (cardId) => patch((s) => (s.view.kind === 'session' && s.data[s.view.id] ? { data: { ...s.data, [s.view.id]: { ...s.data[s.view.id]!, cards: s.data[s.view.id]!.cards.filter((c) => c.id !== cardId) } } } : null)),
    toggleCollapse: (cardId) => patch((s) => (s.view.kind === 'session' && s.data[s.view.id] ? { data: { ...s.data, [s.view.id]: { ...s.data[s.view.id]!, cards: s.data[s.view.id]!.cards.map((c) => (c.id === cardId ? { ...c, collapsed: !c.collapsed } : c)) } } } : null)),
    addCard: (kind) => patch((s) => (s.view.kind === 'session' && s.data[s.view.id] ? { data: { ...s.data, [s.view.id]: { ...s.data[s.view.id]!, cards: [...s.data[s.view.id]!.cards, { id: `c-${kind}-${Date.now().toString(36)}`, kind }] } } } : null)),
    moveCard: (from, to) => patch((s) => {
      if (s.view.kind !== 'session' || !s.data[s.view.id]) return null;
      const cards = [...s.data[s.view.id]!.cards];
      const [moved] = cards.splice(from, 1);
      if (!moved) return null;
      cards.splice(to, 0, moved);
      return { data: { ...s.data, [s.view.id]: { ...s.data[s.view.id]!, cards } } };
    }),
    // «Файлы» (живой режим, Э3-1): папка и просмотр файла — по сессии; открыть файл — значит открыть и карточку «Файлы»
    openFolder: (sessionId, path) => patch((s) => openFolderIn(s, sessionId, path)),
    openFile: (sessionId, path) => patch((s) => openFileIn(s, sessionId, path)),
    closeFile: (sessionId) => patch((s) => closeFileIn(s, sessionId)),
    // тост — только если переезд действительно произошёл (сессия на VPS и ещё не переезжала)
    moveHere: () => {
      if (state.view.kind !== 'session' || !moveTransform(state, state.view.id)) return;
      const id = state.view.id;
      patch((s) => moveTransform(s, id));
      showToast('Сессия продолжается здесь — старая осталась на VPS', 'Отменить');
    },
    undoMove: () => patch((s) => (s.view.kind === 'session' ? undoTransform(s, s.view.id) : null)),
    setPick: (p) => patch((s) => ({ picks: { ...s.picks, ...p } })),
    assignTask: (taskId, agent, color, intro) => {
      const text = intro.trim();
      const task = state.tasks.find((col) => col.tasks.some((t) => t.id === taskId))?.tasks.find((t) => t.id === taskId);
      if (!task || !text) return;
      // задача стала сессией: название — как у задачи, идёт на VPS, в ленте — вводная и ход агента
      const fresh = freshSession(task.title, 'perimeter', 'vps', agent);
      patch((s) => {
        const cur = s.tasks.find((col) => col.tasks.some((t) => t.id === taskId))?.tasks.find((t) => t.id === taskId);
        if (!cur) return null;
        const moved: typeof cur = { ...cur, agent: { name: agent, color }, step: 'вводная отправлена · ждёт первого шага', session: undefined, sessionId: fresh.row.id, time: 'сейчас', hi: true };
        return {
          tasks: s.tasks.map((col) => { const rest = col.tasks.filter((t) => t.id !== taskId); return { ...col, tasks: col.id === 'progress' ? [...rest, moved] : rest }; }),
          sessions: [fresh.row, ...s.sessions],
          data: { ...s.data, [fresh.row.id]: { feed: [youItem(text)], cards: fresh.cards } },
          cardsOn: { ...s.cardsOn, [fresh.row.id]: true },
        };
      });
      runTurn(fresh.row.id, turn(text));
    },
    resolveKbDraft: (r) => patch(() => ({ kbDraft: r })),
    setDraft: (p) => patch((s) => ({ draft: { ...s.draft, ...p } })),
    setDraftCwd: (cwd) => patch(() => ({ draftCwd: cwd })),
    setLivePick: (pick) => patch(() => ({ livePick: pick })),
    setLiveProject: (projectId) => patch(() => ({ liveProject: projectId })),
    setLiveHarness: (harness) => patch(() => ({ liveHarness: harness })),
    setLiveEffort: (effort) => patch(() => ({ liveEffort: effort })),
    setLiveMode: (mode) => patch(() => ({ liveMode: mode })),
    setSessionSettings,
    switchEnv,
  };
  // выбранная сессия и её данные — производные
  const openId = state.view.kind === 'session' ? state.view.id : null;
  value.active = openId === null ? null : state.sessions.find((s) => s.id === openId) ?? null;
  value.current = openId === null ? null : state.data[openId] ?? null;

  // настройки запоминаются и применяются: тема (система/тьма/свет), стекло, обои
  useEffect(() => { saveSettings(settings); }, [settings]);
  useEffect(() => {
    const d = document.documentElement;
    d.dataset.glass = settings.glass ? 'on' : 'off';
    d.dataset.wall = settings.wall;
    if (settings.themeMode !== 'system') setPrefsRaw({ theme: settings.themeMode });
  }, [settings.glass, settings.wall, settings.themeMode, setPrefsRaw]);
  useEffect(() => {
    if (settings.themeMode !== 'system') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = (): void => setPrefsRaw({ theme: mq.matches ? 'dark' : 'light' });
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [settings.themeMode, setPrefsRaw]);
  // тост без действия уходит сам через 6 с
  useEffect(() => {
    if (!state.toast || state.toast.undoLabel) return;
    const t = setTimeout(() => patch(() => ({ toast: null })), 6000);
    return () => clearTimeout(t);
  }, [state.toast, patch]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useConsole(): Console {
  const c = useContext(Ctx);
  if (!c) throw new Error('useConsole вне ConsoleProvider');
  return c;
}

const NO_FEED: FeedItem[] = [];

/**
 * Лента сессии: в живом режиме — из источника по подписке (та же ссылка, пока версия ленты не изменилась: печать
 * в чужой сессии не перерисовывает открытую ленту), в подставном — из состояния пульта.
 */
export function useFeed(sessionId: string | null): FeedItem[] {
  const c = useConsole();
  const source = c.source;
  const sub = useCallback((fn: () => void) => (source ? source.subscribe(() => fn()) : () => undefined), [source]);
  const snapshot = useCallback(() => (sessionId !== null && source ? source.feed(sessionId) : NO_FEED), [sessionId, source]);
  // серверный снимок — тот же: рендер в строку (тесты, тонкий десктоп) видит ленту источника
  const live = useSyncExternalStore(sub, snapshot, snapshot);
  return source ? live : (sessionId !== null ? c.data[sessionId]?.feed ?? NO_FEED : NO_FEED);
}
