// Настоящий движок в хосте (срез 1, шаг 4). SessionDriver держит по движку (@perimeter/engine) на сессию,
// исполняет команды клиентов — хаб передаёт их сюда (реплика, карточка, стоп, создание) — и кормит хост потоком:
// кадры движка — записи e, печать — d, реплики человека — u и q (взята агентом / снята из очереди), сведения — m.
// Состояния выводит из семантики кадров, как менеджер supervisor'а беты (session/manager.ts): там же очередь реплик,
// возрождение по resume и простой. seq и журнал — не здесь: хаб — арбитр и писатель (вопрос 5 спецификации).
//
// Чего пока нет (следующие шаги среза 1): LRU по памяти
// (сейчас простой по таймеру, как в бете); очередь реплик сверяется с транскриптом, когда дан пробник
// (queueTakenProbe), иначе закрывается на конце хода; в реестр на диске очередь не пишется.
// Реестр на диске — registry.ts (SeedStore): после рестарта хоста сессии возвращаются остывшими.

// Перенос сессий между серверами (этап 2, Э2-6) — transfer.ts: v1-форма (транскрипт одним кадром, старое окно) и
// v2-форма кусками через ручку; семантика и коды — бета (supervisor/src/wss.ts cmd:session.export / import).
//
// Панели (этап 3, Э3-1) — panels/: cmd:fs.list/read, cmd:git.status, cmd:net.ports и cmd:sys.stats исполняет хост
// (операции на машине с папкой сессии), cwd сессии — из её seed; коды и форма ответа — бета, чтобы старому окну
// (уровень 1) ничего не пришлось менять. Хост объявляет возможность `panels` хабу (host.attach.features).
// Терминал (Э3-2) — панель с потоком: cmd:term.* приходят с id соединения клиента (hub.command.client) — это подписчик
// (PanelService.sinkOf), кадры event:term.output/exit уходят хабу записью host.panel (EngineHost.panel), клиент ушёл
// (hub.detach) — отписывается; остановка/удаление сессии и остановка хоста гасят её терминалы.
// Удалённый браузер (Э3-3) — та же схема (panels/rbrowser.ts, копия беты): cmd:rb.* с подписчиком, кадры event:rb.frame/
// state/exit записью host.panel (кадр по подтверждению — reliable: медленному клиенту хаб его не пропускает); браузер —
// свойство машины, сессия не нужна; без подписчиков гасится по простою (политика беты), остановка хоста — все.
// Возможность `rb` хост объявляет, только когда браузер найден (findChromium при подключении хаба).
//
// Делегирование (этап 3.5, ЭП-1; delegate.ts — копия механики беты): сессия-родитель получает in-process MCP-инструмент
// delegate_to_agent (LaunchExtras.mcpServers — второй аргумент фабрики Claude: только этому query, только сессии без
// родителя и аккаунту без delegate: false; PERIMETER_DELEGATE=0 — всем). Воркер — сессия SessionSeed с parentSessionId/
// agentOf (переживает рестарт: registry.ts) и editable (в git-проекте — свой worktree, правит свободно; без него —
// read-only: LaunchExtras.readonly). Итог воркера — родителю репликой internal (send с internal: в ленте свёрнута).
// cmd:delegate.settings / .set — маршруты хоста (delegate.json в данных), ответ — формы беты, обоим уровням.
// Аккаунты (этап 3.5, ЭП-3; profileService.ts — копия механики беты): cmd:profile.add/update/remove/check, login.start/
// code/cancel, token.start/take, models, usage — маршруты хоста обоим уровням (права — rightFor в хабе): реестр
// data/profiles.json и env-файлы на машине хоста, вход и проверка ключа — процессами Claude Code хоста. Изменилось —
// event:profiles / event:usage / event:profile.login всем клиентам записью host.broadcast (EngineHost.broadcast).
// MCP (этап 3.5, ЭП-5; mcpService.ts — копия механики беты wss.ts · cmd:mcp.*): список/добавить/убрать у аккаунта, общий
// список среды (mcp-shared.json), набор z.ai, каталог, вход OAuth — маршруты хоста обоим уровням (право — admin);
// изменилось — event:mcp записью host.broadcast. Делегированию сервис отдаёт имена серверов аккаунта (mcpNamesOf).
// Пул тёплых процессов (этап 3.5, ЭП-6; pool.ts — копия механики беты): новая Claude-сессия без делегирования и без
// read-only забирает тёплый слот своего аккаунта (SessionDriverOptions.pool.take) — init без старта процесса; возобновление,
// окно компакта, родитель с инструментом делегирования, воркер без ветки — холодно, как в бете. Сводка {warm, target} —
// хабу в host.attach / host.pool (hello) и в cmd:sys.stats; смена ключа/инструментов профиля — reset (мост сервису
// аккаунтов, resetWarm); остановка хоста гасит пул. PERIMETER_POOL_SIZE=0 (по умолчанию) — пула нет, все стартуют холодно.
//
// Мелкое от беты (этап 3.5, ЭП-7 — «паритет с бетой»; копии supervisor/src/{serverKeys,envProbe,transcript}.ts): шесть команд,
// которых хост v2 не знал (хаб отвечал UNSUPPORTED), — маршруты драйвера обоим уровням, формы и коды — беты, чтобы старое окно
// на хабе v2 работало: cmd:keys.list/create/check (ключи ~/.ssh пользователя службы: GitHub для клонов; только публичные части),
// cmd:session.fork (новая сессия с копией истории: seed.forkOf → forkFactory с resume+forkSession; инициализация — как у новой,
// новый claudeSessionId придёт в event:session.init; тёплый слот не берёт — claim не умеет resume), cmd:session.archive (флаг
// archived; вернуть из архива = снять пометку «переехала → …»; форма ответа — { session }, как в бете; уровень 2 — session.updated
// записью m), cmd:transcript.image (картинка результата инструмента из транскрипта профиля сессии по toolUseId; ack { src }),
// cmd:env.probe (что стоит на машине хоста и ресурсы; live — живые процессы сессий, лимита в v2 нет), cmd:session.runtime
// (чем запущена сессия: модель, окно, лимит ответа, размышления, усилие, ultracode, режим — то же, что считает claudeLaunch).

import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  canTransition, retargetTranscript, retargetTranscriptFile, DELEGATE_SERVER, SessionEngine, takenHas, thinkingOption, transcriptPath,
  type EngineHooks, type EngineOptions, type EventDraft, type HarnessRuntime, type HarnessRuntimes, type PermissionAnswer, type SdkSessionOptions, type SpawnInfo, type TakenMessage,
} from '@perimeter/engine';
import type { DelegateSettings, HarnessInfo, PoolStats, SessionRuntime } from '@perimeter/protocol';
import { delegateSettingsSchema, FEED_QUEUE_TEXT_MAX, SERVER_SETTINGS_FEATURE, TRANSFER_CHUNK_MAX, idleTimeoutLabel, type EffortLevel, type ExportMeta, type HostPanelEvent, type QueuedMessageV2, type ServerSettings, type ServerSettingsPatch, type SessionState, type SessionSummaryWithQueueV2 } from '@perimeter/protocol';
import { createDelegateServerConfig, delegateTool, DELEGATE_ENV, DELEGATE_MODES, DelegatePrefsStore, type DelegateDeps, type DelegateHost, type DelegateProfiles } from './delegate.js';
import { probeEnv, type ProbeDeps } from './envProbe.js';
import { EngineHost, type CommandContext, type CommandResult, type EngineDriver, type EngineHostOptions } from './host.js';
import type { McpService } from './mcpService.js';
import type { ProfileService } from './profileService.js';
import { findChromium, PanelError, PanelService, type ClientSink, type PanelCmd, type RemoteBrowserManager, type TerminalManager } from './panels/index.js';
import type { PoolLike } from './pool.js';
import { outputTokensFor, type ProfileEnvs } from './profiles.js';
import { Refusal } from './refusal.js';
import type { SeedStore } from './registry.js';
import { MemoryServerSettingsStore, toWire, type HostServerSettings, type ServerSettingsStoreLike } from './serverSettings.js';
import { checkGithub, createKey, listKeys, runCmd, type Runner as SshRunner } from './serverKeys.js';
import { findToolResultImage } from './transcript.js';
import { Transfers, decodeChunk, readTranscriptWhole } from './transfer.js';
import type { GitRunner } from './git.js';
import { evictUntilFree, type WarmthOptions } from './warmth.js';

/** Что хост знает о сессии: всё, чтобы поднять её заново (реестр хоста; на диск — следующим шагом). */
export interface SessionSeed extends SpawnInfo {
  /** uuid: по нему клиент подписывается и его пишет хаб */
  id: string;
  name?: string;
  projectId?: string;
  /** настоящий id сессии харнеса (у Claude — resume); приходит из event:session.init */
  claudeSessionId?: string;
  /** сессия в архиве: переехала на другой сервер — внизу сайдбара с пометкой movedTo */
  archived?: boolean;
  /** сессия переехала в другую среду (метка среды-цели, как её назвал клиент: «VPS») */
  movedTo?: string;
  /** сессия приехала из другой среды (метка среды-источника — плашка в ленте) */
  movedFrom?: string;
  /** сессия-воркер: id родительской сессии (сквозной сабагент, ЭП-1); нет — обычная сессия. В сводке — вложенная строка сайдбара */
  parentSessionId?: string;
  /** чем порождена (имя инструмента делегирования); справочно для UI */
  agentOf?: string;
  /** воркеру разрешено менять файлы (своя копия-ветка worktree); нет — read-only в общей папке */
  editable?: boolean;
  /**
   * Форк (ЭП-7): из чьей истории копия — claudeSessionId сессии-источника. Процесс поднимает forkFactory (SDK resume +
   * forkSession: история до текущего момента, новый id придёт в event:session.init); пока своего claudeSessionId нет —
   * остывшая возрождается снова форком, с ним — обычным resume. Переживает рестарт хоста (registry.ts).
   */
  forkOf?: string;
}

/** Фабрика запроса движка: вход-очередь и хуки → QueryLike (адаптер Claude — @perimeter/engine, sdkFactory). */
export type EngineQueryFactory = Extract<EngineOptions, { factory: unknown }>['factory'];

/**
 * Что фабрика Claude получает сверх seed (ЭП-1): родителю — встроенный MCP-сервер делегирования (Options.mcpServers
 * только этого query), воркеру без worktree — read-only. Кодекс/ACP и воркер с веткой — пусто.
 */
export interface LaunchExtras {
  mcpServers?: SdkSessionOptions['mcpServers'];
  readonly?: boolean;
}

/** Делегирование в драйвере: включено по умолчанию для всех аккаунтов (бета: по умолчанию выключено). */
export interface DelegateOptions {
  /** настройки сабагентов: delegate.json в данных хоста; нет — в памяти, «как у родителя» */
  prefs?: DelegatePrefsStore;
  /** окружение хоста: PERIMETER_DELEGATE=0 выключает инструмент для всех (по умолчанию — процесс) */
  env?: Record<string, string | undefined>;
  /** ждать первый ход воркера в инструменте (итог — в tool_result, дольше — «задача ещё идёт»); иначе — сразу «запущен», итог — сообщением (как в бете с v0.3.21) */
  waitFirstTurn?: boolean;
  waitMs?: number;
  watchMs?: number;
  /** версия MCP-сервера делегирования */
  version?: string;
}

/** Реестр профилей хоста: импорту нужны имена; делегированию — записи и тумблер delegate (ProfileEnvs умеет и то, и другое). */
export type ProfileSource = { list(): string[] } & Partial<DelegateProfiles>;

/** Теплота в опциях драйвера: как мерить память и вес — обязательно; N / порог / M / период — по умолчанию, пока их не задало хранилище настроек хоста. */
export type WarmthMeasure = Pick<WarmthOptions, 'freeMem' | 'weightOf'> & Partial<Pick<WarmthOptions, 'idleMs' | 'minFreeBytes' | 'minWeightBytes' | 'checkMs'>>;

export interface SessionDriverOptions {
  /** поднять новую сессию: кто запускает Claude Code и с каким окружением — владелец хоста (аккаунты, модели);
   *  extra — инструменты и режим делегирования (LaunchExtras: mcpServers родителю, readonly воркеру) */
  factory: (seed: SessionSeed, extra?: LaunchExtras) => EngineQueryFactory;
  /** возрождение остывшей: по умолчанию та же фабрика — seed уже с claudeSessionId, resume решает она */
  resumeFactory?: (seed: SessionSeed, extra?: LaunchExtras) => EngineQueryFactory;
  /** таймаут карточки разрешения, мс (нет — без таймаута) */
  permissionTimeoutMs?: number;
  /** простой спокойной сессии до остановки процесса, мс (нет/0 — не гасить); сообщение поднимет снова. Настройки хоста (serverSettings) важнее */
  idleTimeoutMs?: number;
  /** теплота по памяти (принцип 6): гасить спокойных при нехватке памяти — LRU, тяжелее M МБ, простоявших не меньше N. N / порог / M — из настроек хоста (serverSettings), здесь — как мерить память и вес (и необязательные прежние числа, когда хранилища нет) */
  warmth?: WarmthMeasure;
  /**
   * Настройки хоста «сколько живут сессии» (22.12): хранилище (файл data/server.json — host-main) или в памяти; cmd:server.settings /
   * .set обоим уровням, hello и ack hello несут их (host.attach.settings / host.settings). Правка применяется сразу: таймеры простоя
   * спокойных сессий пересчитываются (setIdleTimeoutMs), параметры теплоты — следующей проверкой памяти. Нет — в памяти из
   * idleTimeoutMs и warmth (как раньше)
   */
  serverSettings?: ServerSettingsStoreLike;
  /** печать размышлений с подписью (журнал thinking) и окна лимитов аккаунта */
  onThinking?: (sessionId: string, signature: string, text: string) => void;
  onRateLimit?: (sessionId: string, profile: string | undefined, info: unknown) => void;
  /** реестр хоста на диске: после рестарта хоста сессии возвращаются остывшими (load() — в начале работы) */
  store?: SeedStore;
  /**
   * Сверка очереди реплик с транскриптом Claude Code (как в бете): какие реплики агент уже взял — эха реплики в
   * потоке SDK нет. full — прочесть весь файл (перед повтором ждущих реплик: взята могла быть давно). Нет пробника —
   * очередь закрывается на конце хода, а после смерти процесса отдаётся агенту снова.
   */
  queueTakenProbe?: (sessionId: string, fromTs: number, full?: boolean) => TakenMessage[];
  /**
   * Перенос сессий (transfer.ts): папка файлов ручек `<dir>/<handle>.jsonl|part` — 0700, файлы 0600 (по умолчанию —
   * своя во временной папке процесса; host-main даёт `<данные>/transfers`). Ручка живёт transferTtlMs
   * (по умолчанию TRANSFER_TTL_MS = 60 мин) и до release/commit; при остановке хоста всё убирается.
   */
  transfersDir?: string;
  transferTtlMs?: number;
  /** git для правок источника (HEAD, патч, новые файлы) и цели (проверка и применение патча); по умолчанию настоящий.
   *  Он же — worktree воркеров делегирования */
  git?: GitRunner;
  /** профили аккаунтов хоста (ProfileEnvs): импорт сверяет с ними профиль цели; нет — аккаунт один, любое имя — UNKNOWN_PROFILE.
   *  Делегирование берёт отсюда записи (описание инструмента) и тумблер delegate: false */
  profiles?: ProfileSource;
  /** делегирование сабагентов (ЭП-1): настройки, режим ожидания, окружение; нет — включено, настройки «как у родителя» в памяти */
  delegate?: DelegateOptions;
  /** аккаунты из окна (ЭП-3): cmd:profile.* — реестр, env-файлы, вход, модели, лимиты; нет — команды отвечают UNSUPPORTED (возможность `accounts` не объявляется) */
  accounts?: ProfileService;
  /**
   * MCP-серверы аккаунтов (ЭП-5): cmd:mcp.* — user scope Claude Code аккаунтов, общий список, каталог, вход OAuth; нет —
   * команды отвечают UNSUPPORTED (возможность `mcp` не объявляется), предупреждение делегирования о серверах родителя — нет.
   */
  mcp?: McpService;
  /**
   * Пул тёплых процессов (ЭП-6; pool.ts · launchPool в host-main): новая Claude-сессия без делегирования и без read-only
   * забирает тёплый слот своего аккаунта (take); нет — каждая новая сессия и возрождение без claudeSessionId стартуют холодно.
   */
  pool?: PoolLike;
  /** папка Claude Code (<CLAUDE_CONFIG_DIR>) аккаунта сессии: экспорт читает транскрипт оттуда, импорт пишет туда (по умолчанию — env процесса, иначе ~/.claude) */
  claudeConfigDir?: (profile: string | undefined) => string;
  /**
   * Форк (ЭП-7; бета: forkFactory менеджера): поднять новую сессию с копией истории — seed с forkOf (claudeSessionId источника)
   * и без claudeSessionId; host-main — sdkFactory({ …launch(seed), resume: seed.forkOf, forkSession: true }). Нет —
   * cmd:session.fork отвечает FORK_IMPOSSIBLE («форк не сконфигурирован»), как бета без фабрики.
   */
  forkFactory?: (seed: SessionSeed, extra?: LaunchExtras) => EngineQueryFactory;
  /**
   * «С сервера»: ключи ssh пользователя службы (ЭП-7; cmd:keys.list/create/check) — ~/.ssh (home, по умолчанию homedir()
   * процесса хоста — пользователь службы) и запускатор ssh/ssh-keygen (по умолчанию настоящий, без shell). Тесты подставляют
   * временную домашнюю папку и фейк.
   */
  keys?: { home?: () => string; run?: SshRunner };
  /**
   * «Окружение» (ЭП-7; cmd:env.probe): что можно подставить — запускатель программ, платформа, есть ли программа в PATH,
   * браузер, node-pty, адрес rootless docker (по умолчанию — как в бете: настоящие запуски на машине хоста). live (живые
   * процессы сессий) считает драйвер. Ошибка пробы — PROBE_FAILED, как в бете.
   */
  probe?: Omit<ProbeDeps, 'live'>;
  /**
   * Панели (Э3-1: cmd:fs.list/read, cmd:git.status, cmd:net.ports, cmd:sys.stats; Э3-2: терминал). По умолчанию —
   * PanelService с cwd сессий драйвера (чужая сессия → SESSION_NOT_FOUND, без cwd → NO_CWD); тесты подставляют своё
   * (порты, показатели).
   */
  panels?: PanelService;
  /**
   * Терминалы (Э3-2) для сервиса панелей по умолчанию: своим TerminalManager задают режим (pipe), idle, окружение
   * снаряда (host-main: PATH службы и оболочка пользователя). Внедрённому PanelService дают его же поле terminals.
   */
  terminals?: TerminalManager;
  /**
   * Удалённый браузер (Э3-3) для сервиса панелей по умолчанию: нет — браузера на хосте нет (cmd:rb.* → RB_UNAVAILABLE,
   * возможность `rb` не объявляется). host-main даёт менеджер с профилем PERIMETER_RB_PROFILE (иначе <данные>/rb-profile,
   * «temp» — временный); тесты — с настоящим Chromium или фейковым CDP.
   */
  rbrowser?: RemoteBrowserManager;
  /**
   * Найден ли браузер на машине (findChromium) — по этому хост объявляет возможность `rb` при подключении хаба.
   * По умолчанию настоящий поиск (PERIMETER_CHROMIUM → PATH → стандартные места); тесты подставляют.
   */
  rbAvailable?: () => boolean;
  /**
   * Где мерить свободное место в cmd:sys.stats, когда в кадре нет сессии с cwd: корень хранилища проектов (host-main
   * читает PERIMETER_PROJECTS_ROOT, как хаб); нет — рабочая папка процесса хоста.
   */
  diskRoot?: () => string | undefined;
  /**
   * Харнесы codex / ACP (Э3-6): реестр (возможности, версии, установленность — cmd:harness.probe, судья session.new { harness })
   * и рантаймы на аккаунт (harness/codex, harness/acp: процесс один на аккаунт, сессии — нити в нём). Нет реестра —
   * возможность `harness` не объявляется, сессия с чужим harness → HARNESS_UNAVAILABLE; нет рантайма — Claude, как раньше.
   */
  harnesses?: HarnessRegistryLike;
  runtimes?: HarnessRuntimes;
  log?: (line: string) => void;
}

/** Что заводит цель из кадра импорта (v1 и v2 несут одни поля): имя, настройки, аккаунт, проект, патч, откуда приехала. */
export interface ImportSpec {
  name: string;
  claudeSessionId: string;
  cwd: string;
  projectId?: string;
  model?: string;
  permissionMode?: string;
  profile?: string;
  effort?: EffortLevel;
  ultracode?: boolean;
  /** патч незакоммиченных правок источника; применяется только на ту же базу (baseCommit = HEAD цели) */
  patch?: string;
  baseCommit?: string;
  /** метка среды-источника — плашка в ленте и сайдбаре */
  movedFrom: string;
}

interface Live {
  seed: SessionSeed;
  engine: SessionEngine | null;
  /** висящие карточки: requestId → кадр */
  pending: Map<string, Extract<EventDraft, { type: 'event:permission.request' }>>;
  /** реплика в очереди → номер её записи u (отметится «взята» или «снята») и полный текст с картинками */
  refs: Map<string, number>;
  full: Map<string, { text: string; images?: string[] }>;
  idleTimer: NodeJS.Timeout | null;
  /** с какого момента сессия спокойна (state idle) — таймер простоя считают от него; null — не idle (настройка на ходу пересчитывает идущие таймеры) */
  idleSince: number | null;
  /** отложенная сверка очереди (после шага хода) и финальная (после итога хода) */
  queueCheck: NodeJS.Timeout | null;
  queueFinal: NodeJS.Timeout | null;
  touchedAt: number;
  /** разбудили заранее, без сообщения: дольше простоя не держим — то же время, что и обычный простой */
  wokeUnused: boolean;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const MB = 1024 * 1024;
/** Ручка переноса из кадра: нет (схема кадра пустила бы только uuid — это оборона без хаба) — HANDLE_UNKNOWN, как чужая. */
const handleOf = (f: Record<string, unknown>): string => {
  const h = str(f['handle']);
  if (!h) throw new Refusal('HANDLE_UNKNOWN', 'в кадре нет ручки переноса (handle)');
  return h;
};
const isBusy = (st: SessionState | undefined): boolean => st === 'working' || st === 'waiting_permission' || st === 'waiting_input';
/** Сессия ничем не занята: между ходами, после Esc, упавшая — процесс можно остановить, ничего не прервав. */
const isCalmState = (st: SessionState | undefined): boolean => st === 'idle' || st === 'interrupted' || st === 'error';
const needsOf = (req: { toolName: string; questions?: Array<{ question: string }> }): string =>
  Array.isArray(req.questions) && req.questions[0] ? req.questions[0].question : `разрешение: ${req.toolName}`;
/** Возможность хоста в host.attach.features (и в ack на hello хаба): панели — файлы, git, порты, нагрузка, терминал. */
export const PANELS_FEATURE = 'panels';
/** Возможность хоста: удалённый браузер (Э3-3) — объявляется, только когда на машине найден Chromium (findChromium). */
export const RB_FEATURE = 'rb';
/** Возможность хоста: харнесы codex / ACP (Э3-6) — cmd:harness.probe, cmd:session.new { harness }, карточки с вариантами. */
export const HARNESS_FEATURE = 'harness';
/** Возможность хоста: делегирование включено (ЭП-1/ЭП-2) — воркеры с parentSessionId/agentOf в сводках, cmd:delegate.settings; пульт по ней показывает раздел «Субагенты» и карточки делегирования. PERIMETER_DELEGATE=0 — не объявляется. */
export const DELEGATE_FEATURE = 'delegate';
/** Возможность хоста: управление аккаунтами (ЭП-3) — cmd:profile.* исполняет хост (реестр профилей на машине хоста); пульт по ней показывает раздел «Аккаунты». */
export const ACCOUNTS_FEATURE = 'accounts';
/** Возможность хоста: MCP-серверы аккаунтов (ЭП-5) — cmd:mcp.* исполняет хост (mcpService.ts); пульт по ней показывает раздел «MCP». */
export const MCP_FEATURE = 'mcp';
/** Возможность хоста: открытые SSH-ключи пользователя службы (ЭП-7, Н3) — cmd:keys.list/create/check; пульт по ней показывает раздел «Ключи GitHub». */
export const KEYS_FEATURE = 'keys';

/** Что драйверу нужно от реестра харнесов (harness/registry.ts): список и один по id, версии по --version (probe). */
export interface HarnessRegistryLike {
  list(): HarnessInfo[];
  get(id: string): HarnessInfo | undefined;
  refresh(): Promise<HarnessInfo[]>;
}

/** Claude (нет поля harness) — фабрика; прочие — рантайм на аккаунт (harness/codex, harness/acp). */
const harnessOf = (seed: SessionSeed): string => seed.harness ?? 'claude';
const isClaude = (seed: SessionSeed): boolean => harnessOf(seed) === 'claude';
/** Как задать бинарник харнеса словами: для отказа «не установлен». */
export function harnessInstallHint(id: string): string {
  if (id === 'codex') return 'Codex не найден: задайте PERIMETER_CODEX_BIN (путь к codex или «node путь/к/скрипту») или установите @openai/codex';
  if (id === 'gemini') return 'Gemini CLI не найден: задайте PERIMETER_GEMINI_BIN (путь к gemini) или установите его';
  if (id.startsWith('acp:')) return `агент ACP «${id.slice(4)}» не найден: проверьте его команду в harness.json`;
  return `харнес «${id}» не установлен на этом сервере`;
}

/** Сводка из того, что хост знает о сессии (слова хоста: реестр хаба — зеркало). */
function summaryOf(seed: SessionSeed, state: SessionState): SessionSummaryWithQueueV2 {
  return {
    id: seed.id,
    name: seed.name ?? `сессия-${seed.id.slice(0, 8)}`,
    state,
    needs: null,
    ...(seed.model !== undefined ? { model: seed.model } : {}),
    ...(seed.permissionMode !== undefined ? { permissionMode: seed.permissionMode } : {}),
    ...(seed.profile !== undefined ? { profile: seed.profile } : {}),
    ...(seed.projectId !== undefined ? { projectId: seed.projectId } : {}),
    ...(seed.effort !== undefined ? { effort: seed.effort } : {}),
    ...(seed.ultracode === true ? { ultracode: true } : {}),
    ...(seed.compactWindow !== undefined ? { compactWindow: seed.compactWindow } : {}),
    ...(seed.provider !== undefined ? { provider: seed.provider } : {}),
    ...(seed.harness !== undefined ? { harness: seed.harness } : {}),
    ...(seed.archived === true ? { archived: true } : {}),
    ...(seed.movedTo !== undefined ? { movedTo: seed.movedTo } : {}),
    ...(seed.movedFrom !== undefined ? { movedFrom: seed.movedFrom } : {}),
    // воркер делегирования: в сводке хаба — вложенная строка сайдбара (уровень 1 — как в бете), пульт уровня 2 — по parentSessionId
    ...(seed.parentSessionId !== undefined ? { parentSessionId: seed.parentSessionId } : {}),
    ...(seed.agentOf !== undefined ? { agentOf: seed.agentOf } : {}),
  };
}

export class SessionDriver implements EngineDriver {
  private host: EngineHost | null = null;
  private readonly sessions = new Map<string, Live>();
  /** ручки переносов: файлы экспорта и растущие файлы импорта */
  private readonly transfers: Transfers;
  /** панели: файлы, git, порты, нагрузка, терминал, браузер — корень путей cwd сессии из её seed (null — сессии нет) */
  private readonly panels: PanelService;
  /** наблюдатели кадров сессии (делегирование ждёт ход воркера): sessionId → подписки */
  private readonly observers = new Map<string, Set<(draft: EventDraft) => void>>();
  /** реестр профилей, если он умеет записи и тумблер (ProfileEnvs); иначе — делегирование без списка аккаунтов */
  private readonly profileSource: DelegateProfiles | undefined;
  /** тот же реестр, если умеет флаги запуска (ultracodeAllowed и пр.): cmd:session.runtime считает как claudeLaunch */
  private readonly profileEnvs: ProfileEnvs | undefined;
  /** делегирование включено (PERIMETER_DELEGATE ≠ 0) */
  private readonly delegateOn: boolean;
  /** настройки сабагентов: из опций или в памяти («как у родителя») */
  private readonly delegatePrefs: DelegatePrefsStore;
  /** настройки хоста «сколько живут сессии» (22.12): файл хоста или в памяти; правка — сразу в таймеры и теплоту */
  private readonly hostSettings: ServerSettingsStoreLike;
  /** простой до остановки процесса — из настроек хоста (меняется на ходу) */
  private idleTimeoutMs = 0;
  /** теплота по памяти — та же опция, что дали, с N / порогом / M из настроек хоста (правятся на ходу, проверка читает перед каждым шагом) */
  private warmth: WarmthOptions | undefined;
  /** что механике делегирования нужно от драйвера (delegate.ts · DelegateHost) */
  private readonly delegateHost: DelegateHost = {
    seedOf: (id) => this.sessions.get(id)?.seed,
    startWorker: (seed, prompt) => { this.open(seed); this.send(seed.id, prompt, undefined, {}); },
    send: (id, text, o) => { this.send(id, text, undefined, { internal: o.internal === true }); },
    watch: (id, fn) => this.watch(id, fn),
  };

  constructor(private readonly o: SessionDriverOptions) {
    this.transfers = new Transfers({
      dir: o.transfersDir ?? join(tmpdir(), `perimeter-transfers-${process.pid}`),
      ...(o.transferTtlMs !== undefined ? { ttlMs: o.transferTtlMs } : {}),
      ...(o.git !== undefined ? { git: o.git } : {}),
      log: (l) => this.o.log?.(l),
    });
    this.panels = o.panels ?? new PanelService({
      sessionCwd: (id) => { const s = this.sessions.get(id); return s ? s.seed.cwd : null; },
      ...(o.terminals ? { terminals: o.terminals } : {}),
      ...(o.rbrowser ? { rbrowser: o.rbrowser } : {}),
    });
    const p = o.profiles;
    this.profileSource = p && typeof p.views === 'function' && typeof p.delegateAllowed === 'function' ? (p as DelegateProfiles) : undefined;
    // реестр с флагами запуска (ЭП-7: cmd:session.runtime считает ultracode так же, как claudeLaunch, — через ProfileEnvs)
    this.profileEnvs = p && typeof (p as Partial<ProfileEnvs>).ultracodeAllowed === 'function' ? (p as ProfileEnvs) : undefined;
    this.delegateOn = (o.delegate?.env ?? process.env)[DELEGATE_ENV] !== '0';
    this.delegatePrefs = o.delegate?.prefs ?? new DelegatePrefsStore();
    // «сколько живут сессии» (22.12): хранилище хоста (файл) задаёт простой, N, порог и M; память и вес меряют warmth.freeMem / weightOf.
    // Без хранилища (тесты, прежние опции) — тот же объект опции, как есть (числа из него, байты не округляются); с хранилищем —
    // копия, числа в которой правит applySettings
    const w = o.warmth;
    // без хранилища — тот же объект, что дали (прежде опция была полной WarmthOptions и её можно было править снаружи — тесты так
    // делают); с хранилищем — копия, недостающие числа (N, порог) тут же ставит applySettings
    this.warmth = w ? ((o.serverSettings ? { ...w } : w) as WarmthOptions) : undefined;
    this.hostSettings = o.serverSettings ?? new MemoryServerSettingsStore({
      idleMs: o.idleTimeoutMs ?? 0,
      warmIdleMs: this.warmth?.idleMs ?? 600_000,
      warmMinFreeMb: Math.round((this.warmth?.minFreeBytes ?? 300 * MB) / MB),
      warmHeavyMb: this.warmth?.minWeightBytes !== undefined ? Math.round(this.warmth.minWeightBytes / MB) : 0,
    });
    if (o.serverSettings) this.applySettings(this.hostSettings.get());
    else this.idleTimeoutMs = o.idleTimeoutMs ?? 0;
    // аккаунты из окна (ЭП-3): сервису нужны сессии хоста (занятость аккаунта, перезапуск после смены ключа, лимит ответа
    // живым) и широковещательный кадр клиентам
    o.accounts?.attach({
      sessions: () => this.seeds().map((seed) => ({ id: seed.id, ...(seed.profile !== undefined ? { profile: seed.profile } : {}), state: this.stateOf(seed.id) ?? 'dead', ...(seed.effort !== undefined ? { effort: seed.effort } : {}) })),
      halt: (id) => this.halt(id),
      setOutputTokens: async (id, n) => { const s = this.sessions.get(id); return s?.engine ? s.engine.applyFlags({ effortLevel: s.seed.effort ?? null, ultracode: s.seed.ultracode === true, outputTokens: n }) : false; },
      broadcast: (frame) => { this.host?.broadcast(frame); },
      resetWarm: (profile) => { this.o.pool?.reset?.(profile); },
    });
    // пул (ЭП-6): тёплый готов / забран / пересоздан — хабу запись host.pool (hello и ack уровня 2 покажут свежее)
    o.pool?.watch?.(() => { const p = this.pool; if (p) this.host?.pool(p); });
  }

  /** Пул тёплых процессов на сейчас: для host.attach и cmd:sys.stats; пула нет (PERIMETER_POOL_SIZE=0) или все слоты закрыты — undefined. */
  get pool(): PoolStats | undefined {
    const p = this.o.pool;
    return p && p.target > 0 ? { warm: p.warm, target: p.target } : undefined;
  }

  /** Настройки хоста «сколько живут сессии» в форме провода: host.attach.settings, cmd:server.settings. */
  get serverSettings(): ServerSettings { return toWire(this.hostSettings.get()); }

  /**
   * Настройки хоста — в работу (файл при старте или правка cmd:server.settings.set): простой до остановки и N / порог / M
   * теплоты из хранилища; память и вес меряют прежние freeMem / weightOf. Дальше — таймеры спокойных сессий пересчитать
   * (setIdleTimeoutMs). Форма хранилища — слова файла (idleMs…), провода — serverSettingsSchema.
   */
  private applySettings(s: HostServerSettings): void {
    this.idleTimeoutMs = s.idleMs;
    if (this.warmth) {
      this.warmth.idleMs = s.warmIdleMs;
      this.warmth.minFreeBytes = s.warmMinFreeMb * MB;
      this.warmth.minWeightBytes = s.warmHeavyMb > 0 ? s.warmHeavyMb * MB : undefined;
    }
  }

  /**
   * Простои на ходу (cmd:server.settings.set, 22.12): таймеры уже спокойных сессий пересчитываются от момента, когда они
   * успокоились, — укоротили, а сессия уже перестояла: гасится сразу; удлинили — ждёт дальше; 0 — выключить. Занятых не
   * касается: их таймер встаёт в конце хода с новым значением. Теплота — следующей проверкой памяти.
   */
  private setIdleTimeoutMs(ms: number): void {
    this.idleTimeoutMs = ms;
    for (const [id, s] of this.sessions) {
      if (this.stateOf(id) === 'idle') this.armIdle(id, s);
    }
  }

  /** cmd:server.settings / .set (22.12): чтение — текущие; set — переданные поля (диапазон — как в схеме, иначе SCHEMA), применяется сразу, хаб узнает записью host.settings. Ответ — { settings } обоим уровням. */
  private serverSettingsCommand(f: Record<string, unknown>): { settings: ServerSettings } {
    if (f['type'] === 'cmd:server.settings.set') {
      const pick = (k: 'idleTimeoutMs' | 'warmIdleMs' | 'warmMinFreeMb' | 'warmHeavyMb'): number | undefined => {
        const v = f[k];
        if (v === undefined) return undefined;
        if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Refusal('SCHEMA', `${k}: целое неотрицательное число`);
        return v;
      };
      const patch: ServerSettingsPatch = {
        ...(pick('idleTimeoutMs') !== undefined ? { idleTimeoutMs: pick('idleTimeoutMs') } : {}),
        ...(pick('warmIdleMs') !== undefined ? { warmIdleMs: pick('warmIdleMs') } : {}),
        ...(pick('warmMinFreeMb') !== undefined ? { warmMinFreeMb: pick('warmMinFreeMb') } : {}),
        ...(pick('warmHeavyMb') !== undefined ? { warmHeavyMb: pick('warmHeavyMb') } : {}),
      };
      let next: HostServerSettings;
      try { next = this.hostSettings.set(patch); } catch (err) {
        if (err instanceof RangeError) throw new Refusal('SCHEMA', err.message);
        throw err;
      }
      this.applySettings(next);
      this.setIdleTimeoutMs(next.idleMs);
      this.o.log?.(`[settings] sessions: stop idle process after ${idleTimeoutLabel(next.idleMs)}, warm: idle ≥ ${idleTimeoutLabel(next.warmIdleMs)}, free < ${next.warmMinFreeMb} MB, weight ≥ ${next.warmHeavyMb || 'any'} MB`);
      this.host?.settings(toWire(next));
    }
    return { settings: this.serverSettings };
  }

  /** Зависимости механики делегирования для инструмента конкретного родителя (callerId знает фабрика — модели не доверяем). */
  private delegateDeps(): DelegateDeps {
    return {
      host: this.delegateHost,
      ...(this.profileSource !== undefined ? { profiles: this.profileSource } : {}),
      prefs: this.delegatePrefs,
      ...(this.o.git !== undefined ? { git: this.o.git } : {}),
      ...(this.o.delegate?.waitFirstTurn !== undefined ? { waitFirstTurn: this.o.delegate.waitFirstTurn } : {}),
      ...(this.o.delegate?.waitMs !== undefined ? { waitMs: this.o.delegate.waitMs } : {}),
      ...(this.o.delegate?.watchMs !== undefined ? { watchMs: this.o.delegate.watchMs } : {}),
      ...(this.o.delegate?.version !== undefined ? { version: this.o.delegate.version } : {}),
      // серверы аккаунтов в user scope (ЭП-5): воркеру на другом аккаунте — предупреждение о недостающих серверах родителя
      ...(this.o.mcp !== undefined ? { mcpNamesOf: (profile: string | undefined) => this.o.mcp!.names(profile) } : {}),
    };
  }

  /** Делегирование разрешено сессии: включено в хосте, Claude-харнес, не воркер (глубина 1) и аккаунт без delegate: false. */
  private delegateAllowedFor(seed: SessionSeed): boolean {
    return this.delegateOn && isClaude(seed) && seed.parentSessionId === undefined && (this.profileSource?.delegateAllowed(seed.profile) ?? true);
  }

  /** Настроено ли делегирование у этого драйвера (хост Main пишет строку журнала). */
  get delegateEnabled(): boolean { return this.delegateOn; }

  /**
   * Инструмент делегирования сессии-родителя — тот, что драйвер передаёт фабрике в LaunchExtras.mcpServers (тот же
   * обработчик, что вызвал бы Claude Code): тестам и стенду звать напрямую; сессии нет или инструмент ей не положен
   * (выключен, воркер, кодекс/ACP) — undefined.
   */
  delegateToolOf(sessionId: string) {
    const seed = this.sessions.get(sessionId)?.seed;
    return seed !== undefined && this.delegateAllowedFor(seed) ? delegateTool(this.delegateDeps(), { callerId: sessionId }) : undefined;
  }

  /**
   * Что фабрика получает сверх seed (ЭП-1): родителю с разрешённым делегированием — MCP-сервер инструмента, воркеру без
   * worktree — read-only. Создаётся на каждый процесс сессии: обработчик знает callerId, а режим серверу выставляет
   * фабрика SDK (setMcpPermissionModeOverride).
   */
  private launchExtras(seed: SessionSeed): LaunchExtras {
    if (!isClaude(seed)) return {}; // кодекс/ACP — делегирования нет (как в бете)
    if (seed.parentSessionId !== undefined) return seed.editable === true ? {} : { readonly: true };
    if (!this.delegateAllowedFor(seed)) return {};
    return { mcpServers: { [DELEGATE_SERVER]: createDelegateServerConfig(this.delegateDeps(), { callerId: seed.id }) } };
  }

  /** Наблюдать кадры сессии (движка и состояния) до отписки; сессии нет — подписка всё равно живёт (воркер вот-вот откроется). */
  watch(sessionId: string, fn: (draft: EventDraft) => void): () => void {
    let set = this.observers.get(sessionId);
    if (!set) { set = new Set(); this.observers.set(sessionId, set); }
    set.add(fn);
    const mine = set;
    return () => { mine.delete(fn); if (mine.size === 0 && this.observers.get(sessionId) === mine) this.observers.delete(sessionId); };
  }

  /** Кадр сессии — наблюдателям (ждущий ход воркера не должен рвать поток сессии своей ошибкой). */
  private notify(sessionId: string, draft: EventDraft): void {
    const set = this.observers.get(sessionId);
    if (!set) return;
    for (const fn of [...set]) { try { fn(draft); } catch { /* наблюдатель — фон */ } }
  }

  /**
   * Возможности уровня 2, которые хост объявит хабу (host.attach.features → ack на hello): перенос сессий (v1 и
   * кусками), панели (файлы, git, порты, терминал) и — когда на машине найден браузер — удалённый браузер. Считается
   * при каждом обращении: хаб переподключился после установки Chromium — увидит `rb` без перезапуска хоста.
   * `delegate` (ЭП-2) — пока делегирование включено (PERIMETER_DELEGATE ≠ 0): по нему пульт показывает раздел «Субагенты».
   */
  get features(): readonly string[] {
    return [
      'session.transfer', PANELS_FEATURE, SERVER_SETTINGS_FEATURE,
      ...(this.o.harnesses !== undefined ? [HARNESS_FEATURE] : []),
      ...(this.panels.rbrowser !== undefined && (this.o.rbAvailable ?? (() => findChromium() !== null))() ? [RB_FEATURE] : []),
      ...(this.delegateOn ? [DELEGATE_FEATURE] : []),
      ...(this.o.accounts !== undefined ? [ACCOUNTS_FEATURE] : []),
      ...(this.o.mcp !== undefined ? [MCP_FEATURE] : []),
      KEYS_FEATURE,
    ];
  }

  /** Хост, в который драйвер кладёт поток: вызывается после создания EngineHost с этим драйвером. */
  attach(host: EngineHost): void {
    this.host = host;
    // кадры терминалов и браузера — подписчику через хаб (host.panel {client, frame}): JSON из terminal.ts / rbrowser.ts → запись канала
    this.panels.route((client, raw, _kind, reliable) => { let frame: HostPanelEvent | null = null; try { frame = JSON.parse(raw) as HostPanelEvent; } catch { /* не бывает: кадр собирает terminal.ts */ } if (frame) host.panel(client, frame, reliable); });
    this.armWarmth();
  }

  /** Проверка памяти по расписанию: не хватает — гасим спокойных по старшинству, занятых не трогаем. N, порог и M — из настроек хоста на момент каждого шага (правка — без рестарта). */
  private armWarmth(): void {
    if (!this.warmth || this.warmthTimer !== null) return;
    const ms = this.warmth.checkMs ?? 30_000;
    const tick = async (): Promise<void> => {
      if (!this.warmthOn) return;
      const w = this.warmth;
      try {
        if (w) {
          await evictUntilFree(() => [...this.sessions.values()]
            .filter((s) => s.engine?.isRunning === true && isCalmState(this.stateOf(s.seed.id)))
            .map((s) => ({ id: s.seed.id, claudeSessionId: s.seed.claudeSessionId, idleForMs: Date.now() - s.touchedAt,
              weightBytes: w.weightOf({ id: s.seed.id, claudeSessionId: s.seed.claudeSessionId, idleForMs: Date.now() - s.touchedAt }) })), w, (id) => this.halt(id));
        }
      } catch (err) {
        this.o.log?.(`[warmth] проверка памяти не удалась (${String((err as Error)?.message ?? err).slice(0, 200)})`);
      }
      if (this.warmthOn) { this.warmthTimer = setTimeout(() => void tick(), ms); this.warmthTimer.unref?.(); }
    };
    this.warmthOn = true;
    this.warmthTimer = setTimeout(() => void tick(), ms);
    this.warmthTimer.unref?.();
  }

  private warmthTimer: NodeJS.Timeout | null = null;
  private warmthOn = false;

  /** Сессии из реестра на диске: регистрируются остывшими, без процесса (сообщение или wake возродят по resume). */
  load(): number {
    const seeds = this.o.store?.load() ?? [];
    this.restore(seeds);
    return seeds.length;
  }

  /** Сессии, известные до хоста: регистрируются остывшими, без процесса. */
  restore(seeds: SessionSeed[]): void {
    for (const seed of seeds) if (!this.sessions.has(seed.id)) this.open({ ...seed }, 'dead');
  }

  /** Слова хоста изменились — в реестр на диске (с коалесценцией; flush — на остановке). */
  private persist(): void { this.o.store?.save(this.seeds()); }

  /** Что хост знает о сессиях — снимок для реестра на диске. */
  seeds(): SessionSeed[] { return [...this.sessions.values()].map((s) => ({ ...s.seed })); }

  /** Новая сессия: регистрируется в хосте и поднимает движок. */
  open(seed: SessionSeed, state: SessionState = 'initializing'): void {
    const host = this.host;
    if (!host) throw new Refusal('HOST_UNAVAILABLE', 'драйвер не подключён к хосту');
    if (this.sessions.has(seed.id)) throw new Refusal('SESSION_EXISTS', `сессия ${seed.id} уже у хоста`);
    host.open(summaryOf(seed, state));
    const s: Live = { seed: { ...seed }, engine: null, pending: new Map(), refs: new Map(), full: new Map(), idleTimer: null, idleSince: null, queueCheck: null, queueFinal: null, touchedAt: Date.now(), wokeUnused: false };
    this.sessions.set(seed.id, s);
    this.persist();
    // первая запись m: хаб узнаёт сессию (реестр-зеркало, клиентам — session.created), даже пока событий нет
    host.meta(seed.id, host.session(seed.id)!.summary);
    // сразу, не дожидаясь окна батча: ответ на cmd:session.new уйдёт после записи — клиент, подписавшийся
    // вслед за созданием, не получит SESSION_NOT_FOUND (хаб применит m раньше ответа)
    host.flush();
    if (state !== 'dead') this.spawn(s, false);
  }

  command(sessionId: string, frame: Record<string, unknown>, ctx?: CommandContext): Promise<CommandResult> {
    const type = String(frame['type'] ?? '');
    return this.exec(sessionId, frame, ctx).then(
      (data): CommandResult => {
        // записи, родившиеся командой (сводка, очередь, реплика), — к хабу сейчас, не дожидаясь окна батча:
        // ответ уйдёт после них, клиент не увидит ack раньше, чем хаб узнает об изменениях
        this.host?.flush();
        return data === undefined ? { ok: true } : { ok: true, data };
      },
      (err: unknown): CommandResult => (err instanceof Refusal
        ? { ok: false, code: err.code, message: err.message, ...(err.data !== undefined ? { data: err.data } : {}) }
        : { ok: false, code: 'INTERNAL', message: `${type}: ${String((err as Error)?.message ?? err).slice(0, 1800)}` }),
    );
  }

  /** Хост останавливается: погасить движки (висящие карточки харнес гасит с отказом сам), пул тёплых, убрать файлы переносов, остановить панели (терминалы, браузеры). */
  async stop(): Promise<void> {
    this.warmthOn = false;
    if (this.warmthTimer !== null) { clearTimeout(this.warmthTimer); this.warmthTimer = null; }
    this.observers.clear();
    for (const s of this.sessions.values()) {
      if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
      await s.engine?.stop().catch(() => undefined);
    }
    this.o.pool?.stop();
    this.o.store?.flush();
    this.transfers.clear();
    await this.panels.stop();
    await this.o.runtimes?.stop().catch(() => undefined);
    // идущие входы в подписку — погасить (процессы Claude Code хоста)
    await this.o.accounts?.loginManager.stopAll().catch(() => undefined);
  }

  /** Клиент хаба ушёл (hub.detach): отписать от всех терминалов и браузеров — они живут дальше. */
  detach(client: string): void { this.panels.detach(client); }

  /** Хаб — другое воплощение: прежних клиентов нет, отписать всех. */
  detachAll(): void { this.panels.detachAll(); }

  // ─── команды ───────────────────────────────────────────────────────────────

  private async exec(id: string, f: Record<string, unknown>, ctx?: CommandContext): Promise<unknown> {
    switch (f['type']) {
      case 'cmd:session.new': return this.create(f);
      case 'cmd:message.send': {
        const images = Array.isArray(f['images']) ? (f['images'] as unknown[]).filter((x): x is string => typeof x === 'string') : undefined;
        return this.send(id, String(f['text'] ?? ''), images, { clientTag: str(f['clientTag']), internal: f['internal'] === true });
      }
      case 'cmd:permission.respond': {
        const s = this.require(id);
        // харнес (Э3-6): ответ вариантом карточки (decision) или ответами на вопросы (answers) — адаптеру как есть
        const decision = str(f['decision']);
        const answers = typeof f['answers'] === 'object' && f['answers'] !== null && !Array.isArray(f['answers'])
          ? Object.fromEntries(Object.entries(f['answers'] as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string')) : undefined;
        const answered = decision !== undefined || answers !== undefined
          ? s.engine?.respondPermission(String(f['requestId'] ?? ''), { ...(decision !== undefined ? { decision } : { decision: 'answered' }), ...(answers !== undefined ? { answers } : {}) } as PermissionAnswer)
          : s.engine?.respondPermission(String(f['requestId'] ?? ''), f['behavior'] === 'deny' ? 'deny' : 'allow', f['updatedInput'], f['updatedPermissions']);
        if (!answered) throw new Refusal('PERMISSION_NOT_FOUND', 'запрос уже отвечен или чужой');
        return undefined;
      }
      case 'cmd:interrupt': {
        const s = this.require(id);
        await s.engine?.interrupt();
        const st = this.stateOf(id);
        if (isBusy(st)) this.setState(id, 'interrupted');
        return undefined;
      }
      case 'cmd:session.settings': return this.settings(id, f);
      // сабагенты (ЭП-1): настройки delegate.json — маршруты хоста, форма ответа беты (wss.ts) обоим уровням
      case 'cmd:delegate.settings': return this.delegateSettings(f);
      case 'cmd:delegate.settings.set': return this.delegateSettings(f);
      // «сколько живут сессии» (22.12): простои и теплота — маршруты хоста, форма { settings } обоим уровням; hello несёт то же
      case 'cmd:server.settings': return this.serverSettingsCommand(f);
      case 'cmd:server.settings.set': return this.serverSettingsCommand(f);
      // аккаунты из окна (ЭП-3): форма и коды — беты, обоим уровням; сервиса нет (хост без реестра) — UNSUPPORTED
      case 'cmd:profile.add':
      case 'cmd:profile.update':
      case 'cmd:profile.remove':
      case 'cmd:profile.check':
      case 'cmd:profile.login.start':
      case 'cmd:profile.login.code':
      case 'cmd:profile.login.cancel':
      case 'cmd:profile.token.start':
      case 'cmd:profile.token.take':
      case 'cmd:profile.models':
      case 'cmd:profile.usage': {
        if (!this.o.accounts) throw new Refusal('UNSUPPORTED', 'управление аккаунтами на этом сервере не настроено (нет реестра профилей)');
        return this.o.accounts.command(f);
      }
      // MCP-серверы аккаунтов (ЭП-5): форма и коды — беты, обоим уровням; сервиса нет — UNSUPPORTED
      case 'cmd:mcp.list':
      case 'cmd:mcp.add':
      case 'cmd:mcp.remove':
      case 'cmd:mcp.login.start':
      case 'cmd:mcp.catalog.search':
      case 'cmd:mcp.shared':
      case 'cmd:mcp.toggle':
      case 'cmd:mcp.shared.add':
      case 'cmd:mcp.shared.remove':
      case 'cmd:mcp.preset': {
        if (!this.o.mcp) throw new Refusal('UNSUPPORTED', 'MCP-серверы на этом сервере не настроены (нет управления аккаунтами)');
        return this.o.mcp.command(f);
      }
      // харнесы (Э3-6): способности и версии бинарников — на месте (--version), harness задан — только он
      case 'cmd:harness.probe': {
        const registry = this.harnessRegistry();
        const all = await registry.refresh();
        const one = str(f['harness']);
        return { harnesses: one !== undefined ? all.filter((h) => h.id === one) : all };
      }
      case 'cmd:session.context': {
        const ctx = await this.require(id).engine?.context();
        if (ctx === null || ctx === undefined) throw new Refusal('CONTEXT_UNAVAILABLE', 'движок не отдал контекст (процесс не запущен?)');
        return ctx;
      }
      case 'cmd:session.wake': {
        const s = this.require(id);
        s.touchedAt = Date.now();
        const st = this.stateOf(id);
        if (st !== 'dead' && st !== 'error') {
          if (st === 'idle') this.armIdle(id, s);
          return { result: 'alive' };
        }
        s.wokeUnused = true;
        this.respawn(id);
        return { result: 'woken' };
      }
      case 'cmd:session.stop': {
        await this.halt(id);
        // остановленная сессия забирает с собой свои терминалы (как в бете)
        this.panels.terminals.closeSession(id);
        return undefined;
      }
      case 'cmd:session.rename': {
        const s = this.require(id);
        const name = str(f['name']);
        if (!name) throw new Refusal('BAD_REQUEST', 'имя сессии пустое');
        s.seed.name = name;
        this.persist();
        this.publishSeed(id);
        return undefined;
      }
      case 'cmd:session.unqueue': {
        const s = this.require(id);
        const queue = this.queueOf(id);
        const qid = String(f['queueId'] ?? '');
        const item = queue.find((x) => x.id === qid);
        if (!item) throw new Refusal('QUEUE_NOT_FOUND', 'такой реплики в очереди нет');
        if (item.sent) throw new Refusal('QUEUE_SENT', 'реплика уже ушла агенту — убрать нельзя');
        this.setQueue(id, queue.filter((x) => x !== item));
        const ref = s.refs.get(qid);
        if (ref !== undefined) this.host?.userStatus(id, ref, 'dropped');
        s.refs.delete(qid);
        s.full.delete(qid);
        return { queue: this.queueOf(id) };
      }
      case 'cmd:session.delete': {
        const s = this.require(id);
        if (isBusy(this.stateOf(id))) throw new Refusal('SESSION_BUSY', 'сессия работает — дождитесь конца хода');
        if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
        await s.engine?.stop().catch(() => undefined);
        // терминалы сессии гасим, как у session.stop
        this.panels.terminals.closeSession(id);
        // ждущие хода воркера (делегирование) узнают об удалении; воркеры удалённого родителя остаются — как в бете
        this.notify(id, { type: 'event:session.state', state: 'dead' });
        this.observers.delete(id);
        this.host?.remove(id);
        this.sessions.delete(id);
        this.persist();
        return undefined;
      }
      // ─── мелкое от беты (ЭП-7): формы и коды — supervisor/src/wss.ts, обоим уровням ───
      case 'cmd:session.archive': return this.archive(id, f['archived'] === true);
      case 'cmd:session.fork': return this.fork(id);
      // картинка результата инструмента: в transcript.get её нет (вес), здесь — одна штука по toolUseId
      case 'cmd:transcript.image': {
        const s = this.require(id);
        const toolUseId = str(f['toolUseId']);
        if (!toolUseId) throw new Refusal('BAD_REQUEST', 'нужен toolUseId — вызов инструмента, чья картинка нужна');
        if (!s.seed.claudeSessionId || !s.seed.cwd) return {};
        const src = await findToolResultImage(this.transcriptOf(s), toolUseId);
        return src ? { src } : {};
      }
      case 'cmd:session.runtime': return { runtime: this.sessionRuntime(id) };
      case 'cmd:env.probe': {
        try {
          return await probeEnv({ ...(this.o.probe ?? {}), live: { count: [...this.sessions.values()].filter((s) => s.engine?.isRunning === true).length, max: null } });
        } catch (err) {
          throw new Refusal('PROBE_FAILED', String((err as Error)?.message ?? err));
        }
      }
      // «С сервера»: ключи пользователя службы — только открытые части; любая ошибка — KEYS_FAILED, как бета
      case 'cmd:keys.list':
      case 'cmd:keys.create':
      case 'cmd:keys.check': return this.keys(f);
      // ─── перенос сессий (transfer.ts; семантика — бета) ───
      case 'cmd:session.export': return this.exportV1(id, f);
      case 'cmd:session.import': return this.importV1(f);
      case 'cmd:session.export.begin': return this.exportBegin(id, f);
      case 'cmd:session.export.read': {
        const offset = f['offset'];
        const length = f['length'];
        const chunk = this.transfers.read(handleOf(f), typeof offset === 'number' ? offset : 0, typeof length === 'number' ? length : TRANSFER_CHUNK_MAX);
        return { data: chunk.data, offset: chunk.offset, bytes: chunk.bytes, eof: chunk.eof };
      }
      case 'cmd:session.export.release': return { released: this.transfers.release(handleOf(f)) };
      case 'cmd:session.import.begin': return this.importBegin(f);
      case 'cmd:session.import.chunk': return this.transfers.append(handleOf(f), decodeChunk(String(f['data'] ?? '')));
      case 'cmd:session.import.commit': return this.importCommit(handleOf(f));
      // ─── панели (panels/; семантика и форма — бета, кадры v1 идут и старому окну) ───
      case 'cmd:fs.list':
      case 'cmd:fs.read':
      case 'cmd:git.status':
      case 'cmd:net.ports':
        return this.panel(f);
      // терминал: подписчик — соединение клиента, от которого пришла команда (hub.command.client)
      case 'cmd:term.open':
      case 'cmd:term.attach':
      case 'cmd:term.list':
      case 'cmd:term.input':
      case 'cmd:term.resize':
      case 'cmd:term.close': {
        const client = ctx?.client;
        if (!client) throw new Refusal('BAD_REQUEST', 'команды терминала идут от клиента: хаб не прислал id соединения');
        return this.panel(f, this.panels.sinkOf(client));
      }
      // удалённый браузер (Э3-3): подписчик — то же соединение клиента (кадры event:rb.frame/state/exit — ему)
      case 'cmd:rb.open':
      case 'cmd:rb.list':
      case 'cmd:rb.attach':
      case 'cmd:rb.ack':
      case 'cmd:rb.navigate':
      case 'cmd:rb.input':
      case 'cmd:rb.resize':
      case 'cmd:rb.close': {
        const client = ctx?.client;
        if (!client) throw new Refusal('BAD_REQUEST', 'команды браузера идут от клиента: хаб не прислал id соединения');
        return this.panel(f, this.panels.sinkOf(client));
      }
      // нагрузка машины: сессия в шапке — диск там, где её cwd; без сессии — корень хранилища или рабочая папка хоста;
      // пул тёплых (ЭП-6) — добавкой pool {warm, target}, когда пул есть (уровень 2 читает её для «Общие»)
      case 'cmd:sys.stats': {
        const stats = await this.panels.stats(this.diskRootOf(id));
        const pool = this.pool;
        return pool ? { ...stats, pool } : stats;
      }
      default:
        throw new Refusal('UNSUPPORTED', `хост движков не исполняет ${String(f['type'] ?? '—')}`);
    }
  }

  /**
   * Команда панели: PanelError → Refusal с тем же кодом (клиенту — err с ним, как в бете); прочее — INTERNAL (command).
   * subscriber — подписчик потока терминала и браузера (sink клиента) для cmd:term.open/attach и cmd:rb.*. Терминал открывался, а клиент за
   * это время ушёл (hub.detach уже прошёл) — отписать закрывшийся sink, как бета делала в finally по закрытому сокету.
   */
  private async panel(f: Record<string, unknown>, subscriber?: ClientSink): Promise<unknown> {
    // путь — как в схеме: fs.list без path — корень (хаб разбирает кадр схемой и ставит умолчание; здесь — на случай прямого вызова)
    const frame = { ...f, ...(typeof f['path'] !== 'string' && f['type'] === 'cmd:fs.list' ? { path: '' } : {}) } as PanelCmd;
    try {
      return await this.panels.handle(frame, subscriber);
    } catch (err) {
      if (err instanceof PanelError) throw new Refusal(err.code, err.message);
      throw err;
    } finally {
      // браузер открывался, а клиент за это время ушёл (hub.detach уже прошёл) — отписать закрывшийся sink, как терминал
      if (subscriber?.closed) { this.panels.terminals.unsubscribe(subscriber); this.panels.rbrowser?.unsubscribe(subscriber); }
    }
  }

  /** Где мерить диск в cmd:sys.stats: cwd сессии из шапки кадра; нет — корень хранилища (host-main), иначе process.cwd(). */
  private diskRootOf(sessionId: string): string {
    return this.sessions.get(sessionId)?.seed.cwd || this.o.diskRoot?.() || process.cwd();
  }

  private create(f: Record<string, unknown>): { sessionId: string } {
    const id = randomUUID();
    const name = str(f['name']);
    const model = str(f['model']);
    const permissionMode = str(f['permissionMode']);
    const profile = str(f['profile']);
    const projectId = str(f['projectId']);
    const harness = str(f['harness']);
    const effort = f['effort'];
    if (harness !== undefined && harness !== 'claude') this.assertHarness(harness, profile);
    // дочерняя сессия-воркер (UI не шлёт: нужно тестам и демо-стенду, как в бете): родитель — только существующая сессия
    const parentSessionId = str(f['parentSessionId']);
    if (parentSessionId !== undefined && !this.sessions.has(parentSessionId)) throw new Refusal('SESSION_NOT_FOUND', `нет сессии ${parentSessionId}`);
    this.open({
      id,
      ...(name !== undefined ? { name } : {}),
      cwd: str(f['cwd']) ?? process.cwd(),
      ...(model !== undefined ? { model } : {}),
      ...(permissionMode !== undefined ? { permissionMode } : {}),
      ...(profile !== undefined ? { profile } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(effort !== undefined && effort !== null ? { effort: effort as EffortLevel } : {}),
      ...(f['ultracode'] === true ? { ultracode: true } : {}),
      ...(typeof f['compactWindow'] === 'number' ? { compactWindow: f['compactWindow'] } : {}),
      ...(harness !== undefined ? { harness } : {}),
      // Codex-сессия несёт и provider (старый клиент уровня 1 узнаёт её так), и harness (новый) — как в бете
      ...(harness === 'codex' ? { provider: 'codex' as const } : {}),
      ...(parentSessionId !== undefined ? { parentSessionId } : {}),
      ...(str(f['agentOf']) !== undefined ? { agentOf: str(f['agentOf']) } : {}),
    });
    return { sessionId: id };
  }

  private harnessRegistry(): HarnessRegistryLike {
    if (!this.o.harnesses) throw new Refusal('HARNESS_UNAVAILABLE', 'харнесы на этом сервере не настроены (нет реестра харнесов)');
    return this.o.harnesses;
  }

  /** Судья session.new { harness } (как бета): незнакомый — UNKNOWN_HARNESS, не установленный или без рантайма у аккаунта — словами. */
  private assertHarness(harness: string, profile: string | undefined): void {
    const registry = this.o.harnesses;
    if (!registry) throw new Refusal('HARNESS_UNAVAILABLE', 'харнесы на этом сервере не настроены (нет реестра харнесов)');
    const h = registry.get(harness);
    if (!h) throw new Refusal('UNKNOWN_HARNESS', `харнес «${harness}» серверу не известен`);
    if (!h.installed) throw new Refusal('HARNESS_UNAVAILABLE', harnessInstallHint(harness));
    if (this.runtimeOf(harness, profile) === undefined) {
      throw new Refusal('HARNESS_UNAVAILABLE', harness === 'codex'
        ? `у аккаунта ${profile ?? 'по умолчанию'} нет папки Codex (CODEX_HOME) — сессию codex не поднять`
        : `у аккаунта ${profile ?? 'по умолчанию'} нет процесса агента «${h.name}»`);
    }
  }

  private runtimeOf(harness: string, profile: string | undefined): HarnessRuntime | undefined {
    return this.o.runtimes?.get(harness, profile);
  }

  private async settings(id: string, f: Record<string, unknown>): Promise<Record<string, unknown>> {
    const s = this.require(id);
    const e = s.engine;
    if (f['profile'] !== undefined) throw new Refusal('UNSUPPORTED', 'смена аккаунта сессии — пока не в хосте движков');
    if (typeof f['model'] === 'string') {
      if (e && !(await e.setModel(f['model']))) throw new Refusal('UNSUPPORTED', 'харнес не меняет модель на лету');
      s.seed.model = f['model'];
    }
    if (typeof f['permissionMode'] === 'string') {
      if (e) await e.setPermissionMode(f['permissionMode']);
      s.seed.permissionMode = f['permissionMode'];
    }
    if (f['effort'] !== undefined || f['ultracode'] !== undefined) {
      const effort = f['effort'] === null ? undefined : f['effort'] !== undefined ? (f['effort'] as EffortLevel) : s.seed.effort;
      // как в бете (f.ultracode ?? cur.ultracode): кадр без ultracode (например, только effort) его не трогает
      const ultracode = f['ultracode'] === undefined ? s.seed.ultracode === true : f['ultracode'] === true;
      // остывшей сессии — только в реестр: возьмёт следующий процесс; лимит ответа аккаунта меняется вместе с усилием
      // (настройка «на xhigh и выше» — как в бете); аккаунтов нет — только усилие и ultracode
      const limit = this.o.accounts?.envs.outputTokens(s.seed.profile, effort);
      if (e && !(await e.applyFlags({ effortLevel: effort ?? null, ultracode, ...(limit !== undefined ? { outputTokens: limit } : {}) }))) throw new Refusal('UNSUPPORTED', 'харнес не меняет усилие на лету');
      if (effort === undefined) delete s.seed.effort; else s.seed.effort = effort;
      if (ultracode) s.seed.ultracode = true; else delete s.seed.ultracode;
    }
    if (f['compactWindow'] !== undefined) {
      if (f['compactWindow'] === null) delete s.seed.compactWindow; else s.seed.compactWindow = f['compactWindow'] as number;
    }
    this.persist();
    this.publishSeed(id);
    return {};
  }

  /**
   * Настройки сабагентов (ЭП-1; форма и коды — бета, wss.ts): чтение — текущие; set — переданные поля (null — «как у
   * родителя»), режим — только из известного списка (его же предлагает селектор в настройках), иначе BAD_MODE.
   * Новые воркеры берут настройки сразу: инструмент читает их при вызове. Ответ — формы беты обоим уровням.
   */
  private delegateSettings(f: Record<string, unknown>): DelegateSettings {
    if (f['type'] === 'cmd:delegate.settings.set') {
      const mode = f['mode'];
      if (mode !== undefined && mode !== null && (typeof mode !== 'string' || !(DELEGATE_MODES as readonly string[]).includes(mode))) {
        throw new Refusal('BAD_MODE', `режим «${String(mode)}» неизвестен; доступны: ${DELEGATE_MODES.join(', ')}`);
      }
      const next = this.delegatePrefs.set({
        ...(f['account'] !== undefined ? { account: typeof f['account'] === 'string' ? f['account'] : null } : {}),
        ...(mode !== undefined ? { mode: typeof mode === 'string' ? mode : null } : {}),
      });
      this.o.log?.(`[delegate] настройки сабагентов: аккаунт ${next.account ?? 'как у родителя'}, режим ${next.mode ?? 'как у родителя'}`);
    }
    return delegateSettingsSchema.parse(this.delegatePrefs.get());
  }

  // ─── перенос сессий между серверами ───────────────────────────────────────

  /** Папка Claude Code аккаунта сессии: транскрипты живут в <config>/projects/<слаг cwd>/<claudeSessionId>.jsonl. */
  private configDirOf(profile: string | undefined): string {
    return (this.o.claudeConfigDir ?? (() => process.env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude')))(profile);
  }

  /** Транскрипт сессии: ещё нет истории — EMPTY_SESSION (переносить нечего). */
  private transcriptOf(s: Live): string {
    if (!s.seed.claudeSessionId || !s.seed.cwd) throw new Refusal('EMPTY_SESSION', 'у сессии ещё нет истории — переносить нечего');
    return transcriptPath(this.configDirOf(s.seed.profile), s.seed.cwd, s.seed.claudeSessionId);
  }

  /** Спокойную можно переносить: между ходами, после Esc, остывшую; работающую (ход, карточка, вопрос) — нет. */
  private assertCalm(id: string): void {
    const st = this.stateOf(id);
    if (st !== 'idle' && st !== 'dead' && st !== 'interrupted') throw new Refusal('SESSION_BUSY', 'сессия работает — дождитесь конца хода');
  }

  /**
   * Сессия уехала: процесс гаснет (dead), запись уходит в архив с пометкой «переехала → to», очередь — прочь
   * (ждущие реплики остались бы висеть у архивной записи). За время остановки сессию могли возродить сообщением —
   * тогда её не трогаем (busy).
   */
  private async markMoved(id: string, to: string): Promise<void> {
    const s = this.require(id);
    this.assertCalm(id);
    await this.halt(id);
    if (this.stateOf(id) !== 'dead') throw new Refusal('SESSION_BUSY', 'сессия работает — дождитесь конца хода');
    s.seed.archived = true;
    s.seed.movedTo = to;
    s.refs.clear();
    s.full.clear();
    this.setQueue(id, []);
    this.persist();
    this.publishSeed(id);
  }

  /** Слова источника о сессии — сводка (уже «переехавшая») плюс то, чего в сводке нет: claudeSessionId и cwd. */
  private exportMeta(id: string): ExportMeta {
    const s = this.sessions.get(id)!;
    const { queue: _q, ...summary } = summaryOf(s.seed, this.stateOf(id) ?? 'dead');
    return { ...summary, claudeSessionId: s.seed.claudeSessionId!, cwd: s.seed.cwd! };
  }

  private targetOf(f: Record<string, unknown>): string {
    const to = str(f['to']);
    if (!to) throw new Refusal('BAD_REQUEST', 'нужна метка среды-цели (to) — с ней сессия уйдёт в архив');
    return to;
  }

  /** v1-форма (старое окно): транскрипт целиком в кадре — до TRANSFER_V1_MAX_BYTES, тяжелее — кусками (v2). */
  private async exportV1(id: string, f: Record<string, unknown>): Promise<Record<string, unknown>> {
    const to = this.targetOf(f);
    const s = this.require(id);
    this.assertCalm(id);
    const text = readTranscriptWhole(this.transcriptOf(s));
    const state = await this.transfers.stateOf(s.seed.cwd!);
    await this.markMoved(id, to);
    return { sessionId: id, transcript: text, headCommit: state.headCommit, patch: state.patch, untracked: state.untracked, meta: this.exportMeta(id) };
  }

  /** v2-форма: файл копируется под ручку, читается кусками (export.read) и отпускается (export.release). */
  private async exportBegin(id: string, f: Record<string, unknown>): Promise<Record<string, unknown>> {
    const to = this.targetOf(f);
    const s = this.require(id);
    this.assertCalm(id);
    const made = await this.transfers.exportFile(this.transcriptOf(s));
    try {
      const state = await this.transfers.stateOf(s.seed.cwd!);
      await this.markMoved(id, to);
      return {
        handle: made.handle, bytes: made.bytes, sha256: made.sha256, headCommit: state.headCommit,
        ...(state.patch !== null ? { patch: state.patch } : {}), ...(state.patchOmitted ? { patchOmitted: true } : {}),
        untracked: state.untracked, meta: this.exportMeta(id), chunkMax: TRANSFER_CHUNK_MAX,
      };
    } catch (err) {
      this.transfers.release(made.handle); // сессия не пометилась (успела возродиться) — ручка не висит до таймаута
      throw err;
    }
  }

  /** Поля сеанса из кадра импорта (v1 и v2 — одни); проект по имени разрешает хаб до хоста, хосту нужно cwd. */
  private importSpec(f: Record<string, unknown>): ImportSpec {
    const name = str(f['name']);
    const claudeSessionId = str(f['claudeSessionId']);
    const movedFrom = str(f['movedFrom']);
    if (!name || !claudeSessionId || !movedFrom) throw new Refusal('BAD_REQUEST', 'нужны name, claudeSessionId и movedFrom');
    if (f['project'] !== undefined) throw new Refusal('UNSUPPORTED', 'хост не знает проектов по имени — пришлите projectId и cwd (хаб подставляет их сам)');
    const cwd = str(f['cwd']);
    const projectId = str(f['projectId']);
    if (projectId !== undefined && cwd === undefined) throw new Refusal('UNSUPPORTED', 'хост не знает папку проекта — пришлите cwd (хаб подставляет путь проекта)');
    const effort = str(f['effort']);
    return {
      name, claudeSessionId, movedFrom,
      cwd: cwd ?? process.cwd(),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(str(f['model']) !== undefined ? { model: str(f['model']) } : {}),
      ...(str(f['permissionMode']) !== undefined ? { permissionMode: str(f['permissionMode']) } : {}),
      ...(str(f['profile']) !== undefined ? { profile: str(f['profile']) } : {}),
      ...(effort !== undefined ? { effort: effort as EffortLevel } : {}),
      ...(f['ultracode'] === true ? { ultracode: true } : {}),
      ...(str(f['patch']) !== undefined ? { patch: str(f['patch'])! } : {}),
      ...(str(f['baseCommit']) !== undefined ? { baseCommit: str(f['baseCommit'])! } : {}),
    };
  }

  /** Аккаунт цели: имя должно быть среди профилей хоста (profiles.json); реестра нет — аккаунт один, любое имя чужое. */
  private checkProfile(profile: string | undefined): void {
    if (profile === undefined) return;
    if (!(this.o.profiles?.list() ?? []).includes(profile)) throw new Refusal('UNKNOWN_PROFILE', `профиля «${profile}» нет на этом сервере`);
  }

  /** v1-форма (старое окно): транскрипт одним куском в кадре — хаб пропускает тяжёлый кадр (BULKY_COMMANDS). */
  private async importV1(f: Record<string, unknown>): Promise<Record<string, unknown>> {
    const transcript = str(f['transcript']);
    if (!transcript) throw new Refusal('BAD_REQUEST', 'нужен transcript (jsonl одним куском)');
    return this.importSession(this.importSpec(f), { text: transcript });
  }

  /** v2-форма: проверки, которым не нужно тело (аккаунт, база патча), — до передачи; commit сверяет базу снова. */
  private async importBegin(f: Record<string, unknown>): Promise<{ handle: string; chunkMax: number }> {
    const spec = this.importSpec(f);
    const bytes = f['bytes'];
    const sha256 = str(f['sha256']);
    if (typeof bytes !== 'number' || !Number.isInteger(bytes) || bytes <= 0 || !sha256) throw new Refusal('BAD_REQUEST', 'нужны bytes (сколько придёт) и sha256 файла');
    this.checkProfile(spec.profile);
    await this.transfers.checkBase(spec.cwd, spec.patch, spec.baseCommit);
    return { ...this.transfers.importFile(bytes, sha256, spec), chunkMax: TRANSFER_CHUNK_MAX };
  }

  /** Файл сверен (размер, сумма) — заводим сессию из слов begin; файл приёма убирается в любом случае. */
  private async importCommit(handle: string): Promise<{ sessionId: string; session: SessionSummaryWithQueueV2 }> {
    const taken = await this.transfers.takeImport(handle);
    try {
      return await this.importSession(taken.meta as ImportSpec, { file: taken.file });
    } finally {
      taken.remove();
    }
  }

  /**
   * Импорт (общее для v1 и v2), как в бете: аккаунт цели → патч правок на ту же базу (git apply --check, apply) →
   * транскрипт в папку слага здешнего cwd с переписанным cwd внутри записей → сессия остывшей (dead) с movedFrom;
   * хаб узнаёт записью m и рассылает session.created.
   */
  private async importSession(spec: ImportSpec, body: { text: string } | { file: string }): Promise<{ sessionId: string; session: SessionSummaryWithQueueV2 }> {
    this.checkProfile(spec.profile);
    const to = transcriptPath(this.configDirOf(spec.profile), spec.cwd, spec.claudeSessionId);
    const fail = (what: string, err: unknown): Refusal => (err instanceof Refusal ? err : new Refusal('IMPORT_FAILED', `${what}: ${String((err as Error)?.message ?? err).slice(0, 300)}`));
    try {
      if (spec.patch !== undefined) {
        await this.transfers.checkBase(spec.cwd, spec.patch, spec.baseCommit);
        await this.transfers.applyPatch(spec.cwd, spec.patch);
      }
      mkdirSync(dirname(to), { recursive: true });
      if ('text' in body) writeFileSync(to, retargetTranscript(body.text, spec.cwd), { encoding: 'utf8', mode: 0o600 });
      else await retargetTranscriptFile(body.file, to, spec.cwd);
    } catch (err) {
      throw fail('не удалось принять сессию', err);
    }
    const id = randomUUID();
    try {
      this.open({
        id, name: spec.name, cwd: spec.cwd, claudeSessionId: spec.claudeSessionId, movedFrom: spec.movedFrom,
        ...(spec.projectId !== undefined ? { projectId: spec.projectId } : {}),
        ...(spec.model !== undefined ? { model: spec.model } : {}),
        ...(spec.permissionMode !== undefined ? { permissionMode: spec.permissionMode } : {}),
        ...(spec.profile !== undefined ? { profile: spec.profile } : {}),
        ...(spec.effort !== undefined ? { effort: spec.effort } : {}),
        ...(spec.ultracode === true ? { ultracode: true } : {}),
      }, 'dead');
    } catch (err) {
      rmSync(to, { force: true });
      throw fail('не удалось завести сессию', err);
    }
    return { sessionId: id, session: this.host!.session(id)!.summary };
  }

  // ─── мелкое от беты (ЭП-7) ────────────────────────────────────────────────

  /**
   * «С сервера» (форма и коды — бета): список открытых ключей → { keys }, новый ключ → { key }, проверка входа в GitHub →
   * { ok, login?, message, hostKeysAdded }. Домашняя папка и запускатель — опции keys (по умолчанию ~/.ssh пользователя
   * процесса и настоящие ssh/ssh-keygen). Любая ошибка — KEYS_FAILED: окно показывает текст.
   */
  private async keys(f: Record<string, unknown>): Promise<Record<string, unknown>> {
    const home = this.o.keys?.home ?? homedir;
    const run = this.o.keys?.run ?? runCmd;
    try {
      if (f['type'] === 'cmd:keys.list') return { keys: await listKeys(home(), run) };
      if (f['type'] === 'cmd:keys.create') return { key: await createKey(home(), run) };
      return checkGithub(home(), run);
    } catch (err) {
      throw new Refusal('KEYS_FAILED', String((err as Error)?.message ?? err));
    }
  }

  /** Поля сеанса, которые форк копирует у источника (бета: spawnInfo) — без id, имени, состояния, пометок архива/переезда, воркера. */
  private static spawnInfoOf(seed: SessionSeed): Pick<SessionSeed, 'cwd' | 'model' | 'permissionMode' | 'profile' | 'effort' | 'ultracode' | 'compactWindow' | 'provider' | 'harness'> {
    return {
      cwd: seed.cwd,
      ...(seed.model !== undefined ? { model: seed.model } : {}),
      ...(seed.permissionMode !== undefined ? { permissionMode: seed.permissionMode } : {}),
      ...(seed.profile !== undefined ? { profile: seed.profile } : {}),
      ...(seed.effort !== undefined ? { effort: seed.effort } : {}),
      ...(seed.ultracode === true ? { ultracode: true } : {}),
      ...(seed.compactWindow !== undefined ? { compactWindow: seed.compactWindow } : {}),
      ...(seed.provider !== undefined ? { provider: seed.provider } : {}),
      ...(seed.harness !== undefined ? { harness: seed.harness } : {}),
    };
  }

  /**
   * Форк (бета: manager.fork): новая сессия с копией истории до текущего момента — та же папка, модель, режим, аккаунт,
   * усилие, окно и проект, имя «форк · <имя>», без claudeSessionId и с forkOf; поднимается сразу (initializing → idle),
   * новый claudeSessionId придёт в event:session.init. Отказ — FORK_IMPOSSIBLE (один код на все случаи, как бета): сессии нет,
   * у неё ещё нет claudeSessionId, форк не сконфигурирован (нет forkFactory) либо это не Claude-харнес (историю Codex/ACP
   * так скопировать нельзя; в бете такой форк ушёл бы в SDK с чужим id). Работающая сессия форкается, как в бете.
   */
  private fork(id: string): { sessionId: string } {
    const src = this.sessions.get(id);
    const why = new Refusal('FORK_IMPOSSIBLE', 'сессия не найдена, ещё без claudeSessionId или форк не сконфигурирован');
    if (!src || !this.host?.session(id)) throw why;
    if (!src.seed.claudeSessionId || !this.o.forkFactory || !isClaude(src.seed)) throw why;
    const forkOf = src.seed.claudeSessionId;
    const newId = randomUUID();
    this.open({
      id: newId,
      name: `форк · ${summaryOf(src.seed, this.stateOf(id) ?? 'dead').name}`,
      ...SessionDriver.spawnInfoOf(src.seed),
      ...(src.seed.projectId !== undefined ? { projectId: src.seed.projectId } : {}),
      forkOf,
    });
    return { sessionId: newId };
  }

  /**
   * Архив (бета: manager.setArchived): сессия уезжает вниз сайдбара, из архива возвращается без потерь — флаг в реестре,
   * процесс не трогаем. Вернуть из архива = отменить несостоявшийся переезд: пометка «переехала → …» (movedTo) уходит.
   * Ответ — { session } как в бете (старое окно читает его из ack); уровень 2 узнаёт записью m (event:session.updated).
   */
  private archive(id: string, archived: boolean): { session: SessionSummaryWithQueueV2 } {
    const s = this.require(id);
    if (archived) s.seed.archived = true;
    else { delete s.seed.archived; delete s.seed.movedTo; }
    this.persist();
    this.publishSeed(id);
    return { session: this.host!.session(id)!.summary };
  }

  /**
   * Чем запущена сессия (бета: cmd:session.runtime; форма sessionRuntimeSchema): то, что уйдёт в Claude Code при старте
   * процесса — модель (своя или аккаунта), окно автокомпакта (сессия → аккаунт → решает Claude Code), лимит ответа по
   * усилию (число через CLAUDE_CODE_MAX_OUTPUT_TOKENS; null — дефолт Claude Code), режим размышлений (PERIMETER_THINKING_DISPLAY),
   * усилие (null — по умолчанию), ultracode (включён и разрешён аккаунтом), режим разрешений. Считается теми же правилами,
   * что claudeLaunch (tasks.ts) — одно место правды о запуске; в v2 у записи профиля нет defaultEffort (бета брала его) — null.
   */
  private sessionRuntime(id: string): SessionRuntime {
    const s = this.require(id);
    const name = s.seed.profile;
    const envs = this.o.profiles;
    const view = envs?.views?.().find((p) => p.name === name);
    const model = s.seed.model ?? view?.model;
    const window = s.seed.compactWindow ?? view?.compactWindow;
    // лимит ответа: как claudeLaunch — ProfileEnvs.outputTokens (та же формула outputTokensFor), без реестра — по записи или null
    const out = outputTokensFor(view, s.seed.effort);
    const th = thinkingOption();
    return {
      ...(model !== undefined ? { model } : {}),
      ...(window !== undefined ? { window } : {}),
      outputTokens: typeof out === 'number' ? out : null,
      thinking: th?.type === 'adaptive' ? 'adaptive' : th?.type === 'enabled' ? 'enabled' : 'default',
      ...(th && 'display' in th && th.display !== undefined ? { thinkingDisplay: th.display } : {}),
      effort: s.seed.effort ?? null,
      ultracode: s.seed.ultracode === true && (this.profileEnvs?.ultracodeAllowed(name) ?? view?.ultracode ?? true),
      ...(s.seed.permissionMode !== undefined ? { permissionMode: s.seed.permissionMode } : {}),
    };
  }

  // ─── реплики и очередь ─────────────────────────────────────────────────────

  /**
   * Реплика человека. Остывшая — сначала возрождается. В занятой (ход, карточка) — уходит в очередь CLI, а в сводке
   * остаётся «в очереди», пока ход не кончится; окно закрывается — реплика не теряется со смертью процесса.
   * В ленте реплика — элемент user: «взята агентом» сразу, из очереди — на конце хода; снятая из очереди — «снята».
   */
  private send(id: string, text: string, images: string[] | undefined, o: { clientTag?: string; internal?: boolean }): Record<string, unknown> {
    const s = this.require(id);
    const before = this.stateOf(id);
    const busy = isBusy(before);
    if (before === 'dead' || before === 'error') {
      this.respawn(id);
      this.flushQueue(id, s);
    }
    if (!s.engine) throw new Refusal('ENGINE_DOWN', 'движок сессии не запущен');
    s.engine.send(text, images);
    s.touchedAt = Date.now();
    const ref = this.host?.user(id, text, {
      ...(images !== undefined && images.length > 0 ? { images: images.length } : {}),
      ...(o.clientTag !== undefined ? { clientTag: o.clientTag } : {}),
      ...(o.internal ? { internal: true } : {}),
    });
    const queue = this.queueOf(id);
    if (ref !== undefined && busy && !o.internal) {
      const qid = o.clientTag !== undefined && !queue.some((x) => x.id === o.clientTag) ? o.clientTag : randomUUID();
      s.refs.set(qid, ref);
      s.full.set(qid, { text, ...(images !== undefined && images.length > 0 ? { images } : {}) });
      this.setQueue(id, [...queue, {
        id: qid, text: text.length > FEED_QUEUE_TEXT_MAX ? text.slice(0, FEED_QUEUE_TEXT_MAX) : text,
        ...(text.length > FEED_QUEUE_TEXT_MAX ? { truncated: true } : {}),
        ...(images !== undefined && images.length > 0 ? { images: images.length } : {}),
        ts: Date.now(), sent: true,
      }]);
    } else if (ref !== undefined) {
      this.host?.userStatus(id, ref, 'sent');
    }
    // после возрождения сессия уже «запускается»: ход начинается с неё, а не с прежнего dead
    const st = this.stateOf(id);
    if (st === 'idle' || st === 'initializing') this.setState(id, 'working');
    const now = this.queueOf(id);
    return now.length > 0 ? { queue: now } : {};
  }

  /** Реплики, ждавшие запуска процесса (процесс умер, агент их не взял), — агенту, в порядке очереди. */
  private flushQueue(id: string, s: Live): number {
    let waiting = this.queueOf(id).filter((x) => !x.sent);
    if (!s.engine || waiting.length === 0) return 0;
    // процесс умер, но агент мог успеть взять реплику (транскрипт знает) — повторять её не нужно
    waiting = this.dropTaken(id, s, waiting);
    if (waiting.length === 0) return 0;
    const gone = new Set(waiting.map((x) => x.id));
    for (const x of waiting) {
      const full = s.full.get(x.id);
      s.engine.send(full?.text ?? x.text, full?.images);
    }
    this.setQueue(id, this.queueOf(id).map((x) => (gone.has(x.id) ? { ...x, sent: true } : x)));
    return waiting.length;
  }

  /** Перед повтором ждущих реплик — полный проход транскрипта: взята могла быть час назад, за пределами хвоста. */
  private dropTaken(id: string, s: Live, candidates: QueuedMessageV2[]): QueuedMessageV2[] {
    const probe = this.probeOf(s);
    if (!probe) return candidates;
    const taken = probe(id, Math.min(...candidates.map((q) => q.ts)) - 2000, true);
    const used = new Set<number>();
    const gone = candidates.filter((q) => this.isTaken(q, s, taken, used));
    if (gone.length === 0) return candidates;
    this.closeQueue(id, s, gone);
    return candidates.filter((q) => !gone.includes(q));
  }

  /** Сверка с задержкой: агент забирает реплики из своей очереди, когда шаг хода прошёл или ход кончился. */
  private scheduleQueueCheck(id: string, s: Live, delayMs = 300): void {
    if (s.queueCheck) return; // уже назначена — не отодвигаем: при частых событиях иначе не сработает никогда
    if (this.queueOf(id).length === 0) return;
    s.queueCheck = setTimeout(() => {
      s.queueCheck = null;
      const cur = this.sessions.get(id);
      if (cur) this.confirmQueue(id, cur, false);
    }, delayMs);
    s.queueCheck.unref?.();
  }

  /**
   * Сверка очереди. С транскриптом: взятые агентом реплики уходят из очереди; на конце хода транскрипт молчит —
   * Claude Code к этому моменту забрал свою очередь, закрываем. Без транскрипта (нет пробника или ещё нет
   * claudeSessionId) — закрываем на конце хода. Сразу после итога хода не закрываем: процесс, умерший следом,
   * не успев взять реплику, вернёт её в «ждёт запуска» (ENGINE_EXIT).
   */
  private confirmQueue(id: string, s: Live, atTurnEnd: boolean): void {
    const queue = this.queueOf(id);
    if (queue.length === 0) return;
    const st = this.stateOf(id);
    const turnOver = st === 'idle' || st === 'interrupted';
    const probe = this.probeOf(s);
    if (!probe) {
      if (turnOver) this.closeQueue(id, s, queue);
      return;
    }
    const taken = probe(id, Math.min(...queue.map((q) => q.ts)) - 2000);
    if (taken.length === 0 && atTurnEnd && turnOver) {
      this.closeQueue(id, s, queue);
      return;
    }
    const used = new Set<number>();
    const gone = queue.filter((q) => this.isTaken(q, s, taken, used));
    if (gone.length === 0) return; // ничего нового не взято — проверим на следующем шаге
    this.closeQueue(id, s, gone);
  }

  private probeOf(s: Live): SessionDriverOptions['queueTakenProbe'] {
    return s.seed.claudeSessionId === undefined ? undefined : this.o.queueTakenProbe;
  }

  /** Реплика очереди — среди взятых агентом: сверяем полный текст (в очереди превью) и число картинок. */
  private isTaken(q: QueuedMessageV2, s: Live, taken: TakenMessage[], used: Set<number>): boolean {
    const full = s.full.get(q.id);
    return takenHas({ text: full?.text ?? q.text, ts: q.ts, imageCount: full?.images?.length ?? q.images ?? 0 }, taken, used);
  }

  /** Реплики покидают очередь: отданные агенту помечаются взятыми (снятые — не трогаем: они уже помечены). */
  private closeQueue(id: string, s: Live, gone: QueuedMessageV2[]): void {
    for (const x of gone) {
      const ref = s.refs.get(x.id);
      if (ref !== undefined && x.sent) this.host?.userStatus(id, ref, 'sent');
      s.refs.delete(x.id);
      s.full.delete(x.id);
    }
    this.setQueue(id, this.queueOf(id).filter((x) => !gone.includes(x)));
  }

  /** Процесс умер: отложенные сверки отменяются, отданные агенту, но не взятые реплики снова ждут запуска. */
  private revertQueue(id: string, s: Live): void {
    if (s.queueCheck) { clearTimeout(s.queueCheck); s.queueCheck = null; }
    if (s.queueFinal) { clearTimeout(s.queueFinal); s.queueFinal = null; }
    const queue = this.queueOf(id);
    if (!queue.some((x) => x.sent)) return;
    this.setQueue(id, queue.map((x) => (x.sent ? { ...x, sent: false } : x)));
  }

  private queueOf(id: string): QueuedMessageV2[] { return this.host?.session(id)?.summary.queue ?? []; }

  /** Очередь — в сводке; пустая уходит из сводки целиком (очередь меняется чаще сведений). */
  private setQueue(id: string, queue: QueuedMessageV2[]): void {
    if (!this.host?.session(id)) return;
    this.host.meta(id, { queue: queue.length > 0 ? queue : undefined });
  }

  // ─── движок ────────────────────────────────────────────────────────────────

  private spawn(s: Live, resume: boolean): void {
    const id = s.seed.id;
    s.pending.clear();
    // харнес ≠ claude — рантайм на аккаунт (Э3-6): открытие нити асинхронное, всё это время сессия initializing; seed с
    // claudeSessionId (родной id нити) — возобновление: thread/resume / session/load без потери истории. Рантайма у
    // аккаунта нет — как раньше, фабрика Claude
    const runtime = isClaude(s.seed) ? undefined : this.runtimeOf(harnessOf(s.seed), s.seed.profile);
    let engine: SessionEngine;
    if (runtime) {
      const { harness: _h, ...spawn } = s.seed;
      engine = this.makeEngine(id, { runtime, spawn });
    } else {
      const extra = this.launchExtras(s.seed);
      const fresh = !(resume && s.seed.claudeSessionId !== undefined);
      // делегирование (ЭП-1): родителю — MCP-сервер инструмента, воркеру без ветки — read-only; фабрика применяет сама
      const seed = { ...s.seed };
      // форк (ЭП-7): своя история ещё не начиналась (нет claudeSessionId), есть forkOf и фабрика форка — поднимает её
      // (resume + forkSession: копия истории источника); остывшую после рестарта без фабрики форка поднимет обычная фабрика
      const fork = fresh && s.seed.forkOf !== undefined;
      const cold = (): EngineQueryFactory => (fork && this.o.forkFactory ? this.o.forkFactory : fresh ? this.o.factory : this.o.resumeFactory ?? this.o.factory)(seed, extra);
      // пул (ЭП-6): новая Claude-сессия без делегирования (in-process MCP фиксируется на prewarm) и без read-only (контракт
      // холодной фабрики) забирает тёплый слот своего аккаунта; cold — только при отказе claim: сессия стартует ею, реплики
      // не теряются. Возобновление (wake/respawn с claudeSessionId) и форк (ЭП-7) — холодно: claim не умеет resume
      const warm = fresh && !fork && extra.mcpServers === undefined && extra.readonly === undefined ? this.o.pool?.take(seed, cold) : null;
      engine = this.makeEngine(id, { factory: warm ?? cold() });
    }
    s.engine = engine;
    void engine.start().catch(() => undefined);
  }

  /** Остановить процесс: карточки гасятся (харнес), отданные очереди — снова «ждут запуска», сессия — dead. */
  private async halt(id: string): Promise<void> {
    const s = this.require(id);
    const engine = s.engine;
    if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    await engine?.stop().catch(() => undefined);
    // за время остановки сессию могли уже возродить новым сообщением — тогда новый движок не трогаем
    if (s.engine === engine) { this.revertQueue(id, s); this.setState(id, 'dead'); }
  }

  /** Возрождение: dead → initializing; движок поднимается фабрикой возобновления (seed уже с claudeSessionId). */
  private respawn(id: string): void {
    const s = this.require(id);
    const st = this.stateOf(id);
    if (st !== 'dead' && st !== 'error') return;
    if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    this.forceState(id, 'initializing');
    this.spawn(s, true);
  }

  /** Движок, чьи события идут в поток сессии, пока он текущий (после respawn старый — немой). */
  private makeEngine(id: string, how: { factory: EngineQueryFactory } | { runtime: HarnessRuntime; spawn: SpawnInfo & { claudeSessionId?: string } }): SessionEngine {
    let engine!: SessionEngine;
    const common = {
      ...(this.o.permissionTimeoutMs !== undefined ? { permissionTimeoutMs: this.o.permissionTimeoutMs } : {}),
      onThinking: (signature: string, text: string) => this.o.onThinking?.(id, signature, text),
      onRateLimit: (info: unknown) => this.o.onRateLimit?.(id, this.sessions.get(id)?.seed.profile, info),
      // процесс поднялся: «запускается» → «готова», не дожидаясь system/init (его CLI шлёт только с первым ходом);
      // реплики, ждавшие запуска со смерти прошлого процесса, уходят агенту — ход начинается
      onReady: () => {
        const s = this.sessions.get(id);
        if (!s || s.engine !== engine) return;
        if (this.stateOf(id) === 'initializing') this.setState(id, 'idle');
        if (this.stateOf(id) === 'idle' && this.flushQueue(id, s) > 0) this.setState(id, 'working');
      },
      onEvent: (draft: EventDraft) => {
        const s = this.sessions.get(id);
        if (!s || s.engine !== engine) return; // хвост заменённого или уже удалённого движка
        this.dispatch(id, s, draft);
      },
    };
    engine = 'factory' in how
      ? new SessionEngine({ ...common, factory: how.factory })
      : new SessionEngine({ ...common, runtime: how.runtime, spawn: how.spawn });
    return engine;
  }

  private dispatch(id: string, s: Live, draft: EventDraft): void {
    // вывод состояния из семантики события; конфликт перехода не должен ронять кадр
    try {
      this.deriveState(id, s, draft);
    } catch (err) {
      this.host?.event(id, { type: 'event:error', code: 'STATE_TRANSITION', message: String(err).slice(0, 300) });
    }
    // схему кадра проверяет хаб до выдачи номера (отвергнутый кадр не оставляет дыры — инвариант 1)
    if (draft.type === 'event:stream.delta') this.host?.delta(id, draft.kind, draft.delta, draft.tool);
    else {
      // паспорт сессии харнеса: harness в кадре init — как в бете (клиент уровня 1 видит, кто крутит)
      this.host?.event(id, draft.type === 'event:session.init' && !isClaude(s.seed) ? { ...draft, harness: harnessOf(s.seed) } as Record<string, unknown> : draft as Record<string, unknown>);
      // шаг хода прошёл: агент мог взять реплики из очереди — сверяемся с транскриптом (с задержкой)
      this.scheduleQueueCheck(id, s);
      // наблюдатели сессии (делегирование ждёт ход воркера) — после хоста; печать их не интересует
      this.notify(id, draft);
    }
  }

  private deriveState(id: string, s: Live, draft: EventDraft): void {
    switch (draft.type) {
      case 'event:session.init': {
        if (draft.claudeSessionId !== undefined && s.seed.claudeSessionId !== draft.claudeSessionId) {
          s.seed.claudeSessionId = draft.claudeSessionId;
          this.persist(); // с этим id хост возродит сессию после своего рестарта
        }
        // init приходит лениво — нередко уже после нашего send (ход идёт): idle только из initializing
        if (this.stateOf(id) === 'initializing') this.setState(id, 'idle');
        return;
      }
      case 'event:message.assistant':
      case 'event:stream.delta':
        // ход мог стартовать не от нашего send (resume, автоход) — активность агента = working
        if (this.stateOf(id) === 'idle') this.setState(id, 'working');
        return;
      case 'event:permission.request':
        s.pending.set(draft.requestId, draft);
        this.setState(id, 'waiting_permission', needsOf(draft));
        return;
      case 'event:permission.result': {
        s.pending.delete(draft.requestId);
        if (this.stateOf(id) !== 'waiting_permission') return;
        // параллельные карточки: пока висит хоть одна — ждём её, needs — по оставшейся
        const next = [...s.pending.values()][0];
        if (next) this.setState(id, 'waiting_permission', needsOf(next));
        else this.setState(id, 'working');
        return;
      }
      case 'event:context.compact':
        // /compact пришёл сообщением: ход формально кончился, а сжатие идёт до минуты — сессия занята, как в ходе
        if (draft.phase === 'start' && this.stateOf(id) === 'idle') this.setState(id, 'working');
        return;
      case 'event:turn.result':
        // очередь — не сразу: агент забирает реплики из своей очереди сразу после итога; процесс, умерший следом,
        // вернёт их в «ждёт запуска»; финальная сверка — когда транскрипт уже записал взятие
        this.scheduleQueueCheck(id, s);
        if (s.queueFinal) clearTimeout(s.queueFinal);
        s.queueFinal = setTimeout(() => {
          s.queueFinal = null;
          if (this.sessions.get(id) === s) this.confirmQueue(id, s, true);
        }, 2500);
        s.queueFinal.unref?.();
        this.setState(id, 'idle');
        return;
      case 'event:error':
        if (draft.code === 'ENGINE_EXIT' || draft.code === 'ENGINE_CRASH') {
          this.revertQueue(id, s); // процесс ушёл: отданные ему реплики снова ждут запуска
          this.setState(id, 'dead');
        }
        return;
      default:
        return;
    }
  }

  private stateOf(id: string): SessionState | undefined { return this.host?.session(id)?.summary.state; }

  /** Состояние — кадром потока (event:session.state) и сведениями (запись m): реестр хаба и клиенты узнают в порядке потока. */
  private setState(id: string, to: SessionState, needs?: string): void {
    const s = this.sessions.get(id);
    const cur = this.host?.session(id)?.summary;
    if (!s || !cur || !this.host) return;
    const from = cur.state;
    if (from === to && needs === undefined) return;
    if (from === to && needs === cur.needs) return; // ничего не поменялось — кадр не нужен
    if (from !== to && !canTransition(from, to)) throw new Error(`запрещённый переход состояния сессии: ${from} → ${to}`);
    const next = needs !== undefined ? needs : to !== 'waiting_permission' && to !== 'waiting_input' ? null : cur.needs ?? null;
    s.touchedAt = Date.now();
    // простой считают с момента, когда сессия успокоилась (настройка простоя на ходу перевооружает идущие таймеры)
    s.idleSince = to === 'idle' ? s.touchedAt : null;
    if (to === 'idle') this.armIdle(id, s);
    else if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    if (from !== to) {
      const frame: EventDraft = { type: 'event:session.state', state: to, ...(next !== null ? { needs: next } : {}) };
      this.host.event(id, { ...frame });
      this.notify(id, frame); // наблюдатели (делегирование): dead воркера до хода — неудача
    }
    this.host.meta(id, { state: to, needs: next });
  }

  /** Возрождение: dead → initializing — единственный выход из dead, error → initializing — тоже (таблица его не знает). */
  private forceState(id: string, to: SessionState): void {
    const cur = this.host?.session(id)?.summary;
    if (!cur || cur.state === to) return;
    const frame: EventDraft = { type: 'event:session.state', state: to, ...(cur.needs ? { needs: cur.needs } : {}) };
    this.host?.event(id, { ...frame });
    this.notify(id, frame);
    this.host?.meta(id, { state: to, needs: cur.needs ?? null });
  }

  /**
   * Сведения из реестра хоста — в сводку (имя, модель, усилие…): состояние и очередь не трогаем. Запись m — слияние
   * (host.meta), поэтому необязательные поля, которых в seed больше нет (усилие сброшено, архив снят, movedTo ушёл при
   * возврате из архива — ЭП-7), приходят явно с undefined: иначе в сводке оставалось бы старое значение.
   */
  private publishSeed(id: string): void {
    const cur = this.host?.session(id)?.summary;
    const s = this.sessions.get(id);
    if (!cur || !s) return;
    const { state: _s, needs: _n, queue: _q, ...rest } = summaryOf(s.seed, cur.state);
    const optional: Array<keyof typeof rest> = ['model', 'permissionMode', 'profile', 'projectId', 'effort', 'ultracode', 'compactWindow', 'provider', 'harness', 'archived', 'movedTo', 'movedFrom', 'parentSessionId', 'agentOf'];
    const patch: Record<string, unknown> = { ...rest };
    for (const k of optional) if (!(k in rest)) patch[k] = undefined;
    this.host?.meta(id, { ...patch, needs: cur.needs ?? null } as Partial<Omit<SessionSummaryWithQueueV2, 'id'>>);
  }

  /**
   * Таймер простоя: спокойную живую сессию останавливаем — сообщение поднимет через resume. Отсчёт — от момента, когда
   * сессия успокоилась (idleSince): настройка на ходу (setIdleTimeoutMs) перевооружает уже идущие таймеры, и перестоявшая
   * с новым коротким пределом гасится сразу, а не получает ещё один полный срок.
   */
  private armIdle(id: string, s: Live): void {
    if (s.idleTimer) { clearTimeout(s.idleTimer); s.idleTimer = null; }
    const full = this.idleTimeoutMs;
    if (full <= 0 || !s.engine?.isRunning) return;
    const elapsed = s.idleSince === null ? 0 : Math.max(0, Date.now() - s.idleSince);
    const ms = full - elapsed;
    if (ms <= 0) { void this.halt(id).catch(() => undefined); return; }
    s.idleTimer = setTimeout(() => {
      s.idleTimer = null;
      if (this.stateOf(id) === 'idle') void this.halt(id).catch(() => undefined);
    }, ms);
    s.idleTimer.unref?.();
  }

  private require(id: string): Live {
    const s = this.sessions.get(id);
    if (!s || !this.host?.session(id)) throw new Refusal('SESSION_NOT_FOUND', `нет сессии ${id}`);
    return s;
  }
}

/**
 * Хост с настоящим движком: слушает канал для хаба и возвращает адрес, с которым хаб подключается сам
 * (`startHub({ engine: { url, token } })`). Остановка хоста (`host.close()`) гасит и движки.
 */
export async function startEngineHost(o: Omit<EngineHostOptions, 'driver'> & { driver: SessionDriverOptions }): Promise<{ host: EngineHost; driver: SessionDriver; url: string }> {
  const driver = new SessionDriver(o.driver);
  const host = new EngineHost({ ...o, driver });
  driver.attach(host);
  const { url } = await host.listen();
  return { host, driver, url };
}
