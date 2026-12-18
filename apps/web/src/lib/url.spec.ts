// Адрес страницы: по нему открывается то же состояние; неизвестный раздел настроек — «Общие». Цели переноса и метка
// среды (Э2-7) — из параметров targets/env, что передало приложение.
import { describe, expect, it } from 'vitest';
import { navOf, parseTargets, parseView, viewParams } from './url';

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

describe('цели переноса из адреса (Э2-7)', () => {
  const targets = [{ id: 'c-v2', name: 'Полигон', wsUrl: 'ws://127.0.0.1:8801' }, { id: 'local-v2', name: 'Этот компьютер · v2', wsUrl: 'ws://127.0.0.1:8792' }];
  it('приложение передало: targets (json) и env — метка этой среды', () => {
    const q = new URLSearchParams({ live: 'ws://127.0.0.1:8792', env: 'Этот компьютер', targets: JSON.stringify(targets) });
    expect(parseTargets(q)).toEqual({ env: 'Этот компьютер', targets });
    // как шлёт v2ConsoleUrl: encodeURIComponent(JSON.stringify([{id, name, wsUrl}]))
    const fromApp = new URLSearchParams(`env=${encodeURIComponent('Полигон')}&targets=${encodeURIComponent(JSON.stringify([{ id: 'local-v2', name: 'Этот компьютер · v2', wsUrl: 'ws://127.0.0.1:8792' }]))}`);
    expect(parseTargets(fromApp)).toEqual({ env: 'Полигон', targets: [targets[1]] });
  });
  it('нет параметров (телефон по ключу, стенд) — целей нет; один env без targets — целей нет; пустой env — null', () => {
    expect(parseTargets(new URLSearchParams(''))).toEqual({ env: null, targets: [] });
    expect(parseTargets(new URLSearchParams('env=A'))).toEqual({ env: 'A', targets: [] });
    expect(parseTargets(new URLSearchParams('env=%20%20&targets='))).toEqual({ env: null, targets: [] });
  });
  it('битый json, не массив, чужие записи (без id/имени/адреса, не ws), дубли по id — отбрасываются; имя — до 120 знаков', () => {
    const q = (targets: string) => new URLSearchParams({ env: 'X', targets });
    expect(parseTargets(q('not json'))).toEqual({ env: 'X', targets: [] });
    expect(parseTargets(q('{"id":"a"}'))).toEqual({ env: 'X', targets: [] });
    const mixed = JSON.stringify([targets[0], null, 5, { id: '', name: 'x', wsUrl: 'ws://a' }, { id: 'b', name: '', wsUrl: 'ws://a' }, { id: 'c', name: 'c', wsUrl: 'http://a' }, { id: 'd', name: 'd', wsUrl: 'wss://a/ws' }, { id: 'c-v2', name: 'дубль', wsUrl: 'ws://z' }, { id: 'e', name: 'n'.repeat(200), wsUrl: 'ws://e' }]);
    const r = parseTargets(q(mixed));
    expect(r.targets.map((t) => t.id)).toEqual(['c-v2', 'd', 'e']);
    expect(r.targets[1]!.wsUrl).toBe('wss://a/ws');
    expect(r.targets[2]!.name).toHaveLength(120);
  });
});
