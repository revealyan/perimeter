// Аккаунт сервера для сессий — то, что хаб отдаёт пульту в рукопожатии (без секретов):
//   модели по умолчанию — файл установщика (perimeter-v2 account <env> <модели>) → { default?, models: [{ id, label?, … }] };
//   профили — реестр data/profiles.json → { profiles: [{ name, displayName?, description?, model?, models?, delegate? }] };
//   env каждого профиля лежит в data/profiles/<имя>.env (0600) и читается только хостом движков при запуске сессии.
// Нет файлов или битые — пусто (пульт не предлагает выбор, сессия заводится с окружением службы).
import { readFileSync, statSync } from 'node:fs';
import { modelInfoSchema, type ModelInfoFrame } from '@perimeter/protocol';

export interface AccountModels {
  models: ModelInfoFrame[];
  /** модель новой сессии, если клиент не выбрал */
  defaultModel?: string;
}

/** Профиль аккаунта сервера: имя (слаг), подпись, модели; env — не здесь. delegate: false — делегирование с аккаунта выключено записью реестра (ЭП-1; пульт показывает флаг только чтением — ЭП-2). */
export interface AccountProfile {
  name: string;
  displayName?: string;
  description?: string;
  model?: string;
  models: ModelInfoFrame[];
  delegate?: boolean;
}

const MODELS_MAX = 200;
const PROFILES_MAX = 50;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;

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

/** Реестр профилей: { profiles: [{ name, displayName?, description?, model?, models?, delegate? }] }; битые записи — пропуск. */
export function parseProfiles(raw: unknown, log: (line: string) => void = () => {}): AccountProfile[] {
  if (!isObj(raw) || !Array.isArray(raw.profiles)) { if (raw !== undefined) log('[hub] реестр профилей не той формы: нужен объект { profiles }'); return []; }
  const out: AccountProfile[] = [];
  for (const p of raw.profiles) {
    if (!isObj(p) || typeof p.name !== 'string' || !NAME_RE.test(p.name) || out.some((x) => x.name === p.name)) { log('[hub] профиль не той формы или дубль — пропуск'); continue; }
    out.push({
      name: p.name,
      ...(typeof p.displayName === 'string' && p.displayName.trim() ? { displayName: p.displayName } : {}),
      ...(typeof p.description === 'string' && p.description.trim() ? { description: p.description.slice(0, 200) } : {}),
      ...(typeof p.model === 'string' && p.model.trim() ? { model: p.model } : {}),
      models: parseModelList(p.models, log),
      // делегирование выключено записью delegate: false (ЭП-1) — пульту нужно знать (чекбокс «делегирование», ЭП-2); true/мусор — как «включено»
      ...(p.delegate === false ? { delegate: false } : {}),
    });
    if (out.length >= PROFILES_MAX) break;
  }
  return out;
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
