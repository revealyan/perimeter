// Сборка релиза v2 (срез «бандлы и релизный канал»): то, что уезжает на сервер одним архивом.
//   hub.mjs host.mjs pair.mjs update.mjs   — бандлы esbuild (по одному файлу на точку входа)
//   package.json package-lock.json         — только то, что в файл не собирается: Agent SDK под платформу (ставит npm ci)
//   manifest.json build.env                — версия, закреплённые Node и Caddy (установщик сверяет суммы)
//   perimeter-v2-server.sh Caddyfile       — установщик и шаблон прокси
//   web/                                   — прод-сборка пульта (статика для прокси)
// Версия: PERIMETER_VERSION (тег v2.0.0-pre.N → 2.0.0-pre.N) или 2.0.0-dev.<8 знаков хэша содержимого>.
// Запуск: node deploy/v2/build.mjs [папка вывода] [--web-dist <готовая сборка пульта>] → «<версия> <папка>».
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

/** Файлы релиза на сервере (кроме web/). */
export const RELEASE_FILES = ['hub.mjs', 'host.mjs', 'pair.mjs', 'update.mjs', 'package.json', 'package-lock.json', 'manifest.json', 'build.env', 'perimeter-v2-server.sh', 'Caddyfile'];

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

export async function buildV2({ outRoot = defaultOutRoot(), version = process.env['PERIMETER_VERSION'] ?? '', webDist } = {}) {
  const runtime = JSON.parse(readFileSync(join(repoRoot, 'packages', 'supervisor', 'server', 'runtime.json'), 'utf8'));
  const caddy = JSON.parse(readFileSync(join(here, 'caddy.json'), 'utf8'));
  const rootLock = JSON.parse(readFileSync(join(repoRoot, 'package-lock.json'), 'utf8'));
  // хосту нужен Agent SDK под платформу сервера (в бандле — только его обёртка); терминал (node-pty) — срез 3
  const deps = serverDeps(rootLock, ['@anthropic-ai/claude-agent-sdk-linux-x64', '@anthropic-ai/claude-agent-sdk-linux-arm64']);
  const externals = ['node-pty', 'bufferutil', 'utf-8-validate'];
  const [hub, host, pair, update] = await Promise.all([
    bundle('packages/hub/scripts/hub-main.ts', 'hub.mjs', externals),
    bundle('packages/engine-host/scripts/host-main.ts', 'host.mjs', externals),
    bundle('packages/hub/scripts/pair.ts', 'pair.mjs', externals),
    bundle('packages/hub/scripts/update-main.ts', 'update.mjs', externals),
  ]);
  const script = lf(readFileSync(join(here, 'perimeter-v2-server.sh'), 'utf8'));
  const caddyfile = lf(readFileSync(join(here, 'Caddyfile'), 'utf8'));

  const h = createHash('sha256');
  for (const part of [hub, host, pair, update, script, caddyfile, JSON.stringify(deps), JSON.stringify(runtime.node), JSON.stringify(caddy)]) h.update(part).update('\0');
  const hash = h.digest('hex').slice(0, 8);
  const ver = releaseVersion(version, hash);

  const dir = join(outRoot, ver);
  if (existsSync(join(dir, 'manifest.json'))) return { version: ver, dir };
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });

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

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const argv = process.argv.slice(2);
  const wd = argv.indexOf('--web-dist');
  const outArg = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--web-dist');
  const { version, dir } = await buildV2({ outRoot: outArg !== undefined ? resolve(outArg) : defaultOutRoot(), ...(wd >= 0 ? { webDist: argv[wd + 1] } : {}) });
  console.log(`${version} ${dir}`);
}
