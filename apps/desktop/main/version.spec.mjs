// Сторож: версия приложения в package.json и в корне package-lock.json совпадают — иначе `npm ci` в CI падает
// (30.11: v0.2.18 подняли в package.json, а lock остался на 0.2.17 — релиз собирался бы впустую).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url), 'utf8'));

describe('версия приложения', () => {
  it('package.json и package-lock.json — одна версия', () => {
    const pkg = read('../package.json');
    const lock = read('../../../package-lock.json');
    // lockfile версии 3: версия приложения — в packages['apps/desktop'] (корневой записи с версией нет)
    expect(lock.packages['apps/desktop'].version).toBe(pkg.version);
  });

  it('версия — три цифры', () => {
    expect(read('../package.json').version).toMatch(/^\d+\.\d+\.\d+$/);
  });
});
