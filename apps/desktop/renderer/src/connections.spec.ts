// «Этот компьютер» на v2 (Э2-3): запись local-v2 в списке подключений — из вида статуса V2Local (адрес хаба, статус
// строкой; нет вида — адреса нет), переключение продукта «бета / v2» — вызовы моста (v2: стоп беты + старт v2; бета:
// стоп v2 + старт беты), выключение локальной среды — стоп v2, адрес пульта для локального хаба.
// Общий переключатель «Интерфейс: старый | новый» (24.12): один ключ на всё приложение, миграция с карты по средам,
// пересчёт ui всех записей, хабы стартуют/останавливаются сразу у всех включённых сред, сервер «без портов» остаётся
// в старом с пометкой.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

type View = { status: string; wsUrl: string | null; hostPort: number | null; hubPort: number | null; version: string | null };

const mem = new Map<string, string>([['perimeter:dev-connections', '[]']]);
const calls: string[] = [];
let viewCb: ((v: View) => void) | null = null;
const running: View = { status: 'запущен · ws://127.0.0.1:8792', wsUrl: 'ws://127.0.0.1:8792', hostPort: 8791, hubPort: 8792, version: '0.3.34' };
const stopped: View = { status: 'остановлен', wsUrl: null, hostPort: null, hubPort: null, version: '0.3.34' };
/** мост Electron: фиктивные вызовы — в журнал, подписка на вид v2 — колбэк наружу */
const bridge = {
  transportOpen: async () => ({ ok: true, status: 'запущен' }),
  startLocalSupervisor: async () => { calls.push('start-beta'); return 'запущен'; },
  stopLocalSupervisor: async () => { calls.push('stop-beta'); return 'остановлен'; },
  startV2Local: async () => { calls.push('start-v2'); return running; },
  stopV2Local: async () => { calls.push('stop-v2'); return stopped; },
  onV2LocalStatus: (cb: (v: View) => void) => { viewCb = cb; return Promise.resolve(running); },
};

beforeAll(() => {
  vi.stubGlobal('localStorage', { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { mem.set(k, v); }, removeItem: (k: string) => { mem.delete(k); } });
  vi.stubGlobal('window', { perimeterIPC: bridge });
});

const tick = async (n = 3): Promise<void> => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

describe('«Этот компьютер» на v2 — запись в списке', () => {
  it('по умолчанию — бета: запись local, local-v2 в списке нет; метки среды', async () => {
    const c = await import('./connections');
    expect(c.localProduct()).toBe('beta');
    expect(c.connections.get(c.LOCAL)?.kind).toBe('local');
    expect(c.connections.get(c.LOCAL_V2)).toBeUndefined();
    expect(c.isRemote(c.LOCAL_V2)).toBe(false);
    expect(c.envShort(c.LOCAL_V2)).toBe('ПК');
    expect(c.localEntry()?.id).toBe(c.LOCAL);
  });

  it('«v2»: стоп беты → старт v2; запись local-v2 без адреса («не запущен»), беты в списке нет; вид из main даёт адрес и статус', async () => {
    const c = await import('./connections');
    calls.length = 0;
    c.connections.setLocalProduct('v2');
    await tick();
    expect(calls).toEqual(['stop-beta', 'start-v2']);
    expect(mem.get('perimeter:local-product')).toBe('v2');
    const v2 = c.connections.get(c.LOCAL_V2)!;
    expect(v2).toMatchObject({ id: 'local-v2', name: 'Этот компьютер · v2', kind: 'local', product: 'v2', enabled: true, wsUrl: null, status: 'не запущен' });
    expect(c.connections.get(c.LOCAL)).toBeUndefined();
    expect(c.localEntry()?.id).toBe(c.LOCAL_V2);
    // подписка (старт окна): текущий вид промисом — адрес хаба и статус строкой, версия из вида
    c.connections.start();
    await tick();
    expect(viewCb).toBeTypeOf('function');
    expect(c.connections.get(c.LOCAL_V2)).toMatchObject({ wsUrl: 'ws://127.0.0.1:8792', status: 'запущен · ws://127.0.0.1:8792', version: '0.3.34' });
    // дальше — по событию: упал (адрес уже известен), остановлен (адреса нет)
    viewCb!({ status: 'упал (код 1): boom', wsUrl: 'ws://127.0.0.1:8792', hostPort: 8791, hubPort: 8792, version: '0.3.34' });
    expect(c.connections.get(c.LOCAL_V2)?.status).toBe('упал (код 1): boom');
    expect(c.connections.get(c.LOCAL_V2)?.wsUrl).toBe('ws://127.0.0.1:8792');
    viewCb!(stopped);
    expect(c.connections.get(c.LOCAL_V2)).toMatchObject({ status: 'остановлен', wsUrl: null });
    expect(c.localProduct()).toBe('v2');
  });

  it('«бета»: стоп v2 → старт беты; снова запись local со статусом supervisor', async () => {
    const c = await import('./connections');
    calls.length = 0;
    c.connections.setLocalProduct('beta');
    await tick();
    expect(calls).toEqual(['stop-v2', 'start-beta']);
    expect(mem.get('perimeter:local-product')).toBe('beta');
    expect(c.connections.get(c.LOCAL_V2)).toBeUndefined();
    expect(c.connections.get(c.LOCAL)).toMatchObject({ id: 'local', kind: 'local', enabled: true });
    // тот же продукт — ничего не происходит
    calls.length = 0;
    c.connections.setLocalProduct('beta');
    await tick();
    expect(calls).toEqual([]);
  });

  it('выключение локальной среды на v2 — стоп v2, запись выключена; включение — старт v2 (не беты)', async () => {
    const c = await import('./connections');
    c.connections.setLocalProduct('v2');
    await tick();
    calls.length = 0;
    await c.connections.update(c.LOCAL_V2, { enabled: false });
    await tick();
    expect(calls).toEqual(['stop-v2']);
    expect(c.connections.get(c.LOCAL_V2)?.enabled).toBe(false);
    expect(mem.get('perimeter:local-enabled')).toBe('off');
    calls.length = 0;
    c.connections.setLocalEnabled(true);
    await tick();
    expect(calls).toEqual(['start-v2']);
    expect(c.connections.get(c.LOCAL_V2)?.enabled).toBe(true);
    // локальную запись нельзя удалить
    calls.length = 0;
    await c.connections.remove(c.LOCAL_V2);
    expect(c.connections.get(c.LOCAL_V2)).toBeDefined();
    expect(calls).toEqual([]);
  });

  it('среда выключена — переключение на «v2» запускает только остановку беты; без моста к v2 продукт — бета', async () => {
    const c = await import('./connections');
    mem.set('perimeter:local-enabled', 'off');
    c.connections.setLocalProduct('beta');
    await tick();
    calls.length = 0;
    c.connections.setLocalProduct('v2');
    await tick();
    expect(calls).toEqual(['stop-beta']);
    expect(c.connections.get(c.LOCAL_V2)?.enabled).toBe(false);
    mem.set('perimeter:local-enabled', 'on');
    c.connections.setLocalEnabled(true);
    // мост без v2 (стенд, старое приложение): сохранённое «v2» не действует
    const w = (globalThis as { window?: { perimeterIPC?: unknown } }).window!;
    const saved = w.perimeterIPC;
    w.perimeterIPC = { startLocalSupervisor: async () => 'запущен' };
    try {
      expect(c.localProduct()).toBe('beta');
    } finally { w.perimeterIPC = saved; }
    expect(c.localProduct()).toBe('v2');
    expect(c.envLabel(c.LOCAL_V2)).toBe('Этот компьютер · v2');
  });
});

describe('адрес пульта для «этого компьютера» на v2', () => {
  it('порт хаба — из wsUrl вида, server — имя записи; без адреса — null; статус — запущен / нет', async () => {
    const { v2ConsoleUrl, v2LocalRunning, v2LocalDown } = await import('./components/V2Console');
    const { connections, LOCAL_V2 } = await import('./connections');
    viewCb!(running);
    const conn = connections.get(LOCAL_V2)!;
    expect(v2ConsoleUrl(conn)).toBe(`app://perimeter/index.html?live=ws%3A%2F%2F127.0.0.1%3A8792&server=${encodeURIComponent('Этот компьютер · v2')}&bridge=local&conn=local-v2`);
    expect(v2ConsoleUrl({ ...conn, wsUrl: null })).toBeNull();
    expect(v2ConsoleUrl({ ...conn, wsUrl: 'ws://127.0.0.1:8799' })).toContain('live=ws%3A%2F%2F127.0.0.1%3A8799');
    expect(v2LocalRunning({ ...conn, status: 'запущен · ws://127.0.0.1:8792' })).toBe(true);
    expect(v2LocalRunning({ ...conn, status: 'упал (код 1): x' })).toBe(false);
    expect(v2LocalDown({ ...conn, status: 'упал (код 1): x' })).toBe(true);
    expect(v2LocalDown({ ...conn, status: 'не запущен: хост не поднялся за 30 с' })).toBe(true);
    expect(v2LocalDown({ ...conn, status: 'остановлен' })).toBe(true);
    expect(v2LocalDown({ ...conn, status: 'запускается…' })).toBe(false);
    expect(v2LocalDown({ ...conn, status: 'запущен · ws://127.0.0.1:8792' })).toBe(false);
  });
});

describe('адрес пульта с целями переноса (Э2-7)', () => {
  // среды: сервер v2 «Полигон» (туннель), сервер беты, локальная v2 (адрес — когда запущена), выключенный сервер v2
  const poly = { id: 'c-v2', name: 'Полигон', kind: 'vps' as const, product: 'v2' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8801', host: '185.119.17.62', status: 'подключён' };
  const xxl = { id: 'c-xxl', name: 'xxl', kind: 'vps' as const, product: 'beta' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8802', host: '185.119.17.115' };
  const off = { id: 'c-off', name: 'Выключенный', kind: 'vps' as const, product: 'v2' as const, enabled: false, wsUrl: 'ws://127.0.0.1:8803', host: 'x' };
  const localV2 = { id: 'local-v2', name: 'Этот компьютер · v2', kind: 'local' as const, product: 'v2' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8792' as string | null, status: 'запущен · ws://127.0.0.1:8792' };
  // мост проброса портов (Э3-4): сервер — bridge=1, «этот компьютер» — bridge=local; conn — id открытой среды
  const base = (ws: string, server: string, bridge: string, conn: string): string => `app://perimeter/index.html?live=${encodeURIComponent(ws)}&server=${encodeURIComponent(server)}&bridge=${bridge}&conn=${encodeURIComponent(conn)}`;
  const polyBase = (ws = 'ws://127.0.0.1:8801', server = '185.119.17.62'): string => base(ws, server, '1', 'c-v2');

  it('без envs — адрес как раньше (стенд, старый вызов): ни env, ни targets', async () => {
    const { v2ConsoleUrl } = await import('./components/V2Console');
    expect(v2ConsoleUrl(poly as never)).toBe(polyBase());
  });

  it('среда одна (envs = [conn]): env — имя записи, целей нет — параметра targets нет; envs — список сред пульту (селектор сайдбара, 25.12)', async () => {
    const { v2ConsoleUrl } = await import('./components/V2Console');
    const envs = encodeURIComponent(JSON.stringify([{ id: 'c-v2', name: 'Полигон', ui: 'new', product: 'v2' }]));
    expect(v2ConsoleUrl(poly as never, [poly] as never)).toBe(`${polyBase()}&env=${encodeURIComponent('Полигон')}&envs=${envs}`);
  });

  it('цели — остальные включённые среды v2 с адресом (сервер v2 — туннель, локальная v2 — запущена); бета, выключенные, без адреса и текущая — нет; порядок как в списке', async () => {
    const { v2ConsoleUrl, v2TransferTargets } = await import('./components/V2Console');
    const envs = [poly, xxl, off, localV2, { ...localV2, id: 'local-v2-2', wsUrl: null, status: 'остановлен' }];
    const targets = v2TransferTargets(localV2 as never, envs as never);
    expect(targets).toEqual([{ id: 'c-v2', name: 'Полигон', wsUrl: 'ws://127.0.0.1:8801' }]);
    const url = v2ConsoleUrl(localV2 as never, envs as never)!;
    // envs (25.12): v2-среды — обе локальные и сервер («этот компьютер» первым, затем серверы в порядке окна); бета под «старым» и выключенный — вне списка
    const envsP = encodeURIComponent(JSON.stringify([{ id: 'local-v2', name: 'Этот компьютер · v2', ui: 'new', local: true, product: 'v2' }, { id: 'local-v2-2', name: 'Этот компьютер · v2', ui: 'new', local: true, product: 'v2' }, { id: 'c-v2', name: 'Полигон', ui: 'new', product: 'v2' }]));
    expect(url).toBe(`${base('ws://127.0.0.1:8792', 'Этот компьютер · v2', 'local', 'local-v2')}&env=${encodeURIComponent('Этот компьютер · v2')}&targets=${encodeURIComponent(JSON.stringify(targets))}&envs=${envsP}`);
    // сервер v2: цель — запущенный «этот компьютер» на v2; publicDomain — в server, имя записи — в env
    const fromPoly = v2ConsoleUrl({ ...poly, publicDomain: 'p.example.org' } as never, [poly, xxl, localV2] as never)!;
    const parsed = new URL(fromPoly.replace('app://perimeter/index.html', 'http://x/')).searchParams;
    expect(parsed.get('env')).toBe('Полигон');
    expect(JSON.parse(parsed.get('targets') ?? 'null')).toEqual([{ id: 'local-v2', name: 'Этот компьютер · v2', wsUrl: 'ws://127.0.0.1:8792' }]);
    // локальная v2 остановлена (адреса нет) — у сервера целей нет, но env остаётся
    const stoppedU = v2ConsoleUrl(poly as never, [poly, { ...localV2, wsUrl: null, status: 'остановлен' }] as never)!;
    const envsP2 = encodeURIComponent(JSON.stringify([{ id: 'local-v2', name: 'Этот компьютер · v2', ui: 'new', local: true, product: 'v2' }, { id: 'c-v2', name: 'Полигон', ui: 'new', product: 'v2' }]));
    expect(stoppedU).toBe(`${polyBase()}&env=${encodeURIComponent('Полигон')}&envs=${envsP2}`);
    expect(stoppedU).not.toContain('targets=');
  });
});

describe('параметры моста проброса портов в адресе пульта (Э3-4)', () => {
  const poly = { id: 'c-v2', name: 'Полигон', kind: 'vps' as const, product: 'v2' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8801', host: '185.119.17.62', status: 'подключён' };
  const localV2 = { id: 'local-v2', name: 'Этот компьютер · v2', kind: 'local' as const, product: 'v2' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8792', status: 'запущен · ws://127.0.0.1:8792' };
  it('сервер — bridge=1&conn=<id>; «этот компьютер» — bridge=local&conn=<id>; id кодируется; без envs — тоже (мост от целей не зависит)', async () => {
    const { v2ConsoleUrl, bridgeParams } = await import('./components/V2Console');
    expect(bridgeParams(poly as never)).toEqual({ bridge: '1', conn: 'c-v2' });
    expect(bridgeParams(localV2 as never)).toEqual({ bridge: 'local', conn: 'local-v2' });
    const q = (u: string): URLSearchParams => new URL(u.replace('app://perimeter/index.html', 'http://x/')).searchParams;
    expect(q(v2ConsoleUrl(poly as never)!).get('bridge')).toBe('1');
    expect(q(v2ConsoleUrl(poly as never)!).get('conn')).toBe('c-v2');
    expect(q(v2ConsoleUrl(localV2 as never)!).get('bridge')).toBe('local');
    expect(q(v2ConsoleUrl(localV2 as never)!).get('conn')).toBe('local-v2');
    const odd = { ...poly, id: 'c a&b' };
    expect(q(v2ConsoleUrl(odd as never)!).get('conn')).toBe('c a&b');
  });
});

describe('общий переключатель «Интерфейс: старый | новый» (один на всё приложение, 24.12; Н2 — пульт на хабе-адаптере)', () => {
  type HubView = { status: string; wsUrl: string | null; hubPort: number | null; upstream: string | null; version: string | null };
  const wOf = () => (globalThis as { window?: { perimeterIPC?: unknown } }).window!;
  let savedBridge: unknown = undefined;
  const hubUp: HubView = { status: 'запущен · ws://127.0.0.1:8793', wsUrl: 'ws://127.0.0.1:8793', hubPort: 8793, upstream: 'ws://127.0.0.1:8801', version: '0.3.34' };
  const hubDown: HubView = { status: 'не запущен', wsUrl: null, hubPort: null, upstream: null, version: null };
  const hubCalls: string[] = [];
  let hubCb: ((v: HubView & { connId: string }) => void) | null = null;
  /** мост с хабом-адаптером: вызовы — в журнал, подписка — колбэк наружу */
  const hubBridge = {
    transportOpen: async () => ({ ok: true, status: 'запущен' }),
    connections: async () => [],
    onConnections: (cb: (l: unknown[]) => void) => { cb([]); return Promise.resolve([]); },
    startLocalSupervisor: async (t?: string) => { calls.push(`start-beta:${t ?? 'default'}`); return 'запущен'; },
    stopLocalSupervisor: async () => { calls.push('stop-beta'); return 'остановлен'; },
    startV2Local: async () => { calls.push('start-v2'); return running; },
    stopV2Local: async () => { calls.push('stop-v2'); return stopped; },
    startBetaHub: async (id: string) => { hubCalls.push(`start:${id}`); return hubUp; },
    stopBetaHub: async (id: string) => { hubCalls.push(`stop:${id}`); return hubDown; },
    onBetaHubStatus: (cb: (v: HubView & { connId: string }) => void) => { hubCb = cb; return Promise.resolve([{ connId: 'c-xxl', ...hubUp }]); },
  };
  const vps = { id: 'c-xxl', name: 'xxl', kind: 'vps' as const, host: '185.119.17.115', user: 'perimeter', product: 'beta' as const, transport: 'tcp' as const, enabled: true, localPort: 8801, wsUrl: 'ws://127.0.0.1:8801', status: 'подключён' };
  /** сервер беты «без портов» — под общим «новым» остаётся в старом */
  const stdio = { id: 'c-stdio', name: 'без портов', kind: 'vps' as const, host: 'h', user: 'root', product: 'beta' as const, transport: 'stdio' as const, enabled: true, wsUrl: 'ipc://c-stdio' };
  const v2srv = { id: 'c-v2', name: 'Полигон', kind: 'vps' as const, host: '185.119.17.62', user: 'root', product: 'v2' as const, transport: 'tcp' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8803', status: 'подключён' };

  beforeAll(async () => {
    savedBridge = wOf().perimeterIPC;
    wOf().perimeterIPC = hubBridge;
    // стор уже подписан первым блоком (start() один раз) — подписку на виды хабов вешаем как start(): вид → setBetaHubView
    const c = await import('./connections');
    const src = (await import('node:fs')).readFileSync(new URL('./connections.ts', import.meta.url), 'utf8');
    expect(src).toContain('if (m?.onBetaHubStatus) void m.onBetaHubStatus((v) => this.setBetaHubView(v.connId, v))');
    expect(src).toContain('for (const id of staleBetaHubs(list, (id) => betaUi(id))) void m.stopBetaHub?.(id).catch(() => undefined);'); // старт окна: чужой хаб — стоп
    void hubBridge.onBetaHubStatus((v) => c.connections.setBetaHubView(v.connId, v));
    mem.delete('perimeter:beta-ui'); mem.delete('perimeter:beta-ui-hint'); mem.delete('perimeter:local-transport-saved'); mem.set('perimeter:local-product', 'beta'); mem.set('perimeter:local-enabled', 'on');
  });
  afterAll(() => { wOf().perimeterIPC = savedBridge; mem.delete('perimeter:beta-ui'); mem.delete('perimeter:beta-ui-hint'); mem.delete('perimeter:local-transport-saved'); });

  it('ключ — один на всё: по умолчанию старый (пусто не пишем), «new» строкой; старый вид (карта по средам) мигрирует: хоть у одной «новый» → общий «новый», пустая → «старый», ключ переписывается; битый — старый; подсказка — один раз', async () => {
    const c = await import('./connections');
    mem.delete('perimeter:beta-ui');
    expect(c.betaUiPref()).toBe('old');
    expect(mem.has('perimeter:beta-ui')).toBe(false);
    c.setBetaUiPref('new');
    expect(c.betaUiPref()).toBe('new');
    expect(mem.get('perimeter:beta-ui')).toBe('new');
    c.setBetaUiPref('old');
    expect(c.betaUiPref()).toBe('old');
    // до 24.12 интерфейс был настройкой каждого сервера: { <id>: 'new' }
    mem.set('perimeter:beta-ui', JSON.stringify({ 'c-xxl': 'new' }));
    expect(c.betaUiPref()).toBe('new');
    expect(mem.get('perimeter:beta-ui')).toBe('new');
    mem.set('perimeter:beta-ui', JSON.stringify({ local: 'new', 'c-xxl': 'new' }));
    expect(c.betaUiPref()).toBe('new');
    mem.set('perimeter:beta-ui', '{}');
    expect(c.betaUiPref()).toBe('old');
    expect(mem.get('perimeter:beta-ui')).toBe('old');
    mem.set('perimeter:beta-ui', '{битый');
    expect(c.betaUiPref()).toBe('old');
    mem.set('perimeter:beta-ui', '["new"]');
    expect(c.betaUiPref()).toBe('old');
    mem.delete('perimeter:beta-ui');
    // подсказка при первом включении нового — показать один раз
    mem.delete('perimeter:beta-ui-hint');
    expect(c.takeBetaUiHint()).toBe(true);
    expect(mem.get('perimeter:beta-ui-hint')).toBe('on');
    expect(c.takeBetaUiHint()).toBe(false);
    mem.delete('perimeter:beta-ui-hint');
  });

  it('без моста к хабу сохранённый «новый» не действует: эффективный интерфейс сред — старый (стенд, старое приложение); v2 переключатель не касается; «без портов» на сервере — старый с пометкой, локальной бете транспорт переключаем сами', async () => {
    const c = await import('./connections');
    c.setBetaUiPref('new');
    const b = wOf().perimeterIPC;
    wOf().perimeterIPC = { startLocalSupervisor: async () => 'запущен' };
    try {
      expect(c.canBetaUi()).toBe(false);
      expect(c.betaUiPref()).toBe('new');
      expect(c.betaUiFor(vps)).toBe('old');
      expect(c.betaUiFor({ ...vps, kind: 'local' })).toBe('old');
      expect(c.betaUiBlocked(vps)).toBe(false);
    } finally { wOf().perimeterIPC = b; }
    expect(c.betaUiFor(vps)).toBe('new');
    expect(c.betaUiBlocked(vps)).toBe(false);
    // v2 — не бета: переключатель его не касается
    expect(c.betaUiFor(v2srv)).toBe('old');
    expect(c.betaUiBlocked(v2srv)).toBe(false);
    // сервер «без портов» — старый с пометкой
    expect(c.betaUiFor(stdio)).toBe('old');
    expect(c.betaUiBlocked(stdio)).toBe(true);
    // локальная бета «без портов» не блокируется — транспорт переключаем сами
    expect(c.betaUiFor({ ...stdio, kind: 'local' })).toBe('new');
    expect(c.betaUiBlocked({ ...stdio, kind: 'local' })).toBe(false);
    // по id — из записи списка
    c.connections.list = [c.connections.list[0]!, { ...stdio, kind: 'vps' as const }, { ...v2srv, kind: 'vps' as const }] as never;
    c.connections.setBetaUi('new');
    await tick();
    expect(c.betaUi('c-stdio')).toBe('old');
    expect(c.betaUi(c.LOCAL)).toBe('new');
    expect(c.connections.get('c-stdio')).toMatchObject({ ui: 'old', uiBlocked: true });
    expect(c.connections.get('c-v2')?.ui).toBeUndefined();
    // при загрузке окна: хабы из вида main, чья среда больше не «новая» (перезагрузка после смены), — погасить
    const live = { status: 'запущен · ws://127.0.0.1:8793', wsUrl: 'ws://127.0.0.1:8793', hubPort: 8793, upstream: null, version: null };
    expect(c.staleBetaHubs([{ connId: c.LOCAL, ...live }, { connId: 'c-stdio', ...live }, { connId: 'c-v2', ...live }, { connId: 'c-xxl', ...live }], (id) => c.betaUi(id))).toEqual(['c-stdio', 'c-v2']);
    expect(c.staleBetaHubs([{ connId: c.LOCAL, ...live }, { connId: 'c-stdio', status: 'остановлен', wsUrl: null, hubPort: null, upstream: null, version: null }], (id) => c.betaUi(id))).toEqual([]);
    expect(c.staleBetaHubs([{ connId: c.LOCAL, ...live }], () => 'old')).toEqual([c.LOCAL]);
    expect(c.staleBetaHubs([{ connId: c.LOCAL, ...live }], () => 'new')).toEqual([]);
    c.connections.setBetaUi('old');
    await tick();
    expect(c.betaUiBlocked(stdio)).toBe(false);
    expect(c.connections.get('c-stdio')).toMatchObject({ ui: 'old' });
    expect(c.connections.get('c-stdio')?.uiBlocked).toBeUndefined();
    c.connections.list = [c.connections.list[0]!];
    mem.delete('perimeter:local-transport');
  });

  it('«новый» — сразу все среды: включённые с «порт» получают ui new и хаб (локальная бета: транспорт «без портов» → «порт», supervisor перезапущен, запомнив прежний); сервер «без портов» — старый с uiBlocked, без хаба; выключенный и v2 — без хаба; «старый» — все в старый, хабы останавливаются, транспорт возвращается', async () => {
    const c = await import('./connections');
    mem.set('perimeter:local-transport', 'stdio');
    mem.delete('perimeter:local-transport-saved');
    calls.length = 0;
    hubCalls.length = 0;
    // список — как пришёл бы из main (записи беты без ui): общий переключатель пересчитывает все при setBetaUi (redecorate)
    c.connections.list = [c.connections.list[0]!, { ...vps, kind: 'vps' as const }, { ...stdio, kind: 'vps' as const }, { ...v2srv, kind: 'vps' as const }, { ...vps, id: 'c-off', name: 'выкл', enabled: false, localPort: 8804, wsUrl: 'ws://127.0.0.1:8804', kind: 'vps' as const }] as never;
    c.connections.setBetaUi('new');
    await tick();
    expect(mem.get('perimeter:beta-ui')).toBe('new');
    expect(hubCalls).toEqual(['start:local', 'start:c-xxl']); // «без портов», выключенный и v2 — без хаба
    expect(calls).toEqual(['start-beta:tcp']);
    expect(c.localTransport()).toBe('tcp');
    expect(mem.get('perimeter:local-transport-saved')).toBe('stdio');
    expect(c.connections.get(c.LOCAL)).toMatchObject({ id: 'local', kind: 'local', ui: 'new', transport: 'tcp', wsUrl: 'ws://127.0.0.1:8791', hub: null });
    expect(c.connections.get(c.LOCAL)?.product).not.toBe('v2');
    const conn = c.connections.get('c-xxl')!;
    expect(conn).toMatchObject({ ui: 'new', hub: null, wsUrl: 'ws://127.0.0.1:8801' }); // адрес беты (туннель) на месте, вида хаба ещё нет
    expect(conn.uiBlocked).toBeUndefined();
    expect(c.betaNewUi(conn)).toBe(true);
    expect(c.connections.get('c-stdio')).toMatchObject({ ui: 'old', uiBlocked: true, wsUrl: 'ipc://c-stdio' });
    expect(c.connections.get('c-stdio')?.hub).toBeUndefined();
    expect(c.betaNewUi(c.connections.get('c-stdio')!)).toBe(false);
    expect(c.connections.get('c-v2')?.ui).toBeUndefined();
    expect(c.connections.get('c-v2')?.uiBlocked).toBeUndefined();
    expect(c.connections.get('c-off')).toMatchObject({ ui: 'new', enabled: false });
    // вид из main по подписке: адрес и статус хаба — в запись с «новым»
    hubCb!({ connId: 'c-xxl', ...hubUp });
    expect(c.connections.get('c-xxl')?.hub).toEqual(hubUp);
    expect(c.connections.betaHub('c-xxl')).toEqual(hubUp);
    expect(c.connections.get('c-xxl')?.wsUrl).toBe('ws://127.0.0.1:8801');
    // чужой вид — не в ту запись; виду «без портов» в записи не место (хаба у него нет)
    hubCb!({ connId: 'c-other', ...hubDown });
    expect(c.connections.get('c-xxl')?.hub).toEqual(hubUp);
    hubCb!({ connId: 'c-stdio', ...hubUp });
    expect(c.connections.get('c-stdio')?.hub).toBeUndefined();
    // «старый» — все среды в старый, хабы гасятся (те, что были с «новым» и включены), транспорт локальной беты вернулся
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setBetaUi('old');
    await tick();
    expect(mem.get('perimeter:beta-ui')).toBe('old');
    expect(hubCalls).toEqual(['stop:local', 'stop:c-xxl']);
    expect(c.localTransport()).toBe('stdio');
    expect(mem.has('perimeter:local-transport-saved')).toBe(false);
    expect(calls).toEqual(['start-beta:stdio']);
    for (const id of [c.LOCAL, 'c-xxl', 'c-stdio', 'c-off']) expect(c.connections.get(id), id).toMatchObject({ ui: 'old' });
    expect(c.connections.get('c-stdio')?.uiBlocked).toBeUndefined();
    expect(c.connections.get('c-xxl')?.hub).toBeUndefined();
    expect(c.connections.get(c.LOCAL)).toMatchObject({ transport: 'stdio', wsUrl: 'ipc://local' });
    expect(c.connections.get('c-v2')?.ui).toBeUndefined();
    // повторный «старый» — ничего не происходит
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setBetaUi('old');
    await tick();
    expect(hubCalls).toEqual([]);
    expect(calls).toEqual([]);
    mem.delete('perimeter:local-transport');
  });

  it('вид хаба переживает пересборку записей (список из main при смене статуса VPS — setVps; redecorate): иначе открытый пульт падал в «Пульт не запущен» до следующего изменения статуса хаба (поймано стендом 24.12)', async () => {
    const c = await import('./connections');
    mem.set('perimeter:local-transport', 'tcp');
    hubCalls.length = 0;
    c.connections.list = [c.connections.list[0]!, { ...vps, kind: 'vps' as const }];
    c.connections.setBetaUi('new');
    await tick();
    expect(hubCalls).toEqual(['start:local', 'start:c-xxl']);
    // виды из main: оба хаба запущены
    hubCb!({ connId: 'local', ...hubUp });
    hubCb!({ connId: 'c-xxl', ...hubUp });
    expect(c.connections.get(c.LOCAL)?.hub).toEqual(hubUp);
    expect(c.connections.get('c-xxl')?.hub).toEqual(hubUp);
    // main прислал список подключений (у VPS обновился статус) — записи пересобраны, виды хаба на месте
    (c.connections as unknown as { setVps(list: unknown[]): void }).setVps([{ ...vps, status: 'нет связи' }]);
    expect(c.connections.get(c.LOCAL)?.hub).toEqual(hubUp);
    expect(c.connections.get('c-xxl')?.hub).toEqual(hubUp);
    expect(c.connections.get('c-xxl')?.status).toBe('нет связи');
    expect(c.connections.get(c.LOCAL)?.ui).toBe('new');
    // повторный переключатель (redecorate) — то же; «старый» — вида хаба в записи нет, хоть кэш и помнит
    c.connections.setBetaUi('new');
    expect(c.connections.get(c.LOCAL)?.hub).toEqual(hubUp);
    c.connections.setBetaUi('old');
    await tick();
    expect(c.connections.get(c.LOCAL)?.hub).toBeUndefined();
    expect(c.connections.get('c-xxl')?.hub).toBeUndefined();
    expect(c.connections.betaHub('c-xxl')).toEqual(hubUp); // сам вид — по-прежнему спрашивается
    mem.delete('perimeter:local-transport');
  });

  it('транспорт сервера сменился в main (список пересчитывается тем же decorate): «порт» под общим «новым» — запись new и хаб стартует; обратно «без портов» — старый с пометкой (стоп ушедшему хабу в окне делает эффект App по diff — см. betaUi.spec)', async () => {
    const c = await import('./connections');
    c.connections.list = [c.connections.list[0]!, { ...stdio }] as never;
    c.connections.setBetaUi('new');
    await tick();
    expect(c.connections.get('c-stdio')).toMatchObject({ ui: 'old', uiBlocked: true });
    // в окне список приходит подпиской (setVps → decorate каждой записи); здесь — тот же пересчёт через setBetaUi
    c.connections.list = [c.connections.list[0]!, { ...stdio, transport: 'tcp', localPort: 8805, wsUrl: 'ws://127.0.0.1:8805' }] as never;
    hubCalls.length = 0;
    c.connections.setBetaUi('new');
    await tick();
    expect(c.connections.get('c-stdio')).toMatchObject({ ui: 'new', transport: 'tcp' }); // без uiBlocked
    expect(c.connections.get('c-stdio')?.uiBlocked).toBeUndefined();
    expect(c.connections.get('c-stdio')?.hub).toEqual(hubUp); // последний вид из кэша (раньше при «без портов» в записи не показывался) — хаб перезапускается, статус придёт событием
    expect(hubCalls).toEqual(['start:c-stdio']);
    c.connections.list = [c.connections.list[0]!, { ...stdio }] as never;
    c.connections.setBetaUi('new');
    await tick();
    expect(c.connections.get('c-stdio')).toMatchObject({ ui: 'old', uiBlocked: true });
    expect(c.connections.get('c-stdio')?.hub).toBeUndefined();
    c.connections.setBetaUi('old');
    await tick();
    expect(c.connections.get('c-stdio')).toMatchObject({ ui: 'old' });
    expect(c.connections.get('c-stdio')?.uiBlocked).toBeUndefined();
  });

  it('локальная бета выключена: «новый» — только настройка транспорта («порт», прежний запомнан), без supervisor и хаба; включение — supervisor с «порт» и хаб; выключение — хаб гасится, настройка остаётся; «старый» при выключенной — настройка назад без supervisor', async () => {
    const c = await import('./connections');
    c.connections.list = [c.connections.list[0]!];
    mem.set('perimeter:local-transport', 'stdio');
    await c.connections.update(c.LOCAL, { enabled: false }); // выключаем ещё на старом: хаба нет, ничего не гасится
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setBetaUi('new');
    await tick();
    expect(hubCalls).toEqual([]);
    expect(calls).toEqual([]);
    expect(c.localTransport()).toBe('tcp');
    expect(mem.get('perimeter:local-transport-saved')).toBe('stdio');
    expect(c.connections.get(c.LOCAL)).toMatchObject({ ui: 'new', enabled: false, transport: 'tcp', wsUrl: 'ws://127.0.0.1:8791' });
    // включение: supervisor сразу с «порт» и хаб
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setLocalEnabled(true);
    await tick();
    expect(calls).toEqual(['start-beta:tcp']);
    expect(hubCalls).toEqual(['start:local']);
    expect(c.connections.get(c.LOCAL)).toMatchObject({ ui: 'new', enabled: true, transport: 'tcp' });
    // выключение — хаб гасится, настройка транспорта остаётся «порт» (общий — «новый»)
    calls.length = 0;
    hubCalls.length = 0;
    await c.connections.update(c.LOCAL, { enabled: false });
    await tick();
    expect(hubCalls).toEqual(['stop:local']);
    expect(c.localTransport()).toBe('tcp');
    // «старый» при выключенной: настройка назад, supervisor не трогаем
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setBetaUi('old');
    await tick();
    expect(hubCalls).toEqual([]);
    expect(calls).toEqual([]);
    expect(c.localTransport()).toBe('stdio');
    expect(mem.has('perimeter:local-transport-saved')).toBe(false);
    expect(c.connections.get(c.LOCAL)).toMatchObject({ ui: 'old', enabled: false });
    mem.set('perimeter:local-enabled', 'on');
    c.connections.setLocalEnabled(true);
    mem.delete('perimeter:local-transport');
  });

  it('с «новым» уход на v2: хаб останавливается и транспорт возвращается (только настройка — supervisor гасит продукт); при продукте v2 переключатель ничего не запускает, транспорт — только настройка на «порт»; обратно на бету — запись ui new с «порт», supervisor и хаб', async () => {
    const c = await import('./connections');
    c.connections.list = [c.connections.list[0]!];
    mem.set('perimeter:local-transport', 'stdio');
    mem.delete('perimeter:local-transport-saved');
    c.connections.setBetaUi('old');
    await tick();
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setLocalProduct('v2');
    await tick();
    expect(calls).toEqual(['stop-beta', 'start-v2']);
    expect(hubCalls).toEqual(['stop:local']); // уход на v2 гасит хаб-адаптер беты всегда (безопасно и без хаба)
    expect(c.localTransport()).toBe('stdio');
    // на v2: «новый» — ни хаба, ни supervisor (хост v2 держит 8791), транспорт — только настройка на «порт» (запомнив
    // «без портов»): запись беты появится уже с ним, supervisor стартует один раз; записи v2 — без ui
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setBetaUi('new');
    await tick();
    expect(hubCalls).toEqual([]);
    expect(calls).toEqual([]);
    expect(c.localTransport()).toBe('tcp');
    expect(mem.get('perimeter:local-transport-saved')).toBe('stdio');
    expect(c.betaUiPref()).toBe('new');
    expect(c.connections.get(c.LOCAL_V2)?.ui).toBeUndefined();
    expect(c.connections.get(c.LOCAL_V2)?.uiBlocked).toBeUndefined();
    // на бету при «новом»: стоп v2, запись беты с ui new и «порт», supervisor с ним и хаб
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setLocalProduct('beta');
    await tick();
    expect(calls).toEqual(['stop-v2', 'start-beta:tcp']);
    expect(hubCalls).toEqual(['start:local']);
    expect(c.localTransport()).toBe('tcp');
    expect(mem.get('perimeter:local-transport-saved')).toBe('stdio');
    expect(c.connections.get(c.LOCAL)).toMatchObject({ id: 'local', ui: 'new', transport: 'tcp', wsUrl: 'ws://127.0.0.1:8791', hub: hubUp }); // последний вид хаба — из кэша (пережил уход на v2 и назад), новый статус придёт событием
    expect(c.connections.get(c.LOCAL_V2)).toBeUndefined();
    hubCb!({ connId: 'local', ...hubUp });
    expect(c.connections.get(c.LOCAL)?.hub).toEqual(hubUp);
    // с «новым» на v2: хаб гасится, транспорт — назад (только настройка: supervisor дальше гасит продукт)
    calls.length = 0;
    hubCalls.length = 0;
    c.connections.setLocalProduct('v2');
    await tick();
    expect(hubCalls).toEqual(['stop:local']);
    expect(calls).toEqual(['stop-beta', 'start-v2']);
    expect(c.localTransport()).toBe('stdio');
    expect(c.connections.get(c.LOCAL_V2)?.ui).toBeUndefined();
    c.connections.setLocalProduct('beta');
    await tick();
    c.connections.setBetaUi('old');
    await tick();
    mem.delete('perimeter:local-transport');
  });

  it('адрес пульта для сервера беты с «новым»: live — хаб-адаптер, bridge=1&conn=<id>; локальная бета — bridge=local&conn=local; без хаба — null; целями переноса бета не становится', async () => {
    const { v2ConsoleUrl, v2TransferTargets, betaNewUi } = await import('./components/V2Console');
    const c = await import('./connections');
    const conn = { ...vps, kind: 'vps' as const, ui: 'new' as const, hub: hubUp };
    expect(betaNewUi(conn)).toBe(true);
    expect(v2ConsoleUrl(conn)).toBe(`app://perimeter/index.html?live=${encodeURIComponent('ws://127.0.0.1:8793')}&server=${encodeURIComponent('185.119.17.115')}&bridge=1&conn=c-xxl`);
    expect(v2ConsoleUrl({ ...conn, hub: null })).toBeNull();
    expect(v2ConsoleUrl({ ...conn, ui: 'old' })).toBe(`app://perimeter/index.html?live=${encodeURIComponent('ws://127.0.0.1:8801')}&server=${encodeURIComponent('185.119.17.115')}&bridge=1&conn=c-xxl`);
    const local = { id: 'local', name: 'Этот компьютер', kind: 'local' as const, ui: 'new' as const, hub: hubUp, wsUrl: 'ws://127.0.0.1:8791' };
    expect(v2ConsoleUrl(local as never)).toBe(`app://perimeter/index.html?live=${encodeURIComponent('ws://127.0.0.1:8793')}&server=${encodeURIComponent('Этот компьютер')}&bridge=local&conn=local`);
    const poly = { id: 'c-v2', name: 'Полигон', kind: 'vps' as const, product: 'v2' as const, enabled: true, wsUrl: 'ws://127.0.0.1:8801', host: 'x', status: 'подключён' };
    expect(v2TransferTargets(poly as never, [poly, conn, local] as never)).toEqual([]);
    // старый UI: адрес — туннель беты (как раньше), ui не мешает
    expect(betaNewUi({ ...vps, kind: 'vps', ui: 'old' })).toBe(false);
    expect(c.betaNewUi({ ...vps, kind: 'vps', ui: 'old' })).toBe(false);
  });
});
