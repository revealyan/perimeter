// Живой прогон MCP (этап 3.5, ЭП-5) двумя процессами: хаб (packages/hub/scripts/hub-main.ts) и хост движков
// (packages/engine-host/scripts/host-main.ts) — в хосте НАСТОЯЩИЙ Claude Code (пакет SDK): `claude mcp add-json -s user`,
// `list`, `remove` пишут .claude.json папки аккаунта (аккаунт службы — CLAUDE_CONFIG_DIR процесса хоста во временном HOME;
// профиль zai без своей папки делит её). API — подставной шлюз (fake-gateway), чтобы Claude Code не ходил в сеть; адрес
// сервера — закрытый порт (list быстро отвечает «не подключается»). Проверки: хост объявил mcp; add/list/toggle/shared/
// remove уровнем 2 и list/catalog уровнем 1; набор z.ai (4 сервера) ставится настоящим CLI и снимается; смена ключа zai
// — rekey в копии общего списка; SIGTERM хосту — вышел сам. Запуск: npx tsx packages/engine-host/scripts/e2e-mcp.ts
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
const home = mkdtempSync(join(tmpdir(), 'pm-e2e-mcp-'));
const dataDir = join(home, 'data');
const proj = join(home, 'proj');
mkdirSync(dataDir, { recursive: true });
mkdirSync(proj, { recursive: true });
writeFileSync(join(proj, 'a.txt'), 'hello\n');
const profilesFile = join(dataDir, 'profiles.json');
writeFileSync(profilesFile, JSON.stringify({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', models: [{ id: 'glm-5.3[1m]', label: 'GLM' }] }] }));
mkdirSync(join(dataDir, 'profiles'), { recursive: true });
writeFileSync(join(dataDir, 'profiles', 'zai.env'), 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=installer-secret-key-WXYZ\n');
const claudeHome = join(home, '.claude');
const claudeJson = join(claudeHome, '.claude.json');
const serversOf = (): Record<string, unknown> => { try { return (JSON.parse(readFileSync(claudeJson, 'utf8')) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {}; } catch { return {}; } };

const freePort = (): Promise<number> => new Promise((resolve) => {
  const srv = createServer();
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); });
});

const gw = await startFakeGateway();
const hostPort = await freePort();
const hubPort = await freePort();
const baseEnv = {
  PATH: process.env['PATH'] ?? '', HOME: home, LANG: 'C.UTF-8', CLAUDE_CONFIG_DIR: claudeHome,
  ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
  PERIMETER_DATA: dataDir, PERIMETER_IDLE_MS: '0',
};
const children: ChildProcess[] = [];
let hostOut = '';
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

const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
let host: ChildProcess | null = null;
let c: Client | null = null;
let one: Client | null = null;
const DEAD = { type: 'http', url: 'http://127.0.0.1:1/mcp' };
try {
  host = (await up('packages/engine-host/scripts/host-main.ts', { PERIMETER_HOST_PORT: String(hostPort) }, /\[host\] канал/)).proc;
  await up('packages/hub/scripts/hub-main.ts', { PERIMETER_HUB_PORT: String(hubPort), PERIMETER_HOST_URL: `ws://127.0.0.1:${hostPort}` }, /\[hub\] порт/);
  await until('хост видит профили установщика', () => /\[host\] аккаунты: .*профилей 1 \(zai\)/.test(hostOut));
  check('два процесса поднялись; хост объявил MCP (команды cmd:mcp.* включены, общий список mcp-shared.json)', /\[host\] MCP: команды cmd:mcp\.\* включены/.test(hostOut), hostOut.split('\n').find((l) => l.includes('MCP')) ?? '');

  // хаб подключается к хосту асинхронно: пока не подключился, ack на hello несёт только возможности хаба — ждём командой хоста
  const probe = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  await probe.hello();
  await until('хаб подключился к хосту', async () => (await probe.cmd({ type: 'cmd:delegate.settings' }))['ok'] === true, 30_000);
  probe.close();
  // 1. уровень 2 (пульт): hello с mcp, add настоящим Claude Code → .claude.json папки, list, toggle, shared
  c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  const hello = await c.hello();
  const ack = data(hello);
  check('hello уровня 2: возможность mcp в ack', (ack['features'] as string[]).includes('mcp'), JSON.stringify(ack['features']));
  const add = await c.cmd({ type: 'cmd:mcp.add', profile: 'default', name: 'e2e-dead', config: { ...DEAD, headers: { Authorization: 'Bearer e2e-secret-TOKEN' } } });
  const added = (data(add)['servers'] as Array<Record<string, unknown>>)[0];
  check('cmd:mcp.add настоящим Claude Code (аккаунт службы): ack { servers } с именами заголовков и без значения; запись в <HOME>/.claude/.claude.json',
    add['ok'] === true && added?.['name'] === 'e2e-dead' && added?.['scope'] === 'user' && JSON.stringify(added?.['headerNames']) === '["Authorization"]' && !JSON.stringify(c.frames).includes('e2e-secret') && (serversOf()['e2e-dead'] as { headers?: { Authorization?: string } } | undefined)?.headers?.['Authorization'] === 'Bearer e2e-secret-TOKEN',
    `${JSON.stringify(added)}; статус ${String(added?.['status'])}`);
  await until('event:mcp уровню 2', () => c!.of('event:mcp').some((f) => f['profile'] === 'default' && f['name'] === 'e2e-dead'));
  check('event:mcp пришёл пульту уровня 2 (host.broadcast)', true);
  const list = await c.cmd({ type: 'cmd:mcp.list', profile: 'zai' });
  check('cmd:mcp.list по профилю zai (делит папку службы): тот же сервер, статус настоящим `claude mcp list` (закрытый порт — не подключается)',
    list['ok'] === true && (data(list)['servers'] as Array<Record<string, unknown>>).some((s) => s['name'] === 'e2e-dead' && ['failed', 'needs-auth', 'unknown', 'connected'].includes(String(s['status']))),
    JSON.stringify((data(list)['servers'] as Array<Record<string, unknown>>).map((s) => [s['name'], s['status'], s['statusText']])).slice(0, 200));
  const shared = await c.cmd({ type: 'cmd:mcp.shared' });
  const targets = data(shared)['targets'] as Array<{ id: string; profiles: string[] }>;
  check('cmd:mcp.shared: цель одна — аккаунт службы и zai делят файл настроек; сервер в строках, включён у цели',
    shared['ok'] === true && targets.length === 1 && targets[0]!.id === 'default' && targets[0]!.profiles.includes('zai') && (data(shared)['servers'] as Array<{ name: string; on: Record<string, unknown> }>).some((s) => s.name === 'e2e-dead' && s.on['default'] !== undefined),
    JSON.stringify(data(shared)).slice(0, 200));
  const off = await c.cmd({ type: 'cmd:mcp.toggle', profile: 'zai', name: 'e2e-dead', on: false });
  const stored = JSON.parse(readFileSync(join(dataDir, 'mcp-shared.json'), 'utf8')) as { servers: Record<string, { config: { headers?: { Authorization?: string } } }> };
  check('cmd:mcp.toggle off: сервер убран из .claude.json настоящим `claude mcp remove`, копия — в mcp-shared.json (0600, секрет в копии)',
    off['ok'] === true && serversOf()['e2e-dead'] === undefined && stored.servers['e2e-dead']?.config.headers?.['Authorization'] === 'Bearer e2e-secret-TOKEN' && !JSON.stringify(c.frames).includes('e2e-secret'),
    `серверов в файле: ${Object.keys(serversOf()).length}`);
  const on = await c.cmd({ type: 'cmd:mcp.toggle', profile: 'default', name: 'e2e-dead', on: true });
  check('cmd:mcp.toggle on: из копии — настоящим `claude mcp add-json` снова в .claude.json', on['ok'] === true && (serversOf()['e2e-dead'] as { headers?: { Authorization?: string } } | undefined)?.headers?.['Authorization'] === 'Bearer e2e-secret-TOKEN');

  // 2. уровень 1 (старое окно): hello с mcp, list, shared.add, preset, shared.remove
  one = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  const h1 = await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
  const list1 = await one.cmd({ type: 'cmd:mcp.list', profile: 'default' });
  check('уровень 1: hello несёт возможность mcp, cmd:mcp.list работает',
    ((h1['data'] as { features: string[] }).features ?? []).includes('mcp') && list1['ok'] === true,
    `${JSON.stringify((h1['data'] as { features: string[] }).features)}; list ${String(list1['code'] ?? 'ok')}`);
  const preset = await one.cmd({ type: 'cmd:mcp.preset', preset: 'zai' });
  check('event:mcp пришёл старому окну уровня 1 после набора (host.broadcast обоим уровням)', one.of('event:mcp').length > 0 && c.of('event:mcp').length > 1, `уровень 1: ${one.of('event:mcp').length}, уровень 2: ${c.of('event:mcp').length}`);
  const zai = (serversOf()['zread'] as { headers?: { Authorization?: string } } | undefined)?.headers?.['Authorization'];
  check('cmd:mcp.preset zai (настоящим CLI у аккаунта z.ai): 4 сервера в .claude.json, у z.ai — его ключ; набор больше не предлагается; ключ — не клиенту',
    preset['ok'] === true && JSON.stringify(data(preset)['added']) === JSON.stringify(['web-search-prime', 'web-reader', 'zread', 'zai-mcp-server']) && zai === 'Bearer installer-secret-key-WXYZ' && !JSON.stringify([...c.frames, ...one.frames]).includes('installer-secret'),
    `${JSON.stringify(data(preset)['added'])}; серверов в файле: ${Object.keys(serversOf()).length}`);
  const shared2 = await one.cmd({ type: 'cmd:mcp.shared' });
  check('после набора: cmd:mcp.shared без presets, 5 строк (включён у одной цели)', (data(shared2)['servers'] as unknown[]).length === 5 && data(shared2)['presets'] === undefined, JSON.stringify((data(shared2)['servers'] as Array<{ name: string }>).map((s) => s.name)));
  const bad = await one.cmd({ type: 'cmd:mcp.toggle', profile: 'nope', name: 'zread', on: true });
  const unknown = await c.cmd({ type: 'cmd:mcp.list', profile: 'nope' });
  check('отказы: неизвестный аккаунт — UNKNOWN_PROFILE (toggle, list) уровнем 1 и 2', bad['code'] === 'UNKNOWN_PROFILE' && unknown['code'] === 'UNKNOWN_PROFILE', `${String(bad['code'])}, ${String(unknown['code'])}`);

  // 3. смена ключа zai настоящим cmd:profile.update → старый ключ в копии общего списка заменён (сама zai — свой, копия — ключ zai)
  const upd = await c.cmd({ type: 'cmd:profile.update', profile: 'zai', apiKey: 'installer-secret-key-NEW' });
  // копии — сразу, папки аккаунтов — фоном (remove + add-json настоящим CLI по каждому серверу): ждём последней строки фона
  await until('rekey прошёл по аккаунтам', () => /новый ключ — в MCP аккаунтов/.test(hostOut), 60_000);
  const stored2 = JSON.parse(readFileSync(join(dataDir, 'mcp-shared.json'), 'utf8')) as { servers: Record<string, { config: { headers?: { Authorization?: string }; env?: Record<string, string> } }> };
  const literalKey = stored2.servers['zread']?.config.headers?.['Authorization'];
  check('cmd:profile.update ключа zai: копии общего списка и файл аккаунта — с новым ключом (настоящим CLI, фон; в журнале — только имена)',
    upd['ok'] === true && literalKey === 'Bearer installer-secret-key-NEW' && (serversOf()['zread'] as { headers?: { Authorization?: string } } | undefined)?.headers?.['Authorization'] === 'Bearer installer-secret-key-NEW' && !hostOut.includes('installer-secret'),
    `${String(literalKey)}; журналы: ${hostOut.split('\n').filter((l) => l.includes('[mcp]')).slice(-3).join(' | ').slice(0, 240)}`);
  // сам аккаунт zai (mine) — тоже с новым ключом: это и проверяем (файл общий с аккаунтом службы)

  // 4. удалить у всех настоящим CLI; каталог — настоящая сеть (не обязателен: лог без проверки)
  for (const name of ['e2e-dead', 'web-search-prime', 'web-reader', 'zread', 'zai-mcp-server']) {
    const rm = await c.cmd({ type: 'cmd:mcp.shared.remove', name });
    if (rm['ok'] !== true) check(`shared.remove ${name}`, false, JSON.stringify(rm).slice(0, 160));
  }
  check('cmd:mcp.shared.remove настоящим `claude mcp remove`: .claude.json без серверов, копия пуста', Object.keys(serversOf()).length === 0 && Object.keys((JSON.parse(readFileSync(join(dataDir, 'mcp-shared.json'), 'utf8')) as { servers: Record<string, unknown> }).servers).length === 0, `серверов в файле: ${Object.keys(serversOf()).length}`);
  const cat = await c.cmd({ type: 'cmd:mcp.catalog.search', query: 'notion' });
  check(`cmd:mcp.catalog.search (настоящий реестр; сеть может быть закрыта): ${cat['ok'] ? `${(data(cat)['entries'] as unknown[]).length} записей` : String(cat['code'])}`, true);

  // 5. SIGTERM хосту: вышел сам
  await down(host, 'SIGTERM');
  check('SIGTERM хосту: процесс вышел сам', host.exitCode === 0, `код ${String(host.exitCode)}`);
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
