// Файл оверлея настроек запуска. Claude Code получает `--settings <путь>` (Options.settings строкой), а не сам JSON:
// в оверлее — креды аккаунта (гасят чужой settings.json общей папки, см. routingEnvOverlay в profiles.ts), а командная
// строка процесса видна всему (`ps`, /proc) — в том числе сессиям, которые печатают её в свои транскрипты.
// Проверено настоящим CLI 2.1.319 (11.12): путь читается и на холодном старте, и на prewarm тёплого процесса.

import { copyFileSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Каталог файлов оверлея — рядом с profiles.json: <данные>/launch (права 0700, файлы 0600 — как profiles.json). */
export function launchSettingsDir(dataDir: string): string {
  return join(dataDir, 'launch');
}

/** Каталог по умолчанию, когда фабрику собрали без явного (~/.perimeter/launch). */
export function defaultLaunchSettingsDir(): string {
  return launchSettingsDir(join(homedir(), '.perimeter'));
}

/** Имя файла по ключу (id сессии, «pool-<аккаунт>»): латиница, цифры, - _ . — остальное заменяем, длина ≤ 120. */
export function launchSettingsKey(key: string): string {
  const safe = key.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
  return safe || 'x';
}

/**
 * Записать оверлей и вернуть путь к файлу. Запись атомарная (временный файл + переименование), права 0600; файл с тем же
 * содержимым не трогаем — Claude Code следит за источниками настроек и перечитывает их при изменении.
 */
export function writeLaunchSettings(dir: string, key: string, settings: Record<string, unknown>): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${launchSettingsKey(key)}.json`);
  const text = `${JSON.stringify(settings)}\n`;
  let same = false;
  try { same = readFileSync(file, 'utf8') === text; } catch { /* файла нет */ }
  if (!same) {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    try {
      renameSync(tmp, file);
    } catch {
      // Windows не даёт заменить файл, который ещё держит другой процесс (антивирус, недавний читатель): пишем поверх
      copyFileSync(tmp, file);
      rmSync(tmp, { force: true });
    }
  }
  return file;
}

/**
 * На старте supervisor: живых процессов с оверлеями нет — каталог очищаем (файл — по одному на сессию, перезаписывается
 * при перезапуске её процесса; после рестарта supervisor старые никому не нужны). Возвращает число убранных файлов;
 * каталога нет — 0.
 */
export function sweepLaunchSettings(dir: string): number {
  let names: string[];
  try { names = readdirSync(dir); } catch { return 0; }
  let n = 0;
  for (const name of names) {
    if (!/\.json(\.\d+\.tmp)?$/.test(name)) continue;
    try { rmSync(join(dir, name), { force: true }); n++; } catch { /* занят или уже нет */ }
  }
  return n;
}
