// Аккаунты из окна (копия беты accounts.spec.ts, адаптирована к хосту движков): разбор вывода/адресов, папка аккаунта,
// вход на поддельном Claude Code (scripts/fake-claude.mjs), проверка ключа и токена подписки. Команды через хост и хаб —
// profile-service.spec.ts и profile-driver.spec.ts.
import { existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LoginManager, accountsRoot, checkKey, checkToken, extractCallbackCode, findLoginUrl, findOAuthToken, parseAuthStatus, prepareAccountDir,
  removeAccountDirIfUnused, resolveClaudeBin, splitCmd, stripAnsi, loginEnv,
} from './accounts.js';
import { ACCOUNT_CRED_ENV, ProfileEnvs, withoutCreds } from './profiles.js';
import { accountLaunchEnv } from './tasks.js';
import type { RbSubscriber } from './panels/rbrowser.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'fake-claude.mjs');
const BIN = [process.execPath, FAKE];
const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'cc-acc-')); dirs.push(d); return d; };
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

// та же ссылка, что печатает scripts/fake-claude.mjs
const URL_OK = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&response_type=code'
  + '&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&scope=user%3Ainference&state=st1';

describe('токен из вывода setup-token', () => {
  const TOK = 'sk-ant-oat01-abcDEF_123-xyz7890abcdefghij_KLMNOP-qrstuvAA';
  const OUT = `\x1b[32m✓ Long-lived authentication token created successfully!\x1b[39m\r\n\r\nYour OAuth token (valid for 1 year):\r\n\r\n\x1b[33m${TOK}\x1b[39m\r\n\r\n\x1b[2mStore this token securely. You won't be able to see it again.\x1b[22m\r\n`;
  it('ищется среди кодов терминала; пока пояснения под ним нет — не берём (мог дойти не целиком)', () => {
    expect(findOAuthToken(OUT)).toBe(TOK);
    expect(findOAuthToken('Paste code here if prompted >')).toBeNull();
    expect(findOAuthToken(OUT.slice(0, OUT.indexOf(TOK) + 30))).toBeNull();
    expect(findOAuthToken(OUT.slice(0, OUT.indexOf('Store')))).toBeNull();
  });
  it('перенос строки терминала внутри токена склеивается; хвост перерисовки отрезается', () => {
    expect(findOAuthToken(OUT.replace(TOK, `${TOK.slice(0, 40)}\r\n${TOK.slice(40)}`))).toBe(TOK);
    expect(findOAuthToken(OUT.replace(`${TOK}\x1b[39m`, `${TOK}\x1b[39m\x1b[12;1H\x1b(B   ~~~`))).toBe(TOK);
  });
});

describe('окружение входа', () => {
  it('браузер Claude Code не открывает ни на сервере, ни на своём компьютере: BROWSER — пустая команда, ссылку открывает пульт кнопкой; креды службы убраны', () => {
    const env = loginEnv('/tmp/acct', { PATH: '/usr/bin', BROWSER: '/usr/bin/firefox', ANTHROPIC_AUTH_TOKEN: 'x', ANTHROPIC_API_KEY: 'svc' });
    expect(env['BROWSER']).toBe(process.platform === 'win32' ? 'cmd /c rem' : 'true');
    expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(env['CLAUDE_CONFIG_DIR']).toBe('/tmp/acct');
    expect(loginEnv(undefined, { PATH: '/usr/bin', CLAUDE_CONFIG_DIR: '/svc' })['CLAUDE_CONFIG_DIR']).toBeUndefined();
    // тот же список кредов — и в изоляции запуска сессии (без него CLI клал бы в запрос оба заголовка — урок 07.12)
    expect(withoutCreds({ PATH: '/usr/bin', ANTHROPIC_API_KEY: 'svc', ANTHROPIC_BASE_URL: 'u' })).toEqual({ PATH: '/usr/bin' });
    for (const k of ACCOUNT_CRED_ENV) expect(env[k]).toBeUndefined();
  });
});

describe('разбор вывода и адресов', () => {
  it('ссылка входа из вывода с OSC 8, \\r и цветом', () => {
    const out = `\x1b[1mOpening browser…\x1b[0m\r\nIf the browser didn't open, visit: \x1b]8;;${URL_OK}\x07${URL_OK}\x1b]8;;\x07\r\nPaste code here if prompted > `;
    expect(findLoginUrl(out)).toBe(URL_OK);
    expect(stripAnsi('\x1b]8;;http://x\x07a\x1b]8;;\x07\x1b[31mb\x1b[0m\r')).toBe('ab');
    expect(findLoginUrl('ничего нет')).toBeNull();
  });

  it('код со страницы-ответа: code#state, только наши адреса', () => {
    expect(extractCallbackCode('https://platform.claude.com/oauth/code/callback?code=abc&state=st1')).toBe('abc#st1');
    expect(extractCallbackCode('https://console.anthropic.com/oauth/code/callback?code=abc')).toBe('abc');
    expect(extractCallbackCode('https://evil.example.com/oauth/code/callback?code=abc&state=s')).toBeNull();
    expect(extractCallbackCode('http://platform.claude.com/oauth/code/callback?code=abc')).toBeNull();
    expect(extractCallbackCode('https://claude.ai/oauth/authorize?code=true')).toBeNull();
    expect(extractCallbackCode('https://platform.claude.com/oauth/code/callback')).toBeNull();
    expect(extractCallbackCode('не адрес')).toBeNull();
  });

  it('auth status: вошёл/нет, почта и тариф из разных полей', () => {
    expect(parseAuthStatus('{"loggedIn":true,"email":"a@b.c","subscriptionType":"max"}')).toEqual({ loggedIn: true, email: 'a@b.c', plan: 'Claude Max' });
    expect(parseAuthStatus('{"loggedIn":false,"authMethod":"none"}')).toEqual({ loggedIn: false });
    expect(parseAuthStatus('{"loggedIn":true,"oauthAccount":{"emailAddress":"x@y.z","subscriptionType":"pro"}}')).toEqual({ loggedIn: true, email: 'x@y.z', plan: 'Claude Pro' });
    expect(parseAuthStatus('не json')).toEqual({ loggedIn: false });
  });

  it('команда из переменной: кавычки для путей с пробелами; бинарь — PERIMETER_CLAUDE_BIN иначе платформенный пакет/PATH; корень папок аккаунтов', () => {
    expect(splitCmd('node "C:/a b/fake.mjs" --x')).toEqual(['node', 'C:/a b/fake.mjs', '--x']);
    expect(resolveClaudeBin({ PERIMETER_CLAUDE_BIN: 'node "C:/a b/f.js"' })).toEqual(['node', 'C:/a b/f.js']);
    expect(resolveClaudeBin({ PERIMETER_CLI_PATH: '/opt/claude' })).toEqual(['/opt/claude']);
    expect(resolveClaudeBin({}).length).toBeGreaterThan(0);
    expect(accountsRoot('/data')).toBe(join('/data', 'accounts'));
  });
});

describe('папка аккаунта', () => {
  it('симлинки общего, без settings.json; пустая — убирается', () => {
    const base = tmp();
    mkdirSync(join(base, 'plugins'));
    mkdirSync(join(base, 'skills'));
    writeFileSync(join(base, 'settings.json'), '{"env":{"ANTHROPIC_BASE_URL":"https://api.z.ai/api/anthropic"}}');
    const root = tmp();
    const dir = prepareAccountDir(root, 'acc-1', base);
    expect(dir).toBe(join(root, 'acc-1', '.claude'));
    expect(lstatSync(join(dir, 'plugins')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(dir, 'skills'))).toBe(true);
    expect(existsSync(join(dir, 'commands'))).toBe(false); // нет в базовой — не создаём
    expect(existsSync(join(dir, 'settings.json'))).toBe(false); // шлюз базовой папки новому аккаунту не нужен
    removeAccountDirIfUnused(dir);
    expect(existsSync(join(root, 'acc-1'))).toBe(false);
    expect(existsSync(join(base, 'plugins'))).toBe(true); // общее не задето
  });

  it('неудачная попытка: служебные файлы Claude Code не мешают убрать папку', () => {
    const root = tmp();
    const dir = prepareAccountDir(root, 'acc-3', tmp());
    writeFileSync(join(dir, '.claude.json'), '{}');
    mkdirSync(join(dir, 'backups'));
    removeAccountDirIfUnused(dir);
    expect(existsSync(join(root, 'acc-3'))).toBe(false);
  });

  it('папка с входом не убирается', () => {
    const root = tmp();
    const dir = prepareAccountDir(root, 'acc-2', tmp());
    writeFileSync(join(dir, '.credentials.json'), '{}');
    removeAccountDirIfUnused(dir);
    expect(existsSync(dir)).toBe(true);
    expect(() => removeAccountDirIfUnused(join(root, 'nope', '.claude'))).not.toThrow();
  });
});

/** Вход на поддельном Claude Code: вкладка — заглушка, её «адрес» меняем сами через подписчика. */
function loginHarness(opts: { env?: Record<string, string> } = {}) {
  const events: import('./accounts.js').LoginEvent[] = [];
  const tabs: Array<{ url: string; sub: RbSubscriber; closed: boolean }> = [];
  for (const [k, v] of Object.entries(opts.env ?? {})) { const old = process.env[k]; process.env[k] = v; cleanups.push(() => { if (old === undefined) delete process.env[k]; else process.env[k] = old; }); }
  const m = new LoginManager({
    bin: BIN, backend: 'pipe',
    openTab: async (p) => { tabs.push({ url: p.url, sub: p.subscriber, closed: false }); return { rbId: `rb${tabs.length}` }; },
    closeTab: async (id) => { const t = tabs[Number(id.slice(2)) - 1]; if (t) t.closed = true; },
    emit: (e) => events.push(e),
  });
  cleanups.push(() => m.stopAll());
  const configDir = prepareAccountDir(tmp(), 'acc-t', tmp());
  return { m, events, tabs, configDir, states: () => events.map((e) => e.state) };
}

describe('вход в подписку (поддельный Claude Code)', () => {
  it('ссылка → вкладка; страница-ответ → код уходит сам → готово, аккаунт сохранён', async () => {
    const h = loginHarness();
    let done: { email?: string; plan?: string } | null = null;
    const r = await h.m.start({ configDir: h.configDir, fresh: true, width: 1280, height: 800, onDone: (a) => { done = a; return 'alex'; } });
    expect(r.url).toBe(URL_OK);
    expect(r.rbId).toBe('rb1');
    expect(h.tabs[0]!.url).toBe(URL_OK);
    expect(h.states()).toEqual(['starting', 'waiting']);
    // кадры и чужие адреса подписчик игнорирует
    h.tabs[0]!.sub.send('{"type":"event:rb.frame"}', 'frame');
    h.tabs[0]!.sub.send(JSON.stringify({ url: 'https://claude.ai/login' }), 'state');
    expect(h.states()).toEqual(['starting', 'waiting']);
    // Anthropic перебросил на страницу с кодом
    h.tabs[0]!.sub.send(JSON.stringify({ url: 'https://platform.claude.com/oauth/code/callback?code=goodcode&state=st1' }), 'state');
    await waitFor(() => h.states().includes('done'));
    expect(h.states()).toEqual(['starting', 'waiting', 'verifying', 'done']);
    expect(h.events.at(-1)).toMatchObject({ state: 'done', profile: 'alex', email: 'alex@example.com', plan: 'Claude Max' });
    expect(done).toEqual({ email: 'alex@example.com', plan: 'Claude Max' });
    expect(existsSync(join(h.configDir, '.credentials.json'))).toBe(true);
    expect(h.tabs[0]!.closed).toBe(true); // вкладку входа закрыли
  });

  it('код руками (запасной путь); неверный — понятная ошибка, новая папка убирается', async () => {
    const h = loginHarness();
    const r = await h.m.start({ configDir: h.configDir, fresh: true, width: 800, height: 600, onDone: () => 'x' });
    h.m.submitCode(r.loginId, 'wrong#st1');
    await waitFor(() => h.states().includes('failed'));
    expect(h.events.at(-1)!.error).toMatch(/код не подошёл/);
    expect(existsSync(dirname(h.configDir))).toBe(false);
    expect(() => h.m.submitCode(r.loginId, 'goodcode#st1')).toThrow(/завершён/);
  });

  it('код руками верный — вход проходит и без вкладки; пустой код — ошибка до отправки', async () => {
    const h = loginHarness();
    const r = await h.m.start({ configDir: h.configDir, fresh: false, width: 800, height: 600, onDone: () => 'default' });
    expect(() => h.m.submitCode(r.loginId, '  ')).toThrow(/пустой/);
    expect(h.states()).not.toContain('verifying');
    h.m.submitCode(r.loginId, '  goodcode#st1  ');
    await waitFor(() => h.states().includes('done'));
    expect(h.events.at(-1)).toMatchObject({ profile: 'default' });
    expect(h.tabs[0]!.closed).toBe(true);
  });

  it('отмена: процесс и вкладка закрываются, новая папка убирается; повторная отмена — тихо', async () => {
    const h = loginHarness();
    const r = await h.m.start({ configDir: h.configDir, fresh: true, width: 800, height: 600, onDone: () => 'x' });
    await h.m.cancel(r.loginId);
    expect(h.states().at(-1)).toBe('cancelled');
    expect(h.tabs[0]!.closed).toBe(true);
    expect(existsSync(dirname(h.configDir))).toBe(false);
    expect(h.m.active).toBe(0);
    await h.m.cancel(r.loginId);
    await h.m.cancel('нет-такого');
  });

  it('браузера на сервере нет — waiting с rbError (UI покажет код руками)', async () => {
    const events: import('./accounts.js').LoginEvent[] = [];
    const m = new LoginManager({ bin: BIN, backend: 'pipe', emit: (e) => events.push(e),
      openTab: async () => { throw new Error('браузер не найден'); } });
    cleanups.push(() => m.stopAll());
    const r = await m.start({ configDir: prepareAccountDir(tmp(), 'a', tmp()), fresh: true, width: 800, height: 600, onDone: () => 'x' });
    expect(r.rbId).toBeUndefined();
    expect(events.at(-1)).toMatchObject({ state: 'waiting', url: URL_OK, rbError: 'браузер не найден' });
  });

  it('Claude Code не выдал ссылку — failed с хвостом вывода', async () => {
    const h = loginHarness({ env: { FAKE_CLAUDE_NO_URL: '1' } });
    await h.m.start({ configDir: h.configDir, fresh: true, width: 800, height: 600, onDone: () => 'x' });
    await waitFor(() => h.states().includes('failed'));
    expect(h.events.at(-1)!.error).toMatch(/Something went wrong/);
  });

  it('статус входа папки; с токеном подписки в env — вошёл', async () => {
    const h = loginHarness();
    expect(await h.m.status(h.configDir)).toEqual({ loggedIn: false });
    expect(await h.m.status(h.configDir, { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-x' })).toMatchObject({ loggedIn: true });
    writeFileSync(join(h.configDir, '.credentials.json'), '{}');
    expect(await h.m.status(h.configDir)).toEqual({ loggedIn: true, email: 'alex@example.com', plan: 'Claude Max' });
  });

  it('setup-token: пойманный токен забирается один раз, в событиях токена нет, onDone не зовётся', async () => {
    const events: import('./accounts.js').LoginEvent[] = [];
    const m = new LoginManager({ bin: BIN, backend: 'pipe', emit: (e) => events.push(e) });
    cleanups.push(() => m.stopAll());
    let called = 0;
    const r = await m.start({ configDir: tmp(), fresh: false, width: 0, height: 0, args: ['setup-token'], ownBrowser: true, capture: findOAuthToken, onDone: () => { called++; return ''; } });
    expect(r.url).toBe(URL_OK);
    expect(m.take(r.loginId)).toBeUndefined();
    m.submitCode(r.loginId, 'goodcode#st1');
    await waitFor(() => events.some((e) => e.state === 'done'));
    expect(m.take(r.loginId)).toBe('sk-ant-oat-good-setup_0123456789abcdefghijklmnopqrstuvwxyz-AAAA');
    expect(m.take(r.loginId)).toBeUndefined();
    expect(JSON.stringify(events)).not.toContain('sk-ant-oat-good-setup');
    expect(called).toBe(0);
  });
});

describe('проверка ключа', () => {
  const fakeFetch = (status: number, body: string, seen: Array<{ url: string; headers: Record<string, string>; body: string }>) =>
    (async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen.push({ url, headers: init.headers, body: init.body });
      return new Response(body, { status });
    }) as unknown as typeof fetch;

  it('Anthropic: x-api-key, мини-запрос max_tokens 1', async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const r = await checkKey({ keyVar: 'ANTHROPIC_API_KEY', apiKey: 'sk-ant-xxxxxxxx', model: 'claude-haiku-5-5' }, fakeFetch(200, '{}', seen));
    expect(r.ok).toBe(true);
    expect(seen[0]!.url).toBe('https://api.anthropic.com/v1/messages');
    expect(seen[0]!.headers['x-api-key']).toBe('sk-ant-xxxxxxxx');
    expect(seen[0]!.headers['authorization']).toBeUndefined();
    expect(JSON.parse(seen[0]!.body)).toMatchObject({ max_tokens: 1, model: 'claude-haiku-5-5' });
  });

  it('шлюз: Bearer и свой адрес; ошибка API — статус и текст сервиса (z.ai 1113)', async () => {
    const seen: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const r = await checkKey({ baseUrl: 'https://api.z.ai/api/anthropic/', keyVar: 'ANTHROPIC_AUTH_TOKEN', apiKey: 'zai-key-123', model: 'glm-4.7-air' },
      fakeFetch(429, '{"error":{"code":"1113","message":"Insufficient balance"}}', seen));
    expect(seen[0]!.url).toBe('https://api.z.ai/api/anthropic/v1/messages');
    expect(seen[0]!.headers['authorization']).toBe('Bearer zai-key-123');
    expect(r).toMatchObject({ ok: false, status: 429, message: '1113 Insufficient balance' });
  });

  it('адрес недоступен — ok:false с объяснением', async () => {
    const r = await checkKey({ baseUrl: 'https://x', keyVar: 'ANTHROPIC_AUTH_TOKEN', apiKey: 'k-12345678', model: 'm' },
      (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch);
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/недоступен.*ECONNREFUSED/);
  });
});

describe('токен подписки Claude (claude setup-token): проверка через сам Claude Code (поддельный)', () => {
  it('верный токен — ok, неверный — текст ошибки (как настоящий: subtype success и код 0 даже при отказе, признак — is_error)', async () => {
    expect(await checkToken(BIN, 'sk-ant-oat-good-12345')).toMatchObject({ ok: true });
    expect(await checkToken(BIN, 'sk-ant-oat-bad-12345')).toMatchObject({ ok: false, status: 401, message: 'Failed to authenticate. API Error: 401 OAuth access token is invalid.' });
  });
});

describe('изоляция кредов: окружение запуска сессии аккаунта', () => {
  it('аккаунт со своим env не получает ключ и адрес службы; аккаунт службы — получает всё; без реестра профилей — как раньше', () => {
    const dir = tmp();
    mkdirSync(join(dir, 'profiles'));
    writeFileSync(join(dir, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'gw' }] }));
    writeFileSync(join(dir, 'profiles', 'gw.env'), 'ANTHROPIC_AUTH_TOKEN=profile-token\n');
    const profiles = new ProfileEnvs({ registryFile: join(dir, 'profiles.json'), dir: join(dir, 'profiles') });
    const baseEnv = { PATH: '/usr/bin', HOME: '/h', ANTHROPIC_API_KEY: 'service-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' };
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: join(dir, 'nope') }, 'gw').env).toEqual({ PATH: '/usr/bin', HOME: '/h', ANTHROPIC_AUTH_TOKEN: 'profile-token' });
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: join(dir, 'nope') }, undefined).env).toEqual(baseEnv);
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: join(dir, 'nope') }, 'nope').env).toEqual(baseEnv);
  });
});
