// Общие детали страниц и форм «Стекла»: кнопка, сегмент, переключатель, выбор, шапка страницы, заголовок секции.
import { useState, type ButtonHTMLAttributes, type CSSProperties, type HTMLAttributes, type ReactNode } from 'react';
import { cx } from '../lib/cx';
import { Icon, type IconName } from './Icon';
import { AnchoredMenu, MenuItem } from './Menu';

export function Btn({ primary, ghost, sm, danger, icon, className, children, ...rest }: { primary?: boolean; ghost?: boolean; sm?: boolean; danger?: boolean; icon?: IconName; className?: string; children?: ReactNode } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={cx('btn', primary && 'primary', ghost && 'ghost', sm && 'sm', danger && 'danger', className)} {...rest}>
      {icon && <Icon n={icon} s={sm} />}{children}
    </button>
  );
}

/** Сегмент-переключатель: «Светлая · Тёмная · Как в системе». */
export function Seg<T extends string>({ options, value, onChange, ariaLabel }: { options: ReadonlyArray<[T, string]>; value: T; onChange: (v: T) => void; ariaLabel?: string }) {
  return (
    <span className="seg" role="radiogroup" aria-label={ariaLabel}>
      {options.map(([id, label]) => (
        <button key={id} type="button" role="radio" aria-checked={id === value} className={cx(id === value && 'on')} onClick={() => onChange(id)}>{label}</button>
      ))}
    </span>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} title={label} className={cx('sw', !on && 'off')} onClick={() => onChange(!on)} />;
}

/** Выбор из списка: поле «Что-то ⌄» и меню под ним; ariaLabel — для строк настроек, disabled — пока значения нет или менять нельзя. */
export function Select<T extends string>({ icon, value, options, onChange, width, className, ariaLabel, disabled, ...rest }: { icon?: IconName; value: T; options: ReadonlyArray<[T, string]>; onChange: (v: T) => void; width?: number; className?: string; ariaLabel?: string; disabled?: boolean } & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'disabled' | 'className'>) {
  const [open, setOpen] = useState(false);
  const [ref, setRef] = useState<HTMLButtonElement | null>(null);
  const label = options.find(([id]) => id === value)?.[1] ?? value;
  return (
    <>
      <button ref={setRef} type="button" className={cx('sel', disabled && 'dis', className)} style={width ? { width } : undefined} aria-haspopup="listbox" aria-expanded={open} aria-label={ariaLabel} aria-disabled={disabled || undefined} disabled={disabled} onClick={() => setOpen((v) => !v)} {...rest}>
        {icon && <Icon n={icon} />}{label}<span className="sp"></span><Icon n="d" />
      </button>
      {open && ref && (
        <AnchoredMenu anchor={ref} onClose={() => setOpen(false)} role="listbox">
          {options.map(([id, text]) => (
            <MenuItem key={id} hot={id === value} onSelect={() => { onChange(id); setOpen(false); }}>{text}</MenuItem>
          ))}
        </AnchoredMenu>
      )}
    </>
  );
}

export function PageHead({ title, sub, children }: { title: string; sub: ReactNode; children?: ReactNode }) {
  return (
    <div className="pg-h">
      <div><h1>{title}</h1><p>{sub}</p></div>
      {children && <div className="h-act">{children}</div>}
    </div>
  );
}

export function SecHead({ children, small, style }: { children: ReactNode; small?: ReactNode; style?: CSSProperties }) {
  return <h2 className="sec" style={style}>{children}{small && <small>{small}</small>}</h2>;
}

/** Строка настроек: «Заголовок / пояснение» слева, управление справа; data-атрибуты — на строку (стенды, тесты). */
export function SetRow({ title, sub, children, ...data }: { title: ReactNode; sub: ReactNode; children?: ReactNode } & Record<`data-${string}`, string | undefined>) {
  return (
    <div className="set" {...data}>
      <span className="tt"><b>{title}</b><small>{sub}</small></span>
      {children}
    </div>
  );
}

/** Правило «Едет само / Никогда» — как на страницах сред. */
export function Rule({ ok, title, sub }: { ok: boolean; title: string; sub: string }) {
  return (
    <div className={cx('rl', !ok && 'no')}>
      <Icon n={ok ? 'check' : 'x'} /><span><b>{title}</b><small>{sub}</small></span>
    </div>
  );
}

/** Плитки-показатели: крупное число, подпись с точкой, пояснение. */
export function Tiles({ items }: { items: Array<[string, string, string | undefined]> }) {
  return (
    <div className="tiles">
      {items.map(([v, l, sub]) => (
        <div className="tile" key={l}><div className="v">{v}</div><div className="l"><i className="dot"></i>{l}</div>{sub && <div className="s">{sub}</div>}</div>
      ))}
    </div>
  );
}

/** Таблица настроек: заголовки и строки из ячеек. */
export function Table({ head, rows }: { head: Array<string | { n: string }>; rows: ReactNode[][] }) {
  return (
    <table className="t">
      <thead><tr>{head.map((h, i) => (typeof h === 'string' ? <th key={i}>{h}</th> : <th className="n" key={i}>{h.n}</th>))}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i}>{r.map((cell, k) => (k === r.length - 1 && head[k] && typeof head[k] !== 'string' ? <td className="n" key={k}>{cell}</td> : <td key={k}>{cell}</td>))}</tr>)}</tbody>
    </table>
  );
}

/** Шкала с подписью — лимит аккаунта, место на диске; warn — жёлтая (≥75%), err — красная (≥90%). */
export function Bar({ label, value, pct, warn, err }: { label: string; value: string; pct: number; warn?: boolean; err?: boolean }) {
  return (
    <div className="bar">
      <div className="l">{label && <span>{label}</span>}<span className="num">{value}</span></div>
      <div className={cx('tr', warn && 'w', err && 'err')}><i style={{ width: `${pct}%` }}></i></div>
    </div>
  );
}

/** Строка-карточка: иконка, название, пояснение, справа — шкалы или статус; rest — data-атрибуты строк живых данных. */
export function RowCard({ icon, name, note, children, ...rest }: { icon: IconName; name: string; note: ReactNode; children?: ReactNode } & HTMLAttributes<HTMLDivElement>) {
  return (
    <div className="rowc" {...rest}>
      <Icon n={icon} />
      <span className="tt"><b>{name}</b><small>{note}</small></span>
      {children}
    </div>
  );
}
