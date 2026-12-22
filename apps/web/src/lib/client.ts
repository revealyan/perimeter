// Клиент протокола v2 (срез 2, шаг 3, часть 1): сокет хаба, рукопожатие уровня 2, команды с ответом по id,
// подписки и догон после обрыва по lastSeq. Только транспорт и подписки — состояния пульта здесь нет: кадры
// уходят наверх (onEvent), ленту и список строит источник данных. Спецификация — docs/design/v2/protocol-v2.md.
// Сокет внедряется: в браузере — WebSocket, в тестах и тонком десктопе — подставной или мост.
// Вход снаружи (срез 2 «Доступ», §3.2): по ключу устройства — первый кадр сокета сервер присылает вызов, клиент
// подписывает его; спаривание — присоединиться к талону по секрету ссылки и повторять вход, пока пульт не подтвердит.
import { DEVICE_RIGHTS, ENVELOPE_VERSION, serverSettingsSchema, type DeviceRight, type PoolStats, type ServerSettings, type ServerSettingsPatch } from '@perimeter/protocol';
import type { DeviceSigner } from './device';

export type ClientFrame = Record<string, unknown>;
export type { ServerSettings, ServerSettingsPatch };

/** Настройки «сколько живут сессии» из ack/кадра: по схеме протокола (idleTimeoutMs + warm*), иначе — undefined (старый хост). */
export function parseServerSettings(v: unknown): ServerSettings | undefined {
  const r = serverSettingsSchema.safeParse(v);
  return r.success ? r.data : undefined;
}

/** Что нужно от сокета: отправить, закрыть, три события. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onOpen(fn: () => void): void;
  onMessage(fn: (data: string) => void): void;
  onClose(fn: (info: { code?: number; reason?: string }) => void): void;
}

/** Кем вошло соединение — из ack на hello. */
export interface HelloDevice { id: string; name: string; rights: DeviceRight[] }

/** Сервер из event:hello: версия и время в работе на момент рукопожатия (at — когда его видели). */
export interface ServerInfo { version: string; uptimeMs: number; at: number }
/** Пул тёплых процессов хоста (ЭП-6): тёплых готово / целевой размер; из ack на hello и cmd:sys.stats (свежее). */
export type { PoolStats };

/** Модель аккаунта сервера (из ack на hello): id — в cmd:session.new, label/description — подпись в пульте. */
export interface ModelInfo { id: string; label?: string; description?: string; efforts?: string[] }

/** Вход аккаунта-подписки (profileInfo.auth, ЭП-4): loggedIn=false — в UI «не вошёл · Войти»; нет поля — неизвестно или аккаунт на ключе. */
export interface ProfileAuth { loggedIn: boolean; email?: string; plan?: string }
/**
 * Профиль аккаунта сервера — форма profileInfo протокола (аккаунты, ЭП-4): name — в cmd:session.new, displayName/description —
 * подпись, model — модель по умолчанию, models — выбор; флаги запуска tasks / delegate / nativeAgents / ultracode; maxOutput /
 * maxOutputHigh — лимит ответа обычно / на xhigh; compactWindow — окно автокомпакта; usage/usageSource — лимиты (claude, zai);
 * keyHint — последние символы ключа (сам ключ не уходит), keyEditable — ключ можно сменить из окна; gatewayHost — адрес шлюза;
 * auth — вход подписки. Из ack на hello и cmd:profile.list — только запись реестра (имя, подпись, модель, модели, флаги);
 * полноценно — event:profiles и cmd:profile.models от хоста (правится cmd:profile.update).
 */
export interface ProfileInfo {
  name: string; displayName?: string; description?: string; model?: string; models?: ModelInfo[];
  modelsSource?: 'auto' | 'manual'; modelsFrom?: 'provider' | 'claude-code'; modelsAt?: number;
  tasks?: boolean; delegate?: boolean; nativeAgents?: boolean; ultracode?: boolean;
  maxOutput?: number; maxOutputHigh?: number; compactWindow?: number; compact?: Record<string, number>;
  /** усилие у моделей без сведений (шлюз не сообщает уровни) — выбор из стандартных; серверная проверка авто-режима */
  effortFallback?: boolean; autoModeServer?: boolean;
  usage?: boolean; usageSource?: 'claude' | 'zai'; keyHint?: string; keyEditable?: boolean; gatewayHost?: string;
  auth?: ProfileAuth;
}
/** Харнес сервера (ack на hello / cmd:harness.probe, Э3-6): id («claude», «codex», «gemini», «acp:<id>»), имя, установленность, версия, способности. */
export interface HarnessInfo { id: string; name: string; installed: boolean; version?: string; detail?: string; caps?: Record<string, unknown> }

/** Спаривание (страница /pair): присоединиться к талону по вызову первого соединения. */
export interface PairJoin { pairId: string; secret: string; name: string; platform?: string; pubkey: string }

/** Почему соединения нет и повтора не будет. */
export type Blocked = 'no-key' | 'unauthorized' | 'revoked' | 'pair-failed' | null;

export interface ClientOptions {
  url: string;
  /** создать сокет (по умолчанию — WebSocket браузера) */
  socket?: (url: string) => SocketLike;
  /** пауза перед повтором соединения: от и до, с удвоением (по умолчанию 500 → 8000 мс) */
  retryMs?: [number, number];
  /** сколько ждать ответа на команду, мс (по умолчанию 15 000) */
  cmdTimeoutMs?: number;
  /** сколько ждать вызова ключа после открытия сокета, мс (по умолчанию 10 000) */
  challengeMs?: number;
  /**
   * вход по ключу устройства: с ним клиент ждёт вызова (event:auth.challenge — первый кадр сокета) и подписывает его.
   * Вернул null — ключа для этого хаба нет, соединение не начинается (blocked: no-key)
   */
  auth?: () => Promise<DeviceSigner | null>;
  /** кто подключился: уходит в hello (server видит имя и платформу клиента) */
  client?: { name: string; version: string; platform?: string };
  /** спаривание: до hello клиент присоединяется к талону; после — входит, как обычно, повторяя, пока пульт не подтвердит */
  pairing?: PairJoin;
  /** событие сервера (не ответ): лента, сигналы, сведения */
  onEvent?: (frame: ClientFrame) => void;
/** рукопожатие прошло: уровень, возможности сервера, своё устройство (внешнему соединению), модели аккаунта сервера */
  /** рукопожатие прошло: уровень, возможности сервера, своё устройство (внешнему соединению), модели аккаунта сервера, настройки хоста */
  onReady?: (info: { level: number; features: string[]; device?: HelloDevice; models?: ModelInfo[]; defaultModel?: string; profiles?: ProfileInfo[]; harnesses?: HarnessInfo[]; settings?: ServerSettings }) => void;
  /** соединение оборвалось (повтор — сам; закрыл клиент — reconnect: false) */
  onClose?: (info: { reconnect: boolean; code?: number; reason?: string }) => void;
  /** устройство присоединилось к талону: код сверки — показать, дальше ждём подтверждения в пульте */
  onPairJoined?: (r: { code: string; expiresAt: number }) => void;
  /** присоединиться не вышло: ссылка устарела, отменена или уже использована */
  onPairFailed?: (code: string, message: string) => void;
}

export interface ClientState {
  /** сокет открыт и hello отвечен */
  ready: boolean;
  /** номер соединения: растёт на каждом переподключении — источник данных понимает, что дальше — догон */
  generation: number;
  /** соединения нет и повтора не будет: ключа нет, ключ не принят, устройство отозвано, спаривание не удалось */
  blocked: Blocked;
  /** права соединения: локальному — все, устройству — его права */
  rights: ReadonlySet<DeviceRight>;
}

export class ClientError extends Error {
  constructor(readonly code: string, message: string, readonly data?: unknown) { super(message); }
}

interface Pending { resolve: (f: ClientFrame) => void; reject: (e: ClientError) => void; timer: ReturnType<typeof setTimeout> }
interface Subscription { since?: number }

const RETRY: [number, number] = [500, 8000];
const CMD_TIMEOUT_MS = 15_000;
/** Сколько ждать вызова после открытия сокета: локальному серверу он не нужен, клиент без ключа его не ждёт. */
const CHALLENGE_MS = 10_000;
const ALL_RIGHTS: ReadonlySet<DeviceRight> = new Set(DEVICE_RIGHTS);

export class HubClient {
  private sock: SocketLike | null = null;
  private pending = new Map<string, ClientFrame & { id: string }>();
  private waiters = new Map<string, Pending>();
  private subs = new Map<string, Subscription>();
  private seqs = new Map<string, number>();
  private listeners = new Set<() => void>();
  private challenge: { resolve: (nonce: string) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> } | null = null;
  /** вызов пришёл раньше, чем его стали ждать: ключ читается из хранилища дольше, чем идёт кадр (поймано стендом) */
  private earlyChallenge: string | null = null;
  private nextId = 0;
  private stopped = true;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private joined = false;
  private pairDeadline = 0;
  private readonly retry: [number, number];
  private readonly cmdTimeoutMs: number;
  private readonly challengeMs: number;
  private _generation = 0;
  private _ready = false;
  private _blocked: Blocked = null;
  private _rights: ReadonlySet<DeviceRight> = new Set();
  private _device: HelloDevice | undefined;
  private _features: readonly string[] = [];
  private _models: readonly ModelInfo[] = [];
  private _defaultModel?: string;
  private _profiles: readonly ProfileInfo[] = [];
  private _harnesses: readonly HarnessInfo[] = [];
  private _server: ServerInfo | undefined;
/** рукопожатие прошло: уровень, возможности сервера, своё устройство (внешнему соединению), модели аккаунта сервера */
  private _pool: PoolStats | undefined;
  private _settings: ServerSettings | undefined;
  private _snap: ClientState = { ready: false, generation: 0, blocked: null, rights: this._rights };

  constructor(private readonly o: ClientOptions) {
    this.retry = o.retryMs ?? RETRY;
    this.cmdTimeoutMs = o.cmdTimeoutMs ?? CMD_TIMEOUT_MS;
    this.challengeMs = o.challengeMs ?? CHALLENGE_MS;
  }

  get state(): ClientState { return this._snap; }
  get ready(): boolean { return this._ready; }
  get generation(): number { return this._generation; }
  get blocked(): Blocked { return this._blocked; }
  get rights(): ReadonlySet<DeviceRight> { return this._rights; }
  /** Своё устройство — из последнего прошедшего ack на hello (внешнему соединению); локальному — undefined. */
  get device(): HelloDevice | undefined { return this._device; }
  /** Возможности сервера из последнего ack на hello (device.auth, subscribe, …); до рукопожатия — пусто. */
  get features(): readonly string[] { return this._features; }
  /** Сервер из последнего event:hello: версия и сколько он в работе; до рукопожатия — undefined. */
  get server(): ServerInfo | undefined { return this._server; }
  /** Пул тёплых процессов хоста из ack на hello (ЭП-6): на момент рукопожатия; пула нет (PERIMETER_POOL_SIZE=0) или до рукопожатия — undefined. */
  get pool(): PoolStats | undefined { return this._pool; }
  /** Настройки хоста «сколько живут сессии» (22.12) из ack на hello: на момент рукопожатия; старый хост или до рукопожатия — undefined, свежее — cmd:server.settings. */
  get settings(): ServerSettings | undefined { return this._settings; }
  /** Модели аккаунта сервера из ack на hello (файл моделей установщика): выбор для новой сессии; пусто — сервер не предлагает. */
  get models(): readonly ModelInfo[] { return this._models; }
  /** Модель новой сессии по умолчанию (id из models), если клиент не выбрал. */
  get defaultModel(): string | undefined { return this._defaultModel; }
  /** Профили аккаунтов сервера (несколько аккаунтов): выбор для новой сессии — cmd:session.new { profile }; пусто — аккаунт один. */
  get profiles(): readonly ProfileInfo[] { return this._profiles; }
  /** Харнесы сервера из ack на hello (Э3-6); пусто — сервер их не отдал или не знает. Свежие версии — cmd:harness.probe. */
  get harnesses(): readonly HarnessInfo[] { return this._harnesses; }
  /** Курсор сессии — последний seq, виденный по любому соединению (для `since` при переподключении). */
  lastSeq(sessionId: string): number { return this.seqs.get(sessionId) ?? -1; }

  /** Состояние изменилось (готовность, соединение, блокировка): вернувшаяся функция отписывает. */
  onState(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /**
   * Открыть соединение; после обрыва — переподключается сам, пока не закрыт close() или не заблокирован.
   * Заблокированное (ключа нет, отозвано) открывается снова этим же вызовом — блокировка снимается.
   */
  open(): void {
    const busy = !this.stopped && (this.sock !== null || this.retryTimer !== null);
    this.stopped = false;
    this.setBlocked(null);
    if (!busy) this.connect();
  }

  close(): void {
    this.stopped = true;
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    const sock = this.sock;
    this.sock = null;
    this.failChallenge();
    this.setReady(false, false);
    sock?.close();
  }

  /**
   * Команда серверу: ответ приходит по id. До готовности — ждёт рукопожатия (таймаут идёт). Отказ сервера
   * (ok: false) — ClientError с кодом; обрыв или таймаут — тоже ClientError (CLOSED / TIMEOUT); соединение
   * заблокировано — сразу ClientError с причиной (no-key, unauthorized, revoked).
   */
  cmd(frame: ClientFrame, o: { timeoutMs?: number } = {}): Promise<ClientFrame> {
    if (this._blocked !== null) return Promise.reject(new ClientError(this._blocked, `соединения нет: ${this._blocked}`));
    return this.request(frame, o.timeoutMs ?? this.cmdTimeoutMs, false);
  }

  /** Сам запрос: до готовности ждёт в очереди (hello — исключение, ему очередь не нужна: он и делает готовность). */
  private request(frame: ClientFrame, timeoutMs: number, sendNow: boolean): Promise<ClientFrame> {
    const id = `c${++this.nextId}`;
    const full = { v: ENVELOPE_VERSION, ts: Date.now(), id, ...frame };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(id); this.pending.delete(id); reject(new ClientError('TIMEOUT', `сервер не ответил на ${String(frame['type'])}`)); }, timeoutMs);
      this.waiters.set(id, { resolve, reject, timer });
      if (sendNow || this._ready) this.send(full);
      else this.pending.set(id, full);
    });
  }

  /** Подписка на сессию; запоминается — после обрыва подписка повторяется с курсором `since`, сервер догоняет. */
  async subscribe(sessionId: string, o: { since?: number } = {}): Promise<ClientFrame> {
    const since = o.since ?? this.seqs.get(sessionId);
    const ack = await this.cmd({ type: 'cmd:session.subscribe', sessionId, ...(since !== undefined ? { since } : {}) });
    this.subs.set(sessionId, { ...(since !== undefined ? { since } : {}) });
    return ack;
  }

  async unsubscribe(sessionId: string): Promise<ClientFrame> {
    this.subs.delete(sessionId);
    return this.cmd({ type: 'cmd:session.unsubscribe', sessionId });
  }

  /** Отметить курсор вручную (например, из снапшота): вперёд — только. */
  noteSeq(sessionId: string, seq: number): void {
    if (Number.isFinite(seq) && seq > this.lastSeq(sessionId)) this.seqs.set(sessionId, seq);
  }

  // ─── внутреннее ────────────────────────────────────────────────────────────

  private connect(): void {
    if (this.stopped) return;
    const make = this.o.socket ?? ((url: string) => {
      const ws = new WebSocket(url);
      return { send: (d) => ws.send(d), close: () => ws.close(), onOpen: (fn) => { ws.onopen = fn; }, onMessage: (fn) => { ws.onmessage = (e) => fn(String(e.data)); }, onClose: (fn) => { ws.onclose = (e) => fn({ code: e.code, reason: e.reason }); } };
    });
    let sock: SocketLike;
    try { sock = make(this.o.url); } catch { this.scheduleRetry(); return; }
    this.earlyChallenge = null;
    this.sock = sock;
    sock.onOpen(() => {
      if (this.sock !== sock) return;
      this._generation++;
      this.attempt = 0;
      // отказ сервера на hello приходит раньше кадра закрытия — его код и закрывает соединение с той же причиной
      void this.handshake(sock).catch((e: unknown) => this.drop(sock, String((e as Error)?.message ?? e), e instanceof ClientError && e.code === 'UNAUTHORIZED' ? { code: 4401 } : {}));
    });
    sock.onMessage((data) => { if (this.sock === sock) this.onMessage(data); });
    sock.onClose((info) => { if (this.sock === sock) this.drop(sock, 'соединение закрыто', info ?? {}); });
  }

  /** Рукопожатие (§3.1–§3.2): по ключу — вызов, (спаривание — присоединение к талону), подпись; затем hello уровня 2. */
  private async handshake(sock: SocketLike): Promise<void> {
    let hello: ClientFrame = { type: 'cmd:hello', proto: 2, lastSeq: {}, ...(this.o.client ? { client: this.o.client } : {}) };
    if (this.o.auth) {
      // ключа нет — вызов ждать незачем
      const signer = await this.o.auth();
      if (this.sock !== sock) return;
      if (!signer) { this.block(sock, 'no-key'); return; }
      const nonce = await this.waitChallenge();
      if (this.sock !== sock) return;
      if (this.o.pairing && !this.joined) {
        const r = await this.joinTicket(this.o.pairing);
        if (this.sock !== sock) return;
        if (r === null) return; // соединение ушло, пока шли кадры
        if (!r.ok) { this.o.onPairFailed?.(r.code, r.message); this.block(sock, 'pair-failed'); return; }
        this.joined = true;
        this.pairDeadline = r.expiresAt + 5000;
        this.o.onPairJoined?.({ code: r.code, expiresAt: r.expiresAt });
      }
      const sig = await signer.sign(nonce);
      if (this.sock !== sock) return;
      hello = { ...hello, auth: { device: signer.fingerprint, nonce, alg: 'ES256', sig } };
    }
    const ack = await this.request(hello, this.cmdTimeoutMs, true);
    if (this.sock !== sock) return;
    const data = (ack['data'] ?? {}) as { proto?: number; features?: string[]; device?: HelloDevice; models?: unknown; defaultModel?: unknown; profiles?: unknown; harnesses?: unknown; pool?: unknown; settings?: unknown };
    const device = data.device && Array.isArray(data.device.rights) ? data.device : undefined;
    this._models = Array.isArray(data.models) ? data.models.filter((m): m is ModelInfo => !!m && typeof m === 'object' && typeof (m as ModelInfo).id === 'string' && (m as ModelInfo).id !== '') : [];
    this._defaultModel = typeof data.defaultModel === 'string' && this._models.some((m) => m.id === data.defaultModel) ? data.defaultModel : undefined;
    this._profiles = Array.isArray(data.profiles) ? (data.profiles as unknown[]).filter((p): p is ProfileInfo => !!p && typeof p === 'object' && typeof (p as ProfileInfo).name === 'string' && (p as ProfileInfo).name !== '').map((p) => ({ ...p, models: Array.isArray(p.models) ? p.models.filter((m): m is ModelInfo => !!m && typeof m === 'object' && typeof (m as ModelInfo).id === 'string') : [] })) : [];
    this._rights = new Set(device ? device.rights.filter((r): r is DeviceRight => (DEVICE_RIGHTS as readonly string[]).includes(r)) : DEVICE_RIGHTS);
    this._device = device;
    this._features = data.features ?? [];
    this._harnesses = Array.isArray(data.harnesses) ? (data.harnesses as unknown[]).filter((h): h is HarnessInfo => !!h && typeof h === 'object' && typeof (h as HarnessInfo).id === 'string' && (h as HarnessInfo).id !== '' && typeof (h as HarnessInfo).installed === 'boolean') : [];
    const pool = data.pool as Partial<PoolStats> | undefined;
    this._pool = pool && typeof pool.warm === 'number' && typeof pool.target === 'number' ? { warm: pool.warm, target: pool.target } : undefined;
    this._settings = parseServerSettings(data.settings);
    this.setReady(true, true);
    this.o.onReady?.({ level: data.proto ?? 1, features: data.features ?? [], ...(device ? { device } : {}), ...(this._models.length ? { models: [...this._models], ...(this._defaultModel ? { defaultModel: this._defaultModel } : {}) } : {}), ...(this._profiles.length ? { profiles: [...this._profiles] } : {}), ...(this._harnesses.length ? { harnesses: [...this._harnesses] } : {}), ...(this._settings ? { settings: this._settings } : {}) });
    // подписки прежнего соединения — с курсором: сервер дошлёт пропущенное (догон) или снапшот
    for (const [sessionId, s] of this.subs) {
      const since = this.seqs.get(sessionId) ?? s.since;
      void this.cmd({ type: 'cmd:session.subscribe', sessionId, ...(since !== undefined ? { since } : {}) }).then((a) => this.o.onEvent?.({ type: 'client:resubscribed', sessionId, resume: (a['data'] as { resume?: unknown } | undefined)?.resume }), () => undefined);
    }
    for (const [id, f] of this.pending) { this.pending.delete(id); this.send(f); }
  }

  /** Вызов рукопожатия — первый кадр сокета внешнего соединения; успел прийти до ожидания — берём из буфера. */
  private waitChallenge(): Promise<string> {
    if (this.earlyChallenge !== null) {
      const nonce = this.earlyChallenge;
      this.earlyChallenge = null;
      return Promise.resolve(nonce);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.challenge = null; reject(new Error('сервер не прислал вызов ключа')); }, this.challengeMs);
      this.challenge = { resolve, reject, timer };
    });
  }

  private failChallenge(): void {
    const c = this.challenge;
    this.challenge = null;
    if (c) { clearTimeout(c.timer); c.reject(new Error('соединение оборвалось до вызова')); }
  }

  /** Присоединиться к талону спаривания — команда до hello (§3.2). null — соединение ушло. */
  private async joinTicket(p: PairJoin): Promise<{ ok: true; code: string; expiresAt: number } | { ok: false; code: string; message: string } | null> {
    try {
      const r = await this.request({ type: 'cmd:device.pair.join', pairId: p.pairId, secret: p.secret, pubkey: p.pubkey, name: p.name, ...(p.platform ? { platform: p.platform } : {}) }, this.cmdTimeoutMs, true);
      const d = (r['data'] ?? {}) as { code?: string; expiresAt?: number };
      if (typeof d.code !== 'string' || typeof d.expiresAt !== 'number') return { ok: false, code: 'SCHEMA', message: 'сервер ответил не о том' };
      return { ok: true, code: d.code, expiresAt: d.expiresAt };
    } catch (e) {
      if (e instanceof ClientError && (e.code === 'CLOSED' || e.code === 'TIMEOUT') && this.sock === null) return null;
      return { ok: false, code: e instanceof ClientError ? e.code : 'ERROR', message: (e as Error).message };
    }
  }

  private onMessage(data: string): void {
    let f: ClientFrame;
    try { f = JSON.parse(data) as ClientFrame; } catch { return; /* битый кадр — мимо */ }
    const id = f['id'];
    if (typeof id === 'string' && this.waiters.has(id)) {
      const w = this.waiters.get(id)!;
      this.waiters.delete(id);
      clearTimeout(w.timer);
      if (f['ok'] === false) w.reject(new ClientError(String(f['code'] ?? 'ERROR'), String(f['message'] ?? ''), f['data']));
      else w.resolve(f);
      return;
    }
    if (f['type'] === 'event:auth.challenge') {
      const nonce = typeof f['nonce'] === 'string' ? f['nonce'] : null;
      if (this.challenge) {
        const c = this.challenge;
        this.challenge = null;
        clearTimeout(c.timer);
        if (nonce) c.resolve(nonce); else c.reject(new Error('вызов без nonce'));
      } else if (this.o.auth && !this._ready && nonce) {
        this.earlyChallenge = nonce; // сервер прислал вызов, а клиент ещё читает ключ из хранилища
      }
      return;
    }
    if (f['type'] === 'event:hello') {
      // сервер из рукопожатия: версия и время в работе (для «Настройки → Общие» в живом режиме)
      const s = f['server'] as { version?: unknown; uptimeMs?: unknown } | undefined;
      if (s && typeof s.version === 'string') this._server = { version: s.version, uptimeMs: typeof s.uptimeMs === 'number' ? s.uptimeMs : 0, at: Date.now() };
    }
    const sessionId = f['sessionId'];
    const seq = f['seq'];
    if (typeof sessionId === 'string' && typeof seq === 'number') this.noteSeq(sessionId, seq);
    this.o.onEvent?.(f);
  }

  private send(frame: ClientFrame): void {
    try { this.sock?.send(JSON.stringify(frame)); } catch { /* сокет уходит — close придёт следом */ }
  }

  /** Соединение потеряло смысл: закрыть сокет и не пробовать, пока не откроют снова. */
  private block(sock: SocketLike, why: Exclude<Blocked, null>): void {
    this.setBlocked(why);
    sock.close();
    this.drop(sock, why);
  }

  /** Соединение потеряно: команды — с отказом, повтора нет, только если закрыл сам клиент или заблокирован. */
  private drop(sock: SocketLike, _why: string, info: { code?: number; reason?: string } = {}): void {
    if (this.sock !== sock) return;
    this.sock = null;
    this.earlyChallenge = null;
    // сокет мог остаться открытым (таймаут вызова или hello) — закрыть; уже закрытый закрывается молча
    try { sock.close(); } catch { /* уже */ }
    this.failChallenge();
    if (this._blocked === null) {
      // сервер закрыл сам кодом входа: устройство отозвано; ключ не принят — если это не ожидание подтверждения спаривания
      if (info.code === 4402) this.setBlocked('revoked');
      else if (info.code === 4401 && this.o.auth) {
        // спаривание: «не подтверждено» — не отказ, ждём пульта до срока талона
        const waiting = this.o.pairing !== undefined && this.joined && Date.now() < this.pairDeadline;
        if (!waiting) this.setBlocked(this.o.pairing ? 'pair-failed' : 'unauthorized');
      }
    }
    const reconnect = this._blocked === null && !this.stopped;
    this.setReady(false, reconnect);
    for (const [id, w] of this.waiters) { this.waiters.delete(id); clearTimeout(w.timer); w.reject(new ClientError('CLOSED', 'соединение с сервером оборвалось')); }
    this.pending.clear();
    if (reconnect) this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    // в спаривании повторяем чаще: пульт подтверждает через несколько секунд, телефону нельзя спать по 8 с
    const ms = Math.min(this.retry[0] * 2 ** this.attempt, this.o.pairing ? Math.min(this.retry[1], 2000) : this.retry[1]);
    this.attempt++;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, ms);
  }

  private setReady(ready: boolean, reconnect: boolean): void {
    const was = this._ready;
    this._ready = ready;
    this.publish();
    if (was && !ready) this.o.onClose?.({ reconnect });
  }

  private setBlocked(why: Blocked): void {
    if (this._blocked === why) return;
    this._blocked = why;
    this.publish();
  }

  private publish(): void {
    this._snap = { ready: this._ready, generation: this._generation, blocked: this._blocked, rights: this._rights };
    for (const fn of this.listeners) fn();
  }
}
