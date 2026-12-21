// Панели пульта (этап 3, Э3-1: «Файлы», «Изменения», «Приложение»; Э3-2: «Терминал»; Э3-3: «Браузер») на живых данных —
// их исполняет хост движков (packages/engine-host/src/panels: cmd:fs.list/read, cmd:git.status, cmd:net.ports,
// cmd:sys.stats, cmd:term.*, cmd:rb.*), формы ответов — беты. Здесь: разбор ответов (провод — JSON, верим схеме, но
// не падаем), пути внутри корня, подписи и ошибки словами. Чистые функции — карточки (components/LiveCards.tsx,
// LiveTermCard.tsx, LiveBrowserCard.tsx) и источник (data/live.ts) ими пользуются, тесты — без браузера.
import { rightFor, type DeviceRight } from '@perimeter/protocol';
import { ClientError } from './client';
import { bytesText } from './transfer';

export type FsKind = 'file' | 'dir' | 'link';
export interface FsEntry { name: string; kind: FsKind; size: number; mtimeMs: number }
/** Ответ cmd:fs.list: папка path внутри root (cwd сессии); path '' — корень. */
export interface FsList { root: string; path: string; entries: FsEntry[]; truncated: boolean; total: number }
/** Ответ cmd:fs.read: текст целиком или до лимита; бинарный — без текста. */
export interface FsRead { path: string; size: number; mtimeMs: number; truncated: boolean; binary: boolean; content: string; encoding?: string }
export interface GitFile { path: string; status: string; xy: string; from?: string }
/** Ответ cmd:git.status: branch null — папка не в git (не ошибка); пути — от папки сессии, '/' — разделитель. */
export interface GitStatus { root: string; branch: string | null; detached?: boolean; upstream?: string; ahead?: number; behind?: number; files: GitFile[]; truncated?: boolean }
/** Слушающий порт машины хоста (cmd:net.ports): только loopback и «все интерфейсы». */
export interface ListenPort { port: number; host: string; process?: string; pid?: number }
/** Нагрузка машины (cmd:sys.stats): как в бете; pool (ЭП-6) — пул тёплых процессов хоста, когда он есть. */
export interface SysStats { load1: number | null; cores: number; memTotal: number; memFree: number; uptimeSec: number; diskFree?: number; pool?: { warm: number; target: number } }

/** Терминал хоста (cmd:term.open/attach/list, формы беты): mode pipe — эхо и правку строки делает хост, клиенту — только писать в xterm. */
export type TermMode = 'pty' | 'pipe';
export interface TermInfo { termId: string; shell: string; cwd: string; mode: TermMode; alive: boolean; exitCode?: number | null }
/** Ответ cmd:term.attach: терминал и scrollback — всё, что было до подписки. */
export interface TermAttached extends TermInfo { scrollback: string }
/** Событие потока терминала (event:term.output / event:term.exit, seq 0, адресация по termId). */
export type TermEvent = { type: 'output'; termId: string; data: string } | { type: 'exit'; termId: string; code: number | null };

/** Удалённый браузер на сервере (cmd:rb.open/attach/list, формы беты): вкладка Chromium на машине хоста, кадры JPEG. */
export interface RbInfo { rbId: string; url: string; title: string; width: number; height: number }
/** Состояние страницы (event:rb.state). */
export interface RbState { rbId: string; url: string; title: string; loading: boolean; canGoBack?: boolean; canGoForward?: boolean }
/** События браузера (event:rb.frame / rb.state / rb.exit, seq 0, адресация по rbId): кадр — JPEG base64 размером width×height. */
export type RbEvent = { type: 'frame'; rbId: string; data: string; width: number; height: number } | ({ type: 'state' } & RbState) | { type: 'exit'; rbId: string; reason?: string };

export type PanelCmd = 'cmd:fs.list' | 'cmd:fs.read' | 'cmd:git.status' | 'cmd:net.ports' | 'cmd:sys.stats' | 'cmd:term.open' | 'cmd:term.attach' | 'cmd:term.list' | 'cmd:term.input' | 'cmd:term.resize' | 'cmd:term.close' | 'cmd:rb.open' | 'cmd:rb.list' | 'cmd:rb.attach' | 'cmd:rb.ack' | 'cmd:rb.navigate' | 'cmd:rb.input' | 'cmd:rb.resize' | 'cmd:rb.close';

/** Право на команду панели — по таблице протокола (панели Э3-1 — чтение; терминал — что даст rightFor). */
export function panelRight(cmd: PanelCmd): DeviceRight | null { return rightFor(cmd); }

/** Право словами для строки «недоступно по правам». */
export const rightLabel = (right: string): string => (right === 'read' ? 'чтение' : right === 'write' ? 'запись' : right === 'perm' ? 'разрешение' : right === 'admin' ? 'администрирование' : right);

/** Сколько файла читаем в просмотр (хост по умолчанию 512 КБ; больше в карточке не нужно). */
export const FS_READ_MAX_BYTES = 256 * 1024;

// ─── разбор ответов ───

type R = Record<string, unknown>;
const obj = (d: unknown): R => (typeof d === 'object' && d !== null ? (d as R) : {});
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const kinds: readonly FsKind[] = ['file', 'dir', 'link'];

/** cmd:fs.list → FsList; битые записи отбрасываются. */
export function parseFsList(d: unknown): FsList {
  const r = obj(d);
  const entries = (Array.isArray(r['entries']) ? r['entries'] : [])
    .map((e) => obj(e))
    .filter((e) => str(e['name']) !== '')
    .map((e) => ({ name: str(e['name']), kind: (kinds.includes(e['kind'] as FsKind) ? e['kind'] : 'file') as FsKind, size: num(e['size']), mtimeMs: num(e['mtimeMs']) }));
  return { root: str(r['root']), path: str(r['path']), entries, truncated: r['truncated'] === true, total: Math.max(num(r['total']), entries.length) };
}

/** cmd:fs.read → FsRead. */
export function parseFsRead(d: unknown): FsRead {
  const r = obj(d);
  const binary = r['binary'] === true;
  return {
    path: str(r['path']), size: num(r['size']), mtimeMs: num(r['mtimeMs']), truncated: r['truncated'] === true, binary,
    content: binary ? '' : str(r['content']),
    ...(!binary && str(r['encoding']) !== '' ? { encoding: str(r['encoding']) } : {}),
  };
}

/** cmd:git.status → GitStatus. */
export function parseGitStatus(d: unknown): GitStatus {
  const r = obj(d);
  const files = (Array.isArray(r['files']) ? r['files'] : [])
    .map((f) => obj(f))
    .filter((f) => str(f['path']) !== '')
    .map((f) => ({ path: str(f['path']), status: str(f['status']), xy: str(f['xy']), ...(str(f['from']) !== '' ? { from: str(f['from']) } : {}) }));
  const opt = (k: string): Record<string, number> => (typeof r[k] === 'number' ? { [k]: r[k] as number } : {});
  return {
    root: str(r['root']),
    branch: typeof r['branch'] === 'string' ? r['branch'] : null,
    ...(r['detached'] === true ? { detached: true } : {}),
    ...(str(r['upstream']) !== '' ? { upstream: str(r['upstream']) } : {}),
    ...opt('ahead'), ...opt('behind'),
    files,
    ...(r['truncated'] === true ? { truncated: true } : {}),
  };
}

/** cmd:net.ports → { ports } → порты по возрастанию (хост уже сортирует; чужой порядок — тоже выправим). */
export function parsePorts(d: unknown): ListenPort[] {
  const r = obj(d);
  return (Array.isArray(r['ports']) ? r['ports'] : [])
    .map((p) => obj(p))
    .filter((p) => Number.isInteger(p['port']) && (p['port'] as number) > 0)
    .map((p) => ({
      port: p['port'] as number, host: str(p['host']),
      ...(str(p['process']) !== '' ? { process: str(p['process']) } : {}),
      ...(Number.isInteger(p['pid']) ? { pid: p['pid'] as number } : {}),
    }))
    .sort((a, b) => a.port - b.port);
}

/** cmd:sys.stats → SysStats. */
export function parseSysStats(d: unknown): SysStats {
  const r = obj(d);
  return {
    load1: typeof r['load1'] === 'number' ? r['load1'] : null, cores: num(r['cores']), memTotal: num(r['memTotal']), memFree: num(r['memFree']), uptimeSec: num(r['uptimeSec']),
    ...(typeof r['diskFree'] === 'number' ? { diskFree: r['diskFree'] as number } : {}),
    ...(typeof r['pool'] === 'object' && r['pool'] !== null && typeof (r['pool'] as { warm?: unknown }).warm === 'number' && typeof (r['pool'] as { target?: unknown }).target === 'number'
      ? { pool: { warm: (r['pool'] as { warm: number }).warm, target: (r['pool'] as { target: number }).target } } : {}),
  };
}

/** cmd:term.open / запись cmd:term.list → TermInfo; битые (без termId) — null. */
export function parseTermInfo(d: unknown): TermInfo | null {
  const r = obj(d);
  if (str(r['termId']) === '') return null;
  return {
    termId: str(r['termId']), shell: str(r['shell']), cwd: str(r['cwd']), mode: r['mode'] === 'pty' ? 'pty' : 'pipe', alive: r['alive'] !== false,
    ...(r['exitCode'] === null || typeof r['exitCode'] === 'number' ? { exitCode: r['exitCode'] as number | null } : {}),
  };
}
/** cmd:term.attach → TermAttached (scrollback — строка, битая — пустая). */
export function parseTermAttach(d: unknown): TermAttached {
  const t = parseTermInfo(d) ?? { termId: '', shell: '', cwd: '', mode: 'pipe' as TermMode, alive: true };
  return { ...t, scrollback: str(obj(d)['scrollback']) };
}
/** cmd:term.list → { terms } → TermInfo[] (битые отброшены). */
export function parseTermList(d: unknown): TermInfo[] {
  const arr = obj(d)['terms'];
  return (Array.isArray(arr) ? arr : []).map(parseTermInfo).filter((t): t is TermInfo => t !== null);
}
/** event:term.output / event:term.exit → TermEvent; без termId — null (кадр не наш). */
export function parseTermEvent(f: Record<string, unknown>): TermEvent | null {
  const termId = str(f['termId']);
  if (termId === '') return null;
  if (f['type'] === 'event:term.output') return { type: 'output', termId, data: str(f['data']) };
  if (f['type'] === 'event:term.exit') return { type: 'exit', termId, code: typeof f['code'] === 'number' ? f['code'] : null };
  return null;
}
/** cmd:rb.open / cmd:rb.attach / запись cmd:rb.list → RbInfo; битая (без rbId) — null. */
export function parseRbInfo(d: unknown): RbInfo | null {
  const r = obj(d);
  if (str(r['rbId']) === '') return null;
  return { rbId: str(r['rbId']), url: str(r['url']), title: str(r['title']), width: num(r['width']), height: num(r['height']) };
}
/** cmd:rb.list → { browsers } → RbInfo[] (битые отброшены). */
export function parseRbList(d: unknown): RbInfo[] {
  const arr = obj(d)['browsers'];
  return (Array.isArray(arr) ? arr : []).map(parseRbInfo).filter((t): t is RbInfo => t !== null);
}
/** event:rb.frame / rb.state / rb.exit → RbEvent; без rbId или чужой тип — null. */
export function parseRbEvent(f: Record<string, unknown>): RbEvent | null {
  const rbId = str(f['rbId']);
  if (rbId === '') return null;
  const t = f['type'];
  if (t === 'event:rb.frame') return { type: 'frame', rbId, data: str(f['data']), width: num(f['width']), height: num(f['height']) };
  if (t === 'event:rb.state') {
    return { type: 'state', rbId, url: str(f['url']), title: str(f['title']), loading: f['loading'] === true, ...(typeof f['canGoBack'] === 'boolean' ? { canGoBack: f['canGoBack'] } : {}), ...(typeof f['canGoForward'] === 'boolean' ? { canGoForward: f['canGoForward'] } : {}) };
  }
  if (t === 'event:rb.exit') return { type: 'exit', rbId, ...(str(f['reason']) !== '' ? { reason: str(f['reason']) } : {}) };
  return null;
}

// ─── пути внутри корня ───

/** Путь к записи папки: '' + имя → имя; без дублей слэшей. */
export function joinPath(dir: string, name: string): string { return dir === '' ? name : `${dir.replace(/\/+$/, '')}/${name}`; }
/** Родитель: на корне — тоже корень (выше cwd сессии хост не пустит). */
export function parentPath(p: string): string { const parts = p.split('/').filter((x) => x !== ''); parts.pop(); return parts.join('/'); }
/** Последний сегмент пути (имя файла или папки). */
export function baseName(p: string): string { return p.split('/').filter((x) => x !== '').at(-1) ?? p; }
/** Папка файла (путь без последнего сегмента): у файла в корне — ''. */
export function dirName(p: string): string { return parentPath(p); }
/** Имя корня для хлебных крошек: последний сегмент cwd сессии ('/srv/x/demo' → 'demo'). */
export function rootLabel(root: string): string { return root.replace(/[\\/]+$/, '').split(/[\\/]/).filter((x) => x !== '').at(-1) || root || '.'; }
/** Сегменты пути для крошек: [{ name, path }]. */
export function crumbs(path: string): Array<{ name: string; path: string }> {
  const parts = path.split('/').filter((x) => x !== '');
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
}
/** Это картинка по расширению (превью ответ не несёт — покажем пометку). */
export const isImageName = (name: string): boolean => /\.(png|jpe?g|gif|webp|svg|bmp|ico|avif)$/i.test(name);

// ─── подписи ───

const GIT_LABEL: Record<string, string> = {
  M: 'изменён', A: 'добавлен', D: 'удалён', R: 'переименован', C: 'скопирован', T: 'тип изменён', U: 'конфликт',
  MM: 'изменён', AM: 'добавлен', RM: 'переименован', '??': 'новый', '!!': 'игнорируется',
};
/** Статус porcelain словами (для строки «Изменён» / «Новый»). */
export function gitStatusLabel(status: string): string {
  if (GIT_LABEL[status]) return GIT_LABEL[status]!;
  if (status.includes('U')) return 'конфликт';
  if (status === '??') return 'новый';
  if (status.startsWith('R')) return 'переименован';
  if (status.startsWith('D') || status.endsWith('D')) return 'удалён';
  if (status.startsWith('A') || status.endsWith('A')) return 'добавлен';
  return 'изменён';
}
/** Класс значка статуса: add (новое), del (удалённое), ren (переименование), mod (правка). */
export function gitStatusClass(status: string): 'add' | 'del' | 'ren' | 'mod' {
  if (status === '??' || status.startsWith('A') || status.endsWith('A')) return 'add';
  if (status.startsWith('D') || status.endsWith('D')) return 'del';
  if (status.startsWith('R') || status.startsWith('C')) return 'ren';
  return 'mod';
}
/** Строка ветки: «main», «HEAD (без ветки)», «main ↑2 ↓1». */
export function branchText(g: Pick<GitStatus, 'branch' | 'detached' | 'upstream' | 'ahead' | 'behind'>): string {
  if (g.branch === null) return 'не в git';
  const b = g.detached ? `${g.branch} (без ветки)` : g.branch;
  const arrows = [g.ahead ? `↑${g.ahead}` : '', g.behind ? `↓${g.behind}` : ''].filter(Boolean).join(' ');
  return arrows ? `${b} ${arrows}` : b;
}

/** Размер файла словами: «0 байт», «1,2 КБ», «3 МБ». */
export const sizeText = bytesText;

/** Адрес порта для человека: 127.0.0.1:<порт> — через туннель/проброс доступен только loopback. */
export function portUrl(p: ListenPort): string { return `http://127.0.0.1:${p.port}`; }

const DB = /postgres|pg|mysql|mariadb|redis|mongo|sqlite|clickhouse|memcached|elastic|rabbit|kafka|cockroach/i;
const API = /api|backend|server|graphql|trpc/i;
/** Значок строки порта по имени процесса: база данных, api, иначе приложение. */
export function portIcon(name: string | undefined): 'db' | 'api' | 'app' {
  if (name && DB.test(name)) return 'db';
  if (name && API.test(name)) return 'api';
  return 'app';
}
/** Подпись процесса порта: имя без « (vitest 1)»-хвостов и .exe; нет имени — «процесс <pid>» или «процесс». */
export function portProcess(p: ListenPort): string {
  // Node 24+ в ss называется «MainThread» (имя потока в /proc) — это node; «node (vitest 1)» — тот же node
  const name = p.process?.replace(/\s*\(.*\)$/, '').replace(/\.exe$/i, '').trim();
  if (name === 'MainThread') return 'node';
  if (name) return name;
  return p.pid !== undefined ? `процесс ${p.pid}` : 'процесс';
}
/** Хаб на этой машине (страница открыта с loopback не из приложения): адрес порта открывается новой вкладкой. */
export function localHub(o: { desktop: boolean; hostname: string }): boolean {
  return !o.desktop && /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(o.hostname);
}

// ─── ошибки словами ───

/** Отказ панели словами: коды хоста (копия беты) + транспорт. */
export function panelError(e: unknown): string {
  if (!(e instanceof ClientError)) return String((e as Error)?.message ?? e);
  const msg = e.message.replace(/^[A-Z_]+: /, '').trim();
  switch (e.code) {
    case 'SESSION_NOT_FOUND': return 'Сессии больше нет — обновите страницу.';
    case 'NO_CWD': return 'У сессии нет папки — панели некуда смотреть.';
    case 'OUTSIDE_ROOT': return msg || 'Вне папки сессии: путь за пределами cwd.';
    case 'BAD_PATH': return msg || 'Путь не годится.';
    case 'NOT_FOUND': return msg || 'Нет такого пути';
    case 'NOT_A_DIR': return msg || 'Это не папка';
    case 'NOT_A_FILE': return msg || 'Это не файл';
    case 'ACCESS_DENIED': return msg || 'Нет доступа';
    case 'ROOT_NOT_FOUND': return 'Папки сессии нет на диске — её удалили или переименовали.';
    case 'GIT_UNAVAILABLE': return 'На сервере нет git.';
    case 'GIT_TIMEOUT': return 'git не ответил вовремя — попробуйте ещё раз.';
    case 'GIT_FAILED': return `git не удался: ${msg || 'ошибка'}`;
    case 'PORTS_FAILED': return `Порты не узнать: ${msg || 'ss/netstat не ответили'}`;
    case 'NOT_SUPPORTED': return `На этой машине не поддерживается: ${msg || 'список портов'}`;
    // терминал (Э3-2)
    case 'TERM_NOT_FOUND': return 'Терминала больше нет на сервере — он закрыт или сервер перезапускался.';
    case 'TERM_EXITED': return 'Процесс терминала уже завершился.';
    case 'TOO_MANY_TERMS': return 'На сервере открыто слишком много терминалов — закройте лишние.';
    case 'PTY_UNAVAILABLE': return 'На сервере нет настоящего pty — терминал работает запасным путём.';
    case 'TERM_SPAWN_FAILED': return `Не удалось запустить оболочку: ${msg || 'ошибка'}`;
    // удалённый браузер (Э3-3)
    case 'RB_UNAVAILABLE': return msg || 'На сервере нет браузера — попросите поставить Chromium (chromium и xvfb) или откройте адрес здесь.';
    case 'RB_NOT_FOUND': return 'Браузер на сервере закрылся — откройте заново.';
    case 'RB_LIMIT': return msg || 'На сервере открыто слишком много браузеров — закройте лишний.';
    case 'RB_BAD_URL': return msg || 'Такой адрес не открывается — только http, https и about.';
    case 'BAD_REQUEST': return msg || 'Некорректный запрос.';
    case 'UNAUTHORIZED': { const r = (e.data as { right?: unknown } | undefined)?.right; return typeof r === 'string' && r ? `Недоступно по правам: устройству не положено право «${rightLabel(r)}».` : 'Недоступно по правам: у этого соединения нет нужного права.'; }
    case 'UNSUPPORTED': return 'Хост не отдаёт панели — на этом сервере панелей нет.';
    case 'HOST_UNAVAILABLE': return 'Хост движков не подключён — попробуйте позже.';
    case 'HOST_TIMEOUT': return 'Хост не ответил вовремя.';
    case 'TIMEOUT': return 'Сервер не ответил вовремя — связь медленная. Попробуйте ещё раз.';
    case 'CLOSED': return 'Соединение с сервером оборвалось — попробуйте ещё раз.';
    default: return msg || `Ошибка сервера: ${e.code}`;
  }
}
