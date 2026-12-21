// Команды аккаунтов в сервисе хоста (ЭП-3): без сокетов — реестр и env-файлы во временной папке, вход и проверка токена —
// поддельный Claude Code (scripts/fake-claude.mjs), мост к драйверу — заглушка (сессии, остановка, лимит, кадры клиентам).
// Формы ответов и коды — беты (wss.ts): старое окно уровня 1 работает без переделок. На сокетах — profile-driver.spec.ts.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it as itRaw } from 'vitest';

// вход и проверка токена — поддельный Claude Code процессом, фоновые обновления моделей — таймеры: запас против медленного CI
const it = (name: string, fn: () => Promise<void> | void) => itRaw(name, fn, 15_000);
import type { HostBroadcastEvent, ProfileInfoFrame, SessionState, UsageInfo } from '@perimeter/protocol';
import { findOAuthToken, type LoginEvent } from './accounts.js';
import { ProfileEnvs, ProfileStore, parseEnvFile } from './profiles.js';
import { ProfileService } from './profileService.js';
import { Refusal } from './refusal.js';

type RbSubscriber = Parameters<NonNullable<import('./accounts.js').LoginDeps['openTab']>>[0]['subscriber'];

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake-claude.mjs');
const BIN = [process.execPath, FAKE];
const URL_OK = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&response_type=code'
  + '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&state=st1';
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
  dir: string; data: string; file: string; shared: string;
  svc: ProfileService; envs: ProfileEnvs; store: ProfileStore;
  frames: HostBroadcastEvent[];
  sessions: Array<{ id: string; profile?: string; state: SessionState; effort?: string }>;
  halted: string[]; limits: Array<[string, number | null]>;
  tabs: Array<{ url: string; sub: RbSubscriber; closed: boolean }>;
  logins: LoginEvent[];
  call: (f: Record<string, unknown>) => Promise<{ ok: boolean; data?: unknown; code?: string; message?: string }>;
  lastProfiles: () => ProfileInfoFrame[];
}
const mode = (p: string): number => statSync(p).mode & 0o777;

async function rig(o: { registry?: unknown; envs?: Record<string, string>; fetcher?: boolean; usage?: boolean } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'pm-svc-')); dirs.push(dir);
  const data = join(dir, 'data'); const shared = join(dir, 'shared');
  mkdirSync(data, { recursive: true }); mkdirSync(shared, { recursive: true });
  const file = join(data, 'profiles.json');
  if (o.registry !== undefined) writeFileSync(file, JSON.stringify(o.registry));
  for (const [name, text] of Object.entries(o.envs ?? {})) { mkdirSync(join(data, 'profiles'), { recursive: true }); writeFileSync(join(data, 'profiles', `${name}.env`), text); }
  const store = new ProfileStore({ registryFile: file });
  const envs = new ProfileEnvs({ registryFile: file, dir: store.dir });
  const frames: HostBroadcastEvent[] = [];
  const sessions: Rig['sessions'] = [];
  const halted: string[] = [];
  const limits: Array<[string, number | null]> = [];
  const tabs: Rig['tabs'] = [];
  const logins: LoginEvent[] = [];
  const svc = new ProfileService({
    store, envs, dataDir: data, sharedConfigDir: shared, baseEnv: { PATH: process.env['PATH'] ?? '', HOME: dir },
    login: {
      bin: BIN, backend: 'pipe',
      openTab: async (p) => { tabs.push({ url: p.url, sub: p.subscriber, closed: false }); return { rbId: `rb${tabs.length}` }; },
      closeTab: async (id) => { const t = tabs[Number(id.slice(2)) - 1]; if (t) t.closed = true; },
    },
    checkKey: async (p) => ({ ok: p.apiKey === 'good-key-123', ms: 5, ...(p.apiKey === 'good-key-123' ? {} : { status: 401, message: 'invalid x-api-key' }) }),
    checkToken: async (t) => ({ ok: t.startsWith('sk-ant-oat-good'), ms: 5 }),
    ...(o.fetcher !== false ? { modelsFetcher: async (name) => (name === 'gw'
      ? { models: [{ id: 'opus', label: 'Opus' }, { id: 'claude-fable-5-1', label: 'Fable' }, { id: 'glm-9' }], from: 'claude-code' as const }
      : { models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], from: 'provider' as const }) } : {}),
    ...(o.usage !== false ? { usageFetcher: async (name): Promise<UsageInfo | null> => (name === 'zai' ? { source: 'zai', windows: [{ id: 'zai:5h', label: '5 часов', pct: 3 }], at: Date.now() } : null) } : {}),
  });
  svc.attach({
    sessions: () => sessions,
    halt: async (id) => { halted.push(id); },
    setOutputTokens: async (id, n) => { limits.push([id, n]); return true; },
    broadcast: (f) => { frames.push(f); },
  });
  // ходы входа идут тоже в кадры (как в хосте) — через отдельный слушатель не нужно: emit идёт в send → мост
  cleanups.push(() => svc.loginManager.stopAll());
  const call: Rig['call'] = async (f) => {
    try { const data = await svc.command(f); return { ok: true, data }; }
    catch (e) { if (e instanceof Refusal) return { ok: false, code: e.code, message: e.message }; throw e; }
  };
  const r: Rig = { dir, data, file, shared, svc, envs, store, frames, sessions, halted, limits, tabs, logins, call, lastProfiles: () => (frames.filter((f) => f.type === 'event:profiles').at(-1) as Extract<HostBroadcastEvent, { type: 'event:profiles' }>).profiles };
  return r;
}
const info = (r: Rig, name: string): ProfileInfoFrame | undefined => r.svc.info(name);

describe('cmd:profile.add — аккаунт на ключе по шаблону', () => {
  it('z.ai: запись в реестре без секрета, env-файл 0600 с адресом и токеном; клиенту — profileInfo с keyHint, ultracode false, модели ручные; всем event:profiles; занятое имя — PROFILE_EXISTS', async () => {
    const r = await rig();
    const res = await r.call({ type: 'cmd:profile.add', name: 'zai', template: 'zai', apiKey: 'zai-secret-key-ABCD' });
    expect(res.ok).toBe(true);
    const p = (res as { data: { profile: ProfileInfoFrame } }).data.profile;
    expect(p).toMatchObject({ name: 'zai', model: 'glm-5.3', ultracode: false, nativeAgents: false, delegate: true, tasks: true, modelsSource: 'manual', keyHint: '…ABCD', keyEditable: true, gatewayHost: 'api.z.ai', usageSource: 'zai', usage: true, effortFallback: true, compact: {} });
    expect(p['auth']).toBeUndefined();
    const raw = readFileSync(r.file, 'utf8');
    expect(raw).not.toContain('zai-secret-key');
    // список моделей (шаблон без своих моделей) — в фоне у провайдера: придёт в запись и всем event:profiles
    await waitFor(() => info(r, 'zai')?.modelsFrom === 'provider');
    expect(JSON.parse(raw)).toEqual({ profiles: [{ name: 'zai', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', ultracode: false, models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], modelsAt: expect.any(Number), modelsFrom: 'provider' }] });
    expect(info(r, 'zai')?.modelsSource).toBe('auto');
    const envFile = r.store.envFile('zai');
    expect(mode(envFile)).toBe(0o600);
    expect(parseEnvFile(readFileSync(envFile, 'utf8'))).toEqual({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'zai-secret-key-ABCD' });
    expect(r.lastProfiles().map((x) => x.name)).toEqual(['zai']);
    expect(JSON.stringify(r.frames)).not.toContain('zai-secret-key');
    expect((await r.call({ type: 'cmd:profile.add', name: 'zai', template: 'zai', apiKey: 'zai-other-key-0000' })).code).toBe('PROFILE_EXISTS');
    // профиль сразу виден запуску: env читается, флаги — из записи
    expect(r.envs.envFor('zai')?.['ANTHROPIC_AUTH_TOKEN']).toBe('zai-secret-key-ABCD');
    expect(r.envs.ultracodeAllowed('zai')).toBe(false);
  });

  it('anthropic: x-api-key, без адреса, ultracode есть; custom без адреса — PROFILE_ADD_FAILED; свои модели — ручной список; claude-token — своя папка accounts/tok-* и auth после проверки', async () => {
    const r = await rig();
    const an = await r.call({ type: 'cmd:profile.add', name: 'an', displayName: 'Ян', template: 'anthropic', apiKey: 'sk-ant-1234567890', models: [{ id: 'claude-opus-5-5' }] });
    expect((an as { data: { profile: ProfileInfoFrame } }).data.profile).toMatchObject({ name: 'an', displayName: 'Ян', ultracode: true, nativeAgents: true, models: [{ id: 'claude-opus-5-5' }], keyHint: '…7890', keyEditable: true });
    expect(parseEnvFile(readFileSync(r.store.envFile('an'), 'utf8'))).toEqual({ ANTHROPIC_API_KEY: 'sk-ant-1234567890' });
    expect((await r.call({ type: 'cmd:profile.add', name: 'gw', template: 'custom', apiKey: 'k-1234567890' })).code).toBe('PROFILE_ADD_FAILED');
    expect(r.envs.list()).toEqual(['an']);
    const tok = await r.call({ type: 'cmd:profile.add', name: 'tok', template: 'claude-token', apiKey: 'sk-ant-oat-good-1234WXYZ' });
    const tp = (tok as { data: { profile: ProfileInfoFrame } }).data.profile;
    expect(tp).toMatchObject({ name: 'tok', ultracode: true, keyHint: '…WXYZ', modelsSource: 'manual' });
    const env = parseEnvFile(readFileSync(r.store.envFile('tok'), 'utf8'));
    expect(env['CLAUDE_CODE_OAUTH_TOKEN']).toBe('sk-ant-oat-good-1234WXYZ');
    expect(env['CLAUDE_CONFIG_DIR']?.replace(/\\/g, '/')).toMatch(/\/accounts\/tok-[a-z0-9]+\/\.claude$/);
    expect(existsSync(join(env['CLAUDE_CONFIG_DIR']!, 'plugins'))).toBe(false); // в общей папке службы нет общего — симлинков нет
    // auth status поддельного Claude Code: токен → вошёл; придёт event:profiles с auth
    await waitFor(() => info(r, 'tok')?.['auth']?.loggedIn === true);
    expect(JSON.stringify(r.frames)).not.toContain('sk-ant-oat-good-1234WXYZ');
  });
});

describe('cmd:profile.update', () => {
  it('флаги и поля — в запись (Environment: tasks/nativeAgents/ultracode/delegate/compactWindow/model/displayName), чужие поля целы; ответ — profileInfo; event:profiles; неизвестный — UNKNOWN_PROFILE', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'zai', displayName: 'z', note: 'чужое' }] }, envs: { zai: 'ANTHROPIC_AUTH_TOKEN=k\n' } });
    const res = await r.call({ type: 'cmd:profile.update', profile: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', tasks: false, nativeAgents: true, ultracode: true, delegate: false, compactWindow: 150_000, maxOutput: 32_000, maxOutputHigh: 64_000 });
    expect(res.ok).toBe(true);
    expect((res as { data: { profile: ProfileInfoFrame } }).data.profile).toMatchObject({ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', tasks: false, nativeAgents: true, ultracode: true, delegate: false, compactWindow: 150_000, maxOutput: 32_000, maxOutputHigh: 64_000 });
    expect(JSON.parse(readFileSync(r.file, 'utf8'))).toEqual({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', note: 'чужое', tasks: false, nativeAgents: true, ultracode: true, delegate: false, compactWindow: 150_000, outputTokens: { default: 32_000, high: 64_000 } }] });
    expect(r.envs.delegateAllowed('zai')).toBe(false);
    expect(r.envs.tasksAllowed('zai')).toBe(false);
    expect(r.envs.outputTokens('zai', 'xhigh')).toBe(64_000);
    expect((await r.call({ type: 'cmd:profile.update', profile: 'nope', tasks: false })).code).toBe('UNKNOWN_PROFILE');
    // null убирает: модель и окно
    const res2 = await r.call({ type: 'cmd:profile.update', profile: 'zai', model: null, compactWindow: null, maxOutput: null });
    expect((res2 as { data: { profile: ProfileInfoFrame } }).data.profile).toMatchObject({ name: 'zai', tasks: false });
    expect((res2 as { data: { profile: ProfileInfoFrame } }).data.profile['model']).toBeUndefined();
    expect(r.envs.compactWindowOf('zai')).toBeUndefined();
  });

  it('новый ключ — заменой env-файла (остальное в файле цело): спокойные сессии аккаунта остановлены (restarted), занятые — счёт; лимит ответа — живым сессиям сразу', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'zai' }, { name: 'an' }] }, envs: { zai: 'ANTHROPIC_AUTH_TOKEN=old-key-123456\nCLAUDE_CONFIG_DIR=/tmp/z\n', an: 'CLAUDE_CONFIG_DIR=/tmp/an\n' } });
    r.sessions.push({ id: 's1', profile: 'zai', state: 'idle', effort: 'high' }, { id: 's2', profile: 'zai', state: 'working', effort: 'xhigh' }, { id: 's3', profile: 'an', state: 'idle' });
    const res = await r.call({ type: 'cmd:profile.update', profile: 'zai', apiKey: 'new-api-key-7890' });
    expect((res as { data: Record<string, unknown> }).data).toMatchObject({ restarted: 1, busy: 1 });
    expect((res as { data: { profile: ProfileInfoFrame } }).data.profile['keyHint']).toBe('…7890');
    expect(r.halted).toEqual(['s1']);
    expect(parseEnvFile(readFileSync(r.store.envFile('zai'), 'utf8'))).toEqual({ ANTHROPIC_AUTH_TOKEN: 'new-api-key-7890', CLAUDE_CONFIG_DIR: '/tmp/z' });
    expect(JSON.stringify(r.frames)).not.toContain('new-api-key-7890');
    // подписка без ключа — ключ не нужен
    expect((await r.call({ type: 'cmd:profile.update', profile: 'an', apiKey: 'x-1234567890' })).code).toBe('PROFILE_UPDATE_FAILED');
    // лимит ответа — идущим сессиям аккаунта по их усилию
    await r.call({ type: 'cmd:profile.update', profile: 'zai', maxOutput: 32_000, maxOutputHigh: 128_000 });
    expect(r.limits).toEqual([['s1', 32_000], ['s2', 128_000]]);
  });
});

describe('cmd:profile.remove', () => {
  it('с сессиями — PROFILE_IN_USE (число с правильным падежом); без сессий — запись и env уходят, папка из accounts/ убирается (folder), чужая папка — остаётся; повторно — UNKNOWN_PROFILE', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'zai' }, { name: 'sub' }, { name: 'own' }] }, envs: { zai: 'ANTHROPIC_AUTH_TOKEN=k\n', sub: 'CLAUDE_CONFIG_DIR=/tmp/sub-dir/.claude\n' } });
    r.sessions.push({ id: 's1', profile: 'zai', state: 'idle' }, { id: 's2', profile: 'zai', state: 'dead' }, { id: 's3', profile: 'sub', state: 'idle' });
    const inUse = await r.call({ type: 'cmd:profile.remove', profile: 'zai' });
    expect(inUse.code).toBe('PROFILE_IN_USE');
    expect(inUse.message).toMatch(/у аккаунта ещё 2 сессии/);
    expect(r.envs.list()).toEqual(['zai', 'sub', 'own']);
    r.sessions.splice(0);
    const gone = await r.call({ type: 'cmd:profile.remove', profile: 'zai' });
    expect(gone).toEqual({ ok: true, data: { removed: 'zai', folder: false } });
    expect(existsSync(r.store.envFile('zai'))).toBe(false);
    expect(r.envs.list()).toEqual(['sub', 'own']);
    expect((await r.call({ type: 'cmd:profile.remove', profile: 'zai' })).code).toBe('UNKNOWN_PROFILE');
    expect(info(r, 'zai')).toBeUndefined();
  });

  it('папка аккаунта внутри data/accounts (вход в подписку) убирается вместе с аккаунтом; папка вне accounts — не трогается', async () => {
    const r = await rig();
    const acc = join(r.data, 'accounts', 'acc-abc', '.claude');
    mkdirSync(acc, { recursive: true });
    writeFileSync(join(acc, '.credentials.json'), '{}');
    const outside = join(r.dir, 'outside', '.claude');
    mkdirSync(outside, { recursive: true });
    r.store.create({ name: 'sub' }, `CLAUDE_CONFIG_DIR=${acc}\n`);
    r.store.create({ name: 'ext' }, `CLAUDE_CONFIG_DIR=${outside}\n`);
    r.sessions.length = 0;
    expect(await r.call({ type: 'cmd:profile.remove', profile: 'sub' })).toEqual({ ok: true, data: { removed: 'sub', folder: true } });
    expect(existsSync(acc)).toBe(false);
    expect(await r.call({ type: 'cmd:profile.remove', profile: 'ext' })).toEqual({ ok: true, data: { removed: 'ext', folder: false } });
    expect(existsSync(outside)).toBe(true);
  });
});

describe('cmd:profile.check', () => {
  it('черновик по шаблону, существующий аккаунт (ключ из env-файла), токен подписки — через Claude Code; NO_KEY / NO_URL / UNKNOWN_PROFILE', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'zai', model: 'glm-5.3' }, { name: 'sub' }] }, envs: { zai: 'ANTHROPIC_AUTH_TOKEN=bad-key-12345\nANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\n' } });
    expect(await r.call({ type: 'cmd:profile.check', template: 'anthropic', apiKey: 'good-key-123' })).toEqual({ ok: true, data: { ok: true, ms: 5 } });
    expect(await r.call({ type: 'cmd:profile.check', template: 'zai', apiKey: 'bad-key-12345' })).toEqual({ ok: true, data: { ok: false, ms: 5, status: 401, message: 'invalid x-api-key' } });
    expect(await r.call({ type: 'cmd:profile.check', profile: 'zai' })).toMatchObject({ ok: true, data: { ok: false, status: 401 } });
    expect((await r.call({ type: 'cmd:profile.check', profile: 'sub' })).code).toBe('NO_KEY');
    expect((await r.call({ type: 'cmd:profile.check', profile: 'nope' })).code).toBe('UNKNOWN_PROFILE');
    expect((await r.call({ type: 'cmd:profile.check', template: 'custom', apiKey: 'good-key-123' })).code).toBe('NO_URL');
    expect((await r.call({ type: 'cmd:profile.check', template: 'claude-token' })).code).toBe('NO_KEY');
    expect(await r.call({ type: 'cmd:profile.check', template: 'claude-token', apiKey: 'sk-ant-oat-good-1' })).toMatchObject({ ok: true, data: { ok: true } });
    r.store.create({ name: 'tok' }, 'CLAUDE_CODE_OAUTH_TOKEN=sk-ant-oat-good-2\n');
    expect(await r.call({ type: 'cmd:profile.check', profile: 'tok' })).toMatchObject({ ok: true, data: { ok: true } });
  });
});

describe('вход в подписку: login.start / code / cancel', () => {
  it('новый аккаунт: папка accounts/acc-*, waiting со ссылкой (без вкладки — rbError, когда браузера нет), код со страницы → done, запись с почтой и env CLAUDE_CONFIG_DIR; токен в кадрах нет', async () => {
    const r = await rig();
    const res = await r.call({ type: 'cmd:profile.login.start', width: 1280, height: 800 });
    const d = res as { data: { loginId: string; url: string; rbId: string } };
    expect(d.data).toMatchObject({ url: URL_OK, rbId: 'rb1' });
    const loginId = d.data.loginId;
    const ev = () => r.frames.filter((f): f is Extract<HostBroadcastEvent, { type: 'event:profile.login' }> => f.type === 'event:profile.login');
    expect(ev().map((e) => e.state)).toEqual(['starting', 'waiting']);
    r.tabs[0]!.sub.send(JSON.stringify({ url: 'https://platform.claude.com/oauth/code/callback?code=goodcode&state=st1' }), 'state');
    await waitFor(() => ev().some((e) => e.state === 'done'));
    expect(ev().at(-1)).toMatchObject({ loginId, state: 'done', profile: 'alex', email: 'alex@example.com', plan: 'Claude Max' });
    expect(r.tabs[0]!.closed).toBe(true);
    // запись — без секрета (папка входа — в env-файле); список моделей — в фоне у источника (modelsFrom появится)
    await waitFor(() => info(r, 'alex')?.modelsFrom !== undefined);
    expect(JSON.parse(readFileSync(r.file, 'utf8')).profiles[0]).toMatchObject({ name: 'alex', displayName: 'alex@example.com', description: 'подписка Claude Max', modelsAt: expect.any(Number) });
    const env = parseEnvFile(readFileSync(r.store.envFile('alex'), 'utf8'));
    expect(env['CLAUDE_CONFIG_DIR']?.replace(/\\/g, '/')).toMatch(/\/accounts\/acc-[a-z0-9]+\/\.claude$/);
    expect(existsSync(join(env['CLAUDE_CONFIG_DIR']!, '.credentials.json'))).toBe(true);
    expect(info(r, 'alex')).toMatchObject({ displayName: 'alex@example.com', keyEditable: false, usageSource: 'claude', auth: { loggedIn: true, email: 'alex@example.com', plan: 'Claude Max' } });
    expect(info(r, 'alex')!['keyHint']).toBeUndefined();
  });

  it('код руками; отмена до кода — папка убирается, аккаунт не создан; браузера нет — waiting с rbError; занятое имя — PROFILE_EXISTS; по ключу — LOGIN_NOT_NEEDED; неизвестный — UNKNOWN_PROFILE', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'zai' }, { name: 'yan' }] }, envs: { zai: 'ANTHROPIC_AUTH_TOKEN=k\n', yan: 'CLAUDE_CONFIG_DIR=/tmp/yan\n' } });
    expect((await r.call({ type: 'cmd:profile.login.start', profile: 'zai', width: 800, height: 600 })).code).toBe('LOGIN_NOT_NEEDED');
    expect((await r.call({ type: 'cmd:profile.login.start', profile: 'nope', width: 800, height: 600 })).code).toBe('UNKNOWN_PROFILE');
    expect((await r.call({ type: 'cmd:profile.login.start', name: 'zai', width: 800, height: 600 })).code).toBe('PROFILE_EXISTS');
    const res = await r.call({ type: 'cmd:profile.login.start', name: 'alex', width: 800, height: 600 }) as { data: { loginId: string } };
    const ev = () => r.frames.filter((f): f is Extract<HostBroadcastEvent, { type: 'event:profile.login' }> => f.type === 'event:profile.login');
    expect(await r.call({ type: 'cmd:profile.login.cancel', loginId: res.data.loginId })).toEqual({ ok: true, data: {} });
    expect(ev().at(-1)!.state).toBe('cancelled');
    expect(r.envs.list()).toEqual(['zai', 'yan']);
    expect(readdirSync(join(r.data, 'accounts'))).toEqual([]); // папка входа убрана, корень accounts/ пуст
    // код руками верный — вход в общую папку профиля yan (своя CLAUDE_CONFIG_DIR)
    const again = await r.call({ type: 'cmd:profile.login.start', profile: 'yan', width: 800, height: 600 }) as { data: { loginId: string; rbId: string } };
    expect(await r.call({ type: 'cmd:profile.login.code', loginId: again.data.loginId, code: 'bad#st1' })).toEqual({ ok: true, data: {} });
    await waitFor(() => ev().some((e) => e.loginId === again.data.loginId && e.state === 'failed'));
    expect(ev().at(-1)!.error).toMatch(/код не подошёл/);
    expect(r.envs.list()).toEqual(['zai', 'yan']); // существующий аккаунт не пересоздаётся
    expect((await r.call({ type: 'cmd:profile.login.code', loginId: again.data.loginId, code: 'goodcode#st1' })).code).toBe('LOGIN_FAILED');
    expect(await r.call({ type: 'cmd:profile.login.cancel', loginId: 'нет' })).toEqual({ ok: true, data: {} });
  });

  it('вход в существующий профиль без своей папки — в общую папку службы; после входа — auth в сведениях', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'yan' }] } });
    const res = await r.call({ type: 'cmd:profile.login.start', profile: 'yan', width: 800, height: 600 }) as { data: { loginId: string } };
    expect(r.svc.configDir('yan')).toBe(r.shared);
    const ev = () => r.frames.filter((f): f is Extract<HostBroadcastEvent, { type: 'event:profile.login' }> => f.type === 'event:profile.login');
    await waitFor(() => ev().some((e) => e.state === 'waiting'));
    await r.call({ type: 'cmd:profile.login.code', loginId: res.data.loginId, code: 'goodcode#st1' });
    await waitFor(() => ev().some((e) => e.loginId === res.data.loginId && e.state === 'done'));
    expect(ev().at(-1)).toMatchObject({ profile: 'yan', email: 'alex@example.com' });
    expect(existsSync(join(r.shared, '.credentials.json'))).toBe(true);
    expect(info(r, 'yan')?.['auth']).toEqual({ loggedIn: true, email: 'alex@example.com', plan: 'Claude Max' });
  });
});

describe('выпуск токена подписки: token.start / token.take', () => {
  it('ссылка без вкладки, токен забирается один раз после кода, в событиях токена нет; до выпуска — NO_TOKEN', async () => {
    const r = await rig();
    const res = await r.call({ type: 'cmd:profile.token.start' }) as { data: { loginId: string; url: string } };
    expect(res.data.url).toBe(URL_OK);
    expect(r.tabs).toHaveLength(0);
    expect((await r.call({ type: 'cmd:profile.token.take', loginId: res.data.loginId })).code).toBe('NO_TOKEN');
    await r.call({ type: 'cmd:profile.login.code', loginId: res.data.loginId, code: 'goodcode#st1' });
    const ev = () => r.frames.filter((f): f is Extract<HostBroadcastEvent, { type: 'event:profile.login' }> => f.type === 'event:profile.login');
    await waitFor(() => ev().some((e) => e.loginId === res.data.loginId && e.state === 'done'));
    expect(await r.call({ type: 'cmd:profile.token.take', loginId: res.data.loginId })).toEqual({ ok: true, data: { token: 'sk-ant-oat-good-setup_0123456789abcdefghijklmnopqrstuvwxyz-AAAA' } });
    expect((await r.call({ type: 'cmd:profile.token.take', loginId: res.data.loginId })).code).toBe('NO_TOKEN');
    expect(JSON.stringify(r.frames)).not.toContain('sk-ant-oat-good-setup');
    expect(findOAuthToken('мимо')).toBeNull();
  });
});

describe('cmd:profile.models', () => {
  it('без refresh — запись как есть; refresh — у провайдера / у Claude Code (шлюзу — только подменяемые слоты) → в реестр с modelsFrom, event:profiles; отказ — MODELS_FAILED; неизвестный — UNKNOWN_PROFILE; без фетчера — MODELS_FAILED', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'an', models: [{ id: 'claude-opus-5-5' }] }, { name: 'gw' }] }, envs: { gw: 'ANTHROPIC_BASE_URL=https://gw.example\nANTHROPIC_AUTH_TOKEN=k\nANTHROPIC_DEFAULT_OPUS_MODEL=glm-5.3\n' } });
    expect(await r.call({ type: 'cmd:profile.models', profile: 'an' })).toMatchObject({ ok: true, data: { profile: { models: [{ id: 'claude-opus-5-5' }], modelsSource: 'manual' } } });
    expect((await r.call({ type: 'cmd:profile.models', profile: 'nope' })).code).toBe('UNKNOWN_PROFILE');
    const an = await r.call({ type: 'cmd:profile.models', profile: 'an', refresh: true }) as { data: { profile: ProfileInfoFrame } };
    expect(an.data.profile).toMatchObject({ models: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }], modelsSource: 'auto', modelsFrom: 'provider', modelsAt: expect.any(Number) });
    const gw = await r.call({ type: 'cmd:profile.models', profile: 'gw', refresh: true }) as { data: { profile: ProfileInfoFrame } };
    expect(gw.data.profile).toMatchObject({ models: [{ id: 'opus', label: 'glm-5.3', description: 'вместо Opus' }, { id: 'glm-9' }], modelsFrom: 'claude-code' });
    expect(JSON.parse(readFileSync(r.file, 'utf8')).profiles.map((p: { name: string; modelsFrom?: string }) => [p.name, p.modelsFrom])).toEqual([['an', 'provider'], ['gw', 'claude-code']]);
    expect(info(r, 'gw')?.['models']).toHaveLength(2);
    const no = await rig({ registry: { profiles: [{ name: 'an' }] }, fetcher: false });
    expect((await no.call({ type: 'cmd:profile.models', profile: 'an', refresh: true })).code).toBe('MODELS_FAILED');
    expect(await no.call({ type: 'cmd:profile.models', profile: 'an' })).toMatchObject({ ok: true, data: { profile: { name: 'an' } } });
  });
});

describe('cmd:profile.usage', () => {
  it('z.ai — квота по ключу через фетчер и event:usage; ключ API — лимитов нет (null с пояснением); подписка без /usage — «после первого хода», повторно без похода, refresh — снова спрашиваем', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'zai' }, { name: 'api' }, { name: 'sub' }] }, envs: {
      zai: 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=k\n',
      api: 'ANTHROPIC_API_KEY=sk-ant\n',
      sub: 'CLAUDE_CONFIG_DIR=/tmp/sub\n',
    } });
    expect((await r.call({ type: 'cmd:profile.usage', profile: 'zai', refresh: true })).data).toMatchObject({ usage: { source: 'zai', windows: [{ pct: 3 }] } });
    expect(r.frames.filter((f) => f.type === 'event:usage')).toHaveLength(1);
    expect(await r.call({ type: 'cmd:profile.usage', profile: 'api' })).toEqual({ ok: true, data: { usage: null, note: 'у этого аккаунта нет лимитов подписки (ключ API или шлюз без квоты)' } });
    const s1 = await r.call({ type: 'cmd:profile.usage', profile: 'sub' });
    expect((s1 as { data: { usage: null; note: string } }).data).toMatchObject({ usage: null, note: expect.stringMatching(/после первого хода/) });
    const s2 = await r.call({ type: 'cmd:profile.usage', profile: 'sub' });
    expect((s2 as { data: { note: string } }).data.note).toMatch(/после первого хода/);
    await r.call({ type: 'cmd:profile.usage', profile: 'sub', refresh: true });
    expect((await r.call({ type: 'cmd:profile.usage', profile: 'nope' })).code).toBe('UNKNOWN_PROFILE');
    // лимиты из ответа API в сессии — сразу всем и без похода к источнику
    r.svc.onRateLimit('sub', { unifiedWindows: { five_hour: { utilization: 0.5, resetsAt: 10 } } });
    expect(r.frames.filter((f) => f.type === 'event:usage').at(-1)).toMatchObject({ profile: 'sub', usage: { windows: [{ id: 'five_hour', pct: 50 }] } });
    expect(await r.call({ type: 'cmd:profile.usage', profile: 'sub' })).toMatchObject({ ok: true, data: { usage: { windows: [{ id: 'five_hour', pct: 50 }] } } });
    expect(r.svc.onRateLimit('sub', 'мимо')).toBeUndefined();
  });

  it('свежие лимиты (минуты) — без похода к источнику; без фетчера — z.ai «не ответил»', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'zai' }] }, envs: { zai: 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=k\n' } });
    await r.call({ type: 'cmd:profile.usage', profile: 'zai', refresh: true });
    expect(await r.call({ type: 'cmd:profile.usage', profile: 'zai' })).toMatchObject({ ok: true, data: { usage: { windows: [{ pct: 3 }] } } });
    const no = await rig({ registry: { profiles: [{ name: 'zai' }] }, envs: { zai: 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=k\n' }, usage: false });
    expect(await no.call({ type: 'cmd:profile.usage', profile: 'zai', refresh: true })).toMatchObject({ ok: true, data: { usage: null, note: expect.stringMatching(/z\.ai не ответил/) } });
  });
});

describe('сведения профиля (info) и вход подписок', () => {
  it('умолчания: delegate да, tasks да, nativeAgents/ultracode — Claude да, шлюзу нет; auth — только у подписок (после refreshAuth); неизвестный — undefined', async () => {
    const r = await rig({ registry: { profiles: [{ name: 'claude' }, { name: 'gw', nativeAgents: true }] }, envs: { gw: 'ANTHROPIC_BASE_URL=https://gw.example\nANTHROPIC_AUTH_TOKEN=k\n', claude: 'CLAUDE_CONFIG_DIR=/tmp/none\n' } });
    expect(info(r, 'claude')).toMatchObject({ delegate: true, tasks: true, nativeAgents: true, ultracode: true, keyEditable: false, usageSource: 'claude', modelsSource: 'manual' });
    expect(info(r, 'gw')).toMatchObject({ nativeAgents: true, ultracode: false, keyHint: '…' });
    expect(info(r, 'gw')?.usageSource).toBeUndefined();
    expect(r.svc.info('nope')).toBeUndefined();
    await r.svc.refreshAuth();
    expect(info(r, 'claude')?.['auth']).toEqual({ loggedIn: false });
    expect(info(r, 'gw')?.['auth']).toBeUndefined();
    expect(r.svc.infos().map((p) => p.name)).toEqual(['claude', 'gw']);
  });
});
