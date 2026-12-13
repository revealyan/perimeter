// Список сайдбара: группы по проектам с фильтром среды, счётчики для чипов.
import type { EnvFilter, Project, SessionRow } from '../data/types';

export interface SidebarGroup {
  project: Project;
  sessions: SessionRow[];
}

/** Группа сессий вне проекта (живые данные: у сессии хаба есть только id проекта, имени список не знает). */
export const NO_PROJECT: Project = { id: '', name: 'Без проекта', remote: false };

/**
 * Группы «проект → сессии» после фильтра; пустые проекты не показываются; ждущие — отдельно, первой строкой.
 * projectless — последней группой сессии без проекта (живые данные); в подставных данных таких в списке нет.
 */
export function sidebarGroups(sessions: SessionRow[], projects: Project[], filter: EnvFilter, o: { projectless?: boolean } = {}): SidebarGroup[] {
  const keep = (s: SessionRow): boolean => (filter === 'all' || s.env === filter) && !s.urgent;
  const groups = projects
    .map((project) => ({ project, sessions: sessions.filter((s) => s.project === project.id && keep(s)) }))
    .filter((g) => g.sessions.length > 0);
  // живые сессии вне проекта (project: null) — своей группой в конце списка, иначе их не видно вовсе
  if (o.projectless) {
    const loose = sessions.filter((s) => s.project === null && keep(s));
    if (loose.length) groups.push({ project: NO_PROJECT, sessions: loose });
  }
  return groups;
}

/** Ждущие человека сессии — первой строкой, если проходят фильтр. */
export const urgentSessions = (sessions: SessionRow[], filter: EnvFilter): SessionRow[] =>
  sessions.filter((s) => s.urgent && (filter === 'all' || s.env === filter));

export function envCounts(sessions: SessionRow[]): Record<EnvFilter, number> {
  const n = { all: sessions.length, here: 0, vps: 0 };
  for (const s of sessions) n[s.env] += 1;
  return n;
}

export const byEnv = (sessions: SessionRow[], env: 'here' | 'vps'): SessionRow[] => sessions.filter((s) => s.env === env);
