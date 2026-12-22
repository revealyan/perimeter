// Канал к хосту движков (срез 1, шаг 3), сторона хаба. Хаб подключается к хосту сам (protocol/host-link.ts),
// применяет записи потока к журналам сессий по номеру источника и подтверждает их: хаб — арбитр seq и писатель
// журнала (§7.2, §14.2 вопрос 5), хост — источник событий. Реестр сессий — зеркало слов хоста: сводки и очереди
// приходят записями m и списком attach, lastSeq хаб запоминает сам.
// Панели с потоком (Э3-2, терминал): команда уходит хосту с id соединения клиента (hub.command.client); кадры
// event:term.output/exit хост шлёт записью host.panel — хаб маршрутизирует их тому соединению (Hub.panel); клиент
// ушёл — Hub.remove зовёт detach(id) → hub.detach хосту (канал оборван — уйдёт после переподключения).
import { randomBytes } from 'node:crypto';
import { WebSocket } from 'ws';
import {
  HOST_LINK_ERRORS, hostLinkFrameSchema,
  type HostLinkFrame, type HostRecord, type ServerSettings, type SessionSummaryWithQueueV2,
} from '@perimeter/protocol';
import { Hub, type Dispatch, type ReplyData, type SessionRegistry } from './hub.js';
import { Pairing, type DeviceRegistry } from './devices.js';
import type { ProjectStore } from './projects.js';
import { startHubServer, type HubServer, type HubServerOptions } from './wss.js';
import type { Draft } from './stream.js';

/** Реестр сессий хаба: сводки и очереди — слова хоста, seq — счётчик самого хаба. */
export class HostRegistry implements SessionRegistry {
  readonly sessions = new Map<string, SessionSummaryWithQueueV2>();
  readonly seqs = new Map<string, number>();
  summary(sessionId: string) { return this.sessions.get(sessionId); }
  list() { return [...this.sessions.values()]; }
  queue(sessionId: string) { return this.sessions.get(sessionId)?.queue; }
  lastSeq(sessionId: string) { return this.seqs.get(sessionId); }
}

export interface HostLinkOptions {
  url: string;
  token: string;
  version: string;
  registry: HostRegistry;
  /** пауза перед переподключением: от и до, с ростом по прогрессии (по умолчанию 100–3000 мс) */
  retryMs?: [number, number];
  /** подтверждать записи хосту; false — только для теста потери подтверждений */
  ack?: boolean;
  /** сколько ждать ответа хоста на команду, мс (по умолчанию 30 000) */
  commandTimeoutMs?: number;
  log?: (line: string) => void;
}

const RETRY: [number, number] = [100, 3000];
const COMMAND_TIMEOUT_MS = 30_000;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Команды, где хост ждёт Claude Code (ЭП-5: `claude mcp list` проверяет каждый сервер — до минуты; набор z.ai и
 * «добавить всем» — по каждому аккаунту), — свои таймауты, как в бете (supervisor/src/wss.ts ждал без посредника).
 * Мелкое от беты (ЭП-7): хост ждёт программы машины — cmd:env.probe (claude --version до 15 с, остальные по 6 с,
 * chromium и docker info следом), cmd:keys.check (ssh-keygen -F 5 с + ssh -T 20 с), cmd:transcript.image (читает
 * транскрипт построчно до первой записи с toolUseId — файлы по 100+ МБ); клиент ждёт их 60 / 40 / 120 с.
 */
export const SLOW_COMMANDS_MS: Readonly<Record<string, number>> = {
  'cmd:mcp.list': 120_000, 'cmd:mcp.add': 120_000, 'cmd:mcp.remove': 120_000, 'cmd:mcp.toggle': 120_000,
  'cmd:mcp.shared': 180_000, 'cmd:mcp.preset': 300_000, 'cmd:mcp.shared.add': 300_000, 'cmd:mcp.shared.remove': 300_000,
  'cmd:mcp.login.start': 60_000, 'cmd:mcp.catalog.search': 45_000,
  'cmd:env.probe': 60_000, 'cmd:keys.check': 45_000, 'cmd:transcript.image': 120_000,
  // история сессии из транскрипта беты (адаптер «бета → хаб», Н3): транскрипты бывают по 100+ МБ, читаются целиком
  'cmd:transcript.get': 120_000,
};
/** Таймаут команды хосту: медленной — свой из таблицы, остальным — общий (commandTimeoutMs, по умолчанию 30 с). */
export function hostCommandTimeoutMs(type: unknown, base: number): number { return SLOW_COMMANDS_MS[String(type ?? '')] ?? base; }

interface Pending { resolve: (r: ReplyData) => void; timer: NodeJS.Timeout }

export class HostLink {
  private ws: WebSocket | null = null;
  private hostId = '';
  /** воплощение хоста, для которого держим applied: номера источника у нового начинаются с 1 */
  private appliedHostId = '';
  /** воплощение этого хаба — в hub.hello: сменилось с точки зрения хоста — прежних клиентов нет, он отписывает всех подписчиков панелей */
  private readonly hubId = randomBytes(6).toString('hex');
  private resumed = false;
  private stopped = true;
  private attempt = 0;
  private nextId = 0;
  private readonly pending = new Map<string, Pending>();
  /** по сессии — последний применённый номер источника (в памяти): запись не применяется дважды */
  private readonly applied = new Map<string, number>();
  /** ушедшие клиенты панелей, о которых хост ещё не узнал (канал был оборван): hub.detach уйдёт после переподключения */
  private readonly detached = new Set<string>();
  private readonly retry: [number, number];
  private readonly log: (line: string) => void;

  constructor(private readonly hub: Hub, private readonly o: HostLinkOptions) {
    this.retry = o.retryMs ?? RETRY;
    this.log = o.log ?? (() => {});
  }

  /** Рукопожатие с хостом пройдено: команды исполняются, поток идёт. */
  get connected(): boolean { return this.ws !== null && this.resumed; }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.ws?.close(4405, 'shutdown');
    this.ws = null;
    this.resumed = false;
    this.failPending(HOST_LINK_ERRORS.HOST_UNAVAILABLE, 'хаб останавливается');
  }

  /** Команда клиента — хосту; хоста нет или он молчит — честная ошибка, команда не теряется молча. Панели с потоком хост адресует соединению client. */
  readonly dispatch: Dispatch = (frame, client): Promise<ReplyData> => {
    if (!this.connected || !this.ws) return Promise.resolve({ ok: false, code: HOST_LINK_ERRORS.HOST_UNAVAILABLE, message: 'хост движков не подключён' });
    return new Promise<ReplyData>((resolve) => {
      const id = `h${++this.nextId}`;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, code: HOST_LINK_ERRORS.HOST_TIMEOUT, message: 'хост не ответил на команду' });
      }, hostCommandTimeoutMs(frame['type'], this.o.commandTimeoutMs ?? COMMAND_TIMEOUT_MS));
      this.pending.set(id, { resolve, timer });
      this.ws!.send(JSON.stringify({ v: 1, ts: Date.now(), type: 'hub.command', id, frame, client: client.id }));
    });
  };

  /** Клиент панелей ушёл (Hub.remove): хост отписывает его от всех потоков; канал оборван — запомним и ушлём после переподключения. */
  detach(clientId: string): void {
    this.detached.add(clientId);
    this.flushDetach();
  }

  private flushDetach(): void {
    if (!this.connected || this.detached.size === 0) return;
    for (const client of this.detached) this.send({ v: 1, ts: Date.now(), type: 'hub.detach', client });
    this.detached.clear();
  }

  private async connect(): Promise<void> {
    while (!this.stopped) {
      try {
        const ws = new WebSocket(this.o.url, { handshakeTimeout: 3000 });
        await new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
        this.ws = ws;
        this.resumed = false;
        this.attempt = 0;
        ws.on('message', (data) => this.onFrame(data.toString()));
        ws.on('error', () => { /* close придёт следом */ });
        ws.on('close', () => {
          if (this.ws !== ws) return;
          this.ws = null;
          this.resumed = false;
          // хоста нет — его тёплых процессов (ЭП-6) и настроек «сколько живут сессии» (22.12) в hello больше нет, пока хост не вернётся
          this.hub.poolOf(undefined);
          this.hub.hostSettingsOf(undefined);
          this.failPending(HOST_LINK_ERRORS.HOST_UNAVAILABLE, 'связь с хостом оборвалась');
          if (!this.stopped) setTimeout(() => void this.connect(), this.retry[0]).unref?.();
        });
        ws.send(JSON.stringify({ v: 1, ts: Date.now(), type: 'hub.hello', token: this.o.token, version: this.o.version, hubId: this.hubId }));
        this.log('[hub] связь с хостом движков установлена');
        return;
      } catch {
        this.attempt++;
        await sleep(Math.min(this.retry[0] * 2 ** this.attempt, this.retry[1]));
      }
    }
  }

  private onFrame(raw: string): void {
    let frame: HostLinkFrame;
    try { frame = hostLinkFrameSchema.parse(JSON.parse(raw)); } catch { return; /* битый кадр канала — молча */ }
    switch (frame.type) {
      case 'host.attach': return this.attached(frame.hostId, frame.sessions, frame.features ?? [], frame.pool, frame.settings);
      case 'host.batch': {
        const n = this.apply(frame.sessionId, frame.items, frame.live);
        if (this.o.ack !== false && n >= 0) this.send({ v: 1, ts: Date.now(), type: 'hub.ack', sessionId: frame.sessionId, n });
        return;
      }
      case 'host.reply': {
        const p = this.pending.get(frame.id);
        if (!p) return;
        clearTimeout(p.timer);
        this.pending.delete(frame.id);
        p.resolve(frame.ok ? { ok: true, data: frame.data } : { ok: false, code: frame.code ?? 'INTERNAL', message: frame.message ?? '', data: frame.data });
        return;
      }
      // кадр панели (терминал, браузер) — тому соединению, чья команда открыла/подписала; клиента нет — кадр пропадает (хост уже узнал об уходе);
      // reliable — кадр браузера по подтверждению: медленному клиенту его не пропускаем
      case 'host.panel':
        this.hub.panel(frame.client, { ...frame.frame }, frame.reliable === true);
        return;
      // кадр аккаунтов (ЭП-3: event:profiles / event:usage / event:profile.login) — всем прошедшим рукопожатие, обоим уровням
      case 'host.broadcast':
        this.hub.broadcast({ ...frame.frame });
        return;
      // пул тёплых процессов изменился (ЭП-6): тёплый готов / забран / пересоздан — запоминаем для hello
      case 'host.pool':
        this.hub.poolOf(frame.pool);
        return;
      // настройки «сколько живут сессии» изменились (22.12, cmd:server.settings.set на хосте): запоминаем для hello и ack уровня 2
      case 'host.settings':
        this.hub.hostSettingsOf(frame.settings);
        return;
      default: return;
    }
  }

  /** Хост показал живые сессии и свои возможности: сводки — в реестр, возможности — в ack на hello, хосту — курсоры из наших журналов. */
  private attached(hostId: string, sessions: Array<{ session: SessionSummaryWithQueueV2; buffered?: number }>, features: readonly string[] = [], pool?: { warm: number; target: number }, settings?: ServerSettings): void {
    this.hostId = hostId;
    this.hub.hostFeaturesOf(features);
    this.hub.poolOf(pool);
    this.hub.hostSettingsOf(settings);
    // хост перезапустился при живом хабе: его номера источника снова идут с 1 — «уже применённое» прошлого
    // воплощения к ним не относится (иначе записи нового хоста молча пропускались бы до прежнего номера)
    if (this.appliedHostId !== hostId) {
      this.applied.clear();
      this.appliedHostId = hostId;
    }
    const cursors: Record<string, number> = {};
    for (const s of sessions) {
      this.o.registry.sessions.set(s.session.id, s.session);
      this.mirror(s.session);
      const cursor = this.hub.stream(s.session.id).sourceCursor(hostId);
      if (cursor !== undefined) cursors[s.session.id] = cursor;
    }
    this.send({ v: 1, ts: Date.now(), type: 'hub.resume', cursors });
    this.resumed = true;
    // ушедшие за время обрыва клиенты панелей — теперь хост о них узнает
    this.flushDetach();
  }

  /** Записи сессии по порядку; возвращает последний применённый номер источника (−1 — пусто). */
  private apply(sessionId: string, items: HostRecord[], live: boolean): number {
    const stream = this.hub.stream(sessionId);
    let last = this.applied.get(sessionId) ?? -1;
    for (const r of items) {
      if (r.n <= last) continue; // уже применено (хост повторил печатающий хвост после обрыва связи)
      last = r.n;
      const x = `${this.hostId}:${r.n}`;
      switch (r.k) {
        case 'e': stream.emit(r.draft as Draft, x); break;
        // печать из отставшего буфера не нужна: дописанный блок придёт элементом; живая — идёт как есть
        case 'd': if (live) stream.delta(r.kind, r.text, r.tool); break;
        case 'u': stream.user(r.text, { images: r.images, clientTag: r.clientTag, internal: r.internal, x }); break;
        case 'q': stream.userStatusBySource(r.ref, r.status, x); break;
        case 'm': this.mirror(r.session); break;
        case 'x':
          this.o.registry.sessions.delete(sessionId);
          this.hub.sessionDeleted(sessionId);
          break;
        case 'gap': stream.markHole(x); break;
      }
    }
    if (items.length > 0) this.applied.set(sessionId, last);
    return items.length > 0 ? last : -1;
  }

  /** Сводка — в реестр-зеркало и всем клиентам (создание, изменение сведений, очередь). */
  private mirror(session: SessionSummaryWithQueueV2): void {
    const prev = this.o.registry.sessions.get(session.id);
    this.o.registry.sessions.set(session.id, session);
    this.hub.sessionChanged(session, prev);
  }

  private send(frame: HostLinkFrame): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(frame));
  }

  private failPending(code: string, message: string): void {
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ ok: false, code, message }); }
    this.pending.clear();
  }
}

export interface HubWithHostOptions extends Omit<HubServerOptions, 'registry' | 'dispatch' | 'onSeq' | 'hub' | 'host'> {
  /** где хост движков */
  engine: { url: string; token: string };
  link?: Partial<Omit<HostLinkOptions, 'url' | 'token' | 'version' | 'registry'>>;
  /** реестр устройств: с ним и с publicOrigin хаб пускает снаружи по ключу и спаривает по QR (срез 2 «Доступ») */
  devices?: DeviceRegistry;
  /** проекты среды (projects.ts): хаб исполняет cmd:project.* сам и дополняет cmd:session.new { projectId } папкой проекта */
  projects?: ProjectStore;
}

export interface HubWithHost { server: HubServer; link: HostLink; registry: HostRegistry; pairing: Pairing }

/**
 * Хаб целиком: сокеты для клиентов, канал к хосту движков, реестр-зеркало. Остановка глушит и канал.
 * Спаривание есть всегда (объект лёгкий), но ссылку для QR оно собирает только при publicOrigin.
 */
export async function startHub(o: HubWithHostOptions): Promise<HubWithHost> {
  const { engine, link: linkOpts, ...rest } = o;
  const registry = new HostRegistry();
  const pairing = new Pairing({ publicOrigin: o.publicOrigin, ...(o.now ? { now: o.now } : {}) });
  let link: HostLink;
  const hub: Hub = new Hub({
    feedsDir: o.feedsDir, version: o.version, registry, features: o.features, now: o.now, log: o.log,
    devices: o.devices, pairing, models: o.models, account: o.account, projects: o.projects,
    onSeq: (sessionId, seq) => { registry.seqs.set(sessionId, seq); },
    dispatch: (frame, client): Promise<ReplyData> | ReplyData => link.dispatch(frame, client),
    detach: (clientId) => link.detach(clientId),
  });
  link = new HostLink(hub, { url: engine.url, token: engine.token, version: o.version, registry, ...(linkOpts ?? {}) });
  const server = await startHubServer({ ...rest, hub, registry });
  link.start();
  const close = server.close.bind(server);
  return { server: { ...server, close: async () => { await link.stop(); await close(); } }, link, registry, pairing };
}
