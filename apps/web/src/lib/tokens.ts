// Чтение токенов из styles/tokens.css: тема (dark | light) и палитра, перекрывающая часть переменных темы.
// Нужно тестам контраста и переключателю палитр; само приложение переменные не читает — они в CSS.

export type Vars = Record<string, string>;
export type RGB = [number, number, number];
export type TokenBlock = { theme: string; palette?: string; vars: Vars };

const RULE = /([^{}]+)\{([^{}]*)\}/g;

/** Все блоки `[data-theme="…"]` и `[data-theme="…"][data-palette="…"]` → переменные блока. */
export function parseTokens(css: string): TokenBlock[] {
  const out: TokenBlock[] = [];
  for (const [, sel, body] of css.matchAll(RULE)) {
    const theme = /\[data-theme="(dark|light)"\]/.exec(sel!)?.[1];
    if (!theme) continue;
    const palette = /\[data-palette="([a-z-]+)"/.exec(sel!)?.[1];
    const vars: Vars = {};
    for (const [, name, value] of body!.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/g)) vars[name!] = value!.trim();
    out.push({ theme, palette, vars });
  }
  return out;
}

/** Переменные темы, перекрытые палитрой («sky» — сама тема, блока нет). */
export function resolve(tokens: TokenBlock[], theme: string, palette: string): Vars {
  const merge = (t: TokenBlock[]) => t.reduce((a, x) => ({ ...a, ...x.vars }), {} as Vars);
  return { ...merge(tokens.filter((t) => t.theme === theme && t.palette === undefined)), ...merge(tokens.filter((t) => t.theme === theme && t.palette === palette)) };
}

/** #rgb / #rrggbb / rgb() / rgba() → [r, g, b, a]. */
export function color(c: string): [number, number, number, number] {
  const s = c.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.exec(s);
  if (hex) {
    const h = hex[1]!;
    const short = h.length <= 4;
    const n = (i: number) => parseInt(short ? h[i]! + h[i]! : h.slice(i * 2, i * 2 + 2), 16);
    return [n(0), n(1), n(2), h.length === 4 || h.length === 8 ? n(3) / 255 : 1];
  }
  const fn = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(s);
  if (fn) return [Number(fn[1]), Number(fn[2]), Number(fn[3]), fn[4] === undefined ? 1 : Number(fn[4])];
  throw new Error(`не цвет: ${c}`);
}

/** Полупрозрачный слой поверх фона: цвет карточки на обоях. */
export function over(top: string, bottom: string): RGB {
  const [r1, g1, b1, a] = color(top);
  const [r2, g2, b2] = color(bottom);
  return [r1 * a + r2 * (1 - a), g1 * a + g2 * (1 - a), b1 * a + b2 * (1 - a)];
}

function lum([r, g, b]: RGB): number {
  const f = (v: number): number => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** Контраст WCAG: 1…21. */
export function contrast(a: RGB, b: RGB): number {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
