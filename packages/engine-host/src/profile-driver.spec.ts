// Аккаунты в драйвере хоста (этап 3.5, ЭП-3) — на настоящих сокетах с настоящим хабом и подставной фабрикой движка:
// cmd:profile.add/update/remove/list через хаб (уровни 2 и 1), env-файл 0600 и реестр без секретов, event:profiles обоим
// уровням, launch применяет флаги профиля (allowedTools / disallowedTools / outputTokens / ultracode / окно / модель,
// изоляция кредов службы, оверлей общей settings.json), login.start на поддельном Claude Code, profile.models на
// настоящем Claude Code через подставной шлюз (если CLI есть на машине), PROFILE_IN_USE у аккаунта с сессией.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { expectMode, rmTmp, tmpDir } from '../../../test/fs.js';
import { startHub, AccountStore, type HubWithHost } from '@perimeter/hub';
import { platformCli, fetchSupportedModels, type SdkSessionOptions } from '@perimeter/engine';
import type { HostBroadcastEvent, ProfileInfoFrame } from '@perimeter/protocol';
import { claudeLaunch, ProfileEnvs, ProfileService, ProfileStore, startEngineHost, ACCOUNTS_FEATURE, type EngineHost, type SessionDriver, type SessionSeed } from './index.js';
import { resolveClaudeBin } from './accounts.js';
import { echo, fakeQuery, newIo, TestClient, until, type FakeIo } from './testkit.js';

const FAKE = fileURLToPath(new URL('../scripts/fake-claude.mjs', import.meta.url));
const BIN: string[] = [process.execPath, FAKE];
const URL_OK = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&response_type=code'
  + '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&state=st1';
const hasCli = platformCli(import.meta.url, process.platform, process.arch) !== undefined || process.env['PERIMETER_CLAUDE_BIN'] !== undefined || process.env['PERIMETER_CLI_PATH'] !== undefined;

const it = (name: string, fn: () => Promise<void> | void) => itRaw(name, fn, 25_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); }, 20_000);

interface Made { seed: SessionSeed; resume: boolean; opts: SdkSessionOptions }
interface Rig {
  dir: string; data: string; shared: string; file: string; token: string; url: string;
  host: EngineHost; driver: SessionDriver; made: Made[]; ios: FakeIo[];
  profilesFile: string; store: ProfileStore; svc: ProfileService;
  tabs: Array<{ sub: { send: (raw: string, kind: 'frame' | 'state' | 'exit') => void }; closed: boolean }>;
  baseEnv: Record<string, string>;
}

async function rig(o: { registry?: unknown; sharedSettings?: Record<string, unknown>; noAccounts?: boolean } = {}): Promise<Rig> {
  const dir = tmpDir('engine-profiles-');
  const data = join(dir, 'data');
  const shared = join(dir, 'shared');
  mkdirSync(data, { recursive: true });
  mkdirSync(shared, { recursive: true });
  if (o.sharedSettings) writeFileSync(join(shared, 'settings.json'), JSON.stringify({ env: o.sharedSettings }));
  const profilesFile = join(data, 'profiles.json');
  if (o.registry !== undefined) writeFileSync(profilesFile, JSON.stringify(o.registry));
  const store = new ProfileStore({ registryFile: profilesFile });
  const profiles = new ProfileEnvs({ registryFile: profilesFile, dir: store.dir });
  // служба: ключ и адрес — в окружении процесса хоста (юнит); аккаунты со своим env их не наследуют
  const baseEnv = { PATH: process.env['PATH'] ?? '', HOME: dir, ANTHROPIC_API_KEY: 'service-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' };
  const token = randomBytes(8).toString('hex');
  const made: Made[] = [];
  const ios: FakeIo[] = [];
  const launch = claudeLaunch({ profiles, baseEnv, sharedConfigDir: shared, launchDir: join(data, 'launch') });
  // новая сессия после первого хода «умирает» (dieAfter: 1) — так проверяем возрождение по resume с теми же флагами
  const make = (resume: boolean) => (seed: SessionSeed) => { const opts = launch(seed, resume); made.push({ seed: { ...seed }, resume, opts }); const io = newIo(); ios.push(io); return fakeQuery(io, (x) => echo(x, { nativeId: 'native-1', ...(resume ? {} : { dieAfter: 1 }) })); };
  const tabs: Rig['tabs'] = [];
  const svc = new ProfileService({
    store, envs: profiles, dataDir: data, sharedConfigDir: shared, baseEnv,
    login: { bin: BIN, backend: 'pipe', openTab: async (p) => { const t = { sub: p.subscriber, closed: false }; tabs.push(t); return { rbId: `rb${tabs.length}` }; }, closeTab: async (id) => { const t = tabs[Number(id.slice(2)) - 1]; if (t) t.closed = true; } },
    checkKey: async (p) => ({ ok: p.apiKey === 'good-key-123', ms: 5 }),
    checkToken: async (t) => ({ ok: t.startsWith('sk-ant-oat-good'), ms: 5 }),
    modelsFetcher: async () => ({ models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], from: 'provider' as const }),
  });
  const started = await startEngineHost({ port: 0, token, driver: { factory: make(false), resumeFactory: make(true), profiles, ...(o.noAccounts ? {} : { accounts: svc }) } });
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже остановлен */ } await rmTmp(dir); });
  return { dir, data, shared, file: profilesFile, token, ...started, made, ios, profilesFile, store, svc, tabs, baseEnv };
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
const profilesEvents = (c: TestClient): Extract<HostBroadcastEvent, { type: 'event:profiles' }>[] =>
  c.of('event:profiles') as unknown as Extract<HostBroadcastEvent, { type: 'event:profiles' }>[];
const loginEvents = (c: TestClient): Array<Record<string, unknown>> => c.of('event:profile.login');

describe('аккаунты: команды через хаб (уровень 2 и уровень 1)', () => {
  it('add (z.ai) → ack { profile }, env-файл 0600, в реестре секрета нет; event:profiles обоим уровням; занятое имя — PROFILE_EXISTS; check шаблона; список моделей — фетчером', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const one = await TestClient.open(hub.server.url);
    const hello1 = await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
    cleanups.push(async () => { one.close(); });
    expect((hello1['data'] as { features: string[] }).features).toContain(ACCOUNTS_FEATURE); // уровень 1: возможность объявлена
    const res = await c.cmd({ type: 'cmd:profile.add', name: 'zai', displayName: 'z.ai · GLM', template: 'zai', apiKey: 'zai-secret-key-ABCD', models: [{ id: 'glm-5.3[1m]' }] });
    expect(res['ok'], JSON.stringify(res)).toBe(true);
    expect((res['data'] as { profile: ProfileInfoFrame }).profile).toMatchObject({ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', models: [{ id: 'glm-5.3[1m]' }], modelsSource: 'manual', ultracode: false, nativeAgents: false, keyHint: '…ABCD', gatewayHost: 'api.z.ai', usageSource: 'zai' });
    expect(JSON.stringify(c.frames)).not.toContain('zai-secret-key');
    expectMode(r.store.envFile('zai'), 0o600);
    expect(readFileSync(r.file, 'utf8')).not.toContain('zai-secret-key');
    expect(r.driver.features).toContain(ACCOUNTS_FEATURE);
    // event:profiles — и пульту уровня 2, и старому окну уровня 1
    await until('event:profiles уровню 2', () => profilesEvents(c).some((f) => f.profiles.some((p) => p.name === 'zai')));
    await until('event:profiles уровню 1', () => profilesEvents(one).some((f) => f.profiles.some((p) => p.name === 'zai')));
    expect(JSON.stringify(profilesEvents(one))).not.toContain('zai-secret-key');
    // хаб перечитал реестр: cmd:profile.list с флагами (оба уровня) и hello уровня 1
    const list = await c.cmd({ type: 'cmd:profile.list' });
    expect((list['data'] as { profiles: Array<Record<string, unknown>> }).profiles).toEqual([{ name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', models: [{ id: 'glm-5.3[1m]' }], ultracode: false }]);
    // уровень 1: cmd:profile.list хаб тоже отвечает (право read, форма та же)
    const list1 = await one.cmd({ type: 'cmd:profile.list' });
    expect(list1).toMatchObject({ ok: true, data: { profiles: [{ name: 'zai', ultracode: false }] } });
    await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
    // повторный hello уровня 1 — свежий event:hello с профилями реестра (с флагами)
    const helloAgain = one.of('event:hello').at(-1)!;
    expect((helloAgain['profiles'] as Array<Record<string, unknown>>)?.[0]).toMatchObject({ name: 'zai', ultracode: false });
    expect((await c.cmd({ type: 'cmd:profile.add', name: 'zai', template: 'zai', apiKey: 'zai-other-key-0000' }))).toMatchObject({ ok: false, code: 'PROFILE_EXISTS' });
    expect(await c.cmd({ type: 'cmd:profile.check', template: 'anthropic', apiKey: 'good-key-123' })).toMatchObject({ ok: true, data: { ok: true } });
    expect(await c.cmd({ type: 'cmd:profile.check', profile: 'zai' })).toMatchObject({ ok: true, data: { ok: false } });
  });

  it('update флагов: реестр и event:profiles; профиль запуска видит флаги; remove с сессией — PROFILE_IN_USE, без — removed; уровень 1 правит так же', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'yan' }, { name: 'zai' }] } });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const one = await TestClient.open(hub.server.url);
    await one.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 1 });
    cleanups.push(async () => { one.close(); });
    const upd = await c.cmd({ type: 'cmd:profile.update', profile: 'yan', displayName: 'Ян', tasks: false, nativeAgents: false, ultracode: false, delegate: false, compactWindow: 200_000, maxOutput: 32_000, maxOutputHigh: 64_000 });
    expect((upd['data'] as { profile: ProfileInfoFrame }).profile).toMatchObject({ name: 'yan', displayName: 'Ян', tasks: false, nativeAgents: false, ultracode: false, delegate: false, compactWindow: 200_000, maxOutput: 32_000, maxOutputHigh: 64_000 });
    await until('event:profiles уровню 1', () => profilesEvents(one).some((f) => f.profiles.some((p) => p.name === 'yan' && p.tasks === false)));
    const upd1 = await one.cmd({ type: 'cmd:profile.update', profile: 'yan', tasks: true });
    expect((upd1['data'] as { profile: ProfileInfoFrame }).profile['tasks']).toBe(true);
    expect(JSON.parse(readFileSync(r.file, 'utf8'))).toEqual({ profiles: [{ name: 'yan', displayName: 'Ян', tasks: true, nativeAgents: false, ultracode: false, delegate: false, outputTokens: { default: 32_000, high: 64_000 }, compactWindow: 200_000 }, { name: 'zai' }] });
    expect((await c.cmd({ type: 'cmd:profile.update', profile: 'nope', tasks: false }))).toMatchObject({ ok: false, code: 'UNKNOWN_PROFILE' });
    // сессия под аккаунтом yan: удалить нельзя, пока она есть
    const made = await c.cmd({ type: 'cmd:session.new', cwd: r.dir, profile: 'yan', model: 'claude-fake' });
    const sid = String((made['data'] as { sessionId: string }).sessionId);
    await until('фабрика', () => r.made.length === 1);
    // флаги записи на момент запуска: nativeAgents false (спрятаны), tasks снова true (вернул уровень 1) — список задач на месте
    expect(r.made[0]!.opts['disallowedTools']).toEqual(['Task', 'Agent']);
    expect(r.made[0]!.opts['allowedTools']).toEqual(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
    expect(r.made[0]!.opts['ultracodeKeyword']).toBe(false);
    expect(r.made[0]!.opts['outputTokens']).toBe(32_000); // усилие не задано — лимит default
    expect((await c.cmd({ type: 'cmd:profile.remove', profile: 'yan' }))).toMatchObject({ ok: false, code: 'PROFILE_IN_USE' });
    await until('сессия готова', () => hub.registry.summary(sid)?.state === 'idle');
    const del = await c.cmd({ type: 'cmd:session.delete', sessionId: sid });
    expect(del['ok'], JSON.stringify(del)).toBe(true);
    expect(await c.cmd({ type: 'cmd:profile.remove', profile: 'yan' })).toMatchObject({ ok: true, data: { removed: 'yan', folder: false } });
    expect(r.driver.features).toContain(ACCOUNTS_FEATURE);
    expect(await c.cmd({ type: 'cmd:profile.list' })).toMatchObject({ ok: true, data: { profiles: [{ name: 'zai', models: [] }] } });
    expect(await c.cmd({ type: 'cmd:profile.remove', profile: 'yan' })).toMatchObject({ ok: false, code: 'UNKNOWN_PROFILE' });
  });

  it('хост без сервиса аккаунтов: команды — UNSUPPORTED, возможность не объявляется', async () => {
    const r = await rig({ noAccounts: true });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    expect(r.driver.features).not.toContain(ACCOUNTS_FEATURE);
    expect(await c.cmd({ type: 'cmd:profile.add', name: 'x', template: 'zai', apiKey: 'k-1234567890' })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(await c.cmd({ type: 'cmd:profile.list' })).toMatchObject({ ok: true, data: { profiles: [] } });
  });
});

describe('launch применяет флаги профиля', () => {
  it('tasks/nativeAgents/ultracode/лимит по усилию/окно/модель по умолчанию; профиль со своим env не наследует ключ службы; без своей папки — оверлей общей settings.json файлом launchSettings', async () => {
    const r = await rig({
      registry: { profiles: [
        { name: 'strict', tasks: false, nativeAgents: false, ultracode: false, outputTokens: { default: 32_000, high: 128_000 }, compactWindow: 200_000, model: 'glm-default' },
        { name: 'plain', outputTokens: { high: 64_000 } },
        { name: 'gw' },
      ] },
      sharedSettings: { ANTHROPIC_BASE_URL: 'https://owner-gw.example', ANTHROPIC_AUTH_TOKEN: 'owner-token', ANTHROPIC_DEFAULT_OPUS_MODEL: 'owner-opus' },
    });
    r.store.writeEnv('gw', 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=zai-key\n');
    r.store.writeEnv('strict', 'ANTHROPIC_API_KEY=strict-key\n');
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const open = async (f: Record<string, unknown>): Promise<string> => {
      const before = r.made.length;
      const made = await c.cmd({ type: 'cmd:session.new', cwd: r.dir, permissionMode: 'default', ...f });
      expect(made['ok'], JSON.stringify(made)).toBe(true);
      await until('фабрика', () => r.made.length === before + 1);
      return String((made['data'] as { sessionId: string }).sessionId);
    };
    await open({ profile: 'strict', effort: 'low' });
    const strict = r.made.at(-1)!.opts;
    expect(strict['disallowedTools']).toEqual(['Task', 'Agent']);
    expect('allowedTools' in strict).toBe(false);
    expect(strict['ultracodeKeyword']).toBe(false);
    expect(strict['outputTokens']).toBe(32_000);
    expect(strict['window']).toBe(200_000);
    expect(strict['model']).toBe('glm-default'); // клиент модель не выбрал — модель записи
    expect(strict['env']).toEqual({ PATH: process.env['PATH'] ?? '', HOME: r.dir, ANTHROPIC_API_KEY: 'strict-key' }); // ключ и адрес службы не унаследованы — свой
    // оверлей: общая settings.json держит креды владельца — они гасятся (пустой строкой: у аккаунта их нет), файл — в data/launch по id сессии
    expect(strict['routingEnv']).toEqual({ ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_DEFAULT_OPUS_MODEL: '' });
    expect(strict['launchSettings']).toEqual({ dir: join(r.data, 'launch'), key: r.made.at(-1)!.seed.id });
    expect(existsSync(join(r.data, 'launch', `${r.made.at(-1)!.seed.id}.json`))).toBe(false); // файл пишет фабрика SDK, не launch
    // высокое усилие — лимит high; окно сессии важнее аккаунта; ultracode сессии при запрете аккаунта — выключен
    await open({ profile: 'strict', effort: 'xhigh', compactWindow: 300_000, ultracode: true, model: 'm' });
    expect(r.made.at(-1)!.opts).toMatchObject({ outputTokens: 128_000, window: 300_000, model: 'm', ultracodeKeyword: false });
    expect('ultracode' in r.made.at(-1)!.opts).toBe(false);
    // обычный профиль: инструменты задач на месте, нативные субагенты видны, только высокий лимит, окна нет;
    // env-файла нет — окружение хоста целиком (аккаунт службы), без оверлея
    await open({ profile: 'plain', effort: 'high' });
    const plain = r.made.at(-1)!.opts;
    expect(plain['allowedTools']).toEqual(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
    expect('disallowedTools' in plain).toBe(false);
    expect(plain['outputTokens']).toBeNull(); // задан только высокий — обычное усилие: «по умолчанию Claude Code» явно
    expect('window' in plain).toBe(false);
    expect('ultracodeKeyword' in plain).toBe(false);
    expect(plain['env']).toEqual(r.baseEnv);
    expect('routingEnv' in plain).toBe(false);
    // профиль-шлюз со своим env: адрес и токен свои, ключ службы не унаследован; оверлей — значения аккаунта
    await open({ profile: 'gw', ultracode: true });
    const gw = r.made.at(-1)!.opts;
    expect(gw['env']).toEqual({ PATH: process.env['PATH'] ?? '', HOME: r.dir, ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'zai-key' });
    expect(gw['routingEnv']).toEqual({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'zai-key', ANTHROPIC_DEFAULT_OPUS_MODEL: '' });
    expect('ultracode' in gw).toBe(false); // шлюзу ultracode нельзя — флаг сессии не сработал
    expect(gw['ultracodeKeyword']).toBe(false);
    // аккаунт службы: окружение хоста целиком (его ключ — его), без оверлея
    await open({});
    const base = r.made.at(-1)!.opts;
    expect(base['env']).toEqual(r.baseEnv);
    expect('routingEnv' in base).toBe(false);
    expect(base['allowedTools']).toEqual(['TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
  });

  it('возрождение по resume — с теми же флагами; смена усилия живой сессии — лимит ответа аккаунта по новому усилию (applyFlags)', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'lim', outputTokens: { default: 32_000, high: 128_000 } }] } });
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const made = await c.cmd({ type: 'cmd:session.new', cwd: r.dir, profile: 'lim', model: 'claude-fake', effort: 'low' });
    const sid = String((made['data'] as { sessionId: string }).sessionId);
    await until('фабрика', () => r.made.length === 1);
    expect(r.made[0]!.opts['outputTokens']).toBe(32_000);
    expect((await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid }))['ok']).toBe(true);
    expect((await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' }))['ok']).toBe(true);
    await until('dead', () => hub.registry.summary(sid)?.state === 'dead', 10_000);
    expect((await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'ещё' }))['ok']).toBe(true);
    await until('возрождение', () => r.made.length === 2);
    expect(r.made[1]!.resume).toBe(true);
    expect(r.made[1]!.opts['outputTokens']).toBe(32_000);
    // усилие на ходу — лимит по новому усилию (подставная фабрика видит applyFlagSettings)
    expect((await c.cmd({ type: 'cmd:session.settings', sessionId: sid, effort: 'xhigh' }))['ok']).toBe(true);
    await until('флаги', () => r.ios[1]!.flags.length > 0);
    expect(r.ios[1]!.flags.at(-1)).toMatchObject({ effortLevel: 'xhigh', ultracode: false, env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '128000' } });
  });
});

describe('вход в подписку через хаб', () => {
  it('login.start → ack { loginId, url } → event:profile.login (starting, waiting) клиенту → код со страницы → done, аккаунт в реестре и event:profiles; token.start/take; cancel', async () => {
    const r = await rig();
    const hub = await hubFor(r);
    const c = await client(hub.server.url);
    const start = await c.cmd({ type: 'cmd:profile.login.start', width: 1280, height: 800 });
    const d = start['data'] as { loginId: string; url: string; rbId: string };
    expect(d).toMatchObject({ url: URL_OK, rbId: 'rb1' });
    await until('waiting', () => loginEvents(c).some((e) => e['state'] === 'waiting'));
    expect(loginEvents(c).map((e) => e['state'])).toEqual(['starting', 'waiting']);
    expect(existsSync(join(r.data, 'accounts'))).toBe(true);
    // Anthropic перебросил на страницу с кодом — вкладка на сервере «увидела» адрес
    r.tabs[0]!.sub.send(JSON.stringify({ url: 'https://platform.claude.com/oauth/code/callback?code=goodcode&state=st1' }), 'state');
    await until('done', () => loginEvents(c).some((e) => e['state'] === 'done'));
    expect(loginEvents(c).at(-1)).toMatchObject({ loginId: d.loginId, state: 'done', profile: 'alex', email: 'alex@example.com', plan: 'Claude Max' });
    expect(r.tabs[0]!.closed).toBe(true);
    await until('event:profiles с alex', () => profilesEvents(c).some((f) => f.profiles.some((p) => p.name === 'alex' && p.auth?.loggedIn === true)));
    expect(JSON.parse(readFileSync(r.file, 'utf8')).profiles[0]).toMatchObject({ name: 'alex', displayName: 'alex@example.com' });
    expect(readFileSync(r.file, 'utf8')).not.toContain('oauth');
    // сессия под новым аккаунтом — своя папка Claude Code (CLAUDE_CONFIG_DIR из env-файла)
    expect((await c.cmd({ type: 'cmd:session.new', cwd: r.dir, profile: 'alex', model: 'claude-fake' }))['ok']).toBe(true);
    await until('фабрика', () => r.made.length === 1);
    // <данные>/accounts/acc-…/.claude — по частям пути (на Windows разделители — «\»)
    const cfgDir = String(r.made[0]!.opts['env']?.['CLAUDE_CONFIG_DIR']);
    expect(dirname(dirname(cfgDir))).toBe(join(r.data, 'accounts'));
    expect(basename(dirname(cfgDir))).toMatch(/^acc-[a-z0-9]+$/);
    expect(basename(cfgDir)).toBe('.claude');
    expect(r.made[0]!.opts['env']?.['ANTHROPIC_API_KEY']).toBeUndefined();
    // выпуск токена подписки: ссылка — окну, токен один раз
    const tok = await c.cmd({ type: 'cmd:profile.token.start' });
    const td = tok['data'] as { loginId: string; url: string };
    expect(td.url).toBe(URL_OK);
    expect(await c.cmd({ type: 'cmd:profile.token.take', loginId: td.loginId })).toMatchObject({ ok: false, code: 'NO_TOKEN' });
    expect(await c.cmd({ type: 'cmd:profile.login.code', loginId: td.loginId, code: 'goodcode#st1' })).toMatchObject({ ok: true, data: {} });
    await until('токен готов', () => loginEvents(c).some((e) => e['loginId'] === td.loginId && e['state'] === 'done'));
    expect(await c.cmd({ type: 'cmd:profile.token.take', loginId: td.loginId })).toMatchObject({ ok: true, data: { token: expect.stringMatching(/^sk-ant-oat-good-setup_/) } });
    expect(JSON.stringify(c.frames.filter((f) => f['type'] === 'event:profile.login'))).not.toContain('sk-ant-oat-good-setup');
    // отмена: новый аккаунт не создаётся
    const again = await c.cmd({ type: 'cmd:profile.login.start', width: 800, height: 600 });
    const loginId = String((again['data'] as { loginId: string }).loginId);
    expect(await c.cmd({ type: 'cmd:profile.login.cancel', loginId })).toMatchObject({ ok: true, data: {} });
    await until('cancelled', () => loginEvents(c).some((e) => e['loginId'] === loginId && e['state'] === 'cancelled'));
    expect(await c.cmd({ type: 'cmd:profile.login.code', loginId, code: 'goodcode#st1' })).toMatchObject({ ok: false, code: 'LOGIN_FAILED' });
    // аккаунт на ключе — вход не нужен; повторный вход в подписку существующего аккаунта — допустим (своя папка)
    expect((await c.cmd({ type: 'cmd:profile.add', name: 'zai', template: 'zai', apiKey: 'zai-secret-key-ABCD' }))['ok']).toBe(true);
    expect(await c.cmd({ type: 'cmd:profile.login.start', profile: 'zai', width: 800, height: 600 })).toMatchObject({ ok: false, code: 'LOGIN_NOT_NEEDED' });
    expect(await c.cmd({ type: 'cmd:profile.login.start', profile: 'nope', width: 800, height: 600 })).toMatchObject({ ok: false, code: 'UNKNOWN_PROFILE' });
    const relogin = await c.cmd({ type: 'cmd:profile.login.start', profile: 'alex', width: 800, height: 600 });
    expect(relogin['ok']).toBe(true);
    expect(await c.cmd({ type: 'cmd:profile.login.cancel', loginId: String((relogin['data'] as { loginId: string }).loginId) })).toMatchObject({ ok: true, data: {} });
    expect(readdirSync(join(r.data, 'accounts')).length).toBe(1);
  });
});

describe('profile.models на настоящем Claude Code (подставной шлюз)', () => {
  itRaw.skipIf(!hasCli || process.env['PERIMETER_SKIP_REAL_CLI'] === '1')('refresh → fetchSupportedModels с env профиля (шлюз) → список Claude Code у шлюза (только подменяемые слоты), modelsFrom claude-code, event:profiles', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'gw' }] } });
    const { startFakeGateway } = await import('../../supervisor/scripts/fake-gateway.js');
    const gw = await startFakeGateway();
    cleanups.push(() => gw.close());
    // настоящий CLI — во временном HOME, к шлюзу; слот sonnet подменён — он и останется в списке
    const env = { PATH: process.env['PATH'] ?? '', HOME: r.dir, CLAUDE_CONFIG_DIR: join(r.dir, 'probe', '.claude'), ANTHROPIC_BASE_URL: gw.url, ANTHROPIC_AUTH_TOKEN: 'fake', ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.4', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' };
    mkdirSync(join(r.dir, 'probe'), { recursive: true });
    // сервис с настоящим фетчером: пересобираем его на том же реестре (драйвер уже держит прежний — команды идут ему,
    // поэтому проверяем фетчер через сервис напрямую: тот же путь, что host-main)
    const svc = new ProfileService({
      store: r.store, envs: r.svc.envs, dataDir: r.data, sharedConfigDir: r.shared, baseEnv: env,
      modelsFetcher: async () => ({ models: await fetchSupportedModels({ env, cwd: r.dir }), from: 'claude-code' as const }),
    });
    const frames: HostBroadcastEvent[] = [];
    svc.attach({ sessions: () => [], halt: async () => undefined, setOutputTokens: async () => false, broadcast: (f) => frames.push(f) });
    const out = await svc.command({ type: 'cmd:profile.models', profile: 'gw', refresh: true }) as { profile: ProfileInfoFrame };
    expect(out.profile['modelsFrom']).toBe('claude-code');
    expect(out.profile['modelsSource']).toBe('auto');
    expect(out.profile['models']!.length).toBeGreaterThan(0);
    expect(out.profile['models']!.every((m) => !/^claude-/i.test(m.id))).toBe(true); // псевдонимы Claude у шлюза убраны
    expect(out.profile['models']!.some((m) => m.id === 'sonnet' && m.label === 'glm-5.4')).toBe(true);
    expect(frames.some((f) => f.type === 'event:profiles')).toBe(true);
    expect(JSON.parse(readFileSync(r.file, 'utf8')).profiles[0]).toMatchObject({ name: 'gw', modelsFrom: 'claude-code' });
    expect(resolveClaudeBin({}).length).toBeGreaterThan(0);
  }, 90_000);
});
