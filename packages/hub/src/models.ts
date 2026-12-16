// Модели аккаунта сервера: файл установщика (perimeter-v2 account <env> <файл моделей>) — то, что пульт предложит
// для новой сессии. Форма: { "default"?: "glm-5.4", "models": [{ "id", "label"?, "description"?, "efforts"? }] }.
// Нет файла или он битый — список пуст (пульт не предлагает выбор, сессия заводится с моделью по умолчанию окружения).
import { readFileSync } from 'node:fs';
import { modelInfoSchema, type ModelInfoFrame } from '@perimeter/protocol';

export interface AccountModels {
  models: ModelInfoFrame[];
  /** модель новой сессии, если клиент не выбрал */
  defaultModel?: string;
}

const MODELS_MAX = 200;

/** Прочитать файл моделей; undefined — файла нет. Битая запись — пропуск с линией в журнал. */
export function loadModelsFile(path: string, log: (line: string) => void = () => {}): AccountModels | undefined {
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { return undefined; }
  return parseModels(raw, log);
}

export function parseModels(raw: unknown, log: (line: string) => void = () => {}): AccountModels | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { log('[hub] файл моделей не той формы: нужен объект { default?, models }'); return undefined; }
  const r = raw as { default?: unknown; models?: unknown };
  const models: ModelInfoFrame[] = [];
  if (Array.isArray(r.models)) {
    for (const m of r.models) {
      const p = modelInfoSchema.safeParse(m);
      if (p.success) { if (!models.some((x) => x.id === p.data.id)) models.push(p.data); } else log('[hub] модель не той формы — пропуск');
      if (models.length >= MODELS_MAX) break;
    }
  }
  const def = typeof r.default === 'string' && r.default.trim() !== '' && models.some((m) => m.id === r.default as string) ? (r.default as string) : undefined;
  return { models, ...(def ? { defaultModel: def } : {}) };
}
