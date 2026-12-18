// Сборка v2: то, что уезжает на сервер одним архивом, и вариант для приложения (этап 2, «Этот компьютер» на v2).
// Серверный релиз — buildV2 (node deploy/v2/build.mjs [папка] [--web-dist <готовая сборка пульта>]):
//   hub.mjs host.mjs pair.mjs update.mjs   — бандлы esbuild (по одному файлу на точку входа)
//   package.json package-lock.json         — только то, что в файл не собирается: Agent SDK под платформу и node-pty
//                                            (optional: ставит npm ci; не собрался без gcc/make/python3 — терминал
//                                            запасным путём, как в бете) — срез 3, Э3-2
//   manifest.json build.env                — версия, закреплённые Node и Caddy (установщик сверяет суммы)
//   perimeter-v2-server.sh Caddyfile       — установщик и шаблон прокси
//   web/                                   — прод-сборка пульта (статика для прокси)
// Для приложения — buildV2App (флаг --app; зовёт apps/desktop/scripts/prepare-pack.mjs): hub.mjs, host.mjs, package.json,
// package-lock.json (JS Agent SDK — без платформенного CLI: его заменяет claude пользователя из PATH, см.
// packages/engine/src/session/claude-cli.ts; node-pty — готовые сборки darwin/win32 едут в пакете, install-скрипт не
// нужен: prepare-pack ставит с --ignore-scripts, на linux без инструментов сборки npm ci не падает — запасной pipe-режим)
// и manifest.json; без pair/update, установщика, Caddy и web/.
// Версия: PERIMETER_VERSION (тег v2.0.0-pre.N → 2.0.0-pre.N) или 2.0.0-dev.<8 знаков хэша содержимого>.
// Запуск: node deploy/v2/build.mjs [папка вывода] [--web-dist <папка>] [--app] → «<версия> <папка>».
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lockEntry, serverDeps } from '../../packages/supervisor/scripts/build-server.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '..', '..');
export const defaultOutRoot = () => join(repoRoot, 'dist', 'v2');
const AGENT_SDK = '@anthropic-ai/claude-agent-sdk';
/** Терминал (Э3-2): нативный модуль, в бандл не собирается, грузится лениво (panels/terminal.ts · loadNodePty). */
export const NODE_PTY = 'node-pty';

/** Файлы релиза на сервере (кроме web/). */
export const RELEASE_FILES = ['hub.mjs', 'host.mjs', 'pair.mjs', 'update.mjs', 'package.json', 'package-lock.json', 'manifest.json', 'build.env', 'perimeter-v2-server.sh', 'Caddyfile'];
/** Файлы бандла v2 для приложения (resources/v2; node_modules кладёт туда же npm ci в prepare-pack). */
export const APP_FILES = ['hub.mjs', 'host.mjs', 'package.json', 'package-lock.json', 'manifest.json'];

const lf = (s) => s.replace(/\r\n/g, '\n');

/** Один бандл ESM для Node 22+; CJS-зависимости зовут require() — в бандле он наш. */
async function bundle(entry, outfile, externals = []) {
  const r = await build({
    entryPoints: [join(repoRoot, entry)], bundle: true, platform: 'node', format: 'esm', target: 'node22', write: false, outfile,
    external: externals, banner: { js: "import { createRequire as __perimeterRequire } from 'node:module'; const require = __perimeterRequire(import.meta.url);" },
    legalComments: 'none', logLevel: 'silent',
  });
  return r.outputFiles[0].text;
}

/** Версия релиза: из окружения (тег) или дев-сборка с хэшем содержимого. */
export function releaseVersion(envVersion, contentHash) {
  return envVersion || `2.0.0-dev.${contentHash}`;
}

/** Папка <outRoot>/<версия>: уже собрана — возвращаем как есть (по содержимому), иначе чистая. */
function releaseDir(outRoot, ver) {
  const dir = join(outRoot, ver);
  if (existsSync(join(dir, 'manifest.json'))) return { dir, exists: true };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  return { dir, exists: false };
}

function hashOf(parts) {
  const h = createHash('sha256');
  for (const part of parts) h.update(part).update('\0');
  return h.digest('hex').slice(0, 8);
}

/**
 * Lock приложения из lock-файла репозитория: JS Agent SDK и node-pty (Э3-2). Без платформенного CLI (optionalDependencies:
 * его заменяет `claude` пользователя — packages/engine/src/session/claude-cli.ts) и без peer-зависимостей (zod,
 * @anthropic-ai/sdk, @modelcontextprotocol/sdk): в бандле они уже инлайнены esbuild, из node_modules в рантайме ничего
 * не импортируется, а замыкание пиров весит 61 МБ (typescript приезжает через json-schema-to-ts) против 5 МБ у одного
 * SDK. Поле peerDependencies из записи убрано: иначе npm ci требует пиров в lock («Missing … from lock file»).
 * node-pty — обычная зависимость (не optional: prepare-pack ставит с --omit=optional, а готовые сборки darwin/win32
 * едут внутри пакета), с его зависимостями (node-addon-api — только заголовки для сборки, в рантайме не нужен, но
 * npm ci сверяет замыкание); install-скрипт node-pty (prebuild || node-gyp rebuild) prepare-pack не запускает
 * (--ignore-scripts): на машине пользователя без инструментов сборки npm ci не падает, linux без сборки — pipe-режим.
 * Возвращает { dependencies: имя → версия (package.json корня), packages: записи package-lock.json }.
 */
export function appDeps(rootLock) {
  const e = lockEntry(rootLock, AGENT_SDK);
  if (!e?.version || !e.resolved || !e.integrity) throw new Error(`в package-lock.json нет ${AGENT_SDK} с resolved/integrity`);
  const { dev: _d, peer: _p, devOptional: _o, optionalDependencies: _od, peerDependencies: _pd, ...rest } = e;
  const packages = { [`node_modules/${AGENT_SDK}`]: rest };
  const dependencies = { [AGENT_SDK]: e.version };
  // node-pty с транзитивными зависимостями — как serverDeps, но без пометки optional
  const queue = [NODE_PTY];
  const seen = new Set();
  while (queue.length > 0) {
    const n = queue.shift();
    if (seen.has(n)) continue;
    seen.add(n);
    const d = lockEntry(rootLock, n);
    if (!d?.version || !d.resolved || !d.integrity) throw new Error(`в package-lock.json нет ${n} с resolved/integrity`);
    const { dev: _dd, peer: _pp, devOptional: _oo, optional: _opt, ...dRest } = d;
    packages[`node_modules/${n}`] = dRest;
    for (const dep of Object.keys(d.dependencies ?? {})) queue.push(dep);
  }
  dependencies[NODE_PTY] = lockEntry(rootLock, NODE_PTY).version;
  return { dependencies, packages };
}

export async function buildV2({ outRoot = defaultOutRoot(), version = process.env['PERIMETER_VERSION'] ?? '', webDist } = {}) {
  const runtime = JSON.parse(readFileSync(join(repoRoot, 'packages', 'supervisor', 'server', 'runtime.json'), 'utf8'));
  const caddy = JSON.parse(readFileSync(join(here, 'caddy.json'), 'utf8'));
  const rootLock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  // хосту нужен Agent SDK под платформу сервера (в бандле — сам SDK, бинарь он ищет рядом с собой); node-pty (Э3-2) —
  // терминал с настоящим pty: optional, ставит npm ci; без gcc/make/python3 не собрался — запасной путь (script/pipe)
  const deps = serverDeps(rootLock, ['@anthropic-ai/claude-agent-sdk-linux-x64', '@anthropic-ai/claude-agent-sdk-linux-arm64', NODE_PTY]);
  const externals = ['node-pty', 'bufferutil', 'utf-8-validate'];
  const [hub, host, pair, update] = await Promise.all([
    bundle('packages/hub/scripts/hub-main.ts', 'hub.mjs', externals),
    bundle('packages/engine-host/scripts/host-main.ts', 'host.mjs', externals),
    bundle('packages/hub/scripts/pair.ts', 'pair.mjs', externals),
    bundle('packages/hub/scripts/update-main.ts', 'update.mjs', externals),
  ]);
  const script = lf(readFileSync(join(here, 'perimeter-v2-server.sh'), 'utf8'));
  const caddyfile = lf(readFileSync(join(here, 'Caddyfile'), 'utf8'));

  const hash = hashOf([hub, host, pair, update, script, caddyfile, JSON.stringify(deps), JSON.stringify(runtime.node), JSON.stringify(caddy)]);
  const ver = releaseVersion(version, hash);
  const { dir, exists } = releaseDir(outRoot, ver);
  if (exists) return { version: ver, dir };

  // пульт: прод-сборка (или готовая папка — для быстрых пересборок)
  const web = webDist ? resolve(webDist) : join(repoRoot, 'apps', 'web', 'dist');
  if (!webDist) {
    const r = spawnSync('npm', ['run', 'build', '-w', '@perimeter/web'], { cwd: repoRoot, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
    if (r.status !== 0) throw new Error(`пульт не собрался: ${(r.stderr ?? '').slice(-400)}`);
  }
  cpSync(web, join(dir, 'web'), { recursive: true });

  const sdk = lockEntry(rootLock, '@anthropic-ai/claude-agent-sdk')?.version ?? '';
  const files = {
    'hub.mjs': hub, 'host.mjs': host, 'pair.mjs': pair, 'update.mjs': update,
    'package.json': `${JSON.stringify({ name: 'perimeter-v2', version: ver, private: true, type: 'module', optionalDependencies: deps.optionalDependencies }, null, 2)}\n`,
    'package-lock.json': `${JSON.stringify({
      name: 'perimeter-v2', version: ver, lockfileVersion: 3, requires: true,
      packages: { '': { name: 'perimeter-v2', version: ver, optionalDependencies: deps.optionalDependencies }, ...deps.packages },
    }, null, 2)}\n`,
    'manifest.json': `${JSON.stringify({ version: ver, hash, node: runtime.node, caddy: { version: caddy.version, sha256: caddy.sha256, sha512: caddy.sha512 }, agentSdk: sdk, packages: deps.optionalDependencies }, null, 2)}\n`,
    'build.env': [
      `VERSION=${ver}`, `HASH=${hash}`, `NODE_VERSION=${runtime.node.version}`, `NODE_SHA256_X64=${runtime.node.sha256['linux-x64']}`, `NODE_SHA256_ARM64=${runtime.node.sha256['linux-arm64']}`,
      `CADDY_VERSION=${caddy.version}`, `CADDY_SHA256=${caddy.sha256}`, `CADDY_SHA512=${caddy.sha512}`, '',
    ].join('\n'),
    'perimeter-v2-server.sh': script,
    'Caddyfile': caddyfile,
  };
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, 'utf8');
  return { version: ver, dir };
}

/**
 * Вариант для приложения (apps/desktop/resources/v2): бандлы хаба и хоста теми же точками входа и lock с JS Agent SDK
 * и node-pty — без платформенного CLI (его заменяет `claude` пользователя из PATH: packages/engine, resolveClaudeCli;
 * node_modules ставит npm ci --ignore-scripts --omit=dev --omit=optional в prepare-pack — готовые сборки node-pty
 * darwin/win32 едут в пакете, install-скрипт не нужен). Без пульта: для v2-серверов окно возит resources/web.
 */
export async function buildV2App({ outRoot = defaultOutRoot(), version = process.env['PERIMETER_VERSION'] ?? '' } = {}) {
  const rootLock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  const deps = appDeps(rootLock);
  const externals = ['node-pty', 'bufferutil', 'utf-8-validate'];
  const [hub, host] = await Promise.all([
    bundle('packages/hub/scripts/hub-main.ts', 'hub.mjs', externals),
    bundle('packages/engine-host/scripts/host-main.ts', 'host.mjs', externals),
  ]);
  const hash = hashOf([hub, host, JSON.stringify(deps), 'app']);
  const ver = releaseVersion(version, hash);
  const { dir, exists } = releaseDir(outRoot, ver);
  if (exists) return { version: ver, dir };

  const name = 'perimeter-v2-desktop';
  const files = {
    'hub.mjs': hub, 'host.mjs': host,
    'package.json': `${JSON.stringify({ name, version: ver, private: true, type: 'module', dependencies: deps.dependencies }, null, 2)}\n`,
    'package-lock.json': `${JSON.stringify({
      name, version: ver, lockfileVersion: 3, requires: true,
      packages: { '': { name, version: ver, dependencies: deps.dependencies }, ...deps.packages },
    }, null, 2)}\n`,
    'manifest.json': `${JSON.stringify({ version: ver, hash, target: 'desktop-local', agentSdk: deps.dependencies[AGENT_SDK], packages: deps.dependencies }, null, 2)}\n`,
  };
  for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, f), text, 'utf8');
  return { version: ver, dir };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const wd = argv.indexOf('--web-dist');
  const outArg = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--web-dist');
  const opts = outArg !== undefined ? { outRoot: resolve(outArg) } : {};
  const { version, dir } = argv.includes('--app')
    ? await buildV2App(opts)
    : await buildV2({ ...opts, ...(wd >= 0 ? { webDist: argv[wd + 1] } : {}) });
  console.log(`${version} ${dir}`);
}
