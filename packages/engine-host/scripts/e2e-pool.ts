// Живой прогон пула тёплых процессов (этап 3.5, ЭП-6) двумя процессами: хост движков (host-main.ts) с НАСТОЯЩИМ Claude Code
// на подставном шлюзе и хаб (hub-main.ts); клиент — WSS уровня 2. Два прохода одним сценарием: PERIMETER_POOL_SIZE=0 (холодный
// база) и =1 (пул): время от cmd:session.new до готовности сессии (event:session.state idle) — числа рядом. Проверки прохода
// с пулом: хост поднял тёплые (строки [pool] в stdout: аккаунт службы и профиль реестра — PERIMETER_POOL_PROFILES=all), pool
// {warm, target} — в ack hello и cmd:sys.stats, слот забран (сразу за первым — холодно, после дозаправки — тёпло), session.new
// с окном компакта — холодно, cmd:profile.update (tasks) → слот профиля пересоздан (новая строка [pool] zai).
// PERIMETER_DELEGATE=0: с включённым делегированием (умолчание v2) родитель получает in-process MCP и стартует холодно.
// Запуск: npx tsx packages/engine-host/scripts/e2e-pool.ts   (временный HOME и папка данных; профиль zai — как от установщика)
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { startFakeGateway } = await import('../../supervisor/scripts/fake-gateway.js');
const { TestClient, until } = await import('../src/testkit.js');
type Reply = Record<string, unknown>;
const data = (r: Reply): Record<string, unknown> => (r['data'] ?? {}) as Record<string, unknown>;

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-pool-'));
const dataDir = join(home, 'data');
const proj = join(home, 'proj');
mkdirSync(dataDir, { recursive: true });
mkdirSync(proj, { recursive: true });
// установщик уже положил профиль (шлюз): запись реестра + env-файл, ведущий на подставной шлюз — его и греет PERIMETER_POOL_PROFILES=all
writeFileSync(join(dataDir, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3' }] }));
mkdirSync(join(dataDir, 'profiles'), { recursive: true });
writeFileSync(join(dataDir, 'profiles', 'zai.env'), `ANTHROPIC_BASE_URL=GW_URL\nANTHROPIC_AUTH_TOKEN=fake\n`);

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});

const gw = await startFakeGateway({ reply: 'ок' });
writeFileSync(join(dataDir, 'profiles', 'zai.env'), `ANTHROPIC_BASE_URL=${gw.url}\nANTHROPIC_AUTH_TOKEN=fake\n`);

const baseEnv = {
  PATH: process.env.PATH ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'),
  ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  PERIMETER_DATA: dataDir, PERIMETER_IDLE_MS: '0',
  // родитель с инструментом делегирования (in-process MCP на prewarm не переустанавливается) стартует холодно — как в бете;
  // в v2 делегирование включено по умолчанию, поэтому тёплый путь виден только с PERIMETER_DELEGATE=0 (оба прохода — одинаково)
  PERIMETER_DELEGATE: '0',
};
const children: ChildProcess[] = [];
const down = (proc: ChildProcess, signal: NodeJS.Signals): Promise<void> => new Promise((resolve) => {
  if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
  proc.once('exit', () => resolve());
  proc.kill(signal);
});
/** Поднять процесс и дождаться его строки готовности; возвращает накопленный вывод. */
const up = (script: string, env: Record<string, string>, ready: RegExp): Promise<{ proc: ChildProcess; out: () => string }> => {
  let text = '';
  const proc = spawn(process.execPath, [...process.execArgv, join(repo, script)], { env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { text += d.toString(); });
  return until(`${script}: готов`, () => ready.test(text), 90_000).then(() => ({ proc, out: () => text }));
};

interface Sample { label: string; ms: number; warm: boolean }
interface Run { pool: boolean; samples: Sample[]; out: () => string; helloPool?: unknown; statsPool?: unknown; zaiReady: () => number }

/** Один проход: хост (POOL_SIZE 0 или 1) + хаб; сессии под аккаунтом службы и профилем zai; замеры от cmd:session.new до idle. */
async function run(poolSize: number): Promise<Run> {
  const hostPort = await freePort();
  const hubPort = await freePort();
  // POOL_PROFILES=all греет профиль и при POOL_SIZE=0 (размеры независимы, как в бете) — база без спецификации
  const host = await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort), PERIMETER_POOL_SIZE: String(poolSize), ...(poolSize > 0 ? { PERIMETER_POOL_PROFILES: 'all' } : {}) }, /\[host\] канал/);
  const hub = await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/);
  const out = host.out;
  const zaiReady = (): number => (out().match(/\[pool\] zai: тёплый процесс готов/g) ?? []).length;
  if (poolSize > 0) await until('тёплые подняты', () => /\[pool\] аккаунт службы: тёплый процесс готов/.test(out()) && zaiReady() >= 1, 90_000);
  const samples: Sample[] = [];
  /** новая сессия → подписка → до готова: мс от cmd:session.new до event:session.state idle; warm — по сценарию (слот готов / пул опустел / базе) */
  const measure = async (label: string, f: Record<string, unknown>, warm: boolean): Promise<string> => {
    const c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
    await c.hello();
    const t0 = Date.now();
    const sid = String(data(await c.cmd({ type: 'cmd:session.new', cwd: proj, model: 'glm-5.4', permissionMode: 'acceptEdits', ...f }))['sessionId']);
    await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    await until('готова', () => c.of('event:session.state').some((x) => x['sessionId'] === sid && x['state'] === 'idle'), 60_000);
    samples.push({ label, ms: Date.now() - t0, warm });
    c.close();
    return sid;
  };
  let helloPool: unknown;
  let statsPool: unknown;
  {
    const c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
    const hello = await c.hello();
    helloPool = data(hello)['pool'];
    statsPool = data(await c.cmd({ type: 'cmd:sys.stats' }))['pool'];
    c.close();
  }
  // 1) аккаунт службы: первый — тёплый (пул готов) / холодный (базы); 2) сразу второй — пул опустел → холодный; 3) после дозаправки — тёплый
  await measure(poolSize > 0 ? 'аккаунт службы · слот готов' : 'аккаунт службы · база', {}, poolSize > 0);
  if (poolSize > 0) {
    const before = zaiReady();
    await measure('аккаунт службы · сразу за первым (пул опустел)', {}, false);
    await until('дозаправился', async () => (out().match(/\[pool\] аккаунт службы: тёплый процесс готов/g) ?? []).length >= 2, 60_000);
    await measure('аккаунт службы · после дозаправки', {}, true);
    void before;
  } else {
    await measure('аккаунт службы · база, вторая', {}, false);
  }
  // профиль реестра (env → шлюз): свой тёплый слот
  await measure(poolSize > 0 ? 'профиль zai · слот готов' : 'профиль zai · база', { profile: 'zai' }, poolSize > 0);
  // холодно при пуле: окно компакта (Claude Code берёт его только при старте процесса)
  await measure(poolSize > 0 ? 'окно компакта · холодно' : 'окно компакта · база', { compactWindow: 150_000 }, false);
  // родитель с делегированием (in-process MCP) — холодно: проверено юнитами (pool-driver.spec), здесь делегирование включено —
  // все сессии выше тоже родители, поэтому тёплый путь в живом прогоне виден только с PERIMETER_DELEGATE=0
  const result: Run = { pool: poolSize > 0, samples, out, helloPool, statsPool, zaiReady };
  if (poolSize > 0) {
    // profile.update (инструменты фиксируются на старте) → слот профиля пересоздан
    const c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
    await c.hello();
    const before = zaiReady();
    const up = await c.cmd({ type: 'cmd:profile.update', profile: 'zai', tasks: false });
    if (up['ok'] !== true) throw new Error(`profile.update: ${JSON.stringify(up)}`);
    await until('слот zai пересоздан', () => zaiReady() >= before + 1, 90_000);
    c.close();
  }
  await down(hub.proc, 'SIGKILL');
  await down(host.proc, 'SIGTERM');
  return result;
}

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info: string) => { results.push([name, ok, info]) };
try {
  const cold = await run(0);
  const warm = await run(1);
  const ms = (r: Run, label: string): number => r.samples.find((s) => s.label === label)!.ms;
  const list = (r: Run): string => r.samples.map((s) => `${s.label}: ${s.ms} мс${s.warm ? ' (тёплый)' : ''}`).join('; ');
  check('база (POOL_SIZE=0): каждая новая сессия холодная, строк пула и поля pool нет', cold.samples.length === 4 && cold.helloPool === undefined && cold.statsPool === undefined && !/\[pool\]/.test(cold.out()), list(cold));
  check('POOL_SIZE=1 + POOL_PROFILES=all: хост поднял тёплые (stdout [pool] … готов: аккаунт службы и zai), pool {warm: 2, target: 2} в ack hello и cmd:sys.stats',
    /\[pool\] аккаунт службы: тёплый процесс готов/.test(warm.out()) && warm.zaiReady() >= 1 && JSON.stringify(warm.helloPool) === JSON.stringify({ warm: 2, target: 2 }) && JSON.stringify(warm.statsPool) === JSON.stringify({ warm: 2, target: 2 }),
    `${JSON.stringify(warm.helloPool)}; ${JSON.stringify(warm.statsPool)}; ${warm.out().split('\n').filter((l) => l.includes('[pool]') || l.includes('пул')).join(' | ')}`);
  const a = ms(cold, 'аккаунт службы · база');
  const b = ms(warm, 'аккаунт службы · слот готов');
  const z0 = ms(cold, 'профиль zai · база');
  const z1 = ms(warm, 'профиль zai · слот готов');
  check('тёплый слот быстрее холодного: аккаунт службы и профиль (числа — от cmd:session.new до idle)', b < a && z1 < z0, `служба: холодно ${a} мс → тёпло ${b} мс (${(a / b).toFixed(1)}×); zai: холодно ${z0} мс → тёпло ${z1} мс (${(z0 / z1).toFixed(1)}×)`);
  check('пул опустел → сессия холодная (число как у базы); после дозаправки — снова тёплая', ms(warm, 'аккаунт службы · сразу за первым (пул опустел)') > b && ms(warm, 'аккаунт службы · после дозаправки') <= b * 2, list(warm));
  check('окно компакта при пуле — холодно (claim окно не применяет)', ms(warm, 'окно компакта · холодно') >= a * 0.8, `окно: ${ms(warm, 'окно компакта · холодно')} мс против базы ${ms(cold, 'окно компакта · база')} мс`);
  check('cmd:profile.update (tasks: false) → тёплый слот профиля zai пересоздан (новая строка [pool] zai: готов)', warm.zaiReady() >= 2, `строк «[pool] zai: тёплый процесс готов»: ${warm.zaiReady()}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  for (const p of children) await down(p, 'SIGKILL');
  await gw.close();
  rmSync(home, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name} — ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
