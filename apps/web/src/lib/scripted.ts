// Подставной агент: по реплике человека выбирается сценарий — что «нашёл», что правит и какую команду просит
// разрешить. Так лента живёт без supervisor'а; с настоящим движком эти же типы приходят из протокола.
import type { DiffLine, FeedItem, FeedPermission, FeedStep, FeedSteps, InlinePart } from '../data/types';
import { DIFF } from '../data/sessions';
import { rich } from './rich';

export interface Scenario {
  key: 'build' | 'tests' | 'stand' | 'docs' | 'plain';
  think: string;
  search: FeedStep;
  edit?: FeedStep;
  command?: { cmd: string; why: string };
  found: string;
  done: string;
  refused: string;
}

const TEST_DIFF: DiffLine[] = [
  { a: '163', b: '163', sign: ' ', tokens: [['    '], ['it('], ['"сигнал снаружи"'], [')']] },
  { a: '169', b: null, sign: '−', kind: 'del', tokens: [['    '], ['expect(await rpc.exited).toMatchObject({ code: '], ['null'], [', signal: '], ["'SIGKILL'"], [' });']] },
  { a: null, b: '169', sign: '+', kind: 'add', tokens: [['    '], ['expect(await rpc.exited).toMatchObject({ '], ['...KILLED'], [', reason: '], ["'exit'"], [' });']] },
];

const SCENARIOS: Scenario[] = [
  {
    key: 'build', think: 'Размышление · 8 с',
    search: { tool: 'Поиск', target: 'apps/desktop/renderer/src/**/*.tsx', res: [['61 файл']] },
    edit: { tool: 'Правка', target: '…/src/components/RightRail.tsx', res: [['+6', 'add'], [' '], ['−2', 'del']], diff: DIFF },
    command: { cmd: 'rm -rf apps/desktop/dist-renderer && npm run build -w @perimeter/desktop', why: 'Удалить старую сборку и собрать клиент заново' },
    found: 'Нашёл причину: клиент читает ⟨usedPercentage⟩, а SDK отдаёт ⟨percentage⟩. Разбор поправил в ⟨RightRail.tsx⟩, тест зелёный — 14 из 14.',
    done: 'Клиент пересобран: ⟨dist-renderer⟩ обновлён, установщик собрался за 2 мин 10 с. В релиз уйдёт со следующим тегом.',
    refused: 'Хорошо, сборку не трогаю. Скажи, если передумаешь, — команда остаётся в карточке выше.',
  },
  {
    key: 'tests', think: 'Размышление · 6 с',
    search: { tool: 'Поиск', target: 'packages/*/src/**/*.spec.ts', res: [['137 файлов']] },
    edit: { tool: 'Правка', target: '…/harness/rpc.spec.ts', res: [['+3', 'add'], [' '], ['−1', 'del']], diff: TEST_DIFF },
    command: { cmd: 'npm test', why: 'Прогнать весь набор после правки' },
    found: 'Тест ждал сигнал у убитого процесса, а на Windows процесс кончается кодом. Ожидание стало платформо-зависимым.',
    done: 'Прогнал: 1260 тестов в 137 файлах, зелёные. Typecheck чистый.',
    refused: 'Понял, не запускаю. Правка на месте — тесты можно прогнать в любой момент.',
  },
  {
    key: 'stand', think: 'Размышление · 4 с',
    search: { tool: 'Поиск', target: 'packages/supervisor/scripts/ui-shot.ts', res: [['1 файл']] },
    command: { cmd: 'npx tsx packages/supervisor/scripts/ui-shot.ts http://127.0.0.1:5174/ - shot.png 1440 900', why: 'Снять снимок стенда пульта' },
    found: 'Стенд пульта поднят на ⟨5174⟩. Сниму главное окно в тьме и свете и сверю с кадрами макета.',
    done: 'Два снимка готовы: расхождение с макетом 0,03 % — только светофоры окна и дуга кольца.',
    refused: 'Не снимаю. Скажи, когда стенд будет готов, — снимок одна команда.',
  },
  {
    key: 'docs', think: 'Размышление · 5 с',
    search: { tool: 'Поиск', target: 'docs/backlog.md', res: [['свежий']] },
    found: 'Заношу в ⟨docs/backlog.md⟩: что сделано, чем проверено и что дальше. В журнале — строка с датой и причиной.',
    done: '',
    refused: '',
  },
  {
    key: 'plain', think: 'Размышление · 3 с',
    search: { tool: 'Поиск', target: 'README.md', res: [['1 файл']] },
    found: 'Принял. Разбираюсь, что именно нужно: начну с ⟨README⟩ проекта и открытых задач — и вернусь с планом.',
    done: '',
    refused: '',
  },
];

const RULES: Array<[RegExp, Scenario['key']]> = [
  [/собер|пересобер|build|сборк|установщик/, 'build'],
  [/тест|test|spec|спек/, 'tests'],
  [/сним|стенд|скрин|shot|картин/, 'stand'],
  [/докум|backlog|журнал|решен|запиш/, 'docs'],
];

export function scenarioFor(text: string): Scenario {
  const t = text.toLowerCase();
  const key = RULES.find(([re]) => re.test(t))?.[1] ?? 'plain';
  return SCENARIOS.find((s) => s.key === key)!;
}

/** Карточка шагов по стадии: поиск → правка → (после разрешения) команда. */
export function stepsOf(s: Scenario, stage: 'search' | 'edit' | 'done'): FeedSteps {
  const steps: FeedStep[] = [s.search];
  if (stage !== 'search' && s.edit) steps.push(s.edit);
  if (stage === 'done' && s.command) steps.push({ tool: 'Команда', target: s.command.cmd.length > 46 ? `${s.command.cmd.slice(0, 45)}…` : s.command.cmd, res: [['ok · 6 с']] });
  const added = stage === 'search' ? 0 : 12;
  const removed = stage === 'search' ? 0 : 4;
  return { kind: 'steps', title: `${steps.length} шаг${steps.length === 1 ? '' : 'а'}`, meta: `· ${stage === 'search' ? '4 с' : '12 с'} · ${steps.length > 1 ? '2 файла' : '1 файл'}`, added, removed, steps };
}

/* ───── записи ленты ─────
 * Всё, что подставной агент и человек кладут в ленту, собирается здесь — и проверяется тестом на форму:
 * запись текста несёт абзацы, абзац — массив частей (10.12: «размышление» попало в ленту строкой вместо
 * абзаца, Rich упал на parts.map — и React снял всё дерево до белого листа). */
export const youItem = (text: string): FeedItem => ({ kind: 'you', paragraphs: [rich(text)[0] ?? []] });
export const thinkItem = (sc: Scenario): FeedItem => ({ kind: 'think', paragraphs: [[sc.think]] });
export const agentItem = (parts: InlinePart[], typing: boolean): FeedItem => ({ kind: 'agent', paragraphs: [parts], typing });

/** Первые n знаков абзаца (пилюля кода — за один); так агент «печатает» по несколько знаков за тик. */
export function take(parts: InlinePart[], n: number): InlinePart[] {
  const out: InlinePart[] = [];
  let left = n;
  for (const p of parts) {
    if (left <= 0) break;
    if (typeof p === 'string') { out.push(p.slice(0, left)); left -= p.length; }
    else { out.push(p); left -= 1; }
  }
  return out;
}
export const lengthOf = (parts: InlinePart[]): number => parts.reduce((n, p) => n + (typeof p === 'string' ? p.length : 1), 0);
/* ───── ход по часам ─────
 * Ход агента — чистая функция: список долей «через сколько мс после реплики» и «что сделать с лентой».
 * Пульт только ставит таймеры; тест прогоняет доли без часов и смотрит ленту на каждом шаге.
 * Ход помечает свои записи и меняет только их: реплика, отправленная, пока агент печатает, остаётся на месте,
 * а команда из карточки разрешения попадает в карточку шагов своего хода, не соседнего. */
export interface Beat {
  at: number;
  feed: (feed: FeedItem[]) => FeedItem[];
}

const TYPE_AT = 3900, FIRST_TICK = 260, TICK_MS = 22, TICK_CHARS = 3;

/** Метка хода: свои записи узнаются по экземпляру. */
class TurnTag {
  private mine = new WeakSet<object>();
  mark<T extends FeedItem>(x: T): T { this.mine.add(x); return x; }
  /** Заменить в ленте свою запись на новую (тоже свою). */
  swap(make: () => FeedItem): (feed: FeedItem[]) => FeedItem[] {
    return (f) => f.map((x) => (this.mine.has(x) ? this.mark(make()) : x));
  }
  steps(feed: FeedItem[]): Extract<FeedItem, { kind: 'steps' }> | undefined {
    return feed.find((x): x is Extract<FeedItem, { kind: 'steps' }> => this.mine.has(x) && x.kind === 'steps');
  }
}
/** Какому ходу принадлежит карточка разрешения — по экземпляру записи. */
const owner = new WeakMap<FeedPermission, TurnTag>();

export const permissionItem = (sc: Scenario, at: number, tag?: TurnTag): FeedPermission | null => {
  if (!sc.command) return null;
  const item: FeedPermission = { kind: 'permission', title: 'Разрешить команду?', tag: 'Bash', when: '', command: sc.command.cmd, why: sc.command.why, at, scenario: sc.done ? sc.key as NonNullable<FeedPermission['scenario']> : undefined };
  if (tag) owner.set(item, tag);
  return item;
};

/** Фраза печатается по TICK_CHARS знаков за тик (своя метка — не задевает карточку шагов); по концу — продолжение. */
function typing(text: string, at: number, done?: (feed: FeedItem[]) => FeedItem[]): Beat[] {
  const tag = new TurnTag();
  const full = rich(text)[0] ?? [];
  const ticks = Math.max(1, Math.ceil(lengthOf(full) / TICK_CHARS));
  const beats: Beat[] = [{ at, feed: (f) => [...f, tag.mark(agentItem([], true))] }];
  for (let k = 1; k <= ticks; k++) {
    const last = k === ticks;
    beats.push({ at: at + FIRST_TICK + (k - 1) * TICK_MS, feed: tag.swap(() => agentItem(take(full, k * TICK_CHARS), !last)) });
  }
  if (done) beats.push({ at: at + FIRST_TICK + ticks * TICK_MS, feed: done });
  return beats;
}

/** Ход после реплики: размышление → шаги (поиск, правка) → найденное → карточка разрешения, если есть команда. */
export function turn(text: string): Beat[] {
  const sc = scenarioFor(text);
  const flow = new TurnTag();
  return [
    { at: 0, feed: (f) => [...f, flow.mark(thinkItem(sc))] },
    { at: 1300, feed: flow.swap(() => stepsOf(sc, 'search')) },
    { at: 2800, feed: flow.swap(() => stepsOf(sc, 'edit')) },
    ...typing(sc.found, TYPE_AT, sc.command ? (f) => [...f, permissionItem(sc, Date.now(), flow)!] : undefined),
  ];
}
/** Ход после ответа на разрешение: отказ — агент соглашается; разрешение — команда шагом в карточку своего хода и итог. */
export function permissionTurn(item: FeedPermission, answer: 'allow' | 'deny'): Beat[] {
  const sc = SCENARIOS.find((s) => s.key === item.scenario);
  if (!sc) return [];
  return answer === 'deny'
    ? typing(sc.refused, 500)
    : [{ at: 0, feed: (f) => appendCommand(f, item.command, owner.get(item)?.steps(f)) }, ...typing(sc.done, 900)];
}

/** Номер последней карточки шагов в ленте; −1 — её нет. */
export function lastSteps(feed: FeedItem[]): number {
  for (let i = feed.length - 1; i >= 0; i--) if (feed[i]!.kind === 'steps') return i;
  return -1;
}
/** Команда в строке шага — до 46 знаков. */
export const short = (cmd: string): string => (cmd.length > 46 ? `${cmd.slice(0, 45)}…` : cmd);

/** Разрешённая команда дописывается шагом в карточку шагов — указанную (`card`) или последнюю; карточки не было — лента не меняется. */
export function appendCommand(feed: FeedItem[], command: string, card?: Extract<FeedItem, { kind: 'steps' }>): FeedItem[] {
  const at = card ? feed.indexOf(card) : lastSteps(feed);
  const cur = at < 0 ? undefined : feed[at];
  if (!cur || cur.kind !== 'steps') return feed;
  const next = feed.slice();
  next[at] = { ...cur, steps: [...cur.steps, { tool: 'Команда', target: short(command), res: [['ok · 6 с']] }] };
  return next;
}

/** Прогнать доли подряд (тест и стенд: лента в конце хода). */
export function play(feed: FeedItem[], beats: Beat[]): FeedItem[] {
  return [...beats].sort((a, b) => a.at - b.at).reduce((f, b) => b.feed(f), feed);
}
