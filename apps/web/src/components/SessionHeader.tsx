// Шапка сессии: название, проект, статус, справа — режим доступа, колонка карточек, «развернуть».
import type { ReactNode } from 'react';
import { cx } from '../lib/cx';
import { Icon } from './Icon';

interface SessionHeaderProps {
  title: string;
  project: string;
  running: boolean;
  status?: ReactNode;
  cards: boolean;
  onToggleCards: () => void;
}

export function SessionHeader({ title, project, running, status, cards, onToggleCards }: SessionHeaderProps) {
  return (
    <header className="mhead">
      <span className="ttl">{title}</span>
      <button type="button" className="pick">{project} <Icon n="d" s /></button>
      {running && <span className="st"><i className="dot"></i>{status ?? 'работает'}</span>}
      <span className="sp"></span>
      <button type="button" className="gbtn lite">Normal <Icon n="d" /></button>
      <button type="button" className={cx('gbtn ic', cards && 'on')} title="Колонка карточек" aria-label="Колонка карточек" aria-pressed={cards} onClick={onToggleCards}>
        <Icon n="panel" />
      </button>
      <button type="button" className="gbtn ic" title="Развернуть" aria-label="Развернуть"><Icon n="max" /></button>
    </header>
  );
}
