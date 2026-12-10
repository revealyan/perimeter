// Подставной агент: сценарий по реплике, карточка шагов по стадии и целый ход — что и когда появляется в ленте.
import { describe, expect, it } from 'vitest';
import type { FeedItem, FeedPermission } from '../data/types';
import { FEED_AFTER_MOVE, SESSIONS, dataFor } from '../data/sessions';
import { plain, rich } from './rich';
import { appendCommand, lastSteps, lengthOf, permissionTurn, permissionItem, play, scenarioFor, short, stepsOf, take, turn, youItem, type Beat } from './scripted';

/** Всё, что Rich читает из записи текста: абзацы — массив, абзац — массив строк и пилюль. */
function renderable(feed: FeedItem[]): void {
  for (const x of feed) {
    if (x.kind !== 'you' && x.kind !== 'think' && x.kind !== 'agent') continue;
    expect(Array.isArray(x.paragraphs), `${x.kind}: абзацы — массив`).toBe(true);
    for (const p of x.paragraphs) {
      expect(Array.isArray(p), `${x.kind}: абзац — массив частей`).toBe(true);
      for (const part of p) expect(typeof part === 'string' || (typeof part === 'object' && typeof part.code === 'string')).toBe(true);
    }
  }
}

/** Лента после каждой доли — по порядку часов: на любом шаге дерево можно отрисовать. */
function walk(feed: FeedItem[], beats: Beat[]): FeedItem[] {
  let f = feed;
  renderable(f);
  for (const b of [...beats].sort((a, b2) => a.at - b2.at)) { f = b.feed(f); renderable(f); }
  return f;
}
const text = (f: FeedItem[]): string[] => f.flatMap((x) => (x.kind === 'you' || x.kind === 'agent' ? x.paragraphs.map((p) => p.map((q) => (typeof q === 'string' ? q : q.code)).join('')) : []));

describe('подставной агент', () => {
  it('сценарий по словам реплики; без совпадений — нейтральный', () => {
    expect(scenarioFor('Пересобери клиент').key).toBe('build');
    expect(scenarioFor('Прогони тесты').key).toBe('tests');
    expect(scenarioFor('Сними снимок стенда').key).toBe('stand');
    expect(scenarioFor('Занеси в backlog').key).toBe('docs');
    expect(scenarioFor('Привет').key).toBe('plain');
    expect(scenarioFor('Пересобери клиент').command?.cmd).toContain('npm run build');
    expect(scenarioFor('Привет').command).toBeUndefined();
  });
  it('шаги растут по стадии: поиск → правка → команда', () => {
    const sc = scenarioFor('Пересобери клиент');
    expect(stepsOf(sc, 'search').steps.map((s) => s.tool)).toEqual(['Поиск']);
    expect(stepsOf(sc, 'edit').steps.map((s) => s.tool)).toEqual(['Поиск', 'Правка']);
    expect(stepsOf(sc, 'done').steps.map((s) => s.tool)).toEqual(['Поиск', 'Правка', 'Команда']);
    expect(stepsOf(scenarioFor('Сними снимок'), 'edit').steps).toHaveLength(1);
  });
  it('ход: реплика → размышление → две карточки шагов → найденное (с пилюлями кода) → карточка разрешения', () => {
    const beats = turn('Пересобери клиент');
    const f = walk([youItem('Пересобери клиент')], beats);
    const sc = scenarioFor('Пересобери клиент');
    expect(f.map((x) => x.kind)).toEqual(['you', 'steps', 'agent', 'permission']);
    expect((f[0] as { paragraphs: unknown }).paragraphs).toEqual([['Пересобери клиент']]);
    const steps = f[1];
    expect(steps?.kind === 'steps' && steps.steps.map((s) => s.tool)).toEqual(['Поиск', 'Правка']);
    expect(text(f)[1]).toBe(sc.found.replaceAll('⟨', '').replaceAll('⟩', ''));
    expect(JSON.stringify(f[2])).toContain('{"code":"RightRail.tsx"}');
    const ask = f[3] as FeedPermission;
    expect(ask.command).toBe(sc.command?.cmd);
    expect(ask.scenario).toBe('build');
    // доли одной карточки шагов идут по местам, печатание начинается после второй
    expect(beats.map((b) => b.at).slice(0, 3)).toEqual([0, 1300, 2800]);
    expect(beats[3]?.at).toBe(3900);
    expect(beats.at(-1)?.at).toBeGreaterThan(3900);
  });
  it('ход без команды (документы, нейтральный) кончается ответом — карточки разрешения нет', () => {
    for (const q of ['Занеси в backlog', 'Привет']) {
      const f = walk([youItem(q)], turn(q));
      expect(f.map((x) => x.kind)).toEqual(['you', 'steps', 'agent']);
    }
  });
  it('разрешение: команда дописывается шагом в карточку, агент печатает итог', () => {
    // карточка из подставной ленты (без метки хода) — команда в последнюю карточку шагов
    const ask = permissionItem(scenarioFor('Прогони тесты'), 1)!;
    const f = walk([{ kind: 'you', paragraphs: [['Прогони тесты']] }, stepsOf(scenarioFor('Прогони тесты'), 'edit')], permissionTurn(ask, 'allow'));
    expect(f.map((x) => x.kind)).toEqual(['you', 'steps', 'agent']);
    expect(f[1]?.kind === 'steps' && f[1].steps.map((s) => s.tool)).toEqual(['Поиск', 'Правка', 'Команда']);
    expect(text(f)[1]).toBe('Прогнал: 1260 тестов в 137 файлах, зелёные. Typecheck чистый.');
  });
  it('отказ: агент соглашается и ничего не запускает; шага «Команда» в карточке нет', () => {
    const ask = permissionItem(scenarioFor('Пересобери клиент'), 1)!;
    const f = walk([{ kind: 'you', paragraphs: [['Пересобери клиент']] }, stepsOf(scenarioFor('Пересобери клиент'), 'edit')], permissionTurn(ask, 'deny'));
    expect(f.map((x) => x.kind)).toEqual(['you', 'steps', 'agent']);
    expect(f[1]?.kind === 'steps' && f[1].steps).toHaveLength(2);
    expect(text(f)[1]).toBe('Хорошо, сборку не трогаю. Скажи, если передумаешь, — команда остаётся в карточке выше.');
    // напечатанное полностью — без «печатает»: курсор гаснет
    expect(f[2]).toMatchObject({ kind: 'agent', typing: false });
  });
  it('реплика вдогонку, пока агент печатает: обе переписки целы, команда из первой карточки идёт в первую карточку шагов', () => {
    const one = turn('Пересобери клиент');
    const two = turn('Прогони тесты');
    // первая реплика прошла до печатания ответа — человек пишет вторую
    let f = play([youItem('Пересобери клиент')], one.filter((b) => b.at <= 2800));
    f = [...f, youItem('Прогони тесты')];
    // дальше доли обоих ходов по своим часам (второй стартовал на 2800 мс позже)
    const rest = [...one.filter((b) => b.at > 2800), ...two.map((b) => ({ ...b, at: b.at + 2800 }))];
    f = walk(f, rest);
    // по часам: вторая реплика и её шаги легли, пока первый агент собирался отвечать; ответы — друг за другом
    expect(f.map((x) => x.kind)).toEqual(['you', 'steps', 'you', 'steps', 'agent', 'permission', 'agent', 'permission']);
    expect(text(f)).toEqual(['Пересобери клиент', 'Прогони тесты', plain(rich(scenarioFor('Пересобери клиент').found)[0]!), plain(rich(scenarioFor('Прогони тесты').found)[0]!)]);
    const first = f[5] as FeedPermission;
    const second = f[7] as FeedPermission;
    expect([first.scenario, second.scenario]).toEqual(['build', 'tests']);
    // первую карточку разрешают: команда — в карточку шагов первого хода, не второго
    const after = play(f.filter((x) => x !== first), permissionTurn(first, 'allow'));
    expect(after[1]?.kind === 'steps' && after[1].steps.map((s) => s.tool)).toEqual(['Поиск', 'Правка', 'Команда']);
    expect(after[3]?.kind === 'steps' && after[3].steps.map((s) => s.tool)).toEqual(['Поиск', 'Правка']);
    expect(after.map((x) => x.kind)).toEqual(['you', 'steps', 'you', 'steps', 'agent', 'agent', 'permission', 'agent']);
  });
  it('разрешение без сценария — пустой ход; карточки шагов нет — команда не теряется молча, лента та же', () => {
    expect(permissionTurn({ kind: 'permission', title: '', tag: '', when: '', command: 'ls', why: '' }, 'allow')).toEqual([]);
    const feed: FeedItem[] = [{ kind: 'you', paragraphs: [['q']] }];
    expect(appendCommand(feed, 'ls')).toBe(feed);
    expect(lastSteps(feed)).toBe(-1);
    // указанная карточка — даже если она не последняя
    const a: FeedItem = { kind: 'steps', title: '', meta: '', added: 0, removed: 0, steps: [] };
    const b: FeedItem = { kind: 'steps', title: '', meta: '', added: 0, removed: 0, steps: [] };
    const out = appendCommand([a, b], 'ls', a);
    expect(out[0]).not.toBe(a);
    expect(out[1]).toBe(b);
  });
  it('печать по кускам: пилюля кода — за один знак, команда в строке шага — до 46 знаков', () => {
    const full = rich('абв ⟨RightRail.tsx⟩ где')[0]!;
    expect(lengthOf(full)).toBe(9);
    expect(take(full, 5)).toEqual(['абв ', { code: 'RightRail.tsx' }]);
    expect(take(full, 4)).toEqual(['абв ']);
    expect(take(full, 6)).toEqual(['абв ', { code: 'RightRail.tsx' }, ' ']);
    expect(take(full, 100)).toEqual(full);
    expect(short('a'.repeat(46))).toBe('a'.repeat(46));
    expect(short('a'.repeat(47))).toBe(`${'a'.repeat(45)}…`);
    expect(play([], []).length).toBe(0);
  });
  it('все подставные ленты — правильной формы: у каждой сессии из списка есть лента и колонка', () => {
    expect(new Set(SESSIONS.map((s) => s.id)).size, 'id сессий уникальны').toBe(SESSIONS.length);
    for (const s of SESSIONS) {
      const d = dataFor(s);
      renderable(d.feed);
      expect(d.cards.length, `${s.id}: карточки`).toBeGreaterThan(0);
      expect(new Set(d.cards.map((c) => c.id)).size, `${s.id}: id карточек уникальны`).toBe(d.cards.length);
    }
    renderable(FEED_AFTER_MOVE);
    // ждущая сессия открывается с карточкой разрешения; спокойная — без неё
    expect(SESSIONS.filter((s) => s.state === 'wait').map((s) => dataFor(s).feed.some((x) => x.kind === 'permission')).every(Boolean)).toBe(true);
    expect(SESSIONS.filter((s) => s.state === 'run').map((s) => dataFor(s).feed.some((x) => x.kind === 'permission')).every(Boolean)).toBe(false);
  });
});
