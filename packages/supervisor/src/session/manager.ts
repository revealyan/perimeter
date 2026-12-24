// Менеджер сессий: реестр, seq-шапки кадров, вывод состояний из потока событий.
// Состояния не хранит в engine — выводит их здесь по семантике кадров (p0-design §4).

import { randomUUID } from 'node:crypto';
import {
  EventSchema, IDLE_TIMEOUT_MAX_MS, PROTOCOL_VERSION, type EffortLevel, type Event, type SessionState, type ProviderId, type QueuedMessage, type ReleaseNote,
} from '@perimeter/protocol';
import { assertTransition, SeqCounter } from './state.js';
import type { SpawnInfo } from '@perimeter/engine/src/session/types';

// параметры процесса — в ядре сессии (движок открывает по ним нить рантайма); по старому пути — перепродажа
export type { SpawnInfo };
import { SessionEngine, type EngineHooks, type EventDraft } from './engine.js';
import type { HarnessRuntime } from '../harness/types.js';
import type { QueryLike, SdkUserInput } from './types.js';
import type { TakenMessage } from '../transcript.js';
import { takenHas } from '@perimeter/engine/src/transcript';

export interface SessionInfo {
  id: string;
  /** настоящий id сессии claude (транскрипт/resume); отсутствует до system/init */
  claudeSessionId?: string;
  name: string;
  state: SessionState;
  needs: string | null;
  model?: string;
  permissionMode?: string;
  cwd?: string;
  /** профиль аккаунта (мультиакк), под которым живёт сессия */
  profile?: string;
  /** проект, если сессия создана в проекте */
  projectId?: string;
  /** сессия в архиве */
  archived?: boolean;
  /** усилие; нет — по умолчанию модели */
  effort?: EffortLevel;
  /** ultracode включён (нет — выключен) */
  ultracode?: boolean;
  /** окно автокомпакта сессии; нет — модели/аккаунта */
  compactWindow?: number;
  /** провайдер агента; нет — claude (сессии, записанные до появления поля) */
  provider?: ProviderId;
  /** харнес сессии (claude | codex | gemini | acp:<id>); нет — выводится из provider, иначе claude (записи до поля, H0.3) */
  harness?: string;
  /** сессия-воркер (сквозной сабагент): id родительской сессии; нет — обычная сессия */
  parentSessionId?: string;
  /** чем порождена воркер (имя инструмента делегирования); справочно */
  agentOf?: string;
  /** сессия переехала в другую среду (архивная пометка «переехала → …», метка среды-цели) */
  movedTo?: string;
  /** сессия приехала из другой среды (метка среды-источника — плашка в ленте) */
  movedFrom?: string;
  /**
   * Реплики «в очереди»: отправлены во время хода, агент ещё не взял. Очередь держит supervisor (не окно): переживает
   * закрытие UI и рестарт; взятие подтверждается по транскрипту, смерть процесса возвращает реплики в «ждёт запуска».
   */
  queue?: QueuedMessage[];
}

/** Запись реестра для персистентности (state-store). */
export interface SavedSession extends SpawnInfo {
  id: string;
  name: string;
  claudeSessionId?: string;
  projectId?: string;
  archived?: boolean;
  /** воркер делегирования: родитель и инструмент (вложенность переживает рестарт) */
  parentSessionId?: string;
  agentOf?: string;
  /** перенос между средами: пометки переезда (см. SessionInfo) */
  movedTo?: string;
  movedFrom?: string;
  /** очередь реплик (см. SessionInfo); после рестарта все ждут запуска */
  queue?: QueuedMessage[];
  lastSeq: number;
}

type EngineFactory = (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks) => QueryLike;

export interface SessionCreateOptions {
  /** заранее известный id (делегирование: сессия-родитель должна знать id воркера до создания) */
  id?: string;
  name?: string;
  cwd?: string;
  model?: string;
  permissionMode?: string;
  profile?: string;
  projectId?: string;
  effort?: EffortLevel;
  ultracode?: boolean;
  /** создать воркером этой сессии (сквозной сабагент) */
  parentSessionId?: string;
  /** чем порождён воркер (имя инструмента делегирования) */
  agentOf?: string;
  /** окно автокомпакта сессии */
  compactWindow?: number;
  /** провайдер агента (claude | codex); нет — claude */
  provider?: ProviderId;
  /** харнес сессии (H0.3): сессию с harness ≠ claude поднимает фабрика, а не окно; без поля — claude */
  harness?: string;
  /** фабрика процесса: как engine запускает claude (SDK-адаптер или мок) */
  factory: EngineFactory;
  /**
   * Рантайм на аккаунт (H1.2: Codex): сессия открывается в общем процессе аккаунта (thread/start / thread/resume), а не
   * фабрикой — factory тогда не нужна. Claude и тесты остаются на factory.
   */
  runtime?: HarnessRuntime;
  /** фабрика возрождения после смерти процесса: SDK с resume=<claudeSessionId>; получает сохранённые параметры сессии */
  resumeFactory?: (sessionId: string, info: SpawnInfo & { claudeSessionId?: string }) => EngineFactory;
  /** фабрика форка: SDK с resume+forkSession — копия истории в новую сессию */
  forkFactory?: (claudeSessionId: string, info: SpawnInfo) => EngineFactory;
  permissionTimeoutMs?: number;
}

type Subscriber = (e: Event) => void;

/** Реплика человека, ушедшая агенту (userReplySink): текст, картинки, время; internal — делегирование/сторож, не человек. */
export interface UserReply {
  text: string;
  ts: number;
  images?: string[];
  internal?: boolean;
  /** internal-реплика — итог сторожа релиза (23.12): тег, страница, исход — для записи в ленте с кнопкой */
  release?: ReleaseNote;
  clientTag?: string;
}

interface Entry {
  info: SessionInfo;
  seq: SeqCounter;
  engine: SessionEngine;
  runPromise: Promise<void>;
  opts: SessionCreateOptions;
  idleTimer: ReturnType<typeof setTimeout> | null;
  /** с какого момента сессия спокойна (state idle) — таймер простоя считают от него; null — не idle (настройка простоя на ходу пересчитывает идущие таймеры) */
  idleSince: number | null;
  /**
   * таймер простоя снят, потому что у сессии есть живые дети (воркеры делегирования, 24.12): родитель остаётся тёплым,
   * чтобы итог воркера обработался сразу; когда последний ребёнок закончит — простой считается с того момента
   * (syncParentIdle), а не с момента, когда родитель сам успокоился
   */
  idleHeld: boolean;
  /** последнее касание (выбор в окне, набор, отправка, смена состояния) — кого вытеснять первым при лимите */
  touchedAt: number;
  /** разбужена заранее (wake) и хода с тех пор не было — гасится по короткому простою */
  wokeUnused: boolean;
  /** гасится ради места (makeRoom): stop асинхронный — пока идёт, в живых не считаем и второй раз не выбираем */
  evicting: boolean;
  /** рантайм аккаунта, в котором открыта нить (Codex): лимит живых — отдельный, один процесс на аккаунт; null — фабрика */
  runtime: HarnessRuntime | null;
  /** неотвеченные карточки разрешений: исходные кадры (с исходным seq) — для досылки свежему клиенту */
  pending: Map<string, Extract<Event, { type: 'event:permission.request' }>>;
  /** отложенная проверка «агент взял реплики из очереди» (по транскрипту, после шага хода) */
  queueCheck: ReturnType<typeof setTimeout> | null;
  /** страховка конца хода: транскрипт так и не подтвердил — реплики считаются взятыми (Claude Code забирает свою очередь концом хода) */
  queueFinal: ReturnType<typeof setTimeout> | null;
  /**
   * процесс поднят со старым окружением аккаунта (см. invalidateEnv): занятой сессии дали доделать ход — в первый
   * спокойный момент (конец хода, Esc) процесс уходит под замену; false — у процесса текущее окружение
   */
  envStale: boolean;
}

/** Поля процесса из записи сессии (без undefined — exactOptionalPropertyTypes). */
function spawnInfo(i: SpawnInfo): SpawnInfo {
  return {
    ...(i.cwd !== undefined ? { cwd: i.cwd } : {}),
    ...(i.model !== undefined ? { model: i.model } : {}),
    ...(i.permissionMode !== undefined ? { permissionMode: i.permissionMode } : {}),
    ...(i.profile !== undefined ? { profile: i.profile } : {}),
    ...(i.effort !== undefined ? { effort: i.effort } : {}),
    ...(i.ultracode === true ? { ultracode: true } : {}),
    ...(i.compactWindow !== undefined ? { compactWindow: i.compactWindow } : {}),
    ...(i.provider !== undefined ? { provider: i.provider } : {}),
    ...(i.harness !== undefined ? { harness: i.harness } : {}),
  };
}

/** Текст «на чём стоим» для карточки разрешения/вопроса. */
function needsOf(req: { toolName: string; questions?: Array<{ question: string }> }): string {
  return Array.isArray(req.questions) && req.questions[0] ? req.questions[0].question : `разрешение: ${req.toolName}`;
}

/** Сессия ничем не занята: между ходами, после Esc, упавшая — процесс можно остановить, ничего не прервав. */
function isCalm(state: SessionState): boolean {
  return state === 'idle' || state === 'interrupted' || state === 'error';
}

/**
 * Живые процессы (владелец 2026-11-26: «если будить много сессий — будет много Claude Code, надо менеджерить»).
 * Будим заранее (окно выбрало сессию), поэтому число живых ограничено: сверх лимита первой гасится давно не
 * тронутая простаивающая; занятые (ход, карточка) не трогаем никогда. Отправка будит всегда — лимит для неё мягкий.
 */
export interface LiveLimits {
  /** сколько процессов claude держать живыми (по умолчанию без лимита; supervisor считает от памяти) */
  maxLive?: number;
  /** простой разбуженной заранее, но так и не получившей хода (короче обычного — не копим «посмотрел и ушёл») */
  wakeIdleMs?: number;
  /** свободная память, байт (os.freemem) — заранее не будим, если её меньше minFreeBytes */
  freeMem?: () => number;
  minFreeBytes?: number;
}

export class SessionManager {
  private sessions = new Map<string, Entry>();
  private subscribers = new Set<Subscriber>();
  private persistHook: (() => void) | null = null;
  private createdHook: ((info: SessionInfo) => void) | null = null;
  /** Куда складывать текст thinking-блоков (ThinkingStore supervisor'а); нет — не храним. */
  thinkingSink: ((signature: string, text: string) => void) | null = null;
  /** Куда отдавать лимиты подписки из сессий (аккаунт сессии + rate_limit_info) — usage у wss. */
  rateLimitSink: ((profile: string | undefined, info: unknown) => void) | null = null;
  /**
   * «Агент взял реплики»: транскрипт сессии → реплики с момента fromTs (текст, число картинок или null, время записи).
   * Ставит wss (знает папки Claude Code). full — прочитать всё, а не только новое с прошлого прохода. Нет — взятие
   * подтверждаем концом хода.
   */
  queueTakenProbe: ((sessionId: string, fromTs: number, full?: boolean) => TakenMessage[]) | null = null;
  /**
   * Реплика человека ушла агенту (H0.4): движок её не эмитит, а журналу ленты (feed/journal.ts) она нужна — иначе
   * после ресинка лента без вопросов человека. clientTag — метка реплики в ленте клиента: повтор отправки после
   * смерти процесса даёт запись с тем же тегом, журнал схлопывает дубль.
   */
  userReplySink: ((sessionId: string, reply: UserReply) => void) | null = null;
  /**
   * Рантайм харнеса аккаунта (H1.2): после рестарта supervisor'а у восстановленной сессии нет opts.runtime — respawn
   * и restore спрашивают здесь по харнесу и профилю. Ставит wss (знает сборку: CodexRuntimes). Нет — сессии харнеса
   * с рантаймом подниматься не смогут.
   */
  runtimeFor: ((harness: string, profile: string | undefined) => HarnessRuntime | undefined) | null = null;
  private idleTimeoutMs: number;
  private readonly live: Required<LiveLimits>;

  /**
   * idleTimeoutMs > 0: простаивающую сессию останавливаем (dead), сообщение поднимет через resume.
   * live — сколько процессов claude держать живыми и когда не будить заранее (см. LiveLimits).
   */
  constructor(idleTimeoutMs = 0, live: LiveLimits = {}) {
    this.idleTimeoutMs = idleTimeoutMs;
    this.live = {
      maxLive: live.maxLive ?? Infinity,
      wakeIdleMs: live.wakeIdleMs ?? 5 * 60_000,
      freeMem: live.freeMem ?? (() => Infinity),
      minFreeBytes: live.minFreeBytes ?? 0,
    };
  }

  /** Текущий простой до остановки процесса, мс (0 — не останавливать). */
  get idleTimeout(): number { return this.idleTimeoutMs; }

  /**
   * Простой до остановки — на ходу (cmd:server.settings.set, 22.12): таймеры уже спокойных сессий пересчитываются
   * от момента, когда они успокоились, — укоротили, а сессия уже перестояла: гасится сразу; удлинили — таймер
   * ждёт дальше; 0 — выключить (таймеры сняты). Занятых не касается: их таймер встаёт в конце хода с новым значением.
   */
  setIdleTimeout(ms: number): void {
    if (!Number.isInteger(ms) || ms < 0 || ms > IDLE_TIMEOUT_MAX_MS) throw new RangeError(`простой до остановки — целое число миллисекунд от 0 (никогда) до ${IDLE_TIMEOUT_MAX_MS} (24 ч)`);
    this.idleTimeoutMs = ms;
    for (const [id, s] of this.sessions) {
      if (s.info.state !== 'idle') continue;
      this.armIdle(id, s);
    }
  }

  /** хук персистентности: дёргается после каждого кадра (инвариант 1/2) */
  setPersistHook(fn: (() => void) | null): void {
    this.persistHook = fn;
  }

  /** хук новой сессии: дёргается при create/fork — WSS рассылает event:session.created (restore не считает) */
  setCreatedHook(fn: ((info: SessionInfo) => void) | null): void {
    this.createdHook = fn;
  }

  subscribe(fn: Subscriber): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  list(): SessionInfo[] {
    return [...this.sessions.values()].map((s) => ({ ...s.info }));
  }

  get(sessionId: string): SessionInfo | undefined {
    const s = this.sessions.get(sessionId);
    return s ? { ...s.info } : undefined;
  }

  /** Неотвеченные карточки разрешений сессии (кадры, что пришли последними) — досылаются клиенту при hello. */
  pendingPermissionFrames(sessionId: string): Event[] {
    const s = this.sessions.get(sessionId);
    return s ? [...s.pending.values()] : [];
  }

  /**
   * Перевыпустить неотвеченные карточки разрешений сессии: новый seq (следующий в потоке), тот же requestId и время
   * запроса — дубль клиент снимает по requestId. Зачем: «клиент видел этот seq» не значит «видел карточку» — в кэше
   * окна карточек нет (переоткрытие окна), а ответ «разрешить» по мёртвому сокету снимает карточку оптимистично (07.12);
   * со старым seq клиент отбросил бы кадр как дубль догона. Кадры идут как живые события — всем подписчикам, без дыр
   * в seq. Возвращает число перевыпущенных карточек.
   */
  reissuePendingPermissions(sessionId: string): number {
    const s = this.sessions.get(sessionId);
    if (!s || s.pending.size === 0) return 0;
    for (const [requestId, frame] of [...s.pending]) {
      const again = { ...frame, seq: s.seq.take() };
      s.pending.set(requestId, again);
      this.broadcast(again);
    }
    this.persistHook?.();
    return s.pending.size;
  }

  create(opts: SessionCreateOptions): string {
    const id = opts.id ?? randomUUID();
    const info: SessionInfo = {
      id,
      name: opts.name ?? `сессия-${id.slice(0, 8)}`,
      state: 'creating',
      needs: null,
      ...spawnInfo(opts),
      // Codex-сессия: старый клиент узнаёт её по provider, новый — по harness (H1.2)
      ...(opts.runtime && opts.harness === 'codex' ? { provider: 'codex' as const } : {}),
      ...(opts.projectId !== undefined ? { projectId: opts.projectId } : {}),
      ...(opts.parentSessionId !== undefined ? { parentSessionId: opts.parentSessionId } : {}),
      ...(opts.agentOf !== undefined ? { agentOf: opts.agentOf } : {}),
    };
    this.launch(id, info, opts, opts.factory);
    return id;
  }

  /** Снимок реестра для персистентности (state-store). */
  snapshot(): SavedSession[] {
    return [...this.sessions.values()].map((s) => ({
      id: s.info.id,
      name: s.info.name,
      ...(s.info.claudeSessionId !== undefined ? { claudeSessionId: s.info.claudeSessionId } : {}),
      ...spawnInfo(s.info),
      ...(s.info.projectId !== undefined ? { projectId: s.info.projectId } : {}),
      ...(s.info.archived !== undefined ? { archived: s.info.archived } : {}),
      ...(s.info.parentSessionId !== undefined ? { parentSessionId: s.info.parentSessionId } : {}),
      ...(s.info.agentOf !== undefined ? { agentOf: s.info.agentOf } : {}),
      ...(s.info.movedTo !== undefined ? { movedTo: s.info.movedTo } : {}),
      ...(s.info.movedFrom !== undefined ? { movedFrom: s.info.movedFrom } : {}),
      ...(s.info.queue !== undefined ? { queue: s.info.queue.map((q) => ({ ...q, ...(q.images ? { images: [...q.images] } : {}) })) } : {}),
      lastSeq: s.seq.last,
    }));
  }

  /** Последний выданный seq (для догона/ресинка). */
  seqLast(sessionId: string): number | null {
    return this.sessions.get(sessionId)?.seq.last ?? null;
  }

  /**
   * Восстановление реестра после рестарта supervisor'а: сессии «мертвы», но resumable.
   * forkFactory обязателен для форка восстановленных сессий (иначе FORK_IMPOSSIBLE до следующего создания).
   */
  restore(
    saved: SavedSession[],
    resumeFactory: SessionCreateOptions['resumeFactory'],
    forkFactory?: SessionCreateOptions['forkFactory'],
  ): void {
    for (const s of saved) {
      if (this.sessions.has(s.id)) continue;
      const info: SessionInfo = {
        id: s.id, name: s.name, state: 'dead', needs: null,
        ...(s.claudeSessionId !== undefined ? { claudeSessionId: s.claudeSessionId } : {}),
        ...spawnInfo(s),
        ...(s.projectId !== undefined ? { projectId: s.projectId } : {}),
        ...(s.archived !== undefined ? { archived: s.archived } : {}),
        ...(s.parentSessionId !== undefined ? { parentSessionId: s.parentSessionId } : {}),
        ...(s.agentOf !== undefined ? { agentOf: s.agentOf } : {}),
        ...(s.movedTo !== undefined ? { movedTo: s.movedTo } : {}),
        ...(s.movedFrom !== undefined ? { movedFrom: s.movedFrom } : {}),
        // процесс, державший реплики, ушёл вместе с прежним supervisor'ом — все ждут запуска
        ...(s.queue !== undefined && s.queue.length > 0 ? { queue: s.queue.map((q) => ({ ...q, sent: false })) } : {}),
      };
      this.sessions.set(s.id, {
        info,
        seq: new SeqCounter(s.lastSeq + 1),
        engine: new SessionEngine({ factory: () => { throw new Error('движок не запущен'); }, onEvent: () => undefined }),
        runPromise: Promise.resolve(),
        opts: {
          factory: () => { throw new Error('нет фабрики'); },
          ...(resumeFactory ? { resumeFactory } : {}),
          ...(forkFactory ? { forkFactory } : {}),
        },
        idleTimer: null,
        idleSince: null,
        idleHeld: false,
        touchedAt: 0,
        wokeUnused: false,
        evicting: false,
        // нить откроется тем же рантаймом аккаунта (thread/resume по claudeSessionId), когда сессию разбудят
        runtime: this.runtimeOf(info),
        pending: new Map(),
        queueCheck: null,
        queueFinal: null,
        envStale: false,
      });
    }
  }

  /**
   * Перенос в другую среду (T-ряд): остановить процесс и архивировать с пометкой «переехала → to».
   * Работающую сессию не трогаем (busy) — ждущие аппрувы и середину хода переносить нельзя.
   */
  markMoved(sessionId: string, to: string): 'ok' | 'not-found' | 'busy' {
    const s = this.sessions.get(sessionId);
    if (!s) return 'not-found';
    if (s.info.state !== 'idle' && s.info.state !== 'dead') return 'busy';
    if (s.info.state === 'idle') {
      // хвост старого движка отсекается в onEvent; respawn не нужен — история уезжает
      void s.engine.stop().catch(() => undefined);
      this.setState(sessionId, 'dead');
    }
    s.info.archived = true;
    s.info.movedTo = to;
    // история уезжает пакетом, очередь — нет: ждущие реплики остались бы висеть у архивной записи
    if (s.info.queue !== undefined) { delete s.info.queue; this.emitQueue(sessionId, s); }
    this.persistHook?.();
    return 'ok';
  }

  /**
   * Удаление сессии с историей: останавливаем процесс, выкидываем запись реестра.
   * Работающую не трогаем (busy) — середину хода удалять нельзя. Транскрипт снимает wss.
   */
  deleteSession(sessionId: string): 'ok' | 'not-found' | 'busy' {
    const s = this.sessions.get(sessionId);
    if (!s) return 'not-found';
    if (s.info.state !== 'idle' && s.info.state !== 'dead') return 'busy';
    if (s.info.state === 'idle') void s.engine.stop().catch(() => undefined);
    // карточек нет (waiting_permission не проходит проверку выше), хвост движка отсечётся в onEvent
    this.sessions.delete(sessionId);
    // родитель мог ждать этого воркера (простой снят) — детей не осталось: его простой считается с этого момента
    this.syncParentIdle(s.info.parentSessionId);
    this.persistHook?.();
    return 'ok';
  }

  /**
   * Приём перенесённой сессии: запись реестра без процесса (первый ход поднимет через resumeFactory),
   * персист и event:session.created — как у create, но сразу dead.
   */
  importSession(
    saved: SavedSession,
    resumeFactory: SessionCreateOptions['resumeFactory'],
    forkFactory?: SessionCreateOptions['forkFactory'],
  ): SessionInfo | null {
    if (this.sessions.has(saved.id)) return null;
    this.restore([saved], resumeFactory, forkFactory);
    this.persistHook?.();
    const info = this.sessions.get(saved.id)?.info;
    if (info) this.createdHook?.(info);
    return info ?? null;
  }

  /** Форк: новая сессия с копией истории до текущего момента (SDK resume+forkSession). */
  fork(sessionId: string): string | null {
    const src = this.sessions.get(sessionId);
    if (!src || !src.opts.forkFactory || !src.info.claudeSessionId) return null;
    const claudeSessionId = src.info.claudeSessionId;
    const id = randomUUID();
    const info: SessionInfo = {
      id,
      name: `форк · ${src.info.name}`,
      state: 'creating',
      needs: null,
      ...spawnInfo(src.info),
      ...(src.info.projectId !== undefined ? { projectId: src.info.projectId } : {}),
    };
    const factory = src.opts.forkFactory(claudeSessionId, spawnInfo(info));
    this.launch(id, info, src.opts, factory);
    return id;
  }

  /**
   * Смена модели на лету (SDK setModel). Мёртвая сессия: запоминаем, применится при respawn.
   * engineModel — что отдать Claude Code (например, с [1m]); в реестре остаётся выбранная модель.
   */
  async setModel(sessionId: string, model: string, engineModel: string = model): Promise<boolean> {
    const s = this.require(sessionId);
    if (!s.engine.isRunning) {
      s.info.model = model;
      this.persistHook?.();
      return true;
    }
    const ok = await s.engine.setModel(engineModel);
    if (ok) { s.info.model = model; this.persistHook?.(); }
    return ok;
  }

  /**
   * Окно автокомпакта: Claude Code читает его только при старте процесса (applyFlagSettings не меняет — проверено
   * 23.11). Запоминаем; живой процесс между ходами гасит вызывающий (wss), следующее сообщение поднимет с новым.
   */
  setCompactWindow(sessionId: string, window: number | null): void {
    const s = this.require(sessionId);
    if (window === null) delete s.info.compactWindow; else s.info.compactWindow = window;
    this.persistHook?.();
  }

  async setPermissionMode(sessionId: string, mode: string): Promise<boolean> {
    const s = this.require(sessionId);
    if (!s.engine.isRunning) {
      s.info.permissionMode = mode;
      this.persistHook?.();
      return true;
    }
    const ok = await s.engine.setPermissionMode(mode);
    if (ok) { s.info.permissionMode = mode; this.persistHook?.(); }
    return ok;
  }

  /**
   * Усилие и ultracode на лету (SDK applyFlagSettings). effort: null — по умолчанию модели, undefined — не менять;
   * ultracode: undefined — не менять. Мёртвая сессия: запоминаем, применится при respawn.
   */
  async setFlags(sessionId: string, flags: { effort?: EffortLevel | null; ultracode?: boolean; outputTokens?: number | null }): Promise<boolean> {
    const s = this.require(sessionId);
    const effort = flags.effort === undefined ? s.info.effort : (flags.effort ?? undefined);
    const ultracode = flags.ultracode ?? s.info.ultracode === true;
    const commit = () => {
      if (effort === undefined) delete s.info.effort; else s.info.effort = effort;
      if (ultracode) s.info.ultracode = true; else delete s.info.ultracode;
      this.persistHook?.();
    };
    if (!s.engine.isRunning) {
      commit();
      return true;
    }
    // лимит ответа не храним: при respawn он заново считается из аккаунта и усилия (buildOptions)
    const ok = await s.engine.applyFlags({ effortLevel: effort ?? null, ultracode, ...(flags.outputTokens !== undefined ? { outputTokens: flags.outputTokens } : {}) });
    if (ok) commit();
    return ok;
  }

  /** Снимок контекста (кольцо правой панели). */
  async getContext(sessionId: string): Promise<unknown | null> {
    const s = this.require(sessionId);
    return s.engine.context();
  }

  /**
   * Смена аккаунта (профиля) сессии: только между ходами (idle/dead).
   * overrides — модель/режим нового аккаунта: применяются к возрождённому процессу, а не к старому.
   */
  switchProfile(
    sessionId: string,
    profile: string | undefined,
    overrides: { model?: string; permissionMode?: string; effort?: EffortLevel | null; ultracode?: boolean } = {},
  ): 'ok' | 'busy' | 'not-found' {
    const s = this.sessions.get(sessionId);
    if (!s) return 'not-found';
    if (s.info.state !== 'idle' && s.info.state !== 'dead') return 'busy';
    const changed = s.info.profile !== profile
      || (overrides.model !== undefined && overrides.model !== s.info.model)
      || (overrides.permissionMode !== undefined && overrides.permissionMode !== s.info.permissionMode)
      || (overrides.effort !== undefined && (overrides.effort ?? undefined) !== s.info.effort)
      || (overrides.ultracode !== undefined && overrides.ultracode !== (s.info.ultracode === true));
    if (!changed) return 'ok'; // тот же аккаунт с теми же настройками — процесс не перезапускаем
    // undefined — аккаунт самого supervisor'а (сессия без профиля)
    if (profile === undefined) delete s.info.profile; else s.info.profile = profile;
    if (overrides.model !== undefined) s.info.model = overrides.model;
    if (overrides.permissionMode !== undefined) s.info.permissionMode = overrides.permissionMode;
    if (overrides.effort === null) delete s.info.effort;
    else if (overrides.effort !== undefined) s.info.effort = overrides.effort;
    if (overrides.ultracode === false) delete s.info.ultracode;
    else if (overrides.ultracode === true) s.info.ultracode = true;
    this.persistHook?.();
    if (s.info.state === 'idle') {
      // живой процесс stop'аем, помечаем dead и сразу возрождаем с env нового профиля;
      // хвост старого движка отсекается в onEvent (он больше не текущий)
      void s.engine.stop().catch(() => undefined);
      this.setState(sessionId, 'dead');
      this.respawn(sessionId);
    } // dead — профиль применится при следующем запуске
    return 'ok';
  }

  /** Переименовать сессию (реестр/UI; имя claude-сессии не трогаем). */
  rename(sessionId: string, name: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.info.name = name;
    this.persistHook?.();
    return true;
  }

  /**
   * Привязать существующую сессию к проекту: после переезда проект встал позже сессии (на цели не было git).
   * Меняет только «безпроектную» сессию — у сессии с проектом путь не трогаем. Возвращает false, если не нужно.
   */
  relink(sessionId: string, cwd: string, projectId: string): boolean {
    const s = this.sessions.get(sessionId);
    if (!s || s.info.projectId !== undefined) return false;
    s.info.projectId = projectId;
    s.info.cwd = cwd;
    this.persistHook?.();
    return true;
  }

  /** Архив: сессия уезжает вниз сайдбара, из архива возвращается без потерь. Архивный воркер родителя не держит. */
  setArchived(sessionId: string, archived: boolean): boolean {
    const s = this.sessions.get(sessionId);
    if (!s) return false;
    s.info.archived = archived;
    // вернуть в строй = отменить несостоявшийся переезд (пометка «переехала → …» теряет смысл)
    if (!archived) delete s.info.movedTo;
    this.syncParentIdle(s.info.parentSessionId);
    this.persistHook?.();
    return true;
  }

  /**
   * Окружение аккаунта изменилось (ключ API, настройки авто-режима): живые процессы подняты со старым env, а новое
   * читается только при подъёме. Спокойные (между ходами, после Esc, упавшие) — под замену сразу: состояние
   * синхронно dead, так что реплика, пришедшая вслед, поднимает процесс уже с новым окружением, а не уходит в
   * останавливаемый. Занятым (ход, карточка) меняем процесс не под ногами — метка envStale: конец хода или Esc
   * остановит процесс (см. retireStale). Другие аккаунты не трогаем. Возвращает числа для ответа окну.
   */
  invalidateEnv(profile: string | undefined): { restarted: number; busy: number } {
    let restarted = 0;
    let busy = 0;
    for (const [id, s] of this.sessions) {
      if (s.info.profile !== profile || s.info.state === 'dead') continue;
      s.envStale = true;
      if (isCalm(s.info.state)) {
        restarted += 1;
        this.retireStale(id, s);
      } else {
        busy += 1;
      }
    }
    return { restarted, busy };
  }

  /** Возрождение сессии через resume (инвариант 2): dead → initializing. */
  respawn(sessionId: string): boolean {
    const entry = this.sessions.get(sessionId);
    if (!entry || (entry.info.state !== 'dead' && entry.info.state !== 'error')) return false;
    // рантайм аккаунта тот же (процесс мог умереть — open поднимет новый и сделает thread/resume); фабрика тогда не нужна
    const runtime = entry.runtime ?? this.runtimeOf(entry.info);
    entry.runtime = runtime;
    const factory = runtime
      ? entry.opts.factory
      : entry.opts.resumeFactory
        ? entry.opts.resumeFactory(sessionId, {
            ...(entry.info.claudeSessionId !== undefined ? { claudeSessionId: entry.info.claudeSessionId } : {}),
            ...spawnInfo(entry.info),
          })
        : entry.opts.factory;
    // карточки прежнего процесса к новому не относятся (прежний движок их уже погасил)
    entry.pending.clear();
    // новый процесс поднимается с окружением аккаунта на этот момент — метка «устарел» снята
    entry.envStale = false;
    entry.engine = this.makeEngine(sessionId, factory, entry.opts.permissionTimeoutMs);
    this.setState(sessionId, 'initializing');
    entry.runPromise = entry.engine.start().catch(() => { /* ENGINE_CRASH уже в потоке */ });
    return true;
  }

  /**
   * Отправка сообщения. Мёртвая — сначала возрождается. В working переводит только из «спокойных»
   * состояний: в ходе/на карточке/после interrupt сообщение встаёт в очередь CLI, а состояние ведёт поток событий.
   * Реплика, отправленная в занятой сессии, попадает и в нашу очередь (queue): окно закрывается — реплика остаётся
   * видна и не теряется со смертью процесса. clientTag — метка реплики в ленте клиента (вернётся в очереди);
   * internal — реплика не от человека (делегирование, сторож релиза), в очередь ленты не попадает, а клиентам уходит
   * кадром event:message.user { text, internal: true } — записью в ленте, не репликой «ты».
   */
  send(sessionId: string, text: string, images?: string[], opts: { clientTag?: string; internal?: boolean; release?: ReleaseNote } = {}): void {
    const s = this.require(sessionId);
    s.wokeUnused = false;
    s.touchedAt = Date.now();
    const busy = s.info.state === 'working' || s.info.state === 'waiting_permission' || s.info.state === 'waiting_input';
    // процесс ещё со старым окружением аккаунта (его сменили, пока сессия была занята): сначала под замену —
    // реплика уйдёт уже в новый процесс, ждавшие очереди — вперёд неё, как после смерти процесса
    if (s.envStale && !busy) this.retireStale(sessionId, s, false);
    if (s.info.state === 'dead' || s.info.state === 'error') {
      this.makeRoom(sessionId); // мягко: не нашлось кого погасить — всё равно будим, сообщение важнее лимита
      this.respawn(sessionId);
      // ждавшие запуска реплики уходят раньше новой — в том порядке, в котором их поставили
      this.flushQueue(sessionId, s);
    }
    s.engine.send(text, images);
    this.noteReply(sessionId, { text, ts: Date.now(), ...(images && images.length ? { images: [...images] } : {}), ...(opts.internal ? { internal: true } : {}), ...(opts.release ? { release: opts.release } : {}), ...(opts.clientTag ? { clientTag: opts.clientTag } : {}) });
    // internal-реплика — живым клиентам кадром (в ринге: догон по lastSeq её увидит); журнал хранит её записью 'u' выше
    if (opts.internal) this.emitInternal(sessionId, s, text, opts.release);
    // internal — реплика не от человека (итог воркера делегирования родителю): в очереди ленты ей не место
    if (busy && !opts.internal) {
      const tag = opts.clientTag;
      this.pushQueue(sessionId, s, {
        id: tag && !s.info.queue?.some((q) => q.id === tag) ? tag : randomUUID(),
        text, ts: Date.now(), sent: true,
        ...(images && images.length ? { images: [...images] } : {}),
      });
    }
    if (s.info.state === 'idle' || s.info.state === 'initializing') this.setState(sessionId, 'working');
  }

  /** Убрать реплику из очереди: можно только ещё не ушедшую агенту (процесс умер — реплика ждёт запуска). */
  unqueue(sessionId: string, queueId: string): 'ok' | 'sent' | 'not-found' {
    const s = this.sessions.get(sessionId);
    const q = s?.info.queue;
    if (!s || !q) return 'not-found';
    const it = q.find((x) => x.id === queueId);
    if (!it) return 'not-found';
    if (it.sent) return 'sent';
    s.info.queue = q.filter((x) => x !== it);
    if (s.info.queue.length === 0) delete s.info.queue;
    this.emitQueue(sessionId, s);
    this.persistHook?.();
    return 'ok';
  }

  /** Ответ на карточку; состояние выводится из кадра permission.result (с учётом остальных карточек). */
  respondPermission(sessionId: string, requestId: string, behavior: 'allow' | 'deny', updatedInput?: unknown, updatedPermissions?: unknown): boolean {
    const s = this.require(sessionId);
    return s.engine.respondPermission(requestId, behavior, updatedInput, updatedPermissions);
  }

  async interrupt(sessionId: string): Promise<void> {
    const s = this.require(sessionId);
    await s.engine.interrupt();
    // Stop на стыке с концом хода: сессия уже idle — это не ошибка, состояние не трогаем
    const cur = s.info.state;
    if (cur === 'working' || cur === 'waiting_permission' || cur === 'waiting_input') {
      this.setState(sessionId, 'interrupted');
    }
    // после Esc Claude Code сразу берёт следующую реплику из своей очереди и пишет это в транскрипт:
    // сверим скорее (иначе реплика «в очереди» ждёт конца хода, которого не будет — ход уже прерван)
    this.scheduleQueueCheck(sessionId);
  }

  /**
   * Разбудить заранее (окно открыло сессию, начали печатать): остывшую — процесс с resume без хода, к отправке он
   * уже поднят; живую — продлить простой. limit — живых уже maxLive и гасить некого (все заняты) или мало памяти:
   * проснётся сообщением, как раньше.
   */
  wake(sessionId: string): 'woken' | 'alive' | 'limit' {
    const s = this.require(sessionId);
    s.touchedAt = Date.now();
    const st = s.info.state;
    if (st !== 'dead' && st !== 'error') {
      if (st === 'idle') this.armIdle(sessionId, s);
      return 'alive';
    }
    if (this.live.freeMem() < this.live.minFreeBytes) return 'limit';
    if (!this.makeRoom(sessionId)) return 'limit';
    s.wokeUnused = true;
    this.respawn(sessionId);
    return 'woken';
  }

  /** Лимит живых процессов (Infinity — без лимита). */
  get maxLive(): number {
    return this.live.maxLive;
  }

  /**
   * Сколько процессов claude живо (всё, кроме остывших и упавших). Сессии на рантайме (Codex: процесс один на
   * аккаунт) не считаются — у рантаймов свой лимит, один на аккаунт (H1.2).
   */
  liveCount(): number {
    let n = 0;
    for (const e of this.sessions.values()) {
      if (e.runtime) continue;
      if (e.info.state !== 'dead' && e.info.state !== 'error' && !e.evicting) n++;
    }
    return n;
  }

  /**
   * Место под ещё один процесс: живых ≥ maxLive — гасим давно не тронутые простаивающие (кроме самой сессии).
   * false — гасить некого (живые заняты ходом/карточкой). Родитель с живыми детьми не кандидат (24.12): его процесс
   * держит итог воркера тёплым, как и простой его не гасит (armIdle).
   */
  private makeRoom(exceptId: string): boolean {
    let live = this.liveCount();
    if (live < this.live.maxLive) return true;
    // рантаймные тоже мимо: их гашение слота процесса claude не освобождает
    const idle = [...this.sessions.entries()]
      .filter(([id, e]) => id !== exceptId && e.info.state === 'idle' && !e.evicting && !e.runtime && !this.hasLiveChildren(id))
      .sort((a, b) => a[1].touchedAt - b[1].touchedAt);
    for (const [id, e] of idle) {
      if (live < this.live.maxLive) break;
      e.evicting = true;
      void this.stop(id).catch(() => undefined).finally(() => { e.evicting = false; });
      live--;
    }
    return live < this.live.maxLive;
  }

  async stop(sessionId: string): Promise<void> {
    const s = this.require(sessionId);
    const engine = s.engine;
    await engine.stop();
    // за время остановки сессию могли уже возродить новым сообщением — тогда новый движок не трогаем
    if (s.engine === engine) {
      this.revertQueue(sessionId, s);
      this.setState(sessionId, 'dead');
    }
  }

  // ─── внутреннее ──────────────────────────────────────────────────────────

  /** Зарегистрировать сессию и запустить её первый движок. */
  private launch(id: string, info: SessionInfo, opts: SessionCreateOptions, factory: EngineFactory): void {
    const entry: Entry = {
      info, seq: new SeqCounter(), engine: null as unknown as SessionEngine,
      runPromise: Promise.resolve(), opts, idleTimer: null, idleSince: null, idleHeld: false, touchedAt: Date.now(), wokeUnused: false, evicting: false, pending: new Map(),
      queueCheck: null, queueFinal: null, envStale: false,
      runtime: opts.runtime ?? this.runtimeOf(info),
    };
    // в реестре до движка: makeEngine берёт из записи рантайм и параметры сессии
    this.sessions.set(id, entry);
    entry.engine = this.makeEngine(id, factory, opts.permissionTimeoutMs);
    this.createdHook?.({ ...info });
    this.setState(id, 'initializing');
    entry.runPromise = entry.engine.start().catch(() => { /* ENGINE_CRASH уже в потоке */ });
  }

  /** Рантайм аккаунта сессии по её харнесу и профилю (восстановленные после рестарта); не у кого — null. */
  private runtimeOf(info: Pick<SessionInfo, 'harness' | 'profile'>): HarnessRuntime | null {
    if (info.harness === undefined || !this.runtimeFor) return null;
    return this.runtimeFor(info.harness, info.profile) ?? null;
  }

  /** Движок, чьи события идут в поток сессии только пока он текущий (после respawn старый — немой). */
  private makeEngine(sessionId: string, factory: EngineFactory, permissionTimeoutMs: number | undefined): SessionEngine {
    const cur = this.sessions.get(sessionId);
    const runtime = cur?.runtime ?? null;
    // рантайм открывает нить с параметрами сессии: аккаунт (какой процесс), cwd, модель; родной id — возобновление
    const spawn = cur ? { ...spawnInfo(cur.info), ...(cur.info.claudeSessionId !== undefined ? { claudeSessionId: cur.info.claudeSessionId } : {}) } : {};
    let engine!: SessionEngine;
    const common = {
      ...(permissionTimeoutMs !== undefined ? { permissionTimeoutMs } : {}),
      onThinking: (signature: string, text: string) => this.thinkingSink?.(signature, text),
      onRateLimit: (info: unknown) => this.rateLimitSink?.(this.sessions.get(sessionId)?.info.profile, info),
      // процесс поднялся: «запускается» → «готова» сразу, не дожидаясь system/init (его CLI шлёт только с первым ходом)
      onReady: () => {
        const cur = this.sessions.get(sessionId);
        if (!cur || cur.engine !== engine) return;
        if (cur.info.state === 'initializing') this.setState(sessionId, 'idle');
        // будили без сообщения (открыли сессию), а реплики ждут запуска со смерти прошлого процесса — уходят агенту, ход начинается
        if (cur.info.state === 'idle' && this.flushQueue(sessionId, cur) > 0) this.setState(sessionId, 'working');
      },
      onEvent: (draft: EventDraft) => {
        const cur = this.sessions.get(sessionId);
        if (!cur || cur.engine !== engine) return; // хвост заменённого процесса (смена профиля/respawn)
        this.dispatch(sessionId, cur, draft);
      },
    };
    engine = runtime
      // сессия рантайма: нить открывает он, фабрика не нужна
      ? new SessionEngine({ ...common, runtime, spawn })
      : new SessionEngine({ ...common, factory });
    return engine;
  }

  private dispatch(sessionId: string, entry: Entry, draft: EventDraft): void {
    // вывод состояния из семантики события; конфликт перехода не должен ронять кадр
    try {
      this.deriveState(sessionId, draft);
    } catch (err) {
      this.broadcast({
        v: PROTOCOL_VERSION, ts: Date.now(), sessionId, seq: entry.seq.take(),
        type: 'event:error', code: 'STATE_TRANSITION', message: String(err).slice(0, 300),
      });
    }

    // схему проверяем ДО выдачи seq: отвергнутый кадр не должен оставлять дыру (инвариант 1)
    // паспорту сессии — харнес из реестра (движок его не знает); у Claude-сессий без поля кадр прежний
    const candidate = {
      v: PROTOCOL_VERSION, ts: Date.now(), sessionId, seq: 0, ...draft,
      ...(draft.type === 'event:session.init' && entry.info.harness !== undefined ? { harness: entry.info.harness } : {}),
    };
    const parsed = EventSchema.safeParse(candidate);
    if (!parsed.success) {
      const errFrame = {
        v: PROTOCOL_VERSION, ts: Date.now(), sessionId,
        seq: entry.seq.take(),
        type: 'event:error', code: 'FRAME_SCHEMA',
        message: `кадр не прошёл схему: ${draft.type}: ${parsed.error.message.slice(0, 300)}`,
      } satisfies Event;
      this.broadcast(errFrame);
      this.persistHook?.();
      return;
    }
    const frame = { ...parsed.data, seq: entry.seq.take() } as Event;
    if (frame.type === 'event:permission.request') entry.pending.set(frame.requestId, frame);
    this.broadcast(frame);
    this.persistHook?.();
    // шаг хода прошёл (сообщение агента, результат инструмента, конец хода, новый ход): агент мог взять реплики из
    // очереди — сверяемся с транскриптом (читается только новое с прошлого прохода); потоки дельт/терминала/браузера — мимо
    if (draft.type !== 'event:stream.delta' && draft.type !== 'event:term.output' && draft.type !== 'event:rb.frame') this.scheduleQueueCheck(sessionId);
    if (draft.type === 'event:turn.result') {
      if (entry.queueFinal) clearTimeout(entry.queueFinal);
      entry.queueFinal = setTimeout(() => {
        entry.queueFinal = null;
        if (this.sessions.get(sessionId) === entry) this.confirmQueue(sessionId, entry, true);
      }, 2500);
    }
  }

  private deriveState(sessionId: string, draft: EventDraft): void {
    const s = this.sessions.get(sessionId);
    switch (draft.type) {
      case 'event:session.init': {
        if (s && draft.claudeSessionId) s.info.claudeSessionId = draft.claudeSessionId;
        // init приходит лениво — нередко уже после нашего send (ход идёт): idle только из initializing
        if (this.curState(sessionId) === 'initializing') this.setState(sessionId, 'idle');
        return;
      }
      case 'event:message.assistant':
      case 'event:stream.delta':
        // ход мог стартовать не от нашего send (resume, автоход) — активность ассистента = working
        if (this.curState(sessionId) === 'idle') this.setState(sessionId, 'working');
        return;
      case 'event:permission.request':
        this.setState(sessionId, 'waiting_permission', needsOf(draft));
        return;
      case 'event:permission.result': {
        s?.pending.delete(draft.requestId);
        if (this.curState(sessionId) !== 'waiting_permission') return;
        // параллельные карточки: пока висит хоть одна — ждём её, needs — по оставшейся
        const next = s ? [...s.pending.values()][0] : undefined;
        if (next) this.setState(sessionId, 'waiting_permission', needsOf(next));
        else this.setState(sessionId, 'working');
        return;
      }
      case 'event:context.compact':
        // /compact пришёл сообщением: ход формально кончился (result), а сжатие идёт до минуты — сессия занята,
        // как в ходу: строка активности и очередь работают, простой не тикает
        if (draft.phase === 'start' && this.curState(sessionId) === 'idle') this.setState(sessionId, 'working');
        return;
      case 'event:turn.result':
        this.setState(sessionId, 'idle');
        return;
      case 'event:error':
        if (draft.code === 'ENGINE_EXIT' || draft.code === 'ENGINE_CRASH') {
          if (s) this.revertQueue(sessionId, s); // процесс ушёл: отданные ему реплики снова ждут запуска
          this.setState(sessionId, 'dead');
        }
        return;
      default:
        return;
    }
  }

  private curState(sessionId: string): SessionState | undefined {
    return this.sessions.get(sessionId)?.info.state;
  }

  private setState(sessionId: string, to: SessionState, needs?: string): void {
    const s = this.sessions.get(sessionId);
    if (!s) return;
    const from = s.info.state;
    if (from === to && needs === undefined) return;
    if (from === to && needs === s.info.needs) return; // ничего не поменялось — кадр не нужен
    if (from !== to) assertTransition(from, to);
    s.info.state = to;
    if (needs !== undefined) s.info.needs = needs;
    if (to !== 'waiting_permission' && to !== 'waiting_input' && needs === undefined) s.info.needs = null;

    s.touchedAt = Date.now();
    // idle-reaping: простаивающую живую сессию останавливаем — сообщение поднимет через resume
    s.idleSince = to === 'idle' ? s.touchedAt : null;
    if (to !== 'idle') s.idleHeld = false;
    if (to === 'idle') this.armIdle(sessionId, s);
    else if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    // это воркер делегирования (завёлся, закончил, упал, проснулся): простой его родителя пересматривается (syncParentIdle)
    this.syncParentIdle(s.info.parentSessionId);

    this.broadcast({
      v: PROTOCOL_VERSION, ts: Date.now(), sessionId, seq: s.seq.take(),
      type: 'event:session.state', state: to,
      ...(s.info.needs !== null ? { needs: s.info.needs } : {}),
    });
    // seq ушёл вперёд — персист (коалесцируется на стороне supervisor'а)
    this.persistHook?.();
    // окружение аккаунта сменили, пока сессия была занята: первый спокойный момент — процесс под замену
    // (конец хода, Esc, готовность после подъёма); реплика, пришедшая следом, поднимёт уже новый процесс
    if (s.envStale && isCalm(to)) this.retireStale(sessionId, s);
  }

  /**
   * Процесс со старым окружением аккаунта остановить (см. invalidateEnv). Состояние сразу dead: очередь
   * возвращается в «ждёт запуска», таймер простоя снят. Очередь не пуста — сессия поднимается тут же, onReady
   * разошлёт ждавшие (взятые старым процессом сверяются с транскриптом и не повторяются). respawn=false —
   * вызывающий поднимет сам и разошлёт очередь раньше своей реплики (send).
   */
  private retireStale(sessionId: string, s: Entry, respawn = true): void {
    if (!s.envStale) return;
    s.envStale = false;
    if (s.engine.isRunning) void s.engine.stop().catch(() => undefined);
    this.revertQueue(sessionId, s);
    this.setState(sessionId, 'dead');
    if (respawn && s.info.queue?.length) this.respawn(sessionId);
  }

  /**
   * Таймер простоя: обычный idleTimeoutMs; разбуженной заранее без хода — короче (wakeIdleMs). Отсчёт — от момента,
   * когда сессия успокоилась (idleSince): настройка на ходу (setIdleTimeout) перевооружает уже идущие таймеры, и
   * перестоявшая с новым коротким пределом гасится сразу, а не получает ещё один полный срок.
   *
   * Родитель с живыми детьми (воркеры делегирования) по простою не гасится (владелец 24.12: «родитель не спит, пока
   * есть дети»): процесс остаётся тёплым, чтобы итог воркера обработался сразу, а не после подъёма. Таймер снят
   * (idleHeld); когда последний ребёнок закончит — простой считается с того момента (syncParentIdle).
   */
  private armIdle(sessionId: string, s: Entry): void {
    if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    if (this.idleTimeoutMs <= 0 || !s.engine.isRunning) return;
    if (this.hasLiveChildren(sessionId)) { this.holdIdle(s); return; }
    s.idleHeld = false;
    const full = s.wokeUnused ? Math.min(this.idleTimeoutMs, this.live.wakeIdleMs) : this.idleTimeoutMs;
    const elapsed = s.idleSince === null ? 0 : Math.max(0, Date.now() - s.idleSince);
    const ms = full - elapsed;
    if (ms <= 0) { void this.stop(sessionId).catch(() => undefined); return; }
    s.idleTimer = setTimeout(() => {
      s.idleTimer = null;
      if (this.sessions.get(sessionId)?.info.state !== 'idle') return;
      // страховка: дети появились, а таймер уже тикал (мимо syncParentIdle) — гасить нельзя, держим
      if (this.hasLiveChildren(sessionId)) { this.holdIdle(s); return; }
      void this.stop(sessionId).catch(() => undefined);
    }, ms);
  }

  // ─── родитель и дети делегирования (24.12: «родитель не спит, пока есть дети») ───

  /** Есть ли у сессии живые дети — воркеры с parentSessionId === id, чей процесс есть (не dead/error, не в архиве). */
  private hasLiveChildren(sessionId: string): boolean {
    for (const e of this.sessions.values()) {
      if (e.info.parentSessionId === sessionId && !e.info.archived && e.info.state !== 'dead' && e.info.state !== 'error') return true;
    }
    return false;
  }

  /** Таймер простоя снять: у сессии живые дети, по простою её не гасим. */
  private holdIdle(s: Entry): void {
    if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    s.idleHeld = true;
  }

  /**
   * Дети родителя изменились (воркер заведён, закончил, упал, удалён, ушёл в архив). Спокойный родитель с живыми детьми
   * не гасится — таймер снят (и уже тикавший тоже: воркер заведён у простаивающего родителя). Последнего ребёнка не
   * стало — простой родителя считается с этого момента, а не с того, когда он сам успокоился (иначе гасился бы сразу,
   * уже перестояв). Занятого родителя не касается: его простой начнёт armIdle в конце хода.
   */
  private syncParentIdle(parentId: string | undefined): void {
    if (parentId === undefined) return;
    const p = this.sessions.get(parentId);
    if (!p || p.info.state !== 'idle') return;
    if (this.hasLiveChildren(parentId)) { this.holdIdle(p); return; }
    if (!p.idleHeld) return;
    p.idleHeld = false;
    p.idleSince = Date.now();
    this.armIdle(parentId, p);
  }

  private broadcast(e: Event): void {
    for (const fn of this.subscribers) fn(e);
  }

  // ─── очередь реплик ───────────────────────────────────────────────────────

  private pushQueue(sessionId: string, s: Entry, item: QueuedMessage): void {
    s.info.queue = [...(s.info.queue ?? []), item];
    this.emitQueue(sessionId, s);
    this.persistHook?.();
  }

  private emitQueue(sessionId: string, s: Entry): void {
    this.broadcast({
      v: PROTOCOL_VERSION, ts: Date.now(), sessionId, seq: s.seq.take(),
      type: 'event:session.queue', queue: s.info.queue ?? [],
    });
  }

  /**
   * Реплики, ждавшие запуска процесса (sent=false — процесс умер, пока агент их не взял), — агенту, в порядке очереди.
   * Движок принимает их и до initialize (кладёт во вход SDK). Возвращает число ушедших.
   */
  private flushQueue(sessionId: string, s: Entry): number {
    const waiting = (s.info.queue ?? []).filter((q) => !q.sent);
    if (waiting.length === 0) return 0;
    // процесс умер, но агент мог успеть взять реплику (транскрипт знает) — повторять её не нужно
    const rest = this.dropTaken(sessionId, s, waiting);
    if (rest.length === 0) return 0;
    for (const q of rest) {
      s.engine.send(q.text, q.images);
      q.sent = true;
      this.noteReply(sessionId, { text: q.text, ts: q.ts, ...(q.images && q.images.length ? { images: [...q.images] } : {}), clientTag: q.id });
    }
    this.emitQueue(sessionId, s);
    this.persistHook?.();
    return rest.length;
  }

  /** Реплика ушла агенту — журнал ленты (userReplySink); сброшенный хук не мешает отправке. */
  private noteReply(sessionId: string, reply: UserReply): void {
    if (!this.userReplySink) return;
    try {
      this.userReplySink(sessionId, reply);
    } catch (err) {
      console.error(`[feed] реплика не записана в журнал (${String((err as Error)?.message ?? err).slice(0, 200)})`);
    }
  }

  /**
   * internal-реплика (итог воркера, сторожа релиза) — клиентам кадром event:message.user с text/internal (без toolUseId):
   * иначе окно, не отправлявшее её само, узнало бы о ней только по ресинку. Seq — как у всякого кадра сессии (догон по
   * lastSeq из ринга её видит); в журнал ленты кадр не идёт — там уже есть запись 'u' (journaled его отсекает).
   */
  private emitInternal(sessionId: string, s: Entry, text: string, release: ReleaseNote | undefined): void {
    const parsed = EventSchema.safeParse({
      v: PROTOCOL_VERSION, ts: Date.now(), sessionId, seq: 0, type: 'event:message.user',
      text, internal: true, ...(release !== undefined ? { release } : {}),
    });
    if (!parsed.success) return; // кадр сверх лимита схемы — реплика агенту всё равно ушла
    this.broadcast({ ...parsed.data, seq: s.seq.take() } as Event);
    this.persistHook?.();
  }

  /** Убирает из очереди те из candidates, что агент уже взял (сверка с транскриптом); возвращает оставшиеся. */
  private dropTaken(sessionId: string, s: Entry, candidates: QueuedMessage[]): QueuedMessage[] {
    if (!this.queueTakenProbe || !s.info.claudeSessionId || !s.info.queue) return candidates;
    // полный проход: реплика могла быть взята час назад, задолго до конца файла (обычная сверка читает только новое)
    const taken = this.queueTakenProbe(sessionId, Math.min(...candidates.map((q) => q.ts)) - 2000, true);
    const used = new Set<number>();
    const gone = new Set(candidates.filter((q) => takenHas(q, taken, used)));
    if (gone.size === 0) return candidates;
    s.info.queue = s.info.queue.filter((q) => !gone.has(q));
    if (s.info.queue.length === 0) delete s.info.queue;
    this.emitQueue(sessionId, s);
    this.persistHook?.();
    return candidates.filter((q) => !gone.has(q));
  }

  /**
   * После restore: реплики, ждавшие запуска в прошлой жизни supervisor'а, агент мог взять до смерти процесса.
   * Полная сверка с транскриптом убирает взятые сразу при старте — лента не показывает их «ждущими» (hello уходит
   * уже с чистой очередью) и они не повторяются при первом сообщении. Возвращает число убранных.
   */
  pruneTakenQueues(): number {
    let dropped = 0;
    for (const [id, s] of this.sessions) {
      const waiting = (s.info.queue ?? []).filter((q) => !q.sent);
      if (waiting.length === 0) continue;
      dropped += waiting.length - this.dropTaken(id, s, waiting).length;
    }
    return dropped;
  }

  /** Процесс умер: отданные ему, но не взятые реплики снова ждут запуска (убрать — можно). */
  private revertQueue(sessionId: string, s: Entry): void {
    if (!s.info.queue?.some((q) => q.sent)) return;
    for (const q of s.info.queue) q.sent = false;
    this.emitQueue(sessionId, s);
    this.persistHook?.();
  }

  /**
   * Сверка с транскриптом с задержкой: Claude Code пишет взятую реплику в jsonl сразу, как берёт (после результата
   * инструмента — до следующего запроса; после конца хода — перед новым ходом), а эха реплики в потоке SDK нет.
   */
  private scheduleQueueCheck(sessionId: string, delayMs = 300): void {
    const s = this.sessions.get(sessionId);
    if (!s?.info.queue?.length) return;
    if (s.queueCheck) clearTimeout(s.queueCheck);
    s.queueCheck = setTimeout(() => {
      s.queueCheck = null;
      const cur = this.sessions.get(sessionId);
      if (cur) this.confirmQueue(sessionId, cur);
    }, delayMs);
  }

  private confirmQueue(sessionId: string, s: Entry, atTurnEnd = false): void {
    const queue = s.info.queue;
    if (!queue?.length) return;
    const turnOver = s.info.state === 'idle' || s.info.state === 'interrupted';
    // без транскрипта (папки не знает / id сессии ещё нет) остаётся конец хода: Claude Code забирает свою очередь,
    // когда ход кончился — репликами, отданными до результата, новая очередь не владеет
    if (!this.queueTakenProbe || !s.info.claudeSessionId) {
      if (turnOver) {
        delete s.info.queue;
        this.emitQueue(sessionId, s);
        this.persistHook?.();
      }
      return;
    }
    const from = Math.min(...queue.map((q) => q.ts)) - 2000;
    const taken = this.queueTakenProbe(sessionId, from);
    if (taken.length === 0 && atTurnEnd && turnOver) {
      // ход кончился, транскрипт молчит (нет файла, нет прав, другая схема записи): Claude Code к этому моменту
      // забрал свою очередь — держать реплики «в очереди» дальше значит повторить их после смерти процесса
      delete s.info.queue;
      this.emitQueue(sessionId, s);
      this.persistHook?.();
      return;
    }
    const used = new Set<number>();
    const rest = queue.filter((q) => !takenHas(q, taken, used));
    if (rest.length === queue.length) return; // ничего нового не взято — проверим на следующем шаге
    if (rest.length > 0) s.info.queue = rest; else delete s.info.queue;
    this.emitQueue(sessionId, s);
    this.persistHook?.();
  }

  private require(sessionId: string): Entry {
    const s = this.sessions.get(sessionId);
    if (!s) throw new Error(`SESSION_NOT_FOUND: ${sessionId}`);
    return s;
  }
}
