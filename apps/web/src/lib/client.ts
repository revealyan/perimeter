// Клиент протокола v2 (срез 2, шаг 3, часть 1): сокет хаба, рукопожатие уровня 2, команды с ответом по id,
// подписки и догон после обрыва по lastSeq. Только транспорт и подписки — состояния пульта здесь нет: кадры
// уходят наверх (onEvent), ленту и список строит источник данных. Спецификация — docs/design/v2/protocol-v2.md.
// Сокет внедряется: в браузере — WebSocket, в тестах и тонком десктопе — подставной или мост.

import { ENVELOPE_VERSION } from '@perimeter/protocol';

export type ClientFrame = Record<string, unknown>;

/** Что нужно от сокета: отправить, закрыть, три события. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onOpen(fn: () => void): void;
  onMessage(fn: (data: string) => void): void;
  onClose(fn: () => void): void;
}

export interface ClientOptions {
  url: string;
  /** создать сокет (по умолчанию — WebSocket браузера) */
  socket?: (url: string) => SocketLike;
  /** пауза перед повтором соединения: от и до, с удвоением (по умолчанию 500 → 8000 мс) */
  retryMs?: [number, number];
  /** сколько ждать ответ на команду, мс (по умолчанию 15 000) */
  cmdTimeoutMs?: number;
  /** событие сервера (не ответ): лента, сигналы, сведения */
  onEvent?: (frame: ClientFrame) => void;
  /** рукопожатие прошло: уровень и возможности сервера */
  onReady?: (info: { level: number; features: string[] }) => void;
  /** соединение оборвалось (повтор — сам; закрыл клиент — connection: false в состоянии) */
  onClose?: (info: { reconnect: boolean }) => void;
}

export interface ClientState {
  /** сокет открыт и hello отвечен */
  ready: boolean;
  /** номер соединения: растёт на каждом переподключении — источник данных понимает, что дальше — догон */
  generation: number;
}

export class ClientError extends Error {
  constructor(readonly code: string, message: string, readonly data?: unknown) { super(message); }
}

interface Pending { resolve: (f: ClientFrame) => void; reject: (e: ClientError) => void; timer: ReturnType<typeof setTimeout> }
interface Subscription { since?: number }

const RETRY: [number, number] = [500, 8000];
const CMD_TIMEOUT_MS = 15_000;

export class HubClient {
  private sock: SocketLike | null = null;
  private pending = new Map<string, ClientFrame & { id: string }>();
  private waiters = new Map<string, Pending>();
  private subs = new Map<string, Subscription>();
  private seqs = new Map<string, number>();
  private nextId = 0;
  private stopped = true;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly retry: [number, number];
  private readonly cmdTimeoutMs: number;
  private _generation = 0;
  private _ready = false;

  constructor(private readonly o: ClientOptions) {
    this.retry = o.retryMs ?? RETRY;
    this.cmdTimeoutMs = o.cmdTimeoutMs ?? CMD_TIMEOUT_MS;
  }

  get state(): ClientState { return { ready: this._ready, generation: this._generation }; }
  get ready(): boolean { return this._ready; }
  get generation(): number { return this._generation; }
  /** Курсор сессии — последний seq, виденный по любому соединению (для `since` при переподключении). */
  lastSeq(sessionId: string): number { return this.seqs.get(sessionId) ?? -1; }

  /** Открыть соединение; после обрыва — переподключается сам, пока не закрыт close(). */
  open(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connect();
  }

  close(): void {
    this.stopped = true;
    if (this.retryTimer !== null) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    const sock = this.sock;
    this.sock = null;
    this.setReady(false, false);
    sock?.close();
  }

  /**
   * Команда серверу: ответ приходит по id. До готовности — ждёт рукопожатия (таймаут идёт). Отказ сервера
   * (ok: false) — ClientError с кодом; обрыв или таймаут — тоже ClientError (CLOSED / TIMEOUT).
   */
  cmd(frame: ClientFrame, o: { timeoutMs?: number } = {}): Promise<ClientFrame> {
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
      return { send: (d) => ws.send(d), close: () => ws.close(), onOpen: (fn) => { ws.onopen = fn; }, onMessage: (fn) => { ws.onmessage = (e) => fn(String(e.data)); }, onClose: (fn) => { ws.onclose = fn; } };
    });
    let sock: SocketLike;
    try { sock = make(this.o.url); } catch (err) { this.scheduleRetry(); return; }
    this.sock = sock;
    sock.onOpen(() => {
      if (this.sock !== sock) return;
      this._generation++;
      this.attempt = 0;
      // рукопожатие уровня 2 (§3.1): hello → event:hello → ack с proto и features
      void this.request({ type: 'cmd:hello', proto: 2, lastSeq: {} }, this.cmdTimeoutMs, true).then(
        (ack) => {
          if (this.sock !== sock) return;
          const data = (ack['data'] ?? {}) as { proto?: number; features?: string[] };
          this.setReady(true, true);
          this.o.onReady?.({ level: data.proto ?? 1, features: data.features ?? [] });
          // подписки прежнего соединения — с курсором: сервер дошлёт пропущенное (догон) или снапшот
          for (const [sessionId, s] of this.subs) {
            const since = this.seqs.get(sessionId) ?? s.since;
            void this.cmd({ type: 'cmd:session.subscribe', sessionId, ...(since !== undefined ? { since } : {}) }).then((a) => this.o.onEvent?.({ type: 'client:resubscribed', sessionId, resume: (a['data'] as { resume?: unknown } | undefined)?.resume }), () => undefined);
          }
          for (const [id, f] of this.pending) { this.pending.delete(id); this.send(f); }
        },
        () => this.drop(sock, 'рукопожатие не отвечено'),
      );
    });
    sock.onMessage((data) => { if (this.sock === sock) this.onMessage(data); });
    sock.onClose(() => { if (this.sock === sock) this.drop(sock, 'соединение закрыто'); });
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
    const sessionId = f['sessionId'];
    const seq = f['seq'];
    if (typeof sessionId === 'string' && typeof seq === 'number') this.noteSeq(sessionId, seq);
    this.o.onEvent?.(f);
  }

  private send(frame: ClientFrame): void {
    try { this.sock?.send(JSON.stringify(frame)); } catch { /* сокет уходит — close придёт следом */ }
  }

  /** Соединение потеряно: команды — с отказом, повтора нет, только если закрыл сам клиент. */
  private drop(sock: SocketLike, _why: string): void {
    if (this.sock !== sock) return;
    this.sock = null;
    this.setReady(false, !this.stopped);
    for (const [id, w] of this.waiters) { this.waiters.delete(id); clearTimeout(w.timer); w.reject(new ClientError('CLOSED', 'соединение с сервером оборвалось')); }
    this.pending.clear();
    if (!this.stopped) this.scheduleRetry();
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    const ms = Math.min(this.retry[0] * 2 ** this.attempt, this.retry[1]);
    this.attempt++;
    this.retryTimer = setTimeout(() => { this.retryTimer = null; this.connect(); }, ms);
  }

  private setReady(ready: boolean, reconnect: boolean): void {
    const was = this._ready;
    this._ready = ready;
    if (was && !ready) this.o.onClose?.({ reconnect });
  }
}
