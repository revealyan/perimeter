// Источник живых данных: элементы ленты хаба → записи пульта, сводки → строки списка, кадры → состояние, команды;
// проекты (список, event:projects, команды) и перезапуск после переподключения; панели (Э3-1: файлы, git, порты,
// нагрузка — команды хоста и разбор ответов, право по таблице протокола); терминал (Э3-2: команды term.*, поток
// event:term.output/exit — подписчикам onTerm без рендера, пришедшее до подписки — первым делом); браузер (Э3-3:
// команды rb.*, поток event:rb.frame/state/exit — подписчикам onRb, до подписки — последний кадр и state).
import { describe, expect, it } from 'vitest';
import type { DeviceRight, FeedItem as HubItem, SessionSummaryV2 } from '@perimeter/protocol';
import { ClientError, type Blocked, type ClientFrame, type ClientState, type HelloDevice } from '../lib/client';
import { FS_READ_MAX_BYTES, panelRight } from '../lib/panels';
import { LiveSource, PROJECT_CREATE_TIMEOUT_MS, toConsoleItems } from './live';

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

  it('состояние входа: локальному — local и все права (пока хаб не отвечает — честно «подключаемся…»/«нет связи»); по ключу — из состояния соединения', () => {
    const local = keyed({ ready: true, generation: 1, blocked: null });
    expect(local.source.access).toBe('local');
    expect(local.source.can('admin')).toBe(true);
    expect(local.source.device).toBeUndefined();
    // webview раньше хаба: соединения ещё не было; обрыв — связи нет
    expect(keyed({ ready: false, generation: 0, blocked: null }).source.access).toBe('connecting');
    expect(keyed({ ready: false, generation: 2, blocked: null }).source.access).toBe('offline');
    // транспорт без состояния (мост, подставные) — доверие транспорта
    expect(new LiveSource({ cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1 }).access).toBe('local');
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
    // событие талона — одно уведомление; готовность с новым поколением — источник сам перечитал списки (второе, по ответу)
    expect(notes).toBe(3);
    expect(f.source.pairing('p1')).toMatchObject({ phase: 'cancelled' });
    expect(f.sent.filter((x) => x['type'] === 'cmd:session.list').length).toBe(1); // автозапуск по готовности — один
    f.fire();
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toBe(4); // одно только состояние соединения — тоже уведомление; список не перечитывается: поколение то же
    expect(f.sent.filter((x) => x['type'] === 'cmd:session.list').length).toBe(1);
    off();
    // отказ хаба — команда бросает: список устройств не подменяется пустым
    await expect(keyed({ ready: true, generation: 1, blocked: null }, { keyed: true, replies: { 'cmd:device.list': { devices: 'не то' } } }).source.devices()).rejects.toThrow();
  });
});

describe('LiveSource: проекты', () => {
  const demo = { id: 'p-demo', name: 'demo', path: '/srv/projects/demo', model: 'glm-5.4', permissionMode: 'plan' };
  const shop = { id: 'p-shop', name: 'Магазин', path: '/srv/projects/shop' };
  function withProjects(o: { sessions?: SessionSummaryV2[]; projects?: unknown; failList?: boolean } = {}) {
    const sent: ClientFrame[] = [];
    const client = {
      cmd: async (f: ClientFrame, _o?: unknown) => {
        sent.push(f);
        if (f['type'] === 'cmd:session.list') return { ok: true, data: { sessions: o.sessions ?? [] } };
        if (f['type'] === 'cmd:session.new') return { ok: true, data: { sessionId: 'new-1' } };
        if (f['type'] === 'cmd:project.list') { if (o.failList) throw new Error('PROJECT_LIST: отказ'); return { ok: true, data: { projects: o.projects ?? [] } }; }
        if (f['type'] === 'cmd:project.create') return { ok: true, data: { project: { ...demo, id: 'p-new' }, action: 'created', path: '/srv/projects/new' } };
        if (f['type'] === 'cmd:project.inspect') return { ok: true, data: { path: '/srv/projects/demo', inStorage: true, exists: false, isDir: false, empty: true, plan: 'create' } };
        if (f['type'] === 'cmd:project.scan') return { ok: true, data: { storage: { root: '/srv/projects', exists: true, freeBytes: 5e9 }, projects: [{ ...demo, exists: true, inStorage: true, git: { origin: 'git@x/y.git', branch: 'main', changed: 2 } }], orphans: ['lost'] } };
        if (f['type'] === 'cmd:project.mkdir') return { ok: true, data: { project: demo } };
        if (f['type'] === 'cmd:storage.set') return { ok: true, data: { storage: { root: String(f['root']), exists: true } } };
        return { ok: true, data: {} };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    };
    return { client, sent, source: new LiveSource(client, { env: 'vps' }) };
  }

  it('start: сессии и проекты — двумя командами; project: id из сводки; event:projects заменяет список и битые записи отбрасывает', async () => {
    const f = withProjects({ sessions: [summary('s-1', { projectId: 'p-demo' }), summary('s-2'), summary('s-3', { projectId: 'p-gone' })], projects: [demo, shop] });
    await f.source.start();
    expect(f.sent.map((x) => x['type'])).toEqual(['cmd:session.list', 'cmd:project.list']);
    expect(f.source.projects.map((p) => p.name)).toEqual(['demo', 'Магазин']);
    expect(f.source.sessions.map((s) => s.project)).toEqual(['p-demo', null, 'p-gone']);
    expect(f.source.storageInfo).toBeUndefined();
    let notes = 0;
    f.source.subscribe(() => { notes++; });
    f.source.ingest({ type: 'event:projects', projects: [{ id: 'p-shop', name: 'Магазин', path: '/srv/projects/shop' }, { id: 7 }, { id: 'p-x' }] });
    await new Promise((r) => setTimeout(r, 0));
    expect(notes).toBe(1);
    expect(f.source.projects.map((p) => [p.id, p.name])).toEqual([['p-shop', 'Магазин']]);
    // второй start — список заново (удалённые пока не было связи уходят)
    f.source.ingest({ type: 'event:session.created', session: summary('s-4') });
    expect(f.source.sessions.length).toBe(4);
    await f.source.start();
    expect(f.source.sessions.map((s) => s.id)).toEqual(['s-1', 's-2', 's-3']);
  });

  it('отказ project.list не топит список сессий: прошлые проекты остаются', async () => {
    const f = withProjects({ sessions: [summary('s-1')] });
    await f.source.start();
    f.source.ingest({ type: 'event:projects', projects: [demo] });
    expect(f.source.projects.length).toBe(1);
    const g = withProjects({ sessions: [summary('s-1')], failList: true });
    await g.source.start();
    expect(g.source.loaded).toBe(true);
    expect(g.source.sessions.map((s) => s.id)).toEqual(['s-1']);
    expect(g.source.projects).toEqual([]);
  });

  it('новая сессия в проекте — projectId в кадре (без папки: её подставит хаб); без проекта — как раньше', async () => {
    const f = withProjects();
    await f.source.create('привет', { projectId: 'p-demo', model: 'glm-5.4', profile: 'zai2', name: 'Привет' });
    expect(f.sent[0]).toEqual({ type: 'cmd:session.new', projectId: 'p-demo', model: 'glm-5.4', profile: 'zai2', name: 'Привет' });
    await f.source.create('ещё', { cwd: '/tmp/x' });
    expect(f.sent[3]).toEqual({ type: 'cmd:session.new', cwd: '/tmp/x' });
  });

  it('команды проектов уходят хабу: inspect, create (долгий таймаут), scan, mkdir, rename, delete, storage.set; StorageInfo и список — из ответов', async () => {
    const f = withProjects();
    const timeouts: unknown[] = [];
    const cmd = f.client.cmd;
    f.client.cmd = async (fr, o) => { timeouts.push(o); return cmd(fr, o); };
    expect(await f.source.inspectProject({ source: 'empty', slug: 'demo' })).toMatchObject({ plan: 'create', path: '/srv/projects/demo' });
    const made = await f.source.createProject({ source: 'empty', slug: 'new', name: 'new', model: 'glm-5.4' });
    expect(made).toMatchObject({ action: 'created', path: '/srv/projects/new', project: { id: 'p-new', name: 'demo' } });
    expect(timeouts[1]).toEqual({ timeoutMs: PROJECT_CREATE_TIMEOUT_MS }); // клон — до 10 минут
    expect(f.sent[1]).toEqual({ type: 'cmd:project.create', source: 'empty', slug: 'new', name: 'new', model: 'glm-5.4' });
    const scan = await f.source.scanProjects();
    expect(scan.orphans).toEqual(['lost']);
    expect(scan.projects[0]).toMatchObject({ exists: true, git: { branch: 'main', changed: 2 } });
    expect(f.source.storageInfo).toEqual({ root: '/srv/projects', exists: true, freeBytes: 5e9 });
    expect(await f.source.mkdirProject('p-demo')).toMatchObject({ id: 'p-demo' });
    await f.source.renameProject('p-demo', 'Демо');
    await f.source.deleteProject('p-demo');
    expect(await f.source.setStorage('/srv/other')).toEqual({ root: '/srv/other', exists: true });
    expect(f.source.storageInfo?.root).toBe('/srv/other');
    expect(f.sent.slice(2).map((x) => x['type'])).toEqual(['cmd:project.scan', 'cmd:project.mkdir', 'cmd:project.rename', 'cmd:project.delete', 'cmd:storage.set']);
    expect(f.sent[4]).toEqual({ type: 'cmd:project.rename', projectId: 'p-demo', name: 'Демо' });
    expect(f.sent[6]).toEqual({ type: 'cmd:storage.set', root: '/srv/other' });
    // отказ хаба — ClientError с кодом, форма переведёт словами
    const bad = withProjects();
    bad.client.cmd = async () => { throw new ClientError('PROJECT_EXISTS', 'PROJECT_EXISTS: проект «demo» уже есть'); };
    await expect(bad.source.createProject({ source: 'empty', slug: 'demo', name: 'demo' })).rejects.toMatchObject({ code: 'PROJECT_EXISTS' });
  });

  it('переподключение: обрыв → готовность с новым поколением → список перечитан сам; пока не готово — не перечитывает; таймаут при готовом — повтор', async () => {
    let generation = 0;
    let ready = false;
    const listeners = new Set<() => void>();
    let fail = 0;
    const f = withProjects({ sessions: [summary('s-1')], projects: [demo] });
    const cmd = f.client.cmd;
    f.client.cmd = async (fr, o) => { if (fail > 0) { fail--; f.sent.push(fr); throw new ClientError('TIMEOUT', 'TIMEOUT: сервер не ответил'); } return cmd(fr, o); };
    const client = {
      cmd: f.client.cmd, subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
      get state(): ClientState { return { ready, generation, blocked: null, rights: new Set<string>() } as unknown as ClientState; },
      onState: (fn: () => void) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    };
    const source = new LiveSource(client as unknown as ConstructorParameters<typeof LiveSource>[0], { env: 'vps' });
    expect(f.sent).toEqual([]); // ещё ничего: соединение не готово, явного start() не было
    generation = 1; ready = true;
    for (const fn of listeners) fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(f.sent.map((x) => x['type'])).toEqual(['cmd:session.list', 'cmd:project.list']);
    expect(source.loaded).toBe(true);
    expect(source.sessions.map((s) => s.id)).toEqual(['s-1']);
    // то же состояние снова — без перечитывания
    for (const fn of listeners) fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(f.sent.length).toBe(2);
    // обрыв: сессию удалили, пока связи не было; готовность вернулась с новым поколением — список с сервера
    ready = false;
    for (const fn of listeners) fn();
    source.ingest({ type: 'event:session.created', session: summary('s-2') });
    expect(source.sessions.length).toBe(2);
    generation = 2; ready = true;
    for (const fn of listeners) fn();
    await new Promise((r) => setTimeout(r, 0));
    expect(f.sent.length).toBe(4);
    expect(source.sessions.map((s) => s.id)).toEqual(['s-1']);
    // старт в полёте — команды не дублируются (повторный start ждёт тот же запрос)
    const a = source.start();
    const b = source.start();
    await Promise.all([a, b]);
    expect(f.sent.length).toBe(6);
    // таймаут при готовом соединении — повтор с паузой (обе команды уходят, список снова получен)
    fail = 1;
    const t0 = Date.now();
    await expect(source.start()).rejects.toMatchObject({ code: 'TIMEOUT' });
    await new Promise((r) => setTimeout(r, 2300));
    expect(f.sent.length).toBe(10);
    expect(source.loaded).toBe(true);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(2000);
  });
});

describe('LiveSource: панели (Э3-1)', () => {
  const fsList = { root: '/srv/demo', path: 'src', entries: [{ name: 'inner', kind: 'dir', size: 0, mtimeMs: 2 }, { name: 'a.ts', kind: 'file', size: 21, mtimeMs: 1 }], truncated: false, total: 2 };
  const fsRead = { path: 'src/a.ts', size: 21, mtimeMs: 3, truncated: false, binary: false, content: 'export const a = 10;\n', encoding: 'utf-8' };
  const git = { root: '/srv/demo', branch: 'main', files: [{ path: 'src/a.ts', status: 'M', xy: ' M' }, { path: 'src/new.txt', status: '??', xy: '??' }] };
  const replies: Record<string, unknown> = {
    'cmd:fs.list': fsList, 'cmd:fs.read': fsRead, 'cmd:git.status': git,
    'cmd:net.ports': { ports: [{ port: 5173, host: '::1', process: 'node', pid: 1 }, { port: 3000, host: '127.0.0.1' }] },
    'cmd:sys.stats': { load1: 0.5, cores: 4, memTotal: 1000, memFree: 400, uptimeSec: 7, diskFree: 123_456 },
  };
  function withPanels(o: { fail?: Record<string, Error> } = {}) {
    const sent: ClientFrame[] = [];
    const client = {
      cmd: async (f: ClientFrame) => {
        sent.push(f);
        const e = o.fail?.[String(f['type'])];
        if (e) throw e;
        return { ok: true, data: replies[String(f['type'])] ?? {} };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    };
    return { client, sent, source: new LiveSource(client, { env: 'vps' }) };
  }

  it('файлы: cmd:fs.list с путём (по умолчанию — корень) и cmd:fs.read с лимитом — кадры и разбор ответов хоста', async () => {
    const f = withPanels();
    expect(await f.source.fsList('s-1')).toEqual(fsList);
    expect(f.sent[0]).toEqual({ type: 'cmd:fs.list', sessionId: 's-1', path: '' });
    expect(await f.source.fsList('s-1', 'src')).toEqual(fsList);
    expect(f.sent[1]).toEqual({ type: 'cmd:fs.list', sessionId: 's-1', path: 'src' });
    expect(await f.source.fsRead('s-1', 'src/a.ts')).toEqual(fsRead);
    expect(f.sent[2]).toEqual({ type: 'cmd:fs.read', sessionId: 's-1', path: 'src/a.ts', maxBytes: FS_READ_MAX_BYTES });
    await f.source.fsRead('s-1', 'src/a.ts', 1024);
    expect(f.sent[3]).toMatchObject({ type: 'cmd:fs.read', maxBytes: 1024 });
    // битый ответ — пустой, не исключение
    expect(await new LiveSource({ cmd: async () => ({ ok: true, data: {} }), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1 }).fsList('s-1', 'x')).toEqual({ root: '', path: '', entries: [], truncated: false, total: 0 });
  });

  it('изменения, приложение, нагрузка: команды без лишних полей; порты — по возрастанию; отказ хоста — ClientError с его кодом', async () => {
    const f = withPanels();
    expect(await f.source.gitStatus('s-1')).toEqual(git);
    expect(f.sent[0]).toEqual({ type: 'cmd:git.status', sessionId: 's-1' });
    expect(await f.source.netPorts()).toEqual([{ port: 3000, host: '127.0.0.1' }, { port: 5173, host: '::1', process: 'node', pid: 1 }]);
    expect(f.sent[1]).toEqual({ type: 'cmd:net.ports' });
    expect(await f.source.sysStats()).toEqual({ load1: 0.5, cores: 4, memTotal: 1000, memFree: 400, uptimeSec: 7, diskFree: 123_456 });
    expect(f.sent[2]).toEqual({ type: 'cmd:sys.stats' });
    // отказ хоста (выход за корень, нет права) — как есть: карточка покажет словами по коду
    const g = withPanels({ fail: { 'cmd:fs.list': new ClientError('OUTSIDE_ROOT', 'путь вне папки сессии: ..'), 'cmd:fs.read': new ClientError('UNAUTHORIZED', 'устройству не положено право «read»', { right: 'read' }) } });
    await expect(g.source.fsList('s-1', '..')).rejects.toMatchObject({ code: 'OUTSIDE_ROOT' });
    await expect(g.source.fsRead('s-1', 'a.ts')).rejects.toMatchObject({ code: 'UNAUTHORIZED', data: { right: 'read' } });
  });

  it('право на панели — по таблице протокола (чтение): локальному можно, устройству без read — нет, с read — да', () => {
    for (const c of ['cmd:fs.list', 'cmd:fs.read', 'cmd:git.status', 'cmd:net.ports', 'cmd:sys.stats'] as const) expect(panelRight(c)).toBe('read');
    const fp = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';
    const local = new LiveSource({ cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1 });
    expect(local.can(panelRight('cmd:fs.list')!)).toBe(true);
    const phone = new LiveSource({
      cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
      state: { ready: true, generation: 1, blocked: null, rights: new Set(['read']) }, rights: new Set<DeviceRight>(['read']), device: { id: fp, name: 'Телефон', rights: ['read'] },
    }, { keyed: true });
    expect(phone.can(panelRight('cmd:net.ports')!)).toBe(true);
    const writer = new LiveSource({
      cmd: async () => ({}), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1,
      state: { ready: true, generation: 1, blocked: null, rights: new Set(['write']) }, rights: new Set<DeviceRight>(['write']), device: { id: fp, name: 'Пульт', rights: ['write'] },
    }, { keyed: true });
    expect(writer.can(panelRight('cmd:fs.read')!)).toBe(false);
  });
});

describe('LiveSource: терминал (Э3-2)', () => {
  const info = { termId: 't-1', shell: '/bin/bash', cwd: '', mode: 'pipe', alive: true };
  function withTerm(o: { replies?: Record<string, unknown>; fail?: Record<string, Error> } = {}) {
    const sent: ClientFrame[] = [];
    let notified = 0;
    const client = {
      cmd: async (f: ClientFrame) => {
        sent.push(f);
        const e = o.fail?.[String(f['type'])];
        if (e) throw e;
        return { ok: true, data: o.replies?.[String(f['type'])] ?? (String(f['type']) === 'cmd:term.open' ? info : String(f['type']) === 'cmd:term.list' ? { terms: [info] } : String(f['type']) === 'cmd:term.attach' ? { ...info, scrollback: 'старое' } : {}) };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    };
    const source = new LiveSource(client, { env: 'vps' });
    source.subscribe(() => { notified++; });
    return { source, sent, notified: () => notified };
  }
  const out = (termId: string, data: string, seq = 0): ClientFrame => ({ v: 1, ts: 1, seq, type: 'event:term.output', termId, data });
  const exit = (termId: string, code: number | null): ClientFrame => ({ v: 1, ts: 1, seq: 0, type: 'event:term.exit', termId, code });

  it('команды: open (cols/rows, cwd — только когда задан), attach, list, input, resize, close — кадры хосту и разбор ответов; отказ — ClientError с кодом', async () => {
    const f = withTerm();
    expect(await f.source.termOpen('s-1', 100, 30)).toEqual(info);
    expect(f.sent[0]).toEqual({ type: 'cmd:term.open', sessionId: 's-1', cols: 100, rows: 30 });
    await f.source.termOpen('s-1', 80, 24, 'src');
    expect(f.sent[1]).toEqual({ type: 'cmd:term.open', sessionId: 's-1', cols: 80, rows: 24, cwd: 'src' });
    expect(await f.source.termAttach('s-1', 't-1')).toEqual({ ...info, scrollback: 'старое' });
    expect(f.sent[2]).toEqual({ type: 'cmd:term.attach', sessionId: 's-1', termId: 't-1' });
    expect(await f.source.termList('s-1')).toEqual([info]);
    expect(f.sent[3]).toEqual({ type: 'cmd:term.list', sessionId: 's-1' });
    await f.source.termInput('s-1', 't-1', 'echo hi\r');
    expect(f.sent[4]).toEqual({ type: 'cmd:term.input', sessionId: 's-1', termId: 't-1', data: 'echo hi\r' });
    await f.source.termResize('s-1', 't-1', 120, 40);
    expect(f.sent[5]).toEqual({ type: 'cmd:term.resize', sessionId: 's-1', termId: 't-1', cols: 120, rows: 40 });
    await f.source.termClose('s-1', 't-1');
    expect(f.sent[6]).toEqual({ type: 'cmd:term.close', sessionId: 's-1', termId: 't-1' });
    // ответ без termId — ошибка (хаб не вернул терминал); отказ хоста — как есть
    const bad = withTerm({ replies: { 'cmd:term.open': { mode: 'pipe' } } });
    await expect(bad.source.termOpen('s-1', 80, 24)).rejects.toThrow(/не вернул терминал/);
    const gone = withTerm({ fail: { 'cmd:term.attach': new ClientError('TERM_NOT_FOUND', 'нет терминала t-1') } });
    await expect(gone.source.termAttach('s-1', 't-1')).rejects.toMatchObject({ code: 'TERM_NOT_FOUND' });
    // список без сессии — как есть (cmd:term.list без sessionId — уровень 1)
    const bare = withTerm();
    await bare.source.termList('');
    expect(bare.sent[0]).toEqual({ type: 'cmd:term.list', sessionId: '' });
  });

  it('поток: output/exit уходят подписчикам onTerm(termId) без уведомления рендера; до подписки — копится и отдаётся первым; отписка', () => {
    const f = withTerm();
    const got: Array<Record<string, unknown>> = [];
    // ещё до подписки: output копится (не более лимита), exit без подписчика — просто убирает копию
    f.source.ingest(out('t-1', 'приглашение'));
    f.source.ingest(out('t-2', 'чужой'));
    f.source.ingest(out('t-1', ' хвост', 0));
    expect(f.notified()).toBe(0);
    const off = f.source.onTerm('t-1', (ev) => got.push(ev as Record<string, unknown>));
    expect(got).toEqual([{ type: 'output', termId: 't-1', data: 'приглашение' }, { type: 'output', termId: 't-1', data: ' хвост' }]); // пришедшее до подписки — первым делом
    f.source.ingest(out('t-1', 'дальше'));
    f.source.ingest(exit('t-1', 3));
    expect(got.slice(-2)).toEqual([{ type: 'output', termId: 't-1', data: 'дальше' }, { type: 'exit', termId: 't-1', code: 3 }]);
    expect(f.notified()).toBe(0); // поток терминала — не состояние React
    // второй подписчик того же терминала получает тоже; чужой termId — не получает
    const other: unknown[] = [];
    f.source.onTerm('t-1', (ev) => other.push(ev));
    const stranger: unknown[] = [];
    f.source.onTerm('t-9', (ev) => stranger.push(ev));
    f.source.ingest(out('t-1', 'всем'));
    expect(other).toEqual([{ type: 'output', termId: 't-1', data: 'всем' }]);
    expect(stranger).toEqual([]);
    expect(got.at(-1)).toEqual({ type: 'output', termId: 't-1', data: 'всем' });
    off();
    f.source.ingest(out('t-1', 'после отписки'));
    expect(got).toHaveLength(5);
    expect(other.at(-1)).toEqual({ type: 'output', termId: 't-1', data: 'после отписки' });
    // кадр без termId — не наш; exit до подписки не копится, но и не роняет
    f.source.ingest({ type: 'event:term.output', data: 'x' });
    f.source.ingest(exit('t-3', null));
    const late: unknown[] = [];
    f.source.onTerm('t-3', (ev) => late.push(ev));
    expect(late).toEqual([]);
    expect(f.notified()).toBe(0);
  });

  it('поколение соединения — из состояния клиента: после обрыва карточка переподключается (ключ тела)', () => {
    const client = { cmd: async () => ({ ok: true, data: {} }), subscribe: async () => ({}), unsubscribe: async () => ({}), lastSeq: () => -1 };
    expect(new LiveSource(client, { env: 'vps' }).connGeneration).toBe(0);
    const st = { ready: true, generation: 3, blocked: null, rights: new Set<DeviceRight>() };
    expect(new LiveSource({ ...client, state: st }, { env: 'vps' }).connGeneration).toBe(3);
  });
});

describe('LiveSource: браузер (Э3-3)', () => {
  const info = { rbId: 'r-1', url: 'https://example.com/', title: 'Пример', width: 640, height: 480 };
  function withRb(o: { replies?: Record<string, unknown>; fail?: Record<string, Error> } = {}) {
    const sent: ClientFrame[] = [];
    let notified = 0;
    const client = {
      cmd: async (f: ClientFrame) => {
        sent.push(f);
        const e = o.fail?.[String(f['type'])];
        if (e) throw e;
        return { ok: true, data: o.replies?.[String(f['type'])] ?? (String(f['type']) === 'cmd:rb.open' || String(f['type']) === 'cmd:rb.attach' ? info : String(f['type']) === 'cmd:rb.list' ? { browsers: [info] } : {}) };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    };
    const source = new LiveSource(client, { env: 'vps' });
    source.subscribe(() => { notified++; });
    return { source, sent, notified: () => notified };
  }
  const frame = (rbId: string, data: string): ClientFrame => ({ v: 1, ts: 1, seq: 0, type: 'event:rb.frame', rbId, data, width: 640, height: 480 });
  const state = (rbId: string, url: string): ClientFrame => ({ v: 1, ts: 1, seq: 0, type: 'event:rb.state', rbId, url, title: '', loading: false });
  const exit = (rbId: string, reason?: string): ClientFrame => ({ v: 1, ts: 1, seq: 0, type: 'event:rb.exit', rbId, ...(reason ? { reason } : {}) });

  it('команды: open (размер, адрес/качество/ackFrames — только когда заданы), attach (по умолчанию с подтверждением), list, ack (ответ не важен), navigate, input (форма rbInputSchema), resize, close', async () => {
    const f = withRb();
    expect(await f.source.rbOpen({ width: 640, height: 480, ackFrames: true })).toEqual(info);
    expect(f.sent[0]).toEqual({ type: 'cmd:rb.open', width: 640, height: 480, ackFrames: true });
    await f.source.rbOpen({ width: 800, height: 600, url: 'example.com', quality: 50 });
    expect(f.sent[1]).toEqual({ type: 'cmd:rb.open', width: 800, height: 600, url: 'example.com', quality: 50 });
    expect(await f.source.rbAttach('r-1')).toEqual(info);
    expect(f.sent[2]).toEqual({ type: 'cmd:rb.attach', rbId: 'r-1', ackFrames: true });
    await f.source.rbAttach('r-1', false);
    expect(f.sent[3]).toEqual({ type: 'cmd:rb.attach', rbId: 'r-1' }); // без подтверждений — флага нет
    expect(await f.source.rbList()).toEqual([info]);
    expect(f.sent[4]).toEqual({ type: 'cmd:rb.list' });
    await f.source.rbAck('r-1');
    expect(f.sent[5]).toEqual({ type: 'cmd:rb.ack', rbId: 'r-1' });
    await f.source.rbNavigate('r-1', { url: 'a.test' });
    expect(f.sent[6]).toEqual({ type: 'cmd:rb.navigate', rbId: 'r-1', url: 'a.test' });
    await f.source.rbNavigate('r-1', { action: 'back' });
    expect(f.sent[7]).toEqual({ type: 'cmd:rb.navigate', rbId: 'r-1', action: 'back' });
    await f.source.rbInput('r-1', { kind: 'mouse', type: 'down', x: 1, y: 2, button: 'left', clickCount: 2 });
    expect(f.sent[8]).toEqual({ type: 'cmd:rb.input', rbId: 'r-1', input: { kind: 'mouse', type: 'down', x: 1, y: 2, button: 'left', clickCount: 2 } });
    await f.source.rbResize('r-1', 800, 600);
    expect(f.sent[9]).toEqual({ type: 'cmd:rb.resize', rbId: 'r-1', width: 800, height: 600 });
    await f.source.rbClose('r-1');
    expect(f.sent[10]).toEqual({ type: 'cmd:rb.close', rbId: 'r-1' });
    // ответ без rbId — ошибка; отказ хоста — ClientError с кодом; ack при отказе не роняет (подтверждение — не критично)
    const bad = withRb({ replies: { 'cmd:rb.open': { url: 'x' } } });
    await expect(bad.source.rbOpen({ width: 640, height: 480 })).rejects.toThrow(/не вернул браузер/);
    const gone = withRb({ fail: { 'cmd:rb.attach': new ClientError('RB_NOT_FOUND', 'закрыт') } });
    await expect(gone.source.rbAttach('r-1')).rejects.toMatchObject({ code: 'RB_NOT_FOUND' });
    const noAck = withRb({ fail: { 'cmd:rb.ack': new ClientError('TIMEOUT', 'нет ответа') } });
    await expect(noAck.source.rbAck('r-1')).resolves.toBeUndefined();
  });

  it('поток: frame/state/exit — подписчикам onRb(rbId) без уведомления рендера; до подписки — последний кадр и state (старые кадры не копятся); отписка', () => {
    const f = withRb();
    const got: Array<Record<string, unknown>> = [];
    f.source.ingest(frame('r-1', 'кадр-1'));
    f.source.ingest(frame('r-1', 'кадр-2'));
    f.source.ingest(frame('r-2', 'чужой'));
    f.source.ingest(state('r-1', 'https://a.b/'));
    expect(f.notified()).toBe(0);
    const off = f.source.onRb('r-1', (ev) => got.push(ev as Record<string, unknown>));
    expect(got).toEqual([{ type: 'frame', rbId: 'r-1', data: 'кадр-2', width: 640, height: 480 }, { type: 'state', rbId: 'r-1', url: 'https://a.b/', title: '', loading: false }]); // последний кадр + state
    f.source.ingest(frame('r-1', 'кадр-3'));
    f.source.ingest(exit('r-1', 'закрыт'));
    expect(got.slice(-2)).toEqual([{ type: 'frame', rbId: 'r-1', data: 'кадр-3', width: 640, height: 480 }, { type: 'exit', rbId: 'r-1', reason: 'закрыт' }]);
    expect(f.notified()).toBe(0);
    const other: unknown[] = [];
    f.source.onRb('r-1', (ev) => other.push(ev));
    const stranger: unknown[] = [];
    f.source.onRb('r-9', (ev) => stranger.push(ev));
    f.source.ingest(frame('r-1', 'всем'));
    expect(other).toEqual([{ type: 'frame', rbId: 'r-1', data: 'всем', width: 640, height: 480 }]);
    expect(stranger).toEqual([]);
    off();
    f.source.ingest(frame('r-1', 'после отписки'));
    expect(got).toHaveLength(5); // «всем» дошло и первому подписчику, «после отписки» — нет
    expect(other.at(-1)).toEqual({ type: 'frame', rbId: 'r-1', data: 'после отписки', width: 640, height: 480 });
    // exit до подписки не копится; кадр без rbId — не наш
    f.source.ingest(exit('r-3'));
    f.source.ingest({ type: 'event:rb.frame', data: 'x' });
    const late: unknown[] = [];
    f.source.onRb('r-3', (ev) => late.push(ev));
    expect(late).toEqual([]);
    expect(f.notified()).toBe(0);
  });
});
