// Клиент протокола v2: рукопожатие уровня 2, команды по id, события и курсоры, переподключение с подписками по since.
import { describe, expect, it } from 'vitest';
import { ClientError, HubClient, type ClientFrame, type SocketLike } from './client';

class FakeSocket implements SocketLike {
  sent: string[] = [];
  opened = false;
  closedByPeer = false;
  private open?: () => void;
  private msg?: (d: string) => void;
  private closeFn?: () => void;
  send(d: string): void { this.sent.push(d); }
  close(): void { this.closedByPeer = false; this.closeFn?.(); }
  onOpen(fn: () => void): void { this.open = fn; }
  onMessage(fn: (d: string) => void): void { this.msg = fn; }
  onClose(fn: () => void): void { this.closeFn = fn; }
  frame(i: number): ClientFrame { return JSON.parse(this.sent[i]!) as ClientFrame; }
  push(f: ClientFrame): void { this.msg?.(JSON.stringify(f)); }
  /** сервер принял соединение */
  serverAccept(): void { this.opened = true; this.open?.(); }
  /** сервер закрыл соединение */
  serverClose(): void { this.closedByPeer = true; this.closeFn?.(); }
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
    r.client.close();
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
