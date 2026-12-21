// Профили аккаунтов сервера (несколько аккаунтов на установку; этап 3.5, ЭП-3 — паритет с бетой):
// реестр — data/profiles.json в единой форме записи (protocol/profile.ts · ProfileRecord: имя, подпись, описание,
// модель, модели и флаги tasks / delegate / nativeAgents / ultracode / outputTokens / compactWindow) — её читают и
// хост, и хаб, пишут установщик (`perimeter-v2 account add`), приложение и сам хост (cmd:profile.add/update/remove).
// Окружение каждого аккаунта — data/profiles/<имя>.env (KEY=VALUE, 0600): ключ/токен, адрес шлюза, CLAUDE_CONFIG_DIR;
// его читает только хост — при запуске сессии, входе и проверке ключа; наружу не уходит (клиенту — keyHint).
// Читаются лениво и перечитываются по mtime — профиль можно добавить без перезапуска хоста. Нет профиля/файла — undefined
// (сессия заводится с окружением службы, как без профиля).
//
// Изоляция кредов (урок 07.12 беты, profilesCli.spec): Options.env SDK ЗАМЕНЯЕТ окружение субпроцесса целиком, поэтому
// наследуем окружение хоста (PATH, HOME…) и кладём профиль поверх; аккаунт с собственным env не наследует креды и адрес
// службы (ACCOUNT_CRED_ENV) — иначе Claude Code кладёт в запрос ОБА заголовка (x-api-key от службы и Authorization от
// профиля) и шлёт на адрес службы. Аккаунт без своей CLAUDE_CONFIG_DIR живёт в общей папке Claude Code, чей
// settings.json (блок env: шлюз владельца службы) CLI применяет ПОВЕРХ окружения процесса — гасим оверлеем запуска
// (routingEnvOverlay → SdkSessionOptions.routingEnv файлом launchSettings).
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isHighEffort, normalizeProfileRecord, outputTokensFor, parseProfileRecords, type ModelInfoFrame, type ProfileRecord } from '@perimeter/protocol';

export { outputTokensFor, isHighEffort };
export type { ProfileRecord, ModelInfoFrame };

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

/** env-файл из карты: KEY=VALUE построчно; значение с пробелом, # или кавычкой (или пустое) — в двойных кавычках (читается parseEnvFile). */
export function envFileText(env: Record<string, string>): string {
  const line = (k: string, v: string): string => (v === '' || /[\s#"]/.test(v) ? `${k}="${v}"` : `${k}=${v}`);
  return `${Object.entries(env).map(([k, v]) => line(k, v)).join('\n')}\n`;
}

/** Запись профиля реестра (data/profiles.json), как её видит хост — единая форма protocol/profile.ts. */
export type ProfileView = ProfileRecord;

/** Что делегирование (delegate.ts) нужно от реестра аккаунтов: записи и тумблер. */
export interface DelegateProfiles {
  /** записи профилей (для описания инструмента — модели видно, кому можно делегировать) */
  views(): ProfileView[];
  /** делегирование разрешено аккаунту: по умолчанию да; у записи профиля delegate: false — нет. undefined — аккаунт службы */
  delegateAllowed(name: string | undefined): boolean;
}

/** Реестр профилей: { profiles: [ProfileRecord…] } — единый разбор protocol/profile.ts (битые записи и дубли — пропуск). */
export function parseProfiles(raw: unknown): ProfileView[] { return parseProfileRecords(raw); }

/** Записи реестра: имя — слаг, строки — непустые, флаги — boolean; записи без имени и дубли — пропуск. */
export function normalizeProfile(raw: unknown): ProfileView | null { return normalizeProfileRecord(raw); }

export interface ProfileEnvsOptions {
  /** реестр профилей (data/profiles.json): нет файла — профилей нет */
  registryFile?: string;
  /** папка с <имя>.env (по умолчанию <папка реестра>/profiles) */
  dir?: string;
  log?: (line: string) => void;
}

/** Переменные окружения с кредами и адресом аккаунта: ими окружение процесса хоста описывает ЕГО аккаунт службы (EnvironmentFile=
 *  в юните, ANTHROPIC_API_KEY из shell) — другой аккаунт их не наследует (envFor), как и вход в подписку (loginEnv). Один список
 * на оба места (как ACCOUNT_CRED_ENV беты). */
export const ACCOUNT_CRED_ENV: readonly string[] = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'CLAUDE_CODE_OAUTH_TOKEN'];

/** Ключи, которыми settings.json общей папки уводит сессию на чужой аккаунт: креды с адресом и подмены моделей. */
export const MODEL_VARS: readonly string[] = ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'];
export const ROUTING_ENV_KEYS: readonly string[] = [...ACCOUNT_CRED_ENV, ...MODEL_VARS];

/** То же окружение без кредов и адреса аккаунта службы. */
export function withoutCreds(env: Record<string, string>): Record<string, string> {
  const out = { ...env };
  for (const k of ACCOUNT_CRED_ENV) delete out[k];
  return out;
}

/** Хост шлюза (ANTHROPIC_BASE_URL) — не секрет; нет адреса или битый — undefined. */
export function gatewayHost(env: Record<string, string> | undefined): string | undefined {
  const u = env?.['ANTHROPIC_BASE_URL'];
  if (!u) return undefined;
  try { return new URL(u).hostname; } catch { return undefined; }
}

/** Аккаунт ходит не к Anthropic (z.ai и т. п.): Claude Code отдаёт для него чужой список моделей, ultracode и нативные субагенты — нет. */
export function isGatewayEnv(env: Record<string, string> | undefined): boolean {
  const url = env?.['ANTHROPIC_BASE_URL'];
  if (!url) return false;
  try {
    const host = new URL(url).hostname;
    return !(host === 'anthropic.com' || host.endsWith('.anthropic.com'));
  } catch { return true; }
}

/** Переменная окружения с ключом профиля: токен подписки, API_KEY (часть шлюзов) или AUTH_TOKEN. */
export function keyVar(env: Record<string, string> | undefined): 'ANTHROPIC_API_KEY' | 'ANTHROPIC_AUTH_TOKEN' | 'CLAUDE_CODE_OAUTH_TOKEN' {
  if (env?.['CLAUDE_CODE_OAUTH_TOKEN'] !== undefined) return 'CLAUDE_CODE_OAUTH_TOKEN';
  return env?.['ANTHROPIC_API_KEY'] !== undefined && env['ANTHROPIC_AUTH_TOKEN'] === undefined ? 'ANTHROPIC_API_KEY' : 'ANTHROPIC_AUTH_TOKEN';
}

/** Аккаунт на токене подписки Claude (`claude setup-token`). */
export const usesSubToken = (env: Record<string, string> | undefined): boolean => env?.['CLAUDE_CODE_OAUTH_TOKEN'] !== undefined;
/** Аккаунт на ключе API или через шлюз — входа в Claude Code ему не нужно. */
export const usesKey = (env: Record<string, string> | undefined): boolean => isGatewayEnv(env) || env?.['ANTHROPIC_AUTH_TOKEN'] !== undefined || env?.['ANTHROPIC_API_KEY'] !== undefined || usesSubToken(env);

/** «…UDPw» — последние символы ключа, как на сайте z.ai; короткий ключ не раскрываем вовсе. */
export function keyHint(env: Record<string, string> | undefined): string | undefined {
  const k = env?.[keyVar(env)];
  if (k === undefined || k === '') return undefined;
  return k.length >= 16 ? `…${k.slice(-4)}` : '…';
}

/** Строковые переменные блока env из settings.json папки Claude Code; нет файла или битый — пусто. */
export function settingsEnv(configDir: string): Record<string, string> {
  try {
    const raw = JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8')) as { env?: Record<string, unknown> };
    const env = raw.env ?? {};
    return Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === 'string' && v !== '')) as Record<string, string>;
  } catch { return {}; }
}

/**
 * Блок env из settings.json общей папки, где живёт профиль без своей: там же, где обычный Claude Code пользователя службы.
 * Настоящий CLI применяет его ПОВЕРХ окружения процесса (проверено на 2.1.319 подставными шлюзами, 11.12). Профиль со своей
 * CLAUDE_CONFIG_DIR и аккаунт службы возвращать нечего: их settings.json — их.
 */
export function sharedSettingsEnv(profileEnv: Record<string, string> | undefined, sharedDir: string | undefined): Record<string, string> | undefined {
  if (profileEnv === undefined || profileEnv['CLAUDE_CONFIG_DIR'] !== undefined || sharedDir === undefined) return undefined;
  return settingsEnv(sharedDir);
}

/**
 * Оверлей запуска (settings.env флаг-уровня — выше settings.json папки): по каждому маршрутизирующему ключу из чужого
 * settings.json — значение аккаунта из его настоящего окружения, нет у аккаунта — пустая строка: Claude Code читает её как
 * «не задано» (адрес — Anthropic по умолчанию, подмены моделей снимаются). undefined — гасить нечего.
 */
export function routingEnvOverlay(shared: Record<string, string> | undefined, env: Record<string, string>): Record<string, string> | undefined {
  if (!shared) return undefined;
  const out: Record<string, string> = {};
  for (const k of ROUTING_ENV_KEYS) {
    if (shared[k] === undefined) continue;
    out[k] = env[k] ?? '';
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Слаг из почты или имени: латиница, цифры, - и _; из почты — часть до @. */
export function slugify(s: string): string {
  const local = s.includes('@') ? s.slice(0, s.indexOf('@')) : s;
  return local.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, 32);
}

/** Случайный слаг для папки нового аккаунта (acc-<6 знаков>). */
export const randomSlug = (): string => Math.random().toString(36).slice(2, 8);

export class ProfileEnvs implements DelegateProfiles {
  private readonly dir: string;
  private readonly log: (line: string) => void;
  private registryStamp = '';
  private entries: ProfileView[] = [];
  private readonly stamps = new Map<string, string>();
  private readonly cache = new Map<string, Record<string, string> | null>();
  constructor(private readonly o: ProfileEnvsOptions) {
    this.dir = o.dir ?? (o.registryFile ? join(dirname(o.registryFile), 'profiles') : '');
    this.log = o.log ?? (() => {});
  }
  /** Путь реестра (нет — undefined): по нему хост кладёт файлы оверлея запуска рядом (<данные>/launch). */
  get registryFile(): string | undefined { return this.o.registryFile; }
  /** Папка env-файлов профилей (нет — пустая строка). */
  get envDir(): string { return this.dir; }
  /** Отпечаток файла (mtime, размер, inode): записали два раза за одну миллисекунду — размер/ino всё равно разошлись. */
  private stamp(path: string): string {
    try { const st = statSync(path); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return ''; }
  }

  /** Записи профилей из реестра (перечитывается, когда файл изменился): единая форма protocol/profile.ts. */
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

  /** Запись профиля по имени; нет такой — undefined (аккаунт службы — тоже: его записи в реестре может не быть). */
  view(name: string | undefined): ProfileView | undefined { return name === undefined ? undefined : this.views().find((p) => p.name === name); }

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

  // ─── флаги запуска (умолчания — как в бете) ───

  /** Список задач (TaskCreate/TaskUpdate…) у аккаунта; по умолчанию да. */
  tasksAllowed(name: string | undefined): boolean { return this.view(name)?.tasks ?? true; }
  /** Видны ли нативные субагенты (Task/Agent); по умолчанию шлюзам — нет (моделей Anthropic там нет), Claude — да. */
  nativeAgentsAllowed(name: string | undefined): boolean {
    const v = this.view(name);
    if (v?.nativeAgents !== undefined) return v.nativeAgents;
    return !isGatewayEnv(this.envFor(name));
  }
  /** Разрешён ли ultracode аккаунту: поле записи, иначе шлюзу — нет, Claude — да. */
  ultracodeAllowed(name: string | undefined): boolean {
    const v = this.view(name);
    if (v?.ultracode !== undefined) return v.ultracode;
    return !isGatewayEnv(this.envFor(name));
  }
  /** Лимит ответа аккаунта при усилии сессии (undefined — не задан; null — «по умолчанию Claude Code»; число — CLAUDE_CODE_MAX_OUTPUT_TOKENS). */
  outputTokens(name: string | undefined, effort: string | undefined | null): number | null | undefined { return outputTokensFor(this.view(name), effort); }
  /** Окно автокомпакта аккаунта (токены) — сессии без своего окна; нет — undefined. */
  compactWindowOf(name: string | undefined): number | undefined { return this.view(name)?.compactWindow; }
}

// ─── запись реестра (команды cmd:profile.*; установщик пишет ту же форму) ───

/** Правка не-секретной части профиля из окна (cmd:profile.update формы беты); null — убрать значение. Незнакомные бете поля не входят. */
export interface ProfilePatch {
  displayName?: string | null;
  description?: string | null;
  models?: ModelInfoFrame[];
  model?: string | null;
  ultracode?: boolean;
  delegate?: boolean;
  nativeAgents?: boolean;
  tasks?: boolean;
  /** лимит ответа обычно / на xhigh и выше; null — убрать */
  maxOutput?: number | null;
  maxOutputHigh?: number | null;
  compactWindow?: number | null;
}

/** Правка, применённая к записи реестра (подготовлена из ProfilePatch). */
function applyPatch(r: Record<string, unknown>, patch: ProfilePatch): void {
  const str = (k: string, v: string | null | undefined): void => { if (v === null) delete r[k]; else if (v !== undefined) r[k] = v; };
  str('displayName', patch.displayName);
  str('description', patch.description);
  str('model', patch.model);
  if (patch.models !== undefined) r['models'] = patch.models;
  if (patch.ultracode !== undefined) r['ultracode'] = patch.ultracode;
  if (patch.delegate !== undefined) r['delegate'] = patch.delegate;
  if (patch.nativeAgents !== undefined) r['nativeAgents'] = patch.nativeAgents;
  if (patch.tasks !== undefined) r['tasks'] = patch.tasks;
  if (patch.compactWindow !== undefined) { if (patch.compactWindow === null) delete r['compactWindow']; else r['compactWindow'] = patch.compactWindow; }
  if (patch.maxOutput !== undefined || patch.maxOutputHigh !== undefined) {
    const cur = typeof r['outputTokens'] === 'object' && r['outputTokens'] !== null && !Array.isArray(r['outputTokens']) ? { ...(r['outputTokens'] as Record<string, unknown>) } : {};
    if (patch.maxOutput === null) delete cur['default']; else if (patch.maxOutput !== undefined) cur['default'] = patch.maxOutput;
    if (patch.maxOutputHigh === null) delete cur['high']; else if (patch.maxOutputHigh !== undefined) cur['high'] = patch.maxOutputHigh;
    if (Object.keys(cur).length > 0) r['outputTokens'] = cur; else delete r['outputTokens'];
  }
}

/** Реестр не той формы (правьте руками) — не затираем его правкой из окна. */
export class ProfileFileError extends Error {}

export interface ProfileStoreOptions {
  /** реестр data/profiles.json */
  registryFile: string;
  /** папка env-файлов <имя>.env (по умолчанию <папка реестра>/profiles; создаётся 0700) */
  dir?: string;
  log?: (line: string) => void;
}

/**
 * Запись реестра и env-файлов профилей: атомарно (tmp + rename), права файла сохраняются (новый реестр — 0600), env — всегда
 * 0600. Незнакомые поля записей (написанные установщиком или руками) остаются как есть. Битый реестр — ошибка до всяких
 * изменений (ProfileFileError). Прочитать то, что записано, — ProfileEnvs (он перечитывает по mtime сам).
 */
export class ProfileStore {
  private readonly log: (line: string) => void;
  constructor(private readonly o: ProfileStoreOptions) {
    this.log = o.log ?? (() => {});
  }
  get dir(): string { return this.o.dir ?? join(dirname(this.o.registryFile), 'profiles'); }
  envFile(name: string): string { return join(this.dir, `${name}.env`); }

  /** Сырой реестр (объект целиком — с чужими полями записей); нет файла — пустой; битый или не той формы — ProfileFileError. */
  readRaw(): { profiles: Array<Record<string, unknown>> } & Record<string, unknown> {
    if (!existsSync(this.o.registryFile)) return { profiles: [] };
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(this.o.registryFile, 'utf8')); } catch { throw new ProfileFileError('profiles.json не читается (битый JSON) — правьте руками'); }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed) || !Array.isArray((parsed as { profiles?: unknown }).profiles)) throw new ProfileFileError('profiles.json не той формы — нужен объект { profiles: [...] }, правьте руками');
    return parsed as { profiles: Array<Record<string, unknown>> } & Record<string, unknown>;
  }

  /** Записать реестр атомарно (права сохраняются; новый файл — 0600). */
  private writeRaw(raw: { profiles: Array<Record<string, unknown>> } & Record<string, unknown>): void {
    mkdirSync(dirname(this.o.registryFile), { recursive: true });
    writeAtomic(this.o.registryFile, `${JSON.stringify(raw, null, 2)}\n`);
  }

  /** Записать env профиля (KEY=VALUE, 0600; папка 0700) атомарно. */
  writeEnv(name: string, text: string): string {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = this.envFile(name);
    writeAtomic(file, text.endsWith('\n') ? text : `${text}\n`, 0o600);
    return file;
  }
  /** Прочитать env профиля сырьём; нет файла — undefined. */
  readEnvText(name: string): string | undefined { try { return readFileSync(this.envFile(name), 'utf8'); } catch { return undefined; } }
  removeEnv(name: string): void { rmSync(this.envFile(name), { force: true }); }

  /**
   * Новый аккаунт: запись в реестр (имя занято — ошибка) и env-файл. Без env (подписка через вход в общую папку) — файла нет.
   * Возвращает запись, как её прочитают хост и хаб.
   */
  create(entry: ProfileRecord & Record<string, unknown>, envText?: string): ProfileRecord {
    const raw = this.readRaw();
    if (raw.profiles.some((x) => x['name'] === entry.name)) throw new Error(`аккаунт «${entry.name}» уже есть`);
    const record = normalizeProfile(entry);
    if (!record) throw new Error(`аккаунт «${String(entry.name)}» не прошёл проверку`);
    raw.profiles.push(record);
    this.writeRaw(raw);
    if (envText !== undefined) this.writeEnv(entry.name, envText);
    this.log(`[profile] добавлен аккаунт ${entry.name}${envText !== undefined ? ` (env ${this.envFile(entry.name)}, 0600)` : ''}`);
    return record;
  }

  /** Заменить ключ в env-файле аккаунта (новый ключ API из окна): переменная — та, что уже задана, иначе ANTHROPIC_AUTH_TOKEN. */
  replaceKey(name: string, apiKey: string): void {
    const text = this.readEnvText(name);
    const env = text === undefined ? {} : parseEnvFile(text);
    env[keyVar(Object.keys(env).length > 0 ? env : undefined)] = apiKey;
    this.writeEnv(name, envFileText(env));
    this.log(`[profile] ${name}: ключ API заменён (env ${this.envFile(name)})`);
  }

  /**
   * Правка из окна. Пишется атомарно; env, неизвестные поля и другие записи остаются как были. Записи с таким именем
   * нет — ошибка (аккаунт службы без записи в реестре правке не подлежит: правится только то, что в файле).
   */
  update(name: string, patch: ProfilePatch): ProfileRecord {
    const raw = this.readRaw();
    const found = raw.profiles.find((x) => x['name'] === name);
    if (!found) throw new Error(`профиля «${name}» нет`);
    applyPatch(found, patch);
    this.writeRaw(raw);
    const next = normalizeProfile(found);
    if (!next) throw new Error(`профиль «${name}» после правки не прошёл проверку`);
    return next;
  }

  /** Список моделей аккаунта — в запись (cmd:profile.models refresh: провайдер или Claude Code); вместе с меткой времени и источником. */
  setModels(name: string, models: ModelInfoFrame[], from?: 'provider' | 'claude-code'): void {
    const raw = this.readRaw();
    const found = raw.profiles.find((x) => x['name'] === name);
    if (!found) throw new Error(`профиля «${name}» нет`);
    found['models'] = models;
    found['modelsAt'] = Date.now();
    if (from !== undefined) found['modelsFrom'] = from;
    this.writeRaw(raw);
  }

  /** Убрать аккаунт из реестра и его env-файл; неизвестное имя — false. Файл реестра не той формы — ошибка до всяких изменений. */
  remove(name: string): boolean {
    const raw = this.readRaw();
    if (!raw.profiles.some((x) => x['name'] === name)) return false;
    raw.profiles = raw.profiles.filter((x) => x['name'] !== name);
    this.writeRaw(raw);
    this.removeEnv(name);
    this.log(`[profile] удалён аккаунт ${name} (запись реестра и env)`);
    return true;
  }
}

/** Запись через временный файл: обрыв посередине не оставляет полупустой файл; права файла сохраняются. */
function writeAtomic(file: string, text: string, mode = 0o600): void {
  let m = mode;
  try { m = statSync(file).mode & 0o777; } catch { /* новый файл — заданный режим */ }
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { encoding: 'utf8', mode: m });
  renameSync(tmp, file);
}

/** Шаблоны аккаунтов на ключе API (окно «Добавить аккаунт» → «Ключ API»; как в бете). */
export interface KeyTemplateDef {
  /** адрес API; нет — Anthropic по умолчанию */
  baseUrl?: string;
  /** куда класть ключ: x-api-key (Anthropic), Bearer (шлюзы) или токен подписки Claude */
  keyVar: 'ANTHROPIC_API_KEY' | 'ANTHROPIC_AUTH_TOKEN' | 'CLAUDE_CODE_OAUTH_TOKEN';
  model?: string;
  models?: ModelInfoFrame[];
  ultracode: boolean;
  /** модель для проверки ключа мини-запросом */
  checkModel: string;
  description: string;
}
export type KeyTemplateId = 'anthropic' | 'zai' | 'custom' | 'claude-token';

export const KEY_TEMPLATES: Record<KeyTemplateId, KeyTemplateDef> = {
  anthropic: { keyVar: 'ANTHROPIC_API_KEY', ultracode: true, checkModel: 'claude-haiku-5-5', description: 'ключ Anthropic API' },
  zai: {
    baseUrl: 'https://api.z.ai/api/anthropic', keyVar: 'ANTHROPIC_AUTH_TOKEN', model: 'glm-5.3',
    ultracode: false, checkModel: 'glm-5.3-flash', description: 'z.ai GLM · кодинг-план',
  },
  custom: { keyVar: 'ANTHROPIC_AUTH_TOKEN', ultracode: false, checkModel: 'claude-haiku-5-5', description: 'свой адрес (совместимый с Anthropic API)' },
  // токен подписки работает только внутри Claude Code: проверка — через сам Claude Code (checkToken), не мини-запросом
  'claude-token': { keyVar: 'CLAUDE_CODE_OAUTH_TOKEN', ultracode: true, checkModel: 'claude-haiku-5-5', description: 'подписка Claude · токен' },
};

/** Аккаунт на ключе по шаблону: что в реестр (запись без секретов) и что в env-файл. */
export function profileFromTemplate(p: { name: string; displayName?: string; template: KeyTemplateId; baseUrl?: string; apiKey: string; models?: ModelInfoFrame[]; configDir?: string }):
  { record: ProfileRecord; env: Record<string, string> } {
  const t = KEY_TEMPLATES[p.template];
  const baseUrl = p.template === 'custom' ? p.baseUrl : t.baseUrl;
  if (p.template === 'custom' && !baseUrl) throw new Error('для «Свой адрес» нужен адрес API');
  const models = p.models ?? t.models;
  return {
    record: normalizeProfile({
      name: p.name,
      ...(p.displayName !== undefined ? { displayName: p.displayName } : {}),
      description: t.description,
      ...(t.model !== undefined ? { model: t.model } : models?.[0] ? { model: models[0].id } : {}),
      ...(models !== undefined ? { models } : {}),
      ultracode: t.ultracode,
    })!,
    env: { ...(baseUrl ? { ANTHROPIC_BASE_URL: baseUrl } : {}), [t.keyVar]: p.apiKey, ...(p.configDir !== undefined ? { CLAUDE_CONFIG_DIR: p.configDir } : {}) },
  };
}

/** Окружение процесса хоста без undefined-значений (форма Options.env). */
export function inheritedEnv(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
  return out;
}

/** Папка Claude Code по умолчанию — без своего CLAUDE_CONFIG_DIR (как у claudeConfigDir хоста). */
export const defaultClaudeConfigDir = (env: NodeJS.ProcessEnv = process.env): string => env['CLAUDE_CONFIG_DIR'] ?? join(homedir(), '.claude');

/** Модели Claude Code для аккаунта через шлюз (z.ai): Claude Code подменяет на модели шлюза только opus/sonnet/haiku — по
 *  ANTHROPIC_DEFAULT_*_MODEL (env профиля); остальные псевдонимы (fable и т. п.) уходят в шлюз как есть → «1211 Unknown Model».
 *  Оставляем только подменяемые (и «по умолчанию»), подпись — во что подменяется: «glm-5.3 · вместо Opus». */
export function gatewayModels(env: Record<string, string> | undefined, models: ModelInfoFrame[]): ModelInfoFrame[] {
  if (!isGatewayEnv(env)) return models;
  const slot: Record<string, string | undefined> = { opus: env!['ANTHROPIC_DEFAULT_OPUS_MODEL'], sonnet: env!['ANTHROPIC_DEFAULT_SONNET_MODEL'], haiku: env!['ANTHROPIC_DEFAULT_HAIKU_MODEL'] };
  const out: ModelInfoFrame[] = [];
  for (const m of models) {
    const id = m.id.toLowerCase();
    if (id === 'default') { out.push({ ...m, label: 'По умолчанию' }); continue; }
    const target = slot[id];
    if (target) { out.push({ ...m, label: target.replace(/\[1m\]$/i, ' · 1M'), description: `вместо ${m.label ?? m.id}` }); continue; }
    if (!/^(opus|sonnet|haiku|fable|claude)/i.test(id)) out.push(m);
  }
  return out;
}
