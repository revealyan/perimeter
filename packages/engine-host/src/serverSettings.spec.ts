// Хранилище настроек хоста «сколько живут сессии» (22.12): data/server.json — умолчания из env службы, файл важнее,
// 0600 и атомарно, битый — умолчание и строка в журнал; форма файла (idleMs…) ↔ форма провода (idleTimeoutMs + warm*);
// правка вне диапазона — RangeError и ничего не меняется.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { expectMode } from '../../../test/fs.js';
import { HostServerSettingsStore, MemoryServerSettingsStore, applyWire, hostSettingsFromEnv, normalizeHostSettings, toWire, type HostServerSettings } from './serverSettings.js';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => { const d = mkdtempSync(join(tmpdir(), 'host-settings-')); dirs.push(d); return d; };
const base: HostServerSettings = { idleMs: 0, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 };

describe('hostSettingsFromEnv / normalizeHostSettings / toWire', () => {
  it('переменные службы — умолчания как раньше (0 / 10 мин / 300 МБ / 0); пустые и битые — как без них', () => {
    expect(hostSettingsFromEnv({})).toEqual(base);
    expect(hostSettingsFromEnv({ PERIMETER_IDLE_MS: '5000', PERIMETER_WARM_IDLE_MS: '60000', PERIMETER_WARM_MIN_FREE_MB: '500', PERIMETER_WARM_HEAVY_MB: '256' })).toEqual({ idleMs: 5000, warmIdleMs: 60_000, warmMinFreeMb: 500, warmHeavyMb: 256 });
    expect(hostSettingsFromEnv({ PERIMETER_IDLE_MS: ' ', PERIMETER_WARM_IDLE_MS: 'много', PERIMETER_WARM_MIN_FREE_MB: '-1' })).toEqual(base);
    expect(toWire({ idleMs: 1, warmIdleMs: 2, warmMinFreeMb: 3, warmHeavyMb: 4 })).toEqual({ idleTimeoutMs: 1, warmIdleMs: 2, warmMinFreeMb: 3, warmHeavyMb: 4 });
    for (const bad of [{ ...base, idleMs: 86_400_001 }, { ...base, warmIdleMs: -1 }, { ...base, warmMinFreeMb: 1.5 }, { ...base, warmHeavyMb: 1024 * 1024 + 1 }]) expect(() => normalizeHostSettings(bad), JSON.stringify(bad)).toThrow(RangeError);
    expect(normalizeHostSettings({ ...base, idleMs: 86_400_000, warmHeavyMb: 1024 * 1024 })).toEqual({ idleMs: 86_400_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 1024 * 1024 });
  });

  it('applyWire: переданные поля поверх текущих, остальных не касается; вне диапазона — RangeError с именем поля', () => {
    expect(applyWire(base, { idleTimeoutMs: 1000 })).toEqual({ ...base, idleMs: 1000 });
    expect(applyWire(base, {})).toEqual(base);
    expect(applyWire(base, { warmHeavyMb: 300, warmMinFreeMb: 1000 })).toEqual({ ...base, warmMinFreeMb: 1000, warmHeavyMb: 300 });
    expect(() => applyWire(base, { idleTimeoutMs: 86_400_001 })).toThrow(/idleTimeoutMs/);
    expect(() => applyWire(base, { warmIdleMs: -1 })).toThrow(/warmIdleMs/);
  });
});

describe('HostServerSettingsStore: data/server.json', () => {
  it('без файла — умолчание (env) в памяти; set меняет и пишет файл 0600 ({ idleMs, warmIdleMs, warmMinFreeMb, warmHeavyMb }); пустая правка — ничего', () => {
    const dir = tmp();
    const file = join(dir, 'nested', 'server.json');
    const s = new HostServerSettingsStore(file, base, () => undefined);
    expect(s.get()).toEqual(base);
    expect(existsSync(file)).toBe(false);
    expect(s.set({ idleTimeoutMs: 2 * 60 * 60_000, warmHeavyMb: 128 })).toEqual({ ...base, idleMs: 7_200_000, warmHeavyMb: 128 });
    expect(existsSync(file)).toBe(true);
    expectMode(file, 0o600);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ idleMs: 7_200_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 128 });
    expect(s.set({})).toEqual({ ...base, idleMs: 7_200_000, warmHeavyMb: 128 });
    expect(() => s.set({ warmMinFreeMb: -1 })).toThrow(RangeError);
    expect(JSON.parse(readFileSync(file, 'utf8')).warmMinFreeMb).toBe(300);
  });

  it('файл есть — важнее умолчаний нового процесса; лишние поля и форма провода читаются; битый/вне диапазона — умолчание и строка в журнал', () => {
    const dir = tmp();
    const file = join(dir, 'server.json');
    writeFileSync(file, JSON.stringify({ idleMs: 42, warmIdleMs: 1, warmMinFreeMb: 2, warmHeavyMb: 3, extra: 'x' }, null, 2));
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect(new HostServerSettingsStore(file, base, log).get()).toEqual({ idleMs: 42, warmIdleMs: 1, warmMinFreeMb: 2, warmHeavyMb: 3 });
    expect(lines).toEqual([]);
    writeFileSync(file, JSON.stringify({ idleTimeoutMs: 7, warmIdleMs: 8 }));
    expect(new HostServerSettingsStore(file, base, log).get()).toEqual({ idleMs: 7, warmIdleMs: 8, warmMinFreeMb: 300, warmHeavyMb: 0 });
    writeFileSync(file, '{ не json');
    expect(new HostServerSettingsStore(file, base, log).get()).toEqual(base);
    writeFileSync(file, JSON.stringify({ idleMs: -1 }));
    expect(new HostServerSettingsStore(file, base, log).get()).toEqual(base);
    expect(lines.length).toBe(2);
    for (const l of lines) expect(l).toContain('[settings]');
    // умолчание вне диапазона — ошибка (env службы задали криво)
    expect(() => new HostServerSettingsStore(file, { ...base, idleMs: -1 }, log)).toThrow(RangeError);
    // файл с другими правами — после set 0600
    writeFileSync(file, '{}', { mode: 0o644 });
    new HostServerSettingsStore(file, base, log).set({ idleTimeoutMs: 1 });
    expectMode(file, 0o600); // файл с другими правами — после set 0600
  });

  it('в памяти (стенд, тесты): без файла, как хранилище', () => {
    const m = new MemoryServerSettingsStore(base);
    expect(m.set({ idleTimeoutMs: 5 })).toEqual({ ...base, idleMs: 5 });
    expect(m.get()).toEqual({ ...base, idleMs: 5 });
    expect(() => m.set({ warmHeavyMb: 1024 * 1024 + 1 })).toThrow(RangeError);
    expect(() => new MemoryServerSettingsStore({ ...base, warmIdleMs: -5 })).toThrow(RangeError);
  });
});
