// Мост к окну приложения (Э3-4): разбор ответов, handshake-кадр (источник — не сам пульт, порт обязателен), клиент
// над портом — запрос-ответ по id, таймаут, чужой id, события списка пробросов, закрытие; bridgeCall — вне моста null.
// Интерфейс приложения (24.12): ui.get / ui.set / app.settings — обе стороны моста (appCall), ответ ui.get несёт выбор и
// подсказку первого включения — стор + тост (раньше подписчика — догоняется), пульт спрашивает окно сам после handshake.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BRIDGE_TIMEOUT_MS, HANDSHAKE, HANDSHAKE_WAIT_MS, NOTIFY_MAX, appCall, appEnvs, appEnvsKnown, appUi, applyAppEnvs, applyAppUi, bridgeCall, bridgeInfo, createBridgeClient, inAppWindow, installBridge, isHandshake, notifyBridge, parseReply, reloadPult, resetAppEnvs, resetAppUi, setBridgePort, subscribeAppEnvs, subscribeAppToast, subscribeAppUi, switchEnv, waitForBridge } from './bridge';
import type { PortLike } from './bridge';
import type { PultEnv } from './url';

/** Порт-подставка: postMessage пишет в sent, ответ окно шлёт через deliver(). */
function fakePort(): PortLike & { sent: unknown[]; deliver: (data: unknown) => void; started: boolean } {
  const p = { sent: [] as unknown[], onmessage: null as ((ev: { data: unknown }) => void) | null, started: false, postMessage: (d: unknown) => { p.sent.push(d); }, start: () => { p.started = true; }, deliver: (d: unknown) => { p.onmessage?.({ data: d }); } };
  return p;
}
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

beforeEach(() => { setBridgePort(null); resetAppUi(); resetAppEnvs(); });
afterEach(() => { setBridgePort(null); resetAppUi(); resetAppEnvs(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('разбор кадров моста', () => {
  it('parseReply: id (число или null) + известный тип + логический ok; forwards — только целые записи; чужое — null', () => {
    expect(parseReply({ id: 1, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:3000' })).toEqual({ id: 1, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:3000' });
    expect(parseReply({ id: null, type: 'perimeter:forwards', ok: true, forwards: [{ connId: 'c', remotePort: 3000, localPort: 3000, url: 'http://127.0.0.1:3000' }, { connId: 'c', remotePort: 0, localPort: 1, url: 'x' }, 'junk'] })).toEqual({ id: null, type: 'perimeter:forwards', ok: true, forwards: [{ connId: 'c', remotePort: 3000, localPort: 3000, url: 'http://127.0.0.1:3000' }] });
    expect(parseReply({ id: 2, type: 'perimeter:forward', ok: false, reason: 'local', message: 'Этот компьютер' })).toEqual({ id: 2, type: 'perimeter:forward', ok: false, reason: 'local', message: 'Этот компьютер' });
    expect(parseReply({ id: 3, type: 'perimeter:unforward', ok: true, removed: false })).toMatchObject({ removed: false });
    expect(parseReply({ id: 'x', type: 'perimeter:forwards', ok: true })).toBeNull();
    expect(parseReply({ id: 1, type: 'perimeter:open', ok: true })).toBeNull();
    expect(parseReply({ id: 1, type: 'perimeter:forwards', ok: 'yes' })).toBeNull();
    expect(parseReply({ id: 1, type: 'perimeter:forwards' })).toBeNull();
    expect(parseReply('perimeter:forwards')).toBeNull();
    expect(parseReply(null)).toBeNull();
    // уведомление (Э3-7c): ответ окна того же типа
    expect(parseReply({ id: 5, type: 'perimeter:notify', ok: true })).toEqual({ id: 5, type: 'perimeter:notify', ok: true });
    expect(parseReply({ id: 6, type: 'perimeter:notify', ok: false, reason: 'error', message: 'заголовок уведомления — строка до 200 знаков' })).toMatchObject({ type: 'perimeter:notify', ok: false });
    // интерфейс приложения (24.12): ui — только old | new, switchable — логический, toast — непустая строка
    expect(parseReply({ id: 7, type: 'perimeter:ui.get', ok: true, switchable: true, ui: 'new', toast: 'подсказка' })).toEqual({ id: 7, type: 'perimeter:ui.get', ok: true, switchable: true, ui: 'new', toast: 'подсказка' });
    expect(parseReply({ id: 8, type: 'perimeter:ui.get', ok: true, switchable: false, ui: 'glass', toast: '' })).toEqual({ id: 8, type: 'perimeter:ui.get', ok: true, switchable: false });
    expect(parseReply({ id: 9, type: 'perimeter:ui.set', ok: true, ui: 'old' })).toEqual({ id: 9, type: 'perimeter:ui.set', ok: true, ui: 'old' });
    expect(parseReply({ id: 10, type: 'perimeter:app.settings', ok: true })).toEqual({ id: 10, type: 'perimeter:app.settings', ok: true });
    expect(parseReply({ id: 11, type: 'perimeter:ui.set', ok: false, reason: 'error', message: 'хаб не поднялся' })).toMatchObject({ ok: false, message: 'хаб не поднялся' });
  });

  it('isHandshake: кадр { type: perimeter:bridge:port } с портом и не от самого себя; собственный postMessage, без порта, чужой тип — null', () => {
    const port = { postMessage: () => undefined };
    const self = { name: 'self' };
    expect(isHandshake({ source: {}, data: { type: HANDSHAKE, conn: 'c-v2' }, ports: [port] }, self)).toBe(port);
    expect(isHandshake({ source: self, data: { type: HANDSHAKE }, ports: [port] }, self)).toBeNull();
    expect(isHandshake({ source: {}, data: { type: HANDSHAKE }, ports: [] }, self)).toBeNull();
    expect(isHandshake({ source: {}, data: { type: HANDSHAKE } }, self)).toBeNull();
    expect(isHandshake({ source: {}, data: { type: 'perimeter:forwards' }, ports: [port] }, self)).toBeNull();
    expect(isHandshake({ source: {}, data: { type: HANDSHAKE }, ports: [{ nope: 1 }] }, self)).toBeNull();
    expect(isHandshake({ source: {}, data: 'x', ports: [port] }, self)).toBeNull();
  });

  it('installBridge: handshake от окна → порт у страницы (ждущие получают клиента), собственный кадр и чужой — игнор', async () => {
    const listeners: Array<(e: { source: unknown; data: unknown; ports?: unknown }) => void> = [];
    const w = { addEventListener: (t: string, l: (e: { source: unknown; data: unknown; ports?: unknown }) => void) => { if (t === 'message') listeners.push(l); } };
    const self = { name: 'self' };
    installBridge(w, self);
    expect(listeners).toHaveLength(1);
    const waiting = waitForBridge(1000);
    const port = fakePort();
    listeners[0]!({ source: {}, data: { type: HANDSHAKE }, ports: [port] });
    const c = await waiting;
    expect(c).not.toBeNull();
    expect(port.started).toBe(true);
    // собственный кадр пульта (source === window) — не мост
    listeners[0]!({ source: self, data: { type: HANDSHAKE }, ports: [fakePort()] });
    await expect(waitForBridge(10)).resolves.toBe(c);
  });
});

describe('клиент моста над портом', () => {
  it('запрос → кадр { id, type, port } в порт; ответ по id резолвит вызов; ответ с чужим id и мусор — игнор', async () => {
    const port = fakePort();
    const c = createBridgeClient(port, { conn: 'c-v2' });
    const p1 = c.call('perimeter:forward', { port: 3000 });
    expect(port.sent).toEqual([{ id: 1, type: 'perimeter:forward', port: 3000 }]);
    const p2 = c.call('perimeter:forwards');
    expect(port.sent[1]).toEqual({ id: 2, type: 'perimeter:forwards' });
    port.deliver({ id: 99, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:1' });
    port.deliver({ hello: 1 });
    let done = 0;
    void p1.then(() => { done++; });
    await tick();
    expect(done).toBe(0);
    port.deliver({ id: 1, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:3000' });
    await expect(p1).resolves.toEqual({ id: 1, type: 'perimeter:forward', ok: true, url: 'http://127.0.0.1:3000' });
    const f = { connId: 'c-v2', remotePort: 3000, localPort: 3000, url: 'http://127.0.0.1:3000' };
    port.deliver({ id: 2, type: 'perimeter:forwards', ok: true, forwards: [f, { connId: 'other', remotePort: 80, localPort: 80, url: 'x' }] });
    await expect(p2).resolves.toMatchObject({ ok: true, forwards: [f] });
    expect(c.forwards).toEqual([f]);
  });

  it('уведомление: кадр { id, type: perimeter:notify, title, body } в порт, ответ по id; закрытие моста — closed с тем же типом', async () => {
    const port = fakePort();
    const c = createBridgeClient(port, { conn: 'c-v2' });
    const p = c.call('perimeter:notify', { title: 'perimeter · сессия', body: 'ход завершён' }, 2000);
    expect(port.sent).toEqual([{ id: 1, type: 'perimeter:notify', title: 'perimeter · сессия', body: 'ход завершён' }]);
    void c.call('perimeter:notify', { title: 't' }, 100);
    expect(port.sent[1]).toEqual({ id: 2, type: 'perimeter:notify', title: 't', body: '' });
    port.deliver({ id: 1, type: 'perimeter:notify', ok: true });
    await expect(p).resolves.toEqual({ id: 1, type: 'perimeter:notify', ok: true });
    const waiting = c.call('perimeter:notify', { title: 't', body: 'b' });
    c.close();
    await expect(waiting).resolves.toMatchObject({ type: 'perimeter:notify', ok: false, reason: 'closed' });
  });

  it('таймаут: ответа нет — { ok: false, reason: timeout } словами; таймер снимается ответом', async () => {
    vi.useFakeTimers();
    const port = fakePort();
    const c = createBridgeClient(port, { timeoutMs: 50 });
    const p = c.call('perimeter:forward', { port: 22 });
    expect(BRIDGE_TIMEOUT_MS).toBeGreaterThan(1000);
    expect(HANDSHAKE_WAIT_MS).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(51);
    await expect(p).resolves.toMatchObject({ id: 1, type: 'perimeter:forward', ok: false, reason: 'timeout' });
    expect((await p).message).toContain('не ответило');
    const p2 = c.call('perimeter:forwards', {}, 1000);
    port.deliver({ id: 2, type: 'perimeter:forwards', ok: true, forwards: [] });
    expect(vi.getTimerCount()).toBe(0);
    await expect(p2).resolves.toMatchObject({ ok: true, forwards: [] });
  });

  it('событие списка (id null) обновляет forwards и зовёт подписчиков; отписка — больше не зовёт; close — ждущие получают closed, новые — closed', async () => {
    const port = fakePort();
    const c = createBridgeClient(port, { conn: 'c-v2' });
    const seen: number[] = [];
    const off = c.subscribe((l) => seen.push(l.length));
    port.deliver({ id: null, type: 'perimeter:forwards', ok: true, forwards: [{ connId: 'c-v2', remotePort: 3000, localPort: 3001, url: 'http://127.0.0.1:3001' }] });
    expect(seen).toEqual([1]);
    expect(c.forwards).toEqual([{ connId: 'c-v2', remotePort: 3000, localPort: 3001, url: 'http://127.0.0.1:3001' }]);
    // событие другого типа с id null — не список
    port.deliver({ id: null, type: 'perimeter:forward', ok: true });
    expect(seen).toEqual([1]);
    off();
    port.deliver({ id: null, type: 'perimeter:forwards', ok: true, forwards: [] });
    expect(seen).toEqual([1]);
    expect(c.forwards).toEqual([]);
    const waiting = c.call('perimeter:forward', { port: 1 });
    c.close();
    await expect(waiting).resolves.toMatchObject({ ok: false, reason: 'closed' });
    await expect(c.call('perimeter:forwards')).resolves.toMatchObject({ ok: false, reason: 'closed' });
    expect(port.sent).toHaveLength(1);
  });

  it('порт умер (postMessage бросает) — вызов резолвится closed, не висит', async () => {
    const port = fakePort();
    port.postMessage = () => { throw new Error('InvalidStateError: port is closed'); };
    const c = createBridgeClient(port);
    await expect(c.call('perimeter:forwards')).resolves.toMatchObject({ ok: false, reason: 'closed' });
  });
});

describe('bridgeCall страницы', () => {
  const stubLocation = (search: string): void => { vi.stubGlobal('location', { search, host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: `http://127.0.0.1:5174/${search}`, protocol: 'http:', pathname: '/' }); };

  it('адрес без bridge (телефон, стенд) и bridge=local — null: окно не спрашиваем; bridge=1&conn — мост', async () => {
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8792');
    expect(bridgeInfo()).toBeNull();
    expect(await bridgeCall('perimeter:forward', { port: 3000 })).toBeNull();
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8792&bridge=local&conn=local-v2');
    expect(bridgeInfo()).toEqual({ kind: 'local', conn: 'local-v2' }); // conn — какой записью открыта, для селектора сред (25.12)
    expect(await bridgeCall('perimeter:forwards')).toBeNull();
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8801&bridge=1&conn=c-v2');
    expect(bridgeInfo()).toEqual({ kind: 'app', conn: 'c-v2' });
    expect(inAppWindow()).toBe(true);
  });

  it('notifyBridge: без моста — null (пусть браузер); bridge=local и bridge=1 — окну с заголовком и текстом до 200 знаков; без порта — no-bridge словами', async () => {
    const long = 'я'.repeat(300);
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8792');
    expect(await notifyBridge('t', 'b')).toBeNull();
    expect(inAppWindow()).toBe(false);
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8792&bridge=local&conn=local-v2');
    const local = notifyBridge('perimeter · редизайн', long, 1000, 1000);
    const port = fakePort();
    setBridgePort(port);
    await tick();
    expect(port.sent).toEqual([{ id: 1, type: 'perimeter:notify', title: 'perimeter · редизайн', body: `${'я'.repeat(199)}…` }]);
    expect(NOTIFY_MAX).toBe(200);
    port.deliver({ id: 1, type: 'perimeter:notify', ok: true });
    await expect(local).resolves.toEqual({ id: 1, type: 'perimeter:notify', ok: true });
    setBridgePort(null);
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8801&bridge=1&conn=c-v2');
    const none = notifyBridge('t', 'b', 1000, 20);
    await expect(none).resolves.toMatchObject({ type: 'perimeter:notify', ok: false, reason: 'no-bridge' });
  });

  it('bridge=1, порт ещё не пришёл: ждёт до waitMs → no-bridge словами; порт пришёл за время ожидания — запрос уходит и отвечает; фильтр списка по conn адреса', async () => {
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8801&bridge=1&conn=c-v2');
    const slow = bridgeCall('perimeter:forward', { port: 3000 }, 1000, 30);
    await expect(slow).resolves.toMatchObject({ ok: false, reason: 'no-bridge' });
    // порт приходит, пока ждём
    const waiting = bridgeCall('perimeter:forward', { port: 3000 }, 1000, 1000);
    const port = fakePort();
    setBridgePort(port);
    await tick();
    expect(port.sent).toEqual([{ id: 1, type: 'perimeter:forward', port: 3000 }]);
    port.deliver({ id: 1, type: 'perimeter:forward', ok: false, reason: 'local', message: 'x' });
    await expect(waiting).resolves.toMatchObject({ ok: false, reason: 'local' });
    // фильтр списка по conn адреса: клиенту с conn достаются только записи его среды
    const port2 = fakePort();
    const c2 = createBridgeClient(port2, { conn: 'c-v2' });
    const p2 = c2.call('perimeter:forwards');
    port2.deliver({ id: 1, type: 'perimeter:forwards', ok: true, forwards: [{ connId: 'other', remotePort: 1, localPort: 1, url: 'u' }, { connId: 'c-v2', remotePort: 2, localPort: 2, url: 'u' }] });
    expect((await p2).forwards).toEqual([{ connId: 'c-v2', remotePort: 2, localPort: 2, url: 'u' }]);
  });
});

describe('интерфейс приложения через мост (24.12: переключалка в «Общих» пульта)', () => {
  const stubLocation = (search: string): void => { vi.stubGlobal('location', { search, host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: `http://127.0.0.1:5174/${search}`, protocol: 'http:', pathname: '/' }); };

  it('installBridge: после handshake пульт сам спрашивает окно (ui.get); ответ — выбор в стор (подписчики), подсказка — тостом; ответ раньше подписчика — догоняется', async () => {
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8793&bridge=local&conn=local');
    const listeners: Array<(e: { source: unknown; data: unknown; ports?: unknown }) => void> = [];
    installBridge({ addEventListener: (t, l) => { if (t === 'message') listeners.push(l); } }, { name: 'self' });
    const port = fakePort();
    listeners[0]!({ source: {}, data: { type: HANDSHAKE, conn: 'local', local: true }, ports: [port] });
    await tick();
    // пульт спросил окно о интерфейсе сам — без подписчиков и страницы «Общие»
    expect(port.sent).toEqual([{ id: 1, type: 'perimeter:ui.get' }]);
    expect(appUi()).toBeNull();
    // окно ответило: выбор «новый» и подсказка первого включения; подписчика тоста ещё нет — ждёт его
    port.deliver({ id: 1, type: 'perimeter:ui.get', ok: true, switchable: true, ui: 'new', toast: 'Новый интерфейс включён' });
    await tick();
    expect(appUi()).toBe('new');
    const toasts: string[] = [];
    const off = subscribeAppToast((t) => toasts.push(t));
    await tick();
    expect(toasts).toEqual(['Новый интерфейс включён']); // догнал
    // дальше — сразу; отписка — больше не зовёт
    applyAppUi({ toast: 'ещё' });
    expect(toasts).toEqual(['Новый интерфейс включён', 'ещё']);
    off();
    applyAppUi({ toast: 'третье' });
    expect(toasts).toHaveLength(2);
    // подписка на выбор интерфейса
    const seen: Array<string | null> = [];
    const offUi = subscribeAppUi(() => seen.push(appUi()));
    applyAppUi({ ui: 'old' });
    applyAppUi({ ui: 'old' }); // то же — без события
    expect(seen).toEqual(['old']);
    expect(appUi()).toBe('old');
    offUi();
    applyAppUi({ ui: 'new' });
    expect(seen).toEqual(['old']);
    // без ui (v2: switchable false) — стор не меняется
    resetAppUi();
    applyAppUi({ toast: 'x' });
    expect(appUi()).toBeNull();
  });

  it('appCall: обе стороны моста (bridge=1 и bridge=local) — ui.set с ui, app.settings с tab и без; ответ по id; вне окна — null; без порта — no-bridge', async () => {
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8793&bridge=local&conn=local');
    const port = fakePort();
    setBridgePort(port, 'local');
    const p = appCall('perimeter:ui.set', { ui: 'old' });
    expect(port.sent).toEqual([{ id: 1, type: 'perimeter:ui.set', ui: 'old' }]);
    port.deliver({ id: 1, type: 'perimeter:ui.set', ok: true, ui: 'old' });
    await expect(p).resolves.toEqual({ id: 1, type: 'perimeter:ui.set', ok: true, ui: 'old' });
    const s = appCall('perimeter:app.settings', { tab: 'servers' });
    expect(port.sent[1]).toEqual({ id: 2, type: 'perimeter:app.settings', tab: 'servers' });
    port.deliver({ id: 2, type: 'perimeter:app.settings', ok: false, reason: 'error', message: 'настройки приложения — только в приложении' });
    await expect(s).resolves.toMatchObject({ ok: false, message: 'настройки приложения — только в приложении' });
    const g = appCall('perimeter:ui.get', {});
    expect(port.sent[2]).toEqual({ id: 3, type: 'perimeter:ui.get' });
    port.deliver({ id: 3, type: 'perimeter:ui.get', ok: true, switchable: false });
    await expect(g).resolves.toEqual({ id: 3, type: 'perimeter:ui.get', ok: true, switchable: false });
    // bridgeCall (пробросы) для bridge=local по-прежнему null, appCall — работает
    setBridgePort(null);
    expect(await bridgeCall('perimeter:ui.set', { port: 1 })).toBeNull();
    // сервер (bridge=1): то же
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8801&bridge=1&conn=c-v2');
    const none = appCall('perimeter:ui.set', { ui: 'new' }, 1000, 20);
    await expect(none).resolves.toMatchObject({ type: 'perimeter:ui.set', ok: false, reason: 'no-bridge' });
    // телефон, стенд — моста не обещали: null
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8792');
    expect(await appCall('perimeter:ui.set', { ui: 'old' })).toBeNull();
    expect(inAppWindow()).toBe(false);
  });
});

describe('среды приложения через мост (25.12: селектор сред в сайдбаре пульта, шапки окна нет)', () => {
  const stubLocation = (search: string): void => { vi.stubGlobal('location', { search, host: '127.0.0.1:5174', origin: 'http://127.0.0.1:5174', href: `http://127.0.0.1:5174/${search}`, protocol: 'http:', pathname: '/' }); };
  const ENVS = [{ id: 'local', name: 'Этот компьютер', ui: 'new', local: true }, { id: 'c-vps', name: 'Полигон', ui: 'old', blocked: true, product: 'beta' }];

  it('parseReply: env.switch несёт env, событие envs — список (целые записи, мусор и дубли — игнор), pult.reload — только ok', () => {
    expect(parseReply({ id: 1, type: 'perimeter:env.switch', ok: true, env: 'c-vps' })).toEqual({ id: 1, type: 'perimeter:env.switch', ok: true, env: 'c-vps' });
    expect(parseReply({ id: 2, type: 'perimeter:env.switch', ok: false, reason: 'error', message: 'среды «x» нет в списке окна' })).toMatchObject({ ok: false, message: 'среды «x» нет в списке окна' });
    expect(parseReply({ id: 3, type: 'perimeter:pult.reload', ok: true })).toEqual({ id: 3, type: 'perimeter:pult.reload', ok: true });
    const e = parseReply({ id: null, type: 'perimeter:envs', ok: true, envs: [...ENVS, { id: 'local', name: 'дубль', ui: 'new' }, { id: '', name: 'x', ui: 'new' }, { id: 'y', name: 'y', ui: 'glass' }, 'junk'] });
    expect(e?.envs).toEqual(ENVS);
    expect(parseReply({ id: null, type: 'perimeter:envs', ok: true, envs: 'nope' })).toEqual({ id: null, type: 'perimeter:envs', ok: true });
  });

  it('событие envs по порту — в стор (подписчики зовутся, тот же список — без события); applyAppEnvs; switchEnv — кадр { env } и ответ; reloadPult', async () => {
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8793&bridge=local&conn=local');
    resetAppEnvs();
    expect(appEnvs()).toEqual([]);
    expect(appEnvsKnown()).toBe(false);
    const port = fakePort();
    setBridgePort(port, 'local');
    const seen: PultEnv[][] = [];
    const off = subscribeAppEnvs(() => seen.push(appEnvs()));
    port.deliver({ id: null, type: 'perimeter:envs', ok: true, envs: ENVS });
    expect(appEnvs()).toEqual(ENVS);
    expect(appEnvsKnown()).toBe(true);
    expect(seen).toEqual([ENVS]);
    port.deliver({ id: null, type: 'perimeter:envs', ok: true, envs: ENVS }); // тот же список — без перерисовки
    expect(seen).toHaveLength(1);
    port.deliver({ id: null, type: 'perimeter:envs', ok: true, envs: [ENVS[0]] });
    expect(seen).toHaveLength(2);
    applyAppEnvs([{ id: 'z', name: 'z', ui: 'new' }]);
    expect(appEnvs()).toEqual([{ id: 'z', name: 'z', ui: 'new' }]);
    off();
    // смена среды: кадр уходит с env, ответ ок с env — пульт ничего не показывает
    const p = switchEnv('local');
    expect(port.sent.at(-1)).toEqual({ id: 1, type: 'perimeter:env.switch', env: 'local' });
    port.deliver({ id: 1, type: 'perimeter:env.switch', ok: true, env: 'local' });
    await expect(p).resolves.toMatchObject({ ok: true, env: 'local' });
    const r = reloadPult();
    expect(port.sent.at(-1)).toEqual({ id: 2, type: 'perimeter:pult.reload' });
    port.deliver({ id: 2, type: 'perimeter:pult.reload', ok: true });
    await expect(r).resolves.toMatchObject({ ok: true });
    // отказ словами — пульт покажет тост
    const q = switchEnv('nope');
    port.deliver({ id: 3, type: 'perimeter:env.switch', ok: false, reason: 'error', message: 'среды «nope» нет в списке окна' });
    await expect(q).resolves.toMatchObject({ ok: false, message: 'среды «nope» нет в списке окна' });
    // вне окна — null
    stubLocation('?live=ws%3A%2F%2F127.0.0.1%3A8792');
    expect(await switchEnv('local')).toBeNull();
    expect(await reloadPult()).toBeNull();
  });
});
