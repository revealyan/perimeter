// Подставные данные: проекты, сессии, ленты и карточки — те же, что на кадрах «Стекла» (главное окно, настройка
// колонки, после переезда). Настоящий источник (протокол v2) займёт это место тем же интерфейсом.
import type { Card, DiffLine, FeedItem, Project, SessionRow } from './types';
import { rich } from '../lib/rich';

export const PROJECTS: Project[] = [
  { id: 'perimeter', name: 'perimeter', remote: true },
  { id: 'deloy', name: 'Делой', remote: true },
  { id: 'conveyor', name: 'конвейер', remote: false },
];

const S = (id: string, name: string, env: SessionRow['env'], model: string, time: string, state: SessionRow['state'] = 'idle', project: string | null = 'perimeter', extra: Partial<SessionRow> = {}): SessionRow =>
  ({ id, name, env, model, time, state, project, ...extra });

export const SESSIONS: SessionRow[] = [
  S('deploy-vps', 'Деплой на VPS', 'vps', 'Делой · Claude · подписка', '2 мин', 'wait', 'deloy', { urgent: true }),
  S('redesign', 'редизайн клиента', 'vps', 'Claude · подписка · sonnet', 'сейчас', 'run'),
  S('cards', 'карточки приложений', 'vps', 'Codex · рабочий', '12 мин'),
  S('ports', 'порты и проброс', 'vps', 'Claude · подписка · haiku', '1 ч'),
  S('stand', 'стенд ленты', 'vps', 'Claude · подписка · opus', '2 ч', 'run'),
  S('proto', 'протокол v2', 'vps', 'Claude · подписка · opus', 'вчера'),
  S('codex-types', 'codex: типы протокола', 'vps', 'Codex · рабочий', 'вчера'),
  S('docs', 'документация v2', 'here', 'Claude · API', '20 мин'),
  S('mocks', 'макеты D', 'here', 'Claude · подписка · sonnet', '1 ч'),
  S('codex-clean', 'codex: чистка', 'here', 'Codex · рабочий', '4 ч', 'load'),
  S('xxl', 'перенос на xxl', 'vps', 'Claude · подписка', '2 дня', 'idle', 'deloy'),
  S('deploy-script', 'деплой-скрипт', 'vps', 'Codex · рабочий', '3 дня', 'idle', 'deloy'),
  S('draft', 'черновик идеи', 'here', 'Claude · подписка', '3 дня', 'idle', 'conveyor'),
];

export const ACTIVE_SESSION_ID = 'redesign';

/** «2 дня» → «2 дн»: в списке коротко. */
const SHORT: Record<string, string> = { '2 дня': '2 дн', '3 дня': '3 дн' };
export const timeLabel = (t: string): string => SHORT[t] ?? t;

/* ───── лента ───── */
const kw = (t: string): [string, string?] => [t, 'kw'];
const str = (t: string): [string, string?] => [t, 'str'];

export const DIFF: DiffLine[] = [
  { a: '6', b: '6', sign: ' ', tokens: [['  '], kw('if'), [' (!d) '], kw('return'), [' '], kw('null'), [';']] },
  { a: '7', b: null, sign: '−', kind: 'del', tokens: [['  '], kw('const'), [' raw = d['], str("'usedPercentage'"), ['];']] },
  { a: null, b: '7', sign: '+', kind: 'add', tokens: [['  '], kw('const'), [' pct = d['], str("'percentage'"), ['];']] },
  { a: '8', b: null, sign: '−', kind: 'del', tokens: [['  '], kw('if'), [' ('], kw('typeof'), [' raw === '], str("'number'"), [')']] },
  { a: null, b: '8', sign: '+', kind: 'add', tokens: [['  '], kw('if'), [' ('], kw('typeof'), [' pct === '], str("'number'"), [')']] },
];

export const STEPS: FeedItem = {
  kind: 'steps', title: '12 шагов', meta: '· 3 мин · 2 файла', added: 12, removed: 4,
  steps: [
    { tool: 'Поиск', target: 'apps/desktop/renderer/src/**/*.tsx', res: [['61 файл']] },
    { tool: 'Правка', target: '…/src/components/RightRail.tsx', res: [['+6', 'add'], [' '], ['−2', 'del']], diff: DIFF },
    { tool: 'Команда', target: 'npm test -- RightRail', res: [['14 passed · 6 с']] },
  ],
};

export const ASK: FeedItem = {
  kind: 'you', paragraphs: rich('Посмотри, как устроен клиент. Пересобери — для этого нужно удалить старую сборку.'),
};
export const THINK: FeedItem = { kind: 'think', paragraphs: rich('Размышление · 8 с') };
export const ANSWER: FeedItem = {
  kind: 'agent',
  paragraphs: rich('Нашёл причину: клиент читает ⟨usedPercentage⟩, а SDK отдаёт ⟨percentage⟩. Разбор поправил в ⟨RightRail.tsx⟩, тест зелёный — 14 из 14.'),
};
export const PERMISSION: FeedItem = {
  kind: 'permission', title: 'Разрешить команду?', tag: 'Bash', when: 'ждёт 12 с',
  command: 'rm -rf apps/desktop/dist-renderer && npm run build -w @perimeter/desktop',
  why: 'Удалить старую сборку и собрать клиент заново',
  scenario: 'build',
};

/** Сессия в работе: вопрос, размышление, шаги, ответ и ждущая карточка разрешения. */
export const FEED_FULL: FeedItem[] = [ASK, THINK, STEPS, ANSWER, PERMISSION];
/** То же без карточки разрешения (настройка колонки не загорожена). */
export const FEED_CALM: FeedItem[] = [ASK, THINK, STEPS, ANSWER];
/** После переезда: первой строкой — откуда приехала; агент печатает. */
export const FEED_AFTER_MOVE: FeedItem[] = [
  { kind: 'handoff', env: 'vps', host: 'velohost', snapshot: '14:03', branch: 'perimeter/s/8f2a' },
  { kind: 'you', paragraphs: rich('Продолжай: пересобери и прогони снимки стенда.') },
  THINK, STEPS,
  { kind: 'agent', typing: true, paragraphs: rich('Нашёл причину: клиент читает ⟨usedPercentage⟩, а SDK отдаёт ⟨percentage⟩. Разбор поправил в ⟨RightRail.tsx⟩, тест зелёный — 14 из 14.', 'Пересоберу клиент с нуля — для этого удалю старую сборку') },
];

export const CARDS: Card[] = [
  { id: 'diff', kind: 'diff' },
  { id: 'term', kind: 'term' },
  { id: 'app', kind: 'app' },
  { id: 'ctx', kind: 'spark' },
];

/** Настройка колонки (кадр 2): три карточки, «Контекст» свёрнут. */
export const CARDS_EDIT: Card[] = [{ id: 'diff', kind: 'diff' }, { id: 'ctx', kind: 'spark', collapsed: true }, { id: 'term', kind: 'term' }];

/** Сессии, у которых своя лента и колонка; остальные — спокойные (сообщение, размышление, ответ). */
export const SESSION_DATA: Record<string, { feed: FeedItem[]; cards: Card[] }> = {
  redesign: { feed: FEED_FULL, cards: CARDS },
  ports: { feed: FEED_FULL, cards: CARDS.slice(0, 3) },
  stand: { feed: FEED_CALM, cards: CARDS_EDIT },
};

/** Данные сессии при открытии пульта: своя лента из SESSION_DATA, иначе — «ждёт» с карточкой разрешения или спокойная; колонка — полный набор. */
export const dataFor = (s: SessionRow): { feed: FeedItem[]; cards: Card[] } =>
  SESSION_DATA[s.id] ?? { feed: s.state === 'wait' ? FEED_FULL : FEED_CALM, cards: CARDS };

/** Пустая сессия (только заведена) — лента пуста, колонка со «стартовым» набором. */
export const freshSession = (name: string, project: string, env: SessionRow['env'], model: string): { row: SessionRow; feed: FeedItem[]; cards: Card[] } => ({
  row: { id: `s-${Date.now().toString(36)}`, name, env, model, time: 'сейчас', state: 'run', project },
  feed: [],
  cards: [{ id: 'tasks', kind: 'tasks' }],
});
