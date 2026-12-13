// Источник живых данных: элементы ленты хаба → записи пульта, сводки → строки списка, кадры → состояние, команды.
import { describe, expect, it } from 'vitest';
import type { DeviceRight, FeedItem as HubItem, SessionSummaryV2 } from '@perimeter/protocol';
import type { Blocked, ClientFrame, HelloDevice } from '../lib/client';
import { LiveSource, toConsoleItems } from './live';

const item = (kind: string, id: string, seq: number, data: Record<string, unknown>, v = 1): HubItem => ({ id, v, seq, ts: seq * 1000, kind, data } as unknown as HubItem);
const summary = (id: string, extra: Partial<SessionSummaryV2> = {}): SessionSummaryV2 => ({ id, name: `сессия-${id.slice(0, 4)}`, state: 'idle', needs: null, ...extra } as SessionSummaryV2);

function fake(frames: { sessions?: SessionSummaryV2[] } = {}) {
  const sent: ClientFrame[] = [];
  let n = 0;
  const client = {
    cmd: async (f: ClientFrame) => { sent.push(f); return { ok: true, data: f['type'] === 'cmd:session.list' ? { sessions: frames.sessions ?? [] } : f['type'] === 'cmd:session.new' ? { sessionId: 'new-1' } : {} }; },
    subscribe: async (sessionId: string, o?: { since?: number }) => { sent.push({ type: 'cmd:session.subscribe', sessionId, ...o }); return { ok: true }; },
    unsubscribe: async (sessionId: string) => { sent.push({ type: 'cmd:session.unsubscribe', sessionId }); return { ok: true }; },
    lastSeq: () => ++n,
  };
  return { client, sent, source: new LiveSource(client, { env: 'here' }) };
}

describe('toConsoleItems: элементы хаба → записи пульта', () => {
  it('реплика, размышление, ответ; подряд идущие вызовы — одна карточка шагов с диффом правки; служебное мимо', () => {
    const items: HubItem[] = [
      item('user', 'b1', 1, { text: 'привет\n\nвторая строка', truncated: false, status: 'sent' }),
      item('thinking', 'b3', 3, { text: 'думаю', truncated: false }),
      item('text', 'b5', 5, { text: 'ответ', truncated: false }),
      item('tool', 'b7', 7, { callId: 'c1', tool: 'Read', status: 'done', title: '/proj/a.ts', durationMs: 1200 }),
      item('tool', 'b9', 9, { callId: 'c2', tool: 'Edit', status: 'done', title: '/proj/a.ts', durationMs: 300, edit: { path: '/proj/a.ts', added: 2, removed: 1, truncated: false, hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [{ t: 'ctx', text: 'a' }, { t: 'del', text: 'b' }, { t: 'add', text: 'c' }, { t: 'add', text: 'd' }] }] } }),
      item('turn', 'b11', 11, { interrupted: false, isError: false }),
      item('notice', 'b12', 12, { text: 'сессия готова' }),
      item('user', 'b13', 13, { text: 'внутренняя', truncated: false, status: 'sent', internal: true }),
    ];
    const feed = toConsoleItems(items);
    expect(feed.map((f) => f.kind)).toEqual(['you', 'think', 'agent', 'steps']);
    expect(feed[0]).toEqual({ kind: 'you', paragraphs: [['привет'], ['вторая строка']] });
    const steps = feed[3]!;
    const card = steps as { steps: Array<{ res: unknown; diff?: Array<{ sign: string; a: string | null; b: string | null }> }> };
    expect(steps).toMatchObject({ kind: 'steps', title: '2 шага', meta: '· 1 файл · 2 с', added: 2, removed: 1 });
    if (steps.kind !== 'steps') throw new Error('не шаги');
    expect(card.steps[0]).toEqual({ tool: 'Чтение', target: '/proj/a.ts', res: [['ok · 1 с']] });
    expect(card.steps[1]!.res).toEqual([['+2', 'add'], ['−1', 'del'], ['ok · 300 мс']]);
    expect(card.steps[1]!.diff?.map((l) => [l.sign, l.a, l.b])).toEqual([[' ', '1', '1'], ['−', '2', null], ['+', null, '2'], ['+', null, '3']]);
  });

  it('печать: последний ответ помечается «печатает», пока ход идёт; висящие карточки разрешения — в конце', () => {
    const items = [item('text', 'b1', 1, { text: 'печата', truncated: false })];
    expect(toConsoleItems(items)).toEqual([{ kind: 'agent', paragraphs: [['печата']], typing: undefined }]);
    expect(toConsoleItems(items, { typing: true })).toEqual([{ kind: 'agent', paragraphs: [['печата']], typing: true }]);
    expect(toConsoleItems([item('thinking', 'b1', 1, { text: 'x', truncated: false })], { typing: true })[0]).toMatchObject({ kind: 'think' });
    const card = { kind: 'permission' as const, requestId: 'r1', title: 'Разрешить команду?', tag: 'Bash', when: '', command: 'ls', why: '', at: 5 };
    expect(toConsoleItems(items, { pending: [card] }).at(-1)).toEqual(card);
    expect(toConsoleItems([])).toEqual([]);
  });
});

describe('LiveSource', () => {
  it('список сессий — из cmd:session.list; дальше ведётся событиями: created, updated, state, deleted', async () => {
    const f = fake({ sessions: [summary('s-1', { state: 'working', model: 'glm-5.4', profile: 'zai-2' }), summary('s-2', { state: 'waiting_permission' })] });
    await f.source.start();
    expect(f.sent[0]).toMatchObject({ type: 'cmd:session.list' });
    expect(f.source.sessions.map((s) => [s.id, s.state, s.model, s.env, s.urgent])).toEqual([
      ['s-1', 'run', 'zai-2 · glm-5.4', 'here', undefined], ['s-2', 'wait', 'по умолчанию', 'here', true],
    ]);
    f.source.ingest({ type: 'event:session.created', session: summary('s-3', { state: 'initializing' }) });
    expect(f.source.sessions.map((s) => s.id)).toEqual(['s-1', 's-2', 's-3']);
    expect(f.source.sessions[2]?.state).toBe('load');
    f.source.ingest({ type: 'event:session.updated', session: summary('s-3', { name: 'Разбор' }) });
    f.source.ingest({ type: 'event:session.state', sessionId: 's-2', state: 'idle' });
    f.source.ingest({ type: 'event:session.state', sessionId: 's-1', state: 'dead' });
    expect(f.source.sessions.find((s) => s.id === 's-3')?.name).toBe('Разбор');
    const calm = f.source.sessions.find((s) => s.id === 's-2');
    expect(calm?.state).toBe('idle');
    expect(calm && 'urgent' in calm).toBe(false);
    expect(f.source.sessions.find((s) => s.id === 's-1')?.state).toBe('idle');
    f.source.ingest({ type: 'event:session.deleted', sessionId: 's-2' });
    expect(f.source.sessions.map((s) => s.id)).toEqual(['s-1', 's-3']);
  });

  it('открытая сессия: подписка; элементы — по версиям (старая версия не затирает), печать дельтами до готового блока; карточка разрешения приходит и гаснет', async () => {
    const f = fake();
    const seen: number[] = [];
    f.source.subscribe(() => seen.push(1));
    await f.source.open('s-1');
    expect(f.sent[0]).toMatchObject({ type: 'cmd:session.subscribe', sessionId: 's-1' });
    expect(f.source.isOpen('s-1')).toBe(true);
    f.source.ingest({ type: 'event:session.created', session: summary('s-1', { state: 'idle' }) });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('user', 'b1', 1, { text: 'привет', truncated: false, status: 'sent' }) });
    f.source.ingest({ type: 'event:session.state', sessionId: 's-1', state: 'working' });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 5, parts: [{ itemId: 'b4', kind: 'text', delta: 'от' }] });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 6, parts: [{ itemId: 'b4', kind: 'text', delta: 'вет' }] });
    expect(f.source.feed('s-1')).toEqual([{ kind: 'you', paragraphs: [['привет']] }, { kind: 'agent', paragraphs: [['ответ']], typing: true }]);
    await Promise.resolve();
    expect(seen.length).toBeGreaterThanOrEqual(1);
    f.source.ingest({ type: 'event:permission.request', sessionId: 's-1', requestId: 'r-9', toolName: 'Bash', input: { command: 'npm test' }, ts: 7 });
    expect(f.source.feed('s-1').at(-1)).toMatchObject({ kind: 'permission', requestId: 'r-9', tag: 'Bash', command: 'npm test' });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('text', 'b4', 5, { text: 'ответ целиком', truncated: false }) });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('text', 'b4', 5, { text: 'устаревшая версия', truncated: false }, 0) });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 8, parts: [{ itemId: 'b4', kind: 'text', delta: '!' }] });
    f.source.ingest({ type: 'event:permission.result', sessionId: 's-1', requestId: 'r-9', behavior: 'allow' });
    expect(f.source.feed('s-1')).toEqual([{ kind: 'you', paragraphs: [['привет']] }, { kind: 'agent', paragraphs: [['ответ целиком']], typing: true }]);
    expect(f.source.feed('чужая')).toEqual([]);
    await f.source.close('s-1');
    expect(f.sent.at(-1)).toMatchObject({ type: 'cmd:session.unsubscribe', sessionId: 's-1' });
  });

  it('команды пульта уходят хабу; новая сессия — завести, открыть, отправить первую реплику', async () => {
    const f = fake();
    await f.source.send('s-1', 'привет');
    await f.source.respond('s-1', 'r-1', 'allow');
    await f.source.interrupt('s-1');
    await f.source.wake('s-1');
    expect(f.sent.map((x) => x['type'])).toEqual(['cmd:message.send', 'cmd:permission.respond', 'cmd:interrupt', 'cmd:session.wake']);
    expect(f.sent[0]).toMatchObject({ sessionId: 's-1', text: 'привет' });
    expect(f.sent[1]).toMatchObject({ requestId: 'r-1', behavior: 'allow' });
    const made = await f.source.create('сделай', { cwd: '/proj', model: 'glm-5.4' });
    expect(made.sessionId).toBe('new-1');
    // открыть = подписка + снапшот ленты (догон с курсором несёт только новое)
    expect(f.sent.slice(4).map((x) => x['type'])).toEqual(['cmd:session.new', 'cmd:session.subscribe', 'cmd:snapshot.get', 'cmd:message.send']);
    expect(f.sent[4]).toMatchObject({ cwd: '/proj', model: 'glm-5.4' });
    expect(f.sent[7]).toMatchObject({ sessionId: 'new-1', text: 'сделай' });
    expect(f.source.isOpen('new-1')).toBe(true);
  });
});

describe('LiveSource: вход, устройства, спаривание', () => {
  const fp = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';
  function keyed(state: { ready: boolean; generation: number; blocked: Blocked }, o: { keyed?: boolean; rights?: DeviceRight[]; device?: HelloDevice; replies?: Record<string, unknown> } = {}) {
    const sent: ClientFrame[] = [];
    const listeners = new Set<() => void>();
    const client = {
      cmd: async (f: ClientFrame) => { sent.push(f); const r = o.replies?.[String(f['type'])]; if (r instanceof Error) throw r; return { ok: true, data: r ?? {} }; },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
      state: { ready: state.ready, generation: state.generation, blocked: state.blocked, rights: new Set(o.rights ?? []) },
      onState: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
      rights: new Set(o.rights ?? []), device: o.device,
    };
    const source = new LiveSource(client, { keyed: o.keyed });
    return { source, sent, client, fire: () => { for (const fn of listeners) fn(); } };
  }

  it('состояние входа: локальному — local и все права; по ключу — из состояния соединения', () => {
    const local = keyed({ ready: false, generation: 0, blocked: null });
    expect(local.source.access).toBe('local');
    expect(local.source.can('admin')).toBe(true);
    expect(local.source.device).toBeUndefined();
    expect(keyed({ ready: false, generation: 0, blocked: null }, { keyed: true }).source.access).toBe('connecting');
    expect(keyed({ ready: false, generation: 2, blocked: null }, { keyed: true }).source.access).toBe('offline');
    expect(keyed({ ready: true, generation: 2, blocked: null }, { keyed: true }).source.access).toBe('ready');
    for (const [blocked, access] of [['no-key', 'no-key'], ['revoked', 'revoked'], ['unauthorized', 'unauthorized'], ['pair-failed', 'unauthorized']] as const) {
      expect(keyed({ ready: false, generation: 1, blocked }, { keyed: true }).source.access, blocked).toBe(access);
    }
    const phone = keyed({ ready: true, generation: 1, blocked: null }, { keyed: true, rights: ['read', 'write', 'perm'], device: { id: fp, name: 'Телефон · PWA', rights: ['read', 'write', 'perm'] } });
    expect(phone.source.can('write')).toBe(true);
    expect(phone.source.can('perm')).toBe(true);
    expect(phone.source.can('admin')).toBe(false);
    expect(phone.source.device).toMatchObject({ id: fp, name: 'Телефон · PWA' });
    // вне соединения (ещё не вошёл) у устройства прав нет
    expect(keyed({ ready: false, generation: 0, blocked: null }, { keyed: true, rights: [] }).source.can('read')).toBe(false);
  });

  it('устройства: список из реестра, отзыв, талон, подтверждение, отмена — команды хабу; событие талона — по pairId и подписчикам', async () => {
    const device = { id: fp, name: 'Телефон · PWA', platform: 'iOS · Safari', rights: ['read', 'write', 'perm'], pairedAt: 1, lastSeenAt: 2, current: true };
    const ticket = { pairId: 'p1', url: 'https://perimeter.example/pair#p=p1&s=x', code: '042917', expiresAt: 5 };
    const f = keyed({ ready: true, generation: 1, blocked: null }, {
      replies: {
        'cmd:device.list': { devices: [device] }, 'cmd:device.pair.start': ticket, 'cmd:device.pair.confirm': { device: { ...device, current: false } },
        'cmd:device.list:bad': new Error('x'),
      },
    });
    expect(await f.source.devices()).toEqual([device]);
    await f.source.revokeDevice(fp);
    expect(await f.source.startPairing('Телефон')).toMatchObject({ pairId: 'p1', code: '042917' });
    expect(await f.source.confirmPairing('p1', ['read'])).toMatchObject({ id: fp, current: false });
    await f.source.cancelPairing('p1');
    expect(f.sent.map((x) => [x['type'], x['deviceId'] ?? x['pairId'] ?? x['name'] ?? x['rights']])).toEqual([
      ['cmd:device.list', undefined], ['cmd:device.revoke', fp], ['cmd:device.pair.start', 'Телефон'], ['cmd:device.pair.confirm', 'p1'], ['cmd:device.pair.cancel', 'p1'],
    ]);
    expect(f.sent[3]).toEqual({ type: 'cmd:device.pair.confirm', pairId: 'p1', rights: ['read'] });
    expect(f.sent[2]).toEqual({ type: 'cmd:device.pair.start', name: 'Телефон' });
    expect(f.source.pairing('p1')).toBeUndefined();
    let notes = 0;
    const off = f.source.subscribe(() => { notes++; });
    f.source.ingest({ type: 'event:device.pair', pair: { pairId: 'p1', phase: 'started', code: '042917', expiresAt: 5 } });
    expect(f.source.pairing('p1')).toMatchObject({ phase: 'started' });
    f.source.ingest({ type: 'event:device.pair', pair: { pairId: 'p1', phase: 'joined', device: { name: 'Телефон · PWA' } } });
    expect(f.source.pairing('p1')).toMatchObject({ phase: 'joined', device: { name: 'Телефон · PWA' } });
    await new Promise((r) => setTimeout(r, 0)); // уведомление подписчиков — микрозадачей, одним на пачку кадров
    expect(notes).toBe(1);
    f.source.ingest({ type: 'event:device.pair', pair: undefined });
    f.source.ingest({ type: 'event:совсем-новое' });
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toBe(1);
    f.fire();
    f.source.ingest({ type: 'event:device.pair', pair: { pairId: 'p1', phase: 'cancelled' } });
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toBe(2); // состояние соединения и событие талона в одном тике — одно уведомление: подписчики читают состояние, а не считают кадры
    expect(f.source.pairing('p1')).toMatchObject({ phase: 'cancelled' });
    f.fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toBe(3); // одно только состояние соединения — тоже уведомление
    off();
    // отказ хаба — команда бросает: список устройств не подменяется пустым
    await expect(keyed({ ready: true, generation: 1, blocked: null }, { keyed: true, replies: { 'cmd:device.list': { devices: 'не то' } } }).source.devices()).rejects.toThrow();
  });
});
