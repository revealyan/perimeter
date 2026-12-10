// Доменные типы пульта. Пока данные подставные (срез 2, шаги 1–2: каркас и оболочка на данных макета); источник
// будет один и тот же интерфейс и для макета, и для протокола v2 (срез 0) — тогда типы сойдутся с @perimeter/protocol.
export type Env = 'here' | 'vps';
export type EnvFilter = 'all' | Env;

/** run — идёт ход; wait — ждёт разрешения; load — подгружается (тёплая/холодная); idle — спокойна. */
export type SessionState = 'run' | 'wait' | 'load' | 'idle';

export interface SessionRow {
  id: string;
  name: string;
  env: Env;
  /** аккаунт · модель — как в списке сайдбара беты */
  model: string;
  time: string;
  state: SessionState;
}

export interface Project {
  id: string;
  name: string;
  remote: boolean;
  sessions: SessionRow[];
}

/** Разделы сайдбара; null — выбрана сессия, раздел не подсвечен. */
export type Nav = 'new' | 'tasks' | 'kb' | 'search';

/** Часть строки текста: либо строка, либо пилюля инлайн-кода (`code.inl`). */
export type InlinePart = string | { code: string };

/** Текст ленты: от человека, «размышление» или ответ агента (несколько абзацев). */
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
}

export type FeedItem = FeedText | FeedSteps | FeedPermission;

export type CardKind = 'diff' | 'term' | 'app' | 'ctx';

export interface Card {
  id: string;
  kind: CardKind;
}
