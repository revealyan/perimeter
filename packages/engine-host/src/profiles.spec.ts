// Профили аккаунтов на хосте: разбор KEY=VALUE-файла, ленивая загрузка env по реестру, перечитывание по mtime.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseEnvFile, parseProfiles, ProfileEnvs } from './profiles.js';

const dirs: string[] = [];
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'pm-profiles-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('parseEnvFile', () => {
  it('KEY=VALUE: комментарии и пустые — мимо, кавычки снимаются, export — снимается, мусорные ключи — пропуск', () => {
    expect(parseEnvFile('# комментарий\n\nANTHROPIC_BASE_URL=https://gw\nexport ANTHROPIC_AUTH_TOKEN="secret with spaces"\nMODEL=\'glm-5.4\'\nБАД=1\n=A\nX\n')).toEqual({ ANTHROPIC_BASE_URL: 'https://gw', ANTHROPIC_AUTH_TOKEN: 'secret with spaces', MODEL: 'glm-5.4' });
    expect(parseEnvFile('')).toEqual({});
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
  });

  it('записи профилей (ЭП-1): displayName, модель и тумблер delegate: false читаются из реестра, перечитываются без рестарта; делегирование по умолчанию включено всем', () => {
    expect(parseProfiles({ profiles: [{ name: 'yan', displayName: 'Ян ', model: '' }, { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]', delegate: false }, { name: 'yan', displayName: 'дубль' }, { name: 'Bad Name' }, { name: 'x', delegate: 'no' }, null] })).toEqual([
      { name: 'yan', displayName: 'Ян' },
      { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]', delegate: false },
      { name: 'x' },
    ]);
    expect(parseProfiles({ profiles: 'мимо' })).toEqual([]);
    expect(parseProfiles(null)).toEqual([]);
    const dir = tmp();
    const data = join(dir, 'data');
    mkdirSync(join(data, 'profiles'), { recursive: true });
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'yan' }, { name: 'kodex', delegate: false }] }));
    const p = new ProfileEnvs({ registryFile: join(data, 'profiles.json'), dir: join(data, 'profiles') });
    expect(p.views()).toEqual([{ name: 'yan' }, { name: 'kodex', delegate: false }]);
    expect(p.list()).toEqual(['yan', 'kodex']);
    expect(p.delegateAllowed('yan')).toBe(true);
    expect(p.delegateAllowed('kodex')).toBe(false);
    expect(p.delegateAllowed('nope')).toBe(true);
    expect(p.delegateAllowed(undefined)).toBe(true); // аккаунт службы — без записи в реестре
    // выключили yan руками, kodex включили — без рестарта
    writeFileSync(join(data, 'profiles.json'), JSON.stringify({ profiles: [{ name: 'yan', delegate: false }, { name: 'kodex', delegate: true }] }));
    expect(p.delegateAllowed('yan')).toBe(false);
    expect(p.delegateAllowed('kodex')).toBe(true);
    expect(p.envFor('kodex')).toBeUndefined(); // env по-прежнему отдельным файлом
    expect(new ProfileEnvs({}).views()).toEqual([]);
  });
});
