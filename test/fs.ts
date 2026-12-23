// Общие помощники тестов всех пакетов (спеки импортируют отсюда, а не копируют): различия Windows, из-за которых набор
// падал на windows-latest (релиз 0.3.35), спрятаны здесь; на POSIX проверки остаются строгими.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';

/** Права, /proc, сигналы — POSIX; на Windows этих проверок нет (см. expectMode). */
export const POSIX = process.platform !== 'win32';

/**
 * Права файла или папки (0o600 / 0o700 / 0o644…). На Windows у любого файла stat().mode & 0o777 даёт 0o666, у папки 0o777:
 * NTFS прав вида rwx не хранит, Node их только имитирует флагом «только чтение» — поэтому там проверяем лишь существование.
 */
export function expectMode(path: string, mode: number): void {
  expect(existsSync(path), `нет файла: ${path}`).toBe(true);
  if (POSIX) expect(statSync(path).mode & 0o777, `права ${path}`).toBe(mode);
}

/**
 * Временная папка в канонической форме: на Windows os.tmpdir() может дать короткое имя (C:\Users\RUNNER~1\…), а git, realpath
 * и process.cwd — длинное (runneradmin); путь из tmpdir() не совпадал с путём того же каталога от внешнего процесса.
 */
export function tmpDir(prefix: string): string {
  return realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
}

/** Папка ещё занята (Windows: файл держит антивирус/индексатор, папка — cwd живого процесса). */
const busy = (e: unknown): boolean => e instanceof Error && ['EPERM', 'EBUSY', 'ENOTEMPTY'].includes((e as NodeJS.ErrnoException).code ?? '');

/**
 * Убрать временную папку теста (async — для afterEach/cleanup). Внутри rmSync — с повторами (Node повторяет при EPERM/EBUSY/
 * ENOTEMPTY ~5 с): только что закрытый файл ещё держат антивирус и индексатор, выходящий процесс (настоящий Claude Code после
 * q.close()) дописывает файлы в свою папку. Windows: папку, оставшуюся cwd внешнего процесса (SDK там лишь закрывает stdin CLI
 * и убивает его через 5 с), не удалить, пока он не выйдет (EPERM) — сверх повторов rmSync ждём до waitMs; не освободилась —
 * оставляем с предупреждением (она во временном каталоге, тесту не мешает). На POSIX ошибка удаления — ошибка теста: держим сами.
 */
export async function rmTmp(path: string, waitMs = 20_000): Promise<void> {
  const deadline = Date.now() + (POSIX ? 0 : waitMs);
  for (;;) {
    try { rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); return; }
    catch (e) {
      if (POSIX || !busy(e)) throw e;
      if (Date.now() >= deadline) { console.warn(`[test] временная папка занята, оставлена: ${path}`); return; }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** Текст файла с CRLF → LF: checkout на windows-раннере (core.autocrlf=true) даёт \r\n, а спеки ищут в исходниках многострочные фрагменты. */
export function readText(path: string | URL): string {
  return readFileSync(path, 'utf8').replace(/\r\n/g, '\n');
}
