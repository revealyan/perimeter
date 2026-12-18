// Проекты живого режима (этап 2, Э2-5): папка из названия, тексты планов и ошибок хаба, форма «Добавить проект» →
// кадры cmd:project.inspect / cmd:project.create. Чистые функции — экран (views/settings/Projects.tsx) и источник
// (data/live.ts) ими пользуются, тесты — без браузера. Коды ошибок и семантика — как в бете
// (packages/supervisor/src/wss.ts, теперь packages/hub/src/projects.ts): PROJECT_EXISTS, PROJECT_PATH, GIT_URL,
// GIT_FAILED, STORAGE_PATH, UNKNOWN_PROJECT; без хранилища — NOT_CONFIGURED.
import { projectInfoSchema, type ProjectInfoFrame } from '@perimeter/protocol';
import { ClientError } from './client';
import type { Project } from '../data/types';

/** Откуда новый проект: пустая папка в хранилище, клон git или папка, которая уже есть на сервере. */
export type ProjectSource = 'empty' | 'git' | 'existing';
export const SOURCES: ReadonlyArray<[ProjectSource, string]> = [['empty', 'Пустая папка'], ['git', 'Из git'], ['existing', 'Существующая папка']];

/** Режим разрешения по умолчанию для сессий проекта — как в шапке сессии беты. */
export const MODES: ReadonlyArray<[string, string]> = [['default', 'Спрашивать'], ['acceptEdits', 'Правки без спроса'], ['plan', 'План'], ['auto', 'Авто'], ['bypassPermissions', 'Без ограничений']];
export const modeLabel = (id: string | undefined): string => (id === undefined || id === '' ? 'как у сессии' : MODES.find(([m]) => m === id)?.[1] ?? id);

export interface InspectQuery { source: ProjectSource; slug?: string; path?: string; gitUrl?: string }
export interface CreateQuery extends InspectQuery { name: string; profile?: string; model?: string; permissionMode?: string }
export interface GitInfo { origin: string | null; branch: string | null; changed: number }
/** Ответ cmd:project.inspect: что станет с папкой. */
export interface InspectData {
  path: string;
  inStorage: boolean;
  exists: boolean;
  isDir: boolean;
  empty: boolean;
  git?: GitInfo;
  plan: 'create' | 'clone' | 'connect' | 'conflict' | 'missing';
  sameOrigin?: boolean;
  reason?: string;
}
export interface CreateData { project: ProjectInfoFrame; action: 'created' | 'cloned' | 'connected'; path: string }
export interface ScannedProject { id: string; name: string; path: string; exists: boolean; inStorage: boolean; git?: GitInfo }
export interface ScanData { storage: { root: string; exists: boolean; freeBytes?: number }; projects: ScannedProject[]; orphans: string[] }
export interface StorageInfo { root: string; exists: boolean; freeBytes?: number }

/* ─── имена ─── */

export const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
  н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya', і: 'i', ї: 'yi', є: 'e', ґ: 'g',
};

/** Папка проекта из названия: транслит, нижний регистр, прочее — дефис (как ProjectSlugSchema протокола). Пусто — 'project'. */
export function projectSlug(name: string): string {
  const latin = [...name.trim().toLowerCase()].map((ch) => TRANSLIT[ch] ?? ch).join('');
  const slug = latin
    .normalize('NFKD').replace(/[̀-ͯ]/g, '') // é → e
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64)
    .replace(/[-._]+$/g, '');
  return slug === '' ? 'project' : slug;
}

/** Имя репозитория из ссылки git (https, ssh, git@host:owner/repo.git); пусто — нет. */
export function repoNameFromUrl(url: string): string {
  const u = url.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  const last = u.split(/[/:\\]/).filter(Boolean).pop() ?? '';
  return last.replace(/\.git$/i, '');
}

/** Похоже на ссылку git, которую можно клонировать (как проверяет хаб; не начинается с «-»). */
export function looksLikeGitUrl(url: string): boolean {
  const u = url.trim();
  if (u === '' || u.startsWith('-') || /\s/.test(u)) return false;
  return /^(https?|ssh|git|file):\/\//i.test(u) || /^[\w.-]+@[\w.-]+:[^\s]+$/.test(u);
}

/* ─── форма «Добавить проект» ─── */

export interface ProjectForm {
  name: string;
  source: ProjectSource;
  /** имя папки; null — из названия */
  slug: string | null;
  gitUrl: string;
  /** свой путь (empty/git — вместо хранилища; existing — подключаемая папка) */
  path: string;
  profile: string;
  model: string;
  permissionMode: string;
  /** имя правили руками — из ссылки git больше не подставляем */
  named: boolean;
}

export const emptyForm = (): ProjectForm => ({ name: '', source: 'empty', slug: null, gitUrl: '', path: '', profile: '', model: '', permissionMode: '', named: false });

/** Имя, которое уйдёт хабу: из ссылки git, пока его не правили. */
export const formName = (f: ProjectForm): string => (f.source === 'git' && !f.named ? repoNameFromUrl(f.gitUrl) : f.name.trim());
export const formSlug = (f: ProjectForm): string => f.slug ?? projectSlug(formName(f));
export const slugOk = (slug: string): boolean => SLUG_RE.test(slug);

/** Что спросить у хаба для превью (cmd:project.inspect); null — полей не хватает. */
export function formQuery(f: ProjectForm): InspectQuery | null {
  const custom = f.path.trim();
  if (f.source === 'existing') return custom ? { source: 'existing', path: custom } : null;
  if (formName(f) === '' || !slugOk(formSlug(f))) return null;
  if (f.source === 'git' && !looksLikeGitUrl(f.gitUrl)) return null;
  return { source: f.source, ...(custom ? { path: custom } : { slug: formSlug(f) }), ...(f.source === 'git' ? { gitUrl: f.gitUrl.trim() } : {}) };
}

/** Кадр cmd:project.create из формы; null — создавать нечего (та же проверка, что и превью). */
export function formCreate(f: ProjectForm): CreateQuery | null {
  const q = formQuery(f);
  if (!q) return null;
  const name = formName(f);
  return { ...q, name, ...(f.profile ? { profile: f.profile } : {}), ...(f.model ? { model: f.model } : {}), ...(f.permissionMode ? { permissionMode: f.permissionMode } : {}) };
}

/* ─── тексты ─── */

/** Что будет с папкой — коротко для превью. */
export function planText(d: InspectData): { text: string; tone: 'ok' | 'info' | 'warn' | 'err' } {
  switch (d.plan) {
    case 'create': return { text: 'папки нет — создам', tone: 'info' };
    case 'clone': return { text: d.exists ? 'склонирую (папка с тем же репозиторием — подключу)' : 'склонирую', tone: 'info' };
    case 'connect': return d.git?.origin ? { text: 'репозиторий уже здесь — подключу', tone: 'ok' } : d.exists && !d.empty ? { text: 'папка есть — подключу как есть', tone: 'ok' } : { text: 'подключу', tone: 'ok' };
    case 'conflict': return { text: d.reason ? `занято: ${d.reason}` : 'папка занята', tone: 'err' };
    case 'missing': return { text: 'готовой папки нет', tone: 'err' };
  }
}

export const planBlocked = (d: InspectData): boolean => d.plan === 'conflict' || d.plan === 'missing';

/** Сведения о git строкой: «main · 3 измен.»; нет git — «без git». */
export function gitText(g: GitInfo | undefined): string {
  if (!g) return 'без git';
  return [g.branch ?? 'ветки нет', g.changed > 0 ? `${g.changed} измен.` : ''].filter(Boolean).join(' · ');
}

/** «1,5 ГБ», «320 МБ». */
export function sizeText(bytes: number | undefined): string {
  if (bytes === undefined) return '';
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(bytes >= 1e10 ? 0 : 1).replace('.', ',')} ГБ` : `${Math.max(1, Math.round(bytes / 1e6))} МБ`;
}

/** Список проектов хаба → проекты сайдбара (группировка сессий по id). */
export const sidebarProjects = (list: readonly ProjectInfoFrame[]): Project[] => list.map((p) => ({ id: p.id, name: p.name, remote: false }));

/** Записи проектов из кадра хаба — только той формы, что projectInfoSchema (одна битая запись не роняет список). */
export function parseProjects(raw: unknown): ProjectInfoFrame[] {
  if (!Array.isArray(raw)) return [];
  const out: ProjectInfoFrame[] = [];
  for (const p of raw) { const r = projectInfoSchema.safeParse(p); if (r.success) out.push(r.data); }
  return out;
}

export function parseProject(raw: unknown): ProjectInfoFrame {
  const r = projectInfoSchema.safeParse(raw);
  if (!r.success) throw new Error('хаб не вернул проект');
  return r.data;
}

export function parseStorage(raw: unknown): StorageInfo {
  const r = raw as { root?: unknown; exists?: unknown; freeBytes?: unknown } | null;
  if (!r || typeof r.root !== 'string' || typeof r.exists !== 'boolean') throw new Error('хаб не вернул хранилище');
  return { root: r.root, exists: r.exists, ...(typeof r.freeBytes === 'number' ? { freeBytes: r.freeBytes } : {}) };
}

/** Ошибка хаба словами для формы: по коду — что случилось и что делать, дальше — слова сервера (когда они добавляют). */
export function projectError(e: unknown): string {
  if (!(e instanceof ClientError)) return String((e as Error)?.message ?? e);
  const msg = e.message.replace(/^[A-Z_]+: /, '').trim();
  const tail = msg && !msg.endsWith('.') ? `${msg}.` : msg;
  switch (e.code) {
    // сервер повторяет то же («проект «x» уже есть») — оставляем его только когда он говорит другое (пустое имя)
    case 'PROJECT_EXISTS': return /^проект .* уже есть$/.test(msg) ? 'Проект с таким именем уже есть — выберите другое имя.' : `Проект с таким именем уже есть. ${tail}`.trim();
    case 'PROJECT_PATH': return `Папка не годится: ${msg || 'путь должен быть абсолютным и свободным'}`;
    case 'STORAGE_PATH': return `Путь хранилища не годится: ${msg || 'нужен абсолютный путь папки, в которой есть право создавать папки'}`;
    case 'GIT_URL': return `Адрес репозитория не годится: ${msg || 'нужен https://…, ssh://… или git@host:owner/repo'}`;
    case 'GIT_FAILED': return `Клон не удался: ${msg || 'git clone завершился с ошибкой'}`;
    case 'UNKNOWN_PROJECT': return `Проекта больше нет в списке — обновите страницу. ${tail}`.trim();
    case 'NOT_CONFIGURED': return 'На этом сервере проекты не настроены.';
    case 'UNAUTHORIZED': return 'Нет права: проекты меняет соединение с правом записи (телефон — только читает).';
    case 'TIMEOUT': return 'Сервер не ответил вовремя — связь медленная. Попробуйте ещё раз.';
    case 'CLOSED': return 'Соединение с сервером оборвалось — попробуйте ещё раз.';
    default: return msg || `Ошибка сервера: ${e.code}`;
  }
}
