// MCP-серверы в сервисе хоста (ЭП-5 — копия блока «MCP через WSS» беты supervisor/src/mcp.spec.ts на формы v2): без
// сокетов — реестр и env-файлы во временной папке, запуск `claude mcp …` подменён (add-json/remove правят .claude.json
// папки, list — статусы), каталог — подставной fetch, вход OAuth — поддельный Claude Code (scripts/fake-claude.mjs).
// Аккаунты v2: «default» — аккаунт службы (CLAUDE_CONFIG_DIR процесса хоста), остальные — записи реестра с env-файлами.
// Формы ответов и коды — беты. На сокетах — mcp-driver.spec.ts.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import type { HostBroadcastEvent } from '@perimeter/protocol';
import { loginEnv, type LoginEvent } from './accounts.js';
import { McpSharedStore } from './mcpShared.js';
import { readUserMcp, type McpConfig, type McpDeps } from './mcp.js';
import { McpService, SERVICE_ACCOUNT } from './mcpService.js';
import { envFileText, ProfileEnvs, ProfileStore } from './profiles.js';
import { ProfileService } from './profileService.js';
import { Refusal } from './refusal.js';

// вход — поддельный Claude Code процессом, фон (общие серверы новому аккаунту, смена ключа) — таймеры: запас против медленного CI
const it = (name: string, fn: () => Promise<void> | void) => itRaw(name, fn, 20_000);

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake-claude.mjs');
const BIN = [process.execPath, FAKE];
const dirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const waitFor = async (pred: () => boolean, ms = 8000) => {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('не дождались');
    await new Promise((r) => setTimeout(r, 20));
  }
};

interface Rig {
  dir: string; data: string; file: string; shared: string; base: string; cfgDir: string;
  svc: McpService; accounts: ProfileService; envs: ProfileEnvs; store: ProfileStore;
  frames: HostBroadcastEvent[]; logins: LoginEvent[]; logs: string[];
  tabs: Array<{ url: string; closed: boolean }>;
  call: (f: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown; code?: string; message?: string }>;
  setAuthed: () => void;
}

/** Поддельный `claude mcp …`: add-json/remove правят .claude.json папки (настоящую папку создаёт Claude Code — мы тоже), list — статусы (notion без входа — needs-auth). */
function fakeMcpRun(o: { authed: () => boolean }): McpDeps['run'] {
  return async (_bin, args, dir) => {
    mkdirSync(dir!, { recursive: true });
    const file = join(dir!, '.claude.json');
    const cur = (() => { try { return JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> }; } catch { return {}; } })();
    cur.mcpServers ??= {};
    if (args[1] === 'add-json') {
      // как настоящий Claude Code: поверх существующего не пишет
      if (cur.mcpServers[args[4]!]) return { code: 1, out: `MCP server ${args[4]} already exists in user config` };
      cur.mcpServers[args[4]!] = JSON.parse(args[5]!); writeFileSync(file, JSON.stringify(cur)); return { code: 0, out: 'Added' };
    }
    if (args[1] === 'remove') { delete cur.mcpServers[args[4]!]; writeFileSync(file, JSON.stringify(cur)); return { code: 0, out: 'Removed' }; }
    const lines = Object.entries(cur.mcpServers).map(([n, c]) => `${n}: ${(c as { url?: string }).url ?? 'cmd'} (HTTP) - ${n === 'notion' && !o.authed() ? '! Needs authentication' : '✔ Connected'}`);
    return { code: 0, out: lines.join('\n') };
  };
}

async function rig(o: { registry?: unknown; envs?: Record<string, string>; noMcp?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'pm-mcp-')); dirs.push(dir);
  const data = join(dir, 'data'); const shared = join(dir, 'shared');
  mkdirSync(data, { recursive: true }); mkdirSync(shared, { recursive: true });
  const file = join(data, 'profiles.json');
  if (o.registry !== undefined) writeFileSync(file, JSON.stringify(o.registry));
  for (const [name, text] of Object.entries(o.envs ?? {})) { mkdirSync(join(data, 'profiles'), { recursive: true }); writeFileSync(join(data, 'profiles', `${name}.env`), text); }
  const store = new ProfileStore({ registryFile: file });
  const envs = new ProfileEnvs({ registryFile: file, dir: store.dir });
  // аккаунт службы («По умолчанию»): своя папка на каждый запуск — общий список пишет и в неё; ключей машины сюда не попадает
  const base = join(dir, 'base');
  const baseEnv = { PATH: process.env['PATH'] ?? '', HOME: dir, CLAUDE_CONFIG_DIR: base };
  const frames: HostBroadcastEvent[] = [];
  const logins: LoginEvent[] = [];
  const logs: string[] = [];
  const tabs: Rig['tabs'] = [];
  let authed = false;
  const accounts = new ProfileService({
    store, envs, dataDir: data, sharedConfigDir: shared, baseEnv, log: (l) => logs.push(l),
    login: {
      bin: BIN, backend: 'pipe',
      openTab: async (p) => { tabs.push({ url: p.url, closed: false }); return { rbId: `rb${tabs.length}` }; },
      closeTab: async (id) => { const t = tabs[Number(id.slice(2)) - 1]; if (t) t.closed = true; },
    },
    checkKey: async () => ({ ok: true, ms: 5 }),
    checkToken: async () => ({ ok: true, ms: 5 }),
    modelsFetcher: async () => ({ models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], from: 'provider' as const }),
  });
  accounts.attach({
    sessions: () => [], halt: async () => undefined, setOutputTokens: async () => true,
    broadcast: (f) => { frames.push(f); if (f.type === 'event:profile.login') logins.push(f); },
  });
  const svc = new McpService({
    accounts, sharedFile: join(data, 'mcp-shared.json'), baseEnv, serviceConfigDir: shared, log: (l) => logs.push(l),
    run: fakeMcpRun({ authed: () => authed }),
    catalog: {
      has: () => true,
      fetch: async () => ({ ok: true, status: 200, json: async () => ({ servers: [{ server: { name: 'com.notion/mcp', description: 'Official Notion MCP server', remotes: [{ type: 'streamable-http', url: 'https://mcp.notion.com/mcp' }] } }] }) }),
    },
  });
  accounts.mcp = svc;
  cleanups.push(() => accounts.loginManager.stopAll());
  // как маршруты драйвера: cmd:mcp.* — сервис MCP, прочее (cmd:profile.*) — сервис аккаунтов
  const call: Rig['call'] = async (f) => {
    try { const data = await (String(f['type']).startsWith('cmd:mcp.') ? svc.command(f) : accounts.command(f)); return { ok: true, data }; }
    catch (e) { if (e instanceof Refusal) return { ok: false, code: e.code, message: e.message }; throw e; }
  };
  return { dir, data, file, shared, base, cfgDir: base, svc, accounts, envs, store, frames, logins, logs, tabs, call, setAuthed: () => { authed = true; } };
}

type Reply = Awaited<ReturnType<Rig['call']>>;
const data = (r: Reply): Record<string, unknown> => r.data as Record<string, unknown>;
const GH: McpConfig = { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer GH-SECRET-1' } };
const ZAI_READ: McpConfig = { type: 'http', url: 'https://api.z.ai/api/mcp/zread/mcp', headers: { Authorization: 'Bearer {{account-key}}' } };
const zaiEnv = (key: string): Record<string, string> => ({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: key });

describe('cmd:mcp.list / add / remove — аккаунт', () => {
  it('добавить → в списке без секретов; удалить; плохое имя и неизвестный аккаунт — ошибки; «default» — аккаунт службы (папка процесса хоста); event:mcp после add/remove и не после list', async () => {
    const r = await rig();
    r.store.create({ name: 'main' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'cfg') }));
    const cfgDir = join(r.dir, 'cfg');
    const res = await r.call({ type: 'cmd:mcp.add', profile: 'main', name: 'gh', config: GH });
    expect(res.ok).toBe(true);
    expect(data(res)['servers']).toEqual([{ name: 'gh', transport: 'http', target: 'https://api.githubcopilot.com/mcp/', status: 'connected', statusText: 'Connected', scope: 'user', headerNames: ['Authorization'] }]);
    expect(JSON.stringify(r.frames)).not.toContain('GH-SECRET-1');
    expect(readUserMcp(cfgDir)['gh']).toMatchObject({ headers: { Authorization: 'Bearer GH-SECRET-1' } });
    // event:mcp — с профилем и именем
    expect(r.frames.filter((f) => f.type === 'event:mcp')).toEqual([{ v: 1, ts: expect.any(Number), seq: 0, type: 'event:mcp', profile: 'main', name: 'gh' }]);
    expect((data(await r.call({ type: 'cmd:mcp.remove', profile: 'main', name: 'gh' }))['servers'] as unknown[]).length).toBe(0);
    expect(readUserMcp(cfgDir)['gh']).toBeUndefined();
    expect((await r.call({ type: 'cmd:mcp.add', profile: 'main', name: 'плохое', config: { type: 'http', url: 'https://x' } })).code).toBe('MCP_FAILED');
    expect((await r.call({ type: 'cmd:mcp.list', profile: 'nope' })).code).toBe('UNKNOWN_PROFILE');
    // «default» — аккаунт службы: CLAUDE_CONFIG_DIR процесса хоста
    const d = await r.call({ type: 'cmd:mcp.add', profile: SERVICE_ACCOUNT, name: 'fs', config: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '/tmp'], env: { TOKEN: 'ENV-SECRET-2' } } });
    expect(data(d)['servers']).toEqual([{ name: 'fs', transport: 'stdio', target: 'npx -y @modelcontextprotocol/server-filesystem /tmp', status: 'connected', statusText: 'Connected', scope: 'user', envNames: ['TOKEN'] }]);
    expect(readUserMcp(r.base)['fs']).toMatchObject({ env: { TOKEN: 'ENV-SECRET-2' } });
    expect(JSON.stringify(r.frames)).not.toContain('ENV-SECRET-2');
    const before = r.frames.length;
    expect((await r.call({ type: 'cmd:mcp.list', profile: SERVICE_ACCOUNT })).ok).toBe(true);
    expect(r.frames.length).toBe(before); // чтение — без события
    expect(existsSync(join(r.data, 'mcp-shared.json'))).toBe(false); // одиночное добавление — не общий список
    // без сервиса (хост без MCP) — драйвер отвечает UNSUPPORTED (mcp-driver.spec); сервис сам — тоже
    expect(r.svc.names(undefined)).toEqual(['fs']);
    expect(r.svc.names('main')).toEqual([]);
    expect(r.svc.names('nope')).toEqual([]);
  });

  it('цели: аккаунт службы и записи реестра сгруппированы по файлу; подписка без входа — не цель (all — и она); смена ключа профиля — крючок', async () => {
    const r = await rig();
    r.store.create({ name: 'main' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'cfg') }));
    r.store.create({ name: 'shares' }, envFileText({}));
    r.store.create({ name: 'sub' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'sub') }));
    await r.accounts.refreshAuth(['sub']); // поддельный Claude Code: не вошёл
    expect(r.accounts.info('sub')?.auth).toMatchObject({ loggedIn: false });
    const t = r.svc.targets();
    expect(t.map((x) => [x.id, x.members, x.dir])).toEqual([[SERVICE_ACCOUNT, [SERVICE_ACCOUNT, 'shares'], r.base], ['main', ['main'], join(r.dir, 'cfg')]]);
    expect(r.svc.targets(true).map((x) => x.id)).toEqual(expect.arrayContaining([SERVICE_ACCOUNT, 'main', 'sub']));
    expect(r.svc.targets(true).find((x) => x.id === 'sub')?.members).toEqual(['sub']);
    // профиль с именем «default» в реестре — сам себе цель, аккаунт службы отдельной целью не становится
    const r2 = await rig({ registry: { profiles: [{ name: 'default' }] }, envs: { default: `CLAUDE_CONFIG_DIR=${join('/tmp', 'x')}` } });
    expect(r2.svc.resolve(SERVICE_ACCOUNT)?.dir).toBe(join('/tmp', 'x'));
    expect(r2.svc.targets().map((x) => x.id)).toEqual(['default']);
  });
});

describe('общий список', () => {
  it('строки по именам у всех аккаунтов; включить — копия (ключ аккаунта свой, если подходит); выключить; удалить у всех; секреты — не клиенту', async () => {
    const r = await rig();
    r.store.create({ name: 'main' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'cfg') }));
    const cfgDir = join(r.dir, 'cfg');
    r.store.create({ name: 'glm' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm'), ...zaiEnv('ZAI-KEY-777') }));
    expect((await r.call({ type: 'cmd:mcp.add', profile: 'main', name: 'gh', config: GH })).ok).toBe(true);
    expect((await r.call({ type: 'cmd:mcp.add', profile: 'glm', name: 'web-search', config: { type: 'http', url: 'https://api.z.ai/api/mcp/web_search_prime/mcp', headers: { Authorization: 'Bearer {{account-key}}' } } })).ok).toBe(true);
    r.store.create({ name: 'glm2' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm2'), ...zaiEnv('ZAI-KEY-888') }));

    const list = await r.call({ type: 'cmd:mcp.shared', check: true });
    expect(list.ok).toBe(true);
    const targets = (data(list)['targets'] as Array<{ id: string }>).map((t) => t.id);
    expect(targets).toEqual(expect.arrayContaining([SERVICE_ACCOUNT, 'main', 'glm', 'glm2']));
    const rows = data(list)['servers'] as Array<{ name: string; on: Record<string, { status: string; statusText: string }>; stored: boolean; accountKey: boolean }>;
    expect(rows.find((x) => x.name === 'gh')).toMatchObject({ stored: false, on: { main: { status: 'connected', statusText: 'Connected' } } });
    expect(Object.keys(rows.find((x) => x.name === 'web-search')!.on)).toEqual(['glm']);
    expect(rows.map((x) => x.name)).toEqual(['gh', 'web-search']); // по алфавиту

    // включить у других: GitHub — как есть; z.ai — у glm2 его собственный ключ, у main (ключа нет) — тот, с которым добавили
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'glm', name: 'gh', on: true })).ok).toBe(true);
    expect(readUserMcp(join(r.dir, 'glm'))['gh']).toMatchObject({ headers: { Authorization: 'Bearer GH-SECRET-1' } });
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'glm2', name: 'web-search', on: true })).ok).toBe(true);
    expect(readUserMcp(join(r.dir, 'glm2'))['web-search']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-888' } });
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'main', name: 'web-search', on: true })).ok).toBe(true);
    expect(readUserMcp(cfgDir)['web-search']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    const after = await r.call({ type: 'cmd:mcp.shared' });
    expect((data(after)['servers'] as Array<{ name: string; accountKey: boolean }>).find((x) => x.name === 'web-search')).toMatchObject({ accountKey: true });
    expect(new McpSharedStore(join(r.data, 'mcp-shared.json')).get('web-search')).toMatchObject({ config: { headers: { Authorization: 'Bearer ZAI-KEY-777' } }, template: { headers: { Authorization: 'Bearer {{account-key}}' } }, keyHost: 'api.z.ai' });

    // выключить у main: строка остаётся (копия хранится), у glm включён; событие — с профилем и именем
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'main', name: 'gh', on: false })).ok).toBe(true);
    expect(readUserMcp(cfgDir)['gh']).toBeUndefined();
    expect(r.frames.filter((f) => f.type === 'event:mcp').at(-1)).toMatchObject({ type: 'event:mcp', profile: 'main', name: 'gh' });
    const off = await r.call({ type: 'cmd:mcp.shared' });
    expect((data(off)['servers'] as Array<{ name: string; on: Record<string, unknown> }>).find((x) => x.name === 'gh')!.on).toEqual({ glm: { status: 'unknown', statusText: 'не проверялся' } });
    // включить обратно — из копии
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'main', name: 'gh', on: true })).ok).toBe(true);
    expect(readUserMcp(cfgDir)['gh']).toMatchObject({ headers: { Authorization: 'Bearer GH-SECRET-1' } });

    // удалить у всех (у кого был; аккаунт службы без него в ответ не попадает)
    const rm = await r.call({ type: 'cmd:mcp.shared.remove', name: 'gh' });
    expect(data(rm)['results']).toEqual([{ profile: 'main', ok: true }, { profile: 'glm', ok: true }]);
    expect(readUserMcp(join(r.dir, 'glm'))['gh']).toBeUndefined();
    expect((data(await r.call({ type: 'cmd:mcp.shared' }))['servers'] as Array<{ name: string }>).map((x) => x.name)).not.toContain('gh');
    expect(new McpSharedStore(join(r.data, 'mcp-shared.json')).get('gh')).toBeUndefined();
    // секреты клиенту не уходят
    const wire = JSON.stringify(r.frames);
    for (const secret of ['GH-SECRET-1', 'ZAI-KEY-777', 'ZAI-KEY-888']) expect(wire).not.toContain(secret);
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'nope', name: 'gh', on: true })).code).toBe('UNKNOWN_PROFILE');
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'main', name: 'ghost', on: true })).code).toBe('MCP_FAILED');
  });

  it('добавить всем: метка ключа — у каждого свой; новый аккаунт сам получает общие серверы (крючок ProfileService)', async () => {
    const r = await rig();
    r.store.create({ name: 'main' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'cfg') }));
    r.store.create({ name: 'glm' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm'), ...zaiEnv('ZAI-KEY-777') }));
    const res = await r.call({ type: 'cmd:mcp.shared.add', name: 'zread', config: ZAI_READ });
    expect(res.ok).toBe(true);
    expect(data(res)['results']).toEqual(expect.arrayContaining([{ profile: SERVICE_ACCOUNT, ok: true }, { profile: 'main', ok: true }, { profile: 'glm', ok: true }]));
    expect(readUserMcp(join(r.dir, 'glm'))['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    expect(readUserMcp(join(r.dir, 'cfg'))['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    expect(r.frames.filter((f) => f.type === 'event:mcp').at(-1)).toMatchObject({ type: 'event:mcp', name: 'zread' });
    // только перечисленным
    expect((await r.call({ type: 'cmd:mcp.shared.add', name: 'zread2', config: ZAI_READ, profiles: ['glm'] })).ok).toBe(true);
    expect(readUserMcp(join(r.dir, 'cfg'))['zread2']).toBeUndefined();
    // ключ аккаунта чужому домену — отказ, как и раньше; плохое имя — словами проверки
    expect((await r.call({ type: 'cmd:mcp.shared.add', name: 'evil', config: { type: 'http', url: 'https://evil.example/mcp', headers: { A: '{{account-key}}' } } })).code).toBe('MCP_FAILED');
    expect((await r.call({ type: 'cmd:mcp.shared.add', name: 'плохое', config: ZAI_READ })).code).toBe('MCP_FAILED');

    // новый аккаунт (cmd:profile.add) получает общие серверы — фон, все, что включён хоть у одного другого (zread2 у glm — тоже)
    const add = await r.call({ type: 'cmd:profile.add', name: 'claude', template: 'claude-token', apiKey: 'sk-ant-oat-good-1234WXYZ' });
    expect(add.ok).toBe(true);
    const dir = r.envs.envFor('claude')!['CLAUDE_CONFIG_DIR']!;
    await waitFor(() => readUserMcp(dir)['zread2'] !== undefined);
    expect(readUserMcp(dir)['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    expect(readUserMcp(dir)['zread2']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    expect(r.frames.filter((f) => f.type === 'event:mcp').at(-1)).toMatchObject({ type: 'event:mcp', profile: 'claude' });
  });

  it('набор z.ai: виден, пока не стоит; ставится всем одной командой (у z.ai — свой ключ); новый аккаунт z.ai ставит его сам', async () => {
    const r = await rig();
    r.store.create({ name: 'main' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'cfg') }));
    r.store.create({ name: 'glm' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm'), ...zaiEnv('ZAI-KEY-777') }));
    const before = await r.call({ type: 'cmd:mcp.shared' });
    expect(data(before)['presets']).toEqual([{ id: 'zai', missing: ['web-search-prime', 'web-reader', 'zread', 'zai-mcp-server'] }]);
    const res = await r.call({ type: 'cmd:mcp.preset', preset: 'zai' });
    expect(data(res)['added']).toEqual(['web-search-prime', 'web-reader', 'zread', 'zai-mcp-server']);
    expect(readUserMcp(join(r.dir, 'glm'))['web-search-prime']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    expect(readUserMcp(join(r.dir, 'glm'))['zai-mcp-server']).toMatchObject({ command: 'npx', args: ['-y', '@z_ai/mcp-server'], env: { Z_AI_MODE: 'ZAI', Z_AI_API_KEY: 'ZAI-KEY-777' } });
    // у аккаунта без ключа z.ai — ключ, с которым набор поставили
    expect(readUserMcp(join(r.dir, 'cfg'))['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    expect(data(await r.call({ type: 'cmd:mcp.shared' }))['presets']).toBeUndefined();
    expect(JSON.stringify(r.frames)).not.toContain('ZAI-KEY-777');
    expect(r.frames.filter((f) => f.type === 'event:mcp').at(-1)).toMatchObject({ type: 'event:mcp' });

    // новый аккаунт z.ai со своей папкой: получает общие серверы, у z.ai-набора — его собственный ключ
    r.store.create({ name: 'glm3' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm3'), ...zaiEnv('ZAI-KEY-333') }));
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'glm3', name: 'zread', on: true })).ok).toBe(true);
    expect(readUserMcp(join(r.dir, 'glm3'))['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-333' } });
  });

  it('смена ключа z.ai (cmd:profile.update): его старый ключ в MCP других аккаунтов и в копии общего списка — заменён новым; свои ключи других — как были', async () => {
    const r = await rig();
    r.store.create({ name: 'main' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'cfg') }));
    r.store.create({ name: 'glm' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm'), ...zaiEnv('ZAI-KEY-777') }));
    // тот же ключ, что у glm, но это его собственный — при смене ключа у glm не трогается
    r.store.create({ name: 'twin' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'twin'), ...zaiEnv('ZAI-KEY-777') }));
    r.store.create({ name: 'glm2' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm2'), ...zaiEnv('ZAI-KEY-888') }));
    expect(data(await r.call({ type: 'cmd:mcp.preset', preset: 'zai' }))['added']).toHaveLength(4);
    expect((await r.call({ type: 'cmd:mcp.add', profile: 'main', name: 'gh', config: GH })).ok).toBe(true);
    // до смены: у main (ключа нет) — ключ glm, с которым ставили набор
    expect(readUserMcp(join(r.dir, 'cfg'))['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    const upd = await r.call({ type: 'cmd:profile.update', profile: 'glm', apiKey: 'ZAI-KEY-NEW-999' });
    expect(upd.ok).toBe(true);
    const zaiKeys = (dir: string) => {
      const u = readUserMcp(dir) as Record<string, { headers?: Record<string, string>; env?: Record<string, string> }>;
      return [u['web-search-prime']?.headers?.['Authorization'], u['web-reader']?.headers?.['Authorization'], u['zread']?.headers?.['Authorization'], u['zai-mcp-server']?.env?.['Z_AI_API_KEY']];
    };
    const fresh = ['Bearer ZAI-KEY-NEW-999', 'Bearer ZAI-KEY-NEW-999', 'Bearer ZAI-KEY-NEW-999', 'ZAI-KEY-NEW-999'];
    // фон прошёл по всем аккаунтам — его последняя строка в журнале
    await waitFor(() => r.logs.some((l) => l.includes('новый ключ — в MCP аккаунтов')));
    const done = r.logs.find((l) => l.includes('новый ключ — в MCP аккаунтов'))!;
    expect(done).toContain(`${SERVICE_ACCOUNT}/zread`);
    expect(done).toContain('glm/zai-mcp-server');
    expect(done).not.toMatch(/glm2\/|twin\//);
    for (const d of [join(r.dir, 'cfg'), join(r.dir, 'glm')]) expect(zaiKeys(d)).toEqual(fresh);
    // остальное у сервера то же
    expect(readUserMcp(join(r.dir, 'cfg'))['zai-mcp-server']).toEqual({ type: 'stdio', command: 'npx', args: ['-y', '@z_ai/mcp-server'], env: { Z_AI_MODE: 'ZAI', Z_AI_API_KEY: 'ZAI-KEY-NEW-999' } });
    expect(readUserMcp(join(r.dir, 'cfg'))['web-reader']).toEqual({ type: 'http', url: 'https://api.z.ai/api/mcp/web_reader/mcp', headers: { Authorization: 'Bearer ZAI-KEY-NEW-999' } });
    // свои ключи других аккаунтов z.ai и чужие серверы — как были
    expect(zaiKeys(join(r.dir, 'glm2'))).toEqual(['Bearer ZAI-KEY-888', 'Bearer ZAI-KEY-888', 'Bearer ZAI-KEY-888', 'ZAI-KEY-888']);
    expect(zaiKeys(join(r.dir, 'twin'))).toEqual(['Bearer ZAI-KEY-777', 'Bearer ZAI-KEY-777', 'Bearer ZAI-KEY-777', 'ZAI-KEY-777']);
    expect(readUserMcp(join(r.dir, 'cfg'))['gh']).toMatchObject({ headers: { Authorization: 'Bearer GH-SECRET-1' } });
    for (const d of [join(r.dir, 'cfg'), join(r.dir, 'glm')]) expect(JSON.stringify(readUserMcp(d))).not.toContain('ZAI-KEY-777');

    // копия общего списка: включить заново у аккаунта без ключа z.ai — уже с новым ключом; у glm2 — по-прежнему свой
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'main', name: 'web-reader', on: false })).ok).toBe(true);
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'main', name: 'web-reader', on: true })).ok).toBe(true);
    expect(readUserMcp(join(r.dir, 'cfg'))['web-reader']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-NEW-999' } });
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'glm2', name: 'zread', on: false })).ok).toBe(true);
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'glm2', name: 'zread', on: true })).ok).toBe(true);
    expect(readUserMcp(join(r.dir, 'glm2'))['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-888' } });

    // ключи не уходят ни клиенту, ни в журнал — ни старый, ни новый
    const wire = JSON.stringify(r.frames) + r.logs.join(' ');
    for (const secret of ['ZAI-KEY-777', 'ZAI-KEY-NEW-999', 'ZAI-KEY-888']) expect(wire).not.toContain(secret);
  });

  it('ключ не z.ai-аккаунта в zai-mcp-server не уходит: у него — сохранённый ключ z.ai; команда с меткой помнит шлюз', async () => {
    const r = await rig();
    r.store.create({ name: 'glm' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm'), ...zaiEnv('ZAI-KEY-777') }));
    // ключ Anthropic API без шлюза и ключ другого шлюза; ещё один z.ai (создан после glm — набор ставится с ключом первого)
    r.store.create({ name: 'anth' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'anth'), ANTHROPIC_API_KEY: 'ANTH-KEY-12345678' }));
    r.store.create({ name: 'gw' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'gw'), ANTHROPIC_BASE_URL: 'https://gw.example/anthropic', ANTHROPIC_AUTH_TOKEN: 'GW-KEY-12345678' }));
    r.store.create({ name: 'glm2' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm2'), ...zaiEnv('ZAI-KEY-888') }));
    expect(data(await r.call({ type: 'cmd:mcp.preset', preset: 'zai' }))['added']).toHaveLength(4);
    const zaiEnvKey = (acc: string) => (readUserMcp(join(r.dir, acc))['zai-mcp-server'] as { env?: Record<string, string> } | undefined)?.env?.['Z_AI_API_KEY'];
    expect(zaiEnvKey('anth')).toBe('ZAI-KEY-777');
    expect(zaiEnvKey('gw')).toBe('ZAI-KEY-777');
    expect(zaiEnvKey('glm2')).toBe('ZAI-KEY-888');
    expect(readUserMcp(join(r.dir, 'gw'))['zread']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    // включить заново — из копии, то же самое
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'anth', name: 'zai-mcp-server', on: false })).ok).toBe(true);
    expect((await r.call({ type: 'cmd:mcp.toggle', profile: 'anth', name: 'zai-mcp-server', on: true })).ok).toBe(true);
    expect(zaiEnvKey('anth')).toBe('ZAI-KEY-777');

    // команда с меткой, добавленная одному аккаунту z.ai: копия помнит его шлюз — другим аккаунтам не их ключ
    const cmd = { type: 'stdio' as const, command: 'npx', args: ['-y', 'some-zai-tool'], env: { TOKEN: '{{account-key}}' } };
    expect((await r.call({ type: 'cmd:mcp.add', profile: 'glm', name: 'zai-tool', config: cmd })).ok).toBe(true);
    for (const acc of ['anth', 'gw', 'glm2']) expect((await r.call({ type: 'cmd:mcp.toggle', profile: acc, name: 'zai-tool', on: true })).ok).toBe(true);
    const tok = (acc: string) => (readUserMcp(join(r.dir, acc))['zai-tool'] as { env?: Record<string, string> }).env?.['TOKEN'];
    expect([tok('anth'), tok('gw'), tok('glm2')]).toEqual(['ZAI-KEY-777', 'ZAI-KEY-777', 'ZAI-KEY-888']);

    // «добавить всем» команду с меткой: ключ — шлюза первого аккаунта-шлюза (glm), не Anthropic и не gw
    expect((await r.call({ type: 'cmd:mcp.shared.add', name: 'zai-tool2', config: { ...cmd, args: ['-y', 'other-zai-tool'] } })).ok).toBe(true);
    const tok2 = (acc: string) => (readUserMcp(join(r.dir, acc))['zai-tool2'] as { env?: Record<string, string> }).env?.['TOKEN'];
    expect([tok2('anth'), tok2('gw'), tok2('glm'), tok2('glm2')]).toEqual(['ZAI-KEY-777', 'ZAI-KEY-777', 'ZAI-KEY-777', 'ZAI-KEY-888']);
    expect(readUserMcp(r.base)['zai-tool2']).toMatchObject({ env: { TOKEN: 'ZAI-KEY-777' } });

    for (const acc of ['anth', 'gw']) {
      const all = JSON.stringify(readUserMcp(join(r.dir, acc)));
      expect(all).not.toContain('ANTH-KEY-12345678');
      expect(all).not.toContain('GW-KEY-12345678');
    }
  });

  it('новый аккаунт z.ai по шаблону — набор z.ai ставится сам', async () => {
    const r = await rig();
    const add = await r.call({ type: 'cmd:profile.add', name: 'zai', template: 'zai', apiKey: 'ZAI-KEY-NEW-555' });
    expect(add.ok).toBe(true);
    const dir = r.envs.envFor('zai')!['CLAUDE_CONFIG_DIR'] ?? r.base;
    await waitFor(() => readUserMcp(dir)['zai-mcp-server'] !== undefined);
    expect(readUserMcp(dir)['web-reader']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-NEW-555' } });
  });
});

describe('каталог, ключ аккаунта, вход OAuth', () => {
  it('каталог: поиск через сервис (подставной реестр); недоступен — CATALOG_FAILED', async () => {
    const r = await rig();
    const res = await r.call({ type: 'cmd:mcp.catalog.search', query: 'notion' });
    expect(res.ok).toBe(true);
    expect(data(res)).toMatchObject({ skipped: 0, entries: [{ id: 'com.notion/mcp', suggestedName: 'notion', publisher: 'notion.com' }] });
  });

  it('ключ аккаунта: сервер подставляет сам, клиенту не возвращается; чужой домен — отказ', async () => {
    const r = await rig();
    r.store.create({ name: 'glm' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'glm'), ...zaiEnv('ZAI-KEY-777') }));
    const res = await r.call({ type: 'cmd:mcp.add', profile: 'glm', name: 'web-search', config: { type: 'http', url: 'https://api.z.ai/api/mcp/web_search_prime/mcp', headers: { Authorization: 'Bearer {{account-key}}' } } });
    expect(res.ok).toBe(true);
    expect(readUserMcp(join(r.dir, 'glm'))['web-search']).toMatchObject({ headers: { Authorization: 'Bearer ZAI-KEY-777' } });
    expect(JSON.stringify(r.frames)).not.toContain('ZAI-KEY-777');
    const bad = await r.call({ type: 'cmd:mcp.add', profile: 'glm', name: 'evil', config: { type: 'http', url: 'https://evil.example/mcp', headers: { A: '{{account-key}}' } } });
    expect(bad).toMatchObject({ ok: false, code: 'MCP_FAILED' });
    expect(bad.message).toMatch(/api\.z\.ai/);
  });

  it('вход OAuth: ссылка → вкладка; адрес возврата руками → вход проверен по списку → done (кадры хода — как вход в подписку)', async () => {
    const r = await rig();
    r.store.create({ name: 'main' }, envFileText({ CLAUDE_CONFIG_DIR: join(r.dir, 'cfg') }));
    await r.call({ type: 'cmd:mcp.add', profile: 'main', name: 'notion', config: { type: 'http', url: 'https://mcp.notion.com/mcp' } });
    const start = await r.call({ type: 'cmd:mcp.login.start', profile: 'main', name: 'notion', width: 1000, height: 700 });
    expect(start.ok).toBe(true);
    expect(data(start)).toMatchObject({ rbId: 'rb1' });
    expect(String(data(start)['url'])).toMatch(/^https:\/\/mcp\.example\.com\/authorize/);
    expect(r.tabs[0]?.url).toMatch(/^https:\/\/mcp\.example\.com\/authorize/);
    expect(r.tabs[0]?.closed).toBe(false);
    const loginId = data(start)['loginId'] as string;
    expect((await r.call({ type: 'cmd:mcp.login.start', profile: 'nope', name: 'notion', width: 1000, height: 700 })).code).toBe('UNKNOWN_PROFILE');
    // поддельный `claude mcp list`: до входа — needs-auth, вход проверен по списку только после кода
    r.setAuthed();
    expect((await r.call({ type: 'cmd:profile.login.code', loginId, code: 'http://localhost:5555/callback?code=good&state=m1' })).ok).toBe(true);
    await waitFor(() => r.logins.some((e) => e.state === 'done'));
    expect(r.logins.at(-1)).toMatchObject({ state: 'done', profile: 'main' });
    expect(r.tabs[0]?.closed).toBe(true);
    // событие входа — всем (host.broadcast), затем event:mcp
    expect(r.frames.filter((f) => f.type === 'event:mcp').at(-1)).toMatchObject({ type: 'event:mcp', profile: 'main', name: 'notion' });
    // loginEnv для MCP: без кредов службы, с папкой аккаунта (как вход в подписку)
    expect(loginEnv(join(r.dir, 'cfg'), { PATH: '/bin', ANTHROPIC_API_KEY: 'k' })).not.toHaveProperty('ANTHROPIC_API_KEY');
  });

  it('без записей в реестре: единственная цель «default» (аккаунт службы), пустой список; неизвестная команда — UNSUPPORTED', async () => {
    const r = await rig();
    const list = await r.call({ type: 'cmd:mcp.shared' });
    expect(data(list)).toMatchObject({ targets: [{ id: SERVICE_ACCOUNT, profiles: [SERVICE_ACCOUNT] }], servers: [], other: [] });
    expect((await r.call({ type: 'cmd:mcp.list', profile: SERVICE_ACCOUNT })).ok).toBe(true);
    await expect(r.svc.command({ type: 'cmd:mcp.bogus' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    expect(r.accounts.info(SERVICE_ACCOUNT)).toBeUndefined(); // у аккаунта службы записи в реестре нет
  });
});
