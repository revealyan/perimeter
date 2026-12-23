// Локальная среда v2 (Э2-2): порты, окружение детей, PATH, аккаунты — чистые функции; жизненный цикл — на фейковом
// spawnProc (EventEmitter с stdout/stderr/exit) и поддельных таймерах: порядок хост → готов → хаб, «запущен» с адресом,
// один запуск за раз, падения с перезапуском, «стоп» на каждом этапе.
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseEnvFile } from '../../../packages/engine-host/src/profiles.ts';
import { parseModels, parseProfiles } from '../../../packages/hub/src/models.ts';
import {
  HUB_PORT, HOST_PORT, V2Local, betaCliPath, childPath, makeV2Prepare, pickV2Ports, portIsFree, syncV2Account, tokenReady,
  v2Commands, v2Env,
} from './v2-local.mjs';

const dirs = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'v2-local-'));
  dirs.push(d);
  return d;
};
const mode = (f) => statSync(f).mode & 0o777;
const profile = (name, extra = {}) => ({ name, description: '', model: '', env: {}, models: [], ...extra });

describe('v2 локально: порты', () => {
  const free = (busy) => async (p) => !busy.has(p);

  it('по умолчанию 8791/8792 — как на сервере', async () => {
    expect(await pickV2Ports({ isFree: free(new Set()) })).toEqual({ hostPort: 8791, hubPort: 8792 });
    expect(HOST_PORT).toBe(8791);
    expect(HUB_PORT).toBe(8792);
  });

  it('занят хост — соседний, порт хаба под хост не отдаём; занят хаб — соседний хабу', async () => {
    expect(await pickV2Ports({ isFree: free(new Set([8791])) })).toEqual({ hostPort: 8793, hubPort: 8792 });
    expect(await pickV2Ports({ isFree: free(new Set([8792])) })).toEqual({ hostPort: 8791, hubPort: 8793 });
  });

  it('оба заняты — дальше по порядку, мимо занятых подключениями (8795, 8796); всё занято — ошибка', async () => {
    expect(await pickV2Ports({ isFree: free(new Set([8791, 8792, 8793, 8794])) })).toEqual({ hostPort: 8797, hubPort: 8798 });
    const asked = [];
    await expect(pickV2Ports({ isFree: async (p) => { asked.push(p); return false; } })).rejects.toThrow('нет свободного порта для v2 в 8791–8799');
    expect(asked).toEqual([8791, 8793, 8794, 8797, 8798, 8799, 8792]);
  });

  it('portIsFree — пробный listen: занят → false, освободился → true', async () => {
    const server = net.createServer();
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    expect(await portIsFree(port)).toBe(false);
    await new Promise((r) => server.close(r));
    expect(await portIsFree(port)).toBe(true);
  });
});

describe('v2 локально: что и с чем запускать', () => {
  it('готовые — бандлы из <resources>/v2; dev — исходники репозитория через tsx', () => {
    // ожидания через join: продукт собирает пути join'ом (на Windows разделитель «\»)
    const shipped = v2Commands({ dist: 'packaged', resourcesDir: '/res', repoRoot: '/repo' });
    expect(shipped).toEqual({ host: { args: [join('/res', 'v2', 'host.mjs')], cwd: join('/res', 'v2') }, hub: { args: [join('/res', 'v2', 'hub.mjs')], cwd: join('/res', 'v2') } });
    expect(v2Commands({ dist: 'npm', resourcesDir: '/npm', repoRoot: '/repo' }).host.args).toEqual([join('/npm', 'v2', 'host.mjs')]);
    const dev = v2Commands({ dist: 'dev', resourcesDir: '/res', repoRoot: '/repo' });
    expect(dev).toEqual({
      host: { args: ['--import', 'tsx', 'packages/engine-host/scripts/host-main.ts'], cwd: '/repo' },
      hub: { args: ['--import', 'tsx', 'packages/hub/scripts/hub-main.ts'], cwd: '/repo' },
    });
  });

  it('childPath: недостающие папки — в конец, в порядке списка; имеющиеся не дублируются', () => {
    // платформа задана явно (как в win32-строке ниже): правило POSIX проверяется на любой системе; папки пользователя
    // продукт собирает join'ом — на Windows это «\home\u\.local\bin», поэтому и в ожидании join, а не литерал
    const home = '/home/u';
    const extra = ['/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin'), join(home, '.npm-global', 'bin')];
    const all = extra.join(':');
    expect(childPath({ PATH: '/usr/bin:/bin' }, home, 'linux')).toBe(`/usr/bin:/bin:${all}`);
    // в PATH уже есть homebrew и ~/.local/bin — дописываются только недостающие, в порядке списка
    expect(childPath({ PATH: ['/usr/bin', extra[0], extra[2]].join(':') }, home, 'linux')).toBe(['/usr/bin', extra[0], extra[2], extra[1], extra[3]].join(':'));
    expect(childPath({}, home, 'linux')).toBe(all);
    expect(childPath({ PATH: '/usr/bin' }, '/home/u', 'win32')).toBe(['/usr/bin', join('/home/u', '.local', 'bin')].join(';'));
  });

  it('окружение packaged: переменные v2, PATH обогащён, без dev-режима и без PERIMETER_CLI_PATH (наследованные — гасим)', () => {
    const env = v2Env({
      baseEnv: { PATH: '/usr/bin', HOME: '/home/u', PERIMETER_DEV_ORIGINS: '1', PERIMETER_CLI_PATH: '/from-shell', PERIMETER_CLAUDE_BIN: 'claude' },
      home: '/home/u', dataDir: '/data', hostPort: 8791, hubPort: 8792, version: '0.3.34', platform: 'linux',
    });
    expect(env).toMatchObject({
      HOME: '/home/u',
      // PATH: платформа POSIX задана явно (делимиттер «:», все четыре папки); пути продукт собирает join'ом — так же в ожидании
      PATH: ['/usr/bin', '/opt/homebrew/bin', '/usr/local/bin', join('/home/u', '.local', 'bin'), join('/home/u', '.npm-global', 'bin')].join(':'),
      PERIMETER_CLAUDE_BIN: 'claude',
      PERIMETER_DATA: '/data',
      PERIMETER_HOST_PORT: '8791',
      PERIMETER_HUB_PORT: '8792',
      PERIMETER_HOST_URL: 'ws://127.0.0.1:8791',
      PERIMETER_HOST_TOKEN_FILE: join('/data', 'host-token'),
      PERIMETER_PROFILES_FILE: join('/data', 'profiles.json'),
      PERIMETER_PROFILES_DIR: join('/data', 'profiles'),
      PERIMETER_MODELS_FILE: join('/data', 'models.json'),
      // хранилище проектов этого компьютера — как у локальной беты (~/perimeter-projects)
      PERIMETER_PROJECTS_ROOT: join('/home/u', 'perimeter-projects'),
      PERIMETER_VERSION: '0.3.34',
    });
    expect(env.PERIMETER_DEV_ORIGINS).toBeUndefined();
    expect(env.PERIMETER_CLI_PATH).toBeUndefined();
  });

  it('PERIMETER_PROJECTS_ROOT из окружения приложения — как есть (общая папка проектов с бетой)', () => {
    const own = v2Env({ baseEnv: { PATH: '/usr/bin', PERIMETER_PROJECTS_ROOT: '/srv/projects' }, home: '/home/u', dataDir: '/data', hostPort: 1, hubPort: 2, version: 'v' });
    expect(own.PERIMETER_PROJECTS_ROOT).toBe('/srv/projects');
  });

  it('окружение dev: PERIMETER_DEV_ORIGINS=1 (окно с vite :5173); CLI беты — PERIMETER_CLI_PATH', () => {
    const env = v2Env({ baseEnv: { PATH: '/usr/bin' }, home: '/home/u', dataDir: '/data', hostPort: 1, hubPort: 2, version: 'v', dev: true, cliPath: '/beta/claude' });
    expect(env.PERIMETER_DEV_ORIGINS).toBe('1');
    expect(env.PERIMETER_CLI_PATH).toBe('/beta/claude');
    expect(env.PERIMETER_HOST_URL).toBe('ws://127.0.0.1:1');
  });

  it('Windows: PATH пишется под именем Path (иначе в окружении оба ключа), из папок — только ~/.local/bin', () => {
    const env = v2Env({ baseEnv: { Path: 'C:\\Windows', SystemRoot: 'C:\\Windows' }, home: 'C:\\Users\\Ivan', dataDir: 'C:\\d', hostPort: 1, hubPort: 2, version: 'v', platform: 'win32' });
    expect(Object.keys(env).filter((k) => k.toLowerCase() === 'path')).toEqual(['Path']);
    expect(env.Path).toBe(['C:\\Windows', join('C:\\Users\\Ivan', '.local', 'bin')].join(';'));
    expect(env.SystemRoot).toBe('C:\\Windows');
  });
});

describe('v2 локально: CLI докачанной беты', () => {
  it('установлена (версия из manifest, .installed, бинарь на месте) — путь; иначе undefined', () => {
    const res = tmp();
    const userData = tmp();
    mkdirSync(join(res, 'app-supervisor'));
    writeFileSync(join(res, 'app-supervisor', 'manifest.json'), JSON.stringify({ version: '1.2.3' }));
    expect(betaCliPath({ userData, resourcesDir: res })).toBeUndefined(); // не установлена
    const installDir = join(userData, 'local-server', '1.2.3');
    expect(existsSync(installDir)).toBe(false);
    mkdirSync(installDir, { recursive: true });
    writeFileSync(join(installDir, '.installed'), '1.2.3\n');
    expect(betaCliPath({ userData, resourcesDir: res })).toBeUndefined(); // бинаря нет
    const cli = join(installDir, 'node_modules', '@anthropic-ai', `claude-agent-sdk-${process.platform}-${process.arch}`, process.platform === 'win32' ? 'claude.exe' : 'claude');
    mkdirSync(join(dirname(cli)), { recursive: true });
    writeFileSync(cli, '#!/bin/sh\n');
    expect(betaCliPath({ userData, resourcesDir: res })).toBe(cli);
    expect(betaCliPath({ userData, resourcesDir: tmp() })).toBeUndefined(); // нет manifest (dev)
  });
});

describe('v2 локально: аккаунты этого компьютера → данные v2', () => {
  const zai = profile('zai', { description: 'зей-ай', model: 'glm-x', env: { ANTHROPIC_BASE_URL: 'https://gw.example', ANTHROPIC_AUTH_TOKEN: 'secret-token-value' }, models: [{ id: 'glm-x', label: 'GLM X' }, { id: 'glm-y', description: 'y' }] });
  const sub = profile('sub'); // вход подпиской — не в env
  const registryOf = (d) => JSON.parse(readFileSync(join(d, 'profiles.json'), 'utf8'));

  it('профиль с env → <имя>.env (0600, KEY=VALUE + модель в слотах), реестр без значений, без defaultModel — models.json нет', () => {
    const d = tmp();
    const r = syncV2Account({ dataDir: d, profiles: [zai, sub] });
    expect(r).toEqual({ written: ['zai'], removed: [] });
    const text = readFileSync(join(d, 'profiles', 'zai.env'), 'utf8');
    expect(parseEnvFile(text)).toEqual({
      ANTHROPIC_BASE_URL: 'https://gw.example', ANTHROPIC_AUTH_TOKEN: 'secret-token-value',
      ANTHROPIC_MODEL: 'glm-x', ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-x', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-x', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-x',
    });
    if (process.platform !== 'win32') {
      expect(mode(join(d, 'profiles', 'zai.env'))).toBe(0o600);
      expect(mode(join(d, 'profiles.json'))).toBe(0o600);
    }
    const reg = readFileSync(join(d, 'profiles.json'), 'utf8');
    expect(reg).not.toContain('secret-token-value');
    expect(reg).not.toContain('gw.example');
    expect(JSON.parse(reg)).toEqual({ profiles: [{ name: 'zai', displayName: 'зей-ай', description: 'зей-ай', model: 'glm-x', models: [{ id: 'glm-x', label: 'GLM X' }, { id: 'glm-y', description: 'y' }] }] });
    expect(existsSync(join(d, 'models.json'))).toBe(false);
    expect(existsSync(join(d, 'profiles', 'sub.env'))).toBe(false);
  });

  it('файлы читают настоящие читатели: реестр — хаб (parseProfiles), окружение — хост (parseEnvFile), модели — parseModels', () => {
    const d = tmp();
    syncV2Account({ dataDir: d, profiles: [zai], defaultModel: 'claude-x' });
    const profiles = parseProfiles(JSON.parse(readFileSync(join(d, 'profiles.json'), 'utf8')));
    expect(profiles).toEqual([{ name: 'zai', displayName: 'зей-ай', description: 'зей-ай', model: 'glm-x', models: [{ id: 'glm-x', label: 'GLM X' }, { id: 'glm-y', description: 'y' }] }]);
    expect(parseModels(JSON.parse(readFileSync(join(d, 'models.json'), 'utf8')))).toEqual({ models: [{ id: 'claude-x' }], defaultModel: 'claude-x' });
  });

  it('defaultModel → models.json аккаунта по умолчанию { default, models }', () => {
    const d = tmp();
    syncV2Account({ dataDir: d, profiles: [], defaultModel: ' sonnet-9 ' });
    expect(JSON.parse(readFileSync(join(d, 'models.json'), 'utf8'))).toEqual({ default: 'sonnet-9', models: [{ id: 'sonnet-9' }] });
    expect(existsSync(join(d, 'profiles.json'))).toBe(false);
  });

  it('профилей нет и ничего не было — ничего не создаёт', () => {
    const d = tmp();
    expect(syncV2Account({ dataDir: d, profiles: [] })).toEqual({ written: [], removed: [] });
    expect(syncV2Account({ dataDir: d, profiles: [sub] })).toEqual({ written: [], removed: [] });
    expect(existsSync(join(d, 'profiles'))).toBe(false);
    expect(existsSync(join(d, 'profiles.json'))).toBe(false);
    expect(existsSync(join(d, 'models.json'))).toBe(false);
  });

  it('зеркало: профиль убрали — файл и запись ушли; ничего не осталось — реестр, модели и папка убраны', () => {
    const d = tmp();
    const two = profile('two', { env: { K: 'v' } });
    syncV2Account({ dataDir: d, profiles: [zai, two], defaultModel: 'm' });
    expect(syncV2Account({ dataDir: d, profiles: [two] })).toEqual({ written: ['two'], removed: ['zai'] });
    expect(existsSync(join(d, 'profiles', 'zai.env'))).toBe(false);
    expect(registryOf(d)).toEqual({ profiles: [{ name: 'two', models: [] }] });
    expect(syncV2Account({ dataDir: d, profiles: [] })).toEqual({ written: [], removed: ['two'] });
    expect(existsSync(join(d, 'profiles'))).toBe(false);
    expect(existsSync(join(d, 'profiles.json'))).toBe(false);
    expect(existsSync(join(d, 'models.json'))).toBe(false);
  });

  it('имя не слаг — профиль пропускается (в путь файла оно не попадёт)', () => {
    const d = tmp();
    const r = syncV2Account({ dataDir: d, profiles: [profile('../evil', { env: { K: 'v' } }), profile('Bad Name', { env: { K: 'v' } })] });
    expect(r).toEqual({ written: [], removed: [] });
    expect(existsSync(join(d, 'profiles'))).toBe(false);
  });

  it('tokenReady: файла нет или пустой — false; 16+ знаков — true', () => {
    const f = join(tmp(), 'host-token');
    expect(tokenReady(f)).toBe(false);
    writeFileSync(f, 'short');
    expect(tokenReady(f)).toBe(false);
    writeFileSync(f, '0123456789abcdef0123456789abcdef\n');
    expect(tokenReady(f)).toBe(true);
  });

  it('makeV2Prepare: порты, папка данных, аккаунты, окружение и проверки готовности — одним планом', async () => {
    const dataDir = join(tmp(), 'data');
    const prepare = makeV2Prepare({
      dist: 'dev', resourcesDir: '/res', repoRoot: '/repo', dataDir, version: '0.3.34', home: '/home/u', baseEnv: { PATH: '/usr/bin', PERIMETER_DEV_ORIGINS: '1' },
      ports: { host: 18895, hub: 18896 }, profiles: () => [zai], isFree: async () => true,
    });
    const plan = await prepare();
    expect(plan).toMatchObject({ version: '0.3.34', hostPort: 18895, hubPort: 18896 });
    expect(plan.host.args).toEqual(['--import', 'tsx', 'packages/engine-host/scripts/host-main.ts']);
    expect(plan.hub.args).toEqual(['--import', 'tsx', 'packages/hub/scripts/hub-main.ts']);
    expect(plan.host.env).toMatchObject({ PERIMETER_DATA: dataDir, PERIMETER_HOST_PORT: '18895', PERIMETER_HUB_PORT: '18896', PERIMETER_HOST_URL: 'ws://127.0.0.1:18895', PERIMETER_DEV_ORIGINS: '1', PERIMETER_VERSION: '0.3.34' });
    expect(plan.hub.env).toBe(plan.host.env);
    expect(readFileSync(join(dataDir, 'profiles', 'zai.env'), 'utf8')).toContain('ANTHROPIC_AUTH_TOKEN=secret-token-value');
    expect(await plan.host.isReady()).toBe(false); // хост ещё не создал пароль
    writeFileSync(join(dataDir, 'host-token'), '0123456789abcdef0123456789abcdef\n');
    expect(await plan.host.isReady()).toBe(false); // пароль есть, порт канала никто не слушает
    const server = net.createServer();
    await new Promise((r) => server.listen(18895, '127.0.0.1', r));
    expect(await plan.host.isReady()).toBe(true);
    expect(await plan.hub.isReady()).toBe(false);
    await new Promise((r) => server.close(r));
  });
});

// ─── Жизненный цикл ─────────────────────────────────────────────────────────────────────────────────────────────

function fakeChild() {
  const c = new EventEmitter();
  c.stdout = new EventEmitter();
  c.stderr = new EventEmitter();
  return c;
}

const plan = (ready) => ({
  version: '0.3.34', hostPort: 18791, hubPort: 18792,
  host: { args: ['host.mjs'], cwd: '/r', env: {}, isReady: async () => ready.host },
  hub: { args: ['hub.mjs'], cwd: '/r', env: {}, isReady: async () => ready.hub },
});

/** Микрозадачи без таймеров: prepare и первый опрос готовности разгоняются ими. */
const tick = async (n = 10) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

function harness({ gate = null, failPrepare = false, spawnThrows = false } = {}) {
  const spawned = { host: [], hub: [] };
  const killed = [];
  const views = [];
  const logs = [];
  const ready = { host: false, hub: false };
  const clock = { t: 0 };
  const count = { prepares: 0 };
  const v2 = new V2Local({
    prepare: async () => {
      count.prepares++;
      if (gate) await gate;
      if (failPrepare) throw new Error('нет свободного порта для v2 в 8791–8799');
      return plan(ready);
    },
    spawnProc: (args) => {
      if (spawnThrows) throw new Error('spawn ENOENT');
      const c = fakeChild();
      (args[0] === 'host.mjs' ? spawned.host : spawned.hub).push(c);
      return c;
    },
    killTree: (c) => killed.push(c),
    onStatus: (v) => views.push(v),
    onLog: (n, l) => logs.push(`${n}: ${l}`),
    now: () => clock.t,
    timings: { pollMs: 100, readyTimeoutMs: 5_000, restartMinMs: 1_000, restartMaxMs: 4_000, stableMs: 60_000 },
  });
  return { v2, spawned, killed, views, logs, ready, clock, count };
}

/** Довести до «запущен»: всё готово сразу. */
async function running(h) {
  h.ready.host = true;
  h.ready.hub = true;
  await h.v2.start();
  await tick();
  expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
}

describe('v2 локально: жизненный цикл', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('хост → готов → хаб; статус «запущен» с адресом хаба; вид для окна', async () => {
    const h = harness();
    const p = h.v2.start();
    expect(h.v2.status).toBe('запускается…');
    await tick();
    expect(h.spawned.host).toHaveLength(1);
    expect(h.spawned.hub).toHaveLength(0); // хаб ждёт готовности хоста
    expect(h.views.at(-1)).toEqual({ status: 'запускается…', wsUrl: 'ws://127.0.0.1:18792', hostPort: 18791, hubPort: 18792, version: '0.3.34' });
    h.ready.host = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(h.spawned.hub).toHaveLength(1);
    expect(h.v2.status).toBe('запускается…');
    h.ready.hub = true;
    await vi.advanceTimersByTimeAsync(100);
    await p;
    expect(h.v2.view()).toEqual({ status: 'запущен · ws://127.0.0.1:18792', wsUrl: 'ws://127.0.0.1:18792', hostPort: 18791, hubPort: 18792, version: '0.3.34' });
    expect(h.killed).toEqual([]);
  });

  it('пять «запустить» во время запуска — один хост и один хаб; уже запущен — «запустить» ничего не делает', async () => {
    const h = harness();
    h.ready.host = true;
    h.ready.hub = true;
    const calls = [h.v2.start(), h.v2.start(), h.v2.start(), h.v2.start(), h.v2.start()];
    expect(new Set(calls).size).toBe(1);
    await Promise.all(calls);
    await tick();
    await h.v2.start();
    expect(h.spawned.host).toHaveLength(1);
    expect(h.spawned.hub).toHaveLength(1);
  });

  it('строки stdout детей — построчно в onLog', async () => {
    const h = harness();
    const p = h.v2.start();
    await tick();
    h.spawned.host[0].stdout.emit('data', '[host] канал ws://127.0.0.1:18791 · данны');
    h.spawned.host[0].stdout.emit('data', 'е /x · сессий 0\n[host] ещё\n');
    expect(h.logs).toEqual(['host: [host] канал ws://127.0.0.1:18791 · данные /x · сессий 0', 'host: [host] ещё']);
    h.v2.stop();
    await vi.advanceTimersByTimeAsync(100); // ждущий готовности опрос просыпается и видит: процесс уже не наш
    await p;
  });

  it('хост упал — «упал (код N): последняя строка stderr», через 1 с перезапуск, хаб не трогаем, снова «запущен»', async () => {
    const h = harness();
    await running(h);
    const host0 = h.spawned.host[0];
    h.ready.host = false;
    host0.stderr.emit('data', 'Error: listen EADDRINUSE: address already in use 127.0.0.1:18791\n    at Server.setupListenListen [as _listen2] (node:net:1911:19)\n');
    host0.emit('exit', 1);
    expect(h.v2.status).toBe('упал (код 1): Error: listen EADDRINUSE: address already in use 127.0.0.1:18791');
    expect(h.v2.view().wsUrl).toBe('ws://127.0.0.1:18792');
    await vi.advanceTimersByTimeAsync(999);
    expect(h.spawned.host).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.spawned.host).toHaveLength(2);
    expect(h.v2.status).toBe('запускается…');
    h.ready.host = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
    expect(h.spawned.hub).toHaveLength(1);
    expect(h.killed).toEqual([]);
  });

  it('хаб упал — перезапуск так же, хост не трогаем', async () => {
    const h = harness();
    await running(h);
    h.ready.hub = false;
    h.spawned.hub[0].emit('exit', 1);
    expect(h.v2.status).toBe('упал (код 1)');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.spawned.hub).toHaveLength(2);
    h.ready.hub = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
    expect(h.spawned.host).toHaveLength(1);
  });

  it('убит сигналом — «упал (сигнал SIGKILL)» и тоже перезапуск', async () => {
    const h = harness();
    await running(h);
    h.ready.hub = false;
    h.spawned.hub[0].emit('exit', null, 'SIGKILL');
    expect(h.v2.status).toBe('упал (сигнал SIGKILL)');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.spawned.hub).toHaveLength(2);
  });

  it('пауза растёт: 1 с → 2 с → 4 с (пот держится); «запустить» во время паузы — перезапуск сразу', async () => {
    const h = harness();
    await running(h);
    h.ready.host = false;
    const crash = (i) => h.spawned.host[i].emit('exit', 1);
    crash(0);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.spawned.host).toHaveLength(2);
    crash(1);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(h.spawned.host).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.spawned.host).toHaveLength(3);
    crash(2);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(h.spawned.host).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.spawned.host).toHaveLength(4);
    crash(3);
    expect(h.v2.status).toBe('упал (код 1)');
    await h.v2.start(); // не ждём 8 с (потолок 4 с)
    expect(h.spawned.host).toHaveLength(5);
  });

  it('прожил спокойно (≥ stableMs после готовности) — пауза снова с 1 с', async () => {
    const h = harness();
    await running(h);
    h.ready.host = false;
    h.spawned.host[0].emit('exit', 1);
    await vi.advanceTimersByTimeAsync(1_000);
    h.ready.host = true;
    await vi.advanceTimersByTimeAsync(100);
    expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
    h.clock.t = 70_000; // второй хост прожил минуту
    h.ready.host = false;
    h.spawned.host[1].emit('exit', 1);
    h.ready.host = true;
    await vi.advanceTimersByTimeAsync(1_000); // не 2 с
    expect(h.spawned.host).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(100);
    expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
  });

  it('«стоп» во время подготовки — процессы не запускаются, «остановлен»', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const h = harness({ gate });
    const p = h.v2.start();
    h.v2.stop();
    expect(h.v2.status).toBe('остановлен');
    release();
    await p;
    expect(h.spawned.host).toHaveLength(0);
    expect(h.spawned.hub).toHaveLength(0);
    expect(h.v2.view()).toEqual({ status: 'остановлен', wsUrl: null, hostPort: null, hubPort: null, version: null });
  });

  it('«стоп» гасит оба дерева, отменяет перезапуски; выходы убитых статус не трогают; после — новый запуск', async () => {
    const h = harness();
    await running(h);
    const [host0, hub0] = [h.spawned.host[0], h.spawned.hub[0]];
    h.v2.stop();
    expect(h.killed).toEqual([host0, hub0]);
    expect(h.v2.view()).toEqual({ status: 'остановлен', wsUrl: null, hostPort: null, hubPort: null, version: '0.3.34' });
    host0.emit('exit', 1);
    hub0.emit('exit', null, 'SIGTERM');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.v2.status).toBe('остановлен');
    expect(h.spawned.host).toHaveLength(1);
    h.v2.stop(); // нечего останавливать — статус на месте
    expect(h.v2.status).toBe('остановлен');
    await running(h); // порты и окружение — заново (prepare на каждом старте)
    expect(h.spawned.host).toHaveLength(2);
    expect(h.spawned.hub).toHaveLength(2);
  });

  it('«стоп» во время подготовки хоста (до хаба) — хост убит, хаб не запущен', async () => {
    const h = harness();
    const p = h.v2.start();
    await tick();
    expect(h.spawned.host).toHaveLength(1);
    h.v2.stop();
    expect(h.killed).toEqual([h.spawned.host[0]]);
    h.ready.host = true;
    await vi.advanceTimersByTimeAsync(1_000);
    await p;
    expect(h.spawned.hub).toHaveLength(0);
    expect(h.v2.status).toBe('остановлен');
  });

  it('«стоп» и сразу «запустить» во время ожидания хоста — новый запуск со своим prepare, а не отменённый', async () => {
    const h = harness();
    const p1 = h.v2.start();
    await tick();
    expect(h.spawned.host).toHaveLength(1);
    h.v2.stop();
    h.ready.host = true;
    h.ready.hub = true;
    const p2 = h.v2.start();
    expect(p2).not.toBe(p1);
    await tick();
    expect(h.count.prepares).toBe(2);
    expect(h.spawned.host).toHaveLength(2);
    expect(h.killed).toEqual([h.spawned.host[0]]);
    await vi.advanceTimersByTimeAsync(100); // ждущий готовности опрос отменённого запуска просыпается и уходит
    await Promise.all([p1, p2]);
    await tick();
    expect(h.spawned.hub).toHaveLength(1);
    expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
    expect(h.v2.view().wsUrl).toBe('ws://127.0.0.1:18792');
  });

  it('«стоп» и сразу «запустить» во время prepare — старый запуск после prepare выходит, запускает только новый', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const h = harness({ gate });
    const p1 = h.v2.start();
    h.v2.stop();
    h.ready.host = true;
    h.ready.hub = true;
    const p2 = h.v2.start();
    expect(p2).not.toBe(p1);
    release();
    await p1;
    await p2;
    await tick();
    expect(h.count.prepares).toBe(2);
    expect(h.spawned.host).toHaveLength(1);
    expect(h.spawned.hub).toHaveLength(1);
    expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
  });

  it('хост не поднялся за отведённое время — «не запущен: …», всё погашено; «запустить» начинает заново', async () => {
    const h = harness();
    const p = h.v2.start();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(h.v2.status).toBe('запускается…');
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(h.v2.status).toBe('не запущен: хост не поднялся за 5 с');
    expect(h.killed).toEqual([h.spawned.host[0]]);
    expect(h.spawned.hub).toHaveLength(0);
    expect(h.v2.view().wsUrl).toBeNull();
    h.ready.host = true;
    h.ready.hub = true;
    await h.v2.start();
    await tick();
    expect(h.v2.status).toBe('запущен · ws://127.0.0.1:18792');
    expect(h.spawned.host).toHaveLength(2);
  });

  it('хаб не поднялся — хост гасится вместе с ним', async () => {
    const h = harness();
    h.ready.host = true;
    const p = h.v2.start();
    await p;
    expect(h.spawned.hub).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.v2.status).toBe('не запущен: хаб не поднялся за 5 с');
    expect(h.killed).toEqual([h.spawned.hub[0], h.spawned.host[0]]);
  });

  it('подготовка не удалась (порты, диск) — «не запущен: …», процессов нет, повтор возможен', async () => {
    const h = harness({ failPrepare: true });
    await h.v2.start();
    expect(h.v2.status).toBe('не запущен: нет свободного порта для v2 в 8791–8799');
    expect(h.spawned.host).toHaveLength(0);
    expect(h.v2.view().wsUrl).toBeNull();
  });

  it('процесс не запускается (spawn бросил / событие error) — «не запущен: хост не запустился: …», без бесконечных попыток', async () => {
    const h = harness({ spawnThrows: true });
    await h.v2.start();
    expect(h.v2.status).toBe('не запущен: хост не запустился: spawn ENOENT');
    const h2 = harness();
    const p = h2.v2.start();
    await tick();
    h2.spawned.host[0].emit('error', new Error('spawn electron EACCES'));
    expect(h2.v2.status).toBe('не запущен: хост не запустился: spawn electron EACCES');
    await vi.advanceTimersByTimeAsync(100);
    await p;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h2.spawned.host).toHaveLength(1);
  });

  it('остановленный процесс, выходя, не пишет «упал» и не трогает новый', async () => {
    const h = harness();
    await running(h);
    const old = h.spawned.hub[0];
    h.ready.hub = false;
    old.emit('exit', 1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.spawned.hub).toHaveLength(2);
    old.emit('exit', 1); // старый вышел ещё раз уже после перезапуска
    expect(h.v2.status).toBe('запускается…');
    expect(h.v2.view().wsUrl).toBe('ws://127.0.0.1:18792');
  });
});

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
