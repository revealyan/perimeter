import { describe, expect, it } from 'vitest';
import type { FoundSession } from '../supervisor';
import { describePlan, planAdopt, uniqueProjectName } from './foreignAdopt';
import { normPath, pathBase, pathInside } from './paths';

const s = (claudeSessionId: string, cwd: string | null): FoundSession => ({
  claudeSessionId, cwd, account: 'default', title: `сессия ${claudeSessionId}`, firstPrompt: null, updatedAt: 0, bytes: 0, messages: 2, gitBranch: null, entrypoint: 'cli',
});
const projects = [
  { id: 'p1', name: 'perimeter', path: '/home/yan/projects/perimeter' },
  { id: 'p2', name: 'docs', path: '/home/yan/projects/perimeter/docs' },
  { id: 'p3', name: 'App', path: 'C:\\devs\\app' },
];

describe('пути', () => {
  it('внутри: слэши, концевой слэш, регистр Windows; POSIX с регистром', () => {
    expect(pathInside('/home/yan/projects/perimeter/packages/x', '/home/yan/projects/perimeter/')).toBe(true);
    expect(pathInside('/home/yan/projects/perimeter', '/home/yan/projects/perimeter')).toBe(true);
    expect(pathInside('/home/yan/projects/perimeter-2', '/home/yan/projects/perimeter')).toBe(false);
    expect(pathInside('/home/yan/Projects/Perimeter', '/home/yan/projects/perimeter')).toBe(false);
    expect(pathInside('c:\\DEVS\\app\\src', 'C:/devs/App/')).toBe(true);
  });
  it('последняя папка — имя проекта, с исходным регистром; пусто — «проект»', () => {
    expect(pathBase('C:\\devs\\My-App\\')).toBe('My-App');
    expect(pathBase('/home/yan/rag-toy')).toBe('rag-toy');
    expect(pathBase('/')).toBe('проект');
    expect(normPath('C:\\Users\\Yan\\App/')).toBe('c:/users/yan/app');
  });
});

describe('план заведения чужих сессий в проект', () => {
  it('по папке: готовый проект (самый вложенной), без проекта — новое имя без конфликтов; без папки — нельзя', () => {
    const plan = planAdopt([
      s('a', '/home/yan/projects/perimeter'),
      s('b', '/home/yan/projects/perimeter/docs/design'),
      s('c', '/home/yan/rag-toy'),
      s('d', 'C:\\devs\\app'),
      s('e', null),
    ], projects);
    expect(plan.groups.map((g) => [g.cwd, g.project?.name ?? null, g.create, g.sessions.length])).toEqual([
      ['/home/yan/projects/perimeter', 'perimeter', null, 1],
      ['/home/yan/projects/perimeter/docs/design', 'docs', null, 1],
      ['/home/yan/rag-toy', null, 'rag-toy', 1],
      ['C:\\devs\\app', 'App', null, 1],
    ]);
    expect(plan.failed).toEqual([{ title: 'сессия e', error: 'в транскрипте не записана папка' }]);
    expect(describePlan(plan)).toBe('perimeter (1) · docs (1) · новый проект «rag-toy» (1) · App (1) · без папки: 1');
  });

  it('одна папка двумя записями (слэши, регистр) — одна группа; имя проекта не совпадает с существующим', () => {
    const plan = planAdopt([s('a', 'C:\\devs\\App'), s('b', 'c:/devs/app/')], [...projects, { id: 'p9', name: 'rag-toy', path: '/x/rag-toy' }]);
    expect(plan.groups).toHaveLength(1);
    expect(plan.groups[0]!.project?.name).toBe('App');
    const fresh = planAdopt([s('a', '/home/yan/rag-toy/')], [{ id: 'p9', name: 'RAG-toy', path: '/elsewhere' }]);
    expect(fresh.groups[0]!.create).toBe('rag-toy-2');
  });

  it('уникальное имя: как есть, затем -2, -3', () => {
    expect(uniqueProjectName('app', ['perimeter'])).toBe('app');
    expect(uniqueProjectName('App', ['app'])).toBe('App-2');
    expect(uniqueProjectName('app', ['APP', 'app-2'])).toBe('app-3');
  });
});
