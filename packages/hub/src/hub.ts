// Хаб (срез 1, шаг 2): рукопожатие уровней 1 и 2, маршрутизация команд, подписки, снапшот и страницы —
// без сокетов (транспорт — wss.ts). Сюда хост движков кладёт кадры потока, сюда клиенты шлют команды.
// Спецификация — docs/design/v2/protocol-v2.md §3–§4, §7, §9, §12.
// Проекты (этап 2, Э2-4) хаб исполняет сам — projects.ts: это не команды движка, без хоста они работают;
// cmd:session.new { projectId } хаб дополняет папкой проекта и его дефолтами до того, как кадр уйдёт хосту.
// Перенос сессий (этап 2, Э2-6) исполняет хост (transfer.ts): хаб пропускает тяжёлый кадр импорта одним куском (v1),
// разрешает проект по имени в кадре импорта (старое окно шлёт имя, хост знает только id) и объявляет возможность
// session.transfer, когда её объявил хост (host.attach.features).
// Панели (этап 3, Э3-1: cmd:fs.list/read, cmd:git.status, cmd:net.ports, cmd:sys.stats) — тоже хост (panels/): это
// операции на машине с папкой сессии; кадры v1 проходят парсером v1 и уходят хосту через dispatch обоим уровням,
// возможность `panels` хаб объявляет в ack на hello (уровням 1 и 2), когда её прислал хост.
// Терминал (Э3-2) и удалённый браузер (Э3-3) — панели с потоком: команда уходит хосту с подписчиком (client соединения,
// dispatch), кадры event:term.output/exit и event:rb.frame/state/exit хост шлёт хабу вне потока сессий (host.panel) —
// хаб маршрутизирует их тому соединению (panel(): медленному — пропуск, кроме кадра по подтверждению reliable);
// клиент ушёл — detach(его id) хосту, тот отписывает его от терминалов и браузеров.
// Поиск (этап 3, Э3-7a) — данные хаба, без хоста: cmd:search.query читает индекс search.ts (журналы ленты + имена из
// реестра), элементам потока — hook onItem; право read, только уровень 2, возможность `search` объявляет сам хаб.
import {
  CLOSE_CODES, DEVICE_RIGHTS, ENVELOPE_VERSION, FEED_QUEUE_TEXT_MAX, HELLO_FEATURES, PROTOCOL_LEVEL, SERVER_FEATURES, SERVER_SETTINGS_FEATURE, SUBSCRIPTION_MAX,
  negotiateLevel, parseFrame, parseFrameV2, rightFor, verifyDeviceNonce,
  type Cmd, type CmdHello, type DeviceRight, type PoolStats, type ProjectInfoFrame, type SearchKind, type ServerSettings, type SessionSummaryV2, type SessionSummaryWithQueueV2, type StorageInfoFrame, type SubscribeMode,
} from '@perimeter/protocol';
import { SessionStream, type Draft, type EmitResult, type HubClient } from './stream.js';
import type { JournalRecord } from '@perimeter/protocol';
import { SearchIndex } from './search.js';
import type { Effect } from './projector.js';
import type { DeviceRecord, DeviceRegistry, Pairing } from './devices.js';
import type { AccountModels, AccountStore } from './models.js';
import type { ProjectStore } from './projects.js';
import { isDir } from './storage.js';
import type { OriginKind } from './wss.js';

/** Вызов рукопожатия внешнего соединения (§3.2): выдаёт транспорт при открытии сокета, один раз и AUTH_NONCE_TTL_MS. */
export interface Challenge { value: string; expiresAt: number; used: boolean; done?: boolean }

/** Соединение клиента: уровень ставит рукопожатие. */
export interface HubConn extends HubClient {
  level: 1 | 2;
  /** откуда соединение: external — вход только по ключу устройства; нет поля — локальное (доверие от транспорта) */
  readonly kind?: OriginKind;
  /** вызов внешнего соединения — выдаёт транспорт, проверяет хаб */
  challenge?: Challenge | null;
  /** отпечаток устройства внешнего соединения — после успешного рукопожатия */
  device?: string;
  /** закрыть соединение кодом: отказ в рукопожатии (4401), отзыв устройства (4402) */
  cut?(code: number, reason: string): void;
}

export type ReplyData = { ok: true; data?: unknown } | { ok: false; code: string; message: string; data?: unknown };

/** Команды проектов и хранилища — кадры уже проверены схемой (parseFrame), здесь — для чтения полей без приведений. */
type ProjectCmd = Extract<Cmd, { type: 'cmd:project.new' | 'cmd:project.inspect' | 'cmd:project.create' | 'cmd:project.scan' | 'cmd:project.mkdir' | 'cmd:project.rename' | 'cmd:project.delete' | 'cmd:storage.set' }>;

/** Реестр сессий: сводки, очереди и lastSeq знает менеджер сессий (хост), не хаб. */
export interface SessionRegistry {
  summary(sessionId: string): SessionSummaryV2 | undefined;
  list(): SessionSummaryV2[];
  /** очередь сессии — в форме v1 (картинки base64) или v2 (числом): queueFor приводит к уровню соединения */
  queue(sessionId: string): ReadonlyArray<Record<string, unknown>> | undefined;
  /** lastSeq, переживший kill -9 (реестр мог уйти вперёд журнала); нет — undefined */
  lastSeq(sessionId: string): number | undefined;
  /** профили аккаунтов для cmd:profile.list и hello уровня 1 */
  profiles?(): unknown[];
}

/** Команды движка и реестра (реплика, карточка, стоп, имя, создание, панели) исполняет хост; клиент — для формы кадра. */
export type Dispatch = (frame: Record<string, unknown>, client: HubConn) => Promise<ReplyData> | ReplyData;

export interface HubOptions {
  feedsDir: string;
  version: string;
  registry: SessionRegistry;
  /** нет — команды движка получают err UNSUPPORTED */
  dispatch?: Dispatch;
  /**
   * Соединение, приславшее хосту команды панелей с потоком (cmd:term.*, cmd:rb.*), ушло — хост отписывает его от всех
   * потоков панелей (hostlink.ts → hub.detach). Вызывается и при оборванном канале: хост получит после переподключения.
   */
  detach?: (clientId: string) => void;
  /** что сверх базового хаб объявляет в ack (panels, rb — когда их держит хост) */
  features?: readonly string[];
  /** seq сессии ушёл вперёд — реестр запоминает (с коалесценцией) */
  onSeq?: (sessionId: string, seq: number) => void;
  /** реестр устройств (срез 2 «Доступ»): с ним внешние соединения входят по ключу и хаб объявляет device.auth */
  devices?: DeviceRegistry;
  /** спаривание: без него реестр только читается (list, revoke), спарить нельзя */
  pairing?: Pairing;
  /** модели аккаунта сервера (файл моделей установщика): с ним хаб объявляет `models` и отдаёт список в ack на hello */
  models?: AccountModels;
  /** аккаунт сервера целиком (модели по умолчанию + профили из реестра установщика; перечитывается по mtime) — с ним объявляются `models` и `profiles` */
  account?: AccountStore;
  /** проекты среды (projects.ts): с ним хаб исполняет cmd:project.* и cmd:storage.set (без хоста тоже), рассылает event:projects, а cmd:session.new { projectId } дополняет папкой проекта; нет — project.list пуст, остальное err NOT_CONFIGURED */
  projects?: ProjectStore;
  /**
   * Проекты держит не хаб, а то, что за dispatch (адаптер «бета → хаб», beta-adapter.ts: файл проектов — у беты): cmd:project.*
   * и cmd:storage.set уходят dispatch, уровень 1 берёт список и хранилище из hello хаба отсюда (уровень 2 — event:projects
   * от владельца проектов). Без projects и без этого — как раньше: список пуст, остальное NOT_CONFIGURED.
   */
  upstreamProjects?: { list(): ProjectInfoFrame[]; storageInfo(): StorageInfoFrame | undefined };
  /** отказы входа и отзывы — в журнал: внешние соединения видно по логу */
  log?: (line: string) => void;
  now?: () => number;
  /**
   * Сессию впервые открывают уровнем 2 (subscribe, snapshot.get, feed.page) — до ответа: адаптер «бета → хаб» (Н3)
   * укладывает историю из транскрипта беты, если журнал хаба её не покрывает; снапшот и страницы уходят уже с историей.
   * Промис ждём; отказ/ошибка — не мешают открытию (лента будет той, что есть).
   */
  beforeOpen?: (sessionId: string) => Promise<void>;
}

/** Права локального соединения — все: доверие от транспорта (ssh-туннель, окно приложения). */
const ALL_RIGHTS: ReadonlySet<DeviceRight> = new Set(DEVICE_RIGHTS);

/** Возможности, которые объявляет не хаб, а хост (панели, браузер, перенос сессий): приходят в host.attach.features. */
const HOST_FEATURES: readonly string[] = ['panels', 'rb', 'session.transfer'];
/** Перенос сессий кусками (Э2-6): команды уровня 2, исполняет хост; уровня 1 (старое окно) — export/import одним кадром. */
const V2_TRANSFER: readonly string[] = ['cmd:session.export.begin', 'cmd:session.export.read', 'cmd:session.export.release', 'cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.commit'];

/**
 * Кадры тяжелее кадра ленты (256 КБ): их потолок — maxPayload транспорта (16 МиБ), как в v1. Картинки с репликой;
 * импорт сессии одним куском (cmd:session.import: транскрипт в кадре — старое окно) и с патчем правок
 * (cmd:session.import.begin: патч едет вместе с полями сеанса — кусками идёт только транскрипт).
 */
const BULKY_COMMANDS: readonly string[] = ['cmd:message.send', 'cmd:session.import', 'cmd:session.import.begin'];

const ack = (ts: number, id: string, data?: unknown): Record<string, unknown> => ({ v: ENVELOPE_VERSION, ts, id, ok: true, ...(data !== undefined ? { data } : {}) });
const fail = (ts: number, id: string, code: string, message: string, data?: unknown): Record<string, unknown> => ({ v: ENVELOPE_VERSION, ts, id, ok: false, code, message, ...(data !== undefined ? { data } : {}) });

/** Кадр тяжелее лимита с этой командой — не ошибка: картинки с репликой едут в кадре (§10.1); импорт сессии — транскрипт и патч в кадре (Э2-6). */
export function isBulky(type: unknown): boolean { return BULKY_COMMANDS.includes(type as string); }

/** Команды панелей с потоком: хост шлёт кадры события подписчику — соединению клиента, от которого пришла команда (Э3-2 терминал, Э3-3 браузер). */
const PANEL_STREAM_CMDS: readonly string[] = ['cmd:term.', 'cmd:rb.'];
export function isPanelStreamCmd(type: unknown): boolean { return typeof type === 'string' && PANEL_STREAM_CMDS.some((p) => type.startsWith(p)); }
/** Медленный клиент (§10.2): выше этого буфера сокета вывод терминала пропускаем (догон — cmd:term.attach), выход процесса — всегда. */
export const TERM_BACKPRESSURE_BYTES = 8 * 1024 * 1024;
/** Медленный клиент (§10.2, как в бете): выше этого буфера кадры браузера пропускаем — кроме кадра по подтверждению (reliable: его ждут; следующий придёт после ack). */
export const RB_BACKPRESSURE_BYTES = 2 * 1024 * 1024;

/**
 * Форма очереди зависит от уровня соединения (§12.1): уровню 2 — картинки числом и превью текста; уровню 1 —
 * как в v1, с base64 (у хоста v2 картинок в очереди нет — старое окно увидит реплику без счётчика картинок).
 */
export function queueFor(level: 1 | 2, queue: ReadonlyArray<Record<string, unknown>> | undefined): Record<string, unknown>[] | undefined {
  if (!queue) return undefined;
  if (level === 1) return queue.map((q) => { const { images, truncated: _t, ...rest } = q; return Array.isArray(images) ? { ...rest, images } : rest; });
  return queue.map((q) => {
    const text = String(q['text'] ?? '');
    const images = q['images'];
    const count = Array.isArray(images) ? images.length : typeof images === 'number' ? images : 0;
    return {
      id: q['id'], ts: q['ts'], sent: q['sent'],
      text: text.length > FEED_QUEUE_TEXT_MAX ? text.slice(0, FEED_QUEUE_TEXT_MAX) : text,
      ...(text.length > FEED_QUEUE_TEXT_MAX ? { truncated: true } : {}),
      ...(count > 0 ? { images: count } : {}),
    };
  });
}

export class Hub {
  private readonly streams = new Map<string, SessionStream>();
  private readonly conns = new Map<string, HubConn>();
  private readonly ready = new Set<string>();
  /** подписки соединения: id сессий в режимах live/watch */
  private readonly subs = new Map<string, Set<string>>();
  /** права соединения: локальному — все, внешнему — права его устройства */
  private readonly rights = new Map<string, ReadonlySet<DeviceRight>>();
  /** соединения, приславшие хосту команды панелей с потоком (cmd:term.*): ушедшим — detach хосту */
  private readonly panelClients = new Set<string>();
  /** что держит сам хаб: device.auth — только с реестром устройств; panels, rb и session.transfer объявляет хост, который их исполняет */
  private readonly own: readonly string[];
  /** что объявил подключённый хост (host.attach.features): panels, rb, session.transfer */
  private hostFeatures: readonly string[] = [];
  /** пул тёплых процессов хоста (ЭП-6: host.attach.pool, дальше host.pool): отдаём в hello уровня 1 и ack уровня 2; хоста/пула нет — undefined */
  private hostPool: PoolStats | null = null;
  /** настройки хоста «сколько живут сессии» (22.12: host.attach.settings, дальше host.settings): отдаём в hello уровня 1 и ack уровня 2; хоста нет — null */
  private hostSettings: ServerSettings | null = null;
  /** поиск по своим сессиям (Э3-7a): инвертированный индекс по журналам ленты и именам реестра */
  private readonly search: SearchIndex;
  private readonly startedAt: number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(private readonly o: HubOptions) {
    this.now = o.now ?? Date.now;
    this.log = o.log ?? (() => {});
    this.startedAt = this.now();
    this.own = SERVER_FEATURES.filter((f) => !HOST_FEATURES.includes(f) && (f !== 'device.auth' || o.devices !== undefined) && (f !== 'models' || o.models !== undefined || o.account !== undefined) && (f !== 'profiles' || o.account !== undefined));
    this.search = new SearchIndex({ feedsDir: o.feedsDir, registry: o.registry, ...(o.now ? { now: o.now } : {}) });
    // реестр изменился — соединения отозванных режутся сразу (инвариант 19); спаривание — событием пульту
    o.devices?.onChange(() => this.cutRevoked());
    o.pairing?.listen((e) => this.broadcastAdmin(e));
    // список проектов изменился (создан, переименован, удалён) — всем event:projects
    o.projects?.listen(() => this.broadcastProjects());
  }

  features(): string[] { return [...new Set([...this.own, ...(this.o.features ?? []), ...this.hostFeatures])]; }
  /** Хост представился (host.attach): его возможности — в ack на hello; переподключился другой хост — список его. */
  hostFeaturesOf(features: readonly string[]): void { this.hostFeatures = [...features]; }
  /** Пул тёплых процессов хоста (host.attach.pool / host.pool; канал оборван — undefined): тёплые/целевые, как сказал хост. */
  poolOf(pool: PoolStats | undefined): void { this.hostPool = pool ?? null; }
  /** Пул тёплых процессов хоста на сейчас; нет хоста или пула — undefined. */
  get pool(): PoolStats | undefined { return this.hostPool ?? undefined; }
  /** Настройки хоста «сколько живут сессии» (host.attach.settings / host.settings; канал оборван — undefined): как сказал хост. */
  hostSettingsOf(settings: ServerSettings | undefined): void { this.hostSettings = settings ?? null; }
  /** Настройки хоста на сейчас; нет хоста или хост старый (не прислал) — undefined. */
  get settings(): ServerSettings | undefined { return this.hostSettings ?? undefined; }
  /** Потоки, у которых были события (создаётся лениво — первым событием или подпиской). */
  sessions(): SessionStream[] { return [...this.streams.values()]; }
  connected(): number { return this.ready.size; }

  /** Соединение пришло (рукопожатие ещё впереди). */
  add(c: HubConn): void { this.conns.set(c.id, c); }

  /** Соединение ушло: отписывается от всего; славшее команды панелей с потоком — хост узнаёт через detach (отписывает его терминалы). */
  remove(c: HubConn): void {
    this.conns.delete(c.id);
    this.ready.delete(c.id);
    this.subs.delete(c.id);
    this.rights.delete(c.id);
    for (const s of this.streams.values()) s.detach(c);
    if (this.panelClients.delete(c.id)) this.o.detach?.(c.id);
  }

  /**
   * Кадр панели от хоста (host.panel) — соединению client, пока оно живо и прошло рукопожатие (Э3-2: event:term.output,
   * event:term.exit; Э3-3: event:rb.frame/state/exit — кадры v1, seq 0, обоим уровням). Медленный клиент вывод не
   * копим (§10.2: буфер выше порога — кадр пропускаем, догон — cmd:term.attach / cmd:rb.attach с последним кадром),
   * выход процесса и состояние браузера доставляем всегда; кадр браузера по подтверждению (reliable) не пропускаем —
   * клиент ждёт именно его, следующий придёт только после ack. false — клиента уже нет.
   */
  panel(clientId: string, frame: Record<string, unknown>, reliable = false): boolean {
    const c = this.conns.get(clientId);
    if (!c || !this.ready.has(c.id)) return false;
    const buffered = c.bufferedBytes?.() ?? 0;
    if (frame['type'] === 'event:term.output' && buffered > TERM_BACKPRESSURE_BYTES) return true;
    if (frame['type'] === 'event:rb.frame' && !reliable && buffered > RB_BACKPRESSURE_BYTES) return true;
    c.send(frame);
    return true;
  }

  stream(sessionId: string): SessionStream {
    let s = this.streams.get(sessionId);
    if (!s) {
      s = new SessionStream({
        sessionId, feedsDir: this.o.feedsDir, registryLastSeq: this.o.registry.lastSeq(sessionId), now: this.now,
        onSeq: (seq) => this.o.onSeq?.(sessionId, seq),
        onItem: (item) => this.search.upsert(sessionId, item),
      });
      // каждый прошедший рукопожатие слушает каждую сессию: сигналы нужны всем (§4.2), лента — по подписке
      for (const c of this.conns.values()) if (this.ready.has(c.id)) s.attach(c);
      this.streams.set(sessionId, s);
      // первая сессия хаба — поиск читает журналы в фоне (по одному за так), чтобы первому запросу не платить за построение
      this.search.warm();
    }
    return s;
  }

  /** Сессия удалена: поток, журнал и документы поиска — тоже. */
  drop(sessionId: string): void {
    this.search.drop(sessionId);
    const s = this.streams.get(sessionId);
    if (!s) return;
    s.remove();
    this.streams.delete(sessionId);
  }

  /**
   * Журнал сессии пересобирается (адаптер «бета → хаб», Н3: история из транскрипта + свои записи): документы поиска
   * прочь (новые элементы индексируются по ходу), поток очищает проекцию и файл и отдаёт прежние записи для переигры.
   */
  resetStream(sessionId: string): JournalRecord[] {
    this.search.drop(sessionId);
    return this.stream(sessionId).reset();
  }

  /* ───── от движка (хост) ───── */

  /** Кадр потока от движка; x — номер источника (`<id>:<n>`) в запись журнала: по нему источник после обрыва знает, что уже в журнале. */
  emit(sessionId: string, draft: Draft, x?: string): EmitResult { return this.stream(sessionId).emit(draft, x); }
  delta(sessionId: string, kind: 'text' | 'thinking' | 'input_json', text: string, tool?: string): void { this.stream(sessionId).delta(kind, text, tool); }
  user(sessionId: string, text: string, o: { images?: number; clientTag?: string; internal?: boolean; status?: 'sent' | 'dropped'; x?: string } = {}): { seq: number; itemId: string } { return this.stream(sessionId).user(text, o); }
  userStatus(sessionId: string, itemId: string, status: 'sent' | 'dropped', x?: string): Effect | null { return this.stream(sessionId).userStatus(itemId, status, x); }
  /** Несброшенные батчи — наружу (остановка хаба). */
  closeAll(): void { for (const s of this.streams.values()) s.close('shutdown'); }

  /**
   * Слова хоста о сессии изменились (запись m или список attach): сводка — в реестр-зеркало, клиентам — сигналы
   * (§4.2, §9.3): новая сессия — `session.created`, изменение сведений — `session.updated` (полная сводка), очередь —
   * своим кадром `session.queue`. Всем прошедшим рукопожатие, не только подписчикам. Уровню 1 — как в v1: создание и
   * очередь в его форме (кадр updated его схема не знает). Кто держит реестр-зеркало — HostLink (hostlink.ts).
   */
  sessionChanged(session: SessionSummaryWithQueueV2, prev: SessionSummaryWithQueueV2 | undefined): void {
    const ts = this.now();
    const queueChanged = JSON.stringify(prev?.queue ?? []) !== JSON.stringify(session.queue ?? []);
    for (const c of this.conns.values()) {
      if (!this.ready.has(c.id)) continue;
      const queue = queueFor(c.level, session.queue);
      const full = { ...session, ...(queue !== undefined ? { queue } : {}) };
      if (!prev) c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.created', session: full });
      else if (c.level === 2) c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.updated', session: full });
      if (queueChanged && (session.queue !== undefined || prev?.queue !== undefined)) {
        c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.queue', sessionId: session.id, queue: queue ?? [] });
      }
    }
  }

  /** Сессия удалена (запись x): реестр и журнал — дело звавшего; клиенты узнают `session.deleted`, поток закрывается. */
  sessionDeleted(sessionId: string): void {
    this.drop(sessionId);
    const ts = this.now();
    for (const c of this.conns.values()) {
      if (this.ready.has(c.id) && c.level === 2) c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.deleted', sessionId });
    }
  }

  /** Общий кадр всем прошедшим рукопожатие (profiles, projects, usage). */
  broadcast(frame: Record<string, unknown>): void { for (const c of this.conns.values()) if (this.ready.has(c.id)) c.send(frame); }

  /** Права соединения: локальному — все; внешнему — его устройства; не прошедшему рукопожатие — ничего. */
  rightsOf(c: HubConn): ReadonlySet<DeviceRight> {
    if (c.kind === 'external') return this.rights.get(c.id) ?? new Set();
    return this.ready.has(c.id) ? ALL_RIGHTS : new Set();
  }

  /** Кадр тем, кому положено администрировать (события спаривания). */
  private broadcastAdmin(frame: Record<string, unknown>): void {
    for (const c of this.conns.values()) if (this.ready.has(c.id) && this.rightsOf(c).has('admin')) c.send(frame);
  }

  /**
   * Проекты изменились (создан, переименован, удалён) — полный список всем прошедшим рукопожатие, одной формой на
   * обоих уровнях (projectInfoSchema общая; уровень 1 незнакомый тип отбрасывает — старое окно читает проекты из hello
   * и ack, уровень 2 — отсюда). Изменение корня хранилища список не меняет — пульт узнает его из cmd:project.scan.
   */
  private broadcastProjects(): void {
    this.broadcast({ v: ENVELOPE_VERSION, ts: this.now(), seq: 0, type: 'event:projects', projects: this.o.projects?.list() ?? [] });
  }

  /** Реестр изменился: соединения отозванных устройств закрываются сразу (4402, инвариант 19). */
  private cutRevoked(): void {
    const reg = this.o.devices;
    if (!reg) return;
    for (const c of this.conns.values()) {
      if (c.device === undefined || reg.has(c.device)) continue;
      this.log(`[hub] соединение отозванного устройства закрыто (${CLOSE_CODES.DEVICE_REVOKED}): ${c.device.slice(0, 12)}…`);
      c.cut?.(CLOSE_CODES.DEVICE_REVOKED, 'device revoked');
    }
  }

  /* ───── от клиента ───── */

  /**
   * Кадр от клиента. Отвечает через send. Незнакомая команда и кадр без id — молча (как сервер v1);
   * команда до рукопожатия — тоже: клиент обязан начать с hello.
   */
  async command(client: HubConn, raw: unknown): Promise<void> {
    const parsed = parseFrameV2(raw, parseFrame);
    if (!parsed.ok) {
      if (typeof raw === 'object' && raw !== null && typeof (raw as Record<string, unknown>)['id'] === 'string') {
        client.send(fail(this.now(), (raw as Record<string, unknown>)['id'] as string, parsed.code, parsed.error.slice(0, 500)));
      }
      return;
    }
    if ('unknownType' in parsed) return;
    const f = parsed.frame as unknown as Record<string, unknown>;
    const type = f['type'];
    if (type === 'cmd:hello') {
      if (client.kind === 'external') return this.helloExternal(client, parsed.frame as unknown as CmdHello);
      else this.handshake(client, parsed.frame as unknown as CmdHello, null);
      return;
    }
    if (typeof type !== 'string' || !type.startsWith('cmd:') || typeof f['id'] !== 'string') return;
    const id = f['id'];
    // единственная команда до рукопожатия: устройство присоединяется к спариванию по секрету ссылки (§3.2)
    if (!this.ready.has(client.id)) {
      if (type === 'cmd:device.pair.join') return this.pairJoin(client, id, f);
      return;
    }
    // реестр отзыва сверяется на каждом кадре, без таймера (§3.2): устройства нет — соединение режется
    if (client.device !== undefined) {
      const reg = this.o.devices;
      if (!reg || !reg.has(client.device)) return this.revoke(client);
      reg.touch(client.device);
    }
    try {
      await this.route(client, id, type, f);
    } catch (e) {
      client.send(fail(this.now(), id, 'INTERNAL', `команда не исполнилась: ${e instanceof Error ? e.message : String(e)}`.slice(0, 2000)));
    }
  }

  private async route(client: HubConn, id: string, type: string, f: Record<string, unknown>): Promise<void> {
    const ts = this.now();
    // праву устройства на уровне протокола соответствует одно: отказ на команду, которой право не положено (§3.4)
    const need = rightFor(type);
    if (need !== null && !this.rightsOf(client).has(need)) {
      const device = client.device !== undefined ? this.o.devices?.get(client.device) : undefined;
      return this.fail(client, id, 'UNAUTHORIZED', `устройству «${device?.name ?? 'внешнее'}» не положено право «${need}» для ${type}`, { right: need, command: type });
    }
    switch (type) {
      case 'cmd:ping':
        return this.ok(client, id);
      case 'cmd:device.list':
        return client.level === 1 ? this.no(client, id, type) : this.ok(client, id, { devices: this.o.devices?.views(client.device) ?? [] });
      case 'cmd:device.pair.join':
        // до рукопожатия join разобран в command(); прошедшему рукопожатие соединению он не нужен
        return this.fail(client, id, 'UNAUTHORIZED', 'к спариванию присоединяются до рукопожатия, по ссылке пульта');
      case 'cmd:device.revoke': {
        if (client.level === 1 || !this.o.devices) return this.no(client, id, type);
        const deviceId = String(f['deviceId'] ?? '');
        const rec = this.o.devices.get(deviceId);
        if (!rec || !this.o.devices.revoke(deviceId)) return this.fail(client, id, 'NOT_FOUND', 'устройства нет в реестре — возможно, отозвано раньше');
        this.log(`[hub] устройство отозвано: «${rec.name}» ${rec.id.slice(0, 12)}…`);
        return this.ok(client, id);
      }
      case 'cmd:device.pair.start': {
        if (client.level === 1 || !this.o.pairing || !this.o.devices) return this.no(client, id, type);
        const r = this.o.pairing.start(typeof f['name'] === 'string' ? f['name'] : undefined);
        return 'error' in r ? this.fail(client, id, r.error, r.message) : this.ok(client, id, r);
      }
      case 'cmd:device.pair.confirm': {
        if (client.level === 1 || !this.o.pairing || !this.o.devices) return this.no(client, id, type);
        const rights = Array.isArray(f['rights']) ? (f['rights'] as DeviceRight[]) : undefined;
        const r = this.o.pairing.confirm(String(f['pairId'] ?? ''), rights, this.o.devices);
        return r.ok ? this.ok(client, id, { device: r.device }) : this.fail(client, id, r.code, r.message);
      }
      case 'cmd:device.pair.cancel': {
        if (client.level === 1 || !this.o.pairing) return this.no(client, id, type);
        const r = this.o.pairing.cancel(String(f['pairId'] ?? ''));
        return this.ok(client, id, { cancelled: r });
      }
      case 'cmd:session.list':
        return this.ok(client, id, { sessions: this.summaries(client.level) });
      case 'cmd:search.query': {
        // данные хаба (журналы ленты и реестр), без хоста; только уровень 2 — старое окно ищет по-своему (cmd:sessions.search)
        if (client.level === 1) return this.no(client, id, type);
        const limit = typeof f['limit'] === 'number' ? f['limit'] : undefined;
        const kinds = Array.isArray(f['kinds']) ? (f['kinds'] as SearchKind[]) : undefined;
        return this.ok(client, id, this.search.query(String(f['query'] ?? ''), { ...(kinds !== undefined && kinds.length > 0 ? { kinds } : {}), ...(limit !== undefined ? { limit } : {}) }));
      }
      // профили аккаунта сервера (записи реестра с флагами — protocol/profile.ts, ЭП-3): обоим уровням — реестр читает сам хаб
      // (перечитывается по mtime: хост и установщик пишут его на этой же машине), без реестра — что держит реестр сессий
      case 'cmd:profile.list':
        return this.ok(client, id, { profiles: this.o.account?.read().profiles ?? this.o.registry.profiles?.() ?? [] });
      case 'cmd:session.subscribe':
      case 'cmd:session.unsubscribe':
      case 'cmd:snapshot.get':
      case 'cmd:feed.page':
      case 'cmd:feed.item': {
        if (client.level === 1) return this.no(client, id, type);
        const sessionId = String(f['sessionId'] ?? '');
        const summary = this.o.registry.summary(sessionId);
        if (!summary) return this.fail(client, id, 'SESSION_NOT_FOUND', `нет сессии ${sessionId}`);
        // первое открытие: история из транскрипта беты (адаптер) — до снапшота и страниц, чтобы лента ушла с ней
        if (this.o.beforeOpen) { try { await this.o.beforeOpen(sessionId); } catch { /* история не нужна для открытия */ } }
        if (type === 'cmd:session.subscribe') return this.subscribe(client, id, sessionId, summary, f);
        if (type === 'cmd:session.unsubscribe') {
          this.stream(sessionId).unsubscribe(client);
          this.subs.get(client.id)?.delete(sessionId);
          return this.ok(client, id);
        }
        const stream = this.stream(sessionId);
        const limit = typeof f['limit'] === 'number' ? f['limit'] : undefined;
        if (type === 'cmd:snapshot.get') return this.ok(client, id, stream.snapshot(summary, limit));
        if (type === 'cmd:feed.page') {
          if (!this.subs.get(client.id)?.has(sessionId)) return this.fail(client, id, 'NOT_SUBSCRIBED', 'страницы ленты — только подписчику: сначала cmd:session.subscribe');
          const page = stream.page(client, { before: typeof f['before'] === 'string' ? f['before'] : undefined, limit });
          return 'error' in page ? this.fail(client, id, page.error, page.error === 'NOT_SUBSCRIBED' ? 'страницы ленты — только подписчику' : 'курсор страницы не разбирается') : this.ok(client, id, page);
        }
        const chunk = stream.itemPart(String(f['itemId'] ?? ''), f['part'] as 'text', typeof f['offset'] === 'number' ? f['offset'] : 0);
        return chunk ? this.ok(client, id, chunk) : this.fail(client, id, 'NOT_FOUND', 'нет элемента или у него нет такой части');
      }
      case 'cmd:project.list':
        // проекты — не команды движка: хаб отдаёт их и без хоста (нет хранилища — пусто, как в бете); проекты за dispatch
        // (адаптер «бета → хаб») — спрашиваем там, как остальные команды проектов
        if (!this.o.projects && this.o.upstreamProjects) return this.forward(client, id, type, f);
        return this.ok(client, id, { projects: this.o.projects?.list() ?? [] });
      case 'cmd:project.new':
      case 'cmd:project.inspect':
      case 'cmd:project.create':
      case 'cmd:project.scan':
      case 'cmd:project.mkdir':
      case 'cmd:project.rename':
      case 'cmd:project.delete':
      case 'cmd:storage.set':
        if (!this.o.projects && this.o.upstreamProjects) return this.forward(client, id, type, f);
        return this.projects(client, id, f as ProjectCmd);
      default:
        return this.forward(client, id, type, f);
    }
  }

  /** Команда движка (или проектов за dispatch) — хосту: перенос кусками — только уровень 2; проект в кадре new/import — папка и дефолты до хоста. */
  private async forward(client: HubConn, id: string, type: string, f: Record<string, unknown>): Promise<void> {
    const ts = this.now();
    const run = this.o.dispatch;
    if (!run) return this.no(client, id, type);
    // перенос кусками — команды уровня 2 (возможность session.transfer в ack); уровню 1 — как остальные команды v2
    if (client.level === 1 && V2_TRANSFER.includes(type)) return this.no(client, id, type);
    // проект в cmd:session.new — папка и дефолты проекта, пока кадр не ушёл хосту (хост папки проекта не знает);
    // в кадре импорта (перенос сессий) — то же, плюс имя проекта (старое окно шлёт имя, связь по имени как в бете)
    const framed = type === 'cmd:session.new' ? this.withProject(f) : type === 'cmd:session.import' || type === 'cmd:session.import.begin' ? this.withImportProject(f) : { ok: true as const, frame: f };
    if (!framed.ok) return this.fail(client, id, framed.code, framed.message);
    // панель с потоком (терминал): кадры пойдут этому соединению — его уход хост узнает через detach
    if (isPanelStreamCmd(type)) this.panelClients.add(client.id);
    const r = await run(framed.frame, client);
    client.send(r.ok ? ack(ts, id, r.data) : fail(ts, id, r.code, r.message.slice(0, 2000), r.data));
  }

  /**
   * Команды проектов и хранилища (Э2-4): хаб исполняет сам — ответы и коды ошибок как в бете (wss.ts), чтобы старое
   * окно уровня 1 работало без переделок. Профиль в дефолтах проекта сверяется с аккаунтом сервера (как в бете);
   * источника профилей нет (хаб без аккаунта) — не с чем сверять.
   */
  private async projects(client: HubConn, id: string, c: ProjectCmd): Promise<void> {
    const ts = this.now();
    const store = this.o.projects;
    if (!store) return this.fail(client, id, 'NOT_CONFIGURED', 'хранилище проектов не сконфигурировано');
    const defaults = (q: { profile?: string; model?: string; permissionMode?: string }) => ({
      ...(q.profile !== undefined ? { profile: q.profile } : {}),
      ...(q.model !== undefined ? { model: q.model } : {}),
      ...(q.permissionMode !== undefined ? { permissionMode: q.permissionMode } : {}),
    });
    const profile = c.type === 'cmd:project.new' || c.type === 'cmd:project.create' ? c.profile : undefined;
    const known = profile !== undefined ? this.profileNames() : null;
    if (known !== null && profile !== undefined && !known.includes(profile)) return this.fail(client, id, 'UNKNOWN_PROFILE', `профиля «${profile}» нет`);
    let r: ReplyData;
    switch (c.type) {
      case 'cmd:project.new': r = store.newProject({ name: c.name, path: c.path, ...defaults(c) }); break;
      case 'cmd:project.inspect': r = await store.inspect({ source: c.source, slug: c.slug, path: c.path, gitUrl: c.gitUrl }); break;
      case 'cmd:project.create': r = await store.create({ name: c.name, source: c.source, slug: c.slug, path: c.path, gitUrl: c.gitUrl, ...defaults(c) }); break;
      case 'cmd:project.scan': r = { ok: true, data: await store.scan() }; break;
      case 'cmd:project.mkdir': r = store.mkdir(c.projectId); break;
      case 'cmd:project.rename':
        r = store.rename(c.projectId, c.name) ? { ok: true } : { ok: false, code: 'UNKNOWN_PROJECT', message: `проекта ${c.projectId} нет` };
        break;
      case 'cmd:project.delete':
        r = store.remove(c.projectId) ? { ok: true } : { ok: false, code: 'UNKNOWN_PROJECT', message: `проекта ${c.projectId} нет` };
        break;
      case 'cmd:storage.set': r = store.setRoot(c.root); break;
    }
    client.send(r.ok ? ack(ts, id, r.data) : fail(ts, id, r.code, r.message.slice(0, 2000)));
  }

  /**
   * `cmd:session.new { projectId }`: хаб знает, какой папке соответствует проект (хост — нет), — подставляет путь
   * проекта, если клиент не прислал cwd, и дефолты проекта (аккаунт, модель, режим) к полям, которых клиент не прислал;
   * projectId остаётся в кадре — хост хранит его в реестре (seed) и сводке сессии. Проекта нет или его папки нет —
   * отказ до хоста (как в бете: UNKNOWN_PROJECT, CWD_NOT_FOUND). Свой cwd клиент мог указать и не существующий —
   * это дело хоста и движка, как без проекта.
   */
  private withProject(f: Record<string, unknown>): { ok: true; frame: Record<string, unknown> } | { ok: false; code: string; message: string } {
    const store = this.o.projects;
    const projectId = f['projectId'];
    if (!store || typeof projectId !== 'string') return { ok: true, frame: f };
    const project = store.get(projectId);
    if (!project) return { ok: false, code: 'UNKNOWN_PROJECT', message: `проекта ${projectId} нет` };
    const own = typeof f['cwd'] === 'string';
    const cwd = own ? (f['cwd'] as string) : project.path;
    if (!own && !isDir(cwd)) return { ok: false, code: 'CWD_NOT_FOUND', message: `папки ${cwd} нет на сервере — сессию не запустить (создайте папку или поменяйте путь проекта)` };
    return { ok: true, frame: this.withDefaults(f, project, cwd) };
  }

  /** Папка проекта и его дефолты (аккаунт, модель, режим) — полям, которых клиент не прислал; projectId остаётся в кадре. */
  private withDefaults(f: Record<string, unknown>, project: { id: string; profile?: string; model?: string; permissionMode?: string }, cwd: string): Record<string, unknown> {
    const keep = (k: 'profile' | 'model' | 'permissionMode', v: string | undefined): Record<string, unknown> => (typeof f[k] !== 'string' && v !== undefined ? { [k]: v } : {});
    return { ...f, cwd, projectId: project.id, ...keep('profile', project.profile), ...keep('model', project.model), ...keep('permissionMode', project.permissionMode) };
  }

  /**
   * Проект в кадре импорта (перенос сессий, Э2-6; v1 `cmd:session.import` и v2 `import.begin`) — хаб знает проекты,
   * хост нет. Имя (`project`) — как в бете: связь по имени, нет такого — UNKNOWN_PROJECT до хоста; `projectId` — по id.
   * Найденный проект даёт cwd (если клиент не прислал свой) и дефолты полям, которых клиент не прислал; имени в кадре
   * хосту не нужно — оно уходит. Без проекта — кадр как есть: сессия заведётся в cwd клиента (или хоста).
   */
  private withImportProject(f: Record<string, unknown>): { ok: true; frame: Record<string, unknown> } | { ok: false; code: string; message: string } {
    const store = this.o.projects;
    const name = typeof f['project'] === 'string' ? f['project'] : undefined;
    const projectId = typeof f['projectId'] === 'string' ? f['projectId'] : undefined;
    if (!store) {
      if (name !== undefined) return { ok: false, code: 'NOT_CONFIGURED', message: 'хранилище проектов не сконфигурировано' };
      return { ok: true, frame: f };
    }
    if (name === undefined && projectId === undefined) return { ok: true, frame: f };
    const project = name !== undefined ? store.byName(name) : store.get(projectId!);
    if (!project) return { ok: false, code: 'UNKNOWN_PROJECT', message: name !== undefined ? `проекта «${name}» нет на этой машине — создайте его, потом переносите` : `проекта ${projectId} нет` };
    const own = typeof f['cwd'] === 'string';
    const { project: _name, ...rest } = f;
    return { ok: true, frame: this.withDefaults(rest, project, own ? (f['cwd'] as string) : project.path) };
  }

  /** Имена профилей аккаунта, которые хаб знает: реестр установщика, нет — что держит реестр сессий; null — источника нет. */
  private profileNames(): string[] | null {
    const acc = this.o.account?.read().profiles;
    if (acc) return acc.map((p) => p.name);
    const reg = this.o.registry.profiles?.();
    return reg ? reg.map((p) => String((p as { name?: unknown })['name'] ?? '')) : null;
  }

  /**
   * Внешнее соединение (§3.2, §3.3): вход только по ключу устройства и только на уровень 2. Вызов — выдан этому
   * сокету, годен один раз и AUTH_NONCE_TTL_MS; подпись — публичным ключом устройства из реестра. Любой отказ —
   * err UNAUTHORIZED на hello и закрытие 4401, одной дорогой.
   */
  private async helloExternal(client: HubConn, cmd: CmdHello): Promise<void> {
    const ts = this.now();
    const deny = (why: string): void => {
      this.log(`[hub] внешнее соединение не прошло рукопожатие (${CLOSE_CODES.UNAUTHORIZED}): ${why}`);
      client.send(fail(ts, cmd.id, 'UNAUTHORIZED', why));
      client.cut?.(CLOSE_CODES.UNAUTHORIZED, 'unauthorized');
    };
    const ch = client.challenge;
    if (!ch) return deny('сервер не выдавал вызов этому соединению');
    if (ch.used) return deny('вызов уже использован — подключитесь снова');
    ch.used = true; // с этой секунды второй hello на сокете не пройдёт, что бы ни ответил await
    if (ts > ch.expiresAt) return deny('вызов истёк — подключитесь снова');
    const auth = cmd.auth;
    if (!auth) return deny('внешнее соединение — только с ключом устройства');
    if (auth.nonce !== ch.value) return deny('вызов не подходит к этому соединению');
    if (negotiateLevel(cmd.proto, PROTOCOL_LEVEL) !== 2) return deny('внешнее соединение — только протокол уровня 2');
    const reg = this.o.devices;
    const rec = reg?.get(auth.device);
    if (!reg || !rec) return deny(`устройство не спарено или отозвано (${auth.device.slice(0, 12)}…)`);
    let ok = false;
    try { ok = await verifyDeviceNonce(rec.pubkey, auth.nonce, auth.sig); } catch { ok = false; }
    if (!this.conns.has(client.id)) return; // сокет ушёл, пока проверяли подпись
    if (!reg.has(rec.id)) return deny('устройство отозвано');
    if (!ok) return deny('подпись не сошлась');
    ch.done = true;
    client.device = rec.id;
    this.rights.set(client.id, new Set(rec.rights));
    reg.touch(rec.id);
    this.handshake(client, cmd, rec);
  }

  /** Устройство присоединяется к спариванию — до hello и без ключа: тайлится секретом ссылки (§3.2). */
  private async pairJoin(client: HubConn, id: string, f: Record<string, unknown>): Promise<void> {
    if (client.kind !== 'external' || !this.o.pairing || !this.o.devices) return this.fail(client, id, 'UNAUTHORIZED', 'к спариванию присоединяются снаружи, по ссылке пульта');
    const r = await this.o.pairing.join(String(f['pairId'] ?? ''), String(f['secret'] ?? ''), {
      pubkey: String(f['pubkey'] ?? ''),
      ...(typeof f['name'] === 'string' ? { name: f['name'] } : {}),
      ...(typeof f['platform'] === 'string' ? { platform: f['platform'] } : {}),
    });
    client.send(r.ok ? ack(this.now(), id, { code: r.code, expiresAt: r.expiresAt }) : fail(this.now(), id, r.code, r.message));
  }

  /** Устройства нет в реестре — соединение режется сразу (4402), ответа на команду не будет. */
  private revoke(client: HubConn): void {
    this.log(`[hub] кадр от отозванного устройства — соединение закрыто (${CLOSE_CODES.DEVICE_REVOKED})`);
    client.cut?.(CLOSE_CODES.DEVICE_REVOKED, 'device revoked');
  }

  /**
   * Рукопожатие (§3.1): уровень — минимум из proto клиента и сервера; event:hello (уровню 1 — со списками);
   * догон и перевыпуск карточек — уровню 1; ack последним. Синхронно: живой поток не вклинится. Внешнему
   * соединению ack называет устройство и его права; локальному — прав не занимать.
   */
  private handshake(client: HubConn, cmd: CmdHello, device: DeviceRecord | null): void {
    const level = negotiateLevel(cmd.proto, PROTOCOL_LEVEL) as 1 | 2;
    const ts = this.now();
    client.level = level;
    if (client.kind !== 'external') this.rights.set(client.id, ALL_RIGHTS);
    // повторный hello на том же сокете — новое рукопожатие: прежние подписки не действуют
    for (const s of this.streams.values()) s.detach(client);
    this.subs.delete(client.id);
    this.ready.add(client.id);
    for (const s of this.streams.values()) s.attach(client);
    const server = { version: this.o.version, uptimeMs: Math.max(0, ts - this.startedAt) };
    const sessions = this.summaries(level);
    // профили аккаунта сервера (реестр установщика) — старому окну как в v1; нет реестра — что держит реестр сессий
    const acc1 = this.o.account?.read().profiles;
    const profiles = acc1?.length ? acc1 : this.o.registry.profiles?.();
    // проекты — как в бете: списком, если не пуст; сведения о хранилище — когда хранилище проектов есть. Уровень 2
    // списков в hello не получает: проекты — cmd:project.list и event:projects. Проекты за dispatch (адаптер беты) —
    // последний известный список оттуда
    const projects = this.o.projects?.list() ?? this.o.upstreamProjects?.list() ?? [];
    const storage = this.o.projects?.storageInfo() ?? this.o.upstreamProjects?.storageInfo();
    // пул тёплых процессов хоста (ЭП-6, как в бете): уровням 1 и 2, когда пул есть; изменилось — клиент переспросит cmd:sys.stats
    const pool = this.hostPool ?? undefined;
    // настройки хоста «сколько живут сессии» (22.12): уровням 1 и 2, когда хост их прислал (старый хост — поля нет)
    const settings = this.settings;
    client.send(level === 1
      ? { v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:hello', server, sessions, ...(profiles?.length ? { profiles } : {}), ...(projects.length ? { projects } : {}), ...(storage ? { storage } : {}), ...(pool ? { pool } : {}), ...(settings ? { settings } : {}) }
      : { v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:hello', server });
    if (level === 1) {
      this.catchUp(client, cmd.lastSeq ?? {});
      for (const s of this.streams.values()) s.reissueCards();
    }
    const me = device ? { device: { id: device.id, name: device.name, rights: device.rights } } : {};
    const acc = this.o.account?.read();
    const am = acc?.models ?? this.o.models;
    const models = am && am.models.length ? { models: am.models, ...(am.defaultModel ? { defaultModel: am.defaultModel } : {}) } : {};
    // профили в ack уровня 2 — из реестра аккаунта хаба, а если его нет — что держит реестр сессий (адаптер беты: профили из hello беты)
    const regProfiles = this.o.registry.profiles?.();
    const accProfiles = acc?.profiles.length ? { profiles: acc.profiles } : regProfiles?.length ? { profiles: regProfiles } : {};
    // уровню 1 — как в v1 (ping, delegate-settings) плюс возможности хоста (panels, rb, session.transfer — их кадры v1 идут
    // и по уровню 1): старое окно незнакомые строки игнорирует (helloFeatures), панели шлёт не глядя. server.settings уровню 1
    // объявляет только хост, который её исполняет (старый хост ответил бы UNSUPPORTED — окно не станет и пробовать)
    const level1 = [...new Set([...HELLO_FEATURES.filter((f) => f !== SERVER_SETTINGS_FEATURE || this.hostFeatures.includes(f)), ...this.hostFeatures])];
    client.send(level === 2 ? ack(ts, cmd.id, { proto: level, features: this.features(), ...me, ...models, ...accProfiles, ...(pool ? { pool } : {}), ...(settings ? { settings } : {}) }) : ack(ts, cmd.id, { features: level1 }));
  }

  /** Список сессий в форме уровня: уровню 1 — с очередью, как в v1 (окно 0.3.x читает очередь из списка). */
  private summaries(level: 1 | 2): SessionSummaryV2[] {
    const all = this.o.registry.list();
    if (level === 2) return all;
    return all.map((s) => { const q = this.o.registry.queue(s.id); return q ? { ...s, queue: q } : s; });
  }

  /** Догон уровня 1 по lastSeq клиента (как в 0.3.19): ринг; не покрыл — RESYNC_NEEDED из транскрипта. */
  private catchUp(client: HubConn, lastSeq: Record<string, number>): void {
    const ts = this.now();
    for (const [sid, last] of Object.entries(lastSeq)) {
      const s = this.streams.get(sid);
      if (!s) continue; // такой сессии сервер не знает — догонять нечего
      const current = s.lastSeq;
      const oldest = s.ringOldestSeq();
      // клиент впереди сервера (после kill -9 номера будут переиспользованы), ринг пуст или не покрывает курсор
      const lost = last > current || (oldest === null ? current > last : last < oldest - 1);
      if (lost) {
        client.send({ v: ENVELOPE_VERSION, ts, sessionId: sid, seq: 0, type: 'event:error', code: 'RESYNC_NEEDED', message: `события ${last + 1}..${current} недоступны из ринг-буфера — нужен ресинк из транскрипта` });
        continue;
      }
      for (const e of s.sinceRing(last)) client.send(e);
    }
  }

  private subscribe(client: HubConn, id: string, sessionId: string, summary: SessionSummaryV2, f: Record<string, unknown>): void {
    let set = this.subs.get(client.id);
    if (!set?.has(sessionId)) {
      if ((set?.size ?? 0) >= SUBSCRIPTION_MAX) return this.fail(client, id, 'LIMIT', `на соединение не больше ${SUBSCRIPTION_MAX} подписок`, { max: SUBSCRIPTION_MAX });
      (set ??= new Set()).add(sessionId);
      this.subs.set(client.id, set);
    }
    const mode: SubscribeMode = f['mode'] === 'watch' ? 'watch' : 'live';
    const since = typeof f['since'] === 'number' ? f['since'] : undefined;
    const stream = this.stream(sessionId);
    // ack на проводе раньше догона; текущие факты — после догона (§4.1)
    stream.subscribe(client, { mode, since }, (a) => this.ok(client, id, a));
    this.facts(client, stream, summary);
  }

  /** Текущие факты сессии — этому клиенту после ack подписки (§4.1): сводка, очередь, висящие карточки с исходным seq. */
  private facts(client: HubConn, stream: SessionStream, summary: SessionSummaryV2): void {
    const ts = this.now();
    const queue = queueFor(client.level, this.o.registry.queue(stream.sessionId));
    client.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.updated', session: { ...summary, ...(queue !== undefined ? { queue } : {}) } });
    if (queue !== undefined) client.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.queue', sessionId: stream.sessionId, queue });
    for (const card of stream.pendingCards()) client.send(card);
  }

  private ok(client: HubConn, id: string, data?: unknown): void { client.send(ack(this.now(), id, data)); }
  private fail(client: HubConn, id: string, code: string, message: string, data?: unknown): void { client.send(fail(this.now(), id, code, message, data)); }
  /** Команду уровня 2 прислали на соединении уровня 1 — или хост не подключён. */
  private no(client: HubConn, id: string, type: string): void {
    this.fail(client, id, 'UNSUPPORTED', `сервер не исполняет ${type} на этом соединении`);
  }
}
