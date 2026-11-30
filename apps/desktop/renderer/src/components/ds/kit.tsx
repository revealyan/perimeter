// Кит дизайн-системы: базовые компоненты только на семантических токенах (обе темы), без своих цветов.
// Новые и переписанные страницы собираются из него; старые переезжают по одному (docs/design/design-system.md).
import type { ButtonHTMLAttributes, CSSProperties, ReactNode } from 'react';
import { Icon, type IconName } from '../Icon';

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

export function Button({ variant = 'secondary', full = false, icon, children, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; full?: boolean; icon?: IconName }) {
  return (
    <button type="button" {...rest} className={`ui-btn ${variant}${full ? ' full' : ''}${className ? ` ${className}` : ''}`}>
      {icon && <Icon name={icon} size={14} />}
      {children}
    </button>
  );
}

/** Выбор значения (модель, режим, окно): выглядит как чип, внутри — обычный select. */
export function Select({ ariaLabel, value, disabled, onChange, children }: { ariaLabel: string; value: string; disabled?: boolean; onChange: (v: string) => void; children: ReactNode }) {
  return (
    <select className="ui-select" aria-label={ariaLabel} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {children}
    </select>
  );
}

export type Tone = 'ok' | 'run' | 'wait' | 'err' | 'dim';

/** Состояние одной меткой: «Готова», «Работает 0:41», «Ждёт разрешения». */
export function Pill({ tone = 'dim', children }: { tone?: Tone; children: ReactNode }) {
  return <span className={`ui-pill ${tone}`}>{children}</span>;
}

/** Шкала-полоска (лимит, контекст). */
export function Meter({ value, tone }: { value: number; tone?: 'ok' | 'warn' }) {
  return <span className={`ui-meter${tone ? ` ${tone}` : ''}`} aria-hidden><i style={{ width: `${Math.max(0, Math.min(100, value))}%` }} /></span>;
}

/** Кольцо заполнения (контекст): hot — больше 80%, warm — больше 60%. */
export function Ring({ pct, children, tip }: { pct: number; children: ReactNode; tip?: string }) {
  const cls = pct >= 80 ? 'hot' : pct >= 60 ? 'warm' : '';
  return <span className={`ui-ring ${cls}`} data-tip={tip} style={{ '--p': Math.max(0, Math.min(100, pct)) } as CSSProperties}><i>{children}</i></span>;
}

/** Карточка-секция: заголовок с пометкой справа и тело. */
export function Card({ title, icon, aside, children }: { title?: ReactNode; icon?: IconName; aside?: ReactNode; children: ReactNode }) {
  return (
    <div className="ui-card">
      {(title || aside) && (
        <div className="ui-h">
          {icon && <Icon name={icon} size={14} />}
          {title && <span>{title}</span>}
          {aside && <span className="n">{aside}</span>}
        </div>
      )}
      {children}
    </div>
  );
}

export function Note({ children, warn = false }: { children: ReactNode; warn?: boolean }) {
  return <div className={warn ? 'ui-note warn' : 'ui-note'}>{children}</div>;
}
