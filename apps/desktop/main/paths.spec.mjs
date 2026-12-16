// Сторож пути к preload: путь приложения с пробелом или кириллицей не должен оставаться percent-encoded (07.12, main-2).
// `new URL(...).pathname` даёт «…%20Petrov…preload.mjs» — такого файла нет, окно остаётся без моста IPC.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { preloadPath } from './paths.mjs';

const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
const dirs = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('preloadPath', () => {
  it('пробел и кириллица в пути приложения (Windows) — путь декодирован, с буквой диска без ведущего слэша', () => {
    const win = process.platform === 'win32';
    // на Windows fileURLToPath даёт родные разделители; на других системах тот же URL читается как posix-путь
    const sep = (s) => (win ? s.replace(/\//g, '\\') : `/${s}`);
    expect(preloadPath('file:///C:/Users/Ivan%20Petrov/AppData/Local/Programs/Perimeter/resources/app.asar/main/index.mjs'))
      .toBe(sep('C:/Users/Ivan Petrov/AppData/Local/Programs/Perimeter/resources/app.asar/main/preload.mjs'));
    expect(preloadPath('file:///C:/Users/%D0%AF%D0%BD/AppData/Roaming/npm/node_modules/@revealyan/perimeter/app/main/index.mjs'))
      .toBe(sep('C:/Users/Ян/AppData/Roaming/npm/node_modules/@revealyan/perimeter/app/main/preload.mjs'));
    expect(preloadPath('file:///C:/Users/yan/AppData/Local/Programs/Perimeter/resources/app.asar/main/index.mjs'))
      .toBe(sep('C:/Users/yan/AppData/Local/Programs/Perimeter/resources/app.asar/main/preload.mjs'));
  });

  it('пробел в пути на mac (запуск из dmg) — путь декодирован', () => {
    if (process.platform === 'win32') return; // file:///Volumes/… на Windows не бывает
    expect(preloadPath('file:///Volumes/Perimeter%200.3.17/Perimeter.app/Contents/Resources/app.asar/main/index.mjs'))
      .toBe('/Volumes/Perimeter 0.3.17/Perimeter.app/Contents/Resources/app.asar/main/preload.mjs');
  });

  it('настоящая папка с пробелом и кириллицей: путь указывает на существующий файл, а старый способ (.pathname) — нет', () => {
    const dir = mkdtempSync(join(tmpdir(), 'периметр stand ')); dirs.push(dir);
    writeFileSync(join(dir, 'preload.mjs'), '');
    const indexUrl = pathToFileURL(join(dir, 'index.mjs')).href;
    expect(indexUrl).toMatch(/%20/); // URL действительно закодирован
    expect(existsSync(preloadPath(indexUrl))).toBe(true);
    expect(existsSync(new URL('./preload.mjs', indexUrl).pathname.replace(/^\/([A-Za-z]:)/, '$1'))).toBe(false);
  });
});

describe('пути в main', () => {
  it('preload в окне — через preloadPath; `.pathname` у URL файла больше не используется', () => {
    const index = read('./index.mjs');
    expect(index).toContain('preload: preloadPath(import.meta.url)');
    expect(index).not.toMatch(/pathToFileURL\([^)]*\)\.pathname/) // .pathname у URL файла — нельзя; у app:// — можно (схема пульта v2);
    expect(existsSync(preloadPath(new URL('./index.mjs', import.meta.url).href))).toBe(true); // preload.mjs лежит рядом с index.mjs
  });
});
