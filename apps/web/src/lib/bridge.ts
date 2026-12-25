// Мост к окну приложения (Э3-4): проброс портов для карточки «Приложение» делает окно (main), а пульт в <webview>
// (app://perimeter, без preload — IPC недоступен) просит его по MessagePort. В Electron гость webview — корень своего
// дерева фреймов (window.parent === window), так что postMessage к окну не доходит; канал заводит окно (сторона окна —
// apps/desktop/renderer/src/lib/pultBridge.ts): после dom-ready оно передаёт пульту порт — окно «message» с кадром
// { type: 'perimeter:bridge:port', conn, local } и ports[0] (targetOrigin app://perimeter). Дальше всё по порту:
//   пульт → окно   { id, type: 'perimeter:forward', port } | { id, type: 'perimeter:unforward', port } | { id, type: 'perimeter:forwards' }
//   окно → пульт   { id, type, ok: true, url }            forward: 'http://127.0.0.1:<локальный порт>' → открыть здесь
//                   { id, type, ok: true, removed }       unforward
//                   { id, type, ok: true, forwards }      forwards: [{ connId, remotePort, localPort, url }] этой среды
//                   { id, type, ok: false, reason: 'local' | 'error', message }     отказ словами
//                   { id: null, type: 'perimeter:forwards', ok: true, forwards }     список изменился (событие)
// Проверка источника — сам канал: порт принимает только из handshake-кадра не от самого себя (в госте пульту может
// постить лишь окно) и только с портом; ответы и события приходят лишь по этому порту. Чужие id и кадры — игнор.
// Адрес страницы: `bridge=1&conn=<id>` — мост есть, среда conn; `bridge=local` — «этот компьютер» (мост на проброс
// отвечает local, адреса открываются напрямую); без параметра — телефон или стенд без окна, моста не ждём (null).
// Уведомления (Э3-7c): `{ id, type: 'perimeter:notify', title, body }` → `{ id, type, ok }` — окно показывает уведомление
// ОС (perimeter:notify в main, как бета); работает и для `bridge=local` (уведомление про окно, не про среду); строки
// до NOTIFY_MAX знаков, иначе окно отказывает. Вне приложения (моста нет) — Notification API браузера (lib/notify.ts).
// Интерфейс приложения (владелец 24.12: «в настройках нового интерфейса отсутствует в принципе переключалка») —
// «Настройки → Общие» пульта switchают старый | новый через окно, обе стороны bridge=1 и bridge=local (appCall):
//   пульт → окно   { id, type: 'perimeter:ui.get' }                     текущий выбор (пульт спрашивает сам после handshake)
//                   { id, type: 'perimeter:ui.set', ui: 'old' | 'new' }  переключить интерфейс приложения (connections.setBetaUi)
//                   { id, type: 'perimeter:app.settings', tab? }         открыть настройки приложения (старая страница: серверы, аккаунты беты, переезд)
//   окно → пульт   { id, type: 'perimeter:ui.get', ok: true, ui, switchable, toast? }   ui — только когда переключать есть чем (бета с
//                                                                              «новым»; у v2 пульт и есть интерфейс); toast — подсказка
//                                                                              первого включения (один раз, её забирает этот ответ)
//                   { id, type: 'perimeter:ui.set', ok: true, ui } | { ok: false, reason: 'error', message }
//                   { id, type: 'perimeter:app.settings', ok: true } | { ok: false, reason: 'error', message }
// Среды приложения (владелец 25.12: «выбор сервера почему-то всё ещё сверху»): шапки окна нет, селектор сред — в сайдбаре пульта.
// Список окно передаёт адресом (envs=<json>, lib/url.ts parseEnvs) и событием по мосту после handshake и при изменении:
//   пульт → окно   { id, type: 'perimeter:env.switch', env }            сменить активную среду окна (App.setActiveEnv)
//                   { id, type: 'perimeter:pult.reload' }               перезагрузить пульт (кнопка в «Настройки → Приложение»)
//   окно → пульт   { id, type: 'perimeter:env.switch', ok: true, env } | { ok: false, reason: 'error', message }
//                   { id, type: 'perimeter:pult.reload', ok: true } | { ok: false, reason: 'error', message }
//                   { id: null, type: 'perimeter:envs', ok: true, envs: [{ id, name, ui, blocked }] }   список изменился (событие)

import { parseBridge, parseEnvList, type BridgeInfo, type PultEnv } from './url';

export type { BridgeInfo };
export type BridgeType = 'perimeter:forward' | 'perimeter:unforward' | 'perimeter:forwards' | 'perimeter:notify' | 'perimeter:ui.get' | 'perimeter:ui.set' | 'perimeter:app.settings' | 'perimeter:env.switch' | 'perimeter:pult.reload' | 'perimeter:envs';
export interface BridgeRequest { id: number; type: BridgeType; port?: number; title?: string; body?: string; ui?: UiPref; tab?: string; env?: string }
export interface BridgeForward { connId: string; remotePort: number; localPort: number; url: string }
/** Интерфейс приложения: «старый» (клиент беты) | «новый» (пульт в окне). */
export type UiPref = 'old' | 'new';
export interface BridgeReply {
  id: number | null;
  type: BridgeType;
  ok: boolean;
  url?: string;
  removed?: boolean;
  forwards?: BridgeForward[];
  reason?: 'local' | 'error' | 'timeout' | 'no-bridge' | 'closed';
  message?: string;
  ui?: UiPref;
  /** окно умеет switchать интерфейс этой среды (бета с «новым»); у v2 — нет */
  switchable?: boolean;
  /** подсказка первого включения нового интерфейса — показать тостом внутри пульта (один раз) */
  toast?: string;
  /** env.switch — среда, что стала активной в окне */
  env?: string;
  /** envs — список сред приложения (событие; селектор в сайдбаре) */
  envs?: PultEnv[];
}
/** Порт со стороны пульта (MessagePort или подставка в тестах). */
export interface PortLike {
  postMessage(data: unknown): void;
  start?(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export const HANDSHAKE = 'perimeter:bridge:port';
/** Сколько ждать ответа окна на запрос (проброс слушает локальный порт — быстро; туннель может пересобираться). */
export const BRIDGE_TIMEOUT_MS = 8000;
/** Сколько ждать порт после handshake-кадра, если пульт встал раньше окна (переподключение webview). */
export const HANDSHAKE_WAIT_MS = 3000;
/** Заголовок и текст уведомления — не длиннее (то же ограничение в окне: lib/pultBridge.ts). */
export const NOTIFY_MAX = 200;

const TYPES: readonly BridgeType[] = ['perimeter:forward', 'perimeter:unforward', 'perimeter:forwards', 'perimeter:notify', 'perimeter:ui.get', 'perimeter:ui.set', 'perimeter:app.settings', 'perimeter:env.switch', 'perimeter:pult.reload', 'perimeter:envs'];
const obj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
const portOk = (p: unknown): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1 && p <= 65535;
const uiOk = (u: unknown): u is UiPref => u === 'old' || u === 'new';

/** Ответ/событие от окна: объект с id (число или null), известным типом и логическим ok; forwards — только целые записи. */
export function parseReply(data: unknown): BridgeReply | null {
  if (!obj(data) || !TYPES.includes(data['type'] as BridgeType) || typeof data['ok'] !== 'boolean') return null;
  const id = data['id'];
  if (id !== null && !(typeof id === 'number' && Number.isFinite(id))) return null;
  const out: BridgeReply = { id: id as number | null, type: data['type'] as BridgeType, ok: data['ok'] };
  if (typeof data['url'] === 'string') out.url = data['url'];
  if (typeof data['removed'] === 'boolean') out.removed = data['removed'];
  if (Array.isArray(data['forwards'])) out.forwards = data['forwards'].filter((f): f is BridgeForward => obj(f) && typeof f['connId'] === 'string' && portOk(f['remotePort']) && portOk(f['localPort']) && typeof f['url'] === 'string');
  if (typeof data['reason'] === 'string') out.reason = data['reason'] as BridgeReply['reason'];
  if (typeof data['message'] === 'string') out.message = data['message'];
  if (uiOk(data['ui'])) out.ui = data['ui'];
  if (typeof data['switchable'] === 'boolean') out.switchable = data['switchable'];
  if (typeof data['toast'] === 'string' && data['toast'] !== '') out.toast = data['toast'];
  if (typeof data['env'] === 'string' && data['env'] !== '') out.env = data['env'];
  if (Array.isArray(data['envs'])) out.envs = parseEnvList(data['envs']);
  return out;
}

/**
 * Handshake-кадр от окна: { type: 'perimeter:bridge:port' } с портом в ports[0], источник — не сам пульт (в госте
 * окно — единственный, кто может постить пульту; собственные postMessage пульт отбрасывает). Чужое — null.
 */
export function isHandshake(e: { source: unknown; data: unknown; ports?: unknown }, self: unknown): PortLike | null {
  if (e.source === self) return null;
  if (!obj(e.data) || e.data['type'] !== HANDSHAKE) return null;
  const p = (e.ports as unknown[] | undefined)?.[0];
  return obj(p) && typeof p['postMessage'] === 'function' ? (p as unknown as PortLike) : null;
}

export interface BridgeClient {
  /** Запрос окну; ответ (в том числе отказ словами) — по id. timeoutMs — иначе { ok: false, reason: 'timeout' }. */
  call(type: BridgeType, payload?: { port?: number; title?: string; body?: string; ui?: UiPref; tab?: string; env?: string }, timeoutMs?: number): Promise<BridgeReply>;
  /** Последний известный список пробросов (ответ forwards, событие, результат forward не меняет — ждём событие). */
  readonly forwards: readonly BridgeForward[];
  /** Список пробросов изменился; отписка. */
  subscribe(cb: (list: readonly BridgeForward[]) => void): () => void;
  close(): void;
}

/** Клиент над портом моста: запросы с id, ответы по id, события (id null) — подписчикам списка пробросов; список сред — в стор envs. */
export function createBridgeClient(port: PortLike, o: { timeoutMs?: number; conn?: string | null } = {}): BridgeClient {
  const timeoutMs = o.timeoutMs ?? BRIDGE_TIMEOUT_MS;
  let nextId = 1;
  const pending = new Map<number, { resolve: (r: BridgeReply) => void; timer: ReturnType<typeof setTimeout>; type: BridgeType }>();
  const listeners = new Set<(list: readonly BridgeForward[]) => void>();
  let list: readonly BridgeForward[] = [];
  let closed = false;
  /** Список пробросов этой среды (conn из адреса страницы; окно и так шлёт только её — проверка на месте). */
  const mine = (f: BridgeForward[]): BridgeForward[] => (o.conn ? f.filter((x) => x.connId === o.conn) : f);
  const setList = (f: BridgeForward[]): void => {
    list = mine(f);
    for (const cb of [...listeners]) cb(list);
  };
  port.onmessage = (ev) => {
    const reply = parseReply(ev.data);
    if (!reply) return;
    if (reply.id === null) {
      if (reply.type === 'perimeter:forwards' && reply.forwards) setList(reply.forwards);
      // список сред приложения (селектор сайдбара): событие от окна — в стор
      if (reply.type === 'perimeter:envs' && reply.envs) applyAppEnvs(reply.envs);
      return;
    }
    const p = pending.get(reply.id);
    if (!p) return;
    pending.delete(reply.id);
    clearTimeout(p.timer);
    if (reply.ok && reply.type === 'perimeter:forwards' && reply.forwards) {
      setList(reply.forwards);
      p.resolve({ ...reply, forwards: list as BridgeForward[] });
      return;
    }
    p.resolve(reply);
  };
  port.start?.();
  return {
    get forwards() { return list; },
    call(type, payload = {}, ms = timeoutMs) {
      if (closed) return Promise.resolve({ id: null, type, ok: false, reason: 'closed', message: 'Мост к окну закрыт — перезагрузите пульт.' });
      const id = nextId++;
      const req: BridgeRequest = {
        id, type,
        ...(payload.port !== undefined ? { port: payload.port } : {}),
        ...(payload.title !== undefined ? { title: payload.title, body: payload.body ?? '' } : {}),
        ...(payload.ui !== undefined ? { ui: payload.ui } : {}),
        ...(payload.tab !== undefined ? { tab: payload.tab } : {}),
        ...(payload.env !== undefined ? { env: payload.env } : {}),
      };
      return new Promise((resolve) => {
        const timer = setTimeout(() => { pending.delete(id); resolve({ id, type, ok: false, reason: 'timeout', message: 'Окно приложения не ответило — попробуйте ещё раз.' }); }, ms);
        pending.set(id, { resolve, timer, type });
        try { port.postMessage(req); } catch { clearTimeout(timer); pending.delete(id); resolve({ id, type, ok: false, reason: 'closed', message: 'Мост к окну закрыт — перезагрузите пульт.' }); }
      });
    },
    subscribe(cb) { listeners.add(cb); return () => { listeners.delete(cb); }; },
    close() {
      closed = true;
      for (const [id, p] of pending) { clearTimeout(p.timer); p.resolve({ id, type: p.type, ok: false, reason: 'closed', message: 'Мост к окну закрыт — перезагрузите пульт.' }); }
      pending.clear();
    },
  };
}

// ─── синглтон страницы: порт от окна, клиент, запросы карточки ───

let client: BridgeClient | null = null;
let portWaiters: Array<(c: BridgeClient | null) => void> = [];

/** Мост из адреса страницы: `bridge=1&conn=<id>` | `bridge=local` | null (без DOM — null). */
export function bridgeInfo(search: () => string = () => (typeof location === 'undefined' ? '' : location.search)): BridgeInfo | null {
  return parseBridge(new URLSearchParams(search()));
}

/** Порт от окна (installBridge) или подставка (тесты): новый клиент; прежний закрывается, ждущие получают его. */
export function setBridgePort(port: PortLike | null, conn?: string | null): void {
  client?.close();
  client = port ? createBridgeClient(port, { conn }) : null;
  const waiters = portWaiters;
  portWaiters = [];
  for (const w of waiters) w(client);
}
/** Текущий клиент (порт уже пришёл) или null. */
export const bridgeClient = (): BridgeClient | null => client;

/** Ждать порт до ms: пришёл — клиент, нет — null. */
export function waitForBridge(ms: number): Promise<BridgeClient | null> {
  if (client) return Promise.resolve(client);
  return new Promise((resolve) => {
    const timer = setTimeout(() => { portWaiters = portWaiters.filter((w) => w !== done); resolve(null); }, ms);
    const done = (c: BridgeClient | null): void => { clearTimeout(timer); resolve(c); };
    portWaiters.push(done);
  });
}

/**
 * Запрос окну приложения. null — моста не обещали (адрес без bridge=1: телефон, стенд, «этот компьютер» — там адреса
 * открываются напрямую). Иначе ждёт порт (HANDSHAKE_WAIT_MS, если пульт встал раньше окна) и ответ (timeoutMs).
 */
export async function bridgeCall(type: BridgeType, payload: { port?: number } = {}, timeoutMs?: number, waitMs = HANDSHAKE_WAIT_MS): Promise<BridgeReply | null> {
  const info = bridgeInfo();
  if (!info || info.kind !== 'app') return null;
  const c = client ?? (await waitForBridge(waitMs));
  if (!c) return { id: null, type, ok: false, reason: 'no-bridge', message: 'Окно приложения не подключилось — перезагрузите пульт.' };
  return c.call(type, payload, timeoutMs);
}

const clipNotify = (s: string): string => (s.length > NOTIFY_MAX ? s.slice(0, NOTIFY_MAX - 1) + '…' : s);

/**
 * Запрос окну про само приложение (интерфейс, настройки приложения): работает при любом мосте — `bridge=1&conn=…` и
 * `bridge=local` («этот компьютер» тоже переключает интерфейс). null — моста не обещали (телефон, стенд).
 */
export async function appCall(type: 'perimeter:ui.get' | 'perimeter:ui.set' | 'perimeter:app.settings' | 'perimeter:env.switch' | 'perimeter:pult.reload', payload: { ui?: UiPref; tab?: string; env?: string } = {}, timeoutMs?: number, waitMs = HANDSHAKE_WAIT_MS): Promise<BridgeReply | null> {
  const info = bridgeInfo();
  if (!info) return null;
  const c = client ?? (await waitForBridge(waitMs));
  if (!c) return { id: null, type, ok: false, reason: 'no-bridge', message: 'Окно приложения не подключилось — перезагрузите пульт.' };
  return c.call(type, payload, timeoutMs);
}

// ─── интерфейс приложения и подсказка первого включения: страница спросила окно после handshake ───

/** Текущий выбор интерфейса приложения для этой среды (null — окно не ответило или переключать нечего: v2, телефон). */
let uiPref: UiPref | null = null;
/** окно ответило на ui.get (мост жив): блок «Приложение» в «Общих» показывается и у v2 (перезагрузка, настройки окна) */
let uiAnswered = false;
const uiListeners = new Set<() => void>();
const toastListeners = new Set<(text: string) => void>();
/** Подсказка, пришедшая раньше подписчика (Render идёт после handshake): отдать первому подписавшемуся. */
let pendingToast: string | null = null;

export const appUi = (): UiPref | null => uiPref;
/** Окно ответило на ui.get — мост работает (иначе блок «Приложение» не показываем: телефон, стенд). */
export const appUiAnswered = (): boolean => uiAnswered;
/** Подписка на выбор интерфейса; отписка. */
export function subscribeAppUi(cb: () => void): () => void {
  uiListeners.add(cb);
  return () => { uiListeners.delete(cb); };
}
/** Подсказка от окна — тостом внутри пульта (ConsoleProvider): подписка, пришедшая раньше — догоняется. */
export function subscribeAppToast(cb: (text: string) => void): () => void {
  toastListeners.add(cb);
  if (pendingToast !== null) { const t = pendingToast; pendingToast = null; queueMicrotask(() => cb(t)); }
  return () => { toastListeners.delete(cb); };
}
/** Ответ окна на ui.get / ui.set в стор: выбор — подписчикам, подсказка — тостом (или в ожидание). Тесты — тоже им. */
export function applyAppUi(r: Pick<BridgeReply, 'ui' | 'toast' | 'switchable'>): void {
  const was = uiPref;
  if (r.ui !== undefined && r.ui !== uiPref) uiPref = r.ui;
  if (!uiAnswered || was !== uiPref) { uiAnswered = true; for (const cb of [...uiListeners]) cb(); }
  if (r.toast !== undefined) {
    if (toastListeners.size === 0) pendingToast = r.toast;
    else for (const cb of [...toastListeners]) cb(r.toast);
  }
}
/** Сброс(store) между тестами. */
export function resetAppUi(): void { uiPref = null; uiAnswered = false; pendingToast = null; toastListeners.clear(); uiListeners.clear(); }

// ─── среды приложения (селектор в сайдбаре пульта, 25.12): список — событием от окна, выбор — env.switch ───

let envsList: PultEnv[] = [];
let envsKnown = false;
const envsListeners = new Set<() => void>();
/** Список сред приложения (пусто — окно не передало: телефон, стенд, или ещё не пришло). */
export const appEnvs = (): PultEnv[] => envsList;
/** Список от окна уже приходил (событием или адресом страницы) — селектор показывается. */
export const appEnvsKnown = (): boolean => envsKnown;
/** Подписка на список сред; отписка. */
export function subscribeAppEnvs(cb: () => void): () => void {
  envsListeners.add(cb);
  return () => { envsListeners.delete(cb); };
}
/** Событие списка сред от окна (или стартовый список из адреса): тот же список — без перерисовки. */
export function applyAppEnvs(list: PultEnv[]): void {
  const next = parseEnvList(list);
  if (envsKnown && next.length === envsList.length && next.every((e, i) => e.id === envsList[i]!.id && e.name === envsList[i]!.name && e.ui === envsList[i]!.ui && e.blocked === envsList[i]!.blocked)) return;
  envsList = next;
  envsKnown = true;
  for (const cb of [...envsListeners]) cb();
}
/** Сброс(store) между тестами. */
export function resetAppEnvs(): void { envsList = []; envsKnown = false; envsListeners.clear(); }
/**
 * Сменить активную среду окна (селектор сайдбара): окно переключает рабочую область на пульт той среды (или старый
 * интерфейс). null — моста не обещали; отказ — словами (среда вне списка, выключена).
 */
export function switchEnv(env: string, timeoutMs?: number): Promise<BridgeReply | null> {
  return appCall('perimeter:env.switch', { env }, timeoutMs);
}
/** Перезагрузить пульт (кнопка в «Настройки → Приложение»): окно делает reloadIgnoringCache webview. */
export function reloadPult(timeoutMs?: number): Promise<BridgeReply | null> {
  return appCall('perimeter:pult.reload', {}, timeoutMs);
}

/**
 * Уведомление ОС через окно приложения (Э3-7c): мост обещан адресом — `bridge=1&conn=…` или `bridge=local` (уведомление
 * про окно, не про среду, поэтому «этот компьютер» не отказывает). Заголовок и текст — до NOTIFY_MAX знаков.
 * null — моста нет (телефон, стенд): пусть показывает браузер.
 */
export async function notifyBridge(title: string, body: string, timeoutMs?: number, waitMs = HANDSHAKE_WAIT_MS): Promise<BridgeReply | null> {
  const info = bridgeInfo();
  if (!info) return null;
  const c = client ?? (await waitForBridge(waitMs));
  if (!c) return { id: null, type: 'perimeter:notify', ok: false, reason: 'no-bridge', message: 'Окно приложения не подключилось — перезагрузите пульт.' };
  return c.call('perimeter:notify', { title: clipNotify(title), body: clipNotify(body) }, timeoutMs);
}

/** Пульт в окне приложения (адрес обещает мост — сервер или «этот компьютер»): уведомления — через окно. */
export const inAppWindow = (): boolean => bridgeInfo() !== null;

/**
 * Приёмник порта — ставится при старте страницы (main.tsx) до рендера: слушатель должен стоять раньше dom-ready,
 * после которого окно шлёт порт (слушатель в эффекте карточки опоздал бы). Вне окна (стенд, телефон) кадра нет.
 */
export function installBridge(w: { addEventListener(type: 'message', listener: (e: { source: unknown; data: unknown; ports?: unknown }) => void): void } = window as never, self: unknown = typeof window === 'undefined' ? null : window): void {
  w.addEventListener('message', (e) => {
    const port = isHandshake(e, self);
    if (!port) return;
    setBridgePort(port, (bridgeInfo() as { conn?: string } | null)?.conn ?? null);
    // интерфейс приложения: спросить окно сразу — ответ даст выбор для «Общих» и, один раз, подсказку тостом
    void client?.call('perimeter:ui.get').then(applyAppUi, () => undefined);
  });
}
