// Список сайдбара: группы по проектам с фильтром среды, счётчики для чипов; воркеры делегирования (ЭП-2) — вложенными
// строками под родителем; свёртка воркеров под родителем (24.12) — умолчание, выбор человека и работающие дети — здесь же.
import type { EnvFilter, Project, SessionRow } from '../data/types';

export interface SidebarGroup {
  project: Project;
  sessions: SessionRow[];
  /** воркеры делегирования (ЭП-2): id родителя → вложенные строки; в sessions их нет и счётчик группы их не считает */
  workers: ReadonlyMap<string, SessionRow[]>;
}

/** Группа сессий вне проекта (живые данные: у сводки хаба нет projectId). */
export const NO_PROJECT: Project = { id: '', name: 'Без проекта', remote: false };

/** Воркер делегирования — сессия с родителем (parentSessionId сводки). */
export const isWorker = (s: Pick<SessionRow, 'parent'>): boolean => s.parent !== undefined;
/** Воркеры сессии-родителя (по parentSessionId), в порядке списка. */
export const workersOf = (sessions: readonly SessionRow[], parentId: string): SessionRow[] => sessions.filter((s) => s.parent === parentId);
/** Имя родителя для пометки «субагент · <родитель>»; родителя нет в списке — «родитель скрыт» (как в бете). */
export function parentName(sessions: readonly SessionRow[], s: Pick<SessionRow, 'parent'>): string | null {
  if (s.parent === undefined) return null;
  return sessions.find((x) => x.id === s.parent)?.name ?? 'родитель скрыт';
}

// ─── свёртка воркеров под родителем (владелец 24.12: родитель «тж, хочу значит че…» и 12 воркеров под ним) ──────

/** localStorage: { [id родителя]: true | false } — выбор человека шевроном; нет записи — умолчание. */
export const PARENTS_OPEN_KEY = 'perimeter:parents-open';
/** Активный родитель с немногими детьми — развёрнут; с многими — свёрнут, как все. */
export const ACTIVE_PARENT_MAX = 3;

export interface FoldInput {
  /** выбор человека по этому родителю (localStorage); undefined — не выбирал */
  saved: boolean | undefined;
  /** открыта дочерняя сессия (строка воркера должна быть видна) */
  childActive: boolean;
  parentActive: boolean;
  /** детей под родителем (строк) */
  children: number;
}

/**
 * Развёрнуты ли воркеры под родителем: выбор человека — важнее всего; иначе умолчание — активная дочерняя разворачивает,
 * активный родитель с детьми не больше ACTIVE_PARENT_MAX — развёрнут, прочие — свёрнуты (строка родителя со счётчиком «+N»).
 */
export const parentOpen = (i: FoldInput): boolean => i.saved !== undefined ? i.saved : i.childActive || (i.parentActive && i.children <= ACTIVE_PARENT_MAX);

/** Работающие дети (идёт ход) — пометка «⟳ N» у свёрнутого родителя. */
export const workingCount = (children: readonly Pick<SessionRow, 'state'>[]): number => children.filter((s) => s.state === 'run').length;

/** Подпись воркера словами (карточка «Ждут тебя», шапка): «субагент · <аккаунт>»; без аккаунта — «субагент». */
export const subagentLabel = (account: string | null): string => (account ? `субагент · ${account}` : 'субагент');
/**
 * Бейдж строки воркера в сайдбаре — компактный: «◆ <аккаунт>» (ромб — метка субагента, цвет — акцент), без аккаунта —
 * «◆ субагент»; в строке 300 px полная формулировка обрезалась до «субагент · z…» и прятала аккаунт (24.12, снимки стенда).
 */
export const subagentBadge = (account: string | null): string => (account ? `◆ ${account}` : '◆ субагент');

/** Выбор человека по родителям из хранилища (битое/чужое — пусто; только true/false). */
export function loadParentsOpen(ls: Pick<Storage, 'getItem'>): Record<string, boolean> {
  try {
    const v = JSON.parse(ls.getItem(PARENTS_OPEN_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, o]) => typeof o === 'boolean')) as Record<string, boolean> : {};
  } catch { return {}; }
}

export function saveParentsOpen(ls: Pick<Storage, 'setItem'>, open: Record<string, boolean>): void {
  ls.setItem(PARENTS_OPEN_KEY, JSON.stringify(open));
}

/** Переключить родителя: true/false — записать выбор, undefined — убрать запись (снова умолчание). */
export function withParentOpen(open: Record<string, boolean>, id: string, value: boolean | undefined): Record<string, boolean> {
  const next = { ...open };
  if (value === undefined) delete next[id];
  else next[id] = value;
  return next;
}

/**
 * Группы «проект → сессии» после фильтра; пустые проекты не показываются; ждущие — отдельно, первой строкой;
 * архивные (переехали на другой сервер — archived) — не в группах, а отдельно (archivedSessions), внизу списка.
 * Воркеры делегирования (ЭП-2, parentSessionId) — вложенной строкой под родителем (group.workers), в счётчике
 * группы не считаются; родитель не виден строкой этой группы (ждёт, архив, фильтр, сам воркер ждёт) — воркер
 * обычной строкой, чтобы не потерялся (как в бете).
 * projectless — живые данные: сессии с projectId, которого нет в списке проектов (проект удалён — сессии остались),
 * — своими группами с именем = id, а сессии без проекта — последней группой «Без проекта»; в подставных данных
 * таких в списке нет, сессия вне списка проектов не показывается вовсе.
 */
export function sidebarGroups(sessions: SessionRow[], projects: Project[], filter: EnvFilter, o: { projectless?: boolean } = {}): SidebarGroup[] {
  const keep = (s: SessionRow): boolean => (filter === 'all' || s.env === filter) && !s.urgent && !s.archived;
  // строка списка группы: воркер — под видимым здесь родителем, остальные — сами
  const group = (project: Project, list: SessionRow[]): SidebarGroup => {
    const parents = new Set(list.filter((s) => s.parent === undefined).map((s) => s.id));
    const workers = new Map<string, SessionRow[]>();
    const rows: SessionRow[] = [];
    for (const s of list) {
      if (s.parent !== undefined && parents.has(s.parent)) { const l = workers.get(s.parent) ?? []; l.push(s); workers.set(s.parent, l); } else rows.push(s);
    }
    return { project, sessions: rows, workers };
  };
  const groups = projects
    .map((project) => group(project, sessions.filter((s) => s.project === project.id && keep(s))))
    .filter((g) => g.sessions.length > 0);
  if (o.projectless) {
    // проект удалён из списка, сессии его помнят: имя — id (видно, что сессия не «без проекта»); только с живыми строками
    const known = new Set(projects.map((p) => p.id));
    const gone = [...new Set(sessions.filter((s) => s.project !== null && !known.has(s.project) && keep(s)).map((s) => s.project as string))];
    for (const id of gone) groups.push(group({ id, name: id, remote: false }, sessions.filter((s) => s.project === id && keep(s))));
    const loose = sessions.filter((s) => s.project === null && keep(s));
    if (loose.length) groups.push(group(NO_PROJECT, loose));
  }
  return groups;
}

/** Архивные сессии (переехали на другой сервер) — вниз списка, по порядку; ждущими не бывают. */
export const archivedSessions = (sessions: SessionRow[], filter: EnvFilter): SessionRow[] =>
  sessions.filter((s) => s.archived === true && (filter === 'all' || s.env === filter));

/** Ждущие человека сессии — первой строкой, если проходят фильтр; воркер, ждущий разрешения, — тоже (с пометкой «сабагент · родитель»). */
export const urgentSessions = (sessions: SessionRow[], filter: EnvFilter): SessionRow[] =>
  sessions.filter((s) => s.urgent && (filter === 'all' || s.env === filter));

export function envCounts(sessions: SessionRow[]): Record<EnvFilter, number> {
  const n = { all: sessions.length, here: 0, vps: 0 };
  for (const s of sessions) n[s.env] += 1;
  return n;
}

export const byEnv = (sessions: SessionRow[], env: 'here' | 'vps'): SessionRow[] => sessions.filter((s) => s.env === env);
