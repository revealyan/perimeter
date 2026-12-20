// Уведомления пульта (Э3-7c): конец хода, карточка разрешения, смерть движка — когда пульт не перед глазами.
// Источник — сигналы хаба (protocol-v2 §4.2: turn.result, permission.request, error идут всем, без подписки —
// «уведомление приходит от permission.request и turn.result, а не от ленты»); LiveSource раздаёт их подписчикам
// onSignal. Правила — чистая функция decide(сигнал, контекст, настройки) → решение или null; дедуп — по requestId
// карточки (перевыпуск при подписке и после hello — §4.3) и по seq итога хода и смерти движка.
// Тексты — как в бете (apps/desktop/renderer/src/supervisor.ts): заголовок «perimeter · <сессия>», «ход завершён» /
// «ход прерван» / «ждёт разрешения: <инструмент>» / «агент задал вопрос»; ход, остановленный человеком, — молча.
// Каналы: в приложении (мост Э3-4 обещан адресом) → окно → perimeter:notify → уведомление ОС от имени приложения
// (та же кнопка «выкл» беты действует); вне приложения (телефон, браузер) → Notification API, если разрешено (иначе
// только тост); тост в пульте — всегда. Хук — app/useNotifier.ts.

/** Настройки «Общие → Уведомления» (на этом устройстве, как остальные настройки пульта). */
export interface NotifyPrefs {
  /** «Уведомлять о конце хода» — итог хода (завершён / прерван) и смерть движка сессии */
  notifyTurn: boolean;
  /** «О карточках разрешения» — команда на разрешение или вопрос агента */
  notifyPermission: boolean;
  /** «Только когда пульт не перед глазами»: вкладка скрыта, не в фокусе или открыта другая сессия */
  notifyOnlyAway: boolean;
}
export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = { notifyTurn: true, notifyPermission: true, notifyOnlyAway: true };

/** Сигнал хаба, из которого решает правило. */
export type Signal =
  | { kind: 'turn'; sessionId: string; seq: number; ok: boolean; interrupted: boolean; error?: string }
  | { kind: 'permission'; sessionId: string; seq: number; requestId: string; toolName: string; question: boolean }
  | { kind: 'engine'; sessionId: string; seq: number; message: string };

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/**
 * Кадр хаба → сигнал для уведомлений: event:turn.result (итог: успех / ошибка с текстом / остановлен человеком),
 * event:permission.request (карточка: инструмент, вопрос агента), event:error с кодом ENGINE_* (процесс движка ушёл;
 * прочие ошибки — служебные, не для человека). Не сигнал — null.
 */
export function signalOf(f: Record<string, unknown>): Signal | null {
  const sessionId = str(f['sessionId']);
  if (!sessionId) return null;
  const seq = typeof f['seq'] === 'number' ? f['seq'] : 0;
  switch (f['type']) {
    case 'event:turn.result': {
      // успех судим по подтипу, как бета (Claude — 'success', нейтральные харнесы — 'completed'); is_error — ошибка
      const subtype = str(f['subtype']);
      const ok = f['isError'] !== true && (subtype === 'success' || subtype === 'completed');
      const error = str(f['result']).trim();
      return { kind: 'turn', sessionId, seq, ok, interrupted: f['interrupted'] === true, ...(error && !ok ? { error } : {}) };
    }
    case 'event:permission.request': {
      const requestId = str(f['requestId']);
      if (!requestId) return null;
      return { kind: 'permission', sessionId, seq, requestId, toolName: str(f['toolName']), question: Array.isArray(f['questions']) && f['questions'].length > 0 };
    }
    case 'event:error': {
      const code = str(f['code']);
      if (!code.startsWith('ENGINE_')) return null;
      return { kind: 'engine', sessionId, seq, message: str(f['message']) };
    }
    default:
      return null;
  }
}

/** Что пульт знает о себе в момент сигнала. */
export interface NotifyCtx {
  /** вкладка скрыта (document.hidden) */
  hidden: boolean;
  /** страница в фокусе (document.hasFocus()) */
  focused: boolean;
  /** открытая сессия пульта; null — раздел сайдбара (задачи, настройки…) */
  openSessionId: string | null;
  /** имя сессии по id (нет в списке — «сессия») */
  nameOf(sessionId: string): string;
  /** первые слова последнего ответа агента сессии — для «ход завершён · …»; лента неизвестна — undefined */
  resultText?(sessionId: string): string | undefined;
}

export type NotifyKind = 'turn' | 'permission' | 'engine';
export interface Decision {
  kind: NotifyKind;
  /** ключ дедупа: requestId карточки; sessionId:seq итога и смерти движка */
  key: string;
  sessionId: string;
  /** сессия события — не открытая в пульте: тост с «Открыть» */
  other: boolean;
  /** уведомление ОС: выключено правилом «только когда пульт не перед глазами» — false (тост остаётся) */
  notify: boolean;
  title: string;
  body: string;
  /** текст тоста в пульте */
  toast: string;
  icon: 'check' | 'bell' | 'warn';
}

/** Пульт не перед глазами: вкладка скрыта, без фокуса или открыта другая сессия. */
export const isAway = (ctx: Pick<NotifyCtx, 'hidden' | 'focused'>, other: boolean): boolean => ctx.hidden || !ctx.focused || other;

/** «Первые слова»: одной строкой, не длиннее max знаков (дальше — многоточие). */
export function firstWords(text: string, max = 80): string {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

/**
 * Правило: сигнал + контекст + настройки → что показать (тост всегда, уведомление ОС — по правилу «не перед глазами»)
 * или null (вид выключен; ход остановил человек). Без состояния: дедуп — в createNotifier.
 */
export function decide(s: Signal, ctx: NotifyCtx, prefs: NotifyPrefs): Decision | null {
  const name = ctx.nameOf(s.sessionId);
  const other = ctx.openSessionId !== s.sessionId;
  const base = { sessionId: s.sessionId, other, notify: !prefs.notifyOnlyAway || isAway(ctx, other), title: `perimeter · ${name}` };
  if (s.kind === 'turn') {
    if (!prefs.notifyTurn) return null;
    if (s.interrupted) return null;
    if (s.ok) {
      const text = ctx.resultText?.(s.sessionId);
      return { ...base, kind: 'turn', key: `${s.sessionId}:${s.seq}`, body: text ? `ход завершён · ${firstWords(text)}` : 'ход завершён', toast: other ? `Ход завершён · ${name}` : 'Ход завершён', icon: 'check' };
    }
    return { ...base, kind: 'turn', key: `${s.sessionId}:${s.seq}`, body: s.error ? `ход прерван · ${firstWords(s.error, 120)}` : 'ход прерван', toast: other ? `Ход прерван · ${name}` : 'Ход прерван', icon: 'warn' };
  }
  if (s.kind === 'permission') {
    if (!prefs.notifyPermission) return null;
    const ask = s.question ? 'агент задал вопрос' : s.toolName ? `ждёт разрешения: ${s.toolName}` : 'ждёт разрешения';
    const short = s.question ? 'Агент задал вопрос' : s.toolName ? `Ждёт разрешения: ${s.toolName}` : 'Ждёт разрешения';
    return { ...base, kind: 'permission', key: `p:${s.requestId}`, body: ask, toast: other ? `${short} · ${name}` : short, icon: 'bell' };
  }
  if (!prefs.notifyTurn) return null;
  return { ...base, kind: 'engine', key: `${s.sessionId}:e${s.seq}`, body: s.message ? `движок сессии остановлен · ${firstWords(s.message, 100)}` : 'движок сессии остановлен', toast: other ? `Движок остановлен · ${name}` : 'Движок остановлен', icon: 'warn' };
}

export interface NotifierDeps {
  prefs(): NotifyPrefs;
  ctx(): NotifyCtx;
  /** тост в пульте (решение уже прошло дедуп) */
  toast(d: Decision): void;
  /** пульт в окне приложения (адрес обещает мост): уведомление ОС — через окно (perimeter:notify) */
  inApp(): boolean;
  /** окну по мосту; true — ушло */
  appNotify(title: string, body: string): Promise<boolean>;
  /** Notification API браузера (вне приложения; без разрешения — false, ничего не показывает) */
  browserNotify(title: string, body: string): boolean;
}
export interface Notifier {
  /** сигнал → решение (тост и уведомление уже отправлены) или null (правило отказало, дубль) */
  handle(s: Signal): Promise<Decision | null>;
  /** уже видели ключ (карточка перевыпущена, итог пришёл дважды) */
  seen(key: string): boolean;
}

/** Сколько ключей помнить (карточки и итоги за последнее время): старые вытесняются, память не растёт. */
export const SEEN_MAX = 500;

/** Правила + дедуп + каналы: без DOM и React, хук подставляет зависимости. */
export function createNotifier(deps: NotifierDeps, o: { seenMax?: number } = {}): Notifier {
  const max = o.seenMax ?? SEEN_MAX;
  const seen = new Set<string>();
  const order: string[] = [];
  const remember = (key: string): boolean => {
    if (seen.has(key)) return false;
    seen.add(key);
    order.push(key);
    while (order.length > max) seen.delete(order.shift()!);
    return true;
  };
  return {
    seen: (key) => seen.has(key),
    async handle(s) {
      const d = decide(s, deps.ctx(), deps.prefs());
      if (!d || !remember(d.key)) return null;
      deps.toast(d);
      if (d.notify) {
        if (deps.inApp()) await deps.appNotify(d.title, d.body);
        else deps.browserNotify(d.title, d.body);
      }
      return d;
    },
  };
}

/** Разрешение браузера на уведомления: Notification.permission либо 'unsupported' (API нет — в приложении, старый браузер). */
export function browserPermission(): NotificationPermission | 'unsupported' {
  return typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
}

/** Уведомление браузера (вне приложения): только с разрешением; false — не показано. */
export function browserNotify(title: string, body: string): boolean {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return false;
  try { new Notification(title, { body }); return true; } catch { return false; }
}

/** Строка «Общие → Уведомления» про браузер: словами по состоянию разрешения. */
export function permissionText(p: NotificationPermission | 'unsupported', inApp: boolean): string {
  if (inApp) return 'в приложении уведомления показывает окно';
  if (p === 'unsupported') return 'этот браузер уведомления не умеет';
  if (p === 'granted') return 'разрешены';
  if (p === 'denied') return 'запрещены в настройках браузера';
  return 'ещё не разрешены';
}
