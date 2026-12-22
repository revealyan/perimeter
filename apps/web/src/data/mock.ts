// Подставные данные: доска задач, база знаний, поиск, настройки, среды — с кадров «Стекла» (7–13).
import type { KbPage, SearchDoc, Settings, Task, TaskColumn } from './types';
import { rich } from '../lib/rich';

/* ───── задачи ───── */
const T = (id: string, title: string, step: string, session: string | undefined, time: string, agent?: Task['agent'], hi?: boolean): Task => ({ id, title, step, session, time, agent, hi });

export const TASK_COLUMNS: TaskColumn[] = [
  { id: 'queue', title: 'В очереди', tasks: [
    T('t1', 'Проверить карточки приложений на стенде', 'без исполнителя', undefined, '2 ч'),
    T('t2', 'Обновить карту программы', 'без исполнителя', undefined, '1 дн'),
    T('t3', 'Сжать старые ленты', 'без исполнителя', undefined, '2 дн'),
  ] },
  { id: 'progress', title: 'В работе', tasks: [
    T('t4', 'Правая колонка карточек', 'шаг 2 из 4 · правка', 'редизайн клиента', 'сейчас', { name: 'Кеплер', color: 'b' }, true),
    T('t5', 'Протокол v2: срез 1', 'шаг 1 из 3 · ресерч', 'протокол v2', '12 мин', { name: 'Ферма', color: 'a' }),
    T('t6', 'Стенд ленты: 2 000 элементов', 'ждёт субагента', 'стенд ленты', '2 ч', { name: 'Кантор', color: 'c' }),
  ] },
  { id: 'review', title: 'На проверке', tasks: [
    T('t7', 'Снапшоты в конце хода', 'итог в карточке', 'порты и проброс', '1 ч', { name: 'Ферма', color: 'a' }),
    T('t8', 'Фильтр сред в списке', 'итог в карточке', 'карточки приложений', 'вчера', { name: 'Кеплер', color: 'b' }),
  ] },
  { id: 'done', title: 'Готово', tasks: [
    T('t9', 'Карточка разрешения после переоткрытия', 'принято 09.12', 'архив', '09.12', { name: 'Кантор', color: 'c' }),
    T('t10', 'Ссылка со сроком на порт', 'принято 08.12', 'архив', '08.12', { name: 'Ферма', color: 'a' }),
  ] },
];

/* ───── база знаний ───── */
const P = (id: string, name: string, scope: 'project' | 'common', updated: string, body: KbPage['body'], o: Partial<KbPage> = {}): KbPage => ({ id, name, scope, updated, body, ...o });
export const KB_PAGES: KbPage[] = [
  P('client', 'Как устроен клиент', 'project', '14:03', [
    { h2: 'Что отдаёт SDK', p: rich(`Через ⟨message.usage⟩ приходят ⟨percentage⟩, ⟨totalTokens⟩ и ⟨maxTokens⟩. Цена — ⟨cost_usd⟩, только за ход.`)[0]! },
    { h2: 'Откуда цена в статусе', ul: [rich('подписка — доля недельного лимита по ⟨percentage⟩;')[0]!, rich('ключ API — ⟨cost_usd⟩ на курс аккаунта;')[0]!, rich('за шлюзом — как ключ, без серверной проверки.')[0]!] },
    { h2: 'Правки', p: rich('Изменения в эту страницу агент вносит черновиком; в базу попадает после «Записать».' )[0]! },
  ], { mark: 'старт' }),
  P('map', 'Карта программы', 'project', '09.12', [
    { p: rich('Карта — ⟨docs/architecture/map.html⟩: генератор, данные и снимки секций. Пересборка — ⟨node docs/architecture/build.mjs⟩.')[0]! },
    { h2: 'Где уже ломалось', p: rich('Разделы карты несут числа из кода и список инцидентов: что чинили, чем проверяли и что осталось хрупким.')[0]! },
  ]),
  P('hub', 'Хаб и хост движков', 'project', '08.12', [
    { p: rich('Срез 1: хаб держит журнал уровня 2, хост движков поднимает процессы харнесов и гасит по простою.')[0]! },
    { h2: 'Инварианты', p: rich('Двадцать инвариантов протокола — в ⟨packages/protocol/src/frames.v2.ts⟩; интеграционные тесты доставки — в срезе 1.')[0]! },
  ], { l2: true }),
  P('feed', 'Протокол ленты', 'project', '10.12', [
    { p: rich('Элементы с версиями и хунками, батч дельт, история страницами; ⟨seq⟩ — истина, догон из журнала или снапшота.')[0]! },
  ], { l2: true }),
  P('stand', 'Правки и снимки стенда', 'project', '10.12', [
    { h2: 'Стенд', p: rich('Стенд никогда не подключается к прод-порту ⟨8790⟩; процессы останавливать по PID. Снимки — ⟨ui-shot.ts⟩, сверка кадров — ⟨imgdiff.mts⟩.')[0]! },
    { h2: 'Перед коммитом', p: rich('⟨npm run typecheck⟩ и ⟨npm test⟩; снимки смотреть глазами, а не только проверками сценария.')[0]! },
  ], { mark: 'старт' }),
  P('envs-draft', 'Среды и синк', 'project', 'сегодня', [
    { p: rich('Черновик агента: проект опознаётся по git remote, сессия живёт в worktree со снапшотом в конце хода, переезд — одним действием.')[0]! },
  ], { mark: 'черновик', draft: true }),
  P('release', 'Как отпускать релиз', 'common', '05.12', [
    { p: rich('Версия — в ⟨apps/desktop/package.json⟩ и в lock; тег ⟨vX.Y.Z⟩ запускает сборку win и mac, публикация — отдельным шагом.')[0]! },
    { h2: 'Слежение', p: rich('⟨python3 scripts/relwatch.py vX.Y.Z 25 <sha⟩⟩; упавший джоб — по аннотациям check-run.')[0]! },
  ], { mark: 'старт' }),
  P('servers', 'Что нельзя на серверах', 'common', '01.12', [
    { ul: [rich('ничего не ставить руками — только через продукт: установщик и автообновление;')[0]!, rich('не перезапускать и не убивать прод-supervisor — перезапускает владелец из приложения;')[0]!, rich('не печатать секреты; host key — только после сверки отпечатка с владельцем.')[0]!] },
  ]),
];

/** Предложение агента — черновик раздела в базе знаний; `final` — текст раздела после «Записать». */
export const KB_DRAFT = { pageId: 'envs-draft', title: 'Среды и синк', final: 'Проект опознаётся по git remote, сессия живёт в worktree со снапшотом в конце хода, переезд — одним действием.' };

/** Дерево базы знаний после решения по черновику: «открыто» — как есть; «записан» — черновик стал страницей; «отклонён» — его нет. */
export const kbPagesAfter = (d: 'open' | 'accepted' | 'declined'): KbPage[] =>
  KB_PAGES.flatMap((p): KbPage[] => {
    if (!p.draft) return [p];
    if (d === 'declined') return [];
    if (d === 'accepted') return [{ ...p, draft: false, mark: undefined, updated: 'сегодня', body: [{ p: rich(KB_DRAFT.final)[0]! }] }];
    return [p];
  });

/* ───── поиск ───── */
const D = (kind: SearchDoc['kind'], title: string, text: string, snippet: string, meta: string, env: SearchDoc['env']): SearchDoc =>
  ({ kind, title, text, snippet: rich(snippet)[0]!, meta, env });

export const SEARCH_DOCS: SearchDoc[] = [
  D('session', 'редизайн клиента', 'клиент читает usedPercentage SDK отдаёт percentage RightRail тест зелёный контекст в статусе берётся из message.usage',
    '…клиент читает ⟨usedPercentage⟩, а SDK отдаёт ⟨percentage⟩ — поправил в RightRail.tsx, тест зелёный; контекст в статусе — из message.usage…', 'VPS · 2 мин · Claude', 'vps'),
  D('session', 'порты и проброс', 'контекст в статусе берётся из message.usage для подписки доля недельного лимита',
    '…⟨контекст⟩ в ⟨статусе⟩ берётся из message.usage, для подписки — доля недельного лимита…', 'VPS · 1 ч · Claude', 'vps'),
  D('session', 'документация v2', 'в статусе одно контекст лимиты и цена хода теплота только в настройках',
    '…в ⟨статусе⟩ одно: ⟨контекст⟩, лимиты и цена хода; теплота — только в настройках…', 'Здесь · 20 мин · Claude', 'here'),
  D('session', 'протокол v2', 'уровень 2 в hello seq истина догон из журнала или снапшот подписки батч дельт', '…уровень 2 в ⟨hello⟩, ⟨seq⟩ — истина, догон из журнала или снапшота…', 'VPS · вчера · Claude', 'vps'),
  D('task', 'Показывать контекст кольцом в композере', 'задача в работе Кеплер правая колонка карточек контекст кольцо композер в статусе',
    'Задача · в работе · Кеплер · «правая колонка карточек»', 'VPS', 'vps'),
  D('task', 'Статус: шкала контекста и лимитов', 'задача принято в статусе шкала контекста лимитов',
    'Задача · принято 08.12', 'VPS', 'vps'),
  D('kb', 'Как устроен клиент', 'message.usage percentage totalTokens maxTokens контекст в статусе цена ход',
    '…через ⟨message.usage⟩ приходят percentage, totalTokens и maxTokens; ⟨контекст⟩ в ⟨статусе⟩…', 'perimeter · обновлена 14:03', 'here'),
  D('kb', 'Правки и снимки стенда', 'стенд снимки глазами typecheck npm test прод-порт',
    '…стенд никогда не подключается к прод-порту ⟨8790⟩; снимки — ⟨ui-shot.ts⟩…', 'perimeter · обновлена 10.12', 'here'),
];

/* ───── настройки ───── */
export const DEFAULT_SETTINGS: Settings = {
  themeMode: 'dark', glass: true, wall: 'wall',
  newSessionAccount: 'Claude · подписка · sonnet', effort: 'mid', autoCheck: 'claude', checkModel: 'haiku',
  idleMinutes: '30 минут', heavyMb: '400 МБ', keepWaiting: true,
  conserve: true, compress: true, autodelete: false,
  teamHub: false,
  launchAtLogin: false, updates: 'auto', language: 'ru', sounds: true,
  notifyTurn: true, notifyPermission: true, notifyOnlyAway: true,
  layerMain: 'AGENTS.md', layerConfirm: true, layerSync: true,
  voiceModel: 'Whisper large-v3 · 2,4 ГБ', voiceLang: 'Авто · русский и английский', voiceLocalOnly: true, voiceKey: '⌥ Option', voiceMessages: 'off',
};

export type SectionId = 'general' | 'appearance' | 'accounts' | 'envs' | 'status' | 'voice' | 'archive' | 'access' | 'layer' | 'projects' | 'agents' | 'mcp' | 'keys';
export const SECTIONS: Array<{ id: SectionId; icon: string; name: string; sub: string }> = [
  { id: 'general', icon: 'set', name: 'Общие', sub: '' },
  { id: 'appearance', icon: 'sun', name: 'Внешний вид', sub: 'Тема, стекло и палитра — на этом устройстве' },
  { id: 'accounts', icon: 'bot', name: 'Аккаунты и модели', sub: 'Кто отвечает, по какой цене и что по умолчанию' },
  { id: 'envs', icon: 'env', name: 'Среды и синхронизация', sub: 'Где идут сессии и что между ними ездит само' },
  { id: 'status', icon: 'act', name: 'Статус', sub: 'Живые процессы, память и подгрузки по всем средам · обновляется раз в 5 с' },
  { id: 'voice', icon: 'mic', name: 'Голос', sub: 'Диктовка и голосовые сообщения: чем распознаётся речь и где живут записи' },
  { id: 'archive', icon: 'box', name: 'Архив и хранение', sub: 'Что происходит с лентами, когда сессия остывает' },
  { id: 'access', icon: 'shield', name: 'Доступ', sub: 'Кто и как входит: домен, второй вход, устройства' },
  { id: 'layer', icon: 'git', name: 'Слой проекта', sub: 'Правила и команды проекта, которые едут между средами с git' },
  // проекты — только живой режим (хаб отдаёт cmd:project.*; кадра макета нет): в подставном разделе нет
  { id: 'projects', icon: 'folder', name: 'Проекты', sub: 'Папки на сервере, где идут сессии · хранилище и дефолты' },
  // субагенты (ЭП-2) — только живой режим и когда хост объявил делегирование (возможность `delegate` в ack)
  { id: 'agents', icon: 'bot', name: 'Субагенты', sub: 'Делегирование: аккаунт и режим воркера по умолчанию' },
  // MCP (ЭП-5) — только живой режим и когда хост объявил возможность `mcp` (cmd:mcp.* исполняет хост)
  { id: 'mcp', icon: 'api', name: 'MCP', sub: 'Серверы аккаунтов: кто что видит из инструментов · ключи остаются на сервере' },
  // «Ключи GitHub» (Н3) — только живой режим и когда сервер объявил возможность `keys` (cmd:keys.* исполняет бета или хост v2)
  { id: 'keys', icon: 'key', name: 'Ключи GitHub', sub: 'Открытые SSH-ключи пользователя службы: что взять с сервера для git@github.com' },
];

/* ───── среды, доступ, архив, статус ───── */
export interface EnvCard { env: 'here' | 'vps'; title: string; status: string; ok: boolean; lines: Array<{ text: string; code?: boolean; warn?: boolean }>; actions: string[] }
export const ENVS: EnvCard[] = [
  { env: 'here', title: 'Здесь · ноутбук', status: 'на связи', ok: true, lines: [{ text: 'Perimeter 0.4.0 · вход по ключу этого устройства' }], actions: ['Сессии здесь', 'Настройки среды'] },
  { env: 'vps', title: 'VPS · velohost', status: 'на связи', ok: true, lines: [{ text: 'perimeter.pp.yan.dev · Perimeter 0.4.0', code: true }, { text: '«Делой»: нет доступа к репозиторию', warn: true }], actions: ['Сессии на VPS', 'Настройки среды'] },
];

export const ENV_PROJECTS = [
  { name: 'perimeter', remote: 'revealyan/perimeter', here: '~/projects/perimeter', vps: '/home/yan/projects/perimeter', snap: 'ok' as const },
  { name: 'Делой', remote: 'yan/deloy', here: null, vps: '/opt/deloy', snap: 'warn' as const },
  { name: 'конвейер', remote: null, here: '~/конвейер', vps: null, snap: 'none' as const },
];

export const ACCOUNT_ROWS: Array<{ icon: string; name: string; note: string; bars: Array<[string, string, number, boolean]> }> = [
  { icon: 'bot', name: 'Claude · подписка', note: 'Pro · sonnet по умолчанию · на VPS и здесь', bars: [['неделя', '81%', 81, true], ['5 часов', '38%', 38, false]] },
  { icon: 'bot', name: 'Codex · рабочий', note: 'ChatGPT Plus · через шов харнесов', bars: [['неделя', '42%', 42, false]] },
];
export const API_KEY_ROW = { name: 'z.ai · ключ API', masked: '•••• •••• 7f2a', note: 'шлюз z.ai · 12,4 $ за месяц' };

export const DEVICES = [
  { name: 'Этот ноутбук', seen: 'Здесь · VPS', rights: 'Администратор', last: 'сейчас', action: 'этот ключ' as const },
  { name: 'Телефон · PWA', seen: 'VPS', rights: 'Разрешение и запись', last: '2 ч', action: 'Отозвать' as const },
  { name: 'Планшет · PWA', seen: 'VPS', rights: 'Чтение', last: '3 дн', action: 'Отозвать' as const },
];

export const ARCHIVE_ROWS: Array<{ name: string; note: string; bar?: [string, string, number]; ok?: string }> = [
  { name: 'Ленты', note: '2,1 ГБ · 13 живых и остывших', bar: ['', 'из 40 ГБ', 5] },
  { name: 'Транскрипты', note: '130 МБ · остаются у харнеса', bar: ['', 'из 40 ГБ', 1] },
  { name: 'Индекс поиска', note: '48 МБ · пересобирается из своих данных', ok: 'целый' },
];

export const STATUS_SESSIONS = [
  { name: 'редизайн клиента', env: 'VPS', state: 'живой · ход', mem: '612 МБ' },
  { name: 'стенд ленты', env: 'VPS', state: 'живой · ждёт субагента', mem: '1,6 ГБ' },
  { name: 'codex: чистка', env: 'Здесь', state: 'подгружается', mem: '96 МБ' },
  { name: 'протокол v2', env: 'VPS', state: 'остывшая', mem: '—' },
];

export const ACCESS_ROWS = [
  { icon: 'globe', name: 'perimeter.pp.yan.dev', note: 'свой домен · TLS от установщика · продлевается сам', state: 'на месте', ok: true },
  { icon: 'shield', name: 'Второй вход «без домена»', note: 'Tailscale Funnel — публичный HTTPS без открытия портов', state: 'выключен', ok: false },
];
