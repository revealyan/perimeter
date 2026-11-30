// Колокольчик в строке статуса: счётчик непрочитанного, свежее — коротко строкой рядом (несколько секунд, не поверх
// чата), по клику — страница уведомлений («Смесь»: журнал с рубриками и действиями на месте, не панель у колокольчика).
import { useEffect, useRef, useState } from 'react';
import { notifications, type Note } from '../notifications';
import { envLabel } from '../connections';
import { Icon } from './Icon';

/** Сколько секунд свежая запись видна строкой рядом с колокольчиком. */
const FLASH_MS = 6000;

export function NotificationBell({ onOpen }: { onOpen: () => void }) {
  const [, tick] = useState(0);
  const [flash, setFlash] = useState<Note | null>(null);
  const last = useRef<string | null>(notifications.list[0]?.id ?? null);
  useEffect(() => notifications.subscribe(() => {
    tick((t) => t + 1);
    const top = notifications.list[0];
    if (top && top.id !== last.current && !top.read) setFlash(top);
    last.current = top?.id ?? null;
  }), []);
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(null), FLASH_MS);
    return () => clearTimeout(t);
  }, [flash]);
  const unread = notifications.unread;
  const worst = notifications.list.filter((n) => !n.read).reduce<Note['level'] | null>((w, n) => (n.level === 'err' || w === 'err' ? 'err' : n.level === 'warn' || w === 'warn' ? 'warn' : n.level), null);
  return (
    <div className="nb">
      {flash && (
        <button type="button" className={`nb-flash lvl-${flash.level}`} onClick={onOpen} data-tip="Открыть уведомления">
          {flash.env && <b>{envLabel(flash.env)}: </b>}{flash.title}
        </button>
      )}
      <button type="button" className={`icon-btn sm nb-btn ${unread ? `has lvl-${worst ?? 'info'}` : ''}`} onClick={onOpen} data-tip="Уведомления" aria-label={`Уведомления${unread ? `: непрочитанных ${unread}` : ''}`}>
        <Icon name="bell" size={14} />
        {unread > 0 && <span className="nb-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
    </div>
  );
}
