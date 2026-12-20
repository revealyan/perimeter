// Тема и палитра: умолчания, набор для темы и согласованность с index.html (он ставит атрибуты до React — тем же
// ключом и с теми же умолчаниями) и со стилями (каждая палитра темы имеет блок в tokens.css).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_PREFS, PALETTES, THEMES, palettesFor, readPrefs, supported, type Prefs } from './theme';
import { parseTokens } from './tokens';

const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf8');
const KEY = 'perimeter:prefs';

describe('настройки темы', () => {
  it('умолчание — тьма и «Как сейчас»; без документа (сервер, тест) — тоже', () => {
    expect(DEFAULT_PREFS).toEqual({ theme: 'dark', palette: 'beta', feedLevel: 'normal' });
    expect(readPrefs()).toEqual(DEFAULT_PREFS);
  });

  it('в тёмной теме все палитры, в светлой — только с светлым блоком; неподдерживаемая комбинация замечается', () => {
    expect(palettesFor('dark')).toHaveLength(PALETTES.length);
    expect(supported({ theme: 'light', palette: 'rose' })).toBe(false);
    expect(supported({ theme: 'dark', palette: 'rose' })).toBe(true);
    expect(supported({ theme: 'light', palette: 'sunset' })).toBe(true);
    const unsupported: Pick<Prefs, 'theme' | 'palette'> = { theme: 'light', palette: 'violet' };
    expect(supported(unsupported)).toBe(false);
  });

  it('каждая палитра темы имеет блок в стилях («Небо» — сама тема)', () => {
    const tokens = parseTokens(read('../styles/tokens.css'));
    for (const theme of THEMES) {
      for (const p of palettesFor(theme)) {
        if (p.id === 'sky') continue;
        expect(tokens.some((t) => t.theme === theme && t.palette === p.id), `${theme} · ${p.id}`).toBe(true);
      }
    }
  });

  it('index.html ставит тему тем же ключом и с теми же умолчаниями', () => {
    const html = read('../../index.html');
    expect(html).toContain(KEY);
    expect(html).toContain(`data-theme="${DEFAULT_PREFS.theme}" data-palette="${DEFAULT_PREFS.palette}"`);
    expect(html).toMatch(/var theme = [^\n]*'dark'/);
    expect(html).toMatch(/var palette = [^\n]*'beta'/);
  });
});
