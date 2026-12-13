// Доступ снаружи по ключу устройства (срез 2 «Доступ», спецификация §3.2–§3.4): вызов-подпись в рукопожатии,
// Origin за обратным прокси, права на командах, отзыв, реестр на диске и вся церемония спаривания — на настоящих
// сокетах с настоящим WebCrypto (та же криптография, что в браузере телефона). Инварианты 7 (усиленный) и 19.
import { randomBytes, randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import {
  AUTH_NONCE_TTL_MS, DEVICE_LIST_MAX, ENVELOPE_VERSION, PAIR_TTL_MS,
  deviceAuthMessage, deviceFingerprint, exportDeviceKey, formatPairCode, generateDeviceKey, parsePairLink, signDeviceNonce, verifyDeviceNonce,
  type DeviceInfo, type SessionSummaryV2,
} from '@perimeter/protocol';
import { Hub, type Dispatch, type HubConn, type SessionRegistry } from './hub.js';
import { DeviceRegistry, FileDeviceStore, MemoryDeviceStore, PAIR_PENDING_MAX, Pairing, deviceRecordSchema } from './devices.js';
import { startHubServer, type HubServer, type HubServerOptions } from './wss.js';

type Frame = Record<string, unknown>;
const ORIGIN = 'https://perimeter.example';
const VIA = { Origin: ORIGIN, 'X-Perimeter-Via': 'caddy' };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const phase = (f: Frame): string | undefined => (f['type'] === 'event:device.pair' ? (f['pair'] as { phase: string }).phase : undefined);
const pairEvent = (p: 'started' | 'joined' | 'confirmed' | 'cancelled') => (f: Frame): boolean => phase(f) === p;

class Registry implements SessionRegistry {
  readonly sessions = new Map<string, SessionSummaryV2>();
  add(name: string): string {
    const id = randomUUID();
    this.sessions.set(id, { id, name, state: 'idle' });
    return id;
  }
  summary(id: string) { return this.sessions.get(id); }
  list() { return [...this.sessions.values()]; }
  queue() { return undefined; }
  lastSeq() { return undefined; }
}

/** Устройство телефона: пара ключей WebCrypto и то, что нужно для рукопожатия. */
async function phone(name = 'Телефон · PWA', platform = 'iOS · Safari') {
  const keys = await generateDeviceKey();
  const pubkey = await exportDeviceKey(keys.publicKey);
  const id = await deviceFingerprint(pubkey);
  return { keys, pubkey, id, name, platform };
}
type Phone = Awaited<ReturnType<typeof phone>>;

interface Waiter { pred: (f: Frame) => boolean; resolve: (f: Frame) => void; timer: NodeJS.Timeout }

/** Клиент на настоящем сокете. */
class Peer {
  readonly frames: Frame[] = [];
  closeInfo: { code: number; reason: string } | null = null;
  private readonly waiters = new Set<Waiter>();
  private nextId = 0;
  private resolveClosed: () => void = () => {};
  private readonly closedP: Promise<void>;
  private constructor(readonly ws: WebSocket) {
    this.closedP = new Promise((r) => { this.resolveClosed = r; });
    ws.on('message', (d: WebSocket.RawData) => {
      let f: Frame;
      try { f = JSON.parse(d.toString()) as Frame; } catch { f = { type: 'parse-error' }; }
      this.frames.push(f);
      for (const w of [...this.waiters]) if (w.pred(f)) { this.waiters.delete(w); clearTimeout(w.timer); w.resolve(f); }
    });
    ws.on('close', (code, reason) => {
      this.closeInfo = { code, reason: reason.toString() };
      for (const w of this.waiters) { clearTimeout(w.timer); w.resolve({ type: 'connection-closed', code }); }
      this.waiters.clear();
      this.resolveClosed();
    });
    ws.on('error', () => { /* close придёт следом */ });
  }
  static open(url: string, headers: Record<string, string> = {}): Promise<Peer> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, { headers, handshakeTimeout: 3000 });
      ws.once('open', () => resolve(new Peer(ws)));
      ws.once('error', reject);
    });
  }
  private state(): string {
    return `закрыт: ${JSON.stringify(this.closeInfo)}; кадров ${this.frames.length}: ${this.frames.slice(-10).map((f) => String(f['type'])).join(', ')}`;
  }
  until(pred: (f: Frame) => boolean, what: string, ms = 3000): Promise<Frame> {
    const hit = this.frames.find((f) => f['type'] !== 'connection-closed' && pred(f));
    if (hit) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(w); reject(new Error(`не дождался: ${what}; ${this.state()}`)); }, ms);
      const w: Waiter = { pred, resolve, timer };
      this.waiters.add(w);
    });
  }
  /** Ждёт ответ по id или закрытия (тогда — кадр-пометка connection-closed). */
  untilReply(id: string, ms = 3000): Promise<Frame> {
    return this.until((f) => f['id'] === id || f['type'] === 'connection-closed', `ответ на ${id}`, ms);
  }
  send(frame: Frame): string {
    const id = `t${++this.nextId}`;
    this.ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: Date.now(), id, ...frame }));
    return id;
  }
  cmd(frame: Frame): Promise<Frame> { return this.untilReply(this.send(frame)); }
  /** Рукопожатие снаружи: вызвать вызов (первый кадр сокета), подписать, hello с auth. */
  async authHello(d: Phone, o: { proto?: number; nonce?: string; sig?: string; device?: string } = {}): Promise<Frame> {
    const ch = await this.until((f) => f['type'] === 'event:auth.challenge', 'вызов рукопожатия');
    const nonce = o.nonce ?? String(ch['nonce']);
    const sig = o.sig ?? await signDeviceNonce(d.keys.privateKey, nonce);
    return this.cmd({ type: 'cmd:hello', proto: o.proto ?? 2, lastSeq: {}, auth: { device: o.device ?? d.id, nonce, alg: 'ES256', sig } });
  }
  /** Попытка входа, которая обязана кончиться отказом: err UNAUTHORIZED и закрытие сокета. */
  async refusedHello(d: Phone, o: Parameters<Peer['authHello']>[1] = {}, code = 4401): Promise<Frame> {
    const hello = this.authHello(d, o);
    const r = await this.until((f) => f['ok'] === false, 'отказ рукопожатия');
    await this.closed;
    await hello.catch(() => undefined);
    expect(this.closeInfo, this.state()).toMatchObject({ code });
    return r;
  }
  get closed(): Promise<void> { return this.closedP; }
  close(): void { try { this.ws.close(); } catch { /* уже */ } }
}

interface Stand { server: HubServer; dir: string; registry: Registry; devices: DeviceRegistry; pairing: Pairing; peers: Peer[]; lines: string[] }
const stands: Stand[] = [];
afterEach(async () => {
  for (const s of stands.splice(0)) {
    for (const p of s.peers) p.close();
    await s.server.close();
    rmSync(s.dir, { recursive: true, force: true });
  }
});

/** Подставной хост: команды движка принимает (права проверяет хаб — до хоста дело не должно доходить). */
const engine: Dispatch = async () => ({ ok: true, data: {} });

type Options = Partial<HubServerOptions> & { store?: 'file' | 'memory'; devices?: DeviceRegistry };
async function stand(o: Options = {}): Promise<Stand> {
  const dir = mkdtempSync(join(tmpdir(), 'hub-access-'));
  const registry = new Registry();
  const lines: string[] = [];
  const log = (line: string): void => { lines.push(line); };
  const devices = o.devices ?? new DeviceRegistry(o.store === 'memory' ? new MemoryDeviceStore() : new FileDeviceStore(join(dir, 'devices.json'), 0, log), o.now, log);
  await devices.load();
  const pairing = new Pairing({ publicOrigin: o.publicOrigin, now: o.now });
  const { store: _s, devices: _d, ...rest } = o;
  const server = await startHubServer({ port: 0, feedsDir: dir, version: '0.0.0-test', registry, devices, pairing, log, dispatch: engine, ...rest });
  const st: Stand = { server, dir, registry, devices, pairing, peers: [], lines };
  stands.push(st);
  return st;
}
async function peer(st: Stand, headers: Record<string, string> = {}): Promise<Peer> {
  const p = await Peer.open(st.server.url, headers);
  st.peers.push(p);
  return p;
}
/** Локальный (пульт) — уровень 2, рукопожатие без ключа. */
async function consolePeer(st: Stand): Promise<Peer> {
  const p = await peer(st);
  const r = await p.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} });
  expect(r['ok'], JSON.stringify(r)).toBe(true);
  return p;
}
/** Устройство уже в реестре — как после спаривания. */
async function paired(st: Stand, d: Phone, rights: DeviceInfo['rights'] = ['read', 'write', 'perm']): Promise<void> {
  expect(st.devices.add({ id: d.id, name: d.name, platform: d.platform, rights, pubkey: d.pubkey }), 'реестр полон').not.toBeNull();
}
/** Снаружи с ключом — прошедшее рукопожатие соединение. */
async function entered(st: Stand, d: Phone): Promise<Peer> {
  const p = await peer(st, VIA);
  expect((await p.authHello(d))['ok']).toBe(true);
  return p;
}
const data = (f: Frame): Record<string, unknown> => f['data'] as Record<string, unknown>;
const last = (p: Peer, type: string): Frame | undefined => [...p.frames].reverse().find((f) => f['type'] === type);
const NOT_A_KEY = 'A'.repeat(124);

describe('внешнее соединение: вход по ключу устройства (§3.2–3.3)', () => {
  it('вызов — первый кадр сокета; hello без ключа — err UNAUTHORIZED и закрытие 4401 (инвариант 7, усиленный)', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const p = await peer(st, VIA);
    const ch = await p.until((f) => f['type'] === 'event:auth.challenge', 'вызов');
    expect(ch).toMatchObject({ v: ENVELOPE_VERSION, seq: 0, type: 'event:auth.challenge', ttlMs: AUTH_NONCE_TTL_MS });
    expect(String(ch['nonce']).length).toBeGreaterThanOrEqual(32);
    const hello = p.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} });
    const r = await p.until((f) => f['ok'] === false, 'отказ');
    await p.closed;
    await hello.catch(() => undefined);
    expect(r).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(p.closeInfo?.code).toBe(4401);
    expect(st.lines.some((l) => l.includes('4401') && l.includes('ключом устройства'))).toBe(true);
  });

  it('спаренное устройство входит: подпись вызова, уровень 2, ack называет устройство и права; device.auth — в возможностях', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const d = await phone();
    await paired(st, d);
    const sid = st.registry.add('Доступ');
    const p = await peer(st, VIA);
    const ack = await p.authHello(d);
    expect(ack['ok'], JSON.stringify(ack)).toBe(true);
    expect(data(ack)).toMatchObject({ proto: 2, device: { id: d.id, name: 'Телефон · PWA', rights: ['read', 'write', 'perm'] } });
    expect((data(ack)['features'] as string[])).toContain('device.auth');
    expect(last(p, 'event:hello')).toBeDefined();
    expect((await p.cmd({ type: 'cmd:session.list' })).ok).toBe(true);
    expect((await p.cmd({ type: 'cmd:session.subscribe', sessionId: sid })).ok).toBe(true);
    // lastSeenAt отмечен; в списке это соединение — current; ключ по проводу не едет
    const list = await p.cmd({ type: 'cmd:device.list' });
    expect(data(list)).toEqual({ devices: [{ id: d.id, name: 'Телефон · PWA', platform: 'iOS · Safari', rights: ['read', 'write', 'perm'], pairedAt: expect.any(Number), lastSeenAt: expect.any(Number), current: true }] });
    expect(JSON.stringify(list)).not.toContain('pubkey');
    p.close();
  });

  it('плохая подпись, чужой отпечаток, не спаренное устройство, вызов с другого сокета, уровень 1, второй hello — всё 4401', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const d = await phone();
    const stranger = await phone('Чужой');
    await paired(st, d);
    // подпись испорчена
    let p = await peer(st, VIA);
    const good = await signDeviceNonce(d.keys.privateKey, (await p.until((f) => f['type'] === 'event:auth.challenge', 'вызов'))['nonce'] as string);
    const badSig = randomBytes(64).toString('base64');
    expect(badSig).not.toBe(good);
    expect(await p.refusedHello(d, { sig: badSig })).toMatchObject({ code: 'UNAUTHORIZED' });
    // устройство называется чужим отпечатком
    p = await peer(st, VIA);
    expect(await p.refusedHello(d, { device: stranger.id })).toMatchObject({ code: 'UNAUTHORIZED' });
    // не спаренное устройство с честной подписью
    p = await peer(st, VIA);
    expect(await p.refusedHello(stranger)).toMatchObject({ code: 'UNAUTHORIZED' });
    // вызов первого сокета подписан верно, но предъявлен на втором: переиграть нельзя
    const first = await peer(st, VIA);
    const ch = await first.until((f) => f['type'] === 'event:auth.challenge', 'вызов');
    const sig = await signDeviceNonce(d.keys.privateKey, String(ch['nonce']));
    p = await peer(st, VIA);
    const stolen = await p.until((f) => f['type'] === 'event:auth.challenge', 'вызов второго');
    expect(stolen['nonce']).not.toBe(ch['nonce']);
    expect(await p.refusedHello(d, { nonce: String(ch['nonce']), sig })).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(first.closeInfo).toBeNull(); // первый сокет при этом жив: на нём вызов ещё годен
    expect((await first.authHello(d, { nonce: String(ch['nonce']), sig }))['ok']).toBe(true);
    first.close();
    // уровень 1 снаружи невозможен: старый клиент вызова не знает и не подпишет
    p = await peer(st, VIA);
    await p.until((f) => f['type'] === 'event:auth.challenge', 'вызов');
    expect(await p.refusedHello(d, { proto: 1 })).toMatchObject({ code: 'UNAUTHORIZED' });
    // одно рукопожатие на соединение: второй hello на прошедшем сокете — отказ
    p = await entered(st, d);
    expect(await p.refusedHello(d)).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(st.devices.get(stranger.id)).toBeUndefined();
    expect(st.devices.size).toBe(1);
  });

  it('что подписано — вызов этого соединения: подпись над другим nonce не проходит (та же криптография, что у телефона)', async () => {
    const d = await phone();
    const sig = await signDeviceNonce(d.keys.privateKey, 'nonce-раз');
    expect(await verifyDeviceNonce(d.pubkey, 'nonce-раз', sig)).toBe(true);
    expect(await verifyDeviceNonce(d.pubkey, 'nonce-два', sig)).toBe(false);
    expect(new TextDecoder().decode(deviceAuthMessage('x'))).toBe('perimeter-hello-v2:x');
    expect(d.keys.privateKey.extractable).toBe(false);
  });

  it('вызов истекает: hello после AUTH_NONCE_TTL_MS — 4401; соединение без рукопожатия закрывается само', async () => {
    // часы хаба — настоящие со сдвигом: сдвигаем сроками, пульс при этом не мешает
    let offset = 0;
    const now = (): number => Date.now() + offset;
    const st = await stand({ publicOrigin: ORIGIN, now, pingMs: 20, pongTimeoutMs: 4_000_000 });
    const d = await phone();
    await paired(st, d);
    const p = await peer(st, VIA);
    await p.until((f) => f['type'] === 'event:auth.challenge', 'вызов');
    offset += AUTH_NONCE_TTL_MS + 1;
    expect(await p.refusedHello(d)).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(st.lines.some((l) => l.includes('вызов истёк'))).toBe(true);
    // сокет, который молчит вовсе: через срок вызова + запас хаб закрывает его сам, без ответа
    const idle = await peer(st, VIA);
    await idle.until((f) => f['type'] === 'event:auth.challenge', 'вызов');
    offset += AUTH_NONCE_TTL_MS + 6000;
    const deadline = Date.now() + 3000;
    while (idle.closeInfo === null && Date.now() < deadline) await sleep(20);
    expect(idle.closeInfo).toMatchObject({ code: 4401, reason: 'no handshake' });
    expect(idle.frames.some((f) => f['ok'] === false)).toBe(false);
    // локальному сокету срок не нужен: рукопожатие спустя час проходит
    const local = await peer(st);
    offset += 3_600_000;
    expect((await local.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} }))['ok']).toBe(true);
  });

  it('Origin за прокси: страница со своего адреса доходит до вызова; чужая и без домена — 1008 до первой команды', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    for (const origin of ['https://evil.example', 'null', undefined, 'http://localhost:5174', 'https://perimeter.example.evil']) {
      const p = await peer(st, { 'X-Perimeter-Via': 'caddy', ...(origin ? { Origin: origin } : {}) });
      await p.closed;
      expect(p.closeInfo?.code, String(origin)).toBe(1008);
      expect(p.frames).toHaveLength(0);
    }
    const ok = await peer(st, VIA);
    expect(await ok.until((f) => f['type'] === 'event:auth.challenge', 'вызов')).toMatchObject({ type: 'event:auth.challenge' });
    expect(ok.closeInfo).toBeNull();
    // домен не задан — вход снаружи закрыт весь, даже со «своим» Origin; локальным как раньше
    const closed = await stand();
    const p = await peer(closed, VIA);
    await p.closed;
    expect(p.closeInfo?.code).toBe(1008);
    expect(closed.lines.some((l) => l.includes('домен не задан'))).toBe(true);
    expect((await (await consolePeer(closed)).cmd({ type: 'cmd:session.list' }))['ok']).toBe(true);
  });
});

describe('права устройства на командах (§3.4)', () => {
  it('без права — err UNAUTHORIZED только на эту команду, соединение живёт; читаемое — читается', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const d = await phone('Планшет · PWA');
    await paired(st, d, ['read']);
    const sid = st.registry.add('Только чтение');
    const p = await entered(st, d);
    const denied = await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'нельзя' });
    expect(denied).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'write', command: 'cmd:message.send' } });
    expect(String(denied['message'])).toContain('«Планшет · PWA»');
    expect(String(denied['message'])).toContain('«write»');
    expect(await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: 'r1', behavior: 'allow' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'perm' } });
    for (const f of [{ type: 'cmd:device.pair.start' }, { type: 'cmd:device.revoke', deviceId: d.id }, { type: 'cmd:keys.list' }, { type: 'cmd:keys.create' }, { type: 'cmd:delegate.settings' }, { type: 'cmd:mcp.shared' }, { type: 'cmd:migrate.inventory' }, { type: 'cmd:term.list' }, { type: 'cmd:rb.list' }]) {
      expect(await p.cmd(f), JSON.stringify(f)).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'admin' } });
    }
    expect(p.closeInfo).toBeNull(); // отказ команды — не разрыв
    expect((await p.cmd({ type: 'cmd:session.list' })).ok).toBe(true);
    expect((await p.cmd({ type: 'cmd:session.subscribe', sessionId: sid })).ok).toBe(true);
    expect((await p.cmd({ type: 'cmd:device.list' })).ok).toBe(true); // список — чтение
    for (const type of ['cmd:ping', 'cmd:sys.stats', 'cmd:profile.list', 'cmd:project.list']) expect((await p.cmd({ type })), type).not.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(st.registry.sessions.size).toBe(1);
  });

  it('право write не даёт perm, perm не даёт write; локальному — всё', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const writer = await phone('Телефон без разрешения');
    await paired(st, writer, ['read', 'write']);
    const sid = st.registry.add('Права');
    let p = await entered(st, writer);
    expect(await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'можно' })).toMatchObject({ ok: true });
    expect(await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: 'r', behavior: 'deny' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'perm' } });
    const permer = await phone('Только кнопка');
    await paired(st, permer, ['read', 'perm']);
    p = await entered(st, permer);
    expect(await p.cmd({ type: 'cmd:permission.respond', sessionId: sid, requestId: 'r2', behavior: 'allow' })).toMatchObject({ ok: true });
    expect(await p.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'нельзя' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'write' } });
    const local = await consolePeer(st);
    for (const f of [{ type: 'cmd:keys.list' }, { type: 'cmd:device.pair.start' }, { type: 'cmd:term.list' }]) expect(await local.cmd(f), JSON.stringify(f)).not.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('отзыв устройства (инвариант 19)', () => {
  it('отозванное отрезается сразу — 4402 без ответа на команду; обратно не входит; событие — в журнале', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const d = await phone();
    const keep = await phone('Оставшийся');
    await paired(st, d);
    await paired(st, keep);
    const victim = await entered(st, d);
    const other = await entered(st, keep);
    const admin = await consolePeer(st);
    // отзыв с пульта: соединения устройства закрываются тут же, чужие живы
    const revoked = await admin.cmd({ type: 'cmd:device.revoke', deviceId: d.id });
    expect(revoked['ok'], JSON.stringify(revoked)).toBe(true);
    const deadline = Date.now() + 3000;
    while (victim.closeInfo === null && Date.now() < deadline) await sleep(10);
    expect(victim.closeInfo).toMatchObject({ code: 4402, reason: 'device revoked' });
    expect(other.closeInfo).toBeNull();
    expect(admin.closeInfo).toBeNull();
    // снова войти тем же ключом нельзя
    expect(await (await peer(st, VIA)).refusedHello(d)).toMatchObject({ code: 'UNAUTHORIZED' });
    // второго отзыва нет; в списке — оставшийся
    expect(await admin.cmd({ type: 'cmd:device.revoke', deviceId: d.id })).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    expect(data(await admin.cmd({ type: 'cmd:device.list' }))).toMatchObject({ devices: [{ name: 'Оставшийся' }] });
    expect(st.lines.some((l) => l.includes('4402'))).toBe(true);
    expect(st.lines.some((l) => l.includes('устройство отозвано: «Телефон · PWA»'))).toBe(true);
  });

  it('сверка реестра на каждом кадре, без таймера: кадр от отозванного устройства режет соединение, даже если событие реестра его миновало', async () => {
    const st = await stand({ publicOrigin: ORIGIN, store: 'memory' });
    const d = await phone();
    await paired(st, d);
    // соединение без сокета: так путь «кадр от отозванного» виден отдельно от события реестра
    const cuts: number[] = [];
    const conn: HubConn = {
      id: 'c-fake', level: 2, kind: 'external', send: () => undefined,
      challenge: { value: 'n'.repeat(32), expiresAt: Number.MAX_SAFE_INTEGER, used: false },
      cut: (code) => { cuts.push(code); },
    };
    st.server.hub.add(conn);
    const sig = await signDeviceNonce(d.keys.privateKey, 'n'.repeat(32));
    await st.server.hub.command(conn, { v: ENVELOPE_VERSION, ts: 1, id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device: d.id, nonce: 'n'.repeat(32), sig } });
    expect(st.server.hub.rightsOf(conn).has('write')).toBe(true);
    expect(cuts).toHaveLength(0);
    st.devices.revoke(d.id);
    expect(cuts).toEqual([4402]); // событие реестра — сразу
    await st.server.hub.command(conn, { v: ENVELOPE_VERSION, ts: 1, id: 'p', type: 'cmd:ping' });
    expect(cuts).toEqual([4402, 4402]); // и кадр от отозванного — тем же кодом, без ответа
    // событие реестра без связи с хабом (другой реестр) — соединения не трогает
    const elsewhere = new DeviceRegistry(new MemoryDeviceStore());
    await elsewhere.load();
    st.server.hub.add(conn);
    elsewhere.revoke('x');
    expect(cuts).toHaveLength(2);
  });
});

describe('реестр устройств на диске', () => {
  it('файл 0600, переживает рестарт хаба; запись с чужим отпечатком отброшена; битый файл — пусто, не крах; lastSeenAt — не чаще раза в 5 минут', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hub-devices-'));
    const file = join(dir, 'devices.json');
    const lines: string[] = [];
    const log = (l: string): void => { lines.push(l); };
    try {
      const d = await phone();
      const devices = new DeviceRegistry(new FileDeviceStore(file, 0, log), Date.now, log);
      await devices.load();
      devices.add({ id: d.id, name: d.name, rights: ['read'], pubkey: d.pubkey });
      // права файла — только там, где они есть (на Windows Node всем файлам пишет 0o666)
      const posix = process.platform !== 'win32';
      if (posix) expect(statSync(file).mode & 0o777).toBe(0o600);
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { version: number; devices: unknown[] };
      expect(saved.version).toBe(1);
      expect(deviceRecordSchema.parse(saved.devices[0])).toMatchObject({ id: d.id, name: 'Телефон · PWA', rights: ['read'], pubkey: d.pubkey });
      // рестарт: тот же файл — устройство входит
      const st = await stand({ publicOrigin: ORIGIN, store: 'memory', devices: new DeviceRegistry(new FileDeviceStore(file, 0, log), Date.now, log) });
      await st.devices.load();
      expect((await (await peer(st, VIA)).authHello(d))['ok']).toBe(true);
      // файл правили руками: отпечаток не сходится с ключом — записи нет
      const evil = await phone('Подменённый');
      writeFileSync(file, JSON.stringify({ version: 1, devices: [{ id: d.id, name: d.name, rights: ['read'], pubkey: evil.pubkey, pairedAt: 1 }] }));
      expect(await st.devices.load()).toBe(0);
      expect(lines.some((l) => l.includes('отпечаток не сходится'))).toBe(true);
      // права файла сохраняются при перезаписи (POSIX); битый JSON — пусто и строка в журнале
      if (posix) {
        chmodSync(file, 0o640);
        st.devices.add({ id: d.id, name: 'снова', rights: ['read'], pubkey: d.pubkey });
        expect(statSync(file).mode & 0o777).toBe(0o640);
        chmodSync(file, 0o600);
      } else st.devices.add({ id: d.id, name: 'снова', rights: ['read'], pubkey: d.pubkey });
      writeFileSync(file, '{ не json');
      expect(await new DeviceRegistry(new FileDeviceStore(file, 0, log), Date.now, log).load()).toBe(0);
      expect(lines.some((l) => l.includes('реестр устройств битый'))).toBe(true);
      // lastSeenAt — первый вход пишется на диск, дальше — в памяти, на диск не чаще DEVICE_SEEN_EVERY_MS
      let now = 5_000_000;
      const store = new MemoryDeviceStore();
      const slow = new DeviceRegistry(store, () => now, log);
      await slow.load();
      slow.add({ id: d.id, name: 'x', rights: ['read'], pubkey: d.pubkey });
      expect(store.load()[0]?.lastSeenAt).toBeUndefined();
      now += 1000;
      slow.touch(d.id);
      expect(store.load()[0]?.lastSeenAt).toBe(now);
      now += 60_000;
      slow.touch(d.id);
      expect(slow.get(d.id)?.lastSeenAt).toBe(now);
      expect(store.load()[0]?.lastSeenAt).toBe(now - 60_000); // на диске — прежний: реже, чем раз в 5 минут
      now += 5 * 60_000;
      slow.touch(d.id);
      expect(store.load()[0]?.lastSeenAt).toBe(now);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('лимит реестра DEVICE_LIST_MAX: новое не добавляется (LIMIT при подтверждении), перепарить своё — можно', async () => {
    const reg = new DeviceRegistry(new MemoryDeviceStore());
    await reg.load();
    const a = await phone('Первый');
    expect(reg.add({ id: a.id, name: 'Первый', rights: ['read'], pubkey: a.pubkey })).not.toBeNull();
    expect(reg.add({ id: a.id, name: 'Первый снова', rights: ['read', 'write'], pubkey: a.pubkey })).toMatchObject({ name: 'Первый снова', rights: ['read', 'write'] });
    expect(reg.size).toBe(1);
    expect(reg.list()[0]).not.toHaveProperty('current');
    expect(reg.views(a.id)[0]).toMatchObject({ id: a.id, current: true });
    for (let i = reg.size; i < DEVICE_LIST_MAX; i++) reg.add({ id: i.toString(16).padStart(64, '0'), name: `№${i}`, rights: ['read'], pubkey: a.pubkey });
    const pairing = new Pairing({ publicOrigin: ORIGIN });
    const t = pairing.start() as { pairId: string; url: string };
    const b = await phone('Лишний');
    expect(await pairing.join(t.pairId, parsePairLink(t.url)!.secret, { pubkey: b.pubkey })).toMatchObject({ ok: true });
    expect(pairing.confirm(t.pairId, undefined, reg)).toMatchObject({ ok: false, code: 'LIMIT' });
    expect(reg.has(b.id)).toBe(false);
    // тот же ключ, что уже есть, — перепаривается и в полном реестре
    const t2 = pairing.start() as { pairId: string; url: string };
    expect(await pairing.join(t2.pairId, parsePairLink(t2.url)!.secret, { pubkey: a.pubkey, name: 'Первый', platform: '' })).toMatchObject({ ok: true });
    expect(pairing.confirm(t2.pairId, ['read', 'perm'], reg)).toMatchObject({ ok: true, device: { id: a.id, rights: ['read', 'perm'] } });
    expect(reg.size).toBe(DEVICE_LIST_MAX);
  });
});

describe('спаривание по QR с кодом сверки (§3.2)', () => {
  interface Ticket { pairId: string; url: string; code: string; expiresAt: number }
  /** Пульт заводит талон: ссылка для QR и код сверки. */
  async function ticket(admin: Peer, name?: string): Promise<Ticket> {
    const r = await admin.cmd({ type: 'cmd:device.pair.start', ...(name ? { name } : {}) });
    expect(r['ok'], JSON.stringify(r)).toBe(true);
    return data(r) as unknown as Ticket;
  }
  /** Телефон открывает ссылку: секрет из фрагмента, ключ сгенерирован — присоединяется (до hello). */
  async function join(p: Peer, t: Ticket, secret: string, d: Phone, o: { name?: string; platform?: string; pubkey?: string } = {}): Promise<Frame> {
    await p.until((f) => f['type'] === 'event:auth.challenge', 'вызов');
    const name = o.name ?? d.name;
    const platform = o.platform ?? d.platform;
    return p.cmd({ type: 'cmd:device.pair.join', pairId: t.pairId, secret, pubkey: o.pubkey ?? d.pubkey, ...(name ? { name } : {}), ...(platform ? { platform } : {}) });
  }

  it('церемония: пульт — QR и код; телефон — ключ и тот же код; пульт подтверждает; телефон входит с правами по умолчанию', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    expect(st.server.hub.features()).toContain('device.auth');
    const admin = await consolePeer(st);
    const admin2 = await consolePeer(st); // второе окно пульта — тоже узнаёт о спаривании
    const t = await ticket(admin);
    const secret = parsePairLink(t.url)!.secret;
    expect(t.url).toBe(`${ORIGIN}/pair#p=${t.pairId}&s=${secret}`);
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(parsePairLink(t.url)).toEqual({ pairId: t.pairId, secret });
    expect(t.code).toMatch(/^\d{6}$/);
    expect(t.expiresAt).toBeGreaterThan(Date.now() + PAIR_TTL_MS - 5000);
    const e1 = await admin2.until(pairEvent('started'), 'событие started');
    expect(e1).toMatchObject({ seq: 0, pair: { pairId: t.pairId, phase: 'started', code: t.code, expiresAt: t.expiresAt } });
    const d = await phone();
    const phonePeer = await peer(st, VIA);
    const joined = await join(phonePeer, t, secret, d);
    expect(joined['ok'], JSON.stringify(joined)).toBe(true);
    expect(data(joined)).toEqual({ code: t.code, expiresAt: t.expiresAt }); // телефон показывает тот же код, что и пульт
    const e2 = await admin.until(pairEvent('joined'), 'событие joined');
    expect(e2).toMatchObject({ pair: { pairId: t.pairId, phase: 'joined', device: { name: 'Телефон · PWA', platform: 'iOS · Safari' } } });
    // ключа в реестре ещё нет: телефон пока не входит (4401) — клиент повторяет, пока пульт не подтвердит
    expect(await (await peer(st, VIA)).refusedHello(d)).toMatchObject({ code: 'UNAUTHORIZED' });
    // владелец сверил код и подтвердил
    const confirmed = await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t.pairId });
    expect(confirmed['ok'], JSON.stringify(confirmed)).toBe(true);
    expect(data(confirmed)).toMatchObject({ device: { id: d.id, name: 'Телефон · PWA', platform: 'iOS · Safari', rights: ['read', 'write', 'perm'] } });
    const e3 = await admin2.until(pairEvent('confirmed'), 'событие confirmed');
    expect(e3).toMatchObject({ pair: { pairId: t.pairId, phase: 'confirmed', device: { name: 'Телефон · PWA' } } });
    expect(st.pairing.pending()).toHaveLength(0);
    // телефон входит — новым сокетом; и тем же, где был join (на нём вызов ещё не использован)
    expect((await (await peer(st, VIA)).authHello(d))['ok']).toBe(true);
    expect((await phonePeer.authHello(d))['ok']).toBe(true);
    // талон одноразовый: второго подтверждения и второго join нет
    expect(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t.pairId })).toMatchObject({ ok: false, code: 'PAIR_NOT_FOUND' });
    expect(await join(await peer(st, VIA), t, secret, d)).toMatchObject({ ok: false, code: 'PAIR_NOT_FOUND' });
    // в реестре — устройство; отзыв с пульта больше не спрашивает спаривания
    expect(st.devices.list()).toHaveLength(1);
  });

  it('отказы: секрет не подходит; талона нет; ссылкой воспользовались; подтверждение до устройства; не ключ; отмена', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const admin = await consolePeer(st);
    const t = await ticket(admin);
    const d = await phone();
    const p = await peer(st, VIA);
    const secret = parsePairLink(t.url)!.secret;
    // чужой секрет — UNAUTHORIZED, талон жив; неизвестный талон — PAIR_NOT_FOUND
    expect(await join(p, t, 'x'.repeat(43), d)).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await join(p, { ...t, pairId: randomUUID() }, secret, d)).toMatchObject({ ok: false, code: 'PAIR_NOT_FOUND' });
    // подтверждение до устройства
    expect(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t.pairId })).toMatchObject({ ok: false, code: 'PAIR_PENDING' });
    // не ключ P-256
    expect(await join(p, t, secret, d, { pubkey: NOT_A_KEY })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await join(p, t, secret, d, { pubkey: 'не base64' })).toMatchObject({ ok: false, code: 'SCHEMA' });
    // первый join проходит, второй — той же ссылкой уже не воспользоваться
    expect(await join(p, t, secret, d)).toMatchObject({ ok: true });
    const intruder = await phone('Злоумышленник');
    expect(await join(await peer(st, VIA), t, secret, intruder)).toMatchObject({ ok: false, code: 'PAIR_TAKEN' });
    // отмена: талона нет, подтверждение и join больше не проходят
    expect(await admin.cmd({ type: 'cmd:device.pair.cancel', pairId: t.pairId })).toMatchObject({ ok: true, data: { cancelled: true } });
    expect(await admin.cmd({ type: 'cmd:device.pair.cancel', pairId: t.pairId })).toMatchObject({ ok: true, data: { cancelled: false } });
    expect(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t.pairId })).toMatchObject({ ok: false, code: 'PAIR_NOT_FOUND' });
    expect(await join(p, t, secret, d)).toMatchObject({ ok: false, code: 'PAIR_NOT_FOUND' });
    expect(st.devices.size).toBe(0);
  });

  it('талон живёт PAIR_TTL_MS: опоздавший join и подтверждение — PAIR_NOT_FOUND; ждущих талонов не больше PAIR_PENDING_MAX', async () => {
    let now = 2_000_000;
    const st = await stand({ publicOrigin: ORIGIN, now: () => now });
    const admin = await consolePeer(st);
    const first = await ticket(admin);
    const d = await phone();
    const p = await peer(st, VIA);
    expect(await join(p, first, parsePairLink(first.url)!.secret, d)).toMatchObject({ ok: true });
    now += PAIR_TTL_MS + 1;
    expect(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: first.pairId })).toMatchObject({ ok: false, code: 'PAIR_NOT_FOUND' });
    expect(await join(p, first, parsePairLink(first.url)!.secret, d)).toMatchObject({ ok: false, code: 'PAIR_NOT_FOUND' });
    expect(st.pairing.pending()).toHaveLength(0);
    let lastTicket: Ticket | null = null;
    for (let i = 0; i < PAIR_PENDING_MAX; i++) lastTicket = await ticket(admin);
    expect(await admin.cmd({ type: 'cmd:device.pair.start' })).toMatchObject({ ok: false, code: 'LIMIT' });
    st.pairing.cancel(lastTicket!.pairId);
    expect((await ticket(admin)).pairId).not.toBe(lastTicket!.pairId);
  });

  it('права выбирает пульт: «только чтение» — телефон не шлёт реплики; admin не выдаётся; пробельные имя и платформа — как нет', async () => {
    const st = await stand({ publicOrigin: ORIGIN });
    const admin = await consolePeer(st);
    const t = await ticket(admin, 'Имя из пульта');
    const d = await phone();
    const p = await peer(st, VIA);
    expect(await join(p, t, parsePairLink(t.url)!.secret, d, { name: '   ', platform: ' ' })).toMatchObject({ ok: true });
    const e = await admin.until(pairEvent('joined'), 'joined');
    expect((e['pair'] as { device: { name: string; platform?: string } }).device).toEqual({ name: 'Имя из пульта' });
    expect(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t.pairId, rights: ['read', 'admin'] })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t.pairId, rights: [] })).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t.pairId, rights: ['read'] })).toMatchObject({ ok: true, data: { device: { name: 'Имя из пульта', rights: ['read'] } } });
    expect(data(await admin.cmd({ type: 'cmd:device.list' }))).toMatchObject({ devices: [{ id: d.id, name: 'Имя из пульта', rights: ['read'] }] });
    expect((data(await admin.cmd({ type: 'cmd:device.list' }))['devices'] as Array<Record<string, unknown>>)[0]).not.toHaveProperty('platform');
    const phoneIn = await entered(st, d);
    const sid = st.registry.add('Права из пульта');
    expect(await phoneIn.cmd({ type: 'cmd:message.send', sessionId: sid, text: 'нельзя' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED', data: { right: 'write' } });
    expect(await phoneIn.cmd({ type: 'cmd:session.list' })).toMatchObject({ ok: true });
    // без имени вовсе — «Устройство» и хвост отпечатка
    const t3 = await ticket(admin);
    const quiet = await phone('Тишина');
    expect(await join(await peer(st, VIA), t3, parsePairLink(t3.url)!.secret, quiet, { name: '', platform: '' })).toMatchObject({ ok: true }); // пустые — не шлём

    expect(data(await admin.cmd({ type: 'cmd:device.pair.confirm', pairId: t3.pairId }))).toMatchObject({ device: { name: `Устройство ${quiet.id.slice(-4)}` } });
  });

  it('без публичного адреса спаривание закрыто (UNSUPPORTED); телефон не заводит спаривание и не отзывает; до hello прочее молчит', async () => {
    const st = await stand();
    const admin = await consolePeer(st);
    expect(await admin.cmd({ type: 'cmd:device.pair.start' })).toMatchObject({ ok: false, code: 'UNSUPPORTED' });
    expect(st.server.hub.features()).toContain('device.auth'); // реестр есть — вход по ключу есть, ссылки нет
    const st2 = await stand({ publicOrigin: ORIGIN });
    const d = await phone();
    await paired(st2, d);
    const p = await peer(st2, VIA);
    await p.until((f) => f['type'] === 'event:auth.challenge', 'вызов');
    // до hello всё, кроме join, молча игнорируется
    p.send({ type: 'cmd:device.pair.start' });
    p.send({ type: 'cmd:session.list' });
    expect((await p.authHello(d))['ok']).toBe(true);
    expect(p.frames.filter((f) => f['type'] === 'event:session.created' || (f['ok'] !== undefined && f['id'] !== undefined)).length).toBe(1); // только ack на hello
    expect(await p.cmd({ type: 'cmd:device.pair.start' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await p.cmd({ type: 'cmd:device.revoke', deviceId: d.id })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await p.cmd({ type: 'cmd:device.pair.confirm', pairId: 'x' })).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    // join с локального соединения и join после рукопожатия — не путь
    const j = { type: 'cmd:device.pair.join', pairId: 'x', secret: 'y'.repeat(43), pubkey: d.pubkey };
    expect(await admin.cmd(j)).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(await p.cmd(j)).toMatchObject({ ok: false, code: 'UNAUTHORIZED' });
    expect(st2.devices.size).toBe(1);
  });

  it('код сверки — шесть цифр с ведущими нулями', () => {
    expect(formatPairCode(0)).toBe('000000');
    expect(formatPairCode(42917)).toBe('042917');
    expect(formatPairCode(999999)).toBe('999999');
  });
});
