export type Class = string | false | null | undefined;
/** Собрать строку классов: cx('srow', on && 'on') → "srow on". */
export const cx = (...parts: Class[]): string => parts.filter(Boolean).join(' ');
