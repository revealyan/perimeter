// Список сайдбара: группы по проектам после фильтра среды, ждущие — отдельно, счётчики чипов; воркеры делегирования
// (ЭП-2) — вложенными строками под родителем, вне счётчика группы. Свёртка воркеров (24.12): умолчание, выбор человека
// по id родителя, работающие дети, бейдж «◆ аккаунт» и подпись «субагент · аккаунт».
import { describe, expect, it } from 'vitest';
import type { SessionRow } from '../data/types';
import { ACTIVE_PARENT_MAX, envCounts, isWorker, loadParentsOpen, parentName, parentOpen, sidebarGroups, subagentBadge, subagentLabel, urgentSessions, withParentOpen, workersOf, workingCount } from './sessions';

const S = (id: string, project: string | null, env: SessionRow['env'], urgent = false): SessionRow =>
  ({ id, name: id, project, env, model: '', time: 'сейчас', state: 'idle', urgent });
const W = (id: string, parent: string, project: string | null, extra: Partial<SessionRow> = {}): SessionRow =>
  ({ ...S(id, project, 'vps'), parent, agentOf: 'delegate_to_agent', ...extra });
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
  it('воркеры делегирования (ЭП-2): вложенной строкой под родителем, в счётчике группы не считаются; родитель не виден — обычной строкой; ждущий воркер — в «Ждут тебя»', () => {
    const live = [...rows, W('w1', 'a1', 'a'), W('w2', 'a1', 'a'), W('w3', 'a2', 'a', { profileId: 'zai' }), W('w4', 'gone', 'b'), W('w5', 'loose', null), W('w6', 'a1', 'a', { state: 'wait', urgent: true })];
    const g = sidebarGroups(live, projects, 'all', { projectless: true });
    // группа a: строки a1, a2 (счётчик 2 — воркеры не считаются); под a1 — w1, w2, под a2 — w3
    const a = g.find((x) => x.project.id === 'a')!;
    expect(a.sessions.map((s) => s.id)).toEqual(['a1', 'a2']);
    expect([...a.workers.keys()]).toEqual(['a1', 'a2']);
    expect(a.workers.get('a1')!.map((s) => s.id)).toEqual(['w1', 'w2']);
    expect(a.workers.get('a2')!.map((s) => s.id)).toEqual(['w3']);
    // родителя w4 нет в списке — воркер обычной строкой группы b; w5 — под «Без проекта» строкой (родитель loose там же — вложен)
    expect(g.find((x) => x.project.id === 'b')!.sessions.map((s) => s.id)).toEqual(['b1', 'w4']);
    expect(g.find((x) => x.project.id === 'b')!.workers.size).toBe(0);
    const loose = g.find((x) => x.project.id === '')!;
    expect(loose.sessions.map((s) => s.id)).toEqual(['loose']);
    expect(loose.workers.get('loose')!.map((s) => s.id)).toEqual(['w5']);
    // ждущий воркер — не в группе, а в «Ждут тебя» (с пометкой «сабагент · родитель»)
    expect(urgentSessions(live, 'all').map((s) => s.id)).toEqual(['need', 'w6']);
    expect(parentName(live, live.find((s) => s.id === 'w6')!)).toBe('a1');
    expect(parentName(live, live.find((s) => s.id === 'w4')!)).toBe('родитель скрыт');
    expect(parentName(live, live.find((s) => s.id === 'a1')!)).toBeNull();
    expect(isWorker(live.find((s) => s.id === 'w1')!)).toBe(true);
    expect(isWorker(live.find((s) => s.id === 'a1')!)).toBe(false);
    expect(workersOf(live, 'a1').map((s) => s.id)).toEqual(['w1', 'w2', 'w6']); // ждущий — тоже воркер родителя (в «Ждут тебя»)
    // фильтр среды: воркер другой среды — строка родителя видна, воркера нет
    expect(sidebarGroups(live, projects, 'here', { projectless: true }).find((x) => x.project.id === 'a')!.workers.size).toBe(0);
    // родитель ждёт (не в группе) — его воркер обычной строкой
    const waiting = live.map((s) => (s.id === 'a2' ? { ...s, urgent: true } : s));
    expect(sidebarGroups(waiting, projects, 'all').find((x) => x.project.id === 'a')!.sessions.map((s) => s.id)).toEqual(['a1', 'w3']);
    expect(sidebarGroups(waiting, projects, 'all').find((x) => x.project.id === 'a')!.workers.get('a1')!.length).toBe(2);
    // в подставных данных (без projectless) — то же правило внутри известных проектов
    expect(sidebarGroups(live, projects, 'all').map((x) => [x.project.id, x.sessions.map((s) => s.id)])).toEqual([['a', ['a1', 'a2']], ['b', ['b1', 'w4']]]);
    // пустая группа только из воркеров не появляется: родитель отфильтрован — воркер строкой, пустых групп нет
    expect(sidebarGroups([W('w', 'nope', 'a')], projects, 'all').map((x) => x.sessions.map((s) => s.id))).toEqual([['w']]);
  });
});

describe('свёртка воркеров под родителем (24.12)', () => {
  it('parentOpen: выбор человека важнее всего; иначе активная дочь разворачивает, активный родитель — только с немногими детьми, прочие — свёрнуты', () => {
    expect(ACTIVE_PARENT_MAX).toBe(3);
    expect(parentOpen({ saved: undefined, childActive: false, parentActive: false, children: 1 })).toBe(false);
    expect(parentOpen({ saved: undefined, childActive: true, parentActive: false, children: 12 })).toBe(true);
    expect(parentOpen({ saved: undefined, childActive: false, parentActive: true, children: ACTIVE_PARENT_MAX })).toBe(true);
    expect(parentOpen({ saved: undefined, childActive: false, parentActive: true, children: ACTIVE_PARENT_MAX + 1 })).toBe(false); // 12 воркеров владельца — свёрнуты и у активного родителя
    expect(parentOpen({ saved: false, childActive: true, parentActive: true, children: 1 })).toBe(false);
    expect(parentOpen({ saved: true, childActive: false, parentActive: false, children: 12 })).toBe(true);
  });
  it('workingCount — только идущие ходы; бейдж строки — компактный «◆ <аккаунт>» / «◆ субагент», подпись словами — «субагент · <аккаунт>» / «субагент»', () => {
    expect(workingCount([{ state: 'run' }, { state: 'wait' }, { state: 'idle' }, { state: 'run' }])).toBe(2);
    expect(subagentBadge('z.ai · GLM')).toBe('◆ z.ai · GLM');
    expect(subagentBadge('zai')).toBe('◆ zai');
    expect(subagentBadge(null)).toBe('◆ субагент');
    expect(subagentLabel('z.ai · GLM')).toBe('субагент · z.ai · GLM');
    expect(subagentLabel(null)).toBe('субагент');
  });
  it('хранение: только true/false записи, битое — пусто; переключение пишет/убирает запись', () => {
    const ls = { getItem: () => JSON.stringify({ a: true, b: false, c: 'yes', d: 1 }), setItem: (_k: string, _v: string) => undefined };
    expect(loadParentsOpen(ls)).toEqual({ a: true, b: false });
    expect(loadParentsOpen({ getItem: () => '{не json' })).toEqual({});
    expect(loadParentsOpen({ getItem: () => '[true]' })).toEqual({});
    expect(loadParentsOpen({ getItem: () => { throw new Error('нет хранилища'); } })).toEqual({});
    expect(withParentOpen({ a: true }, 'b', true)).toEqual({ a: true, b: true });
    expect(withParentOpen({ a: true, b: true }, 'b', false)).toEqual({ a: true, b: false });
    expect(withParentOpen({ a: true }, 'a', undefined)).toEqual({});
  });
});
