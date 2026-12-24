// Воркеры делегирования в сайдбаре старого окна (владелец 24.12: «тж, хочу значит че…» и 12 воркеров с бейджами
// zai/zai-2 под ним): свёрнуты под родителем по умолчанию — строка родителя со счётчиком «+N» и шевроном; развёрнуты,
// когда активна дочерняя или активный родитель с немногими детьми (≤ 3); выбор человека помнится по id родителя;
// новые воркеры при свёрнутом растят счётчик, строка помечается «⟳ N». Строка воркера — бейдж
// «◆ <аккаунт>» другим цветом («◆ субагент» без аккаунта; полная формулировка — в подсказке), карточка ждущего — «субагент ·
// <аккаунт> · родитель «имя»»;
// шапка воркера — «субагент родителя <имя> →». Рендер в строку (эффекты не выполняются).
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { SessionView } from '../supervisor';

const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
beforeAll(() => {
  vi.stubGlobal('window', { perimeterIPC: undefined });
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
});
/** Модули — после заглушек (стор подключений читает localStorage при загрузке). */
const load = async () => ({
  ...(await import('../supervisor')),
  ...await import('../lib/envSections'),
  ...await import('./Sidebar'),
  ...await import('./SessionHeader'),
});

const mk = (id: string, state: string, o: Partial<SessionView> = {}): SessionView => ({ id, name: id, state, needs: null, lastActivity: 10, items: [], permissions: [], printing: null, ...o });
const P = 'родитель';
/** Родитель и N воркеров (первый — работает, если working): аккаунты по кругу zai / zai-2 / без профиля. */
const nest = (n: number, working = true): SessionView[] => [
  mk(P, 'idle', { items: [{ id: 'x', kind: 'text', data: {} }], projectId: 'p1' }),
  ...Array.from({ length: n }, (_, i) => mk(`воркер-${i + 1}`, working && i === 0 ? 'working' : 'idle', { parentSessionId: P, agentOf: 'delegate_to_agent', projectId: 'p1', ...(i % 3 === 0 ? { profile: 'zai' } : i % 3 === 1 ? { profile: 'zai-2' } : {}) })),
];
const noop = () => undefined;
async function sidebar(sessions: SessionView[], activeId: string | null): Promise<string> {
  const { ClientSet, Sidebar } = await load();
  const clients = new ClientSet();
  const c = clients.get('vps');
  c.status = 'live';
  c.sessions = new Map(sessions.map((s) => [s.id, s]));
  c.activeId = activeId;
  c.profiles = [{ name: 'zai', displayName: 'z.ai · GLM' }, { name: 'zai-2', displayName: 'z.ai · GLM 2' }, { name: 'yan' }];
  c.projects = [{ id: 'p1', name: 'perimeter', path: '/x' }];
  return renderToStaticMarkup(<Sidebar clients={clients} envs={['vps']} activeEnv="vps" onSelect={noop} onCreate={noop} onNewProject={noop} onAddConnection={noop} onSync={noop} onTransfer={noop} />);
}
const parentRow = (html: string): string => html.slice(html.indexOf(`data-session="${P}"`) - 200, html.indexOf(`data-session="${P}"`) + 400);
const kidRows = (html: string): number => (html.match(/class="srow g-[a-z]+ st-[a-z_]+\s+(?:active\s+)?sub/g) ?? []).length;
const parent = (o: Partial<SessionView> = {}): SessionView => ({ ...mk(P, 'idle', { items: [{ id: 'x', kind: 'text', data: {} }] }), ...o });

describe('свёртка воркеров под родителем — модель', () => {
  it('parentOpen: выбор человека важнее всего; иначе активная дочь разворачивает, активный родитель — только с немногими детьми, прочие — свёрнуты', async () => {
    const { parentOpen, ACTIVE_PARENT_MAX } = await load();
    expect(ACTIVE_PARENT_MAX).toBe(3);
    expect(parentOpen({ saved: undefined, childActive: false, parentActive: false, children: 1 })).toBe(false);
    expect(parentOpen({ saved: undefined, childActive: true, parentActive: false, children: 12 })).toBe(true);
    expect(parentOpen({ saved: undefined, childActive: false, parentActive: true, children: ACTIVE_PARENT_MAX })).toBe(true);
    expect(parentOpen({ saved: undefined, childActive: false, parentActive: true, children: ACTIVE_PARENT_MAX + 1 })).toBe(false); // 12 воркеров владельца — свёрнуты и у активного родителя
    expect(parentOpen({ saved: false, childActive: true, parentActive: true, children: 1 })).toBe(false); // свернул сам — свёрнуто
    expect(parentOpen({ saved: true, childActive: false, parentActive: false, children: 12 })).toBe(true); // развернул сам — развёрнуто
  });
  it('workingCount: ход и подготовка — работают; ждущие, готовые, остывшие — нет', async () => {
    const { workingCount } = await load();
    expect(workingCount([{ state: 'working' }, { state: 'initializing' }, { state: 'creating' }, { state: 'idle' }, { state: 'dead' }, { state: 'waiting_permission' }])).toBe(3);
  });
  it('хранение: только true/false записи, битое — пусто; переключение пишет/убирает запись', async () => {
    const { loadParentsOpen, withParentOpen } = await load();
    const ls = { getItem: () => JSON.stringify({ a: true, b: false, c: 'yes', d: 1 }), setItem: (_k: string, _v: string) => undefined };
    expect(loadParentsOpen(ls)).toEqual({ a: true, b: false });
    expect(loadParentsOpen({ getItem: () => '{не json' })).toEqual({});
    expect(loadParentsOpen({ getItem: () => '[true]' })).toEqual({});
    expect(loadParentsOpen({ getItem: () => { throw new Error('нет хранилища'); } })).toEqual({});
    expect(withParentOpen({ a: true }, 'b', true)).toEqual({ a: true, b: true });
    expect(withParentOpen({ a: true, b: true }, 'b', false)).toEqual({ a: true, b: false });
    expect(withParentOpen({ a: true }, 'a', undefined)).toEqual({});
  });
  it('бейдж воркера — компактный «◆ <аккаунт>» (displayName; «◆ субагент» без аккаунта), подпись словами — «субагент · <аккаунт>»', async () => {
    const { subagentBadge, subagentLabel } = await import('./Sidebar');
    const { subagentOf } = await import('./SessionHeader');
    const profiles = [{ name: 'zai', displayName: 'z.ai · GLM' }];
    expect(subagentBadge({ profile: 'zai' }, profiles)).toEqual({ text: '◆ z.ai · GLM', account: 'z.ai · GLM' });
    expect(subagentBadge({ profile: 'yan' }, profiles)).toEqual({ text: '◆ yan', account: 'yan' });
    expect(subagentBadge({}, profiles)).toEqual({ text: '◆ субагент', account: null });
    expect(subagentLabel({ profile: 'zai' }, profiles)).toEqual({ text: 'субагент · z.ai · GLM', account: 'z.ai · GLM' });
    expect(subagentLabel({}, profiles)).toEqual({ text: 'субагент', account: null });
    expect(subagentOf({ parentSessionId: 'p' }, { sessions: new Map([['p', mk('главная', 'idle')]]) })).toBe('субагент родителя главная');
    expect(subagentOf({ parentSessionId: 'p' }, { sessions: new Map() })).toBe('субагент родителя родитель скрыт');
  });
});

describe('сайдбар: воркеры под родителем', () => {
  it('по умолчанию свёрнуто: одна строка родителя со счётчиком «+3» и шевроном, «⟳ 1» (один в ходу), строк воркеров нет', async () => {
    const html = await sidebar(nest(3), null);
    const row = parentRow(html);
    expect(row).toContain(`data-session="${P}"`);
    expect(row).toContain('data-kids="3"');
    expect(row).toContain('data-kids-open="false"');
    expect(row).toContain('aria-label="Развернуть воркеров (3)"');
    expect(row).toContain('aria-expanded="false"');
    expect(html).toContain('<span class="srow-badge srow-kids" data-tip="Воркеров: 3">+3</span>');
    expect(html).toContain('<span class="srow-badge srow-kids-working" data-tip="Дети работают: 1 из 3">⟳ 1</span>');
    expect(kidRows(html)).toBe(0);
    expect(html).not.toContain('data-subagent=');
  });

  it('нет работающих детей — пометки нет; счётчик растёт с числом воркеров (12 — как на скрине владельца)', async () => {
    const html = await sidebar(nest(12, false), null);
    expect(html).toContain('>+12</span>');
    expect(html).not.toContain('srow-kids-working');
    expect(kidRows(html)).toBe(0);
  });

  it('активный родитель с немногими детьми — развёрнуто: строки воркеров с бейджем «◆ <аккаунт>» («◆ субагент» без аккаунта) и подсказкой с полной формулировкой; с 12 — свёрнуто и у активного', async () => {
    const html = await sidebar(nest(3), P);
    expect(parentRow(html)).toContain('data-kids-open="true"');
    expect(parentRow(html)).toContain('aria-label="Свернуть воркеров (3)"');
    expect(kidRows(html)).toBe(3);
    expect(html).not.toContain('srow-kids"'); // развёрнуто — счётчика нет
    expect(html).toContain('<span class="srow-badge srow-subagent" data-tip="субагент · z.ai · GLM — воркер родителя «родитель» (сессию завёл инструмент делегирования)">◆ z.ai · GLM</span>');
    expect(html).toContain('>◆ z.ai · GLM 2</span>');
    expect(html).toContain('>◆ субагент</span>'); // воркер без своего аккаунта
    expect(html).toMatch(/data-subagent="родитель"/);
    const many = await sidebar(nest(12), P);
    expect(parentRow(many)).toContain('data-kids-open="false"');
    expect(kidRows(many)).toBe(0);
  });

  it('активная дочь разворачивает свёрнутое; выбор человека (localStorage по id родителя) важнее активности', async () => {
    const { PARENTS_OPEN_KEY } = await load();
    expect(kidRows(await sidebar(nest(3), 'воркер-2'))).toBe(3);
    mem.set(PARENTS_OPEN_KEY, JSON.stringify({ [P]: false }));
    expect(kidRows(await sidebar(nest(3), P))).toBe(0); // свернул сам — свёрнуто и у активного родителя
    expect(kidRows(await sidebar(nest(3), 'воркер-2'))).toBe(0); // и у активной дочери
    mem.set(PARENTS_OPEN_KEY, JSON.stringify({ [P]: true }));
    expect(kidRows(await sidebar(nest(12), null))).toBe(12); // развернул сам — развёрнуто и без активных
    mem.delete(PARENTS_OPEN_KEY);
  });

  it('ждущий воркер — карточкой в «Ждут тебя» с «субагент · <аккаунт> · родитель «имя»»; под родителем его строка не дублируется', async () => {
    const w = { ...mk('воркер-w', 'waiting_permission', { parentSessionId: P, profile: 'zai', projectId: 'p1' }), permissions: [{ requestId: 'r', toolName: 'Bash', input: {}, at: 5 }] } as SessionView;
    const html = await sidebar([parent(), w, ...nest(1).slice(1)], null);
    expect(html).toContain('субагент · z.ai · GLM · родитель «родитель»');
    expect(kidRows(html)).toBe(0); // ждущий — не под родителем; единственный спокойный воркер — в счётчике
    expect(parentRow(html)).toContain('data-kids="1"');
  });

  it('шапка воркера: «субагент родителя <имя> →» кнопкой в родителя; у обычной сессии строки нет', async () => {
    const { ClientSet, SessionHeader } = await load();
    const clients = new ClientSet();
    const c = clients.get('vps');
    c.sessions = new Map([[P, parent()], ['w', mk('w', 'idle', { parentSessionId: P })]]);
    const w = renderToStaticMarkup(<SessionHeader session={c.sessions.get('w')!} client={c} panelOpen={false} panelTab="terminal" hasChanges={false} onTab={noop} onTogglePanel={noop} onOpenSession={noop} />);
    expect(w).toContain('data-live="worker-of"');
    expect(w).toContain(`data-worker-of="${P}"`);
    expect(w).toContain('субагент родителя родитель');
    expect(renderToStaticMarkup(<SessionHeader session={c.sessions.get(P)!} client={c} panelOpen={false} panelTab="terminal" hasChanges={false} onTab={noop} onTogglePanel={noop} />)).not.toContain('data-live="worker-of"');
  });
});
