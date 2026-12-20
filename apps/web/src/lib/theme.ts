// Тема и палитра — атрибуты <html>: data-theme="dark|light", data-palette="…". Значения — в styles/tokens.css,
// те же, что в Figma (коллекции «Стекло · Тема» и «Стекло · Палитра»). index.html ставит их до первого кадра.
import { useCallback, useEffect, useState } from 'react';
import type { FeedLevel } from '../data/types';
import { isFeedLevel } from './feedMode';

export const THEMES = ['dark', 'light'] as const;
export type Theme = (typeof THEMES)[number];

export const PALETTES = [
  { id: 'beta', name: 'Как сейчас', light: true },
  { id: 'sky', name: 'Небо', light: true }, // сама тема, без отдельного блока
  { id: 'mint', name: 'Мята', light: true },
  { id: 'violet', name: 'Ультрафиолет', light: false },
  { id: 'sunset', name: 'Закат', light: true },
  { id: 'rose', name: 'Роза', light: false },
  { id: 'lime', name: 'Лайм', light: false },
  { id: 'graphite', name: 'Графит', light: false },
] as const;
export type PaletteId = (typeof PALETTES)[number]['id'];

export interface Prefs {
  theme: Theme;
  palette: PaletteId;
  /** режим детализации ленты живых данных (Э3-5): Normal — размышление строкой, шаги группой, правки свёрнуты */
  feedLevel: FeedLevel;
}

/** По умолчанию — тёмная тема, палитра «Как сейчас» (владелец, 09.12) и Normal. */
export const DEFAULT_PREFS: Prefs = { theme: 'dark', palette: 'beta', feedLevel: 'normal' };
const KEY = 'perimeter:prefs';

const isTheme = (v: string | null | undefined): v is Theme => v === 'dark' || v === 'light';
const isPalette = (v: string | null | undefined): v is PaletteId => PALETTES.some((p) => p.id === v);

/** Палитры, у которых есть вариант для этой темы (остальные — только тёмные). */
export const palettesFor = (theme: Theme): typeof PALETTES[number][] => PALETTES.filter((p) => theme === 'dark' || p.light);
export const supported = (prefs: Pick<Prefs, 'theme' | 'palette'>): boolean => palettesFor(prefs.theme).some((p) => p.id === prefs.palette);

/** Что стоит на <html> сейчас (index.html уже прочитал адрес и сохранённое). */
export function readPrefs(): Prefs {
  const d = typeof document === 'undefined' ? null : document.documentElement;
  // режим ленты <html> не несёт (на первый кадр не влияет): из хранилища, как его пишет applyPrefs
  let saved: Partial<Prefs> = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Prefs>; } catch { /* нет хранилища — по умолчанию */ }
  return {
    theme: isTheme(d?.dataset.theme) ? d.dataset.theme : DEFAULT_PREFS.theme,
    palette: isPalette(d?.dataset.palette) ? d.dataset.palette : DEFAULT_PREFS.palette,
    feedLevel: isFeedLevel(saved.feedLevel) ? saved.feedLevel : DEFAULT_PREFS.feedLevel,
  };
}

export function applyPrefs(p: Prefs): void {
  const d = document.documentElement;
  d.dataset.theme = p.theme;
  d.dataset.palette = p.palette;
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', p.theme);
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* приватный режим — живём без памяти */ }
}

/** Тема и палитра приложения; изменение сразу применяется и запоминается. Палитра без варианта для темы — «Как сейчас». */
export type Patch = Partial<Prefs> | ((prev: Prefs) => Partial<Prefs>);
export function usePrefs(): [Prefs, (patch: Patch) => void] {
  const [prefs, setPrefs] = useState<Prefs>(readPrefs);
  // следующим состоянием считается от предыдущего, а не от значения на момент нажатия: подряд идущие нажатия не теряют шаг
  const update = useCallback((patch: Patch) => {
    setPrefs((prev) => {
      const next = { ...prev, ...(typeof patch === 'function' ? patch(prev) : patch) };
      return supported(next) ? next : { ...next, palette: DEFAULT_PREFS.palette };
    });
  }, []);
  useEffect(() => { applyPrefs(prefs); }, [prefs]);
  return [prefs, update];
}
