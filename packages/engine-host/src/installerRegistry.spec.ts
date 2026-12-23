// Установщик и единая форма реестра (ЭП-3): `perimeter-v2 account add/remove` пишут data/profiles.json встроенным node-скриптом
// (deploy/v2/perimeter-v2-server.sh). Здесь он вынут из скрипта и исполнен на настоящем файле — без e2e-install: запись,
// которую пишет установщик, должна читаться и хостом (parseProfiles хоста), и хабом (parseProfiles хаба); при повторном add
// флаги записи (tasks, delegate, nativeAgents, ultracode, outputTokens, compactWindow — правлены из окна) сохраняются.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { parseProfiles as hubParse } from '@perimeter/hub';
import { parseProfiles as hostParse } from './profiles.js';

const script = fileURLToPath(new URL('../../../deploy/v2/perimeter-v2-server.sh', import.meta.url));
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Встроенные node-скрипты установщика в порядке появления: текст между `<<'NODE'` и строкой `NODE`. */
function nodeSnippets(): string[] {
  const lines = read(script).split('\n');
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]!.includes("<<'NODE'")) continue;
    const body: string[] = [];
    for (let j = i + 1; j < lines.length && lines[j] !== 'NODE'; j++) body.push(lines[j]!);
    out.push(`${body.join('\n')}\n`);
    i += body.length;
  }
  return out;
}
// CRLF → LF: на windows-раннере checkout с autocrlf даёт \r\n — разбор строк «NODE» по точному совпадению ломался
const read = (p: string): string => readFileSync(p, 'utf8').replace(/\r\n/g, '\n');

describe('perimeter-v2 account add/remove: запись реестра установщика — та же форма, что читают хост и хаб', () => {
  it('account add: имя, описание, модель по умолчанию и модели из файла → { profiles: [запись] }; читается хостом и хабом; файл modes: реестр без секретов', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-installer-')); dirs.push(dir);
    const registry = join(dir, 'profiles.json');
    const models = join(dir, 'm.json');
    writeFileSync(models, JSON.stringify({ default: 'glm-5.3[1m]', models: [{ id: 'glm-5.3[1m]', label: 'GLM', description: 'главная' }, { id: 'glm-5.3-flash' }, { id: 'glm-5.3[1m]', label: 'дубль' }, { bad: true }] }));
    const [add, remove] = nodeSnippets();
    expect(add).toMatch(/reg\.profiles = \[\.\.\.reg\.profiles\.filter/);
    expect(remove).toMatch(/filter\(\(p\) => p && p\.name !== name\)/);
    // как в установщике: node - <реестр> <имя> <описание> <файл моделей> — скрипт на stdin
    execFileSync(process.execPath, ['-', registry, 'zai', 'z.ai · GLM', models], { input: add });
    const raw = JSON.parse(read(registry));
    expect(raw).toEqual({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai · GLM', models: [{ id: 'glm-5.3[1m]', label: 'GLM', description: 'главная' }, { id: 'glm-5.3-flash' }], model: 'glm-5.3[1m]' }] });
    expect(read(registry)).not.toMatch(/sk-|TOKEN|KEY/);
    expect(hostParse(raw)).toEqual([{ name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai · GLM', model: 'glm-5.3[1m]', models: [{ id: 'glm-5.3[1m]', label: 'GLM', description: 'главная' }, { id: 'glm-5.3-flash' }] }]);
    expect(hubParse(raw)).toEqual([{ name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai · GLM', model: 'glm-5.3[1m]', models: [{ id: 'glm-5.3[1m]', label: 'GLM', description: 'главная' }, { id: 'glm-5.3-flash' }] }]);
    // вторая запись рядом, чужие поля реестра и записей целы; account remove убирает только свою
    writeFileSync(registry, JSON.stringify({ ...raw, version: 9, profiles: [...raw.profiles, { name: 'an', note: 'чужое' }] }));
    execFileSync(process.execPath, ['-', registry, 'an'], { input: remove });
    expect(JSON.parse(read(registry))).toEqual({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai · GLM', models: [{ id: 'glm-5.3[1m]', label: 'GLM', description: 'главная' }, { id: 'glm-5.3-flash' }], model: 'glm-5.3[1m]' }], version: 9 });
  });

  it('повторный add того же имени: флаги записи (правлены из окна cmd:profile.update) сохраняются, список моделей и модель — по новому файлу («-» — пусто, без модели)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pm-installer-')); dirs.push(dir);
    const registry = join(dir, 'profiles.json');
    const models = join(dir, 'm.json');
    writeFileSync(registry, JSON.stringify({ profiles: [{ name: 'zai', displayName: 'старое', model: 'glm-5.3', models: [{ id: 'glm-5.3' }], modelsAt: 1, modelsFrom: 'provider', tasks: false, delegate: false, nativeAgents: true, ultracode: false, outputTokens: { default: 32_000 }, compactWindow: 150_000 }] }));
    const [add] = nodeSnippets();
    // «-» (файла моделей нет): папки models.json нет → модели пусты, модель снята, флаги целы
    execFileSync(process.execPath, ['-', registry, 'zai', '', join(dir, 'nope.json')], { input: add });
    expect(JSON.parse(read(registry))).toEqual({ profiles: [{ name: 'zai', displayName: 'старое', models: [], tasks: false, delegate: false, nativeAgents: true, ultracode: false, outputTokens: { default: 32_000 }, compactWindow: 150_000 }] });
    // с файлом моделей и описанием: описание и модели новые, метки auto-списка сняты (список ручной), флаги целы
    writeFileSync(models, JSON.stringify({ default: 'glm-5.4', models: [{ id: 'glm-5.4' }] }));
    execFileSync(process.execPath, ['-', registry, 'zai', 'z.ai', models], { input: add });
    expect(JSON.parse(read(registry))).toEqual({ profiles: [{ name: 'zai', displayName: 'z.ai', description: 'z.ai', models: [{ id: 'glm-5.4' }], model: 'glm-5.4', tasks: false, delegate: false, nativeAgents: true, ultracode: false, outputTokens: { default: 32_000 }, compactWindow: 150_000 }] });
    expect(hubParse(JSON.parse(read(registry)))[0]).toMatchObject({ name: 'zai', model: 'glm-5.4', tasks: false, delegate: false, nativeAgents: true, ultracode: false, outputTokens: { default: 32_000 }, compactWindow: 150_000 });
  });
});
