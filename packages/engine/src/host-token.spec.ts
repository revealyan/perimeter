// Пароль канала «хост ↔ хаб» файлом: хост создаёт (0600), хаб читает; пустого и короткого не бывает.
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ensureHostToken, hostTokenModeOk, readHostToken } from './host-token.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), 'pm-token-')); dirs.push(d); return d; };
const file = () => join(dir(), 'sub', 'host-token'); // папки sub нет: хост создаёт и её

describe('пароль канала файлом', () => {
  it('хост создаёт файл: 64 знака, 0600, каталог 0700; повторный запуск читает тот же пароль; хаб читает файл хоста', () => {
    const f = file();
    const token = ensureHostToken(f);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(readFileSync(f, 'utf8')).toBe(`${token}\n`);
    expect(readHostToken(f)).toBe(token);
    expect(ensureHostToken(f)).toBe(token);
    expect(hostTokenModeOk(f)).toBe(true);
    if (process.platform !== 'win32') {
      chmodSync(f, 0o644);
      expect(hostTokenModeOk(f)).toBe(false);
    }
  });

  it('хаб без файла и с коротким паролем не стартует; каталога нет — ошибка та же (хост ещё не запускали)', () => {
    const f = file();
    expect(() => readHostToken(f)).toThrow(/нет пароля канала/);
    const short = join(dir(), 'host-token');
    writeFileSync(short, 'short\n');
    expect(() => readHostToken(short)).toThrow(/нет пароля канала/);
  });
});
