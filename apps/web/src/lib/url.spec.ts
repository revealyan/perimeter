// Адрес страницы: по нему открывается то же состояние; неизвестный раздел настроек — «Общие».
import { describe, expect, it } from 'vitest';
import { navOf, parseView, viewParams } from './url';

describe('адрес страницы', () => {
  it('по умолчанию — последняя сессия', () => {
    expect(parseView(new URLSearchParams(''), 'redesign')).toEqual({ kind: 'session', id: 'redesign' });
    expect(parseView(new URLSearchParams('view=bogus'), 'x')).toEqual({ kind: 'session', id: 'x' });
  });
  it('круг: состояние → адрес → состояние', () => {
    for (const v of [{ kind: 'session', id: 'a' }, { kind: 'new' }, { kind: 'tasks' }, { kind: 'search' }, { kind: 'kb' }, { kind: 'settings', section: 'envs' }] as const) {
      expect(parseView(new URLSearchParams(viewParams(v)), 'a')).toEqual(v);
    }
  });
  it('неизвестный раздел настроек — «Общие»; подсветка сайдбара — по странице', () => {
    expect(parseView(new URLSearchParams('view=settings&section=nope'), 'a')).toEqual({ kind: 'settings', section: 'general' });
    expect(navOf({ kind: 'session', id: 'a' })).toBeNull();
    expect(navOf({ kind: 'tasks' })).toBe('tasks');
  });
});
