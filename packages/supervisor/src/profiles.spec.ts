// Мультиакк: загрузка profiles.json, слияние профиля в параметры фабрики,.unknown профиль отклоняется.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyProfile, ProfileRegistry, profileFromTemplate, routingEnvOverlay, ROUTING_ENV_KEYS, sharedSettingsEnv, type Profile } from './profiles.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('ProfileRegistry', () => {
  it('загрузка файла и get по имени', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-prof-')); dirs.push(dir);
    const f = join(dir, 'profiles.json');
    writeFileSync(f, JSON.stringify({
      version: 1,
      profiles: [
        { name: 'yan', model: 'sonnet' },
        { name: 'zai', env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'x' }, model: 'glm-5.3[1m]' },
        { name: 'acc2', configDir: '/home/yan/.perimeter/accounts/acc2/.claude', description: 'вторая подписка' },
      ],
    }), 'utf8');
    const reg = ProfileRegistry.load(f);
    expect(reg.list()).toHaveLength(3);
    expect(reg.get('zai')?.env?.['ANTHROPIC_BASE_URL']).toContain('z.ai');
    expect(reg.get('нетакого')).toBeUndefined();
    expect(reg.get(undefined)).toBeUndefined();
  });

  it('нет файла/битый/не тот version — пустой реестр', () => {
    expect(ProfileRegistry.load(undefined).list()).toEqual([]);
    expect(ProfileRegistry.load(join(tmpdir(), 'нет.json')).list()).toEqual([]);
    const dir = mkdtempSync(join(tmpdir(), 'cc-prof-')); dirs.push(dir);
    const f = join(dir, 'p.json');
    writeFileSync(f, '{{{', 'utf8');
    expect(ProfileRegistry.load(f).list()).toEqual([]);
    writeFileSync(f, JSON.stringify({ version: 2, profiles: [] }), 'utf8');
    expect(ProfileRegistry.load(f).list()).toEqual([]);
  });
});

describe('ProfileRegistry: ручные правки profiles.json', () => {
  it('поля не той формы отбрасываются (иначе event:hello не проходит схему и UI не подключается)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-prof-')); dirs.push(dir);
    const f = join(dir, 'profiles.json');
    writeFileSync(f, JSON.stringify({ version: 1, profiles: [
      { name: 'yan', displayName: 5, model: null, description: 'ok', configDir: 7, env: 'не объект' },
    ] }), 'utf8');
    const p = ProfileRegistry.load(f).get('yan');
    expect(p).toEqual({ name: 'yan', description: 'ok' });
  });
});

describe('ProfileRegistry: делегирование (delegate)', () => {
  it('по умолчанию выключено; включается файлом и правкой из UI; info отдаёт всегда', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-prof-')); dirs.push(dir);
    const f = join(dir, 'profiles.json');
    writeFileSync(f, JSON.stringify({ version: 1, profiles: [{ name: 'yan', delegate: true }, { name: 'zai', env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' } }] }), 'utf8');
    const reg = ProfileRegistry.load(f);
    expect(reg.delegateAllowed('yan')).toBe(true);
    expect(reg.delegateAllowed('zai')).toBe(false);
    expect(reg.delegateAllowed(undefined)).toBe(false); // аккаунт supervisor — тоже явно
    expect(reg.info('yan')?.delegate).toBe(true);
    expect(reg.info('zai')?.delegate).toBe(false);

    reg.update('zai', { delegate: true });
    expect(reg.delegateAllowed('zai')).toBe(true);
    reg.update('yan', { delegate: false });
    expect(reg.delegateAllowed('yan')).toBe(false);

    // нативные субагенты: Claude — да, шлюз — нет; правка из UI перекрывает умолчание
    expect(reg.nativeAgentsAllowed('yan')).toBe(true); // не шлюз
    expect(reg.nativeAgentsAllowed('zai')).toBe(false); // шлюз без записи
    expect(reg.info('zai')?.nativeAgents).toBe(false);
    expect(reg.info('yan')?.nativeAgents).toBe(true);
    reg.update('zai', { nativeAgents: true });
    expect(reg.nativeAgentsAllowed('zai')).toBe(true);
    reg.update('yan', { nativeAgents: false });
    expect(reg.nativeAgentsAllowed('yan')).toBe(false);
    // битое значение в файле отбрасывается
    writeFileSync(f, JSON.stringify({ version: 1, profiles: [{ name: 'zai', delegate: 'да' }] }), 'utf8');
    expect(ProfileRegistry.load(f).delegateAllowed('zai')).toBe(false);
  });
});

describe('автокомпакт по моделям', () => {
  it('окно у самой модели: сессия > модель > окно аккаунта; больше 200K — запуск с 1M; свои модели работают как раньше', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-prof-')); dirs.push(dir);
    const f = join(dir, 'profiles.json');
    writeFileSync(f, JSON.stringify({ version: 1, profiles: [{ name: 'zai', long: ['glm-5.4'], compactWindow: 300000, compact: { 'glm-5.4': 400000, 'glm-5.3-air': 250000, 'bad': 5, 'x': 'нет' } }] }), 'utf8');
    const reg = ProfileRegistry.load(f);
    // битые записи отбрасываются — иначе event:hello не проходит схему
    expect(reg.info('zai')?.compact).toEqual({ 'glm-5.4': 400000, 'glm-5.3-air': 250000 });
    // модель с 1M (переключатель) — как была, с [1m]
    expect(reg.launch('zai', 'glm-5.4')).toEqual({ model: 'glm-5.4[1m]', window: 400000 });
    // модели без 1M окно больше 200K включает его — как у своей модели
    expect(reg.launch('zai', 'glm-5.3-air')).toEqual({ model: 'glm-5.3-air[1m]', window: 250000 });
    // без записи у модели — окно аккаунта (в launchSession), у самого launch окна нет
    expect(reg.launch('zai', 'glm-5.3')).toEqual({ model: 'glm-5.3' });
    expect(reg.launchSession('zai', 'glm-5.3')).toEqual({ model: 'glm-5.3', window: 300000 });
    expect(reg.launchSession('zai', 'glm-5.4')).toEqual({ model: 'glm-5.4[1m]', window: 400000 });
    // окно сессии важнее
    expect(reg.launchSession('zai', 'glm-5.4', 500000)).toEqual({ model: 'glm-5.4[1m]', window: 500000 });
    // сессия знает модель уже с [1m] — запись по id из списка всё равно её находит
    expect(reg.launchSession('zai', 'glm-5.4[1m]')).toEqual({ model: 'glm-5.4[1m]', window: 400000 });
    // своя модель — окно в id, карта её не касается
    expect(reg.launch('zai', 'glm-5.3@400k')).toEqual({ model: 'glm-5.3[1m]', window: 400000 });
    expect(reg.modelWindow('zai', 'glm-5.3@400k')).toBeUndefined();

    reg.update('zai', { compact: { 'glm-5.4': 600000 } });
    expect(reg.info('zai')?.compact).toEqual({ 'glm-5.4': 600000 });
    expect(reg.launchSession('zai', 'glm-5.4')).toEqual({ model: 'glm-5.4[1m]', window: 600000 });
    // чьё окно у сессии — тем же порядком
    expect(reg.compactSource('zai', 'glm-5.4')).toEqual({ source: 'model', window: 600000 });
    expect(reg.compactSource('zai', 'glm-5.4', 500000)).toEqual({ source: 'session', window: 500000 });
    expect(reg.compactSource('zai', 'glm-5.3')).toEqual({ source: 'account', window: 300000 });
    expect(reg.compactSource('zai', 'glm-5.3@400k')).toEqual({ source: 'model', window: 400000 });
    reg.update('zai', { compact: {} });
    expect(reg.info('zai')?.compact).toEqual({});
    expect(reg.launchSession('zai', 'glm-5.4')).toEqual({ model: 'glm-5.4[1m]', window: 300000 });
    expect(JSON.parse(readFileSync(f, 'utf8')).profiles[0]).not.toHaveProperty('compact');
    expect(reg.compactSource('zai', 'glm-5.4')).toEqual({ source: 'account', window: 300000 });
    expect(reg.compactSource('yan', 'opus')).toEqual({ source: 'claude' });
    // модель больше не в списке аккаунта — запись не мешает
    expect(reg.launch('zai', 'ушла-модель')).toEqual({ model: 'ушла-модель' });
  });
});

describe('applyProfile', () => {
  it('env профиля + CLAUDE_CONFIG_DIR поверх базового; модель из профиля если не задана в сессии', () => {
    const p = { name: 'acc2', configDir: '/a/.claude', model: 'opus', env: { FOO: '1' } };
    const r = applyProfile(p, { model: 'sonnet' });
    expect(r.model).toBe('sonnet'); // сессионная модель важнее профильной
    expect(r.env).toMatchObject({ FOO: '1', CLAUDE_CONFIG_DIR: '/a/.claude' });

    const r2 = applyProfile(p, {});
    expect(r2.model).toBe('opus');
  });

  it('env профиля поверх окружения supervisor’а: Options.env SDK заменяет окружение целиком (PATH/HOME не теряются)', () => {
    const r = applyProfile({ name: 'zai', env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' } }, {});
    const keys = Object.keys(r.env ?? {}).map((k) => k.toUpperCase());
    expect(keys).toContain('PATH');
    expect(r.env?.['ANTHROPIC_BASE_URL']).toBe('https://api.z.ai/api/anthropic');
  });

  it('без профиля — база как есть', () => {
    expect(applyProfile(undefined, { model: 'sonnet' })).toEqual({ model: 'sonnet' });
  });
});

describe('applyProfile: креды службы — только её аккаунту (07.12, engine-1)', () => {
  // у службы креды заданы окружением процесса (Environment= в юните, ANTHROPIC_API_KEY из shell); значения фиктивные
  const SERVICE: Record<string, string> = { ANTHROPIC_API_KEY: 'service-key', ANTHROPIC_BASE_URL: 'https://service-gateway.example', ANTHROPIC_CUSTOM_HEADERS: 'x-service: 1' };
  const KEYS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN'];
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of KEYS) { saved[k] = process.env[k]; if (SERVICE[k] === undefined) delete process.env[k]; else process.env[k] = SERVICE[k]!; }
  });
  afterEach(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });

  it('профиль-шлюз: в env процесса только токен профиля — ключ, адрес и заголовки службы не наследуются', () => {
    const r = applyProfile(profileFromTemplate({ name: 'gw', template: 'custom', baseUrl: 'https://gw.example/api', apiKey: 'profile-token' }), {});
    expect(r.env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'profile-token', ANTHROPIC_BASE_URL: 'https://gw.example/api' });
    expect(r.env).not.toHaveProperty('ANTHROPIC_API_KEY'); // иначе CLI шлёт оба заголовка: x-api-key службы на чужой шлюз
    expect(r.env).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS');
    expect(Object.keys(r.env ?? {}).map((k) => k.toUpperCase())).toContain('PATH'); // остальное окружение процесса — как раньше
  });

  it('профиль «ключ Anthropic» без своего адреса — без чужого ANTHROPIC_BASE_URL: ключ уходит в Anthropic, не на шлюз службы', () => {
    const r = applyProfile(profileFromTemplate({ name: 'anth', template: 'anthropic', apiKey: 'profile-key' }), {});
    expect(r.env).toMatchObject({ ANTHROPIC_API_KEY: 'profile-key' });
    expect(r.env).not.toHaveProperty('ANTHROPIC_BASE_URL');
    expect(r.env).not.toHaveProperty('ANTHROPIC_CUSTOM_HEADERS');
  });

  it('сессия без профиля и аккаунт supervisor’а (default без своего env) наследуют окружение целиком, как раньше', () => {
    expect(applyProfile(undefined, {})).toEqual({}); // SDK сам мёржит с process.env
    expect(applyProfile(new ProfileRegistry([]).get('default'), {}).env).toMatchObject(SERVICE);
  });
});

describe('креды: второй вектор — общий settings.json (11.12): оверлей запуска гасит чужой адрес, токен и подмены моделей', () => {
  // так настроен GLM у владельца локально: ~/.claude/settings.json ведёт на z.ai с токеном первого аккаунта;
  // Claude Code применяет этот env поверх окружения процесса — аккаунт на ключе из profiles.json уходил на первый аккаунт
  const FOREIGN = {
    ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'token-A',
    ANTHROPIC_DEFAULT_SONNET_MODEL: 'glm-5.3[1m]', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3[1m]', ANTHROPIC_DEFAULT_HAIKU_MODEL: 'glm-5.3-flash[1m]', ANTHROPIC_MODEL: 'glm-5.3[1m]',
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: '128000',
  };
  const saved: Record<string, string | undefined> = {};
  let dir: string;
  beforeEach(() => {
    saved['CLAUDE_CONFIG_DIR'] = process.env['CLAUDE_CONFIG_DIR'];
    dir = mkdtempSync(join(tmpdir(), 'cc-shared-')); dirs.push(dir);
    process.env['CLAUDE_CONFIG_DIR'] = dir; // общая папка: базовый каталог Claude Code в тесте
    for (const k of Object.keys(FOREIGN)) { saved[k] = process.env[k]; delete process.env[k]; }
  });
  afterEach(() => {
    if (saved['CLAUDE_CONFIG_DIR'] === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = saved['CLAUDE_CONFIG_DIR'];
    for (const k of Object.keys(FOREIGN)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  });
  const shared = () => writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: FOREIGN, permissions: { allow: ['Bash'] } }));
  const second = profileFromTemplate({ name: 'zai-2', template: 'zai', apiKey: 'token-B' });

  it('ключи маршрутизации — креды с адресом и подмены моделей', () => {
    expect([...ROUTING_ENV_KEYS]).toEqual([
      'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN',
      'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL',
    ]);
  });

  it('второй аккаунт на ключе без своей папки: его адрес и токен, чужие подмены моделей — сброс; прочие настройки не трогаем', () => {
    shared();
    const p = applyProfile(second, {});
    expect(routingEnvOverlay(second, p.env)).toEqual({
      ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'token-B',
      ANTHROPIC_DEFAULT_SONNET_MODEL: '', ANTHROPIC_DEFAULT_OPUS_MODEL: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: '', ANTHROPIC_MODEL: '',
    });
    expect(sharedSettingsEnv(second)).toEqual(FOREIGN);
  });

  it('новый ключ из UI — в оверлее новый токен (оверлей считается по настоящему окружению аккаунта)', () => {
    shared();
    const reg = new ProfileRegistry([second], { file: join(dir, 'profiles.json') });
    const edited = reg.update('zai-2', { apiKey: 'token-C' });
    expect(routingEnvOverlay(edited, applyProfile(edited, {}).env)).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'token-C' });
  });

  it('ключ Anthropic на той же машине: чужой адрес и токен — сброс (Anthropic по умолчанию), свой ключ не тронут', () => {
    shared();
    const anth = profileFromTemplate({ name: 'anth', template: 'anthropic', apiKey: 'sk-ant-profile' });
    const env = applyProfile(anth, {}).env!;
    expect(routingEnvOverlay(anth, env)).toEqual({
      ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '',
      ANTHROPIC_DEFAULT_SONNET_MODEL: '', ANTHROPIC_DEFAULT_OPUS_MODEL: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: '', ANTHROPIC_MODEL: '',
    });
    expect(env['ANTHROPIC_API_KEY']).toBe('sk-ant-profile');
  });

  it('ничего гасить не надо: базовый аккаунт, сессия без профиля, профиль со своей папкой, нет файла или в нём нет таких ключей', () => {
    shared();
    const reg = new ProfileRegistry([]);
    expect(routingEnvOverlay(reg.forSession(undefined), applyProfile(reg.forSession(undefined), {}).env)).toBeUndefined(); // «По умолчанию»: settings.json — его
    expect(routingEnvOverlay(undefined, undefined)).toBeUndefined();
    const own = profileFromTemplate({ name: 'zai-own', template: 'zai', apiKey: 'token-D', configDir: join(dir, 'own') });
    expect(routingEnvOverlay(own, applyProfile(own, {}).env)).toBeUndefined(); // своя папка — свой settings.json
    const viaEnv: Profile = { name: 'zai-env', env: { ANTHROPIC_AUTH_TOKEN: 't', CLAUDE_CONFIG_DIR: join(dir, 'own2') } };
    expect(routingEnvOverlay(viaEnv, applyProfile(viaEnv, {}).env)).toBeUndefined();

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000' }, model: 'sonnet' }));
    expect(routingEnvOverlay(second, applyProfile(second, {}).env)).toBeUndefined();
    writeFileSync(join(dir, 'settings.json'), '{{{');
    expect(routingEnvOverlay(second, applyProfile(second, {}).env)).toBeUndefined();
    rmSync(join(dir, 'settings.json'));
    expect(routingEnvOverlay(second, applyProfile(second, {}).env)).toBeUndefined();
  });
});

describe('настройки авто-режима аккаунта (09.12): серверная проверка и модель-классификатор → переменные Claude Code', () => {
  const ZAI = { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'x' };

  it('applyProfile: поле аккаунта → CLAUDE_CODE_AUTO_MODE_SERVER / CLAUDE_CODE_AUTO_MODE_MODEL; полей нет — переменных нет', () => {
    expect(applyProfile({ name: 'zai', env: ZAI, autoModeServer: false, autoModeModel: 'glm-5.3-flash' }, {}).env)
      .toMatchObject({ CLAUDE_CODE_AUTO_MODE_SERVER: '0', CLAUDE_CODE_AUTO_MODE_MODEL: 'glm-5.3-flash' });
    expect(applyProfile({ name: 'zai', env: ZAI, autoModeServer: true }, {}).env?.['CLAUDE_CODE_AUTO_MODE_SERVER']).toBe('1');
    const plain = applyProfile({ name: 'zai', env: ZAI }, {}).env ?? {};
    expect(plain).not.toHaveProperty('CLAUDE_CODE_AUTO_MODE_SERVER');
    expect(plain).not.toHaveProperty('CLAUDE_CODE_AUTO_MODE_MODEL');
  });

  it('поле аккаунта важнее одноимённой переменной в env профиля', () => {
    const r = applyProfile({ name: 'zai', env: { ...ZAI, CLAUDE_CODE_AUTO_MODE_SERVER: '1' }, autoModeServer: false }, {});
    expect(r.env?.['CLAUDE_CODE_AUTO_MODE_SERVER']).toBe('0');
  });

  it('реестр: правка из UI пишется в profiles.json; в описании — действующие значения (без поля смотрим переменную окружения, иначе как у Claude Code)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-prof-')); dirs.push(dir);
    const f = join(dir, 'profiles.json');
    writeFileSync(f, JSON.stringify({ version: 1, profiles: [
      { name: 'zai', env: { ...ZAI, CLAUDE_CODE_AUTO_MODE_SERVER: '0' } },
      { name: 'gw', env: { ANTHROPIC_BASE_URL: 'https://gw.example/api', ANTHROPIC_AUTH_TOKEN: 'y', CLAUDE_CODE_AUTO_MODE_MODEL: 'glm-4.7-air' } },
    ] }), 'utf8');
    const reg = ProfileRegistry.load(f);
    expect(reg.info('zai')).toMatchObject({ autoModeServer: false });
    expect(reg.info('zai')).not.toHaveProperty('autoModeModel');
    expect(reg.info('gw')).toMatchObject({ autoModeServer: true, autoModeModel: 'glm-4.7-air' });
    reg.update('zai', { autoModeServer: true, autoModeModel: 'glm-5.3-flash' });
    expect(reg.info('zai')).toMatchObject({ autoModeServer: true, autoModeModel: 'glm-5.3-flash' });
    reg.update('zai', { autoModeModel: null });
    expect(reg.info('zai')).not.toHaveProperty('autoModeModel');
    const raw = JSON.parse(readFileSync(f, 'utf8')) as { profiles: Array<Record<string, unknown>> };
    expect(raw.profiles.find((p) => p['name'] === 'zai')).toMatchObject({ autoModeServer: true });
    expect(raw.profiles.find((p) => p['name'] === 'zai')).not.toHaveProperty('autoModeModel');
    expect(reg.get('zai')?.env).toEqual({ ...ZAI, CLAUDE_CODE_AUTO_MODE_SERVER: '0' }); // env профиля не тронут
    expect(applyProfile(reg.get('zai'), {}).env?.['CLAUDE_CODE_AUTO_MODE_SERVER']).toBe('1'); // поле важнее переменной
    expect(ProfileRegistry.load(f).info('zai')).toMatchObject({ autoModeServer: true }); // читается с диска
  });

  it('аккаунт supervisor’а (`default`, сессии без профиля): его настройки — в окружении сессии через forSession; get(undefined) пустой', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cc-prof-')); dirs.push(dir);
    const f = join(dir, 'profiles.json');
    writeFileSync(f, JSON.stringify({ version: 1, profiles: [{ name: 'zai', env: ZAI }] }), 'utf8');
    const reg = ProfileRegistry.load(f);
    // синтетическая запись без настроек: переменных нет; окружение процесса — целиком, как у аккаунта supervisor'а
    expect(reg.forSession(undefined)).toMatchObject({ name: 'default' });
    const plain = applyProfile(reg.forSession(undefined), {}).env ?? {};
    expect(plain).not.toHaveProperty('CLAUDE_CODE_AUTO_MODE_SERVER');
    expect(plain['PATH']).toBe(process.env['PATH']);
    // правка на карточке «По умолчанию» создаёт запись — сессии без профиля должны её получать
    // (09.12: get(undefined) возвращал пусто, настройка аккаунта supervisor'а не доходила до процесса)
    reg.update('default', { autoModeServer: false, autoModeModel: 'glm-5.3-flash' });
    expect(reg.baseName()).toBe('default');
    expect(reg.get(undefined)).toBeUndefined();
    expect(applyProfile(reg.forSession(undefined), {}).env).toMatchObject({ CLAUDE_CODE_AUTO_MODE_SERVER: '0', CLAUDE_CODE_AUTO_MODE_MODEL: 'glm-5.3-flash' });
    // свой профиль — своя запись; незнакомое имя — не чужой аккаунт
    expect(reg.forSession('zai')?.name).toBe('zai');
    expect(reg.forSession('nope')).toBeUndefined();
  });
});

describe('аккаунт по умолчанию, не вошедший', () => {
  it('на сервере прячем (пустая карточка ни к чему); на своём компьютере — показываем: это Claude Code пользователя, войти надо здесь', () => {
    const server = new ProfileRegistry([]);
    server.setAuth('default', { loggedIn: false });
    expect(server.publicList().map((p) => p.name)).toEqual([]);
    const local = new ProfileRegistry([]);
    local.keepBase = true;
    local.setAuth('default', { loggedIn: false });
    expect(local.publicList().map((p) => p.name)).toEqual(['default']);
    expect(local.info('default')?.auth).toEqual({ loggedIn: false });
  });
});
