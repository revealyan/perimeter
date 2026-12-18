// Терминал пульта (этап 3, Э3-2): xterm.js грузится динамически при открытии карточки «Терминал» (CSS и JS отдельным
// куском — первый экран их не тянет), экземпляр живёт вне React. Здесь — загрузка, создание с темой «Стекла» из CSS-переменных
// и тонкая обёртка (write/onData/fit/resize) без типов xterm в сигнатурах, чтобы карточка и тесты не зависели от пакета.
import type { ITheme, Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';

export type TermMode = 'pty' | 'pipe';

/** Что нужно карточке от экземпляра xterm. */
export interface TermHandle {
  write(data: string): void;
  onData(fn: (data: string) => void): void;
  dispose(): void;
  reset(): void;
  focus(): void;
  /** подогнать под контейнер; true — размер изменился (cols/rows новые) */
  fit(): boolean;
  readonly cols: number;
  readonly rows: number;
  /** pipe-режим: хост присылает \\n (onlcr делаем мы) */
  setMode(mode: TermMode): void;
}

export interface XtermModules { Terminal: typeof Terminal; FitAddon: typeof FitAddon }

/** Подгрузить xterm, addon-fit и CSS — одним куском при открытии карточки. */
export async function loadXterm(): Promise<XtermModules> {
  await import('@xterm/xterm/css/xterm.css');
  const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
  return { Terminal, FitAddon };
}

/** Палитра терминала: фон и текст — токены «Стекла» (--term, --term-fg: тёмный в обеих темах), ANSI — как в десктопе. */
export function termTheme(css: (name: string) => string): ITheme {
  const bg = css('--term').trim() || '#0e0e0f';
  const fg = css('--term-fg').trim() || '#d1d1d6';
  return {
    background: bg, foreground: fg, cursor: fg, cursorAccent: bg,
    selectionBackground: 'rgba(124, 140, 255, 0.32)',
    scrollbarSliderBackground: 'rgba(58, 63, 75, 0.7)', scrollbarSliderHoverBackground: 'rgba(134, 141, 160, 0.5)',
    black: '#1f222a', red: '#ec7a80', green: '#6cc28a', yellow: '#e3b25e',
    blue: '#7c8cff', magenta: '#c792ea', cyan: '#5fb3d6', white: '#a7adbb',
    brightBlack: '#868da0', brightRed: '#f29ca1', brightGreen: '#8fd6a6', brightYellow: '#f0c987',
    brightBlue: '#aab4ff', brightMagenta: '#dcb2f2', brightCyan: '#8ccbe6', brightWhite: fg,
  };
}

export const TERM_FONT = "'Roboto Mono', 'Cascadia Code', Consolas, 'JetBrains Mono', monospace";

/** Экземпляр xterm в контейнере: ввод — onData (как есть, в обоих режимах: эхо pipe-режима делает хост), размер — fit(). */
export function createTerm(m: XtermModules, host: HTMLElement, o: { theme: ITheme; mode: TermMode; onInput: (data: string) => void }): TermHandle {
  const term = new m.Terminal({
    theme: o.theme, fontFamily: TERM_FONT, fontSize: 12, lineHeight: 1.35, cursorBlink: true, cursorStyle: 'block', scrollback: 5000,
    convertEol: o.mode === 'pipe', allowProposedApi: false,
  });
  const fit = new m.FitAddon();
  term.loadAddon(fit);
  term.onData((d) => o.onInput(d));
  // копирование как в Windows Terminal: Ctrl+C при выделении — копировать, Ctrl+Shift+C/V — копировать/вставить
  term.attachCustomKeyEventHandler((ev) => {
    if (ev.type !== 'keydown' || !(ev.ctrlKey || ev.metaKey)) return true;
    if (ev.code === 'KeyC' && (ev.shiftKey || term.hasSelection())) {
      if (term.hasSelection()) void navigator.clipboard?.writeText(term.getSelection());
      return false;
    }
    if (ev.code === 'KeyV' && ev.shiftKey) {
      void navigator.clipboard?.readText().then((t) => { if (t) term.paste(t); });
      return false;
    }
    return true;
  });
  term.open(host);
  return {
    write: (d) => term.write(d),
    onData: (fn) => { term.onData(fn); },
    dispose: () => { term.dispose(); },
    reset: () => { term.reset(); },
    focus: () => { term.focus(); },
    fit: () => {
      const before = `${term.cols}x${term.rows}`;
      try { fit.fit(); } catch { return false; } // контейнер без размера (скрыт) — остаёмся как были
      return `${term.cols}x${term.rows}` !== before;
    },
    get cols() { return term.cols; },
    get rows() { return term.rows; },
    setMode: (mode) => { term.options.convertEol = mode === 'pipe'; },
  };
}

export const DIM = (s: string): string => `\x1b[90m${s}\x1b[0m`;
