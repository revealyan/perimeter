// Мост окно ↔ пульт v2 (Э3-4) — без DOM: фейковый webview (contentWindow с записью postMessage: адресат, targetOrigin,
// transfer), фейковый канал и фейковый IPC. Фильтр кадров пульта, ответы, «этот компьютер» — отказ без единого IPC,
// onForwards — событие пульту, detach. Настоящий Electron — стенд scripts/ports-shot.mts.
import { describe, expect, it, vi } from 'vitest';
import { attachPultBridge, createPultBridge, ENV_LIST_MAX, envsForPult, fakeChannel, forwardsOf, ipcErrorText, NOTIFY_MAX, notifyArgs, parsePultEnvs, parsePultFrame, PULT_HANDSHAKE, PULT_ORIGIN } from './pultBridge';
import type { Forward } from '../connections';

type Listener = () => void;
/** <webview> подставной: contentWindow гостя (запись postMessage) и слушатели dom-ready. */
function fakeWebview(contentWindow: unknown = {}) {
  const listeners = new Set<Listener>();
  const posts: Array<{ data: unknown; origin: string; transfer: unknown[] }> = [];
  const w = {
    contentWindow: contentWindow as Window | null,
    posts,
    addEventListener: (t: string, l: Listener) => { if (t === 'dom-ready') listeners.add(l); },
    removeEventListener: (t: string, l: Listener) => { if (t === 'dom-ready') listeners.delete(l); },
    domReady: () => { for (const l of [...listeners]) l(); },
    listeners,
  };
  if (contentWindow && typeof contentWindow === 'object') (contentWindow as { postMessage: unknown }).postMessage = (data: unknown, origin: string, transfer: unknown[] = []) => { posts.push({ data, origin, transfer }); };
  return w;
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
const fwd = (connId: string, remotePort: number, localPort: number): Forward => ({ connId, remotePort, localPort, url: `http://127.0.0.1:${localPort}` });

describe('кадр от пульта (parsePultFrame)', () => {
  it('три типа с числовым id; у портовых — целый порт 1…65535; без id, чужой тип, не объект — игнор (null)', () => {
    expect(parsePultFrame({ id: 1, type: 'perimeter:forward', port: 3000 })).toEqual({ frame: { id: 1, type: 'perimeter:forward', port: 3000 } });
    expect(parsePultFrame({ id: '2', type: 'perimeter:unforward', port: '3000' })).toEqual({ frame: null });
    expect(parsePultFrame({ id: 2, type: 'perimeter:unforward', port: '3000' })).toEqual({ frame: { id: 2, type: 'perimeter:unforward', port: 3000 } });
    expect(parsePultFrame({ id: 3, type: 'perimeter:forwards' })).toEqual({ frame: { id: 3, type: 'perimeter:forwards' } });
    expect(parsePultFrame({ type: 'perimeter:forwards' })).toEqual({ frame: null });
    expect(parsePultFrame({ id: 1, type: 'perimeter:open-external', port: 22 })).toEqual({ frame: null });
    expect(parsePultFrame('perimeter:forward')).toEqual({ frame: null });
    expect(parsePultFrame(null)).toEqual({ frame: null });
    expect(parsePultFrame({ id: NaN, type: 'perimeter:forwards' })).toEqual({ frame: null });
  });
  it('уведомление (Э3-7c): { id, type: perimeter:notify, title, body } — строки до 200 знаков; пустой/не строка/длинный заголовок, не строка/длинный текст — отказ с id', () => {
    expect(parsePultFrame({ id: 1, type: 'perimeter:notify', title: 'perimeter · редизайн', body: 'ход завершён' })).toEqual({ frame: { id: 1, type: 'perimeter:notify', title: 'perimeter · редизайн', body: 'ход завершён' } });
    expect(parsePultFrame({ id: 2, type: 'perimeter:notify', title: 't', body: 'x'.repeat(NOTIFY_MAX) })).toEqual({ frame: { id: 2, type: 'perimeter:notify', title: 't', body: 'x'.repeat(NOTIFY_MAX) } });
    expect(parsePultFrame({ id: 3, type: 'perimeter:notify', title: '  ', body: '' })).toEqual({ frame: null, reply: { id: 3, type: 'perimeter:notify', ok: false, reason: 'error', message: 'заголовок уведомления — непустая строка до 200 знаков' } });
    expect(parsePultFrame({ id: 4, type: 'perimeter:notify', body: 'b' })?.reply?.message).toBe('заголовок уведомления — непустая строка до 200 знаков');
    expect(parsePultFrame({ id: 5, type: 'perimeter:notify', title: 'я'.repeat(201), body: '' })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 6, type: 'perimeter:notify', title: 't' })?.reply?.message).toBe('текст уведомления — строка до 200 знаков');
    expect(parsePultFrame({ id: 7, type: 'perimeter:notify', title: 't', body: { x: 1 } })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 8, type: 'perimeter:notify', title: 't', body: 'b'.repeat(201) })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ type: 'perimeter:notify', title: 't', body: 'b' })).toEqual({ frame: null });
    expect(notifyArgs('t', '')).toEqual({ title: 't', body: '' });
    expect(notifyArgs('t', 5)).toEqual({ error: 'текст уведомления — строка до 200 знаков' });
  });
  it('порт вне диапазона / не число — ответ-отказ с тем же id (пульт не ждёт до таймаута)', () => {
    expect(parsePultFrame({ id: 4, type: 'perimeter:forward', port: 0 })).toEqual({ frame: null, reply: { id: 4, type: 'perimeter:forward', ok: false, reason: 'error', message: 'неверный номер порта' } });
    expect(parsePultFrame({ id: 5, type: 'perimeter:forward', port: 65536 })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 6, type: 'perimeter:unforward' })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 7, type: 'perimeter:forward', port: 3000.5 })?.reply?.ok).toBe(false);
  });
  it('интерфейс приложения (24.12): ui.get — без полей; ui.set — ui «old» | «new» (иначе отказ с id); app.settings — tab необязателен, строка до TAB_MAX', () => {
    expect(parsePultFrame({ id: 1, type: 'perimeter:ui.get' })).toEqual({ frame: { id: 1, type: 'perimeter:ui.get' } });
    expect(parsePultFrame({ id: 2, type: 'perimeter:ui.set', ui: 'old' })).toEqual({ frame: { id: 2, type: 'perimeter:ui.set', ui: 'old' } });
    expect(parsePultFrame({ id: 3, type: 'perimeter:ui.set', ui: 'new' })).toEqual({ frame: { id: 3, type: 'perimeter:ui.set', ui: 'new' } });
    expect(parsePultFrame({ id: 4, type: 'perimeter:ui.set', ui: 'glass' })).toEqual({ frame: null, reply: { id: 4, type: 'perimeter:ui.set', ok: false, reason: 'error', message: 'интерфейс — строка «old» или «new»' } });
    expect(parsePultFrame({ id: 5, type: 'perimeter:ui.set' })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 6, type: 'perimeter:app.settings' })).toEqual({ frame: { id: 6, type: 'perimeter:app.settings', tab: undefined } });
    expect(parsePultFrame({ id: 7, type: 'perimeter:app.settings', tab: 'servers' })).toEqual({ frame: { id: 7, type: 'perimeter:app.settings', tab: 'servers' } });
    expect(parsePultFrame({ id: 8, type: 'perimeter:app.settings', tab: 5 })).toMatchObject({ reply: { id: 8, ok: false } });
    expect(parsePultFrame({ id: 9, type: 'perimeter:app.settings', tab: 'x'.repeat(41) })?.reply?.message).toBe('раздел настроек — строка до 40 знаков');
  });
});

  it('среды приложения (25.12): env.switch — env непустая строка до 120 знаков (иначе отказ с id); pult.reload — без полей', () => {
    expect(parsePultFrame({ id: 1, type: 'perimeter:env.switch', env: 'local' })).toEqual({ frame: { id: 1, type: 'perimeter:env.switch', env: 'local' } });
    expect(parsePultFrame({ id: 2, type: 'perimeter:env.switch' })).toEqual({ frame: null, reply: { id: 2, type: 'perimeter:env.switch', ok: false, reason: 'error', message: 'среда — id (строка до 120 знаков)' } });
    expect(parsePultFrame({ id: 3, type: 'perimeter:env.switch', env: '' })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 4, type: 'perimeter:env.switch', env: 'x'.repeat(121) })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 5, type: 'perimeter:env.switch', env: 7 })?.reply?.ok).toBe(false);
    expect(parsePultFrame({ id: 6, type: 'perimeter:pult.reload' })).toEqual({ frame: { id: 6, type: 'perimeter:pult.reload' } });
    expect(parsePultFrame({ id: 7, type: 'perimeter:envs' })).toEqual({ frame: null }); // событие — только окно → пульт
  });
  it('envsForPult: включённые, что открываются новым интерфейсом (v2, бета с «новым»), и «без портов» (ui old + uiBlocked); бета под общим «старым» без пометки и выключенные — вне списка; parsePultEnvs — та же форма', () => {
    const list = [
      { id: 'local', name: 'Этот компьютер', enabled: true, kind: 'local' as const, product: 'beta' as const, ui: 'new' as const },
      { id: 'c-old', name: 'старый', enabled: true, kind: 'vps' as const, product: 'beta' as const, ui: 'old' as const },
      { id: 'c-blk', name: 'без портов', enabled: true, kind: 'vps' as const, product: 'beta' as const, ui: 'old' as const, uiBlocked: true },
      { id: 'c-v2', name: 'Полигон', enabled: true, kind: 'vps' as const, product: 'v2' as const },
      { id: 'c-off', name: 'выключен', enabled: false, kind: 'vps' as const, product: 'v2' as const },
      { id: 'local', name: 'дубль', enabled: true, kind: 'local' as const, product: 'beta' as const, ui: 'new' as const },
    ];
    expect(envsForPult(list)).toEqual([
      { id: 'local', name: 'Этот компьютер', ui: 'new', local: true, product: 'beta' },
      { id: 'c-blk', name: 'без портов', ui: 'old', blocked: true, product: 'beta' },
      { id: 'c-v2', name: 'Полигон', ui: 'new', product: 'v2' },
    ]);
    expect(parsePultEnvs([{ id: 'a', name: 'a', ui: 'new', local: true, product: 'v2' }, { id: 'a', name: 'b', ui: 'old' }, { id: '', name: 'x', ui: 'new' }, 'junk'])).toEqual([{ id: 'a', name: 'a', ui: 'new', local: true, product: 'v2' }]);
    expect(parsePultEnvs(Array.from({ length: ENV_LIST_MAX + 3 }, (_, i) => ({ id: `e${i}`, name: `e${i}`, ui: 'new' })))).toHaveLength(ENV_LIST_MAX);
    expect(envsForPult([])).toEqual([]);
  });
describe('ответы моста над IPC (createPultBridge)', () => {
  it('«этот компьютер»: forward/unforward — отказ local словами, forwards — пуст; IPC не зовётся вообще', async () => {
    const ipc = { forwardPort: vi.fn(), unforwardPort: vi.fn(), forwards: vi.fn() };
    const b = createPultBridge({ connId: 'local-v2', local: true, ipc });
    const r = await b.handle({ id: 1, type: 'perimeter:forward', port: 3000 });
    expect(r).toMatchObject({ id: 1, type: 'perimeter:forward', ok: false, reason: 'local' });
    expect(r.message).toContain('Этот компьютер');
    expect(await b.handle({ id: 2, type: 'perimeter:unforward', port: 3000 })).toMatchObject({ id: 2, ok: false, reason: 'local' });
    expect(await b.handle({ id: 3, type: 'perimeter:forwards' })).toEqual({ id: 3, type: 'perimeter:forwards', ok: true, forwards: [] });
    expect(b.forwardsEvent([fwd('local-v2', 1, 1)])).toEqual({ id: null, type: 'perimeter:forwards', ok: true, forwards: [] });
    expect(ipc.forwardPort).not.toHaveBeenCalled();
    expect(ipc.unforwardPort).not.toHaveBeenCalled();
    expect(ipc.forwards).not.toHaveBeenCalled();
  });

  it('сервер: forward → url от IPC с connId открытой среды; отказ IPC — словами без обёртки Electron; без forwardPort в мосте — «только в приложении»', async () => {
    const ipc = { forwardPort: vi.fn(async (port: number, connId: string) => { if (port === 22) throw new Error("Error invoking remote method 'perimeter:forward-port': Error: ssh-туннель не поднят — дождитесь подключения к VPS"); return `http://127.0.0.1:${port === 3000 ? 3000 : 40000 + port}`; }) };
    const b = createPultBridge({ connId: 'c-v2', local: false, ipc });
    expect(await b.handle({ id: 1, type: 'perimeter:forward', port: 3000 })).toEqual({ id: 1, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:3000' });
    expect(ipc.forwardPort).toHaveBeenCalledWith(3000, 'c-v2');
    expect(await b.handle({ id: 2, type: 'perimeter:forward', port: 5173 })).toMatchObject({ ok: true, url: 'http://127.0.0.1:45173' });
    expect(await b.handle({ id: 3, type: 'perimeter:forward', port: 22 })).toEqual({ id: 3, type: 'perimeter:forward', ok: false, reason: 'error', message: 'ssh-туннель не поднят — дождитесь подключения к VPS' });
    const old = createPultBridge({ connId: 'c-v2', local: false, ipc: {} });
    expect(await old.handle({ id: 4, type: 'perimeter:forward', port: 3000 })).toMatchObject({ ok: false, reason: 'error', message: 'проброс портов — только в приложении' });
    expect(await old.handle({ id: 5, type: 'perimeter:unforward', port: 3000 })).toMatchObject({ ok: false, message: 'проброс портов — только в приложении' });
    expect(await old.handle({ id: 6, type: 'perimeter:forwards' })).toMatchObject({ ok: false, message: 'проброс портов — только в приложении' });
  });

  it('уведомление: notify IPC с заголовком и текстом → ok; «этот компьютер» — то же (не local); без notify в мосте — «только в приложении»; IPC бросил — отказ словами', async () => {
    const ipc = { notify: vi.fn() };
    const b = createPultBridge({ connId: 'c-v2', local: false, ipc });
    expect(await b.handle({ id: 1, type: 'perimeter:notify', title: 'perimeter · сессия', body: 'ждёт разрешения: Bash' })).toEqual({ id: 1, type: 'perimeter:notify', ok: true });
    expect(ipc.notify).toHaveBeenCalledWith('perimeter · сессия', 'ждёт разрешения: Bash');
    const local = createPultBridge({ connId: 'local-v2', local: true, ipc: { notify: vi.fn() } });
    expect(await local.handle({ id: 2, type: 'perimeter:notify', title: 't', body: 'ход завершён' })).toEqual({ id: 2, type: 'perimeter:notify', ok: true });
    expect(await local.handle({ id: 3, type: 'perimeter:notify', title: 't' })).toEqual({ id: 3, type: 'perimeter:notify', ok: true });
    const old = createPultBridge({ connId: 'c-v2', local: false, ipc: { forwardPort: vi.fn() } });
    expect(await old.handle({ id: 4, type: 'perimeter:notify', title: 't', body: 'b' })).toEqual({ id: 4, type: 'perimeter:notify', ok: false, reason: 'error', message: 'уведомления — только в приложении' });
    const broken = createPultBridge({ connId: 'c-v2', local: false, ipc: { notify: () => { throw new Error("Error invoking remote method 'perimeter:notify': Error: закрыто"); } } });
    expect(await broken.handle({ id: 5, type: 'perimeter:notify', title: 't', body: 'b' })).toEqual({ id: 5, type: 'perimeter:notify', ok: false, reason: 'error', message: 'закрыто' });
  });

  it('сервер: unforward → removed из IPC (false — проброса не было, но ok); forwards — только этой среды и только целые записи', async () => {
    const bad: unknown[] = [fwd('c-v2', 3000, 3000), fwd('c-other', 80, 8080), { connId: 'c-v2', remotePort: 0, localPort: 1, url: 'x' }, { connId: 'c-v2', remotePort: 1, localPort: 70000, url: 'x' }, { connId: 'c-v2', remotePort: 2, localPort: 2 }];
    const ipc = { forwardPort: vi.fn(), unforwardPort: vi.fn(async (port: number) => port === 3000), forwards: vi.fn(async () => bad as Forward[]) };
    const b = createPultBridge({ connId: 'c-v2', local: false, ipc });
    expect(await b.handle({ id: 1, type: 'perimeter:unforward', port: 3000 })).toEqual({ id: 1, type: 'perimeter:unforward', ok: true, removed: true });
    expect(ipc.unforwardPort).toHaveBeenCalledWith(3000, 'c-v2');
    expect(await b.handle({ id: 2, type: 'perimeter:unforward', port: 4000 })).toEqual({ id: 2, type: 'perimeter:unforward', ok: true, removed: false });
    expect(await b.handle({ id: 3, type: 'perimeter:forwards' })).toEqual({ id: 3, type: 'perimeter:forwards', ok: true, forwards: [fwd('c-v2', 3000, 3000)] });
    expect(forwardsOf(undefined, 'c-v2')).toEqual([]);
  });

  it('интерфейс приложения (24.12): ui.get → switchable + ui (или без ui у v2) и подсказка первого включения один раз; ui.set → host.setUi; app.settings → host.openSettings(tab); без host — «только в приложении»; обе стороны (local тоже)', async () => {
    const calls: string[] = [];
    let ui: 'old' | 'new' | null = 'new';
    let pending: string | null = 'Новый интерфейс включён';
    const host = { setUi: vi.fn(async (u: 'old' | 'new') => { calls.push(`set:${u}`); ui = u; }), ui: () => ui, openSettings: vi.fn((tab?: string) => { calls.push(`open:${tab ?? 'general'}`); }) };
    // «этот компьютер» с новым интерфейсом: bridge=local — интерфейс всё равно спрашивают окно, не среду
    const local = createPultBridge({ connId: 'local', local: true, ipc: {}, host, toast: () => { const t = pending; pending = null; return t; } });
    expect(await local.handle({ id: 1, type: 'perimeter:ui.get' })).toEqual({ id: 1, type: 'perimeter:ui.get', ok: true, switchable: true, ui: 'new', toast: 'Новый интерфейс включён' });
    // подсказка — один раз: второй ui.get без неё
    expect(await local.handle({ id: 2, type: 'perimeter:ui.get' })).toEqual({ id: 2, type: 'perimeter:ui.get', ok: true, switchable: true, ui: 'new' });
    expect(await local.handle({ id: 3, type: 'perimeter:ui.set', ui: 'old' })).toEqual({ id: 3, type: 'perimeter:ui.set', ok: true, ui: 'old' });
    expect(host.setUi).toHaveBeenCalledWith('old');
    // на «старом» подсказки не бывает
    expect(await local.handle({ id: 4, type: 'perimeter:ui.get' })).toEqual({ id: 4, type: 'perimeter:ui.get', ok: true, switchable: true, ui: 'old' });
    await local.handle({ id: 5, type: 'perimeter:app.settings', tab: 'servers' });
    await local.handle({ id: 6, type: 'perimeter:app.settings' });
    expect(calls).toEqual(['set:old', 'open:servers', 'open:general']);
    // Perimeter v2: переключать нечего — switchable:false без ui; ui.set — отказ словами
    const v2 = createPultBridge({ connId: 'c-v2', local: false, ipc: { forwardPort: vi.fn() }, host: { ...host, ui: () => null } });
    expect(await v2.handle({ id: 7, type: 'perimeter:ui.get' })).toEqual({ id: 7, type: 'perimeter:ui.get', ok: true, switchable: false });
    expect(await v2.handle({ id: 8, type: 'perimeter:ui.set', ui: 'old' })).toMatchObject({ id: 8, ok: false, message: 'у этой среды нечего переключать — пульт и есть интерфейс' });
    // без host (мост только для проброса — старый вызов) — отказ словами; host бросил — тоже словами
    const noHost = createPultBridge({ connId: 'local', local: true, ipc: {} });
    for (const f of [{ id: 9, type: 'perimeter:ui.get' as const }, { id: 10, type: 'perimeter:ui.set' as const, ui: 'new' as const }, { id: 11, type: 'perimeter:app.settings' as const }]) expect(await noHost.handle(f)).toMatchObject({ id: f.id, ok: false, message: 'настройки приложения — только в приложении' });
    const broken = createPultBridge({ connId: 'local', local: true, ipc: {}, host: { ...host, setUi: () => { throw new Error("Error invoking remote method 'x': Error: хаб не поднялся"); } } });
    expect(await broken.handle({ id: 12, type: 'perimeter:ui.set', ui: 'old' })).toEqual({ id: 12, type: 'perimeter:ui.set', ok: false, reason: 'error', message: 'хаб не поднялся' });
  });
  it('среды приложения (25.12): env.switch → host.switchEnv(env) → ok с env; вне списка — отказ словами (host бросил); без switchEnv/reload — «только в приложении»; pult.reload → host.reload()', async () => {
    const calls: string[] = [];
    const host = { setUi: () => undefined, ui: () => null, openSettings: () => undefined, switchEnv: vi.fn(async (id: string) => { calls.push(`env:${id}`); if (id === 'nope') throw new Error("Error invoking remote method 'x': Error: среды «nope» нет в списке окна"); }), reload: vi.fn(() => { calls.push('reload'); }) };
    const b = createPultBridge({ connId: 'local', local: true, ipc: {}, host });
    expect(await b.handle({ id: 1, type: 'perimeter:env.switch', env: 'local' })).toEqual({ id: 1, type: 'perimeter:env.switch', ok: true, env: 'local' });
    expect(await b.handle({ id: 2, type: 'perimeter:env.switch', env: 'nope' })).toEqual({ id: 2, type: 'perimeter:env.switch', ok: false, reason: 'error', message: 'среды «nope» нет в списке окна' });
    expect(await b.handle({ id: 3, type: 'perimeter:pult.reload' })).toEqual({ id: 3, type: 'perimeter:pult.reload', ok: true });
    expect(calls).toEqual(['env:local', 'env:nope', 'reload']);
    const old = createPultBridge({ connId: 'local', local: true, ipc: {}, host: { setUi: () => undefined, ui: () => null, openSettings: () => undefined } });
    expect(await old.handle({ id: 4, type: 'perimeter:env.switch', env: 'local' })).toMatchObject({ id: 4, ok: false, message: 'смена среды — только в приложении' });
    expect(await old.handle({ id: 5, type: 'perimeter:pult.reload' })).toMatchObject({ id: 5, ok: false, message: 'перезагрузка пульта — только в приложении' });
    expect(await createPultBridge({ connId: 'local', local: true, ipc: {} }).handle({ id: 6, type: 'perimeter:env.switch', env: 'local' })).toMatchObject({ id: 6, ok: false, message: 'настройки приложения — только в приложении' });
  });
});

describe('мост на webview (attachPultBridge)', () => {
  const ipc = () => ({ forwardPort: vi.fn(async (port: number) => `http://127.0.0.1:${port}`), unforwardPort: vi.fn(async () => true), forwards: vi.fn(async () => [fwd('c-v2', 3000, 3000)]), notify: vi.fn() });

  it('dom-ready → порт гостю: contentWindow.postMessage с кадром handshake, targetOrigin app://perimeter и портом в transfer; кадр пульта по порту → ответ туда же', async () => {
    const w = fakeWebview();
    const detach = attachPultBridge(w, { connId: 'c-v2', local: false, ipc: ipc(), channel: fakeChannel });
    expect(w.posts).toEqual([]);
    w.domReady();
    expect(w.posts).toHaveLength(1);
    expect(w.posts[0]!.origin).toBe(PULT_ORIGIN);
    expect(w.posts[0]!.data).toEqual({ type: PULT_HANDSHAKE, conn: 'c-v2', local: false });
    expect(w.posts[0]!.transfer).toHaveLength(1);
    // пульт: принял порт, шлёт forward
    const pult = w.posts[0]!.transfer[0] as { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (d: unknown) => void };
    const got: unknown[] = [];
    pult.onmessage = (ev) => { got.push(ev.data); };
    pult.postMessage({ id: 7, type: 'perimeter:forward', port: 3000 });
    await tick();
    expect(got).toEqual([{ id: 7, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:3000' }]);
    pult.postMessage({ id: 8, type: 'perimeter:forwards' });
    await tick();
    expect(got[1]).toMatchObject({ id: 8, ok: true, forwards: [{ remotePort: 3000, localPort: 3000 }] });
    // уведомление по порту → IPC notify окна; слишком длинный заголовок — отказ с id
    pult.postMessage({ id: 10, type: 'perimeter:notify', title: 'perimeter · сессия', body: 'ход завершён' });
    pult.postMessage({ id: 11, type: 'perimeter:notify', title: 'я'.repeat(201), body: '' });
    await tick();
    // отказ по кадру уходит сразу, ответ handle — микротаской: порядок не обещаем, ищем по id
    expect(got.slice(2, 4).find((g) => (g as { id: number }).id === 10)).toEqual({ id: 10, type: 'perimeter:notify', ok: true });
    expect(got.slice(2, 4).find((g) => (g as { id: number }).id === 11)).toMatchObject({ id: 11, type: 'perimeter:notify', ok: false, message: 'заголовок уведомления — непустая строка до 200 знаков' });
    // чужой кадр — тишина; неверный порт — отказ с id
    pult.postMessage({ hello: 'world' });
    pult.postMessage({ id: 9, type: 'perimeter:forward', port: 70000 });
    await tick();
    expect(got).toHaveLength(5);
    expect(got[4]).toMatchObject({ id: 9, ok: false, message: 'неверный номер порта' });
    detach();
  });

  it('local: handshake с local:true, forward пульта → отказ local; без contentWindow — молча; detach закрывает порт, снимает dom-ready и отписывает onForwards', async () => {
    const w = fakeWebview();
    let emit: ((l: Forward[]) => void) | null = null;
    const dispose = vi.fn();
    const onForwards = vi.fn((cb: (l: Forward[]) => void) => { emit = cb; return Object.assign(Promise.resolve([fwd('c-v2', 3000, 3000)]), { dispose }); });
    const i = { ...ipc(), onForwards };
    const detach = attachPultBridge(w, { connId: 'c-v2', local: true, ipc: i });
    w.domReady();
    expect(w.posts[0]!.data).toEqual({ type: PULT_HANDSHAKE, conn: 'c-v2', local: true });
    const pult = w.posts[0]!.transfer[0] as { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (d: unknown) => void };
    const got: unknown[] = [];
    pult.onmessage = (ev) => { got.push(ev.data); };
    pult.postMessage({ id: 1, type: 'perimeter:forward', port: 3000 });
    // ответ идёт через MessagePort (асинхронная доставка): на windows-раннере одного тика не хватило — ждём условия
    await vi.waitFor(() => expect(got).toEqual([{ id: 1, type: 'perimeter:forward', ok: false, reason: 'local', message: expect.stringContaining('Этот компьютер') }]));
    expect(i.forwardPort).not.toHaveBeenCalled();
    // событие onForwards: локальной среде — пустой список (id null)
    emit!([fwd('c-v2', 3000, 3000)]);
    await tick();
    expect(got[1]).toEqual({ id: null, type: 'perimeter:forwards', ok: true, forwards: [] });
    detach();
    expect(w.listeners.size).toBe(0);
    expect(dispose).toHaveBeenCalledTimes(1);
    // после detach события не уходят (порт закрыт) — не падает
    emit!([fwd('c-v2', 3000, 3000)]);
    await tick();
    expect(got).toHaveLength(2);
    // без contentWindow (гость ещё не создан) — dom-ready не роняет
    const bare = fakeWebview(null);
    const d2 = attachPultBridge(bare, { connId: 'c-v2', local: false, ipc: ipc(), channel: fakeChannel });
    expect(() => bare.domReady()).not.toThrow();
    expect(bare.posts).toEqual([]);
    d2();
  });

  it('повторный dom-ready (перезагрузка пульта) — новый канал: прежний порт закрыт, прежние кадры пульта больше не обрабатываются', async () => {
    const w = fakeWebview();
    const i = ipc();
    let closed = 0;
    attachPultBridge(w, { connId: 'c-v2', local: false, ipc: i, channel: () => { const c = fakeChannel(); const orig = c.port1.close; c.port1.close = () => { closed++; orig?.(); }; return c; } });
    w.domReady();
    w.domReady();
    expect(w.posts).toHaveLength(2);
    const first = w.posts[0]!.transfer[0] as { postMessage: (d: unknown) => void; onmessage: ((ev: { data: unknown }) => void) | null };
    const second = w.posts[1]!.transfer[0] as { postMessage: (d: unknown) => void; onmessage: ((ev: { data: unknown }) => void) | null };
    const got: unknown[] = [];
    second.onmessage = (ev) => { got.push(ev.data); };
    first.postMessage({ id: 1, type: 'perimeter:forward', port: 3000 });
    second.postMessage({ id: 2, type: 'perimeter:forward', port: 3000 });
    await tick();
    expect(closed).toBeGreaterThanOrEqual(1);
    expect(got).toEqual([{ id: 2, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:3000' }]);
    expect(i.forwardPort).toHaveBeenCalledTimes(1);
  });

  it('среды приложения (25.12): после handshake окно шлёт событие envs (id null) с текущим списком; detach.envs() — снова (список изменился); без envs — события нет', async () => {
    let list = [{ id: 'local', name: 'Этот компьютер', ui: 'new' as const, local: true }, { id: 'c-blk', name: 'без портов', ui: 'old' as const, blocked: true }];
    const w = fakeWebview();
    const detach = attachPultBridge(w, { connId: 'local', local: true, ipc: ipc(), channel: fakeChannel, envs: () => list });
    w.domReady();
    const pult = w.posts[0]!.transfer[0] as { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (d: unknown) => void };
    const got: unknown[] = [];
    pult.onmessage = (ev) => { got.push(ev.data); };
    // событие ставится в очередь микротаской fakeChannel — ждём
    await vi.waitFor(() => expect(got).toHaveLength(1));
    expect(got[0]).toEqual({ id: null, type: 'perimeter:envs', ok: true, envs: list });
    // список изменился (сервер переименовали) — окно зовёт detach.envs()
    list = [{ id: 'local', name: 'Этот компьютер', ui: 'new', local: true }];
    detach.envs();
    await vi.waitFor(() => expect(got).toHaveLength(2));
    expect(got[1]).toEqual({ id: null, type: 'perimeter:envs', ok: true, envs: list });
    // выбор среды пультом → host.switchEnv; ответ с env
    const host = { setUi: () => undefined, ui: () => null, openSettings: () => undefined, switchEnv: vi.fn(async () => undefined) };
    const w2 = fakeWebview();
    const d2 = attachPultBridge(w2, { connId: 'local', local: true, ipc: ipc(), channel: fakeChannel, host });
    w2.domReady();
    const p2 = w2.posts[0]!.transfer[0] as { onmessage: ((ev: { data: unknown }) => void) | null; postMessage: (d: unknown) => void };
    const got2: unknown[] = [];
    p2.onmessage = (ev) => { got2.push(ev.data); };
    p2.postMessage({ id: 1, type: 'perimeter:env.switch', env: 'local' });
    await vi.waitFor(() => expect(got2.some((g) => (g as { id: number | null }).id === 1)).toBe(true));
    expect(got2.find((g) => (g as { id: number | null }).id === 1)).toEqual({ id: 1, type: 'perimeter:env.switch', ok: true, env: 'local' });
    expect(host.switchEnv).toHaveBeenCalledWith('local');
    expect(got2.some((g) => (g as { type: string }).type === 'perimeter:envs')).toBe(false); // envs не передан — события нет
    d2(); detach();
  });
  it('текст ошибки IPC без обёртки Electron', () => {
    expect(ipcErrorText(new Error("Error invoking remote method 'perimeter:forward-port': Error: порт занят"))).toBe('порт занят');
    expect(ipcErrorText(new Error('порт занят'))).toBe('порт занят');
    expect(ipcErrorText('x')).toBe('x');
  });
});
