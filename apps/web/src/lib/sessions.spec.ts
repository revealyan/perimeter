// Список сайдбара: группы по проектам после фильтра среды, ждущие — отдельно, счётчики чипов.
import { describe, expect, it } from 'vitest';
import type { SessionRow } from '../data/types';
import { envCounts, sidebarGroups, urgentSessions } from './sessions';

const S = (id: string, project: string | null, env: SessionRow['env'], urgent = false): SessionRow =>
  ({ id, name: id, project, env, model: '', time: 'сейчас', state: 'idle', urgent });
const projects = [{ id: 'a', name: 'a', remote: true }, { id: 'b', name: 'b', remote: false }];
const rows = [S('need', 'a', 'vps', true), S('a1', 'a', 'vps'), S('a2', 'a', 'here'), S('b1', 'b', 'here'), S('loose', null, 'vps')];

describe('список сайдбара', () => {
  it('все: группы по проектам, сессия без проекта не показывается, ждущая — вне группы', () => {
    const g = sidebarGroups(rows, projects, 'all');
    expect(g.map((x) => [x.project.id, x.sessions.map((s) => s.id)])).toEqual([['a', ['a1', 'a2']], ['b', ['b1']]]);
    expect(urgentSessions(rows, 'all').map((s) => s.id)).toEqual(['need']);
  });
  it('фильтр по среде оставляет только свои, пустые проекты пропадают', () => {
    const g = sidebarGroups(rows, projects, 'here');
    expect(g.map((x) => [x.project.id, x.sessions.map((s) => s.id)])).toEqual([['a', ['a2']], ['b', ['b1']]]);
    expect(urgentSessions(rows, 'here')).toEqual([]);
    expect(urgentSessions(rows, 'vps').map((s) => s.id)).toEqual(['need']);
    expect(sidebarGroups(rows, projects, 'vps').map((x) => x.project.id)).toEqual(['a']);
  });
  it('счётчики для чипов: все, здесь, VPS', () => {
    expect(envCounts(rows)).toEqual({ all: 5, here: 2, vps: 3 });
  });
  it('живые данные: сессия с projectId вне списка проектов — своя группа с именем = id; без проекта — последней', () => {
    const live = [...rows, S('gone1', 'gone', 'vps'), S('gone2', 'gone', 'vps'), S('gone3', 'gone', 'here')];
    const g = sidebarGroups(live, projects, 'all', { projectless: true });
    expect(g.map((x) => [x.project.id, x.project.name, x.sessions.map((s) => s.id)])).toEqual([
      ['a', 'a', ['a1', 'a2']], ['b', 'b', ['b1']], ['gone', 'gone', ['gone1', 'gone2', 'gone3']], ['', 'Без проекта', ['loose']],
    ]);
    // фильтр среды действует и на них; без projectless — как в подставных данных
    expect(sidebarGroups(live, projects, 'here', { projectless: true }).map((x) => x.project.id)).toEqual(['a', 'b', 'gone']);
    expect(sidebarGroups(live, projects, 'all').map((x) => x.project.id)).toEqual(['a', 'b']);
    // проектов нет вовсе (хаб без проектов): сессии, помнящие свои, — группами по id, без проекта — в конце
    expect(sidebarGroups(rows, [], 'all', { projectless: true }).map((x) => [x.project.name, x.sessions.map((s) => s.id)])).toEqual([['a', ['a1', 'a2']], ['b', ['b1']], ['Без проекта', ['loose']]]);
  });
});
