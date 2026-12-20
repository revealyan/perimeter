// Карточка «Задачи» на живых данных (этап 3, Э3-7b): план сессии — список задач агента, как в Claude Code Desktop
// (TaskCreate/TaskUpdate/TodoWrite в ленте), группы «Сделано · N» / «В работе» / «Дальше» с прогрессом «N из M».
// План — чистая функция над лентой (lib/sessionTasks.ts): карточка подписана на ленту открытой сессии (useFeed) и
// пересчитывает его, когда версия ленты изменилась. Снапшот даёт только хвост истории: правки задач в хвосте при
// отсутствии самих задач значат, что план составлен раньше — страницы подгружаются, пока задачи не найдутся; плана в
// загруженной истории нет — кнопка «загрузить раньше» (лента растёт — без нужды страницы не тянем).
// Телефон («Ещё → Задачи», Phone.tsx) — тот же план видом TasksPhoneView. Подставный режим — как раньше (Cards.tsx).
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { LiveSource } from '../data/live';
import { useConsole, useFeed } from '../app/Console';
import { progressShare, progressText, sessionPlan, taskGroups, type SessionPlan } from '../lib/sessionTasks';
import { cx } from '../lib/cx';
import { Icon } from './Icon';
import { CardBar, PanelNote } from './LiveCards';

/** Сколько страниц истории (по 200 элементов) пульт тянет за планом, старше хвоста снапшота. */
export const PLAN_OLDER_PAGES = 10;

export interface TasksViewModel {
  groups: Array<{ key: string; title: string; count: number; tasks: SessionPlan['tasks'] }>;
  /** «2 из 4»; пусто — задач нет */
  progress: string;
  /** доля сделанного, 0…1 */
  share: number;
  done: number;
  total: number;
}

/** Что показать: только непустые группы, в порядке «Сделано → В работе → Дальше». */
export function tasksViewModel(plan: SessionPlan): TasksViewModel {
  const groups = taskGroups(plan).filter((g) => g.tasks.length > 0).map((g) => ({ key: g.key, title: g.title, count: g.tasks.length, tasks: g.tasks }));
  return { groups, progress: progressText(plan), share: progressShare(plan), done: plan.done, total: plan.total };
}

export const TASKS_EMPTY_TEXT = 'Задач нет — агент ещё не составлял план';
export const TASKS_OLDER_TEXT = 'Правки задач есть, но сам план составлен раньше загруженной истории.';
export const TASKS_NONE_FOUND_TEXT = 'Правки задач есть, но самих задач в истории не нашлось.';

export type PlanState = 'empty' | 'older' | 'plan';
/** Какое состояние показывать для плана: задач нет / план старше истории / план. */
export function planState(plan: SessionPlan | null): PlanState {
  if (!plan) return 'empty';
  return plan.tasks.length === 0 ? (plan.orphaned > 0 ? 'older' : 'empty') : 'plan';
}

/** Строка задачи: значок статуса, тема (в работе — «что делаю», если агент дал activeForm), тема — в подсказке. */
function TaskLine({ task, phone = false }: { task: SessionPlan['tasks'][number]; phone?: boolean }): ReactNode {
  const st = task.status === 'completed' ? '✓' : task.status === 'in_progress' ? <i className="dot" /> : <i className="ringdot" />;
  const text = task.status === 'in_progress' && task.activeForm ? task.activeForm : task.subject;
  return (
    <div className={cx(phone ? 'pstep trow' : 'step trow', task.status)} data-task-id={task.id} title={task.subject}>
      <span className="st" aria-hidden="true">{st}</span>
      <span className="o">{text}</span>
      {task.status === 'in_progress' && <span className="res">в работе</span>}
    </div>
  );
}

/** Карточка «Задачи» окна: план и прогресс над списком, полоса, группы со счётчиком. */
export function TasksView({ plan, note }: { plan: SessionPlan | null; note?: ReactNode }): ReactNode {
  const state = planState(plan);
  if (!plan || state !== 'plan') {
    return (
      <div className="c-b" data-live="tasks" data-state={state}>
        <PanelNote status>{note ?? (state === 'older' ? TASKS_OLDER_TEXT : TASKS_EMPTY_TEXT)}</PanelNote>
      </div>
    );
  }
  const vm = tasksViewModel(plan);
  return (
    <div className="c-b tasks-card" data-live="tasks" data-state="plan" data-total={vm.total} data-done={vm.done} data-in-progress={plan.inProgress}>
      <CardBar>
        <Icon n="tasks" /><span className="lnk">План сессии</span><span className="n">{plan.inProgress > 0 ? `· в работе ${plan.inProgress}` : ''}</span>
      </CardBar>
      <div className="tbar" role="progressbar" aria-label="Прогресс плана" aria-valuemin={0} aria-valuemax={vm.total} aria-valuenow={vm.done}><i style={{ width: `${Math.round(vm.share * 100)}%` }}></i></div>
      {vm.groups.map((g) => (
        <div className="tgroup" key={g.key} data-group={g.key}>
          <div className="tg"><span>{g.title}</span><span className="n">{g.count}</span></div>
          {g.tasks.map((t) => <TaskLine key={t.id} task={t} />)}
        </div>
      ))}
    </div>
  );
}

/** Подзаголовок экрана «Задачи» телефона: чей план и сколько сделано. */
export function tasksSubtitle(plan: SessionPlan | null, name?: string): string {
  const whose = name ? ` «${name}»` : '';
  return plan && planState(plan) === 'plan' ? `План сессии${whose} · ${progressText(plan)}` : `План сессии${whose}`;
}

/** «Ещё → Задачи» телефона: тот же план в раскладке телефона — полоса прогресса и группы карточками (заголовок экрана — Phone.tsx). */
export function TasksPhoneView({ plan, note }: { plan: SessionPlan | null; note?: ReactNode }): ReactNode {
  const state = planState(plan);
  let body: ReactNode;
  if (!plan || state !== 'plan') body = <div className="dim" style={{ padding: '14px 16px' }} data-live="tasks" data-state={state}>{note ?? (state === 'older' ? TASKS_OLDER_TEXT : TASKS_EMPTY_TEXT)}</div>;
  else {
    const vm = tasksViewModel(plan);
    body = (
      <div data-live="tasks" data-state="plan" data-total={vm.total} data-done={vm.done}>
        <div className="tbar ptbar" role="progressbar" aria-label="Прогресс плана" aria-valuemin={0} aria-valuemax={vm.total} aria-valuenow={vm.done}><i style={{ width: `${Math.round(vm.share * 100)}%` }}></i></div>
        {vm.groups.map((g) => (
          <div className="psteps" key={g.key} data-group={g.key}>
            <div className="sh"><Icon n={g.key === 'done' ? 'check' : g.key === 'doing' ? 'act' : 'clock'} s />{g.title}<span className="r">{g.count}</span></div>
            {g.tasks.map((t) => <TaskLine key={t.id} task={t} phone />)}
          </div>
        ))}
      </div>
    );
  }
  return <div data-live="phone-tasks">{body}</div>;
}

/** История за планом: тянуть ли следующую страницу самому и каким словом объяснить состояние. */
export function olderDecision(plan: SessionPlan | null, hasOlder: boolean, ready: boolean, pages: number): { auto: boolean; note: string | null } {
  if (!ready) return { auto: false, note: 'Лента сессии ещё загружается…' };
  if (!plan) return { auto: false, note: hasOlder ? 'В загруженной истории плана нет.' : null };
  if (planState(plan) !== 'older') return { auto: false, note: null };
  if (hasOlder && pages < PLAN_OLDER_PAGES) return { auto: true, note: 'План составлен раньше загруженной истории — подгружаю…' };
  if (hasOlder) return { auto: false, note: 'План старше загруженной истории — загрузите историю в ленте («Раньше»).' };
  return { auto: false, note: TASKS_NONE_FOUND_TEXT };
}

/** План сессии по подписке на её ленту (окно и телефон): та же ссылка, пока версия ленты не изменилась. */
export function useSessionPlan(sid: string | null | undefined): SessionPlan | null {
  const feed = useFeed(sid ?? null);
  return useMemo(() => (sid === undefined || sid === null ? null : sessionPlan(feed)), [feed, sid]);
}

/** Живая карточка «Задачи»: план открытой сессии из ленты; при необходимости — страницы истории за планом. */
export function LiveTasksCard(): ReactNode {
  const c = useConsole();
  const source = c.live ? c.source : null;
  const sid = c.active?.id;
  const feed = useFeed(sid ?? null);
  const plan = useMemo(() => (sid === undefined ? null : sessionPlan(feed)), [feed, sid]);
  const ready = source !== null && sid !== undefined && source.isReady(sid);
  const hasOlder = source !== null && sid !== undefined && source.hasOlder(sid);
  // сколько страниц истории подтянули за планом и попросили ли это вручную — по сессии (смена сессии — с нуля)
  const [older, setOlder] = useState<{ sid: string | undefined; pages: number; manual: boolean }>({ sid: undefined, pages: 0, manual: false });
  const pages = older.sid === sid ? older.pages : 0;
  const manual = older.sid === sid && older.manual;
  const decision = useMemo(() => olderDecision(plan, hasOlder, ready, pages), [plan, hasOlder, ready, pages]);
  // страницы за планом: сам — когда правки задач видны, а задач нет; по кнопке — когда плана в загруженной истории нет
  const needAuto = decision.auto;
  const needManual = manual && !plan && hasOlder && ready && pages < PLAN_OLDER_PAGES;
  useEffect(() => {
    const src: LiveSource | null = source;
    if (!src || sid === undefined || (!needAuto && !needManual)) return;
    let alive = true;
    void src.loadOlder(sid).then(
      (n) => { if (alive) setOlder({ sid, pages: pages + 1, manual: n > 0 }); },
      () => { if (alive) setOlder({ sid, pages: pages + 1, manual: false }); },
    );
    return () => { alive = false; };
  }, [source, sid, needAuto, needManual, pages, feed.length]);
  if (sid === undefined) return <div className="c-b"><PanelNote status>Откройте сессию — план живёт в её ленте.</PanelNote></div>;
  let note: ReactNode = decision.note;
  if (!plan && hasOlder && ready && !manual && pages < PLAN_OLDER_PAGES) {
    note = <>В загруженной истории плана нет — <button type="button" className="lnkbtn" data-live="tasks-older" onClick={() => setOlder({ sid, pages, manual: true })}>загрузить раньше</button></>;
  }
  return <TasksView plan={plan} note={note} />;
}
