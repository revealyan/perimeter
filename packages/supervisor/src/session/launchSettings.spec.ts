// Оверлей настроек запуска: флаги CLI + чужие креды общей папки (routingEnv); с секретами — файлом прав 0600,
// CLI получает путь (не JSON в командной строке); уборка каталога на старте supervisor.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultLaunchSettingsDir, launchSettingsDir, launchSettingsKey, sweepLaunchSettings, writeLaunchSettings } from './launchSettings.js';
import { flagSettings, settingsOption } from './sdk.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); dirs.push(d); return d; };

describe('flagSettings: чужие креды общей папки — в env оверлея рядом с лимитом ответа', () => {
  it('маршрутизация аккаунта сливается с лимитом ответа; пустой объект — не оверлей', () => {
    expect(flagSettings({ routingEnv: { ANTHROPIC_AUTH_TOKEN: 'B', ANTHROPIC_MODEL: '' }, outputTokens: 64_000, window: 400_000 }))
      .toEqual({ autoCompactWindow: 400_000, env: { CLAUDE_CODE_MAX_OUTPUT_TOKENS: '64000', ANTHROPIC_AUTH_TOKEN: 'B', ANTHROPIC_MODEL: '' } });
    expect(flagSettings({ routingEnv: { ANTHROPIC_BASE_URL: '' } })).toEqual({ env: { ANTHROPIC_BASE_URL: '' } });
    expect(flagSettings({ routingEnv: {} })).toBeUndefined();
    expect(flagSettings({})).toBeUndefined();
  });
});

describe('settingsOption: что фабрика отдаёт в Options.settings', () => {
  it('без секретов — объект, как раньше (флаги уезжают в командную строку сами по себе)', () => {
    expect(settingsOption({ ultracodeKeyword: false, window: 400_000 })).toEqual({ workflowKeywordTriggerEnabled: false, autoCompactWindow: 400_000 });
    expect(settingsOption({})).toBeUndefined();
  });

  it('с кредами аккаунта — путь к файлу 0600: флаги и env в нём, имя по ключу сессии; то же содержимое — файл не трогаем', () => {
    const dir = join(tmp('cc-launch-'), 'launch');
    const sess = { routingEnv: { ANTHROPIC_AUTH_TOKEN: 'secret-B', ANTHROPIC_BASE_URL: '' }, window: 400_000, ultracodeKeyword: false, launchSettings: { dir, key: 'sess 1/2' } };
    const path = settingsOption(sess);
    expect(typeof path).toBe('string');
    const file = path as unknown as string; // для SDK тип — объект настроек; строку он отдаёт CLI как путь
    expect(file).toBe(join(dir, 'sess_1_2.json'));
    expect(JSON.parse(readFileSync(file!, 'utf8'))).toEqual({ workflowKeywordTriggerEnabled: false, autoCompactWindow: 400_000, env: { ANTHROPIC_AUTH_TOKEN: 'secret-B', ANTHROPIC_BASE_URL: '' } });
    if (process.platform !== 'win32') {
      expect(statSync(file!).mode & 0o777).toBe(0o600);
      expect(statSync(dir).mode & 0o777).toBe(0o700);
    }
    // то же содержимое: mtime не меняется (Claude Code следит за файлами настроек); перезапись дала бы «сейчас»
    const before = Math.round(statSync(file!).mtimeMs) - 5000;
    utimesSync(file!, new Date(before), new Date(before));
    expect(settingsOption(sess)).toBe(file);
    expect(Math.abs(statSync(file!).mtimeMs - before)).toBeLessThan(1000);
    // другой ключ — другой файл; старый на месте (другая сессия)
    expect(settingsOption({ ...sess, launchSettings: { dir, key: 'sess-2' } })).toBe(join(dir, 'sess-2.json'));
    expect(readdirSync(dir).sort()).toEqual(['sess-2.json', 'sess_1_2.json']);
    // содержимое поменялось (ключ из UI) — перезаписан тем же путём, временных файлов не остаётся
    expect(settingsOption({ ...sess, routingEnv: { ANTHROPIC_AUTH_TOKEN: 'secret-C' } })).toBe(file);
    expect(JSON.parse(readFileSync(file!, 'utf8'))['env']).toEqual({ ANTHROPIC_AUTH_TOKEN: 'secret-C' });
    expect(readdirSync(dir).filter((n) => n.includes('.tmp'))).toEqual([]);
  });

  it('каталог и ключ по умолчанию: ~/.perimeter/launch, «session»', () => {
    expect(defaultLaunchSettingsDir()).toBe(join(homedir(), '.perimeter', 'launch'));
    expect(launchSettingsDir('/data')).toBe(join('/data', 'launch'));
    const dir = tmp('cc-launch-');
    expect(writeLaunchSettings(dir, '../../etc/x', { env: { A: '1' } })).toBe(join(dir, '.._.._etc_x.json'));
    expect(launchSettingsKey('a'.repeat(300)).length).toBe(120);
    expect(launchSettingsKey('***')).toBe('_'); // одна серия чужих символов — один знак
    expect(launchSettingsKey('*a*')).toBe('_a_');
  });
});

describe('sweepLaunchSettings: на старте supervisor каталог очищаем', () => {
  it('убирает json и временные, прочее не трогает; нет каталога — 0', () => {
    const dir = join(tmp('cc-launch-'), 'launch');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'a.json'), '{}');
    writeFileSync(join(dir, 'b.json.123.tmp'), '{}');
    writeFileSync(join(dir, 'notes.txt'), 'x');
    expect(sweepLaunchSettings(dir)).toBe(2);
    expect(readdirSync(dir)).toEqual(['notes.txt']);
    expect(sweepLaunchSettings(join(dir, 'nope'))).toBe(0);
    expect(existsSync(join(dir, 'nope'))).toBe(false);
  });
});
