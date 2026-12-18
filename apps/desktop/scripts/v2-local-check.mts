// Живой прогон локальной среды v2 без Electron (Э2-2, apps/desktop/main/v2-local.mjs): V2Local с настоящим prepare
// (dev-команды из корня репозитория: node --import tsx …host-main.ts / …hub-main.ts), настоящим spawn (process.execPath +
// ELECTRON_RUN_AS_NODE=1 — тот же spawnNode, что в приложении), SIGTERM как killTree; данные — временная папка, порты —
// 18895/18896 (заняты — соседние). Профили — синтетические (проверка синхронизации аккаунтов), ~/.perimeter/profiles.json
// не читается. Шаги:
//   1. «запущен» → вид с wsUrl; на портах слушают наши процессы; в данных: пароль 0600, профиль 0600, реестр без значения;
//   2. клиент ws: hello уровня 2 → ack proto 2 (с профилем), cmd:session.list → ок;
//   3. kill -9 хоста по PID → «упал (сигнал SIGKILL)» → перезапущен (новый PID, хаб тот же) → снова «запущен»;
//   4. kill -9 хаба → перезапущен (новый PID, хост тот же) → hello снова проходит;
//   5. stop() → оба порта свободны, процессы вышли.
// Запуск (из корня репозитория, ~30–60 с): npx tsx apps/desktop/scripts/v2-local-check.mts [порт хоста=18895] [порт хаба=18896] [--keep]
// Код выхода 0 — всё сошлось. Прикладывание Э2-3: так же поднимать среду из теста окна, только с настоящим Electron.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { makeV2Prepare, portIsFree, spawnNode, V2Local, type V2View } from '../main/v2-local.mjs';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const keep = process.argv.includes('--keep');
const hostPort = Number(args[0] ?? 18895);
const hubPort = Number(args[1] ?? 18896);
const dataDir = mkdtempSync(join(tmpdir(), 'v2-local-check-'));
const version = `${JSON.parse(readFileSync(join(repoRoot, 'apps', 'desktop', 'package.json'), 'utf8')).version}-check`;
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// синтетический профиль аккаунта: значение точно не секрет
const TOKEN = 'synthetic-token-not-a-secret';
const profiles = () => [
  { name: 'demo', description: 'демо-профиль (синтетика)', model: 'glm-demo', env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:9/', ANTHROPIC_AUTH_TOKEN: TOKEN }, models: [{ id: 'glm-demo', label: 'GLM demo' }] },
];

/** PID, слушающий порт на 127.0.0.1 (ss -ltnp); нет — null. */
function listenerPid(port: number): number | null {
  try {
    const out = execFileSync('ss', ['-ltnp'], { encoding: 'utf8' });
    const line = out.split('\n').find((l) => l.includes(`127.0.0.1:${port} `));
    return Number(/pid=(\d+)/.exec(line ?? '')?.[1] ?? 0) || null;
  } catch { return null; }
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
const mode = (f: string): string => (statSync(f).mode & 0o777).toString(8);
/** PID по номеру запуска (noUncheckedIndexedAccess): нет — значит процесс не стартовал, дальше смотреть нечего. */
const pid = (arr: number[], i: number): number => {
  const v = arr[i];
  if (v === undefined) throw new Error(`процесс №${i + 1} не стартовал (всего ${arr.length})`);
  return v;
};

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '} ${name}${detail ? ` — ${detail}` : ''}`);
};

async function waitFor(label: string, pred: () => boolean, ms: number, status: () => string): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error(`не дождались: ${label} (статус: ${status()})`);
    await sleep(100);
  }
}

// ─── Среда ────────────────────────────────────────────────────────────────────────────────────────────────────────
const pids: Record<'host' | 'hub', number[]> = { host: [], hub: [] };
const statuses: string[] = [];
const v2 = new V2Local({
  prepare: makeV2Prepare({ dist: 'dev', resourcesDir: '', repoRoot, dataDir, version, home: homedir(), baseEnv: process.env, ports: { host: hostPort, hub: hubPort }, profiles, isFree: portIsFree }),
  spawnProc: (a, cwd, env) => {
    const name = a.some((x) => x.includes('host-main') || x.endsWith('host.mjs')) ? 'host' : 'hub';
    const c = spawnNode(a, cwd, env);
    if (c.pid) pids[name].push(c.pid);
    c.stderr?.on('data', (d) => process.stderr.write(`[${name} stderr] ${d}`));
    c.stdout?.on('data', (d) => process.stdout.write(`[${name} stdout] ${d}`));
    return c;
  },
  killTree: (c) => c.kill('SIGTERM'),
  onStatus: (view: V2View) => { statuses.push(view.status); console.log(`[статус] ${view.status}`); },
  timings: { readyTimeoutMs: 90_000 },
});
const lastStatus = () => statuses.at(-1) ?? v2.status;

// ─── Клиент ws ────────────────────────────────────────────────────────────────────────────────────────────────────
type Frame = Record<string, unknown> & { id?: string; type?: string; ok?: boolean; data?: Record<string, unknown> };
async function wsRound(label: string, wsUrl: string): Promise<void> {
  const ws = new WebSocket(wsUrl);
  await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
  const pending = new Map<string, { res: (f: Frame) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  ws.on('message', (data) => {
    const f = JSON.parse(String(data)) as Frame;
    const p = f.id ? pending.get(f.id) : undefined;
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(f.id!);
    p.res(f);
  });
  let seq = 0;
  const cmd = (frame: object): Promise<Frame> => new Promise((res, rej) => {
    const id = `${label}-${++seq}`;
    const timer = setTimeout(() => { if (pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15_000);
    pending.set(id, { res, rej, timer });
    ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
  });
  const hello = await cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, client: { name: 'v2-local-check', version: '0' } });
  // ответ v2 — { v, ts, id, ok, data } (ack) или { ok: false, code, message } (err); поля type у него нет
  check(`${label}: hello уровня 2 → ack`, hello.ok === true, hello.ok === true ? `возможности: ${(hello.data?.['features'] as string[] | undefined)?.length ?? 0}` : `${hello['code']}: ${hello['message']}`);
  check(`${label}: ack proto 2`, hello.data?.['proto'] === 2, `proto=${hello.data?.['proto']}`);
  const prof = Array.isArray(hello.data?.['profiles']) ? (hello.data!['profiles'] as Array<{ name: string }>) : [];
  check(`${label}: профиль «demo» из данных в рукопожатии`, prof.some((p) => p.name === 'demo'), `${prof.length} проф.`);
  const list = await cmd({ type: 'cmd:session.list' });
  check(`${label}: cmd:session.list → ok`, list.ok === true && Array.isArray(list.data?.['sessions']), list.ok === true ? `сессий ${(list.data?.['sessions'] as unknown[])?.length}` : `${list['code']}: ${list['message']}`);
  ws.close();
}

// ─── Прогон ───────────────────────────────────────────────────────────────────────────────────────────────────────
const main = async (): Promise<void> => {
  console.log(`данные ${dataDir} · порты ${hostPort}/${hubPort} · версия ${version}`);
  for (const p of [hostPort, hubPort]) if (!(await portIsFree(p))) throw new Error(`порт ${p} занят — выберите другие`);

  console.log('\n1. запуск: хост → пароль → хаб');
  const started = v2.start();
  await waitFor('«запущен»', () => v2.status.startsWith('запущен'), 120_000, lastStatus);
  await started;
  const view = v2.view();
  check('статус «запущен · ws://…»', view.status === `запущен · ws://127.0.0.1:${hubPort}`, view.status);
  check('вид: wsUrl, порты, версия', view.wsUrl === `ws://127.0.0.1:${hubPort}` && view.hostPort === hostPort && view.hubPort === hubPort && view.version === version);
  check('порядок статусов: запускается… → запущен (без «упал»)', statuses[0] === 'запускается…' && statuses.at(-1)!.startsWith('запущен') && !statuses.some((s) => s.startsWith('упал')), statuses.join(' | '));
  check('хост запущен раньше хаба (по одному процессу)', pids.host.length === 1 && pids.hub.length === 1, `host=${pids.host.join(',')} hub=${pids.hub.join(',')}`);
  await sleep(300);
  check('на порту хоста слушает наш хост', listenerPid(hostPort) === pids.host[0], `ss: ${listenerPid(hostPort)} · наш ${pids.host[0]}`);
  check('на порту хаба слушает наш хаб', listenerPid(hubPort) === pids.hub[0], `ss: ${listenerPid(hubPort)} · наш ${pids.hub[0]}`);
  const tokenFile = join(dataDir, 'host-token');
  check('пароль канала создан хостом (0600)', existsSync(tokenFile) && mode(tokenFile) === '600', mode(tokenFile));
  const envFile = join(dataDir, 'profiles', 'demo.env');
  check('профиль синхронизирован: profiles/demo.env 0600', existsSync(envFile) && mode(envFile) === '600' && readFileSync(envFile, 'utf8').includes(`ANTHROPIC_AUTH_TOKEN=${TOKEN}`));
  const registry = readFileSync(join(dataDir, 'profiles.json'), 'utf8');
  check('реестр profiles.json без значения токена', registry.includes('"demo"') && !registry.includes(TOKEN));
  check('models.json не пишется (аккаунт по умолчанию — вход claude, модели неизвестны)', !existsSync(join(dataDir, 'models.json')));

  console.log('\n2. клиент: hello → ack proto 2, session.list');
  await wsRound('ws', view.wsUrl!);

  console.log('\n3. kill -9 хоста → перезапуск');
  const host0 = pid(pids.host, 0);
  const hub0 = pid(pids.hub, 0);
  process.kill(host0, 'SIGKILL');
  await waitFor('«упал (сигнал SIGKILL)»', () => v2.status.startsWith('упал (сигнал SIGKILL)'), 10_000, lastStatus);
  check('статус «упал (сигнал SIGKILL)»', v2.status.startsWith('упал (сигнал SIGKILL)'), v2.status);
  check('хаб не перезапускался (тот же PID)', pids.hub.length === 1 && alive(hub0));
  await waitFor('снова «запущен»', () => v2.status.startsWith('запущен'), 30_000, lastStatus);
  const host1 = pids.host.length > 1 ? pid(pids.host, 1) : null;
  check('хост перезапущен: новый PID на порту хоста', host1 !== null && host1 !== host0 && listenerPid(hostPort) === host1, `${host0} → ${host1 ?? 'нет'}`);
  check('статус снова «запущен»', v2.status === `запущен · ws://127.0.0.1:${hubPort}`, v2.status);
  await sleep(500); // хаб переподключается к хосту сам (паузы 100 мс → 3 с)

  console.log('\n4. kill -9 хаба → перезапуск, hello снова проходит');
  process.kill(hub0, 'SIGKILL');
  await waitFor('«упал» хаба', () => v2.status.startsWith('упал'), 10_000, lastStatus);
  await waitFor('снова «запущен»', () => v2.status.startsWith('запущен'), 30_000, lastStatus);
  const hub1 = pids.hub.length > 1 ? pid(pids.hub, 1) : null;
  check('хаб перезапущен: новый PID на порту хаба, хост тот же', hub1 !== null && hub1 !== hub0 && listenerPid(hubPort) === hub1 && pids.host.length === 2 && host1 !== null && alive(host1), `${hub0} → ${hub1 ?? 'нет'}`);
  await wsRound('ws после рестарта', view.wsUrl!);

  console.log('\n5. stop()');
  v2.stop();
  check('статус «остановлен», адреса нет', v2.status === 'остановлен' && v2.view().wsUrl === null, v2.status);
  await waitFor('процессы вышли', () => ![...pids.host, ...pids.hub].some(alive), 15_000, lastStatus);
  check('оба порта свободны', (await portIsFree(hostPort)) && (await portIsFree(hubPort)));
  check('никто не слушает (ss)', listenerPid(hostPort) === null && listenerPid(hubPort) === null);
  await sleep(1_500);
  check('после stop() перезапусков нет', pids.host.length === 2 && pids.hub.length === 2 && v2.status === 'остановлен');
};

main()
  .catch((e) => { failed = true; console.error(`\nFAIL  ${e instanceof Error ? e.stack ?? e.message : String(e)}`); })
  .finally(() => {
    v2.stop();
    if (keep) console.log(`\nданные сохранены: ${dataDir}`);
    else rmSync(dataDir, { recursive: true, force: true });
    console.log(failed ? '\nИТОГ: не сошлось' : '\nИТОГ: всё сошлось');
    process.exit(failed ? 1 : 0);
  });
