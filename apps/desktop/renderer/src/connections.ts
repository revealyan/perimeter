// Подключения (как в Happy): «Этот компьютер» есть всегда, VPS — подключаемые, их может быть несколько.
// В приложении список держит Electron (~/.perimeter-client/connections.json, ssh-туннель на каждое подключение);
// в браузерном стенде без Electron — localStorage (perimeter:dev-connections), чтобы проверять несколько VPS.
// «Этот компьютер» — двух поколений: бета (supervisor, LOCAL) или Perimeter v2 (хост и хаб — процессы main, пульт v2
// в рабочей области, LOCAL_V2); в списке одна запись — по выбранному продукту (perimeter:local-product, Э2-3).
import { shortNames } from './lib/envNames';

export const LOCAL = 'local';
/** «Этот компьютер» на v2: в списке вместо LOCAL, когда выбран продукт «v2»; адрес хаба приходит со статусом из main. */
export const LOCAL_V2 = 'local-v2';

export interface ConnInput {
  name: string;
  host: string;
  port?: number;
  user: string;
  /** путь к ключу ssh на этой машине (сам ключ никуда не передаётся) */
  privateKey?: string;
  /** порт supervisor'а на VPS (по умолчанию 8790) */
  remotePort?: number;
  /** под кем работает supervisor при входе под root (установщик, АДР 004) */
  serviceUser?: string;
  /** 'tcp' — локальный порт → ssh-проброс → websocket (как раньше); 'stdio' — кадры по строкам через ssh-канал, без портов */
  transport?: Transport;
  /** что ставится на сервере: 'v2' — Perimeter v2 (хаб на 8792, пульт v2 в рабочей области); 'beta' — supervisor */
  product?: 'beta' | 'v2';
  /** публичный адрес пульта v2 (после «Публичного доступа») */
  publicDomain?: string;
}

/** Транспорт до supervisor'а: 'tcp' (порт на этой машине) или 'stdio' (кадры по строкам через канал ssh / pipes процесса). */
export type Transport = 'tcp' | 'stdio';
const LOCAL_TRANSPORT_KEY = 'perimeter:local-transport';
/** продукт локальной среды: 'beta' | 'v2' (рядом с транспортом беты) */
const LOCAL_PRODUCT_KEY = 'perimeter:local-product';
export type LocalProduct = 'beta' | 'v2';

/** Вид локальной среды v2 из main (v2-local.mjs): статус строкой и адрес хаба (null — не запущен). */
export interface V2LocalView {
  status: string;
  wsUrl: string | null;
  hostPort: number | null;
  hubPort: number | null;
  version: string | null;
}

/**
 * Транспорт локальной среды: по умолчанию stdio (владелец 02.12: «на локалке по дефолту стдио») — если мост умеет
 * (новое приложение); на стене без Electron и в старом приложении — tcp.
 */
export function localTransport(): Transport {
  const saved = localStorage.getItem(LOCAL_TRANSPORT_KEY);
  if (saved === 'tcp' || saved === 'stdio') return saved;
  return ipc()?.transportOpen ? 'stdio' : 'tcp';
}

export function setLocalTransport(t: Transport): void {
  localStorage.setItem(LOCAL_TRANSPORT_KEY, t);
}

/**
 * Продукт локальной среды: 'beta' — supervisor (по умолчанию: в пульте v2 инструментов беты пока нет), 'v2' — Perimeter
 * v2. Без моста к v2 (стенд, старое приложение) сохранённое «v2» не работает — остаётся бета.
 */
export function localProduct(): LocalProduct {
  return localStorage.getItem(LOCAL_PRODUCT_KEY) === 'v2' && ipc()?.startV2Local ? 'v2' : 'beta';
}

// ─── Интерфейс беты: «старый» (клиент беты) | «новый» (пульт v2 на хабе-адаптере, Н2) — один переключатель на всё
// приложение (владелец 24.12: «а почему интерфейс выбирается исходя из сервера, че-т не понимаю»). Технически адаптер
// нужен каждой среде свой (у каждого свой supervisor), для человека — один выбор в «Настройки → Общие».
export type BetaUi = 'old' | 'new';
/** perimeter:beta-ui → 'old' | 'new' — общий переключатель; раньше хранил карту { <id среды>: 'new' } — мигрирует при чтении */
const BETA_UI_KEY = 'perimeter:beta-ui';
/** подсказка «пульт открывается в рабочей области» уже показана (один раз — при первом включении нового интерфейса) */
const BETA_UI_HINT_KEY = 'perimeter:beta-ui-hint';
/** транспорт локальной среды до «нового интерфейса» — вернуть, когда вернулись на старый */
const SAVED_TRANSPORT_KEY = 'perimeter:local-transport-saved';

/** Вид хаба-адаптера «бета → хаб» из main (beta-hub.mjs): статус строкой, адрес хаба (null — не запущен), где бета. */
export interface BetaHubView {
  status: string;
  wsUrl: string | null;
  hubPort: number | null;
  upstream: string | null;
  version: string | null;
}

/** Мост умеет хаб-адаптер (новое приложение): без него выбор «новый» не действует. */
export const canBetaUi = (): boolean => typeof ipc()?.startBetaHub === 'function';

/**
 * Общий переключатель из хранилища: 'old' по умолчанию. Старый вид ключа — карта по средам { <id>: 'new' } (до 24.12
 * интерфейс выбирался на каждом сервере): общий = «новый», если хоть у одной среды был «новый»; ключ переписываем новым
 * видом сразу. Битое — старый.
 */
export function betaUiPref(): BetaUi {
  const raw = localStorage.getItem(BETA_UI_KEY);
  if (raw === 'new') return 'new';
  if (raw === null || raw === 'old') return 'old';
  let ui: BetaUi = 'old';
  try {
    const m = JSON.parse(raw) as unknown;
    if (m !== null && typeof m === 'object' && !Array.isArray(m) && Object.values(m as Record<string, unknown>).some((v) => v === 'new')) ui = 'new';
  } catch { /* битый — старый */ }
  try { localStorage.setItem(BETA_UI_KEY, ui); } catch { /* хранилище недоступно — живём с прочитанным */ }
  return ui;
}

/** Запомнить общий выбор (только хранилище; пересчёт сред и хабы — connections.setBetaUi). */
export function setBetaUiPref(ui: BetaUi): void {
  localStorage.setItem(BETA_UI_KEY, ui);
}

/** Подсказка «пульт открывается в рабочей области» — показать? Один раз за всё (при первом включении нового): первый вызов — истина и пометка, дальше — ложь. */
export function takeBetaUiHint(): boolean {
  if (localStorage.getItem(BETA_UI_HINT_KEY) !== null) return false;
  localStorage.setItem(BETA_UI_HINT_KEY, 'on');
  return true;
}

/**
 * Подсказка первого включения — тостом внутри пульта (владелец 24.12: «подсказка — тостом внутри нового интерфейса, не
 * уведомлением старого»): переключатель кладёт строку сюда, пульт забирает её первым ответом моста (perimeter:ui.get,
 * lib/pultBridge.ts) и показывает тостом. Моста не случилось (хаб не поднялся, окно перезагрузили) — строка пропадает, это
 * только подсказка.
 */
let pultToast: string | null = null;
export const queuePultToast = (text: string): void => { pultToast = text; };
export const takePultToast = (): string | null => { const t = pultToast; pultToast = null; return t; };

/**
 * Интерфейс среды беты по её записи: 'old' — клиент приложения (сайдбар, лента, панели), 'new' — пульт v2 в рабочей
 * области на хабе-адаптере. Общий переключатель действует на все среды сразу; v2 — не бета; серверу с транспортом
 * «без портов» адаптер недоступен (нужен ws://, а stdio — кадры окна) — остаётся в старом (uiBlocked); локальной бете
 * транспорт переключаем сами. Без моста (стенд, старое приложение) — старый.
 */
export function betaUiFor(c: Pick<Conn, 'product' | 'kind' | 'transport'>): BetaUi {
  if (!canBetaUi() || betaUiPref() !== 'new' || c.product === 'v2') return 'old';
  return c.kind === 'vps' && c.transport === 'stdio' ? 'old' : 'new';
}

/** Среда осталась в старом интерфейсе из-за транспорта «без портов», хотя общий — «новый» (строка в сайдбаре, пометка в настройках). */
export function betaUiBlocked(c: Pick<Conn, 'product' | 'kind' | 'transport'>): boolean {
  return canBetaUi() && betaUiPref() === 'new' && c.product !== 'v2' && c.kind === 'vps' && c.transport === 'stdio';
}

/** Интерфейс среды по id: из записи списка (транспорт и продукт — в ней); записи нет — по общему переключателю. */
export function betaUi(id: string): BetaUi {
  const c = connections.get(id);
  return c ? betaUiFor(c) : (canBetaUi() && betaUiPref() === 'new' ? 'new' : 'old');
}

/**
 * Хабы из вида main при загрузке окна, которые больше не нужны: живой (не «остановлен»/«не запущен») хаб среде, чей
 * интерфейс теперь не «новый» (окно перезагрузили после смены; App зовёт только старт — стоп ушедшим делает diff с
 * пустого списка, а этот хаб он не видел).
 */
export function staleBetaHubs(list: Array<BetaHubView & { connId: string }>, uiOf: (id: string) => BetaUi): string[] {
  return list.filter((v) => !/^(остановлен|не запущен)/.test(v.status) && uiOf(v.connId) !== 'new').map((v) => v.connId);
}

/** Новому интерфейсу локальной беты нужен порт (адаптер подключается к supervisor'у по ws://, stdio — кадры окна):
 * транспорт был «без портов» — запоминаем и переключаем на «порт»; restart — перезапустить supervisor с ним (main
 * перезапускает, если транспорт другой; ложь — только настройка: supervisor стартует ниже или продуктом). */
function preferLocalPortTransport(restart: boolean): void {
  if (localTransport() === 'tcp') return;
  if (localStorage.getItem(SAVED_TRANSPORT_KEY) === null) localStorage.setItem(SAVED_TRANSPORT_KEY, localTransport());
  setLocalTransport('tcp');
  if (restart) void ipc()?.startLocalSupervisor?.('tcp').catch(() => undefined);
}

/** Возврат на старый интерфейс: транспорт, что был до «нового», возвращаем (было «без портов» — снова без портов);
 * restart — перезапустить supervisor с ним (ложь — только настройка: supervisor и так перезапускается или гасится). */
function restoreLocalTransport(restart = true): void {
  const saved = localStorage.getItem(SAVED_TRANSPORT_KEY);
  if (saved === null) return;
  localStorage.removeItem(SAVED_TRANSPORT_KEY);
  const t: Transport = saved === 'stdio' ? 'stdio' : 'tcp';
  if (t === localTransport()) return;
  setLocalTransport(t);
  if (restart) void ipc()?.startLocalSupervisor?.(t).catch(() => undefined);
}

export interface Conn extends Partial<ConnInput> {
  id: string;
  name: string;
  kind: 'local' | 'vps';
  enabled: boolean;
  /** куда подключаться: ws://… или ipc://…; null — у локальной v2 хаб ещё не запущен (адрес приходит со статусом) */
  wsUrl: string | null;
  /** статус туннеля/процесса: «подключён», «подключаюсь…», «нет связи: …», «выключен»; локальная v2 — статус V2Local («запущен · ws://…», «упал (код N): …»…) */
  status?: string;
  localPort?: number;
  /** версия приложения, которой запущена локальная v2 (из вида V2Local) */
  version?: string;
  /** интерфейс сервера беты: 'old' — клиент беты (по умолчанию), 'new' — пульт v2 на хабе-адаптере (клиент беты не подключается) */
  ui?: BetaUi;
  /** общий интерфейс — «новый», но эта среда осталась в старом: транспорт «без портов» (адаптеру нужен порт) */
  uiBlocked?: boolean;
  /** хаб-адаптер «бета → хаб» (main/beta-hub.mjs): последний вид из main; только при ui 'new' (null — вида ещё не было) */
  hub?: BetaHubView | null;
}

/** Новые методы моста Electron (контракт помощника main); старого приложения может не быть. */
interface ConnIPC {
  connections?(): Promise<Array<Omit<Conn, 'kind'>>>;
  onConnections?(cb: (list: Array<Omit<Conn, 'kind'>>) => void): Promise<Array<Omit<Conn, 'kind'>>>;
  addConnection?(c: ConnInput): Promise<Omit<Conn, 'kind'>>;
  updateConnection?(id: string, patch: Partial<ConnInput> & { enabled?: boolean }): Promise<Omit<Conn, 'kind'>>;
  removeConnection?(id: string): Promise<boolean>;
  testConnection?(c: ConnInput): Promise<{ ok: boolean; message: string }>;
  setupKey?(c: { host: string; port?: number; user: string; password: string }): Promise<{ ok: boolean; message: string; privateKeyPath?: string }>;
  pickKeyFile?(): Promise<string | null>;
  forwardPort?(remotePort: number, connId?: string): Promise<string>;
  unforwardPort?(remotePort: number, connId?: string): Promise<boolean>;
  forwards?(): Promise<Forward[]>;
  onForwards?(cb: (list: Forward[]) => void): Promise<Forward[]>;
  onTunnelStatus?(cb: (status: string) => void): Promise<string>;
  tunnelInfo?(): Promise<{ host: string; user: string; port: number } | null>;
  /** transport: 'stdio' (по умолчанию) — процесс без порта; 'tcp' — websocket на :8791 */
  startLocalSupervisor?(transport?: 'stdio' | 'tcp'): Promise<string>;
  stopLocalSupervisor?(): Promise<string>;
  transportOpen?(connId: string): Promise<{ ok: boolean; status: string }>;
  /** туннель VPS пересобрать (окно рвёт молчащее соединение и просит main начать ssh заново) */
  transportReset?(connId: string): Promise<{ ok: boolean }>;
  transportSend?(connId: string, data: string): void;
  onTransportFrame?(cb: (connId: string, data: string) => void): () => void;
  onTransportClose?(cb: (connId: string) => void): () => void;
  /** локальная среда v2: текущий вид, запустить (один запуск за раз), остановить, подписка на вид + текущий */
  v2LocalStatus?(): Promise<V2LocalView>;
  startV2Local?(): Promise<V2LocalView>;
  stopV2Local?(): Promise<V2LocalView>;
  onV2LocalStatus?(cb: (view: V2LocalView) => void): Promise<V2LocalView>;
  /** хаб-адаптер «бета → хаб» (Н2): запустить / остановить среду, подписка на виды + текущий список */
  startBetaHub?(connId: string): Promise<BetaHubView>;
  stopBetaHub?(connId: string): Promise<BetaHubView>;
  onBetaHubStatus?(cb: (view: BetaHubView & { connId: string }) => void): Promise<Array<BetaHubView & { connId: string }>>;
}

export interface Forward { connId: string; remotePort: number; localPort: number; url: string }

export function ipc(): ConnIPC | undefined {
  // окна нет в тестах/ноде — тогда и моста нет
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { perimeterIPC?: ConnIPC }).perimeterIPC;
}

const DEV_KEY = 'perimeter:dev-connections';
const LOCAL_ON_KEY = 'perimeter:local-enabled';

/** «Этот компьютер»: включён, если явно не выключали (раньше режим «Только VPS» — выключен). */
export function localEnabled(): boolean {
  const v = localStorage.getItem(LOCAL_ON_KEY);
  if (v !== null) return v !== 'off';
  return localStorage.getItem('perimeter:envs') !== 'vps';
}

function localConn(status?: string): Conn {
  const transport = localTransport();
  return decorate({
    id: LOCAL, name: 'Этот компьютер', kind: 'local', enabled: localEnabled(),
    // stdio — кадры процесса ↔ окно через IPC в main; tcp — websocket на :8791
    wsUrl: transport === 'stdio' ? `ipc://${LOCAL}` : (localStorage.getItem('perimeter:ws-local') ?? 'ws://127.0.0.1:8791'),
    transport,
    ...(status !== undefined ? { status } : {}),
  });
}

/** «Этот компьютер» на v2: включён вместе с локальной средой; статус и адрес хаба — вид V2Local из main (нет — «не запущен», адреса нет). */
function localV2Conn(view: V2LocalView | null): Conn {
  return {
    id: LOCAL_V2, name: 'Этот компьютер · v2', kind: 'local', product: 'v2', enabled: localEnabled(),
    wsUrl: view?.wsUrl ?? null,
    status: view?.status ?? 'не запущен',
    ...(view?.version ? { version: view.version } : {}),
  };
}

/** Среда беты с «новым интерфейсом» (пульт v2 на хабе-адаптере): v2 — нет, иначе по настройке. */
export const betaNewUi = (c: Conn): boolean => c.product !== 'v2' && c.ui === 'new';

/** Запись локальной среды в списке: бета ('local') или v2 ('local-v2') — по выбранному продукту. */
export function localEntry(): Conn | undefined {
  return connections.list.find((c) => c.kind === 'local');
}

/** Список VPS стенда (без Electron): по умолчанию — одно подключение 'vps' на perimeter:ws (как раньше). */
function devVps(): Conn[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DEV_KEY) ?? 'null') as Array<Omit<Conn, 'kind'>> | null;
    if (Array.isArray(raw)) return raw.map((c) => ({ ...c, kind: 'vps' as const }));
  } catch { /* битый — по умолчанию */ }
  return [{
    id: 'vps', name: 'VPS', kind: 'vps', enabled: localStorage.getItem('perimeter:envs') !== 'local',
    wsUrl: localStorage.getItem('perimeter:ws') ?? 'ws://127.0.0.1:8790',
  }];
}

function saveDev(list: Conn[]): void {
  localStorage.setItem(DEV_KEY, JSON.stringify(list.filter((c) => c.kind === 'vps').map(({ kind: _k, status: _s, ...rest }) => rest)));
}

/** Хранилище подключений: подписка, добавление/правка/удаление (через Electron или localStorage стенда). */
class ConnectionsStore {
  private listeners = new Set<() => void>();
  private started = false;
  private localStatus: string | undefined;
  /** последний вид локальной среды v2 из main (статус, адрес хаба); null — ещё не спрашивали */
  private v2View: V2LocalView | null = null;
  /** последние виды хабов-адаптеров из main по средам (id → вид) */
  private betaHubs = new Map<string, BetaHubView>();
  list: Conn[] = [this.local(), ...devVps()];

  /** Electron с новым мостом — список ведёт main. */
  get managed(): boolean {
    return typeof ipc()?.connections === 'function';
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }

  /**
   * Запись локальной среды выбранного продукта: бета — со статусом supervisor'а, v2 — с видом V2Local; при «новом»
   * интерфейсе — с последним видом хаба из кэша (withHub).
   */
  private local(): Conn {
    return this.withHub(localProduct() === 'v2' ? localV2Conn(this.v2View) : localConn(this.localStatus));
  }

  /**
   * Записи пересобираются (setVps — список из main при любом изменении статусов VPS; redecorate — переключатель
   * интерфейса, транспорт), а вид хаба приходит событием только при изменении его статуса: пересборка без вида роняла
   * открытый пульт в «Пульт не запущен» до следующего события (поймано стендом 24.12: статус стендового VPS «нет связи»
   * обновился среди хода — webview ушёл). Последний вид каждой среды хранится (betaHubs) — возвращаем его в запись с «новым».
   */
  private withHub(c: Conn): Conn {
    const hub = c.ui === 'new' ? this.betaHubs.get(c.id) : undefined;
    return hub ? { ...c, hub } : c;
  }

  private setVps(vps: Array<Omit<Conn, 'kind'>>): void {
    this.list = [this.local(), ...vps.map((c) => this.withHub({ ...decorate({ ...c, kind: 'vps' as const }) }))];
    this.emit();
  }

  /** Запись локальной среды в списке заменить (продукт, статус, адрес) — VPS не трогаем. */
  private putLocal(conn: Conn): void {
    this.list = [conn, ...this.list.filter((c) => c.kind === 'vps')];
    this.emit();
  }

  /** Пересобрать записи беты с «новым интерфейсом» (ui и вид хаба из настройки и видов main); v2 и старый UI — как были. */
  private redecorate(): void {
    this.list = this.list.map((c) => (c.kind === 'local' ? this.local() : this.withHub(decorate(c))));
    this.emit();
  }

  /** Подписка на список из Electron (один раз). */
  start(): void {
    if (this.started) return;
    this.started = true;
    const m = ipc();
    // старое приложение: одно подключение 'vps', статус — от единственного туннеля
    const legacy = () => {
      if (m?.onTunnelStatus) void m.onTunnelStatus((s) => this.patchDevStatus(s)).then((s) => this.patchDevStatus(s), () => undefined);
    };
    if (m?.onConnections) {
      // новый preload при старом main (окно перезагрузили, а main — нет): обработчика нет — как раньше
      void m.onConnections((list) => this.setVps(list)).then((list) => this.setVps(list), legacy);
    } else legacy();
    // локальная среда v2: вид (статус, адрес хаба) — текущий промисом подписки и дальше по событию
    if (m?.onV2LocalStatus) void m.onV2LocalStatus((v) => this.setV2View(v)).then((v) => this.setV2View(v), () => undefined);
    // хабы-адаптеры беты: виды по событию (с connId), текущий список — промисом подписки; хаб от прошлой страницы
    // (окно перезагрузили) среде, что больше не с «новым» интерфейсом, — не нужен: гасим (App зовёт только стартующие)
    if (m?.onBetaHubStatus) void m.onBetaHubStatus((v) => this.setBetaHubView(v.connId, v)).then((list) => {
      for (const id of staleBetaHubs(list, (id) => betaUi(id))) void m.stopBetaHub?.(id).catch(() => undefined);
      for (const v of list) this.setBetaHubView(v.connId, v);
    }, () => undefined);
  }

  private patchDevStatus(s: string): void {
    this.list = this.list.map((c) => (c.id === 'vps' ? { ...c, status: s === 'up' ? 'подключён' : s } : c));
    this.emit();
  }

  /** Статус локального supervisor'а (из main) — в подключение «Этот компьютер». */
  setLocalStatus(s: string): void {
    this.localStatus = s;
    this.list = this.list.map((c) => (c.id === LOCAL ? { ...c, status: s } : c));
    this.emit();
  }

  /** Вид локальной v2 из main (подписка): статус и адрес хаба — в запись local-v2, пока она в списке. */
  setV2View(v: V2LocalView): void {
    this.v2View = v;
    if (localProduct() === 'v2') this.putLocal(localV2Conn(v));
  }

  /** Вид хаба-адаптера среды из main (подписка): в запись среды, пока у неё «новый интерфейс». */
  setBetaHubView(connId: string, v: BetaHubView): void {
    const { connId: _c, ...view } = v as BetaHubView & { connId?: string };
    this.betaHubs.set(connId, view);
    if (betaUi(connId) !== 'new') return;
    this.list = this.list.map((c) => (c.id === connId && c.kind === 'local' ? { ...this.local(), hub: view } : c.id === connId ? { ...c, hub: view } : c));
    this.emit();
  }

  setLocalEnabled(on: boolean): void {
    localStorage.setItem(LOCAL_ON_KEY, on ? 'on' : 'off');
    this.list = this.list.map((c) => (c.kind === 'local' ? { ...c, enabled: on } : c));
    if (on) this.startLocal();
    else {
      // хост и хаб v2, хаб-адаптер беты — больше не нужны
      if (localProduct() === 'v2') void ipc()?.stopV2Local?.().catch(() => undefined);
      if (betaUi(LOCAL) === 'new') void ipc()?.stopBetaHub?.(LOCAL).catch(() => undefined);
    }
    this.emit();
  }

  /** Запустить локальную среду выбранного продукта: бета — supervisor с её транспортом (для «нового интерфейса» —
   * только «порт»: адаптеру нужен порт; был «без портов» — переключаем) и хаб-адаптер, v2 — хост и хаб (один запуск за раз). */
  private startLocal(): void {
    const m = ipc();
    if (localProduct() === 'v2') { void m?.startV2Local?.().catch(() => undefined); return; }
    const neu = betaUi(LOCAL) === 'new';
    if (neu) preferLocalPortTransport(false);
    void m?.startLocalSupervisor?.(localTransport()).catch(() => undefined);
    if (neu) void m?.startBetaHub?.(LOCAL).catch(() => undefined);
  }

  /**
   * «Этот компьютер»: бета или v2. При «v2» supervisor беты останавливается и запускаются хост и хаб v2 (если среда
   * включена), при «бете» — наоборот; запись в списке меняется ('local' ↔ 'local-v2'), окна и клиенты следуют за списком.
   * Уход на v2 останавливает и хаб-адаптер беты, транспорт локальной беты — прежний.
   */
  setLocalProduct(p: LocalProduct): void {
    if (p === localProduct()) return;
    localStorage.setItem(LOCAL_PRODUCT_KEY, p);
    const m = ipc();
    const on = localEnabled();
    void (async () => {
      try {
        if (p === 'v2') { await m?.stopBetaHub?.(LOCAL).catch(() => undefined); await m?.stopLocalSupervisor?.(); if (on) await m?.startV2Local?.(); }
        else {
          // запись беты — только когда v2 остановлен: окно запускает supervisor при появлении записи, а хост v2 держит
          // 8791 — тот же порт, что локальная бета в режиме «порт»
          await m?.stopV2Local?.();
          this.putLocal(this.local());
          if (on) this.startLocal();
        }
      } catch { /* старый мост или среда не поднялась — статус в окне скажет */ }
    })();
    if (p === 'v2' && betaUi(LOCAL) === 'new') restoreLocalTransport(false); // supervisor беты дальше гасится — не перезапускаем
    if (p === 'v2') this.putLocal(this.local());
  }

  /** Транспорт локальной среды: пересобрать подключение и перезапустить supervisor с ним (main перезапускает, если транспорт другой). */
  setLocalTransport(t: Transport): void {
    setLocalTransport(t);
    this.list = this.list.map((c) => (c.id === LOCAL ? localConn(c.status) : c));
    void ipc()?.startLocalSupervisor?.(t).catch(() => undefined);
    this.emit();
  }

  /**
   * Общий переключатель «Интерфейс: старый | новый» (Настройки → Общие) — сразу для всех сред. 'new': каждая среда беты
   * с транспортом «порт» получает ui 'new' и хаб-адаптер (включённые среды; хаб запускает main, клиент беты не
   * подключается — App следует за записью); локальной бете с «без портов» транспорт переключаем на «порт» (supervisor
   * перезапускаем, если среда включена); серверы «без портов» остаются в старом с пометкой uiBlocked (адаптеру нужен
   * порт). 'old': все в старом, хабы гасятся, транспорт локальной беты возвращается. Продукт v2 переключатель не трогает
   * (его пульт и так новый). Без моста — только хранилище.
   */
  setBetaUi(ui: BetaUi): void {
    const before = new Set(this.list.filter((c) => c.ui === 'new' && c.enabled).map((c) => c.id));
    setBetaUiPref(ui);
    // транспорт локальной беты — под «новым» «порт» (адаптеру нужен ws://): настройку меняем всегда, supervisor
    // перезапускаем только когда продукт — бета и среда включена (хост v2 держит 8791 — тот же порт; запись беты
    // появится после остановки v2 уже с «порт» — supervisor стартует один раз)
    const on = localEnabled() && localProduct() === 'beta';
    if (ui === 'new') preferLocalPortTransport(on);
    else restoreLocalTransport(on);
    this.redecorate();
    const m = ipc();
    for (const c of this.list) {
      if (c.product === 'v2') continue;
      if (c.ui === 'new' && c.enabled) { if (!before.has(c.id)) void m?.startBetaHub?.(c.id).catch(() => undefined); }
      else if (before.has(c.id)) void m?.stopBetaHub?.(c.id).catch(() => undefined);
    }
  }

  get(id: string): Conn | undefined {
    return this.list.find((c) => c.id === id);
  }

  /** Последний вид хаба-адаптера среды из main (настройки, подсказки); нет — null. */
  betaHub(id: string): BetaHubView | null {
    return this.betaHubs.get(id) ?? null;
  }

  async add(c: ConnInput & { wsUrl?: string }): Promise<Conn> {
    const m = ipc();
    if (this.managed && m?.addConnection) {
      const r = await m.addConnection(c);
      return decorate({ ...r, kind: 'vps' });
    }
    // стенд: подключение — просто адрес supervisor'а (ws://…), без ssh
    const id = `c-${Math.random().toString(36).slice(2, 8)}`;
    const conn: Conn = { ...c, id, kind: 'vps', enabled: true, wsUrl: c.wsUrl ?? `ws://${c.host}:${c.remotePort ?? (c.product === 'v2' ? 8792 : 8790)}` };
    this.list = [...this.list, conn];
    saveDev(this.list);
    this.emit();
    return conn;
  }

  async update(id: string, patch: Partial<ConnInput> & { enabled?: boolean; wsUrl?: string }): Promise<void> {
    if (id === LOCAL || id === LOCAL_V2) {
      if (patch.enabled !== undefined) this.setLocalEnabled(patch.enabled);
      return;
    }
    const m = ipc();
    if (this.managed && m?.updateConnection) {
      const { wsUrl: _w, ...rest } = patch;
      await m.updateConnection(id, rest);
      return; // список придёт через onConnections
    }
    this.list = this.list.map((c) => (c.id === id ? { ...c, ...patch } : c));
    saveDev(this.list);
    this.emit();
  }

  async remove(id: string): Promise<void> {
    if (id === LOCAL || id === LOCAL_V2) return; // «Этот компьютер» есть всегда
    const m = ipc();
    if (this.managed && m?.removeConnection) {
      await m.removeConnection(id); // хаб-адаптер этой среды main останавливает сам (подключения не стало)
      return;
    }
    this.list = this.list.filter((c) => c.id !== id);
    saveDev(this.list);
    this.emit();
  }

  /** Вход паролем один раз → ключ приложения на сервере (только в приложении; на стенде — нет). */
  get canSetupKey(): boolean { return ipc()?.setupKey !== undefined; }
  async setupKey(c: { host: string; port?: number; user: string; password: string }): Promise<{ ok: boolean; message: string; privateKeyPath?: string }> {
    const m = ipc();
    if (!m?.setupKey) return { ok: false, message: 'вход по паролю — только в приложении' };
    return m.setupKey(c);
  }

  async test(c: ConnInput): Promise<{ ok: boolean; message: string }> {
    const m = ipc();
    if (m?.testConnection) return m.testConnection(c);
    return { ok: true, message: 'на стенде без Electron проверка ssh недоступна — подключение будет по адресу ws://' };
  }
}

/** Запись среды беты с интерфейсом из общего переключателя: ui — по localStorage и транспорту (без моста — старый;
 * сервер «без портов» под «новым» — старый с uiBlocked), при «новом» — вид хаба-адаптера. */
function decorate(c: Conn): Conn {
  if (c.product === 'v2') return c;
  const { hub: _h, uiBlocked: _b, ...rest } = c;
  const ui = betaUiFor(c);
  if (ui === 'old') return betaUiBlocked(c) ? { ...rest, ui, uiBlocked: true } : { ...rest, ui };
  return { ...rest, ui, hub: c.hub ?? null };
}

export const connections = new ConnectionsStore();

/** Подпись среды: «Этот компьютер» или имя VPS-подключения. */
export function envLabel(id: string): string {
  return connections.get(id)?.name ?? (id === LOCAL ? 'Этот компьютер' : id === LOCAL_V2 ? 'Этот компьютер · v2' : id === 'vps' ? 'VPS' : id);
}

/** Короткая метка для строк, карточек и фильтра сред: «ПК» или имя VPS без общего префикса с другими
 * подключениями (velohost / velohost-xxl → velohost / xxl), длиннее 12 — с многоточием. Полное имя — в подсказке. */
export function envShort(id: string): string {
  if (!isRemote(id)) return 'ПК';
  // префикс считаем только среди VPS: «Этот компьютер» рядом с ними ничего не разделяет
  const ids = connections.list.filter((c) => c.enabled && isRemote(c.id)).map((c) => c.id);
  return shortNames(Object.fromEntries((ids.length > 1 ? ids : [id]).map((e) => [e, envLabel(e)])))[id] ?? envLabel(id);
}

/** Этот компьютер (бета или v2) — не удалённая среда: панели и файлы — локально, без туннеля. */
export function isRemote(id: string): boolean {
  return id !== LOCAL && id !== LOCAL_V2;
}
