// Задачи: доска проекта в четыре колонки; в карточке — исполнитель цветом, шаг и ссылка на сессию.
// «Отправить агенту» — кому, что получит агент и вводная: задача становится сессией.
import { useRef, useState } from 'react';
import type { SessionRow, Task } from '../data/types';
import { cx } from '../lib/cx';
import { useConsole } from '../app/Console';
import { Icon } from '../components/Icon';
import { Select } from '../components/primitives';
import { useDismiss } from '../components/Menu';
import { LiveEmpty } from '../components/LiveEmpty';
import { LIVE_EMPTY } from '../lib/liveUi';

const WHO: Array<[string, string, string, 'a' | 'b' | 'c']> = [
  ['opus', 'Claude · подписка · opus', 'Ферма', 'a'],
  ['sonnet', 'Claude · подписка · sonnet', 'Кеплер', 'b'],
  ['codex', 'Codex · рабочий', 'Кантор', 'c'],
];

/** Сессия задачи: заведённая по задаче — по идентификатору, подставная — по имени. */
const sessionOf = (task: Task, sessions: SessionRow[]): SessionRow | undefined =>
  sessions.find((x) => x.id === task.sessionId) ?? sessions.find((x) => x.name === task.session);

function TaskCard({ task, onSend }: { task: Task; onSend: (t: Task) => void }) {
  const c = useConsole();
  const s = sessionOf(task, c.sessions);
  return (
    <div className={cx('bcard', task.hi && 'hi')} onClick={() => onSend(task)}>
      <b>{task.title}</b>
      <div className="m">{task.agent && <span className={cx('ag', task.agent.color)}>{task.agent.name}</span>}<span>·</span>{task.step}</div>
      <div className="f">
        {s
          ? <button type="button" className="lnk" onClick={(e) => { e.stopPropagation(); c.go({ kind: 'session', id: s.id }); }}>{s.name}</button>
          : <span className="lnk">задача</span>}
        <span className="sp"></span><span>{task.time}</span>
      </div>
    </div>
  );
}

export function TasksPage() {
  const c = useConsole();
  // ?dialog=1 — диалог открыт (стенд и закладка)
  const [dialog, setDialog] = useState(() => new URLSearchParams(location.search).get('dialog') === '1');
  const [task, setTask] = useState<Task | null>(null);
  const [who, setWho] = useState('opus');
  const [text, setText] = useState('');
  const modal = useRef<HTMLDivElement>(null);
  useDismiss(modal, () => setDialog(false));
  if (c.live && c.tasks.length === 0) return <section className="page"><LiveEmpty title="Задачи" text={LIVE_EMPTY.tasks} /></section>;
  const first = c.tasks.find((col) => col.id === 'queue')?.tasks[0];
  // диалог по адресу (?dialog=1) открывается с первой задачей очереди
  const shown = task ?? first ?? null;
  const open = (t: Task | undefined): void => {
    setTask(t ?? first ?? null);
    setText(t ?? first ? 'Подними vite и api на стенде, сними два снимка и приложи к карточке' : '');
    setDialog(true);
  };
  const send = (): void => {
    const agent = WHO.find(([k]) => k === who) ?? WHO[0]!;
    if (task) c.assignTask(task.id, agent[2], agent[3], text);
    setTask(null);
    setDialog(false);
    c.showToast('Задача ушла агенту — станет сессией с вводной');
  };
  return (
    <>
      <section className="page" style={{ paddingBottom: 14 }}>
        <div className="pg-h">
          <div><h1>Задачи</h1><p><span className="pick" style={{ fontSize: 15 }}>perimeter <Icon n="d" s /></span></p></div>
          <div className="h-act">
            <button type="button" className="gbtn lite"><Icon n="filter" s />Мои</button>
            <button type="button" className="btn primary" onClick={() => open(undefined)}><Icon n="edit" s />Отправить агенту</button>
          </div>
        </div>
        <div className="chipsrow"><span className="tag">12 открытых</span><span className="tag">3 в работе</span><span className="tag">2 ждут приёмки</span></div>
        <div className="kanban">
          {c.tasks.map((col) => (
            <div className="bcol" key={col.id}>
              <div className="bh">{col.title}<span className="n">{col.tasks.length}</span></div>
              {col.tasks.map((t) => <TaskCard key={t.id} task={t} onSend={open} />)}
            </div>
          ))}
        </div>
      </section>
      {dialog && (
        <>
          <div className="scrim"></div>
          <div className="modal" role="dialog" aria-modal="true" aria-label="Отправить агенту" ref={modal}>
            <h2>Отправить агенту</h2>
            <p className="sub">Задача станет сессией с вводной; итог вернётся в карточку</p>
            <div className="fl">Кому</div>
            <Select icon="bot" value={who} options={WHO.map(([k, label]) => [k, label] as [string, string])} onChange={setWho} className="full" />
            <div className="fl">Что получит агент</div>
            <div className="gets">
              <div><Icon n="branch" />{'Ветка '}<code>main</code>{' '}<span className="dim">— свежий снапшот за 14:02</span></div>
              <div><Icon n="tasks" />{'Задача «'}{shown?.title ?? ''}{'»'}</div>
              <div><Icon n="kb" />{'База знаний проекта '}<span className="dim">— 12 страниц, 3 с пометкой «старт»</span></div>
            </div>
            <div className="fl">Вводная</div>
            <textarea className="tx" rows={2} value={text} onChange={(e) => setText(e.target.value)} aria-label="Вводная" />
            <div className="mf">
              <span className="dim" style={{ fontSize: 13 }}><Icon n="server" s /> Идёт на VPS · velohost</span>
              <span className="sp"></span>
              <button type="button" className="btn" onClick={() => setDialog(false)}>Отмена</button>
              <button type="button" className="btn primary" onClick={send}>Отправить</button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
