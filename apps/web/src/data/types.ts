// Доменные типы пульта. Данные пока подставные (src/data/*.ts) — источник будет один и тот же интерфейс и для
// подставы, и для протокола v2; тогда типы сойдутся с @perimeter/protocol.
export type Env = 'here' | 'vps';
export type EnvFilter = 'all' | Env;

/** run — идёт ход; wait — ждёт разрешения; load — подгружается (тёплая/холодная); idle — спокойна. */
export type SessionState = 'run' | 'wait' | 'load' | 'idle';

/** Откуда приехала сессия (строка «переехала из VPS»). */
export interface Handoff {
  env: Env;
  host: string;
  snapshot: string;
  branch: string;
}

export interface SessionRow {
  id: string;
  name: string;
  env: Env;
  /** аккаунт · модель */
  model: string;
  time: string;
  state: SessionState;
  /** проект; null — вне проекта */
  project: string | null;
  /** сессия ждёт человека — первой строкой, вне группы */
  urgent?: boolean;
  handoff?: Handoff;
  /** живые данные: сессия в архиве — переехала на другой сервер (внизу сайдбара с пометкой movedTo) */
  archived?: boolean;
  /** живые данные: метка среды, куда переехала («переехала → Полигон») */
  movedTo?: string;
  /** живые данные: метка среды, откуда приехала (строка в ленте «переехала из …») */
  movedFrom?: string;
  /** живые данные: id модели и аккаунта сессии как есть (label выше — подпись); для диалога переноса */
  modelId?: string;
  profileId?: string;
  permissionMode?: string;
  effort?: string;
  /** живые данные: кто крутит сессию (codex, gemini, acp:<id>); нет/claude — Claude, пометки нет */
  harness?: string;
  /** живые данные (ЭП-2): воркер делегирования — id сессии-родителя (parentSessionId) и инструмент, которым заведён (agentOf); у обычной сессии нет */
  parent?: string;
  agentOf?: string;
  /** живые данные: состояние хаба как есть (creating, working, waiting_permission, interrupted, error, dead…) — карточка делегирования различает «упал» и «остановлен»; после Esc хаб шлёт interrupted, затем idle — строка помнит interrupted до следующего хода */
  hubState?: string;
}

export interface Project {
  id: string;
  name: string;
  remote: boolean;
}

/** Разделы сайдбара; null — открыта сессия, раздел не подсвечен. */
export type Nav = 'new' | 'tasks' | 'kb' | 'search';

/** Часть строки текста: либо строка, либо пилюля инлайн-кода (`code.inl`). */
export type InlinePart = string | { code: string };

/**
 * Запись текста: реплика человека, размышление, ответ агента. Подставной режим — абзацы с инлайн-кодом из макета
 * (`paragraphs`, `Rich`); живой — исходник markdown от сервера (`md`, компонент `Markdown`), `paragraphs` — тот же
 * текст абзацами (телефон, поиск). `id` — id элемента хаба (ключ React и адрес для «целиком»).
 */
interface FeedTextBase {
  paragraphs: InlinePart[][];
  typing?: boolean;
  id?: string;
  md?: string;
  /** живые данные: сервер отдал превью, целиком — cmd:feed.item (part: text) */
  truncated?: boolean;
}

export interface FeedYou extends FeedTextBase {
  kind: 'you';
  /** живые данные: сколько картинок в реплике (самих картинок сервер не отдаёт) */
  images?: number;
  /** живые данные: реплика в очереди сервера (внизу ленты с пометкой); sent — агент взял, стоит в потоке */
  status?: 'queued' | 'sent';
  /** живые данные: метка записи очереди (clientTag), по ней реплику можно убрать из очереди */
  queueId?: string;
  /** живые данные: реплика уже ушла агенту (в движок, прочитает на следующем шаге) — убрать нельзя */
  queueSent?: boolean;
}

export interface FeedThink extends FeedTextBase {
  kind: 'think';
  /** живые данные: сколько длилось размышление (до следующего элемента) */
  durationMs?: number;
}

export interface FeedAgent extends FeedTextBase {
  kind: 'agent';
}

export type FeedText = FeedYou | FeedThink | FeedAgent;

export interface DiffLine {
  a: string | null;
  b: string | null;
  sign: ' ' | '+' | '−';
  kind?: 'add' | 'del';
  /** [текст, класс] — kw / str / num / fn / cm */
  tokens: Array<[string, string?]>;
}

/** Сырой вызов живой ленты: имя инструмента как есть (TaskCreate, не подпись), ввод и результат — превью с провода. */
export interface StepCall { tool: string; input: unknown; result: unknown }

export interface FeedStep {
  tool: string;
  target: string;
  /** [текст, класс] — например, [['+6', 'add'], [' '], ['−2', 'del']]; живые данные: run / err / dim / ok */
  res: Array<[string, ('add' | 'del' | 'run' | 'err' | 'dim' | 'ok')?]>;
  /** дифф прямо под шагом (у правки файла) */
  diff?: DiffLine[];
  /** живые данные: вызов ещё идёт / закончился / ошибка */
  status?: 'running' | 'done' | 'error';
  /** живые данные: текст результата для разворота (вывод Bash, содержимое Read, JSON иного) */
  result?: string;
  /** живые данные: живой вывод команды (хвост) дельтами — пока вызов идёт */
  output?: string;
  /** живые данные: что обрезано до превью и доступно целиком через cmd:feed.item */
  full?: Array<'text' | 'input' | 'result' | 'output' | 'diff'>;
  /** живые данные: id элемента хаба (для «целиком») */
  itemId?: string;
  durationMs?: number;
  /** живые данные: сырой вызов (имя, ввод, результат) — план сессии (Э3-7b) читает отсюда */
  call?: StepCall;
}

export interface FeedSteps {
  kind: 'steps';
  title: string;
  meta: string;
  added: number;
  removed: number;
  steps: FeedStep[];
  /** живые данные: id первого вызова группы (ключ React) */
  id?: string;
  /** живые данные: в группе есть идущие вызовы */
  running?: boolean;
}

export interface FeedPermission {
  kind: 'permission';
  title: string;
  tag: string;
  when: string;
  command: string;
  why: string;
  /** с какого момента ждёт (для живого счётчика) */
  at?: number;
  /** сценарий подставного агента — что делать после разрешения */
  scenario?: 'build' | 'tests' | 'stand';
  /** харнес (Э3-6): чем спросил — command / file_change / network / question; заголовок и варианты — от Codex / ACP-агента */
  harnessKind?: string;
  header?: string;
  options?: Array<{ id: string; label: string; description?: string }>;
  /** правки к одобрению: путь и диф */
  diffs?: Array<{ path: string; diff: string }>;
  /** вопросы агента (Codex requestUserInput): заголовок, текст, варианты */
  questions?: Array<{ id?: string; header?: string; question: string; options?: Array<{ label: string; description?: string }> }>;
  /** сколько агент ждёт ответа, мс */
  timeoutMs?: number;
}

export interface FeedHandoff {
  kind: 'handoff';
  env: Env;
  host: string;
  snapshot: string;
  branch: string;
}

/** Живые данные: сессия приехала с другого сервера (movedFrom сводки) — строка в ленте. */
export interface FeedMoved {
  kind: 'moved';
  from: string;
}

/** Живые данные: сжатие контекста (элемент compact хаба) — запись с итогом, разворот — изложение. */
export interface FeedCompact {
  kind: 'compact';
  id: string;
  /** «Контекст сжат» / «Контекст сжат сам — подошёл к окну автокомпакта» / «Сжатие контекста не вышло» */
  title: string;
  /** «965K → 18K · минус 98% · 1:56» */
  meta: string;
  /** изложение: что агент помнит дальше; нет — нечего разворачивать */
  summary?: string;
  error?: string;
  failed: boolean;
}

/** Живые данные: ход остановил человек (Esc) — тихая строка, не ошибка. */
export interface FeedStop { kind: 'stop'; id: string }

/**
 * Живые данные (ЭП-2): вызов delegate_to_agent в ленте родителя — карточка делегирования (вне группы шагов):
 * воркер, аккаунт, задача (промпт свёрнут), живой статус его сессии, «Открыть ленту» и «Стоп».
 */
export interface FeedDelegate {
  kind: 'delegate';
  id: string;
  /** имя воркера (аргумент name; нет — «сабагент») */
  name: string;
  /** аккаунт воркера как в вызове (аргумент account: имя профиля или displayName); нет — как у родителя */
  account?: string;
  /** задача воркеру (промпт) — свёрнута, разворот по клику */
  prompt: string;
  /** вызов инструмента: running — ещё идёт (воркер заводится), done — вернулся «запущен», error — отказ (NO_CALLER / DEPTH / DISABLED / UNKNOWN_PROFILE) */
  status: 'running' | 'done' | 'error';
  /** текст результата вызова («Воркер … запущен … — сессия <id>» или причина отказа) */
  result?: string;
  /** id сессии воркера — из текста результата; вызов идёт или отказ — нет */
  workerId?: string;
  /**
   * живая фаза воркера — по состоянию его сессии и итогу в ленте: starting — вызов ещё идёт; refused — не запущен;
   * running — идёт (заводится или работает); waiting — ждёт разрешения; answered — итог пришёл; stopped — ход
   * остановлен; idle — спокоен, итога нет; down — упал (error / dead)
   */
  phase: 'starting' | 'refused' | 'running' | 'waiting' | 'answered' | 'stopped' | 'idle' | 'down';
  /** сессия воркера уже ушла из списка (удалена) — «Открыть ленту» некуда */
  gone?: boolean;
}

/**
 * Живые данные (ЭП-2): итог воркера — внутренняя реплика родителю (не от человека: в ленте отдельным элементом):
 * «[воркер «…» · аккаунт · N с · ходов K · сессия id]», текст итога и сводка правок с веткой.
 */
export interface FeedWorkerResult {
  kind: 'worker-result';
  id: string;
  name: string;
  /** аккаунт воркера словами («yan», «z.ai · GLM — zai», «аккаунт службы») */
  account: string;
  secs?: number;
  turns?: number;
  /** id сессии воркера — из шапки реплики */
  workerId?: string;
  /** итог текстом (после шапки) */
  text: string;
  /** сводка правок в ветке воркера («Правки воркера: … в ветке perimeter/w-…») и сама ветка */
  changes?: { summary: string; branch?: string };
  /** воркер упал или остановлен до завершения хода */
  failed?: boolean;
  /** работает дольше обычного — итог придёт позже */
  pending?: boolean;
}

/** Живые данные: ошибка хода или движка — словами. */
export interface FeedError { kind: 'error'; id: string; text: string; code?: string }

/**
 * Живые данные: служебная строка (решение по карточке, субагент, итог хода с ценой, «сессия готова») — только
 * в режиме Verbose.
 */
export interface FeedNotice { kind: 'notice'; id: string; text: string }

export type FeedItem = FeedText | FeedSteps | FeedPermission | FeedHandoff | FeedMoved | FeedCompact | FeedStop | FeedError | FeedNotice | FeedDelegate | FeedWorkerResult;

/** Режим детализации ленты живых данных (как Claude Code Desktop): Normal — размышление строкой, шаги группой с кратким итогом, правки свёрнуты; Thinking — размышления текстом; Verbose — всё, включая служебное. */
export type FeedLevel = 'normal' | 'thinking' | 'verbose';

/** Виды карточек — как в палитре «Добавить карточку». */
export type CardKind = 'file' | 'diff' | 'term' | 'globe' | 'app' | 'tasks' | 'spark' | 'info';

export interface Card {
  id: string;
  kind: CardKind;
  collapsed?: boolean;
}

export type Model = 'sonnet' | 'opus' | 'haiku';
export type Effort = 'low' | 'mid' | 'high';
/** доступ: авто — серверная проверка, normal — карточка на каждую команду, bypass — без спроса */
export type Access = 'auto' | 'normal' | 'bypass';
/** режим сессии в шапке — как в Claude Code */
export type Mode = 'normal' | 'auto' | 'accept' | 'plan';

export interface Toast {
  id: number;
  text: string;
  undoLabel?: string;
  /** открыть сессию кнопкой «Открыть» (уведомление о чужой сессии, Э3-7c) */
  open?: string;
  /** иконка: check (по умолчанию) / bell — ждёт разрешения / warn — ошибка */
  icon?: 'check' | 'bell' | 'warn';
}

/* ───── задачи ───── */
export type TaskStatus = 'queue' | 'progress' | 'review' | 'done';
export interface Task {
  id: string;
  title: string;
  /** исполнитель; нет — «без исполнителя» */
  agent?: { name: string; color: 'a' | 'b' | 'c' };
  step: string;
  /** сессия, где идёт работу — по имени (подставные данные); нет — задача ещё не стала сессией */
  session?: string;
  /** сессия, заведённая по задаче «отправить агенту» — по идентификатору */
  sessionId?: string;
  time: string;
  /** подсветка: идёт прямо сейчас */
  hi?: boolean;
}

export interface TaskColumn {
  id: 'queue' | 'progress' | 'review' | 'done';
  title: string;
  tasks: Task[];
}

/* ───── база знаний ───── */
export interface KbBlock {
  h2?: string;
  p?: InlinePart[];
  ul?: InlinePart[][];
}
export interface KbPage {
  id: string;
  name: string;
  /** пометка: даётся агенту на старте */
  mark?: 'старт' | 'черновик';
  /** черновик — предложение агента, в базу попадает после «Записать» */
  draft?: boolean;
  /** вложенность второго уровня */
  l2?: boolean;
  /** раздел: проекты или общее */
  scope: 'project' | 'common';
  updated: string;
  body: KbBlock[];
}

/* ───── поиск ───── */
export type SearchKind = 'session' | 'task' | 'kb';
export interface SearchDoc {
  kind: SearchKind;
  title: string;
  /** по чему ищем */
  text: string;
  /** что показать под заголовком */
  snippet: InlinePart[];
  meta: string;
  env: Env;
}
export interface SearchHit {
  doc: SearchDoc;
  first: boolean;
}

/* ───── настройки ───── */
export interface Settings {
  /* Внешний вид */
  themeMode: 'light' | 'dark' | 'system';
  glass: boolean;
  wall: 'wall' | 'flat';
  /* Аккаунты и модели */
  newSessionAccount: string;
  effort: Effort;
  autoCheck: 'claude' | 'off';
  checkModel: string;
  /* Статус: правило памяти */
  idleMinutes: string;
  heavyMb: string;
  keepWaiting: boolean;
  /* Архив и хранение */
  conserve: boolean;
  compress: boolean;
  autodelete: boolean;
  /* Доступ */
  teamHub: boolean;
  /* Общие */
  launchAtLogin: boolean;
  updates: 'auto' | 'ask' | 'off';
  language: 'ru' | 'en';
  sounds: boolean;
  /* Общие → Уведомления (Э3-7c; форма NotifyPrefs из lib/notify.ts — настройки читает хук useNotifier) */
  notifyTurn: boolean;
  notifyPermission: boolean;
  notifyOnlyAway: boolean;
  /* Слой проекта */
  layerMain: string;
  layerConfirm: boolean;
  layerSync: boolean;
  /* Голос */
  voiceModel: string;
  voiceLang: string;
  voiceLocalOnly: boolean;
  voiceKey: string;
  voiceMessages: 'off' | 'here' | 'everywhere';
}
export type SettingId = keyof Settings;
