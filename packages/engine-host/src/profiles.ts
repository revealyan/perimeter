// Профили аккаунтов сервера (несколько аккаунтов на установку): реестр names — data/profiles.json, окружение каждого —
// data/profiles/<имя>.env (KEY=VALUE, 0600, ставит установщик: `perimeter-v2 account add`). Читаются лениво и
// перечитываются по mtime — профиль можно добавить без перезапуска хоста. Нет профиля/файла — undefined (сессия
// заводится с окружением службы, как без профиля).
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** KEY=VALUE построчно: пустые строки и # — мимо; кавычки вокруг значения снимаются; KEY — латиница, цифры, _ (как у env). */
export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const key = line.slice(0, i).trim().replace(/^export\s+/, '');
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(i + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2) || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

export interface ProfileEnvsOptions {
  /** реестр профилей (data/profiles.json): нужны только имена; нет файла — профилей нет */
  registryFile?: string;
  /** папка с <имя>.env (по умолчанию <папка реестра>/profiles) */
  dir?: string;
  log?: (line: string) => void;
}

export class ProfileEnvs {
  private readonly dir: string;
  private readonly log: (line: string) => void;
  private registryStamp = '';
  private names: string[] = [];
  private readonly stamps = new Map<string, string>();
  private readonly cache = new Map<string, Record<string, string> | null>();
  constructor(private readonly o: ProfileEnvsOptions) {
    this.dir = o.dir ?? (o.registryFile ? join(o.registryFile, '..') : '');
    this.log = o.log ?? (() => {});
  }
  /** Отпечаток файла (mtime, размер, inode): записали два раза за одну миллисекунду — размер/ino всё равно разошлись. */
  private stamp(path: string): string {
    try { const st = statSync(path); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return ''; }
  }

  /** Имена профилей из реестра (перечитывается, когда файл изменился). */
  list(): string[] {
    const path = this.o.registryFile;
    if (!path) return [];
    const st = this.stamp(path);
    if (st !== this.registryStamp) {
      this.registryStamp = st;
      this.names = [];
      if (st !== '') {
        try {
          const reg = JSON.parse(readFileSync(path, 'utf8')) as { profiles?: Array<{ name?: unknown }> };
          this.names = [...new Set((Array.isArray(reg.profiles) ? reg.profiles : []).map((p) => (p && typeof p.name === 'string' ? p.name : '')).filter((n): n is string => /^[a-z0-9][a-z0-9_-]{0,39}$/.test(n)))];
        } catch (e) { this.log(`[host] реестр профилей не читается: ${(e as Error).message}`); }
      }
    }
    return this.names;
  }
  /** Окружение профиля: реестр знает имя и файл на месте; иначе undefined. */
  envFor(name: string | undefined): Record<string, string> | undefined {
    if (!name || !this.dir || !this.list().includes(name)) return undefined;
    const file = join(this.dir, `${name}.env`);
    const st = this.stamp(file);
    if (this.stamps.get(file) !== st) {
      this.stamps.set(file, st);
      let env: Record<string, string> | null = null;
      if (st !== '') { try { env = parseEnvFile(readFileSync(file, 'utf8')); } catch { env = null; } }
      if (env === null) this.log(`[host] окружение профиля «${name}» не читается: ${file}`);
      this.cache.set(file, env);
    }
    return this.cache.get(file) ?? undefined;
  }
}
