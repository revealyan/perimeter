// Контраст «Стекла» в каждой теме и палитре: тексты, ссылки и надпись на кнопке держат 4,5:1 на своих фонах
// (карточка, боковая панель, поверхность — полупрозрачные слои на обоях). Значения — из styles/tokens.css.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { PALETTES, THEMES, palettesFor, type PaletteId } from './theme';
import { contrast, over, parseTokens, resolve, type RGB, type Vars } from './tokens';

// vitest не обрабатывает css: импорт `?raw` даёт пустую строку — читаем файл
const css = readFileSync(new URL('../styles/tokens.css', import.meta.url), 'utf8');
const tokens = parseTokens(css);
const hasBlock = (theme: string, p: PaletteId): boolean => tokens.some((t) => t.theme === theme && t.palette === p);
const COMBOS = THEMES.flatMap((theme) => PALETTES.filter((p) => p.id === 'sky' || hasBlock(theme, p.id)).map((p) => [theme, p.id] as const));

/** Фон слоя (карточка, панель, поверхность): полупрозрачный цвет на обоях. */
const bg = (v: Vars, layer: string): RGB => over(v[`--${layer}`]!, v['--wall']!);
const ink = (v: Vars, name: string): RGB => over(v[name]!, '#000000');
const label = ([theme, p]: readonly [string, PaletteId]): string => `${theme} · ${p}`;

describe('набор палитр', () => {
  it('в тёмной теме есть все палитры; флаг light — ровно у тех, у кого есть светлый блок', () => {
    for (const p of PALETTES) {
      if (p.id !== 'sky') expect(hasBlock('dark', p.id), `dark · ${p.id}`).toBe(true);
      expect(p.light, `light · ${p.id}`).toBe(p.id === 'sky' || hasBlock('light', p.id));
    }
    expect(palettesFor('light').map((p) => p.id)).toEqual(['beta', 'sky', 'mint', 'sunset']);
    expect(COMBOS).toHaveLength(12);
  });

  it('у каждой комбинации определены все проверяемые переменные', () => {
    for (const combo of COMBOS) {
      const v = resolve(tokens, ...combo);
      for (const name of ['--wall', '--side', '--surface', '--card-a', '--fg', '--fg2', '--dim', '--link', '--btn', '--accent-ink']) {
        expect(v[name], `${label(combo)}: ${name}`).toBeTruthy();
      }
    }
  });
});

describe.each(COMBOS)('контраст %s · %s', (theme, palette) => {
  const v = resolve(tokens, theme, palette);
  const surfaces: Array<[string, RGB]> = [['карточка', bg(v, 'card-a')], ['панель', bg(v, 'side')], ['поверхность', bg(v, 'surface')]];

  it.each(surfaces)('текст на %s — не ниже 4,5:1', (name, surface) => {
    for (const t of ['--fg', '--fg2', '--dim']) {
      const c = contrast(ink(v, t), surface);
      expect(c, `${theme} · ${palette}: ${t} на ${name} (${c.toFixed(2)})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('ссылка на карточке, панели и поверхности — не ниже 4,5:1', () => {
    for (const [name, surface] of surfaces) {
      const c = contrast(ink(v, '--link'), surface);
      expect(c, `${theme} · ${palette}: ссылка на ${name} (${c.toFixed(2)})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('надпись на кнопке — не ниже 4,5:1', () => {
    const c = contrast(ink(v, '--accent-ink'), ink(v, '--btn'));
    expect(c, `${theme} · ${palette}: кнопка (${c.toFixed(2)})`).toBeGreaterThanOrEqual(4.5);
  });
});
