// Запись профиля аккаунта сервера v2 (этап 3.5, ЭП-3) — единая форма data/profiles.json, её читают и хаб
// (packages/hub/src/models.ts: hello уровня 1, cmd:profile.list, ack на hello уровня 2), и хост движков
// (packages/engine-host/src/profiles.ts: флаги запуска, команды cmd:profile.*), и пишет установщик
// (deploy/v2/perimeter-v2-server.sh · account add) и приложение (apps/desktop/main/server-install-v2.mjs).
// Секретов здесь нет: окружение аккаунта (ключ, адрес шлюза, CLAUDE_CONFIG_DIR) — отдельным файлом
// data/profiles/<имя>.env (0600), его читает только хост. Флаги — необязательные; отсутствие поля — умолчание:
//   tasks — да (список задач TaskCreate/TaskUpdate/TaskList/TaskGet в allowedTools);
//   delegate — да (ЭП-1: делегирование включено всем, выключает только явный false);
//   nativeAgents — Claude-аккаунтам да, шлюзам (ANTHROPIC_BASE_URL вне anthropic.com) нет — как в бете;
//   ultracode — так же (у шлюзов его нет);
//   outputTokens — лимит ответа по усилию: default — обычно, high — на xhigh и выше (CLAUDE_CODE_MAX_OUTPUT_TOKENS);
//   compactWindow — окно автокомпакта аккаунта (токены) — сессии без своего окна.
// Незнакомые поля записи при записи сохраняются как есть (прямая совместимость).
import { z } from 'zod';
import { compactTokens, modelInfoSchema, type ModelInfoFrame } from './frames.js';

/** Имя профиля — слаг: латиница, цифры, - и _, до 40 знаков (то же правило у установщика и приложения). */
export const profileNameSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, 'имя профиля — слаг из латиницы, цифр, - и _ (до 40 знаков)');
export type ProfileName = z.infer<typeof profileNameSchema>;

/** Лимит ответа: целое 1000…1 000 000 (как maxOutput в cmd:profile.update беты). */
const tokens = z.number().int().min(1000).max(1_000_000);

/** Лимит ответа по усилию (default — обычно, high — xhigh и выше). */
export const profileOutputTokensSchema = z.object({
  default: tokens.optional(),
  high: tokens.optional(),
});
export type ProfileOutputTokens = z.infer<typeof profileOutputTokensSchema>;

export const PROFILE_MODELS_MAX = 200;

/** Запись реестра data/profiles.json (без env — он в data/profiles/<имя>.env). */
export const profileRecordSchema = z.object({
  name: profileNameSchema,
  /** подпись в UI; нет — показывается name */
  displayName: z.string().min(1).max(60).optional(),
  description: z.string().min(1).max(200).optional(),
  /** модель новых сессий аккаунта по умолчанию */
  model: z.string().min(1).optional(),
  /** модели аккаунта для выбора в поле ввода (ручной список установщика/приложения или полученный у провайдера) */
  models: z.array(modelInfoSchema).max(PROFILE_MODELS_MAX).optional(),
  /** когда список моделей получен у провайдера / Claude Code (epoch ms) — после cmd:profile.models refresh; есть — источник auto */
  modelsAt: z.number().int().nonnegative().optional(),
  /** кто отдал список: provider — /v1/models провайдера, claude-code — запасной список Claude Code */
  modelsFrom: z.enum(['provider', 'claude-code']).optional(),
  /** список задач (TaskCreate/TaskUpdate…); нет — да */
  tasks: z.boolean().optional(),
  /** делегирование сабагентов аккаунту; нет — да (ЭП-1), false — выключено */
  delegate: z.boolean().optional(),
  /** нативные субагенты (Task/Agent) видны; нет — Claude-аккаунтам да, шлюзам нет */
  nativeAgents: z.boolean().optional(),
  /** ultracode разрешён аккаунту; нет — Claude-аккаунтам да, шлюзам нет */
  ultracode: z.boolean().optional(),
  /** лимит ответа по усилию; нет — по умолчанию Claude Code */
  outputTokens: profileOutputTokensSchema.optional(),
  /** окно автокомпакта аккаунта (токены); нет — как у Claude Code */
  compactWindow: compactTokens.optional(),
});
export type ProfileRecord = z.infer<typeof profileRecordSchema>;

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Нормализовать одну запись реестра (правится руками и установщиком — поле не той формы не должно ронять
 * весь список): имя — слаг, иначе пропуск; строки — непустые и подрезанные; models — по схеме модели без
 * дублей; флаги — только boolean; outputTokens — целые в границах; compactWindow — в границах. Отсутствующие
 * и битые поля не попадают в запись (действует умолчание). null — запись не годится (нет имени).
 */
export function normalizeProfileRecord(raw: unknown, log: (line: string) => void = () => {}): ProfileRecord | null {
  if (!isObj(raw)) return null;
  const name = typeof raw['name'] === 'string' ? raw['name'].trim() : '';
  if (!NAME_RE.test(name)) return null;
  const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v.trim().slice(0, max) : undefined);
  const flag = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);
  const out: ProfileRecord = { name };
  const displayName = str(raw['displayName'], 60);
  if (displayName !== undefined) out['displayName'] = displayName;
  const description = str(raw['description'], 200);
  if (description !== undefined) out['description'] = description;
  const model = str(raw['model'], 220);
  if (model !== undefined) out['model'] = model;
  if (Array.isArray(raw['models'])) {
    const models: ModelInfoFrame[] = [];
    for (const m of raw['models']) {
      const p = modelInfoSchema.safeParse(m);
      if (p.success) { if (!models.some((x) => x.id === p.data.id)) models.push(p.data); } else log('модель не той формы — пропуск');
      if (models.length >= PROFILE_MODELS_MAX) break;
    }
    out['models'] = models;
  }
  if (typeof raw['modelsAt'] === 'number' && Number.isInteger(raw['modelsAt']) && raw['modelsAt'] >= 0) out['modelsAt'] = raw['modelsAt'];
  if (raw['modelsFrom'] === 'provider' || raw['modelsFrom'] === 'claude-code') out['modelsFrom'] = raw['modelsFrom'];
  const tasks = flag(raw['tasks']);
  // tasks: true и delegate: true — умолчание, в разобранной записи не нужны (как и раньше для delegate)
  if (tasks === false) out['tasks'] = false;
  const delegate = flag(raw['delegate']);
  if (delegate === false) out['delegate'] = false;
  const nativeAgents = flag(raw['nativeAgents']);
  if (nativeAgents !== undefined) out['nativeAgents'] = nativeAgents;
  const ultracode = flag(raw['ultracode']);
  if (ultracode !== undefined) out['ultracode'] = ultracode;
  if (isObj(raw['outputTokens'])) {
    const t = (v: unknown): number | undefined => (typeof v === 'number' && Number.isInteger(v) && v >= 1000 && v <= 1_000_000 ? v : undefined);
    const def = t(raw['outputTokens']['default']);
    const high = t(raw['outputTokens']['high']);
    if (def !== undefined || high !== undefined) out['outputTokens'] = { ...(def !== undefined ? { default: def } : {}), ...(high !== undefined ? { high } : {}) };
  }
  const cw = raw['compactWindow'];
  if (typeof cw === 'number' && Number.isInteger(cw) && cw >= 20_000 && cw <= 10_000_000) out['compactWindow'] = cw;
  return out;
}

/**
 * Разобрать реестр { profiles: [...] }: записи — normalizeProfileRecord, дубль имени и не объект — пропуск
 * (строка в log). Не объект или нет массива — пусто (строка в log, если raw не undefined).
 */
export function parseProfileRecords(raw: unknown, log: (line: string) => void = () => {}): ProfileRecord[] {
  if (!isObj(raw) || !Array.isArray(raw['profiles'])) { if (raw !== undefined) log('реестр профилей не той формы: нужен объект { profiles }'); return []; }
  const out: ProfileRecord[] = [];
  for (const p of raw['profiles']) {
    const r = normalizeProfileRecord(p, log);
    if (!r || out.some((x) => x.name === r.name)) { log('профиль не той формы или дубль — пропуск'); continue; }
    out.push(r);
  }
  return out;
}

/** Усилие «высокое» для лимита ответа: xhigh и выше (как isHighEffort беты). */
export const isHighEffort = (e: string | undefined | null): boolean => e === 'xhigh' || e === 'max';

/** Лимит ответа аккаунта при усилии сессии: undefined — аккаунт лимитов не задал; null — «по умолчанию Claude Code» (задан только другой уровень); число — CLAUDE_CODE_MAX_OUTPUT_TOKENS. */
export function outputTokensFor(rec: Pick<ProfileRecord, 'outputTokens'> | undefined, effort: string | undefined | null): number | null | undefined {
  if (!rec?.outputTokens) return undefined;
  return (isHighEffort(effort) ? rec.outputTokens.high ?? rec.outputTokens.default : rec.outputTokens.default) ?? null;
}
