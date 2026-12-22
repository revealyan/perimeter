// Настройки сервера «сколько живут сессии» (22.12, просьба владельца: «на v1 нет всё ещё настройки сколько живут
// сессии, а очень бы хотелось»). Хранилище — ~/.perimeter/server-settings.json (0600, атомарно, рядом с остальными
// данными): переживает рестарт supervisor'а. Умолчание — из окружения службы (PERIMETER_IDLE_TIMEOUT_MS), файл важнее.
// Применяются сразу: wss.ts (cmd:server.settings.set) → SessionManager.setIdleTimeout — таймеры простоя существующих
// спокойных сессий пересчитываются, без рестарта. Бета знает только idleTimeoutMs; поля теплоты (v2) не читает и не пишет.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { IDLE_TIMEOUT_MAX_MS, serverSettingsSchema, type ServerSettings, type ServerSettingsPatch } from '@perimeter/protocol';

export type { ServerSettings, ServerSettingsPatch };

/** Простой в границах настройки: целые мс 0…24 ч; иначе — RangeError словами (команда уже отвергнута схемой — это оборона без схемы). */
export function assertIdleTimeout(ms: unknown): number {
  if (typeof ms !== 'number' || !Number.isInteger(ms) || ms < 0 || ms > IDLE_TIMEOUT_MAX_MS) {
    throw new RangeError(`простой до остановки — целое число миллисекунд от 0 (никогда) до ${IDLE_TIMEOUT_MAX_MS} (24 ч): получено ${String(ms)}`);
  }
  return ms;
}

/** Что wss нужно от хранилища настроек: прочитать и поправить (подменяется в тестах и демо-сервере). */
export interface ServerSettingsLike {
  get(): ServerSettings;
  set(patch: ServerSettingsPatch): ServerSettings;
}

/**
 * Настройки в файле (нет файла — в памяти): умолчание — то, что дал владелец процесса (env), файл важнее env; файл
 * битый или не той формы — умолчание и строка в журнал, перезаписывается первым set. Запись: временный файл + rename,
 * права 0600 (новый файл; существующий — как был).
 */
export class ServerSettingsStore implements ServerSettingsLike {
  private val: ServerSettings;

  constructor(readonly file: string | undefined, defaults: ServerSettings, private readonly log: (line: string) => void = (l) => console.log(l)) {
    this.val = { idleTimeoutMs: assertIdleTimeout(defaults.idleTimeoutMs) };
    if (!file || !existsSync(file)) return;
    try {
      const parsed = serverSettingsSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
      if (parsed.success) this.val = { idleTimeoutMs: parsed.data.idleTimeoutMs };
      else this.log(`[settings] ${file} не той формы (${parsed.error.issues[0]?.message ?? 'битый'}), простой — ${this.val.idleTimeoutMs} мс из окружения`);
    } catch (err) {
      this.log(`[settings] ${file} не прочитан (${String((err as Error)?.message ?? err).slice(0, 120)}), простой — ${this.val.idleTimeoutMs} мс из окружения`);
    }
  }

  get(): ServerSettings { return { ...this.val }; }

  /** Правка переданных полей (бета — только idleTimeoutMs); запись в файл, если он есть. */
  set(patch: ServerSettingsPatch): ServerSettings {
    if (patch.idleTimeoutMs !== undefined) this.val = { idleTimeoutMs: assertIdleTimeout(patch.idleTimeoutMs) };
    if (this.file) {
      mkdirSync(dirname(this.file), { recursive: true });
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.val, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      renameSync(tmp, this.file);
      try { chmodSync(this.file, 0o600); } catch { /* Windows: права не по POSIX */ }
    }
    return this.get();
  }
}
