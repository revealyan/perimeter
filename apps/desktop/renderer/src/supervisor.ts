// Клиент supervisor'а в рендерере: WSS, реконнект с догоном по lastSeq,
// дедупликация по seq, живые карточки разрешений, запросы с ответом (ack/err по id).

import { PROTOCOL_VERSION, githubHookSchema, helloFeatures, parseFrame, sanitizeLastSeq, serverSettingsSchema, type CustomModel, type EffortLevel, type Event, type GithubHook, type HookEvent, type ModelInfoFrame, type SessionRuntime, type StorageInfoFrame, type UsageInfo, type Inventory, type EnvProbe, type HarnessInfo } from '@perimeter/protocol';
export type { UsageInfo, UsageWindow } from '@perimeter/protocol';
import {
  parseFsList, parseFsRead, parseGitStatus, parseNetPorts, parseTermInfo, parseTermList,
  type FsList, type FsRead, type GitStatus, type PortInfo, type TermInfo,
} from './lib/panelData';
import { chunkInput, clampSize } from './lib/termModel';
import { LOCAL, connections, ipc } from './connections';
import { cacheStore, type CachedMeta } from './cache';
import { playTurnDone, turnSoundMode } from './lib/sound';
import { attachOrphanResults, feedFits, feedSignature, mergeCachedFeed, toCachedSession, type CachedSession } from './lib/cacheModel';
import { applyServerQueue, clearQueued, confirmSent, type QueueItem } from './lib/queued';
import { hasResult } from './lib/sessionGroups';
import { nextActivity, type Activity } from './lib/activity';
import { harnessOf, type ProviderId } from './lib/providers';
import { planAdopt } from './lib/foreignAdopt';
import { pathBase } from './lib/paths';
import { isCold, isQuietState, WAKE_COLD_THROTTLE_MS, WAKE_HOLD_MAX_MS, WAKE_SELECT_DELAY_MS, WAKE_TOUCH_THROTTLE_MS } from './lib/wake';

/** closed — клиент закрыт намеренно (подключение выключено/удалено), не переподключается */
export type ConnStatus = 'connecting' | 'live' | 'reconnecting' | 'closed';

export interface QuestionInfo {
  question: string;
  header: string;
  options: Array<{ label: string; description?: string }>;
  multiSelect?: boolean;
}

export interface PermissionCard {
  requestId: string;
  toolName: string;
  input: unknown;
  questions?: QuestionInfo[];
  /** когда пришёл запрос (для «ждёт N мин») */
  at: number;
}

export interface FeedItem {
  id: string;
  kind: 'user' | 'text' | 'thinking' | 'tool-use' | 'tool-result' | 'turn' | 'subagent' | 'permission-log' | 'error' | 'state' | 'compact';
  data: Record<string, unknown>;
  ts?: number;
}

/** Найденная сессия (cmd:sessions.search): своя (perimeterId) или вне Perimeter (запущена Claude Code напрямую). */
/** Итог «в проект» для чужих сессий: заведённые (id), созданные проекты (имена), не вышло (с причиной). */
export interface AdoptResult {
  adopted: string[];
  created: string[];
  failed: { title: string; error: string }[];
}

export interface FoundSession {
  claudeSessionId: string; account: string; cwd: string | null; title: string; firstPrompt: string | null;
  updatedAt: number; bytes: number; messages: number; gitBranch: string | null; entrypoint: string | null;
  perimeterId?: string; archived?: boolean; match?: string;
}

/** Переезд: что взять в пакет (галки) — как migrateSelectionSchema протокола. */
export interface MigrateSelection { accounts: string[]; mcp: string[]; projects: string[]; sessions: 'active' | 'all' | 'none'; thinking: boolean; browser: boolean; gitIdentity: boolean; secrets: boolean }
/** Манифест пакета (что внутри) — для подписей. */
export interface MigrateManifest {
  createdAt: string; source: { host: string; user: string; storageRoot: string }; secretsIncluded: boolean;
  accounts: Array<{ name: string; kind: string; needsLogin: boolean; secretIncluded: boolean }>; mcp: string[];
  projects: Array<{ name: string; route: string }>; sessions: Array<{ id: string; name: string; account: string; project: string | null; archived: boolean }>;
  thinking: boolean; browser: boolean;
}
/** Решение превью импорта на цели. */
export interface MigrateDecision { id: string; group: 'accounts' | 'mcp' | 'projects' | 'sessions' | 'data'; title: string; action: 'add' | 'exists' | 'rename' | 'login' | 'nokey' | 'skip'; detail: string; on: boolean; needs?: 'git' }

/** Открытый SSH-ключ пользователя службы (cmd:keys.list). */
export interface ServerKey { file: string; type: string; comment: string; fingerprint: string; publicKey: string; hasPrivate: boolean; github: boolean }
/** Итог проверки входа в GitHub с сервера. */
export interface GithubCheck { ok: boolean; login?: string; message: string; hostKeysAdded: boolean }

export interface SessionView {
  id: string;
  name: string;
  state: string;
  needs: string | null;
  model?: string;
  permissionMode?: string;
  profile?: string;
  projectId?: string;
  archived?: boolean;
  /** усилие сессии; нет — по умолчанию аккаунта/модели */
  effort?: EffortLevel;
  /** ultracode включён для сессии */
  ultracode?: boolean;
  /** окно автокомпакта сессии (токены); нет — модели/аккаунта */
  compactWindow?: number;
  /** кто крутит сессию (claude | codex); нет — Claude Code */
  provider?: ProviderId;
  /** харнес сессии (claude | codex | gemini | acp:<id>); нет — выводится из provider, иначе Claude Code (старый supervisor) */
  harness?: string;
  /** каким окном автокомпакта сессия запустится следующим процессом и чьё оно (считает supervisor); нет — старый supervisor */
  autoCompact?: { source: 'session' | 'model' | 'account' | 'claude'; window?: number; inherited: { source: 'model' | 'account' | 'claude'; window?: number } };
  /** идёт сжатие контекста (/compact, автосжатие): строка активности «сжимаю контекст…»; нет — не идёт */
  compacting?: { at: number };
  /** очередь реплик по серверу (отправлены во время хода, агент ещё не взял); нет — старый supervisor без очереди */
  queue?: QueueItem[];
  /** сессия-воркер (сквозной сабагент): id родительской сессии */
  parentSessionId?: string;
  /** чем порождён воркер (имя инструмента делегирования); справочно */
  agentOf?: string;
  /** сессия переехала в другую среду (архивная пометка «переехала → …») */
  movedTo?: string;
  /** сессия приехала из другой среды (плашка в ленте) */
  movedFrom?: string;
  /** epoch последней активности (для «активна N мин назад») */
  lastActivity: number;
  /**
   * Момент для порядка в сайдбаре: как lastActivity, но пока идёт ход — заморожен (иначе работающие сессии
   * и их проекты менялись местами на каждое событие потока). Сдвигают: твоё сообщение, конец хода, простой.
   */
  sortAt?: number;
  items: FeedItem[];
  permissions: PermissionCard[];
  printing: string | null;
  /** идёт ресинк ленты из транскрипта */
  resyncing?: boolean;
  /** история из транскрипта уже подтянута (грузится при открытии сессии, не всех сразу) */
  historyLoaded?: boolean;
  /** лента лежит в локальном кэше — откроется оттуда, а сервер дошлёт только новое (догон по seq) */
  cachedFeed?: boolean;
  /** окно попросило разбудить (выбрали/начали печатать) — когда; снимается, когда процесс поднялся или не смог */
  waking?: number;
  /** что модель шлёт прямо сейчас (строка активности внизу ленты); сбрасывается готовым блоком и концом хода */
  activity?: Activity;
  /** запрос к модели не прошёл и повторяется (гаснет с первым ответом модели или концом хода) */
  retry?: { attempt: number; maxRetries: number; delayMs: number; status: number | null; error: string; at: number };
  /** человек нажал Esc и итог ещё не пришёл: ближайший «ошибочный» итог — это стоп, а не падение (для старого supervisor) */
  stopAsked?: boolean;
  lastResult?: { costUsd?: number; numTurns?: number; durationMs?: number; subtype?: string; isError?: boolean; interrupted?: boolean; usage?: TurnUsageLike };
}

/** Токены итога хода (event:turn.result.usage — за свой ход): вход некэшированный, чтение/запись кэша, выход. */
export interface TurnUsageLike { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheCreationTokens?: number }

export interface ProjectInfo {
  id: string;
  name: string;
  path: string;
  profile?: string;
  model?: string;
  permissionMode?: string;
}

/** Ответ cmd:session.export — всё, что нужно приёмной стороне для полного переноса. */
export interface ExportedSession {
  sessionId: string;
  /** транскрипт claude одним куском jsonl */
  transcript: string;
  /** HEAD источника на момент экспорта (база патча); null — не git-репозиторий */
  headCommit: string | null;
  /** патч незакоммиченных правок (tracked); null — правок нет */
  patch: string | null;
  /** новые файлы без git — патчем не едут, показываем предупреждением */
  untracked: string[];
  meta: {
    name: string; claudeSessionId: string; cwd: string;
    model?: string; permissionMode?: string; profile?: string;
    effort?: EffortLevel; ultracode?: boolean; projectId?: string;
  };
}

export interface ProfileInfo {
  name: string;
  displayName?: string;
  description?: string;
  model?: string;
  /** модели аккаунта (из Claude Code или ручной список); нет — ещё не получены */
  models?: ModelInfoFrame[];
  modelsSource?: 'auto' | 'manual';
  modelsAt?: number;
  defaultEffort?: EffortLevel;
  /** ultracode разрешён (false — кнопки нет) */
  ultracode?: boolean;
  /** серверная проверка авто-режима включена (провайдер проверяет действия на сервере); нет сведений — включена */
  autoModeServer?: boolean;
  /** модель-классификатор авто-режима аккаунта; нет — как у Claude Code */
  autoModeModel?: string;
  /** делегирование сабагентов разрешено (сессии аккаунта получают инструмент delegate_to_agent) */
  delegate?: boolean;
  /** нативные субагенты (Task/Agent) видны; по умолчанию шлюзы — нет, Claude — да */
  nativeAgents?: boolean;
  /** лимит ответа обычно / на xhigh и выше; нет — по умолчанию Claude Code / как обычно */
  maxOutput?: number;
  maxOutputHigh?: number;
  /** список задач (TaskCreate…) у сессий аккаунта */
  tasks?: boolean;
  /** стандартные уровни усилия моделям без сведений */
  effortFallback?: boolean;
  /** автокомпакт по моделям: id модели → окно (токены); пусто — ни у одной модели своего; поля нет — supervisor старой версии */
  compact?: Record<string, number>;
  /** окно автокомпакта моделям без своего (токены); нет — как у Claude Code */
  compactWindow?: number;
  /** показывать лимиты (usage) */
  usage?: boolean;
  /** у аккаунта есть источник лимитов */
  usageSource?: 'claude' | 'zai';
  /** ключ API задан — последние символы («…UDPw»); сам ключ в клиент не приходит */
  keyHint?: string;
  /** ключ можно задать из настроек (шлюз вроде z.ai); у подписки Claude — нет */
  keyEditable?: boolean;
  /** хост шлюза аккаунта (api.z.ai) — ключ аккаунта можно отдать MCP-серверам этого домена */
  gatewayHost?: string;
  /** кто отдал список auto: provider — /v1/models провайдера, claude-code — запасной список Claude Code */
  modelsFrom?: 'provider' | 'claude-code';
  /** модели с контекстом 1M: Claude Code запускается с `<id>[1m]` */
  long?: string[];
  /** свои модели: та же модель с другим окном контекста (`glm-5.3@400k`) */
  custom?: CustomModel[];
  /** вход в Claude Code у аккаунта-подписки; loggedIn=false — «не вошёл · Войти» */
  auth?: { loggedIn: boolean; email?: string; plan?: string };
}

/** Шаблон аккаунта на ключе API. */
export type KeyTemplate = 'anthropic' | 'zai' | 'custom' | 'claude-token';

/** Ход входа в подписку Claude на сервере (event:profile.login). */
export interface LoginEvent {
  loginId: string;
  state: 'starting' | 'waiting' | 'verifying' | 'done' | 'failed' | 'cancelled';
  rbId?: string;
  url?: string;
  rbError?: string;
  profile?: string;
  email?: string;
  plan?: string;
  error?: string;
}

/** MCP-сервер аккаунта (секретов нет — только имена заголовков и переменных). */
export interface McpServer {
  name: string;
  transport: 'http' | 'sse' | 'stdio' | 'ws';
  target: string;
  status: 'connected' | 'needs-auth' | 'failed' | 'pending' | 'unknown';
  statusText: string;
  scope: 'user' | 'other';
  headerNames?: string[];
  envNames?: string[];
}

export type McpConfig =
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> };

/** Строка общего списка MCP: сервер и у каких целей (аккаунтов с общим файлом настроек) включён. */
export interface McpSharedRow {
  name: string;
  transport: McpServer['transport'];
  target: string;
  headerNames?: string[];
  envNames?: string[];
  /** в копии — ключ аккаунта меткой: у каждого аккаунта подставляется свой */
  accountKey: boolean;
  /** копия уже есть у supervisor'а */
  stored: boolean;
  /** id цели → статус у неё; нет ключа — выключен */
  on: Record<string, { status: McpServer['status']; statusText: string }>;
}

export interface McpShared {
  /** цели: аккаунты с общим файлом настроек Claude Code (id — имя первого) */
  targets: Array<{ id: string; profiles: string[] }>;
  servers: McpSharedRow[];
  /** из проекта, плагина или claude.ai — не переключаются */
  other: Array<{ name: string; transport: McpServer['transport']; target: string; targets: string[] }>;
  /** стандартные наборы, которых не хватает (z.ai: поиск, чтение страниц, zread, изображения) */
  presets?: Array<{ id: 'zai'; missing: string[] }>;
}

export interface McpSharedResult { profile: string; ok: boolean; error?: string }

/** Настройки сабагентов сервера: аккаунт и режим воркера по умолчанию; null — как у сессии-родителя. */
export interface DelegateSettings { account: string | null; mode: string | null }
function normDelegateSettings(data: unknown): DelegateSettings {
  const d = (data ?? {}) as Partial<DelegateSettings>;
  const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);
  return { account: str(d.account), mode: str(d.mode) };
}

/** Подписка на вебхук GitHub (23.12): вид для окна — без секрета; `github: null` — подписки нет (слушатель 404 на всё). */
export type GithubHookView = GithubHook;
/** ack cmd:hooks.* → { github, secret?, created? }; пустой ack старого сервера или вид не той формы — null (→ UNSUPPORTED словами). */
function parseGithubAck(data: unknown): { github: GithubHook | null; secret?: string; created?: boolean } | null {
  if (data === null || typeof data !== 'object' || !('github' in data)) return null;
  const d = data as { github: unknown; created?: unknown };
  if (d.github === null) return { github: null };
  if (typeof d.github !== 'object' || d.github === null) return null;
  // секрет — внутри github (GithubHook & { secret }), только при создании/смене
  const { secret, ...rest } = d.github as Record<string, unknown>;
  const r = githubHookSchema.safeParse(rest);
  if (!r.success) return null;
  return { github: r.data, ...(typeof secret === 'string' && secret ? { secret } : {}), ...(typeof d.created === 'boolean' ? { created: d.created } : {}) };
}

/** Настройки сервера «сколько живут сессии» (22.12): простой спокойной сессии до остановки процесса, мс; 0 — никогда. */
export type ServerSettings = { idleTimeoutMs: number };
/** ack { settings } → настройки; пустой ack старого сервера или битые настройки — null (→ UNSUPPORTED словами). */
function parseServerSettings(data: unknown): ServerSettings | null {
  const r = serverSettingsSchema.safeParse((data as { settings?: unknown } | undefined)?.settings);
  return r.success ? { idleTimeoutMs: r.data.idleTimeoutMs } : null;
}

/** Поле установки из каталога MCP (ключ, адрес, путь…), которое заполняет человек. */
export interface McpField {
  key: string;
  label: string;
  description?: string;
  required: boolean;
  secret: boolean;
  default?: string;
  choices?: string[];
}

/** Шаблон конфига из каталога: «{{ключ}}» — значение поля; необязательное пустое поле убирает заголовок/переменную/аргумент. */
export interface McpTemplate {
  type: 'http' | 'sse' | 'stdio';
  url?: string;
  headers?: { name: string; value: string }[];
  command?: string;
  args?: { tokens: string[]; field?: string }[];
  env?: { name: string; value: string }[];
}

/** Способ установки записи каталога: удалённый сервер или пакет, который запускается на сервере. */
export interface McpVariant {
  id: string;
  kind: 'remote' | 'npm' | 'pypi' | 'oci';
  label: string;
  template: McpTemplate;
  fields: McpField[];
  runtime?: 'npx' | 'uvx' | 'docker';
  /** почему на этом сервере не поставить («нет npx») */
  missing?: string;
}

/** Запись официального каталога MCP (registry.modelcontextprotocol.io). */
export interface McpCatalogEntry {
  id: string;
  title: string;
  description: string;
  version: string;
  publisher: string;
  repo?: string;
  website?: string;
  suggestedName: string;
  variants: McpVariant[];
  deprecated?: boolean;
}

/** Итог проверки ключа мини-запросом. */
export interface KeyCheck { ok: boolean; ms: number; status?: number; message?: string }

/** Откуда новый проект. */
export type ProjectSource = 'empty' | 'git' | 'existing';

export interface GitInfo { origin: string | null; branch: string | null; head?: string | null; changed: number }

/** Превью папки проекта в среде (cmd:project.inspect). */
export interface ProjectPlan {
  path: string;
  inStorage: boolean;
  exists: boolean;
  isDir: boolean;
  empty: boolean;
  git?: GitInfo;
  plan: 'create' | 'clone' | 'connect' | 'conflict' | 'missing';
  reason?: string;
}

/** Обзор проектов среды (cmd:project.scan). */
export interface ProjectScan {
  storage: StorageInfoFrame;
  projects: Array<{ id: string; name: string; path: string; exists: boolean; inStorage: boolean; git?: GitInfo }>;
  orphans: string[];
}

/** Правка не-секретной части аккаунта из настроек. */
export interface ProfilePatch {
  /** подпись аккаунта; null — убрать */
  displayName?: string | null;
  models?: ModelInfoFrame[];
  modelsSource?: 'auto' | 'manual';
  model?: string | null;
  /** модели с контекстом 1M (весь список) */
  long?: string[];
  /** свои модели (весь список) */
  custom?: CustomModel[];
  defaultEffort?: EffortLevel | null;
  ultracode?: boolean;
  /** серверная проверка авто-режима: включить/выключить */
  autoModeServer?: boolean;
  /** модель-классификатор авто-режима; null — как у Claude Code */
  autoModeModel?: string | null;
  /** делегирование: включить/выключить у аккаунта-родителя */
  delegate?: boolean;
  /** нативные субагенты (Task/Agent): показать/спрятать */
  nativeAgents?: boolean;
  /** лимит ответа обычно / на xhigh и выше; null — убрать */
  maxOutput?: number | null;
  maxOutputHigh?: number | null;
  tasks?: boolean;
  effortFallback?: boolean;
  /** автокомпакт по моделям (вся карта); пустой — убрать все */
  compact?: Record<string, number>;
  /** окно автокомпакта моделям без своего; null — убрать */
  compactWindow?: number | null;
  /** показывать лимиты */
  usage?: boolean;
}

/** Поля сессии из кадров сервера (hello / session.list / ack настроек) → вид сессии. */
type SessionFields = { model?: string; permissionMode?: string; profile?: string; projectId?: string; archived?: boolean; effort?: EffortLevel; ultracode?: boolean; compactWindow?: number; provider?: ProviderId; harness?: string; autoCompact?: SessionView['autoCompact']; queue?: QueueItem[]; parentSessionId?: string; agentOf?: string; movedTo?: string; movedFrom?: string };
/**
 * Поля сессии из кадра сервера → вид. Отсутствие = сброшено (усилие, окно автокомпакта, провайдер) — но не для
 * локального снимка (snapshot): он мог быть записан версией постарше и чего-то не знать, hello потом скажет точно.
 */
function applySessionFields(v: SessionView, s: SessionFields, snapshot = false): void {
  if (s.model) v.model = s.model;
  if (s.permissionMode) v.permissionMode = s.permissionMode;
  if (s.profile) v.profile = s.profile;
  if (s.projectId) v.projectId = s.projectId;
  // усилие и ultracode сервер присылает, когда они заданы: отсутствие = сброшены
  if (s.effort !== undefined) v.effort = s.effort;
  else delete v.effort;
  v.ultracode = s.ultracode === true;
  if (s.compactWindow !== undefined) v.compactWindow = s.compactWindow;
  else delete v.compactWindow;
  if (s.provider !== undefined) v.provider = s.provider;
  else if (!snapshot) delete v.provider;
  if (s.harness !== undefined) v.harness = s.harness;
  else if (!snapshot) delete v.harness;
  if (s.autoCompact !== undefined) v.autoCompact = s.autoCompact;
  else delete v.autoCompact;
  // очередь реплик ведёт сервер; старый supervisor поля не шлёт — репликами распоряжается эвристика (clearQueued)
  if (!snapshot) { if (s.queue !== undefined) v.queue = s.queue; else delete v.queue; }
  // воркер делегирования: отсутствие полей = обычная сессия (не залипает после потери родителя)
  if (s.parentSessionId) v.parentSessionId = s.parentSessionId;
  else delete v.parentSessionId;
  if (s.agentOf) v.agentOf = s.agentOf;
  else delete v.agentOf;
  // пометки переезда между средами: отсутствие = сброшено
  if (s.movedTo) v.movedTo = s.movedTo;
  else delete v.movedTo;
  if (s.movedFrom) v.movedFrom = s.movedFrom;
  else delete v.movedFrom;
}

/** Человекочитаемое имя профиля (в UI всегда оно). */
export function profileLabel(p: { name: string; displayName?: string }): string {
  return p.displayName ?? p.name;
}

type Reply = { id: string; ok: boolean; data?: unknown; code?: string; message?: string };

/**
 * Среда = подключение: 'local' (этот компьютер, есть всегда) или id VPS-подключения ('vps' — первое, как раньше,
 * дальше 'c-…'). Подписи и список — в connections.ts.
 */
export type EnvId = string;
export { LOCAL, envLabel, envShort, isRemote } from './connections';

/** Среда последней выбранной сессии. */
export function loadActiveEnv(): EnvId {
  return localStorage.getItem('perimeter:env') ?? 'vps';
}

/**
 * С кем синкаются проекты среды: этот компьютер ↔ каждый VPS (1-1). У VPS — только этот компьютер,
 * у этого компьютера — все включённые VPS.
 */
export function syncPeers(env: EnvId): EnvId[] {
  if (env !== LOCAL) return [LOCAL];
  return connections.list.filter((c) => c.kind === 'vps' && c.enabled).map((c) => c.id);
}

/** Проект другой среды, которого нет в текущей: предложение привязать к папке здесь. */
export interface SyncSuggestion {
  name: string;
  /** путь в другой среде — для справки, здесь не используется */
  otherPath: string;
  otherEnv: EnvId;
  profile?: string;
  model?: string;
  permissionMode?: string;
}

/** Снимок проектов среды (localStorage) — чтобы синк работал и после перезапуска приложения. */
export function loadEnvProjects(env: EnvId): ProjectInfo[] {
  try {
    const raw = JSON.parse(localStorage.getItem(`perimeter:projects:${env}`) ?? '[]') as unknown;
    return Array.isArray(raw) ? (raw as ProjectInfo[]).filter((p) => typeof p?.name === 'string' && typeof p?.path === 'string') : [];
  } catch {
    return [];
  }
}

/** Чего не хватает в текущей среде относительно другой (по имени, без учёта регистра). */
export function computeSyncSuggestions(here: ProjectInfo[], other: ProjectInfo[], otherEnv: EnvId, dismissed: string[] = []): SyncSuggestion[] {
  const have = new Set(here.map((p) => p.name.trim().toLowerCase()));
  const skip = new Set(dismissed.map((n) => n.toLowerCase()));
  return other
    .filter((p) => !have.has(p.name.trim().toLowerCase()) && !skip.has(p.name.trim().toLowerCase()))
    .map((p) => ({
      name: p.name, otherPath: p.path, otherEnv,
      ...(p.profile !== undefined ? { profile: p.profile } : {}),
      ...(p.model !== undefined ? { model: p.model } : {}),
      ...(p.permissionMode !== undefined ? { permissionMode: p.permissionMode } : {}),
    }));
}

/** Ошибка команды: код supervisor'а + текст. */
export class CmdError extends Error {
  constructor(readonly code: string, message: string) { super(message); }
}

const REQUEST_TIMEOUT_MS = 15_000;
/** hello должен прийти сразу после соединения; дольше — supervisor отверг его или не отвечает */
const HELLO_TIMEOUT_MS = 10_000;
/**
 * Пульс соединения (06.12: «был инет — пропал — появился, supervisor перестаёт отвечать»): ssh-канал за Nat'ом/VPN
 * умирает молча — сокет окна «открыт», данные не идут, и только таймауты команд говорят, что связи нет. Пока живы,
 * шлём cmd:ping каждые 10 с; промах — сразу переспрашиваем, два подряд без ответа (≥ 20 с тишины: supervisor,
 * читающий большой транскрипт, блокирует цикл на секунды — один промах не повод) — рвём сами и подключаемся
 * заново, туннель в main пересобираем. Худший случай обнаружения — 30 с после последнего ответа.
 * Пускаем пульс только серверу, который объявил 'ping' в ack на hello (07.12): supervisor ≤ 0.3.16 выбрасывал
 * незнакомую команду молча — окно, обновившееся раньше сервера, рвало соединение каждые 30 с.
 */
const PING_MS = 10_000;
const PING_TIMEOUT_MS = 10_000;
const PING_MISSES_MAX = 2;
/**
 * Сервер закрыл соединение кодом 1008 (чужой Origin — окно из исходников против сервера в продукте, сборки не
 * сходятся): пауза перед повтором вместо обычных 500 мс.
 */
const ORIGIN_REFUSED_RETRY_MS = 10_000;
/**
 * Правка аккаунта: ответ идёт тем же сокетом, что и истории сессий, — через медленный туннель
 * (~150 КБ/с до VPS) он может стоять в очереди за мегабайтами транскриптов. Ждём дольше.
 */
const PROFILE_TIMEOUT_MS = 30_000;
/** Команды панелей: старый supervisor молча игнорирует незнакомый тип — не держим UI 15 с. */
const PANEL_TIMEOUT_MS = 8_000;

/** Событие удалённого браузера (по rbId, вне seq сессии). */
export type RbEvent =
  | { type: 'frame'; data: string; width: number; height: number }
  | { type: 'state'; url: string; title: string; loading: boolean; canGoBack?: boolean; canGoForward?: boolean }
  | { type: 'exit'; reason?: string };

/** Поток терминала: вывод или выход процесса (адресуется по termId, вне seq сессии). */
export type TermEvent = { type: 'output'; data: string } | { type: 'exit'; code: number | null };
/** Вывод терминала без подписчика (ответ на open/attach ещё не разобран) — копим немного. */
const ORPHAN_MAX_BYTES = 64 * 1024;
const ORPHAN_MAX_TERMS = 8;

/**
 * Сокет stdio-транспорта: для клиента — как WebSocket (onopen/onmessage/onclose/send/close/readyState), но кадры идут
 * через IPC в main, а оттуда — по строкам в процесс supervisor'а (локальная среда) или в ssh-канал ретранслятора
 * (VPS). На машине окна нет ни одного слушающего порта — то, чего не выдерживают «DPI-обходы» (владелец 02.12).
 */
export class IpcSocket {
  readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private offs: Array<() => void> = [];
  constructor(readonly id: string) {}
  /** после назначенных обработчиков: подписка на кадры и запрос потока в main */
  open(): void {
    const bridge = ipc();
    if (!bridge?.transportOpen || !bridge.onTransportFrame || !bridge.onTransportClose) { this.fail(); return; }
    this.offs.push(bridge.onTransportFrame((connId, data) => { if (connId === this.id && this.readyState === this.OPEN) this.onmessage?.({ data }); }));
    this.offs.push(bridge.onTransportClose((connId) => { if (connId === this.id && this.readyState === this.OPEN) { this.readyState = 3; this.onclose?.(); } }));
    bridge.transportOpen(this.id).then(
      (r) => { if (this.readyState !== 0) return; if (r.ok) { this.readyState = this.OPEN; this.onopen?.(); } else this.fail(); },
      () => this.fail(),
    );
  }
  private fail(): void {
    if (this.readyState !== 0) return;
    this.readyState = 3;
    this.onerror?.();
    this.onclose?.();
  }
  send(data: string): void { ipc()?.transportSend?.(this.id, data); }
  close(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    for (const off of this.offs.splice(0)) off();
  }
}

/** Сокет по адресу: ws:// — браузерный WebSocket на локальный порт туннеля; ipc://<id> — транспорт через main. */
export function openSocket(url: string): { socket: WebSocket; open: () => void } {
  if (url.startsWith('ipc://')) {
    const s = new IpcSocket(url.slice('ipc://'.length));
    return { socket: s as unknown as WebSocket, open: () => s.open() };
  }
  return { socket: new WebSocket(url), open: () => undefined };
}

export class SupervisorClient {
  status: ConnStatus = 'connecting';
  url = '';
  sessions = new Map<string, SessionView>();
  activeId: string | null = null;
  serverVersion = '';
  /** возможности сервера из ack на hello (пусто — старый сервер): по ним прячутся новые настройки */
  serverFeatures: string[] = [];
  profiles: ProfileInfo[] = [];
  projects: ProjectInfo[] = [];
  /** харнесы сервера и их способности (hello.harnesses, H0.3); пусто — старый supervisor, способности из таблицы */
  harnesses: HarnessInfo[] = [];
  pool: { warm: number; target: number } | null = null;
  /** хранилище проектов среды (из hello): куда по имени создаются новые проекты */
  storage: StorageInfoFrame | null = null;
  /** текст последней ошибки для тоста; гаснет сам */
  lastError = '';
  /** последний снимок контекста по сессии (для кольца правой панели) */
  contextBySession = new Map<string, Record<string, unknown>>();
  /** чем запущена сессия (модель с [1m], лимит ответа, размышления, усилие) — карточка «Запуск» во вкладке «Контекст» */
  runtimeBySession = new Map<string, SessionRuntime>();
  /** лимиты аккаунтов (usage): последнее известное + пояснение, когда данных нет */
  usage = new Map<string, { usage: UsageInfo | null; note?: string; fetchedAt: number }>();
  private usageInFlight = new Map<string, Promise<void>>();

  /**
   * Среда клиента — id подключения ('local' — этот компьютер, остальные — VPS через свой ssh-туннель).
   * Фиксирована на всю жизнь экземпляра: приложение держит по клиенту на подключение, все подключены сразу.
   */
  readonly environment: EnvId;
  /** Проекты этой среды сохранились — другие среды пересчитывают предложения синка (связывает App). */
  onProjectsChanged: (() => void) | null = null;
  /** список показан из локального кэша — hello ещё не пришёл */
  fromCache = false;

  constructor(env?: EnvId, url?: string) {
    this.environment = env ?? loadActiveEnv();
    this.url = url ?? connections.get(this.environment)?.wsUrl ?? (this.environment === LOCAL ? 'ws://127.0.0.1:8791' : 'ws://127.0.0.1:8790');
    this.hydrating = this.startHydrate();
  }

  // ─── локальный кэш (IndexedDB) ────────────────────────────────────────────

  /** Чтение кэша при старте; hello ждёт его (до 1,5 с), чтобы отправить seq кэшированных лент. */
  private hydrating: Promise<void> | null = null;
  private feedSigs = new Map<string, string>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  private startHydrate(): Promise<void> | null {
    if (typeof indexedDB === 'undefined') return null;
    const p: Promise<void> = cacheStore.load(this.environment).then(
      (c) => { if (c) this.applyCache(c.meta, c.heads); },
      () => undefined,
    ).finally(() => { if (this.hydrating === p) this.hydrating = null; });
    return p;
  }

  /** Снимок из кэша — только если сервер ещё не ответил (hello свежее кэша). */
  private applyCache(meta: CachedMeta, heads: Map<string, number>): void {
    if (this.serverVersion || this.sessions.size > 0) return;
    this.fromCache = true;
    this.profiles = meta.profiles as ProfileInfo[];
    this.projects = meta.projects as ProjectInfo[];
    this.storage = (meta.storage ?? null) as StorageInfoFrame | null;
    for (const c of meta.sessions) {
      const v = this.ensure(c.id, c.name);
      v.state = c.state;
      v.needs = c.needs;
      v.lastActivity = c.lastActivity;
      applySessionFields(v, c as SessionFields, true);
      v.archived = c.archived === true;
      const seq = heads.get(c.id);
      // −1 «событий ещё не было» в голове кэша — не seq: с ним hello отвергался бы схемой (01.12)
      if (seq !== undefined && seq >= 0) {
        v.cachedFeed = true;
        // этот seq уйдёт в hello: сервер пришлёт только события после него
        this.lastSeq.set(c.id, seq);
      }
    }
    if (!this.activeId && meta.activeId && this.sessions.has(meta.activeId)) this.activeId = meta.activeId;
    if (this.activeId) this.ensureHistory(this.activeId);
    this.refreshSync();
    this.notify();
  }

  /** Открыть ленту из кэша; кэша не оказалось — как раньше, из транскрипта. */
  private loadCachedFeed(sid: string): void {
    const s = this.sessions.get(sid);
    if (!s || s.resyncing) return;
    s.resyncing = true;
    let fallback = false;
    cacheStore.loadFeed<FeedItem>(this.environment, sid).then((feed) => {
      const v = this.sessions.get(sid);
      if (!v || v.historyLoaded) return;
      if (feed && v.cachedFeed) {
        v.items = attachOrphanResults(mergeCachedFeed(feed, v.items));
        v.historyLoaded = true;
        if (v.queue) applyServerQueue(v, v.queue); // реплики «в очереди» — по серверу, не из кэша
        this.feedSigs.set(sid, feedSignature(feed.items, feed.lastSeq));
      } else {
        // в hello ушёл seq кэша, а ленты нет — пришедшего догона мало, нужен полный транскрипт
        v.cachedFeed = false;
        v.items = [];
        fallback = true;
      }
    }, () => { fallback = true; }).finally(() => {
      const v = this.sessions.get(sid);
      if (v) v.resyncing = false;
      if (fallback && v) {
        v.cachedFeed = false;
        this.lastSeq.delete(sid);
        if (this.status === 'live') this.resync(sid);
      }
      this.notify();
    });
  }

  /** Лента ушла из кэша (ресинк, регресс seq) — следующее открытие пойдёт за транскриптом. */
  private forgetFeed(s: SessionView): void {
    s.items = [];
    s.printing = null;
    s.historyLoaded = false;
    s.cachedFeed = false;
    this.lastSeq.delete(s.id);
    this.feedSigs.delete(s.id);
    void cacheStore.dropFeed(this.environment, s.id);
  }

  private scheduleSave(): void {
    if (this.saveTimer || this.hydrating || typeof indexedDB === 'undefined') return;
    this.saveTimer = setTimeout(() => { this.saveTimer = null; void this.saveCache(); }, 2000);
  }

  /** Сохранить снимок подключения и изменившиеся ленты (только полные — с историей и seq). */
  private async saveCache(): Promise<void> {
    if (this.fromCache || !this.serverVersion) return;
    const env = this.environment;
    await cacheStore.saveMeta(env, {
      savedAt: Date.now(),
      activeId: this.activeId,
      sessions: [...this.sessions.values()].map((v) => toCachedSession(v as unknown as CachedSession & Record<string, unknown>)),
      profiles: this.profiles,
      projects: this.projects,
      storage: this.storage,
    });
    for (const v of [...this.sessions.values()]) {
      if (!v.historyLoaded || v.resyncing) continue;
      const seq = this.lastSeq.get(v.id);
      if (seq === undefined) continue; // без seq догон невозможен — такую ленту не кэшируем
      const sig = feedSignature(v.items, seq);
      if (this.feedSigs.get(v.id) === sig) continue;
      this.feedSigs.set(v.id, sig);
      if (feedFits(v.items) === null) continue;
      await cacheStore.saveFeed(env, v.id, { lastSeq: seq, items: v.items, savedAt: Date.now() });
    }
  }

  /** Адрес подключения поменялся (правка в настройках, туннель на другом порту) — переподключиться. */
  setUrl(url: string): void {
    if (url === this.url) return;
    this.url = url;
    if (this.running) { this.close(); this.connect(); }
  }

  private ws: WebSocket | null = null;
  private lastSeq = new Map<string, number>();
  private cmdId = 0;
  private localId = 0;
  /** пауза перед пробуждением выбранной сессии (листание не будит каждую) */
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  /** когда последний раз просили разбудить/продлить — не чаще порогов */
  private wakeAt = new Map<string, number>();
  private listeners = new Set<() => void>();
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** рукопожатие в полёте: id команды и будильник «supervisor не отвечает на hello» (по сокету) */
  private helloWait: { id: string; ws: WebSocket; timer: ReturnType<typeof setTimeout>; retried: boolean } | null = null;
  /** id последнего отправленного hello: его ack (приходит после event:hello и догона) объявляет возможности сервера */
  private helloId: string | null = null;
  /** сервер закрыл соединение по политике (1008 — чужой Origin): тост уже показан, пока hello не пройдёт заново */
  private originRefused = false;
  private retryDelay = 500;
  private closed = false;
  /** пульс текущего сокета (cmd:ping → ack) и счётчик промахов подряд */
  private pingTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTick: (() => void) | null = null;
  private pingMisses = 0;
  /** hello не пришёл подряд столько раз — тост показываем один за обрыв, а не каждые 10 с */
  private helloMisses = 0;
  /** слушатели offline/online окна (сеть ушла/вернулась), снятие в close() */
  private netOff: (() => void) | null = null;
  private pending = new Map<string, { resolve: (r: Reply) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private errorTimer: ReturnType<typeof setTimeout> | null = null;
  private termListeners = new Map<string, Set<(e: TermEvent) => void>>();
  private termOrphans = new Map<string, { events: TermEvent[]; bytes: number }>();
  private connectListeners = new Set<() => void>();
  private rbListeners = new Map<string, Set<(e: RbEvent) => void>>();
  /** подписчики хода входа в подписку (окно «Добавить аккаунт») */
  private loginListeners = new Set<(e: LoginEvent) => void>();
  /** кадр пришёл раньше подписки (до ответа на rb.open) — отдать подписчику, иначе сервер ждёт подтверждения */
  private rbOrphan = new Map<string, RbEvent>();

  /**
   * Синк проектов между средами: проект связан по ИМЕНИ, путь у каждой среды свой
   * (/opt/perimeter на VPS и C:\devs\perimeter на этом компьютере — это один проект).
   * Проекты другой среды, которых нет здесь, — предложения «привязать папку»; сами не создаются.
   */
  syncSuggestions: SyncSuggestion[] = [];

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Коалесценция перерисовок (рецепт рендера Claude Code): мутации хранилища
   * применяются сразу, а UI-флаш — один на кадр. rAF не срабатывает, пока окно
   * перекрыто/свёрнуто (даже при document.hidden === false), поэтому страхуемся таймером:
   * что наступит раньше — то и флашит.
   */
  private notifyScheduled = false;
  notify(): void {
    this.scheduleSave();
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    let done = false;
    const flush = () => {
      if (done) return;
      done = true;
      this.notifyScheduled = false;
      for (const fn of this.listeners) fn();
    };
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(flush);
    setTimeout(flush, 50);
  }

  connect(): void {
    this.closed = false;
    if (this.status !== 'reconnecting') this.status = 'connecting';
    this.notify();
    let ws: WebSocket;
    let open: () => void;
    try {
      ({ socket: ws, open } = openSocket(this.url));
    } catch {
      this.reconnect();
      return;
    }
    this.ws = ws;
    // обработчики привязаны к своему сокету: старый сокет после close() не трогает состояние
    const hello = () => {
      if (this.ws !== ws) return;
      this.status = 'live';
      this.retryDelay = 500;
      this.sendHello(ws, false);
      // пульс — по ack на hello (onHelloAck): пустой ack старого supervisor'а ещё не значит, что он знает cmd:ping.
      // События сети — только для сред через сеть (VPS): локальный supervisor живёт в pipe/loopback, там канал
      // не умирает молча (процесс упал — close придёт сам)
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !this.netOff && this.environment !== LOCAL) {
        const off = () => { if (!this.closed && this.status === 'live') this.drop('нет сети', false); };
        const on = () => { if (!this.closed && this.status !== 'connecting') this.networkBack(); };
        window.addEventListener('offline', off);
        window.addEventListener('online', on);
        this.netOff = () => { window.removeEventListener('offline', off); window.removeEventListener('online', on); };
      }
      // подписки по termId на сервере живут в соединении — после реконнекта панели подключаются заново
      for (const fn of [...this.connectListeners]) {
        try { fn(); } catch { /* слушатель не роняет транспорт */ }
      }
      this.notify();
    };
    ws.onopen = () => {
      if (this.ws !== ws) return;
      // кэш ещё читается — подождать его (seq лент из кэша должны попасть в hello), но не дольше 1,5 с
      if (this.hydrating) void Promise.race([this.hydrating, new Promise((r) => setTimeout(r, 1500))]).then(hello);
      else hello();
    };
    ws.onmessage = (ev) => { if (this.ws === ws) this.handle(String(ev.data)); };
    ws.onclose = (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.stopPings();
      if (this.helloWait?.ws === ws) this.clearHelloWait();
      this.failPending('нет связи с supervisor');
      // сервер закрыл по политике (1008: Origin этого окна для него чужой — сборки окна и supervisor не сходятся):
      // каждый open сбрасывает паузу на 500 мс — без этой правки переспрашивали бы дважды в секунду и заполняли
      // журнал сервера; вслух — один раз, пока hello не пройдёт
      if ((ev as { code?: number } | undefined)?.code === 1008) {
        this.retryDelay = ORIGIN_REFUSED_RETRY_MS;
        if (!this.originRefused) {
          this.originRefused = true;
          this.showError(`Supervisor отклоняет подключение (код 1008): Origin ${typeof location !== 'undefined' ? location.origin : '?'} для него чужой — сборки окна и supervisor не сходятся`);
        }
      }
      if (!this.closed) this.reconnect();
    };
    ws.onerror = () => { /* close последует */ };
    open(); // ipc-сокет открывается после назначенных обработчиков; websocket уже открыт сам
  }

  /**
   * cmd:hello с подсказкой догона (только целые неотрицательные seq: −1 «событий ещё не было» у перенесённой сессии
   * отвергался схемой — и окно молча жило по кэшу, 01.12). retried — повтор после отказа сервера, уже без lastSeq.
   */
  private sendHello(ws: WebSocket, retried: boolean): void {
    const lastSeq = retried ? {} : sanitizeLastSeq(Object.fromEntries(this.lastSeq));
    const id = this.send({ type: 'cmd:hello', lastSeq });
    this.helloId = id;
    this.clearHelloWait();
    const timer = setTimeout(() => {
      if (this.helloWait?.id !== id || this.ws !== ws) return;
      // без hello окно показывает кэш и выглядит как «всё пропало» — говорим вслух (один раз за обрыв) и рвём:
      // соединение, на котором не пришёл hello, дальше само не оживает (канал умер молча)
      this.helloMisses += 1;
      if (this.helloMisses === 1) this.showError('Supervisor не отвечает на приветствие — показан кэш, живых данных нет');
      this.drop('supervisor не отвечает на приветствие');
    }, HELLO_TIMEOUT_MS);
    this.helloWait = { id, ws, timer, retried };
  }

  private clearHelloWait(): void {
    if (this.helloWait) clearTimeout(this.helloWait.timer);
    this.helloWait = null;
  }

  /**
   * Пульс — только серверу, который объявил 'ping' в ack на hello (features): supervisor ≤ 0.3.16 отвечает на
   * незнакомую команду молчанием, и пульс против него два промаха считал линией мёртвой — рвал соединение каждые
   * 30 с и пересобирал туннель (07.12: окно обновилось, сервер ждал конца ходов). Нет features — как до пульса.
   */
  private onHelloAck(data: unknown): void {
    this.serverFeatures = helloFeatures(data);
    if (this.environment === LOCAL) return; // pipe/loopback: канал не умирает молча
    if (helloFeatures(data).includes('ping') && this.ws?.readyState === WebSocket.OPEN) this.startPings(this.ws);
    else this.stopPings();
  }

  private reconnect(): void {
    if (this.retryTimer || this.closed) return;
    this.status = 'reconnecting';
    this.notify();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retryDelay = Math.min(this.retryDelay * 2, 10000);
      this.connect();
    }, this.retryDelay);
  }

  /** Переподключиться сейчас (кнопка «повторить»), без ожидания backoff. */
  reconnectNow(): void {
    if (this.status === 'live') return;
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.retryDelay = 500;
    const old = this.ws;
    this.ws = null;
    this.stopPings();
    old?.close();
    this.connect();
  }

  /**
   * Соединение мертво, хотя сокет не закрылся (сеть пропадала: ssh-канал молча умер, hello/пинг не доходят):
   * рвём сами → обычный цикл переподключения. reset — туннель в main пересобираем (иначе переподключимся
   * в того же зомби: локальный порт слушает, ssh мёртв); локальной среде туннель не нужен.
   */
  private drop(reason: string, reset = true): void {
    const old = this.ws;
    this.stopPings();
    this.clearHelloWait();
    this.ws = null; // onclose старого сокета теперь no-op
    this.status = 'reconnecting';
    this.failPending(reason);
    if (reset && this.environment !== LOCAL) void ipc()?.transportReset?.(this.environment).catch(() => undefined);
    old?.close();
    this.reconnect();
    this.notify();
  }

  /** Сеть вернулась: «живое» соединение могло умереть молча — рвём и подключаемся сразу, без backoff. */
  private networkBack(): void {
    if (this.status === 'live' || this.status === 'reconnecting') this.drop('сеть вернулась — переподключаюсь');
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    this.retryDelay = 500;
    this.connect();
  }

  /** Пульс: каждые PING_MS — cmd:ping, после промаха — сразу ещё раз; PING_MISSES_MAX подряд без ack — drop(). Ответ сбрасывает счётчик. */
  private startPings(ws: WebSocket): void {
    this.stopPings();
    this.pingMisses = 0;
    const again = (delay: number) => { if (this.ws === ws) this.pingTimer = setTimeout(tick, delay); };
    const tick = () => {
      if (this.ws !== ws) return;
      this.pingTimer = null; // пинг в полёте: pingNow() не станет дублировать
      this.request({ type: 'cmd:ping' }, PING_TIMEOUT_MS).then(
        () => { this.pingMisses = 0; again(PING_MS); },
        (e: unknown) => {
          if (this.ws !== ws || (e instanceof CmdError && e.code === 'OFFLINE')) return; // сокет уже закрыт — им и занимается onclose
          this.pingMisses += 1;
          if (this.pingMisses >= PING_MISSES_MAX) { this.drop('supervisor не отвечает'); return; }
          again(0); // первый промах — не ждём интервал, переспрашиваем сейчас
        },
      );
    };
    this.pingTimer = setTimeout(tick, PING_MS);
    this.pingTick = tick;
  }

  private stopPings(): void {
    if (this.pingTimer) clearTimeout(this.pingTimer);
    this.pingTimer = null;
    this.pingTick = null;
  }

  /** Команда не дождалась ответа на «живом» соединении — не ждём очередного пульса, проверяем линию сразу */
  private pingNow(): void {
    if (!this.pingTimer || !this.pingTick) return; // пинг уже в полёте или пульса нет — не дублируем
    this.pingTimer = null;
    this.pingTick();
  }

  close(): void {
    this.closed = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    this.netOff?.();
    this.netOff = null;
    const ws = this.ws;
    this.ws = null; // onclose старого сокета теперь no-op
    this.stopPings();
    this.clearHelloWait();
    this.helloId = null;
    ws?.close();
    this.failPending('клиент закрыт');
    // иначе выключенное подключение так и числилось бы «на связи»
    if (this.status !== 'closed') { this.status = 'closed'; this.notify(); }
  }

  /** Подключён или подключается (сокет открыт либо ждёт повтора). */
  get running(): boolean {
    return !this.closed && (this.ws !== null || this.retryTimer !== null);
  }

  /** Подключиться, если ещё не подключены (повторный вызов не плодит второй сокет). */
  ensureConnected(): void {
    if (!this.running) this.connect();
  }

  // ─── удалённый браузер (ретрансляция) ─────────────────────────────────────

  private onRbFrame(f: { type: string; rbId: string } & Record<string, unknown>): void {
    const subs = this.rbListeners.get(f.rbId);
    const ev: RbEvent = f.type === 'event:rb.frame'
      ? { type: 'frame', data: String(f['data']), width: Number(f['width']), height: Number(f['height']) }
      : f.type === 'event:rb.state'
        ? {
            type: 'state', url: String(f['url'] ?? ''), title: String(f['title'] ?? ''), loading: f['loading'] === true,
            ...(typeof f['canGoBack'] === 'boolean' ? { canGoBack: f['canGoBack'] } : {}),
            ...(typeof f['canGoForward'] === 'boolean' ? { canGoForward: f['canGoForward'] } : {}),
          }
        : { type: 'exit', ...(typeof f['reason'] === 'string' ? { reason: f['reason'] } : {}) };
    if (!subs || subs.size === 0) {
      if (ev.type === 'frame') {
        if (this.rbOrphan.size > 8) this.rbOrphan.delete(this.rbOrphan.keys().next().value!);
        this.rbOrphan.set(f.rbId, ev);
      }
      return;
    }
    for (const fn of [...subs]) {
      try { fn(ev); } catch { /* подписчик не роняет транспорт */ }
    }
  }

  /** Подписка на кадры/состояние удалённого браузера. */
  onRb(rbId: string, cb: (e: RbEvent) => void): () => void {
    let set = this.rbListeners.get(rbId);
    if (!set) { set = new Set(); this.rbListeners.set(rbId, set); }
    set.add(cb);
    const early = this.rbOrphan.get(rbId);
    if (early) {
      this.rbOrphan.delete(rbId);
      queueMicrotask(() => { if (set!.has(cb)) cb(early); });
    }
    return () => { set!.delete(cb); if (set!.size === 0) this.rbListeners.delete(rbId); };
  }

  /** Запустить браузер на машине supervisor'а. Первый запуск Chromium — несколько секунд. */
  async rbOpen(o: { url?: string; width: number; height: number; quality?: number }): Promise<{ rbId: string; url: string; title: string }> {
    // кадры по подтверждению: на медленном туннеле задержка не копится (следующий — после rbAck)
    const r = await this.request({ type: 'cmd:rb.open', ...o, ackFrames: true }, 45_000);
    return r.data as { rbId: string; url: string; title: string };
  }

  async rbList(): Promise<Array<{ rbId: string; url: string; title: string; width: number; height: number }>> {
    const r = await this.request({ type: 'cmd:rb.list' }, PANEL_TIMEOUT_MS);
    return (r.data as { browsers?: Array<{ rbId: string; url: string; title: string; width: number; height: number }> } | undefined)?.browsers ?? [];
  }

  async rbAttach(rbId: string): Promise<{ rbId: string; url: string; title: string }> {
    const r = await this.request({ type: 'cmd:rb.attach', rbId, ackFrames: true }, PANEL_TIMEOUT_MS);
    return r.data as { rbId: string; url: string; title: string };
  }

  rbNavigate(rbId: string, to: { url?: string; action?: 'back' | 'forward' | 'reload' | 'stop' }): void {
    void this.request({ type: 'cmd:rb.navigate', rbId, ...to }, PANEL_TIMEOUT_MS).catch((e: unknown) => this.showError(`Браузер: ${e instanceof Error ? e.message : String(e)}`));
  }

  /** Ввод — без ожидания ответа (движения мыши идут десятками в секунду). */
  rbInput(rbId: string, input: Record<string, unknown>): void {
    this.send({ type: 'cmd:rb.input', rbId, input });
  }

  /** Кадр показан — можно следующий (без ответа). */
  rbAck(rbId: string): void {
    this.send({ type: 'cmd:rb.ack', rbId });
  }

  rbResize(rbId: string, width: number, height: number): void {
    this.send({ type: 'cmd:rb.resize', rbId, width, height });
  }

  rbClose(rbId: string): void {
    this.send({ type: 'cmd:rb.close', rbId });
  }

  /** Запомнить проекты этой среды, пересчитать предложения синка и сообщить другой среде. */
  private refreshSync(): void {
    localStorage.setItem(`perimeter:projects:${this.environment}`, JSON.stringify(this.projects));
    this.recomputeSync();
    this.onProjectsChanged?.();
  }

  /** Предложения синка по свежим снимкам проектов парных сред (они могли подключиться позже). */
  recomputeSync(): void {
    let dismissed: string[] = [];
    try { dismissed = JSON.parse(localStorage.getItem(`perimeter:sync-dismissed:${this.environment}`) ?? '[]') as string[]; } catch { dismissed = []; }
    const seen = new Set<string>();
    const out: SyncSuggestion[] = [];
    for (const peer of syncPeers(this.environment)) {
      for (const sug of computeSyncSuggestions(this.projects, loadEnvProjects(peer), peer, dismissed)) {
        const k = sug.name.trim().toLowerCase();
        if (!seen.has(k)) { seen.add(k); out.push(sug); }
      }
    }
    this.syncSuggestions = out;
    this.notify();
  }

  /** Привязать проект другой среды к папке здесь (создаёт проект с тем же именем и дефолтами). */
  async linkProject(sug: SyncSuggestion, path: string): Promise<boolean> {
    const id = await this.newProject(sug.name, path, {
      ...(sug.profile !== undefined ? { profile: sug.profile } : {}),
      ...(sug.model !== undefined ? { model: sug.model } : {}),
      ...(sug.permissionMode !== undefined ? { permissionMode: sug.permissionMode } : {}),
    });
    return id !== null;
  }

  /** «Не предлагать» — проект другой среды здесь не нужен. */
  dismissSync(name: string): void {
    const key = `perimeter:sync-dismissed:${this.environment}`;
    let list: string[] = [];
    try { list = JSON.parse(localStorage.getItem(key) ?? '[]') as string[]; } catch { list = []; }
    if (!list.includes(name)) list.push(name);
    localStorage.setItem(key, JSON.stringify(list));
    this.recomputeSync();
  }

  // ─── транспорт ────────────────────────────────────────────────────────────

  private nextId(): string {
    this.cmdId += 1;
    return `ui-${this.cmdId}`;
  }

  /** Отправить команду без ожидания ответа; шапку (v/ts/id) добавляем сами. */
  send(frame: Record<string, unknown>): string {
    const id = typeof frame['id'] === 'string' ? frame['id'] : this.nextId();
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ v: PROTOCOL_VERSION, ts: Date.now(), ...frame, id }));
    }
    return id;
  }

  /** Команда с ответом: резолвится ack, реджектится err/таймаутом/обрывом. */
  request(frame: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Reply> {
    if (this.ws?.readyState !== WebSocket.OPEN) {
      return Promise.reject(new CmdError('OFFLINE', 'нет связи с supervisor'));
    }
    const id = this.nextId();
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new CmdError('TIMEOUT', 'supervisor не ответил вовремя'));
        // «живое» соединение молчит — возможно, канал умер (сеть пропадала): линию проверяем сразу, а не по расписанию
        if (frame['type'] !== 'cmd:ping') this.pingNow();
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ ...frame, id });
    });
  }

  private failPending(reason: string): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new CmdError('OFFLINE', reason));
    }
    this.pending.clear();
  }

  // ─── «С сервера»: ключи пользователя службы ───
  /** Открытые SSH-ключи пользователя службы (приватные сервер не отдаёт). Ошибка — исключением (CmdError). */
  async keysList(): Promise<ServerKey[]> {
    const r = await this.request({ type: 'cmd:keys.list' });
    return ((r.data as { keys?: ServerKey[] } | undefined)?.keys) ?? [];
  }

  async keysCreate(): Promise<ServerKey | null> {
    const r = await this.request({ type: 'cmd:keys.create' }, 30_000);
    return (r.data as { key?: ServerKey } | undefined)?.key ?? null;
  }

  /** Поиск сессий (как /resume): все транскрипты аккаунтов сервера; foreign — только вне Perimeter. */
  async searchSessions(query: string, foreign = false, limit?: number): Promise<{ sessions: FoundSession[]; total: number }> {
    const r = await this.request({ type: 'cmd:sessions.search', ...(query ? { query } : {}), ...(foreign ? { foreign: true } : {}), ...(limit ? { limit } : {}) }, 60_000);
    return r.data as { sessions: FoundSession[]; total: number };
  }

  /** Завести сессию Claude Code вне Perimeter (resume по её id); резолвится id сессии Perimeter. */
  async adoptSession(account: string, claudeSessionId: string, name?: string): Promise<string> {
    const r = await this.request({ type: 'cmd:sessions.adopt', account, claudeSessionId, ...(name ? { name } : {}) });
    const sid = (r.data as { sessionId: string }).sessionId;
    await this.refreshSessions();
    return sid;
  }

  /**
   * Сессии Claude Code вне Perimeter на этой среде (владелец 29.11: «не вижу поиска сессий, которые были на компе
   * до нас») — для строки «Вне Perimeter · N» в сайдбаре. Обновляет фоновый скан и поиск.
   */
  foreign: FoundSession[] = [];
  private foreignInFlight: Promise<void> | null = null;

  /** Перечитать чужие сессии. Ошибки молча: старый supervisor без поиска. */
  refreshForeign(): Promise<void> {
    if (this.foreignInFlight) return this.foreignInFlight;
    this.foreignInFlight = this.searchSessions('', true, 500)
      .then((r) => { this.foreign = r.sessions; }, () => undefined)
      .finally(() => { this.foreignInFlight = null; this.notify(); });
    return this.foreignInFlight;
  }

  /**
   * Завести чужие сессии пачкой — «в проект»: каждая в проект своей папки (Claude Code ищет историю по папке),
   * для папок без проекта он создаётся. Заведённые появляются в сайдбаре «остывшими», первый ход поднимет с историей.
   */
  async adoptToProject(items: FoundSession[]): Promise<AdoptResult> {
    const plan = planAdopt(items, this.projects);
    const res: AdoptResult = { adopted: [], created: [], failed: [...plan.failed] };
    for (const g of plan.groups) {
      if (!g.project) {
        const id = await this.newProject(g.create ?? pathBase(g.cwd), g.cwd);
        const made = id !== null ? this.projects.find((p) => p.id === id) : undefined;
        if (!made) {
          res.failed.push(...g.sessions.map((x) => ({ title: x.title, error: 'не удалось создать проект для папки' })));
          continue;
        }
        g.project = made;
        res.created.push(made.name);
      }
      for (const x of g.sessions) {
        try { res.adopted.push(await this.adoptSession(x.account, x.claudeSessionId, x.title)); }
        catch (e) { res.failed.push({ title: x.title, error: e instanceof Error ? e.message : String(e) }); }
      }
    }
    await this.refreshForeign();
    return res;
  }

  /** «Окружение»: что стоит в этой среде и ресурсы (cmd:env.probe). */
  async envProbe(): Promise<EnvProbe> {
    const r = await this.request({ type: 'cmd:env.probe' }, 60_000);
    return r.data as EnvProbe;
  }

  /** Переезд: опись этого сервера (что хранится, сколько, состояние git; секреты — флагом). */
  async migrateInventory(): Promise<Inventory> {
    const r = await this.request({ type: 'cmd:migrate.inventory' }, 120_000);
    return r.data as Inventory;
  }

  // ─── переезд пакетом (cmd:migrate.*) ───
  async migrateExport(selection: MigrateSelection): Promise<{ pkg: string; bytes: number; sha256: string; manifest: MigrateManifest }> {
    const r = await this.request({ type: 'cmd:migrate.export', selection }, 30 * 60_000);
    return r.data as { pkg: string; bytes: number; sha256: string; manifest: MigrateManifest };
  }

  async migrateRead(pkg: string, offset: number, length: number): Promise<{ data: string; eof: boolean; bytes: number }> {
    const r = await this.request({ type: 'cmd:migrate.read', pkg, offset, length }, 120_000);
    return r.data as { data: string; eof: boolean; bytes: number };
  }

  async migrateUpload(pkg: string | undefined, offset: number, data: string): Promise<{ pkg: string; bytes: number }> {
    const r = await this.request({ type: 'cmd:migrate.upload', ...(pkg !== undefined ? { pkg } : {}), offset, data }, 120_000);
    return r.data as { pkg: string; bytes: number };
  }

  async migratePreview(pkg: string, sha256?: string): Promise<{ manifest: MigrateManifest; decisions: MigrateDecision[] }> {
    const r = await this.request({ type: 'cmd:migrate.preview', pkg, ...(sha256 !== undefined ? { sha256 } : {}) }, 5 * 60_000);
    return r.data as { manifest: MigrateManifest; decisions: MigrateDecision[] };
  }

  async migrateImport(pkg: string, chosen: string[]): Promise<Array<{ id: string; ok: boolean; text: string }>> {
    const r = await this.request({ type: 'cmd:migrate.import', pkg, chosen }, 60 * 60_000);
    // аккаунты/проекты/сессии на сервере поменялись — подтянуть
    await Promise.all([this.refreshProjects(), this.refreshSessions()]);
    return ((r.data as { lines?: Array<{ id: string; ok: boolean; text: string }> }).lines) ?? [];
  }

  /**
   * Список проектов с сервера: он приходит только в hello, после переезда проекты на цели созданы, а в окне
   * их нет — сессии висят «без проекта» до переподключения (владелец 01.12: «проекты не создались, по крайней
   * мере в UI»).
   */
  async refreshProjects(): Promise<void> {
    const r = await this.request({ type: 'cmd:project.list' }).catch(() => null);
    const list = (r?.data as { projects?: ProjectInfo[] } | undefined)?.projects;
    if (!Array.isArray(list)) return;
    this.projects = list;
    this.recomputeSync?.();
    this.notify();
  }

  migrateDrop(pkg: string): void {
    void this.request({ type: 'cmd:migrate.drop', pkg }).catch(() => undefined);
  }

  /** Вход в GitHub с сервера (ssh -T git@github.com под пользователем службы). */
  async keysCheck(): Promise<GithubCheck> {
    const r = await this.request({ type: 'cmd:keys.check' }, 40_000);
    return r.data as GithubCheck;
  }

  /** Команда «выстрелил и забыл», но ошибка — в тост. */
  private fire(frame: Record<string, unknown>, what: string): Promise<Reply | null> {
    return this.request(frame).catch((e: unknown) => {
      this.showError(`${what}: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    });
  }

  showError(msg: string): void {
    this.lastError = msg;
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => { this.lastError = ''; this.notify(); }, 8000);
    this.notify();
  }

  dismissError(): void {
    this.lastError = '';
    this.notify();
  }

  select(id: string | null): void {
    this.activeId = id;
    if (id) {
      this.ensureHistory(id);
      this.wake(id, 'select');
      // контекст и параметры запуска — сразу при выборе (эффект в App на первую смену сессии не срабатывал: стенд 01.12)
      if (this.status === 'live') { this.requestContext(id); this.requestRuntime(id); }
    }
    this.notify();
  }

  /**
   * Разбудить заранее (владелец 2026-11-26: «шов незаметным»): остывшую — supervisor поднимает процесс с историей,
   * к отправке он готов; живой — продлить простой, пока на неё смотрят и пишут. select — с паузой, typing — сразу.
   */
  wake(sid: string, reason: 'select' | 'typing'): void {
    if (reason === 'select') {
      if (this.wakeTimer) clearTimeout(this.wakeTimer);
      this.wakeTimer = setTimeout(() => {
        this.wakeTimer = null;
        if (this.activeId === sid) this.wakeNow(sid);
      }, WAKE_SELECT_DELAY_MS);
      return;
    }
    this.wakeNow(sid);
  }

  private wakeNow(sid: string): void {
    const s = this.sessions.get(sid);
    if (!s || s.archived || this.status !== 'live' || this.fromCache) return;
    const cold = isCold(s.state);
    if (!cold && s.state !== 'idle') return; // занята ходом/карточкой — простой и так не тикает
    const now = Date.now();
    if (now - (this.wakeAt.get(sid) ?? 0) < (cold ? WAKE_COLD_THROTTLE_MS : WAKE_TOUCH_THROTTLE_MS)) return;
    this.wakeAt.set(sid, now);
    // флаг — до запроса: кадр «initializing» приходит раньше ответа, без флага сессия мигнула бы «запускается»
    if (cold) {
      s.waking = now;
      this.notify();
      // держать отправку дольше WAKE_HOLD_MAX_MS не будем — перерисовать, даже если кадров так и не пришло
      setTimeout(() => this.notify(), WAKE_HOLD_MAX_MS + 50);
    }
    const done = (woken: boolean) => {
      const v = this.sessions.get(sid);
      if (!cold || woken || v?.waking === undefined) return;
      delete v.waking; // лимит/мало памяти/старый supervisor без wake — проснётся сообщением, как раньше
      this.notify();
    };
    this.request({ type: 'cmd:session.wake', sessionId: sid }).then(
      (r) => done((r.data as { result?: string } | undefined)?.result === 'woken'),
      () => done(false),
    );
  }

  /** Подтянуть историю сессии из транскрипта, если её ещё нет (при открытии сессии). */
  ensureHistory(sid: string): void {
    const s = this.sessions.get(sid);
    if (!s || s.historyLoaded || s.resyncing) return;
    if (s.cachedFeed) { this.loadCachedFeed(sid); return; }
    if (this.status === 'live') this.resync(sid);
  }

  // ─── команды ──────────────────────────────────────────────────────────────

  /** Создать сессию; резолвится её id (null — ошибка, уже показана тостом). Новая сессия становится активной. */
  async newSession(opts?: { profile?: string; projectId?: string; name?: string; model?: string; permissionMode?: string; effort?: EffortLevel; ultracode?: boolean }): Promise<string | null> {
    const name = opts?.name ?? `сессия ${new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`;
    const r = await this.fire({
      type: 'cmd:session.new', name,
      ...(opts?.effort !== undefined ? { effort: opts.effort } : {}),
      ...(opts?.ultracode ? { ultracode: true } : {}),
      ...(opts?.profile !== undefined ? { profile: opts.profile } : {}),
      ...(opts?.projectId !== undefined ? { projectId: opts.projectId } : {}),
      ...(opts?.model !== undefined ? { model: opts.model } : {}),
      ...(opts?.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
    }, 'Не удалось создать сессию');
    const sid = (r?.data as { sessionId?: string } | undefined)?.sessionId;
    if (!sid) return null;
    const s = this.ensure(sid, name);
    s.name = name;
    const project = opts?.projectId ? this.projects.find((p) => p.id === opts.projectId) : undefined;
    const profile = opts?.profile ?? project?.profile;
    if (profile) s.profile = profile;
    if (opts?.projectId) s.projectId = opts.projectId;
    s.model ??= opts?.model ?? project?.model;
    s.permissionMode ??= opts?.permissionMode ?? project?.permissionMode;
    if (opts?.effort !== undefined) s.effort = opts.effort;
    if (opts?.ultracode) s.ultracode = true;
    // новая сессия: подтягивать из транскрипта нечего — иначе ответ ресинка затрёт первое сообщение в ленте
    s.historyLoaded = true;
    this.select(sid);
    void this.refreshSessions();
    return sid;
  }

  /** Сводка сессий с сервера (имена/профили/проекты) — после создания и форка. */
  async refreshSessions(): Promise<void> {
    const r = await this.request({ type: 'cmd:session.list' }).catch(() => null);
    const list = (r?.data as { sessions?: Array<{ id: string; name: string; state: string; needs?: string | null } & SessionFields> } | undefined)?.sessions;
    if (!list) return;
    for (const s of list) {
      const v = this.ensure(s.id, s.name);
      v.name = s.name;
      applySessionFields(v, s);
      v.archived = s.archived === true;
    }
    this.notify();
  }

  /** Создать проект; резолвится id проекта (null при ошибке). Обновляет список. */
  async newProject(name: string, path: string, opts?: { profile?: string; model?: string; permissionMode?: string }): Promise<string | null> {
    const r = await this.fire({
      type: 'cmd:project.new', name, path,
      ...(opts?.profile !== undefined ? { profile: opts.profile } : {}),
      ...(opts?.model !== undefined ? { model: opts.model } : {}),
      ...(opts?.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
    }, 'Не удалось создать проект');
    const project = (r?.data as { project?: ProjectInfo } | undefined)?.project;
    if (!project) return null;
    if (!this.projects.some((p) => p.id === project.id)) this.projects = [...this.projects, project];
    this.refreshSync();
    this.notify();
    return project.id;
  }

  // ─── хранилище и проекты ─────────────────────────────────────────────────

  /** Сменить папку хранилища среды (нет — supervisor создаст). */
  async setStorage(root: string): Promise<StorageInfoFrame> {
    const r = await this.request({ type: 'cmd:storage.set', root }, PROFILE_TIMEOUT_MS);
    const st = (r.data as { storage?: StorageInfoFrame } | undefined)?.storage;
    if (!st) throw new CmdError('BAD_REPLY', 'supervisor не вернул хранилище');
    this.storage = st;
    this.notify();
    return st;
  }

  /** Что станет с папкой проекта в этой среде — без побочных эффектов. */
  async inspectProject(q: { source: ProjectSource; slug?: string; path?: string; gitUrl?: string }): Promise<ProjectPlan> {
    const r = await this.request({ type: 'cmd:project.inspect', ...q }, PROFILE_TIMEOUT_MS);
    return r.data as ProjectPlan;
  }

  /** Создать проект: папка по имени в хранилище, клон git или готовая папка. Клон может идти минутами. */
  async createProject(o: { name: string; source: ProjectSource; slug?: string; path?: string; gitUrl?: string; profile?: string; model?: string; permissionMode?: string }): Promise<{ project: ProjectInfo; action: string; path: string }> {
    const r = await this.request({ type: 'cmd:project.create', ...o }, o.source === 'git' ? 11 * 60_000 : PROFILE_TIMEOUT_MS);
    const d = r.data as { project?: ProjectInfo; action?: string; path?: string } | undefined;
    if (!d?.project) throw new CmdError('BAD_REPLY', 'supervisor не вернул проект');
    if (!this.projects.some((p) => p.id === d.project!.id)) this.projects = [...this.projects, d.project];
    this.refreshSync();
    this.notify();
    return { project: d.project, action: d.action ?? 'created', path: d.path ?? d.project.path };
  }

  /** Обзор проектов среды для настроек. */
  async scanProjects(): Promise<ProjectScan> {
    const r = await this.request({ type: 'cmd:project.scan' }, PROFILE_TIMEOUT_MS);
    const d = r.data as ProjectScan;
    if (d?.storage) { this.storage = d.storage; this.notify(); }
    return d;
  }

  /** Создать пропавшую папку проекта. */
  async mkdirProject(projectId: string): Promise<void> {
    await this.request({ type: 'cmd:project.mkdir', projectId }, PROFILE_TIMEOUT_MS);
  }

  /** Убрать проект из списка (папка остаётся на диске). */
  async deleteProject(projectId: string): Promise<void> {
    await this.request({ type: 'cmd:project.delete', projectId }, PROFILE_TIMEOUT_MS);
    this.projects = this.projects.filter((p) => p.id !== projectId);
    this.refreshSync();
    this.notify();
  }

  /** Смена настроек живой сессии: модель/режим/усилие/ultracode на лету, профиль между ходами. effort: null — по умолчанию. */
  async setSessionSettings(sid: string, s: { model?: string; permissionMode?: string; profile?: string; effort?: EffortLevel | null; ultracode?: boolean; compactWindow?: number | null }): Promise<boolean> {
    const r = await this.fire({
      type: 'cmd:session.settings', sessionId: sid,
      ...(s.model !== undefined ? { model: s.model } : {}),
      ...(s.permissionMode !== undefined ? { permissionMode: s.permissionMode } : {}),
      ...(s.profile !== undefined ? { profile: s.profile } : {}),
      ...(s.effort !== undefined ? { effort: s.effort } : {}),
      ...(s.ultracode !== undefined ? { ultracode: s.ultracode } : {}),
      ...(s.compactWindow !== undefined ? { compactWindow: s.compactWindow } : {}),
    }, 'Настройки сессии не применились');
    const upd = (r?.data as { session?: { id: string } & SessionFields } | undefined)?.session;
    const v = this.sessions.get(sid);
    if (upd && v) {
      applySessionFields(v, upd);
      this.notify();
    }
    return r !== null;
  }

  /** Заменить профиль в списке (ответ supervisor'а на правку/обновление моделей). */
  private putProfile(p: ProfileInfo): void {
    const i = this.profiles.findIndex((x) => x.name === p.name);
    this.profiles = i < 0 ? [...this.profiles, p] : this.profiles.map((x, j) => (j === i ? p : x));
    this.notify();
  }

  /**
   * Модели аккаунта; refresh — спросить у Claude Code заново (поднимает claude на несколько секунд).
   * Ошибка — исключение с текстом supervisor'а (настройки показывают его у аккаунта).
   */
  /**
   * Лимиты аккаунта (usage). Повторный вызов, пока первый идёт, ждёт его же; ошибки молча — лимиты справочные.
   * refresh — спросить источник заново (иначе supervisor отдаёт свежее минуты из памяти).
   */
  /** Лимиты аккаунта старше maxAgeMs (или их нет) — подгрузить; свежие — не трогать. */
  refreshUsageIfStale(profile: string, maxAgeMs = 60_000): void {
    const cur = this.usage.get(profile);
    if (this.status === 'live' && (!cur || Date.now() - cur.fetchedAt > maxAgeMs)) void this.loadUsage(profile);
  }

  loadUsage(profile: string, refresh = false): Promise<void> {
    const cur = this.usageInFlight.get(profile);
    if (cur) return cur;
    const p = this.request({ type: 'cmd:profile.usage', profile, ...(refresh ? { refresh: true } : {}) }, 40_000).then(
      (r) => {
        const d = r.data as { usage?: UsageInfo | null; note?: string } | undefined;
        this.usage.set(profile, { usage: d?.usage ?? null, ...(d?.note ? { note: d.note } : {}), fetchedAt: Date.now() });
        this.notify();
      },
      () => undefined,
    ).finally(() => { this.usageInFlight.delete(profile); });
    this.usageInFlight.set(profile, p);
    return p;
  }

  async profileModels(profile: string, refresh = false): Promise<ProfileInfo> {
    const r = await this.request({ type: 'cmd:profile.models', profile, ...(refresh ? { refresh: true } : {}) }, refresh ? 60_000 : PROFILE_TIMEOUT_MS);
    const p = (r.data as { profile?: ProfileInfo } | undefined)?.profile;
    if (!p) throw new CmdError('BAD_REPLY', 'supervisor не вернул профиль');
    this.putProfile(p);
    return p;
  }

  /**
   * Новый ключ API аккаунта: уходит в supervisor своей среды и пишется в env профиля; обратно не возвращается.
   * Простаивающие сессии аккаунта supervisor останавливает — следующее сообщение поднимет их с новым ключом.
   */
  async setProfileKey(profile: string, apiKey: string): Promise<{ profile: ProfileInfo; restarted: number; busy: number }> {
    const r = await this.request({ type: 'cmd:profile.update', profile, apiKey }, PROFILE_TIMEOUT_MS);
    const d = r.data as { profile?: ProfileInfo; restarted?: number; busy?: number } | undefined;
    if (!d?.profile) throw new CmdError('BAD_REPLY', 'supervisor не вернул профиль');
    this.putProfile(d.profile);
    return { profile: d.profile, restarted: d.restarted ?? 0, busy: d.busy ?? 0 };
  }

  /** Новый аккаунт на ключе API по шаблону; ключ только уходит на сервер. */
  async addKeyProfile(o: { name: string; displayName?: string; template: KeyTemplate; baseUrl?: string; apiKey: string }): Promise<ProfileInfo> {
    const r = await this.request({ type: 'cmd:profile.add', ...o }, PROFILE_TIMEOUT_MS);
    const p = (r.data as { profile?: ProfileInfo } | undefined)?.profile;
    if (!p) throw new CmdError('BAD_REPLY', 'supervisor не вернул профиль');
    this.putProfile(p);
    return p;
  }

  /**
   * Удалить аккаунт: без сессий (архив в том числе) и не аккаунт самого Perimeter. Ошибка — исключение с текстом
   * supervisor'а (настройки показывают его у кнопки). Ключ/токен аккаунта уходят вместе с его папкой (folder).
   */
  async removeProfile(name: string): Promise<{ folder: boolean }> {
    const r = await this.request({ type: 'cmd:profile.remove', profile: name }, PROFILE_TIMEOUT_MS);
    this.profiles = this.profiles.filter((p) => p.name !== name);
    this.notify();
    return (r.data ?? {}) as { folder: boolean };
  }

  /** Проверить ключ мини-запросом: черновика (шаблон + ключ) или существующего аккаунта. */
  async checkKey(o: { profile?: string; template?: KeyTemplate; baseUrl?: string; apiKey?: string }): Promise<KeyCheck> {
    const r = await this.request({ type: 'cmd:profile.check', ...o }, 30_000);
    return (r.data ?? { ok: false, ms: 0, message: 'пустой ответ' }) as KeyCheck;
  }

  /** Начать вход в подписку Claude на сервере (новый аккаунт или существующий profile). Ссылка ждётся до 30 с. */
  /** ownBrowser — свой компьютер: страницу входа Claude Code открыл в обычном браузере, вход завершится сам. */
  async loginStart(o: { profile?: string; name?: string; displayName?: string; width: number; height: number }): Promise<{ loginId: string; rbId?: string; url?: string; ownBrowser?: boolean }> {
    const r = await this.request({ type: 'cmd:profile.login.start', ...o }, 60_000);
    return r.data as { loginId: string; rbId?: string; url?: string; ownBrowser?: boolean };
  }

  /** Выпустить токен подписки (`claude setup-token`) на машине этого supervisor'а — у локального вход в браузере владельца. */
  async tokenStart(): Promise<{ loginId: string; url?: string }> {
    const r = await this.request({ type: 'cmd:profile.token.start' }, 60_000);
    return r.data as { loginId: string; url?: string };
  }

  /** Забрать выпущенный токен — один раз. */
  async tokenTake(loginId: string): Promise<string> {
    const r = await this.request({ type: 'cmd:profile.token.take', loginId }, PROFILE_TIMEOUT_MS);
    return String((r.data as { token?: string } | undefined)?.token ?? '');
  }

  async loginCode(loginId: string, code: string): Promise<void> {
    await this.request({ type: 'cmd:profile.login.code', loginId, code }, PROFILE_TIMEOUT_MS);
  }

  loginCancel(loginId: string): void {
    void this.request({ type: 'cmd:profile.login.cancel', loginId }, PROFILE_TIMEOUT_MS).catch(() => undefined);
  }

  onLogin(cb: (e: LoginEvent) => void): () => void {
    this.loginListeners.add(cb);
    return () => this.loginListeners.delete(cb);
  }

  /** MCP-серверы аккаунта со статусами (`claude mcp list` на сервере проверяет каждый — до минуты). */
  async mcpList(profile: string): Promise<McpServer[]> {
    const r = await this.request({ type: 'cmd:mcp.list', profile }, 120_000);
    return ((r.data as { servers?: McpServer[] } | undefined)?.servers) ?? [];
  }

  /** Добавить MCP-сервер аккаунту; секреты только уходят на сервер. Возвращает обновлённый список. */
  async mcpAdd(profile: string, name: string, config: McpConfig): Promise<McpServer[]> {
    const r = await this.request({ type: 'cmd:mcp.add', profile, name, config }, 120_000);
    return ((r.data as { servers?: McpServer[] } | undefined)?.servers) ?? [];
  }

  async mcpRemove(profile: string, name: string): Promise<McpServer[]> {
    const r = await this.request({ type: 'cmd:mcp.remove', profile, name }, 120_000);
    return ((r.data as { servers?: McpServer[] } | undefined)?.servers) ?? [];
  }

  /** Вход OAuth в MCP-сервер на стороне сервера (как вход в подписку): ход — event:profile.login. */
  /** Поиск в каталоге MCP (через supervisor — он же проверяет, есть ли на сервере npx/uvx/docker). */
  /** Общий список MCP среды; check — статусы (`claude mcp list` у каждого аккаунта, до минуты). */
  async mcpShared(check = false): Promise<McpShared> {
    const r = await this.request({ type: 'cmd:mcp.shared', ...(check ? { check: true } : {}) }, check ? 180_000 : 30_000);
    const d = (r.data ?? {}) as Partial<McpShared>;
    return { targets: d.targets ?? [], servers: d.servers ?? [], other: d.other ?? [], ...(d.presets ? { presets: d.presets } : {}) };
  }

  /** Поставить недостающие серверы стандартного набора z.ai всем аккаунтам. */
  async mcpPreset(preset: 'zai'): Promise<{ added: string[]; results: Record<string, McpSharedResult[]> }> {
    const r = await this.request({ type: 'cmd:mcp.preset', preset }, 300_000);
    const d = (r.data ?? {}) as { added?: string[]; results?: Record<string, McpSharedResult[]> };
    return { added: d.added ?? [], results: d.results ?? {} };
  }

  /** Включить/выключить общий сервер у аккаунта (у всех аккаунтов с тем же файлом настроек). */
  async mcpToggle(profile: string, name: string, on: boolean): Promise<void> {
    await this.request({ type: 'cmd:mcp.toggle', profile, name, on }, 120_000);
  }

  /** Добавить сервер всем аккаунтам и в общий список; секреты только уходят на сервер. */
  async mcpSharedAdd(name: string, config: McpConfig, profiles?: string[]): Promise<McpSharedResult[]> {
    const r = await this.request({ type: 'cmd:mcp.shared.add', name, config, ...(profiles ? { profiles } : {}) }, 300_000);
    return ((r.data as { results?: McpSharedResult[] } | undefined)?.results) ?? [];
  }

  /** Удалить сервер у всех аккаунтов и из общего списка. */
  async mcpSharedRemove(name: string): Promise<McpSharedResult[]> {
    const r = await this.request({ type: 'cmd:mcp.shared.remove', name }, 300_000);
    return ((r.data as { results?: McpSharedResult[] } | undefined)?.results) ?? [];
  }

  /** Настройки сабагентов: под каким аккаунтом и в каком режиме запускать воркера, если не сказано явно (null — как у родителя). */
  async delegateSettings(): Promise<DelegateSettings> {
    const r = await this.request({ type: 'cmd:delegate.settings' }, 15_000);
    return normDelegateSettings(r.data);
  }

  /** Изменить настройки сабагентов (переданные поля; null — «как у родителя»). */
  async setDelegateSettings(patch: { account?: string | null; mode?: string | null }): Promise<DelegateSettings> {
    const r = await this.request({ type: 'cmd:delegate.settings.set', ...patch }, 15_000);
    return normDelegateSettings(r.data);
  }

  /** Настройки сервера «сколько живут сессии» (cmd:server.settings; шлём только серверу с возможностью server.settings). */
  serverSettings(): Promise<ServerSettings> {
    return this.panelCmd({ type: 'cmd:server.settings' }, parseServerSettings, 'настройку простоя сессий (server.settings)');
  }

  /** Останавливать процесс после простоя (мс; 0 — никогда): действует сразу и переживает рестарт supervisor'а. */
  setServerSettings(patch: { idleTimeoutMs: number }): Promise<ServerSettings> {
    return this.panelCmd({ type: 'cmd:server.settings.set', ...patch }, parseServerSettings, 'настройку простоя сессий (server.settings)');
  }

  // ─── вебхук GitHub (23.12): подписка сессии на события; секрет показывается один раз (ack subscribe / rotateSecret) ───

  /** Подписка сервера (null — её нет). Шлём только серверу с возможностью hooks. */
  async hooksGet(): Promise<GithubHookView | null> {
    return (await this.panelCmd({ type: 'cmd:hooks.get' }, parseGithubAck, 'вебхук GitHub (hooks)')).github;
  }

  /** Подписать сессию на события (все, если events не заданы); url — адрес вебхука от окна (публичный адрес установщика). Секрет — в ответе, только при создании. */
  async hooksSubscribe(o: { sessionId: string; events?: HookEvent[]; url?: string }): Promise<{ github: GithubHookView; secret?: string; created: boolean }> {
    const r = await this.panelCmd({ type: 'cmd:hooks.subscribe', sessionId: o.sessionId, ...(o.events ? { events: o.events } : {}), ...(o.url ? { url: o.url } : {}) }, parseGithubAck, 'вебхук GitHub (hooks)');
    if (r.github === null) throw new CmdError('BAD_REPLY', 'supervisor не вернул подписку');
    return { github: r.github, ...(r.secret ? { secret: r.secret } : {}), created: r.created === true };
  }

  /** Отписать: подписка и секрет удалены, слушатель снова «пустой». */
  async hooksUnsubscribe(): Promise<void> {
    await this.panelCmd({ type: 'cmd:hooks.unsubscribe' }, parseGithubAck, 'вебхук GitHub (hooks)');
  }

  /** Новый секрет — в ответе один раз; старый перестаёт действовать сразу. */
  async hooksRotateSecret(): Promise<{ github: GithubHookView; secret: string }> {
    const r = await this.panelCmd({ type: 'cmd:hooks.rotateSecret' }, parseGithubAck, 'вебхук GitHub (hooks)');
    if (r.github === null || !r.secret) throw new CmdError('BAD_REPLY', 'supervisor не вернул новый секрет');
    return { github: r.github, secret: r.secret };
  }

  async mcpCatalogSearch(query: string): Promise<{ entries: McpCatalogEntry[]; skipped: number }> {
    const r = await this.request({ type: 'cmd:mcp.catalog.search', query }, 45_000);
    const d = r.data as { entries?: McpCatalogEntry[]; skipped?: number } | undefined;
    return { entries: d?.entries ?? [], skipped: d?.skipped ?? 0 };
  }

  async mcpLoginStart(o: { profile: string; name: string; width: number; height: number }): Promise<{ loginId: string; rbId?: string; url?: string }> {
    const r = await this.request({ type: 'cmd:mcp.login.start', ...o }, 60_000);
    return r.data as { loginId: string; rbId?: string; url?: string };
  }

  /**
   * Правка аккаунта (модели, модель и усилие по умолчанию, ultracode); пишется в profiles.json среды.
   * Если правка меняет окружение процесса (ключ, настройки авто-режима), supervisor заодно останавливает спокойные
   * сессии аккаунта: restarted — сколько остановлено (поднимутся следующим сообщением), busy — сколько заняты ходом
   * или карточкой (перезапустятся в конце хода); обе нули — ключей нет в ответе.
   */
  async updateProfile(profile: string, patch: ProfilePatch): Promise<ProfileInfo & { restarted: number; busy: number }> {
    const r = await this.request({ type: 'cmd:profile.update', profile, ...patch }, PROFILE_TIMEOUT_MS);
    const d = r.data as { profile?: ProfileInfo; restarted?: number; busy?: number } | undefined;
    const p = d?.profile;
    if (!p) throw new CmdError('BAD_REPLY', 'supervisor не вернул профиль');
    this.putProfile(p);
    // окно автокомпакта у модели или аккаунта касается и остальных сессий — их сводки обновятся
    if (patch.compact !== undefined || patch.compactWindow !== undefined) void this.refreshSessions();
    return { ...p, restarted: d.restarted ?? 0, busy: d.busy ?? 0 };
  }

  /**
   * Чем запущена сессия: модель, окно, лимит ответа, размышления, усилие. Ошибки молча: старый supervisor не знает
   * команды — карточка покажет, что данных нет.
   */
  requestRuntime(sid: string): void {
    void this.request({ type: 'cmd:session.runtime', sessionId: sid }).then((r) => {
      const rt = (r.data as { runtime?: SessionRuntime } | undefined)?.runtime;
      if (rt) {
        this.runtimeBySession.set(sid, rt);
        this.notify();
      }
    }, () => undefined);
  }

  /** Снимок контекста сессии (кольцо). Ошибки молча: у остывшей сессии контекста нет — это норма. */
  requestContext(sid: string): void {
    void this.request({ type: 'cmd:session.context', sessionId: sid }).then((r) => {
      if (r.data && typeof r.data === 'object') {
        this.contextBySession.set(sid, r.data as Record<string, unknown>);
        this.notify();
      }
    }, () => undefined);
  }

  /**
   * Сжать историю сессии сейчас — так, как умеет её харнес: Claude Code — командой /compact (идёт ходом),
   * Codex — запросом app-server (когда он подключён к supervisor). Кнопка показывается только тем, у кого есть
   * возможность compactNow (lib/providers.ts). Харнес — с сервера (hello.harnesses), таблица — запасная.
   */
  compact(sid: string): void {
    const s = this.sessions.get(sid);
    const h = harnessOf(s, this.harnesses);
    if (h.id !== 'claude') throw new CmdError('UNSUPPORTED', `${h.name} ещё не подключён к supervisor`);
    this.sendText(sid, '/compact');
  }

  sendText(sid: string, text: string, images?: string[]): void {
    const s = this.sessions.get(sid);
    // во время хода — «в очереди»: Claude Code подмешает реплику на следующем шаге этого же хода. Очередь держит
    // supervisor: реплика уходит с меткой (clientTag) и возвращается в event:session.queue — окно закрыли, открыли —
    // реплика на месте (владелец 30.11)
    const busy = s !== undefined && (s.state === 'working' || s.state === 'waiting_permission' || s.state === 'waiting_input');
    const tag = `q-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    s?.items.push({ id: tag, kind: 'user', data: { text, ...(images?.length ? { images } : {}), ...(busy ? { queued: true, queuedSent: true } : {}) }, ts: Date.now() });
    if (s) { s.lastActivity = Date.now(); s.sortAt = s.lastActivity; }
    // ход начинается сразу, не ждём кадра состояния с сервера: на время пути до supervisor'а (туннель — десятки-сотни
    // мс) под новой репликой мелькал красный «ход упал» — реплика без ответа, сессия «не работает» (владелец 01.12).
    // Не ушло — состояние возвращаем; если ход всё же пошёл, события сервера его сами поправят.
    const prev = s?.state;
    if (s && !busy && !isRunningState(s.state)) s.state = 'working';
    void this.fire({ type: 'cmd:message.send', sessionId: sid, text: text || ' ', clientTag: tag, ...(images?.length ? { images } : {}) }, 'Сообщение не отправлено').then((r) => {
      const v = this.sessions.get(sid);
      if (!v) return;
      // не ушло (fire съел ошибку и показал её) и агент ничего не ответил — состояние возвращаем
      if (r === null) {
        if (prev !== undefined && prev !== 'working' && v.state === 'working' && v.items.at(-1)?.id === tag && v.printing == null) v.state = prev;
        this.notify();
        return;
      }
      // поле queue уходит только с непустой очередью: нет поля — очередь пуста
      const q = (r.data as { queue?: QueueItem[] } | undefined)?.queue;
      confirmSent(v, tag, Array.isArray(q) ? q : []);
      this.notify();
    });
    this.notify();
  }

  /** Убрать реплику из очереди (только ещё не ушедшую агенту — ждёт запуска после смерти процесса). */
  unqueue(sid: string, queueId: string): void {
    void this.fire({ type: 'cmd:session.unqueue', sessionId: sid, queueId }, 'Не удалось убрать реплику из очереди');
  }

  interrupt(sid: string): void {
    const v = this.sessions.get(sid);
    if (v) v.stopAsked = true;
    void this.fire({ type: 'cmd:interrupt', sessionId: sid }, 'Не удалось остановить ход');
  }

  stopSession(sid: string): void {
    void this.fire({ type: 'cmd:session.stop', sessionId: sid }, 'Не удалось остановить сессию');
  }

  /** Форк: новая сессия с копией истории до текущего момента; становится активной. */
  async fork(sid: string): Promise<void> {
    const r = await this.fire({ type: 'cmd:session.fork', sessionId: sid }, 'Форк не создан');
    const newId = (r?.data as { sessionId?: string } | undefined)?.sessionId;
    if (!newId) return;
    const src = this.sessions.get(sid);
    const v = this.ensure(newId, `форк · ${src?.name ?? ''}`);
    if (src) {
      if (src.profile) v.profile = src.profile;
      if (src.projectId) v.projectId = src.projectId;
      if (src.model) v.model = src.model;
      if (src.permissionMode) v.permissionMode = src.permissionMode;
      v.items = src.items.map((it) => ({ ...it, data: { ...it.data } })); // история до форка — сразу видна
    }
    this.select(newId);
    void this.refreshSessions();
  }

  renameSession(sid: string, name: string): void {
    const s = this.sessions.get(sid);
    if (s) s.name = name; // оптимистично
    void this.fire({ type: 'cmd:session.rename', sessionId: sid, name }, 'Не удалось переименовать');
    this.notify();
  }

  archiveSession(sid: string, archived: boolean): void {
    const s = this.sessions.get(sid);
    if (s) s.archived = archived;
    if (archived && this.activeId === sid) {
      this.activeId = [...this.sessions.values()].find((x) => !x.archived)?.id ?? null;
    }
    void this.fire({ type: 'cmd:session.archive', sessionId: sid, archived }, 'Не удалось изменить архив');
    this.notify();
  }

  /** Удалить сессию с историей (транскрипт на сервере тоже). Работающую не удаляем. */
  deleteSession(sid: string): void {
    this.sessions.delete(sid);
    this.lastSeq.delete(sid);
    this.contextBySession.delete(sid);
    this.runtimeBySession.delete(sid);
    this.feedSigs.delete(sid);
    if (this.activeId === sid) this.activeId = [...this.sessions.values()].find((x) => !x.archived)?.id ?? null;
    void cacheStore.dropFeed(this.environment, sid);
    void this.fire({ type: 'cmd:session.delete', sessionId: sid }, 'Не удалось удалить сессию');
    this.notify();
  }

  /** Экспорт сессии для переноса в другую среду: транскрипт + мета + патч правок; сессия уходит в архив с пометкой. */
  exportSession(sid: string, to: string): Promise<ExportedSession> {
    return this.request({ type: 'cmd:session.export', sessionId: sid, to }, 30_000).then(
      (r) => {
        // сервер уже архивирует с пометкой — отражаем сразу, не дожидаясь следующего hello
        const s = this.sessions.get(sid);
        if (s) { s.archived = true; s.movedTo = to; }
        if (this.activeId === sid) this.activeId = [...this.sessions.values()].find((x) => !x.archived)?.id ?? null;
        this.notify();
        return r.data as ExportedSession;
      },
      (e: unknown) => { throw e instanceof CmdError ? e : new CmdError('EXPORT_FAILED', 'перенос не удался'); },
    );
  }

  /** Импорт перенесённой сессии: транскрипт ложится в папку проекта, сессия создаётся остывшей. */
  importSession(p: {
    name: string; claudeSessionId: string; transcript: string; movedFrom: string;
    project?: string; model?: string; permissionMode?: string; profile?: string; effort?: EffortLevel; ultracode?: boolean;
    patch?: string; baseCommit?: string;
  }): Promise<{ sessionId: string }> {
    const frame: Record<string, unknown> = { type: 'cmd:session.import', ...p };
    // пустые опции не шлём: сервер различает «не задано» и «сброшено»
    for (const k of ['project', 'model', 'permissionMode', 'profile', 'effort', 'ultracode', 'patch', 'baseCommit'] as const) {
      if (frame[k] === undefined) delete frame[k];
    }
    return this.request(frame, 60_000).then((r) => r.data as { sessionId: string }, (e: unknown) => {
      throw e instanceof CmdError ? e : new CmdError('IMPORT_FAILED', 'перенос не удался');
    });
  }

  respondPermission(sid: string, requestId: string, behavior: 'allow' | 'deny', updatedInput?: unknown, updatedPermissions?: unknown): void {
    // карточку убираем сразу (оптимистично); если сервер её уже не знает — тост
    const s = this.sessions.get(sid);
    if (s) s.permissions = s.permissions.filter((p) => p.requestId !== requestId);
    void this.fire({
      type: 'cmd:permission.respond', sessionId: sid, requestId, behavior,
      ...(updatedInput !== undefined ? { updatedInput } : {}),
      ...(updatedPermissions !== undefined ? { updatedPermissions } : {}),
    }, 'Ответ не доставлен');
    this.notify();
  }

  /** «всегда разрешать» этот инструмент в этой сессии (правило живёт до конца сессии) */
  alwaysAllowTool(sid: string, requestId: string, toolName: string): void {
    this.respondPermission(sid, requestId, 'allow', undefined, [{
      type: 'addRules',
      rules: [{ toolName }],
      behavior: 'allow',
      destination: 'session',
    }]);
  }

  /** Ответ на AskUserQuestion: answers — {текст вопроса: выбранные метки через запятую}. */
  answerQuestions(sid: string, card: PermissionCard, answers: Record<string, string>): void {
    this.respondPermission(sid, card.requestId, 'allow', {
      ...(typeof card.input === 'object' && card.input !== null ? card.input as Record<string, unknown> : {}),
      questions: card.questions ?? [],
      answers,
    });
  }

  /** Нагрузка машины supervisor'а (процессор/память/диск) — для строки статуса. */
  sysStats(): Promise<{ load1: number | null; cores: number; memTotal: number; memFree: number; uptimeSec: number; diskFree?: number } | null> {
    return this.request({ type: 'cmd:sys.stats' }, PROFILE_TIMEOUT_MS)
      .then((r) => r.data as { load1: number | null; cores: number; memTotal: number; memFree: number; uptimeSec: number; diskFree?: number }, () => null);
  }

  // ─── панели: файлы, git, терминал, порты ─────────────────────────────────
  // Корень путей — папка сессии; ack разбираем терпимо: пустой ack старого сервера → UNSUPPORTED.

  private async panelCmd<T>(frame: Record<string, unknown>, parse: (d: unknown) => T | null, what: string, timeoutMs = PANEL_TIMEOUT_MS): Promise<T> {
    const r = await this.request(frame, timeoutMs);
    const v = parse(r.data);
    if (v === null) throw new CmdError('UNSUPPORTED', `сервер не поддерживает ${what} — обновите supervisor`);
    return v;
  }

  fsList(sid: string, path = ''): Promise<FsList> {
    return this.panelCmd({ type: 'cmd:fs.list', sessionId: sid, path }, parseFsList, 'просмотр файлов (fs.list)');
  }

  fsRead(sid: string, path: string, maxBytes?: number): Promise<FsRead> {
    return this.panelCmd({ type: 'cmd:fs.read', sessionId: sid, path, ...(maxBytes !== undefined ? { maxBytes } : {}) }, parseFsRead, 'чтение файлов (fs.read)');
  }

  gitStatus(sid: string): Promise<GitStatus> {
    return this.panelCmd({ type: 'cmd:git.status', sessionId: sid }, parseGitStatus, 'git-статус (git.status)');
  }

  netPorts(sid?: string): Promise<PortInfo[]> {
    return this.panelCmd({ type: 'cmd:net.ports', ...(sid ? { sessionId: sid } : {}) }, parseNetPorts, 'список портов (net.ports)');
  }

  termOpen(sid: string, cols: number, rows: number, cwd?: string): Promise<TermInfo> {
    return this.panelCmd({ type: 'cmd:term.open', sessionId: sid, ...clampSize(cols, rows), ...(cwd ? { cwd } : {}) }, parseTermInfo, 'терминал (term.open)', REQUEST_TIMEOUT_MS);
  }

  termAttach(sid: string, termId: string): Promise<TermInfo> {
    return this.panelCmd({ type: 'cmd:term.attach', sessionId: sid, termId }, parseTermInfo, 'терминал (term.attach)');
  }

  termList(sid: string): Promise<TermInfo[]> {
    return this.panelCmd({ type: 'cmd:term.list', sessionId: sid }, parseTermList, 'терминал (term.list)');
  }

  /** Ввод в терминал: большие вставки — кусками под лимит кадра, по порядку. */
  async termInput(sid: string, termId: string, data: string): Promise<void> {
    for (const part of chunkInput(data)) await this.request({ type: 'cmd:term.input', sessionId: sid, termId, data: part }, PANEL_TIMEOUT_MS);
  }

  async termResize(sid: string, termId: string, cols: number, rows: number): Promise<void> {
    await this.request({ type: 'cmd:term.resize', sessionId: sid, termId, ...clampSize(cols, rows) }, PANEL_TIMEOUT_MS);
  }

  async termClose(sid: string, termId: string): Promise<void> {
    await this.request({ type: 'cmd:term.close', sessionId: sid, termId }, PANEL_TIMEOUT_MS);
  }

  /** Подписка на поток терминала; вывод, пришедший до подписки, отдаём сразу (асинхронно). */
  onTerm(termId: string, cb: (e: TermEvent) => void): () => void {
    let subs = this.termListeners.get(termId);
    if (!subs) {
      subs = new Set();
      this.termListeners.set(termId, subs);
    }
    subs.add(cb);
    const orphan = this.termOrphans.get(termId);
    if (orphan) {
      this.termOrphans.delete(termId);
      queueMicrotask(() => { for (const ev of orphan.events) cb(ev); });
    }
    return () => {
      const set = this.termListeners.get(termId);
      set?.delete(cb);
      if (set && set.size === 0) this.termListeners.delete(termId);
    };
  }

  /** Каждое (пере)подключение к supervisor'у — сразу после отправки hello. */
  onConnect(cb: () => void): () => void {
    this.connectListeners.add(cb);
    return () => { this.connectListeners.delete(cb); };
  }

  // ─── события ──────────────────────────────────────────────────────────────

  private handle(raw: string): void {
    let json: unknown;
    try { json = JSON.parse(raw); } catch { return; }
    const r = parseFrame(json);
    if (!r.ok || 'unknownType' in r) return;
    const f = r.frame;
    if ('ok' in f) {
      if (this.helloWait?.id === f.id && !f.ok) {
        // сервер отверг рукопожатие (SCHEMA/VERSION) — без подсказки lastSeq оно проходит; молча жить по кэшу нельзя
        const w = this.helloWait;
        this.clearHelloWait();
        console.warn(`[hello] сервер отверг рукопожатие: ${f.code} ${f.message}`);
        if (!w.retried) this.sendHello(w.ws, true);
        return;
      }
      // ack на hello (идёт после event:hello и догона): сервер объявляет, что умеет; нет features — старый сервер
      if (f.ok && f.id === this.helloId) {
        this.helloId = null;
        this.onHelloAck(f.data);
      }
      const p = this.pending.get(f.id);
      if (p) {
        this.pending.delete(f.id);
        clearTimeout(p.timer);
        if (f.ok) p.resolve(f as Reply);
        else p.reject(new CmdError(f.code, `${f.message}`));
      }
      return;
    }
    // поток терминала — без seq и sessionId: маршрутизируем по termId ДО логики ленты
    if (f.type === 'event:term.output' || f.type === 'event:term.exit') {
      this.onTermFrame(f.termId, f.type === 'event:term.output' ? { type: 'output', data: f.data } : { type: 'exit', code: f.code });
      return;
    }
    if (f.type === 'event:hello') {
      this.onHello(f);
      return;
    }
    // профили поменялись (правка в настройках, обновление моделей) — у всех клиентов сразу
    if (f.type === 'event:profiles') {
      this.profiles = f.profiles;
      this.notify();
      return;
    }
    // лимиты аккаунта пришли с ответом API в чьей-то сессии
    if (f.type === 'event:usage') {
      this.usage.set(f.profile, { usage: f.usage, fetchedAt: Date.now() });
      this.notify();
      return;
    }
    // новая сессия на сервере (делегирование и др.) — без hello клиент о ней не узнает
    if (f.type === 'event:session.created') {
      const c = f.session;
      const v = this.ensure(c.id, c.name);
      v.name = c.name;
      v.state = c.state;
      v.needs = c.needs ?? null;
      applySessionFields(v, c);
      v.archived = c.archived === true;
      this.notify();
      return;
    }
    // ход входа в подписку — окну «Добавить аккаунт»
    if (f.type === 'event:profile.login') {
      const { loginId, state, rbId, url, rbError, profile, email, plan, error } = f;
      const e: LoginEvent = { loginId, state, ...(rbId ? { rbId } : {}), ...(url ? { url } : {}), ...(rbError ? { rbError } : {}),
        ...(profile ? { profile } : {}), ...(email ? { email } : {}), ...(plan ? { plan } : {}), ...(error ? { error } : {}) };
      for (const fn of [...this.loginListeners]) fn(e);
      return;
    }
    // удалённый браузер — адресно по rbId, мимо ленты
    if (f.type === 'event:rb.frame' || f.type === 'event:rb.state' || f.type === 'event:rb.exit') {
      this.onRbFrame(f);
      return;
    }
    // команды сервер клиенту не шлёт; объединение кадров велико — сужаем явно
    if (!f.type.startsWith('event:')) return;
    this.onEvent(f as Event);
  }

  private onTermFrame(termId: string, ev: TermEvent): void {
    const subs = this.termListeners.get(termId);
    if (subs && subs.size > 0) {
      for (const fn of [...subs]) {
        try { fn(ev); } catch { /* подписчик не роняет транспорт */ }
      }
      return;
    }
    let o = this.termOrphans.get(termId);
    if (!o) {
      const oldest = this.termOrphans.keys().next();
      if (this.termOrphans.size >= ORPHAN_MAX_TERMS && !oldest.done) this.termOrphans.delete(oldest.value);
      o = { events: [], bytes: 0 };
      this.termOrphans.set(termId, o);
    }
    o.events.push(ev);
    o.bytes += ev.type === 'output' ? ev.data.length : 0;
    while (o.bytes > ORPHAN_MAX_BYTES && o.events.length > 1) {
      const old = o.events.shift();
      o.bytes -= old?.type === 'output' ? old.data.length : 0;
    }
  }

  private onHello(f: Extract<Event, { type: 'event:hello' }>): void {
    this.clearHelloWait();
    this.helloMisses = 0;
    this.originRefused = false;
    this.serverVersion = f.server.version;
    this.fromCache = false;
    this.profiles = f.profiles ?? [];
    this.projects = f.projects ?? [];
    this.harnesses = f.harnesses ?? [];
    this.pool = f.pool ?? null;
    this.storage = f.storage ?? null;
    // сервер — источник истины по составу сессий: исчезнувшие (рестарт без state.json, другой сервер) убираем
    const alive = new Set(f.sessions.map((s) => s.id));
    for (const id of [...this.sessions.keys()]) {
      if (!alive.has(id)) {
        this.sessions.delete(id);
        this.lastSeq.delete(id);
        this.contextBySession.delete(id);
        this.runtimeBySession.delete(id);
        this.feedSigs.delete(id);
        void cacheStore.dropFeed(this.environment, id);
      }
    }
    if (this.activeId && !alive.has(this.activeId)) this.activeId = null;
    for (const s of f.sessions) {
      const v = this.ensure(s.id, s.name);
      v.name = s.name;
      v.state = s.state;
      v.needs = s.needs ?? null;
      applySessionFields(v, s);
      v.archived = s.archived === true;
      if (v.historyLoaded && v.queue) applyServerQueue(v, v.queue);
      // устаревшие карточки (ответили с другого клиента/таймаут во время обрыва) — сервер перешлёт актуальные
      if (s.state !== 'waiting_permission' && s.state !== 'waiting_input') v.permissions = [];
      if (s.state !== 'working') v.printing = null;
    }
    if (!this.activeId) this.activeId = f.sessions.find((s) => !s.archived)?.id ?? null;
    // истории — только у открытой сессии: тянуть все разом через туннель до VPS — десятки секунд,
    // за которыми в очереди стоят ответы на команды; остальные подтянутся при открытии
    if (this.activeId) this.ensureHistory(this.activeId);
    // открытая сессия остыла (рестарт supervisor'а, простой во время обрыва) — будим, пока человек читает
    if (this.activeId) this.wake(this.activeId, 'select');
    this.refreshSync();
    this.notify();
  }

  /** Ресинк ленты сессии из транскрипта. Нет транскрипта (ещё не писали) — не ошибка. */
  resync(sid: string): void {
    const s = this.sessions.get(sid);
    if (!s || s.resyncing) return;
    s.resyncing = true;
    this.request({ type: 'cmd:transcript.get', sessionId: sid }, 30_000).then((r) => {
      const t = r.data as { items?: Array<{ kind: string; data: Record<string, unknown> }>; lastSeq?: number | null } | undefined;
      const v = this.sessions.get(sid);
      if (!v || !t?.items) return;
      // транскрипт — полный снимок ленты на момент ответа (включая реплики пользователя)
      v.items = t.items.map((it, i) => ({ id: `t${i}`, kind: it.kind as FeedItem['kind'], data: it.data }));
      v.historyLoaded = true;
      v.printing = null;
      if (v.queue) applyServerQueue(v, v.queue); // транскрипт ещё не знает не взятых реплик — ставим из очереди
      // −1 «событий ещё не было» (перенесённая сессия) не запоминаем: в hello оно уходило как lastSeq и валило рукопожатие
      if (typeof t.lastSeq === 'number' && t.lastSeq >= 0) this.lastSeq.set(sid, Math.max(t.lastSeq, this.lastSeq.get(sid) ?? 0));
    }, () => undefined).finally(() => {
      const v = this.sessions.get(sid);
      if (v) v.resyncing = false;
      this.notify();
    });
    this.notify();
  }

  /** Картинка результата инструмента из транскрипта (в подгруженной истории она вырезана — вес). null — не нашлась. */
  transcriptImage(sid: string, toolUseId: string): Promise<string | null> {
    // мегабайт base64 через туннель ~150 КБ/с — десятки секунд, ждём
    return this.request({ type: 'cmd:transcript.image', sessionId: sid, toolUseId }, 120_000).then((r) => {
      const src = (r.data as { src?: unknown } | undefined)?.src;
      return typeof src === 'string' && src !== '' ? src : null;
    });
  }

  private onEvent(e: Event): void {
    if (e.type === 'event:hello') return;
    const sid = e.sessionId;
    if (!sid) return;
    if (e.type !== 'event:session.state') {
      const seen = this.lastSeq.get(sid);
      if (seen !== undefined && e.seq <= seen) {
        if (e.seq === seen) return; // дубль из догона
        if (e.type !== 'event:permission.request' && e.type !== 'event:error') {
          // регресс: счётчик сервера ниже нашего (рестарт с отставшим персистом) —
          // возможны коллизии номеров, ленту целиком перетягиваем из транскрипта
          const regressed = this.ensure(sid, sid.slice(0, 8));
          this.forgetFeed(regressed);
          // транскрипт — только открытой сессии: остальные подтянутся при открытии (туннель не забиваем)
          if (sid === this.activeId) this.resync(sid);
        }
      }
      if ((e.type !== 'event:error' || e.seq > 0) && e.seq >= 0) this.lastSeq.set(sid, Math.max(e.seq, this.lastSeq.get(sid) ?? 0));
    }
    const s = this.ensure(sid, sid.slice(0, 8));
    // сон и пробуждение без хода — не активность: иначе остывшая/разбуженная сессия прыгает наверх списка;
    // карточка разрешения, досланная на hello (перевыпуск старого запроса: новый seq, тот же requestId), несёт
    // время того запроса — назад порядок в сайдбаре не двигает
    if (e.type !== 'event:session.state' || !isQuietState(s.state, e.state)) {
      s.lastActivity = e.type === 'event:permission.request' ? Math.max(s.lastActivity, e.ts || Date.now()) : e.ts || Date.now();
    }

    switch (e.type) {
      case 'event:session.state':
        if (e.state !== 'initializing') delete s.waking;
        if (e.state !== 'working') delete s.activity;
        s.state = e.state;
        s.needs = e.needs ?? null;
        // после Esc state(idle) приходит раньше turn.result: недописанный текст прибираем там (остаётся в ленте)
        if (e.state !== 'working' && s.stopAsked !== true) { s.printing = null; delete s.retry; }
        if (e.state === 'dead' || e.state === 'idle' || e.state === 'interrupted') s.permissions = [];
        break;
      case 'event:session.init':
        s.model = e.model;
        s.permissionMode = e.permissionMode;
        if (e.harness !== undefined) s.harness = e.harness;
        // init шлёт каждый новый процесс — и после пробуждения (resume): строка посреди ленты была бы швом сна;
        // показываем только у новой сессии, пока агент ещё ничего не ответил
        if (!hasResult(s)) s.items.push({ id: `i${e.seq}`, kind: 'state', data: { text: `сессия готова · ${e.model} · инструментов ${e.tools.length}` }, ts: e.ts });
        break;
      case 'event:session.queue':
        // очередь с сервера: реплика встала / агент взял / убрали / процесс умер — ждёт запуска
        applyServerQueue(s, e.queue);
        break;
      case 'event:message.assistant': {
        s.printing = null; // полный блок пришёл — призрак сбрасываем
        delete s.activity;
        clearQueued(s, true);
        delete s.retry; // модель ответила — повторы позади
        const b = e.block;
        if (b.type === 'text') s.items.push({ id: `i${e.seq}`, kind: 'text', data: { text: b.text }, ts: e.ts });
        else if (b.type === 'thinking') { if (b.thinking) s.items.push({ id: `i${e.seq}`, kind: 'thinking', data: { text: b.thinking }, ts: e.ts }); } // пустое (скрытое) — не показываем
        else s.items.push({ id: `i${e.seq}`, kind: 'tool-use', data: { id: b.id, name: b.name, input: b.input, result: undefined, isError: false, done: false }, ts: e.ts });
        break;
      }
      case 'event:stream.delta':
        if (e.kind === 'text') s.printing = (s.printing ?? '') + e.delta;
        s.activity = nextActivity(s.activity, e.kind, e.delta, e.tool, Date.now());
        break;
      case 'event:message.user': {
        // результат инструмента ушёл — следующий запрос к модели возьмёт реплики «в очереди»
        for (const it of s.items) if (it.kind === 'user' && it.data['queued'] === true) it.data['queuedArmed'] = true;
        // internal-реплика (итог воркера, сторож релиза; 23.12): текст ушёл агенту не от человека — записью в ленту, не «ты»;
        // по ресинке — из журнала (флаг internal) или транскрипта (узнаём по шапке текста, lib/feedModel)
        if (e.internal === true && e.text !== undefined) {
          const id = `i${e.seq}`;
          if (!s.items.some((it) => it.id === id)) s.items.push({ id, kind: 'user', data: { text: e.text, internal: true, ...(e.release ? { release: { ...e.release } } : {}) }, ts: e.ts });
          break;
        }
        // результат приклеиваем к карточке вызова (по toolUseId), отдельного блока не плодим
        const target = e.toolUseId ? [...s.items].reverse().find((it) => it.kind === 'tool-use' && it.data['id'] === e.toolUseId) : undefined;
        if (target) {
          target.data['result'] = e.result;
          target.data['isError'] = e.isError === true;
          target.data['done'] = true;
        } else {
          s.items.push({ id: `i${e.seq}`, kind: 'tool-result', data: { toolName: e.toolName, isError: e.isError === true, result: e.result, ...(e.toolUseId ? { toolUseId: e.toolUseId } : {}) }, ts: e.ts });
        }
        break;
      }
      case 'event:permission.request':
        if (!s.permissions.some((p) => p.requestId === e.requestId)) {
          s.permissions.push({ requestId: e.requestId, toolName: e.toolName, input: e.input, at: e.ts || Date.now(), ...(e.questions ? { questions: e.questions } : {}) });
          if (typeof document !== 'undefined' && !document.hasFocus()) {
            window.perimeterIPC?.notify(`perimeter · ${s.name}`, e.questions ? 'агент задал вопрос' : `ждёт разрешения: ${e.toolName}`);
          }
        }
        break;
      case 'event:permission.result':
        s.permissions = s.permissions.filter((p) => p.requestId !== e.requestId);
        s.items.push({ id: `i${e.seq}`, kind: 'permission-log', data: { behavior: e.behavior, ...(e.reason ? { reason: e.reason } : {}) }, ts: e.ts });
        break;
      case 'event:api.retry':
        s.retry = { attempt: e.attempt, maxRetries: e.maxRetries, delayMs: e.delayMs, status: e.status, error: e.error, at: e.ts };
        break;
      case 'event:turn.result': {
        // Esc человека: SDK закрывает ход как ошибку (error_during_execution, is_error) — это тихий стоп, без
        // «ход упал / смените модель / повторите» (владелец 02.12: «красная залупа, выглядящая как ошибка»);
        // новый supervisor помечает сам, со старым узнаём по своему же interrupt
        const stopped = e.interrupted === true || (s.stopAsked === true && e.subtype !== 'success');
        s.stopAsked = false;
        // остановлен посреди печати: недописанный текст остаётся в ленте (как в CLI), а не исчезает
        if (stopped && s.printing && s.printing.trim() !== '') s.items.push({ id: `i${e.seq}p`, kind: 'text', data: { text: s.printing }, ts: e.ts });
        s.printing = null;
        delete s.retry;
        // ход закончился — лимиты его аккаунта изменили: обновить, если их показываем (z.ai событий не шлёт)
        if (s.profile && this.usage.has(s.profile)) setTimeout(() => this.refreshUsageIfStale(s.profile!, 0), 1500);
        if (!stopped && typeof document !== 'undefined' && (document.hidden || !document.hasFocus())) {
          window.perimeterIPC?.notify(`perimeter · ${s.name}`, e.subtype === 'success' ? 'ход завершён' : 'ход прерван');
        }
        // звук окончания хода: всегда или (по умолчанию) когда окно не в фокусе; остановленный самим человеком — молча
        if (!stopped) {
          const mode = turnSoundMode();
          if (mode === 'always' || (mode === 'bg' && typeof document !== 'undefined' && (document.hidden || !document.hasFocus()))) playTurnDone();
        }
        s.lastResult = {
          ...(e.subtype !== undefined ? { subtype: e.subtype } : {}),
          ...(stopped ? { interrupted: true } : {}),
          ...(e.isError === true ? { isError: true } : {}),
          ...(e.totalCostUsd !== undefined ? { costUsd: e.totalCostUsd } : {}),
          ...(e.numTurns !== undefined ? { numTurns: e.numTurns } : {}),
          ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
          // токены хода (вход · кэш · выход): сумма по сессии — в статусбаре и «Контексте»
          ...(e.usage !== undefined ? { usage: e.usage } : {}),
        };
        s.items.push({ id: `i${e.seq}`, kind: 'turn', data: { ...s.lastResult }, ts: e.ts });
        // не взятые за ход реплики Claude Code возьмёт следующим ходом — встают после итога этого хода
        clearQueued(s, false);
        delete s.compacting;
        break;
      }
      case 'event:context.compact': {
        // сжатие контекста: «сжимаю» в строке активности → строка в ленте с цифрами → изложение под ней
        if (e.phase === 'start') s.compacting = { at: e.ts || Date.now() };
        else if (e.phase === 'summary') {
          const last = [...s.items].reverse().find((it) => it.kind === 'compact');
          if (last && e.summary) last.data['summary'] = e.summary;
        } else {
          delete s.compacting;
          s.items.push({
            id: `i${e.seq}`, kind: 'compact', ts: e.ts,
            data: e.phase === 'failed'
              ? { failed: true, ...(e.error ? { error: e.error } : {}) }
              : { ...(e.trigger ? { trigger: e.trigger } : {}), ...(e.preTokens !== undefined ? { preTokens: e.preTokens } : {}), ...(e.postTokens !== undefined ? { postTokens: e.postTokens } : {}), ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}) },
          });
        }
        break;
      }
      case 'event:subagent.start':
        s.items.push({ id: `i${e.seq}`, kind: 'subagent', data: { phase: 'start', parent: e.parentToolUseId, ...(e.agentType ? { agentType: e.agentType } : {}) }, ts: e.ts });
        break;
      case 'event:subagent.message':
        break; // текст субагентов в P0 не транслируется сервером
      case 'event:subagent.stop':
        s.items.push({ id: `i${e.seq}`, kind: 'subagent', data: { phase: 'stop', parent: e.parentToolUseId }, ts: e.ts });
        break;
      case 'event:error':
        if (e.code === 'RESYNC_NEEDED') {
          // supervisor перезапускался или кэш отстал от буфера — ленту целиком из транскрипта, но только
          // у открытой сессии: остальные подтянутся при открытии
          this.forgetFeed(s);
          if (sid === this.activeId) this.resync(sid);
        } else {
          s.items.push({ id: `i${e.seq}-${e.code}`, kind: 'error', data: { code: e.code, text: e.message }, ts: e.ts });
        }
        break;
      default:
        break;
    }
    // порядок в сайдбаре: во время хода не двигаем (первое значение — сразу, чтобы было от чего считать)
    if (s.sortAt === undefined || !isRunningState(s.state)) s.sortAt = s.lastActivity;
    this.notify();
  }

  private ensure(id: string, name: string): SessionView {
    let v = this.sessions.get(id);
    if (!v) {
      v = { id, name, state: 'creating', needs: null, items: [], permissions: [], printing: null, lastActivity: Date.now() };
      this.sessions.set(id, v);
    }
    return v;
  }
}

/**
 * Клиенты по подключениям. get() никогда не пусто: недостающий клиент создаётся (не подключённым) —
 * рендер не падает, пока список подключений и набор клиентов расходятся на кадр.
 */
export class ClientSet {
  private map = new Map<EnvId, SupervisorClient>();
  /** новый клиент создан — App подписывается на него */
  onCreate: ((c: SupervisorClient) => void) | null = null;

  get(env: EnvId): SupervisorClient {
    let c = this.map.get(env);
    if (!c) {
      c = new SupervisorClient(env);
      this.map.set(env, c);
      this.onCreate?.(c);
    }
    return c;
  }

  has(env: EnvId): boolean {
    return this.map.has(env);
  }

  ids(): EnvId[] {
    return [...this.map.keys()];
  }

  all(): SupervisorClient[] {
    return [...this.map.values()];
  }

  /** Подключение удалено — закрыть и забыть клиента. */
  drop(env: EnvId): void {
    this.map.get(env)?.close();
    this.map.delete(env);
    void cacheStore.dropEnv(env);
  }
}

/** Ход идёт (порядок сессии в сайдбаре заморожен). */
function isRunningState(state: SessionView['state']): boolean {
  return state === 'working' || state === 'initializing' || state === 'creating';
}
