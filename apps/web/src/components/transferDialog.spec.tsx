// Перенос сессии — экраны (рендер в строку — без браузера; клики и живой перенос — на стенде transfer-shot.mts):
// цели и выбор на цели (проект/профиль/модель, подсказка о проекте, подтверждение словами), ход (этап, байты, полоса),
// итог (куда, что на источнике, предупреждения); шапка сессии — «…» только с целями, правом admin и возможностью
// хоста; сайдбар — переехавшая внизу с «→ куда», приехавшая — строка в ленте.
import { renderToString } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { ConsoleProvider, useConsole } from '../app/Console';
import { LiveSource } from '../data/live';
import { parseTargets } from '../lib/url';
import { SessionHeader, canTransfer } from './SessionHeader';
import { Sidebar } from './Sidebar';
import { TargetList, TargetPicks, TransferDoneView, TransferRunView, transferDoneText, transferPlan } from './TransferDialog';

/** renderToString ставит \x3c!-- --\x3e между соседними текстовыми узлами — для сверок текста убираем. */
const txt = (html: string): string => html.replace(/<!-- -->/g, '');
const mem = new Map<string, string>();
let search = '';
beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('document', { documentElement: { dataset: {} } });
  vi.stubGlobal('location', { host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: 'http://127.0.0.1:5174/', pathname: '/', get search() { return search; } });
});

const demo = { id: 'p-demo', name: 'demo', path: '/srv/projects/demo', model: 'glm-5.4', permissionMode: 'plan' };
const shop = { id: 'p-shop', name: 'Магазин', path: '/srv/projects/shop' };
const target = { id: 'c-v2', name: 'Полигон', wsUrl: 'ws://127.0.0.1:8801' };
const target2 = { id: 'local-v2', name: 'Этот компьютер · v2', wsUrl: 'ws://127.0.0.1:8792' };
const session = { id: '11111111-1111-4111-8111-111111111111', name: 'Разбор', state: 'dead' as const, needs: null, model: 'glm-5.4', permissionMode: 'acceptEdits', effort: 'high' as const, projectId: 'p-src' };

/** Источник с сессиями из «хаба»; права — как у устройства (по ключу) или все (локально). */
async function hub(o: { sessions?: unknown[]; rights?: string[]; features?: string[]; projects?: unknown[] } = {}) {
  const client = {
    cmd: async (f: Record<string, unknown>) => {
      if (f['type'] === 'cmd:session.list') return { ok: true, data: { sessions: o.sessions ?? [] } };
      if (f['type'] === 'cmd:project.list') return { ok: true, data: { projects: o.projects ?? [demo, shop] } };
      return { ok: true, data: {} };
    },
    subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    state: { ready: true, generation: 1, blocked: null, rights: new Set(o.rights ?? ['read', 'write', 'perm', 'admin']) },
    rights: new Set(o.rights ?? ['read', 'write', 'perm', 'admin']),
    features: o.features ?? ['subscribe', 'models', 'session.transfer'],
  };
  const source = new LiveSource(client as never, { keyed: o.rights !== undefined });
  await source.start();
  return source;
}

describe('тексты переноса', () => {
  it('план: подтверждение словами (куда, проект, что станет с источником), работающая — нельзя, чужого проекта — подсказка', () => {
    const calm = transferPlan({ session: { name: 'Разбор', state: 'idle', project: 'p-src' }, env: 'Этот компьютер', target, projects: [demo, shop], srcProjectName: 'demo', project: 'p-demo' });
    expect(calm.busy).toBe(false);
    expect(calm.blocked).toBe('');
    expect(calm.hint).toBe('');
    expect(calm.confirm).toBe('Сессия «Разбор» переедет на «Полигон» в проект «demo». На источнике («Этот компьютер») она станет архивной с пометкой «переехала → Полигон». Незакоммиченные правки поедут, если ветка на цели та же; новые файлы вне git — нет.');
    const noProject = transferPlan({ session: { name: 'Разбор', state: 'idle', project: 'p-src' }, env: 'A', target, projects: [demo, shop], srcProjectName: 'Нет такого', project: '' });
    expect(noProject.hint).toBe('Проекта «Нет такого» нет на «Полигон» — создать его можно заранее в «Проектах» той среды. Без проекта сессия перенесётся в папку по умолчанию той среды.');
    expect(noProject.confirm).toContain(' без проекта.');
    const running = transferPlan({ session: { name: 'x', state: 'run', project: null }, env: 'A', target, projects: [], project: '' });
    expect(running.busy).toBe(true);
    expect(running.blocked).toBe('Сессия работает — дождитесь конца хода и перенесите после.');
    expect(transferPlan({ session: { name: 'x', state: 'wait', project: null }, env: 'A', target, projects: [], project: '' }).busy).toBe(true);
    // проекта у сессии не было — подсказки о чужом проекте нет
    expect(transferPlan({ session: { name: 'x', state: 'idle', project: null }, env: 'A', target, projects: [], project: '' }).hint).toBe('');
  });
  it('итог словами: куда, в какой проект, сколько', () => {
    const r = { sessionId: 'n', session: { ...session, id: 'n', state: 'dead' as const, projectId: 'p-demo', movedFrom: 'Этот компьютер' }, bytes: 716_800, warnings: [], withoutPatch: false };
    expect(transferDoneText(r, target, [demo, shop])).toBe('Сессия «Разбор» перенесена на «Полигон» в проект «demo» — 700 КБ, остывшая: первое сообщение разбудит её там.');
    expect(transferDoneText({ ...r, session: { ...r.session, projectId: undefined } }, target, [demo, shop])).toBe('Сессия «Разбор» перенесена на «Полигон» без проекта — 700 КБ, остывшая: первое сообщение разбудит её там.');
  });
});

describe('экраны диалога', () => {
  it('цели: одна — уже выбрана строкой; несколько — радиосписок с отметкой', () => {
    expect(renderToString(<TargetList targets={[target]} picked={target} onPick={() => undefined} />)).toContain('Куда: <b>Полигон</b>');
    const html = renderToString(<TargetList targets={[target, target2]} picked={target2} onPick={() => undefined} />);
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('aria-checked="false"');
    expect(html).toContain('data-target="c-v2"');
    expect(html).toMatch(/class="[^"]*\bon\b[^"]*"[^>]*data-target="local-v2"/);
    expect(html).toContain('Этот компьютер · v2');
  });
  it('выбор на цели: проект («Без проекта» + проекты цели), профиль и модель цели (по умолчанию), подсказка и подтверждение', () => {
    const plan = { hint: 'подсказка о проекте', blocked: '', confirm: 'Сессия переедет' };
    const html = renderToString(<TargetPicks target={{ projects: [demo, shop], profiles: [{ name: 'zai2', displayName: 'zai-2' }], models: [{ id: 'glm-5.4', label: 'GLM 5.4' }, { id: 'opus' }], defaultModel: 'opus' }} project="p-shop" profile="" model="glm-5.4" plan={plan} onProject={() => undefined} onProfile={() => undefined} onModel={() => undefined} />);
    expect(html).toContain('aria-label="Проект на цели"');
    expect(html).toContain('<option value="">Без проекта</option>'); // выбран проект — «Без проекта» без selected
    expect(html).toContain('<option value="p-shop" selected="">Магазин</option>');
    expect(html).toContain('<option value="p-demo">demo</option>');
    expect(html).toContain('aria-label="Профиль на цели"');
    expect(html).toMatch(/<option value="" selected="">По умолчанию цели<\/option>/);
    expect(html).toContain('<option value="zai2">zai-2</option>');
    expect(html).toContain('aria-label="Модель на цели"');
    expect(html).toContain('<option value="">По умолчанию (opus)</option>');
    expect(html).toContain('<option value="glm-5.4" selected="">GLM 5.4</option>');
    expect(html).toContain('подсказка о проекте');
    expect(html).toContain('data-live="transfer-confirm">Сессия переедет');
    // сессия работает — нельзя, словами
    expect(renderToString(<TargetPicks target={{ projects: [], profiles: [], models: [] }} project="" profile="" model="" plan={{ hint: '', blocked: 'Сессия работает', confirm: '' }} onProject={() => undefined} onProfile={() => undefined} onModel={() => undefined} />)).toContain('Сессия работает');
  });
  it('ход: этап словами с именами сред, байты, полоса; итог: куда, что на источнике, предупреждения', () => {
    const run = renderToString(<TransferRunView progress={{ phase: 'read', bytes: 131072, total: 716800 }} from="Этот компьютер" to="Полигон" />);
    expect(run).toContain('Читаю с «Этот компьютер» · 128 КБ из 700 КБ');
    expect(run).toContain('data-bytes="131072" data-total="716800"');
    expect(run).toContain('role="progressbar"');
    expect(run).toContain('width:18.285714285714285%');
    expect(renderToString(<TransferRunView progress={{ phase: 'export', bytes: 0, total: 0 }} from="A" to="B" />)).toContain('Готовлю на «A»…');
    const result = { sessionId: 'n', session: { ...session, id: 'n', state: 'dead' as const, projectId: 'p-demo', movedFrom: 'Этот компьютер' }, bytes: 716800, warnings: ['Ветки разошлись: правки не перенесены.'], withoutPatch: true };
    const done = renderToString(<TransferDoneView result={result} target={target} projects={[demo]} env="Этот компьютер" />);
    expect(done).toContain('Сессия «Разбор» перенесена на «Полигон» в проект «demo»');
    expect(txt(done)).toContain('Здесь, на «Этот компьютер», сессия осталась в архиве с пометкой «переехала → Полигон»');
    expect(done).toContain('Ветки разошлись: правки не перенесены.');
    expect(renderToString(<TransferDoneView result={{ ...result, warnings: [] }} target={target} projects={[demo]} env="A" />)).not.toContain('twarn');
  });
});

describe('шапка сессии: пункт переноса — по целям, праву и возможности', () => {
  it('условие: живой режим, цели от приложения, право admin, возможность session.transfer', () => {
    const base = { live: true, source: { can: () => true, features: ['session.transfer'] } };
    expect(canTransfer({ ...base, targets: [target] })).toBe(true);
    expect(canTransfer({ ...base, targets: [] })).toBe(false);
    expect(canTransfer({ live: false, targets: [target], source: base.source })).toBe(false);
    expect(canTransfer({ live: true, targets: [target], source: null })).toBe(false);
    expect(canTransfer({ ...base, targets: [target], source: { can: () => false, features: ['session.transfer'] } })).toBe(false);
    expect(canTransfer({ ...base, targets: [target], source: { can: () => true, features: ['subscribe'] } })).toBe(false);
  });
  it('шапка: «…» показан с целями и правом; без целей (телефон, стенд), без admin или без возможности — нет; иконка удаления на месте', async () => {
    const src = [{ ...session, archived: true, movedTo: 'Полигон' }, { ...session, id: '22222222-2222-4222-8222-222222222222', name: 'Вторая', state: 'idle' }];
    const render = async (o: { search: string; rights?: string[]; features?: string[] }) => {
      search = o.search;
      const source = await hub({ sessions: src, ...(o.rights ? { rights: o.rights } : {}), ...(o.features ? { features: o.features } : {}) });
      return renderToString(<ConsoleProvider live={source}><SessionHeader /></ConsoleProvider>);
    };
    const targetsParam = `env=${encodeURIComponent('Этот компьютер')}&targets=${encodeURIComponent(JSON.stringify([target]))}`;
    const open = `view=session&id=22222222-2222-4222-8222-222222222222`;
    const ok = await render({ search: `?${open}&${targetsParam}` });
    expect(ok).toContain('aria-label="Действия с сессией"');
    expect(ok).toContain('data-live="session-menu"');
    expect(ok).toContain('ic ic-more');
    expect(ok).toContain('aria-label="Удалить сессию"');
    expect(ok).toContain('ic ic-trash');
    // первая живая сессия открыта (архивная — не первая)
    expect(ok).toContain('Вторая');
    // без целей — кнопки нет
    expect(await render({ search: `?${open}&live=ws://x` })).not.toContain('data-live="session-menu"');
    expect(await render({ search: `?${open}&env=${encodeURIComponent('Этот компьютер')}` })).not.toContain('data-live="session-menu"');
    // без admin (телефон по ключу) — нет; без возможности хоста — нет
    expect(await render({ search: `?${open}&${targetsParam}`, rights: ['read', 'write', 'perm'] })).not.toContain('data-live="session-menu"');
    expect(await render({ search: `?${open}&${targetsParam}`, features: ['subscribe'] })).not.toContain('data-live="session-menu"');
    // пульт понял цели и метку среды из адреса
    expect(parseTargets(new URLSearchParams(targetsParam))).toEqual({ env: 'Этот компьютер', targets: [target] });
  });
  it('цели и метка — в состоянии пульта (Console): из адреса, в подставном режиме целей нет', async () => {
    search = `?live=ws://x&env=${encodeURIComponent('Полигон')}&targets=${encodeURIComponent(JSON.stringify([target2]))}`;
    let seen: unknown = null;
    const Probe = () => { const c = useConsole(); seen = { targets: c.targets, env: c.env, live: c.live }; return null; };
    const source = await hub({ sessions: [session] });
    renderToString(<ConsoleProvider live={source}><Probe /></ConsoleProvider>);
    expect(seen).toEqual({ targets: [target2], env: 'Полигон', live: true });
    search = '';
    renderToString(<ConsoleProvider live={undefined}><Probe /></ConsoleProvider>);
    expect(seen).toEqual({ targets: [], env: '127.0.0.1:5174', live: false });
  });
});

describe('список и лента: переехавшая — внизу с «→ куда», приехавшая — строка в ленте', () => {
  it('сайдбар: архивная не в группе, внизу с пометкой; приехавшая (movedFrom) — в группе, строка «переехала из …» над лентой', async () => {
    const moved = { ...session, id: '33333333-3333-4333-8333-333333333333', name: 'Приехавшая', state: 'idle', projectId: 'p-demo', movedFrom: 'Этот компьютер' };
    const archived = { ...session, id: '44444444-4444-4444-8444-444444444444', name: 'Уехавшая', state: 'dead', projectId: 'p-demo', archived: true, movedTo: 'Полигон' };
    const source = await hub({ sessions: [moved, archived] });
    source.open = async () => undefined;
    source.isOpen = (id) => id === moved.id;
    source.feed = () => [];
    const side = renderToString(<ConsoleProvider live={source}><Sidebar onHide={() => undefined} /></ConsoleProvider>);
    const archiveAt = side.indexOf('data-live="archive"');
    const archivedAt = side.indexOf('data-live="archived-session"');
    expect(archiveAt).toBeGreaterThan(0);
    expect(archivedAt).toBeGreaterThan(archiveAt);
    expect(txt(side)).toMatch(/class="srow archived"[^>]*>[\s\S]*?ic-arrow[\s\S]*?<\/i> Полигон<\/span>/); // иконка-стрелка и куда
    expect(txt(side)).toContain('data-live="archived-session"');
    // до «Архива» — группа demo с приехавшей и без уехавшей; после — уехавшая
    const [before, after] = txt(side).split('data-live="archive"');
    expect(before).toMatch(/data-project-group="p-demo"[\s\S]*Приехавшая/);
    expect(before).not.toContain('Уехавшая');
    expect(after).toContain('Уехавшая');
    // лента приехавшей: Console ставит строку «переехала из …» над лентой эффектом (стенд), сам блок — компонентом
    const { MovedLine } = await import('./Feed');
    expect(txt(renderToString(<MovedLine item={{ kind: 'moved', from: 'Этот компьютер' }} />))).toContain('Сессия переехала из «Этот компьютер» — история и настройки с собой; работа продолжается здесь.');
    // сессия со сводкой: rowOf несёт archived/movedTo/movedFrom и настройки как есть
    const row = source.sessions.find((s) => s.id === moved.id)!;
    expect(row.archived).toBeUndefined();
    expect(row).toMatchObject({ movedFrom: 'Этот компьютер', modelId: 'glm-5.4', permissionMode: 'acceptEdits', effort: 'high' });
    expect(source.sessions.find((s) => s.id === archived.id)).toMatchObject({ archived: true, movedTo: 'Полигон' });
  });
});
