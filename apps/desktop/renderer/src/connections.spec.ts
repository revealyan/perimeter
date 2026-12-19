// «Этот компьютер» на v2 (Э2-3): запись local-v2 в списке подключений — из вида статуса V2Local (адрес хаба, статус
// строкой; нет вида — адреса нет), переключение продукта «бета / v2» — вызовы моста (v2: стоп беты + старт v2; бета:
// стоп v2 + старт беты), выключение локальной среды — стоп v2, адрес пульта для локального хаба.
import { beforeAll, describe, expect, it, vi } from 'vitest';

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

  it('среда одна (envs = [conn]): env — имя записи, целей нет — параметра targets нет', async () => {
    const { v2ConsoleUrl } = await import('./components/V2Console');
    expect(v2ConsoleUrl(poly as never, [poly] as never)).toBe(`${polyBase()}&env=${encodeURIComponent('Полигон')}`);
  });

  it('цели — остальные включённые среды v2 с адресом (сервер v2 — туннель, локальная v2 — запущена); бета, выключенные, без адреса и текущая — нет; порядок как в списке', async () => {
    const { v2ConsoleUrl, v2TransferTargets } = await import('./components/V2Console');
    const envs = [poly, xxl, off, localV2, { ...localV2, id: 'local-v2-2', wsUrl: null, status: 'остановлен' }];
    const targets = v2TransferTargets(localV2 as never, envs as never);
    expect(targets).toEqual([{ id: 'c-v2', name: 'Полигон', wsUrl: 'ws://127.0.0.1:8801' }]);
    const url = v2ConsoleUrl(localV2 as never, envs as never)!;
    expect(url).toBe(`${base('ws://127.0.0.1:8792', 'Этот компьютер · v2', 'local', 'local-v2')}&env=${encodeURIComponent('Этот компьютер · v2')}&targets=${encodeURIComponent(JSON.stringify(targets))}`);
    // сервер v2: цель — запущенный «этот компьютер» на v2; publicDomain — в server, имя записи — в env
    const fromPoly = v2ConsoleUrl({ ...poly, publicDomain: 'p.example.org' } as never, [poly, xxl, localV2] as never)!;
    const parsed = new URL(fromPoly.replace('app://perimeter/index.html', 'http://x/')).searchParams;
    expect(parsed.get('env')).toBe('Полигон');
    expect(JSON.parse(parsed.get('targets') ?? 'null')).toEqual([{ id: 'local-v2', name: 'Этот компьютер · v2', wsUrl: 'ws://127.0.0.1:8792' }]);
    // локальная v2 остановлена (адреса нет) — у сервера целей нет, но env остаётся
    const stopped = v2ConsoleUrl(poly as never, [poly, { ...localV2, wsUrl: null, status: 'остановлен' }] as never)!;
    expect(stopped).toBe(`${polyBase()}&env=${encodeURIComponent('Полигон')}`);
    expect(stopped).not.toContain('targets=');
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
