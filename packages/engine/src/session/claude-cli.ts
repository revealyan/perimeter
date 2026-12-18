// Какой Claude Code (CLI) дать Agent SDK — чистая функция без SDK и без shell (юнит-тест — claude-cli.spec.ts).
// SDK сам ищет бинарь платформенного пакета (@anthropic-ai/claude-agent-sdk-<os>-<arch>) рядом со своим файлом; в бандле
// (host.mjs приложения, supervisor.mjs) платформенного пакета рядом нет — тогда путь задаём явно (pathToClaudeCodeExecutable).
// Порядок:
//   1. PERIMETER_CLI_PATH — как есть (packaged-приложение беты: бинарь докачанного пакета, apps/desktop/main/local-server.mjs)
//   2. PERIMETER_CLAUDE_BIN — явное: путь к файлу (должен существовать) или имя команды (ищем в PATH, как claude)
//   3. платформенный пакет рядом с SDK — SDK найдёт сам, ничего не задаём (dev-дерево, сервер v2; бета не меняется)
//   4. `claude` из PATH пользователя — бандл v2 в приложении (этап 2): платформенного CLI в установщике нет
//   5. ~/.local/bin — нативный установщик Claude Code (окно macOS получает PATH без папок пользователя)
// Ничего не нашлось — ошибка старта сессии с внятным текстом, а не «native binary … failed to launch» от SDK.

import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';

/** Текст ошибки, когда CLI не нашёлся нигде (в начале — чтобы узнать в UI и журнале). */
export const CLAUDE_NOT_FOUND = 'Claude Code не найден: установите его или задайте PERIMETER_CLAUDE_BIN (путь к claude)';

export interface ClaudeCliDeps {
  /** откуда резолвить пакеты: import.meta.url адаптера — в бандле это сам бандл, в исходниках packages/engine; в тестах — путь к файлу */
  from?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  /** домашняя папка (нативный установщик кладёт claude в ~/.local/bin); по умолчанию — os.homedir() */
  home?: string;
}

/** Файл (символическая ссылка раскрывается) и не папка. */
function isFile(p: string): boolean {
  try { return statSync(p).isFile(); } catch { return false; }
}

/** На POSIX файл ещё должен быть исполняемым: иначе spawn падает с EACCES. */
function isExecutable(p: string): boolean {
  try { accessSync(p, constants.X_OK); return true; } catch { return false; }
}

/**
 * Бинарь платформенного пакета рядом с from — так же, как его ищет SDK (require.resolve от своей папки, os/arch процесса;
 * на Linux второй кандидат — musl). Нет пакета — undefined.
 */
export function platformCli(from: string, platform: NodeJS.Platform, arch: string): string | undefined {
  const exe = platform === 'win32' ? 'claude.exe' : 'claude';
  const names = [`@anthropic-ai/claude-agent-sdk-${platform}-${arch}`];
  if (platform === 'linux') names.push(`@anthropic-ai/claude-agent-sdk-linux-${arch}-musl`);
  const req = createRequire(from);
  for (const n of names) {
    try {
      const p = req.resolve(`${n}/${exe}`);
      if (isFile(p)) return p;
    } catch { /* пакета нет — дальше */ }
  }
  return undefined;
}

const delimiterOf = (platform: NodeJS.Platform) => (platform === 'win32' ? ';' : ':');

/** Папки, где ищем: PATH (на Windows переменная может зваться Path), затем ~/.local/bin. */
function searchDirs(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string): string[] {
  const path = env['PATH'] ?? env['Path'] ?? '';
  return [...path.split(delimiterOf(platform)).filter(Boolean), join(home, '.local', 'bin')];
}

/** Расширения для Windows по PATHEXT (как в системе, по умолчанию); исполняемые (.EXE, .COM) — раньше пакетных (.CMD, .BAT). */
function searchExts(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string[] {
  if (platform !== 'win32') return [''];
  const exts = (env['PATHEXT'] ?? '.COM;.EXE;.BAT;.CMD').split(';').map((x) => x.trim().toLowerCase()).filter((x) => x.startsWith('.'));
  const rank = (e: string) => (e === '.exe' ? 0 : e === '.com' ? 1 : e === '.cmd' ? 2 : e === '.bat' ? 3 : 4);
  return [...new Set(exts)].sort((a, b) => rank(a) - rank(b));
}

/**
 * Программа name в папках поиска: файл с расширением из PATHEXT (win32) или без него; на POSIX — исполняемый.
 * Пакетные файлы Windows (.cmd/.bat — npm ставит claude.cmd) Node без shell не запускает (CVE-2024-27980, EINVAL) —
 * берём то, что запускают они: npm-shim всегда ведёт на node_modules/@anthropic-ai/claude-code/cli.js, его SDK запустит
 * нодой (pathToClaudeCodeExecutable с .js). Цели нет — пропускаем.
 */
export function findInPath(name: string, env: NodeJS.ProcessEnv, d: ClaudeCliDeps = {}): string | undefined {
  const platform = d.platform ?? process.platform;
  const dirs = searchDirs(env, platform, d.home ?? homedir());
  const exts = searchExts(env, platform);
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = join(dir, name + ext);
      if (!isFile(p)) continue;
      if (ext === '.cmd' || ext === '.bat') {
        const js = join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
        if (isFile(js)) return js;
        continue;
      }
      if (platform !== 'win32' && !isExecutable(p)) continue;
      return p;
    }
  }
  return undefined;
}

/**
 * Путь к Claude Code для pathToClaudeCodeExecutable; undefined — SDK найдёт бинарь сам (платформенный пакет рядом).
 * Бросает Error с CLAUDE_NOT_FOUND, когда CLI нет нигде или PERIMETER_CLAUDE_BIN указывает не туда.
 */
export function resolveClaudeCli(env: NodeJS.ProcessEnv = process.env, d: ClaudeCliDeps = {}): string | undefined {
  const platform = d.platform ?? process.platform;
  // 1. как раньше: packaged-бета передаёт путь к докачанному бинарю (пустая строка — тоже как раньше, SDK её отсеет)
  const cli = env['PERIMETER_CLI_PATH'];
  if (cli !== undefined) return cli;
  // 2. явное указание: путь к файлу либо имя команды
  const own = env['PERIMETER_CLAUDE_BIN']?.trim();
  if (own) {
    if (isAbsolute(own) || /[\\/]/.test(own)) {
      if (isFile(own)) return own;
      throw new Error(`${CLAUDE_NOT_FOUND}: PERIMETER_CLAUDE_BIN указывает на несуществующий файл ${own}`);
    }
    const p = findInPath(own, env, d);
    if (p !== undefined) return p;
    throw new Error(`${CLAUDE_NOT_FOUND}: PERIMETER_CLAUDE_BIN=${own} нет в PATH`);
  }
  // 3. платформенный пакет рядом с SDK — SDK справится сам
  if (platformCli(d.from ?? import.meta.url, platform, d.arch ?? process.arch) !== undefined) return undefined;
  // 4–5. claude пользователя
  const found = findInPath('claude', env, d);
  if (found !== undefined) return found;
  throw new Error(CLAUDE_NOT_FOUND);
}
