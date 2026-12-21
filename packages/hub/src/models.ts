// Аккаунт сервера для сессий — то, что хаб отдаёт пульту в рукопожатии (без секретов):
//   модели по умолчанию — файл установщика (perimeter-v2 account <env> <модели>) → { default?, models: [{ id, label?, … }] };
//   профили — реестр data/profiles.json → { profiles: [ProfileRecord…] } — единая форма записи (protocol/profile.ts,
//   ЭП-3): имя, подпись, описание, модель, модели и флаги (tasks, delegate, nativeAgents, ultracode, outputTokens,
//   compactWindow) — их читают и хаб, и хост, пишет установщик, приложение и хост (cmd:profile.*);
//   env каждого профиля лежит в data/profiles/<имя>.env (0600) и читается только хостом движков при запуске сессии
//   (хаб его не читает — потому здесь нет keyHint и состояния входа: их знает только хост).
// Нет файлов или битые — пусто (пульт не предлагает выбор, сессия заводится с окружением службы).
import { readFileSync, statSync } from 'node:fs';
import { modelInfoSchema, parseProfileRecords, type ModelInfoFrame, type ProfileRecord } from '@perimeter/protocol';

export interface AccountModels {
  models: ModelInfoFrame[];
  /** модель новой сессии, если клиент не выбрал */
  defaultModel?: string;
}

/** Профиль аккаунта сервера: запись реестра (protocol/profile.ts) с моделями всегда списком. delegate: false — делегирование выключено (ЭП-1); флаги — как в записи, отсутствие — умолчание. */
export type AccountProfile = ProfileRecord & { models: ModelInfoFrame[] };

const MODELS_MAX = 200;
const PROFILES_MAX = 50;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function parseModelList(raw: unknown, log: (line: string) => void): ModelInfoFrame[] {
  const models: ModelInfoFrame[] = [];
  if (!Array.isArray(raw)) return models;
  for (const m of raw) {
    const p = modelInfoSchema.safeParse(m);
    if (p.success) { if (!models.some((x) => x.id === p.data.id)) models.push(p.data); } else log('[hub] модель не той формы — пропуск');
    if (models.length >= MODELS_MAX) break;
  }
  return models;
}

/** Прочитать файл моделей; undefined — файла нет. Битая запись — пропуск с линией в журнал. */
export function loadModelsFile(path: string, log: (line: string) => void = () => {}): AccountModels | undefined {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; }
  return parseModels(raw, log);
}

export function parseModels(raw: unknown, log: (line: string) => void = () => {}): AccountModels | undefined {
  if (!isObj(raw)) { if (raw !== undefined) log('[hub] файл моделей не той формы: нужен объект { default?, models }'); return undefined; }
  const models = parseModelList(raw.models, log);
  const def = typeof raw.default === 'string' && raw.default.trim() !== '' && models.some((m) => m.id === raw.default as string) ? (raw.default as string) : undefined;
  return { models, ...(def ? { defaultModel: def } : {}) };
}

/** Реестр профилей: { profiles: [ProfileRecord…] } — единый разбор protocol/profile.ts (битые записи и дубли — пропуск); модели — всегда списком. */
export function parseProfiles(raw: unknown, log: (line: string) => void = () => {}): AccountProfile[] {
  const out = parseProfileRecords(raw, (l) => log(`[hub] ${l}`));
  return out.slice(0, PROFILES_MAX).map((p) => ({ ...p, models: p.models ?? [] }));
}

export function loadProfilesFile(path: string, log: (line: string) => void = () => {}): AccountProfile[] | undefined {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; }
  return parseProfiles(raw, log);
}

/** Что хаб знает об аккаунте сервера в этот момент. */
export interface AccountView { models?: AccountModels; profiles: AccountProfile[] }

/**
 * Хранилище аккаунта: перечитывает файлы, когда у них меняется mtime — `perimeter-v2 account add` добавляет профиль
 * без перезапуска хаба (приложение так и делает). Файлов нет — пусто.
 */
export class AccountStore {
  private stamps = { models: '', profiles: '' };
  private models: AccountModels | undefined;
  private profiles: AccountProfile[] = [];
  private readonly log: (line: string) => void;
  constructor(private readonly o: { modelsFile?: string; profilesFile?: string; log?: (line: string) => void }) {
    this.log = o.log ?? (() => {});
  }
  /** Отпечаток файла (mtime, размер, inode): пусто — файла нет. */
  private stamp(path: string | undefined): string {
    if (!path) return '';
    try { const st = statSync(path); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return ''; }
  }
  read(): AccountView {
    const m = this.stamp(this.o.modelsFile);
    if (m !== this.stamps.models) { this.stamps.models = m; this.models = m === '' ? undefined : loadModelsFile(this.o.modelsFile!, this.log); }
    const p = this.stamp(this.o.profilesFile);
    if (p !== this.stamps.profiles) { this.stamps.profiles = p; this.profiles = p === '' ? [] : loadProfilesFile(this.o.profilesFile!, this.log) ?? []; }
    return { ...(this.models ? { models: this.models } : {}), profiles: this.profiles };
  }
}
