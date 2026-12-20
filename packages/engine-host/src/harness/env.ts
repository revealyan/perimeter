// Мелочи, которые рантаймам харнесов в хосте нужны от окружения (копия беты: accounts.ts splitCmd/resolveClaudeBin,
// envProbe.ts runEnv/versionOfOutput/agentSdkVersion — без тяги модулей supervisor'а в хост движков).
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { platformCli } from '@perimeter/engine';

/** Строка команды → argv (кавычки одинарные и двойные, как у shell): «node "путь с пробелом.mjs" --x». */
export function splitCmd(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]!);
  return out;
}

/**
 * Бинарь Claude Code для `--version` реестра: PERIMETER_CLAUDE_BIN (можно «node путь/к/скрипту» — для тестов и стенда),
 * иначе платформенный пакет рядом с SDK, иначе `claude` из PATH. То же, что resolveClaudeCli адаптера (packages/engine),
 * но массивом argv и без бросков: не ответит на --version — реестр покажет installed: false.
 */
export function resolveClaudeBin(env: NodeJS.ProcessEnv = process.env): string[] {
  const own = env['PERIMETER_CLAUDE_BIN'];
  if (own && own.trim()) return splitCmd(own.trim());
  const found = platformCli(import.meta.url, process.platform, process.arch);
  return found ? [found] : ['claude'];
}

/** Запуск без shell; env — добавка к окружению процесса; ненулевой код — не исключение. */
export type Runner = (cmd: string, args: string[], timeoutMs: number, env?: Record<string, string>) => Promise<{ code: number | null; stdout: string; stderr: string }>;
export const runEnv: Runner = (cmd, args, timeoutMs, env) => new Promise((resolve) => {
  execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, encoding: 'utf8', ...(env ? { env: { ...process.env, ...env } } : {}) }, (err, stdout, stderr) => {
    resolve({ code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err && typeof (err as { code?: unknown }).code !== 'number' ? String(err.message) : '') });
  });
});

/** Первая строка вывода (версии печатают и в stdout, и в stderr). */
const first = (r: { stdout: string; stderr: string }): string => (r.stdout.trim() || r.stderr.trim()).split(/\r?\n/)[0]?.trim() ?? '';
const ver = (s: string): string | undefined => /(\d+\.\d+(?:\.\d+)?)/.exec(s)?.[1];
/** Версия из ответа `<bin> --version` (число x.y.z в первой строке); нет — undefined. */
export function versionOfOutput(r: { stdout: string; stderr: string }): string | undefined { return ver(first(r)); }

/** Версия Agent SDK (ставится вместе с хостом движков); нет пакета — undefined. */
export function agentSdkVersion(): string | undefined {
  try {
    let dir = dirname(createRequire(import.meta.url).resolve('@anthropic-ai/claude-agent-sdk'));
    for (let i = 0; i < 4 && !existsSync(join(dir, 'package.json')); i++) dir = dirname(dir);
    return (JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { version?: string }).version;
  } catch {
    return undefined;
  }
}

/** Версия, которой хост представляется харнесам в рукопожатии (clientInfo.version): PERIMETER_VERSION процесса, иначе «v2». */
export function hostVersion(): string { return process.env['PERIMETER_VERSION'] ?? 'v2'; }
