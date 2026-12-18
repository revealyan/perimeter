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

export interface FeedText {
  kind: 'you' | 'think' | 'agent';
  paragraphs: InlinePart[][];
  /** печатает ли агент прямо сейчас (курсор в конце последнего абзаца) */
  typing?: boolean;
}

export interface DiffLine {
  a: string | null;
  b: string | null;
  sign: ' ' | '+' | '−';
  kind?: 'add' | 'del';
  /** [текст, класс] — kw / str / num / fn / cm */
  tokens: Array<[string, string?]>;
}

export interface FeedStep {
  tool: string;
  target: string;
  /** [текст, класс] — например, [['+6', 'add'], [' '], ['−2', 'del']] */
  res: Array<[string, ('add' | 'del')?]>;
  /** дифф прямо под шагом (у правки файла) */
  diff?: DiffLine[];
}

export interface FeedSteps {
  kind: 'steps';
  title: string;
  meta: string;
  added: number;
  removed: number;
  steps: FeedStep[];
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

export type FeedItem = FeedText | FeedSteps | FeedPermission | FeedHandoff | FeedMoved;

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
