// Клиент протокола v2: рукопожатие уровня 2, команды по id, события и курсоры, переподключение с подписками по since.
import { describe, expect, it } from 'vitest';
import { deviceFingerprint, exportDeviceKey, generateDeviceKey, verifyDeviceNonce } from '@perimeter/protocol';
import { ClientError, HubClient, type ClientFrame, type PairJoin, type SocketLike } from './client';
import type { DeviceSigner } from './device';

class FakeSocket implements SocketLike {
  sent: string[] = [];
  opened = false;
  closedByPeer = false;
  /** сокет закрыт — кем угодно */
  closed = false;
  private open?: () => void;
  private msg?: (d: string) => void;
  private closeFn?: (info: { code?: number; reason?: string }) => void;
  send(d: string): void { this.sent.push(d); }
  close(): void { this.closed = true; this.closedByPeer = false; this.closeFn?.({}); }
  onOpen(fn: () => void): void { this.open = fn; }
  onMessage(fn: (d: string) => void): void { this.msg = fn; }
  onClose(fn: (info: { code?: number; reason?: string }) => void): void { this.closeFn = fn; }
  frame(i: number): ClientFrame { return JSON.parse(this.sent[i]!) as ClientFrame; }
  push(f: ClientFrame): void { this.msg?.(JSON.stringify(f)); }
  /** сервер принял соединение */
  serverAccept(): void { this.opened = true; this.open?.(); }
  /** сервер закрыл соединение */
  serverClose(code?: number, reason?: string): void { this.closed = true; this.closedByPeer = true; this.closeFn?.({ code, reason }); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(test: () => boolean, ms = 2000): Promise<void> {
  const end = Date.now() + ms;
  while (!test()) { if (Date.now() > end) throw new Error('не дождался'); await sleep(5); }
}

function rig() {
  const sockets: FakeSocket[] = [];
  const events: ClientFrame[] = [];
  const ready: Array<{ level: number; features: string[] }> = [];
  const closed: Array<{ reconnect: boolean }> = [];
  const client = new HubClient({
    url: 'ws://hub', retryMs: [5, 20], cmdTimeoutMs: 2000,
    socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; },
    onEvent: (f) => events.push(f), onReady: (r) => ready.push(r), onClose: (c) => closed.push(c),
  });
  /** ответить на hello и всё, что пришло в сокет, пока не встретится команда типа want */
  const hello = async (i: number) => {
    await until(() => sockets[i]!.sent.length > 0);
    const s = sockets[i]!;
    for (const raw of s.sent) {
      const f = JSON.parse(raw) as ClientFrame;
      if (f['type'] === 'cmd:hello') s.push({ v: 1, ts: 1, id: f['id'], ok: true, data: { proto: 2, features: ['subscribe'] } });
    }
    await until(() => client.ready);
  };
  return { client, sockets, events, ready, closed, hello };
}

describe('HubClient', () => {
  it('открылся → hello уровня 2 → готов; события идут наверх и двигают курсор сессии', async () => {
    const r = rig();
    r.client.open();
    await r.hello(0);
    const hello = r.sockets[0]!.frame(0);
    expect(hello).toMatchObject({ type: 'cmd:hello', proto: 2, lastSeq: {} });
    expect(hello['v']).toBe(1);
    expect(hello['id']).toEqual(expect.any(String));
    expect(r.ready).toEqual([{ level: 2, features: ['subscribe'] }]);
    r.sockets[0]!.push({ v: 1, ts: 1, sessionId: 's1', seq: 4, type: 'event:feed.item', item: { id: 'b4' } });
    r.sockets[0]!.push({ v: 1, ts: 1, seq: 0, type: 'event:session.updated', session: { id: 's1' } });
    r.sockets[0]!.push({ v: 1, ts: 1, sessionId: 's1', seq: 2, type: 'event:session.state', state: 'idle' }); // старый — курсор не двигает
    expect(r.events.map((f) => f['type'])).toEqual(['event:feed.item', 'event:session.updated', 'event:session.state']);
    expect(r.client.lastSeq('s1')).toBe(4);
    expect(r.client.lastSeq('нет')).toBe(-1);
    r.client.noteSeq('s1', 1);
    expect(r.client.lastSeq('s1')).toBe(4);
    r.client.noteSeq('s1', 9);
    expect(r.client.lastSeq('s1')).toBe(9);
    // сервер из рукопожатия: версия и время в работе — на «Настройки → Общие»; событие идёт наверх как прежде
    expect(r.client.server).toBeUndefined();
    r.sockets[0]!.push({ v: 1, ts: 1, seq: 0, type: 'event:hello', server: { version: '2.0.0-pre.7', uptimeMs: 3600_000 } });
    expect(r.client.server).toMatchObject({ version: '2.0.0-pre.7', uptimeMs: 3600_000 });
    expect(r.events.at(-1)).toMatchObject({ type: 'event:hello' });
    r.client.close();
  });

  it('ack на hello с моделями аккаунта сервера: models, defaultModel (только из списка), в onReady', async () => {
    const sockets: FakeSocket[] = [];
    const ready: Array<{ level: number; features: string[]; models?: Array<{ id: string }>; defaultModel?: string }> = [];
    const client = new HubClient({
      url: 'ws://hub', retryMs: [5, 20], cmdTimeoutMs: 2000,
      socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; },
      onReady: (r) => ready.push(r),
    });
    client.open();
    await until(() => sockets[0]!.sent.length > 0);
    const hello = sockets[0]!.frame(0);
    sockets[0]!.push({ v: 1, ts: 1, id: hello['id'], ok: true, data: { proto: 2, features: ['subscribe', 'models'], models: [{ id: 'glm-5.4', label: 'GLM-5.4' }, { id: 'glm-4.6' }, { bad: true }, null], defaultModel: 'glm-5.4' } });
    await until(() => client.ready);
    expect(client.models.map((m) => m.id)).toEqual(['glm-5.4', 'glm-4.6']);
    expect(client.defaultModel).toBe('glm-5.4');
    expect(ready[0]).toMatchObject({ level: 2, features: ['subscribe', 'models'], defaultModel: 'glm-5.4' });
    expect(ready[0]?.models?.map((m) => m.id)).toEqual(['glm-5.4', 'glm-4.6']);
    // defaultModel не из списка — игнорируется; моделей нет — пусто и без defaultModel
    client.close();
    const c2 = new HubClient({ url: 'ws://hub', socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; }, onReady: (r) => ready.push(r) });
    c2.open();
    await until(() => sockets[1]!.sent.length > 0);
    sockets[1]!.push({ v: 1, ts: 1, id: sockets[1]!.frame(0)['id'], ok: true, data: { proto: 2, features: [], models: [{ id: 'a' }], defaultModel: 'zzz' } });
    await until(() => c2.ready);
    expect(c2.defaultModel).toBeUndefined();
    expect(ready[1]).not.toHaveProperty('defaultModel');
    c2.close();
  });
  it('ack на hello с пулом тёплых процессов (ЭП-6): pool {warm, target} — клиенту для «Общие»; нет поля или битый — undefined', async () => {
    const sockets: FakeSocket[] = [];
    const client = new HubClient({ url: 'ws://hub', retryMs: [5, 20], cmdTimeoutMs: 2000, socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; } });
    client.open();
    await until(() => sockets[0]!.sent.length > 0);
    sockets[0]!.push({ v: 1, ts: 1, id: sockets[0]!.frame(0)['id'], ok: true, data: { proto: 2, features: ['subscribe'], pool: { warm: 1, target: 2 } } });
    await until(() => client.ready);
    expect(client.pool).toEqual({ warm: 1, target: 2 });
    client.close();
    const c2 = new HubClient({ url: 'ws://hub', socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; } });
    c2.open();
    await until(() => sockets[1]!.sent.length > 0);
    sockets[1]!.push({ v: 1, ts: 1, id: sockets[1]!.frame(0)['id'], ok: true, data: { proto: 2, features: [] } });
    await until(() => c2.ready);
    expect(c2.pool).toBeUndefined(); // PERIMETER_POOL_SIZE=0 — строки пула в «Общие» нет
    c2.close();
    const c3 = new HubClient({ url: 'ws://hub', socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; } });
    c3.open();
    await until(() => sockets[2]!.sent.length > 0);
    sockets[2]!.push({ v: 1, ts: 1, id: sockets[2]!.frame(0)['id'], ok: true, data: { proto: 2, features: [], pool: { warm: 'x' } } });
    await until(() => c3.ready);
    expect(c3.pool).toBeUndefined();
    c3.close();
  });
  it('команда: ответ по id; отказ сервера — ClientError с кодом; до готовности команда ждёт рукопожатия', async () => {
    const r = rig();
    r.client.open();
    const early = r.client.cmd({ type: 'cmd:session.list' }); // сокет ещё не открыт
    await r.hello(0);
    await until(() => r.sockets[0]!.sent.length >= 2);
    const cmd = r.sockets[0]!.frame(1);
    expect(cmd['type']).toBe('cmd:session.list');
    r.sockets[0]!.push({ v: 1, ts: 1, id: cmd['id'], ok: true, data: { sessions: [] } });
    expect(((await early) as { data?: unknown }).data).toEqual({ sessions: [] });
    const bad = r.client.cmd({ type: 'cmd:message.send', sessionId: 's', text: 'x' });
    await until(() => r.sockets[0]!.sent.length >= 3);
    const id = r.sockets[0]!.frame(2)['id'];
    r.sockets[0]!.push({ v: 1, ts: 1, id, ok: false, code: 'SESSION_NOT_FOUND', message: 'нет сессии' });
    await expect(bad).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND', message: 'нет сессии' });
    await expect(r.client.cmd({ type: 'cmd:ping' }, { timeoutMs: 30 })).rejects.toBeInstanceOf(ClientError);
    r.client.close();
  });

  it('обрыв: команды — CLOSED, переподключение само; hello заново, подписка повторяется с курсором since', async () => {
    const r = rig();
    r.client.open();
    await r.hello(0);
    const sub = r.client.subscribe('s1'); // впервые — без курсора
    await until(() => r.sockets[0]!.sent.length >= 2);
    r.sockets[0]!.push({ v: 1, ts: 1, id: r.sockets[0]!.frame(1)['id'], ok: true, data: { resume: { kind: 'snapshot' } } });
    expect(((await sub) as { data?: { resume?: unknown } }).data).toMatchObject({ resume: { kind: 'snapshot' } });
    r.sockets[0]!.push({ v: 1, ts: 1, sessionId: 's1', seq: 7, type: 'event:turn.result' });
    const pending = r.client.cmd({ type: 'cmd:ping' });
    r.sockets[0]!.serverClose();
    await expect(pending).rejects.toMatchObject({ code: 'CLOSED' });
    expect(r.closed).toEqual([{ reconnect: true }]);
    expect(r.client.ready).toBe(false);
    await until(() => r.sockets.length >= 2 && r.sockets[1]!.sent.length >= 1);
    expect(r.sockets[1]!.frame(0)).toMatchObject({ type: 'cmd:hello', proto: 2 });
    const s2 = r.sockets[1]!;
    s2.push({ v: 1, ts: 1, id: s2.frame(0)['id'], ok: true, data: { proto: 2, features: [] } });
    await until(() => s2.sent.length >= 2);
    expect(s2.frame(1)).toMatchObject({ type: 'cmd:session.subscribe', sessionId: 's1', since: 7 }); // догон с курсора
    expect(r.client.generation).toBe(2);
    expect(r.ready).toHaveLength(2);
    r.client.close();
  });

  it('close() клиентом: повтора нет; пока закрыт — команда ждёт и получает TIMEOUT', async () => {
    const r = rig();
    r.client.open();
    await r.hello(0);
    r.client.close();
    expect(r.closed.at(-1)).toEqual({ reconnect: false });
    await sleep(40);
    expect(r.sockets).toHaveLength(1);
    r.client.open();
    await until(() => r.sockets.length >= 2);
    await expect(r.client.cmd({ type: 'cmd:ping' }, { timeoutMs: 20 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    r.client.close();
  });
});

// ─── вход по ключу устройства и спаривание (срез 2 «Доступ», §3.2) ──────────────────────────────────────────

const CHALLENGE = { v: 1, ts: 1, seq: 0, type: 'event:auth.challenge', nonce: 'n'.repeat(32), ttlMs: 60000 };

async function device(): Promise<DeviceSigner & { fingerprint: string }> {
  const keys = await generateDeviceKey();
  return { fingerprint: await deviceFingerprint(await exportDeviceKey(keys.publicKey)), name: 'Телефон · PWA', sign: async (nonce) => Buffer.from(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(`perimeter-hello-v2:${nonce}`))).toString('base64') };
}

describe('HubClient: вход по ключу устройства', () => {
  async function keyRig(signer: DeviceSigner | null, o: { pairing?: PairJoin } = {}) {
    const sockets: FakeSocket[] = [];
    const ready: Array<{ level: number; features: string[]; device?: { id: string; rights: string[] } }> = [];
    const client = new HubClient({
      url: 'wss://hub/ws', retryMs: [5, 20], cmdTimeoutMs: 2000, challengeMs: 500,
      socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; },
      auth: async () => signer, client: { name: 'web', version: 't', platform: 'iOS · Safari' }, ...(o.pairing ? { pairing: o.pairing } : {}),
      onReady: (r) => ready.push(r),
    });
    /** сервер: по вызову — отвечает на hello (готовность) с правами устройства */
    const answer = async (i: number, rights = ['read', 'write', 'perm']) => {
      await until(() => sockets[i]!.sent.length > 0);
      const s = sockets[i]!;
      for (const raw of s.sent) {
        const f = JSON.parse(raw) as ClientFrame;
        if (f['type'] === 'cmd:hello') s.push({ v: 1, ts: 1, id: f['id'], ok: true, data: { proto: 2, features: ['device.auth'], device: { id: signer!.fingerprint, name: signer!.name, rights } } });
      }
      await until(() => client.ready);
    };
    return { client, sockets, ready, answer };
  }

  it('по ключу: ждёт вызова первым кадром, подписывает его, hello с auth; права — из ack', async () => {
    const d = await device();
    const r = await keyRig(d);
    r.client.open();
    await until(() => r.sockets.length === 1 && r.sockets[0]!.opened);
    await sleep(30);
    expect(r.sockets[0]!.sent).toHaveLength(0); // до вызова — тишина: hello не уходит
    r.sockets[0]!.push(CHALLENGE);
    await r.answer(0, ['read']);
    const hello = r.sockets[0]!.frame(0);
    expect(hello).toMatchObject({ type: 'cmd:hello', proto: 2, client: { name: 'web', version: 't', platform: 'iOS · Safari' } });
    const auth = hello['auth'] as { device: string; nonce: string; alg: string; sig: string };
    expect(auth).toMatchObject({ device: d.fingerprint, nonce: 'n'.repeat(32), alg: 'ES256' });
    expect(await verifyDeviceNonce(await (async () => { const k = await generateDeviceKey(); return exportDeviceKey(k.publicKey); })(), 'n'.repeat(32), auth.sig)).toBe(false); // чужим ключом не проверить
    expect(r.client.state).toMatchObject({ ready: true, blocked: null });
    expect([...r.client.rights]).toEqual(['read']);
    expect(r.ready[0]).toMatchObject({ level: 2, features: ['device.auth'], device: { id: d.fingerprint, rights: ['read'] } });
    // состояние можно слушать снаружи (одним объектом до следующего изменения): закрыл клиент — готовности нет, повтора нет
    const seen: boolean[] = [];
    const off = r.client.onState(() => seen.push(r.client.state.ready));
    const before = r.client.state;
    r.client.close();
    off();
    expect(seen).toEqual([false]);
    expect(r.client.state).not.toBe(before);
    expect(r.client.state).toMatchObject({ ready: false, blocked: null });
    expect([...r.client.state.rights]).toEqual(['read']);
  });

  it('ключа нет — blocked no-key: сокет закрыт, вызова не ждёт, hello не шлётся, повтора нет; команды — ClientError', async () => {
    const r = await keyRig(null);
    r.client.open();
    await until(() => r.client.blocked === 'no-key');
    await expect(r.client.cmd({ type: 'cmd:session.list' })).rejects.toMatchObject({ code: 'no-key' });
    await sleep(60);
    expect(r.sockets[0]!.sent).toHaveLength(0);
    expect(r.sockets[0]!.closed).toBe(true);
    expect(r.sockets[0]!.closedByPeer).toBe(false); // закрыл клиент
    expect(r.sockets).toHaveLength(1);
  });

  it('сервер закрыл 4401 — unauthorized, 4402 — revoked: повтора нет; после повторного open() — снова пробует', async () => {
    const d = await device();
    const r = await keyRig(d);
    r.client.open();
    await until(() => r.sockets[0]!.opened);
    r.sockets[0]!.push(CHALLENGE);
    await until(() => r.sockets[0]!.sent.length === 1);
    r.sockets[0]!.serverClose(4401, 'unauthorized');
    await until(() => r.client.blocked === 'unauthorized');
    expect(r.client.state.ready).toBe(false);
    await sleep(60);
    expect(r.sockets).toHaveLength(1);
    await expect(r.client.cmd({ type: 'cmd:ping' })).rejects.toMatchObject({ code: 'unauthorized' });
    r.client.open();
    await until(() => r.sockets.length === 2 && r.sockets[1]!.opened);
    expect(r.client.blocked).toBeNull();
    r.sockets[1]!.push(CHALLENGE);
    await until(() => r.sockets[1]!.sent.length === 1);
    r.sockets[1]!.serverClose(4402, 'device revoked');
    await until(() => r.client.blocked === 'revoked');
  });

  it('отказ на hello (err UNAUTHORIZED) закрывает соединение с той же причиной, что и код 4401', async () => {
    const d = await device();
    const r = await keyRig(d);
    r.client.open();
    await until(() => r.sockets[0]!.opened);
    r.sockets[0]!.push(CHALLENGE);
    await until(() => r.sockets[0]!.sent.length === 1);
    const f = r.sockets[0]!.frame(0);
    r.sockets[0]!.push({ v: 1, ts: 1, id: f['id'], ok: false, code: 'UNAUTHORIZED', message: 'устройство не спарено или отозвано' });
    await until(() => r.client.blocked === 'unauthorized');
    await expect(r.client.cmd({ type: 'cmd:ping' })).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('вызов пришёл раньше, чем клиент дочитал ключ из хранилища (гонка настоящего браузера) — рукопожатие всё равно проходит', async () => {
    const d = await device();
    const sockets: FakeSocket[] = [];
    let release: () => void = () => undefined;
    const ready: boolean[] = [];
    const client = new HubClient({
      url: 'wss://hub/ws', retryMs: [5, 20], cmdTimeoutMs: 2000, challengeMs: 400,
      socket: () => { const s = new FakeSocket(); sockets.push(s); setTimeout(() => s.serverAccept(), 1); return s; },
      // ключ читается долго: дольше, чем идёт вызов
      auth: () => new Promise((r) => { release = () => r(d); }),
      onReady: () => ready.push(true),
    });
    client.open();
    await until(() => sockets.length === 1 && sockets[0]!.opened);
    await sleep(20);
    sockets[0]!.push(CHALLENGE); // вызов уже пришёл — клиента он ждёт
    await sleep(20);
    expect(sockets[0]!.sent).toHaveLength(0);
    release(); // ключ дочитан
    await until(() => sockets[0]!.sent.length === 1);
    const hello = sockets[0]!.frame(0);
    expect((hello['auth'] as { nonce: string }).nonce).toBe('n'.repeat(32));
    sockets[0]!.push({ v: 1, ts: 1, id: hello['id'], ok: true, data: { proto: 2, features: [], device: { id: d.fingerprint, name: d.name, rights: ['read'] } } });
    await until(() => client.ready);
    expect(ready).toEqual([true]);
    expect(client.blocked).toBeNull();
    // второй вызов на том же сокете — не команда: клиент его не ждёт и не запоминает
    sockets[0]!.push({ ...CHALLENGE, nonce: 'x'.repeat(32) });
    await sleep(10);
    expect(client.ready).toBe(true);
  });

  it('вызов не пришёл — соединение закрывается и открывается снова', async () => {
    const d = await device();
    const r = await keyRig(d);
    r.client.open();
    await until(() => r.sockets.length >= 2, 3000);
    expect(r.sockets[0]!.closed).toBe(true);
    expect(r.client.blocked).toBeNull();
  });
});

describe('HubClient: спаривание', () => {
  const join: PairJoin = { pairId: 'p1', secret: 's'.repeat(43), name: 'Телефон · PWA', platform: 'iOS · Safari', pubkey: 'PUBKEY' };
  async function pairRig(o: { joinReply?: 'ok' | 'PAIR_NOT_FOUND' | 'PAIR_TAKEN' } = {}) {
    const d = await device();
    const sockets: FakeSocket[] = [];
    const events: string[] = [];
    const joined: Array<{ code: string; expiresAt: number }> = [];
    const failed: Array<[string, string]> = [];
    /** сервер: на первый вызов — join (один раз), затем hello; hello до подтверждения — err + 4401 */
    let confirm = false;
    let joinedOnce = false;
    const serve = (s: FakeSocket) => {
      void (async () => {
        for (;;) {
          if (s.closed || !sockets.includes(s)) return;
          for (const raw of [...s.sent]) {
            const f = JSON.parse(raw) as ClientFrame;
            if (f['type'] === 'cmd:device.pair.join' && !joinedOnce) {
              joinedOnce = true;
              if (o.joinReply === 'PAIR_NOT_FOUND') s.push({ v: 1, ts: 1, id: f['id'], ok: false, code: 'PAIR_NOT_FOUND', message: 'устарела' });
              else if (o.joinReply === 'PAIR_TAKEN') s.push({ v: 1, ts: 1, id: f['id'], ok: false, code: 'PAIR_TAKEN', message: 'занято' });
              else s.push({ v: 1, ts: 1, id: f['id'], ok: true, data: { code: '042917', expiresAt: Date.now() + 60_000 } });
            } else if (f['type'] === 'cmd:hello' && f['auth']) {
              if (confirm) s.push({ v: 1, ts: 1, id: f['id'], ok: true, data: { proto: 2, features: [], device: { id: d.fingerprint, name: d.name, rights: ['read', 'write', 'perm'] } } });
              else { s.push({ v: 1, ts: 1, id: f['id'], ok: false, code: 'UNAUTHORIZED', message: 'не подтверждено' }); s.serverClose(4401, 'unauthorized'); }
            }
          }
          await sleep(5);
          if (client.ready || client.blocked !== null) return;
        }
      })();
    };
    const client = new HubClient({
      url: 'wss://hub/ws', retryMs: [5, 20], cmdTimeoutMs: 2000, challengeMs: 500,
      // сервер зовёт каждое новое соединение первым кадром и обслуживает его
      socket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        setTimeout(() => { s.serverAccept(); setTimeout(() => { s.push(CHALLENGE); serve(s); }, 1); }, 1);
        return s;
      },
      auth: async () => d, pairing: join,
      onPairJoined: (r) => joined.push(r), onPairFailed: (c, m) => failed.push([c, m]),
      onReady: () => events.push('ready'),
    });
    return { client, sockets, events, joined, failed, confirm: () => { confirm = true; } };
  }

  it('по вызову присоединяется к талону (join до hello), показывает код и ждёт подтверждения повторами; подтверждено — готов', async () => {
    const r = await pairRig();
    r.client.open();
    await until(() => r.joined.length === 1 && r.sockets[0]!.sent.length >= 2);
    expect(r.joined[0]).toEqual({ code: '042917', expiresAt: expect.any(Number) });
    const s0 = r.sockets[0]!;
    const j = s0.frame(0);
    expect(j).toMatchObject({ type: 'cmd:device.pair.join', pairId: 'p1', secret: 's'.repeat(43), pubkey: 'PUBKEY', name: 'Телефон · PWA', platform: 'iOS · Safari' });
    expect(s0.frame(1)).toMatchObject({ type: 'cmd:hello', auth: { device: expect.any(String), nonce: 'n'.repeat(32) } });
    await until(() => r.sockets.length >= 2); // 4401 до подтверждения — не отказ: переподключается
    expect(r.client.blocked).toBeNull();
    r.confirm();
    await until(() => r.client.ready, 4000);
    for (const s of r.sockets.slice(1)) expect(s.sent.filter((raw) => (JSON.parse(raw) as ClientFrame)['type'] === 'cmd:device.pair.join')).toHaveLength(0); // join — один раз за всё спаривание
    expect(r.events).toEqual(['ready']);
    expect(r.failed).toEqual([]);
  });

  it('ссылка не годится — pair-failed с кодом сервера, сокет закрыт, повторов нет', async () => {
    for (const reply of ['PAIR_NOT_FOUND', 'PAIR_TAKEN'] as const) {
      const r = await pairRig({ joinReply: reply });
      r.client.open();
      await until(() => r.client.blocked === 'pair-failed');
      expect(r.failed).toEqual([[reply, reply === 'PAIR_TAKEN' ? 'занято' : 'устарела']]);
      expect(r.joined).toEqual([]);
      await sleep(60);
      expect(r.sockets).toHaveLength(1);
      expect(r.sockets[0]!.sent.some((raw) => (JSON.parse(raw) as ClientFrame)['type'] === 'cmd:hello')).toBe(false);
    }
  });
});
