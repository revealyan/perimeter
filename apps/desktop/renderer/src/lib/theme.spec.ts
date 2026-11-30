import { describe, expect, it } from 'vitest';
import { applyTheme, isLight, loadTheme } from './theme';

describe('тема', () => {
  it('из настроек: светлая и «как в системе» — как задано, остальное — тёмная', () => {
    const ls = (v: string | null) => ({ getItem: () => v });
    expect(loadTheme(ls('light'))).toBe('light');
    expect(loadTheme(ls('auto'))).toBe('auto');
    expect(loadTheme(ls('dark'))).toBe('dark');
    expect(loadTheme(ls(null))).toBe('dark');
    expect(loadTheme(ls('кислотно-розовая'))).toBe('dark');
  });

  it('светлая: явная или «как в системе» при светлой системной', () => {
    expect(isLight('light', false)).toBe(true);
    expect(isLight('auto', true)).toBe(true);
    expect(isLight('auto', false)).toBe(false);
    expect(isLight('dark', true)).toBe(false);
  });

  it('применение: класс theme-light и color-scheme на корне', () => {
    const root = () => { const c: Record<string, boolean> = {}; return { classList: { toggle: (k: string, on: boolean) => { c[k] = on; } }, style: { colorScheme: '' }, has: () => c['theme-light'] === true }; };
    const a = root();
    expect(applyTheme('auto', a, true)).toBe(true);
    expect(a.has() && a.style.colorScheme).toBe('light');
    const b = root();
    expect(applyTheme('auto', b, false)).toBe(false);
    expect(b.has()).toBe(false);
    expect(b.style.colorScheme).toBe('dark');
  });
});
