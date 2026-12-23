// Хаб-адаптер «бета → хаб» как ребёнок main (задача Н2): порты, команды, окружение и папка данных — чистые функции;
// жизненный цикл — на фейковом spawnProc (EventEmitter с stdout/stderr/exit) и поддельных таймерах: «запущен» с адресом,
// один запуск за раз, падения с перезапуском, «стоп» на каждом этапе; менеджер — по одному хабу на среду.
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BETA_HUB_DOWN, BETA_HUB_PORT, BETA_HUB_RANGE, BetaHub, BetaHubs, betaHubCommand, betaHubDataDir, betaHubEnv, makeBetaHubPrepare, pickBetaHubPort } from './beta-hub.mjs';

const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'beta-hub-'));
  dirs.push(d);
  return d;
};

describe('хаб беты: порты', () => {
  const free = (busy) => async (p) => !busy.has(p);

  it('по умолчанию 8793 (8790 — бета на сервере, 8791 — локальная бета и хост v2, 8792 — хаб v2)', async () => {
    expect(await pickBetaHubPort({ isFree: free(new Set()) })).toBe(8793);
    expect(BETA_HUB_PORT).toBe(8793);
    expect(BETA_HUB_RANGE).toEqual([8793, 8799]);
  });

  it('занят — соседний по порядку; зарезервированные (8795, 8796 — подключения) и занятые хабами других сред — мимо', async () => {
    expect(await pickBetaHubPort({ isFree: free(new Set([8793])) })).toBe(8794);
    expect(await pickBetaHubPort({ isFree: free(new Set([8793, 8794])), taken: [8797] })).toBe(8798);
    expect(await pickBetaHubPort({ isFree: free(new Set([8793, 8794])), taken: [8797, 8798] })).toBe(8799);
    // диапазон кончился — предпочитаемый не повторяем, всё занято — ошибка
    const asked = [];
    await expect(pickBetaHubPort({ isFree: async (p) => { asked.push(p); return false; } })).rejects.toThrow('нет свободного порта для хаба беты в 8793–8799');
    expect(asked).toEqual([8793, 8794, 8797, 8798, 8799]);
  });

  it('настоящий пробный listen: занят → false, свободен → сосед', async () => {
    const server = net.createServer();
    await new Promise((r) => server.listen(8793, '127.0.0.1', r));
    try {
      expect(await pickBetaHubPort()).toBe(8794);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });
});

describe('хаб беты: что и с чем запускать', () => {
  it('готовые — бандл <resources>/v2/hub.mjs из своей папки; dev — исходники репозитория через tsx', () => {
    expect(betaHubCommand({ dist: 'packaged', resourcesDir: '/res', repoRoot: '/repo' })).toEqual({ args: [join('/res', 'v2', 'hub.mjs')], cwd: join('/res', 'v2') });
    expect(betaHubCommand({ dist: 'npm', resourcesDir: '/npm', repoRoot: '/repo' })).toEqual({ args: [join('/npm', 'v2', 'hub.mjs')], cwd: join('/npm', 'v2') });
    expect(betaHubCommand({ dist: 'dev', resourcesDir: '/res', repoRoot: '/repo' })).toEqual({ args: ['--import', 'tsx', 'packages/hub/scripts/hub-main.ts'], cwd: '/repo' });
  });

  it('данные — <userData>/beta-hub/<id среды>; id — только слаг (иначе ошибка, а не путь)', () => {
    expect(betaHubDataDir('/ud', 'local')).toBe(join('/ud', 'beta-hub', 'local'));
    expect(betaHubDataDir('/ud', 'c-1a2b3c')).toBe(join('/ud', 'beta-hub', 'c-1a2b3c'));
    expect(() => betaHubDataDir('/ud', '../x')).toThrow('не годится для папки данных');
    expect(() => betaHubDataDir('/ud', '')).toThrow('не годится');
    expect(() => betaHubDataDir('/ud', 'a/b')).toThrow();
  });

  it('окружение packaged: где бета, свои данные, порт, версия; наследованные переменные хаба/хоста гасим; без dev-режима; PATH как был', () => {
    const env = betaHubEnv({
      baseEnv: { PATH: '/usr/bin', HOME: '/home/u', PERIMETER_DEV_ORIGINS: '1', PERIMETER_HOST_URL: 'ws://elsewhere:1', PERIMETER_PUBLIC_ORIGIN: 'https://p.example', PERIMETER_DATA: '/alien', PERIMETER_PROJECTS_ROOT: '/alien-projects', PERIMETER_CLI_PATH: '/cli' },
      dataDir: '/ud/beta-hub/c-1', upstream: 'ws://127.0.0.1:8801', port: 8793, version: '0.3.34',
    });
    expect(env).toEqual({
      PATH: '/usr/bin', HOME: '/home/u', PERIMETER_CLI_PATH: '/cli',
      PERIMETER_UPSTREAM: 'ws://127.0.0.1:8801', PERIMETER_DATA: '/ud/beta-hub/c-1', PERIMETER_HUB_PORT: '8793', PERIMETER_VERSION: '0.3.34',
    });
    expect(env.PERIMETER_DEV_ORIGINS).toBeUndefined();
    expect(env.PERIMETER_HOST_URL).toBeUndefined();
  });

  it('окружение dev: PERIMETER_DEV_ORIGINS=1; локальная бета — порт 8791', () => {
    const env = betaHubEnv({ baseEnv: { PATH: '/usr/bin' }, dataDir: '/d', upstream: 'ws://127.0.0.1:8791', port: 8794, version: 'v', dev: true });
    expect(env).toMatchObject({ PERIMETER_DEV_ORIGINS: '1', PERIMETER_UPSTREAM: 'ws://127.0.0.1:8791', PERIMETER_HUB_PORT: '8794' });
  });

  it('makeBetaHubPrepare: порт (его выбрал менеджер), папка данных, окружение, готовность = слушает порт', async () => {
    const ud = tmp();
    const prepare = makeBetaHubPrepare({ dist: 'dev', resourcesDir: '/res', repoRoot: '/repo', userData: ud, envId: 'c-1', version: '0.3.34', upstream: 'ws://127.0.0.1:8801', baseEnv: { PATH: '/usr/bin', PERIMETER_DEV_ORIGINS: '1' } });
    const plan = await prepare(8794);
    expect(plan).toEqual({
      version: '0.3.34', hubPort: 8794, upstream: 'ws://127.0.0.1:8801',
      hub: { args: ['--import', 'tsx', 'packages/hub/scripts/hub-main.ts'], cwd: '/repo', env: expect.objectContaining({ PERIMETER_UPSTREAM: 'ws://127.0.0.1:8801', PERIMETER_DATA: join(ud, 'beta-hub', 'c-1'), PERIMETER_HUB_PORT: '8794', PERIMETER_VERSION: '0.3.34', PERIMETER_DEV_ORIGINS: '1' }), isReady: expect.any(Function) },
    });
    expect(existsSync(join(ud, 'beta-hub', 'c-1'))).toBe(true);
    expect(await plan.hub.isReady()).toBe(false);
    const server = net.createServer();
    await new Promise((r) => server.listen(8794, '127.0.0.1', r));
    try {
      expect(await plan.hub.isReady()).toBe(true);
    } finally {
      await new Promise((r) => server.close(r));
    }
    // packaged: бандл и без dev-режима
    const shipped = await makeBetaHubPrepare({ dist: 'packaged', resourcesDir: '/res', repoRoot: '/repo', userData: ud, envId: 'local', version: '0', upstream: 'ws://127.0.0.1:8791', baseEnv: { PATH: '/usr/bin' } })(8793);
    expect(shipped.hubPort).toBe(8793);
    expect(shipped.hub.args).toEqual([join('/res', 'v2', 'hub.mjs')]);
    expect(shipped.hub.env.PERIMETER_DEV_ORIGINS).toBeUndefined();
    expect(shipped.hub.env.PERIMETER_DATA).toBe(join(ud, 'beta-hub', 'local'));
  });
});

// ─── Жизненный цикл ─────────────────────────────────────────────────────────────────────────────────────────────

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  return c;
}

const plan = (ready, extra = {}) => ({
  version: '0.3.34', hubPort: 18793, upstream: 'ws://127.0.0.1:18801',
  hub: { args: ['hub.mjs'], cwd: '/r', env: {}, isReady: async () => ready.hub },
  ...extra,
});

/** Микрозадачи без таймеров: prepare и первый опрос готовности разгоняются ими. */
const tick = async (n = 10) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

function harness({ gate = null, failPrepare = false, spawnThrows = false } = {}) {
  const spawned = [];
  const killed = [];
  const views = [];
  const logs = [];
  const ready = { hub: false };
  const clock = { t: 0 };
  const count = { prepares: 0 };
  const hub = new BetaHub({
    prepare: async () => {
      count.prepares++;
      if (gate) await gate;
      if (failPrepare) throw new Error('подключению «xxl» с новым интерфейсом нужен транспорт «порт»');
      return plan(ready);
    },
    spawnProc: () => {
      if (spawnThrows) throw new Error('spawn ENOENT');
      const c = fakeChild();
      spawned.push(c);
      return c;
    },
    killTree: (c) => killed.push(c),
    onStatus: (v) => views.push(v),
    onLog: (l) => logs.push(l),
    now: () => clock.t,
    timings: { pollMs: 100, readyTimeoutMs: 5_000, restartMinMs: 1_000, restartMaxMs: 4_000, stableMs: 60_000 },
  });
  return { hub, spawned, killed, views, logs, ready, clock, count };
}

/** Довести до «запущен»: всё готово сразу. */
async function running(h) {
  h.ready.hub = true;
  await h.hub.start();
  await tick();
  expect(h.hub.status).toBe('запущен · ws://127.0.0.1:18793');
}

describe('хаб беты: жизненный цикл', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('запуск → «запускается…» → слушает порт → «запущен · ws://…»; вид для окна с адресом и бетой', async () => {
    const h = harness();
    const p = h.hub.start();
    expect(h.hub.status).toBe('запускается…');
    await tick();
    expect(h.spawned).toHaveLength(1);
    expect(h.views.at(-1)).toEqual({ status: 'запускается…', wsUrl: 'ws://127.0.0.1:18793', hubPort: 18793, upstream: 'ws://127.0.0.1:18801', version: '0.3.34' });
    h.ready.hub = true;
    await vi.advanceTimersByTimeAsync(100);
    await p;
    expect(h.hub.view()).toEqual({ status: 'запущен · ws://127.0.0.1:18793', wsUrl: 'ws://127.0.0.1:18793', hubPort: 18793, upstream: 'ws://127.0.0.1:18801', version: '0.3.34' });
    expect(h.killed).toEqual([]);
  });

  it('пять «запустить» во время запуска — один процесс; уже запущен — «запустить» ничего не делает', async () => {
    const h = harness();
    h.ready.hub = true;
    const calls = [h.hub.start(), h.hub.start(), h.hub.start(), h.hub.start(), h.hub.start()];
    expect(new Set(calls).size).toBe(1);
    await Promise.all(calls);
    await tick();
    await h.hub.start();
    expect(h.spawned).toHaveLength(1);
    expect(h.count.prepares).toBe(1);
  });

  it('строки stdout хаба — построчно в onLog', async () => {
    const h = harness();
    const p = h.hub.start();
    await tick();
    h.spawned[0].stdout.emit('data', '[hub] режим адаптера «бета → хаб»: порт 18793 · да');
    h.spawned[0].stdout.emit('data', 'нные /x\n[hub] ещё\n');
    expect(h.logs).toEqual(['[hub] режим адаптера «бета → хаб»: порт 18793 · данные /x', '[hub] ещё']);
    h.hub.stop();
    await vi.advanceTimersByTimeAsync(100);
    await p;
  });

  it('упал — «упал (код N): последняя строка stderr», через 1 с перезапуск, снова «запущен»; адрес в виду не пропадает', async () => {
    const h = harness();
    await running(h);
    h.ready.hub = false;
    h.spawned[0].stderr.emit('data', 'Error: listen EADDRINUSE: address already in use 127.0.0.1:18793\n    at Server.setupListenListen [as _listen2] (node:net:1911:19)\n');
    h.spawned[0].emit('exit', 1);
    expect(h.hub.status).toBe('упал (код 1): Error: listen EADDRINUSE: address already in use 127.0.0.1:18793');
    expect(h.hub.view().wsUrl).toBe('ws://127.0.0.1:18793');
    await vi.advanceTimersByTimeAsync(999);
    expect(h.spawned).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.spawned).toHaveLength(2);
    expect(h.hub.status).toBe('запускается…');
    h.ready.hub = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(h.hub.status).toBe('запущен · ws://127.0.0.1:18793');
    expect(h.killed).toEqual([]);
    // убит сигналом — «упал (сигнал SIGKILL)»
    h.ready.hub = false;
    h.spawned[1].emit('exit', null, 'SIGKILL');
    expect(h.hub.status).toBe('упал (сигнал SIGKILL)');
    await vi.advanceTimersByTimeAsync(1_999); // пауза выросла: 2 с (прожил меньше stableMs)
    expect(h.spawned).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.spawned).toHaveLength(3);
  });

  it('пауза растёт: 1 с → 2 с → 4 с; «запустить» во время паузы — перезапуск сразу; прожил спокойно — снова 1 с', async () => {
    const h = harness();
    await running(h);
    h.ready.hub = false;
    const crash = (i) => h.spawned[i].emit('exit', 1);
    crash(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.spawned).toHaveLength(2);
    crash(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.spawned).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.spawned).toHaveLength(3);
    crash(2);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(h.spawned).toHaveLength(4);
    crash(3);
    expect(h.hub.status).toBe('упал (код 1)');
    await h.hub.start();
    expect(h.spawned).toHaveLength(5);
    h.ready.hub = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(h.hub.status).toBe('запущен · ws://127.0.0.1:18793');
    h.clock.t = 70_000;
    h.ready.hub = false;
    h.spawned[4].emit('exit', 1);
    await vi.advanceTimersByTimeAsync(1_000); // не 2 с
    expect(h.spawned).toHaveLength(6);
  });

  it('«стоп» гасит процесс, отменяет перезапуски; выходы убитых статус не трогают; после — новый запуск со своим prepare', async () => {
    const h = harness();
    await running(h);
    const first = h.spawned[0];
    h.hub.stop();
    expect(h.killed).toEqual([first]);
    expect(h.hub.view()).toEqual({ status: 'остановлен', wsUrl: null, hubPort: null, upstream: null, version: '0.3.34' });
    first.emit('exit', 1);
    first.emit('exit', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.hub.status).toBe('остановлен');
    expect(h.spawned).toHaveLength(1);
    h.hub.stop();
    expect(h.hub.status).toBe('остановлен');
    await running(h);
    expect(h.count.prepares).toBe(2);
    expect(h.spawned).toHaveLength(2);
  });

  it('«стоп» во время подготовки — процесс не запускается, «остановлен»; «стоп» и сразу «запустить» — новый запуск, а не отменённый', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const h = harness({ gate });
    const p1 = h.hub.start();
    h.hub.stop();
    expect(h.hub.status).toBe('остановлен');
    release();
    await p1;
    expect(h.spawned).toHaveLength(0);
    expect(h.hub.view()).toEqual({ status: 'остановлен', wsUrl: null, hubPort: null, upstream: null, version: null });
    // стоп и старт во время подготовки: старый запуск после prepare выходит, запускает только новый
    let release2;
    const gate2 = new Promise((r) => { release2 = r; });
    const h2 = harness({ gate: gate2 });
    const q1 = h2.hub.start();
    h2.hub.stop();
    h2.ready.hub = true;
    const q2 = h2.hub.start();
    expect(q2).not.toBe(q1);
    release2();
    await q1;
    await q2;
    await tick();
    expect(h2.count.prepares).toBe(2);
    expect(h2.spawned).toHaveLength(1);
    expect(h2.killed).toEqual([]);
    expect(h2.hub.status).toBe('запущен · ws://127.0.0.1:18793');
  });

  it('«стоп» во время ожидания готовности — процесс убит, обещание запуска выходит', async () => {
    const h = harness();
    const p = h.hub.start();
    await tick();
    expect(h.spawned).toHaveLength(1);
    h.hub.stop();
    expect(h.killed).toEqual([h.spawned[0]]);
    h.ready.hub = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await p;
    expect(h.hub.status).toBe('остановлен');
  });

  it('не поднялся за отведённое время — «не запущен: хаб не поднялся за N с», процесс убит, адреса нет; «запустить» начинает заново', async () => {
    const h = harness();
    const p = h.hub.start();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.hub.status).toBe('запускается…');
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(h.hub.status).toBe('не запущен: хаб не поднялся за 5 с');
    expect(h.killed).toEqual([h.spawned[0]]);
    expect(h.hub.view()).toEqual({ status: 'не запущен: хаб не поднялся за 5 с', wsUrl: null, hubPort: null, upstream: null, version: '0.3.34' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.spawned).toHaveLength(1); // не перезапускаем — ждём «запустить»
    await running(h);
    expect(h.spawned).toHaveLength(2);
  });

  it('подготовка не удалась (stdin-транспорт, порты) — «не запущен: …» словами причины, процессов нет, повтор возможен', async () => {
    const h = harness({ failPrepare: true });
    await h.hub.start();
    expect(h.hub.status).toBe('не запущен: подключению «xxl» с новым интерфейсом нужен транспорт «порт»');
    expect(h.spawned).toHaveLength(0);
    expect(h.hub.view().wsUrl).toBeNull();
    expect(h.views.at(-1).status).toBe('не запущен: подключению «xxl» с новым интерфейсом нужен транспорт «порт»');
  });

  it('процесс не запускается (spawn бросил / событие error) — «не запущен: хаб не запустился: …», без бесконечных попыток', async () => {
    const h = harness({ spawnThrows: true });
    await h.hub.start();
    expect(h.hub.status).toBe('не запущен: хаб не запустился: spawn ENOENT');
    const h2 = harness();
    const p = h2.hub.start();
    await tick();
    h2.spawned[0].emit('error', new Error('spawn electron EACCES'));
    expect(h2.hub.status).toBe('не запущен: хаб не запустился: spawn electron EACCES');
    await vi.advanceTimersByTimeAsync(100);
    await p;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h2.spawned).toHaveLength(1);
  });

  it('остановленный процесс, выходя, не пишет «упал» и не трогает новый', async () => {
    const h = harness();
    await running(h);
    const old = h.spawned[0];
    h.ready.hub = false;
    old.emit('exit', 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.spawned).toHaveLength(2);
    old.emit('exit', 1);
    expect(h.hub.status).toBe('запускается…');
  });
});

describe('хабы всех сред: по одному на среду', () => {
  const spawnFn = (spawned) => (args) => { const c = fakeChild(); spawned.push(c); return c; };
  const deps = (spawned, killed, views, { busy = new Set(), free = null } = {}) => ({
    prepareFor: async (envId, port) => plan({ hub: true }, { hubPort: port, upstream: `ws://127.0.0.1:${envId === 'local' ? 8791 : 8801}` }),
    isFree: free ?? (async (p) => !busy.has(p)),
    spawnProc: spawnFn(spawned),
    killTree: (c) => killed.push(c),
    onStatus: (envId, v) => views.push([envId, v.status]),
  });

  it('неизвестная среда — вид «не запущен», остановить — не ошибка; две среды одновременно — разные порты (вторая — мимо занятого); стоп одной не трогает другую', async () => {
    const spawned = [];
    const killed = [];
    const views = [];
    const hubs = new BetaHubs(deps(spawned, killed, views));
    expect(hubs.view('c-nope')).toEqual({ ...BETA_HUB_DOWN });
    expect(hubs.stop('c-nope')).toEqual({ ...BETA_HUB_DOWN });
    expect(hubs.ids()).toEqual([]);
    expect(hubs.list()).toEqual([]);
    const a = hubs.start('c-a');
    const b = hubs.start('local');
    await Promise.all([a, b]);
    expect(hubs.view('c-a')).toMatchObject({ status: 'запущен · ws://127.0.0.1:8793', upstream: 'ws://127.0.0.1:8801' });
    expect(hubs.view('local')).toMatchObject({ status: 'запущен · ws://127.0.0.1:8794', upstream: 'ws://127.0.0.1:8791' });
    expect(spawned).toHaveLength(2);
    expect(hubs.ids()).toEqual(['c-a', 'local']);
    expect(hubs.list().map((v) => v.connId)).toEqual(['c-a', 'local']);
    expect(views).toContainEqual(['local', 'запущен · ws://127.0.0.1:8794']);
    hubs.stop('c-a');
    expect(killed).toEqual([spawned[0]]);
    expect(hubs.view('c-a').status).toBe('остановлен');
    expect(hubs.view('local').status).toBe('запущен · ws://127.0.0.1:8794');
    expect(spawned[1].listenerCount('exit')).toBeGreaterThan(0);
    hubs.stopAll();
    expect(killed).toEqual([spawned[0], spawned[1]]);
    expect(hubs.view('local').status).toBe('остановлен');
  });

  it('третья среда — мимо портов двух хабов и брони стартующего; занятый снаружи preferred — соседний; всё занято — «не запущен: …»', async () => {
    const spawned = [];
    const killed = [];
    const views = [];
    const busy = new Set([8794]);
    const hubs = new BetaHubs(deps(spawned, killed, views, { busy }));
    await Promise.all([hubs.start('a'), hubs.start('b')]);
    expect(hubs.view('a').hubPort).toBe(8793);
    expect(hubs.view('b').hubPort).toBe(8797);
    await hubs.start('c');
    expect(hubs.view('c').hubPort).toBe(8798);
    // стоп и сразу старт в той же среде — бронь старого запуска снята, порт свободен и берётся снова
    hubs.stop('c');
    await hubs.start('c');
    expect(hubs.view('c').hubPort).toBe(8798);
    for (const p of [8793, 8797, 8798, 8799]) busy.add(p);
    const nowhere = new BetaHubs(deps(spawned, killed, views, { busy }));
    await nowhere.start('x');
    expect(nowhere.view('x').status).toBe('не запущен: нет свободного порта для хаба беты в 8793–8799');
    expect(spawned).toHaveLength(4);
  });
});

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
