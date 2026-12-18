// Проекты v2 (этап 2, Э2-4): именованные папки на сервере с дефолтами (аккаунт/модель/режим). Механика — как в бете
// (packages/supervisor/src/projects.ts и обработчики cmd:project.* в wss.ts), хранилище — <данные>/projects.json того же
// формата, что у беты ({ version: 1, projects: [{ id, name, path, profile?, model?, permissionMode? }], root? }; миграция
// с беты — этап 4): права 0600, запись атомарная (tmp + rename), как реестры устройств и сессий. Проект = папка →
// транскрипты ложатся сами. Корень хранилища (куда новые проекты создаются по имени) — PERIMETER_PROJECTS_ROOT, иначе
// ~/projects; выбранный из пульта (cmd:storage.set) переживает рестарт. git-помощники — storage.ts.
//
// Хаб исполняет проекты сам (hub.ts): это не команды движка, без хоста проекты тоже работают. Отсюда — только данные и
// коды ошибок (как в бете), рассылка event:projects — хаб (listen).
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectInfoSchema, type ProjectInfoFrame, type StorageInfoFrame } from '@perimeter/protocol';
import {
  GIT_CLONE_TIMEOUT_MS, GIT_INFO_TIMEOUT_MS, ensureProjectDir, freeBytes, gitInfo, gitTail, inspectDir, insideRoot, isDir, maskUrl, planFor, projectPath, realGit, validGitUrl,
  type GitInfo, type GitRunner, type Plan, type ProjectSource,
} from './storage.js';

export type ProjectInfo = ProjectInfoFrame;

/** Дефолты проекта: к полям новой сессии, которые клиент не прислал. */
export interface ProjectDefaults { profile?: string; model?: string; permissionMode?: string }

interface ProjectsFile {
  version: 1;
  projects: ProjectInfo[];
  /** корень хранилища, выбранный из пульта (cmd:storage.set); нет — умолчание хаба */
  root?: string;
}

/** Ответ команды проектов: ack с данными или err с кодом (коды — как в бете). */
export type ProjectResult<T extends object> = { ok: true; data: T } | { ok: false; code: string; message: string };

export interface InspectQuery { source: ProjectSource; slug?: string; path?: string; gitUrl?: string }
export interface CreateQuery extends InspectQuery { name: string; profile?: string; model?: string; permissionMode?: string }
export type ProjectAction = 'created' | 'cloned' | 'connected';
export interface ScannedProject { id: string; name: string; path: string; exists: boolean; inStorage: boolean; git?: GitInfo }
export interface ScanData { storage: StorageInfoFrame; projects: ScannedProject[]; orphans: string[] }

/** Что станет с папкой проекта — превью для диалога «Новый проект». */
export interface InspectData {
  path: string;
  inStorage: boolean;
  exists: boolean;
  isDir: boolean;
  empty: boolean;
  git?: GitInfo;
  plan: Plan;
  sameOrigin?: boolean;
  reason?: string;
}
export interface CreateData { project: ProjectInfo; action: ProjectAction; path: string }

/** Корень хранилища по умолчанию: PERIMETER_PROJECTS_ROOT, иначе ~/projects. */
export function defaultProjectsRoot(): string {
  const env = process.env['PERIMETER_PROJECTS_ROOT'];
  return env !== undefined && env.trim() !== '' ? env : join(homedir(), 'projects');
}

export interface ProjectStoreOptions {
  /** корень хранилища, пока пульт не выбрал другой (по умолчанию — defaultProjectsRoot()) */
  defaultRoot?: string;
  /** запуск git (по умолчанию настоящий; тесты — подстава) */
  git?: GitRunner;
  log?: (line: string) => void;
}

const defaultsOf = (q: ProjectDefaults): ProjectDefaults => ({
  ...(q.profile !== undefined ? { profile: q.profile } : {}),
  ...(q.model !== undefined ? { model: q.model } : {}),
  ...(q.permissionMode !== undefined ? { permissionMode: q.permissionMode } : {}),
});

const samePath = (a: string, b: string): boolean => (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));

/** Сведения о git-папке клиенту: origin без учётных данных. */
const publicGit = (g: GitInfo): GitInfo => ({ ...g, origin: g.origin === null ? null : maskUrl(g.origin) });

/** Хранилище проектов: файл + механика cmd:project.* (папки, git, обзор). */
export class ProjectStore {
  private projects: ProjectInfo[] = [];
  private savedRoot: string | undefined;
  private readonly defaultRoot: string;
  private readonly git: GitRunner;
  private readonly log: (line: string) => void;
  private readonly listeners = new Set<() => void>();

  constructor(readonly file: string, o: ProjectStoreOptions = {}) {
    this.defaultRoot = o.defaultRoot ?? defaultProjectsRoot();
    this.git = o.git ?? realGit;
    this.log = o.log ?? (() => {});
    this.load();
  }

  /** Нет файла или битый — пусто (битый не перезаписывается до первого сохранения). */
  private load(): void {
    if (!existsSync(this.file)) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (err) {
      this.log(`[projects] файл проектов битый (${String((err as Error)?.message ?? err).slice(0, 120)}) — пусто, первым сохранением перезапишется`);
      return;
    }
    if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown })['version'] !== 1 || !Array.isArray((raw as { projects?: unknown })['projects'])) {
      this.log('[projects] файл проектов не той формы — пусто, первым сохранением перезапишется');
      return;
    }
    const all = (raw as { projects: unknown[] })['projects'];
    // name — обязателен: проект без имени не проходит схему event:hello; запись не той формы (нет id/пути/имени или
    // неверный тип необязательного поля) не проходит и event:projects — пропускаем, чтобы одна запись не роняла список
    const kept: ProjectInfo[] = [];
    for (const p of all) {
      const r = projectInfoSchema.safeParse(p);
      if (r.success) kept.push(r.data);
    }
    if (kept.length !== all.length) this.log(`[projects] записей проектов не той формы — пропущено: ${all.length - kept.length}`);
    this.projects = kept;
    const root = (raw as { root?: unknown })['root'];
    if (typeof root === 'string' && root !== '') this.savedRoot = root;
  }

  /** Записать файл: временный файл + переименование, права файла сохраняются (новый — 0600). Отказ — в лог, хаб не роняет. */
  private save(): void {
    const state: ProjectsFile = { version: 1, projects: this.projects, ...(this.savedRoot !== undefined ? { root: this.savedRoot } : {}) };
    const text = `${JSON.stringify(state, null, 2)}\n`;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      let mode = 0o600;
      try { mode = statSync(this.file).mode & 0o777; } catch { /* нового файла — 0600 */ }
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, text, { encoding: 'utf8', mode });
      renameSync(tmp, this.file);
    } catch (err) {
      // снимок остаётся в памяти до следующего сохранения; клиенту ответ не задерживаем
      this.log(`[projects] файл проектов не записан (${String((err as Error)?.message ?? err).slice(0, 200)})`);
    }
  }

  /** Список изменился (создан, переименован, удалён) — подписчик (хаб) рассылает event:projects. */
  listen(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private changed(): void {
    this.save();
    for (const fn of this.listeners) fn();
  }

  /** Новая запись в списке (без проверки папки и имени — это сделали команды). */
  private record(input: { name: string; path: string } & ProjectDefaults): ProjectInfo {
    const p: ProjectInfo = { id: randomUUID(), name: input.name, path: input.path, ...defaultsOf(input) };
    this.projects.push(p);
    this.changed();
    return { ...p };
  }

  /* ───── чтение ───── */

  /** Корень хранилища проектов среды. */
  root(): string { return this.savedRoot ?? this.defaultRoot; }

  /** Хранилище для клиента (hello уровня 1, storage.set, project.scan): папка есть ли, свободно ли. */
  storageInfo(): StorageInfoFrame {
    const root = this.root();
    const exists = isDir(root);
    const free = exists ? freeBytes(root) : undefined;
    return { root, exists, ...(free !== undefined ? { freeBytes: free } : {}) };
  }

  list(): ProjectInfo[] { return this.projects.map((p) => ({ ...p })); }

  get(id: string): ProjectInfo | undefined {
    const p = this.projects.find((x) => x.id === id);
    return p ? { ...p } : undefined;
  }

  byPath(path: string): ProjectInfo | undefined {
    const p = this.projects.find((x) => x.path === path);
    return p ? { ...p } : undefined;
  }

  /** Проект с таким именем (без учёта регистра и крайних пробелов) — связь сред идёт по имени. */
  byName(name: string): ProjectInfo | undefined {
    const n = name.trim().toLowerCase();
    const p = this.projects.find((x) => x.name.trim().toLowerCase() === n);
    return p ? { ...p } : undefined;
  }

  /* ───── команды ───── */

  /** Сменить корень хранилища (нет — создаётся); путь — абсолютный, папка, права. */
  setRoot(root: string): ProjectResult<{ storage: StorageInfoFrame }> {
    const e = ensureProjectDir(root.trim());
    if (e) return { ok: false, code: 'STORAGE_PATH', message: e.replace('путь проекта', 'путь хранилища') };
    this.savedRoot = root.trim();
    this.save();
    this.log(`[projects] корень проектов: ${this.savedRoot}`);
    return { ok: true, data: { storage: this.storageInfo() } };
  }

  /**
   * cmd:project.new — проект с готовым путём: папки нет — создаём (новый проект часто = новая папка); нет прав — честная
   * ошибка, проект не создаём. Имя не проверяем на повтор (как в бете) — это project.create.
   */
  newProject(input: { name: string; path: string } & ProjectDefaults): ProjectResult<{ project: ProjectInfo }> {
    const e = ensureProjectDir(input.path);
    if (e) return { ok: false, code: 'PROJECT_PATH', message: e };
    return { ok: true, data: { project: this.record(input) } };
  }

  /** cmd:project.inspect — что станет с папкой: путь <корень>/<slug> или свой; без побочных эффектов. */
  async inspect(q: InspectQuery): Promise<ProjectResult<InspectData>> {
    const path = projectPath(this.root(), q.slug, q.path);
    if (path === null || !isAbsolute(path)) return this.badPath(path);
    if (q.source === 'git' && q.gitUrl !== undefined && !validGitUrl(q.gitUrl)) return this.badUrl(q.gitUrl);
    const info = await inspectDir(path, this.git, GIT_INFO_TIMEOUT_MS);
    const pl = planFor(q.source, info, q.gitUrl);
    return {
      ok: true,
      data: {
        path, inStorage: insideRoot(this.root(), path),
        exists: info.exists, isDir: info.isDir, empty: info.empty,
        ...(info.git ? { git: publicGit(info.git) } : {}),
        plan: pl.plan,
        ...(pl.sameOrigin !== undefined ? { sameOrigin: pl.sameOrigin } : {}),
        ...(pl.reason !== undefined ? { reason: pl.reason } : {}),
      },
    };
  }

  /**
   * cmd:project.create — empty: создать папку <хранилище>/<slug> (или свой path); git: склонировать gitUrl (папка с тем
   * же origin — подключить); existing: подключить существующую папку path. Клон может идти минутами.
   */
  async create(q: CreateQuery): Promise<ProjectResult<CreateData>> {
    const name = q.name.trim();
    if (name === '' || this.byName(name)) return { ok: false, code: 'PROJECT_EXISTS', message: name === '' ? 'у проекта нужно имя' : `проект «${name}» уже есть` };
    const path = projectPath(this.root(), q.slug, q.path);
    if (path === null || !isAbsolute(path)) return this.badPath(path);
    if (q.source === 'git' && (q.gitUrl === undefined || !validGitUrl(q.gitUrl))) return this.badUrl(q.gitUrl);
    const info = await inspectDir(path, this.git, GIT_INFO_TIMEOUT_MS);
    const pl = planFor(q.source, info, q.gitUrl);
    let action: ProjectAction;
    if (pl.plan === 'conflict' || pl.plan === 'missing') return { ok: false, code: 'PROJECT_PATH', message: `${path}: ${pl.reason ?? 'папку не подключить'}` };
    if (pl.plan === 'create') {
      const e = ensureProjectDir(path);
      if (e) return { ok: false, code: 'PROJECT_PATH', message: e };
      action = 'created';
    } else if (pl.plan === 'clone') {
      const url = q.gitUrl!.trim();
      this.log(`[projects] клон ${maskUrl(url)} → ${path}`);
      const r = await this.git(['clone', '--', url, path], { timeoutMs: GIT_CLONE_TIMEOUT_MS });
      if (r.code !== 0) {
        const why = r.timedOut ? 'клон не уложился в 10 минут' : gitTail(r) || 'git clone завершился с ошибкой';
        this.log(`[projects] клон не удался: ${why}`);
        return { ok: false, code: 'GIT_FAILED', message: `не удалось склонировать ${maskUrl(url)}: ${why}` };
      }
      action = 'cloned';
    } else action = 'connected';
    // имя могли занять, пока шёл клон (второй клиент) — проверяем ещё раз перед записью
    if (this.byName(name)) return { ok: false, code: 'PROJECT_EXISTS', message: `проект «${name}» уже есть` };
    return { ok: true, data: { project: this.record({ name, path, ...defaultsOf(q) }), action, path } };
  }

  /** cmd:project.scan — обзор для «Настройки → Проекты»: папка есть ли, в хранилище ли, git; папки хранилища без проекта. */
  async scan(): Promise<ScanData> {
    const root = this.root();
    const list = this.list();
    const projects = await Promise.all(list.map(async (p): Promise<ScannedProject> => {
      const exists = isDir(p.path);
      const g = exists && existsSync(join(p.path, '.git')) ? await gitInfo(p.path, this.git, GIT_INFO_TIMEOUT_MS) : undefined;
      return { id: p.id, name: p.name, path: p.path, exists, inStorage: insideRoot(root, p.path), ...(g ? { git: publicGit(g) } : {}) };
    }));
    let orphans: string[] = [];
    try {
      orphans = readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name)
        .filter((n) => !list.some((p) => samePath(p.path, join(root, n))))
        .sort((a, b) => a.localeCompare(b));
    } catch { /* корня нет — пусто */ }
    return { storage: this.storageInfo(), projects, orphans };
  }

  /** cmd:project.mkdir — создать пропавшую папку проекта (папка остаётся, когда проект удаляют из списка). */
  mkdir(id: string): ProjectResult<{ project: ProjectInfo }> {
    const p = this.get(id);
    if (!p) return this.unknown(id);
    const e = ensureProjectDir(p.path);
    if (e) return { ok: false, code: 'PROJECT_PATH', message: e };
    return { ok: true, data: { project: p } };
  }

  /** cmd:project.rename — только имя в списке, папка не трогается. */
  rename(id: string, name: string): boolean {
    const p = this.projects.find((x) => x.id === id);
    if (!p) return false;
    p.name = name;
    this.changed();
    return true;
  }

  /** cmd:project.delete — убрать из списка; папка на диске остаётся. */
  remove(id: string): boolean {
    const before = this.projects.length;
    this.projects = this.projects.filter((p) => p.id !== id);
    if (this.projects.length === before) return false;
    this.changed();
    return true;
  }

  private unknown(id: string): { ok: false; code: string; message: string } {
    return { ok: false, code: 'UNKNOWN_PROJECT', message: `проекта ${id} нет` };
  }

  private badPath(path: string | null): { ok: false; code: string; message: string } {
    return { ok: false, code: 'PROJECT_PATH', message: path === null ? 'нужна папка: имя (slug) или свой путь' : `путь должен быть абсолютным: ${path}` };
  }

  private badUrl(url: string | undefined): { ok: false; code: string; message: string } {
    return { ok: false, code: 'GIT_URL', message: url === undefined ? 'нужен адрес репозитория' : `не похоже на адрес репозитория: ${maskUrl(url)}` };
  }
}
