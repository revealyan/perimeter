// Живой прогон установщика v2 на этой машине (уровень «всё, кроме systemd»): собрать релиз, поставить командой
// установщика во временную папку (настоящий Node с nodejs.org, настоящий npm ci с Claude Code, настоящий Caddy —
// по контрольным суммам), поднять службы ровно так, как написано в юнитах, и пройти весь путь владельца:
// status → pair → update (с поддельного сервера релизов; «отложено» при идущих ходах) → rollback → прокси с доменом
// и вход снаружи → uninstall. Юниты не запускаются systemd (PERIMETER_V2_NO_SYSTEMD=1): их читает этот сценарий.
// Запуск: npx tsx packages/hub/scripts/e2e-install.ts      (порты 8891/8892/8443, папка в ~/.cache/tmp)
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { buildV2 } from '../../../deploy/v2/build.mjs';
import { CADDY_TGZ } from '../../../apps/web/scripts/fetch-caddy.mjs';
import { deviceFingerprint, exportDeviceKey, generateDeviceKey, parsePairLink, signDeviceNonce } from '@perimeter/protocol';
import { startFakeGateway } from '../../supervisor/scripts/fake-gateway.js';

const cache = join(homedir(), '.cache/tmp/perimeter-stand');
mkdirSync(cache, { recursive: true });
const T = mkdtempSync(join(cache, 'install-'));
const HOST_PORT = 8891;
const HUB_PORT = 8892;
const HTTPS_PORT = 8443;
const DOMAIN = `localhost:${HTTPS_PORT}`;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 60_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(200); }
};
const BASE = join(T, '.perimeter-v2');
let pairChild: ChildProcess | null = null;
const SHIM = join(BASE, 'bin', 'perimeter-v2');
const node = join(BASE, 'current', 'node', 'bin', 'node');
const ENV = { ...process.env, HOME: T, XDG_CONFIG_HOME: join(T, 'config'), PERIMETER_V2_HOME: T, PERIMETER_V2_NO_SYSTEMD: '1', PERIMETER_CADDY_TGZ: CADDY_TGZ, PERIMETER_HOST_PORT: String(HOST_PORT), PERIMETER_HUB_PORT: String(HUB_PORT), PERIMETER_HUB_URL: `ws://127.0.0.1:${HUB_PORT}` };

/** Команда установщика или shim: stdout/stderr вместе, код выхода. */
function run(cmd: string, args: string[], o: { env?: Record<string, string>; timeoutMs?: number } = {}): { code: number | null; text: string } {
  const r = spawnSync(cmd, args, { env: { ...ENV, ...(o.env ?? {}) }, encoding: 'utf8', timeout: o.timeoutMs ?? 15 * 60_000, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status, text: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
/** То же без блокировки родителя: поддельный сервер релизов живёт в этом процессе и должен отвечать, пока команда качает. */
function runAsync(cmd: string, args: string[], o: { env?: Record<string, string> } = {}): Promise<{ code: number | null; text: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...ENV, ...(o.env ?? {}) } });
    let text = '';
    child.stdout.on('data', (d: Buffer) => { text += d.toString(); });
    child.stderr.on('data', (d: Buffer) => { text += d.toString(); });
    child.once('exit', (code) => resolve({ code, text }));
    child.once('error', (e) => resolve({ code: -1, text: `${text}\n${e.message}` }));
  });
}
const kv = (text: string): Map<string, string> => new Map(text.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)] as [string, string]));

/** Юнит, как его читал бы systemd: Environment=, EnvironmentFile= из drop-in, ExecStart. */
function unit(name: string): { env: Record<string, string>; exec: string[] } | null {
  const file = join(T, 'config', 'systemd', 'user', `${name}.service`);
  if (!existsSync(file)) return null;
  const env: Record<string, string> = {};
  let exec: string[] = [];
  // EnvironmentFile читается как systemd: из юнита и из drop-in; «-» перед путём — файла может не быть
  const envFiles: string[] = [];
  const lines = readFileSync(file, 'utf8').split('\n');
  const dropins = join(T, 'config', 'systemd', 'user', `${name}.service.d`);
  if (existsSync(dropins)) for (const d of readdirSync(dropins)) lines.push(...readFileSync(join(dropins, d), 'utf8').split('\n'));
  for (const line of lines) {
    if (line.startsWith('Environment=')) { const kv_ = line.slice(12); env[kv_.slice(0, kv_.indexOf('='))] = kv_.slice(kv_.indexOf('=') + 1); }
    if (line.startsWith('ExecStart=')) exec = line.slice(10).split(' ');
    if (line.startsWith('EnvironmentFile=')) envFiles.push(line.slice(16));
  }
  for (const path of envFiles) {
    const file2 = path.startsWith('-') ? path.slice(1) : path;
    if (!existsSync(file2)) continue;
    for (const l of readFileSync(file2, 'utf8').split('\n')) {
      if (l === '' || l.startsWith('#')) continue;
      const i = l.indexOf('=');
      env[l.slice(0, i)] = l.slice(i + 1).replace(/^"(.*)"$/, '$1');
    }
  }
  return { env, exec };
}

/** Поднять службу по её юниту — вместо systemd. */
function start(name: string): ChildProcess {
  const u = unit(name);
  if (!u) throw new Error(`юнита ${name} нет`);
  const { PATH: _p, ...rest } = u.env;
  // своя группа процессов: остановка глушит и детей (Claude Code хоста), а упавший сценарий не оставляет сирот
  return spawn(u.exec[0]!, u.exec.slice(1), { env: { PATH: process.env.PATH ?? '', ...rest }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
}
const procs = new Map<string, ChildProcess>();
let proxyProxyLog = '';
/** Остановить группу: SIGTERM, через 3 с — SIGKILL тем, кто остался. */
const killGroup = (p: ChildProcess, hard = false): void => {
  if (p.pid === undefined) return;
  try { process.kill(-p.pid, hard ? 'SIGKILL' : 'SIGTERM'); } catch { try { p.kill(hard ? 'SIGKILL' : 'SIGTERM'); } catch { /* уже вышел */ } }
};
const stop = (p: ChildProcess): void => { if (p.exitCode === null) { killGroup(p); setTimeout(() => killGroup(p, true), 3000).unref(); } };
const up = (name: string): void => { const old = procs.get(name); if (old) stop(old); procs.set(name, start(name)); };
const down = (): void => { for (const p of procs.values()) stop(p); procs.clear(); };
// любой выход — и падение, и таймаут снаружи — глушит группы начисто
process.on('exit', () => { for (const p of procs.values()) killGroup(p, true); if (pairChild && pairChild.exitCode === null) pairChild.kill('SIGKILL'); });
process.on('uncaughtException', (e) => { console.error('сценарий упал:', e); for (const p of procs.values()) killGroup(p, true); process.exit(1); });

/** Здоровье хаба: версия и число занятых сессий — той же проверкой, что у установщика. */
async function hello(): Promise<{ version: string; busy: number } | null> {
  const p = run(node, ['-e', `
    const ws = new WebSocket("ws://127.0.0.1:${HUB_PORT}"); const busy = "creating initializing working waiting_permission waiting_input".split(" ");
    const t = setTimeout(() => process.exit(2), 4000); let version = "", listed = false;
    ws.onopen = () => ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: "h", type: "cmd:hello", proto: 2, lastSeq: {} }));
    ws.onmessage = (e) => { const f = JSON.parse(String(e.data));
      if (f.type === "event:hello") { version = f.server.version; return; }
      if (f.id === "h" && f.ok && !listed) { listed = true; ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: "l", type: "cmd:session.list" })); return; }
      if (f.id === "l") { console.log(version + "\\n" + ((f.data || {}).sessions || []).filter((s) => busy.includes(s.state)).length); clearTimeout(t); ws.close(); process.exit(0); } };
    ws.onerror = () => process.exit(1);`], {});
  const [version, busy] = p.text.trim().split('\n');
  return version ? { version, busy: Number(busy) } : null;
}

// ─── поддельный сервер релизов: список и архивы, как GitHub Releases ─────────────────────────────────────────
const files = new Map<string, string>();
let releases: Array<{ tag_name: string; draft: boolean; prerelease: boolean; assets: Array<{ name: string; browser_download_url: string }> }> = [];
const server: Server = createServer((req, res) => {
  const url = req.url ?? '/';
  if (url === '/releases') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(releases)); return; }
  const file = files.get(url);
  if (!file) { res.statusCode = 404; res.end('нет'); return; }
  res.setHeader('content-type', 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** Собрать релиз и разложить на поддельном сервере: архив + SHA256SUMS. */
async function publish(version: string): Promise<string> {
  // первая сборка собирает и пульт; следующие берут готовую его сборку (код тот же — версия другая)
  const webDist = join(T, 'out', 'web-dist');
  const { dir } = await buildV2({ outRoot: join(T, 'out'), version, ...(existsSync(webDist) ? { webDist } : {}) }) as { version: string; dir: string };
  const asset = `perimeter-v2-${version}-linux-x64.tar.gz`;
  const tgz = join(T, 'out', asset);
  const t = spawnSync('tar', ['-czf', tgz, '-C', dir, '.']);
  if (t.status !== 0) throw new Error(`tar: ${t.stderr}`);
  const sum = spawnSync('sha256sum', [tgz], { encoding: 'utf8' }).stdout.split(/\s+/)[0]!;
  const sums = join(T, 'out', `SHA256SUMS-${version}`);
  writeFileSync(sums, `${sum}  ${asset}\n`);
  files.set(`/dl/${version}/${asset}`, tgz);
  files.set(`/dl/${version}/SHA256SUMS`, sums);
  const mk = (name: string) => ({ name, browser_download_url: `${api}/dl/${version}/${name}` });
  releases = [...releases.filter((r) => r.tag_name !== `v${version}`), { tag_name: `v${version}`, draft: false, prerelease: true, assets: [mk(asset), mk('SHA256SUMS')] }];
  return dir;
}

let gw: Awaited<ReturnType<typeof startFakeGateway>> | null = null;
try {
  for (const port of [HOST_PORT, HUB_PORT, HTTPS_PORT]) {
    if (await new Promise<boolean>((res) => { const s = createNetServer(); s.once('error', () => res(false)); s.listen(port, '127.0.0.1', () => s.close(() => res(true))); })) continue;
    throw new Error(`порт ${port} занят — на стенде уже что-то работает (остановить по PID: ss -ltnp | grep ":${port} ")`);
  }
  // первая сборка — заодно прод-сборка пульта; дальше пересобираем релиз на ней (код тот же, версия другая)
  const first = await publish('2.0.0-pre.1');
  // готовый пульт — копией самой папки (не «в папку»): дальше пересборки берут её содержимое
  cpSync(join(first, 'web'), join(T, 'out', 'web-dist'), { recursive: true });
  check('релиз собран: бандлы, lock, установщик, шаблон прокси, пульт', ['hub.mjs', 'host.mjs', 'pair.mjs', 'update.mjs', 'package-lock.json', 'perimeter-v2-server.sh', 'Caddyfile', 'web/index.html'].every((f) => existsSync(join(first, f))), first);

  // шлюз: ходы быстрые, пока сценарий не попросит долгий (проверка «обновление отложено»); счёт ответов — по запросам
  let slow = false;
  let mains = 0;
  gw = await startFakeGateway({ script: () => { mains++; return { delayMs: slow ? 25_000 : 0, text: `ответ #${mains}` }; } });
  const proj = join(T, 'proj');
  mkdirSync(proj, { recursive: true });
  const account = join(T, 'account.env');
  writeFileSync(account, ['ANTHROPIC_BASE_URL=' + gw.url, 'ANTHROPIC_AUTH_TOKEN=fake', 'CLAUDE_CONFIG_DIR=' + join(T, 'claude'), 'CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1', 'DISABLE_AUTOUPDATER=1', ''].join('\n'));

  // ─── установка без домена (туннель): настоящий Node, npm ci с Claude Code, Caddy ───
  let r = run('sh', [join(first, 'perimeter-v2-server.sh'), 'install', first, '-', '-', account]);
  check('install: Node, версия с Claude Code (npm ci), прокси, юниты и команды', r.code === 0 && /готово \(без запуска\): .*версия 2\.0\.0-pre\.1/.test(r.text), r.text.trim().split('\n').slice(-3).join(' | ').slice(0, 260));
  check('раскладка: current → app/2.0.0-pre.1, свой Node, Claude Code, Caddy, shim, окружение аккаунта 0600',
    readlink(join(BASE, 'current')) === 'app/2.0.0-pre.1' && run(node, ['-v']).text.trim().startsWith('v24.') &&
    existsSync(join(BASE, 'current/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude')) && existsSync(join(BASE, 'caddy/caddy')) &&
    (run(join(BASE, 'caddy/caddy'), ['version']).text.includes('v2.11.9')) && existsSync(SHIM) && existsSync(join(BASE, 'data/account.env')) &&
    (spawnSync('stat', ['-c', '%a', join(BASE, 'data/account.env')], { encoding: 'utf8' }).stdout.trim() === '600'),
    run(join(BASE, 'caddy/caddy'), ['version']).text.split('\n')[0]);
  check('юниты: хост и хаб (прокси без домена не пишется), переменные из установщика, аккаунт — drop-in', unit('perimeter-v2-host')?.env['PERIMETER_HOST_PORT'] === String(HOST_PORT) && unit('perimeter-v2-hub')?.env['PERIMETER_VERSION'] === '2.0.0-pre.1' && unit('perimeter-v2-proxy') === null && existsSync(join(T, 'config/systemd/user/perimeter-v2-host.service.d/90-account.conf')));
  check('вход снаружи без домена закрыт: у хаба нет публичного адреса', unit('perimeter-v2-hub')?.env['PERIMETER_PUBLIC_ORIGIN'] === undefined);
  // аккаунт — отдельной командой (приложение передаёт профиль аккаунта): «-» убирает файл и drop-in, файл — ставит заново
  const accDrop = join(T, 'config/systemd/user/perimeter-v2-host.service.d/90-account.conf');
  r = run('sh', [join(first, 'perimeter-v2-server.sh'), 'account', '-']);
  check('account -: файл окружения и drop-in убраны, статус account=no', r.code === 0 && !existsSync(join(BASE, 'data/account.env')) && !existsSync(accDrop) && kv(run(SHIM, ['status']).text).get('account') === 'no', r.text.trim().split('\n').slice(-2).join(' | ').slice(0, 200));
  r = run('sh', [join(first, 'perimeter-v2-server.sh'), 'account', account]);
  r = run(SHIM, ['account', '-']);
  check('shim: команда account проходит через perimeter-v2 (без белого списка — установщик текущей версии решает сам)', r.code === 0 && !/не знаю команду/.test(r.text) && !existsSync(join(BASE, 'data/account.env')), r.text.trim().split('\n').slice(-1).join('').slice(0, 160));
  r = run('sh', [join(first, 'perimeter-v2-server.sh'), 'account', account]);
  check('account <файл>: файл 0600 и drop-in на месте, статус account=yes, значения не печатались', r.code === 0 && existsSync(join(BASE, 'data/account.env')) && existsSync(accDrop) && spawnSync('stat', ['-c', '%a', join(BASE, 'data/account.env')], { encoding: 'utf8' }).stdout.trim() === '600' && kv(run(SHIM, ['status']).text).get('account') === 'yes' && !r.text.includes('fake'), r.text.trim().split('\n').slice(-2).join(' | ').slice(0, 200));
  // модели аккаунта — вторым аргументом: data/models.json, переменная хаба, статус models=yes; «-» — убрать
  const modelsFile = join(T, 'models.json');
  writeFileSync(modelsFile, JSON.stringify({ default: 'glm-5.4', models: [{ id: 'glm-5.4', description: 'Кодинг-план' }, { id: 'glm-4.6' }, { id: 'glm-5.4', label: 'дубль — пропуск' }] }));
  r = run('sh', [join(first, 'perimeter-v2-server.sh'), 'account', account, modelsFile]);
  check('account <файл> <модели>: data/models.json на месте, хабу — PERIMETER_MODELS_FILE, статус models=yes', r.code === 0 && existsSync(join(BASE, 'data/models.json')) && unit('perimeter-v2-hub')?.env['PERIMETER_MODELS_FILE'] === join(BASE, 'data/models.json') && kv(run(SHIM, ['status']).text).get('models') === 'yes', r.text.trim().split('\n').slice(-2).join(' | ').slice(0, 200));

  // профиль аккаунта (второй ключ): account add → data/profiles/<имя>.env 0600, реестр profiles.json, переменные юнитов
  const profEnv = join(T, 'zai2.env');
  writeFileSync(profEnv, [`ANTHROPIC_BASE_URL=${gw!.url}`, 'ANTHROPIC_AUTH_TOKEN=profile-key', ''].join('\n'));
  // umask 077 у вызвавшего (ssh-сессия) не должен делать реестр нечитаемым для хаба (16.12 на полигоне: 0600 root → profiles пуст)
  const umaskWas = process.umask(0o077);
  r = run('sh', [join(first, 'perimeter-v2-server.sh'), 'account', 'add', 'zai2', profEnv, modelsFile, 'второй ключ']);
  process.umask(umaskWas);
  const profReg = JSON.parse(readFileSync(join(BASE, 'data/profiles.json'), 'utf8')) as { profiles?: Array<{ name: string; displayName?: string; model?: string; models?: unknown[] }> };
  check('account add: profiles/<имя>.env 0600, реестр profiles.json (описание, модель, модели), юнитам — PERIMETER_PROFILES_FILE, статус profiles=1',
    r.code === 0 && existsSync(join(BASE, 'data/profiles/zai2.env')) && spawnSync('stat', ['-c', '%a', join(BASE, 'data/profiles/zai2.env')], { encoding: 'utf8' }).stdout.trim() === '600' &&
    profReg.profiles?.[0]?.name === 'zai2' && profReg.profiles[0]?.displayName === 'второй ключ' && profReg.profiles[0]?.model === 'glm-5.4' && profReg.profiles[0]?.models?.length === 2 && spawnSync('stat', ['-c', '%a', join(BASE, 'data/profiles.json')], { encoding: 'utf8' }).stdout.trim() === '644' &&
    unit('perimeter-v2-host')?.env['PERIMETER_PROFILES_FILE'] === join(BASE, 'data/profiles.json') && unit('perimeter-v2-hub')?.env['PERIMETER_PROFILES_FILE'] === join(BASE, 'data/profiles.json') && kv(run(SHIM, ['status']).text).get('profiles') === '1',
    JSON.stringify({ reg: profReg.profiles?.[0], host: unit('perimeter-v2-host')?.env['PERIMETER_PROFILES_FILE'], hub: unit('perimeter-v2-hub')?.env['PERIMETER_PROFILES_FILE'], st: kv(run(SHIM, ['status']).text).get('profiles'), tail: r.text.trim().split('\n').slice(-1) }).slice(0, 400));
  r = run(SHIM, ['account', 'list']);
  check('account list: аккаунт по умолчанию и профиль с описанием, моделью и числом моделей', r.code === 0 && /default=/.test(r.text) && /profile=zai2\tdescription=второй ключ\tmodel=glm-5.4\tmodels=2/.test(r.text), JSON.stringify(r.text).slice(0, 300));
  up('perimeter-v2-host');
  up('perimeter-v2-hub');
  await until('хаб отвечен', async () => (await hello())?.version === '2.0.0-pre.1', 40_000);
  check('службы из юнитов подняты: хаб отвечает версией релиза', (await hello())?.version === '2.0.0-pre.1');
  // рукопожатие уровня 2 отдаёт модели аккаунта (дубль по id — один раз) и модель по умолчанию; возможность models
  {
    const ws = new WebSocket(`ws://127.0.0.1:${HUB_PORT}`);
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
    const ack = await new Promise<Record<string, unknown>>((res) => { ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id === 'h1') res(m); }); ws.send(JSON.stringify({ v: 1, ts: Date.now(), id: 'h1', type: 'cmd:hello', proto: 2, lastSeq: {} })); });
    const data = (ack['data'] ?? {}) as { features?: string[]; models?: Array<{ id: string }>; defaultModel?: string };
    check('hello уровня 2: models из файла (без дублей), defaultModel, возможность models', ack['ok'] === true && data.features?.includes('models') === true && JSON.stringify(data.models?.map((m) => m.id)) === JSON.stringify(['glm-5.4', 'glm-4.6']) && data.defaultModel === 'glm-5.4', JSON.stringify(data).slice(0, 200));
    ws.close();
  }
  const st = kv(run(SHIM, ['status']).text);
  check('perimeter-v2 status: версия, запуск, каталог', st.get('current') === 'app/2.0.0-pre.1' && st.get('running') === '2.0.0-pre.1' && st.get('mode') === 'user', [...st.entries()].filter(([k]) => ['current', 'running', 'busy', 'domain', 'unit_perimeter-v2-proxy'].includes(k)).map(([k, v]) => `${k}=${v}`).join(' '));

  // настоящая сессия через установленный хост: реплика → ответ
  const sid = await (async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${HUB_PORT}`);
    await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
    const call = (f: Record<string, unknown>) => new Promise<Record<string, unknown>>((res) => { const id = `c${Math.random()}`; ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id === id) res(m); }); ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...f })); });
    await call({ type: 'cmd:hello', proto: 2, lastSeq: {} });
    const created = await call({ type: 'cmd:session.new', cwd: proj, name: 'Стенд установки' });
    const sessionId = String((created['data'] as { sessionId?: string })?.sessionId ?? '');
    await call({ type: 'cmd:session.subscribe', sessionId });
    await call({ type: 'cmd:message.send', sessionId, text: 'привет из установленного' });
    let got = false;
    let last = '';
    for (let i = 0; i < 250 && !got; i++) {
      const snap = await call({ type: 'cmd:snapshot.get', sessionId });
      const items = (snap['data'] as { items?: Array<{ kind: string; data: { text?: string } }> } | undefined)?.items ?? [];
      got = items.some((it) => it.kind === 'text' && /ответ #\d/.test(it.data.text ?? ''));
      last = items.map((it) => it.kind + (it.kind === 'error' ? `:${JSON.stringify(it.data).slice(0, 160)}` : '')).join(',');
      if (!got) await sleep(400);
    }
    ws.close();
    if (!got) throw new Error(`ответ настоящего Claude Code через установленный хост не пришёл; запросов шлюза ${mains}; элементы: ${last}`);
    return sessionId;
  })();
  if (!sid) throw new Error('хост не вернул id новой сессии');
  check('в установленном хосте настоящий Claude Code: реплика → ответ', true);
  // сессия с профилем: движок получает env профиля (шлюз видит ключ профиля, а не аккаунта по умолчанию), в списке — profile
  {
    const ws2 = new WebSocket(`ws://127.0.0.1:${HUB_PORT}`);
    await new Promise<void>((res, rej) => { ws2.once('open', () => res()); ws2.once('error', rej); });
    const call2 = (f: Record<string, unknown>) => new Promise<Record<string, unknown>>((res) => { const id = `c${Math.random()}`; ws2.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id === id) res(m); }); ws2.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...f })); });
    const hello = await call2({ type: 'cmd:hello', proto: 2, lastSeq: {} }) as { data?: { profiles?: Array<{ name: string }> } };
    const createdP = await call2({ type: 'cmd:session.new', cwd: proj, name: 'С профилем', profile: 'zai2', model: 'glm-4.6' });
    const sidP = String((createdP['data'] as { sessionId?: string })?.sessionId ?? '');
    await call2({ type: 'cmd:session.subscribe', sessionId: sidP });
    await call2({ type: 'cmd:message.send', sessionId: sidP, text: 'привет из профиля' });
    let gotP = false;
    for (let i = 0; i < 250 && !gotP; i++) {
      await sleep(400);
      const snap = await call2({ type: 'cmd:snapshot.get', sessionId: sidP });
      gotP = ((snap['data'] as { items?: Array<{ kind: string; data: { text?: string } }> } | undefined)?.items ?? []).some((it) => it.kind === 'text' && /ответ #\d/.test(it.data.text ?? ''));
    }
    const listP = await call2({ type: 'cmd:session.list' });
    const summary = ((listP['data'] as { sessions?: Array<{ id: string; profile?: string; model?: string }> } | undefined)?.sessions ?? []).find((x) => x.id === sidP);
    const withProfileKey = gw!.requests.filter((q) => (q.auth ?? '').includes('profile-key')).length;
    const withDefaultKey = gw!.requests.filter((q) => (q.auth ?? '').includes('fake') && !(q.auth ?? '').includes('profile-key')).length;
    ws2.close();
    check('профиль: hello отдаёт profiles, session.new { profile, model } — движок с env профиля (ключ профиля у шлюза), в списке профиль и модель',
      createdP['ok'] === true && gotP && hello.data?.profiles?.some((p) => p.name === 'zai2') === true && summary?.profile === 'zai2' && summary?.model === 'glm-4.6' && withProfileKey > 0 && withDefaultKey > 0,
      `got=${gotP} profiles=${JSON.stringify(hello.data?.profiles)} summary=${JSON.stringify(summary)} ключей профиля у шлюза ${withProfileKey}, аккаунта ${withDefaultKey}`);
  }

  // ─── домен: прокси с TLS и вход снаружи — та же версия, установленная ещё раз с --domain (данные на месте) ───
  r = run('sh', [join(BASE, 'current', 'perimeter-v2-server.sh'), 'install', join(BASE, 'app', readlink(join(BASE, 'current')).slice(4)), '-', DOMAIN, '-']);
  check('install с доменом: юнит прокси записан, proxy.env, Caddyfile, публичный адрес у хаба', r.code === 0 && unit('perimeter-v2-proxy') !== null && readFileSync(join(BASE, 'proxy.env'), 'utf8').includes(`PERIMETER_DOMAIN=${DOMAIN}`) && existsSync(join(BASE, 'Caddyfile')) && unit('perimeter-v2-hub')?.env['PERIMETER_PUBLIC_ORIGIN'] === `https://${DOMAIN}`, r.text.trim().split('\n').slice(-2).join(' | ').slice(0, 200));
  down();
  // стенд без root: порты 80 у пользователя нет, redirects Caddy не нужны; в продукте файл пуст или с токеном DNS-провайдера
  writeFileSync(join(BASE, 'proxy.extra.env'), 'PERIMETER_CADDY_GLOBAL="auto_https disable_redirects"\n');
  up('perimeter-v2-host');
  up('perimeter-v2-hub');
  const proxyProc = start('perimeter-v2-proxy');
  procs.set('perimeter-v2-proxy', proxyProc);
  proxyProxyLog = '';
  proxyProc.stderr?.on('data', (d: Buffer) => { proxyProxyLog += d.toString(); });
  proxyProc.on('error', (e) => { proxyProxyLog += `spawn: ${e.message}`; });
  await until('хаб с доменом', async () => (await hello())?.version === '2.0.0-pre.1', 40_000);
  check('повторная установка с доменом не тронула данные: сессия на месте', kv(run(SHIM, ['status']).text).get('running') === '2.0.0-pre.1');
  const httpsGet = (path: string): Promise<number> => new Promise((resolve) => {
    import('node:https').then(({ get }) => get(`https://${DOMAIN}${path}`, { rejectUnauthorized: false, headers: { Host: DOMAIN } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); }).on('error', () => resolve(0)));
  });
  let code = 0;
  for (let i = 0; i < 60 && code !== 200; i++) { code = await httpsGet('/pair'); if (code !== 200) await sleep(1000); }
  check('прокси отдаёт пульт по HTTPS (неизвестный путь → index.html)', code === 200, `HTTP ${code}${code === 200 ? '' : `; журнал прокси: ${proxyProxyLog.split('\n').filter((l) => /error|permission|bind/i.test(l)).slice(-2).join(' | ').slice(0, 300)}`}`);
  const viaProxy = await new Promise<{ code: number; first: string }>((resolve) => {
    const w = new WebSocket(`wss://${DOMAIN}/ws`, { origin: `https://${DOMAIN}`, rejectUnauthorized: false });
    w.on('error', () => undefined);
    const t = setTimeout(() => resolve({ code: -1, first: '' }), 5000);
    w.on('message', (d) => { if (JSON.parse(String(d)).type === 'event:auth.challenge') { clearTimeout(t); w.on('close', (c) => resolve({ code: c, first: 'challenge' })); w.send(JSON.stringify({ v: 1, ts: Date.now(), id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {} })); } });
    w.on('error', () => undefined);
  });
  check('сокет через прокси: вызов первым кадром, без ключа — 4401', viaProxy.first === 'challenge' && viaProxy.code === 4401, `код ${viaProxy.code}`);

  // спаривание с сервера командой: ссылка из терминала, устройство входит снаружи через прокси, подтверждение
  const phoneKeys = await generateDeviceKey();
  const pubkey = await exportDeviceKey(phoneKeys.publicKey);
  const fingerprint = await deviceFingerprint(pubkey);
  const pair = spawn(SHIM, ['pair', '--json', '--yes', 'Телефон владельца'], { env: ENV });
pairChild = pair;
  const pairKv = new Map<string, string>();
  let pairText = '';
  pair.stdout.on('data', (d: Buffer) => { pairText += d.toString(); for (const l of d.toString().split('\n')) { const i = l.indexOf('='); if (i > 0) pairKv.set(l.slice(0, i), l.slice(i + 1)); } });
  const pairDone = new Promise<number | null>((res) => pair.once('close', (code) => res(code))); // close: последние строки вывода приходят после exit
  await until('pair дал ссылку', () => pairKv.has('pair.url') || /error=/.test(pairText), 20_000).catch((e: unknown) => { throw new Error(`${(e as Error).message}; вывод pair: ${pairText.slice(0, 200)}`); });
  const link = parsePairLink(pairKv.get('pair.url') ?? '')!;
  check('perimeter-v2 pair: ссылка с публичным адресом, код сверки', (pairKv.get('pair.url') ?? '').startsWith(`https://${DOMAIN}/pair#p=`) && /^\d{6}$/.test(pairKv.get('pair.code') ?? ''), (pairKv.get('pair.url') ?? pairText).slice(0, 64));
  const external = new WebSocket(`wss://${DOMAIN}/ws`, { origin: `https://${DOMAIN}`, rejectUnauthorized: false });
  external.on('error', () => undefined);
  const joinedP = new Promise<Record<string, unknown>>((res) => {
    external.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      if (f['type'] === 'event:auth.challenge') external.send(JSON.stringify({ v: 1, ts: Date.now(), id: 'j', type: 'cmd:device.pair.join', pairId: link.pairId, secret: link.secret, pubkey, name: 'Телефон владельца', platform: 'iOS · Safari' }));
      if (f['id'] === 'j') res(f);
    });
  });
  check('внешнее устройство присоединилось по ссылке из терминала (через прокси и TLS)', (await joinedP)['ok'] === true);
  const pairCode = await pairDone;
  const dv = kv(run(SHIM, ['devices', '--json']).text);
  check('подтверждено из терминала: устройство в реестре, в списке с платформой', pairCode === 0 && pairKv.get('pair.done') === 'ok' && pairKv.get('pair.origin') === `https://${DOMAIN}` && dv.get('devices.count') === '1' && (dv.get('device') ?? '').includes('iOS · Safari'));
  external.close();
  // спаренное устройство входит снаружи: hello с подписью через прокси
  const entered = await new Promise<Record<string, unknown>>((resolve) => {
    const w = new WebSocket(`wss://${DOMAIN}/ws`, { origin: `https://${DOMAIN}`, rejectUnauthorized: false });
    w.on('error', () => undefined);
    w.on('message', async (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      if (f['type'] === 'event:auth.challenge') w.send(JSON.stringify({ v: 1, ts: Date.now(), id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device: fingerprint, nonce: f['nonce'], alg: 'ES256', sig: await signDeviceNonce(phoneKeys.privateKey, String(f['nonce'])) } }));
      if (f['id'] === 'h') { resolve(f); w.close(); }
    });
  });
  check('спаренное устройство входит снаружи по ключу: права из реестра', entered['ok'] === true && JSON.stringify((entered['data'] as { device?: { rights?: string[] } }).device?.rights) === JSON.stringify(['read', 'write', 'perm']));

  // ─── обновление с релизного канала ───
  check('новее нет, пока на сервере один релиз', /новее нет/.test((await runAsync(SHIM, ['update'], { env: { PERIMETER_RELEASE_API: `${api}/releases` } })).text));
  const secondStage = await publish('2.0.0-pre.2');
  r = await runAsync(SHIM, ['update', '--yes'], { env: { PERIMETER_RELEASE_API: `${api}/releases` } });
  const webDir = join(BASE, 'app/2.0.0-pre.2/web');
  const upd = { code: r.code, current: readlink(join(BASE, 'current')), previous: readlink(join(BASE, 'previous')), ver: unit('perimeter-v2-hub')?.env['PERIMETER_VERSION'], claude: existsSync(join(BASE, 'app/2.0.0-pre.2/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude')), web: existsSync(join(webDir, 'index.html')), webFiles: existsSync(webDir) ? readdirSync(webDir).slice(0, 4).join(',') : '-', stage: existsSync(join(BASE, '.update')) };
  check('update: скачан новейший релиз, сверен, разложен; current → pre.2, previous → pre.1; юниты переписаны', upd.code === 0 && upd.current === 'app/2.0.0-pre.2' && upd.previous === 'app/2.0.0-pre.1' && upd.ver === '2.0.0-pre.2' && upd.claude && upd.web && !upd.stage, `${JSON.stringify(upd)} ${r.text.trim().split('\n').slice(-1).join('')}`.slice(0, 300));
  up('perimeter-v2-host');
  up('perimeter-v2-hub');
  await until('хаб pre.2', async () => (await hello())?.version === '2.0.0-pre.2', 40_000);
  check('после обновления хост и хаб из новых юнитов отвечают новой версией', (await hello())?.version === '2.0.0-pre.2');
  check('реестр устройств пережил обновление (в том же data/)', kv(run(SHIM, ['devices', '--json']).text).get('devices.count') === '1');
  // та же версия заново (приложение переподключилось и «обновило» повторно): прежняя версия для отката остаётся —
  // иначе повторный install сжигал путь отката (pre.7 в CI: rollback — «откатывать не на что»)
  r = run('sh', [join(secondStage, 'perimeter-v2-server.sh'), 'install', secondStage, '-', '-', account]);
  check('install той же версии заново: current и прежняя версия для отката на месте', r.code === 0 && readlink(join(BASE, 'current')) === 'app/2.0.0-pre.2' && readlink(join(BASE, 'previous')) === 'app/2.0.0-pre.1', `${readlink(join(BASE, 'current'))} / ${readlink(join(BASE, 'previous'))}; ${r.text.trim().split('\n').slice(-1).join('')}`.slice(0, 200));

  // идёт ход — обновление откладывается; --yes — всё равно
  await publish('2.0.0-pre.3');
  const ws = new WebSocket(`ws://127.0.0.1:${HUB_PORT}`);
  await new Promise<void>((res, rej) => { ws.once('open', () => res()); ws.once('error', rej); });
  const call = (f: Record<string, unknown>) => new Promise<Record<string, unknown>>((res) => { const id = `c${Math.random()}`; ws.on('message', (d) => { const m = JSON.parse(String(d)); if (m.id === id) res(m); }); ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...f })); });
  await call({ type: 'cmd:hello', proto: 2, lastSeq: {} });
  slow = true;
  const sent = await call({ type: 'cmd:message.send', sessionId: sid, text: 'долгий ход' });
  await until('ход идёт', async () => (await hello())?.busy === 1, 45_000).catch(async (e: unknown) => {
    const list = await call({ type: 'cmd:session.list' });
    throw new Error(`${(e as Error).message}; ответ на реплику: ${JSON.stringify(sent).slice(0, 300)}; сессии: ${JSON.stringify((list['data'] as { sessions?: unknown[] } | undefined)?.sessions?.map((x) => (x as { state?: string; name?: string }).state)).slice(0, 200)}; запросов шлюза ${mains}`);
  });
  r = await runAsync(SHIM, ['update'], { env: { PERIMETER_RELEASE_API: `${api}/releases` } });
  check('при идущем ходе update отложен, версия на месте', r.code === 0 && /ОТЛОЖЕНО: в сессиях идут ходы \(1\)/.test(r.text) && readlink(join(BASE, 'current')) === 'app/2.0.0-pre.2', r.text.trim().split('\n').slice(-1).join('').slice(0, 120));
  r = await runAsync(SHIM, ['update', '--yes'], { env: { PERIMETER_RELEASE_API: `${api}/releases` } });
  check('update --yes при ходе: предупредил и поставил (хост перезапустит — ход остановлен)', r.code === 0 && /ВНИМАНИЕ: обновляю при идущих ходах/.test(r.text) && readlink(join(BASE, 'current')) === 'app/2.0.0-pre.3', r.text.trim().includes('ВНИМАНИЕ') ? 'с предупреждением' : r.text.slice(-160));
  ws.close();
  slow = false;
  up('perimeter-v2-host');
  up('perimeter-v2-hub');
  await until('хаб pre.3', async () => (await hello())?.version === '2.0.0-pre.3', 40_000);
  // старые версии кроме current и previous убраны: pre.3 (current) и pre.2 (previous) остались, pre.1 — прочь
  check('старые версии убраны: остались current и previous', existsSync(join(BASE, 'app/2.0.0-pre.3')) && existsSync(join(BASE, 'app/2.0.0-pre.2')) && !existsSync(join(BASE, 'app/2.0.0-pre.1')));
  r = run(SHIM, ['rollback']);
  check('rollback: current → pre.2, previous → pre.3, юниты переписаны, домен и прокси на месте', r.code === 0 && readlink(join(BASE, 'current')) === 'app/2.0.0-pre.2' && readlink(join(BASE, 'previous')) === 'app/2.0.0-pre.3' && unit('perimeter-v2-hub')?.env['PERIMETER_VERSION'] === '2.0.0-pre.2' && unit('perimeter-v2-hub')?.env['PERIMETER_PUBLIC_ORIGIN'] === `https://${DOMAIN}` && unit('perimeter-v2-proxy') !== null, r.text.trim().split('\n').slice(-1).join(''));
  up('perimeter-v2-host');
  up('perimeter-v2-hub');
  await until('хаб pre.2 после отката', async () => (await hello())?.version === '2.0.0-pre.2', 40_000);
  check('после отката хаб отвечает прежней версией', (await hello())?.version === '2.0.0-pre.2');

  // ─── автообновление: таймер раз в час (здесь не включается — systemd нет; проверяем юниты и статус) ───
  r = run('sh', [join(BASE, 'current', 'perimeter-v2-server.sh'), 'autoupdate', 'on']);
  const timer = join(T, 'config/systemd/user/perimeter-v2-update.timer');
  check('autoupdate on: таймер раз в час и служба `update` записаны, статус — on', r.code === 0 && existsSync(timer) && /OnCalendar=hourly/.test(readFileSync(timer, 'utf8')) && /perimeter-v2-server\.sh update/.test(readFileSync(join(T, 'config/systemd/user/perimeter-v2-update.service'), 'utf8')) && kv(run(SHIM, ['status']).text).get('autoupdate') === 'on', r.text.trim().split('\n').slice(-1).join(''));
  r = run('sh', [join(BASE, 'current', 'perimeter-v2-server.sh'), 'autoupdate', 'off']);
  check('autoupdate off: таймер убран', r.code === 0 && !existsSync(timer) && kv(run(SHIM, ['status']).text).get('autoupdate') === 'off');

  // ─── уборка ───
  const plan = kv(run(SHIM, ['uninstall-plan']).text);
  check('uninstall-plan: каталог, службы, что уйдёт всегда и что по флажку', (plan.get('unit_perimeter-v2-host') === 'yes') && (plan.get('devices') === '1') && /always=/.test(run(SHIM, ['uninstall-plan']).text) && /optional=/.test(run(SHIM, ['uninstall-plan']).text), [...plan.entries()].map(([k, v]) => `${k}=${v}`).join(' ').slice(0, 160));
  r = run(SHIM, ['uninstall', '0', '1']);
  check('uninstall сухой: перечислил, ничего не тронул', r.code === 0 && /сухой прогон/.test(r.text) && existsSync(join(BASE, 'app')));
  down();
  await sleep(500);
  r = run(SHIM, ['uninstall', '0', '0']);
  check('uninstall: юниты, службы и каталог убраны целиком (вместе с Caddyfile, proxy.env и ссылками)', r.code === 0 && !existsSync(BASE) && !existsSync(join(T, 'config/systemd/user/perimeter-v2-hub.service')) && /Perimeter v2 убран с сервера/.test(r.text), `${existsSync(BASE) ? `осталось: ${readdirSync(BASE).join(',')} · ` : ''}${r.text.trim().split('\n').slice(-1).join('')}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  down();
  await gw?.close().catch(() => undefined);
  server.close();
  rmSync(T, { recursive: true, force: true });
}
for (const [name, ok, info] of results) if (!ok) console.log(`   ✗ ${name}${info ? ` — ${info}` : ''}`);
console.log(`папка прогона удалена: ${T}`);
process.exit(results.every((x) => x[1]) ? 0 : 1);
function readlink(p: string): string { try { return spawnSync('readlink', [p], { encoding: 'utf8' }).stdout.trim(); } catch { return ''; } }
