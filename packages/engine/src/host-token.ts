// Пароль канала «хост движков ↔ хаб» для двух процессов (срез 1, шаг 6): общим секретом их снабжает файл
// (0600) — хост создаёт его при первом старте, хаб читает. В окружении юнита пароль не нужен: его видно через /proc.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Прочесть пароль; нет файла или он пуст — ошибка (хост создаёт файл первым запуском: ensureHostToken). */
export function readHostToken(file: string): string {
  const token = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
  if (token.length < 16) throw new Error(`нет пароля канала: ${file} — сначала запустите хост движков (он создаст файл)`);
  return token;
}

/** Пароль канала: есть файл — читает, нет — создаёт (32 байта, hex, права 0600, каталог 0700, атомарно). */
export function ensureHostToken(file: string): string {
  if (existsSync(file)) return readHostToken(file);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${randomBytes(32).toString('hex')}\n`, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, file);
  // файл мог создать и другой процесс (два хоста на одну папку) — переименование оставило один из них
  return readFileSync(file, 'utf8').trim();
}

/** Права файла пароля: 0600 (или строже) на POSIX; Windows права не различает. */
export function hostTokenModeOk(file: string): boolean {
  if (process.platform === 'win32') return true;
  try { return (statSync(file).mode & 0o077) === 0; } catch { return false; }
}
