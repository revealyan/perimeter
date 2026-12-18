// Терминал пульта (Э3-2): xterm грузится динамически (loadXterm — CSS и два пакета), createTerm — параметры (тема из
// CSS-переменных «Стекла», convertEol по режиму), ввод → onInput, fit() — флаг изменения размера, копирование как в
// Windows Terminal. xterm подставной (vi.mock): настоящего xterm в тестах без браузера нет; настоящий — на стенде
// apps/web/scripts/terminal-shot.mts.
import { describe, expect, it, vi } from 'vitest';

const created: Array<{ options: Record<string, unknown>; cols: number; rows: number }> = [];
const written: string[] = [];
const listeners: Array<(d: string) => void> = [];
let keyHandler: ((ev: KeyboardEvent) => boolean) | null = null;
let fitCalls = 0;
let clipboard = '';
class FakeTerminal {
  options: Record<string, unknown>;
  cols = 80;
  rows = 24;
  constructor(options: Record<string, unknown>) { this.options = options; created.push(this); }
  loadAddon(a: unknown): void { expect(a).toBeInstanceOf(FakeFit); }
  onData(fn: (d: string) => void): void { listeners.push(fn); }
  attachCustomKeyEventHandler(fn: (ev: KeyboardEvent) => boolean): void { keyHandler = fn; }
  hasSelection(): boolean { return clipboard !== ''; }
  getSelection(): string { return clipboard; }
  paste(t: string): void { written.push(`paste:${t}`); }
  write(d: string): void { written.push(d); }
  reset(): void { written.push('reset'); }
  focus(): void { written.push('focus'); }
  dispose(): void { written.push('dispose'); }
  open(host: HTMLElement): void { written.push(`open:${(host as { id?: string }).id ?? ''}`); }
}
class FakeFit {
  /** подставной fit() один раз «меняет» размер экземпляра — проверить флаг изменения */
  static grow = false;
  fit(): void { fitCalls++; if (FakeFit.grow) { created.at(-1)!.cols = 100; created.at(-1)!.rows = 30; FakeFit.grow = false; } }
}
vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerminal }));
vi.mock('@xterm/addon-fit', () => ({ FitAddon: FakeFit }));
vi.mock('@xterm/xterm/css/xterm.css', () => ({ loaded: true }));

import { DIM, createTerm, loadXterm, termTheme, type TermHandle } from './term';

describe('терминал: xterm грузится при открытии', () => {
  it('loadXterm: CSS и оба пакета подгружаются динамически — возвращают классы Terminal и FitAddon', async () => {
    const m = await loadXterm();
    expect(m.Terminal).toBe(FakeTerminal);
    expect(m.FitAddon).toBe(FakeFit);
    await expect(import('@xterm/xterm/css/xterm.css')).resolves.toEqual({ loaded: true });
  });

  it('createTerm: тема из CSS-переменных (--term, --term-fg; пустые — умолчания), convertEol по режиму, ввод — onInput, fit() замечает изменение размера', () => {
    const css = (n: string): string => ({ '--term': ' #111318 ', '--term-fg': '#e4e7ee' } as Record<string, string>)[n] ?? '';
    const theme = termTheme(css);
    expect(theme.background).toBe('#111318');
    expect(theme.foreground).toBe('#e4e7ee');
    expect(theme.cursor).toBe('#e4e7ee');
    expect(termTheme(() => '').background).toBe('#0e0e0f');
    expect(termTheme(() => '').foreground).toBe('#d1d1d6');
    const inputs: string[] = [];
    const host = { id: 'term-host' } as unknown as HTMLElement;
    const t: TermHandle = createTerm({ Terminal: FakeTerminal as never, FitAddon: FakeFit as never }, host, { theme, mode: 'pipe', onInput: (d) => inputs.push(d) });
    expect(created.at(-1)!.options).toMatchObject({ theme, cursorStyle: 'block', cursorBlink: true, scrollback: 5000, convertEol: true, allowProposedApi: false });
    expect(written.at(-1)).toBe('open:term-host');
    expect(t.cols).toBe(80);
    expect(t.rows).toBe(24);
    listeners.at(-1)!('echo hi\r');
    expect(inputs).toEqual(['echo hi\r']);
    t.write('приговор\r\n');
    expect(written.at(-1)).toBe('приговор\r\n');
    // fit: размер экземпляра не менялся — false; изменился (подставной fit растит экземпляр) — true, cols/rows новые
    const before = fitCalls;
    expect(t.fit()).toBe(false);
    expect(fitCalls).toBe(before + 1);
    FakeFit.grow = true;
    expect(t.fit()).toBe(true);
    expect(t.cols).toBe(100);
    expect(t.rows).toBe(30);
    t.setMode('pty');
    expect(created.at(-1)!.options.convertEol).toBe(false);
    t.setMode('pipe');
    expect(created.at(-1)!.options.convertEol).toBe(true);
    t.reset(); t.focus();
    expect(written.slice(-2)).toEqual(['reset', 'focus']);
    t.dispose();
    expect(written.at(-1)).toBe('dispose');
    const pty = createTerm({ Terminal: FakeTerminal as never, FitAddon: FakeFit as never }, host, { theme, mode: 'pty', onInput: () => undefined });
    expect(created.at(-1)!.options.convertEol).toBe(false);
    expect(DIM('текст')).toBe('\x1b[90mтекст\x1b[0m');
  });

  it('копирование как в Windows Terminal: Ctrl+C с выделением — копировать (не послать ^C), Ctrl+Shift+V — вставить; прочее — xterm', async () => {
    createTerm({ Terminal: FakeTerminal as never, FitAddon: FakeFit as never }, {} as HTMLElement, { theme: termTheme(() => ''), mode: 'pty', onInput: () => undefined });
    expect(keyHandler).not.toBeNull();
    const ev = (code: string, o: { ctrl?: boolean; shift?: boolean } = {}): KeyboardEvent => ({ type: 'keydown', code, ctrlKey: o.ctrl ?? false, metaKey: false, shiftKey: o.shift ?? false, preventDefault() {}, stopPropagation() {} }) as unknown as KeyboardEvent;
    clipboard = '';
    expect(keyHandler!(ev('KeyC', { ctrl: true }))).toBe(true); // без выделения Ctrl+C — обычный ^C
    clipboard = 'выделенное';
    const writeText = vi.fn(async (t: string) => { expect(t).toBe('выделенное'); });
    vi.stubGlobal('navigator', { clipboard: { writeText, readText: async () => 'вставленное' } });
    expect(keyHandler!(ev('KeyC', { ctrl: true }))).toBe(false); // с выделением — копировать
    expect(keyHandler!(ev('KeyC', { ctrl: true, shift: true }))).toBe(false);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(keyHandler!(ev('KeyV', { ctrl: true, shift: true }))).toBe(false); // вставить
    await Promise.resolve();
    expect(written.at(-1)).toBe('paste:вставленное');
    expect(keyHandler!(ev('KeyV', { ctrl: true }))).toBe(true); // без Shift — обычная комбинация
    expect(keyHandler!(ev('KeyA', { ctrl: true }))).toBe(true);
    expect(keyHandler!({ type: 'keyup', code: 'KeyC', ctrlKey: true } as unknown as KeyboardEvent)).toBe(true);
    vi.unstubAllGlobals();
  });
});
