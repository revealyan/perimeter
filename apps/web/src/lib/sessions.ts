// Список сайдбара: группы по проектам с фильтром среды, счётчики для чипов; воркеры делегирования (ЭП-2) — вложенными
// строками под родителем.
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
/** Имя родителя для пометки «сабагент · <родитель>»; родителя нет в списке — «родитель скрыт» (как в бете). */
export function parentName(sessions: readonly SessionRow[], s: Pick<SessionRow, 'parent'>): string | null {
  if (s.parent === undefined) return null;
  return sessions.find((x) => x.id === s.parent)?.name ?? 'родитель скрыт';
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
