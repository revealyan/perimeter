// Мост окно ↔ пульт v2 (Э3-4): проброс портов из карточки «Приложение» пульта в <webview> делает main (IPC
// perimeter:forward-port / unforward-port / forwards), а пульт — страница app://perimeter без preload: IPC ему
// недоступен, и window.parent.postMessage в окно не доходит — в Electron гость webview — корень своего дерева
// фреймов (window.parent === window, проверено на Electron 45 стендом ports-shot). Канал — MessagePort: окно после
// dom-ready шлёт порт гостю (contentWindow.postMessage с targetOrigin app://perimeter и transfer), дальше запросы
// пульта и ответы окна идут только по порту. Проверка источника — сам канал: порт попадает лишь странице
// app://perimeter этого webview (targetOrigin), ответы приходят лишь оттуда; окно подставляет connId открытой среды,
// пульт его не выбирает. Протокол (JSON):
//   пульт → окно   { id, type: 'perimeter:forward', port } | { id, type: 'perimeter:unforward', port } | { id, type: 'perimeter:forwards' }
//                   { id, type: 'perimeter:notify', title, body }   уведомление (Э3-7c): строки до NOTIFY_MAX знаков
//   окно → пульт   { id, type, ok: true, url }                 forward: 'http://127.0.0.1:<локальный порт>' (повторно — тот же адрес)
//                   { id, type, ok: true, removed }            unforward: был ли проброс
//                   { id, type, ok: true, forwards }           forwards: список пробросов этой среды
//                   { id, type, ok: true }                     notify: показано окном (perimeter:notify → уведомление ОС,
//                                                               как у беты; работает и для «этого компьютера»)
//                   { id, type, ok: false, reason: 'local', message }   «этот компьютер»: проброс не нужен, без IPC
//                   { id, type, ok: false, reason: 'error', message }   отказ словами (туннель не поднят, неверный порт,
//                                                               слишком длинный заголовок уведомления…)
//                   { id: null, type: 'perimeter:forwards', ok: true, forwards }   список изменился (событие)
// Интерфейс приложения (24.12: «в настройках нового интерфейса отсутствует в принципе переключалка») — «Общие» пульта:
//   пульт → окно   { id, type: 'perimeter:ui.get' }                    текущий выбор; ответ несёт и подсказку первого включения
//                   { id, type: 'perimeter:ui.set', ui: 'old' | 'new' }  переключить (host.setUi → connections.setBetaUi)
//                   { id, type: 'perimeter:app.settings', tab? }       открыть настройки приложения — старую страницу окна
//   окно → пульт   { id, type: 'perimeter:ui.get', ok: true, switchable, ui?, toast? }   ui — только когда есть что переключать
//                                                               (бета с «новым»; у v2 пульт и есть интерфейс); toast — подсказка
//                                                               первого включения (takePultToast, один раз)
//                   { id, type: 'perimeter:ui.set', ok: true, ui } | { id, type, ok: false, reason: 'error', message }
//                   { id, type: 'perimeter:app.settings', ok: true } | { id, type, ok: false, reason: 'error', message }
import type { Forward } from '../connections';

type Ipc = NonNullable<Window['perimeterIPC']>;
/** Что мосту нужно от IPC окна (методы необязательные — старый preload мог их не иметь). */
export type PultIpc = Partial<Pick<Ipc, 'forwardPort' | 'unforwardPort' | 'forwards' | 'onForwards' | 'notify'>>;

/** Интерфейс приложения: «старый» (клиент беты) | «новый» (пульт в окне); тот же тип, что connections.BetaUi. */
export type PultUi = 'old' | 'new';
/** Что окно умеет по просьбе пульта про само приложение (V2Console: connections.setBetaUi, настройки окна). */
export interface PultHost {
  /** переключить интерфейс приложения; может бросить (старый preload, хаб не поднялся) — пульт получит отказ словами */
  setUi(ui: PultUi): void | Promise<void>;
  /** текущий выбор для этой среды; null — переключать нечего (Perimeter v2: пульт и есть интерфейс) */
  ui(): PultUi | null;
  /** открыть настройки приложения (старую страницу окна); tab — раздел ('general' | 'servers' | …) или общие */
  openSettings(tab?: string): void;
}

export const PULT_ORIGIN = 'app://perimeter';
/** Кадр пульту после dom-ready: порт моста (в transfer) и параметры среды. */
export const PULT_HANDSHAKE = 'perimeter:bridge:port';
export const LOCAL_REASON = 'Этот компьютер — порт и так на этой машине: адрес открывается напрямую.';
export const NO_IPC = 'проброс портов — только в приложении';
export const NO_NOTIFY = 'уведомления — только в приложении';
export const NO_HOST = 'настройки приложения — только в приложении';
export const UI_ERROR = 'интерфейс — строка «old» или «new»';
/** Раздел настроек приложения в кадре пульта — короткая строка (общие, серверы…), не произвольный текст. */
export const TAB_MAX = 40;
/** Заголовок и текст уведомления — не длиннее (пульт режет так же: apps/web/src/lib/bridge.ts NOTIFY_MAX). */
export const NOTIFY_MAX = 200;
export const NOTIFY_TITLE_ERROR = 'заголовок уведомления — непустая строка до 200 знаков';
export const NOTIFY_BODY_ERROR = 'текст уведомления — строка до 200 знаков';

export type PultType = 'perimeter:forward' | 'perimeter:unforward' | 'perimeter:forwards' | 'perimeter:notify' | 'perimeter:ui.get' | 'perimeter:ui.set' | 'perimeter:app.settings';
export interface PultFrame { id: number; type: PultType; port?: number; title?: string; body?: string; ui?: PultUi; tab?: string }
export interface PultReply {
  id: number | null;
  type: PultType;
  ok: boolean;
  url?: string;
  removed?: boolean;
  forwards?: Forward[];
  reason?: 'local' | 'error';
  message?: string;
  ui?: PultUi;
  /** этой среде есть что переключать (бета с «новым»); ложь — у v2 */
  switchable?: boolean;
  /** подсказка первого включения нового интерфейса — тостом в пульте (один раз) */
  toast?: string;
}

/** Заголовок и текст уведомления от пульта: строки в лимите — { title, body }, иначе { error } словами. */
export function notifyArgs(title: unknown, body: unknown): { title: string; body: string } | { error: string } {
  if (typeof title !== 'string' || title.trim() === '' || title.length > NOTIFY_MAX) return { error: NOTIFY_TITLE_ERROR };
  if (typeof body !== 'string' || body.length > NOTIFY_MAX) return { error: NOTIFY_BODY_ERROR };
  return { title, body };
}

/**
 * Кадр от пульта: объект с числовым id и известным типом; у портовых — целый порт 1…65535 (иначе ответ-отказ, не тишина);
 * у уведомления — строки в лимите (иначе тоже отказ с тем же id); у ui.set — ui «old» | «new»; у app.settings —
 * необязательный tab (строка до TAB_MAX знаков).
 */
export function parsePultFrame(data: unknown): { frame: PultFrame | null; reply?: PultReply } {
  if (!data || typeof data !== 'object') return { frame: null };
  const { id, type, port, title, body, ui, tab } = data as Record<string, unknown>;
  if (type !== 'perimeter:forward' && type !== 'perimeter:unforward' && type !== 'perimeter:forwards' && type !== 'perimeter:notify' && type !== 'perimeter:ui.get' && type !== 'perimeter:ui.set' && type !== 'perimeter:app.settings') return { frame: null };
  if (typeof id !== 'number' || !Number.isFinite(id)) return { frame: null };
  if (type === 'perimeter:notify') {
    const args = notifyArgs(title, body);
    return 'error' in args ? { frame: null, reply: { id, type, ok: false, reason: 'error', message: args.error } } : { frame: { id, type, title: args.title, body: args.body } };
  }
  if (type === 'perimeter:forwards' || type === 'perimeter:ui.get') return { frame: { id, type } };
  if (type === 'perimeter:ui.set') {
    if (!uiIs(ui)) return { frame: null, reply: { id, type, ok: false, reason: 'error', message: UI_ERROR } };
    return { frame: { id, type, ui } };
  }
  if (type === 'perimeter:app.settings') {
    if (tab !== undefined && (typeof tab !== 'string' || tab.length > TAB_MAX)) return { frame: null, reply: { id, type, ok: false, reason: 'error', message: `раздел настроек — строка до ${TAB_MAX} знаков` } };
    return { frame: { id, type, tab } };
  }
  const p = Number(port);
  if (!portIs(p)) return { frame: null, reply: { id, type, ok: false, reason: 'error', message: 'неверный номер порта' } };
  return { frame: { id, type, port: p } };
}

/** Текст ошибки IPC без обёртки Electron («Error invoking remote method '…': Error: …»). */
export function ipcErrorText(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

const portIs = (p: unknown): p is number => typeof p === 'number' && Number.isInteger(p) && p >= 1 && p <= 65535;
const uiIs = (u: unknown): u is PultUi => u === 'old' || u === 'new';
/** Пробросы этой среды (пульту — только её; чужие записи отбрасываются). */
export const forwardsOf = (list: readonly Forward[] | undefined, connId: string): Forward[] =>
  (list ?? []).filter((f): f is Forward => !!f && f.connId === connId && portIs(f.remotePort) && portIs(f.localPort) && typeof f.url === 'string');

/** Ответы моста на кадры пульта — без DOM, над IPC: «этот компьютер» отказывает без единого вызова IPC. */
export function createPultBridge(o: { connId: string; local: boolean; ipc: PultIpc; host?: PultHost; toast?: () => string | null }): { handle(frame: PultFrame): Promise<PultReply>; forwardsEvent(list: readonly Forward[] | undefined): PultReply } {
  return {
    async handle(frame) {
      const base = { id: frame.id, type: frame.type };
      const fail = (message: string): PultReply => ({ ...base, ok: false, reason: 'error', message });
      // уведомление — про окно, не про среду: «этот компьютер» не отказывает (main и так умеет perimeter:notify)
      if (frame.type === 'perimeter:notify') {
        if (!o.ipc.notify) return fail(NO_NOTIFY);
        try { o.ipc.notify(frame.title!, frame.body ?? ''); return { ...base, ok: true }; } catch (e) { return fail(ipcErrorText(e)); }
      }
      // про само приложение — тоже про окно, не про среду: обе стороны (bridge=1 и bridge=local) спрашивают окно
      if (frame.type === 'perimeter:ui.get' || frame.type === 'perimeter:ui.set' || frame.type === 'perimeter:app.settings') {
        const host = o.host;
        if (!host) return fail(NO_HOST);
        try {
          if (frame.type === 'perimeter:ui.get') {
            const ui = host.ui();
            // подсказка первого включения — только когда переключать есть чему и выбор уже «новый» (пульт только что открыли)
            const toast = ui === 'new' ? o.toast?.() ?? null : null;
            return { ...base, ok: true, switchable: ui !== null, ...(ui !== null ? { ui } : {}), ...(toast ? { toast } : {}) };
          }
          if (frame.type === 'perimeter:ui.set') {
            if (host.ui() === null) return fail('у этой среды нечего переключать — пульт и есть интерфейс');
            await host.setUi(frame.ui!);
            return { ...base, ok: true, ui: frame.ui };
          }
          host.openSettings(frame.tab);
          return { ...base, ok: true };
        } catch (e) { return fail(ipcErrorText(e)); }
      }
      if (o.local) return frame.type === 'perimeter:forwards' ? { ...base, ok: true, forwards: [] } : { ...base, ok: false, reason: 'local', message: LOCAL_REASON };
      if (frame.type === 'perimeter:forward') {
        if (!o.ipc.forwardPort) return fail(NO_IPC);
        try { return { ...base, ok: true, url: await o.ipc.forwardPort(frame.port!, o.connId) }; } catch (e) { return fail(ipcErrorText(e)); }
      }
      if (frame.type === 'perimeter:unforward') {
        if (!o.ipc.unforwardPort) return fail(NO_IPC);
        try { return { ...base, ok: true, removed: (await o.ipc.unforwardPort(frame.port!, o.connId)) !== false }; } catch (e) { return fail(ipcErrorText(e)); }
      }
      if (!o.ipc.forwards) return fail(NO_IPC);
      try { return { ...base, ok: true, forwards: forwardsOf(await o.ipc.forwards(), o.connId) }; } catch (e) { return fail(ipcErrorText(e)); }
    },
    forwardsEvent(list) {
      return { id: null, type: 'perimeter:forwards', ok: true, forwards: o.local ? [] : forwardsOf(list, o.connId) };
    },
  };
}

/** Что мосту нужно от <webview>: contentWindow гостя и события гостя (dom-ready — гость загрузил DOM, можно слать порт). */
export interface PultWebview {
  contentWindow: Window | null;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/** Порт со стороны окна (MessagePort или подставка в тестах). */
export interface PortLike {
  postMessage(data: unknown): void;
  start?(): void;
  close?(): void;
  onmessage: ((ev: { data: unknown }) => void) | null;
}
export type ChannelLike = { port1: PortLike; port2: PortLike };

/** Подставной MessageChannel: два порта, соединённые друг с другом (доставка — микротаской), close любого рвёт канал. */
export function fakeChannel(): ChannelLike {
  let dead = false;
  const connect = (from: PortLike, to: PortLike): void => {
    from.postMessage = (data) => { if (dead) return; queueMicrotask(() => { if (!dead) to.onmessage?.({ data }); }); };
    from.close = () => { dead = true; };
  };
  const port1: PortLike = { postMessage: () => undefined, onmessage: null };
  const port2: PortLike = { postMessage: () => undefined, onmessage: null };
  connect(port1, port2);
  connect(port2, port1);
  return { port1, port2 };
}

/**
 * Мост на webview открытой среды: dom-ready → новый MessageChannel, порт2 — гостю с targetOrigin app://perimeter;
 * по порту1 — кадры пульта → ответы, а изменения списка пробросов (onForwards, если есть) — событием пульту.
 * Возвращает detach (снять dom-ready, закрыть порт, отписаться от onForwards — если preload это умеет).
 */
export function attachPultBridge(w: PultWebview, o: { connId: string; local: boolean; ipc: PultIpc; host?: PultHost; toast?: () => string | null; channel?: () => ChannelLike }): () => void {
  const bridge = createPultBridge(o);
  const newChannel = o.channel ?? (() => new MessageChannel() as unknown as ChannelLike);
  let port: PortLike | null = null;
  const drop = (): void => { try { port?.close?.(); } catch { /* уже закрыт */ } port = null; };
  const send = (reply: PultReply): void => { try { port?.postMessage(reply); } catch { /* гость ушёл */ } };
  const handshake = (): void => {
    drop();
    const target = w.contentWindow;
    if (!target) return;
    const ch = newChannel();
    port = ch.port1;
    port.onmessage = (ev) => {
      const { frame, reply } = parsePultFrame(ev.data);
      if (reply) { send(reply); return; }
      if (frame) void bridge.handle(frame).then(send, (e: unknown) => send({ id: frame.id, type: frame.type, ok: false, reason: 'error', message: ipcErrorText(e) }));
    };
    port.start?.();
    try {
      target.postMessage({ type: PULT_HANDSHAKE, conn: o.connId, local: o.local }, PULT_ORIGIN, [ch.port2 as MessagePort]);
    } catch {
      drop(); // targetOrigin не совпал или contentWindow умер — порт не ушёл
    }
  };
  w.addEventListener('dom-ready', handshake);
  const sub = o.ipc.onForwards?.((list) => send(bridge.forwardsEvent(list)));
  return () => {
    w.removeEventListener('dom-ready', handshake);
    drop();
    // старый preload возвращал промис без отписки — тогда слушатель остаётся, но порт закрыт и send молчит
    (sub as { dispose?: () => void } | undefined)?.dispose?.();
  };
}
