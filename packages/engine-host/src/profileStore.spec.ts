// Запись реестра профилей (ЭП-3): ProfileStore — создание, правка, удаление, модели, замена ключа; атомарно, права
// сохраняются (новый реестр 0600, env — всегда 0600), чужие поля записей целы, битый реестр — ошибка до изменений;
// шаблоны аккаунтов на ключе (profileFromTemplate) — как в бете. Прочитать написанное — ProfileEnvs (по mtime).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KEY_TEMPLATES, ProfileEnvs, ProfileFileError, ProfileStore, envFileText, parseEnvFile, profileFromTemplate, randomSlug } from './profiles.js';

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'pm-store-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const mode = (p: string): number => statSync(p).mode & 0o777;

function rig(): { data: string; file: string; store: ProfileStore; envs: ProfileEnvs } {
  const data = join(tmp(), 'data');
  mkdirSync(data, { recursive: true });
  // папку env-файлов не создаём заранее: её создаёт writeEnv с правами 0700
  const file = join(data, 'profiles.json');
  const store = new ProfileStore({ registryFile: file, log: () => undefined });
  const envs = new ProfileEnvs({ registryFile: file, dir: store.dir });
  return { data, file, store, envs };
}

describe('ProfileStore: реестр и env-файлы', () => {
  it('создать: запись нормализована, env — файл 0600 (папка 0700), реестр читается ProfileEnvs сразу; имя занято — ошибка; ключ в реестре не появляется', () => {
    const r = rig();
    const { record, env } = profileFromTemplate({ name: 'zai', template: 'zai', apiKey: 'zai-secret-key-ABCD' });
    const made = r.store.create({ ...record, displayName: 'z.ai · GLM', note: 'чужое поле' }, envFileText(env));
    expect(made).toEqual({ name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', ultracode: false });
    expect(JSON.parse(readFileSync(r.file, 'utf8'))).toEqual({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', ultracode: false }] });
    expect(existsSync(r.store.envFile('zai'))).toBe(true);
    expect(mode(r.store.envFile('zai'))).toBe(0o600);
    expect(mode(r.store.dir)).toBe(0o700);
    expect(mode(r.file)).toBe(0o600);
    expect(readFileSync(r.file, 'utf8')).not.toContain('zai-secret-key');
    expect(parseEnvFile(readFileSync(r.store.envFile('zai'), 'utf8'))).toEqual({ ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'zai-secret-key-ABCD' });
    expect(r.envs.list()).toEqual(['zai']);
    expect(r.envs.envFor('zai')?.['ANTHROPIC_AUTH_TOKEN']).toBe('zai-secret-key-ABCD');
    expect(() => r.store.create({ name: 'zai' })).toThrow(/уже есть/);
    // без env (подписка в общей папке) — файла нет
    r.store.create({ name: 'sub', displayName: 'alex@example.com' });
    expect(existsSync(r.store.envFile('sub'))).toBe(false);
    expect(r.envs.list()).toEqual(['zai', 'sub']);
  });

  it('правка: только переданные поля, null убирает, чужие поля и другие записи целы; права реестра сохраняются (0644 установщика); записи нет — ошибка; outputTokens по усилию', () => {
    const r = rig();
    writeFileSync(r.file, JSON.stringify({ version: 7, profiles: [{ name: 'zai', displayName: 'z', env: 'нет — секреты не здесь', tasks: true }, { name: 'sub', displayName: 'alex', configDir: '/x' }] }), { mode: 0o644 });
    r.store.update('zai', { displayName: 'z.ai · GLM', tasks: false, ultracode: false, maxOutput: 32_000, maxOutputHigh: 64_000, compactWindow: 150_000, model: 'glm-5.3' });
    const raw = JSON.parse(readFileSync(r.file, 'utf8')) as { version: number; profiles: Array<Record<string, unknown>> };
    expect(raw.version).toBe(7);
    expect(raw.profiles[0]).toEqual({ name: 'zai', displayName: 'z.ai · GLM', env: 'нет — секреты не здесь', tasks: false, ultracode: false, outputTokens: { default: 32_000, high: 64_000 }, compactWindow: 150_000, model: 'glm-5.3' });
    expect(raw.profiles[1]).toEqual({ name: 'sub', displayName: 'alex', configDir: '/x' });
    expect(mode(r.file)).toBe(0o644);
    expect(r.store.update('zai', { maxOutput: null, compactWindow: null, model: null })).toMatchObject({ name: 'zai', outputTokens: { high: 64_000 } });
    expect(r.store.update('zai', { maxOutputHigh: null })).toEqual({ name: 'zai', displayName: 'z.ai · GLM', tasks: false, ultracode: false });
    expect(() => r.store.update('nope', { tasks: false })).toThrow(/нет/);
    expect(r.envs.view('zai')).toEqual({ name: 'zai', displayName: 'z.ai · GLM', tasks: false, ultracode: false });
  });

  it('удалить: запись и env-файл уходят, другие целы; неизвестное — false; битый реестр — ProfileFileError до всяких изменений', () => {
    const r = rig();
    r.store.create({ name: 'a' }, 'K=1\n');
    r.store.create({ name: 'b' }, 'K=2\n');
    expect(r.store.remove('a')).toBe(true);
    expect(existsSync(r.store.envFile('a'))).toBe(false);
    expect(r.envs.list()).toEqual(['b']);
    expect(r.store.remove('a')).toBe(false);
    writeFileSync(r.file, '{ битый');
    expect(() => r.store.remove('b')).toThrow(ProfileFileError);
    expect(() => r.store.create({ name: 'c' })).toThrow(ProfileFileError);
    expect(readFileSync(r.file, 'utf8')).toBe('{ битый'); // не затёрли
    writeFileSync(r.file, JSON.stringify({ profiles: 'мимо' }));
    expect(() => r.store.update('b', { tasks: false })).toThrow(ProfileFileError);
  });

  it('модели и ключ: setModels кладёт список с меткой времени и источником (info: modelsSource auto); replaceKey меняет ключ в env-файле (та же переменная), файл остаётся 0600', () => {
    const r = rig();
    r.store.create({ name: 'gw', model: 'x' }, 'ANTHROPIC_AUTH_TOKEN=old-key-123456\nCLAUDE_CONFIG_DIR=/tmp/gw\n');
    r.store.setModels('gw', [{ id: 'glm-5.3' }, { id: 'glm-5.4' }], 'provider');
    expect(r.envs.view('gw')).toEqual({ name: 'gw', model: 'x', models: [{ id: 'glm-5.3' }, { id: 'glm-5.4' }], modelsAt: expect.any(Number), modelsFrom: 'provider' });
    r.store.replaceKey('gw', 'new-key-7890');
    expect(parseEnvFile(readFileSync(r.store.envFile('gw'), 'utf8'))).toEqual({ ANTHROPIC_AUTH_TOKEN: 'new-key-7890', CLAUDE_CONFIG_DIR: '/tmp/gw' });
    expect(mode(r.store.envFile('gw'))).toBe(0o600);
    // env-файла не было — создаётся с AUTH_TOKEN
    r.store.create({ name: 'fresh' });
    r.store.replaceKey('fresh', 'k-1234567890');
    expect(parseEnvFile(readFileSync(r.store.envFile('fresh'), 'utf8'))).toEqual({ ANTHROPIC_AUTH_TOKEN: 'k-1234567890' });
    expect(r.store.readEnvText('nope')).toBeUndefined();
    expect(r.store.removeEnv('fresh')).toBeUndefined();
    expect(existsSync(r.store.envFile('fresh'))).toBe(false);
  });
});

describe('шаблоны аккаунтов на ключе (profileFromTemplate)', () => {
  it('z.ai: Bearer-ключ, адрес, модель glm-5.3, без ultracode; Anthropic: x-api-key, без адреса, ultracode есть; custom — свой адрес (нет — ошибка); claude-token — своя папка', () => {
    expect(profileFromTemplate({ name: 'zai', template: 'zai', apiKey: 'k' })).toEqual({
      record: { name: 'zai', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', ultracode: false },
      env: { ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic', ANTHROPIC_AUTH_TOKEN: 'k' },
    });
    expect(profileFromTemplate({ name: 'an', template: 'anthropic', apiKey: 'k', displayName: 'Ян' })).toEqual({
      record: { name: 'an', displayName: 'Ян', description: 'ключ Anthropic API', ultracode: true },
      env: { ANTHROPIC_API_KEY: 'k' },
    });
    expect(profileFromTemplate({ name: 'gw', template: 'custom', apiKey: 'k', baseUrl: 'https://gw.example', models: [{ id: 'm1' }] })).toEqual({
      record: { name: 'gw', description: 'свой адрес (совместимый с Anthropic API)', model: 'm1', models: [{ id: 'm1' }], ultracode: false },
      env: { ANTHROPIC_BASE_URL: 'https://gw.example', ANTHROPIC_AUTH_TOKEN: 'k' },
    });
    expect(() => profileFromTemplate({ name: 'gw', template: 'custom', apiKey: 'k' })).toThrow(/нужен адрес/);
    expect(profileFromTemplate({ name: 'tok', template: 'claude-token', apiKey: 'sk-ant-oat01-x', configDir: '/tmp/tok/.claude' })).toEqual({
      record: { name: 'tok', description: 'подписка Claude · токен', ultracode: true },
      env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-x', CLAUDE_CONFIG_DIR: '/tmp/tok/.claude' },
    });
    expect(KEY_TEMPLATES.zai.checkModel).toBe('glm-5.3-flash');
    expect(randomSlug()).toMatch(/^[a-z0-9]{1,6}$/);
  });
});
