// MCP в драйвере хоста (этап 3.5, ЭП-5) — на настоящих сокетах с настоящим хабом и подставной фабрикой движка:
// cmd:mcp.* через хаб уровнями 2 и 1 (формы и коды беты: старое окно работает без переделок), возможность `mcp` в ack на
// hello (нет сервиса — UNSUPPORTED и возможности нет), event:mcp обоим уровням записью host.broadcast, предупреждение
// делегирования о недостающих серверах родителя на другом аккаунте (delegate.ts · mcpNamesOf ← mcpService.names).
import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { startHub, AccountStore, type HubWithHost } from '@perimeter/hub';
import { parseFrame } from '@perimeter/protocol';
import { McpService, MCP_FEATURE, ProfileEnvs, ProfileService, ProfileStore, SERVICE_ACCOUNT, startEngineHost, envFileText, SETTINGS_MCP_LINK, type EngineHost, type SessionDriver, type SessionDriverOptions } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until, type FakeIo } from './testkit.js';

const it = (name: string, fn: () => Promise<void> | void) => itRaw(name, fn, 25_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); }, 20_000);

interface Rig {
  dir: string; data: string; shared: string; base: string; file: string; token: string; url: string;
  host: EngineHost; driver: SessionDriver; profilesFile: string; store: ProfileStore; svc: ProfileService; mcp: McpService | undefined;
}

/** Поддельный `claude mcp …`: add-json/remove правят .claude.json папки, list — статусы. */
const fakeRun = async (_bin: string[], args: string[], dir: string | undefined) => {
  mkdirSync(dir!, { recursive: true });
  const file = join(dir!, '.claude.json');
  const cur = (() => { try { return JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> }; } catch { return {}; } })();
  cur.mcpServers ??= {};
  if (args[1] === 'add-json') {
    if (cur.mcpServers[args[4]!]) return { code: 1, out: `MCP server ${args[4]} already exists in user config` };
    cur.mcpServers[args[4]!] = JSON.parse(args[5]!); writeFileSync(file, JSON.stringify(cur)); return { code: 0, out: 'Added' };
  }
  if (args[1] === 'remove') { delete cur.mcpServers[args[4]!]; writeFileSync(file, JSON.stringify(cur)); return { code: 0, out: 'Removed' }; }
  return { code: 0, out: Object.keys(cur.mcpServers).map((n) => `${n}: https://x/${n} (HTTP) - ✔ Connected`).join('\n') };
};

async function rig(o: { noMcp?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'engine-mcp-'));
  const data = join(dir, 'data');
  const shared = join(dir, 'shared');
  const base = join(dir, 'base');
  mkdirSync(data, { recursive: true });
  mkdirSync(shared, { recursive: true });
  const profilesFile = join(data, 'profiles.json');
  const store = new ProfileStore({ registryFile: profilesFile });
  const envs = new ProfileEnvs({ registryFile: profilesFile, dir: store.dir });
  store.create({ name: 'yan' }, envFileText({ CLAUDE_CONFIG_DIR: join(dir, 'yan') }));
  store.create({ name: 'zai', displayName: 'z.ai · GLM' }, envFileText({ CLAUDE_CONFIG_DIR: join(dir, 'zai'), ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'zai-secret-key-ABCD' }));
  const baseEnv = { PATH: process.env['PATH'] ?? '', HOME: dir, CLAUDE_CONFIG_DIR: base };
  const token = randomBytes(8).toString('hex');
  const make = () => { const io: FakeIo = newIo(); return fakeQuery(io, (x) => echo(x, { nativeId: 'native-1' })); };
  const svc = new ProfileService({
    store, envs, dataDir: data, sharedConfigDir: shared, baseEnv,
    checkKey: async () => ({ ok: true, ms: 5 }), checkToken: async () => ({ ok: true, ms: 5 }),
    modelsFetcher: async () => ({ models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], from: 'provider' as const }),
  });
  const mcp = o.noMcp ? undefined : new McpService({ accounts: svc, sharedFile: join(data, 'mcp-shared.json'), baseEnv, serviceConfigDir: shared, run: fakeRun, catalog: { has: () => true, fetch: async () => ({ ok: true, status: 200, json: async () => ({ servers: [] }) }) } });
  svc.mcp = mcp;
  const driverOpts: SessionDriverOptions = { factory: make, resumeFactory: make, profiles: envs, accounts: svc, ...(mcp ? { mcp } : {}) };
  const started = await startEngineHost({ port: 0, token, driver: driverOpts });
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return { dir, data, shared, base, file: profilesFile, token, ...started, profilesFile, store, svc, mcp };
}

async function hubFor(r: Rig): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: r.dir, version: '0.0.0-test', engine: { url: r.url, token: r.token }, account: new AccountStore({ profilesFile: r.profilesFile }) });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже остановлен */ } });
  return started;
}
async function client(url: string): Promise<TestClient> {
  const c = await TestClient.open(url);
  await c.hello();
  cleanups.push(async () => { c.close(); });
  return c;
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

describe('MCP: команды через хаб (уровень 2 и уровень 1)', () => {
  it('hello обоих уровней объявляет возможность mcp; add/list/remove/toggle/shared уровнем 2 и уровнем 1 (формы беты); event:mcp обоим уровням; секреты — не клиенту', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    // пока хаб не подключился к хосту, ack на hello несёт только возможности хаба — ждём подключения командой хоста
    const probe = await TestClient.open(hub.server.url);
    await probe.hello();
    cleanups.push(async () => { probe.close(); });
    await until('хаб подключился к хосту', async () => (await probe.cmd({ type: 'cmd:delegate.settings' }))['ok'] === true);
    const one = await TestClient.open(hub.server.url);
    const hello1 = await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
    cleanups.push(async () => { one.close(); });
    const c = await TestClient.open(hub.server.url);
    const hello2 = await c.hello();
    cleanups.push(async () => { c.close(); });
    expect((hello1['data'] as { features: string[] }).features).toContain(MCP_FEATURE);
    expect((hello2['data'] as { features: string[] }).features).toEqual(expect.arrayContaining([MCP_FEATURE]));
    expect(r.driver.features).toContain(MCP_FEATURE);

    const add = await c.cmd({ type: 'cmd:mcp.add', profile: 'yan', name: 'gh', config: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer GH-SECRET-1' } } });
    expect(add['ok'], JSON.stringify(add)).toBe(true);
    expect(dataOf(add)['servers']).toEqual([{ name: 'gh', transport: 'http', target: 'https://api.githubcopilot.com/mcp/', status: 'connected', statusText: 'Connected', scope: 'user', headerNames: ['Authorization'] }]);
    expect(JSON.parse(readFileSync(join(r.dir, 'yan', '.claude.json'), 'utf8')).mcpServers.gh).toMatchObject({ headers: { Authorization: 'Bearer GH-SECRET-1' } });
    // event:mcp — и пульту уровня 2, и старому окну уровня 1 (запись host.broadcast), кадр проходит схему v1
    await until('event:mcp уровню 2', () => c.of('event:mcp').length > 0);
    await until('event:mcp уровню 1', () => one.of('event:mcp').length > 0);
    expect(c.of('event:mcp').at(-1)).toMatchObject({ type: 'event:mcp', profile: 'yan', name: 'gh', seq: 0 });
    expect(parseFrame(JSON.parse(JSON.stringify(one.of('event:mcp')[0]))).ok).toBe(true);
    expect(JSON.stringify([...c.frames, ...one.frames])).not.toContain('GH-SECRET-1');

    // уровень 1 (старое окно): общий список, включить у zai (ключ аккаунта z.ai подставится в zread), каталог, toggle
    const shared = await one.cmd({ type: 'cmd:mcp.shared' });
    expect(shared['ok'], JSON.stringify(shared)).toBe(true);
    expect(dataOf(shared)['targets']).toEqual(expect.arrayContaining([{ id: SERVICE_ACCOUNT, profiles: [SERVICE_ACCOUNT] }, { id: 'yan', profiles: ['yan'] }, { id: 'zai', profiles: ['zai'] }]));
    expect((dataOf(shared)['servers'] as Array<{ name: string; on: Record<string, unknown> }>)[0]).toMatchObject({ name: 'gh', on: { yan: { status: 'unknown', statusText: 'не проверялся' } } });
    const addAll = await one.cmd({ type: 'cmd:mcp.shared.add', name: 'zread', config: { type: 'http', url: 'https://api.z.ai/api/mcp/zread/mcp', headers: { Authorization: 'Bearer {{account-key}}' } } });
    expect(addAll['ok'], JSON.stringify(addAll)).toBe(true);
    expect(dataOf(addAll)['results']).toEqual(expect.arrayContaining([{ profile: 'zai', ok: true }, { profile: 'yan', ok: true }]));
    expect(JSON.parse(readFileSync(join(r.dir, 'zai', '.claude.json'), 'utf8')).mcpServers.zread).toMatchObject({ headers: { Authorization: 'Bearer zai-secret-key-ABCD' } });
    expect(JSON.stringify([...c.frames, ...one.frames])).not.toContain('zai-secret-key-ABCD');
    const tog = await c.cmd({ type: 'cmd:mcp.toggle', profile: SERVICE_ACCOUNT, name: 'gh', on: true });
    expect(tog['ok'], JSON.stringify(tog)).toBe(true);
    expect(JSON.parse(readFileSync(join(r.base, '.claude.json'), 'utf8')).mcpServers.gh).toBeDefined();
    const cat = await one.cmd({ type: 'cmd:mcp.catalog.search', query: 'zz' });
    expect(cat['ok']).toBe(true);
    const rm = await c.cmd({ type: 'cmd:mcp.shared.remove', name: 'gh' });
    expect(rm['ok'], JSON.stringify(rm)).toBe(true);
    expect((dataOf(rm)['results'] as unknown[]).length).toBe(2);
    // отказы — коды беты; ack на hello уровня 1 и event:mcp не несут секретов
    expect((await c.cmd({ type: 'cmd:mcp.list', profile: 'nope' }))['code']).toBe('UNKNOWN_PROFILE');
    expect((await c.cmd({ type: 'cmd:mcp.toggle', profile: 'nope', name: 'gh', on: true }))['code']).toBe('UNKNOWN_PROFILE');
    // плохое имя схема хаба не пропускает (SCHEMA) — до хоста не доходит; сервис проверил бы так же (MCP_FAILED в mcpService.spec)
    expect((await c.cmd({ type: 'cmd:mcp.add', profile: 'yan', name: 'плохое', config: { type: 'http', url: 'https://x' } }))['ok']).toBe(false);
    expect(JSON.stringify([...c.frames, ...one.frames])).not.toContain('GH-SECRET-1');
  });

  it('без сервиса MCP: команды — UNSUPPORTED, возможности mcp в ack нет, предупреждение делегирования — без серверов', async () => {
    const r = await rig({ noMcp: true });
    const hub = await hubFor(r);
    const c = await TestClient.open(hub.server.url);
    await c.hello();
    cleanups.push(async () => { c.close(); });
    await until('хаб подключился к хосту', async () => (await c.cmd({ type: 'cmd:delegate.settings' }))['ok'] === true);
    // возможности хоста (панели, аккаунты) в ack на hello — без mcp
    const again = await c.hello();
    expect((again['data'] as { features: string[] }).features).toEqual(expect.arrayContaining(['panels', 'accounts']));
    expect((again['data'] as { features: string[] }).features).not.toContain(MCP_FEATURE);
    const res = await c.cmd({ type: 'cmd:mcp.list', profile: 'yan' });
    expect(res).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(r.driver.features).not.toContain(MCP_FEATURE);
  });

  it('делегирование на другой аккаунт: у воркера нет серверов родителя — tool_result говорит об этом со ссылкой на настройку; тот же аккаунт или без недостающих — молчит', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    await c.cmd({ type: 'cmd:mcp.add', profile: 'yan', name: 'figma', config: { type: 'http', url: 'https://mcp.figma.com/mcp' } });
    await c.cmd({ type: 'cmd:mcp.add', profile: 'zai', name: 'git', config: { type: 'stdio', command: 'npx', args: ['-y', 'mcp-git'] } });
    const made = await c.cmd({ type: 'cmd:session.new', cwd: r.dir, profile: 'yan', model: 'claude-fake', permissionMode: 'default', name: 'родитель' });
    const sid = String(dataOf(made)['sessionId']);
    // воркер на zai: у zai нет figma — предупреждение; git у родителя нет — не упоминается
    const res = await r.driver.delegateToolOf(sid)!.handler({ prompt: 'обзор', account: 'zai' }, {});
    const text = (res.content[0] as { text: string }).text;
    expect(text).toContain('Воркер «сабагент» запущен на аккаунте z.ai · GLM — zai');
    expect(text).toContain('У аккаунта z.ai · GLM — zai нет серверов родителя: figma — воркер работает без них. Скажи об этом человеку прямо');
    expect(text).toContain(`[Настройки → MCP, аккаунт «z.ai · GLM — zai»](${SETTINGS_MCP_LINK})`);
    expect(text).not.toMatch(/родителя: [^.]*\bgit\b/); // git у родителя нет — в недостающих не упомянут
    // тот же аккаунт — серверы те же, молчит
    const same = await r.driver.delegateToolOf(sid)!.handler({ prompt: 'обзор' }, {});
    expect((same.content[0] as { text: string }).text).not.toContain('нет серверов родителя');
    // родитель под аккаунтом службы (серверов нет) → воркеру yan нечего не хватает — молчит; обратно (yan → службе) — не бывает: аккаунт службы не выбирается
    const plain = await c.cmd({ type: 'cmd:session.new', cwd: r.dir, model: 'claude-fake', permissionMode: 'default', name: 'служебный' });
    const pid = String(dataOf(plain)['sessionId']);
    const toYan = await r.driver.delegateToolOf(pid)!.handler({ prompt: 'обзор', account: 'yan' }, {});
    expect((toYan.content[0] as { text: string }).text).not.toContain('нет серверов родителя');
  });
});
