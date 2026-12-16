// Иконка «Стекла»: маска из styles/icons.css, цвет — currentColor. Имена — те же, что у компонентов icon/… в Figma.
// mic в макете нет — нарисован в app.css (раздел «Голос» настроек).
import { cx } from '../lib/cx';

const NAMES = [
  'sessions', 'tasks', 'kb', 'search', 'set', 'r', 'd', 'check', 'act', 'clock', 'stop', 'up', 'panel', 'file', 'diff', 'term', 'globe', 'app', 'db', 'api',
  'link', 'restart', 'ext', 'more', 'warn', 'lock', 'qr', 'phone', 'laptop', 'box', 'shield', 'plus', 'copy', 'git', 'refresh', 'spark', 'user', 'bot',
  'filter', 'bell', 'edit', 'trash', 'eye', 'sun', 'moon', 'img', 'play', 'server', 'arrow', 'back', 'x', 'dot', 'ring', 'half', 'dash', 'draft', 'md', 'html',
  'env', 'pin', 'send', 'key', 'mic', 'bell-off', 'fold', 'table', 'circle', 'info', 'branch', 'folder', 'commit', 'gauge', 'max', 'plusq', 'keyb',
] as const;
export type IconName = (typeof NAMES)[number];

/** s — 14px, l — 20px (по умолчанию 16). */
export function Icon({ n, s, l, className }: { n: IconName; s?: boolean; l?: boolean; className?: string }) {
  return <i className={cx('ic', `ic-${n}`, s && 's', l && 'l', className)} aria-hidden="true" />;
}
