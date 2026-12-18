// Список сайдбара: группы по проектам с фильтром среды, счётчики для чипов.
import type { EnvFilter, Project, SessionRow } from '../data/types';

export interface SidebarGroup {
  project: Project;
  sessions: SessionRow[];
}

/** Группа сессий вне проекта (живые данные: у сводки хаба нет projectId). */
export const NO_PROJECT: Project = { id: '', name: 'Без проекта', remote: false };

/**
 * Группы «проект → сессии» после фильтра; пустые проекты не показываются; ждущие — отдельно, первой строкой;
 * архивные (переехали на другой сервер — archived) — не в группах, а отдельно (archivedSessions), внизу списка.
 * projectless — живые данные: сессии с projectId, которого нет в списке проектов (проект удалён — сессии остались),
 * — своими группами с именем = id, а сессии без проекта — последней группой «Без проекта»; в подставных данных
 * таких в списке нет, сессия вне списка проектов не показывается вовсе.
 */
export function sidebarGroups(sessions: SessionRow[], projects: Project[], filter: EnvFilter, o: { projectless?: boolean } = {}): SidebarGroup[] {
  const keep = (s: SessionRow): boolean => (filter === 'all' || s.env === filter) && !s.urgent && !s.archived;
  const groups = projects
    .map((project) => ({ project, sessions: sessions.filter((s) => s.project === project.id && keep(s)) }))
    .filter((g) => g.sessions.length > 0);
  if (o.projectless) {
    // проект удалён из списка, сессии его помнят: имя — id (видно, что сессия не «без проекта»); только с живыми строками
    const known = new Set(projects.map((p) => p.id));
    const gone = [...new Set(sessions.filter((s) => s.project !== null && !known.has(s.project) && keep(s)).map((s) => s.project as string))];
    for (const id of gone) groups.push({ project: { id, name: id, remote: false }, sessions: sessions.filter((s) => s.project === id && keep(s)) });
    const loose = sessions.filter((s) => s.project === null && keep(s));
    if (loose.length) groups.push({ project: NO_PROJECT, sessions: loose });
  }
  return groups;
}

/** Архивные сессии (переехали на другой сервер) — вниз списка, по порядку; ждущими не бывают. */
export const archivedSessions = (sessions: SessionRow[], filter: EnvFilter): SessionRow[] =>
  sessions.filter((s) => s.archived === true && (filter === 'all' || s.env === filter));

/** Ждущие человека сессии — первой строкой, если проходят фильтр. */
export const urgentSessions = (sessions: SessionRow[], filter: EnvFilter): SessionRow[] =>
  sessions.filter((s) => s.urgent && (filter === 'all' || s.env === filter));

export function envCounts(sessions: SessionRow[]): Record<EnvFilter, number> {
  const n = { all: sessions.length, here: 0, vps: 0 };
  for (const s of sessions) n[s.env] += 1;
  return n;
}

export const byEnv = (sessions: SessionRow[], env: 'here' | 'vps'): SessionRow[] => sessions.filter((s) => s.env === env);
