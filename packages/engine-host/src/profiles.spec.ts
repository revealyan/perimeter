// Профили аккаунтов на хосте (этап 3.5, ЭП-3): разбор KEY=VALUE-файла, единая форма записи реестра (protocol/profile.ts)
// с флагами, ленивая загрузка env по реестру, перечитывание по mtime, умолчания флагов запуска, изоляция кредов службы
// и оверлей общей settings.json. Запись реестра — profile-store.spec.ts, команды — profile-service.spec.ts.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { ProfileRecord } from '@perimeter/protocol';
import {
  ACCOUNT_CRED_ENV, MODEL_VARS, ROUTING_ENV_KEYS, envFileText, gatewayHost, isGatewayEnv, keyHint, keyVar, parseEnvFile, parseProfiles, ProfileEnvs, routingEnvOverlay, settingsEnv,
  sharedSettingsEnv, slugify, usesKey, usesSubToken, withoutCreds,
} from './profiles.js';
import { accountLaunchEnv } from './tasks.js';

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'pm-profiles-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('parseEnvFile / envFileText', () => {
  it('KEY=VALUE: комментарии и пустые — мимо, кавычки снимаются, export — снимается, мусорные ключи — пропуск', () => {
    expect(parseEnvFile('# комментарий\n\nANTHROPIC_BASE_URL=https://gw\nexport ANTHROPIC_AUTH_TOKEN="secret with spaces"\nMODEL=\'glm-5.4\'\nБАД=1\n=A\nX\n')).toEqual({ ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_AUTH_TOKEN: 'secret with spaces', MODEL: 'glm-5.4' });
    expect(parseEnvFile('')).toEqual({});
  });
  it('envFileText → parseEnvFile туда-обратно: значения с пробелом/#/кавычкой — в кавычках, ключи как есть', () => {
    const env = { A: '1', B: 'two words', C: 'x#y', D: '', E: 'say "hi"', CLAUDE_CONFIG_DIR: '/tmp/acc/.claude' };
    expect(parseEnvFile(envFileText(env))).toEqual(env);
    expect(envFileText({ A: '1' })).toBe('A=1\n');
  });
});

describe('parseProfiles: единая форма записи (protocol/profile.ts)', () => {
  it('имя — слаг, строки непустые и подрезанные, models по схеме без дублей, флаги boolean, outputTokens/compactWindow в границах; битые поля — как умолчание, дубль имени и не объект — пропуск', () => {
    expect(parseProfiles({ profiles: [
      { name: 'yan', displayName: 'Ян ', model: '' },
      { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]', delegate: false, models: [{ id: 'glm-5.3', label: 'GLM' }, { id: 'bad', label: 5 }, { id: 'glm-5.3' }], nativeAgents: false, ultracode: false, tasks: false, outputTokens: { default: 32000, high: 64_000 }, compactWindow: 200_000 },
      { name: 'yan', displayName: 'дубль' },
      { name: 'Bad Name' }, { name: 'x', delegate: 'no', tasks: 'yes' }, { name: 'y', outputTokens: { default: 5, high: 2_000_000 }, compactWindow: 10 }, { name: 'on', tasks: true, delegate: true }, null,
    ] })).toEqual([
      { name: 'yan', displayName: 'Ян' },
      { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]', models: [{ id: 'glm-5.3', label: 'GLM' }], tasks: false, delegate: false, nativeAgents: false, ultracode: false, outputTokens: { default: 32000, high: 64_000 }, compactWindow: 200_000 },
      { name: 'x' },
      { name: 'y' },
      { name: 'on' },
    ]);
    expect(parseProfiles({ profiles: 'мимо' })).toEqual([]);
    expect(parseProfiles(null)).toEqual([]);
    // форма установщика/приложения (account add: имя, описание, модель, модели) — читается как есть
    expect(parseProfiles({ profiles: [{ name: 'zai', displayName: 'z.ai', description: 'кодинг-план', models: [{ id: 'glm-5.3[1m]', label: 'GLM' }], model: 'glm-5.3[1m]' }] })).toEqual([
      { name: 'zai', displayName: 'z.ai', description: 'кодинг-план', model: 'glm-5.3[1m]', models: [{ id: 'glm-5.3[1m]', label: 'GLM' }] },
    ]);
  });
});

describe('ProfileEnvs', () => {
  it('реестр даёт имена; env — по файлу <имя>.env; неизвестного профиля и без файла — undefined; новый профиль подхватывается без рестарта', () => {
    const dir = tmp();
    const data = join(dir, 'data');
    mkdirSync(join(data, 'profiles'), { recursive: true });
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'zai' }, { name: 'Bad Name' }, { name: '' }] }));
    writeFileSync(join(data, 'profiles', 'zai.env'), 'ANTHROPIC_BASE_URL=https://z\nANTHROPIC_AUTH_TOKEN=k1\n');
    const p = new ProfileEnvs({ registryFile: join(data, 'profiles.json'), dir: join(data, 'profiles') });
    expect(p.list()).toEqual(['zai']);
    expect(p.envFor('zai')).toEqual({ ANTHROPIC_BASE_URL: 'https://z', ANTHROPIC_AUTH_TOKEN: 'k1' });
    expect(p.envFor('nope')).toBeUndefined();
    expect(p.envFor(undefined)).toBeUndefined();
    // файла нет — undefined (и не падает); появился — читается
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'zai' }, { name: 'two' }] }));
    expect(p.envFor('two')).toBeUndefined();
    writeFileSync(join(data, 'profiles', 'two.env'), 'A=1\n');
    expect(p.envFor('two')).toEqual({ A: '1' });
    // без реестра — профилей нет
    expect(new ProfileEnvs({}).envFor('zai')).toBeUndefined();
    expect(p.registryFile).toBe(join(data, 'profiles.json'));
    expect(p.envDir).toBe(join(data, 'profiles'));
  });

  it('записи профилей (ЭП-1): displayName, модель и тумблер delegate: false читаются из реестра, перечитываются без рестарта; делегирование по умолчанию включено всем', () => {
    const dir = tmp();
    const data = join(dir, 'data');
    mkdirSync(join(data, 'profiles'), { recursive: true });
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'yan' }, { name: 'kodex', delegate: false }] }));
    const p = new ProfileEnvs({ registryFile: join(data, 'profiles.json'), dir: join(data, 'profiles') });
    expect(p.views()).toEqual([{ name: 'yan' }, { name: 'kodex', delegate: false }]);
    expect(p.view('kodex')).toEqual({ name: 'kodex', delegate: false });
    expect(p.view('nope')).toBeUndefined();
    expect(p.view(undefined)).toBeUndefined();
    expect(p.delegateAllowed('yan')).toBe(true);
    expect(p.delegateAllowed('kodex')).toBe(false);
    expect(p.delegateAllowed('nope')).toBe(true);
    expect(p.delegateAllowed(undefined)).toBe(true); // аккаунт службы — без записи в реестре
    // выключили yan руками, kodex включили — без рестарта (отпечаток файла: mtime, размер, inode — содержимое изменилось)
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'yan', displayName: 'Ян', delegate: false }, { name: 'kodex' }] }));
    expect(p.delegateAllowed('yan')).toBe(false);
    expect(p.delegateAllowed('kodex')).toBe(true);
    expect(p.envFor('kodex')).toBeUndefined(); // env по-прежнему отдельным файлом
    expect(new ProfileEnvs({}).views()).toEqual([]);
  });

  it('флаги запуска (ЭП-3): tasks по умолчанию да; nativeAgents и ultracode — Claude да, шлюзу (ANTHROPIC_BASE_URL вне anthropic.com) нет, поле записи важнее; лимит ответа по усилию; окно аккаунта', () => {
    const dir = tmp();
    const data = join(dir, 'data');
    mkdirSync(join(data, 'profiles'), { recursive: true });
    const rec: ProfileRecord[] = [
      { name: 'claude' },
      { name: 'zai', model: 'glm-5.3' },
      { name: 'gw-on', ultracode: true, nativeAgents: true },
      { name: 'api', tasks: false },
      { name: 'lim', outputTokens: { default: 32_000, high: 128_000 } },
      { name: 'only-high', outputTokens: { high: 64_000 } },
      { name: 'win', compactWindow: 200_000 },
    ];
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: rec }));
    writeFileSync(join(data, 'profiles', 'zai.env'), 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=k\n');
    writeFileSync(join(data, 'profiles', 'gw-on.env'), 'ANTHROPIC_BASE_URL=https://gw.example/api\nANTHROPIC_AUTH_TOKEN=k\n');
    writeFileSync(join(data, 'profiles', 'api.env'), 'ANTHROPIC_BASE_URL=https://api.anthropic.com\nANTHROPIC_API_KEY=sk\n');
    const p = new ProfileEnvs({ registryFile: join(data, 'profiles.json'), dir: join(data, 'profiles') });
    expect([p.tasksAllowed('claude'), p.tasksAllowed('zai'), p.tasksAllowed('api'), p.tasksAllowed(undefined)]).toEqual([true, true, false, true]);
    expect([p.nativeAgentsAllowed('claude'), p.nativeAgentsAllowed('zai'), p.nativeAgentsAllowed('gw-on'), p.nativeAgentsAllowed('api')]).toEqual([true, false, true, true]);
    expect([p.ultracodeAllowed('claude'), p.ultracodeAllowed('zai'), p.ultracodeAllowed('gw-on'), p.ultracodeAllowed(undefined)]).toEqual([true, false, true, true]);
    expect([p.outputTokens('lim', 'low'), p.outputTokens('lim', 'xhigh'), p.outputTokens('lim', 'max'), p.outputTokens('lim', undefined)]).toEqual([32_000, 128_000, 128_000, 32_000]);
    expect([p.outputTokens('only-high', 'low'), p.outputTokens('only-high', 'high'), p.outputTokens('only-high', 'xhigh')]).toEqual([null, null, 64_000]);
    expect(p.outputTokens('claude', 'low')).toBeUndefined();
    expect([p.compactWindowOf('win'), p.compactWindowOf('claude')]).toEqual([200_000, undefined]);
    expect(p.view('zai')?.model).toBe('glm-5.3');
  });
});

describe('креды, шлюз, оверлей общей папки', () => {
  it('шлюз узнаётся по ANTHROPIC_BASE_URL вне anthropic.com; ключ — токен подписки, API_KEY или AUTH_TOKEN; keyHint — последние символы; usesKey — вход не нужен', () => {
    expect([isGatewayEnv(undefined), isGatewayEnv({ ANTHROPIC_API_KEY: 'k' }), isGatewayEnv({ ANTHROPIC_BASE_URL: 'https://api.anthropic.com' }), isGatewayEnv({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' }), isGatewayEnv({ ANTHROPIC_BASE_URL: 'not a url' })]).toEqual([false, false, false, true, true]);
    expect(gatewayHost({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic' })).toBe('api.z.ai');
    expect(gatewayHost({})).toBeUndefined();
    expect(keyVar({ CLAUDE_CODE_OAUTH_TOKEN: 't', ANTHROPIC_API_KEY: 'k' })).toBe('CLAUDE_CODE_OAUTH_TOKEN');
    expect(keyVar({ ANTHROPIC_API_KEY: 'k' })).toBe('ANTHROPIC_API_KEY');
    expect(keyVar({ ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 'a' })).toBe('ANTHROPIC_AUTH_TOKEN');
    expect(keyVar(undefined)).toBe('ANTHROPIC_AUTH_TOKEN');
    expect(keyHint({ ANTHROPIC_AUTH_TOKEN: 'zai-secret-key-ABCD' })).toBe('…ABCD');
    expect(keyHint({ ANTHROPIC_AUTH_TOKEN: 'short' })).toBe('…');
    expect(keyHint({})).toBeUndefined();
    expect([usesKey({ CLAUDE_CODE_OAUTH_TOKEN: 't' }), usesKey({ ANTHROPIC_BASE_URL: 'https://gw' }), usesKey({}), usesKey(undefined)]).toEqual([true, true, false, false]);
    expect(usesSubToken({ CLAUDE_CODE_OAUTH_TOKEN: 't' })).toBe(true);
    expect(ACCOUNT_CRED_ENV).toEqual(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN']);
    expect(ROUTING_ENV_KEYS).toEqual([...ACCOUNT_CRED_ENV, ...MODEL_VARS]);
    expect(withoutCreds({ PATH: '/bin', ANTHROPIC_API_KEY: 'k', ANTHROPIC_BASE_URL: 'u' })).toEqual({ PATH: '/bin' });
    expect(slugify('Alex@Example.com')).toBe('alex');
    expect(slugify('  --Ян--  ')).toBe('');
  });

  it('settings.json общей папки: профиль без своей CLAUDE_CONFIG_DIR получает оверлей запуска — маршрутизирующие ключи из чужого env со значениями аккаунта (нет — пустой строкой); свой env не трогает', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'owner', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3[1m]', OTHER: 'x' } }));
    expect(settingsEnv(dir)).toEqual({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'owner', ANTHROPIC_DEFAULT_OPUS_MODEL: 'glm-5.3[1m]', OTHER: 'x' });
    expect(settingsEnv(join(dir, 'nope'))).toEqual({});
    // аккаунт службы — общая папка его собственная: гасить нечего
    expect(sharedSettingsEnv(undefined, dir)).toBeUndefined();
    // профиль со своей папкой — своя settings.json, не общая
    expect(sharedSettingsEnv({ CLAUDE_CONFIG_DIR: '/tmp/own' }, dir)).toBeUndefined();
    const shared = sharedSettingsEnv({ ANTHROPIC_API_KEY: 'sk-profile' }, dir)!;
    expect(routingEnvOverlay(shared, { PATH: '/bin', ANTHROPIC_API_KEY: 'sk-profile' })).toEqual({ ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_DEFAULT_OPUS_MODEL: '' });
    expect(routingEnvOverlay({ OTHER: 'x' }, { PATH: '/bin' })).toBeUndefined();
    expect(routingEnvOverlay(undefined, {})).toBeUndefined();
  });

  it('accountLaunchEnv: аккаунт службы — окружение хоста целиком; аккаунт со своим env — без кредов службы (урок 07.12), env профиля поверх; без своей папки — оверлей общей settings.json', () => {
    const dir = tmp();
    const data = join(dir, 'data');
    const shared = join(dir, 'shared');
    mkdirSync(join(data, 'profiles'), { recursive: true });
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: 'https://owner-gw.example', ANTHROPIC_AUTH_TOKEN: 'owner-token' } }));
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'zai' }, { name: 'sub', nativeAgents: true }, { name: 'own' }] }));
    writeFileSync(join(data, 'profiles', 'zai.env'), 'ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=zai-key\n');
    writeFileSync(join(data, 'profiles', 'sub.env'), 'CLAUDE_CONFIG_DIR=/tmp/sub/.claude\n');
    const profiles = new ProfileEnvs({ registryFile: join(data, 'profiles.json'), dir: join(data, 'profiles') });
    const baseEnv = { PATH: '/usr/bin', HOME: '/home/svc', ANTHROPIC_API_KEY: 'service-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:9' };
    // аккаунт службы: всё окружение хоста, оверлея нет (папка его собственная)
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: shared }, undefined)).toEqual({ env: baseEnv });
    // профиль-шлюз со своим env: ключ и адрес службы НЕ наследуются — только токен профиля; своей папки нет — общая
    // settings.json (шлюз владельца службы) гасится оверлеем со значениями профиля (CLI применяет settings.json поверх env)
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: shared }, 'zai')).toEqual({ env: { PATH: '/usr/bin', HOME: '/home/svc', ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'zai-key' }, routingEnv: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'zai-key' } });
    // профиль только с записью в реестре (env-файла нет): это аккаунт службы — его окружение целиком, оверлея нет (папка его собственная)
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: shared }, 'own')).toEqual({ env: baseEnv });
    // профиль со своей папкой — оверлея нет
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: shared }, 'sub')).toEqual({ env: { PATH: '/usr/bin', HOME: '/home/svc', CLAUDE_CONFIG_DIR: '/tmp/sub/.claude' } });
    // профиль со своим env-файлом, но без CLAUDE_CONFIG_DIR и с ключом: оверлей — значения аккаунта
    writeFileSync(join(data, 'profiles', 'own.env'), 'ANTHROPIC_API_KEY=own-key\n');
    expect(accountLaunchEnv({ profiles, baseEnv, sharedConfigDir: shared }, 'own')).toEqual({ env: { PATH: '/usr/bin', HOME: '/home/svc', ANTHROPIC_API_KEY: 'own-key' }, routingEnv: { ANTHROPIC_BASE_URL: '', ANTHROPIC_AUTH_TOKEN: '' } });
  });
});
