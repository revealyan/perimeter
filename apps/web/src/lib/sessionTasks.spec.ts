// План сессии из ленты (Э3-7b): золотые записи беты (feedModel.spec.ts · «панель „Задачи“») — через элементы tool хаба
// и toConsoleItems пульта (сырой вызов в step.call): последний TodoWrite, TaskCreate/TaskUpdate с id из результата,
// deleted убирает, идущий TaskCreate, снимок TaskList; группы «Сделано / В работе / Дальше», прогресс, план старше
// загруженной истории, плана нет — null.
import { describe, expect, it } from 'vitest';
import type { FeedItem as HubItem } from '@perimeter/protocol';
import { toConsoleItems } from '../data/live';
import type { FeedItem } from '../data/types';
import { progressShare, progressText, sessionPlan, TASK_GROUPS, taskIdOf, taskGroups } from './sessionTasks';

let n = 0;
const toolItem = (name: string, input: unknown, result?: unknown, status: 'running' | 'done' | 'error' = result === undefined ? 'running' : 'done', v = 1): HubItem =>
  ({ id: `t${++n}`, v, seq: n, ts: n * 1000, kind: 'tool', data: { callId: `c${n}`, tool: name, status, input, ...(result !== undefined ? { result } : {}) } }) as unknown as HubItem;
const steps = (feed: FeedItem[]): Array<Extract<FeedItem, { kind: 'steps' }>> => feed.filter((f): f is Extract<FeedItem, { kind: 'steps' }> => f.kind === 'steps');
/** Золотые записи беты (tool-use: name/input/result) → элементы хаба → записи пульта. */
const beta = (calls: Array<[string, unknown, unknown?]>): FeedItem[] => toConsoleItems(calls.map(([name, input, result]) => toolItem(name, input, result)));

describe('план сессии: золотые записи беты', () => {
  it('план — из последнего TodoWrite', () => {
    const feed = beta([
      ['TodoWrite', { todos: [{ content: 'старое', status: 'pending' }] }, {}],
      ['TodoWrite', { todos: [
        { content: 'Найти разбор', status: 'completed', activeForm: 'Ищу' },
        { content: 'Поправить', status: 'completed' },
        { content: 'Пересобрать', status: 'in_progress', activeForm: 'Пересобираю' },
        { content: 'Странный', status: 'weird' },
      ] }, {}],
    ]);
    const p = sessionPlan(feed)!;
    expect([p.total, p.done, p.inProgress]).toEqual([4, 2, 1]);
    expect(p.tasks[2]).toEqual({ id: 'todo-2', subject: 'Пересобрать', status: 'in_progress', activeForm: 'Пересобираю' });
    expect(p.tasks[3]!.status).toBe('pending');
    expect(p.itemIds).toEqual(['t1', 't2']);
    expect(p.orphaned).toBe(0);
  });

  it('список задач TaskCreate/TaskUpdate: id из результата, статусы и правки по taskId, deleted убирает', () => {
    const feed = beta([
      ['TaskCreate', { subject: 'Разобрать баг', description: '…', activeForm: 'Разбираю баг' }, { task: { id: '1', subject: 'Разобрать баг' } }],
      ['TaskCreate', { subject: 'Починить' }, 'Task #2 created successfully: Починить'],
      ['TaskCreate', { subject: 'Лишняя' }, { task: { id: '3', subject: 'Лишняя' } }],
      ['TaskUpdate', { taskId: '1', status: 'in_progress' }, { success: true, taskId: '1', updatedFields: ['status'] }],
      ['TaskUpdate', { taskId: '3', status: 'deleted' }, { success: true, taskId: '3', updatedFields: [] }],
      ['TaskUpdate', { taskId: '1', status: 'completed' }, { success: true, taskId: '1', updatedFields: ['status'] }],
      ['TaskUpdate', { taskId: '2', status: 'in_progress', subject: 'Починить разбор' }, { success: true, taskId: '2', updatedFields: ['status', 'subject'] }],
    ]);
    const p = sessionPlan(feed)!;
    expect(p.tasks).toEqual([
      { id: '1', subject: 'Разобрать баг', status: 'completed', activeForm: 'Разбираю баг' },
      { id: '2', subject: 'Починить разбор', status: 'in_progress' },
    ]);
    expect([p.done, p.inProgress, p.total]).toEqual([1, 1, 2]);
    expect(p.itemIds).toHaveLength(7);
    expect(progressText(p)).toBe('1 из 2');
    expect(progressShare(p)).toBe(0.5);
  });

  it('TaskCreate ещё идёт (без результата) — задача уже в списке; TaskList — снимок целиком', () => {
    const running = beta([['TaskCreate', { subject: 'Думаю' }]]);
    expect(sessionPlan(running)!.tasks).toEqual([{ id: `call-${(running[0] as { id: string }).id}`, subject: 'Думаю', status: 'pending' }]);
    const snap = sessionPlan(beta([
      ['TaskCreate', { subject: 'А', activeForm: 'Делаю А' }, { task: { id: '1', subject: 'А' } }],
      ['TaskList', {}, { tasks: [{ id: '1', subject: 'А', status: 'in_progress', blockedBy: [] }, { id: '2', subject: 'Б', status: 'pending', blockedBy: [] }] }],
    ]))!;
    expect(snap.tasks).toEqual([{ id: '1', subject: 'А', status: 'in_progress', activeForm: 'Делаю А' }, { id: '2', subject: 'Б', status: 'pending' }]);
    expect([snap.done, snap.inProgress, snap.total]).toEqual([0, 1, 2]);
    // когда результат создания пришёл (вторая версия элемента) — id задачи настоящий
    const grown = toConsoleItems([toolItem('TaskCreate', { subject: 'Думаю' }, { task: { id: '7', subject: 'Думаю' } }, 'done', 2)]);
    expect(sessionPlan(grown)!.tasks).toEqual([{ id: '7', subject: 'Думаю', status: 'pending' }]);
  });

  it('плана нет — null; id задачи — из структуры или текста результата', () => {
    expect(sessionPlan(beta([['Bash', { command: 'ls' }, { stdout: '' }]]))).toBeNull();
    expect(sessionPlan([])).toBeNull();
    expect(taskIdOf({ task: { id: 'abc' } })).toBe('abc');
    expect(taskIdOf({ task: { id: 12 } })).toBe('12');
    expect(taskIdOf('Task #3 created successfully: X')).toBe('3');
    expect(taskIdOf([{ type: 'text', text: 'Task #4 created' }])).toBe('4');
    expect(taskIdOf('nope')).toBeUndefined();
  });
});

describe('план сессии: записи пульта', () => {
  it('TaskCreate ×4 и TaskUpdate ×2 (две сделаны, одна в работе): группы «Сделано · 2», «В работе», «Дальше», прогресс «2 из 4»; текст между вызовами не мешает', () => {
    const items: HubItem[] = [
      { id: 'u1', v: 1, seq: 1, ts: 1, kind: 'user', data: { text: 'составь план', truncated: false, status: 'sent' } } as unknown as HubItem,
      { id: 'x1', v: 1, seq: 2, ts: 2, kind: 'text', data: { text: 'План такой.', truncated: false } } as unknown as HubItem,
      toolItem('TaskCreate', { subject: 'Найти причину', description: 'в RightRail', activeForm: 'Ищу причину' }, { task: { id: '1', subject: 'Найти причину' } }),
      { id: 'x2', v: 1, seq: 10, ts: 10, kind: 'text', data: { text: 'Дальше.', truncated: false } } as unknown as HubItem,
      toolItem('TaskCreate', { subject: 'Правка и тесты', activeForm: 'Правлю и гоню тесты' }, { task: { id: '2', subject: 'Правка и тесты' } }),
      toolItem('TaskCreate', { subject: 'Пересборка клиента', activeForm: 'Пересобираю клиент' }, { task: { id: '3', subject: 'Пересборка клиента' } }),
      toolItem('TaskCreate', { subject: 'Снимок стенда', activeForm: 'Делаю снимок' }, { task: { id: '4', subject: 'Снимок стенда' } }),
      toolItem('TaskUpdate', { taskId: '1', status: 'completed' }, { success: true, taskId: '1' }),
      toolItem('TaskUpdate', { taskId: '2', status: 'completed' }, { success: true, taskId: '2' }),
      toolItem('TaskUpdate', { taskId: '3', status: 'in_progress' }, { success: true, taskId: '3' }),
    ];
    const feed = toConsoleItems(items);
    expect(feed.map((f) => f.kind)).toEqual(['you', 'agent', 'steps', 'agent', 'steps']);
    const p = sessionPlan(feed)!;
    expect(p.tasks.map((t) => [t.id, t.subject, t.status])).toEqual([
      ['1', 'Найти причину', 'completed'], ['2', 'Правка и тесты', 'completed'], ['3', 'Пересборка клиента', 'in_progress'], ['4', 'Снимок стенда', 'pending'],
    ]);
    expect([p.done, p.inProgress, p.total]).toEqual([2, 1, 4]);
    expect(progressText(p)).toBe('2 из 4');
    expect(progressShare(p)).toBe(0.5);
    const groups = taskGroups(p);
    expect(groups.map((g) => [g.key, g.title, g.tasks.length])).toEqual([['done', 'Сделано', 2], ['doing', 'В работе', 1], ['next', 'Дальше', 1]]);
    expect(groups[1]!.tasks[0]).toEqual({ id: '3', subject: 'Пересборка клиента', status: 'in_progress', activeForm: 'Пересобираю клиент' });
    expect(TASK_GROUPS.map(([k]) => k)).toEqual(['done', 'doing', 'next']);
    expect(p.itemIds).toHaveLength(7);
    expect(p.itemIds.at(-1)).toBe(steps(feed).at(-1)!.steps.at(-1)!.itemId);
    // шаг в ленте: подпись, тема, итог словами (как в бете)
    const cards = steps(feed);
    expect(cards[0]!.steps[0]).toMatchObject({ tool: 'Задача', target: 'Найти причину', res: [['создана', 'dim']] });
    // вторая карточка: три создания и три правки (правка без темы — «#id», итог — новый статус)
    expect(cards[1]!.steps.map((s) => s.target)).toEqual(['Правка и тесты', 'Пересборка клиента', 'Снимок стенда', '#1', '#2', '#3']);
    expect(cards[1]!.steps[3]).toMatchObject({ tool: 'Задача', target: '#1', res: [['готово', 'ok']] });
    expect(cards[1]!.steps[4]).toMatchObject({ tool: 'Задача', target: '#2', res: [['готово', 'ok']] });
    expect(cards[1]!.steps[5]).toMatchObject({ tool: 'Задача', target: '#3', res: [['в работе', 'dim']] });
    // правка с темой — тема задачи; убрана — «убрана»
    expect(toConsoleItems([toolItem('TaskUpdate', { taskId: '9', status: 'deleted' }, { success: true }), toolItem('TaskUpdate', { taskId: '9', subject: 'Новое', status: 'pending' }, { success: true })])[0]).toMatchObject({ kind: 'steps', steps: [{ tool: 'Задача', target: '#9', res: [['убрана', 'dim']] }, { tool: 'Задача', target: 'Новое', res: [['обновлена', 'dim']] }] });
    expect(toConsoleItems([toolItem('TaskList', {}, { tasks: [{ id: '1' }, { id: '2' }, { id: '3' }] }), toolItem('TaskGet', { taskId: '2' }, { task: { id: '2' } })])[0]).toMatchObject({ kind: 'steps', steps: [{ tool: 'Задачи', target: 'список', res: [['3 задачи', 'dim']] }, { tool: 'Задача', target: '#2', res: [['прочитана', 'dim']] }] });
    // обновление по ходу: ещё правка — в работе → сделано
    const more = toConsoleItems([...items, toolItem('TaskUpdate', { taskId: '3', status: 'completed' }, { success: true, taskId: '3' })]);
    const p2 = sessionPlan(more)!;
    expect([p2.done, p2.inProgress, p2.total]).toEqual([3, 0, 4]);
    expect(progressText(p2)).toBe('3 из 4');
  });

  it('ввод ещё печатается (заготовка шага) — вызов не считается; правки задач, которых нет в истории — orphaned (план старше хвоста); пустой список после deleted', () => {
    const preparing = { id: 'p1', v: 0, seq: 1, ts: 0, kind: 'tool', data: { callId: 'p1', tool: 'TaskCreate', status: 'running', input: { preparing: true } } } as unknown as HubItem;
    expect(sessionPlan(toConsoleItems([preparing]))).toBeNull();
    // открытая старая сессия: хвост снапшота начинается с правок — создания раньше
    const tail = toConsoleItems([toolItem('TaskUpdate', { taskId: '1', status: 'completed' }, { success: true, taskId: '1' }), toolItem('TaskUpdate', { taskId: '2', status: 'in_progress' }, { success: true, taskId: '2' })]);
    const p = sessionPlan(tail)!;
    expect(p).toMatchObject({ tasks: [], done: 0, total: 0, orphaned: 2 });
    expect(progressText(p)).toBe('');
    expect(progressShare(p)).toBe(0);
    // страницы подгрузили — создания нашлись, правки применились
    const older = toConsoleItems([toolItem('TaskCreate', { subject: 'А' }, { task: { id: '1' } }), toolItem('TaskCreate', { subject: 'Б' }, { task: { id: '2' } }), toolItem('TaskUpdate', { taskId: '1', status: 'completed' }), toolItem('TaskUpdate', { taskId: '2', status: 'in_progress' })]);
    expect(sessionPlan(older)).toMatchObject({ orphaned: 0, done: 1, inProgress: 1, total: 2 });
    // всё убрано — план пустой задачи нулевые, но не null
    const gone = toConsoleItems([toolItem('TaskCreate', { subject: 'А' }, { task: { id: '1' } }), toolItem('TaskUpdate', { taskId: '1', status: 'deleted' })]);
    const g = sessionPlan(gone)!;
    expect(g).toMatchObject({ tasks: [], total: 0, orphaned: 0 });
    expect(progressText(g)).toBe('');
  });
});
