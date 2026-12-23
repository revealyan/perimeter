// Какой Claude Code дать Agent SDK (claude-cli.ts): порядок источников, Windows (PATHEXT, claude.cmd), ошибки старта.
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { POSIX, rmTmp, tmpDir } from '../../../../test/fs.js';
import { CLAUDE_NOT_FOUND, findInPath, platformCli, resolveClaudeCli } from './claude-cli.js';

const dirs: string[] = [];
afterEach(async () => { for (const d of dirs.splice(0)) await rmTmp(d); });
const dir = (tag: string) => { const d = tmpDir(`pm-cli-${tag}-`); dirs.push(d); return d; };
/** папка со «программами»: файлы по именам (mode по умолчанию 0755) */
const binDir = (files: Record<string, number | null>, tag = 'bin') => {
  const d = dir(tag);
  for (const [name, mode] of Object.entries(files)) {
    const p = join(d, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '');
    chmodSync(p, mode ?? 0o755);
  }
  return d;
};
/** ложный бандл в своей папке (<root>/x/y/bundle.mjs); платформенный пакет — в <root>/node_modules (require.resolve вверх его видит) */
const bundleRoot = (platform: NodeJS.Platform, arch: string, withPackage: boolean) => {
  const root = dir('root');
  const from = join(root, 'x', 'y', 'bundle.mjs');
  mkdirSync(dirname(from), { recursive: true });
  writeFileSync(from, '');
  if (withPackage) {
    const pkg = join(root, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${platform}-${arch}`);
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{}');
    writeFileSync(join(pkg, platform === 'win32' ? 'claude.exe' : 'claude'), '');
  }
  return { root, from };
};
const env = (o: Record<string, string | undefined>): NodeJS.ProcessEnv => o;
const linux = { platform: 'linux' as const, arch: 'x64', home: '/nonexistent-home' };
const win = { platform: 'win32' as const, arch: 'x64', home: 'C:\\nonexistent' };

describe('platformCli — бинарь платформенного пакета рядом с бандлом, как ищет SDK', () => {
  it('пакет в node_modules выше бандла → путь к бинарю (linux-x64, musl-кандидат); нет пакета → undefined', () => {
    // ожидание — точный путь через join: resolve возвращает путь с разделителями системы (на Windows — «\»)
    const b = bundleRoot('linux', 'x64', true);
    expect(platformCli(b.from, 'linux', 'x64')).toBe(join(b.root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64', 'claude'));
    const musl = bundleRoot('linux', 'x64', false);
    const pkg = join(musl.root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-x64-musl');
    mkdirSync(pkg, { recursive: true });
    writeFileSync(join(pkg, 'package.json'), '{}');
    writeFileSync(join(pkg, 'claude'), '');
    expect(platformCli(musl.from, 'linux', 'x64')).toBe(join(pkg, 'claude'));
    expect(platformCli(bundleRoot('linux', 'x64', false).from, 'linux', 'x64')).toBeUndefined();
    expect(platformCli(bundleRoot('darwin', 'arm64', true).from, 'linux', 'x64')).toBeUndefined(); // чужая платформа — не наш бинарь
  });
  it('win32 — claude.exe', () => {
    const b = bundleRoot('win32', 'x64', true);
    expect(platformCli(b.from, 'win32', 'x64')).toBe(join(b.root, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-win32-x64', 'claude.exe'));
  });
});

describe('resolveClaudeCli — путь к Claude Code для pathToClaudeCodeExecutable', () => {
  it('PERIMETER_CLI_PATH важнее всего и берётся как есть (packaged-бета: пустую строку тоже отдаём — SDK сам её отсеет)', () => {
    const { from } = bundleRoot('linux', 'x64', true);
    const path = binDir({ claude: 0o755 });
    expect(resolveClaudeCli(env({ PERIMETER_CLI_PATH: '/opt/cli/claude', PERIMETER_CLAUDE_BIN: '/other/claude', PATH: path }), { from, ...linux })).toBe('/opt/cli/claude');
    expect(resolveClaudeCli(env({ PERIMETER_CLI_PATH: '' }), { from, ...linux })).toBe('');
  });

  it('PERIMETER_CLAUDE_BIN — путь к файлу: берём его, даже когда платформенный пакет рядом и в PATH есть claude', () => {
    const { from } = bundleRoot('linux', 'x64', true);
    const own = join(binDir({ 'my-claude': 0o755 }), 'my-claude');
    expect(resolveClaudeCli(env({ PERIMETER_CLAUDE_BIN: own, PATH: binDir({ claude: 0o755 }) }), { from, ...linux })).toBe(own);
    // относительный путь с разделителем — тоже путь
    expect(resolveClaudeCli(env({ PERIMETER_CLAUDE_BIN: ` ${own} ` }), { from, ...linux })).toBe(own);
  });

  it('PERIMETER_CLAUDE_BIN — путь без файла: ошибка старта с путём (а не «native binary failed to launch»)', () => {
    const { from } = bundleRoot('linux', 'x64', true);
    expect(() => resolveClaudeCli(env({ PERIMETER_CLAUDE_BIN: '/no/such/claude' }), { from, ...linux })).toThrow(/Claude Code не найден.*PERIMETER_CLAUDE_BIN.*\/no\/such\/claude/);
  });

  it('платформенный пакет рядом с SDK → undefined: SDK найдёт бинарь сам, PATH не смотрим (бета и сервер v2 не меняются)', () => {
    const { from } = bundleRoot('linux', 'x64', true);
    expect(resolveClaudeCli(env({ PATH: binDir({ claude: 0o755 }) }), { from, ...linux })).toBeUndefined();
  });

  it('нигде нет → понятная ошибка старта сессии', () => {
    const { from } = bundleRoot('linux', 'x64', false);
    expect(() => resolveClaudeCli(env({}), { from, ...linux })).toThrow(CLAUDE_NOT_FOUND);
    expect(CLAUDE_NOT_FOUND).toMatch(/^Claude Code не найден: установите его или задайте PERIMETER_CLAUDE_BIN/);
  });

  it('win32: claude.exe раньше claude.cmd, даже если PATHEXT ставит .CMD вперёд; claude.cmd → цель npm-shim cli.js', () => {
    const { from } = bundleRoot('win32', 'x64', false);
    const both = binDir({ 'claude.cmd': null, 'claude.exe': null, 'node_modules/@anthropic-ai/claude-code/cli.js': null }, 'both');
    expect(resolveClaudeCli(env({ PATH: both, PATHEXT: '.CMD;.EXE' }), { from, ...win })).toBe(join(both, 'claude.exe'));
    const npmOnly = binDir({ 'claude.cmd': null, 'claude': null, 'claude.ps1': null, 'node_modules/@anthropic-ai/claude-code/cli.js': null }, 'npm');
    expect(resolveClaudeCli(env({ PATH: npmOnly, PATHEXT: '.COM;.EXE;.BAT;.CMD' }), { from, ...win })).toBe(join(npmOnly, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'));
    // PATHEXT не задан — расширения системы по умолчанию; переменная может зваться Path
    expect(resolveClaudeCli(env({ Path: npmOnly }), { from, ...win })).toBe(join(npmOnly, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js'));
  });

  it('win32: claude.cmd без цели (не npm) пропускаем — Node не запускает пакетные файлы без shell', () => {
    const { from } = bundleRoot('win32', 'x64', false);
    const lone = binDir({ 'claude.cmd': null }, 'lone');
    expect(findInPath('claude', env({ PATH: lone }), win)).toBeUndefined();
    const next = binDir({ 'claude.exe': null }, 'next');
    expect(resolveClaudeCli(env({ PATH: `${lone};${next}` }), { from, ...win })).toBe(join(next, 'claude.exe'));
  });

  it('win32: платформенный пакет рядом с бандлом → undefined; в PATH без него — claude.exe из папки PATH', () => {
    const withPkg = bundleRoot('win32', 'x64', true);
    const path = binDir({ 'claude.exe': null }, 'path');
    expect(resolveClaudeCli(env({ PATH: path }), { from: withPkg.from, ...win })).toBeUndefined();
    expect(resolveClaudeCli(env({ PATH: path }), { from: bundleRoot('win32', 'x64', false).from, ...win })).toBe(join(path, 'claude.exe'));
  });
});

// Только POSIX: ветка «linux» гоняется на настоящей файловой системе, а абсолютный путь на Windows содержит «C:» — делимиттер
// POSIX «:» резал бы его («C», «\Users\…»), исполняемость через X_OK — тоже POSIX-вещь. Продукт на Windows эту ветку не идёт
// (platform = process.platform), win32-ветка проверена выше.
describe.skipIf(!POSIX)('resolveClaudeCli / findInPath — POSIX: PATH через «:», исполняемость по X_OK', () => {
  it('PERIMETER_CLAUDE_BIN — имя команды: ищем в PATH; нет — ошибка с именем', () => {
    const path = binDir({ cc: 0o755, 'x/other': 0o755 });
    const { from } = bundleRoot('linux', 'x64', false);
    expect(resolveClaudeCli(env({ PERIMETER_CLAUDE_BIN: 'cc', PATH: path }), { from, ...linux })).toBe(join(path, 'cc'));
    expect(() => resolveClaudeCli(env({ PERIMETER_CLAUDE_BIN: 'cc2', PATH: path }), { from, ...linux })).toThrow(/Claude Code не найден.*PERIMETER_CLAUDE_BIN=cc2/);
  });

  it('пакета нет (бандл v2 в приложении) → claude из PATH: первая папка, где он есть', () => {
    const { from } = bundleRoot('linux', 'x64', false);
    const empty = binDir({ 'other-tool': 0o755 }, 'empty');
    const first = binDir({ claude: 0o755 }, 'first');
    const second = binDir({ claude: 0o755 }, 'second');
    expect(resolveClaudeCli(env({ PATH: `${empty}:${first}:${second}` }), { from, ...linux })).toBe(join(first, 'claude'));
    expect(resolveClaudeCli(env({ PATH: `${empty}:${second}` }), { from, ...linux })).toBe(join(second, 'claude'));
    // пустые элементы PATH пропускаются, папка с именем claude — не программа
    const folder = binDir({}, 'folder');
    mkdirSync(join(folder, 'claude'));
    expect(resolveClaudeCli(env({ PATH: `::${folder}:${first}` }), { from, ...linux })).toBe(join(first, 'claude'));
  });

  it('неисполняемый файл в PATH пропускаем (spawn дал бы EACCES)', () => {
    const { from } = bundleRoot('linux', 'x64', false);
    const broken = binDir({ claude: 0o644 }, 'broken');
    const good = binDir({ claude: 0o755 }, 'good');
    expect(resolveClaudeCli(env({ PATH: `${broken}:${good}` }), { from, ...linux })).toBe(join(good, 'claude'));
    expect(() => resolveClaudeCli(env({ PATH: broken }), { from, ...linux })).toThrow(CLAUDE_NOT_FOUND);
  });

  it('нативный установщик: claude нет в PATH — берём из ~/.local/bin', () => {
    const { from } = bundleRoot('linux', 'x64', false);
    const home = dir('home');
    binDirAt(join(home, '.local', 'bin'), { claude: 0o755 });
    const inPath = binDir({ claude: 0o755 }, 'inpath');
    expect(resolveClaudeCli(env({ PATH: '' }), { from, ...linux, home })).toBe(join(home, '.local', 'bin', 'claude'));
    expect(resolveClaudeCli(env({ PATH: inPath }), { from, ...linux, home })).toBe(join(inPath, 'claude')); // PATH раньше
  });

  it('findInPath — та же находка для другого имени (PERIMETER_CLAUDE_BIN=name)', () => {
    const path = binDir({ 'cc-alt': 0o755 });
    expect(findInPath('cc-alt', env({ PATH: path }), linux)).toBe(join(path, 'cc-alt'));
    expect(findInPath('nope', env({ PATH: path }), linux)).toBeUndefined();
  });
});

/** файлы в заданной папке (для ~/.local/bin) */
function binDirAt(d: string, files: Record<string, number | null>) {
  mkdirSync(d, { recursive: true });
  for (const [name, mode] of Object.entries(files)) {
    const p = join(d, name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '');
    chmodSync(p, mode ?? 0o755);
  }
  return d;
}
