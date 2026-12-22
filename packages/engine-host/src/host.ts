// Хост движков (срез 1, шаг 3): та половина supervisor'а, что держит движки сессий. Хаб (сеть, реестр, журнал)
// — другой процесс; обновление и падение хаба сессий не обрывают. Канал между ними — protocol/host-link.ts:
// хост — WebSocket-сервер на 127.0.0.1, хаб подключается сам и подтверждает записи по номеру источника.
// Панели с потоком (Э3-2, терминал; Э3-3, удалённый браузер): команда приходит с id соединения клиента (подписчик),
// кадры события уходят хабу записью host.panel {client, frame} вне потока сессий; hub.detach / смена воплощения хаба —
// отписка (терминалы и браузеры живут дальше).
import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, WebSocket } from 'ws';
import { HOST_BATCH_MAX, hostLinkFrameSchema, type HostBroadcastEvent, type HostLinkFrame, type HostPanelEvent, type HostRecord, type PoolStats, type ServerSettings, type SessionSummaryWithQueueV2 } from '@perimeter/protocol';
import { SessionOutbox, type HostRecordDraft, type OutboxOptions } from './outbox.js';

export type CommandResult = { ok: true; data?: unknown } | { ok: false; code: string; message: string; data?: unknown };

/** Откуда команда: id соединения клиента хаба — подписчик потока панели (cmd:term.*, cmd:rb.*), остальным командам не нужен. */
export interface CommandContext {
  client?: string;
}

/** Движок: исполняет команду клиента (реплика, ответ на карточку, стоп…) и кормит хост потоком. */
export interface EngineDriver {
  command(sessionId: string, frame: Record<string, unknown>, ctx?: CommandContext): Promise<CommandResult> | CommandResult;
  /** соединение клиента хаба ушло (hub.detach): отписать его от всех потоков панелей — терминалы и браузеры живут дальше */
  detach?(client: string): void;
  /** хаб — другое воплощение (hub.hello с новым hubId): прежних клиентов нет, отписать всех подписчиков панелей */
  detachAll?(): void;
  /** хост останавливается: погасить движки (SessionDriver); подставному движку не нужно */
  stop?(): Promise<void>;
  /** возможности уровня 2, которые держит движок (session.transfer…): хост объявляет их хабу в host.attach */
  readonly features?: readonly string[];
  /** пул тёплых процессов движка (ЭП-6): тёплые/целевые на сейчас — хост отдаёт хабу в host.attach и host.pool; нет — undefined */
  readonly pool?: PoolStats | null;
  /** настройки движка «сколько живут сессии» (22.12): host.attach.settings и host.settings — хаб отдаёт их в hello и ack hello; нет — undefined */
  readonly serverSettings?: ServerSettings | null;
}

export interface HostSession {
  readonly id: string;
  /** сводка сессии — слова хоста: состояние, имя, модель, очередь */
  summary: SessionSummaryWithQueueV2;
  readonly outbox: SessionOutbox;
  /** сессия удалена: записи больше не принимаются, запись x доезжает до хаба — сессия уходит из хоста */
  removed?: boolean;
}

export interface EngineHostOptions {
  port: number;
  /** по умолчанию 127.0.0.1: хост говорит только с хабом этой машины */
  host?: string;
  /** общий с хабом пароль канала */
  token: string;
  version?: string;
  driver: EngineDriver;
  outbox?: OutboxOptions;
  /** окно сборки живого батча, мс (по умолчанию 16) */
  batchMs?: number;
  log?: (line: string) => void;
}

const sameSecret = (a: string, b: string): boolean => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export class EngineHost {
  /** воплощение хоста: с ним сравнивается источник записей в журнале хаба */
  readonly hostId = randomBytes(6).toString('hex');
  private readonly sessions = new Map<string, HostSession>();
  private readonly wss: WebSocketServer;
  private readonly log: (line: string) => void;
  private readonly batchMs: number;
  private hub: WebSocket | null = null;
  /** воплощение хаба, с которым говорим (hub.hello.hubId): сменилось — прежних клиентов нет, подписчики панелей отписываются */
  private hubId: string | null = null;
  private resumed = false;
  private readonly dirty = new Set<string>();
  /** по сессии — что уже отправлено живыми батчами (подтверждение — другое) */
  private readonly sent = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly o: EngineHostOptions) {
    this.log = o.log ?? (() => {});
    this.batchMs = o.batchMs ?? 16;
    this.wss = new WebSocketServer({ host: o.host ?? '127.0.0.1', port: o.port, maxPayload: 64 * 1024 * 1024 });
    this.wss.on('connection', (ws) => {
      ws.on('message', (data) => this.onMessage(ws, data));
      ws.on('close', () => { if (this.hub === ws) { this.hub = null; this.resumed = false; } });
      ws.on('error', () => { /* close придёт следом */ });
    });
  }

  async listen(): Promise<{ port: number; url: string }> {
    await new Promise<void>((resolve, reject) => { this.wss.once('listening', () => resolve()); this.wss.once('error', reject); });
    const port = (this.wss.address() as AddressInfo).port;
    return { port, url: `ws://${this.o.host ?? '127.0.0.1'}:${port}` };
  }

  get connected(): boolean { return this.hub !== null && this.resumed; }
  get buffered(): number { return [...this.sessions.values()].reduce((n, s) => n + s.outbox.size, 0); }

  /* ───── от движка ───── */

  open(summary: SessionSummaryWithQueueV2): HostSession {
    const s = this.sessions.get(summary.id);
    if (s) return s;
    const created: HostSession = { id: summary.id, summary, outbox: new SessionOutbox(this.o.outbox) };
    this.sessions.set(summary.id, created);
    return created;
  }

  /** Сессии у хоста больше нет (удалена, выгружена) — сразу, без слова хабу. */
  forget(sessionId: string): void { this.sessions.delete(sessionId); }

  /**
   * Сессия удалена: в поток — запись x (хаб снимает её с реестра и убирает журнал), новые записи не принимаются.
   * Сессия живёт в хосте, пока хаб не подтвердит x (хаба нет — ждёт в буфере, как остальной поток).
   */
  remove(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (!s || s.removed) return;
    s.removed = true;
    this.push(sessionId, { k: 'x' });
  }

  /** Удалённая сессия с пустым буфером (хаб подтвердил запись x) — уходит из хоста. */
  private retire(sessionId: string): void {
    const s = this.sessions.get(sessionId);
    if (s?.removed && s.outbox.size === 0) this.sessions.delete(sessionId);
  }

  session(sessionId: string): HostSession | undefined { return this.sessions.get(sessionId); }

  private push(sessionId: string, r: HostRecordDraft): number | undefined {
    const s = this.sessions.get(sessionId);
    if (!s || (s.removed === true && r.k !== 'x')) return undefined;
    const n = s.outbox.push(r);
    this.touch(sessionId);
    return n;
  }

  /** Кадр события от движка (без конверта). */
  event(sessionId: string, draft: Record<string, unknown>): void { this.push(sessionId, { k: 'e', draft }); }
  /** Печать: дельта текста, размышления или ввода вызова. */
  delta(sessionId: string, kind: 'text' | 'thinking' | 'input_json', text: string, tool?: string): void { this.push(sessionId, { k: 'd', kind, text, ...(tool ? { tool } : {}) }); }
  /** Реплика человека: вернёт номер — по нему она снимается или помечается взятой. */
  user(sessionId: string, text: string, o: { images?: number; clientTag?: string; internal?: boolean } = {}): number | undefined {
    return this.push(sessionId, { k: 'u', text, ...(o.images ? { images: o.images } : {}), ...(o.clientTag ? { clientTag: o.clientTag } : {}), ...(o.internal ? { internal: true } : {}) });
  }
  userStatus(sessionId: string, ref: number, status: 'sent' | 'dropped'): void { this.push(sessionId, { k: 'q', ref, status }); }
  /**
   * Кадр панели подписчику (Э3-2: event:term.output/exit от терминала; Э3-3: event:rb.frame/state/exit от браузера):
   * вне потока сессий и журнала — без номера источника, seq 0 внутри кадра; хаб маршрутизирует записи соединению
   * client, пока оно живо. reliable — кадр браузера по подтверждению (подписка с ackFrames): медленному клиенту хаб
   * его не пропускает. Хаба нет — кадр пропадает (пропуски восстанавливает cmd:term.attach / cmd:rb.attach с последним кадром).
   */
  panel(client: string, frame: HostPanelEvent, reliable = false): void {
    this.send({ v: 1, ts: Date.now(), type: 'host.panel', client, frame, ...(reliable ? { reliable: true } : {}) });
  }
  /**
   * Кадр аккаунтов всем клиентам (ЭП-3: event:profiles / event:usage / event:profile.login от profileService): вне потока
   * сессий и журнала — записью host.broadcast, хаб рассылает её всем прошедшим рукопожатие на обоих уровнях. Хаба нет —
   * кадр пропадает (следующие hello / cmd:profile.list / event:profiles после переподключения дадут текущее состояние).
   */
  broadcast(frame: HostBroadcastEvent): void {
    this.send({ v: 1, ts: Date.now(), type: 'host.broadcast', frame });
  }
  /**
   * Пул тёплых процессов изменился (ЭП-6: тёплый готов, забран сессией, пересоздан): запись host.pool — хаб запоминает
   * и показывает свежее в hello уровня 1 и ack уровня 2. Хаба нет — кадр пропадает (attach понесёт текущее).
   */
  pool(stats: PoolStats): void {
    this.send({ v: 1, ts: Date.now(), type: 'host.pool', pool: stats });
  }
  /**
   * Настройки «сколько живут сессии» изменились (22.12, cmd:server.settings.set на движке): запись host.settings — хаб запоминает
   * и показывает свежие в hello уровня 1 и ack уровня 2. Хаба нет — кадр пропадает (attach понесёт текущие).
   */
  settings(settings: ServerSettings): void {
    this.send({ v: 1, ts: Date.now(), type: 'host.settings', settings });
  }
  /** Сводка сессии изменилась (состояние, имя, очередь): хаб и клиенты узнают в порядке потока. */
  meta(sessionId: string, patch: Partial<Omit<SessionSummaryWithQueueV2, 'id'>>): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    s.summary = { ...s.summary, ...patch } as SessionSummaryWithQueueV2;
    this.push(sessionId, { k: 'm', session: s.summary });
  }

  private touch(sessionId: string): void {
    this.dirty.add(sessionId);
    if (!this.resumed || this.timer !== null) return;
    this.timer = setTimeout(() => { this.timer = null; this.flushNow(); }, this.batchMs);
    this.timer.unref?.();
  }

  /** Выплеснуть накопленное сейчас, не дожидаясь окна батча: ответ на команду уходит после — хаб применит записи раньше него. */
  flush(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.flushNow();
  }

  private flushNow(): void {
    if (!this.hub || !this.resumed) return;
    for (const sid of this.dirty) {
      const s = this.sessions.get(sid);
      if (!s) continue;
      const items = s.outbox.after(this.sent.get(sid) ?? -1);
      if (items.length === 0) continue;
      this.send({ v: 1, ts: Date.now(), type: 'host.batch', sessionId: sid, live: true, items });
      this.sent.set(sid, items[items.length - 1]!.n);
    }
    this.dirty.clear();
  }

  /* ───── от хаба ───── */

  private onMessage(ws: WebSocket, data: WebSocket.RawData): void {
    let frame: HostLinkFrame;
    try { frame = hostLinkFrameSchema.parse(JSON.parse(data.toString())); } catch { return; /* битый кадр канала — молча */ }
    switch (frame.type) {
      case 'hub.hello': return this.attach(ws, frame.token, frame.hubId);
      case 'hub.resume': return this.resume(frame.cursors);
      case 'hub.ack':
        this.sessions.get(frame.sessionId)?.outbox.ack(frame.n);
        this.retire(frame.sessionId);
        return;
      case 'hub.command': {
        if (ws !== this.hub) return;
        const sessionId = String(frame.frame['sessionId'] ?? '');
        void Promise.resolve()
          .then(() => this.o.driver.command(sessionId, frame.frame, { ...(frame.client !== undefined ? { client: frame.client } : {}) }))
          .then(
            (r) => this.send({ v: 1, ts: Date.now(), type: 'host.reply', id: frame.id, ...r }),
            (e: unknown) => this.send({ v: 1, ts: Date.now(), type: 'host.reply', id: frame.id, ok: false, code: 'INTERNAL', message: String(e).slice(0, 1800) }),
          );
        return;
      }
      // клиент панелей ушёл: отписать от всех терминалов (они живут дальше — переживают реконнект клиента)
      case 'hub.detach':
        if (ws !== this.hub) return;
        this.o.driver.detach?.(frame.client);
        return;
      default: return;
    }
  }

  /** Хаб представился: сверяем пароль, показываем живые сессии; поток пойдёт после hub.resume. */
  private attach(ws: WebSocket, token: string, hubId: string | undefined): void {
    if (!sameSecret(token, this.o.token)) {
      this.log(`[host] хаб с чужим паролем канала — соединение закрыто (4401)`);
      ws.close(4401, 'bad token');
      return;
    }
    if (this.hub && this.hub !== ws) this.hub.close(4401, 'replaced');
    this.hub = ws;
    this.resumed = false;
    this.sent.clear();
    // другое воплощение хаба (рестарт): id его клиентов начинаются заново — прежние подписчики панелей уже не те
    if (this.hubId !== null && this.hubId !== hubId) this.o.driver.detachAll?.();
    this.hubId = hubId ?? null;
    const pool = this.o.driver.pool ?? undefined;
    const settings = this.o.driver.serverSettings ?? undefined;
    this.send({
      v: 1, ts: Date.now(), type: 'host.attach', hostId: this.hostId, version: this.o.version ?? '0.0.0',
      features: [...(this.o.driver.features ?? [])],
      ...(pool ? { pool } : {}),
      ...(settings ? { settings } : {}),
      sessions: [...this.sessions.values()].filter((s) => !s.removed).map((s) => ({ session: s.summary, ...(s.outbox.oldestN !== null ? { buffered: s.outbox.oldestN } : {}) })),
    });
  }

  /** Хаб показал журналы: шлём каждой сессии то, чего в них нет, старое — раньше живого. */
  private resume(cursors: Record<string, number>): void {
    if (!this.hub) return;
    for (const s of this.sessions.values()) {
      const backlog = s.outbox.after(cursors[s.id] ?? -1);
      const last = backlog.length ? backlog[backlog.length - 1]!.n : -1;
      for (let at = 0; at < backlog.length; at += HOST_BATCH_MAX) {
        const items = backlog.slice(at, at + HOST_BATCH_MAX);
        this.send({ v: 1, ts: Date.now(), type: 'host.batch', sessionId: s.id, live: at + HOST_BATCH_MAX >= backlog.length, items });
      }
      this.sent.set(s.id, last);
    }
    this.resumed = true;
    this.flush();
  }

  private send(frame: HostLinkFrame): void {
    if (this.hub && this.hub.readyState === WebSocket.OPEN) this.hub.send(JSON.stringify(frame));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    await this.o.driver.stop?.();
    this.hub?.close(4405, 'shutdown');
    await new Promise<void>((resolve) => { this.wss.close(() => resolve()); });
  }
}
