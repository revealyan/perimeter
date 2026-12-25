// Поповер-меню у кнопки: позиция считается от якоря после вставки (внутри ближайшего позиционированного
// предка), закрывается кликом мимо и Esc. Без стрелок — «стекло» их не рисует.
import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { cx } from '../lib/cx';
import { Icon, type IconName } from './Icon';

/** Клик мимо, Esc — закрыть (Esc возвращает фокус кнопке-якорю — клавиатура остаётся в композере). */
export function useDismiss(ref: RefObject<HTMLElement | null>, onClose: () => void, also?: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const down = (e: MouseEvent): void => {
      const t = e.target as Node | null;
      if (ref.current?.contains(t) || also?.current?.contains(t)) return;
      onClose();
    };
    const key = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return;
      onClose();
      const a = also?.current as HTMLElement | null | undefined;
      if (a && typeof a.focus === 'function') a.focus({ preventScroll: true });
    };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [ref, onClose, also]);
}

export interface AnchoredMenuProps {
  anchor: HTMLElement;
  onClose: () => void;
  placement?: 'bottom' | 'top';
  /** выравнивание: по краю якоря или по центру */
  align?: 'left' | 'right' | 'center';
  /** фиксированные координаты классом (как у меню среды: .comp .menu) — тогда без расчёта */
  className?: string;
  width?: number;
  role?: string;
  'aria-label'?: string;
  children: ReactNode;
}

export function AnchoredMenu({ anchor, onClose, placement = 'bottom', align = 'left', className, width, role = 'menu', children, ...rest }: AnchoredMenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [style, setStyle] = useState<CSSProperties | undefined>(width ? { width } : undefined);
  useDismiss(ref, onClose, { current: anchor });
  // клавиатура: меню открывается с фокусом на текущем пункте (или первом) — стрелки/Enter работают сразу
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const first = el.querySelector<HTMLElement>('[role="menuitem"].hot:not(:disabled)') ?? el.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled), input, .menu-gtoggle');
    first?.focus({ preventScroll: true });
  }, [ref]);
  useLayoutEffect(() => {
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    const a = anchor.getBoundingClientRect();
    const p = parent.getBoundingClientRect();
    const left = align === 'left' ? a.left - p.left : align === 'center' ? a.left - p.left + a.width / 2 - el.offsetWidth / 2 : a.right - p.left - el.offsetWidth;
    setStyle({
      ...(width ? { width } : {}),
      right: 'auto',
      left,
      ...(placement === 'bottom' ? { top: a.bottom - p.top + 8 } : { bottom: p.bottom - a.top + 8 }),
    });
  }, [anchor, placement, align, width]);
  return (
    <div ref={ref} className={cx('pop', 'menu', className)} style={style} role={role} aria-label={rest['aria-label']} {...rest}>
      {children}
    </div>
  );
}

/** Пункт меню: иконка, текст, справа — подсказка; disabled — серым, не выбирается (с подсказкой title). */
export function MenuItem({ icon, hot, right, onSelect, children, danger, disabled, title }: { icon?: IconName; hot?: boolean; right?: ReactNode; onSelect?: () => void; children: ReactNode; danger?: boolean; disabled?: boolean; title?: string }) {
  return (
    <button type="button" className={cx('mi', hot && 'hot', danger && 'danger', disabled && 'dis')} role="menuitem" aria-disabled={disabled || undefined} title={title} disabled={disabled} onClick={disabled ? undefined : onSelect}>
      {icon && <Icon n={icon} />}<b>{children}</b>{right && <span className="r">{right}</span>}
    </button>
  );
}

export function MenuSep(): ReactNode {
  return <div className="msep"></div>;
}

/** Заголовок блока меню — серым. */
export function MenuHead({ children }: { children: ReactNode }) {
  return <div className="mhead">{children}</div>;
}
