// Пул тёплых процессов Claude Code (этап 3.5, ЭП-6 — паритет с бетой, supervisor/src/pool.ts): SDK prewarm/SpareProcess.
// Держим N прогретых процессов на аккаунт; новая сессия забирает тёплый (claim) — init мгновенный, без старта процесса
// (замер 21.12 на полигоне разработки: холодный init ~330–370 мс, тёплый после claim ~85–95 мс; на VPS холодный — секунды).
//
// Что фиксируется на prewarm (процесс читает на старте) — то же, что холодный путь (claudeLaunch → sdkOptions): окружение
// аккаунта, инструменты (TASK_TOOLS, нативные субагенты спрятаны), режим размышлений, оверлей запуска (чужой settings.json
// общей папки — файлом `pool-<профиль>`), путь к CLI, флаги стрима. canUseTool спэра — переходник: привязывается к хукам
// движка той сессии, что забрала слот (bind в момент claim). Что задаёт claim — параметры сессии: cwd, модель, режим
// разрешений, оверлей настроек (усилие, ultracode, лимит ответа), как у холодного пути (buildOptions беты).
//
// Холодно стартуют (как в бете): возобновление (claim не умеет resume — wake/respawn с claudeSessionId), сессия с окном
// компакта (своим или аккаунта: Claude Code берёт его только при старте процесса), родитель с делегированием (in-process
// MCP фиксируется на prewarm, claim его не переустанавливает), воркер без ветки (read-only — контракт холодной фабрики),
// bypassPermissions (нужен allowDangerouslySkipPermissions на prewarm).
//
// Отказ claim (нет папки, настройки проекта задают env/модель, режим не берётся, спэр умер): SDK велит стартовать query() —
// сессия стартует холодной фабрикой, реплики не теряются: врата (AsyncQueue) открываются процессу только после принятого
// claim, поэтому холодная фабрика получает вход движка нетронутым.
//
// liveLimits (будим заранее — держим в узде; перенос минимума из беты): свободно меньше PERIMETER_POOL_MIN_FREE_MB — не греем
// (повтор через 30 с; сессии тем временем стартуют холодно). Лимит живых процессов при wake (maxLive, makeRoom) — не перенесён:
// в v2 теплота по памяти (warmth.ts), а не по таймеру.

import {
  AsyncQueue, flagSettings, prewarm, sdkOptions, toSdkPermission,
  type EngineHooks, type Options, type QueryLike, type SdkMsg, type SdkSessionOptions, type SdkUserInput, type SpareProcess,
} from '@perimeter/engine';
import type { EffortLevel, PoolStats } from '@perimeter/protocol';
import type { EngineQueryFactory, LaunchExtras, SessionSeed } from './driver.js';
import type { ProfileEnvs } from './profiles.js';

/** Тёплый слот: процесс + привязка хуков движка, который его заберёт. */
export interface PoolSlot {
  readonly spare: SpareProcess;
  bind(hooks: EngineHooks): void;
}

/** Параметры claim (половина опций SDK, известная сессии): как ClaimOptions SDK, в наших словах. */
export interface ClaimParams {
  cwd?: string;
  model?: string;
  permissionMode?: string;
  /** усилие — оверлеем настроек при claim (ClaimOptions.settings, как applyFlagSettings) */
  effort?: EffortLevel;
  ultracode?: boolean;
  /** false — слово «ultracode» не срабатывает (аккаунту запрещено) */
  ultracodeKeyword?: boolean;
  /** лимит ответа (env-оверлеем); null — по умолчанию Claude Code */
  outputTokens?: number | null;
}

/** Оверлей настроек для claim: усилие + флаги ultracode/лимит ответа; пусто — без оверлея (claim без лишнего круга). */
export function claimSettings(p: ClaimParams): Record<string, unknown> | undefined {
  const out: Record<string, unknown> = {
    ...(p.effort !== undefined ? { effortLevel: p.effort } : {}),
    ...(flagSettings(p) ?? {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Query, который ничего не выдаёт: закрыли сессию, пока claim был в полёте. */
const endedQuery = (): QueryLike => ({
  [Symbol.asyncIterator]() { return { next: async () => ({ value: undefined, done: true as const }) }; },
  interrupt: async () => undefined,
});

/**
 * Фабрика сессии на тёплом слоте: первый же запрос (initialize, next, стоп) отправляет claim; реплики движка уходят
 * процессу через врата только после того, как claim принят. Отказ (кроме option_not_applied: модель не принята, но сессия
 * идёт) — холодная фабрика cold() (зовётся только тогда) получает вход нетронутым. cold нет — отказ прокидывается
 * (движок: ENGINE_CRASH, следующее сообщение возродит холодно).
 */
export function spareClaimFactory(slot: PoolSlot, claimOpts: ClaimParams, cold?: () => EngineQueryFactory, log?: (line: string) => void): EngineQueryFactory {
  return (input, hooks) => {
    // карточки разрешений спэра отныне идут в движок этой сессии
    slot.bind(hooks);
    const gate = new AsyncQueue<SdkUserInput>();
    let claimed: ReturnType<SpareProcess['claim']> | null = null;
    let picked: Promise<QueryLike> | null = null;
    let iterator: AsyncIterator<SdkMsg> | null = null;
    let closed = false;
    let closedDone!: () => void;
    const closedP = new Promise<void>((r) => { closedDone = r; });
    const open = (): void => {
      void (async () => {
        for await (const x of input) {
          if (closed) return;
          gate.push(x);
        }
        gate.close();
      })().catch(() => gate.close());
    };
    const claim = (): ReturnType<SpareProcess['claim']> => claimed ??= slot.spare.claim({
      prompt: gate.iterator() as never, // вход движка — стриминговый prompt SDK
      options: {
        cwd: claimOpts.cwd ?? process.cwd(),
        ...(claimOpts.model !== undefined ? { model: claimOpts.model } : {}),
        ...(claimOpts.permissionMode !== undefined ? { permissionMode: claimOpts.permissionMode as SdkSessionOptions['permissionMode'] } : {}),
        ...(claimSettings(claimOpts) !== undefined ? { settings: claimSettings(claimOpts) as never } : {}),
      },
    });
    const pick = (): Promise<QueryLike> => picked ??= Promise.race([
      (async (): Promise<QueryLike> => {
        const q = claim();
        try {
          // процесс умер, пока отвечал на claim (нас закрыли) — то же, что отказ: не ждём claimed вечно
          await Promise.race([slot.spare.claimed, slot.spare.exited.then(() => { throw new Error('spare_exited'); })]);
        } catch (err) {
          const msg = String((err as Error)?.message ?? err);
          // закрыли сессию, пока claim был в полёте: процесс уже погашен close() — ничего не поднимаем
          if (closed) return endedQuery();
          if (msg.startsWith('option_not_applied')) {
            log?.(`[pool] claim: опция не применена (${msg.slice(0, 160)}) — сессия идёт`);
          } else {
            try { slot.spare.close(); } catch { /* уже вышел */ } // отпускает колбэки спэра в этом процессе сразу
            if (!cold) throw err;
            log?.(`[pool] claim отклонён (${msg.slice(0, 160)}) — сессия стартует холодно`);
            gate.close(); // процесс спэра выйдет сам
            return cold()(input, hooks); // вход движка не тронут: врата не открывались
          }
        }
        if (closed) { try { q.close(); } catch { /* уже */ } return endedQuery(); }
        open();
        return q as unknown as QueryLike;
      })(),
      // стоп во время claim: ждущие (next, initialize) развязываются сразу — конец потока, как у закрытого query
      closedP.then(() => endedQuery()),
    ]);
    const iter = async (): Promise<AsyncIterator<SdkMsg>> => iterator ??= (await pick())[Symbol.asyncIterator]();
    return {
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<IteratorResult<SdkMsg>> => (await iter()).next(),
          return: async (value?: unknown): Promise<IteratorResult<SdkMsg>> => (await (await iter()).return?.(value)) ?? { value, done: true },
          throw: async (e?: unknown): Promise<IteratorResult<SdkMsg>> => { const it = await iter(); if (it.throw) return it.throw(e); throw e; },
        };
      },
      interrupt: async () => { await (await pick()).interrupt(); },
      setModel: async (m: string) => { await (await pick()).setModel?.(m); },
      setPermissionMode: async (m: string) => { await (await pick()).setPermissionMode?.(m); },
      getContextUsage: async (d) => (await pick()).getContextUsage?.(d),
      applyFlagSettings: async (s) => { await (await pick()).applyFlagSettings?.(s); },
      initializationResult: async () => (await pick()).initializationResult?.(),
      // остановка сессии (простой, стоп, смена профиля) обязана гасить процесс — иначе он живёт сиротой
      close: async () => {
        closed = true;
        closedDone();
        gate.close();
        try { claimed?.close(); } catch { /* уже вышел */ }
        try { slot.spare.close(); } catch { /* уже вышел */ }
      },
    };
  };
}

export interface PrewarmPoolExtra {
  /** дефолты claim, когда сессия их не задала (как у холодного пути: модель/режим/cwd) */
  defaults?: ClaimParams;
  /** подмена prewarm (тесты) */
  prewarmFn?: (params: { options: Options }) => Promise<SpareProcess>;
  /** свободная память и порог: меньше порога — не греем, повтор через retryMs (liveLimits: будим заранее — держим в узде) */
  freeMem?: () => number;
  minFreeBytes?: number;
  /** пауза перед повтором, когда не грели из-за памяти (по умолчанию 30 с) */
  retryMs?: number;
  /** кем называется в журнале (профиль аккаунта) */
  name?: string;
  log?: (line: string) => void;
}

const MB = 1024 * 1024;

/** Пул одного аккаунта: N тёплых слотов, prewarm в фоне, take() при создании сессии. */
export class PrewarmPool {
  private slots: PoolSlot[] = [];
  private warming = 0;
  private stopped = false;
  private refill: NodeJS.Timeout | null = null;
  private readonly listeners = new Set<() => void>();
  private readonly defaults: ClaimParams;
  private readonly prewarmFn: (params: { options: Options }) => Promise<SpareProcess>;
  private readonly name: string;
  private readonly log: (line: string) => void;

  constructor(private readonly size: number, private readonly baseOptions: Options = {}, private readonly extra: PrewarmPoolExtra = {}) {
    this.defaults = extra.defaults ?? {};
    this.prewarmFn = extra.prewarmFn ?? ((p) => prewarm(p));
    this.name = extra.name ?? 'аккаунт';
    this.log = extra.log ?? (() => {});
  }

  get warm(): number { return this.slots.length; }
  get target(): number { return this.size; }

  /** Наблюдатель: warm/target изменились (хост говорит хабу). Отписка — возвращённая функция. */
  watch(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }

  private changed(): void { for (const fn of [...this.listeners]) { try { fn(); } catch { /* наблюдатель — фон */ } } }

  /** Подогреть до целевого размера (памяти мало — выходим и пробуем позже). */
  async fill(): Promise<void> {
    while (!this.stopped && this.slots.length + this.warming < this.size) {
      const free = this.extra.freeMem?.();
      if (free !== undefined && this.extra.minFreeBytes !== undefined && free < this.extra.minFreeBytes) {
        this.log(`[pool] ${this.name}: свободной памяти мало (${Math.round(free / MB)} МБ < ${Math.round(this.extra.minFreeBytes / MB)}) — пока не грею`);
        this.armRefill();
        return;
      }
      this.warming++;
      try {
        const slot = await this.prewarmSlot();
        if (this.stopped) {
          // пул остановили, пока грели — процесс не нужен
          try { slot.spare.close(); } catch { /* уже вышел */ }
          return;
        }
        this.slots.push(slot);
        this.log(`[pool] ${this.name}: тёплый процесс готов · тёплых ${this.slots.length}/${this.size}`);
        this.changed();
        void slot.spare.exited.then(() => {
          const parked = this.slots.includes(slot);
          this.slots = this.slots.filter((s) => s !== slot);
          // умер запаркованный — восполнить; забранный уже восполнен в take()
          if (parked) {
            this.log(`[pool] ${this.name}: тёплый процесс умер — заменяю`);
            this.changed();
            if (!this.stopped) void this.fill();
          }
        }, () => undefined);
      } catch (err) {
        // prewarm недоступен (старый CLI, нет бинаря) — выходим, без горячего цикла респавна; следующая попытка — при следующем take()
        this.log(`[pool] ${this.name}: prewarm недоступен (${String((err as Error)?.message ?? err).slice(0, 160)}) — новые сессии стартуют холодно`);
        return;
      } finally {
        this.warming--;
      }
    }
  }

  /** Тёплая фабрика для новой сессии; null — пул пуст (холодный spawn). Сразу дозаправляет пул. */
  take(sess: ClaimParams, cold?: () => EngineQueryFactory): EngineQueryFactory | null {
    const slot = this.slots.shift();
    if (!slot) {
      if (!this.stopped) void this.fill();
      return null;
    }
    this.changed();
    if (!this.stopped) void this.fill();
    const cwd = sess.cwd ?? this.defaults.cwd;
    const model = sess.model ?? this.defaults.model;
    const permissionMode = sess.permissionMode ?? this.defaults.permissionMode;
    return spareClaimFactory(slot, {
      ...(cwd !== undefined ? { cwd } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(sess.effort !== undefined ? { effort: sess.effort } : {}),
      ...(sess.ultracode !== undefined ? { ultracode: sess.ultracode } : {}),
      ...(sess.ultracodeKeyword !== undefined ? { ultracodeKeyword: sess.ultracodeKeyword } : {}),
      ...(sess.outputTokens !== undefined ? { outputTokens: sess.outputTokens } : {}),
    }, cold, this.log);
  }

  stop(): void {
    this.stopped = true;
    if (this.refill) { clearTimeout(this.refill); this.refill = null; }
    for (const s of this.slots) { try { s.spare.close(); } catch { /* уже вышел */ } }
    this.slots = [];
    this.changed();
  }

  private armRefill(): void {
    if (this.refill || this.stopped) return;
    this.refill = setTimeout(() => { this.refill = null; void this.fill(); }, this.extra.retryMs ?? 30_000);
    this.refill.unref?.();
  }

  private async prewarmSlot(): Promise<PoolSlot> {
    let hooks: EngineHooks | null = null;
    const spare = await this.prewarmFn({
      options: {
        ...this.baseOptions,
        // флаги процесса — как у холодного пути (sdk.ts): без них у сессий из пула нет стрима и текста субагентов
        includePartialMessages: this.baseOptions.includePartialMessages ?? true,
        forwardSubagentText: this.baseOptions.forwardSubagentText ?? true,
        // без canUseTool на prewarm все запросы разрешений сессии из пула молча отклоняются (карточек нет)
        canUseTool: async (toolName, toolInput, o) => {
          if (!hooks) return { behavior: 'deny', message: 'тёплый процесс ещё не привязан к сессии' };
          return toSdkPermission(await hooks.canUseTool(toolName, toolInput, { signal: o.signal }));
        },
      },
    });
    return { spare, bind: (h) => { hooks = h; } };
  }
}

/** Что нужно драйверу от пула (SessionDriverOptions.pool). */
export interface PoolLike {
  readonly warm: number;
  readonly target: number;
  /**
   * Тёплая фабрика новой сессии этого аккаунта; null — холодный путь (пул пуст, аккаунт без пула, сессии нужен холодный
   * старт: resume, окно компакта, bypassPermissions). cold — фабрика холодного пути того же seed (зовётся только при
   * отказе claim): сессия стартует ею, реплики не теряются.
   */
  take(seed: SessionSeed, cold: () => EngineQueryFactory): EngineQueryFactory | null;
  /** env или инструменты профиля поменялись (ключ из UI, tasks/nativeAgents), профиль добавлен — его тёплый процесс пересоздать */
  reset?(profile: string | undefined): void;
  /** наблюдатель: warm/target изменились — хост говорит хабу (host.pool) */
  watch?(fn: () => void): void;
  stop(): void;
}

/** Пул по аккаунтам: у каждого профиля свой тёплый процесс (env фиксируется на prewarm), ключ '' — аккаунт службы. */
export class ProfilePools {
  private pools = new Map<string, PrewarmPool>();
  private stopped = false;
  private readonly listeners = new Set<() => void>();

  /** make — пул для профиля (undefined — аккаунт службы); null — этому профилю пул не нужен. */
  constructor(private readonly make: (profile: string | undefined) => PrewarmPool | null, profiles: Array<string | undefined>) {
    for (const p of new Set(profiles)) this.install(p);
  }

  private install(profile: string | undefined): PrewarmPool | null {
    const pool = this.make(profile);
    if (pool) {
      pool.watch(() => this.changed());
      this.pools.set(profile ?? '', pool);
    }
    return pool;
  }

  /** Профили, для которых есть пул ('' — аккаунт службы). */
  keys(): string[] { return [...this.pools.keys()]; }

  /** Пул профиля ('' — аккаунт службы); нет — undefined. */
  forProfile(profile: string | undefined): PrewarmPool | undefined { return this.pools.get(profile ?? ''); }

  get warm(): number {
    let n = 0;
    for (const p of this.pools.values()) n += p.warm;
    return n;
  }

  get target(): number {
    let n = 0;
    for (const p of this.pools.values()) n += p.target;
    return n;
  }

  watch(fn: () => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }

  private changed(): void { for (const fn of [...this.listeners]) { try { fn(); } catch { /* наблюдатель — фон */ } } }

  fill(): void {
    for (const p of this.pools.values()) void p.fill();
  }

  take(sess: ClaimParams, profile: string | undefined, cold?: () => EngineQueryFactory): EngineQueryFactory | null {
    return this.pools.get(profile ?? '')?.take(sess, cold) ?? null;
  }

  /** Слот профиля пересоздать (новый ключ, инструменты) или завести (профиль добавлен, пул ему положен); не положен — убрать. */
  reset(profile: string | undefined): void {
    if (this.stopped) return;
    const key = profile ?? '';
    this.pools.get(key)?.stop();
    const fresh = this.install(profile);
    if (!fresh) this.pools.delete(key);
    else void fresh.fill();
    this.changed();
  }

  stop(): void {
    this.stopped = true;
    for (const p of this.pools.values()) p.stop();
  }
}

/**
 * Какие профили греть: PERIMETER_POOL_PROFILES — «all» (все из profiles.json) или список через запятую; аккаунт службы
 * (сессии без профиля) — если базовый размер пула > 0. Неизвестные имена пропускаются.
 */
export function poolProfiles(spec: string | undefined, known: string[], baseSize: number): Array<string | undefined> {
  const out: Array<string | undefined> = baseSize > 0 ? [undefined] : [];
  const s = (spec ?? '').trim();
  if (s === '') return out;
  const want = s.toLowerCase() === 'all' ? known : s.split(',').map((x) => x.trim()).filter(Boolean);
  for (const name of want) {
    if (name === 'default') { if (!out.includes(undefined)) out.push(undefined); continue; }
    if (known.includes(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

// ─── подключение к запуску Claude v2 (host-main: claudeLaunch) ─────────────

/** Как поднять Claude Code сессии — та же функция, что у холодного пути (tasks.ts · claudeLaunch). */
export type LaunchFn = (seed: SessionSeed, resume: boolean, extra?: LaunchExtras) => SdkSessionOptions;

export interface LaunchPoolDeps {
  launch: LaunchFn;
  /** реестр профилей: имена для PERIMETER_POOL_PROFILES, окно компакта аккаунта (сессия с окном стартует холодно) */
  profiles?: ProfileEnvs;
  /** PERIMETER_POOL_SIZE — тёплых процессов аккаунта службы (0 — выкл; на VPS рекомендуем 1–2, каждый ~250 МБ) */
  size: number;
  /** PERIMETER_POOL_PROFILE_SIZE — тёплых процессов на профиль (по умолчанию 1) */
  profileSize?: number;
  /** PERIMETER_POOL_PROFILES — «all» или список через запятую (по умолчанию — только аккаунт службы) */
  profileSpec?: string;
  freeMem?: () => number;
  /** PERIMETER_POOL_MIN_FREE_MB (по умолчанию 300) */
  minFreeBytes?: number;
  retryMs?: number;
  prewarmFn?: (params: { options: Options }) => Promise<SpareProcess>;
  log?: (line: string) => void;
}

/** Параметры claim из полных опций сессии (claudeLaunch): то, что claim умеет менять. */
export function claimParamsOf(sess: SdkSessionOptions): ClaimParams {
  return {
    ...(sess.cwd !== undefined ? { cwd: sess.cwd } : {}),
    ...(sess.model !== undefined ? { model: sess.model } : {}),
    ...(sess.permissionMode !== undefined ? { permissionMode: sess.permissionMode } : {}),
    ...(sess.effort !== undefined ? { effort: sess.effort } : {}),
    ...(sess.ultracode !== undefined ? { ultracode: sess.ultracode } : {}),
    ...(sess.ultracodeKeyword !== undefined ? { ultracodeKeyword: sess.ultracodeKeyword } : {}),
    ...(sess.outputTokens !== undefined ? { outputTokens: sess.outputTokens } : {}),
  };
}

/** Пул по аккаунтам поверх claudeLaunch: prewarm — host-level опции того же запуска, claim — параметры сессии из него же. */
export class LaunchPool implements PoolLike {
  constructor(private readonly pools: ProfilePools, private readonly launch: LaunchFn) {}

  get warm(): number { return this.pools.warm; }
  get target(): number { return this.pools.target; }
  /** Сводка для hello / cmd:sys.stats; target 0 — пула нет. */
  get stats(): PoolStats | undefined { return this.pools.target > 0 ? { warm: this.pools.warm, target: this.pools.target } : undefined; }
  watch(fn: () => void): void { this.pools.watch(fn); }
  /** Греть все слоты (host-main — после старта хоста, чтобы наблюдатели уже стояли). */
  fill(): void { this.pools.fill(); }
  /** Профили с пулом ('' — аккаунт службы). */
  keys(): string[] { return this.pools.keys(); }

  take(seed: SessionSeed, cold: () => EngineQueryFactory): EngineQueryFactory | null {
    // с историей — только холодно: тёплый процесс начал бы новую сессию Claude без транскрипта (claim не умеет resume)
    if (seed.claudeSessionId !== undefined) return null;
    const sess = this.launch(seed, false);
    // окно компакта Claude Code берёт только при старте процесса; bypassPermissions нужен на prewarm
    if (sess.resume !== undefined || sess.window !== undefined || sess.permissionMode === 'bypassPermissions') return null;
    return this.pools.take(claimParamsOf(sess), seed.profile, cold);
  }

  reset(profile: string | undefined): void { this.pools.reset(profile); }
  stop(): void { this.pools.stop(); }
}

/**
 * Собрать пул из claudeLaunch и PERIMETER_POOL_* (host-main); выкл (0 и без профилей) — null, каждая новая сессия
 * стартует холодно. Слот профиля греется с теми же host-level опциями, что холодный путь: окружение аккаунта (своя — без
 * кредов службы), TASK_TOOLS, спрятанные нативные субагенты, режим размышлений, оверлей общей settings.json (файл `pool-<имя>`).
 */
export function launchPool(deps: LaunchPoolDeps): LaunchPool | null {
  const known = (): string[] => deps.profiles?.list() ?? [];
  const spec = (deps.profileSpec ?? '').trim();
  const profileSize = deps.profileSize ?? 1;
  const named = spec.toLowerCase() === 'all' ? null : spec.split(',').map((x) => x.trim()).filter(Boolean);
  const wants = (profile: string | undefined): boolean => profile === undefined
    ? deps.size > 0
    : profileSize > 0 && known().includes(profile) && (named === null || named.includes(profile));
  const warmFor = poolProfiles(spec, known(), deps.size).filter((p) => wants(p));
  if (warmFor.length === 0) return null;
  const pools = new ProfilePools((profile) => {
    if (!wants(profile)) return null;
    const label = profile ?? 'default';
    const full = deps.launch({ id: `pool-${label}`, profile }, false);
    // host-level: то, что процесс читает на старте; параметры сессии (cwd, модель, режим, усилие, окно, лимит, mcpServers,
    // readonly) — в claim или холодный путь
    const base: SdkSessionOptions = {
      env: full.env,
      ...(full.allowedTools !== undefined ? { allowedTools: full.allowedTools } : {}),
      ...(full.disallowedTools !== undefined ? { disallowedTools: full.disallowedTools } : {}),
      // оверлей общей settings.json — свой файл на пул профиля (файл сессии — по её id)
      ...(full.routingEnv !== undefined && full.launchSettings !== undefined
        ? { routingEnv: full.routingEnv, launchSettings: { ...full.launchSettings, key: `pool-${label}` } }
        : {}),
    };
    const deny: Options['canUseTool'] = async () => ({ behavior: 'deny', message: 'тёплый процесс ещё не привязан к сессии' });
    return new PrewarmPool(profile === undefined ? deps.size : profileSize, sdkOptions(base, deny), {
      ...(deps.prewarmFn !== undefined ? { prewarmFn: deps.prewarmFn } : {}),
      ...(deps.freeMem !== undefined ? { freeMem: deps.freeMem } : {}),
      ...(deps.minFreeBytes !== undefined ? { minFreeBytes: deps.minFreeBytes } : {}),
      ...(deps.retryMs !== undefined ? { retryMs: deps.retryMs } : {}),
      name: profile ?? 'аккаунт службы',
      ...(deps.log !== undefined ? { log: deps.log } : {}),
    });
  }, warmFor);
  return new LaunchPool(pools, deps.launch);
}
