// Настройки хоста «сколько живут сессии» (22.12, просьба владельца; scope-v1 принцип 6: «N и M — в настройках»).
// Хранилище — <данные>/server.json (0600, атомарно): переживает рестарт хоста; умолчания — из окружения службы
// (PERIMETER_IDLE_MS, PERIMETER_WARM_IDLE_MS, PERIMETER_WARM_MIN_FREE_MB, PERIMETER_WARM_HEAVY_MB — host-main.ts), файл
// важнее env. Применяются сразу: драйвер (SessionDriver.serverSettings) пересчитывает таймеры простоя спокойных сессий
// и параметры теплоты (проверка памяти идёт по текущим значениям), без рестарта хоста.
// Файл — { idleMs, warmIdleMs, warmMinFreeMb, warmHeavyMb } (слова host-main); на проводе (cmd:server.settings, hello,
// ack hello, host.attach) — форма protocol/serverSettingsSchema: idleTimeoutMs + warm* (бета знает только idleTimeoutMs).
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { IDLE_TIMEOUT_MAX_MS, SERVER_MB_MAX, serverSettingsSchema, type ServerSettings, type ServerSettingsPatch } from '@perimeter/protocol';

export type { ServerSettings, ServerSettingsPatch };

/** Настройки хоста словами файла: простой до остановки (мс, 0 — никогда), N (мс), порог свободной памяти (МБ), M (МБ, 0 — смотреть всех). */
export interface HostServerSettings {
  idleMs: number;
  warmIdleMs: number;
  warmMinFreeMb: number;
  warmHeavyMb: number;
}

const int = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;

/** Умолчания из окружения службы (host-main.ts): переменные без значений — как раньше (0 / 10 мин / 300 / 0). */
export function hostSettingsFromEnv(env: Record<string, string | undefined>): HostServerSettings {
  const num = (k: string, dflt: number): number => { const v = env[k]; if (v === undefined || v.trim() === '') return dflt; const n = Number(v); return Number.isFinite(n) && n >= 0 ? n : dflt; };
  return normalizeHostSettings({
    idleMs: num('PERIMETER_IDLE_MS', 0),
    warmIdleMs: num('PERIMETER_WARM_IDLE_MS', 600_000),
    warmMinFreeMb: num('PERIMETER_WARM_MIN_FREE_MB', 300),
    warmHeavyMb: num('PERIMETER_WARM_HEAVY_MB', 0),
  });
}

/** В границах протокола (иначе — ошибка словами: env службы задали криво; файл и кадры проверяет схема). */
export function normalizeHostSettings(s: HostServerSettings): HostServerSettings {
  if (!int(s.idleMs, IDLE_TIMEOUT_MAX_MS)) throw new RangeError(`idleMs: целое число миллисекунд от 0 до ${IDLE_TIMEOUT_MAX_MS} (24 ч), получено ${String(s.idleMs)}`);
  if (!int(s.warmIdleMs, IDLE_TIMEOUT_MAX_MS)) throw new RangeError(`warmIdleMs: целое число миллисекунд от 0 до ${IDLE_TIMEOUT_MAX_MS} (24 ч), получено ${String(s.warmIdleMs)}`);
  if (!int(s.warmMinFreeMb, SERVER_MB_MAX)) throw new RangeError(`warmMinFreeMb: целое число МБ от 0 до ${SERVER_MB_MAX}, получено ${String(s.warmMinFreeMb)}`);
  if (!int(s.warmHeavyMb, SERVER_MB_MAX)) throw new RangeError(`warmHeavyMb: целое число МБ от 0 до ${SERVER_MB_MAX}, получено ${String(s.warmHeavyMb)}`);
  return { idleMs: s.idleMs, warmIdleMs: s.warmIdleMs, warmMinFreeMb: s.warmMinFreeMb, warmHeavyMb: s.warmHeavyMb };
}

/** Форма провода (protocol): все четыре поля заполнены. */
export function toWire(s: HostServerSettings): ServerSettings {
  return { idleTimeoutMs: s.idleMs, warmIdleMs: s.warmIdleMs, warmMinFreeMb: s.warmMinFreeMb, warmHeavyMb: s.warmHeavyMb };
}

/** Правка провода → настройки хоста поверх текущих; поле вне границ — RangeError (схема кадра отвергла бы раньше). */
export function applyWire(cur: HostServerSettings, patch: ServerSettingsPatch): HostServerSettings {
  const merged: HostServerSettings = {
    idleMs: patch.idleTimeoutMs ?? cur.idleMs,
    warmIdleMs: patch.warmIdleMs ?? cur.warmIdleMs,
    warmMinFreeMb: patch.warmMinFreeMb ?? cur.warmMinFreeMb,
    warmHeavyMb: patch.warmHeavyMb ?? cur.warmHeavyMb,
  };
  // лишняя проверка схемой — те же границы, что у кадра (одно место правды)
  const parsed = serverSettingsSchema.safeParse(toWire(merged));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RangeError(`${issue?.path.join('.') ?? 'настройки'}: ${issue?.message ?? 'вне диапазона'}`);
  }
  return normalizeHostSettings(merged);
}

/** Что драйверу нужно от хранилища: прочитать и поправить (в памяти — когда файла нет). */
export interface ServerSettingsStoreLike {
  get(): HostServerSettings;
  set(patch: ServerSettingsPatch): HostServerSettings;
}

/** Настройки в файле (нет файла — в памяти): файл важнее умолчаний; битый — умолчание и строка в журнал. */
export class HostServerSettingsStore implements ServerSettingsStoreLike {
  private val: HostServerSettings;

  constructor(readonly file: string | undefined, defaults: HostServerSettings, private readonly log: (line: string) => void = (l) => console.log(l)) {
    this.val = normalizeHostSettings(defaults);
    if (!file || !existsSync(file)) return;
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      // файл — слова host-main; лишние поля (писал другой выпуск) игнорируются, формы провода (idleTimeoutMs) — тоже читается
      const s: HostServerSettings = {
        idleMs: typeof raw['idleMs'] === 'number' ? raw['idleMs'] : typeof raw['idleTimeoutMs'] === 'number' ? raw['idleTimeoutMs'] : this.val.idleMs,
        warmIdleMs: typeof raw['warmIdleMs'] === 'number' ? raw['warmIdleMs'] : this.val.warmIdleMs,
        warmMinFreeMb: typeof raw['warmMinFreeMb'] === 'number' ? raw['warmMinFreeMb'] : this.val.warmMinFreeMb,
        warmHeavyMb: typeof raw['warmHeavyMb'] === 'number' ? raw['warmHeavyMb'] : this.val.warmHeavyMb,
      };
      this.val = normalizeHostSettings(s);
    } catch (err) {
      this.log(`[settings] ${file} не прочитан или вне диапазона (${String((err as Error)?.message ?? err).slice(0, 120)}) — умолчания из окружения`);
    }
  }

  get(): HostServerSettings { return { ...this.val }; }

  /** Правка переданных полей; запись в файл (0600), если он есть. Вне диапазона — RangeError, ничего не меняется. */
  set(patch: ServerSettingsPatch): HostServerSettings {
    const next = applyWire(this.val, patch);
    this.val = next;
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.val, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.file);
      try { chmodSync(this.file, 0o600); } catch { /* Windows */ }
    }
    return this.get();
  }
}

/** Хранилище в памяти с умолчаниями (тесты, хост без файла). */
export class MemoryServerSettingsStore implements ServerSettingsStoreLike {
  constructor(private val: HostServerSettings) { this.val = normalizeHostSettings(val); }
  get(): HostServerSettings { return { ...this.val }; }
  set(patch: ServerSettingsPatch): HostServerSettings { this.val = applyWire(this.val, patch); return this.get(); }
}
