// Живой прогон аккаунтов (этап 3.5, ЭП-3) двумя процессами: хаб (packages/hub/scripts/hub-main.ts) и хост движков
// (packages/engine-host/scripts/host-main.ts) — в хосте НАСТОЯЩИЙ Claude Code (клавиша PERIMETER_CLAUDE_BIN не задана:
// пакет SDK), API — подставной шлюз (fake-gateway); вход в подписку и проверка токена — тоже настоящий CLI без сети:
// `claude auth login --claudeai` печатает ссылку входа локально (браузер глушится: BROWSER=true), ход мы отменяем —
// расхода аккаунта нет. Проверки: аккаунты включены (строка журнала), add/list/update/remove через хаб уровнями 2 и 1
// (env-файл 0600, в реестре секрета нет, event:profiles обоим), login.start → ссылка → cancel (события входа клиенту),
// token.start → ссылка → cancel, profile.models refresh настоящим CLI у шлюза, сессия под аккаунтом → PROFILE_IN_USE,
// SIGTERM хосту — вышел сам. Запуск: npx tsx packages/engine-host/scripts/e2e-profiles.ts  (всё во временном HOME)
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { startFakeGateway } = await import('../../supervisor/scripts/fake-gateway.js');
const { TestClient, until } = await import('../src/testkit.js');
type Client = Awaited<ReturnType<typeof TestClient.open>>;
type Reply = Record<string, unknown>;
const data = (r: Reply): Record<string, unknown> => r['data'] as Record<string, unknown>;

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-profiles-'));
const dataDir = join(home, 'data');
const proj = join(home, 'proj');
mkdirSync(dataDir, { recursive: true });
mkdirSync(proj, { recursive: true });
writeFileSync(join(proj, 'a.txt'), 'hello\n');
// установщик уже положил один профиль (z.ai): запись реестра + env-файл — их и видит hello
const profilesFile = join(dataDir, 'profiles.json');
writeFileSync(profilesFile, JSON.stringify({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', models: [{ id: 'glm-5.3[1m]', label: 'GLM' }] }] }));
mkdirSync(join(dataDir, 'profiles'), { recursive: true });
writeFileSync(join(dataDir, 'profiles', 'zai.env'), 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=installer-secret-key-WXYZ\n');

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});

const gw = await startFakeGateway();
const hostPort = await freePort();
const hubPort = await freePort();
const baseEnv = {
  PATH: process.env['PATH'] ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: join(home, '.claude'),
  ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  PERIMETER_DATA: dataDir, PERIMETER_IDLE_MS: '0',
};
const children: ChildProcess[] = [];
let hostOut = '';
/** Поднять процесс и дождаться его строки готовности; возвращает накопленный вывод. */
const up = (script: string, env: Record<string, string>, ready: RegExp): Promise<{ proc: ChildProcess; out: () => string }> => {
  let text = '';
  const proc = spawn(process.execPath, [...process.execArgv, join(repo, script)], { env: { ...baseEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(proc);
  for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { text += d.toString(); });
  if (script.endsWith('host-main.ts')) for (const s of [proc.stdout!, proc.stderr!]) s.on('data', (d: Buffer) => { hostOut += d.toString(); });
  return until(`${script}: готов`, () => ready.test(text), 60_000).then(() => ({ proc, out: () => text }));
};
const down = (proc: ChildProcess, signal: NodeJS.Signals): Promise<void> => new Promise((resolve) => {
  if (proc.exitCode !== null || proc.signalCode !== null) return resolve();
  proc.once('exit', () => resolve());
  proc.kill(signal);
});
const mode = (p: string): number => statSync(p).mode & 0o777;

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info: string) => { results.push([name, ok, info]); };
let host: ChildProcess | null = null;
let c: Client | null = null;
let one: Client | null = null;
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/);
  await until('хост видит профили установщика', () => /\[host\] аккаунты: .*профилей 1 \(zai\)/.test(hostOut));
  check('два процесса поднялись; хост объявил аккаунты (реестр установщика: 1 профиль, команды включены)', /\[host\] аккаунты: .*команды cmd:profile\.\* включены/.test(hostOut), hostOut.split('\n').find((l) => l.includes('аккаунты')) ?? '');

  // 1. уровень 2 (пульт): hello с профилями, add, list, update, remove
  c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  const hello = await c.hello();
  const ack = data(hello);
  check('hello уровня 2: возможность accounts в ack, профили реестра — в ack (с флагами по умолчанию)',
    (ack['features'] as string[]).includes('accounts') && JSON.stringify(ack['profiles']) === JSON.stringify([{ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', models: [{ id: 'glm-5.3[1m]', label: 'GLM' }] }]),
    `${JSON.stringify(ack['features'])}; ${JSON.stringify(ack['profiles'])}`);
  const add = await c.cmd({ type: 'cmd:profile.add', name: 'an', displayName: 'Ян', template: 'anthropic', apiKey: 'sk-ant-e2e-1234567890' });
  const added = data(add)['profile'] as Record<string, unknown>;
  const envFile = join(dataDir, 'profiles', 'an.env');
  const registry = readFileSync(profilesFile, 'utf8');
  check('cmd:profile.add (anthropic) через хаб: ack { profile } с keyHint, env-файл 0600 с ключом, в реестре секрета нет, event:profiles клиенту',
    add['ok'] === true && added['keyHint'] === '…7890' && added['ultracode'] === true && existsSync(envFile) && mode(envFile) === 0o600 && readFileSync(envFile, 'utf8').includes('sk-ant-e2e-1234567890')
    && !registry.includes('sk-ant-e2e-1234567890') && c.of('event:profiles').some((f) => (f['profiles'] as Array<{ name: string }>).some((p) => p.name === 'an')),
    `${JSON.stringify(added).slice(0, 160)}; режим ${mode(envFile).toString(8)}`);
  const upd = await c.cmd({ type: 'cmd:profile.update', profile: 'an', tasks: false, delegate: false, nativeAgents: false, ultracode: false, maxOutput: 32_000, maxOutputHigh: 64_000, compactWindow: 200_000 });
  const list = await c.cmd({ type: 'cmd:profile.list' });
  const an = (data(list)['profiles'] as Array<Record<string, unknown>>).find((p) => p.name === 'an');
  check('cmd:profile.update флагов → реестр (хаб перечитал: cmd:profile.list с tasks/delegate/nativeAgents/ultracode/outputTokens/compactWindow)',
    upd['ok'] === true && an !== undefined && an['tasks'] === false && an['delegate'] === false && an['nativeAgents'] === false && an['ultracode'] === false && JSON.stringify(an['outputTokens']) === JSON.stringify({ default: 32_000, high: 64_000 }) && an['compactWindow'] === 200_000,
    JSON.stringify(an));
  const dup = await c.cmd({ type: 'cmd:profile.add', name: 'an', template: 'zai', apiKey: 'k-1234567890' });
  const unknown = await c.cmd({ type: 'cmd:profile.update', profile: 'nope', tasks: false });
  check('отказы: занятое имя — PROFILE_EXISTS, неизвестный — UNKNOWN_PROFILE', dup['code'] === 'PROFILE_EXISTS' && unknown['code'] === 'UNKNOWN_PROFILE', `${String(dup['code'])}, ${String(unknown['code'])}`);

  // 2. уровень 1 (старое окно): hello с профилями и правка
  one = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  const h1 = await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
  const hello1 = one.of('event:hello')[0]!;
  const list1 = await one.cmd({ type: 'cmd:profile.list' });
  const upd1 = await one.cmd({ type: 'cmd:profile.update', profile: 'an', tasks: true });
  check('уровень 1: hello несёт профили реестра с флагами, возможность accounts в ack, cmd:profile.list и cmd:profile.update работают, event:profiles приходит',
    ((h1['data'] as { features: string[] }).features ?? []).includes('accounts') && (hello1['profiles'] as Array<Record<string, unknown>>).some((p) => p.name === 'an' && p.tasks === false)
    && list1['ok'] === true && upd1['ok'] === true && (data(upd1)['profile'] as Record<string, unknown>)['tasks'] === true && one.of('event:profiles').length > 0,
    `${JSON.stringify(hello1['profiles'])}; ${String(list1['code'] ?? 'ok')}`);
  const rm = await c.cmd({ type: 'cmd:profile.remove', profile: 'an' });
  check('cmd:profile.remove: запись и env-файл ушли, event:profiles обоим уровням', rm['ok'] === true && data(rm)['removed'] === 'an' && !existsSync(envFile) && !readFileSync(profilesFile, 'utf8').includes('"an"') && one.of('event:profiles').some((f) => !(f['profiles'] as Array<{ name: string }>).some((p) => p.name === 'an')),
    JSON.stringify(data(rm)));

  // 3. вход в подписку настоящим Claude Code: ссылка приходит окну, ход отменяем — расхода аккаунта нет
  const start = await c.cmd({ type: 'cmd:profile.login.start', width: 1280, height: 800 });
  const ld = data(start) as { loginId: string; url?: string; rbId?: string };
  await until('waiting', () => c!.of('event:profile.login').some((e) => e['state'] === 'waiting'), 60_000);
  const loginEv = c.of('event:profile.login');
  // браузер на сервере: найден Chromium — вкладка открыта (rbId); нет — rbError (окно покажет код руками)
  const last = loginEv.at(-1)!;
  check('cmd:profile.login.start настоящим Claude Code: ack { loginId, url } (ссылка входа claude.ai), ход входа — клиенту event:profile.login starting → waiting (вкладка rb на сервере или rbError)',
    start['ok'] === true && typeof ld.loginId === 'string' && typeof ld.url === 'string' && /claude\.(ai|com)/.test(ld.url ?? '') && loginEv[0]!['state'] === 'starting' && last['state'] === 'waiting' && (typeof last['rbId'] === 'string' || typeof last['rbError'] === 'string') && last['url'] === ld.url,
    `${String(ld.url).slice(0, 60)}…; ${JSON.stringify(loginEv.map((e) => [e['state'], e['rbId'] ?? null, e['rbError'] ?? null]))}`);
  const cancel = await c.cmd({ type: 'cmd:profile.login.cancel', loginId: ld.loginId });
  await until('cancelled', () => c!.of('event:profile.login').some((e) => e['loginId'] === ld.loginId && e['state'] === 'cancelled'));
  check('отмена входа: ack, event cancelled, новый аккаунт не создан, папка входа убрана', cancel['ok'] === true && !readFileSync(profilesFile, 'utf8').includes('"alex"') && !existsSync(join(dataDir, 'accounts', 'acc-1')) && (await c.cmd({ type: 'cmd:profile.list' }))['ok'] === true, JSON.stringify(cancel));

  // 4. выпуск токена подписки настоящим Claude Code (setup-token): ссылка — окну; отменяем
  const tok = await c.cmd({ type: 'cmd:profile.token.start' });
  const td = data(tok) as { loginId: string; url?: string };
  const noToken = await c.cmd({ type: 'cmd:profile.token.take', loginId: td.loginId });
  const cancelTok = await c.cmd({ type: 'cmd:profile.login.cancel', loginId: td.loginId });
  check('cmd:profile.token.start (claude setup-token): ссылка входа в ack, до кода токена нет (NO_TOKEN), отмена — ok', tok['ok'] === true && typeof td.url === 'string' && noToken['code'] === 'NO_TOKEN' && cancelTok['ok'] === true, `${String(td.url).slice(0, 60)}…; ${String(noToken['code'])}`);

  // 5. список моделей настоящим Claude Code у шлюза: профиль-шлюз (env → подставной шлюз)
  const models = await c.cmd({ type: 'cmd:profile.models', profile: 'zai', refresh: true });
  const mp = data(models)['profile'] as Record<string, unknown>;
  check('cmd:profile.models refresh настоящим Claude Code (env профиля — шлюз): список Claude Code у шлюза (без псевдонимов claude-*), modelsFrom claude-code, modelsSource auto',
    models['ok'] === true && mp['modelsFrom'] === 'claude-code' && Array.isArray(mp['models']) && (mp['models'] as Array<{ id: string }>).length > 0 && (mp['models'] as Array<{ id: string }>).every((m) => !/^claude-/i.test(m.id)) && JSON.parse(readFileSync(profilesFile, 'utf8')).profiles.find((p: { name: string }) => p.name === 'zai').modelsFrom === 'claude-code',
    `${String(mp['modelsSource'])}/${String(mp['modelsFrom'])}: ${(mp['models'] as Array<{ id: string }>).map((m) => m.id).join(',')}`);
  // cmd:profile.usage z.ai ходил бы к настоящему z.ai с ключом установщика — здесь не зовём (проверено спеками)

  // 6. сессия под аккаунтом zai (env профиля → шлюз): настоящий Claude Code, флаги записи, удалить аккаунт с сессией нельзя
  const made = await c.cmd({ type: 'cmd:session.new', cwd: proj, profile: 'zai', model: 'glm-5.4', permissionMode: 'default', name: 'под z.ai' });
  const sid = String(data(made)['sessionId'] ?? '');
  await until('сессия готова', () => c!.of('event:session.state').some((f) => f['sessionId'] === sid && f['state'] === 'idle'), 60_000);
  const inUse = await c.cmd({ type: 'cmd:profile.remove', profile: 'zai' });
  check('сессия под профилем запущена настоящим Claude Code (idle); удалить аккаунт с сессией — PROFILE_IN_USE', made['ok'] === true && inUse['code'] === 'PROFILE_IN_USE' && String(inUse['message']).includes('1 сессия'), String(inUse['message']));

  // 7. SIGTERM хосту: вышел сам
  await down(host, 'SIGTERM');
  const seeds = JSON.parse(readFileSync(join(dataDir, 'sessions.json'), 'utf8')) as { sessions: Array<{ id: string; profile?: string }> };
  check('SIGTERM хосту: процесс вышел сам; sessions.json с сессией профиля zai', host.exitCode === 0 && seeds.sessions.some((s) => s.id === sid && s.profile === 'zai'), `код ${String(host.exitCode)}; сессий ${seeds.sessions.length}`);
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  c?.close();
  one?.close();
  for (const p of children) await down(p, 'SIGKILL');
  await gw.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name} — ${info}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
