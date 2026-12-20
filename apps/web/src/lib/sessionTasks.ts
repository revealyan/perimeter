// План сессии из ленты (этап 3, Э3-7b) — как список задач в Claude Code Desktop. Копия логики беты
// (apps/desktop/renderer/src/lib/feedModel.ts · extractPlan), адаптированная к записям пульта: элементы tool хаба
// свёрнуты toConsoleItems в карточки шагов, сырой вызов (имя инструмента, ввод, результат — превью с провода) лежит
// в step.call. Два набора инструментов:
// - TodoWrite (старые модели): каждый вызов — весь список целиком (input.todos: content/status/activeForm);
// - TaskCreate/TaskUpdate/TaskList (с 23.11 у всех моделей — инструменты хост включает в allowedTools): задачи по
//   одной — создание (id — из результата), правка статуса/текста по taskId, «deleted» — убрать; TaskList — снимок.
// Вызовы проигрываются по порядку; последний снимок (TodoWrite/TaskList) заменяет накопленное. Чистая функция —
// карточка «Задачи» окна и «Ещё → Задачи» телефона пересчитывают её, когда версия ленты изменилась.
import type { FeedItem } from '../data/types';

export type SessionTaskStatus = 'pending' | 'in_progress' | 'completed';
export interface SessionTask { id: string; subject: string; status: SessionTaskStatus; activeForm?: string }

export interface SessionPlan {
  /** задачи в порядке плана */
  tasks: SessionTask[];
  /** сделано */
  done: number;
  /** в работе */
  inProgress: number;
  /** всего */
  total: number;
  /** id элементов хаба, из которых составлен план (последний — последнее изменение) */
  itemIds: string[];
  /** вызовы TaskUpdate/TaskGet к задачам, которых в загруженной истории нет: план составлен раньше хвоста снапшота */
  orphaned: number;
}

export type TaskGroupKey = 'done' | 'doing' | 'next';
export const TASK_GROUPS: ReadonlyArray<[TaskGroupKey, string]> = [['done', 'Сделано'], ['doing', 'В работе'], ['next', 'Дальше']];

const asObj = (v: unknown): Record<string, unknown> | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const planStatus = (v: unknown): SessionTaskStatus => (v === 'completed' || v === 'in_progress' ? v : 'pending');
export const isTaskTool = (tool: string): boolean => tool === 'TaskCreate' || tool === 'TaskUpdate' || tool === 'TaskList' || tool === 'TodoWrite';

/** id созданной задачи: структурный результат ({ task: { id } }) или текст «Task #3 created…». */
export function taskIdOf(result: unknown): string | undefined {
  const id = asObj(asObj(result)?.['task'])?.['id'];
  if (typeof id === 'string' && id) return id;
  if (typeof id === 'number') return String(id);
  const text = typeof result === 'string' ? result : Array.isArray(result) ? result.map((b) => str(asObj(b)?.['text'])).join(' ') : '';
  return /#(\d+)/.exec(text)?.[1];
}

/** Вызовы инструментов задач в ленте — по порядку: [имя, ввод, результат, id элемента]. */
function taskCalls(feed: readonly FeedItem[]): Array<{ tool: string; input: Record<string, unknown>; result: unknown; itemId: string }> {
  const out: Array<{ tool: string; input: Record<string, unknown>; result: unknown; itemId: string }> = [];
  for (const item of feed) {
    if (item.kind !== 'steps') continue;
    for (const s of item.steps) {
      const c = s.call;
      if (!c || !isTaskTool(c.tool)) continue;
      // ввод ещё печатается (заготовка шага: input пуст) — вызов не готов
      if (c.input === undefined || c.input === null || asObj(c.input)?.['preparing'] === true) continue;
      out.push({ tool: c.tool, input: asObj(c.input) ?? {}, result: c.result, itemId: s.itemId ?? item.id ?? '' });
    }
  }
  return out;
}

/**
 * План сессии по записям ленты; null — инструментов задач в загруженной истории не было (агент план не составлял).
 * Пустой tasks при orphaned > 0 — задачи правились, но создавались раньше загруженной истории (подгрузить страницы).
 */
export function sessionPlan(feed: readonly FeedItem[]): SessionPlan | null {
  const calls = taskCalls(feed);
  if (calls.length === 0) return null;
  let list: Array<SessionTask & { key: string }> | null = null;
  let orphaned = 0;
  const itemIds: string[] = [];
  const find = (id: string) => list?.find((t) => t.key === id);
  for (const c of calls) {
    const { tool, input, result } = c;
    if (tool === 'TodoWrite') {
      const todos = input['todos'];
      if (!Array.isArray(todos)) continue;
      list = todos.map((t, i): SessionTask & { key: string } => {
        const o = asObj(t) ?? {};
        const active = str(o['activeForm']);
        return { key: `todo-${i}`, id: `todo-${i}`, subject: str(o['content']), status: planStatus(o['status']), ...(active ? { activeForm: active } : {}) };
      });
    } else if (tool === 'TaskCreate') {
      list ??= [];
      // id задачи — из результата; пока его нет (вызов идёт) — держим по id вызова
      const id = taskIdOf(result) ?? `call-${c.itemId}`;
      const active = str(input['activeForm']);
      if (!find(id)) list.push({ key: id, id, subject: str(input['subject']) || str(asObj(asObj(result)?.['task'])?.['subject']), status: 'pending', ...(active ? { activeForm: active } : {}) });
    } else if (tool === 'TaskUpdate') {
      const t = find(str(input['taskId']));
      if (!t || !list) { orphaned++; itemIds.push(c.itemId); continue; }
      const st = str(input['status']);
      if (st === 'deleted') list = list.filter((x) => x !== t);
      else {
        if (st) t.status = planStatus(st);
        if (str(input['subject'])) t.subject = str(input['subject']);
        if (str(input['activeForm'])) t.activeForm = str(input['activeForm']);
      }
    } else if (tool === 'TaskList') {
      const tasks = asObj(result)?.['tasks'];
      if (!Array.isArray(tasks)) continue;
      const prev = new Map((list ?? []).map((t): [string, SessionTask & { key: string }] => [t.key, t]));
      list = tasks.map((t): SessionTask & { key: string } => {
        const o = asObj(t) ?? {};
        const key = str(o['id']);
        const active = prev.get(key)?.activeForm;
        return { key, id: key, subject: str(o['subject']), status: planStatus(o['status']), ...(active ? { activeForm: active } : {}) };
      });
    }
    itemIds.push(c.itemId);
  }
  if (!list) return calls.length > 0 ? { tasks: [], done: 0, inProgress: 0, total: 0, itemIds, orphaned } : null;
  const tasks = list.map(({ key: _k, ...t }) => t);
  return {
    tasks,
    done: tasks.filter((t) => t.status === 'completed').length,
    inProgress: tasks.filter((t) => t.status === 'in_progress').length,
    total: tasks.length,
    itemIds,
    orphaned,
  };
}

/** Группы плана для карточки: сделано, в работе, дальше — в порядке плана внутри группы. */
export function taskGroups(plan: SessionPlan): Array<{ key: TaskGroupKey; title: string; tasks: SessionTask[] }> {
  return TASK_GROUPS.map(([key, title]) => ({
    key, title,
    tasks: plan.tasks.filter((t) => (key === 'done' ? t.status === 'completed' : key === 'doing' ? t.status === 'in_progress' : t.status === 'pending')),
  }));
}

/** «2 из 4» — прогресс плана; «0 из 0» не пишем. */
export function progressText(plan: SessionPlan): string {
  return plan.total > 0 ? `${plan.done} из ${plan.total}` : '';
}

/** Доля сделанного для полосы прогресса, 0…1. */
export function progressShare(plan: SessionPlan): number {
  return plan.total > 0 ? plan.done / plan.total : 0;
}
