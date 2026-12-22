// Хаб-адаптер «бета → хаб» как ребёнок main (задача Н2, 22.12): новый пульт уровня 2 в окне поверх supervisor'а беты,
// серверы не трогаем. Хаб — packages/hub/scripts/hub-main.ts в режиме PERIMETER_UPSTREAM (packaged — бандл
// <resources>/v2/hub.mjs): без хоста движков, один процесс на среду. Для сервера беты он подключается к туннелю
// подключения (ws://127.0.0.1:<localPort>), для «этого компьютера» — к локальному supervisor'у в режиме «порт»
// (ws://127.0.0.1:8791; stdio адаптеру недоступен — кадры идут stdin/stdout окна). Данные хаба — <userData>/beta-hub/<id среды>
// (журналы ленты, поиск, устройства); сессии, проекты и профили — у беты, хаб их только зеркалит. К бете хаб
// переподключается сам (паузы 100 мс → 3 с), сессий не держит — его рестарт их не обрывает.
//
// Жизненный цикл — как V2Local (v2-local.mjs), но компонент один: один запуск за раз (повторные start() ждут его же),
// «стоп» во время подготовки отменяет запуск, события чужого процесса не трогают текущий, упал — перезапуск с паузой
// (1 с, дальше по нарастающей до 30 с), пока не остановили. Готовность — хаб слушает свой порт: пульт в окне
// открывается только тогда (список сессий он запрашивает один раз при первой попытке). Статус строкой и весь вид
// { status, wsUrl, hubPort, upstream, version } — в onStatus.
//
// Ничего здесь не требует Electron: prepare, spawnProc, killTree, onStatus — внедряемые; настоящий prepare —
// makeBetaHubPrepare, всё остальное — чистые функции (beta-hub.spec.mjs).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { portIsFree, portOpen } from './v2-local.mjs';

// ─── Порты ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** предпочитаемый порт хаба-адаптера: 8793 (8790 — бета на сервере, 8791 — локальная бета «порт» и хост v2, 8792 — хаб v2) */
export const BETA_HUB_PORT = 8793;
export const BETA_HUB_RANGE = [8793, 8799];
/** под хаб не отдаём: supervisor беты и v2 (хост/хаб), подключения приложения */
const RESERVED_PORTS = [8790, 8791, 8792, 8795, 8796];

/**
 * Порт хаба среды: предпочитаемый, занят — свободный из диапазона по очереди (мимо зарезервированных и уже занятых
 * хабами других сред — taken). isFree — внедряемая проверка (по умолчанию пробный listen). Нет свободных — ошибка.
 */
export async function pickBetaHubPort({ preferred = BETA_HUB_PORT, isFree = portIsFree, range = BETA_HUB_RANGE, taken = [] } = {}) {
  const all = [];
  for (let p = range[0]; p <= range[1]; p++) all.push(p);
  const candidates = [...new Set([preferred, ...all])].filter((p) => !RESERVED_PORTS.includes(p) && !taken.includes(p));
  for (const p of candidates) {
    if (await isFree(p)) return p;
  }
  throw new Error(`нет свободного порта для хаба беты в ${range[0]}–${range[1]}`);
}

// ─── Что и с чем запускать ─────────────────────────────────────────────────────────────────────────────────────

/** Что запускать: готовые (packaged, npm) — бандл хаба из <resources>/v2 (prepare-pack.mjs, Э2-1); dev — исходники репозитория через tsx. */
export function betaHubCommand({ dist, resourcesDir, repoRoot }) {
  if (dist === 'dev') return { args: ['--import', 'tsx', 'packages/hub/scripts/hub-main.ts'], cwd: repoRoot };
  const dir = join(resourcesDir, 'v2');
  return { args: [join(dir, 'hub.mjs')], cwd: dir };
}

/** id среды в пути папки данных: 'local' или id подключения 'c-xxxxxx' — только так (иначе — ошибка, а не путь). */
const ENV_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

/** Папка данных хаба среды: <userData>/beta-hub/<id среды>. */
export function betaHubDataDir(userData, envId) {
  if (typeof envId !== 'string' || !ENV_ID_RE.test(envId)) throw new Error(`id среды «${envId}» не годится для папки данных`);
  return join(userData, 'beta-hub', envId);
}

/** Переменные, которые хаб-адаптер задаёт сам: наследованные из окружения приложения гасим (чужой хост, публичный адрес, данные). */
const OWN_VARS = [
  'PERIMETER_UPSTREAM', 'PERIMETER_DATA', 'PERIMETER_HUB_PORT', 'PERIMETER_VERSION', 'PERIMETER_DEV_ORIGINS',
  'PERIMETER_HOST_URL', 'PERIMETER_HOST_TOKEN_FILE', 'PERIMETER_PUBLIC_ORIGIN', 'PERIMETER_DEVICES_FILE',
  'PERIMETER_MODELS_FILE', 'PERIMETER_PROFILES_FILE', 'PERIMETER_PROFILES_DIR', 'PERIMETER_PROJECTS_FILE', 'PERIMETER_PROJECTS_ROOT',
];

/**
 * Окружение хаба-адаптера (переменные — в заголовке packages/hub/scripts/hub-main.ts): окружение приложения без
 * переменных хаба/хоста + PERIMETER_UPSTREAM (где бета), PERIMETER_DATA (свои данные), PERIMETER_HUB_PORT, PERIMETER_VERSION;
 * PERIMETER_DEV_ORIGINS — только в dev (окно из исходников; в продукте выключено). Хаб в режиме адаптера ничего не
 * порождает (панели, git и проекты — у беты) — PATH не трогаем.
 */
export function betaHubEnv({ baseEnv = process.env, dataDir, upstream, port, version, dev = false }) {
  const env = {};
  for (const [k, v] of Object.entries(baseEnv)) {
    if (OWN_VARS.includes(k)) continue;
    if (v !== undefined) env[k] = v;
  }
  return {
    ...env,
    PERIMETER_UPSTREAM: upstream,
    PERIMETER_DATA: dataDir,
    PERIMETER_HUB_PORT: String(port),
    PERIMETER_VERSION: version,
    ...(dev ? { PERIMETER_DEV_ORIGINS: '1' } : {}),
  };
}

/**
 * Настоящий prepare для приложения одной среды: порт (его выбирает и бронирует менеджер сред — BetaHubs, чтобы два
 * хаба, стартующие одновременно, не взяли один), папка данных, окружение — и план запуска (что, где, с каким env, как
 * понять готовность).
 */
export function makeBetaHubPrepare({ dist, resourcesDir, repoRoot, userData, envId, version, upstream, baseEnv = process.env }) {
  const dataDir = betaHubDataDir(userData, envId);
  return async function prepare(port) {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const cmd = betaHubCommand({ dist, resourcesDir, repoRoot });
    const env = betaHubEnv({ baseEnv, dataDir, upstream, port, version, dev: dist === 'dev' });
    return { version: version ?? null, hubPort: port, upstream, hub: { ...cmd, env, isReady: () => portOpen(port) } };
  };
}

// ─── Жизненный цикл ─────────────────────────────────────────────────────────────────────────────────────────────

/** По умолчанию — как у V2Local. */
export const DEFAULT_TIMINGS = {
  /** как часто спрашивать «готов?» */
  pollMs: 200,
  /** сколько ждать готовности после запуска процесса (dev-хаб грузится через tsx — секунды) */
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

const SLEEP = (ms) => new Promise((r) => setTimeout(r, ms));
const newCell = () => ({ state: 'down', proc: null, crash: '', lastErr: '', readyAt: null, backoff: 0, timer: null });

/** Вид среды без хаба (спрашивают статус среды, которую не запускали). */
export const BETA_HUB_DOWN = Object.freeze({ status: 'не запущен', wsUrl: null, hubPort: null, upstream: null, version: null });

/**
 * План запуска хаба среды: что и где запускать, с каким окружением, как понять готовность (слушает порт), где бета.
 * @typedef {{ version?: string | null; hubPort: number; upstream: string; hub: { args: string[]; cwd: string; env: Record<string, string>; isReady: () => Promise<boolean> | boolean } }} BetaHubPlan
 */

/** Хаб-адаптер одной среды: план текущего запуска → процесс → готовность (слушает порт) → перезапуски. */
export class BetaHub {
  /**
   * @param {{
   *   prepare: (onStage: (s: string) => void) => Promise<BetaHubPlan>,
   *   spawnProc: (args: string[], cwd: string, env: Record<string, string>) => import('node:child_process').ChildProcess,
   *   killTree: (child: import('node:child_process').ChildProcess) => void,
   *   onStatus?: (view: { status: string; wsUrl: string | null; hubPort: number | null; upstream: string | null; version: string | null }) => void,
   *   onLog?: (line: string) => void,
   *   now?: () => number,
   *   timings?: Partial<Record<keyof typeof DEFAULT_TIMINGS, number>>,
   * }} deps
   */
  constructor(deps) {
    this.deps = deps;
    this.t = { ...DEFAULT_TIMINGS, ...(deps.timings ?? {}) };
    /** план текущего запуска (порт, адрес беты, окружение, команда); null — не запущен */
    this.plan = null;
    this.wanted = false;
    this.starting = null;
    /** номер запуска: stop() аннулирует идущий, его продолжение после await видит чужой номер и выходит */
    this.launchSeq = 0;
    this.version = null;
    this.c = newCell();
    this.status = 'не запущен';
    /** какой вид последний ушёл в onStatus (статус + адрес) */
    this.sent = null;
  }

  now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** Что видеть окну: статус строкой, адрес хаба (null — не запущен), порт, где бета, версия. */
  view() {
    return {
      status: this.status,
      wsUrl: this.plan ? `ws://127.0.0.1:${this.plan.hubPort}` : null,
      hubPort: this.plan?.hubPort ?? null,
      upstream: this.plan?.upstream ?? null,
      version: this.version,
    };
  }

  /** Статус — и вид в onStatus; одинаковый вид повторно не шлём. */
  set(status) {
    this.status = status;
    const view = this.view();
    const key = `${status}\n${view.wsUrl}`;
    if (key === this.sent) return;
    this.sent = key;
    this.deps.onStatus?.(view);
  }

  /** Статус из состояния компонента. */
  refresh() {
    if (!this.wanted || !this.plan) return;
    const c = this.c;
    if (c.state === 'up') return this.set(`запущен · ws://127.0.0.1:${this.plan.hubPort}`);
    if (c.state === 'waiting') return this.set(c.crash);
    this.set('запускается…');
  }

  /**
   * Запустить. Повторные вызовы во время запуска ждут тот же запуск; уже запущен — ничего не делает; после падения
   * (ждёт паузу) — перезапускает не дожидаясь; после «стоп» во время запуска — новый запуск, а не отменённый.
   * Обещание разрешается видом, когда процесс запущен и слушает порт (или отказом «не запущен: …»).
   */
  start() {
    this.wanted = true;
    if (this.starting) return this.starting;
    if (this.plan) {
      if (this.c.state === 'waiting') void this.up();
      return Promise.resolve(this.view());
    }
    const id = ++this.launchSeq;
    const p = this.launch(id);
    this.starting = p.finally(() => { if (this.launchSeq === id) this.starting = null; });
    return this.starting;
  }

  /** Один запуск: подготовка → процесс → готовность. Чужой номер после await — запуск уже отменён (stop), выходим. */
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
    await this.up();
    return this.view();
  }

  /** Поднять процесс; непойманное из зависимостей (spawnProc, killTree) — «не запущен», а не падение main. */
  up() {
    return this.upInner().catch((e) => this.fail(`не запущен: хаб: ${String(e?.message ?? e).slice(0, 160)}`));
  }

  /** Поднять процесс и дождаться готовности (слушает порт). */
  async upInner() {
    const cell = this.c;
    this.clearTimer();
    if (cell.state === 'starting' || cell.state === 'up') return true;
    const plan = this.plan;
    if (!plan || !this.wanted) return false;
    const spec = plan.hub;
    cell.state = 'starting';
    cell.crash = '';
    cell.lastErr = '';
    cell.readyAt = null;
    let child;
    try {
      child = this.deps.spawnProc(spec.args, spec.cwd, spec.env);
    } catch (e) {
      cell.state = 'down';
      return this.fail(`не запущен: хаб не запустился: ${String(e?.message ?? e).slice(0, 160)}`);
    }
    cell.proc = child;
    const current = () => this.wanted && this.c.proc === child;
    const lines = lineBuffer((line) => { if (current()) this.deps.onLog?.(line); });
    child.stdout?.on('data', (d) => { if (current()) lines(d); });
    child.stderr?.on('data', (d) => { if (current()) cell.lastErr = lastLine(d) || cell.lastErr; });
    child.on('error', (err) => {
      if (!current()) return;
      // spawn не удался (нет файла, нет прав) — перезапусками не лечится
      cell.proc = null;
      cell.state = 'down';
      this.fail(`не запущен: хаб не запустился: ${String(err?.message ?? err).slice(0, 160)}`);
    });
    child.on('exit', (code, signal) => { if (current()) this.onExit(code, signal); });
    this.refresh();
    const ok = await this.waitReady(child, spec.isReady);
    if (!current()) return false;
    if (!ok) {
      this.drop(child);
      return this.fail(`не запущен: хаб не поднялся за ${Math.round(this.t.readyTimeoutMs / 1000)} с`);
    }
    cell.state = 'up';
    cell.readyAt = this.now();
    this.refresh();
    return true;
  }

  /** Опрашивать isReady, пока процесс текущий; false — не дождались или процесс уже не наш. */
  async waitReady(child, isReady) {
    const current = () => this.wanted && this.c.proc === child;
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
  onExit(code, signal) {
    const cell = this.c;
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
      if (this.wanted && cell.state === 'waiting') void this.up();
    }, pause);
  }

  /** Отцепить процесс (его события больше не считаются) и остановить дерево. */
  drop(child) {
    const cell = this.c;
    cell.proc = null;
    cell.state = 'down';
    cell.readyAt = null;
    this.deps.killTree(child);
  }

  /** Не запустился (подготовка, spawn, готовность): гасим всё, плана нет — «запустить» начнёт заново. */
  fail(text) {
    this.wanted = false;
    this.kill();
    this.plan = null;
    this.set(text);
    return this.view();
  }

  clearTimer() {
    if (this.c.timer) clearTimeout(this.c.timer);
    this.c.timer = null;
  }

  kill() {
    this.clearTimer();
    const cell = this.c;
    const child = cell.proc;
    cell.proc = null;
    cell.state = 'down';
    cell.crash = '';
    cell.lastErr = '';
    cell.readyAt = null;
    cell.backoff = 0;
    if (child) this.deps.killTree(child);
  }

  /** Остановить (и отменить идущий запуск, и перезапуски); следующий start() — новый запуск. */
  stop() {
    if (!this.plan && !this.starting) return this.view();
    this.wanted = false;
    this.launchSeq++;
    this.starting = null;
    this.kill();
    this.plan = null;
    this.set('остановлен');
    return this.view();
  }
}

/**
 * Хабы всех сред: по одному на среду (id подключения VPS или 'local'). Порт для нового запуска выбирает и бронирует
 * менеджер (мимо портов хабов других сред — запущенных и стартующих: два хаба, стартующие одновременно, не возьмут
 * один), prepareFor(envId, port, onStage) — план этой среды (адрес беты и отказ словами — тоже там). Вид без хаба —
 * «не запущен».
 */
export class BetaHubs {
  /**
   * @param {{
   *   prepareFor: (envId: string, port: number, onStage: (s: string) => void) => Promise<BetaHubPlan>,
   *   isFree?: (port: number) => Promise<boolean>,
   *   spawnProc: import('./beta-hub.mjs').BetaHub['deps']['spawnProc'],
   *   killTree: import('./beta-hub.mjs').BetaHub['deps']['killTree'],
   *   onStatus?: (envId: string, view: ReturnType<BetaHub['view']>) => void,
   *   onLog?: (envId: string, line: string) => void,
   *   now?: () => number,
   *   timings?: Partial<Record<keyof typeof DEFAULT_TIMINGS, number>>,
   * }} deps
   */
  constructor(deps) {
    this.deps = deps;
    /** envId → BetaHub */
    this.hubs = new Map();
    /** envId → порт, выбранный для идущего запуска (бронь до того, как план у хаба установлен) */
    this.reserved = new Map();
    /** выборы порта — по очереди: следующий начинает, когда предыдущий выбрал и забронировал */
    this.picking = Promise.resolve();
  }

  /** Порты, занятые хабами других сред: запущенными (план) и стартующими (бронь). */
  taken(except) {
    const out = [];
    for (const [id, h] of this.hubs) {
      if (id === except || !h.plan) continue;
      out.push(h.plan.hubPort);
    }
    for (const [id, p] of this.reserved) if (id !== except) out.push(p);
    return out;
  }

  /** Выбрать и забронировать порт среды — по очереди с другими выборами (иначе два старта в одном тике не видят друг друга). */
  pickPort(envId) {
    const d = this.deps;
    const p = this.picking.then(async () => {
      const port = await pickBetaHubPort({ isFree: d.isFree ?? portIsFree, taken: this.taken(envId) });
      this.reserved.set(envId, port);
      return port;
    });
    this.picking = p.catch(() => undefined);
    return p;
  }

  hub(envId) {
    let h = this.hubs.get(envId);
    if (!h) {
      const d = this.deps;
      h = new BetaHub({
        prepare: async (onStage) => {
          const port = await this.pickPort(envId);
          try {
            return await d.prepareFor(envId, port, onStage);
          } finally {
            // броня хватает до статуса с адресом (план у хаба) либо отказа/остановки; отменённый запуск (стоп во время
            // подготовки) статуса не шлёт — снимаем в следующем тике
            setTimeout(() => { if (this.hubs.get(envId)?.plan == null) this.reserved.delete(envId); }, 0);
          }
        },
        spawnProc: d.spawnProc,
        killTree: d.killTree,
        onStatus: (view) => {
          if (view.wsUrl !== null || !view.status.startsWith('запускается')) this.reserved.delete(envId);
          d.onStatus?.(envId, view);
        },
        onLog: (line) => d.onLog?.(envId, line),
        ...(d.now ? { now: d.now } : {}),
        ...(d.timings ? { timings: d.timings } : {}),
      });
      this.hubs.set(envId, h);
    }
    return h;
  }

  start(envId) {
    return this.hub(envId).start();
  }

  /** Остановить хаб среды (нет его — вид «не запущен», ошибки нет). */
  stop(envId) {
    this.reserved.delete(envId);
    const h = this.hubs.get(envId);
    return h ? h.stop() : { ...BETA_HUB_DOWN };
  }

  view(envId) {
    const h = this.hubs.get(envId);
    return h ? h.view() : { ...BETA_HUB_DOWN };
  }

  /** Виды всех сред, у которых когда-либо был хаб (окну при загрузке и по подписке). */
  list() {
    return [...this.hubs].map(([connId, h]) => ({ connId, ...h.view() }));
  }

  /** среды, у которых есть хаб (запущен, стартует или стоял — «остановлен»; виду такой среды окно больше не нужно). */
  ids() {
    return [...this.hubs.keys()];
  }

  stopAll() {
    for (const h of this.hubs.values()) h.stop();
  }
}
