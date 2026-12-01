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

/** Кольцо заполнения (контекст): hot — больше 80%, warm — больше 60% (по fill — доле пути до автокомпакта, если она известна). mark — риска автокомпакта (0..100 от края кольца). */
export function Ring({ pct, fill, mark, children, tip }: { pct: number; fill?: number; mark?: number; children: ReactNode; tip?: string }) {
  const f = fill ?? pct / 100;
  const cls = f >= 0.8 ? 'hot' : f >= 0.6 ? 'warm' : '';
  return (
    <span className={`ui-ring ${cls}`} data-tip={tip} style={{ '--p': Math.max(0, Math.min(100, pct)), ...(mark !== undefined ? { '--m': Math.max(0, Math.min(100, mark)) } : {}) } as CSSProperties}>
      {mark !== undefined && <span className="ui-ring-mark" aria-hidden />}
      <i>{children}</i>
    </span>
  );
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

export interface SegItem<K extends string> { key: K; label: ReactNode; count?: number; /** на кнопку сегмента (например, зона сброса перетаскивания) */ props?: ButtonHTMLAttributes<HTMLButtonElement> }

/** Один ряд равных сегментов без разделителя (фильтр сред в сайдбаре); выбранный — приподнят. */
export function Segmented<K extends string>({ items, value, onChange, ariaLabel }: { items: Array<SegItem<K>>; value: K; onChange: (k: K) => void; ariaLabel: string }) {
  return (
    <div className="ui-seg" role="tablist" aria-label={ariaLabel}>
      {items.map((it) => {
        const on = it.key === value;
        return (
          <button key={it.key} type="button" role="tab" aria-selected={on} title={typeof it.label === 'string' ? it.label : undefined} {...it.props} className={`${on ? 'on' : ''}${it.props?.className ? ` ${it.props.className}` : ''}`} onClick={(e) => { it.props?.onClick?.(e); onChange(it.key); }}>
            <span className="l">{it.label}</span>
            {it.count !== undefined && <span className="n">{it.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
