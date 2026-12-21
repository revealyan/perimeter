// MCP пульта (этап 3.5, ЭП-5) — чистые функции: формы ответов хоста (cmd:mcp.list / shared / catalog.search — формы беты,
// packages/engine-host/src/mcpService.ts), разбор ответов, подписи статусов, ошибки словами по кодам беты.
// Пользуются источник (data/live.ts) и раздел «MCP» (views/settings/Mcp.tsx); тесты — без браузера. Секретов здесь нет:
// значения заголовков и переменных уходят только в кадре команды, в состоянии пульта не остаются.
import { ClientError } from './client';
import { profileLabel } from './accounts';

/** Возможность хоста в ack на hello (ЭП-5): cmd:mcp.* исполняет хост — по ней пульт показывает раздел «MCP». */
export const MCP_FEATURE = 'mcp';
/** Имя аккаунта службы в кадрах MCP («По умолчанию»), как базовый профиль беты. */
export const SERVICE_ACCOUNT = 'default';

export type McpTransport = 'http' | 'sse' | 'stdio' | 'ws';
export type McpStatus = 'connected' | 'needs-auth' | 'failed' | 'pending' | 'unknown';

/** Сервер аккаунта (cmd:mcp.list / add / remove → { servers }): секретов нет — только имена заголовков и переменных. */
export interface McpServer {
  name: string;
  transport: McpTransport;
  target: string;
  status: McpStatus;
  /** как показал Claude Code («Connected», «Needs authentication», «Failed to connect…») */
  statusText: string;
  /** user — настроен у аккаунта (можно убрать отсюда); other — из проекта, плагина или claude.ai */
  scope: 'user' | 'other';
  headerNames?: string[];
  envNames?: string[];
}

export type McpConfig =
  | { type: 'http' | 'sse'; url: string; headers?: Record<string, string> }
  | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> };

/** Строка общего списка: сервер и у каких целей (аккаунтов с общим файлом настроек) включён. */
export interface McpSharedRow {
  name: string;
  transport: McpTransport;
  target: string;
  headerNames?: string[];
  envNames?: string[];
  /** в копии — ключ аккаунта меткой: у каждого аккаунта подставляется свой */
  accountKey: boolean;
  /** копия уже есть у хоста (mcp-shared.json) */
  stored: boolean;
  /** id цели → статус у неё; нет ключа — выключен */
  on: Record<string, { status: McpStatus; statusText: string }>;
}

export interface McpShared {
  /** цели: аккаунты с общим файлом настроек Claude Code (id — имя первого; «default» — аккаунт службы) */
  targets: Array<{ id: string; profiles: string[] }>;
  servers: McpSharedRow[];
  /** из проекта, плагина или claude.ai — не переключаются, только видны */
  other: Array<{ name: string; transport: McpTransport; target: string; targets: string[] }>;
  /** стандартные наборы, которых не хватает (z.ai: поиск, чтение страниц, zread, изображения) */
  presets?: Array<{ id: 'zai'; missing: string[] }>;
}

export interface McpSharedResult { profile: string; ok: boolean; error?: string }

/** Поле установки из каталога MCP (ключ, адрес, путь…), которое заполняет человек. */
export interface McpField {
  key: string;
  label: string;
  description?: string;
  required: boolean;
  secret: boolean;
  default?: string;
  choices?: string[];
}

/** Шаблон конфига из каталога: «{{ключ}}» — значение поля; необязательное пустое поле убирает заголовок/переменную/аргумент. */
export interface McpTemplate {
  type: 'http' | 'sse' | 'stdio';
  url?: string;
  headers?: { name: string; value: string }[];
  command?: string;
  args?: { tokens: string[]; field?: string }[];
  env?: { name: string; value: string }[];
}

/** Способ установки записи каталога: удалённый сервер или пакет, который запускается на сервере. */
export interface McpVariant {
  id: string;
  kind: 'remote' | 'npm' | 'pypi' | 'oci';
  label: string;
  template: McpTemplate;
  fields: McpField[];
  runtime?: 'npx' | 'uvx' | 'docker';
  /** почему на этом сервере не поставить («нет npx») */
  missing?: string;
}

/** Запись официального каталога MCP (registry.modelcontextprotocol.io). */
export interface McpCatalogEntry {
  id: string;
  title: string;
  description: string;
  version: string;
  publisher: string;
  repo?: string;
  website?: string;
  suggestedName: string;
  variants: McpVariant[];
  deprecated?: boolean;
}

// ─── разбор ответов ───

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
const TRANSPORTS: ReadonlySet<string> = new Set<McpTransport>(['http', 'sse', 'stdio', 'ws']);
const STATUSES: ReadonlySet<string> = new Set<McpStatus>(['connected', 'needs-auth', 'failed', 'pending', 'unknown']);
const strList = (v: unknown): string[] | undefined => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x !== '') : undefined);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);

/** Сервер аккаунта: transport/status — известные значения, иначе умолчания (список не ронять). */
export function parseMcpServer(raw: unknown): McpServer | null {
  if (!isObj(raw) || typeof raw['name'] !== 'string' || raw['name'] === '') return null;
  const tr = String(raw['transport'] ?? 'stdio');
  const st = String(raw['status'] ?? 'unknown');
  return clean({
    name: raw['name'],
    transport: (TRANSPORTS.has(tr) ? tr : 'stdio') as McpTransport,
    target: typeof raw['target'] === 'string' ? raw['target'] : '',
    status: (STATUSES.has(st) ? st : 'unknown') as McpStatus,
    statusText: typeof raw['statusText'] === 'string' ? raw['statusText'] : 'не проверялся',
    scope: (raw['scope'] === 'other' ? 'other' : 'user') as McpServer['scope'],
    headerNames: strList(raw['headerNames']),
    envNames: strList(raw['envNames']),
  });
}

/** Ответ cmd:mcp.list / add / remove: { servers }. */
export function parseMcpServers(d: unknown): McpServer[] {
  if (!isObj(d) || !Array.isArray(d['servers'])) return [];
  return d['servers'].map(parseMcpServer).filter((x): x is McpServer => x !== null);
}

function parseOn(raw: unknown): McpSharedRow['on'] {
  const on: McpSharedRow['on'] = {};
  if (!isObj(raw)) return on;
  for (const [id, v] of Object.entries(raw)) {
    if (!isObj(v)) continue;
    const st = String(v['status'] ?? 'unknown');
    on[id] = { status: (STATUSES.has(st) ? st : 'unknown') as McpStatus, statusText: typeof v['statusText'] === 'string' ? v['statusText'] : 'не проверялся' };
  }
  return on;
}

function parseRow(raw: unknown): McpSharedRow | null {
  if (!isObj(raw) || typeof raw['name'] !== 'string' || raw['name'] === '') return null;
  const tr = String(raw['transport'] ?? 'stdio');
  return clean({
    name: raw['name'],
    transport: (TRANSPORTS.has(tr) ? tr : 'stdio') as McpTransport,
    target: typeof raw['target'] === 'string' ? raw['target'] : '',
    headerNames: strList(raw['headerNames']),
    envNames: strList(raw['envNames']),
    accountKey: raw['accountKey'] === true,
    stored: raw['stored'] === true,
    on: parseOn(raw['on']),
  });
}

/** Ответ cmd:mcp.shared: { targets, servers, other, presets? } — битые строки пропуск, чего нет — пусто. */
export function parseMcpShared(d: unknown): McpShared {
  if (!isObj(d)) return { targets: [], servers: [], other: [] };
  const targets = (Array.isArray(d['targets']) ? d['targets'] : []).filter(isObj).map((t) => ({ id: String(t['id'] ?? ''), profiles: strList(t['profiles']) ?? [] })).filter((t) => t.id !== '');
  const servers = (Array.isArray(d['servers']) ? d['servers'] : []).map(parseRow).filter((x): x is McpSharedRow => x !== null);
  const other = (Array.isArray(d['other']) ? d['other'] : []).filter(isObj).map((o) => clean({ name: String(o['name'] ?? ''), transport: (TRANSPORTS.has(String(o['transport'])) ? String(o['transport']) : 'stdio') as McpTransport, target: String(o['target'] ?? ''), targets: strList(o['targets']) ?? [] })).filter((o) => o.name !== '');
  const presets = (Array.isArray(d['presets']) ? d['presets'] : []).filter(isObj).filter((p) => p['id'] === 'zai').map((p) => ({ id: 'zai' as const, missing: strList(p['missing']) ?? [] }));
  return { targets, servers, other, ...(presets.length ? { presets } : {}) };
}

function parseField(raw: unknown): McpField | null {
  if (!isObj(raw) || typeof raw['key'] !== 'string' || raw['key'] === '') return null;
  return clean({ key: raw['key'], label: typeof raw['label'] === 'string' ? raw['label'] : raw['key'], description: str(raw['description']), required: raw['required'] === true, secret: raw['secret'] === true, default: str(raw['default']), choices: strList(raw['choices']) });
}
function parsePairs(raw: unknown): Array<{ name: string; value: string }> | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = (raw as unknown[]).filter(isObj).map((p) => ({ name: String(p['name'] ?? ''), value: String(p['value'] ?? '') })).filter((p) => p.name !== '');
  return out.length ? out : undefined;
}
function parseTemplate(raw: unknown): McpTemplate {
  if (!isObj(raw)) return { type: 'http' };
  const t = raw['type'] === 'sse' || raw['type'] === 'stdio' ? raw['type'] : 'http';
  const args = Array.isArray(raw['args']) ? (raw['args'] as unknown[]).filter(isObj).map((a) => clean({ tokens: strList(a['tokens']) ?? [], field: str(a['field']) })) : undefined;
  return clean({ type: t, url: str(raw['url']), headers: parsePairs(raw['headers']), command: str(raw['command']), args: args && args.length ? args : undefined, env: parsePairs(raw['env']) });
}
function parseVariant(raw: unknown): McpVariant | null {
  if (!isObj(raw) || typeof raw['id'] !== 'string' || raw['id'] === '') return null;
  const kind = String(raw['kind'] ?? 'remote');
  const runtime = raw['runtime'];
  return clean({
    id: raw['id'], kind: (['remote', 'npm', 'pypi', 'oci'].includes(kind) ? kind : 'remote') as McpVariant['kind'],
    label: typeof raw['label'] === 'string' ? raw['label'] : raw['id'], template: parseTemplate(raw['template']),
    fields: (Array.isArray(raw['fields']) ? raw['fields'] : []).map(parseField).filter((x): x is McpField => x !== null),
    runtime: runtime === 'npx' || runtime === 'uvx' || runtime === 'docker' ? (runtime as McpVariant['runtime']) : undefined,
    missing: str(raw['missing']),
  });
}
function parseEntry(raw: unknown): McpCatalogEntry | null {
  if (!isObj(raw) || typeof raw['id'] !== 'string' || raw['id'] === '') return null;
  return clean({
    id: raw['id'], title: typeof raw['title'] === 'string' ? raw['title'] : raw['id'], description: typeof raw['description'] === 'string' ? raw['description'] : '',
    version: typeof raw['version'] === 'string' ? raw['version'] : '', publisher: typeof raw['publisher'] === 'string' ? raw['publisher'] : '',
    repo: str(raw['repo']), website: str(raw['website']),
    suggestedName: typeof raw['suggestedName'] === 'string' && raw['suggestedName'] !== '' ? raw['suggestedName'] : 'mcp',
    variants: (Array.isArray(raw['variants']) ? raw['variants'] : []).map(parseVariant).filter((x): x is McpVariant => x !== null),
    deprecated: raw['deprecated'] === true ? true : undefined,
  });
}
/** Ответ cmd:mcp.catalog.search: { entries, skipped }. */
export function parseMcpCatalog(d: unknown): { entries: McpCatalogEntry[]; skipped: number } {
  if (!isObj(d)) return { entries: [], skipped: 0 };
  return { entries: (Array.isArray(d['entries']) ? d['entries'] : []).map(parseEntry).filter((x): x is McpCatalogEntry => x !== null), skipped: typeof d['skipped'] === 'number' ? d['skipped'] : 0 };
}

/** Ответ cmd:mcp.preset: { added, results }. */
export function parseMcpPreset(d: unknown): { added: string[]; results: Record<string, McpSharedResult[]> } {
  if (!isObj(d)) return { added: [], results: {} };
  const results: Record<string, McpSharedResult[]> = {};
  for (const [k, v] of Object.entries(isObj(d['results']) ? d['results'] : {})) results[k] = parseResults(v);
  return { added: strList(d['added']) ?? [], results };
}
/** Ответ cmd:mcp.shared.add / shared.remove: { results: [{ profile, ok, error? }] }. */
export function parseResults(raw: unknown): McpSharedResult[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(isObj).map((r) => clean({ profile: String(r['profile'] ?? ''), ok: r['ok'] === true, error: str(r['error']) }));
}

// ─── подписи ───

export const STATUS: Record<McpStatus, { tone: 'ok' | 'warn' | 'err' | 'dim'; text: string }> = {
  connected: { tone: 'ok', text: 'подключён' },
  'needs-auth': { tone: 'warn', text: 'нужен вход' },
  failed: { tone: 'err', text: 'не подключается' },
  pending: { tone: 'dim', text: 'ждёт одобрения' },
  unknown: { tone: 'dim', text: 'не проверялся' },
};

/** Худший статус по аккаунтам, где сервер включён: точка строки (null — выключен у всех). */
export function rowStatus(r: McpSharedRow): McpStatus | null {
  const all = Object.values(r.on).map((x) => x.status);
  if (all.length === 0) return null;
  for (const s of ['failed', 'needs-auth', 'pending', 'connected'] as const) if (all.includes(s)) return s;
  return 'unknown';
}

export const transportLabel = (t: McpTransport): string => (t === 'stdio' ? 'stdio' : t.toUpperCase());

/** Имя сервера, как у Claude Code: латиница, цифры, - и _. */
export const MCP_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** Что не так с именем: словами, null — годится (taken — имена уже подключённых и общих серверов). */
export function nameError(name: string, taken: Iterable<string>): string | null {
  if (!name) return 'нужно имя';
  if (!MCP_NAME_RE.test(name)) return 'латиница, цифры, «-» и «_», до 64 знаков, с буквы или цифры';
  return new Set(taken).has(name) ? 'такой сервер уже есть' : null;
}

/** Аккаунты, где сервер просит вход: для кнопок «Войти · <аккаунт>». */
export const needsAuthAt = (r: McpSharedRow): string[] => Object.entries(r.on).filter(([, s]) => s.status === 'needs-auth').map(([id]) => id);

/** Подпись аккаунта цели: «default» — «По умолчанию» (аккаунт службы), иначе подпись профиля реестра (или имя). */
export function accountLabelOf(profiles: ReadonlyArray<{ name: string; displayName?: string }>, name: string): string {
  if (name === SERVICE_ACCOUNT) return 'По умолчанию';
  return profileLabel(profiles.find((p) => p.name === name) ?? { name });
}

/** «1 сервер», «2 сервера», «5 серверов». */
export function serversCount(n: number): string {
  const d = n % 10; const dd = n % 100;
  return `${n} ${d === 1 && dd !== 11 ? 'сервер' : d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? 'сервера' : 'серверов'}`;
}

// ─── ошибки словами ───

const cap = (s: string): string => (s === '' ? s : s[0]!.toUpperCase() + s.slice(1));
const rightLabel = (right: string): string => (right === 'read' ? 'чтение' : right === 'write' ? 'запись' : right === 'perm' ? 'разрешение' : right === 'admin' ? 'администрирование' : right);

/** Отказ хоста / хаба словами для раздела MCP: по коду — что случилось и что делать; слова сервера — когда они добавляют. */
export function mcpError(e: unknown): string {
  if (!(e instanceof ClientError)) return String((e as Error)?.message ?? e);
  const msg = e.message.replace(/^[A-Z_]+: /, '').trim();
  const tail = msg && !msg.endsWith('.') ? `${msg}.` : msg;
  switch (e.code) {
    case 'MCP_FAILED': return cap(tail) || 'Claude Code вернул ошибку — попробуйте ещё раз.';
    case 'UNKNOWN_PROFILE': return `Этого аккаунта больше нет среди тех, кому доступны MCP, — обновите список. ${cap(tail)}`.trim();
    case 'LOGIN_FAILED': return cap(tail) || 'Вход не удался — начните заново.';
    case 'CATALOG_FAILED': return cap(tail) || 'Каталог MCP недоступен — попробуйте позже.';
    case 'UNSUPPORTED': return 'Хост не управляет MCP-серверами: на этом сервере команды выключены (PERIMETER_MCP=0) или хост старой версии.';
    case 'UNAUTHORIZED': { const r = (e.data as { right?: unknown } | undefined)?.right; return typeof r === 'string' && r ? `Недоступно по правам: устройству не положено право «${rightLabel(r)}» — MCP-серверы меняет только администратор.` : 'Недоступно по правам: MCP-серверы меняет только соединение с правом администратора.'; }
    case 'HOST_UNAVAILABLE': return 'Хост движков не подключён — попробуйте позже.';
    case 'HOST_TIMEOUT': return 'Хост не ответил вовремя — Claude Code проверяет серверы до минуты, повторите.';
    case 'TIMEOUT': return 'Сервер не ответил вовремя — связь медленная. Попробуйте ещё раз.';
    case 'CLOSED': return 'Соединение с сервером оборвалось — попробуйте ещё раз.';
    case 'SCHEMA': return cap(tail) || 'Кадр не прошёл проверку — проверьте имя сервера и адрес.';
    default: return msg || `Ошибка сервера: ${e.code}`;
  }
}

/** Итог «добавить всем» / «удалить у всех»: ошибки по аккаунтам словами («Не у всех: z.ai — у аккаунта уже есть сервер с таким именем»). */
export function resultsProblem(results: McpSharedResult[], labelOf: (id: string) => string): string | null {
  const bad = results.filter((r) => !r.ok);
  if (bad.length === 0) return null;
  const head = results.length > 0 && bad.length === results.length ? 'Ни у кого' : 'Не у всех';
  return `${head}: ${bad.map((b) => `${labelOf(b.profile)} — ${b.error ?? 'ошибка'}`).join('; ')}`;
}
