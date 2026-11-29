// Заведение сессий Claude Code вне Perimeter в проекты — план (владелец 29.11: «не вижу поиска сессий, которые
// были на компе до нас» + «объединение их в проект»). Каждая сессия идёт в проект своей папки: Claude Code ищет
// историю по папке, другую ей не подставишь; для папок без проекта он создаётся. Чистые функции без React.
import type { FoundSession } from '../supervisor';
import { normPath, pathBase, pathInside } from './paths';

export interface ProjectLike { id: string; name: string; path: string }

export interface AdoptGroup {
  /** папка сессий — как записана в транскрипте (таким же путью заводится проект) */
  cwd: string;
  /** проект этой папки; нет — создаём */
  project: ProjectLike | undefined;
  /** имя создаваемого проекта; null — проект уже есть */
  create: string | null;
  sessions: FoundSession[];
}

export interface AdoptPlan {
  groups: AdoptGroup[];
  /** сессии, которые заводить нельзя (в транскрипте нет папки) */
  failed: { title: string; error: string }[];
}

/** Имя, не занятое среди проектов: «app», «app-2», «app-3»… (без учёта регистра). */
export function uniqueProjectName(base: string, names: string[]): string {
  const taken = new Set(names.map((n) => n.trim().toLowerCase()));
  if (!taken.has(base.trim().toLowerCase())) return base.trim();
  for (let i = 2; i < 1000; i++) if (!taken.has(`${base.trim().toLowerCase()}-${i}`)) return `${base.trim()}-${i}`;
  return `${base.trim()}-${Date.now() % 10_000}`;
}

export function planAdopt(items: FoundSession[], projects: ProjectLike[]): AdoptPlan {
  const byCwd = new Map<string, AdoptGroup>();
  const failed: AdoptPlan['failed'] = [];
  for (const s of items) {
    const cwd = s.cwd?.trim();
    if (!cwd) { failed.push({ title: s.title, error: 'в транскрипте не записана папка' }); continue; }
    const k = normPath(cwd);
    let g = byCwd.get(k);
    if (!g) {
      // самый вложенный из подходящих проектов (в папке проекта бывает ещё один проект)
      const project = projects.filter((p) => pathInside(cwd, p.path)).sort((a, b) => normPath(b.path).length - normPath(a.path).length)[0];
      g = { cwd, project, create: project ? null : uniqueProjectName(pathBase(cwd), projects.map((p) => p.name)), sessions: [] };
      byCwd.set(k, g);
    }
    g.sessions.push(s);
  }
  return { groups: [...byCwd.values()], failed };
}

/** План одной строкой: «perimeter (3) · новый проект «rag-toy» (1)». */
export function describePlan(plan: AdoptPlan): string {
  const parts = plan.groups.map((g) => (g.project ? g.project.name : `новый проект «${g.create}»`) + ` (${g.sessions.length})`);
  if (plan.failed.length > 0) parts.push(`без папки: ${plan.failed.length}`);
  return parts.join(' · ');
}
