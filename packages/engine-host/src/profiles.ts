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

/** Запись профиля реестра (data/profiles.json), как её видит хост: имя, человекочитаемое имя, модель, тумблер делегирования. */
export interface ProfileView {
  name: string;
  displayName?: string;
  model?: string;
  /** делегирование сабагентов аккаунту: по умолчанию включено (ЭП-1); false — выключено */
  delegate?: boolean;
}

/** Что делегирование (delegate.ts) нужно от реестра аккаунтов: записи и тумблер. */
export interface DelegateProfiles {
  /** записи профилей (для описания инструмента — модели видно, кому можно делегировать) */
  views(): ProfileView[];
  /** делегирование разрешено аккаунту: по умолчанию да; у записи профиля delegate: false — нет. undefined — аккаунт службы */
  delegateAllowed(name: string | undefined): boolean;
}

const NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim() : undefined);

/** Записи реестра: имена — по правилу NAME, дубль имени — пропуск; displayName/model — непустые строки, delegate — только явный false. */
export function parseProfiles(raw: unknown): ProfileView[] {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { profiles?: unknown }).profiles)) return [];
  const out: ProfileView[] = [];
  for (const p of (raw as { profiles: unknown[] }).profiles) {
    if (typeof p !== 'object' || p === null) continue;
    const r = p as Record<string, unknown>;
    const name = str(r['name']);
    if (!name || !NAME.test(name) || out.some((x) => x.name === name)) continue;
    const displayName = str(r['displayName']);
    const model = str(r['model']);
    out.push({ name, ...(displayName !== undefined ? { displayName } : {}), ...(model !== undefined ? { model } : {}), ...(r['delegate'] === false ? { delegate: false } : {}) });
  }
  return out;
}

export class ProfileEnvs implements DelegateProfiles {
  private readonly dir: string;
  private readonly log: (line: string) => void;
  private registryStamp = '';
  private entries: ProfileView[] = [];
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

  /** Записи профилей из реестра (перечитывается, когда файл изменился): имя, displayName, модель, тумблер delegate. */
  views(): ProfileView[] {
    const path = this.o.registryFile;
    if (!path) return [];
    const st = this.stamp(path);
    if (st !== this.registryStamp) {
      this.registryStamp = st;
      this.entries = [];
      if (st !== '') {
        try { this.entries = parseProfiles(JSON.parse(readFileSync(path, 'utf8'))); }
        catch (e) { this.log(`[host] реестр профилей не читается: ${(e as Error).message}`); }
      }
    }
    return this.entries;
  }

  /** Имена профилей из реестра (перечитывается, когда файл изменился). */
  list(): string[] { return this.views().map((p) => p.name); }

  /** Делегирование сабагентов аккаунту: по умолчанию включено; выключено только явным delegate: false в записи профиля. */
  delegateAllowed(name: string | undefined): boolean {
    return name === undefined || this.views().find((p) => p.name === name)?.delegate !== false;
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
