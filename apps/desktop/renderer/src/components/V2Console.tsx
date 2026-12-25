// Рабочая область Perimeter v2: пульт v2 (apps/web — тот же, что открывается на телефоне) в <webview> по схеме
// app://perimeter. Хаб сервера — через ssh-туннель подключения (?live=ws://127.0.0.1:<порт>): транспорт и есть доверие,
// приложение — администратор (спаривает устройства из «Настройки → Доступ» пульта тоже). «Этот компьютер» на v2 —
// хаб из main (V2Local, адрес со статусом по IPC), Origin app://perimeter — локальное соединение, хаб пускает его без
// ключа; webview открывается только при «запущен» (хаб слушает): пульт запрашивает список сессий один раз при первой
// попытке, и открывайся он раньше — остался бы на подставной сессии; до того — статус и «Запустить». На стенде без
// Electron — заглушка.
// Сервер беты с «новым интерфейсом» (Н2, 22.12) — тот же пульт на хаб-адаптере «бета → хаб» (main/beta-hub.mjs: процесс
// main, подключается к supervisor'у беты — туннель подключения или локальный supervisor «порт»; вид с адресом — по IPC
// так же, как у V2Local). «Запустить» — хаб-адаптера; «этот компьютер» без запущенного supervisor'а — сначала он
// (транспорт «порт»), затем хаб (кнопка и в шапке, пока хаб «запускается…»); сервер — через мост как есть (bridge=1&conn=<id>:
// проброс портов работает для любого подключения), «этот компьютер» — bridge=local&conn=local.
// Перенос сессий (Э2-7): пульт подключён к одному хабу, цели — другие среды v2, до которых окно дотягивается из
// этого же webview (Origin app://perimeter — локальное соединение на любом из них): приложение передаёт их странице
// параметром `targets` (все остальные включённые среды v2 с адресом: серверы v2 — туннель ws://127.0.0.1:<порт>,
// «Этот компьютер» на v2 — хаб из вида V2Local, когда запущен), а текущую среду — параметром `env` (метка источника
// для подписи «переехала из …» на цели). Без envs (стенд, старый вызов) — адрес как раньше, без целей. Среды беты
// с новым интерфейсом целями не становятся (адаптер перенос не объявляет).
// Проброс портов (Э3-4): карточка «Приложение» пульта просит окно пробросить порт сервера — мост MessagePort
// (lib/pultBridge.ts): адрес пульта получает `bridge=1&conn=<id>` (сервер: мост есть, среда — та, что открыта) или
// `bridge=local` («этот компьютер»: адреса открываются напрямую, мост на любой проброс отвечает «local»); без
// параметра (телефон, стенд) пульт моста не ждёт. allowpopups: window.open / target=_blank пульта — во внешний
// браузер (обработчик в main на webContents гостя).
// Шапки окна нет (владелец 25.12: «выбор сервера почему-то всё ещё сверху, будто часть старого запускается»): пульт
// занимает всё окно; селектор сред («Этот компьютер ▾», список серверов) — в сайдбаре пульта: список окно передаёт
// адресом (`envs=<json>`, обновление — событием моста perimeter:envs), выбор — мостом perimeter:env.switch →
// App.setActiveEnv. Пункты бывшего меню «…» разошлись: настройки приложения, старый интерфейс и перезагрузка пульта —
// «Настройки → Приложение» пульта (мост perimeter:app.settings / ui.set / pult.reload), страница сервера — оттуда же.
// Адрес хаба и его состояние, когда всё хорошо, — не показываются; «запускается… / упал / не запущен / нет связи» —
// компактной строкой-уведомлением над пультом с кнопкой действия («Запустить», «Повторить»), исчезает, когда всё хорошо.
// «Настройки» пульта — его собственные; интерфейс приложения пульт переключает через мост (perimeter:ui.set → host.setUi).
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Conn } from '../connections';
import { connections, takePultToast } from '../connections';
import { attachPultBridge, envsForPult, type PultDetach, type PultEnv, type PultHost } from '../lib/pultBridge';
import { Icon } from './Icon';

type Webview = HTMLElement & { reloadIgnoringCache?: () => void; contentWindow: Window | null };

/** Куда пульт может перенести сессию: остальные включённые среды v2 с адресом хаба (серверы v2 — туннель, «этот компьютер» на v2 — запущен). */
export function v2TransferTargets(conn: Conn, envs: Conn[]): Array<{ id: string; name: string; wsUrl: string }> {
  return envs
    .filter((c): c is Conn & { wsUrl: string } => c.id !== conn.id && c.product === 'v2' && c.enabled !== false && typeof c.wsUrl === 'string' && c.wsUrl.startsWith('ws://'))
    .map((c) => ({ id: c.id, name: c.name, wsUrl: c.wsUrl }));
}

/** Параметры моста в адресе пульта (Э3-4): сервер — мост есть, среда по conn («Этот компьютер» — bridge=local). */
export function bridgeParams(conn: Conn): { bridge: 'local' | '1'; conn: string } {
  return { bridge: conn.kind === 'local' ? 'local' : '1', conn: conn.id };
}

/** Сервер беты с «новым интерфейсом»: пульт v2 на хабе-адаптере (адрес — из вида BetaHub, не туннель). */
export const betaNewUi = (conn: Conn): boolean => conn.product !== 'v2' && conn.ui === 'new';

/** Куда пульт подключается: хаб v2 (туннель подключения / V2Local) или хаб-адаптер беты (вид BetaHub). */
export const consoleWsUrl = (conn: Conn): string | null => (betaNewUi(conn) ? conn.hub?.wsUrl ?? null : conn.wsUrl);

/** Список сред для селектора пульта (в адресе страницы и событием моста): открываемые новым интерфейсом и «без портов». */
export const pultEnvs = (envs: Conn[]): PultEnv[] => envsForPult(envs);

/** `envs=<json>` — список сред в адресе страницы пульта (стартовый; свежий — событием моста после handshake). */
export const envsParam = (envs: Conn[]): string => JSON.stringify(pultEnvs(envs));

export function v2ConsoleUrl(conn: Conn, envs?: Conn[]): string | null {
  try {
    const ws = consoleWsUrl(conn);
    if (!ws) return null;
    const port = new URL(ws).port;
    if (!port) return null;
    // server — адрес сервера для карточек пульта (страница app://perimeter своего адреса не знает): домен или хост;
    // для «этого компьютера» — имя записи
    const server = conn.publicDomain?.trim() || conn.host || conn.name;
    const bridge = bridgeParams(conn);
    const base = `app://perimeter/index.html?live=${encodeURIComponent(`ws://127.0.0.1:${port}`)}&server=${encodeURIComponent(server)}&bridge=${bridge.bridge}&conn=${encodeURIComponent(bridge.conn)}`;
    if (!envs) return base;
    const targets = v2TransferTargets(conn, envs);
    return `${base}&env=${encodeURIComponent(conn.name)}${targets.length > 0 ? `&targets=${encodeURIComponent(JSON.stringify(targets))}` : ''}&envs=${encodeURIComponent(envsParam(envs))}`;
  } catch {
    return null;
  }
}

/** Локальная v2 запущена: хаб слушает («запущен · ws://…»). */
export const v2LocalRunning = (conn: Conn): boolean => conn.status?.startsWith('запущен') === true;
/** Локальной v2 нет («не запущен», «не запущен: …», «остановлен», «упал…») — «Запустить» имеет смысл; «запускается…» — ждём. */
export const v2LocalDown = (conn: Conn): boolean => conn.status === undefined || /^(упал|не запущен|остановлен)/.test(conn.status);

/** Откуда статус хаба: «этот компьютер» на v2 — сама запись (вид V2Local), сервер беты с новым интерфейсом — вид хаба-адаптера. */
const hubStatusOf = (conn: Conn): { status: string | undefined; wsUrl: string | null } => (betaNewUi(conn) ? { status: conn.hub?.status, wsUrl: conn.hub?.wsUrl ?? null } : { status: conn.status, wsUrl: conn.wsUrl });


/** Строка-уведомление над пультом (только когда что-то не так): тон, слова, действие; detail — сырой статус целиком (подсказкой). */
export interface V2Notice { tone: 'info' | 'warn'; text: string; detail?: string; action?: { label: string; run: () => void } }

export function V2Console({ conn, envs, onSelectEnv, onSettings, onGeneral }: { conn: Conn; envs: Conn[]; onSelectEnv: (id: string) => void; onSettings: () => void; onGeneral: () => void }) {
  const ipcM = typeof window === 'undefined' ? undefined : window.perimeterIPC;
  const local = conn.kind === 'local';
  const betaNew = betaNewUi(conn);
  // хаб из main (V2Local или хаб-адаптер): готовность — по статусу процесса, а не туннеля
  const ownHub = local || betaNew;
  const hub = hubStatusOf(conn);
  const src = v2ConsoleUrl(conn, envs);
  const running = ownHub ? v2LocalRunning({ status: hub.status } as Conn) : conn.status === 'подключён';
  // webview в DOM: адрес известен, а для хаба из main — только при «запущен» (ниже); слушатели dom-ready цепляем
  // при каждом монтировании — для локального src появляется раньше («запускается…»), и по [src] эффект бы не перезапустился
  const showWebview = src !== null && (!ownHub || running);
  const ref = useRef<HTMLElement | null>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState('');
  useEffect(() => {
    const w = ref.current as Webview | null;
    if (!w) return;
    const ok = () => { setReady(true); setFailed(''); };
    const bad = (e: { errorCode?: number; errorDescription?: string; isMainFrame?: boolean }) => { if (e.isMainFrame !== false) setFailed(e.errorDescription || `код ${e.errorCode}`); };
    w.addEventListener('dom-ready', ok);
    w.addEventListener('did-fail-load', bad as EventListener);
    return () => { w.removeEventListener('dom-ready', ok); w.removeEventListener('did-fail-load', bad as EventListener); };
  }, [src, showWebview]);
  // адрес изменился (хаб перезапустился на другом порту) или webview ушёл и вернулся — прежние «готово»/«не загрузился» не про эту страницу
  useEffect(() => { setReady(false); setFailed(''); }, [src, showWebview]);
  const reload = (): void => (ref.current as Webview | null)?.reloadIgnoringCache?.();
  // мост проброса портов (Э3-4) и мост к самому приложению (интерфейс, настройки окна, среды, перезагрузка) — на webview
  // открытой среды; при смене адреса или среды пересоздаётся (dom-ready нового документа — новый порт). Без forwardPort
  // в мосте (стенд без Electron) не цепляем — пульту там отвечать нечем. host — через ref: мост живёт с дом-реди, а props
  // (настройки окна, список сред) — каждый рендер новые
  const hostRef = useRef<PultHost>({ setUi: () => undefined, ui: () => null, openSettings: () => undefined });
  const envsRef = useRef(envs);
  envsRef.current = envs;
  hostRef.current = {
    setUi: (ui) => connections.setBetaUi(ui),
    ui: () => (betaNew ? (conn.ui === 'old' ? 'old' : 'new') : null),
    openSettings: (tab) => (tab === 'servers' ? onSettings() : onGeneral()),
    switchEnv: (id) => {
      // среда — только из списка окна (включённая); остальное — отказ словами, пульт покажет тост
      if (!envsRef.current.some((c) => c.id === id && c.enabled !== false)) throw new Error(`среды «${id}» нет в списке окна`);
      onSelectEnv(id);
    },
    reload,
  };
  const host: PultHost = useMemo(() => ({
    setUi: (ui) => hostRef.current.setUi(ui),
    ui: () => hostRef.current.ui(),
    openSettings: (tab) => hostRef.current.openSettings(tab),
    switchEnv: (id) => hostRef.current.switchEnv!(id),
    reload: () => hostRef.current.reload!(),
  }), []);
  // список сред пульту: событием после handshake и при каждом изменении списка (имя, «без портов», включена) — без
  // перезагрузки страницы; в адресе `envs` — та же копия для первой загрузки (список меняют со страницы настроек окна,
  // где пульт не смонтирован, — так что смена адреса и перезагрузка webview на практике не случаются)
  const envsJson = envsParam(envs);
  const detachRef = useRef<PultDetach | null>(null);
  const envsGetterRef = useRef<() => PultEnv[]>(() => pultEnvs(envsRef.current));
  envsGetterRef.current = () => pultEnvs(envsRef.current);
  useEffect(() => {
    const w = ref.current as Webview | null;
    const i = ipcM;
    if (!w || !i?.forwardPort) { detachRef.current = null; return; }
    const detach = attachPultBridge(w, { connId: conn.id, local, ipc: i, host, toast: takePultToast, envs: () => envsGetterRef.current() });
    detachRef.current = detach;
    return () => { detachRef.current = null; detach(); };
  }, [src, showWebview, conn.id, local, ipcM, host]);
  useEffect(() => { detachRef.current?.envs(); }, [envsJson]);
  const status = betaNew
    ? (hub.status ?? 'не запущен')
    : local ? (conn.status ?? 'не запущен') : conn.status === 'подключён' ? 'ssh ✓' : conn.status ? `ssh: ${conn.status}` : 'ssh';
  const down = ownHub && v2LocalDown({ status: hub.status } as Conn);
  const starting = ownHub && !running && !down;
  // «этот компьютер» с новым интерфейсом: пульту нужен локальный supervisor (транспорт «порт»); его нет (не запущен,
  // остановлен, упал) — «Запустить» поднимает его и хаб-адаптер
  const supDown = betaNew && local && v2LocalDown({ status: conn.status } as Conn);
  const start = () => void (async () => {
    if (supDown) await ipcM?.startLocalSupervisor?.('tcp').catch(() => undefined);
    await (betaNew ? ipcM?.startBetaHub?.(conn.id) : ipcM?.startV2Local?.())?.catch(() => undefined);
  })();
  const canStart = betaNew ? Boolean(ipcM?.startBetaHub) : Boolean(ipcM?.startV2Local);
  // что не так — словами для человека (без «хаб-адаптера» и адресов); сырой статус — подсказкой на строке.
  // supervisor не запущен — важнее статуса хаба: одному ему не с чем работать, «Запустить» поднимет обоих
  const crashed = hub.status?.startsWith('упал') === true;
  const what = betaNew ? 'Пульт' : 'Perimeter v2 на этом компьютере';
  const blocked = down || supDown;
  const supText = 'Supervisor на этом компьютере не запущен — «Запустить» поднимет его и пульт.';
  const notice: V2Notice | null = !ipcM ? null
    : ownHub && !running
      ? blocked
        ? { tone: 'warn', text: supDown ? supText : crashed ? `${what} упал — перезапускаю сам, откроется здесь через несколько секунд.` : `${what} не запущен.`, detail: supDown ? (conn.status ?? status) : status, ...(blocked && canStart ? { action: { label: 'Запустить', run: start } } : {}) }
        : { tone: 'info', text: `${what} запускается — откроется здесь сам.`, detail: status }
      : failed
        ? { tone: 'warn', text: `Пульт не загрузился (${failed}).`, action: { label: 'Повторить', run: reload } }
        : supDown
          ? { tone: 'warn', text: 'Supervisor на этом компьютере не запущен — «Запустить» поднимет его.', detail: conn.status, ...(canStart ? { action: { label: 'Запустить', run: start } } : {}) }
          : !ownHub && conn.status !== 'подключён'
            ? { tone: 'warn', text: conn.status ? `Нет связи с сервером — ${conn.status}.` : 'Нет связи с сервером.', ...(ipcM?.transportOpen ? { action: { label: 'Повторить', run: () => void ipcM.transportOpen?.(conn.id).catch(() => undefined) } } : {}) }
            : null;
  // заглушка без webview (хаб из main не запущен): заголовок и одна строка — кнопка уже в уведомлении над пультом
  const idleTitle = supDown ? 'Пульт не запущен' : crashed ? `${what} перезапускается…` : down ? `${what} не запущен` : `${what} запускается…`;
  const idleText = supDown
    ? 'Новому интерфейсу нужен supervisor этого компьютера — «Запустить» поднимет его.'
    : starting ? 'Пульт откроется здесь сам.' : crashed ? 'Перезапускаю сам, с паузой до 30 с.' : 'Пульт откроется здесь, когда запустится.';
  const title = betaNew ? 'Новый интерфейс' : 'Perimeter v2'; // заглушки ниже
  return (
    // шапки нет (25.12): селектор сред и всё меню «…» — в сайдбаре и настройках пульта; над webview — только уведомление,
    // когда что-то не так; всё остальное место — пульт
    <div className="work v2-work" aria-label={`Пульт ${conn.name}`} data-env={conn.id}>
      {notice && (
        <div className={`v2notice ${notice.tone}`} role="status" data-tip={notice.detail}>
          <Icon name={notice.tone === 'info' ? 'loader' : 'alert'} size={14} />
          <span className="v2notice-text">{notice.text}</span>
          {notice.action && <button type="button" className={`btn sm${notice.tone === 'warn' ? ' primary' : ''}`} onClick={notice.action.run}>{notice.action.label}</button>}
        </div>
      )}
      {!ipcM ? (
        <div className="empty">
          <h2>{title}</h2>
          <p className="dim">{local ? 'Perimeter v2 на этом компьютере запускает приложение (нужен Electron) — на стенде его нет.' : 'Пульт v2 открывается в приложении (нужен туннель подключения).'}</p>
        </div>
      ) : ownHub && !running ? (
        // хаб из main не запущен (или запускается, или упал — перезапустит с паузой): пульт не открываем — его
        // первая попытка соединения с ещё не слушающим хабом стоит дорого (список сессий пульт запрашивает один раз),
        // откроем при «запущен». Что происходит — уведомлением (с кнопкой); здесь — заголовок и строка
        <div className="empty v2-local" role="status" data-v2-status={status}>
          <h2>{idleTitle}</h2>
          <p className="dim">{idleText}</p>
          {blocked && canStart && <button className="btn primary" onClick={start}>Запустить</button>}
        </div>
      ) : src ? (
        <>
          {!ready && !failed && <div className="v2-hint dim" role="status"><Icon name="loader" size={14} /> Открываю пульт…</div>}
          {/* allowpopups — presence-атрибут (строкой: React для него true в DOM не пишет): window.open пульта — в main */}
          <webview ref={ref} src={src} partition={`persist:v2-${conn.id}`} allowpopups={'' as unknown as boolean} className={`v2-webview${ready && !failed ? ' is-ready' : ''}`} />
        </>
      ) : (
        <div className="empty">
          <h2>{title}</h2>
          <p className="dim">{betaNew ? 'Пульт откроется, когда запустится.' : 'Пульт v2 открывается в приложении (нужен туннель подключения).'}</p>
        </div>
      )}
    </div>
  );
}
