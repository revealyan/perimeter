// Локальная среда v2 («Этот компьютер» на v2, этап 2 — Э2-2): хост движков и хаб — дочерние процессы main-процесса
// приложения. Окно (Э2-3) получает по IPC статус и адрес хаба и подключается к ws://127.0.0.1:<хаб> само.
//
// Порядок: хост → файл пароля канала (создаёт хост) → хаб. Готовность: хост — пароль на месте и порт канала слушает,
// хаб — слушает свой порт. Упал — перезапуск с паузой (1 с, дальше по нарастающей до 30 с), пока не остановили:
// хост — сам по себе (хаб переподключается к нему сам, паузы 100 мс → 3 с), хаб — так же (движков не держит, его рестарт
// сессий не обрывает). Статус строкой — и весь вид { status, wsUrl, hostPort, hubPort, version } — в onStatus.
//
// Один запуск за раз (повторные start() ждут его же), «стоп» во время подготовки отменяет запуск, события процесса
// учитываются только от текущего — как в local-sup.mjs (там в комментарии история про моргающий статус 23.11).
//
// Ничего здесь не требует Electron: prepare (что, где и с каким окружением запускать), spawnProc, killTree, onStatus —
// внедряемые; настоящий prepare для приложения — makeV2Prepare, всё остальное — чистые функции (v2-local.spec.mjs).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { accountEnvText, accountModelsJson } from './server-install-v2.mjs';
import { localCliPath } from './local-server.mjs';

// ─── Порты ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** Как на сервере: хост движков — 8791, хаб — 8792 (оба слушают только 127.0.0.1). */
export const HOST_PORT = 8791;
export const HUB_PORT = 8792;
/** Заняты — свободные рядом. 8790 (бета на сервере), 8795 и 8796 — заняты подключениями приложения (connections.mjs). */
export const PORT_RANGE = [8791, 8799];
const RESERVED_PORTS = [8790, 8795, 8796];

/** Свободен ли порт (пробный listen на 127.0.0.1) — как portIsFree в connections.mjs. */
export function portIsFree(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/** Слушает ли кто-то порт на 127.0.0.1 (пробное подключение). */
export function portOpen(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(2000, () => { s.destroy(); resolve(false); });
  });
}

/**
 * Порты хоста и хаба: предпочитаемые, заняты — свободные из диапазона по очереди (мимо уже выбранного и занятых
 * подключениями; предпочитаемый порт хаба под хост не отдаём, пока есть другие). isFree — внедряемая проверка
 * (по умолчанию пробный listen). Нет свободных — ошибка.
 */
export async function pickV2Ports({ host = HOST_PORT, hub = HUB_PORT, isFree = portIsFree, range = PORT_RANGE } = {}) {
  const chosen = new Set();
  const all = [];
  for (let p = range[0]; p <= range[1]; p++) all.push(p);
  const ok = (p) => !chosen.has(p) && !RESERVED_PORTS.includes(p);
  const pick = async (preferred, avoid) => {
    const candidates = [...new Set([preferred, ...all])].filter((p) => ok(p) && p !== avoid);
    if (avoid !== undefined) candidates.push(avoid); // только если ничего другого не осталось
    for (const p of candidates) {
      if (await isFree(p)) { chosen.add(p); return p; }
    }
    throw new Error(`нет свободного порта для v2 в ${range[0]}–${range[1]}`);
  };
  const hostPort = await pick(host, hub === host ? undefined : hub);
  const hubPort = await pick(hub);
  return { hostPort, hubPort };
}

// ─── Что и с чем запускать ─────────────────────────────────────────────────────────────────────────────────────

/** Что запускать: готовые (packaged, npm) — бандлы из <resources>/v2 (prepare-pack.mjs, Э2-1); dev — исходники репозитория через tsx. */
export function v2Commands({ dist, resourcesDir, repoRoot }) {
  if (dist === 'dev') {
    return {
      host: { args: ['--import', 'tsx', 'packages/engine-host/scripts/host-main.ts'], cwd: repoRoot },
      hub: { args: ['--import', 'tsx', 'packages/hub/scripts/hub-main.ts'], cwd: repoRoot },
    };
  }
  const dir = join(resourcesDir, 'v2');
  return { host: { args: [join(dir, 'host.mjs')], cwd: dir }, hub: { args: [join(dir, 'hub.mjs')], cwd: dir } };
}

/** Папки, которых нет в PATH окна Electron на macOS (Homebrew, нативный установщик Claude Code, npm-префикс пользователя). */
export function extraPathDirs(home, platform = process.platform) {
  if (platform === 'win32') return [join(home, '.local', 'bin')];
  return ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin'), join(home, '.npm-global', 'bin')];
}

/** PATH дочернего процесса: PATH окружения + недостающие из extraPathDirs в конец (движок ищет claude в PATH и ~/.local/bin). */
export function childPath(env, home = homedir(), platform = process.platform) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const delim = platform === 'win32' ? ';' : ':';
  const parts = String(env[key] ?? '').split(delim).filter(Boolean);
  const add = extraPathDirs(home, platform).filter((d) => !parts.includes(d));
  return [...parts, ...add].join(delim);
}

/**
 * Окружение хоста и хаба v2 — общее (переменные — в заголовках packages/engine-host/scripts/host-main.ts и
 * packages/hub/scripts/hub-main.ts). baseEnv — окружение приложения; его PATH обогащается childPath (под тем же именем:
 * на Windows переменная зовётся Path). PERIMETER_DEV_ORIGINS — только в dev (окно из исходников грузится с vite :5173, хаб
 * пускает такой Origin только с флагом; в продукте выключено — и наследованное гасим). CLI: cliPath — бинарь докачанной
 * беты (PERIMETER_CLI_PATH); иначе переменную не задаём (и наследованную убираем) — движок ищет claude сам (claude-cli.ts).
 * Проекты (Э2-4): PERIMETER_PROJECTS_ROOT — хранилище проектов этого компьютера, как у локальной беты (localSupervisorEnv
 * в local-server.mjs): из окружения приложения, иначе ~/perimeter-projects — общая папка для беты и v2 на одной машине.
 */
export function v2Env({ baseEnv = process.env, home = homedir(), dataDir, hostPort, hubPort, version, dev = false, cliPath, platform = process.platform }) {
  // PATH — под тем же именем, что в окружении приложения (на Windows — Path), иначе в окружении ребёнка окажутся оба
  const pathKey = Object.keys(baseEnv).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const env = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (k === 'PERIMETER_DEV_ORIGINS' || k === 'PERIMETER_CLI_PATH' || k.toLowerCase() === 'path') continue;
    if (v !== undefined) env[k] = v;
  }
  const path = childPath(baseEnv, home, platform);
  if (path) env[pathKey] = path;
  return {
    ...env,
    PERIMETER_DATA: dataDir,
    PERIMETER_HOST_PORT: String(hostPort),
    PERIMETER_HUB_PORT: String(hubPort),
    PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}`,
    PERIMETER_HOST_TOKEN_FILE: join(dataDir, 'host-token'),
    PERIMETER_PROFILES_FILE: join(dataDir, 'profiles.json'),
    PERIMETER_PROFILES_DIR: join(dataDir, 'profiles'),
    PERIMETER_MODELS_FILE: join(dataDir, 'models.json'),
    PERIMETER_PROJECTS_ROOT: baseEnv.PERIMETER_PROJECTS_ROOT ?? join(home, 'perimeter-projects'),
    PERIMETER_VERSION: version,
    ...(dev ? { PERIMETER_DEV_ORIGINS: '1' } : {}),
    ...(cliPath ? { PERIMETER_CLI_PATH: cliPath } : {}),
  };
}

/** Дочерний процесс v2: process.execPath (в Electron это сам electron — без ELECTRON_RUN_AS_NODE поднимет второе окно), stdin закрыт, stdout/stderr — каналы. */
export function spawnNode(args, cwd, env, { execPath = process.execPath } = {}) {
  return spawn(execPath, args, { cwd, env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
}

/**
 * CLI докачанной беты: установлена ли (packaged) — <userData>/local-server/<версия из resources/app-supervisor/manifest.json>
 * с пометкой .installed и бинарь на месте (local-server.mjs). Нет — undefined: движок v2 найдёт claude сам.
 */
export function betaCliPath({ userData, resourcesDir, exists = existsSync, read = (f) => readFileSync(f, 'utf8') }) {
  try {
    const manifest = JSON.parse(read(join(resourcesDir, 'app-supervisor', 'manifest.json')));
    const installDir = join(userData, 'local-server', String(manifest.version ?? ''));
    if (!exists(join(installDir, '.installed'))) return undefined;
    const cli = localCliPath(installDir);
    return exists(cli) ? cli : undefined;
  } catch {
    return undefined;
  }
}

// ─── Аккаунты ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Имя профиля v2 — слаг (реестр хаба и ProfileEnvs хоста пропускают другие); в путь файла оно попадает только таким. */
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Файл «приватный»: временный с правами 0600 → переименование (атомарно, права сохраняются). */
function writePrivate(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  renameSync(tmp, file);
}

/**
 * Профили аккаунтов этого компьютера (~/.perimeter/profiles.json, читает localProfiles) → данные v2, как
 * `perimeter-v2 account add` на сервере (deploy/v2/perimeter-v2-server.sh):
 *   <dataDir>/profiles/<имя>.env   — окружение профиля + модель в слотах, где её нет (accountEnvText), 0600;
 *   <dataDir>/profiles.json        — реестр без секретов { profiles: [{ name, displayName?, description?, model?, models }] }
 *                                     — его читают хаб (AccountStore) и хост (ProfileEnvs);
 *   <dataDir>/models.json          — модель аккаунта по умолчанию, только если задан defaultModel ({ default, models }).
 * Профиль без env (вход подпиской — не в env) файлом не становится. Это зеркало: файлы профилей, которых больше нет,
 * убираются. Профилей нет и папки нет — ничего не создаём. Возвращаются имена — значения в журнал не попадают.
 */
export function syncV2Account({ dataDir, profiles, defaultModel = '' }) {
  const written = [];
  const removed = [];
  const dir = join(dataDir, 'profiles');
  const registryFile = join(dataDir, 'profiles.json');
  const modelsFile = join(dataDir, 'models.json');
  const list = (Array.isArray(profiles) ? profiles : [])
    .filter((p) => p && typeof p === 'object' && typeof p.name === 'string' && NAME_RE.test(p.name))
    .filter((p) => p.env && typeof p.env === 'object' && Object.keys(p.env).length > 0);
  if (list.length === 0 && !defaultModel && !existsSync(dir) && !existsSync(registryFile) && !existsSync(modelsFile)) return { written, removed };
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });

  if (list.length > 0) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const keep = new Set(list.map((p) => `${p.name}.env`));
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.env') || keep.has(f)) continue;
      rmSync(join(dir, f), { force: true });
      removed.push(f.slice(0, -4));
    }
  } else if (existsSync(dir)) {
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.env')) continue;
      rmSync(join(dir, f), { force: true });
      removed.push(f.slice(0, -4));
    }
    try { rmdirSync(dir); } catch { /* не пустая — оставляем */ }
  }

  const entries = [];
  for (const p of list) {
    writePrivate(join(dir, `${p.name}.env`), `${accountEnvText(p)}\n`);
    written.push(p.name);
    const modelsJson = accountModelsJson(p);
    const parsed = modelsJson ? JSON.parse(modelsJson) : { models: [] };
    const desc = typeof p.description === 'string' ? p.description.trim() : '';
    entries.push({
      name: p.name,
      ...(desc ? { displayName: desc.slice(0, 60), description: desc.slice(0, 200) } : {}),
      ...(parsed.default ? { model: parsed.default } : {}),
      models: parsed.models,
    });
  }
  if (entries.length > 0) writePrivate(registryFile, `${JSON.stringify({ profiles: entries }, null, 2)}\n`);
  else rmSync(registryFile, { force: true });
  const model = typeof defaultModel === 'string' ? defaultModel.trim() : '';
  if (model) writePrivate(modelsFile, `${JSON.stringify({ default: model, models: [{ id: model }] }, null, 2)}\n`);
  else rmSync(modelsFile, { force: true });
  return { written, removed };
}

/** Файл пароля канала на месте и не пуст (readHostToken требует ≥ 16 знаков; хост пишет атомарно). */
export function tokenReady(file) {
  try { return statSync(file).size >= 16; } catch { return false; }
}

/**
 * Настоящий prepare для приложения: порты, данные, аккаунты, окружение — и план запуска (что, где, с каким env, как понять
 * готовность). profiles вызывается на каждом старте (файл профилей мог измениться), cliPath — тоже (бета могла докачаться).
 */
export function makeV2Prepare(o) {
  return async function prepare() {
    const { hostPort, hubPort } = await pickV2Ports({ ...(o.ports ?? {}), isFree: o.isFree ?? portIsFree });
    mkdirSync(o.dataDir, { recursive: true, mode: 0o700 });
    syncV2Account({ dataDir: o.dataDir, profiles: o.profiles(), defaultModel: o.defaultModel });
    const cmds = v2Commands({ dist: o.dist, resourcesDir: o.resourcesDir, repoRoot: o.repoRoot });
    const env = v2Env({
      baseEnv: o.baseEnv ?? process.env, home: o.home ?? homedir(), dataDir: o.dataDir, hostPort, hubPort,
      version: o.version, dev: o.dist === 'dev', cliPath: o.cliPath?.(),
    });
    const tokenFile = env.PERIMETER_HOST_TOKEN_FILE;
    return {
      version: o.version ?? null,
      hostPort,
      hubPort,
      host: { ...cmds.host, env, isReady: async () => tokenReady(tokenFile) && portOpen(hostPort) },
      hub: { ...cmds.hub, env, isReady: () => portOpen(hubPort) },
    };
  };
}

// ─── Жизненный цикл ─────────────────────────────────────────────────────────────────────────────────────────────

const COMPONENTS = ['host', 'hub'];
const LABEL = { host: 'хост', hub: 'хаб' };
const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));

/** По умолчанию: */
export const DEFAULT_TIMINGS = {
  /** как часто спрашивать компонент «готов?» */
  pollMs: 200,
  /** сколько ждать готовности компонента после запуска процесса (хост в dev грузится через tsx — секунды) */
  readyTimeoutMs: 30_000,
  /** пауза перед перезапуском упавшего: от и до, с ростом в два раза */
  restartMinMs: 1_000,
  restartMaxMs: 30_000,
  /** прожил столько после готовности — следующий перезапуск снова с минимальной паузы */
  stableMs: 60_000,
};

/** Последняя содержательная строка куска stderr: сообщения об ошибке, а не кадры стека. */
function lastLine(chunk) {
  const lines = String(chunk).split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== '');
  const msg = [...lines].reverse().find((l) => !/^at\s/.test(l));
  return (msg ?? lines.at(-1) ?? '').slice(0, 160);
}

/** Разрезать поток stdout на строки (куски приходят не по границам). */
function lineBuffer(onLine) {
  let buf = '';
  return (chunk) => {
    buf += String(chunk);
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      if (line.trim() !== '') onLine(line);
    }
  };
}

const newCell = () => ({ state: 'down', proc: null, crash: '', lastErr: '', readyAt: null, backoff: 0, timer: null });

export class V2Local {
  /**
   * @param {{
   *   prepare: () => Promise<{ version?: string | null; hostPort: number; hubPort: number; host: { args: string[]; cwd: string; env: Record<string, string>; isReady: () => Promise<boolean> | boolean }; hub: same }>,
   *   spawnProc: (args: string[], cwd: string, env: Record<string, string>) => import('node:child_process').ChildProcess,
   *   killTree: (child: import('node:child_process').ChildProcess) => void,
   *   onStatus?: (view: { status: string; wsUrl: string | null; hostPort: number | null; hubPort: number | null; version: string | null }) => void,
   *   onLog?: (name: 'host' | 'hub', line: string) => void,
   *   now?: () => number,
   *   timings?: Partial<Record<keyof typeof DEFAULT_TIMINGS, number>>,
   * }} deps
   */
  constructor(deps) {
    this.deps = deps;
    this.t = { ...DEFAULT_TIMINGS, ...(deps.timings ?? {}) };
    /** план текущего запуска (порты, окружение, команды); null — не запущен */
    this.plan = null;
    this.wanted = false;
    this.starting = null;
    /** номер запуска: stop() аннулирует идущий, его продолжение после await видит чужой номер и выходит */
    this.launchSeq = 0;
    this.version = null;
    /** @type {Record<'host' | 'hub', ReturnType<typeof newCell>>} */
    this.c = { host: newCell(), hub: newCell() };
    this.status = 'не запущен';
    /** какой вид последний ушёл в onStatus (статус + адрес) */
    this.sent = null;
  }

  now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** Что видеть окну: статус строкой, адрес хаба (null — не запущен), порты, версия. */
  view() {
    return {
      status: this.status,
      wsUrl: this.plan ? `ws://127.0.0.1:${this.plan.hubPort}` : null,
      hostPort: this.plan?.hostPort ?? null,
      hubPort: this.plan?.hubPort ?? null,
      version: this.version,
    };
  }

  /** Статус — и вид в onStatus; одинаковый вид (статус и адрес) повторно не шлём: «запускается…» иначе уходит по разу на каждый шаг. */
  set(status) {
    this.status = status;
    const view = this.view();
    const key = `${status}\n${view.wsUrl}`;
    if (key === this.sent) return;
    this.sent = key;
    this.deps.onStatus?.(view);
  }

  /** Статус из состояния компонентов (вызывается после каждого изменения). */
  refresh() {
    if (!this.wanted || !this.plan) return;
    const { host, hub } = this.c;
    if (host.state === 'up' && hub.state === 'up') return this.set(`запущен · ws://127.0.0.1:${this.plan.hubPort}`);
    const waiting = host.state === 'waiting' ? host : hub.state === 'waiting' ? hub : null;
    if (waiting) return this.set(waiting.crash);
    this.set('запускается…');
  }

  /**
   * Запустить. Повторные вызовы во время запуска ждут тот же запуск; уже запущен — ничего не делает; после падения
   * (ждёт паузу) — перезапускает не дожидаясь; после «стоп» во время запуска — новый запуск, а не отменённый.
   * Обещание разрешается видом, когда хаб запущен (статус «запущен» приходит позже, когда хаб начнёт слушать — через onStatus).
   */
  start() {
    this.wanted = true;
    if (this.starting) return this.starting;
    if (this.plan) {
      for (const n of COMPONENTS) if (this.c[n].state === 'waiting') void this.up(n);
      return Promise.resolve(this.view());
    }
    const id = ++this.launchSeq;
    const p = this.launch(id);
    this.starting = p.finally(() => { if (this.launchSeq === id) this.starting = null; });
    return this.starting;
  }

  /** Один запуск: подготовка → хост (до готовности) → хаб. Чужой номер после await — запуск уже отменён (stop), выходим. */
  async launch(id) {
    this.set('запускается…');
    let plan;
    try {
      plan = await this.deps.prepare((s) => { if (this.wanted && !this.plan && this.launchSeq === id) this.set(s); });
    } catch (e) {
      if (id !== this.launchSeq) return this.view();
      return this.fail(`не запущен: ${String(e?.message ?? e).slice(0, 160)}`);
    }
    if (id !== this.launchSeq || !this.wanted) return this.view(); // пока готовились, попросили остановить — не запускаем
    this.plan = plan;
    this.version = plan.version ?? null;
    await this.up('host');
    return this.view();
  }

  /** Поднять компонент; непойманное из зависимостей (spawnProc, killTree) — «не запущен», а не падение main. */
  up(name) {
    return this.upInner(name).catch((e) => this.fail(`не запущен: ${LABEL[name]}: ${String(e?.message ?? e).slice(0, 160)}`));
  }

  /** Поднять компонент (и дождаться готовности); хаб — только когда хост готов. */
  async upInner(name) {
    const cell = this.c[name];
    this.clearTimer(name);
    if (cell.state === 'starting' || cell.state === 'up') return true;
    const plan = this.plan;
    if (!plan || !this.wanted) return false;
    const spec = plan[name];
    cell.state = 'starting';
    cell.crash = '';
    cell.lastErr = '';
    cell.readyAt = null;
    let child;
    try {
      child = this.deps.spawnProc(spec.args, spec.cwd, spec.env);
    } catch (e) {
      cell.state = 'down';
      return this.fail(`не запущен: ${LABEL[name]} не запустился: ${String(e?.message ?? e).slice(0, 160)}`);
    }
    cell.proc = child;
    const current = () => this.wanted && this.c[name].proc === child;
    const lines = lineBuffer((line) => { if (current()) this.deps.onLog?.(name, line); });
    child.stdout?.on('data', (d) => { if (current()) lines(d); });
    child.stderr?.on('data', (d) => { if (current()) cell.lastErr = lastLine(d) || cell.lastErr; });
    child.on('error', (err) => {
      if (!current()) return;
      // spawn не удался (нет файла, нет прав) — перезапусками не лечится
      cell.proc = null;
      cell.state = 'down';
      this.fail(`не запущен: ${LABEL[name]} не запустился: ${String(err?.message ?? err).slice(0, 160)}`);
    });
    child.on('exit', (code, signal) => { if (current()) this.onExit(name, code, signal); });
    this.refresh();
    const ok = await this.waitReady(name, child, spec.isReady);
    if (!current()) return false;
    if (!ok) {
      this.drop(name, child);
      return this.fail(`не запущен: ${LABEL[name]} не поднялся за ${Math.round(this.t.readyTimeoutMs / 1000)} с`);
    }
    cell.state = 'up';
    cell.readyAt = this.now();
    this.refresh();
    if (name === 'host' && this.wanted && this.c.hub.state === 'down') void this.up('hub');
    return true;
  }

  /** Опрашивать isReady, пока процесс текущий; false — не дождались или процесс уже не наш. */
  async waitReady(name, child, isReady) {
    const current = () => this.wanted && this.c[name].proc === child;
    const attempts = Math.max(1, Math.ceil(this.t.readyTimeoutMs / this.t.pollMs));
    for (let i = 0; i < attempts; i++) {
      if (!current()) return false;
      let ok = false;
      try { ok = await isReady(); } catch { /* не готов — спросим ещё */ }
      if (!current()) return false;
      if (ok) return true;
      await SLEEP(this.t.pollMs);
    }
    return false;
  }

  /** Процесс вышел сам, пока его хотели видеть живым: статус с причиной, перезапуск через паузу. */
  onExit(name, code, signal) {
    const cell = this.c[name];
    cell.proc = null;
    if (!this.wanted) return;
    const how = code === null || code === undefined ? `сигнал ${signal ?? '?'}` : `код ${code}`;
    cell.crash = `упал (${how})${cell.lastErr ? `: ${cell.lastErr}` : ''}`;
    cell.state = 'waiting';
    if (cell.readyAt !== null && this.now() - cell.readyAt >= this.t.stableMs) cell.backoff = 0;
    const pause = cell.backoff || this.t.restartMinMs;
    cell.backoff = Math.min(pause * 2, this.t.restartMaxMs);
    this.refresh();
    cell.timer = setTimeout(() => {
      cell.timer = null;
      if (this.wanted && cell.state === 'waiting') void this.up(name);
    }, pause);
  }

  /** Отцепить процесс от компонента (его события больше не считаются) и остановить дерево. */
  drop(name, child) {
    const cell = this.c[name];
    cell.proc = null;
    cell.state = 'down';
    cell.readyAt = null;
    this.deps.killTree(child);
  }

  /** Не запустился (подготовка, spawn, готовность): гасим всё, окружения нет — «запустить» начнёт заново. */
  fail(text) {
    this.wanted = false;
    this.killAll();
    this.plan = null;
    this.set(text);
    return this.view();
  }

  clearTimer(name) {
    const cell = this.c[name];
    if (cell.timer) clearTimeout(cell.timer);
    cell.timer = null;
  }

  killAll() {
    for (const n of COMPONENTS) {
      this.clearTimer(n);
      const cell = this.c[n];
      const child = cell.proc;
      cell.proc = null;
      cell.state = 'down';
      cell.crash = '';
      cell.lastErr = '';
      cell.readyAt = null;
      cell.backoff = 0;
      if (child) this.deps.killTree(child);
    }
  }

  /** Остановить оба дерева (и отменить идущий запуск, и перезапуски); следующий start() — новый запуск. */
  stop() {
    if (!this.plan && !this.starting) return this.view();
    this.wanted = false;
    this.launchSeq++;
    this.starting = null;
    this.killAll();
    this.plan = null;
    this.set('остановлен');
    return this.view();
  }
}
