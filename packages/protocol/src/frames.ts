// Пакет protocol — ЕДИНСТВЕННОЕ место схемы кадров UI↔supervisor (АДР 003).
// Источник типов — zod-схемы (z.infer), чтобы тип и валидация не расходились.
// Совместимость: неизвестный type не роняет парсер (инвариант 5, docs/p0-design.md §5).

import { z } from 'zod';

export const PROTOCOL_VERSION = 1 as const;

// ─── Общие части кадров ────────────────────────────────────────────────────

const frameBase = z.object({
  v: z.literal(PROTOCOL_VERSION),
  ts: z.number().int().nonnegative(),
  sessionId: z.string().uuid().optional(),
});

// Команда UI → supervisor: подтверждается ack/err по id
const cmdBase = frameBase.extend({ id: z.string().min(1) });

// Событие supervisor → UI: монотонный seq на сессию, без дыр
const eventBase = frameBase.extend({ seq: z.number().int().nonnegative() });

// ─── Домен: сессия ─────────────────────────────────────────────────────────

export const SessionStateSchema = z.enum([
  'creating',        // создаём запись, claude ещё не запущен
  'initializing',    // процесс запущен, ждём system/init
  'idle',            // ждём сообщение
  'working',         // ход выполняется
  'waiting_permission', // стоим на canUseTool (карточка в UI)
  'waiting_input',   // стоим на AskUserQuestion
  'interrupted',     // оборвали ход (interrupt)
  'error',           // упало и не восстановилось само
  'dead',            // процесс мёртв, но транскрипт есть → respawn через --resume
]);
export type SessionState = z.infer<typeof SessionStateSchema>;

/** Провайдер агента: Claude Code (SDK) или Codex (app-server). Возможности — у клиента (lib/providers.ts). */
export const providerIdSchema = z.enum(['claude', 'codex']);
export type ProviderId = z.infer<typeof providerIdSchema>;

/**
 * Кто крутит сессию — харнес (stories-harness.md H0.3): claude | codex | gemini | acp:<id>. Поле новое, рядом с
 * `provider`: enum провайдера в старом клиенте строгий — новое значение там отвергло бы весь hello. Нет поля — claude.
 */
export const harnessIdSchema = z.string().min(1).max(80);

/**
 * Способности харнеса (harness.md §5, reasoning — приложение А.4): клиент спрашивает их вместо «если codex».
 * Все поля необязательные: сервер новой версии может прислать больше, чем знает клиент, — неизвестные ключи zod
 * отбрасывает, отсутствующие клиент берёт из своей таблицы (lib/providers.ts, harnessOf).
 */
export const harnessCapsSchema = z.object({
  topology: z.enum(['process-per-session', 'server-per-account']).optional(),
  nativeIdAtOpen: z.boolean().optional(),      // id сессии известен до первого хода
  fork: z.boolean().optional(), listForeign: z.boolean().optional(), readHistory: z.boolean().optional(),
  queue: z.enum(['cli', 'steer', 'client']).optional(),   // harness.md §11
  permissions: z.enum(['cards', 'policy', 'acp']).optional(),
  permissionOptions: z.boolean().optional(),   // «до конца сессии» и прочие варианты ответа
  questions: z.boolean().optional(),
  modes: z.enum(['claude', 'policy', 'acp']).optional(),  // селект режимов в поле ввода
  modelLive: z.boolean().optional(), effortLive: z.boolean().optional(), effortFromProvider: z.boolean().optional(),
  contextUsage: z.boolean().optional(), contextBreakdown: z.boolean().optional(), contextWindow: z.boolean().optional(),
  compactNow: z.boolean().optional(), compactWindow: z.boolean().optional(), compactTrigger: z.enum(['message', 'rpc']).optional(),
  cost: z.boolean().optional(), limits: z.boolean().optional(),
  images: z.boolean().optional(), liveToolOutput: z.boolean().optional(), turnDiff: z.boolean().optional(), plan: z.boolean().optional(),
  nativeSubagents: z.boolean().optional(), childThreads: z.boolean().optional(),   // дети видны как отдельные сессии
  rulesFiles: z.array(z.string()).optional(),   // CLAUDE.md | AGENTS.md | GEMINI.md
  reasoning: z.enum(['text', 'summary']).optional(),
});

/** Харнес на проводе (event:hello.harnesses, ack cmd:harness.probe): способности — harness/caps.ts, версии — harness/registry.ts. */
export const harnessInfoSchema = z.object({
  id: harnessIdSchema,
  name: z.string().min(1),
  version: z.string().optional(),
  installed: z.boolean(),
  detail: z.string().optional(),
  caps: harnessCapsSchema,
});
export type HarnessInfo = z.infer<typeof harnessInfoSchema>;

/** Глубина усилия модели (SDK EffortLevel): чем выше, тем дольше думает и дороже ход. */
export const EffortLevelSchema = z.enum(['low', 'medium', 'high', 'xhigh', 'max']);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

/**
 * Реплика в очереди сессии — отправлена, пока агент был занят (ход, карточка). Очередь держит supervisor, не окно:
 * переживает закрытие UI и перезапуск supervisor'а. Агент берёт реплику на следующем шаге хода либо новым ходом —
 * тогда она уходит из очереди и остаётся в истории (владелец 30.11: «сообщения "в очереди" исчезают после
 * закрытия UI, как будто очередь должна быть у супервизора»).
 */
export const queuedMessageSchema = z.object({
  /** метка, под которой клиент знает реплику в своей ленте (clientTag команды), иначе id supervisor'а */
  id: z.string().min(1).max(80),
  text: z.string().min(1),
  images: z.array(z.string()).optional(),
  ts: z.number().int(),
  /** уже ушло в процесс агента — убрать нельзя; false — процесс умер, реплика ждёт следующего запуска (убрать можно) */
  sent: z.boolean(),
});
export type QueuedMessage = z.infer<typeof queuedMessageSchema>;

const sessionSummary = z.object({
  id: z.string().uuid(),
  name: z.string(),
  state: SessionStateSchema,
  needs: z.string().nullable().optional(), // текст вопроса, на котором стоим
  model: z.string().optional(),
  permissionMode: z.string().optional(),
  profile: z.string().optional(), // аккаунт, под которым живёт сессия
  projectId: z.string().optional(), // проект, если сессия в проекте
  archived: z.boolean().optional(), // сессия в архиве (внизу сайдбара)
  effort: EffortLevelSchema.optional(), // усилие сессии; нет — по умолчанию модели/аккаунта
  ultracode: z.boolean().optional(), // ultracode включён для сессии
  /** окно автокомпакта сессии (autoCompactWindow, токены); нет — модели/аккаунта */
  compactWindow: z.number().int().optional(),
  /** кто крутит сессию: claude (Claude Code через SDK) или codex (Codex app-server); нет — claude (старый supervisor) */
  provider: providerIdSchema.optional(),
  /** харнес сессии (claude | codex | gemini | acp:<id>); нет — выводится из provider, иначе claude (старый supervisor) */
  harness: harnessIdSchema.optional(),
  /** каким окном автокомпакта сессия запустится следующим процессом и чьё оно: сессия → модель → аккаунт → сам Claude Code */
  autoCompact: z.object({
    source: z.enum(['session', 'model', 'account', 'claude']),
    window: z.number().int().optional(),
    /** что действовало бы без своего окна сессии: модель → аккаунт → Claude Code */
    inherited: z.object({ source: z.enum(['model', 'account', 'claude']), window: z.number().int().optional() }),
  }).optional(),
  /** сессия-воркер: id родительской сессии (сквозной сабагент по аккаунтам); нет — обычная сессия */
  parentSessionId: z.string().uuid().optional(),
  /** чем порождена (имя инструмента делегирования); справочно для UI */
  agentOf: z.string().optional(),
  /** сессия переехала в другую среду (архивная пометка «переехала → …», метка среды-цели) */
  movedTo: z.string().optional(),
  /** сессия приехала из другой среды (метка среды-источника — плашка в ленте) */
  movedFrom: z.string().optional(),
  /** реплики, отправленные во время хода и ещё не взятые агентом; нет/пусто — очередь пуста */
  queue: z.array(queuedMessageSchema).optional(),
});

/** Модель аккаунта — для выбора в поле ввода. */
export const modelInfoSchema = z.object({
  /** идентификатор для API / --model (sonnet, opus, glm-5.3[1m]) */
  id: z.string().min(1),
  /** подпись в UI (Sonnet 5.5); нет — показываем id */
  label: z.string().optional(),
  /** пояснение под названием, как в Claude Code Desktop («Best for everyday, complex tasks») */
  description: z.string().max(200).optional(),
  /** уровни усилия модели; нет или пусто — усилие у модели не настраивается */
  efforts: z.array(EffortLevelSchema).optional(),
  /** окно контекста по данным провайдера (max_input_tokens из /v1/models); нет — неизвестно */
  ctx: z.number().int().positive().optional(),
});
export type ModelInfoFrame = z.infer<typeof modelInfoSchema>;

/** Границы окна контекста, которое Claude Code принимает (autoCompactWindow). */
export const CTX_MIN = 100_000;
export const CTX_MAX = 1_000_000;

/**
 * Своя модель аккаунта: та же модель с другим окном контекста (Claude Code сжимает переписку, дойдя до него).
 * id самоописывающий — `<база>@<K>k` (glm-5.3@400k): запуск понимает его и без записи в профиле,
 * так что удалённая своя модель у живой сессии запуск не ломает.
 */
export const customModelSchema = z.object({
  id: z.string().min(1).max(220),
  base: z.string().min(1).max(200),
  ctx: z.number().int().min(CTX_MIN).max(CTX_MAX),
  /** подпись; нет — «<база> · <окно>» */
  label: z.string().max(80).optional(),
});
export type CustomModel = z.infer<typeof customModelSchema>;

export function customModelId(base: string, ctx: number): string {
  return `${base}@${Math.round(ctx / 1000)}k`;
}

/** `glm-5.3@400k` → { base: 'glm-5.3', ctx: 400000 }; не своя модель (или окно вне границ) — null. */
export function parseCustomModelId(id: string | undefined): { base: string; ctx: number } | null {
  const m = id ? /^(.+)@(\d{3,4})k$/i.exec(id) : null;
  if (!m) return null;
  const ctx = Number(m[2]) * 1000;
  return ctx >= CTX_MIN && ctx <= CTX_MAX ? { base: m[1]!, ctx } : null;
}

/** Окно автокомпакта в токенах (границы — как у Claude Code: 20K…10M). */
export const compactTokens = z.number().int().min(20_000).max(10_000_000);

/** Профиль аккаунта (мультиакк): окружение для субпроцесса claude. */
export const profileInfo = z.object({
  name: z.string(),
  /** человекочитаемое имя (в UI всегда оно; name — внутренний слаг) */
  displayName: z.string().optional(),
  description: z.string().optional(),
  model: z.string().optional(),
  /** модели аккаунта; нет — список ещё не получен (UI показывает подсказки) */
  models: z.array(modelInfoSchema).optional(),
  /** откуда список: auto — у провайдера (/v1/models; не ответил — у Claude Code), manual — задан руками */
  modelsSource: z.enum(['auto', 'manual']).optional(),
  /** кто отдал список auto: provider — /v1/models провайдера (настоящие id), claude-code — запасной список Claude Code */
  modelsFrom: z.enum(['provider', 'claude-code']).optional(),
  /** модели, которым включён контекст 1M: к id при запуске Claude Code добавляется [1m] */
  long: z.array(z.string()).optional(),
  /** свои модели: база + окно контекста */
  custom: z.array(customModelSchema).optional(),
  /** когда список auto получен (epoch ms) */
  modelsAt: z.number().int().optional(),
  /** усилие по умолчанию для новых сессий аккаунта */
  defaultEffort: EffortLevelSchema.optional(),
  /** ultracode разрешён (по умолчанию да); false — кнопки нет и слово «ultracode» не срабатывает */
  ultracode: z.boolean().optional(),
  /** серверная проверка авто-режима включена (Claude Code просит провайдера проверить действия на сервере); по умолчанию да */
  autoModeServer: z.boolean().optional(),
  /** модель-классификатор авто-режима (например, лёгкая); нет — как у Claude Code */
  autoModeModel: z.string().min(1).max(200).optional(),
  /** делегирование разрешено (по умолчанию нет): сессии аккаунта получают инструмент delegate_to_agent */
  delegate: z.boolean().optional(),
  /** нативные субагенты (Task/Agent) видны; по умолчанию: Claude-аккаунты — да, шлюзы — нет (моделей Anthropic нет) */
  nativeAgents: z.boolean().optional(),
  /** лимит ответа модели (CLAUDE_CODE_MAX_OUTPUT_TOKENS), обычно; нет — по умолчанию Claude Code (32K у незнакомых ему моделей) */
  maxOutput: z.number().int().optional(),
  /** лимит ответа на усилии xhigh и выше; нет — как обычно */
  maxOutputHigh: z.number().int().optional(),
  /** список задач (TaskCreate/TaskUpdate…, как в Claude Code Desktop); по умолчанию да */
  tasks: z.boolean().optional(),
  /** моделям без сведений об усилии (шлюз не сообщает) — стандартные уровни; по умолчанию: шлюзы — да */
  effortFallback: z.boolean().optional(),
  /** автокомпакт по моделям аккаунта: id модели → окно (токены); нет записи — окно аккаунта, затем как у Claude Code */
  compact: z.record(z.string().min(1).max(220), compactTokens).optional(),
  /** окно автокомпакта остальным моделям аккаунта (токены); нет — как у Claude Code */
  compactWindow: z.number().int().optional(),
  /** показывать лимиты аккаунта (usage); по умолчанию — где источник есть (подписка Claude, z.ai) */
  usage: z.boolean().optional(),
  /** у аккаунта есть источник лимитов (подписка Claude или z.ai) */
  usageSource: z.enum(['claude', 'zai']).optional(),
  /** ключ API задан: последние символы («…UDPw»); сам ключ клиенту не уходит никогда */
  keyHint: z.string().max(12).optional(),
  /** ключ можно задать из UI (аккаунт через шлюз или с ключом в env); у подписки Claude — нет */
  keyEditable: z.boolean().optional(),
  /** хост шлюза аккаунта (api.z.ai) — ключ аккаунта можно отдать MCP-серверам этого домена */
  gatewayHost: z.string().optional(),
  /**
   * Вход в Claude Code у аккаунта без ключа (подписка): loggedIn=false — в UI «не вошёл · Войти».
   * Нет поля — неизвестно (ещё не проверяли) или аккаунт на ключе API.
   */
  auth: z.object({
    loggedIn: z.boolean(),
    email: z.string().optional(),
    /** тариф/способ: «Claude Max», «Pro», «ключ Console»… */
    plan: z.string().optional(),
  }).optional(),
});
export type ProfileInfoFrame = z.infer<typeof profileInfo>;

/** Проект: именованная папка на сервере с дефолтами. */
export const projectInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  path: z.string(),
  profile: z.string().optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
});
export type ProjectInfoFrame = z.infer<typeof projectInfoSchema>;

// ─── Контент-блоки ассистента ──────────────────────────────────────────────

const textBlock = z.object({ type: z.literal('text'), text: z.string() });
const thinkingBlock = z.object({ type: z.literal('thinking'), thinking: z.string() });
const toolUseBlock = z.object({
  type: z.literal('tool_use'),
  id: z.string(),
  name: z.string(),
  input: z.unknown(),
});
export const ContentBlockSchema = z.discriminatedUnion('type', [textBlock, thinkingBlock, toolUseBlock]);
export type ContentBlock = z.infer<typeof ContentBlockSchema>;

// ─── Вопросы AskUserQuestion (карточка-вопрос) ────────────────────────────

const questionOption = z.object({
  label: z.string(),
  description: z.string().optional(),
  preview: z.string().optional(),
});
const question = z.object({
  /** id вопроса у харнеса (Codex requestUserInput): с ним уходят ответы cmd:permission.respond.answers; у Claude нет */
  id: z.string().min(1).max(80).optional(),
  question: z.string(),
  header: z.string(),
  options: z.array(questionOption).min(1),
  multiSelect: z.boolean().optional(),
});
export const QuestionSchema = question;
export type Question = z.infer<typeof QuestionSchema>;

// ─── Метрики хода (result) ─────────────────────────────────────────────────

/** Токены ответа/хода: вход некэшированный, выход, чтение и запись кэша (той же формы — usage элемента итога хода в ленте v2). */
export const usage = z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative().optional(),
  cacheCreationTokens: z.number().nonnegative().optional(),
});

const modelUsage = z.record(z.string(), z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  costUsd: z.number().nonnegative().optional(),
}));

// ─── Команды (UI → supervisor) ─────────────────────────────────────────────

/**
 * lastSeq в hello — только подсказка для догона: битые записи (−1 «событий ещё не было» у перенесённой сессии,
 * дробь, не число) выбрасываем, а не роняем рукопожатие. 01.12: xxl после переезда — hello с lastSeq −1 отвергался
 * схемой (SCHEMA), клиент молча жил по кэшу: «все проекты сбросились», сессии «без проекта».
 */
export const sanitizeLastSeq = (v: unknown): Record<string, number> => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: Record<string, number> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === 'number' && Number.isInteger(x) && x >= 0) out[k] = x;
  return out;
};

export const cmdHello = cmdBase.extend({
  type: z.literal('cmd:hello'),
  // последний полученный seq по каждой сессии — для догона после обрыва
  lastSeq: z.preprocess(sanitizeLastSeq, z.record(z.string(), z.number().int().nonnegative())),
});

/**
 * ack на cmd:hello: что умеет этот supervisor — аддитивно, без смены PROTOCOL_VERSION. Нет поля (пустой ack или
 * битый) — старый supervisor, возможностей нет. ping — отвечает на cmd:ping: клиент пускает пульс только по этой
 * отметке (supervisor ≤ 0.3.16 выбрасывал незнакомую команду молча — пульс против него рвал соединение каждые 30 с).
 */
export const helloAckSchema = z.object({
  features: z.array(z.string()).optional(),
});
export type HelloAck = z.infer<typeof helloAckSchema>;
/** Возможности сервера, которые он объявляет в ack на hello. */
/**
 * Возможность сервера (бета и хост v2): cmd:server.settings / .set — «сколько живут сессии» (22.12, просьба владельца).
 * Клиент шлёт команду только тому, кто её объявил (§2.3 п.3): старый сервер выбросил бы её молча.
 */
export const SERVER_SETTINGS_FEATURE = 'server.settings';
/**
 * Возможность сервера (23.12): cmd:watch.release / .stop / cmd:watch.list — сторожа релизов, событие event:watch.
 * В HELLO_FEATURES не входит: её объявляет только supervisor беты (wss.ts — своя строка в ack на hello), хост v2
 * сторожей не исполняет и возможности не заявляет.
 */
export const WATCH_FEATURE = 'watch.release';
/**
 * Возможность сервера (23.12): cmd:hooks.subscribe / .get / .unsubscribe / .rotateSecret — подписка сессии на события
 * GitHub через вебхук (слушатель /hooks/github за публичным адресом). Как watch.release: только supervisor беты.
 */
export const HOOKS_FEATURE = 'hooks';
export const HELLO_FEATURES = ['ping', 'delegate-settings', SERVER_SETTINGS_FEATURE] as const;
/** Возможности из ack на hello: пустой или битый ack — старый сервер — ни одной. */
export function helloFeatures(data: unknown): string[] {
  const parsed = helloAckSchema.safeParse(data);
  return parsed.success ? (parsed.data.features ?? []) : [];
}

export const cmdSessionList = cmdBase.extend({ type: z.literal('cmd:session.list') });
/**
 * Пульс соединения (06.12: «был инет — пропал — появился, supervisor перестаёт отвечать»): ssh-канал может умереть
 * молча, сокет окна при этом «открыт». Клиент шлёт ping каждые 10 с, промах — переспрос сразу, два подряд без ack —
 * рвёт и подключается заново. ack {}.
 * Только серверу с 'ping' в ack на hello (helloAckSchema): supervisor ≤ 0.3.16 незнакомую команду не отвергает,
 * а молча выбрасывает — пульс против него считал линию мёртвой каждые 30 с (07.12).
 */
export const cmdPing = cmdBase.extend({ type: z.literal('cmd:ping') });

export const cmdSessionNew = cmdBase.extend({
  type: z.literal('cmd:session.new'),
  name: z.string().min(1).optional(),
  cwd: z.string().optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
  /** профиль аккаунта (мультиакк): имя из profiles.json supervisor'а */
  profile: z.string().optional(),
  /** создать сессию внутри проекта (дефолты проекта применяются к незаданным полям) */
  projectId: z.string().optional(),
  /** усилие; нет — defaultEffort аккаунта, дальше — по умолчанию модели */
  effort: EffortLevelSchema.optional(),
  ultracode: z.boolean().optional(),
  /** окно автокомпакта (токены): Claude Code сжимает историю, когда контекст подходит к нему */
  compactWindow: z.number().int().min(20_000).max(10_000_000).optional(),
  /** создать дочернюю сессию-воркера (UI не шлёт; нужно тестам и демо-стенду) */
  parentSessionId: z.string().uuid().optional(),
  agentOf: z.string().optional(),
  /** каким харнесом крутить (окно не шлёт: выводится из аккаунта); незнакомый или неустановленный → HARNESS_UNAVAILABLE */
  harness: harnessIdSchema.optional(),
});

/**
 * Способности харнесов с сервера (H0.3): ack { harnesses } — как event:hello.harnesses, но заново: версии бинарников
 * спрашиваются на месте, hello отдаёт кэш. harness задан — только он (пусто, если сервер его не знает).
 */
export const cmdHarnessProbe = cmdBase.extend({ type: z.literal('cmd:harness.probe'), harness: harnessIdSchema.optional() });

/**
 * Настройки живой сессии: модель/режим/усилие/ultracode — на лету (SDK setModel/setPermissionMode/applyFlagSettings);
 * профиль — между ходами (respawn). effort: null — вернуть усилие по умолчанию модели.
 */
export const cmdSessionSettings = cmdBase.extend({
  type: z.literal('cmd:session.settings'),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
  effort: EffortLevelSchema.nullable().optional(),
  ultracode: z.boolean().optional(),
  profile: z.string().optional(),
  /** окно автокомпакта; null — как у модели/аккаунта. Claude Code берёт его при старте процесса — между ходами */
  compactWindow: z.number().int().min(20_000).max(10_000_000).nullable().optional(),
});

/**
 * Модели аккаунта. refresh — спросить у Claude Code заново (supportedModels; для manual-аккаунтов игнорируется).
 * ack: { profile: profileInfo }.
 */
/** Лимиты аккаунта (usage). refresh — спросить источник заново (иначе — последнее известное). ack: { usage }. */
export const cmdProfileUsage = cmdBase.extend({
  type: z.literal('cmd:profile.usage'),
  profile: z.string().min(1),
  refresh: z.boolean().optional(),
});

export const cmdProfileModels = cmdBase.extend({
  type: z.literal('cmd:profile.models'),
  profile: z.string().min(1),
  refresh: z.boolean().optional(),
});

/**
 * Правка не-секретной части профиля (env/токены отсюда не меняются и в UI не ходят); пишется в profiles.json.
 * models задаёт ручной список (и переводит аккаунт в modelsSource=manual); modelsSource='auto' — вернуться к списку из Claude Code.
 * model/defaultEffort: null — убрать значение. ack: { profile: profileInfo }; всем клиентам — event:profiles.
 */
export const cmdProfileUpdate = cmdBase.extend({
  type: z.literal('cmd:profile.update'),
  profile: z.string().min(1),
  /** подпись аккаунта в UI; null — убрать (показывается name) */
  displayName: z.string().min(1).max(60).nullable().optional(),
  models: z.array(modelInfoSchema).max(100).optional(),
  modelsSource: z.enum(['auto', 'manual']).optional(),
  model: z.string().min(1).nullable().optional(),
  /** модели с контекстом 1M (весь список целиком) */
  long: z.array(z.string().min(1).max(200)).max(200).optional(),
  /** свои модели (весь список); пустой — убрать все */
  custom: z.array(customModelSchema).max(50).optional(),
  defaultEffort: EffortLevelSchema.nullable().optional(),
  ultracode: z.boolean().optional(),
  /** серверная проверка авто-режима: включить/выключить у аккаунта */
  autoModeServer: z.boolean().optional(),
  /** модель-классификатор авто-режима; null — как у Claude Code */
  autoModeModel: z.string().min(1).max(200).nullable().optional(),
  /** делегирование сабагентов на другие аккаунты: включить/выключить у аккаунта-родителя */
  delegate: z.boolean().optional(),
  /** нативные субагенты (Task/Agent): показать/спрятать у аккаунта */
  nativeAgents: z.boolean().optional(),
  /** лимит ответа обычно / на xhigh и выше; null — убрать (по умолчанию Claude Code / как обычно) */
  maxOutput: z.number().int().min(1000).max(1_000_000).nullable().optional(),
  maxOutputHigh: z.number().int().min(1000).max(1_000_000).nullable().optional(),
  /** список задач у аккаунта */
  tasks: z.boolean().optional(),
  /** стандартные уровни усилия моделям без сведений */
  effortFallback: z.boolean().optional(),
  /** автокомпакт по моделям (вся карта); пустой — убрать все */
  compact: z.record(z.string().min(1).max(220), compactTokens).optional(),
  /** окно автокомпакта остальным моделям аккаунта; null — убрать */
  compactWindow: compactTokens.nullable().optional(),
  /** показывать лимиты аккаунта */
  usage: z.boolean().optional(),
  /** новый ключ API аккаунта — только запись (в env профиля); обратно не отдаётся */
  apiKey: z.string().min(8).max(512).regex(/^\S+$/, 'ключ без пробелов').optional(),
});

/** Снимок контекста живой сессии (кольцо в правой панели). */
export const cmdSessionContext = cmdBase.extend({
  type: z.literal('cmd:session.context'),
});

/**
 * Чем запущена сессия — то, что уходит в Claude Code при старте процесса и раньше не было видно нигде, кроме кода
 * (владелец 01.12: «кроме настроек кода нигде не отображается»). outputTokens — лимит ответа (max_tokens запроса):
 * выставлен аккаунтом — число; null — по умолчанию Claude Code (у моделей вне его списка — 32000, у его моделей
 * больше). thinking — что просим у Claude Code: adaptive (думает сколько нужно в пределах лимита) / enabled (бюджет).
 */
export const sessionRuntimeSchema = z.object({
  /** модель как запущена: с суффиксом [1m] при окне больше 200K */
  model: z.string().optional(),
  /** окно контекста модели, заданное нами; нет — решает Claude Code */
  window: z.number().int().optional(),
  outputTokens: z.number().int().nullable(),
  thinking: z.enum(['adaptive', 'enabled', 'default']),
  thinkingDisplay: z.enum(['summarized', 'omitted']).optional(),
  /** усилие сессии; null — по умолчанию Claude Code */
  effort: z.string().nullable(),
  ultracode: z.boolean(),
  permissionMode: z.string().optional(),
});
export type SessionRuntime = z.infer<typeof sessionRuntimeSchema>;

/** Чем запущена сессия (см. sessionRuntimeSchema). ack: { runtime }. */
export const cmdSessionRuntime = cmdBase.extend({
  type: z.literal('cmd:session.runtime'),
});

export const cmdProjectList = cmdBase.extend({ type: z.literal('cmd:project.list') });

export const cmdProjectNew = cmdBase.extend({
  type: z.literal('cmd:project.new'),
  name: z.string().min(1),
  path: z.string().min(1),
  profile: z.string().optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
});

/** Имя папки проекта: латиница, цифры, . _ - (клиент делает его из названия транслитом). */
export const ProjectSlugSchema = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, 'папка — латиница, цифры, . _ -');

/** Хранилище проектов среды: папка, в которой новые проекты создаются по имени. */
export const storageInfoSchema = z.object({
  /** абсолютный путь на машине supervisor'а */
  root: z.string(),
  exists: z.boolean(),
  /** свободно на диске (если удалось узнать) */
  freeBytes: z.number().int().nonnegative().optional(),
});
export type StorageInfoFrame = z.infer<typeof storageInfoSchema>;

/** Сменить папку хранилища (нет — создаётся). ack: { storage }. */
export const cmdStorageSet = cmdBase.extend({
  type: z.literal('cmd:storage.set'),
  root: z.string().min(1),
});

/** Откуда новый проект: пустая папка, клон git или папка, которая уже есть. */
export const ProjectSourceSchema = z.enum(['empty', 'git', 'existing']);

/** Сведения о git-папке. */
export const gitInfoSchema = z.object({
  origin: z.string().nullable(),
  branch: z.string().nullable(),
  /** незакоммиченных изменений (строк git status --porcelain) */
  changed: z.number().int().nonnegative(),
});

/**
 * Что станет с папкой проекта — превью для диалога «Новый проект» (по среде).
 * Путь: path (свой) или <хранилище>/<slug>.
 * ack: { path, inStorage, exists, isDir, empty, git?, plan, reason? }
 *  plan: create — папки нет, создам · clone — склонирую · connect — подключу как есть
 *        (пустая/готовая папка; git с тем же origin) · conflict — папка занята (не git, другой origin, файл) · missing — готовой папки нет
 */
export const cmdProjectInspect = cmdBase.extend({
  type: z.literal('cmd:project.inspect'),
  source: ProjectSourceSchema,
  slug: ProjectSlugSchema.optional(),
  path: z.string().min(1).optional(),
  gitUrl: z.string().min(1).max(500).optional(),
});

/**
 * Создать проект из хранилища: empty — создать папку <хранилище>/<slug> (или свой path); git — склонировать gitUrl
 * (папка с тем же origin — подключить); existing — подключить существующую папку path.
 * Клон может идти минутами — клиент ждёт дольше обычного.
 * ack: { project, action: 'created'|'cloned'|'connected', path }; ошибки: PROJECT_EXISTS, PROJECT_PATH, GIT_FAILED.
 */
export const cmdProjectCreate = cmdBase.extend({
  type: z.literal('cmd:project.create'),
  name: z.string().min(1).max(100),
  source: ProjectSourceSchema,
  slug: ProjectSlugSchema.optional(),
  path: z.string().min(1).optional(),
  gitUrl: z.string().min(1).max(500).optional(),
  profile: z.string().optional(),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
});

/**
 * Обзор проектов среды для «Настройки → Проекты»: папка есть ли, в хранилище ли, git; папки хранилища без проекта.
 * ack: { storage, projects: [{ id, name, path, exists, inStorage, git? }], orphans: string[] }
 */
export const cmdProjectScan = cmdBase.extend({ type: z.literal('cmd:project.scan') });

/** Создать пропавшую папку проекта. ack: { project }. */
export const cmdProjectMkdir = cmdBase.extend({
  type: z.literal('cmd:project.mkdir'),
  projectId: z.string(),
});

export const cmdProjectRename = cmdBase.extend({
  type: z.literal('cmd:project.rename'),
  projectId: z.string(),
  name: z.string().min(1),
});

export const cmdProjectDelete = cmdBase.extend({
  type: z.literal('cmd:project.delete'),
  projectId: z.string(),
});

export const cmdSessionOpen = cmdBase.extend({
  type: z.literal('cmd:session.open'),
  sessionId: z.string().uuid(), // и в шапке тоже продублируем при отправке
});

export const cmdMessageSend = cmdBase.extend({
  type: z.literal('cmd:message.send'),
  text: z.string().min(1),
  images: z.array(z.string()).optional(), // base64 без префикса data:
  /** метка реплики в ленте клиента: под ней реплика попадёт в очередь сессии (и вернётся в event:session.queue) */
  clientTag: z.string().min(1).max(80).optional(),
});

/** Убрать реплику из очереди сессии. Можно только ещё не ушедшую агенту (sent=false). ack: { queue } */
export const cmdSessionUnqueue = cmdBase.extend({
  type: z.literal('cmd:session.unqueue'),
  queueId: z.string().min(1).max(80),
});

export const cmdPermissionRespond = cmdBase.extend({
  type: z.literal('cmd:permission.respond'),
  requestId: z.string().min(1),
  behavior: z.enum(['allow', 'deny']),
  updatedInput: z.unknown().optional(),
  /** «всегда разрешать»: правило, добавляемое к сессии (SDK updatedPermissions) */
  updatedPermissions: z.unknown().optional(),
  /** харнес (Э3-6): id выбранного варианта из options карточки; с ним behavior — только для ленты (allow — вариант разрешающий) */
  decision: z.string().min(1).max(80).optional(),
  /** харнес: ответы на вопросы карточки (requestUserInput Codex): id вопроса → текст */
  answers: z.record(z.string(), z.string()).optional(),
});

export const cmdSessionRename = cmdBase.extend({
  type: z.literal('cmd:session.rename'),
  name: z.string().min(1),
});

export const cmdSessionArchive = cmdBase.extend({
  type: z.literal('cmd:session.archive'),
  archived: z.boolean(),
});

/**
 * Перенос сессии в другую среду (T-ряд): источник отдаёт транскрипт с настройками,
 * сессия останавливается и уходит в архив с пометкой movedTo = to (метка среды-цели,
 * как её называет клиент, например «VPS»). Отдаём и HEAD с патчем незакоммиченных правок —
 * клиент сам решает, просить ли применения (сверив коммиты двух сред до переноса).
 */
export const cmdSessionExport = cmdBase.extend({
  type: z.literal('cmd:session.export'),
  sessionId: z.string().optional(),
  /** метка среды-цели для архивной пометки «переехала → …» */
  to: z.string().min(1),
})

/** Нагрузка машины supervisor'а: процессор, память, диск — для строки статуса/панели мониторинга. */
export const cmdSysStats = cmdBase.extend({ type: z.literal('cmd:sys.stats') })

/** Удаление сессии вместе с историей (транскриптом); работающую не удаляем — дождитесь конца хода. */
export const cmdSessionDelete = cmdBase.extend({
  type: z.literal('cmd:session.delete'),
  sessionId: z.string().optional(),
})

/** Приём перенесённой сессии: транскрипт ложится в папку проекта этой среды, сессия создаётся остывшей. */
export const cmdSessionImport = cmdBase.extend({
  type: z.literal('cmd:session.import'),
  name: z.string().min(1),
  /** имя проекта (связь по имени, как в синке); нет — сессия без проекта */
  project: z.string().optional(),
  /** папка сессии на цели (добавка v2, Э2-6: иначе парсер v1 вырезал бы её); нет — путь проекта (его подставляет хаб v2, разрешив project по имени) или cwd процесса хоста */
  cwd: z.string().optional(),
  /** id проекта на цели (добавка v2: хост v2 хранит его в реестре); хаб подставляет сам, разрешив project по имени */
  projectId: z.string().optional(),
  /** транскрипт claude одним куском jsonl */
  transcript: z.string().min(1),
  /** id сессии claude — имя файла транскрипта и ключ --resume */
  claudeSessionId: z.string().min(1),
  model: z.string().optional(),
  permissionMode: z.string().optional(),
  profile: z.string().optional(),
  effort: EffortLevelSchema.optional(),
  ultracode: z.boolean().optional(),
  /** патч незакоммиченных правок (git diff HEAD источника) */
  patch: z.string().optional(),
  /** HEAD источника; если задан и не совпал с HEAD проекта здесь — патч не применяем */
  baseCommit: z.string().optional(),
  /** откуда приехала — метка среды-источника для ленты и сайдбара */
  movedFrom: z.string().min(1),
})

export const cmdInterrupt = cmdBase.extend({ type: z.literal('cmd:interrupt') });

export const cmdSessionFork = cmdBase.extend({ type: z.literal('cmd:session.fork') });

export const cmdTranscriptGet = cmdBase.extend({
  type: z.literal('cmd:transcript.get'),
  afterUuid: z.string().optional(),
});
/** Картинка из результата инструмента, которую transcript.get не передал (экономия туннеля): по tool_use_id. ack: { src? }. */
export const cmdTranscriptImage = cmdBase.extend({
  type: z.literal('cmd:transcript.image'),
  sessionId: z.string().uuid(),
  toolUseId: z.string().min(1),
});

export const cmdSessionStop = cmdBase.extend({ type: z.literal('cmd:session.stop') });
/**
 * Разбудить остывшую сессию заранее (окно открыло её или начали печатать): процесс с resume, без хода — к отправке
 * он уже готов (initializing → idle). Живую — только «потрогать» (продлить простой). Ответ: data.result —
 * woken | alive | limit (лимит живых процессов/памяти: проснётся сообщением, как раньше).
 */
export const cmdSessionWake = cmdBase.extend({ type: z.literal('cmd:session.wake') });
/**
 * «С сервера» (настройки подключения): открытые SSH-ключи пользователя службы — копировать в GitHub/на другие машины
 * (data.keys), создать ключ ed25519 без пароля (data.key), проверить вход в GitHub (data: ok, login?, message,
 * hostKeysAdded — дописаны опубликованные ключи хоста github.com). Приватные ключи сервер не отдаёт.
 */
export const cmdKeysList = cmdBase.extend({ type: z.literal('cmd:keys.list') });
export const cmdKeysCreate = cmdBase.extend({ type: z.literal('cmd:keys.create') });
export const cmdKeysCheck = cmdBase.extend({ type: z.literal('cmd:keys.check') });
/** Переезд: опись сервера (data: Inventory из migrate.ts) — только чтение, секреты флагом без значений. */
export const cmdMigrateInventory = cmdBase.extend({ type: z.literal('cmd:migrate.inventory') });
/** Что взять в пакет переезда (галки окна; имена аккаунтов — внешние). */
export const migrateSelectionSchema = z.object({
  accounts: z.array(z.string()),
  mcp: z.array(z.string()),
  projects: z.array(z.string()),
  sessions: z.enum(['active', 'all', 'none']),
  thinking: z.boolean(),
  browser: z.boolean(),
  gitIdentity: z.boolean(),
  /** ключи и токены — в пакет (для архива на диске — осознанно) */
  secrets: z.boolean(),
});
/** Собрать пакет на этом сервере (data: pkg, bytes, sha256, manifest). */
export const cmdMigrateExport = cmdBase.extend({ type: z.literal('cmd:migrate.export'), selection: migrateSelectionSchema });
/** Кусок собранного пакета (data: data base64, eof, bytes). */
export const cmdMigrateRead = cmdBase.extend({ type: z.literal('cmd:migrate.read'), pkg: z.string().uuid(), offset: z.number().int().nonnegative(), length: z.number().int().positive().max(8 * 1024 * 1024) });
/** Приём пакета кусками по порядку; первый кусок без pkg — сервер выдаёт id (data: pkg, bytes). */
export const cmdMigrateUpload = cmdBase.extend({ type: z.literal('cmd:migrate.upload'), pkg: z.string().uuid().optional(), offset: z.number().int().nonnegative(), data: z.string() });
/** Что из принятого пакета встанет сюда и как (data: manifest, decisions); sha256 — сверка целостности. */
export const cmdMigratePreview = cmdBase.extend({ type: z.literal('cmd:migrate.preview'), pkg: z.string().uuid(), sha256: z.string().optional() });
/** Импорт выбранных решений превью (data: lines). Своё на сервере не перезаписывается. */
export const cmdMigrateImport = cmdBase.extend({ type: z.literal('cmd:migrate.import'), pkg: z.string().uuid(), chosen: z.array(z.string()) });
/** Убрать пакет (собранный или принятый). */
export const cmdMigrateDrop = cmdBase.extend({ type: z.literal('cmd:migrate.drop'), pkg: z.string().uuid() });
/** «Окружение»: что стоит в этой среде (Claude Code, git, ssh, терминал, сборка, Python, браузер, docker) и ресурсы. */
export const cmdEnvProbe = cmdBase.extend({ type: z.literal('cmd:env.probe') });
/**
 * Поиск сессий как /resume в Claude Code: все транскрипты аккаунтов этого сервера (и вне Perimeter — запущенные CLI).
 * query — слова (все) в названии/репликах/папке/тексте; foreign — только вне Perimeter. data: sessions.
 */
export const cmdSessionsSearch = cmdBase.extend({ type: z.literal('cmd:sessions.search'), query: z.string().max(200).optional(), foreign: z.boolean().optional(), limit: z.number().int().positive().max(500).optional() });
/** Завести сессию Claude Code вне Perimeter (resume по её id, в папке аккаунта, где транскрипт). data: sessionId. */
export const cmdSessionsAdopt = cmdBase.extend({ type: z.literal('cmd:sessions.adopt'), account: z.string(), claudeSessionId: z.string().uuid(), name: z.string().max(200).optional() });

// ─── Панели: файлы, git, терминал, порты ───────────────────────────────────
// Корень всех путей — папка сессии из шапки кадра (sessionId); пути в кадрах — относительно корня.
// Выход за корень (.., абсолютные пути, симлинки наружу) supervisor отвергает (err OUTSIDE_ROOT).

/** Список папки. ack: { root, path, entries: [{ name, kind: 'file'|'dir'|'link', size, mtimeMs }] } */
export const cmdFsList = cmdBase.extend({
  type: z.literal('cmd:fs.list'),
  path: z.string().default(''),
});

/** Чтение файла. ack: { path, size, truncated, binary, content } (content — utf8; у binary — пусто) */
export const cmdFsRead = cmdBase.extend({
  type: z.literal('cmd:fs.read'),
  path: z.string().min(1),
  maxBytes: z.number().int().positive().max(2_000_000).optional(),
});

/** git-статус папки сессии. ack: { root, branch: string|null, files: [{ path, status }] } — status как в porcelain: 'M', 'A', 'D', 'R', '??' … */
export const cmdGitStatus = cmdBase.extend({ type: z.literal('cmd:git.status') });

/** Слушающие TCP-порты на машине supervisor'а (для превью dev-сервера). ack: { ports: [{ port, host, process? }] } */
export const cmdNetPorts = cmdBase.extend({ type: z.literal('cmd:net.ports') });

/** Открыть терминал в папке сессии (cwd — подпапка корня). ack: { termId, mode: 'pty'|'pipe', shell, cwd } */
export const cmdTermOpen = cmdBase.extend({
  type: z.literal('cmd:term.open'),
  cols: z.number().int().min(1).max(1000),
  rows: z.number().int().min(1).max(500),
  cwd: z.string().optional(),
});
/** Подключиться к уже открытому терминалу (после реконнекта/второе окно). ack: { termId, mode, shell, cwd, scrollback } */
export const cmdTermAttach = cmdBase.extend({ type: z.literal('cmd:term.attach'), termId: z.string().min(1) });
/** Открытые терминалы сессии. ack: { terms: [{ termId, shell, cwd, mode, alive }] } */
export const cmdTermList = cmdBase.extend({ type: z.literal('cmd:term.list') });
export const cmdTermInput = cmdBase.extend({
  type: z.literal('cmd:term.input'),
  termId: z.string().min(1),
  data: z.string().max(65_536),
});
export const cmdTermResize = cmdBase.extend({
  type: z.literal('cmd:term.resize'),
  termId: z.string().min(1),
  cols: z.number().int().min(1).max(1000),
  rows: z.number().int().min(1).max(500),
});
export const cmdTermClose = cmdBase.extend({ type: z.literal('cmd:term.close'), termId: z.string().min(1) });

// ─── Удалённый браузер (ретрансляция) ──────────────────────────────────────
// Chromium запускается на машине supervisor'а (VPS), картинка идёт кадрами JPEG (CDP Page.startScreencast),
// ввод мыши/клавиатуры — обратно (CDP Input.*). Кадры — event:rb.frame адресно подписанным сокетам, seq 0, мимо ринга.

const rbSize = { width: z.number().int().min(320).max(2560), height: z.number().int().min(240).max(1600) };

/** Открыть браузер. ack: { rbId, url, title }. */
export const cmdRbOpen = cmdBase.extend({
  type: z.literal('cmd:rb.open'),
  url: z.string().max(4000).optional(),
  ...rbSize,
  /** качество JPEG (меньше — легче для медленного туннеля) */
  quality: z.number().int().min(20).max(90).optional(),
  /**
   * Кадры по подтверждению: следующий кадр приходит только после cmd:rb.ack на предыдущий
   * (всегда самый свежий). На медленном канале задержка не копится в туннеле.
   */
  ackFrames: z.boolean().optional(),
});

/** Открытые браузеры. ack: { browsers: [{ rbId, url, title, width, height }] }. */
export const cmdRbList = cmdBase.extend({ type: z.literal('cmd:rb.list') });

/** Подписаться на браузер (после реконнекта / из другого окна); последний кадр приходит сразу. ack: { rbId, url, title }. */
export const cmdRbAttach = cmdBase.extend({ type: z.literal('cmd:rb.attach'), rbId: z.string().min(1), ackFrames: z.boolean().optional() });

/** Кадр дошёл и показан — можно слать следующий (для подписки с ackFrames). Ответ не нужен. */
export const cmdRbAck = cmdBase.extend({ type: z.literal('cmd:rb.ack'), rbId: z.string().min(1) });

/** Перейти по адресу или назад/вперёд/обновить/стоп. */
export const cmdRbNavigate = cmdBase.extend({
  type: z.literal('cmd:rb.navigate'),
  rbId: z.string().min(1),
  url: z.string().max(4000).optional(),
  action: z.enum(['back', 'forward', 'reload', 'stop']).optional(),
});

/** Модификаторы CDP: Alt=1, Ctrl=2, Meta=4, Shift=8. Координаты — в пикселях кадра. */
export const rbInputSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('mouse'),
    type: z.enum(['move', 'down', 'up', 'wheel']),
    x: z.number(),
    y: z.number(),
    button: z.enum(['none', 'left', 'middle', 'right']).optional(),
    clickCount: z.number().int().min(0).max(3).optional(),
    deltaX: z.number().optional(),
    deltaY: z.number().optional(),
    modifiers: z.number().int().min(0).max(15).optional(),
  }),
  z.object({
    kind: z.literal('key'),
    type: z.enum(['down', 'up']),
    key: z.string().max(32),
    code: z.string().max(32).optional(),
    /** печатаемый символ (для type=down) */
    text: z.string().max(8).optional(),
    keyCode: z.number().int().optional(),
    modifiers: z.number().int().min(0).max(15).optional(),
  }),
  /** вставка текста целиком (буфер обмена) */
  z.object({ kind: z.literal('text'), text: z.string().max(5000) }),
]);
export type RbInput = z.infer<typeof rbInputSchema>;

export const cmdRbInput = cmdBase.extend({ type: z.literal('cmd:rb.input'), rbId: z.string().min(1), input: rbInputSchema });
export const cmdRbResize = cmdBase.extend({ type: z.literal('cmd:rb.resize'), rbId: z.string().min(1), ...rbSize });
export const cmdRbClose = cmdBase.extend({ type: z.literal('cmd:rb.close'), rbId: z.string().min(1) });

// ─── Ответы на команды (supervisor → UI, без seq) ─────────────────────────

export const ackFrame = z.object({
  v: z.literal(PROTOCOL_VERSION),
  ts: z.number().int().nonnegative(),
  id: z.string().min(1),
  ok: z.literal(true),
  data: z.unknown().optional(),
});

export const errFrame = z.object({
  v: z.literal(PROTOCOL_VERSION),
  ts: z.number().int().nonnegative(),
  id: z.string().min(1),
  ok: z.literal(false),
  code: z.string(), // например SESSION_NOT_FOUND, RESYNC_NEEDED
  message: z.string(),
});

// ─── События (supervisor → UI) ─────────────────────────────────────────────

/** Пул тёплых процессов (ЭП-6): сколько готово / целевой размер — hello уровня 1, ack hello уровня 2, cmd:sys.stats, host.attach / host.pool. */
export const poolStatsSchema = z.object({ warm: z.number().int(), target: z.number().int() });
export type PoolStats = z.infer<typeof poolStatsSchema>;

// ─── Настройки сервера: сколько живут сессии ────────────────────────────────

/** Простой до остановки процесса сессии — верхняя граница настройки (24 ч); шаг — любая миллисекунда. */
export const IDLE_TIMEOUT_MAX_MS = 24 * 60 * 60_000;
/** Пороги памяти в настройках сервера, МБ — верхняя граница (1 ТБ). */
export const SERVER_MB_MAX = 1024 * 1024;
const idleMsField = z.number().int().min(0).max(IDLE_TIMEOUT_MAX_MS);
const mbField = z.number().int().min(0).max(SERVER_MB_MAX);

/**
 * Настройки сервера — «сколько живут сессии» (22.12, просьба владельца: «на v1 нет всё ещё настройки сколько живут
 * сессии, а очень бы хотелось»). Действуют сразу — без рестарта supervisor'а — и переживают рестарт (файл в данных
 * сервера; умолчание — из окружения службы, файл важнее).
 * - idleTimeoutMs: простой спокойной сессии до остановки процесса Claude Code, мс; 0 — не останавливать никогда.
 *   Скашивание только процесса: сессия и история остаются, сообщение разбудит.
 * - warm* — теплота по памяти (хост v2, scope-v1 принцип 6: «N и M — в настройках»); бета их не знает и не шлёт:
 *   warmIdleMs (N) — после какого простоя спокойную сессию можно погасить при нехватке памяти; warmMinFreeMb — гасить,
 *   пока свободной памяти меньше этого; warmHeavyMb (M) — легче этого не трогаем, 0 — смотреть всех.
 *   Занятые (ход, карточка) не гаснут никогда; погашенная разбудится сообщением.
 */
export const serverSettingsSchema = z.object({
  idleTimeoutMs: idleMsField,
  warmIdleMs: idleMsField.optional(),
  warmMinFreeMb: mbField.optional(),
  warmHeavyMb: mbField.optional(),
});
export type ServerSettings = z.infer<typeof serverSettingsSchema>;
/** Правка настроек сервера (cmd:server.settings.set): переданные поля, остальных не касается. */
export type ServerSettingsPatch = Partial<ServerSettings>;

/** Прочитать настройки сервера. ack: { settings }. */
export const cmdServerSettings = cmdBase.extend({ type: z.literal('cmd:server.settings') });
/** Изменить настройки сервера: переданные поля; диапазон — как в схеме (иначе SCHEMA). ack: { settings }. */
export const cmdServerSettingsSet = cmdBase.extend({
  type: z.literal('cmd:server.settings.set'),
  idleTimeoutMs: idleMsField.optional(), warmIdleMs: idleMsField.optional(), warmMinFreeMb: mbField.optional(), warmHeavyMb: mbField.optional(),
});

/** Варианты селекта «Останавливать после простоя»: значение в мс (0 — никогда) и подпись. */
export const IDLE_CHOICES: ReadonlyArray<readonly [number, string]> = [
  [5 * 60_000, '5 мин'], [15 * 60_000, '15 мин'], [30 * 60_000, '30 мин'], [60 * 60_000, '1 ч'], [2 * 60 * 60_000, '2 ч'], [4 * 60 * 60_000, '4 ч'],
];
/** «никогда» / «5 мин» / «1 ч 30 мин» / «2 с» — простой словами; значение вне списка — своим текстом, чтобы селект не молчал. */
export function idleTimeoutLabel(ms: number): string {
  if (ms === 0) return 'никогда';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s} с`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} мин`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest === 0 ? `${h} ч` : `${h} ч ${rest} мин`;
}

// ─── Сторожа релизов (23.12, просьба владельца: «всё делаем в v1») ──────────

/** Тег релиза: `vX.Y.Z` (допускаем суффиксы `v2.0.0-pre.6`, `+build`) — им же фильтруется run по head_branch. */
export const releaseTagSchema = z.string().min(2).max(120).regex(/^v\d+(?:\.\d+)*(?:[-+][0-9A-Za-z.-]+)?$/);
/** Полный sha коммита (40 hex), каким его даёт `git rev-parse HEAD`. */
const fullSha = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * Состояние сторожа тега. queued — прогона по тегу ещё нет; pending/running — прогон идёт (последний — найден run);
 * success/failure/cancelled — итог прогона (реплика в сессию уже ушла, сторож снят); not-found — час не дождались;
 * rate-limited — отступили после 403/429 до сброса лимита (retryAt); stopped — снят командой.
 */
export const watchStateSchema = z.enum(['queued', 'running', 'rate-limited', 'success', 'failure', 'cancelled', 'not-found', 'stopped']);
export type WatchState = z.infer<typeof watchStateSchema>;

/** Один сторож: тег → сессия, которой вручается итог internal-репликой. */
export const releaseWatchSchema = z.object({
  id: z.string().uuid(),
  tag: releaseTagSchema,
  /** сессия, попросившая слежение (cmd:watch.release с её sessionId; инструмент watch_release — сессия-клиент) */
  sessionId: z.string().uuid(),
  /** sha, если был указан: берётся run тега именно на этом коммите */
  sha: fullSha.optional(),
  state: watchStateSchema,
  /** id прогона workflow, когда найден */
  runId: z.number().int().positive().optional(),
  /** что увидели в API: conclusion прогона (success/failure/cancelled/…) */
  conclusion: z.string().max(40).optional(),
  createdAt: z.number().int().nonnegative(),
  updatedAt: z.number().int().nonnegative(),
  /** словами: «прогона ещё нет», «идёт 12 мин», «мак: раннер не выдан», «лимит API — до 14:05» */
  detail: z.string().max(400).optional(),
  /** до какого момента (мс) сторож не опрашивает API после 403/429 */
  retryAt: z.number().int().nonnegative().optional(),
});
export type ReleaseWatch = z.infer<typeof releaseWatchSchema>;

/** Итог по тегу для записи в ленте: тег, страница релиза, собран ли релиз (false — провал). */
export const releaseNoteSchema = z.object({
  tag: releaseTagSchema,
  url: z.string().url().max(600),
  ok: z.boolean(),
});
export type ReleaseNote = z.infer<typeof releaseNoteSchema>;

/**
 * Следить за релизным прогоном тега (workflow `release`): supervisor опрашивает публичный API GitHub, пока прогон не
 * завершится, и вписывает итог internal-репликой в сессию `sessionId` кадра (та, что просила). Сторож переживает
 * рестарт supervisor'а (~/.perimeter/watchers.json); одна реплика на тег — повторный запрос той же сессии даёт того же
 * сторожа (ack тот же watch), чужой сессии — err WATCH_EXISTS. ack: { watch }. err: SESSION_NOT_FOUND (сессии нет),
 * WATCH_EXISTS (за тегом следит другая сессия), WATCH_LIMIT (слишком много сторожей).
 */
export const cmdWatchRelease = cmdBase.extend({
  type: z.literal('cmd:watch.release'), tag: releaseTagSchema, sha: fullSha.optional(),
});
/** Снять сторожа тега (итог в сессию не придёт). ack: { watch } (state stopped) — сторожа не было: WATCH_NOT_FOUND. */
export const cmdWatchReleaseStop = cmdBase.extend({ type: z.literal('cmd:watch.release.stop'), tag: releaseTagSchema });
/** Список сторожей сервера. ack: { watches: ReleaseWatch[] }. */
export const cmdWatchList = cmdBase.extend({ type: z.literal('cmd:watch.list') });
/** Сторож изменился (поставлен, найден прогон, отступил, завершился, снят): всем прошедшим hello, seq 0, мимо ринга. */
export const eventWatch = eventBase.extend({ type: z.literal('event:watch'), watch: releaseWatchSchema });

// ─── Вебхук GitHub (23.12, «публичный адрес беты»): наружу торчит только /hooks/* → слушатель supervisor'а ───

/**
 * События, которые подписка принимает (заголовок X-GitHub-Event запроса). issue_comment приходит общим событием
 * с полем issue: комментарий к PR (issue.pull_request есть) считается pull_request, к issues — issues.
 */
export const hookEventSchema = z.enum(['workflow_run', 'push', 'release', 'issues', 'pull_request']);
export type HookEvent = z.infer<typeof hookEventSchema>;
/** Умолчание подписки (и MCP-инструмента github_subscribe без аргументов). */
export const HOOK_EVENTS_DEFAULT: readonly HookEvent[] = ['workflow_run', 'push', 'release', 'issues', 'pull_request'];

/** Что видно клиенту о подписке: без секрета (он показывается один раз — в ack subscribe/rotateSecret). */
export const githubHookSchema = z.object({
  /** адрес вебхука для настроек репозитория (`https://<домен>/hooks/github`); '' — публичный адрес не включён */
  url: z.string().max(600),
  events: z.array(hookEventSchema),
  secretConfigured: z.boolean(),
  /** сессия, которой уходят internal-реплики; нет — подписка есть, но реплики никому не адресованы */
  sessionId: z.string().uuid().optional(),
  /** последний ping от GitHub (мс); нет — ещё не было */
  pingedAt: z.number().int().nonnegative().optional(),
});
export type GithubHook = z.infer<typeof githubHookSchema>;
/** ack subscribe / rotateSecret: подписка + секрет (только что создан; повторно не отдаётся). */
export const githubHookWithSecretSchema = githubHookSchema.extend({ secret: z.string().min(16).max(128) });
export type GithubHookWithSecret = z.infer<typeof githubHookWithSecretSchema>;
export const HOOK_SECRET_RE = /^[A-Za-z0-9_-]{32,64}$/;

/**
 * Подписать сессию кадра (sessionId в шапке — как cmd:watch.release) на события GitHub: регистрирует подписку в
 * ~/.perimeter/hooks.json (0600), создаёт секрет, если его ещё нет. events — какие события (нет — все); url — адрес
 * вебхука, каким его знает окно/установщик (нет — PERIMETER_HOOKS_URL службы, затем прежний).
 * ack: { github: GithubHook & { secret? } } — secret только при создании (дальше secretConfigured: true).
 * err: SESSION_NOT_FOUND (сессии нет), HOOKS_BAD_URL.
 */
export const cmdHooksSubscribe = cmdBase.extend({
  type: z.literal('cmd:hooks.subscribe'), events: z.array(hookEventSchema).min(1).max(10).optional(), url: z.string().max(600).optional(),
});
/** Подписка сервера. ack: { github: GithubHook | null } (null — подписки нет, слушатель отвечает 404 на всё). */
export const cmdHooksGet = cmdBase.extend({ type: z.literal('cmd:hooks.get') });
/** Отписать: подписка и секрет удалены (слушатель снова «пустой»). ack: { github: null }. */
export const cmdHooksUnsubscribe = cmdBase.extend({ type: z.literal('cmd:hooks.unsubscribe') });
/** Новый секрет (старый перестаёт действовать сразу — впишите новый в настройках репозитория). ack: { github: GithubHook & { secret } }. err: HOOKS_NOT_CONFIGURED. */
export const cmdHooksRotateSecret = cmdBase.extend({ type: z.literal('cmd:hooks.rotateSecret') });

export const eventHello = eventBase.extend({
  type: z.literal('event:hello'),
  server: z.object({ version: z.string(), uptimeMs: z.number().int().nonnegative() }),
  sessions: z.array(sessionSummary),
  /** доступные профили аккаунтов (мультиакк) */
  profiles: z.array(profileInfo).optional(),
  /** проекты (папки с дефолтами) */
  projects: z.array(projectInfoSchema).optional(),
  /** пул тёплых процессов: сколько готово / целевой размер */
  pool: poolStatsSchema.optional(),
  /** хранилище проектов среды */
  storage: storageInfoSchema.optional(),
  /** харнесы сервера и их способности (H0.3): окно не решает «что умеет провайдер» по зашитой таблице; нет — старый supervisor, таблица у клиента */
  harnesses: z.array(harnessInfoSchema).optional(),
  /** настройки сервера «сколько живут сессии» (22.12): те же, что ack cmd:server.settings; нет — старый supervisor */
  settings: serverSettingsSchema.optional(),
});

export const eventSessionState = eventBase.extend({
  type: z.literal('event:session.state'),
  state: SessionStateSchema,
  needs: z.string().nullable().optional(),
});

/** Очередь сессии изменилась (реплика встала / агент взял / убрали / процесс умер — ждёт запуска). Полный список. */
export const eventSessionQueue = eventBase.extend({
  type: z.literal('event:session.queue'),
  queue: z.array(queuedMessageSchema),
});

/**
 * Появилась новая сессия (создана делегированием или программно) — всем клиентам, seq 0, мимо ринга:
 * подключённый клиент иначе не узнает о сессии до следующего hello. Сводка полная, как в hello.
 */
export const eventSessionCreated = eventBase.extend({
  type: z.literal('event:session.created'),
  session: sessionSummary,
});

export const eventSessionInit = eventBase.extend({
  type: z.literal('event:session.init'),
  // паспорт окружения из system/init (recon §2.1); сознательно урезанный набор
  tools: z.array(z.string()),
  mcpServers: z.array(z.object({ name: z.string(), status: z.string() })),
  model: z.string(),
  permissionMode: z.string(),
  /** настоящий id сессии claude (имя файла транскрипта, хэндл для resume) */
  claudeSessionId: z.string().optional(),
  slashCommands: z.array(z.string()).optional(),
  agents: z.array(z.string()).optional(),
  skills: z.array(z.string()).optional(),
  /** каким харнесом поднялась сессия (H0.3); нет — claude */
  harness: harnessIdSchema.optional(),
  /**
   * режимы агента ACP (Gemini — H2.2; `availableModes` из session/new): id режима идёт в cmd:session.settings
   * (modeId, H2.3). Строка, не enum: у каждого агента свои. У Claude режимов с id нет — поле не шлём.
   */
  modes: z.array(z.object({ id: z.string().min(1), name: z.string().optional() })).max(50).optional(),
});

export const eventMessageAssistant = eventBase.extend({
  type: z.literal('event:message.assistant'),
  messageId: z.string(),
  block: ContentBlockSchema,
  parentToolUseId: z.string().nullable().optional(), // субагентская ветка
});

export const eventStreamDelta = eventBase.extend({
  type: z.literal('event:stream.delta'),
  kind: z.enum(['text', 'thinking', 'input_json']),
  delta: z.string(),
  /** input_json: имя инструмента — в первом кадре вызова (delta пустая), чтобы окно показало «готовит Write…» */
  tool: z.string().optional(),
});

export const eventMessageUser = eventBase.extend({
  type: z.literal('event:message.user'),
  toolUseId: z.string().optional(),
  toolName: z.string().optional(),
  result: z.unknown().optional(), // структурированный toolUseResult
  isError: z.boolean().optional(),
  /**
   * internal-реплика (23.12): текст, ушедший агенту не от человека — итог воркера делегирования или сторожа релиза
   * (manager.send …, { internal: true }). Без toolUseId — это не результат инструмента: окно показывает её записью
   * в ленте, не репликой «ты». Журнал ленты хранит её отдельной записью 'u' (journaled этот кадр отсекает — без дубля).
   */
  text: z.string().max(256 * 1024).optional(),
  internal: z.boolean().optional(),
  /** итог сторожа релиза: тег, страница релиза, исход — для кнопки «Открыть релиз» и тона записи */
  release: releaseNoteSchema.optional(),
});

/** Вариант ответа на карточку от харнеса (Codex: accept / acceptForSession / decline; ACP: allow_once…): id уходит обратно в cmd:permission.respond.decision. */
export const permissionOptionSchema = z.object({ id: z.string().min(1).max(80), label: z.string().min(1).max(200), description: z.string().max(400).optional() });
/** Добавки карточки харнесов (docs/design/harness.md §7; Э3-6): чем спросил Codex / ACP-агент — вариантами, а не «разрешить / отклонить». */
export const permissionKindSchema = z.enum(['tool', 'command', 'file_change', 'network', 'mcp', 'question', 'delegate']);
/** Правка в карточке: путь и готовый диф (unified) — окно режет на хунки само или показывает как есть. */
export const permissionDiffSchema = z.object({ path: z.string().min(1).max(1024), diff: z.string().max(256 * 1024) });
export const eventPermissionRequest = eventBase.extend({
  type: z.literal('event:permission.request'),
  requestId: z.string().min(1),
  toolName: z.string(),
  input: z.unknown(),
  questions: z.array(question).optional(), // AskUserQuestion
  kind: permissionKindSchema.optional(),          // харнес (Э3-6): чем спросил
  title: z.string().max(400).optional(),          // заголовок от харнеса (Codex: reason)
  options: z.array(permissionOptionSchema).max(20).optional(), // варианты ответа харнеса; нет — «разрешить / отклонить»
  diffs: z.array(permissionDiffSchema).max(50).optional(),     // правки к одобрению (fileChange Codex, content.diff ACP)
  timeoutMs: z.number().int().nonnegative().optional(),        // сколько агент ждёт ответа (Codex autoResolutionMs)
});

export const eventPermissionResult = eventBase.extend({
  type: z.literal('event:permission.result'),
  requestId: z.string(),
  behavior: z.enum(['allow', 'deny', 'timeout']),
  reason: z.string().optional(),
});

export const eventTurnResult = eventBase.extend({
  type: z.literal('event:turn.result'),
  subtype: z.string(),
  result: z.string().optional(),
  totalCostUsd: z.number().optional(),
  usage: usage.optional(),
  modelUsage: modelUsage.optional(),
  numTurns: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  permissionDenials: z.number().int().nonnegative().optional(),
  /** ход кончился ошибкой API (SDK is_error): текст ошибки — в result; иначе ход прошёл (пусть и без ответа — /compact) */
  isError: z.boolean().optional(),
  /** ход остановил человек (Esc): SDK описывает это как ошибку, для UI — тихий стоп без «повторить/сменить модель» */
  interrupted: z.boolean().optional(),
  /** HTTP-статус ошибки API; null — без ответа */
  apiErrorStatus: z.number().int().nullable().optional(),
  /**
   * причина остановки хода харнеса (ACP — H2.2: max_tokens | max_turn_requests | refusal; end_turn и cancelled
   * идут успешным итогом и «остановлено» без этого поля). Строка: у чужого агента может быть новая причина.
   */
  stopReason: z.string().min(1).optional(),
});

export const eventSubagentStart = eventBase.extend({
  type: z.literal('event:subagent.start'),
  parentToolUseId: z.string(),
  agentType: z.string().optional(),
});

export const eventSubagentMessage = eventBase.extend({
  type: z.literal('event:subagent.message'),
  parentToolUseId: z.string(),
  kind: z.enum(['text', 'thinking']),
});

export const eventSubagentStop = eventBase.extend({
  type: z.literal('event:subagent.stop'),
  parentToolUseId: z.string(),
});

/**
 * Поток терминала. НЕ входит в ринг-буфер и seq сессии (seq всегда 0, sessionId нет):
 * адресуется по termId клиентам, которые открыли/подключили терминал. Пропуски при обрыве
 * восстанавливаются через cmd:term.attach (scrollback).
 */
export const eventTermOutput = eventBase.extend({
  type: z.literal('event:term.output'),
  termId: z.string(),
  data: z.string(),
});
/** Кадр удалённого браузера: JPEG base64 размером width×height. */
export const eventRbFrame = eventBase.extend({
  type: z.literal('event:rb.frame'),
  rbId: z.string(),
  data: z.string(),
  width: z.number().int(),
  height: z.number().int(),
});
/** Адрес/заголовок/загрузка удалённого браузера изменились. */
export const eventRbState = eventBase.extend({
  type: z.literal('event:rb.state'),
  rbId: z.string(),
  url: z.string(),
  title: z.string(),
  loading: z.boolean(),
  canGoBack: z.boolean().optional(),
  canGoForward: z.boolean().optional(),
});
/** Браузер закрылся (закрыли, упал, простаивал слишком долго). */
export const eventRbExit = eventBase.extend({
  type: z.literal('event:rb.exit'),
  rbId: z.string(),
  reason: z.string().optional(),
});

export const eventTermExit = eventBase.extend({
  type: z.literal('event:term.exit'),
  termId: z.string(),
  code: z.number().int().nullable(),
});

/**
 * Запрос к API не прошёл и будет повторён (SDK system/api_retry): номер попытки, пауза, HTTP-статус
 * (null — нет ответа, обрыв/таймаут) и категория ошибки SDK (rate_limit, authentication_failed, …).
 */
export const eventApiRetry = eventBase.extend({
  type: z.literal('event:api.retry'),
  attempt: z.number().int().nonnegative(),
  maxRetries: z.number().int().nonnegative(),
  delayMs: z.number().int().nonnegative(),
  status: z.number().int().nullable(),
  error: z.string(),
});

/**
 * Сжатие контекста (/compact или автосжатие; SDK system/status compacting и system/compact_boundary).
 * start — пошло; done — готово: сколько токенов было и стало, за сколько; failed — не вышло (error);
 * summary — изложение, которое агент видит дальше вместо ранней истории (к последнему сжатию).
 */
export const eventContextCompact = eventBase.extend({
  type: z.literal('event:context.compact'),
  phase: z.enum(['start', 'done', 'failed', 'summary']),
  trigger: z.enum(['manual', 'auto']).optional(),
  preTokens: z.number().int().nonnegative().optional(),
  postTokens: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  error: z.string().optional(),
  summary: z.string().optional(),
});

/** Окно лимита аккаунта (как /usage в Claude Code): сколько использовано, когда сбросится. */
export const usageWindowSchema = z.object({
  /** five_hour, seven_day, seven_day_opus, zai:5h… — стабильный ключ */
  id: z.string(),
  /** «5 часов», «неделя», «неделя · Opus» */
  label: z.string(),
  /** использовано, 0–100 */
  pct: z.number(),
  /** когда сбросится (epoch ms) */
  resetsAt: z.number().optional(),
  /** allowed / allowed_warning / rejected — если источник сообщает */
  status: z.string().optional(),
  /** сколько из скольких (z.ai — кредиты), если известно */
  used: z.number().optional(),
  limit: z.number().optional(),
});
export type UsageWindow = z.infer<typeof usageWindowSchema>;

export const usageInfoSchema = z.object({
  /** откуда: claude — лимиты подписки (ответы API / /usage), zai — квота GLM Coding Plan */
  source: z.enum(['claude', 'zai']),
  /** тариф, если известен (max, pro, team…) */
  plan: z.string().optional(),
  windows: z.array(usageWindowSchema),
  /** когда получено (epoch ms) */
  at: z.number(),
  /** пояснение, когда окон нет (например, «появятся после первого хода») */
  note: z.string().optional(),
});
export type UsageInfo = z.infer<typeof usageInfoSchema>;

/** Лимиты аккаунта обновились (пришли с ответом API в ходе сессии) — всем клиентам; seq 0, мимо ринга. */
export const eventUsage = eventBase.extend({
  type: z.literal('event:usage'),
  profile: z.string(),
  usage: usageInfoSchema,
});

/**
 * Контекст сессии по данным харнеса (H2.2: ACP usage_update {used, size, cost}; Codex — H1.6): доля окна и
 * стоимость. У Claude контекст — снимком по запросу (cmd:session.context), у остальных приходит с ходом.
 */
export const eventSessionUsage = eventBase.extend({
  type: z.literal('event:session.usage'),
  used: z.number().nonnegative().optional(),
  size: z.number().positive().optional(),
  costUsd: z.number().nonnegative().optional(),
});

/** Профили изменились (правка или обновление моделей) — всем подключённым клиентам; seq 0, мимо ринга. */
export const eventProfiles = eventBase.extend({
  type: z.literal('event:profiles'),
  profiles: z.array(profileInfo),
});

/**
 * Ход входа в подписку (всем клиентам, seq 0): starting → waiting (rbId/url) → verifying → done | failed | cancelled.
 * rbError — браузер на сервере недоступен (UI сразу показывает запасной путь с кодом).
 */
export const eventProfileLogin = eventBase.extend({
  type: z.literal('event:profile.login'),
  loginId: z.string(),
  state: z.enum(['starting', 'waiting', 'verifying', 'done', 'failed', 'cancelled']),
  rbId: z.string().optional(),
  url: z.string().optional(),
  rbError: z.string().optional(),
  profile: z.string().optional(),
  email: z.string().optional(),
  plan: z.string().optional(),
  error: z.string().optional(),
});

/**
 * MCP-серверы изменились (этап 3.5, ЭП-5): добавили, убрали, включили/выключили у аккаунта, общий список, вход
 * выполнен — всем клиентам, seq 0, мимо ринга. profile — у какого аккаунта (нет — общий список или несколько);
 * name — какой сервер. Сам список кадр не несёт: клиент перечитывает (cmd:mcp.list / cmd:mcp.shared).
 */
export const eventMcp = eventBase.extend({
  type: z.literal('event:mcp'),
  profile: z.string().optional(),
  name: z.string().optional(),
});

export const eventError = eventBase.extend({
  type: z.literal('event:error'),
  code: z.string(), // RESYNC_NEEDED | INTERNAL | ...
  message: z.string(),
});

/** Шаблон аккаунта на ключе API: подставляет адрес, переменную ключа и модели. */
/** claude-token — токен подписки Claude (`claude setup-token`), уходит в CLAUDE_CODE_OAUTH_TOKEN */
export const KeyTemplateSchema = z.enum(['anthropic', 'zai', 'custom', 'claude-token']);
export type KeyTemplate = z.infer<typeof KeyTemplateSchema>;

/**
 * Новый аккаунт на ключе API (шаблон Anthropic / z.ai / свой адрес). Ключ — только запись в env профиля.
 * name — слаг (латиница, цифры, - _), displayName — подпись. ack: { profile: profileInfo }; всем — event:profiles.
 */
export const cmdProfileAdd = cmdBase.extend({
  type: z.literal('cmd:profile.add'),
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/),
  displayName: z.string().min(1).max(60).optional(),
  template: KeyTemplateSchema,
  /** адрес для custom (у шаблонов — свой) */
  baseUrl: z.string().url().max(500).optional(),
  apiKey: z.string().min(8).max(500),
  /** модели вместо шаблонных */
  models: z.array(modelInfoSchema).max(100).optional(),
});

/**
 * Удалить аккаунт. Не удаляется аккаунт самого supervisor'а (PROFILE_BASE) и аккаунт с незакрытыми сессиями
 * (PROFILE_IN_USE — сперва перенести их в шапке сессии или удалить). Архивные сессии остаются с историей;
 * папка аккаунта (`accounts/<папка>` с ключом/токеном) убирается, только если аккаунта не держит ни одна сессия.
 * ack: { removed, folder: boolean }; всем — event:profiles.
 */
export const cmdProfileRemove = cmdBase.extend({
  type: z.literal('cmd:profile.remove'),
  profile: z.string().min(1),
});

/**
 * Проверить ключ мини-запросом (max_tokens 1): существующего аккаунта (profile) или черновика (template + apiKey).
 * ack: { ok, ms, status?, message? } — ошибка API приходит как ok:false со статусом и текстом сервиса.
 */
export const cmdProfileCheck = cmdBase.extend({
  type: z.literal('cmd:profile.check'),
  profile: z.string().min(1).optional(),
  template: KeyTemplateSchema.optional(),
  baseUrl: z.string().url().max(500).optional(),
  apiKey: z.string().min(8).max(500).optional(),
  model: z.string().min(1).optional(),
});

/**
 * Вход в подписку Claude на стороне сервера: supervisor запускает `claude auth login`, страницу входа
 * открывает во вкладке браузера на сервере (rbId) и сам забирает код со страницы-ответа.
 * profile — войти в существующий аккаунт (например, `default`); иначе — новый аккаунт (имя возьмётся из почты или name).
 * ack: { loginId, rbId?, url? }; дальше — event:profile.login.
 */
export const cmdProfileLoginStart = cmdBase.extend({
  type: z.literal('cmd:profile.login.start'),
  profile: z.string().min(1).optional(),
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,31}$/).optional(),
  displayName: z.string().min(1).max(60).optional(),
  width: z.number().int().min(320).max(2560),
  height: z.number().int().min(240).max(1600),
});
/** Код со страницы Anthropic руками (запасной путь). ack: {} */
export const cmdProfileLoginCode = cmdBase.extend({
  type: z.literal('cmd:profile.login.code'),
  loginId: z.string().min(1),
  code: z.string().min(4).max(2000),
});
/** Прервать вход: процесс входа и вкладка закрываются, новый аккаунт не создаётся. ack: {} */
export const cmdProfileLoginCancel = cmdBase.extend({
  type: z.literal('cmd:profile.login.cancel'),
  loginId: z.string().min(1),
});

/**
 * Выпустить токен подписки (`claude setup-token`) на машине этого supervisor'а: страницу входа Claude Code открывает
 * в браузере этой машины (у локального — в браузере владельца). ack: { loginId, url? }; ход — event:profile.login
 * (без токена); код руками — cmd:profile.login.code; отмена — cmd:profile.login.cancel; токен — cmd:profile.token.take.
 */
export const cmdProfileTokenStart = cmdBase.extend({ type: z.literal('cmd:profile.token.start') });
/** Забрать выпущенный токен — один раз. ack: { token } */
export const cmdProfileTokenTake = cmdBase.extend({ type: z.literal('cmd:profile.token.take'), loginId: z.string().min(1) });

// ─── MCP-подключения аккаунта (через `claude mcp`, user scope) ─────────────

const mcpNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
export const mcpConfigSchema = z.discriminatedUnion('type', [
  z.object({ type: z.enum(['http', 'sse']), url: z.string().url().max(2000), headers: z.record(z.string(), z.string().max(4000)).optional() }),
  z.object({ type: z.literal('stdio'), command: z.string().min(1).max(500), args: z.array(z.string().max(1000)).max(50).optional(), env: z.record(z.string(), z.string().max(4000)).optional() }),
]);
export type McpConfigFrame = z.infer<typeof mcpConfigSchema>;

/** Список MCP аккаунта со статусами (`claude mcp list`, до минуты). ack: { servers: [{ name, transport, target, status, statusText, scope, headerNames?, envNames? }] } */
export const cmdMcpList = cmdBase.extend({ type: z.literal('cmd:mcp.list'), profile: z.string().min(1) });
/** Добавить сервер аккаунту; секреты (заголовки/env) только записываются. ack: { servers } */
export const cmdMcpAdd = cmdBase.extend({ type: z.literal('cmd:mcp.add'), profile: z.string().min(1), name: mcpNameSchema, config: mcpConfigSchema });
/** Удалить сервер аккаунта. ack: { servers } */
export const cmdMcpRemove = cmdBase.extend({ type: z.literal('cmd:mcp.remove'), profile: z.string().min(1), name: mcpNameSchema });
/** Вход OAuth в MCP-сервер (`claude mcp login --no-browser`, вкладка браузера на сервере). ack: { loginId, rbId?, url? }; дальше — event:profile.login. */
export const cmdMcpLoginStart = cmdBase.extend({
  type: z.literal('cmd:mcp.login.start'), profile: z.string().min(1), name: mcpNameSchema,
  width: z.number().int().min(320).max(2560), height: z.number().int().min(240).max(1600),
});

/**
 * Поиск в каталоге MCP (официальный реестр). ack: { entries: [{ id, title, description, version, publisher, repo?, website?,
 * suggestedName, deprecated?, variants: [{ id, kind, label, runtime?, missing?, fields: [...], template: {...} }] }], skipped }.
 * Шаблон заполняет клиент («{{ключ}}» → значение поля) и ставит обычным cmd:mcp.add.
 */
export const cmdMcpCatalogSearch = cmdBase.extend({ type: z.literal('cmd:mcp.catalog.search'), query: z.string().max(200) });

/**
 * Общий список MCP среды: серверы всех аккаунтов (по именам) и у кого включены. Цель — аккаунты с общим файлом
 * настроек Claude Code. check — спросить статусы (`claude mcp list` у каждой цели, до минуты).
 * ack: { targets: [{ id, profiles }], servers: [{ name, transport, target, headerNames?, envNames?, accountKey, stored,
 * on: { <id цели>: { status, statusText } } }], other: [{ name, transport, target, targets }] }
 */
export const cmdMcpShared = cmdBase.extend({ type: z.literal('cmd:mcp.shared'), check: z.boolean().optional() });
/** Включить/выключить общий сервер у аккаунта (запись в его Claude Code из копии). ack: {} */
export const cmdMcpToggle = cmdBase.extend({ type: z.literal('cmd:mcp.toggle'), profile: z.string().min(1), name: mcpNameSchema, on: z.boolean() });
/** Добавить сервер всем аккаунтам (или перечисленным) и в общий список. ack: { results: [{ profile, ok, error? }] } */
export const cmdMcpSharedAdd = cmdBase.extend({
  type: z.literal('cmd:mcp.shared.add'), name: mcpNameSchema, config: mcpConfigSchema, profiles: z.array(z.string().min(1)).max(50).optional(),
});
/** Поставить стандартный набор (z.ai: поиск, чтение страниц, zread, изображения) всем аккаунтам — недостающие. ack: { added: string[], results } */
export const cmdMcpPreset = cmdBase.extend({ type: z.literal('cmd:mcp.preset'), preset: z.literal('zai') });
/** Удалить сервер у всех аккаунтов и из общего списка. ack: { results: [{ profile, ok, error? }] } */
export const cmdMcpSharedRemove = cmdBase.extend({ type: z.literal('cmd:mcp.shared.remove'), name: mcpNameSchema });

// ─── Сабагенты ──────────────────────────────────────────────────────────────

/**
 * Настройки сабагентов сервера: под каким аккаунтом и в каком режиме разрешений запускать воркера, когда в вызове
 * не сказано явно. null — как у сессии-родителя (и его серверы, и его режим — «Авто» у родителя значит «Авто» у воркера).
 */
export const delegateSettingsSchema = z.object({
  /** внешний слаг аккаунта; null — аккаунт родителя */
  account: z.string().min(1).nullable(),
  /** режим разрешений (acceptEdits · default · plan · auto …); null — как у родителя */
  mode: z.string().min(1).nullable(),
});
export type DelegateSettings = z.infer<typeof delegateSettingsSchema>;
/** Прочитать настройки сабагентов. ack: DelegateSettings */
export const cmdDelegateSettings = cmdBase.extend({ type: z.literal('cmd:delegate.settings') });
/** Изменить настройки сабагентов (переданные поля; null — «как у родителя»). ack: DelegateSettings */
export const cmdDelegateSettingsSet = cmdBase.extend({
  type: z.literal('cmd:delegate.settings.set'), account: z.string().min(1).nullable().optional(), mode: z.string().min(1).nullable().optional(),
});

// ─── Объединение ───────────────────────────────────────────────────────────

export const CmdSchema = z.discriminatedUnion('type', [
  cmdHello, cmdPing, cmdSessionList, cmdSessionNew, cmdHarnessProbe, cmdSessionOpen,
  cmdMessageSend, cmdSessionUnqueue, cmdPermissionRespond, cmdInterrupt, cmdSessionFork, cmdTranscriptGet, cmdTranscriptImage, cmdSessionStop, cmdSessionWake, cmdKeysList, cmdKeysCreate, cmdKeysCheck, cmdMigrateInventory, cmdMigrateExport, cmdMigrateRead, cmdMigrateUpload, cmdMigratePreview, cmdMigrateImport, cmdMigrateDrop, cmdEnvProbe, cmdSessionsSearch, cmdSessionsAdopt,
  cmdSessionSettings, cmdSessionContext, cmdSessionRuntime, cmdProfileModels, cmdProfileUsage, cmdProfileUpdate,
  cmdProfileAdd, cmdProfileRemove, cmdProfileCheck, cmdProfileLoginStart, cmdProfileLoginCode, cmdProfileLoginCancel,
  cmdProfileTokenStart, cmdProfileTokenTake,
  cmdMcpList, cmdMcpAdd, cmdMcpRemove, cmdMcpLoginStart, cmdMcpCatalogSearch,
  cmdMcpShared, cmdMcpToggle, cmdMcpSharedAdd, cmdMcpSharedRemove, cmdMcpPreset,
  cmdDelegateSettings, cmdDelegateSettingsSet,
  cmdServerSettings, cmdServerSettingsSet,
  cmdWatchRelease, cmdWatchReleaseStop, cmdWatchList,
  cmdHooksSubscribe, cmdHooksGet, cmdHooksUnsubscribe, cmdHooksRotateSecret,
  cmdProjectList, cmdProjectNew, cmdProjectRename, cmdProjectDelete,
  cmdStorageSet, cmdProjectInspect, cmdProjectCreate, cmdProjectScan, cmdProjectMkdir,
  cmdSessionRename, cmdSessionArchive, cmdSessionDelete, cmdSessionExport, cmdSessionImport, cmdSysStats,
  cmdFsList, cmdFsRead, cmdGitStatus, cmdNetPorts,
  cmdTermOpen, cmdTermAttach, cmdTermList, cmdTermInput, cmdTermResize, cmdTermClose,
  cmdRbOpen, cmdRbList, cmdRbAttach, cmdRbAck, cmdRbNavigate, cmdRbInput, cmdRbResize, cmdRbClose,
]);
export type Cmd = z.infer<typeof CmdSchema>;

export const EventSchema = z.discriminatedUnion('type', [
  eventHello, eventSessionState, eventSessionQueue, eventSessionCreated, eventSessionInit, eventMessageAssistant,
  eventStreamDelta, eventMessageUser, eventPermissionRequest, eventPermissionResult,
  eventTurnResult, eventSubagentStart, eventSubagentMessage, eventSubagentStop, eventError,
  eventTermOutput, eventTermExit, eventProfiles, eventApiRetry, eventContextCompact,
  eventRbFrame, eventRbState, eventRbExit, eventProfileLogin, eventUsage,
  eventSessionUsage, eventMcp, eventWatch,
]);
export type Event = z.infer<typeof EventSchema>;

export const ReplySchema = z.discriminatedUnion('ok', [ackFrame, errFrame]);
export type Reply = z.infer<typeof ReplySchema>;

export const FrameSchema = z.union([CmdSchema, EventSchema, ReplySchema]);
export type Frame = z.infer<typeof FrameSchema>;

// Список известных типов — для терпимости к неизвестным (прямая совместимость)
export const KNOWN_EVENT_TYPES: readonly string[] = [
  'event:hello', 'event:session.state', 'event:session.queue', 'event:session.created', 'event:session.init', 'event:message.assistant',
  'event:stream.delta', 'event:message.user', 'event:permission.request', 'event:permission.result',
  'event:turn.result', 'event:subagent.start', 'event:subagent.message', 'event:subagent.stop',
  'event:error',
  'event:term.output', 'event:term.exit', 'event:profiles', 'event:api.retry', 'event:context.compact',
  'event:rb.frame', 'event:rb.state', 'event:rb.exit', 'event:profile.login', 'event:usage',
  'event:session.usage', 'event:mcp', 'event:watch',
] as const;

export const KNOWN_CMD_TYPES: readonly string[] = [
  'cmd:hello', 'cmd:ping', 'cmd:session.list', 'cmd:session.new', 'cmd:session.open',
  'cmd:message.send', 'cmd:session.unqueue', 'cmd:permission.respond', 'cmd:interrupt', 'cmd:session.fork', 'cmd:transcript.get', 'cmd:transcript.image',
  'cmd:harness.probe',
  'cmd:session.stop', 'cmd:session.wake', 'cmd:keys.list', 'cmd:keys.create', 'cmd:keys.check', 'cmd:migrate.inventory', 'cmd:migrate.export', 'cmd:migrate.read', 'cmd:migrate.upload', 'cmd:migrate.preview', 'cmd:migrate.import', 'cmd:migrate.drop', 'cmd:env.probe', 'cmd:sessions.search', 'cmd:sessions.adopt', 'cmd:session.settings', 'cmd:session.context', 'cmd:session.runtime', 'cmd:profile.models', 'cmd:profile.usage', 'cmd:profile.update',
  'cmd:profile.add', 'cmd:profile.remove', 'cmd:profile.check', 'cmd:profile.login.start', 'cmd:profile.login.code', 'cmd:profile.login.cancel',
  'cmd:profile.token.start', 'cmd:profile.token.take',
  'cmd:mcp.list', 'cmd:mcp.add', 'cmd:mcp.remove', 'cmd:mcp.login.start', 'cmd:mcp.catalog.search',
  'cmd:mcp.shared', 'cmd:mcp.toggle', 'cmd:mcp.shared.add', 'cmd:mcp.shared.remove', 'cmd:mcp.preset',
  'cmd:delegate.settings', 'cmd:delegate.settings.set', 'cmd:server.settings', 'cmd:server.settings.set',
  'cmd:watch.release', 'cmd:watch.release.stop', 'cmd:watch.list',
  'cmd:hooks.subscribe', 'cmd:hooks.get', 'cmd:hooks.unsubscribe', 'cmd:hooks.rotateSecret',
  'cmd:project.list', 'cmd:project.new', 'cmd:project.rename', 'cmd:project.delete',
  'cmd:storage.set', 'cmd:project.inspect', 'cmd:project.create', 'cmd:project.scan', 'cmd:project.mkdir',
  'cmd:session.rename', 'cmd:session.archive', 'cmd:session.delete', 'cmd:session.export', 'cmd:session.import', 'cmd:sys.stats',
  'cmd:fs.list', 'cmd:fs.read', 'cmd:git.status', 'cmd:net.ports',
  'cmd:term.open', 'cmd:term.attach', 'cmd:term.list', 'cmd:term.input', 'cmd:term.resize', 'cmd:term.close',
  'cmd:rb.open', 'cmd:rb.list', 'cmd:rb.attach', 'cmd:rb.ack', 'cmd:rb.navigate', 'cmd:rb.input', 'cmd:rb.resize', 'cmd:rb.close',
] as const;

// ─── Парсер ────────────────────────────────────────────────────────────────

export type ParseResult =
  | { ok: true; frame: Frame }
  | { ok: true; unknownType: string; raw: unknown } // новый тип от сервера новее клиента — игнорируем
  | { ok: false; code: 'VERSION' | 'SCHEMA'; error: string };

export function parseFrame(raw: unknown): ParseResult {
  if (typeof raw !== 'object' || raw === null) {
    return { ok: false, code: 'SCHEMA', error: 'кадр не объект' };
  }
  const r = raw as Record<string, unknown>;
  if (r['v'] !== PROTOCOL_VERSION) {
    return { ok: false, code: 'VERSION', error: `неизвестная версия протокола: ${String(r['v'])}` };
  }
  const t = typeof r['type'] === 'string' ? r['type'] : null;
  const isReply = r['ok'] !== undefined; // ack/err различаются полем ok
  if (!t && !isReply) {
    return { ok: false, code: 'SCHEMA', error: 'кадр без type' };
  }
  if (t !== null && !KNOWN_EVENT_TYPES.includes(t) && !KNOWN_CMD_TYPES.includes(t)) {
    return { ok: true, unknownType: t, raw };
  }
  const parsed = FrameSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, code: 'SCHEMA', error: parsed.error.message };
  }
  return { ok: true, frame: parsed.data };
}

// ─── Гварды-хелперы ────────────────────────────────────────────────────────

export function isEvent(f: Frame): f is Event {
  return typeof (f as { type?: string }).type === 'string' && (f as { type: string }).type.startsWith('event:');
}

export function isCmd(f: Frame): f is Cmd {
  return typeof (f as { type?: string }).type === 'string' && (f as { type: string }).type.startsWith('cmd:');
}

export function makeAck(id: string, data?: unknown): Reply {
  return { v: PROTOCOL_VERSION, ts: Date.now(), id, ok: true, ...(data !== undefined ? { data } : {}) };
}

export function makeErr(id: string, code: string, message: string): Reply {
  return { v: PROTOCOL_VERSION, ts: Date.now(), id, ok: false, code, message };
}
