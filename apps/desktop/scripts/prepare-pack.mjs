// Подготовка ресурсов упаковки: всё раскладывается плоско в apps/desktop/resources, оттуда electron-builder кладёт
// в <resources>/<имя> (пути ищет main-процесс).
//   app-supervisor/  локальный бандл supervisor'а (supervisor.mjs + lock для докачки движка) — тем же сборщиком, что серверный
//   app-server/     выкатка на VPS (Linux): packaged не собирает из исходников
//   v2/             «Этот компьютер» на v2 (этап 2): бандлы хаба и хоста (deploy/v2/build.mjs, вариант --app) + JS Agent SDK
//                    (npm ci --omit=dev --omit=optional по lock из репозитория; платформенного CLI нет — claude пользователя
//                    из PATH, packages/engine/src/session/claude-cli.ts) + node-pty (Э3-2, терминал: готовые сборки darwin/
//                    win32 едут в пакете; install-скрипт не запускается — --ignore-scripts: на машине без gcc/make/python3
//                    npm ci не падает, linux без сборки — запасной pipe-режим; prebuilds чужих платформ убираются);
//                    node_modules ставится сюда же
//   web/            прод-сборка пульта v2 (apps/web) — окно показывает её для серверов Perimeter v2 (app://perimeter)
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { buildLocal, buildServer } from '../../../packages/supervisor/scripts/build-server.mjs';
import { APP_FILES, buildV2App } from '../../../deploy/v2/build.mjs';

const here = import.meta.dirname;
const out = resolve(here, '..', 'resources');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// version-папку бандла → плоско в целевую папку (версия остаётся в manifest.json, её читает main)
function flatten({ version, dir }, dest) {
  mkdirSync(dest, { recursive: true });
  for (const f of readdirSync(dir)) cpSync(join(dir, f), join(dest, f));
  rmSync(dir, { recursive: true, force: true });
}

const mb = (n) => `${(n / 1048576).toFixed(1)} МБ`;
function dirSize(dir) {
  let total = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) total += dirSize(p);
    else if (e.isFile()) total += statSync(p).size;
  }
  return total;
}

// npm — напрямую через node (на Windows `npm` без shell не находится), как vite ниже; нет npm-cli.js рядом с node — сам `npm`
// ignoreScripts — не запускать install-скрипты пакетов (v2: node-pty ставится без сборки — готовые prebuilds в пакете)
function npmCi(dir, { ignoreScripts = false } = {}) {
  const args = ['ci', '--omit=dev', '--omit=optional', '--no-audit', '--no-fund', ...(ignoreScripts ? ['--ignore-scripts'] : [])];
  const cli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
  const r = existsSync(cli)
    ? spawnSync(process.execPath, [cli, ...args], { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' })
    : spawnSync('npm', args, { cwd: dir, stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', shell: process.platform === 'win32' });
  if (r.error || r.status !== 0) throw new Error(`npm ci в ${dir} не удался: ${(r.stderr ?? r.error?.message ?? '').slice(-400)}`);
}

/**
 * node-pty в resources/v2 облегчить: prebuilds чужих платформ не нужны (мак собирает arm64 и x64 из одного prepare-pack —
 * обе архитектуры своей платформы держим), исходники для сборки (src, deps/winpty, third_party/conpty — 4 МБ) — тоже:
 * install-скрипты не запускаются (--ignore-scripts), из исходников на машине пользователя ничего не собирается;
 * рантайму нужны lib/ и prebuilds/<платформа>-<arch>/ (utils.js · loadNativeModule).
 */
function prunePty(dir, platform) {
  const pty = join(dir, 'node_modules', 'node-pty');
  if (!existsSync(pty)) return { prebuilds: 0, sources: 0 };
  let prebuilds = 0;
  const root = join(pty, 'prebuilds');
  if (existsSync(root)) {
    for (const name of readdirSync(root)) {
      if (name.startsWith(`${platform}-`)) continue;
      prebuilds += dirSize(join(root, name));
      rmSync(join(root, name), { recursive: true, force: true });
    }
  }
  let sources = 0;
  for (const d of ['src', 'deps', 'third_party']) {
    const p = join(pty, d);
    if (!existsSync(p)) continue;
    sources += dirSize(p);
    rmSync(p, { recursive: true, force: true });
  }
  return { prebuilds, sources };
}

const local = await buildLocal({ outRoot: out });
flatten(local, join(out, 'app-supervisor')); // локальная среда (Windows)
const server = await buildServer({ outRoot: out });
flatten(server, join(out, 'app-server')); // выкатка на VPS (Linux): packaged не собирает из исходников
// v2 для «Этот компьютер»: бандлы + JS Agent SDK (5 МБ: без платформенного CLI и без пиров SDK — они инлайнены в host.mjs)
// + node-pty (готовые сборки); без install-скриптов — на машине пользователя без инструментов сборки npm ci проходит
const v2 = await buildV2App({ outRoot: out });
const v2dir = join(out, 'v2');
flatten(v2, v2dir);
for (const f of APP_FILES) if (!existsSync(join(v2dir, f))) throw new Error(`в бандле v2 нет ${f}`);
npmCi(v2dir, { ignoreScripts: true });
rmSync(join(v2dir, 'node_modules', '.bin'), { recursive: true, force: true }); // симлинки bin'ов в установщике не нужны
const pruned = prunePty(v2dir, process.platform);
const ptyOk = existsSync(join(v2dir, 'node_modules', 'node-pty', 'prebuilds', `${process.platform}-${process.arch}`, 'pty.node'));
if (!ptyOk) console.log(`v2: у node-pty нет готовой сборки для ${process.platform}-${process.arch} — терминал local-хоста пойдёт запасным путём`);
// пульт v2 (apps/web): прод-сборка едет в resources/web — окно показывает её для серверов Perimeter v2 (app://perimeter)
// vite — напрямую через node (на Windows `npm` без shell не находится), тем же билдом, что и `npm run build -w @perimeter/web`
const repo = resolve(here, '..', '..', '..');
const web = spawnSync(process.execPath, [join(repo, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], { cwd: join(repo, 'apps', 'web'), stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8' });
if (web.status !== 0) throw new Error(`пульт v2 не собрался: ${(web.stderr ?? '').slice(-400)}`);
cpSync(resolve(here, '..', '..', 'web', 'dist'), join(out, 'web'), { recursive: true });
console.log(`app-supervisor: ${local.version}; app-server: ${server.version}; v2: ${v2.version} · ${mb(dirSize(v2dir))} (node_modules ${mb(dirSize(join(v2dir, 'node_modules')))}, node-pty ${mb(dirSize(join(v2dir, 'node_modules', 'node-pty')))}: без чужих prebuilds −${mb(pruned.prebuilds)}, без исходников −${mb(pruned.sources)}); web → ${out}`);
