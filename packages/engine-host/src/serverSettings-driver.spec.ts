// «Сколько живут сессии» в хосте v2 (22.12) — на настоящих сокетах (хост + хаб + клиенты уровней 2 и 1) с подставной фабрикой
// движка (testkit.ts): cmd:server.settings / .set — маршруты драйвера обоим уровням, форма { settings } (idleTimeoutMs + warm*);
// файл data/server.json (0600, { idleMs, warmIdleMs, warmMinFreeMb, warmHeavyMb }) — умолчания из env, файл важнее, переживает
// рестарт хоста; правка применяется сразу: таймеры простоя спокойных сессий пересчитываются (перестоявшая гасится, сообщение
// будит), теплота — следующей проверкой памяти (N на ходу); hello уровня 1 и ack уровня 2 несут settings, хост объявляет
// возможность server.settings, смена шлётся записью host.settings (новое рукопожатие видит свежее); чтение — право read,
// правка — admin (устройству с read — UNAUTHORIZED, соединение живёт).
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it as itRaw } from 'vitest';
import { expectMode } from '../../../test/fs.js';
import { ENVELOPE_VERSION, deviceFingerprint, exportDeviceKey, generateDeviceKey, signDeviceNonce } from '@perimeter/protocol';
import { startHub, DeviceRegistry, MemoryDeviceStore, type HubWithHost } from '@perimeter/hub';
import { HostServerSettingsStore, startEngineHost, type EngineHost, type SessionDriver, type SessionDriverOptions } from './index.js';
import { echo, fakeQuery, newIo, TestClient, until, type FakeIo } from './testkit.js';

const it = (name: string, fn: () => Promise<void>) => itRaw(name, fn, 25_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { for (const c of cleanups.splice(0).reverse()) await c(); });

interface Rig {
  dir: string; token: string; url: string; host: EngineHost; driver: SessionDriver;
  cfg: string; proj: string;
  file: string;
  made: FakeIo[];
  /** свободная память, которую «видит» теплота (тест крутит) */
  mem: { free: number };
  driverOpts: SessionDriverOptions;
  log: string[];
}

async function rig(o: { file?: boolean; idleMs?: number; warmIdleMs?: number; minFreeMb?: number; heavyMb?: number } = {}): Promise<Rig> {
  const dir = mkdtempSync(join(tmpdir(), 'engine-settings-'));
  const token = randomBytes(8).toString('hex');
  const cfg = join(dir, 'claude');
  const proj = join(dir, 'proj');
  const mem = { free: 10 * 1024 * 1024 * 1024 };
  const made: FakeIo[] = [];
  const log: string[] = [];
  const file = o.file === false ? undefined : join(dir, 'server.json');
  const r = { dir, token, cfg, proj, made, mem, log, file: file ?? '', url: '', host: null as unknown as EngineHost, driver: null as unknown as SessionDriver, driverOpts: {} as SessionDriverOptions };
  r.driverOpts = {
    factory: () => { const io = newIo(); made.push(io); return fakeQuery(io, (x) => echo(x, { nativeId: randomUUID() })); },
    serverSettings: new HostServerSettingsStore(file, { idleMs: o.idleMs ?? 0, warmIdleMs: o.warmIdleMs ?? 600_000, warmMinFreeMb: o.minFreeMb ?? 300, warmHeavyMb: o.heavyMb ?? 0 }, (l) => log.push(l)),
    // памяти «хватает», пока тест не скажет иначе; вес неизвестен (годится любым); проверка — часто, чтобы не ждать
    warmth: { freeMem: () => mem.free, weightOf: () => undefined, checkMs: 25 },
    claudeConfigDir: () => cfg,
    log: (l) => log.push(l),
  };
  const started = await startEngineHost({ port: 0, token, driver: r.driverOpts, log: (l) => log.push(l) });
  Object.assign(r, started);
  cleanups.push(async () => { try { await started.host.close(); } catch { /* уже */ } rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); });
  return r;
}

async function hubFor(r: Rig, o: { devices?: DeviceRegistry; publicOrigin?: string } = {}): Promise<HubWithHost> {
  const started = await startHub({ port: 0, feedsDir: join(r.dir, 'feeds'), version: '0.0.0-test', engine: { url: r.url, token: r.token }, ...(o.devices ? { devices: o.devices } : {}), ...(o.publicOrigin ? { publicOrigin: o.publicOrigin } : {}) });
  cleanups.push(async () => { try { await started.server.close(); } catch { /* уже */ } });
  await until('канал хаб→хост', () => started.link.connected);
  return started;
}

/** Уровень 2 (пульт) или 1 (старое окно: hello без proto). */
async function client(hub: HubWithHost, level: 1 | 2 = 2): Promise<TestClient> {
  const c = await TestClient.open(hub.server.url);
  const hello = await c.cmd({ type: 'cmd:hello', lastSeq: {}, ...(level === 2 ? { proto: 2 } : {}) });
  expect(hello['ok'], JSON.stringify(hello)).toBe(true);
  cleanups.push(async () => { c.close(); });
  return c;
}

async function newSession(r: Rig, c: TestClient): Promise<string> {
  const reply = await c.cmd({ type: 'cmd:session.new', cwd: r.proj, model: 'claude-fake' });
  expect(reply['ok'], JSON.stringify(reply)).toBe(true);
  return String((reply['data'] as { sessionId: string }).sessionId);
}
/** Ход закончился — сессия idle с claudeSessionId. */
async function withHistory(hub: HubWithHost, r: Rig, c: TestClient, sid: string): Promise<void> {
  const sent = await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'привет' });
  expect(sent['ok'], JSON.stringify(sent)).toBe(true);
  await until('ход кончился', () => hub.registry.summary(sid)?.state === 'idle' && r.driver.seeds().find((x) => x.id === sid)?.claudeSessionId !== undefined);
}
const data = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] ?? {}) as Record<string, unknown>;
const settingsOf = (f: Record<string, unknown>): Record<string, number> => (data(f)['settings'] ?? {}) as Record<string, number>;

describe('«Сколько живут сессии»: cmd:server.settings в хосте — уровни 2 и 1', () => {
  it('get: умолчания из env службы; set: переданные поля, остальные как были; файл server.json (0600) словами host-main; обоим уровням', async () => {
    const r = await rig({ idleMs: 15 * 60_000, warmIdleMs: 600_000, minFreeMb: 300, heavyMb: 0 });
    const hub = await hubFor(r);
    const two = await client(hub, 2);
    const one = await client(hub, 1);
    expect(existsSync(r.file)).toBe(false); // до первой правки файла нет — умолчания из env
    const g2 = await two.cmd({ type: 'cmd:server.settings' });
    expect(g2['ok'], JSON.stringify(g2)).toBe(true);
    expect(data(g2)).toEqual({ settings: { idleTimeoutMs: 900_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 } });
    const g1 = await one.cmd({ type: 'cmd:server.settings' });
    expect(data(g1)).toEqual({ settings: { idleTimeoutMs: 900_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 } });
    // правка: простой → никогда (0), N → 5 мин; порог и M как были; ack — новые; уровень 1 видит то же
    const s = await two.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 0, warmIdleMs: 300_000 });
    expect(s['ok'], JSON.stringify(s)).toBe(true);
    expect(settingsOf(s)).toEqual({ idleTimeoutMs: 0, warmIdleMs: 300_000, warmMinFreeMb: 300, warmHeavyMb: 0 });
    expect(settingsOf(await one.cmd({ type: 'cmd:server.settings.set', warmHeavyMb: 500 }))).toEqual({ idleTimeoutMs: 0, warmIdleMs: 300_000, warmMinFreeMb: 300, warmHeavyMb: 500 });
    expect(existsSync(r.file)).toBe(true);
    expectMode(r.file, 0o600);
    expect(JSON.parse(readFileSync(r.file, 'utf8'))).toEqual({ idleMs: 0, warmIdleMs: 300_000, warmMinFreeMb: 300, warmHeavyMb: 500 });
    // пустая правка ничего не меняет
    expect(settingsOf(await two.cmd({ type: 'cmd:server.settings.set' }))).toEqual({ idleTimeoutMs: 0, warmIdleMs: 300_000, warmMinFreeMb: 300, warmHeavyMb: 500 });
    expect(r.log.some((l) => l.includes('[settings] sessions: stop idle process after никогда'))).toBe(true);
    expect(JSON.parse(readFileSync(r.file, 'utf8'))).toEqual({ idleMs: 0, warmIdleMs: 300_000, warmMinFreeMb: 300, warmHeavyMb: 500 });
  });

  it('диапазон: вне границ — SCHEMA словами (кадр уровня 2 схему уже отвергла бы; здесь — прямой вызов драйвера)', async () => {
    const r = await rig();
    for (const [patch, word] of [
      [{ idleTimeoutMs: 86_400_001 }, 'idleTimeoutMs'], [{ idleTimeoutMs: -1 }, 'idleTimeoutMs'], [{ idleTimeoutMs: 1.5 }, 'idleTimeoutMs'],
      [{ warmMinFreeMb: -5 }, 'warmMinFreeMb'], [{ warmHeavyMb: 1024 * 1024 + 1 }, 'warmHeavyMb'], [{ warmIdleMs: '5' }, 'warmIdleMs'],
    ] as Array<[Record<string, unknown>, string]>) {
      expect(await r.driver.command('', { type: 'cmd:server.settings.set', ...patch }), JSON.stringify(patch)).toMatchObject({ ok: false, code: 'SCHEMA', message: expect.stringContaining(word) });
    }
    expect(await r.driver.command('', { type: 'cmd:server.settings.set', idleTimeoutMs: 86_400_000 })).toMatchObject({ ok: true });
    expect(await r.driver.command('', { type: 'cmd:server.settings.set', idleTimeoutMs: 0 })).toMatchObject({ ok: true, data: { settings: { idleTimeoutMs: 0 } } });
  });

  it('hello: уровень 1 — settings в event:hello и возможность server.settings в ack; уровень 2 — settings и возможность в ack; после правки новое рукопожатие видит свежее (host.settings)', async () => {
    const r = await rig({ idleMs: 15 * 60_000 });
    const hub = await hubFor(r);
    const one = await client(hub, 1);
    expect((one.of('event:hello')[0]!['settings'] as unknown)).toEqual({ idleTimeoutMs: 900_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 });
    expect(((await one.cmd({ type: 'cmd:hello', lastSeq: {} }))['data'] as { features: string[] }).features).toEqual(expect.arrayContaining(['ping', 'server.settings', 'panels', 'session.transfer']));
    const two = await client(hub, 2);
    const ack2 = (await two.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }))['data'] as { features: string[]; settings: unknown };
    expect(ack2.features).toContain('server.settings');
    expect(ack2.settings).toEqual({ idleTimeoutMs: 900_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 });
    expect(two.of('event:hello')[0]!['settings']).toBeUndefined(); // уровень 2 — без списков, настройки в ack
    // правка с одного клиента → запись host.settings → хаб помнит: свежее рукопожатие (без переподключения хоста) видит новые
    await two.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 120_000, warmHeavyMb: 256 });
    const three = await client(hub, 2);
    expect(((await three.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }))['data'] as { settings: unknown }).settings).toEqual({ idleTimeoutMs: 120_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 256 });
    const old2 = await client(hub, 1);
    expect(old2.of('event:hello')[0]!['settings']).toEqual({ idleTimeoutMs: 120_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 256 });
  });

  it('переживает рестарт хоста: файл важнее умолчаний нового процесса; хаб переподключается — hello отдаёт файл', async () => {
    const r = await rig({ idleMs: 15 * 60_000 });
    const hub = await hubFor(r);
    const two = await client(hub, 2);
    await two.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 2 * 60 * 60_000, warmIdleMs: 60_000, warmMinFreeMb: 500, warmHeavyMb: 128 });
    await r.host.close();
    await until('хаб увидел обрыв канала (настройки и пул хоста в hello больше нет)', () => !hub.link.connected && hub.server.hub.settings === undefined);
    // новый хост: умолчание из env другое (0 / 10 мин / 300 / 0) — но файл важнее; тот же порт — хаб переподключается сам
    const restarted = await startEngineHost({ port: Number(new URL(r.url).port), token: r.token, driver: { ...r.driverOpts, factory: () => fakeQuery(newIo(), (x) => echo(x)) } });
    cleanups.push(async () => { try { await restarted.host.close(); } catch { /* уже */ } });
    await until('хаб переподключился к новому хосту', () => hub.link.connected);
    await until('канал нового хоста представился', () => hub.server.hub.settings?.idleTimeoutMs === 7_200_000, 10_000);
    expect(restarted.driver.serverSettings).toEqual({ idleTimeoutMs: 7_200_000, warmIdleMs: 60_000, warmMinFreeMb: 500, warmHeavyMb: 128 });
    const fresh = await client(hub, 2);
    expect(((await fresh.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2 }))['data'] as { settings: unknown }).settings).toEqual({ idleTimeoutMs: 7_200_000, warmIdleMs: 60_000, warmMinFreeMb: 500, warmHeavyMb: 128 });
    expect(settingsOf(await fresh.cmd({ type: 'cmd:server.settings' }))).toEqual({ idleTimeoutMs: 7_200_000, warmIdleMs: 60_000, warmMinFreeMb: 500, warmHeavyMb: 128 });
    // в памяти хранилище без файла (стенд, тесты): просто в памяти, файла нет
    const mem = await rig({ file: false, idleMs: 1000 });
    expect(settingsOf(await mem.driver.command('', { type: 'cmd:server.settings.set', idleTimeoutMs: 2000 }))).toMatchObject({ idleTimeoutMs: 2000 });
    expect(existsSync(join(mem.dir, 'server.json'))).toBe(false);
  });

  it('применяется сразу к таймерам простоя: спокойная сессия гасится новым коротким пределом (без полного срока), сообщение будит; 0 — никогда', async () => {
    const r = await rig({ idleMs: 60 * 60_000 });
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const sid = await newSession(r, c);
    await until('сессия готова (idle)', () => hub.registry.summary(sid)?.state === 'idle');
    const since = Date.now();
    await new Promise((res) => setTimeout(res, 120));
    const tSet = Date.now();
    const s = await c.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 400 });
    expect(s['ok'], JSON.stringify(s)).toBe(true);
    await until('гашена', () => hub.registry.summary(sid)?.state === 'dead', 3000);
    const deadAt = Date.now();
    // срок идёт с момента, как сессия успокоилась (since), а не с моментa правки (tSet): осталось ~280 мс, не 400
    expect(deadAt - tSet).toBeLessThan(370);
    expect(deadAt - since).toBeGreaterThanOrEqual(380);
    expect(r.made[0]!.closed).toBe(1);
    // сообщение будит — respawn (resumeFactory нет: той же фабрикой), с тем же пределом
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'проснись' });
    await until('возродилась и готова', () => hub.registry.summary(sid)?.state === 'idle' && r.made.length === 2);
    // никогда: 0 — таймеры сняты
    await c.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 0 });
    await new Promise((res) => setTimeout(res, 600));
    expect(hub.registry.summary(sid)?.state).toBe('idle');
    expect(r.made[1]!.closed).toBe(0);
    // удлинили после короткого: перестоявшая с новым коротким гасится сразу; удлинение ждёт
    await c.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 300 });
    await until('гашена коротким пределом', () => hub.registry.summary(sid)?.state === 'dead', 3000);
  });

  it('применяется к теплоте: памяти не хватает, но N велико — никого; N → 0 — спокойная гасится следующей проверкой; порог на ходу', async () => {
    const r = await rig({ warmIdleMs: 60 * 60_000, minFreeMb: 300 });
    const hub = await hubFor(r);
    const c = await client(hub, 2);
    const sid = await newSession(r, c);
    await until('сессия готова (idle)', () => hub.registry.summary(sid)?.state === 'idle');
    r.mem.free = 100 * 1024 * 1024; // меньше порога 300 МБ
    await new Promise((res) => setTimeout(res, 200));
    expect(hub.registry.summary(sid)?.state).toBe('idle'); // N = час — не кандидат
    await c.cmd({ type: 'cmd:server.settings.set', warmIdleMs: 0 });
    await until('погашена по памяти', () => hub.registry.summary(sid)?.state === 'dead', 3000);
    expect(r.made[0]!.closed).toBe(1);
    // порог: памяти «не хватает» (100 МБ свободно), но порог теперь 50 МБ — гасить некого, будим и ждём
    await c.cmd({ type: 'cmd:server.settings.set', warmMinFreeMb: 50 });
    await c.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'снова' });
    await until('возродилась и готова', () => hub.registry.summary(sid)?.state === 'idle' && r.made.length === 2);
    await new Promise((res) => setTimeout(res, 250));
    expect(hub.registry.summary(sid)?.state).toBe('idle');
    expect(r.made[1]!.closed).toBe(0);
  });
});

/** Клиент снаружи (ключ устройства): вызов → подпись → hello. */
class Keyed {
  readonly frames: Array<Record<string, unknown>> = [];
  private n = 0;
  private constructor(readonly ws: WebSocket) { ws.on('message', (d) => this.frames.push(JSON.parse(String(d)) as Record<string, unknown>)); }
  static open(url: string, origin: string): Promise<Keyed> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers: { Origin: origin, 'X-Perimeter-Via': 'caddy' }, handshakeTimeout: 3000 });
      ws.once('open', () => resolve(new Keyed(ws)));
      ws.once('error', reject);
    });
  }
  async cmd(frame: Record<string, unknown>): Promise<Record<string, unknown>> {
    const id = `k${++this.n}`;
    const from = this.frames.length;
    this.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: 1, id, ...frame }));
    await until(`ответ на ${String(frame['type'])}`, () => this.frames.slice(from).some((f) => f['id'] === id && 'ok' in f));
    return this.frames.slice(from).find((f) => f['id'] === id)!;
  }
  async authHello(keys: CryptoKeyPair, device: string): Promise<Record<string, unknown>> {
    await until('вызов рукопожатия', () => this.frames.some((f) => f['type'] === 'event:auth.challenge'));
    const nonce = String(this.frames.find((f) => f['type'] === 'event:auth.challenge')!['nonce']);
    const sig = await signDeviceNonce(keys.privateKey, nonce);
    return this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device, nonce, alg: 'ES256', sig } });
  }
  close(): void { this.ws.close(); }
}

describe('«Сколько живут сессии»: право admin на правку', () => {
  it('устройство с read: cmd:server.settings — ок, .set — UNAUTHORIZED { right: admin, command }, соединение живёт; с admin — правит', async () => {
    const r = await rig({ idleMs: 60_000 });
    const devices = new DeviceRegistry(new MemoryDeviceStore());
    await devices.load();
    const hub = await hubFor(r, { devices, publicOrigin: 'https://perimeter.example' });
    const mk = async (rights: Array<'read' | 'write' | 'perm' | 'admin'>, name: string): Promise<{ keys: CryptoKeyPair; id: string }> => {
      const keys = await generateDeviceKey();
      const id = await deviceFingerprint(await exportDeviceKey(keys.publicKey));
      expect(devices.add({ id, name, rights, pubkey: await exportDeviceKey(keys.publicKey) }), 'реестр полон').not.toBeNull();
      return { keys, id };
    };
    const reader = await mk(['read', 'write', 'perm'], 'Телефон · PWA');
    const admin = await mk(['read', 'write', 'perm', 'admin'], 'Ноутбук');
    const phone = await Keyed.open(hub.server.url, 'https://perimeter.example');
    cleanups.push(async () => { phone.close(); });
    const ph = await phone.authHello(reader.keys, reader.id);
    expect(ph['ok'], JSON.stringify(ph)).toBe(true);
    expect((ph['data'] as { settings: unknown }).settings).toEqual({ idleTimeoutMs: 60_000, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 });
    expect((await phone.cmd({ type: 'cmd:server.settings' }))['ok']).toBe(true);
    const denied = await phone.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 0 });
    expect(denied).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'admin', command: 'cmd:server.settings.set' } });
    expect((await phone.cmd({ type: 'cmd:ping' }))['ok']).toBe(true); // соединение живёт
    expect(settingsOf(await phone.cmd({ type: 'cmd:server.settings' })).idleTimeoutMs).toBe(60_000); // ничего не поменялось
    const laptop = await Keyed.open(hub.server.url, 'https://perimeter.example');
    cleanups.push(async () => { laptop.close(); });
    expect((await laptop.authHello(admin.keys, admin.id))['ok']).toBe(true);
    expect(settingsOf(await laptop.cmd({ type: 'cmd:server.settings.set', idleTimeoutMs: 120_000 }))).toMatchObject({ idleTimeoutMs: 120_000 });
    expect(JSON.parse(readFileSync(r.file, 'utf8')).idleMs).toBe(120_000);
  });
});
