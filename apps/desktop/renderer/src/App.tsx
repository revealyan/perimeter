import { useCallback, useEffect, useRef, useState } from 'react';
import { Sidebar } from './components/Sidebar';
import { NewSession } from './components/NewSession';
import { NewProjectDialog } from './components/NewProjectDialog';
import { SessionHeader } from './components/SessionHeader';
import { SettingsPage, type SettingsTab } from './components/settings/SettingsPage';
import { NotificationsPage } from './components/NotificationsPage';
import type { CommandId } from './components/SessionSearch';
import { SyncDialog } from './components/SyncDialog';
import { TransferDialog } from './components/TransferDialog';
import { Feed } from './components/Feed';
import { Composer } from './components/Composer';
import { TaskStrip, showTaskStrip } from './components/TaskStrip';
import { EffortPicker, ModelPicker, ModePicker, UltracodeToggle } from './components/SessionPickers';
import { StatusBar } from './components/StatusBar';
import { Panel } from './components/Panel';
import { PendingBar } from './components/Ask';
import { TooltipLayer } from './components/ui';
import { ClientSet, envLabel, envShort, loadActiveEnv, type EnvId } from './supervisor';
import { undoTransfer } from './lib/transferModel';
import { LOCAL, LOCAL_V2, betaNewUi, connections, localTransport } from './connections';
import { AUTO_POLL_MS, ports } from './ports';
import { answerHotkey, clampRect, normalizePanelState, panelHotkey, toggleTab, type PanelState, type PanelTab } from './lib/panelLayout';
import { extractPlan, fileChanges } from './lib/feedModel';
import { groupOf } from './lib/sessionGroups';
import { afterPaint, requestComposerInsert } from './composeBus';
import { COMPOSER_STYLE_KEY, draftKey, parseComposerStyle, type ComposerStyle } from './lib/composerModel';
import { localSupBusy } from './lib/localSup';
import { serverUpdateText } from './lib/updateModel';
import { isCold, sendHold } from './lib/wake';
import { applyTheme, loadTheme } from './lib/theme';
import { FOREIGN_SCAN_MS, loadSeen, newForeign, saveSeen } from './lib/foreignScan';
import { notifications } from './notifications';
import { useUpdate } from './lib/useUpdate';
import { SessionSearch } from './components/SessionSearch';
import { AddAccountDialog } from './components/AddAccountDialog';
import { V2Console } from './components/V2Console';

const PANEL_KEY = 'perimeter:panel';

/** Док по умолчанию: без сохранённого состояния — открыт только на широком окне (≥1500 px, развилка «Смеси»), с «Изменениями». */
export const DOCK_DEFAULT_MIN_WIDTH = 1500;
function loadPanel(): PanelState {
  let saved: string | null = null;
  try { saved = localStorage.getItem(PANEL_KEY); } catch { /* хранилище недоступно — по умолчанию */ }
  try {
    const s = normalizePanelState(saved === null ? null : JSON.parse(saved));
    if (saved === null && typeof window !== 'undefined' && window.innerWidth < DOCK_DEFAULT_MIN_WIDTH) return { ...s, open: false };
    return s;
  } catch { return normalizePanelState(null); }
}

/** Фокус в поле ввода — одиночные клавиши (Y/N/A) не перехватываем. */
function isEditable(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT';
}

export default function App() {
  const [, setTick] = useState(0);
  /** черновик новой сессии в центре (как в Claude Code Desktop): среда и проект, откуда пришли */
  const [draft, setDraft] = useState<{ env: EnvId; projectId?: string | null } | null>(null);
  /** диалог «Новый проект»: для какой среды и что сделать с созданным (выбрать в черновике) */
  const [newProject, setNewProject] = useState<{ env: EnvId; done?: (projectId: string) => void } | null>(null);
  /** настройки открыты: false — закрыты; true — «Общие»; id подключения или 'add' — сразу на нём */
  const [showSettings, setShowSettings] = useState<boolean | EnvId | 'add' | SettingsTab>(false);
  /** страница уведомлений в рабочей области (колокольчик в строке статуса) */
  const [showNotes, setShowNotes] = useState(false);
  // поиск сессий (Ctrl+K); foreign — открыть сразу «вне Perimeter» (из уведомления фонового поиска)
  const [search, setSearch] = useState<false | { foreign: boolean }>(false);
  /** страницы поверх рабочей области (настройки, уведомления) закрыть: Esc или уход куда-то — сессия, новая сессия */
  const closePages = () => { setShowSettings(false); setShowNotes(false); };
  /** синк проектов открыт для этой среды */
  const [syncEnv, setSyncEnv] = useState<EnvId | null>(null);
  /** перенос сессии (T-ряд): диалог открыт для этой сессии; done — тост с отменой */
  const [transfer, setTransfer] = useState<{ env: EnvId; sid: string } | null>(null);
  const [localSup, setLocalSup] = useState('');
  const [panel, setPanelState] = useState<PanelState>(loadPanel);
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  /** вид поля ввода: карточка или панель с ручкой (настройки) */
  const [composerStyle, setComposerStyleState] = useState<ComposerStyle>(() => parseComposerStyle(localStorage.getItem(COMPOSER_STYLE_KEY)));
  const setComposerStyle = (v: ComposerStyle) => {
    localStorage.setItem(COMPOSER_STYLE_KEY, v);
    setComposerStyleState(v);
  };
  const workRef = useRef<HTMLDivElement | null>(null);

  // Подключения (как в Happy): «Этот компьютер» есть всегда, VPS — подключаемые, их может быть несколько.
  // По клиенту на подключение, все подключены сразу; центр показывает среду выбранной сессии.
  const [, setConnTick] = useState(0);
  useEffect(() => { connections.start(); return connections.subscribe(() => setConnTick((t) => t + 1)); }, []);
  // автопроброс портов: новые dev-серверы на VPS — сюда, как в VS Code Remote SSH (только в приложении)
  useEffect(() => {
    ports.start();
    if (!ports.available) return;
    const t = setInterval(() => {
      for (const c of connections.list) if (c.enabled && c.kind === 'vps') void ports.autoPass(c.id, clientsRef.current!.get(c.id));
    }, AUTO_POLL_MS);
    return () => clearInterval(t);
  }, []);
  const enabledConns = connections.list.filter((c) => c.enabled);
  // в списке: VPS-подключения по порядку, «Этот компьютер» — последним
  const enabled: EnvId[] = [...enabledConns.filter((c) => c.kind === 'vps'), ...enabledConns.filter((c) => c.kind === 'local')].map((c) => c.id);
  const [activeEnvPref, setActiveEnvPref] = useState<EnvId>(loadActiveEnv);
  const activeEnv: EnvId = enabled.includes(activeEnvPref) ? activeEnvPref : (enabled[0] ?? LOCAL);
  const clientsRef = useRef<ClientSet | null>(null);
  if (!clientsRef.current) {
    const set = new ClientSet();
    set.onCreate = (c) => {
      // проекты одной среды обновились — у остальных пересчитываются предложения синка (пары локаль ↔ VPS)
      c.onProjectsChanged = () => { for (const o of set.all()) if (o !== c) o.recomputeSync(); };
      c.subscribe(() => setTick((t) => t + 1));
    };
    clientsRef.current = set;
  }
  const clients = clientsRef.current;
  // открыт черновик новой сессии — панель и баннеры работают с его подключением, а не с последним активным
  const [draftEnv, setDraftEnv] = useState<EnvId | null>(null);
  const panelEnv: EnvId = draft ? (draftEnv && enabled.includes(draftEnv) ? draftEnv : draft.env) : activeEnv;
  const client = clients.get(panelEnv);
  // для отладки в dev-сборке: хранилище активной среды и все подключения доступны из консоли
  if (import.meta.env.DEV) Object.assign(window, { __perimeter: client, __perimeterEnvs: clients, __connections: connections });

  const setActiveEnv = (env: EnvId) => {
    setActiveEnvPref(env);
    localStorage.setItem('perimeter:env', env);
  };
  // стек последних сессий для Ctrl+Tab (ротация: переключаемся на предыдущую, она становится первой)
  const recentRef = useRef<Array<{ env: EnvId; sid: string }>>([]);
  const selectSession = (env: EnvId, id: string) => {
    setDraft(null); // открыли сессию — черновик новой закрывается
    closePages(); // и страницы настроек/уведомлений — ушли смотреть сессию
    recentRef.current = [{ env, sid: id }, ...recentRef.current.filter((x) => !(x.env === env && x.sid === id))].slice(0, 12);
    clients.get(env).select(id);
    setActiveEnv(env);
  };
  /** К следующей ждущей сессии (циклично по всем средам); null — ждущих нет. */
  const jumpToWaiting = (): boolean => {
    const waiting: Array<{ env: EnvId; sid: string; at: number }> = [];
    for (const env of enabled) {
      for (const s of clients.get(env).sessions.values()) {
        if (!s.archived && groupOf(s) === 'waiting') waiting.push({ env, sid: s.id, at: s.lastActivity });
      }
    }
    if (waiting.length === 0) return false;
    waiting.sort((a, b) => b.at - a.at);
    const cur = waiting.findIndex((w) => w.env === activeEnvRef.current && clients.get(w.env).activeId === w.sid);
    const next = waiting[(cur + 1) % waiting.length]!;
    selectSession(next.env, next.sid);
    return true;
  };
  const openCreate = (env?: EnvId, projectId?: string | null) => {
    closePages(); // форма новой сессии живёт в рабочей области — под страницей настроек её не видно
    setDraft({ env: env ?? activeEnv, ...(projectId !== undefined ? { projectId } : {}) });
  };
  const activeEnvRef = useRef(activeEnv);
  activeEnvRef.current = activeEnv;

  const setPanel = useCallback((fn: (s: PanelState) => PanelState) => setPanelState(fn), []);

  // состояние панели — в localStorage (с небольшой задержкой: ресайз шлёт десятки обновлений)
  useEffect(() => {
    const t = setTimeout(() => localStorage.setItem(PANEL_KEY, JSON.stringify(panel)), 150);
    return () => clearTimeout(t);
  }, [panel]);

  // окно уменьшили — плавающая панель не уезжает за край
  useEffect(() => {
    const on = () => setPanel((s) => (s.dock === 'floating' ? { ...s, float: clampRect(s.float, { w: window.innerWidth, h: window.innerHeight }) } : s));
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, [setPanel]);

  // тема из настроек
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const apply = () => applyTheme(loadTheme(localStorage), document.documentElement, mq.matches);
    apply();
    // «как в системе»: смена системной темы меняет окно сразу
    mq.addEventListener('change', apply);
    window.addEventListener('perimeter:theme', apply);
    return () => {
      mq.removeEventListener('change', apply);
      window.removeEventListener('perimeter:theme', apply);
    };
  }, []);

  // ошибки команд (раньше — тосты поверх чата) → журнал уведомлений
  const errKey = enabled.map((e) => `${e}:${clients.get(e).lastError}`).join('|');
  useEffect(() => {
    for (const e of enabled) {
      const c = clients.get(e);
      if (!c.lastError) continue;
      notifications.push({ level: 'err', kind: 'link', env: e, title: c.lastError });
      c.dismissError();
    }
  }, [errKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // связь: оборвалась (после того как была) / восстановилась — одной записью на среду
  const connKey = enabled.map((e) => `${e}:${clients.get(e).status}`).join('|');
  const wasLive = useRef(new Map<EnvId, boolean>());
  useEffect(() => {
    for (const e of enabled) {
      const live = clients.get(e).status === 'live';
      // сервер v2 и бета с «новым интерфейсом» клиент не подключается намеренно (её показывает пульт) — «связь оборвалась» не про неё
      if (connections.get(e)?.ui === 'new' || connections.get(e)?.product === 'v2') { wasLive.current.delete(e); continue; }
      const was = wasLive.current.get(e);
      if (was === true && !live) notifications.push({ level: 'warn', kind: 'link', env: e, key: `conn:${e}`, title: 'связь оборвалась — переподключаюсь', text: 'сессии на сервере продолжают работать' });
      else if (was === false && live && notifications.list.find((n) => n.key === `conn:${e}`)?.level === 'warn') notifications.push({ level: 'ok', kind: 'link', env: e, key: `conn:${e}`, title: 'связь восстановлена' });
      if (live || was !== undefined) wasLive.current.set(e, live);
    }
  }, [connKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // обновление приложения скачано — в журнал с «перезапустить» (кнопка в строке статуса тоже есть)
  const appUpd = useUpdate();
  useEffect(() => {
    if (appUpd?.state === 'available' && appUpd.npm) notifications.push({ level: 'info', kind: 'update', key: 'app-update', title: `обновление ${appUpd.version ?? ''} готово`, text: 'поставится через npm: приложение закроется и запустится новым', action: { label: 'обновить', run: () => void window.perimeterIPC?.updateInstall?.() } });
    else if (appUpd?.state === 'available' && appUpd.manual) notifications.push({ level: 'info', kind: 'update', key: 'app-update', title: `обновление ${appUpd.version ?? ''} готово`, text: 'на macOS ставится вручную: скачайте и замените приложение', action: { label: 'скачать', run: () => void window.perimeterIPC?.updateInstall?.() } });
    else if (appUpd?.state === 'ready') notifications.push({ level: 'ok', kind: 'update', key: 'app-update', title: `обновление ${appUpd.version ?? ''} скачано`, text: 'поставится тихо при перезапуске или выходе', action: { label: 'перезапустить', run: () => void window.perimeterIPC?.updateInstall?.() } });
    else if (appUpd?.state === 'error') notifications.push({ level: 'warn', kind: 'update', key: 'app-update', title: 'обновление приложения не проверилось', ...(appUpd.message ? { text: appUpd.message } : {}) });
  }, [appUpd?.state, appUpd?.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // фоновый поиск сессий Claude Code вне Perimeter: при подключении среды и раз в 10 минут; новые — тостом
  const liveKey = enabled.filter((e) => clients.get(e).status === 'live').join(',');
  useEffect(() => {
    let stop = false;
    const scan = async () => {
      for (const env of liveKey ? liveKey.split(',') : []) {
        try {
          // то же — в стор: строка «Вне Perimeter · N» в сайдбаре (старый supervisor без поиска — молча)
          await clients.get(env).refreshForeign();
          const found = clients.get(env).foreign;
          const first = localStorage.getItem(`perimeter:foreign-seen:${env}`) === null;
          const { fresh, seen } = newForeign(found, loadSeen(localStorage, env), first);
          saveSeen(localStorage, env, seen);
          if (stop || fresh.length === 0) continue;
          notifications.push({ level: 'info', kind: 'session', env, key: `foreign:${env}`, title: `сессии вне Perimeter — ${fresh.length}`, text: 'запущены Claude Code напрямую; откроются здесь с историей', action: { label: 'показать', run: () => setSearch({ foreign: true }) } });
          if (typeof document !== 'undefined' && !document.hasFocus()) window.perimeterIPC?.notify('perimeter', `«${envLabel(env)}»: новых сессий Claude Code вне Perimeter — ${fresh.length}`);
        } catch { /* supervisor старой версии без поиска — молча */ }
      }
    };
    void scan();
    const t = setInterval(() => void scan(), FOREIGN_SCAN_MS);
    return () => { stop = true; clearInterval(t); };
  }, [liveKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // «не засыпать» (тумблер в настройках): пока хоть одна сессия работает или ждёт ответа
  const anyBusy = enabled.some((e) => [...clients.get(e).sessions.values()].some((s) => !s.archived && (s.state === 'working' || s.state === 'waiting_permission' || s.state === 'waiting_input' || s.state === 'initializing')));
  useEffect(() => {
    const on = localStorage.getItem('perimeter:keep-awake') === 'on';
    void window.perimeterIPC?.setKeepAwake?.(on && anyBusy).catch(() => undefined);
  }, [anyBusy]);

  // набор клиентов следует за списком подключений: включённые подключены, выключенные — нет, удалённые — забыты
  useEffect(() => {
    for (const c of connections.list) {
      const cl = clients.get(c.id);
      // сервер Perimeter v2 и «Этот компьютер» на v2 говорят по протоколу v2 — их показывает пульт v2 (V2Console),
      // клиент беты не подключаем (адрес хаба локальной v2 может ещё не прийти — null); сервер беты с «новым
      // интерфейсом» — тот же пульт на хабе-адаптере, клиент беты не нужен
      cl.setUrl(c.wsUrl ?? '');
      if (c.enabled && c.product !== 'v2' && c.ui !== 'new') cl.ensureConnected(); else cl.close();
    }
    for (const id of clients.ids()) if (!connections.get(id)) clients.drop(id);
  }, [clients, connections.list]);
  // локальный supervisor — только когда среду включили (и при старте окна), а не на каждое изменение списка: статус
  // локального supervisor'а тоже меняет список, и просьбы «запустить» шли на каждый мегабайт докачки (23.11)
  const localOn = connections.get(LOCAL)?.enabled === true;
  useEffect(() => {
    if (localOn) void window.perimeterIPC?.startLocalSupervisor(localTransport()).catch(() => undefined);
  }, [localOn]);
  // локальная v2 — то же: main при старте ничего не запускает; повторный вызов безопасен (один запуск за раз)
  const localV2On = connections.get(LOCAL_V2)?.enabled === true;
  useEffect(() => {
    if (localV2On) void window.perimeterIPC?.startV2Local?.().catch(() => undefined);
  }, [localV2On]);
  // сервер беты с «новым интерфейсом» (Н2): хаб-адаптер — процесс main, main при старте ничего не запускает — окно зовёт
  // само (повторный вызов безопасен: один запуск за раз). Общий переключатель «Интерфейс» (Настройки → Общие) и всякое
  // изменение списка пересчитывают ui записей: среде с «новым» — старт, среде, что его потеряла (переключили на «старый»,
  // транспорт стал «без портов») — стоп; выключенному и удалённому VPS хаб гасит main
  const betaNewIds = connections.list.filter((c) => c.enabled && betaNewUi(c)).map((c) => c.id).join(',');
  const betaNewPrev = useRef<string[]>([]);
  useEffect(() => {
    const now = betaNewIds ? betaNewIds.split(',') : [];
    for (const id of now) void window.perimeterIPC?.startBetaHub?.(id).catch(() => undefined);
    for (const id of betaNewPrev.current) if (!now.includes(id)) void window.perimeterIPC?.stopBetaHub?.(id).catch(() => undefined);
    betaNewPrev.current = now;
  }, [betaNewIds]);
  useEffect(() => () => { for (const c of clients.all()) c.close(); }, [clients]);

  useEffect(() => {
    const ipc = window.perimeterIPC;
    if (!ipc) return;
    let live = true;
    ipc.onLocalSupervisorStatus?.((s) => { if (live) { setLocalSup(s); connections.setLocalStatus(s); } })
      .then((initial) => { if (live && initial) { setLocalSup(initial); connections.setLocalStatus(initial); } })
      .catch(() => undefined);
    return () => { live = false; };
  }, []);

  const active = client.activeId ? client.sessions.get(client.activeId) : undefined;
  // выбран сервер Perimeter v2, «Этот компьютер» на v2 (запись local-v2 в списке, когда выбран продукт «v2») или сервер
  // беты с «новым интерфейсом»: рабочая область — пульт v2 (тот же, что на телефоне): сервер v2 — через туннель
  // подключения, свой компьютер на v2 — хаб из main, бета — хаб-адаптер из main
  const v2Conn = showNotes === false && showSettings === false ? connections.list.find((c) => c.id === activeEnv && (c.product === 'v2' || betaNewUi(c))) : undefined;
  const modal = showSettings !== false || syncEnv !== null || newProject !== null;
  useEffect(() => { setSelectedFile(null); }, [active?.id]);
  // страницы поверх рабочей области (настройки, уведомления): Esc закрывает (окно слушает после document и React —
  // диалог поверх страницы распоряжается Esc сам); уход куда-то (сессия в сайдбаре, Ctrl+N) закрывает selectSession/openCreate
  const pages = showSettings !== false || showNotes;
  const pageBlocked = syncEnv !== null || newProject !== null || search !== false;
  const toggleSettings = () => { setShowNotes(false); setShowSettings((v) => (v === false ? true : false)); };
  const toggleNotes = () => { setShowSettings(false); setShowNotes((v) => !v); };

  // горячие клавиши: свежие значения — через ref, слушатель один
  const latest = useRef({ active, modal, panel, envs: enabled, clients, pages, pageBlocked, toggleSettings });
  latest.current = { active, modal, panel, envs: enabled, clients, pages, pageBlocked, toggleSettings };
  const jumpToWaitingRef = useRef(jumpToWaiting);
  jumpToWaitingRef.current = jumpToWaiting;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { active: a, modal: m, panel: p, pages: pg, pageBlocked } = latest.current;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        if (e.code === 'KeyN') { e.preventDefault(); setDraft((d) => d ?? { env: activeEnvRef.current }); return; }
        if (e.code === 'Comma' || e.key === ',') { e.preventDefault(); latest.current.toggleSettings(); return; }
        // Ctrl+Tab — прыжок на предыдущую сессию (стек последних; повтор возвращает обратно)
        if (e.key === 'Tab') {
          e.preventDefault();
          const list = recentRef.current;
          const next = list[1];
          if (next) selectSession(next.env, next.sid);
          return;
        }
        // Ctrl+K — поиск сессий (как /resume в Claude Code)
        if (e.code === 'KeyK') { e.preventDefault(); setSearch({ foreign: false }); return; }
        // Ctrl+J — к следующей ждущей («Ждут тебя» по всем средам)
        if (e.code === 'KeyJ') { e.preventDefault(); jumpToWaitingRef.current(); return; }
      }
      // Esc закрывает страницу поверх рабочей области. Слушатель окна идёт после document и React: диалог,
      // который слушает раньше, либо поставил defaultPrevented, либо ещё открыт (pageBlocked) — не мешаем
      if (e.key === 'Escape' && pg && !pageBlocked && !e.defaultPrevented && !document.querySelector('.modal')) {
        e.preventDefault();
        closePages();
        return;
      }
      if (m) return;
      const hk = panelHotkey(e);
      if (hk) {
        e.preventDefault();
        if (hk === 'toggle') setPanel((s) => ({ ...s, open: !s.open, fullscreen: false }));
        else if (hk === 'fullscreen') setPanel((s) => ({ ...s, open: true, fullscreen: !s.fullscreen }));
        else setPanel((s) => toggleTab(s, hk.tab));
        return;
      }
      if (e.key === 'Escape' && p.open && p.fullscreen && !e.defaultPrevented) {
        e.preventDefault();
        setPanel((s) => ({ ...s, fullscreen: false }));
        return;
      }
      // Y / N / A — ответ на верхний запрос разрешения активной сессии
      const ans = answerHotkey(e);
      if (ans && a && !isEditable(e.target)) {
        const card = a.permissions.find((c) => !c.questions?.length);
        if (!card || a.permissions[0] !== card) return;
        e.preventDefault();
        if (ans === 'allow') client.respondPermission(a.id, card.requestId, 'allow');
        else if (ans === 'deny') client.respondPermission(a.id, card.requestId, 'deny');
        else client.alwaysAllowTool(a.id, card.requestId, card.toolName);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [client, setPanel]);

  // контекст и параметры запуска: опрос активной сессии раз в 20 с и сразу после хода. Активную берём из
  // хранилища в момент тика, а не из замыкания: эффект на первую смену сессии после запуска не срабатывал
  // (стенд 01.12) — интервал ходил по старой сессии, новая оставалась без контекста. Мгновенный запрос при
  // выборе делает сам клиент (select) — ему эффект не нужен.
  useEffect(() => {
    if (client.status !== 'live') return;
    const poll = () => { const id = client.activeId; if (id) { client.requestContext(id); client.requestRuntime(id); } };
    poll();
    const t = setInterval(poll, 20000);
    return () => clearInterval(t);
  }, [client, client.status, active?.id, active?.lastResult]);

  const openTab = (tab: PanelTab) => setPanel((s) => ({ ...s, open: true, tab }));
  const openChange = (path: string) => { setSelectedFile(path); openTab('changes'); };
  /** Прокрутить ленту к элементу (из панели); на весь экран — сначала свернуть. */
  // автообновление supervisor'а на серверах (main): ход — тостом; готово/не вышло — само скрывается через 12 с
  // вход в аккаунт прямо из сайдбара (свой компьютер без рабочего аккаунта)
  const [loginFor, setLoginFor] = useState<{ env: EnvId; profile: string } | null>(null);

  useEffect(() => window.perimeterIPC?.onServerUpdate?.((e) => {
    notifications.push({ level: e.state === 'failed' ? 'err' : e.state === 'done' ? 'ok' : 'info', kind: 'update', key: `srvupd:${e.connId}`, title: serverUpdateText(e, envLabel(e.connId)) });
  }), []);
  // список задач над полем ввода (как в Desktop): план активной сессии
  const activePlan = active ? extractPlan(active.items) : null;
  const reveal = (itemId: string) => {
    setPanel((s) => (s.fullscreen ? { ...s, fullscreen: false } : s));
    requestAnimationFrame(() => {
      const el = document.getElementById(`feed-${itemId}`);
      if (!el) return;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.classList.add('flash');
      setTimeout(() => el.classList.remove('flash'), 1400);
    });
  };

  /** «@ Упомянуть» из панели «Файлы»: строка ввода должна быть видна — на весь экран сворачиваем. */
  const mention = (text: string) => {
    setPanel((s) => (s.fullscreen ? { ...s, fullscreen: false } : s));
    afterPaint(() => requestComposerInsert(text));
  };

  const full = panel.open && panel.fullscreen;
  const projectName = active?.projectId ? client.projects.find((p) => p.id === active.projectId)?.name : undefined;
  const hasChanges = active ? fileChanges(active.items).length > 0 : false;
  /** Команды палитры Ctrl+K («Смесь»): всё, что раньше было разбросано по кнопкам. */
  const runCommand = (id: CommandId) => {
    setSearch(false);
    switch (id) {
      case 'new-session': openCreate(activeEnv); break;
      case 'new-project': setNewProject({ env: activeEnv }); break;
      case 'notifications': setShowNotes(true); break;
      case 'theme': {
        const cur = localStorage.getItem('perimeter:theme') === 'light' ? 'dark' : 'light';
        localStorage.setItem('perimeter:theme', cur);
        window.dispatchEvent(new Event('perimeter:theme'));
        break;
      }
      case 'compact': if (active) void client.compact(active.id); break;
      case 'stop': if (active) client.interrupt(active.id); break;
      default: if (id.startsWith('settings:')) setShowSettings(id === 'settings:new-server' ? 'add' : (id.slice(9) as SettingsTab));
    }
  };
  // ссылка в настройки из текста агента (perimeter://settings/… — Markdown шлёт событие «perimeter:command»): та же
  // палитра команд; через ref — команда видит текущее состояние, а не то, что было при подписке
  const runRef = useRef(runCommand);
  runRef.current = runCommand;
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      if (typeof id === 'string') runRef.current(id as CommandId);
    };
    window.addEventListener('perimeter:command', on);
    return () => window.removeEventListener('perimeter:command', on);
  }, []);
  const statusBar =<StatusBar client={client} session={active} tunnel={connections.get(activeEnv)?.status === 'подключён' ? 'up' : connections.get(activeEnv)?.status ?? ''} onTab={openTab} onSettings={toggleSettings} onNotes={toggleNotes} />;
  /** «Интерфейс → новый» (Общие старого окна или «Общие» пульта): настройки закрыть, рабочая область сразу — пульт: текущая среда, если у неё новый интерфейс, иначе первая такая («этот компьютер» первым). Владелец 24.12: «переключаем интерфейс — значит полностью весь». */
  const showConsole = (): void => {
    closePages();
    const cur = connections.get(activeEnv);
    if (cur && (cur.product === 'v2' || betaNewUi(cur))) return;
    const first = connections.list.find((c) => c.id === LOCAL && c.enabled && betaNewUi(c)) ?? connections.list.find((c) => c.enabled && betaNewUi(c));
    if (first) setActiveEnv(first.id);
  };

  return (
    <div className={`app ${full ? 'is-full' : ''}`}>
      {/* сервер Perimeter v2: пульт v2 со своим сайдбаром занимает рабочую область — сайдбар беты не дублируем */}
      {!full && !v2Conn && (
        <Sidebar
          clients={clients}
          envs={enabled}
          activeEnv={activeEnv}
          localSup={localSup}
          onSelect={selectSession}
          onCreate={openCreate}
          onNewProject={(env) => setNewProject({ env: env ?? activeEnv })}
          onAddConnection={() => setShowSettings('add')}
          onSync={setSyncEnv}
          onTransfer={(env, sid) => setTransfer({ env, sid })}
          onSearchAll={() => setSearch({ foreign: false })}
          onSearchForeign={() => setSearch({ foreign: true })}
          onLogin={(env, profile) => setLoginFor({ env, profile })}
          onOpenV2={setActiveEnv}
          onServerSettings={(env) => setShowSettings(env)}
        />
      )}
      {syncEnv && <SyncDialog client={clients.get(syncEnv)} onClose={() => setSyncEnv(null)} />}
      {transfer && (
        <TransferDialog
          clients={clients}
          envs={enabled}
          fromEnv={transfer.env}
          sessionId={transfer.sid}
          onDone={(r) => {
            const dst = clients.get(r.dstEnv);
            notifications.push({
              level: r.untracked > 0 ? 'warn' : 'ok', kind: 'session', env: r.srcEnv, key: `transfer:${r.dstSid}`,
              title: `сессия перенесена → ${envLabel(r.dstEnv)}${dst.sessions.get(r.dstSid) ? ` · «${dst.sessions.get(r.dstSid)!.name}»` : ''}`,
              ...(r.untracked > 0 ? { text: `новых файлов без git: ${r.untracked} — не переехали` } : {}),
              action: { label: 'отменить', run: () => {
                // отмена честна только пока на цели не начали работать (сессия «остывшая» после импорта)
                const moved = dst.sessions.get(r.dstSid);
                if (dst.status === 'live' && moved !== undefined && moved.state === 'dead') undoTransfer(clients.get(r.srcEnv), dst, r.srcSid, r.dstSid);
                else notifications.push({ level: 'warn', kind: 'session', title: 'перенос уже не отменить — на новом месте начали работать' });
              } },
            });
          }}
          onClose={() => setTransfer(null)}
        />
      )}
      {newProject && (
        <NewProjectDialog
          clients={clients}
          envs={enabled}
          initialEnv={newProject.env}
          onClose={() => setNewProject(null)}
          onCreated={(ids) => {
            const id = ids[newProject.env];
            if (id) newProject.done?.(id);
            setNewProject(null);
          }}
        />
      )}
      {loginFor && (() => {
        const c = clients.get(loginFor.env);
        const p = c.profiles.find((x) => x.name === loginFor.profile);
        return p ? <AddAccountDialog client={c} env={loginFor.env} loginProfile={p} onClose={() => setLoginFor(null)} /> : null;
      })()}
      {search !== false && (
        <SessionSearch
          clients={clients}
          envs={enabled}
          foreignFirst={search.foreign}
          hasActive={active !== undefined}
          onOpen={(env, sid) => selectSession(env, sid)}
          onCommand={runCommand}
          onClose={() => setSearch(false)}
        />
      )}
      {/* настройки — страницей в рабочей области («Смесь»): сайдбар и строка статуса остаются */}
      {showNotes ? (
        <div className="work settings">
          <NotificationsPage onClose={() => setShowNotes(false)} />
          {statusBar}
        </div>
      ) : showSettings !== false ? (
        <div className="work settings">
          <SettingsPage clients={clients} {...(typeof showSettings === 'string' ? { initial: showSettings } : {})} composerStyle={composerStyle} onComposerStyle={setComposerStyle} onClose={() => setShowSettings(false)} onOpenConsole={(id) => { setActiveEnv(id); setShowSettings(false); }} onUiPicked={(ui) => { if (ui === 'new') showConsole(); }} />
          {statusBar}
        </div>
      ) : v2Conn ? (
        // «Сервер» — настройки этого подключения: для сервера v2 — его страница (ssh), для «этого компьютера» — локальная среда (бета / v2)
        <V2Console key={v2Conn.id} conn={v2Conn} envs={enabled.map((id) => connections.get(id)).filter((c): c is NonNullable<typeof c> => Boolean(c))} onSelectEnv={setActiveEnv} onSettings={() => setShowSettings(v2Conn.id)} onGeneral={() => setShowSettings(true)} />
      ) : (
      <div className={`work ${panel.open && !full && panel.dock !== 'floating' ? `with-${panel.dock}` : ''}`} ref={workRef}>
        <main className="center" hidden={full}>
          {draft
            ? null
            : active
            ? <SessionHeader
                session={active}
                client={client}
                projectName={projectName}
                panelOpen={panel.open}
                panelTab={panel.tab}
                hasChanges={hasChanges}
                onTab={(t) => setPanel((s) => toggleTab(s, t))}
                onTogglePanel={() => setPanel((s) => ({ ...s, open: !s.open, fullscreen: false }))}
                onOpenSession={(id) => selectSession(activeEnv, id)}
              />
            : <header className="topbar"><div className="topbar-title"><span className="topbar-name">perimeter</span></div></header>}
          {client.status !== 'live' && (
            <div className="conn-banner" role="status">
              <span className="dot dot-amber" />
              {client.environment === 'local'
                ? `Локальный supervisor: ${localSup || 'нет связи'}${localSup === 'запущен' ? ' — подключаемся…' : ''}`
                : client.status === 'connecting' ? 'Подключаемся к supervisor…' : 'Нет связи с supervisor — переподключаемся. Сессии на сервере продолжают работать.'}
              {client.environment === 'local' && window.perimeterIPC && localSup !== 'запущен' && !localSupBusy(localSup) && (
                <button className="link-btn" onClick={() => void window.perimeterIPC?.startLocalSupervisor(localTransport())}>запустить</button>
              )}
              {!(client.environment === 'local' && localSupBusy(localSup)) && <button className="link-btn" onClick={() => client.reconnectNow()}>повторить</button>}
            </div>
          )}
          {draft
            ? <NewSession
                key={`${draft.env}:${draft.projectId ?? ''}`}
                clients={clients}
                envs={enabled}
                initial={draft}
                composerStyle={composerStyle}
                onCancel={() => setDraft(null)}
                onStarted={(env, sid) => { setDraft(null); selectSession(env, sid); }}
                onNewProject={(env, done) => setNewProject({ env, done })}
                onEnv={setDraftEnv}
              />
            : active
            ? <>
                <Feed session={active} client={client} onOpenChange={openChange} onOpenSession={(id) => selectSession(activeEnv, id)} />
                {showTaskStrip(activePlan) && <TaskStrip key={`tasks:${activeEnv}:${active.id}`} plan={activePlan} running={active.state === 'working'} onReveal={reveal} />}
                <Composer
                  key={`${activeEnv}:${active.id}`}
                  variant={composerStyle}
                  draftKey={draftKey(activeEnv, active.id)}
                  tools={<><ModelPicker session={active} client={client} /><EffortPicker session={active} client={client} /><UltracodeToggle session={active} client={client} /><ModePicker session={active} client={client} /></>}
                  disabled={client.status !== 'live'}
                  busy={active.state === 'working' || active.state === 'waiting_permission' || active.state === 'waiting_input'}
                  // будим при выборе: «спит» видно, только если разбудить заранее не вышло (лимит, старый supervisor)
                  hint={isCold(active.state) && active.waking === undefined ? 'Сессия спит — первое сообщение разбудит её с историей' : undefined}
                  hold={client.status === 'live' ? sendHold(active, Date.now()) : null}
                  onInput={() => client.wake(active.id, 'typing')}
                  onSend={(text, images) => client.sendText(active.id, text, images)}
                  onStop={() => client.interrupt(active.id)}
                />
              </>
            : <div className="empty">
                <h2>perimeter</h2>
                <p className="dim">Сессии живут на сервере и переживают обрывы связи.</p>
                <button className="btn primary" onClick={() => openCreate()}>Новая сессия</button>
                {client.status !== 'live' && <p className="dim">supervisor недоступен ({client.url}) — проверьте туннель</p>}
              </div>}
          {statusBar}
        </main>
        {panel.open && (
          <Panel
            state={panel}
            setState={setPanel}
            session={active}
            client={client}
            workRef={workRef}
            selectedFile={selectedFile}
            onSelectFile={setSelectedFile}
            onReveal={reveal}
            onMention={mention}
          />
        )}
      </div>
      )}
      {full && (
        <div className="full-foot">
          {active && <PendingBar session={active} client={client} onOpenFeed={() => setPanel((s) => ({ ...s, fullscreen: false }))} />}
          {statusBar}
        </div>
      )}
      <TooltipLayer />
    </div>
  );
}
