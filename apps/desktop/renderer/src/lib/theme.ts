// Тема окна: тёмная, светлая или «как в системе». Класс на <html> переключает семантические токены (styles.css);
// компоненты кита пишутся только на токенах, поэтому в обеих темах выглядят правильно без своих правил.
export type ThemeMode = 'dark' | 'light' | 'auto';
export const THEME_KEY = 'perimeter:theme';

export function loadTheme(ls: Pick<Storage, 'getItem'>): ThemeMode {
  const v = ls.getItem(THEME_KEY);
  return v === 'light' || v === 'auto' ? v : 'dark';
}

/** Светлая ли тема в этом режиме при такой системной. */
export function isLight(mode: ThemeMode, systemPrefersLight: boolean): boolean {
  return mode === 'light' || (mode === 'auto' && systemPrefersLight);
}

/** Класс и color-scheme на корне; true — получилось светлое. */
export function applyTheme(mode: ThemeMode, root: { classList: { toggle(c: string, on: boolean): void }; style: { colorScheme: string } }, systemPrefersLight: boolean): boolean {
  const light = isLight(mode, systemPrefersLight);
  root.classList.toggle('theme-light', light);
  root.style.colorScheme = light ? 'light' : 'dark';
  return light;
}
