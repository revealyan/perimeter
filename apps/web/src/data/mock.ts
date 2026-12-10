// Подставные данные — те же, что на кадрах дизайн-системы (экран 01 «Главное окно»), чтобы сверять вёрстку с Figma.
import type { Card, DiffLine, FeedItem, InlinePart, Project, SessionRow } from './types';

export const PROJECTS: Project[] = [
  {
    id: 'p-perimeter', name: 'perimeter', remote: true,
    sessions: [
      { id: 's-redesign', name: 'редизайн клиента', env: 'vps', model: 'Claude · подписка · sonnet', time: 'сейчас', state: 'run' },
      { id: 's-cards', name: 'карточки приложений', env: 'vps', model: 'Codex · рабочий', time: '12 мин', state: 'idle' },
      { id: 's-ports', name: 'порты и проброс', env: 'vps', model: 'Claude · подписка · haiku', time: '1 ч', state: 'idle' },
      { id: 's-stand', name: 'стенд ленты', env: 'vps', model: 'Claude · подписка · opus', time: '2 ч', state: 'run' },
      { id: 's-proto', name: 'протокол v2', env: 'vps', model: 'Claude · подписка · opus', time: 'вчера', state: 'idle' },
      { id: 's-codex', name: 'codex: типы протокола', env: 'vps', model: 'Codex · рабочий', time: 'вчера', state: 'idle' },
      { id: 's-docs', name: 'документация v2', env: 'here', model: 'Claude · API', time: '20 мин', state: 'idle' },
      { id: 's-mock', name: 'макеты D', env: 'here', model: 'Claude · подписка · sonnet', time: '1 ч', state: 'idle' },
      { id: 's-clean', name: 'codex: чистка', env: 'here', model: 'Codex · рабочий', time: '4 ч', state: 'load' },
    ],
  },
  {
    id: 'p-deloy', name: 'Делой', remote: true,
    sessions: [
      { id: 's-xxl', name: 'перенос на xxl', env: 'vps', model: 'Claude · подписка', time: '2 дня', state: 'idle' },
      { id: 's-deploy', name: 'деплой-скрипт', env: 'vps', model: 'Codex · рабочий', time: '3 дня', state: 'idle' },
    ],
  },
  { id: 'p-conveyor', name: 'конвейер', remote: false, sessions: [{ id: 's-draft', name: 'черновик идеи', env: 'here', model: 'Claude · подписка', time: '3 дня', state: 'idle' }] },
];

/** Сессия вне проекта, ждёт человека — первой строкой. */
export const LOOSE: SessionRow[] = [{ id: 's-deploy-vps', name: 'Деплой на VPS', env: 'vps', model: 'Делой · Claude · подписка', time: '2 мин', state: 'wait' }];

export const ACTIVE_SESSION_ID = 's-redesign';

/** «2 дня» → «2 дн»: в списке коротко. */
const SHORT: Record<string, string> = { '2 дня': '2 дн', '3 дня': '3 дн' };
export const timeLabel = (t: string): string => SHORT[t] ?? t;

const kw = (t: string): [string, string?] => [t, 'kw'];
const str = (t: string): [string, string?] => [t, 'str'];

export const DIFF: DiffLine[] = [
  { a: '6', b: '6', sign: ' ', tokens: [['  '], kw('if'), [' (!d) '], kw('return'), [' '], kw('null'), [';']] },
  { a: '7', b: null, sign: '−', kind: 'del', tokens: [['  '], kw('const'), [' raw = d['], str("'usedPercentage'"), ['];']] },
  { a: null, b: '7', sign: '+', kind: 'add', tokens: [['  '], kw('const'), [' pct = d['], str("'percentage'"), ['];']] },
  { a: '8', b: null, sign: '−', kind: 'del', tokens: [['  '], kw('if'), [' ('], kw('typeof'), [' raw === '], str("'number'"), [')']] },
  { a: null, b: '8', sign: '+', kind: 'add', tokens: [['  '], kw('if'), [' ('], kw('typeof'), [' pct === '], str("'number'"), [')']] },
];

/** Текст с инлайн-кодом: фразы в ⟨…⟩ становятся пилюлями. */
export const rich = (...paragraphs: string[]): InlinePart[][] =>
  paragraphs.map((p) => p.split(/(⟨[^⟩]+⟩)/g).filter((s) => s !== '').map((s) => (s.startsWith('⟨') ? { code: s.slice(1, -1) } : s)));

export const FEED: FeedItem[] = [
  { kind: 'you', paragraphs: rich('Посмотри, как устроен клиент. Пересобери — для этого нужно удалить старую сборку.') },
  { kind: 'think', paragraphs: rich('Размышление · 8 с') },
  {
    kind: 'steps', title: '12 шагов', meta: '· 3 мин · 2 файла', added: 12, removed: 4,
    steps: [
      { tool: 'Поиск', target: 'apps/desktop/renderer/src/**/*.tsx', res: [['61 файл']] },
      { tool: 'Правка', target: '…/src/components/RightRail.tsx', res: [['+6', 'add'], [' '], ['−2', 'del']], diff: DIFF },
      { tool: 'Команда', target: 'npm test -- RightRail', res: [['14 passed · 6 с']] },
    ],
  },
  {
    kind: 'agent',
    paragraphs: rich('Нашёл причину: клиент читает ⟨usedPercentage⟩, а SDK отдаёт ⟨percentage⟩. Разбор поправил в ⟨RightRail.tsx⟩, тест зелёный — 14 из 14.'),
  },
  {
    kind: 'permission', title: 'Разрешить команду?', tag: 'Bash', when: 'ждёт 12 с',
    command: 'rm -rf apps/desktop/dist-renderer && npm run build -w @perimeter/desktop',
    why: 'Удалить старую сборку и собрать клиент заново',
  },
];

export const CARDS: Card[] = [
  { id: 'c-diff', kind: 'diff' },
  { id: 'c-term', kind: 'term' },
  { id: 'c-app', kind: 'app' },
  { id: 'c-ctx', kind: 'ctx' },
];
