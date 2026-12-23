// Удалённый браузер в хосте движков (этап 3, Э3-3) на настоящих сокетах: хост с настоящим драйвером (Claude Code —
// подставная фабрика testkit.ts), настоящий хаб, браузер — настоящий Chromium этой машины (Linux с Xvfb — с окном на
// виртуальном экране, как у службы; нет — headless; нет Chromium — блок пропускается) и отдельный блок на фейковом CDP.
// Канал панелей: hub.command.client (подписчик) → host.panel (кадры event:rb.frame/state/exit, seq 0, вне потока и
// журнала сессии) → hub.detach. Проверки: кадры — только прикрепившемуся; ack двигает поток (без ack в пути не больше
// одного кадра); navigate → кадр изменился (страница-заглушка — локальный http: data: адреса хост не открывает, как в
// бете); input (клик по центру — кнопка; поле и печать) — виден по состоянию страницы; resize; close → rb.exit, Chromium
// и Xvfb умерли, временный профиль убран; два клиента; detach → отписка; уровень 1 — те же кадры; без Chromium
// (rbAvailable → false) → `rb` не объявлен, rb.open → RB_UNAVAILABLE; устройство без admin → UNAUTHORIZED.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { DeviceRegistry, MemoryDeviceStore, startHub, type HubWithHost } from '@perimeter/hub';
import { ENVELOPE_VERSION, EventSchema, deviceFingerprint, exportDeviceKey, generateDeviceKey, rightFor, signDeviceNonce, type DeviceInfo } from '@perimeter/protocol';
import { EngineHost, RemoteBrowserManager, SessionDriver, chromiumLauncher, findChromium, type EngineDriver } from './index.js';
import { fakeCdp } from './panels/fake-cdp.js';
import { findInPath, isSnapChromium, snapScope } from './panels/rbrowser.js';
import { fakeQuery, newIo, TestClient, until } from './testkit.js';

type Frame = Record<string, unknown>;
const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 90_000);
/** Проверки «процессы умерли» — по /proc (<pid>/status: PPid, cmdline): есть только в Linux. */
const LINUX = process.platform === 'linux';
const itLinux = (name: string, fn: () => Promise<void>) => itRaw.skipIf(!LINUX)(name, fn, 90_000);
const ORIGIN = 'https://perimeter.example';
const VIA = { Origin: ORIGIN, 'X-Perimeter-Via': 'caddy' };
const data = (f: Frame): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Процессы, которых породил этот процесс (PPid = наш pid), в командной строке которых есть marker. */
function childrenWith(marker: string): number[] {
  const out: number[] = [];
  for (const d of readdirSync('/proc')) {
    if (!/^\d+$/.test(d) || Number(d) === process.pid) continue;
    try {
      if (!readFileSync(`/proc/${d}/status`, 'utf8').includes(`PPid:\t${process.pid}\n`)) continue;
      if (readFileSync(`/proc/${d}/cmdline`, 'utf8').includes(marker)) out.push(Number(d));
    } catch { /* чужой или ушёл */ }
  }
  return out;
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** Профили (--user-data-dir) браузеров, запущенных этим процессом: только их смотрим — соседние воркеры тестов делят ту же временную папку. */
function ownProfiles(): string[] {
  const out: string[] = [];
  for (const pid of childrenWith('--remote-debugging-port=')) {
    try { for (const a of readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0')) if (a.startsWith('--user-data-dir=')) out.push(a.slice('--user-data-dir='.length)); } catch { /* ушёл */ }
  }
  return out;
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
  // чистота: после каждого теста ни Xvfb, ни Chromium от этого процесса, ни их временных профилей (иначе — убить и упасть);
  // смотрим по /proc — только Linux (на Windows readdirSync('/proc') даёт D:\proc → ENOENT и ронял каждый тест файла)
  if (!LINUX) return;
  await sleep(50);
  const left = childrenWith('Xvfb').concat(childrenWith('--remote-debugging-port='));
  const profiles = ownProfiles();
  for (const p of left) { try { process.kill(p, 'SIGKILL'); } catch { /* вышел */ } }
  for (const p of profiles) { try { rmSync(p, { recursive: true, force: true }); } catch { /* занят */ } }
  expect(left, 'остались процессы браузера').toEqual([]);
  expect(profiles, 'остались временные профили').toEqual([]);
});

interface Rig {
  dir: string;
  token: string;
  host: EngineHost;
  driver: SessionDriver;
  url: string;
  seen: { cmds: Array<{ type: string; client: string | undefined }>; detached: string[]; detachAll: number };
}

/** Хост с настоящим драйвером; браузер — менеджер с данным launcher'ом (настоящий Chromium или фейковый CDP). */
async function rig(o: { rbrowser?: RemoteBrowserManager; rbAvailable?: () => boolean } = {}): Promise<Rig> {
  const dir = join(tmpdir(), `engine-rb-${randomBytes(4).toString('hex')}`);
  mkdirSync(dir, { recursive: true });
  cleanups.push(async () => { rmSync(dir, { recursive: true, force: true }); });
  const token = randomBytes(8).toString('hex');
  const seen = { cmds: [] as Array<{ type: string; client: string | undefined }>, detached: [] as string[], detachAll: 0 };
  // delegate.env — пустое окружение: `delegate` в features (ЭП-2) не зависит от PERIMETER_DELEGATE процесса тестов
  const driver = new SessionDriver({ factory: () => fakeQuery(newIo(), () => (async function* () {})()), delegate: { env: {} }, ...(o.rbrowser ? { rbrowser: o.rbrowser } : {}), ...(o.rbAvailable ? { rbAvailable: o.rbAvailable } : {}) });
  const spy: EngineDriver = {
    command: (sessionId, frame, ctx) => { seen.cmds.push({ type: String(frame['type']), client: ctx?.client }); return driver.command(sessionId, frame, ctx); },
    detach: (client) => { seen.detached.push(client); driver.detach(client); },
    detachAll: () => { seen.detachAll++; driver.detachAll(); },
    stop: () => driver.stop(),
    get features() { return driver.features; },
  };
  const host = new EngineHost({ port: 0, token, driver: spy });
  driver.attach(host);
  const { url } = await host.listen();
  cleanups.push(async () => { try { await host.close(); } catch { /* уже остановлен */ } });
  return { dir, token, host, driver, url, seen };
}

async function hubFor(r: { dir: string; token: string; url: string }, o: { devices?: DeviceRegistry } = {}): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: join(r.dir, 'feeds'), version: '0.0.0-test', engine: { url: r.url, token: r.token }, ...(o.devices ? { devices: o.devices, publicOrigin: ORIGIN } : {}) });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже остановлен */ } });
  return started;
}

async function client(hub: HubWithHost, level: 1 | 2 = 2): Promise<TestClient> {
  const c = await TestClient.open(hub.server.url);
  const hello = await c.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) });
  expect(hello['ok'], JSON.stringify(hello)).toBe(true);
  return c;
}
/** Возможности из ack на hello (уровень 2). */
async function features(c: TestClient): Promise<string[]> { return (data(await c.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }))['features'] as string[]) ?? []; }

const rb = (c: { of(type: string): Frame[] }, type: 'event:rb.frame' | 'event:rb.state' | 'event:rb.exit', rbId: string): Frame[] => c.of(type).filter((f) => f['rbId'] === rbId);
const frames = (c: { of(type: string): Frame[] }, rbId: string): Frame[] => rb(c, 'event:rb.frame', rbId);
const exited = (c: { of(type: string): Frame[] }, rbId: string): Frame | undefined => rb(c, 'event:rb.exit', rbId)[0];
/** Адрес из последнего state страницы. */
const stateUrl = (c: { of(type: string): Frame[] }, rbId: string): string | undefined => rb(c, 'event:rb.state', rbId).at(-1)?.['url'] as string | undefined;

async function open(c: TestClient, o: { url?: string; width?: number; height?: number; ackFrames?: boolean } = {}): Promise<string> {
  // холодный старт Chromium на свежем windows-раннере (профиль, first-run) дольше 6 с по умолчанию
  const r = await c.cmd({ type: 'cmd:rb.open', width: o.width ?? 640, height: o.height ?? 480, ...(o.url !== undefined ? { url: o.url } : {}), ...(o.ackFrames ? { ackFrames: true } : {}) }, process.platform === 'win32' ? 60_000 : 6000);
  expect(r['ok'], JSON.stringify(r)).toBe(true);
  expect(typeof data(r)['rbId']).toBe('string');
  return String(data(r)['rbId']);
}

// ─── страницы-заглушки стенда (локальный http: браузер хоста на этой же машине) ──────────────────────────────
// Кнопка по центру кадра 640×480 (клик (320, 240)), поле сверху, счётчик — кадры идут, пока страница жива. Ввод виден
// по адресу: клик по кнопке → #button, ввод в поле → #field:<текст> (Page.navigatedWithinDocument → event:rb.state).
const STUB = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#e8f0fe;font:28px sans-serif;color:#123}
#b{position:absolute;left:120px;top:180px;width:400px;height:120px;font-size:36px}
#i{position:absolute;left:40px;top:80px;width:560px;height:50px;font-size:28px}
#out{position:absolute;left:40px;top:330px;white-space:pre}
</style></head><body>
<input id="i" placeholder="поле стенда">
<button id="b">Нажми меня</button>
<div id="out">счёт: <span id="n">0</span></div>
<script>
let n = 0;
setInterval(() => { n++; document.getElementById('n').textContent = n; }, 100);
document.getElementById('b').onclick = () => { document.getElementById('out').textContent = 'КНОПКА НАЖАТА · счёт: ' + n; location.hash = 'button'; };
document.getElementById('i').oninput = (e) => { document.getElementById('out').textContent = 'в поле: ' + e.target.value; location.hash = 'field:' + e.target.value; };
</script></body></html>`;
/** Статичная страница другого цвета: navigate → кадр изменился, новых кадров нет. */
const STATIC = `<!doctype html><html><head><meta charset="utf-8"></head><body style="margin:0;background:#ffd9a0;font:40px sans-serif">страница два</body></html>`;
/** Поднять http-заглушку на 127.0.0.1; адреса: заглушка с кнопкой и статичная. */
async function stand(): Promise<{ stub: string; static: string }> {
  const server = createServer((req, res) => {
    const path = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(path === '/static' ? STATIC : STUB);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(async () => { await new Promise<void>((r) => server.close(() => r())); });
  const { port } = server.address() as { port: number };
  return { stub: `http://127.0.0.1:${port}/`, static: `http://127.0.0.1:${port}/static` };
}

/** Соединение снаружи (за прокси): рукопожатие по ключу устройства. */
class Peer {
  readonly frames: Frame[] = [];
  private n = 0;
  private constructor(readonly ws: WebSocket) { ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Frame)); }
  static open(url: string, headers: Record<string, string> = {}): Promise<Peer> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers, handshakeTimeout: 3000 });
      ws.once('open', () => resolve(new Peer(ws)));
      ws.once('error', reject);
    });
  }
  async cmd(frame: Frame): Promise<Frame> {
    const id = `c${++this.n}`;
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: 1, id, ...frame }));
    await until(`ответ на ${String(frame['type'])}`, () => this.frames.slice(from).some((f) => f['id'] === id && 'ok' in f));
    return this.frames.slice(from).find((f) => f['id'] === id)!;
  }
  async authHello(keys: CryptoKeyPair, device: string): Promise<Frame> {
    await until('вызов рукопожатия', () => this.of('event:auth.challenge').length > 0);
    const nonce = String(this.of('event:auth.challenge')[0]!['nonce']);
    const sig = await signDeviceNonce(keys.privateKey, nonce);
    return this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device, nonce, alg: 'ES256', sig } });
  }
  of(type: string): Frame[] { return this.frames.filter((f) => f['type'] === type); }
  close(): void { this.ws.close(); }
}
async function device(registry: DeviceRegistry, rights: DeviceInfo['rights'], name = 'Телефон'): Promise<{ keys: CryptoKeyPair; id: string }> {
  const keys = await generateDeviceKey();
  const pubkey = await exportDeviceKey(keys.publicKey);
  const id = await deviceFingerprint(pubkey);
  expect(registry.add({ id, name, platform: 'iOS · Safari', rights, pubkey }), 'реестр полон').not.toBeNull();
  return { keys, id };
}
const DEVICE_RIGHTS_WITHOUT = (right: DeviceInfo['rights'][number]): DeviceInfo['rights'] => (['read', 'write', 'perm', 'admin'] as const).filter((x) => x !== right);

// живой Chromium: пакет дистрибутива, Google Chrome, Edge; snap-Chromium без пользовательской сессии не стартует — пропуск
const real = findChromium();
const realUsable = real !== null && !(isSnapChromium(real) && !snapScope(real)) && process.env['PERIMETER_SKIP_REAL_BROWSER'] !== '1';
const xvfb = process.platform === 'linux' ? findInPath('Xvfb') : null;
/** Менеджер с настоящим Chromium: Linux с Xvfb — с окном на виртуальном экране (как служба), иначе headless; простой без зрителей короткий. */
const realLauncher = (): RemoteBrowserManager => new RemoteBrowserManager({ launcher: chromiumLauncher(real, { display: xvfb ? 'xvfb' : 'headless' }), idleMs: 400 });

// на windows-раннере «Chromium» — это Edge: страницу локальной заглушки не открыл (url остался about:blank) — среда, не продукт;
// протокол покрыт фейковым CDP, настоящий браузер на Windows проверяется руками
const winCi = process.platform === 'win32' && !!process.env['GITHUB_ACTIONS'];
describe.skipIf(!realUsable || winCi)(`настоящий Chromium${xvfb ? ' под Xvfb' : ' (headless)'} в хосте: канал панелей через настоящий хаб`, () => {
  it('rb.open about:blank → кадры только открывшему (seq 0, без sessionId, вне журнала); rb в возможностях hello; state; чужой rbId и javascript: — отказы', async () => {
    const r = await rig({ rbrowser: realLauncher() });
    const hub = await hubFor(r);
    const a = await client(hub);
    expect((await features(a)).filter((x) => ['panels', 'rb', 'session.transfer'].includes(x)).sort()).toEqual(['panels', 'rb', 'session.transfer']);
    const b = await client(hub);
    const rbId = await open(a);
    // хост получил id соединения клиента — подписчика
    expect(r.seen.cmds.at(-1)).toEqual({ type: 'cmd:rb.open', client: expect.stringMatching(/^c\d+$/) });
    await until('первый кадр', () => frames(a, rbId).length > 0, 20_000);
    for (const f of rb(a, 'event:rb.frame', rbId).concat(rb(a, 'event:rb.state', rbId))) { expect(f['seq']).toBe(0); expect(f['sessionId']).toBeUndefined(); EventSchema.parse(f); }
    expect(frames(a, rbId)[0]).toMatchObject({ type: 'event:rb.frame', rbId, width: 640, height: 480 });
    expect(String(frames(a, rbId)[0]!['data']).length).toBeGreaterThan(100); // JPEG base64
    expect(await a.cmd({ type: 'cmd:rb.list' })).toMatchObject({ ok: true, data: { browsers: [{ rbId, url: 'about:blank', width: 640, height: 480 }] } });
    await sleep(200);
    expect(b.of('event:rb.frame')).toEqual([]); // второму — ничего: не прикреплялся
    expect(a.of('event:feed.item').some((f) => JSON.stringify(f).includes('rb.frame'))).toBe(false);
    expect(await a.cmd({ type: 'cmd:rb.navigate', rbId: 'нет-такого', url: 'http://127.0.0.1/' })).toMatchObject({ ok: false, code: 'RB_NOT_FOUND' });
    expect(await a.cmd({ type: 'cmd:rb.attach', rbId: 'нет-такого' })).toMatchObject({ ok: false, code: 'RB_NOT_FOUND' });
    // javascript: — отказ (браузер на сервере, не песочница чужих схем)
    expect(await a.cmd({ type: 'cmd:rb.navigate', rbId, url: 'javascript:alert(1)' })).toMatchObject({ ok: false, code: 'RB_BAD_URL' });
    expect((await a.cmd({ type: 'cmd:rb.close', rbId })).ok).toBe(true);
    await until('rb.exit', () => exited(a, rbId) !== undefined, 10_000);
    expect(exited(a, rbId)).toMatchObject({ seq: 0, rbId });
  });

  it('navigate → кадр изменился и state с адресом; input: клик по центру нажимает кнопку, поле и печать доходят (адрес страницы меняется); resize → кадр 800×600', async () => {
    const { stub, static: s2 } = await stand();
    const r = await rig({ rbrowser: realLauncher() });
    const hub = await hubFor(r);
    const a = await client(hub);
    const rbId = await open(a, { url: s2 });
    await until('первый кадр страницы два', () => frames(a, rbId).length > 0, 20_000);
    await until('state: страница два', () => stateUrl(a, rbId) === s2, 10_000);
    const before = String(frames(a, rbId).at(-1)!['data']);
    await sleep(500);
    const still = frames(a, rbId).length;
    expect(still).toBeLessThanOrEqual(3); // статичная страница — новых кадров нет
    // navigate на заглушку: state с адресом, кадр другой (цвет фона), размер тот же
    expect((await a.cmd({ type: 'cmd:rb.navigate', rbId, url: stub })).ok).toBe(true);
    await until('state: заглушка', () => stateUrl(a, rbId) === stub, 10_000);
    await until('новый кадр заглушки', () => frames(a, rbId).at(-1)!['data'] !== before, 10_000);
    expect(frames(a, rbId).at(-1)).toMatchObject({ width: 640, height: 480, rbId });
    // клик по центру кадра (320, 240) — кнопка: страница меняет текст и адрес (#button) — state это несёт
    expect((await a.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'mouse', type: 'down', x: 320, y: 240, button: 'left', clickCount: 1 } })).ok).toBe(true);
    expect((await a.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'mouse', type: 'up', x: 320, y: 240, button: 'left', clickCount: 1 } })).ok).toBe(true);
    await until('кнопка нажата (#button)', () => stateUrl(a, rbId)?.endsWith('#button') === true, 10_000);
    // клик по полю (320, 105) и печать: страница пишет адрес #field:привет (Input.insertText дошёл)
    await a.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'mouse', type: 'down', x: 320, y: 105, button: 'left', clickCount: 1 } });
    await a.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'mouse', type: 'up', x: 320, y: 105, button: 'left', clickCount: 1 } });
    expect((await a.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'text', text: 'привет' } })).ok).toBe(true);
    await until('в поле напечатано (#field:привет)', () => stateUrl(a, rbId)?.endsWith('#field:%D0%BF%D1%80%D0%B8%D0%B2%D0%B5%D1%82') === true || stateUrl(a, rbId)?.endsWith('#field:привет') === true, 10_000);
    // resize → следующий кадр 800×600, список — новый размер
    expect((await a.cmd({ type: 'cmd:rb.resize', rbId, width: 800, height: 600 })).ok).toBe(true);
    await until('кадр 800×600', () => frames(a, rbId).at(-1)!['width'] === 800 && frames(a, rbId).at(-1)!['height'] === 600, 10_000);
    expect((data(await a.cmd({ type: 'cmd:rb.list' }))['browsers'] as Array<{ width: number; height: number }>)[0]).toMatchObject({ width: 800, height: 600 });
    expect((await a.cmd({ type: 'cmd:rb.close', rbId })).ok).toBe(true);
    await until('rb.exit', () => exited(a, rbId) !== undefined, 10_000);
  });

  it('кадры по подтверждению: без ack в пути не больше одного кадра; ack → следующий; attach второго с ackFrames — последний кадр сразу, каждому своё', async () => {
    const { stub } = await stand();
    const r = await rig({ rbrowser: realLauncher() });
    const hub = await hubFor(r);
    const a = await client(hub);
    const rbId = await open(a, { url: stub, ackFrames: true });
    await until('первый кадр', () => frames(a, rbId).length === 1, 20_000);
    // страница анимируется (счётчик каждые 100 мс), но кадр не показан — браузер не рисует следующий
    await sleep(1500);
    expect(frames(a, rbId)).toHaveLength(1);
    expect((await a.cmd({ type: 'cmd:rb.ack', rbId })).ok).toBe(true);
    await until('второй кадр после ack', () => frames(a, rbId).length === 2, 10_000);
    await sleep(600);
    expect(frames(a, rbId)).toHaveLength(2); // снова ждёт подтверждения
    // второй клиент attach (с подтверждениями): последний кадр сразу, state; дальше — каждому по своему подтверждению
    const b = await client(hub);
    const att = await b.cmd({ type: 'cmd:rb.attach', rbId, ackFrames: true });
    expect(att['ok'], JSON.stringify(att)).toBe(true);
    expect(data(att)).toMatchObject({ rbId, url: stub });
    await until('последний кадр — второму сразу', () => frames(b, rbId).length === 1, 10_000);
    expect(frames(b, rbId)[0]!['data']).toBe(frames(a, rbId).at(-1)!['data']);
    expect(rb(b, 'event:rb.state', rbId).length).toBeGreaterThan(0);
    await a.cmd({ type: 'cmd:rb.ack', rbId });
    await until('третий кадр A', () => frames(a, rbId).length === 3, 10_000);
    await sleep(300);
    expect(frames(b, rbId)).toHaveLength(1); // B не подтверждал — свой следующий кадр не получил
    await b.cmd({ type: 'cmd:rb.ack', rbId });
    await until('второй кадр B', () => frames(b, rbId).length === 2, 10_000);
    await a.cmd({ type: 'cmd:rb.close', rbId });
    await until('exit обоим', () => exited(a, rbId) !== undefined && exited(b, rbId) !== undefined, 10_000);
  });

  itLinux('close → event:rb.exit, Chromium и Xvfb умерли, временный профиль убран (последняя вкладка гасит браузер); rb.list пуст; после — RB_NOT_FOUND', async () => {
    const r = await rig({ rbrowser: realLauncher() });
    const hub = await hubFor(r);
    const a = await client(hub);
    const rbId = await open(a);
    await until('первый кадр', () => frames(a, rbId).length > 0, 20_000);
    const chrome = childrenWith('--remote-debugging-port=');
    const screens = childrenWith('Xvfb');
    const profile = ownProfiles()[0];
    expect(chrome.length).toBeGreaterThan(0);
    if (xvfb) expect(screens).toHaveLength(1);
    expect(basename(profile!)).toMatch(/^cc-rb-/); // имя профиля — без пути: разделители зависят от системы
    expect(ownProfiles()).toEqual([profile]);
    expect((await a.cmd({ type: 'cmd:rb.close', rbId })).ok).toBe(true);
    await until('rb.exit', () => exited(a, rbId) !== undefined, 10_000);
    expect(exited(a, rbId)).toMatchObject({ seq: 0, rbId });
    expect(data(await a.cmd({ type: 'cmd:rb.list' }))).toEqual({ browsers: [] });
    await until('Chromium умер', () => chrome.every((p) => !alive(p)), 10_000);
    if (xvfb) await until('Xvfb умер', () => screens.every((p) => !alive(p)), 10_000);
    await until('временный профиль убран', () => !existsSync(profile!), 10_000);
    expect(await a.cmd({ type: 'cmd:rb.attach', rbId })).toMatchObject({ ok: false, code: 'RB_NOT_FOUND' });
    expect(await a.cmd({ type: 'cmd:rb.input', rbId, input: { kind: 'text', text: 'x' } })).toMatchObject({ ok: false, code: 'RB_NOT_FOUND' });
  });

  it('два клиента: attach второму — последний кадр и state; клиент ушёл → hub.detach → хост отписал его, второй продолжает получать; без зрителей — по простою', async () => {
    const { stub } = await stand();
    const r = await rig({ rbrowser: realLauncher() });
    const hub = await hubFor(r);
    const a = await client(hub);
    const b = await client(hub);
    const rbId = await open(a, { url: stub });
    await until('первый кадр A', () => frames(a, rbId).length > 0, 20_000);
    expect(frames(b, rbId)).toEqual([]);
    const aId = r.seen.cmds.at(-1)!.client!; // A: cmd:rb.open
    const att = await b.cmd({ type: 'cmd:rb.attach', rbId });
    expect(att['ok'], JSON.stringify(att)).toBe(true);
    expect(data(att)).toMatchObject({ rbId, url: stub });
    await until('последний кадр — B', () => frames(b, rbId).length > 0, 10_000);
    const bId = r.seen.cmds.at(-1)!.client!; // B: cmd:rb.attach
    expect(aId).not.toBe(bId);
    const nb = frames(b, rbId).length;
    // A уходит: хаб шлёт detach — хост отписывает sink A; B продолжает получать кадры анимированной страницы
    a.close();
    await until('hub.detach дошёл до хоста', () => r.seen.detached.includes(aId));
    await until('B получает кадры дальше', () => frames(b, rbId).length > nb + 2, 15_000);
    expect(exited(b, rbId)).toBeUndefined(); // браузер жив — подписчик есть
    // B тоже ушёл: браузер без подписчиков гасится по простою (400 мс) — list от третьего пуст
    b.close();
    await until('detach B', () => r.seen.detached.includes(bId));
    const d = await client(hub);
    await until('браузер без подписчиков погашен по простою', async () => (data(await d.cmd({ type: 'cmd:rb.list' }))['browsers'] as unknown[]).length === 0, 10_000);
    expect(r.seen.detached).toEqual(expect.arrayContaining([aId, bId]));
  });

  it('уровень 1 (старое окно): rb.open → кадры, attach, navigate, close → exit — формой беты', async () => {
    const { static: s2 } = await stand();
    const r = await rig({ rbrowser: realLauncher() });
    const hub = await hubFor(r);
    const old = await client(hub, 1);
    const rbId = await open(old, { url: s2, width: 800, height: 600 });
    await until('кадр уровня 1', () => frames(old, rbId).length > 0, 20_000);
    for (const f of old.of('event:rb.frame').concat(old.of('event:rb.state'))) EventSchema.parse(f);
    expect(frames(old, rbId)[0]).toMatchObject({ seq: 0, width: 800, height: 600 });
    const att = await old.cmd({ type: 'cmd:rb.attach', rbId });
    expect(att['ok']).toBe(true);
    expect(data(att)).toMatchObject({ rbId, url: s2 });
    expect((await old.cmd({ type: 'cmd:rb.navigate', rbId, action: 'reload' })).ok).toBe(true);
    expect((await old.cmd({ type: 'cmd:rb.close', rbId })).ok).toBe(true);
    await until('exit у уровня 1', () => exited(old, rbId) !== undefined, 10_000);
    expect(old.of('event:rb.exit')[0]).toMatchObject({ seq: 0, rbId });
  });

  itLinux('остановка хоста гасит браузер и Xvfb (stopAll ждёт выхода), временный профиль убран', async () => {
    const r = await rig({ rbrowser: realLauncher() });
    const hub = await hubFor(r);
    const a = await client(hub);
    const rbId = await open(a);
    await until('первый кадр', () => frames(a, rbId).length > 0, 20_000);
    const chrome = childrenWith('--remote-debugging-port=');
    const screens = childrenWith('Xvfb');
    const profile = ownProfiles()[0];
    expect(chrome.length).toBeGreaterThan(0);
    expect(basename(profile!)).toMatch(/^cc-rb-/);
    await r.host.close();
    expect(chrome.every((p) => !alive(p))).toBe(true);
    expect(screens.every((p) => !alive(p))).toBe(true);
    await until('профиль убран', () => !existsSync(profile!), 5000);
    expect(rbId).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('хост без браузера: rb не объявлен, команды → RB_UNAVAILABLE', () => {
  it('launcher без Chromium («не найден»), rbAvailable → false: в hello нет rb; rb.open → RB_UNAVAILABLE, rb.list пуст', async () => {
    const r = await rig({ rbrowser: new RemoteBrowserManager({ launcher: chromiumLauncher(null), idleMs: 0 }), rbAvailable: () => false });
    const hub = await hubFor(r);
    const a = await client(hub);
    const feats = await features(a);
    expect(feats).toContain('panels');
    expect(feats).not.toContain('rb');
    expect(await a.cmd({ type: 'cmd:rb.open', width: 640, height: 480 })).toMatchObject({ ok: false, code: 'RB_UNAVAILABLE', message: expect.stringContaining('не найден') });
    expect(await a.cmd({ type: 'cmd:rb.list' })).toMatchObject({ ok: true, data: { browsers: [] } });
    expect(r.driver.features).not.toContain('rb');
  });

  it('менеджера нет вовсе (хост без опции rbrowser): features без rb, rb.open → RB_UNAVAILABLE', async () => {
    const r = await rig();
    expect(r.driver.features).toEqual(['session.transfer', 'panels', 'server.settings', 'delegate', 'keys']); // delegate — делегирование включено (ЭП-2); server.settings — хост исполняет (22.12); keys — ключи пользователя службы (ЭП-7, Н3)
    expect(await r.driver.command('', { type: 'cmd:rb.open', width: 640, height: 480 }, { client: 'c1' })).toMatchObject({ ok: false, code: 'RB_UNAVAILABLE' });
    expect(await r.driver.command('', { type: 'cmd:rb.input', rbId: 'x', input: { kind: 'text', text: 'x' } }, { client: 'c1' })).toMatchObject({ ok: false, code: 'RB_UNAVAILABLE' });
  });
});

describe('фейковый CDP: оборона, лимит, надёжный кадр, отписка до ответа open', () => {
  it('cmd:rb.* без client → BAD_REQUEST; RB_LIMIT при max 1; кадр по подтверждению ждёт cmd:rb.ack (screencastFrameAck браузеру — после него)', async () => {
    const cdp = await fakeCdp();
    cleanups.push(cdp.close);
    const r = await rig({ rbrowser: new RemoteBrowserManager({ launcher: cdp.launcher, idleMs: 0, max: 1 }), rbAvailable: () => true });
    const hub = await hubFor(r);
    const a = await client(hub);
    expect(await features(a)).toContain('rb'); // браузер «найден» (rbAvailable) — возможность объявлена
    expect(await r.driver.command('', { type: 'cmd:rb.open', width: 640, height: 480 })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    expect(await r.driver.command('', { type: 'cmd:rb.input', rbId: 'x', input: { kind: 'text', text: 'x' } })).toMatchObject({ ok: false, code: 'BAD_REQUEST' });
    const rbId = await open(a, { url: 'example.com', ackFrames: true });
    expect(await a.cmd({ type: 'cmd:rb.open', width: 640, height: 480 })).toMatchObject({ ok: false, code: 'RB_LIMIT' });
    const metrics = cdp.calls.find((c) => c.method === 'Emulation.setDeviceMetricsOverride')!;
    const acked = (n: number): boolean => cdp.calls.some((c) => c.method === 'Page.screencastFrameAck' && c.params['sessionId'] === n);
    cdp.frame(metrics.sessionId!, 1);
    await until('кадр A', () => frames(a, rbId).length === 1, 5000);
    await sleep(100);
    expect(acked(1)).toBe(false); // зритель ещё не показал кадр — браузер не рисует следующий
    expect((await a.cmd({ type: 'cmd:rb.ack', rbId })).ok).toBe(true);
    await until('screencastFrameAck после cmd:rb.ack', () => acked(1), 5000);
    cdp.frame(metrics.sessionId!, 2);
    await until('второй кадр', () => frames(a, rbId).length === 2, 5000);
    expect(data(await a.cmd({ type: 'cmd:rb.list' }))).toMatchObject({ browsers: [{ rbId, width: 640, height: 480 }] });
  });

  it('клиент ушёл сразу после open: hub.detach → хост отписал его; браузер без зрителей гасится по простою', async () => {
    const cdp = await fakeCdp();
    cleanups.push(cdp.close);
    const r = await rig({ rbrowser: new RemoteBrowserManager({ launcher: cdp.launcher, idleMs: 200 }), rbAvailable: () => true });
    const hub = await hubFor(r);
    const a = await client(hub);
    const rbId = await open(a);
    const aId = r.seen.cmds.at(-1)!.client!;
    a.close();
    await until('detach дошёл', () => r.seen.detached.includes(aId));
    const b = await client(hub);
    expect(data(await b.cmd({ type: 'cmd:rb.list' }))).toMatchObject({ browsers: [expect.objectContaining({ rbId })] }); // ещё жив (простой не истёк)
    await until('гасится по простою', async () => (data(await b.cmd({ type: 'cmd:rb.list' }))['browsers'] as unknown[]).length === 0, 5000);
    expect(await b.cmd({ type: 'cmd:rb.attach', rbId })).toMatchObject({ ok: false, code: 'RB_NOT_FOUND' });
  });
});

describe('права: rb.* — admin по таблице протокола', () => {
  it('устройство без admin → UNAUTHORIZED {right, command}, до хоста не дошло; с admin — браузер по ключу: open, кадр, close → exit', async () => {
    const cdp = await fakeCdp();
    cleanups.push(cdp.close);
    const devices = new DeviceRegistry(new MemoryDeviceStore());
    await devices.load();
    const r = await rig({ rbrowser: new RemoteBrowserManager({ launcher: cdp.launcher, idleMs: 0 }), rbAvailable: () => true });
    const hub = await hubFor(r, { devices });
    const need = rightFor('cmd:rb.open');
    expect(need).toBe('admin');
    for (const t of ['cmd:rb.open', 'cmd:rb.list', 'cmd:rb.attach', 'cmd:rb.ack', 'cmd:rb.navigate', 'cmd:rb.input', 'cmd:rb.resize', 'cmd:rb.close']) expect(rightFor(t), t).toBe('admin');
    const reader = await device(devices, DEVICE_RIGHTS_WITHOUT(need!), 'Телефон');
    const phone = await Peer.open(hub.server.url, VIA);
    cleanups.push(async () => { phone.close(); });
    expect((await phone.authHello(reader.keys, reader.id)).ok).toBe(true);
    const before = r.seen.cmds.length;
    for (const f of [{ type: 'cmd:rb.open', width: 640, height: 480 }, { type: 'cmd:rb.list' }]) {
      expect(await phone.cmd(f), JSON.stringify(f)).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: need, command: f.type } });
    }
    expect(r.seen.cmds.length).toBe(before);
    const admin = await device(devices, ['read', 'write', 'perm', 'admin'], 'Пульт владельца');
    const owner = await Peer.open(hub.server.url, VIA);
    cleanups.push(async () => { owner.close(); });
    expect((await owner.authHello(admin.keys, admin.id)).ok).toBe(true);
    const o = await owner.cmd({ type: 'cmd:rb.open', width: 640, height: 480, ackFrames: true });
    expect(o['ok'], JSON.stringify(o)).toBe(true);
    const rbId = String(data(o)['rbId']);
    const metrics = cdp.calls.find((c) => c.method === 'Emulation.setDeviceMetricsOverride')!;
    cdp.frame(metrics.sessionId!, 1);
    await until('кадр по ключу', () => owner.of('event:rb.frame').some((f) => f['rbId'] === rbId), 5000);
    expect((await owner.cmd({ type: 'cmd:rb.close', rbId })).ok).toBe(true);
    await until('exit по ключу', () => owner.of('event:rb.exit').some((f) => f['rbId'] === rbId), 5000);
  });
});
