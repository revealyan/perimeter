// Сайдбар: обе среды в одном списке. Сверху общий «Ждут тебя» (с меткой среды), внизу общий архив.
// «Смесь» (шаг 4): проекты сверху — группы по имени через все среды (mergedProjectGroups), среда — меткой
// на строке и фильтром; layoutEnvs собирает строки по средам (ждущие, воркеры под родителем, архив) до группировки.
// Чистые функции без React.
import type { EnvId, ProjectInfo } from '../supervisor';
import { groupOf, orderAt, type GroupId, type SessionLike } from './sessionGroups';

/** Порядок статусов внутри секции среды («ждут» — наверху, в общей группе). */
/**
 * Порядок строк: сверху — где идёт ход; остальные (готовы/новые/остыли) — одной кучей по давности. Сон и пробуждение
 * строку не двигают (владелец 2026-11-26: «шов незаметным»): остывшая отличается только иконкой.
 */
const sectionRank = (g: GroupId): number => (g === 'working' ? 0 : 1);

export interface EnvInput<T> {
  env: EnvId;
  sessions: Iterable<T>;
  /** имя проекта сессии в этой среде (проекты разных сред связаны по имени) */
  projectName: (s: T) => string | undefined;
}

export interface EnvFilter {
  /** undefined — все проекты; null — без проекта; строка — имя проекта (без учёта регистра) */
  project?: string | null;
  query?: string;
}

export interface Tagged<T> { env: EnvId; s: T }

export interface EnvSection<T> {
  env: EnvId;
  /** строки секции (без ждущих — они в общей группе; воркеры делегирования — под родителем в children) */
  rows: Array<{ s: T; group: GroupId }>;
  /** воркеры делегирования: id родителя → строки (родитель гарантированно есть в rows) */
  children: Map<string, T[]>;
  /** все живые сессии среды, прошедшие фильтр (вместе с ждущими) */
  total: number;
}

export interface EnvLayout<T> {
  waiting: Array<Tagged<T>>;
  sections: Array<EnvSection<T>>;
  archived: Array<Tagged<T>>;
  total: number;
}

const norm = (s: string) => s.trim().toLowerCase();

export function layoutEnvs<T extends SessionLike>(inputs: Array<EnvInput<T>>, filter: EnvFilter = {}): EnvLayout<T> {
  const q = norm(filter.query ?? '');
  const want = typeof filter.project === 'string' ? norm(filter.project) : filter.project;
  const byRecent = (a: SessionLike, b: SessionLike) => orderAt(b) - orderAt(a);
  const waiting: Array<Tagged<T>> = [];
  const archived: Array<Tagged<T>> = [];
  const sections: Array<EnvSection<T>> = [];
  let total = 0;
  for (const inp of inputs) {
    const passed = [...inp.sessions].filter((s) => {
      if (q !== '' && !s.name.toLowerCase().includes(q)) return false;
      if (want === undefined) return true;
      const name = inp.projectName(s);
      return want === null ? name === undefined : name !== undefined && norm(name) === want;
    });
    const rows: Array<{ s: T; group: GroupId }> = [];
    const children = new Map<string, T[]>();
    // родитель должен быть виден как строка: воркер без видимого родителя (архив, фильтр) — обычной строкой, чтобы не потерялся
    const visibleIds = new Set(passed.filter((s) => !s.archived).map((s) => s.id));
    let envTotal = 0;
    for (const s of passed) {
      if (s.archived) { archived.push({ env: inp.env, s }); continue; }
      envTotal++;
      const g = groupOf(s);
      // ждущий воркер — карточкой в общий «Ждут тебя» (отвечать!), нестрогий — строкой под родителем
      if (g !== 'waiting' && s.parentSessionId !== undefined && visibleIds.has(s.parentSessionId)) {
        const list = children.get(s.parentSessionId) ?? [];
        list.push(s);
        children.set(s.parentSessionId, list);
        continue;
      }
      if (g === 'waiting') waiting.push({ env: inp.env, s });
      else rows.push({ s, group: g });
    }
    rows.sort((a, b) => sectionRank(a.group) - sectionRank(b.group) || byRecent(a.s, b.s));
    sections.push({ env: inp.env, rows, children, total: envTotal });
    total += envTotal;
  }
  waiting.sort((a, b) => byRecent(a.s, b.s));
  archived.sort((a, b) => byRecent(a.s, b.s));
  return { waiting, sections, archived, total };
}

/** Проекты обеих сред одним списком по имени (без учёта регистра): где какой есть. */
export function mergeProjects(lists: Array<{ env: EnvId; projects: ProjectInfo[] }>): MergedProject[] {
  const out = new Map<string, MergedProject>();
  for (const { env, projects } of lists) {
    for (const p of projects) {
      const k = norm(p.name);
      let e = out.get(k);
      if (!e) {
        e = { name: p.name.trim(), envs: [], paths: {}, ids: {} };
        out.set(k, e);
      }
      if (!e.envs.includes(env)) e.envs.push(env);
      e.paths[env] ??= p.path;
      e.ids[env] ??= p.id;
    }
  }
  return [...out.values()];
}

export interface MergedProject { name: string; envs: EnvId[]; paths: Partial<Record<EnvId, string>>; /** id проекта в каждой среде (для «+»: новая сессия в проекте) */ ids: Partial<Record<EnvId, string>> }

// ─── группы по проектам внутри среды (как в Claude Code Desktop) ─────────────

export interface ProjectGroup<T> {
  /** id проекта; null — сессии без проекта (или проект удалён) */
  projectId: string | null;
  name: string | null;
  rows: Array<{ s: T; group: GroupId }>;
  /** последняя активность в группе (0 — сессий нет) */
  latest: number;
}

/**
 * Строки секции среды — группами по проектам: проекты со свежей активностью выше, внутри — свежие сверху.
 * includeEmpty — показать и проекты среды без сессий (у них «+», чтобы начать сессию); «без проекта» — последней.
 */
export function projectGroups<T extends SessionLike & { lastActivity: number }>(
  rows: Array<{ s: T; group: GroupId }>,
  projects: Array<Pick<ProjectInfo, 'id' | 'name'>>,
  opts: { includeEmpty?: boolean } = {},
): Array<ProjectGroup<T>> {
  const known = new Map(projects.map((p) => [p.id, p.name]));
  const groups = new Map<string, ProjectGroup<T>>();
  const keyOf = (pid: string | undefined) => (pid !== undefined && known.has(pid) ? pid : '');
  for (const r of rows) {
    const k = keyOf(r.s.projectId);
    let g = groups.get(k);
    if (!g) {
      g = { projectId: k === '' ? null : k, name: k === '' ? null : known.get(k)!, rows: [], latest: 0 };
      groups.set(k, g);
    }
    g.rows.push(r);
    g.latest = Math.max(g.latest, orderAt(r.s));
  }
  if (opts.includeEmpty) {
    for (const p of projects) if (!groups.has(p.id)) groups.set(p.id, { projectId: p.id, name: p.name, rows: [], latest: 0 });
  }
  for (const g of groups.values()) g.rows.sort((a, b) => orderAt(b.s) - orderAt(a.s));
  return [...groups.values()].sort((a, b) => {
    if ((a.projectId === null) !== (b.projectId === null)) return a.projectId === null ? 1 : -1; // «без проекта» — в конце
    if (b.latest !== a.latest) return b.latest - a.latest;
    return (a.name ?? '').localeCompare(b.name ?? '', 'ru');
  });
}

// ─── «Смесь»: проекты сверху, среда — меткой на строке ──────────────────────

export interface MergedGroup<T> {
  /** нормализованное имя проекта; '' — без проекта (или проект удалён) */
  key: string;
  name: string | null;
  /** id проекта по средам — для «+» (новая сессия в проекте) */
  ids: Partial<Record<EnvId, string>>;
  rows: Array<Tagged<T> & { group: GroupId }>;
  /** последняя активность в группе (0 — сессий нет) */
  latest: number;
}

// ─── свёртка воркеров под родителем (владелец 24.12: скрин старого сайдбара — родитель «тж, хочу значит че…» и под
// ним 12 воркеров с бейджами zai/zai-2; список утопал в чужих строках) ─────────────────────────────────────────

/** localStorage: { [id родителя]: true | false } — выбор человека шевроном (развёрнуто / свёрнуто); нет записи — умолчание. */
export const PARENTS_OPEN_KEY = 'perimeter:parents-open';
/** Активный родитель с немногими детьми — развёрнут (гнездо видно целиком); с многими — свёрнут, как все. */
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
 * Развёрнуты ли воркеры под родителем: выбор человека (шеврон, по id родителя) — важнее всего; иначе умолчание —
 * активная дочерняя разворачивает (иначе активная строка невидима), активный родитель с детьми не больше
 * ACTIVE_PARENT_MAX — развёрнут, прочие — свёрнуты (одна строка родителя со счётчиком «+N»).
 */
export const parentOpen = (i: FoldInput): boolean => i.saved !== undefined ? i.saved : i.childActive || (i.parentActive && i.children <= ACTIVE_PARENT_MAX);

/** Работающие дети (ход, подготовка) — пометка «⟳ N» у свёрнутого родителя. */
export const workingCount = (children: readonly Pick<SessionLike, 'state'>[]): number =>
  children.filter((s) => s.state === 'working' || s.state === 'initializing' || s.state === 'creating').length;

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
 * Строки секций обеих сред — группами по ИМЕНИ проекта (среды связаны по имени): со свежей активностью выше,
 * внутри — работающие, затем свежие; «без проекта» — последней. includeEmpty — и проекты без сессий (у них «+»).
 */
export function mergedProjectGroups<T extends SessionLike>(
  sections: Array<EnvSection<T>>,
  projectName: (env: EnvId, s: T) => string | undefined,
  projects: MergedProject[],
  opts: { includeEmpty?: boolean } = {},
): Array<MergedGroup<T>> {
  const byName = new Map(projects.map((p) => [norm(p.name), p]));
  const groups = new Map<string, MergedGroup<T>>();
  for (const sec of sections) {
    for (const r of sec.rows) {
      const name = projectName(sec.env, r.s);
      const k = name === undefined ? '' : norm(name);
      const p = byName.get(k);
      let g = groups.get(k);
      if (!g) {
        g = { key: k, name: p?.name ?? name?.trim() ?? null, ids: { ...(p?.ids ?? {}) }, rows: [], latest: 0 };
        groups.set(k, g);
      }
      g.rows.push({ env: sec.env, s: r.s, group: r.group });
      g.latest = Math.max(g.latest, orderAt(r.s));
    }
  }
  if (opts.includeEmpty) {
    for (const p of projects) if (!groups.has(norm(p.name))) groups.set(norm(p.name), { key: norm(p.name), name: p.name, ids: p.ids, rows: [], latest: 0 });
  }
  for (const g of groups.values()) g.rows.sort((a, b) => sectionRank(a.group) - sectionRank(b.group) || orderAt(b.s) - orderAt(a.s));
  return [...groups.values()].sort((a, b) => {
    if ((a.key === '') !== (b.key === '')) return a.key === '' ? 1 : -1; // «без проекта» — в конце
    if (b.latest !== a.latest) return b.latest - a.latest;
    return (a.name ?? '').localeCompare(b.name ?? '', 'ru');
  });
}
