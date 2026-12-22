// Адаптер «бета → хаб» (22.12, «го тогда новый ui»): пульт уровня 2 («Стекло», apps/web) поверх supervisor'а беты (v1).
// Хаб (hub.ts, stream.ts, projector.ts) — уже «проектор v1-событий → элементы ленты» + журнал + подписки + снапшоты + поиск;
// не хватало источника кадров: этим источником становится бета по уровню 1 (ws://127.0.0.1:<порт>), как хост движков —
// по каналу host-link. Один сокет до беты на всех клиентов хаба.
//
// Что течёт сюда (wss.ts беты):
//   event:hello — реестр-зеркало: сессии (сводки с очередью в форме v1), профили, проекты, хранилище, пул, харнесы, настройки;
//   ack на hello — возможности беты (ping, delegate-settings, server.settings) → возможности хаба (delegate, server.settings);
//   далее — живой поток всем прошедшим hello: кадры с sessionId + seq (seq — счётчик беты на сессию) → hub.emit / hub.delta;
//   event:session.queue — очередь и реплики человека: бета реплики на проводе не показывает (только очередь), поэтому
//   элемент user рождается в dispatch (cmd:message.send) по ack, а очередь ведёт его статус (queued → sent / dropped);
//   event:session.created / event:session.state — сводки: реестр-зеркало и hub.sessionChanged (session.created/updated/queue);
//   event:profiles / usage / profile.login / mcp — общие кадры всем (hub.broadcast);
//   event:term.* / event:rb.* — панели: адресно по termId / rbId прикреплённым клиентам хаба (hub.panel), одно соединение на всех;
//   event:error RESYNC_NEEDED — ринг беты не покрыл догон → дыра в журнале хаба (stream.markHole).
// Команды: всё, чего хаб не исполняет сам, — бете (dispatch): id-мапа, таймаут по SLOW_COMMANDS_MS, ack → {ok, data},
// err → {ok:false, code, message}. Перенос кусками (cmd:session.export.begin… — команды хоста v2) — UNSUPPORTED:
// в бете перенос цельным кадром (cmd:session.export / cmd:session.import), и возможность session.transfer не объявляется.
//
// seq: хаб — арбитр (свой счётчик); seq беты пишется в запись журнала как источник (`x: beta:<n>`): после рестарта хаба
// курсор для догона из ринга беты берётся из журнала (stream.sourceCursor), догон без дублей (уже применённое пропускается).
//
// История до хаба (Н3): адаптер видит только новое — старые сессии (ринг беты их не покрывает: RESYNC_NEEDED → дыра в
// журнале хаба) открывались пустыми. При первом открытии сессии уровнем 2 (subscribe / snapshot.get / feed.page —
// hub.beforeOpen) и перед репликой в неё журнал, не покрывающий историю с самого начала (пуст, дыра, начинается не с
// нуля), пересобирается: cmd:transcript.get беты → элементы (user / text / thinking / tool-use / tool-result / compact)
// → кадры v1 той формы, что проектор хаба уже понимает (event:message.user / message.assistant с блоками, context.compact)
// → hub.emit / hub.user с пометкой `x: 'transcript'` (элементы seq беты не несут), порциями, не блокируя хаб; x последней
// записи — курсор беты (`beta:<lastSeq из ответа>`), чтобы после рестарта хаба догон из ринга не принёс дубли. Записи,
// накопленные после дыры (итоги хода, состояния, карточки, не взятые реплики), переигрываются следом; живые кадры,
// пришедшие во время укладки, — удерживаются и применяются после неё. Один раз на сессию за запуск; неудача —
// журнал как был, ещё две попытки при следующих открытиях.
import { readdirSync } from 'node:fs';
import { WebSocket } from 'ws';
import {
  HOST_LINK_ERRORS, KNOWN_EVENT_TYPES, TRANSCRIPT_SOURCE,
  type JournalRecord, type PoolStats, type ProjectInfoFrame, type QueuedMessage, type ServerSettings, type SessionSummaryV2, type SessionSummaryWithQueueV2, type StorageInfoFrame,
} from '@perimeter/protocol';
import { Hub, type Dispatch, type HubConn, type ReplyData, type SessionRegistry } from './hub.js';
import { hostCommandTimeoutMs } from './hostlink.js';
import type { Draft } from './stream.js';
import { startHubServer, type HubServer, type HubServerOptions } from './wss.js';

/** Источник записей в журнале хаба: `beta:<seq беты>` — по нему после рестарта хаба возобновляется догон из ринга беты. */
export const BETA_SOURCE = 'beta';

/** Сводка сессии как её отдаёт бета: та же сводка v2 (лишние поля — cwd, claudeSessionId… — схемы клиентов отбрасывают) с очередью в форме v1 (картинки base64); хаб приводит очередь к уровню соединения (queueFor). */
export type BetaSummary = SessionSummaryV2 & { queue?: QueuedMessage[] };

/** Реестр-зеркало слов беты: сводки и очереди — из event:hello и событий, seq — счётчик самого хаба. */
export class BetaRegistry implements SessionRegistry {
  readonly sessions = new Map<string, BetaSummary>();
  readonly seqs = new Map<string, number>();
  profileList: unknown[] = [];
  projects: ProjectInfoFrame[] = [];
  storage?: StorageInfoFrame;
  pool?: PoolStats;
  settings?: ServerSettings;
  /** возможности из ack беты на hello (ping, delegate-settings, server.settings…) */
  features: readonly string[] = [];
  /** харнесы из hello беты (harnessInfoSchema): с непустым списком хаб объявляет возможность harness */
  harnesses: readonly unknown[] = [];

  summary(sessionId: string): SessionSummaryV2 | undefined {
    const s = this.sessions.get(sessionId);
    if (!s) return undefined;
    const { queue: _q, ...rest } = s;
    return rest;
  }
  /** список без очереди (очередь меняется чаще сводок и едет своим кадром; уровню 1 хаб добавит её сам) */
  list(): SessionSummaryV2[] { return [...this.sessions.values()].map(({ queue: _q, ...rest }) => rest); }
  queue(sessionId: string): ReadonlyArray<Record<string, unknown>> | undefined {
    return this.sessions.get(sessionId)?.queue as unknown as ReadonlyArray<Record<string, unknown>> | undefined;
  }
  lastSeq(sessionId: string): number | undefined { return this.seqs.get(sessionId); }
  profiles(): unknown[] { return this.profileList; }

  /** Сводка — в зеркало; false — не изменилась. */
  put(s: BetaSummary): boolean {
    const prev = this.sessions.get(s.id);
    if (prev !== undefined && JSON.stringify(prev) === JSON.stringify(s)) return false;
    this.sessions.set(s.id, s);
    return true;
  }
}

/**
 * Возможности, которые бета имеет всегда (wss.ts: панели, браузер, аккаунты, MCP, ключи пользователя службы) и которые
 * хаб объявляет от её имени в ack на hello: статические — с ними хаб стартует (до подключения беты — честные ошибки
 * HOST_UNAVAILABLE), остальные (delegate, harness, server.settings) — из рукопожатия с бетой (hostFeaturesOf после него).
 */
export const BETA_STATIC_FEATURES: readonly string[] = ['panels', 'rb', 'accounts', 'mcp', 'profiles', 'keys'];
/** Что бета объявила: delegate — по 'delegate-settings' в ack (бета ≥ 0.3.21), server.settings — по ack, harness — по списку harnesses в hello. */
export function betaDynamicFeatures(features: readonly string[], harnesses: readonly unknown[] | undefined): string[] {
  return [
    ...(features.includes('delegate-settings') ? ['delegate'] : []),
    ...(features.includes('server.settings') ? ['server.settings'] : []),
    ...(Array.isArray(harnesses) && harnesses.length > 0 ? ['harness'] : []),
  ];
}

/** Перенос кусками — команды хоста v2: в режиме адаптера не существуют (в бете перенос — цельным кадром v1). */
const V2_TRANSFER: readonly string[] = ['cmd:session.export.begin', 'cmd:session.export.read', 'cmd:session.export.release', 'cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.commit'];

/** Запись очереди беты, которую мы знаем: элемент ленты (после ack отправки; записи, стоявшие до знакомства, — без элемента) и был ли он отдан агенту (sent=true в очереди беты). */
interface QueueRec { itemId?: string; inFlight?: InFlight; sent: boolean; everSent: boolean }
/** Реплика, ушедшая бете через dispatch и ждущая ack: элемент user рождается по ack (ошибка беты — без элемента). */
interface InFlight { clientTag?: string; text: string; images: number; itemId?: string; linked?: string }

interface Pending { resolve: (r: ReplyData) => void; timer: NodeJS.Timeout }

/** Элемент ленты из cmd:transcript.get беты (supervisor/src/transcript.ts · TranscriptItem): те же виды и данные, форма — структурная (хаб от supervisor'а не зависит). */
interface TranscriptItem { kind: 'user' | 'text' | 'thinking' | 'tool-use' | 'tool-result' | 'state' | 'compact'; data: Record<string, unknown> }
/** Ответ cmd:transcript.get: элементы (у Claude — последние 500, у харнесов с журналом ленты — всё) и последний seq беты на момент чтения. */
interface TranscriptData { items?: unknown; lastSeq?: unknown }

/** Состояние истории сессии: idle — ещё не решали; loading — транскрипт укладывается (живые кадры — в holding); done — журнал покрывает (или бета ответила, что истории нет); failed — неудача (счётчик попыток). */
interface History { state: 'idle' | 'loading' | 'done'; promise?: Promise<void>; holding?: Array<() => void>; failures: number }

export interface BetaAdapterOptions {
  /** где бета: ws://127.0.0.1:<порт> */
  url: string;
  hub: Hub;
  registry: BetaRegistry;
  /** папка журналов хаба (<данные>/feeds): после рестарта хаба — id сессий с журналом, чтобы возобновить догон */
  feedsDir: string;
  /** пауза перед переподключением: от и до, с ростом по прогрессии (по умолчанию 100–3000 мс) */
  retryMs?: [number, number];
  /** сколько ждать ответа беты на команду, мс (по умолчанию 30 000; медленным — свои из SLOW_COMMANDS_MS) */
  commandTimeoutMs?: number;
  log?: (line: string) => void;
}

const RETRY: [number, number] = [100, 3000];
const COMMAND_TIMEOUT_MS = 30_000;
/** карта «seq беты → seq хаба» на сессию: столько последних записей (столько же держит ринг беты) */
const SEQ_MAP_MAX = 2000;
const RESYNC_DEBOUNCE_MS = 150;
const SESSION_FILE = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/;
/** сколько элементов транскрипта укладывать за такт (между тактами — setImmediate: хаб отвечает клиентам) */
const HISTORY_CHUNK = 50;
/** сколько открытие сессии ждёт укладки истории: дальше — лента как есть (элементы истории придут upsert'ами), пульт не должен ждать дольше своего таймаута команды (15 с) */
const HISTORY_OPEN_WAIT_MS = 8_000;
/** неудач укладки истории (бета отказала/оборвалась) до «хватит пробовать» на этот запуск */
const HISTORY_FAILURES_MAX = 3;
/** записи журнала после дыры, которые не переигрываются: сообщения и сжатия — в транскрипте, результат приклеивается к вызову, статусы реплик — с самой репликой */
const REPLAY_SKIP: readonly string[] = ['event:feed.hole', 'event:message.assistant', 'event:message.user', 'event:context.compact', 'event:queue.status'];
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const tick = (): Promise<void> => new Promise((r) => setImmediate(r));
/** Обещание с потолком ожидания: уложиться не успело — отпускаем (сама укладка продолжается). */
const within = (p: Promise<void>, ms: number): Promise<void> => new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); void p.then(() => { clearTimeout(t); resolve(); }, () => { clearTimeout(t); resolve(); }); });
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export class BetaAdapter {
  private ws: WebSocket | null = null;
  private resumed = false;
  private stopped = true;
  private attempt = 0;
  private nextId = 0;
  private readonly pending = new Map<string, Pending>();
  /** последний применённый seq беты по сессии (в памяти; после рестарта — из журнала хаба, sourceCursor) */
  private readonly lastSeq = new Map<string, number>();
  /** seq беты → seq хаба по сессии (последние SEQ_MAP_MAX) */
  private readonly seqMap = new Map<string, Map<number, number>>();
  /** реплики, ушедшие бете и ещё не решённые (нет ack) либо стоящие в очереди */
  private readonly sends = new Map<string, InFlight[]>();
  /** записи очереди беты по сессии: id записи → элемент ленты и состояние */
  private readonly queueRecs = new Map<string, Map<string, QueueRec>>();
  /** терминалы и браузеры беты → клиенты хаба, прикреплённые к ним */
  private readonly terms = new Map<string, Set<string>>();
  private readonly rbs = new Map<string, Set<string>>();
  /** `client|rbId` — подписка браузера с подтверждением кадров (кадры ей — reliable) */
  private readonly rbAck = new Set<string>();
  /** история из транскрипта по сессии (Н3): состояние укладки, обещание открытия, неудачи */
  private readonly history = new Map<string, History>();
  /** сессии, чей журнал пересобирается: живые кадры потока удерживаются здесь до конца укладки и применяются следом */
  private readonly holding = new Map<string, Array<() => void>>();
  private resyncTimer: NodeJS.Timeout | null = null;
  private resyncInflight = false;
  private readonly retry: [number, number];
  private readonly log: (line: string) => void;

  constructor(private readonly hub: Hub, private readonly o: BetaAdapterOptions) {
    this.retry = o.retryMs ?? RETRY;
    this.log = o.log ?? (() => {});
  }

  private get registry(): BetaRegistry { return this.o.registry; }

  /** Рукопожатие с бетой пройдено: команды исполняются, поток идёт. */
  get connected(): boolean { return this.ws !== null && this.resumed; }

  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    void this.connect();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.resyncTimer) clearTimeout(this.resyncTimer);
    this.ws?.close(4405, 'shutdown');
    this.ws = null;
    this.resumed = false;
    this.failPending(HOST_LINK_ERRORS.HOST_UNAVAILABLE, 'хаб останавливается');
  }

  /** Оборвать соединение с бетой (тесты, диагностика): close-обработчик переподключит с догоном по lastSeq. */
  drop(): void { this.ws?.close(4009, 'drop'); }

  /** Команда клиента — бете; связи нет или бета молчит — честная ошибка, команда не теряется молча. Реплика в сессию без истории в журнале — после её укладки (иначе элемент user встанет раньше истории). */
  readonly dispatch: Dispatch = (frame, client): Promise<ReplyData> | ReplyData => {
    if (!this.connected || !this.ws) return { ok: false, code: HOST_LINK_ERRORS.HOST_UNAVAILABLE, message: 'бета-супервизор не подключён' };
    const type = String(frame['type']);
    if (V2_TRANSFER.includes(type)) return { ok: false, code: 'UNSUPPORTED', message: 'перенос кусками умеет только хост v2: здесь бета — перенос одним кадром (cmd:session.export / cmd:session.import)' };
    const sid = typeof frame['sessionId'] === 'string' ? frame['sessionId'] : undefined;
    if (type === 'cmd:message.send' && sid !== undefined && this.wantsHistory(sid)) return this.ensureHistory(sid, HISTORY_OPEN_WAIT_MS).then(() => this.dispatchFrame(frame, client, sid, type));
    return this.dispatchFrame(frame, client, sid, type);
  };

  private dispatchFrame(frame: Record<string, unknown>, client: HubConn, sid: string | undefined, type: string): Promise<ReplyData> | ReplyData {
    // терминал/браузер по attach: подписчика запоминаем до команды — кадры между attach и ack не теряются
    if (type === 'cmd:term.attach' && typeof frame['termId'] === 'string') this.slot(this.terms, frame['termId'], () => new Set<string>()).add(client.id);
    if (type === 'cmd:rb.attach' && typeof frame['rbId'] === 'string') {
      this.slot(this.rbs, frame['rbId'], () => new Set<string>()).add(client.id);
      if (frame['ackFrames'] === true) this.rbAck.add(`${client.id}|${frame['rbId']}`);
    }
    // подтверждение кадра браузера: бета не отвечает (как и окну) — не ждём
    if (type === 'cmd:rb.ack') { this.send(frame); return { ok: true }; }
    // реплика человека: элемент user — по ack (ошибка беты — без элемента); очередь беты ведёт его статус
    const sent = type === 'cmd:message.send' && sid !== undefined ? this.noteSend(sid, frame) : undefined;
    return this.request(frame).then((r): ReplyData => {
      this.afterAck(type, sid, frame, r, client.id, sent);
      return r;
    });
  };

  /** Клиент панелей ушёл (Hub.remove): отписываем его от всех терминалов и браузеров; терминалы у беты живут дальше — как у её сокета (отписка, не закрытие). */
  detach(clientId: string): void {
    for (const m of [this.terms, this.rbs]) for (const [id, set] of m) { if (set.delete(clientId) && set.size === 0) m.delete(id); }
    for (const k of [...this.rbAck]) if (k.startsWith(`${clientId}|`)) this.rbAck.delete(k);
  }

  /* ───── соединение ───── */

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
          // беты нет — её пула и настроек «сколько живут сессии» в hello больше нет, пока она не вернётся
          this.hub.poolOf(undefined);
          this.hub.hostSettingsOf(undefined);
          this.failPending(HOST_LINK_ERRORS.HOST_UNAVAILABLE, 'связь с бетой оборвалась');
          if (!this.stopped) setTimeout(() => void this.connect(), this.retry[0]).unref?.();
        });
        const lastSeq = this.lastSeqForHello();
        this.log(`[beta-adapter] связь с бетой установлена: ${this.o.url} · догон по ${Object.keys(lastSeq).length} сессиям`);
        // event:hello приходит кадром (реестр-зеркало), догон из ринга — следом, ack с возможностями — последним
        this.request({ type: 'cmd:hello', lastSeq }).then((r): void => {
          if (this.ws !== ws) return;
          if (!r.ok) {
            this.log(`[beta-adapter] бета не приняла hello (${r.code}: ${r.message.slice(0, 200)}) — переподключаюсь`);
            ws.close(4000, 'hello refused');
            return;
          }
          const data = (r.data ?? {}) as { features?: unknown };
          this.registry.features = Array.isArray(data.features) ? data.features : [];
          this.applyFeatures();
          this.resumed = true;
          this.log(`[beta-adapter] рукопожатие с бетой: возможности ${JSON.stringify(this.registry.features)}`);
        }).catch(() => undefined);
        return;
      } catch {
        this.attempt++;
        await sleep(Math.min(this.retry[0] * 2 ** this.attempt, this.retry[1]));
      }
    }
  }

  /** Возможности от имени беты — в ack на hello хаба (обоим уровням): статические всегда + delegate по 'delegate-settings', server.settings по ack, harness по списку hello. */
  applyFeatures(): void {
    this.hub.hostFeaturesOf([...BETA_STATIC_FEATURES, ...betaDynamicFeatures(this.registry.features, this.registry.harnesses)]);
  }

  /** Курсоры догона для hello беты: по каждой сессии, которую хаб знает (реестр, журнал, память) — последний применённый seq беты. */
  private lastSeqForHello(): Record<string, number> {
    const out: Record<string, number> = {};
    const ids = new Set<string>([...this.registry.sessions.keys(), ...this.lastSeq.keys()]);
    try {
      for (const f of readdirSync(this.o.feedsDir)) { const m = SESSION_FILE.exec(f); if (m) ids.add(m[1]!); }
    } catch { /* папки журналов ещё нет */ }
    for (const sid of ids) {
      const n = this.cursorOf(sid);
      if (n >= 0) out[sid] = n;
    }
    return out;
  }

  /** Последний применённый seq беты по сессии: память, иначе журнал хаба (записи с x = beta:<n>), иначе −1. */
  private cursorOf(sid: string): number {
    const known = this.lastSeq.get(sid);
    if (known !== undefined) return known;
    const fromJournal = this.hub.stream(sid).sourceCursor(BETA_SOURCE) ?? -1;
    this.lastSeq.set(sid, fromJournal);
    return fromJournal;
  }

  private onFrame(raw: string): void {
    let f: unknown;
    try { f = JSON.parse(raw); } catch { return; /* битый кадр — молча */ }
    if (!isObject(f)) return;
    if (typeof f['ok'] === 'boolean' && typeof f['id'] === 'string') return this.onReply(f);
    if (typeof f['type'] !== 'string') return;
    this.onEvent(f);
  }

  private onReply(f: Record<string, unknown>): void {
    const p = this.pending.get(f['id'] as string);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(f['id'] as string);
    p.resolve(f['ok'] === true
      ? { ok: true, ...(f['data'] !== undefined ? { data: f['data'] } : {}) }
      : { ok: false, code: String(f['code'] ?? 'INTERNAL'), message: String(f['message'] ?? '') });
  }

  /* ───── события беты ───── */

  private onEvent(f: Record<string, unknown>): void {
    const type = f['type'] as string;
    const sid = typeof f['sessionId'] === 'string' ? f['sessionId'] : undefined;
    const seq = typeof f['seq'] === 'number' ? f['seq'] : 0;
    // журнал сессии пересобирается (история из транскрипта): кадры её потока — после укладки, по порядку; панели и реестр — мимо
    if (sid !== undefined && this.holding.has(sid) && !type.startsWith('event:term.') && !type.startsWith('event:rb.') && type !== 'event:session.created') {
      this.holding.get(sid)!.push(() => this.onEvent(f));
      return;
    }
    switch (type) {
      case 'event:hello': return this.onHello(f);
      case 'event:session.created': {
        const s = f['session'];
        if (!isObject(s) || typeof s['id'] !== 'string') return;
        this.mirror(s as unknown as BetaSummary);
        return;
      }
      case 'event:session.state': return this.onState(sid, seq, f);
      case 'event:session.queue': return this.onQueue(sid, seq, f);
      case 'event:profiles':
        this.registry.profileList = Array.isArray(f['profiles']) ? f['profiles'] : [];
        this.hub.broadcast(f);
        return;
      case 'event:usage':
      case 'event:profile.login':
      case 'event:mcp':
        return this.hub.broadcast(f);
      case 'event:term.output':
      case 'event:term.exit': {
        const termId = String(f['termId'] ?? '');
        const clients = this.terms.get(termId);
        if (!clients) return;
        for (const id of [...clients]) if (!this.hub.panel(id, f)) clients.delete(id);
        if (type === 'event:term.exit' || clients.size === 0) this.terms.delete(termId);
        return;
      }
      case 'event:rb.frame':
      case 'event:rb.state':
      case 'event:rb.exit': {
        const rbId = String(f['rbId'] ?? '');
        const clients = this.rbs.get(rbId);
        if (!clients) return;
        for (const id of [...clients]) if (!this.hub.panel(id, f, type === 'event:rb.frame' && this.rbAck.has(`${id}|${rbId}`))) clients.delete(id);
        if (type === 'event:rb.exit' || clients.size === 0) this.rbs.delete(rbId);
        return;
      }
      default:
        break;
    }
    // кадр потока сессии (с seq беты): остальное — в поток хаба
    if (!sid) return;
    if (type === 'event:error' && f['code'] === 'RESYNC_NEEDED') {
      // ринг беты не покрыл наш курсор: события потеряны — дыра в журнале, курсоры ниже получают снапшот (кадр вне seq)
      this.hub.stream(sid).markHole();
      this.log(`[beta-adapter] ринг беты не покрыл догон сессии ${sid.slice(0, 8)} — дыра в журнале`);
      return;
    }
    if (!KNOWN_EVENT_TYPES.includes(type)) return; // кадр из будущего беты — хабу и окнам незнаком
    if (this.seen(sid, seq)) return;
    if (type === 'event:stream.delta') {
      const kind = f['kind'];
      if (kind !== 'text' && kind !== 'thinking' && kind !== 'input_json') return;
      this.hub.delta(sid, kind, String(f['delta'] ?? ''), typeof f['tool'] === 'string' ? f['tool'] : undefined);
      return;
    }
    const { v: _v, ts: _ts, seq: _seq, sessionId: _sid, ...draft } = f;
    // перевыпущенная карточка (hello беты переиздаёт висящие новым seq): в хабе она уже висит — дубль ни к чему
    if (type === 'event:permission.request' && this.hub.stream(sid).pendingPermissions().some((p) => p.requestId === draft['requestId'])) return;
    const x = `${BETA_SOURCE}:${seq}`;
    const r = this.hub.emit(sid, draft as Draft, x);
    if (!r.ok) this.log(`[beta-adapter] кадр беты не прошёл схему (${type}): ${r.error.slice(0, 200)}`);
    else this.remember(sid, seq, r.seq);
  }

  /** event:hello беты: реестр-зеркало целиком, профили, проекты, пул, харнесы, настройки; новым сессиям — session.created, изменившимся — updated, пропавшим — deleted. */
  private onHello(f: Record<string, unknown>): void {
    const reg = this.registry;
    const sessions = Array.isArray(f['sessions']) ? f['sessions'] : [];
    const fresh = new Map<string, BetaSummary>();
    for (const s of sessions) if (isObject(s) && typeof s['id'] === 'string') fresh.set(s['id'], s as unknown as BetaSummary);
    for (const [id, s] of fresh) {
      const prev = reg.sessions.get(id);
      if (reg.put(s) || prev === undefined) this.hub.sessionChanged(s as unknown as SessionSummaryWithQueueV2, prev as unknown as SessionSummaryWithQueueV2 | undefined);
      // записи очереди, стоявшие до знакомства, — без элемента ленты (их реплика не проходила через хаб; после рестарта — уже в журнале)
      this.seedQueue(id, s.queue ?? []);
      this.cursorOf(id);
    }
    for (const id of [...reg.sessions.keys()]) if (!fresh.has(id)) { reg.sessions.delete(id); this.hub.sessionDeleted(id); }
    reg.profileList = Array.isArray(f['profiles']) ? f['profiles'] : [];
    const projects = Array.isArray(f['projects']) ? (f['projects'] as ProjectInfoFrame[]) : [];
    const projectsChanged = JSON.stringify(projects) !== JSON.stringify(reg.projects);
    reg.projects = projects;
    reg.storage = isObject(f['storage']) ? (f['storage'] as unknown as StorageInfoFrame) : undefined;
    reg.pool = isObject(f['pool']) ? (f['pool'] as unknown as PoolStats) : undefined;
    reg.settings = isObject(f['settings']) ? (f['settings'] as unknown as ServerSettings) : undefined;
    reg.harnesses = Array.isArray(f['harnesses']) ? f['harnesses'] : [];
    this.hub.poolOf(reg.pool);
    this.hub.hostSettingsOf(reg.settings);
    this.applyFeatures();
    if (projectsChanged) this.hub.broadcast({ v: 1, ts: Date.now(), seq: 0, type: 'event:projects', projects });
  }

  private onState(sid: string | undefined, seq: number, f: Record<string, unknown>): void {
    if (!sid) return;
    const cur = this.registry.sessions.get(sid);
    if (!cur) { this.resyncSessions(); return; }
    if (this.seen(sid, seq)) return;
    const state = String(f['state'] ?? '');
    const needs = typeof f['needs'] === 'string' ? f['needs'] : null;
    this.registry.put({ ...cur, state: state as BetaSummary['state'], needs });
    const next = this.registry.sessions.get(sid)!;
    this.hub.sessionChanged(next as unknown as SessionSummaryWithQueueV2, cur as unknown as SessionSummaryWithQueueV2);
    // уровню 1 — кадр как есть (из потока хаба), уровню 2 — сигнал
    const { v: _v, ts: _ts, seq: _seq, sessionId: _sid, ...draft } = f;
    const r = this.hub.emit(sid, draft as Draft, `${BETA_SOURCE}:${seq}`);
    if (r.ok) this.remember(sid, seq, r.seq);
  }

  /** Очередь беты изменилась (полный список): реестр, sessionChanged и статусы реплик в ленте (взята / снята). */
  private onQueue(sid: string | undefined, seq: number, f: Record<string, unknown>): void {
    if (!sid) return;
    const cur = this.registry.sessions.get(sid);
    if (!cur) { this.resyncSessions(); return; }
    if (this.seen(sid, seq)) return;
    const queue = (Array.isArray(f['queue']) ? f['queue'] : []) as QueuedMessage[];
    this.registry.put({ ...cur, queue: queue.length > 0 ? queue : undefined });
    const next = this.registry.sessions.get(sid)!;
    this.hub.sessionChanged(next as unknown as SessionSummaryWithQueueV2, cur as unknown as SessionSummaryWithQueueV2);
    this.trackQueue(sid, queue);
  }

  /** Записи очереди, которые мы не создавали (стояли в снимке hello / создания): помним без элемента — их уход не трогает ленту. */
  private seedQueue(sid: string, queue: QueuedMessage[]): void {
    for (const q of queue) if (typeof q?.id === 'string' && !this.queueRecs.get(sid)?.has(q.id)) {
      this.slot(this.queueRecs, sid, () => new Map<string, QueueRec>()).set(q.id, { sent: q.sent === true, everSent: q.sent === true });
    }
  }

  /** Записи очереди → элементы user: новая запись без нашей отправки — реплика пришла в бету мимо хаба (элемент рождается здесь); пропавшая — взята агентом или снята. */
  private trackQueue(sid: string, queue: QueuedMessage[]): void {
    const recs = this.slot(this.queueRecs, sid, () => new Map<string, QueueRec>());
    const inflight = this.sends.get(sid) ?? [];
    const ids = new Set<string>();
    for (const q of queue) {
      if (typeof q?.id !== 'string') continue;
      ids.add(q.id);
      let rec = recs.get(q.id);
      if (rec === undefined) {
        // наша отправка: по clientTag (id записи = метка), иначе по тексту
        const mine = inflight.find((s) => s.linked === undefined && (s.clientTag === q.id || s.text === q.text));
        if (mine) {
          mine.linked = q.id;
          rec = { inFlight: mine, sent: q.sent === true, everSent: q.sent === true, ...(mine.itemId !== undefined ? { itemId: mine.itemId } : {}) };
        } else {
          const images = Array.isArray(q.images) ? q.images.length : 0;
          const { itemId } = this.hub.user(sid, q.text, { ...(images > 0 ? { images } : {}), clientTag: q.id });
          rec = { itemId, sent: q.sent === true, everSent: q.sent === true };
        }
        recs.set(q.id, rec);
      } else {
        rec.sent = q.sent === true;
        if (rec.sent) rec.everSent = true;
      }
    }
    for (const [id, rec] of [...recs]) {
      if (ids.has(id)) continue;
      recs.delete(id);
      if (rec.inFlight) this.dropInflight(sid, rec.inFlight);
      if (rec.itemId !== undefined) this.hub.userStatus(sid, rec.itemId, rec.everSent ? 'sent' : 'dropped');
    }
    if (recs.size === 0) this.queueRecs.delete(sid);
  }

  /* ───── реплики человека ───── */

  private noteSend(sid: string, frame: Record<string, unknown>): InFlight {
    const rec: InFlight = {
      text: String(frame['text'] ?? ''),
      images: Array.isArray(frame['images']) ? frame['images'].length : 0,
      ...(typeof frame['clientTag'] === 'string' ? { clientTag: frame['clientTag'] } : {}),
    };
    let list = this.sends.get(sid);
    if (!list) { list = []; this.sends.set(sid, list); }
    list.push(rec);
    return rec;
  }

  private dropInflight(sid: string, rec: InFlight): void {
    const list = this.sends.get(sid);
    if (!list) return;
    const i = list.indexOf(rec);
    if (i >= 0) list.splice(i, 1);
    if (list.length === 0) this.sends.delete(sid);
  }

  /** Ack беты на отправку: элемент user рождается теперь; реплика встала в очередь беты — остаётся queued, иначе — взята агентом (sent). */
  private finishSend(sid: string, sent: InFlight, reply: Record<string, unknown>): void {
    const { itemId } = this.hub.user(sid, sent.text, { ...(sent.images > 0 ? { images: sent.images } : {}), ...(sent.clientTag ? { clientTag: sent.clientTag } : {}) });
    sent.itemId = itemId;
    // запись очереди уже приходила кадром (очередь беты идёт до ack); не приходила — смотрим очередь из ack
    const ackQueue = (Array.isArray(reply['queue']) ? reply['queue'] : []) as QueuedMessage[];
    const entry = sent.linked ?? ackQueue.find((q) => q.id === sent.clientTag || q.text === sent.text)?.id;
    if (entry !== undefined) {
      sent.linked = entry;
      const recs = this.slot(this.queueRecs, sid, () => new Map<string, QueueRec>());
      const rec = recs.get(entry);
      if (rec) { rec.itemId = itemId; rec.inFlight = sent; return; }
      recs.set(entry, { itemId, inFlight: sent, sent: true, everSent: true });
      return;
    }
    // не в очереди — ушла агенту сразу
    this.dropInflight(sid, sent);
    this.hub.userStatus(sid, itemId, 'sent');
  }

  /* ───── ответы на команды ───── */

  private afterAck(type: string, sid: string | undefined, frame: Record<string, unknown>, r: ReplyData, clientId: string, sent: InFlight | undefined): void {
    const data = r.ok && isObject(r.data) ? r.data : {};
    if (sent) {
      if (r.ok) this.finishSend(sid!, sent, data);
      else this.dropInflight(sid!, sent);
    }
    if (!r.ok) {
      if (type === 'cmd:term.attach' && typeof frame['termId'] === 'string') this.unsub(this.terms, frame['termId'], clientId);
      if (type === 'cmd:rb.attach' && typeof frame['rbId'] === 'string') this.unsub(this.rbs, frame['rbId'], clientId);
      return;
    }
    if (isObject(data['session'])) this.mirror(data['session'] as BetaSummary);
    switch (type) {
      case 'cmd:session.delete':
        if (sid) { this.registry.sessions.delete(sid); this.lastSeq.delete(sid); this.seqMap.delete(sid); this.queueRecs.delete(sid); this.sends.delete(sid); this.history.delete(sid); this.holding.delete(sid); this.hub.sessionDeleted(sid); }
        return;
      case 'cmd:session.new':
        // created приходит кадром раньше ack; не пришёл (гонка в бете) — сверяем список
        if (typeof data['sessionId'] === 'string' && !this.registry.sessions.has(data['sessionId'])) this.resyncSessions();
        return;
      case 'cmd:term.open':
        if (typeof data['termId'] === 'string') this.slot(this.terms, data['termId'], () => new Set<string>()).add(clientId);
        return;
      case 'cmd:term.close':
        return; // подписчиков снимает кадр event:term.exit (уходит подписчикам после смерти процесса)
      case 'cmd:rb.open':
      case 'cmd:rb.attach':
        if (typeof data['rbId'] === 'string') {
          this.slot(this.rbs, data['rbId'], () => new Set<string>()).add(clientId);
          if (frame['ackFrames'] === true) this.rbAck.add(`${clientId}|${data['rbId']}`);
        }
        return;
      case 'cmd:rb.close':
        return; // подписчиков снимает кадр event:rb.exit
      case 'cmd:server.settings':
      case 'cmd:server.settings.set':
        if (isObject(data['settings'])) { this.registry.settings = data['settings'] as unknown as ServerSettings; this.hub.hostSettingsOf(this.registry.settings); }
        return;
      case 'cmd:storage.set':
        if (isObject(data['storage'])) this.registry.storage = data['storage'] as unknown as StorageInfoFrame;
        this.refreshProjects();
        return;
      case 'cmd:project.list':
        this.setProjects(data['projects']);
        return;
      case 'cmd:project.new':
      case 'cmd:project.create':
      case 'cmd:project.rename':
      case 'cmd:project.delete':
      case 'cmd:project.mkdir':
        this.refreshProjects();
        return;
      default:
    }
  }

  /** Сводка из ack (создание, переименование, архив, настройки, импорт) — в зеркало и клиентам. */
  private mirror(s: BetaSummary): void {
    const prev = this.registry.sessions.get(s.id);
    this.registry.put(s);
    this.seedQueue(s.id, s.queue ?? []);
    this.hub.sessionChanged(this.registry.sessions.get(s.id) as unknown as SessionSummaryWithQueueV2, prev as unknown as SessionSummaryWithQueueV2 | undefined);
  }

  private setProjects(projects: unknown): void {
    const list = Array.isArray(projects) ? (projects as ProjectInfoFrame[]) : [];
    if (JSON.stringify(list) === JSON.stringify(this.registry.projects)) return;
    this.registry.projects = list;
    this.hub.broadcast({ v: 1, ts: Date.now(), seq: 0, type: 'event:projects', projects: list });
  }

  /** Список проектов у беты (после команд проектов): изменился — event:projects всем. */
  private refreshProjects(): void {
    if (!this.connected) return;
    void this.request({ type: 'cmd:project.list' }).then((r): void => { if (r.ok) this.setProjects((r.data as { projects?: unknown } | undefined)?.projects); }).catch(() => undefined);
  }

  /** Событие сессии, которой нет в зеркале (создана в бете между снимком hello и готовностью): сверяем список сессий. */
  private resyncSessions(): void {
    if (this.resyncTimer || this.resyncInflight || !this.connected) return;
    this.resyncTimer = setTimeout(() => {
      this.resyncTimer = null;
      if (!this.connected) return;
      this.resyncInflight = true;
      void this.request({ type: 'cmd:session.list' }).then((r): void => {
        this.resyncInflight = false;
        if (!r.ok) return;
        const list = Array.isArray((r.data as { sessions?: unknown })?.sessions) ? (r.data as { sessions: BetaSummary[] }).sessions : [];
        for (const s of list) if (isObject(s) && typeof s['id'] === 'string' && !this.registry.sessions.has(s['id'])) this.mirror(s as unknown as BetaSummary);
      }).catch(() => { this.resyncInflight = false; });
    }, RESYNC_DEBOUNCE_MS);
    this.resyncTimer.unref?.();
  }

  /* ───── история из транскрипта беты (Н3) ───── */

  /** История сессии нужна (журнал не покрывает) и её укладка ещё не сделана — или идёт (тогда подождать). */
  private wantsHistory(sid: string): boolean {
    const st = this.history.get(sid);
    if (st?.state === 'loading') return true;
    if (st?.state === 'done') return false;
    if (!this.registry.sessions.has(sid)) return false; // бета сессию не знает — читать нечего
    return !this.covered(sid);
  }

  /** Покрывает ли журнал хаба историю сессии с самого начала: непуст, без дыры в начале, первая запись — из транскрипта, `beta:0` (ринг беты отдал всё) или реплика через хаб (сессия рождена при нас); либо журнал уже собран из транскрипта. */
  private covered(sid: string): boolean {
    const h = this.hub.stream(sid).head();
    if (h.empty || h.hole) return false;
    return h.transcript || h.x === null || h.x === TRANSCRIPT_SOURCE || h.x === `${BETA_SOURCE}:0`;
  }

  /**
   * История сессии из транскрипта беты — к моменту открытия (hub.beforeOpen) или реплики (dispatch): уже покрыта — сразу;
   * укладка идёт — тем же обещанием; иначе — начать. Открытие ждёт не дольше waitMs (пульт не должен пережить свой
   * таймаут команды): дальше — лента как есть, элементы истории придут подписчикам upsert'ами. Ошибка — не открытию мешать.
   */
  ensureHistory(sid: string, waitMs = HISTORY_OPEN_WAIT_MS): Promise<void> {
    const st = this.history.get(sid);
    if (st?.state === 'loading') return within(st.promise!, waitMs);
    if (!this.wantsHistory(sid)) { if (st === undefined) this.history.set(sid, { state: 'done', failures: 0 }); return Promise.resolve(); }
    if (!this.connected) return Promise.resolve(); // беты нет — прочитаем при следующем открытии
    const h: History = { state: 'loading', failures: st?.failures ?? 0, holding: [] };
    this.holding.set(sid, h.holding!);
    this.history.set(sid, h);
    h.promise = this.loadHistory(sid, h);
    return within(h.promise, waitMs);
  }

  /** Состояние истории сессии (тесты, диагностика): idle / loading / done. */
  historyState(sid: string): 'idle' | 'loading' | 'done' { return this.history.get(sid)?.state ?? 'idle'; }

  private async loadHistory(sid: string, h: History): Promise<void> {
    const hold = h.holding ?? [];
    try {
      const r = await this.request({ type: 'cmd:transcript.get', sessionId: sid });
      if (!r.ok) throw new Error(`${r.code}: ${r.message.slice(0, 160)}`);
      const data = isObject(r.data) ? (r.data as unknown as TranscriptData) : {};
      const items = (Array.isArray(data.items) ? data.items : []).filter((it) => isObject(it) && typeof it['kind'] === 'string') as unknown as TranscriptItem[];
      const betaLast = typeof data.lastSeq === 'number' ? data.lastSeq : -1;
      // прежний журнал прочь (файл, проекция, карточки): записи после дыры вернём переигрышем
      const old = this.hub.resetStream(sid);
      this.seqMap.delete(sid);
      for (const [i, it] of items.entries()) {
        this.applyTranscriptItem(sid, it, i === items.length - 1 ? betaLast : null);
        if (i % HISTORY_CHUNK === HISTORY_CHUNK - 1) await tick(); // хаб отвечает клиентам между порциями
      }
      this.replayRecords(sid, old, items.length > 0);
      // курсор беты — на момент чтения: догон из ринга и живые кадры ниже него — дубли, пропускаются (seen)
      const cur = this.cursorOf(sid);
      if (betaLast > cur) this.lastSeq.set(sid, betaLast);
      // записи очереди беты ссылались на элементы прежнего журнала — заново без элементов
      this.queueRecs.delete(sid);
      const s = this.registry.sessions.get(sid);
      if (s) this.seedQueue(sid, s.queue ?? []);
      this.holding.delete(sid);
      for (const apply of hold) apply();
      h.state = 'done';
      this.log(`[beta-adapter] история сессии ${sid.slice(0, 8)} из транскрипта: ${items.length} элементов, курсор беты ${betaLast}, переиграно ${old.length} записей, после укладки применено ${hold.length} кадров`);
    } catch (e) {
      // бета отказала или связь оборвалась: журнал как был, удержанные кадры — применить; ещё попытки при следующих открытиях
      this.holding.delete(sid);
      for (const apply of hold) apply();
      h.failures++;
      h.state = h.failures >= HISTORY_FAILURES_MAX ? 'done' : 'idle';
      this.log(`[beta-adapter] история сессии ${sid.slice(0, 8)} не прочитана (${String((e as Error).message).slice(0, 200)}) — попытка ${h.failures}/${HISTORY_FAILURES_MAX}`);
    }
  }

  /**
   * Элемент транскрипта → кадры v1 (той формы, что идёт от движка беты и что проектор хаба сворачивает в элементы):
   * реплика — элемент user со статусом sent (агент её уже взял); текст и размышление — message.assistant с блоком;
   * вызов — tool_use, результат — message.user с toolUseId (проектор приклеит второй версией вызова); сжатие — строка
   * с цифрами и изложение под ней. betaLast — курсор беты в x последнего кадра (после рестарта хаба — догон без дублей),
   * остальным — `transcript`. Элементы без обязательных полей пропускаются (журнал беты терпимый, мы тоже).
   */
  private applyTranscriptItem(sid: string, it: TranscriptItem, betaLast: number | null): void {
    const d = it.data;
    const x = betaLast !== null && betaLast >= 0 ? `${BETA_SOURCE}:${betaLast}` : TRANSCRIPT_SOURCE;
    const text = (k: string): string => (typeof d[k] === 'string' ? d[k] as string : '');
    const emit = (draft: Record<string, unknown>): void => {
      const r = this.hub.emit(sid, draft as Draft, x);
      if (!r.ok) this.log(`[beta-adapter] кадр из транскрипта не прошёл схему (${String(draft['type'])}, ${it.kind}): ${r.error.slice(0, 200)}`);
    };
    switch (it.kind) {
      case 'user': {
        const t = text('text');
        if (t === '') return;
        const images = Array.isArray(d['images']) ? (d['images'] as unknown[]).length : 0;
        this.hub.user(sid, t, { ...(images > 0 ? { images } : {}), status: 'sent', x });
        return;
      }
      case 'text': {
        const t = text('text');
        if (t !== '') emit({ type: 'event:message.assistant', messageId: 'transcript', block: { type: 'text', text: t } });
        return;
      }
      case 'thinking': {
        const t = text('text');
        if (t !== '') emit({ type: 'event:message.assistant', messageId: 'transcript', block: { type: 'thinking', thinking: t } });
        return;
      }
      case 'tool-use': {
        const id = text('id');
        const name = text('name');
        if (id === '' || name === '') return;
        emit({ type: 'event:message.assistant', messageId: 'transcript', block: { type: 'tool_use', id, name, input: d['input'] } });
        if (d['result'] !== undefined) emit({ type: 'event:message.user', toolUseId: id, toolName: name, result: d['result'], ...(d['isError'] === true ? { isError: true } : {}) });
        return;
      }
      case 'tool-result': {
        // результат без своей карточки вызова (вызов до предела транскрипта): проектору не к чему приклеить — пропускаем
        return;
      }
      case 'compact': {
        if (d['failed'] === true) { emit({ type: 'event:context.compact', phase: 'failed', ...(typeof d['error'] === 'string' ? { error: d['error'] as string } : {}) }); return; }
        const num = (k: string): number | undefined => (typeof d[k] === 'number' && Number.isFinite(d[k]) ? d[k] as number : undefined);
        const trigger = d['trigger'] === 'manual' || d['trigger'] === 'auto' ? d['trigger'] as 'manual' | 'auto' : undefined;
        emit({ type: 'event:context.compact', phase: 'done', ...(trigger ? { trigger } : {}), ...(num('preTokens') !== undefined ? { preTokens: num('preTokens') } : {}), ...(num('postTokens') !== undefined ? { postTokens: num('postTokens') } : {}), ...(num('durationMs') !== undefined ? { durationMs: num('durationMs') } : {}) });
        const summary = text('summary');
        if (summary !== '') emit({ type: 'event:context.compact', phase: 'summary', summary });
        return;
      }
      default:
    }
  }

  /**
   * Записи прежнего журнала — снова в поток: итоги хода, состояния, ошибки, карточки, субагенты — всего, чего в
   * транскрипте нет (сообщения и сжатия — там, статусы реплик — с самой репликой). Реплика через хаб: взятая агентом —
   * в транскрипте (пропускаем), ждущая или снятая — элементом с её статусом; без транскрипта — все.
   */
  private replayRecords(sid: string, old: JournalRecord[], hasTranscript: boolean): void {
    const statuses = new Map<string, 'sent' | 'dropped'>();
    for (const rec of old) if (rec.t === 'e' && rec.f.type === 'event:queue.status' && rec.iv) statuses.set(rec.iv.id, rec.f['status'] === 'dropped' ? 'dropped' : 'sent');
    for (const rec of old) {
      if (rec.t === 'e') {
        const type = rec.f.type;
        if (REPLAY_SKIP.includes(type) || !KNOWN_EVENT_TYPES.includes(type)) continue;
        const { v: _v, ts: _ts, seq: _seq, sessionId: _sid, ...draft } = rec.f as Record<string, unknown>;
        const r = this.hub.emit(sid, draft as Draft, rec.x);
        if (r.ok && rec.x !== undefined) { const n = Number(rec.x.slice(rec.x.lastIndexOf(':') + 1)); if (Number.isSafeInteger(n)) this.remember(sid, n, r.seq); }
        continue;
      }
      const status = rec.iv !== undefined ? statuses.get(rec.iv.id) : undefined;
      if (hasTranscript && status === 'sent') continue;
      this.hub.user(sid, rec.text, { ...(rec.images !== undefined ? { images: rec.images } : {}), ...(rec.clientTag !== undefined ? { clientTag: rec.clientTag } : {}), ...(rec.internal ? { internal: true } : {}), ...(status !== undefined ? { status } : {}) });
    }
  }

  /* ───── вспомогательное ───── */

  /** Кадр с этим seq беты уже применён (догон из ринга после обрыва, повтор после переподключения)? Нет — запоминаем. */
  private seen(sid: string, seq: number): boolean {
    const last = this.cursorOf(sid);
    if (seq <= last) return true;
    if (last >= 0 && seq > last + 1) this.log(`[beta-adapter] пропуск seq беты в сессии ${sid.slice(0, 8)}: ${last} → ${seq}`);
    this.lastSeq.set(sid, seq);
    return false;
  }

  private remember(sid: string, betaSeq: number, hubSeq: number): void {
    let m = this.seqMap.get(sid);
    if (!m) { m = new Map(); this.seqMap.set(sid, m); }
    m.set(betaSeq, hubSeq);
    if (m.size > SEQ_MAP_MAX) m.delete(m.keys().next().value as number);
  }

  /** seq хаба по seq беты (для тестов и отладки); нет — undefined. */
  hubSeqOf(sid: string, betaSeq: number): number | undefined { return this.seqMap.get(sid)?.get(betaSeq); }
  /** Последний применённый seq беты по сессии; нет — undefined. */
  betaLastSeq(sid: string): number | undefined { return this.lastSeq.get(sid); }

  /** Запись карты по ключу (создаёт недостающую): подписчики терминала/браузера — Set, записи очереди сессии — Map. */
  private slot<V>(m: Map<string, V>, key: string, create: () => V): V {
    let v = m.get(key);
    if (v === undefined) { v = create(); m.set(key, v); }
    return v;
  }

  private unsub(m: Map<string, Set<string>>, key: string, clientId: string): void {
    const s = m.get(key);
    if (!s) return;
    s.delete(clientId);
    if (s.size === 0) m.delete(key);
  }

  private request(frame: Record<string, unknown>): Promise<ReplyData> {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.resolve({ ok: false, code: HOST_LINK_ERRORS.HOST_UNAVAILABLE, message: 'бета-супервизор не подключён' });
    const id = frame['id'] !== undefined ? String(frame['id']) : `a${++this.nextId}`;
    return new Promise<ReplyData>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve({ ok: false, code: HOST_LINK_ERRORS.HOST_TIMEOUT, message: 'бета не ответила на команду' });
      }, hostCommandTimeoutMs(frame['type'], this.o.commandTimeoutMs ?? COMMAND_TIMEOUT_MS));
      this.pending.set(id, { resolve, timer });
      ws.send(JSON.stringify({ v: 1, ts: Date.now(), ...frame, id }));
    });
  }

  /** Кадр бете без ответа (cmd:rb.ack). */
  private send(frame: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), ...frame, id: `a${++this.nextId}` }));
  }

  private failPending(code: string, message: string): void {
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.resolve({ ok: false, code, message }); }
    this.pending.clear();
  }
}

export interface BetaHubOptions extends Omit<HubServerOptions, 'registry' | 'dispatch' | 'onSeq' | 'detach' | 'hub' | 'features' | 'projects' | 'upstreamProjects' | 'account' | 'models'> {
  /** где бета: ws://127.0.0.1:<порт> */
  upstream: string;
  link?: Partial<Omit<BetaAdapterOptions, 'url' | 'hub' | 'registry' | 'feedsDir'>>;
}

export interface BetaHub { server: HubServer; adapter: BetaAdapter; registry: BetaRegistry }

/**
 * Хаб в режиме адаптера «бета → хаб»: сокеты для клиентов уровня 2 (и 1), адаптер к бете, реестр-зеркало; без хоста движков,
 * без реестра аккаунта и хранилища проектов (всё это — у беты). Проекты за dispatch (upstreamProjects): cmd:project.* — бете,
 * список и хранилище — из её hello и после команд проектов. Остановка глушит и адаптер.
 */
export async function startBetaHub(o: BetaHubOptions): Promise<BetaHub> {
  const { upstream, link: linkOpts, devices, pairing, ...rest } = o;
  const registry = new BetaRegistry();
  let adapter: BetaAdapter;
  const hub = new Hub({
    feedsDir: o.feedsDir, version: o.version, registry, now: o.now, log: o.log,
    devices, pairing,
    upstreamProjects: { list: () => registry.projects, storageInfo: () => registry.storage },
    // первое открытие сессии уровнем 2 — история из транскрипта беты до снапшота (Н3)
    beforeOpen: (sessionId) => new Promise<void>((resolve) => { void adapter.ensureHistory(sessionId).then(() => resolve(), () => resolve()); }),
    onSeq: (sessionId, seq) => { registry.seqs.set(sessionId, seq); },
    dispatch: (frame, client) => adapter.dispatch(frame, client),
    detach: (clientId) => adapter.detach(clientId),
  });
  adapter = new BetaAdapter(hub, { url: upstream, hub, registry, feedsDir: o.feedsDir, ...(linkOpts ?? {}), ...(o.log ? { log: o.log } : {}) });
  // до рукопожатия с бетой — статические возможности (кому подключится раньше: честные ошибки вместо молчания)
  adapter.applyFeatures();
  const server = await startHubServer({ ...rest, devices, pairing, hub, registry });
  const close = server.close.bind(server);
  adapter.start();
  return { server: { ...server, close: async () => { await adapter.stop(); await close(); } }, adapter, registry };
}
