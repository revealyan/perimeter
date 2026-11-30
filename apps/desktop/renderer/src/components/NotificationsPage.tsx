// Уведомления страницей в рабочей области («Смесь», экран 06): журнал с рубриками «Все · Обновления · Связь ·
// Сессии» и действием на месте («Перезапустить», «Завести в проект»), а не счётчиком на колокольчике.
// Открыли страницу — всё прочитано (как раньше в панели колокольчика).
import { useEffect, useState } from 'react';
import { notifications, noteKind, type Note, type NoteKind } from '../notifications';
import { envLabel } from '../connections';
import { Icon, type IconName } from './Icon';
import { Button } from './ds/kit';
import { ago } from './labels';

type Filter = 'all' | NoteKind;
const FILTERS: Array<{ id: Filter; label: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'update', label: 'Обновления' },
  { id: 'link', label: 'Связь' },
  { id: 'session', label: 'Сессии' },
];
const KIND_ICON: Record<NoteKind, IconName> = { update: 'refresh', link: 'plug', session: 'sparkles', other: 'bell' };

export function NotificationsPage({ onClose }: { onClose: () => void }) {
  const [, tick] = useState(0);
  const [filter, setFilter] = useState<Filter>('all');
  useEffect(() => notifications.subscribe(() => tick((t) => t + 1)), []);
  useEffect(() => { const t = setTimeout(() => notifications.markAllRead(), 600); return () => clearTimeout(t); }, []);
  const unread = notifications.unread;
  const list = notifications.list.filter((n) => filter === 'all' || noteKind(n) === filter);
  return (
    <section className="spage" aria-label="Уведомления">
      <header className="spage-head">
        <h2>Уведомления</h2>
        {unread > 0 && <span className="ui-pill wait">{unread} {unread === 1 ? 'новое' : 'новых'}</span>}
        <span className="spacer" />
        {notifications.list.length > 0 && <Button variant="ghost" onClick={() => notifications.clear()}>Очистить</Button>}
        <Button variant="secondary" disabled={unread === 0} onClick={() => notifications.markAllRead()}>Прочитать все</Button>
        <kbd className="kbd-hint">Esc</kbd>
        <Button variant="ghost" onClick={onClose} aria-label="Закрыть уведомления" data-tip="Закрыть (Esc)"><Icon name="x" size={14} /></Button>
      </header>
      <nav className="spage-tabs" role="tablist">
        {FILTERS.map((f) => (
          <button key={f.id} type="button" role="tab" aria-selected={filter === f.id} className={`spage-tab ${filter === f.id ? 'on' : ''}`} onClick={() => setFilter(f.id)}>
            {f.label}
            {f.id !== 'all' && notifications.list.some((n) => noteKind(n) === f.id) && <span className="dim n">{notifications.list.filter((n) => noteKind(n) === f.id).length}</span>}
          </button>
        ))}
      </nav>
      <div className="spage-body">
        {list.length === 0 && <p className="dim note-empty">Пока ничего — сюда приходят обновления, обрывы связи, итоги переноса и прочее.</p>}
        <ul className="note-list">
          {list.map((n: Note) => (
            <li key={n.id} className={`note-row lvl-${n.level} ${n.read ? '' : 'unread'}`}>
              <span className="note-ico"><Icon name={KIND_ICON[noteKind(n)]} size={16} /></span>
              <div className="note-body">
                <div className="note-title">{n.env && <span className="dim">{envLabel(n.env)} · </span>}{n.title}</div>
                {n.text && <div className="dim note-text">{n.text}</div>}
              </div>
              <span className="dim note-when">{ago(n.at)}</span>
              {n.action
                ? <Button variant={n.read ? 'secondary' : 'primary'} onClick={() => { n.action!.run(); onClose(); }}>{n.action.label}</Button>
                : <button type="button" className="ui-btn ghost icon-only" aria-label="Убрать" data-tip="Убрать" onClick={() => notifications.remove(n.id)}><Icon name="x" size={14} /></button>}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
