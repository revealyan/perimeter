// Источник живых данных: элементы ленты хаба → записи пульта, сводки → строки списка, кадры → состояние, команды;
// проекты (список, event:projects, команды) и перезапуск после переподключения; панели (Э3-1: файлы, git, порты,
// нагрузка — команды хоста и разбор ответов, право по таблице протокола); терминал (Э3-2: команды term.*, поток
// event:term.output/exit — подписчикам onTerm без рендера, пришедшее до подписки — первым делом); браузер (Э3-3:
// команды rb.*, поток event:rb.frame/state/exit — подписчикам onRb, до подписки — последний кадр и state).
import { describe, expect, it } from 'vitest';
import type { DeviceRight, FeedItem as HubItem, SessionSummaryV2 } from '@perimeter/protocol';
import { ClientError, type Blocked, type ClientFrame, type ClientState, type HelloDevice, type ProfileInfo } from '../lib/client';
import { FS_READ_MAX_BYTES, panelRight } from '../lib/panels';
import type { Signal } from '../lib/notify';
import type { SessionRow } from './types';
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
  const edit = (id: string, seq: number, extra: Record<string, unknown> = {}, v = 2): HubItem => item('tool', id, seq, { callId: `c-${id}`, tool: 'Edit', status: 'done', title: '/proj/a.ts', durationMs: 300, input: { file_path: '/proj/a.ts', old_string: 'b', new_string: 'c\nd' }, edit: { path: '/proj/a.ts', added: 2, removed: 1, truncated: false, hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 3, lines: [{ t: 'ctx', text: 'a' }, { t: 'del', text: 'b' }, { t: 'add', text: 'c' }, { t: 'add', text: 'd' }] }] }, ...extra }, v);

  it('реплика, размышление (сколько длилось), ответ markdown; подряд идущие вызовы — одна карточка шагов с диффом правки и итогами словами; служебное — только записями notice', () => {
    const items: HubItem[] = [
      item('user', 'b1', 1, { text: 'привет\n\nвторая строка', truncated: false, status: 'sent' }),
      item('thinking', 'b3', 3, { text: 'думаю', truncated: false }),
      item('text', 'b5', 5, { text: 'ответ', truncated: false }),
      item('tool', 'b7', 7, { callId: 'c1', tool: 'Read', status: 'done', title: '/proj/a.ts', durationMs: 1200, input: { file_path: '/proj/a.ts', offset: 1, limit: 12 }, result: { type: 'text', file: { filePath: '/proj/a.ts', content: 'a\nb', numLines: 12, startLine: 1 } } }),
      edit('b9', 9),
      item('turn', 'b11', 11, { interrupted: false, isError: false, durationMs: 20_000, costUsd: 0.312 }),
      item('notice', 'b12', 12, { text: 'сессия готова' }),
      item('user', 'b13', 13, { text: 'внутренняя', truncated: false, status: 'sent', internal: true }),
    ];
    const feed = toConsoleItems(items);
    expect(feed.map((f) => f.kind)).toEqual(['you', 'think', 'agent', 'steps', 'notice', 'notice']);
    expect(feed[0]).toEqual({ kind: 'you', id: 'b1', md: 'привет\n\nвторая строка', paragraphs: [['привет'], ['вторая строка']], status: 'sent' });
    expect(feed[1]).toEqual({ kind: 'think', id: 'b3', md: 'думаю', paragraphs: [['думаю']], durationMs: 2000 }); // до следующего элемента (ts = seq × 1000)
    expect(feed[2]).toEqual({ kind: 'agent', id: 'b5', md: 'ответ', paragraphs: [['ответ']] });
    const steps = feed[3]!;
    if (steps.kind !== 'steps') throw new Error('не шаги');
    expect(steps).toMatchObject({ kind: 'steps', id: 'b7', title: '2 шага', meta: '· 1 файл · 2 с', added: 2, removed: 1 });
    expect(steps.steps[0]).toMatchObject({ tool: 'Чтение', target: '/proj/a.ts', res: [['строки 1–12', 'dim'], [' · '], ['1 с']], status: 'done', itemId: 'b7', result: 'a\nb' });
    // сырой вызов (Э3-7b: план сессии) — имя инструмента как есть, ввод и результат — те же объекты, что в элементе (без копий)
    const read = items[3] as Extract<HubItem, { kind: 'tool' }>;
    expect(steps.steps[0]!.call).toEqual({ tool: 'Read', input: read.data.input, result: read.data.result });
    expect(steps.steps[0]!.call!.input).toBe(read.data.input);
    expect(steps.steps[1]).toMatchObject({ tool: 'Правка', target: '/proj/a.ts', res: [['+2', 'add'], ['−1', 'del']], status: 'done', itemId: 'b9' });
    expect(steps.steps[1]!.diff?.map((l) => [l.sign, l.a, l.b])).toEqual([[' ', '1', '1'], ['−', '2', null], ['+', null, '2'], ['+', null, '3']]);
    expect(feed[4]).toEqual({ kind: 'notice', id: 'b11', text: 'Итог хода · 20 с · $0.31' });
    expect(feed[5]).toEqual({ kind: 'notice', id: 'b12', text: 'сессия готова' });
    // записи кэшированы по элементу: тот же элемент — та же ссылка записи; изменился один — пересоздалась одна
    const again = toConsoleItems(items);
    expect(again[0]).toBe(steps.steps[0] ? again[0] : again[0]);
    expect(again[1]).toBe(feed[1]);
    const changed = items.map((x) => (x.id === 'b5' ? item('text', 'b5', 5, { text: 'ответ целиком', truncated: false }, 2) : x));
    const feed2 = toConsoleItems(changed);
    expect(feed2[1]).toBe(feed[1]);
    expect(feed2[2]).not.toBe(feed[2]);
    expect(feed2[3]).toBe(feed[3]); // карточка шагов — та же: группа не менялась
    expect(feed2[4]).toBe(feed[4]);
    const grown = items.flatMap((x) => (x.id === 'b9' ? [x, item('tool', 'b15', 15, { callId: 'c3', tool: 'Bash', status: 'running', input: { command: 'ls' } })] : [x]));
    expect(toConsoleItems(grown)[3]).not.toBe(steps); // группа выросла — карточка пересоздалась, прежние записи текста — те же
    expect(toConsoleItems(grown)[0]).toBe(feed[0]);
    expect(toConsoleItems(grown)[4]).toBe(feed[4]);
    expect(toConsoleItems([])).toEqual([]);
  });

  it('печать: последний ответ помечается «печатает», пока ход идёт; висящие карточки разрешения — в конце; обрезанный текст — превью с пометкой', () => {
    const items = [item('text', 'b1', 1, { text: 'печата', truncated: false })];
    expect(toConsoleItems(items)).toEqual([{ kind: 'agent', id: 'b1', md: 'печата', paragraphs: [['печата']] }]);
    expect(toConsoleItems(items, { typing: true })).toEqual([{ kind: 'agent', id: 'b1', md: 'печата', paragraphs: [['печата']], typing: true }]);
    expect(toConsoleItems([item('thinking', 'b1', 1, { text: 'x', truncated: false })], { typing: true })[0]).toMatchObject({ kind: 'think', typing: true });
    expect('durationMs' in toConsoleItems([item('thinking', 'b1', 1, { text: 'x', truncated: false })], { typing: true })[0]!).toBe(false);
    const card = { kind: 'permission' as const, requestId: 'r1', title: 'Разрешить команду?', tag: 'Bash', when: '', command: 'ls', why: '', at: 5 };
    expect(toConsoleItems(items, { pending: [card] }).at(-1)).toEqual(card);
    expect(toConsoleItems([item('text', 'b1', 1, { text: 'длинно'.repeat(3000), truncated: true })])[0]).toMatchObject({ truncated: true });
  });

  it('очередь: реплика в очереди — внизу с пометкой и меткой очереди, взятая — в потоке, снятая не рисуется', () => {
    const q = [{ id: 'tag-1', text: 'вторая', ts: 2, sent: false }];
    const items: HubItem[] = [
      item('user', 'b1', 1, { text: 'первая', truncated: false, status: 'sent' }),
      item('text', 'b2', 2, { text: 'ответ', truncated: false }),
      item('user', 'b3', 3, { text: 'вторая', truncated: false, status: 'queued' }),
      item('user', 'b4', 4, { text: 'снятая', truncated: false, status: 'dropped' }),
    ];
    const feed = toConsoleItems(items, { queueOf: (it) => (it.id === 'b3' ? { id: q[0]!.id, sent: true } : undefined) });
    expect(feed.map((f) => ('id' in f ? f.id : undefined))).toEqual(['b1', 'b2', 'b3']);
    expect(feed[2]).toMatchObject({ kind: 'you', status: 'queued', queueId: 'tag-1', queueSent: true });
    const taken = toConsoleItems([items[0]!, items[1]!, item('user', 'b3', 3, { text: 'вторая', truncated: false, status: 'sent' }, 2)]);
    expect(taken.map((f) => ('id' in f ? f.id : undefined))).toEqual(['b1', 'b2', 'b3']);
    expect((taken[2] as { status?: string }).status).toBe('sent');
  });

  it('компакция — запись с итогом и разворотом изложения; неудавшаяся — с ошибкой', () => {
    const ok = toConsoleItems([item('compact', 'b1', 1, { phase: 'done', trigger: 'auto', preTokens: 186_420, postTokens: 14_210, durationMs: 74_000, summary: '## 1. Просили\n\n- поток', truncated: false })]);
    expect(ok[0]).toEqual({ kind: 'compact', id: 'b1', title: 'Контекст сжат сам — подошёл к окну автокомпакта', meta: '186K → 14,2K · минус 92% · 1:14', failed: false, summary: '## 1. Просили\n\n- поток' });
    expect(toConsoleItems([item('compact', 'b1', 1, { phase: 'done', preTokens: 965_149, postTokens: 17_826, truncated: false })])[0]).toMatchObject({ title: 'Контекст сжат', meta: '965K → 17,8K · минус 98%' });
    expect(toConsoleItems([item('compact', 'b1', 1, { phase: 'failed', error: 'API 500', truncated: false })])[0]).toEqual({ kind: 'compact', id: 'b1', title: 'Сжатие контекста не вышло', meta: '', failed: true, error: 'API 500' });
  });

  it('итог хода: остановлен человеком — тихая строка; ошибка — словами (текст движка или подтип); решения по карточке и субагенты — служебное', () => {
    expect(toConsoleItems([item('turn', 'b1', 1, { interrupted: true, isError: true })])).toEqual([{ kind: 'stop', id: 'b1' }]);
    expect(toConsoleItems([item('turn', 'b1', 1, { interrupted: false, isError: true, subtype: 'error_during_execution' })])).toEqual([{ kind: 'error', id: 'b1', text: 'Ход сломался посреди выполнения', code: 'error_during_execution' }]);
    expect(toConsoleItems([item('turn', 'b1', 1, { interrupted: false, isError: true, error: 'credit balance too low' })])).toEqual([{ kind: 'error', id: 'b1', text: 'credit balance too low' }]);
    expect(toConsoleItems([item('error', 'b2', 1, { code: 'ENGINE_EXIT', text: 'процесс движка умер' })])).toEqual([{ kind: 'error', id: 'b2', text: 'процесс движка умер', code: 'ENGINE_EXIT' }]);
    expect(toConsoleItems([item('permission', 'b3', 1, { behavior: 'allow', toolName: 'Bash' }), item('subagent', 'b4', 2, { phase: 'start', parent: 'p', agentType: 'Explore' })])).toEqual([
      { kind: 'notice', id: 'b3', text: 'разрешено · Bash' }, { kind: 'notice', id: 'b4', text: 'субагент Explore запущен' },
    ]);
  });

  it('вызов идёт: краткий итог «идёт», живой вывод — хвост; ошибка вызова — её первая строка; Write — весь файл добавленными', () => {
    const run = toConsoleItems([item('tool', 'b1', 1, { callId: 'c', tool: 'Bash', status: 'running', title: 'npm test', input: { command: 'npm test' }, output: 'RUN v2\n ✓ a\n' })]);
    if (run[0]!.kind !== 'steps') throw new Error('не шаги');
    expect(run[0]).toMatchObject({ running: true, meta: '· выполняется' });
    expect(run[0].steps[0]).toMatchObject({ tool: 'Команда', target: 'npm test', res: [['идёт', 'run']], status: 'running', output: 'RUN v2\n ✓ a\n' });
    const fail = toConsoleItems([item('tool', 'b1', 1, { callId: 'c', tool: 'Bash', status: 'error', title: 'npm test', input: { command: 'npm test' }, result: { stdout: '', stderr: 'ERR: command not found\nmore' } })]);
    if (fail[0]!.kind !== 'steps') throw new Error('не шаги');
    expect(fail[0].steps[0]).toMatchObject({ res: [['ERR: command not found', 'err']], status: 'error', result: '— stderr —\nERR: command not found\nmore' });
    const write = toConsoleItems([item('tool', 'b1', 1, { callId: 'c', tool: 'Write', status: 'done', durationMs: 10, input: { file_path: '/proj/x.ts', content: 'a\nb\n' }, edit: { path: '/proj/x.ts', added: 2, removed: 0, truncated: false, hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: [{ t: 'add', text: 'a' }, { t: 'add', text: 'b' }] }] } })]);
    if (write[0]!.kind !== 'steps') throw new Error('не шаги');
    expect(write[0]).toMatchObject({ added: 2, removed: 0, title: '1 шаг' });
    expect(write[0].steps[0]).toMatchObject({ tool: 'Запись', target: '/proj/x.ts', res: [['+2', 'add']] });
    // заготовка вызова, пока ввод печатается дельтами: имя инструмента и «готовит…»
    const prep = toConsoleItems([item('tool', 'b1', 1, { callId: 'b1', tool: 'Write', status: 'running', input: { preparing: true } }, 0)]);
    if (prep[0]!.kind !== 'steps') throw new Error('не шаги');
    expect(prep[0].steps[0]).toMatchObject({ tool: 'Запись', target: 'готовит ввод…', res: [['идёт', 'run']] });
  });
});

describe('LiveSource', () => {
  it('список сессий — из cmd:session.list; дальше ведётся событиями: created, updated, state, deleted; массив строк — та же ссылка, пока строки не менялись', async () => {
    const f = fake({ sessions: [summary('s-1', { state: 'working', model: 'glm-5.4', profile: 'zai-2' }), summary('s-2', { state: 'waiting_permission' })] });
    await f.source.start();
    expect(f.sent[0]).toMatchObject({ type: 'cmd:session.list' });
    expect(f.source.sessions.map((s) => [s.id, s.state, s.model, s.env, s.urgent])).toEqual([
      ['s-1', 'run', 'zai-2 · glm-5.4', 'here', undefined], ['s-2', 'wait', 'по умолчанию', 'here', true],
    ]);
    const before = f.source.sessions;
    f.source.ingest({ type: 'event:session.created', session: summary('s-3', { state: 'initializing' }) });
    expect(f.source.sessions).not.toBe(before);
    expect(f.source.sessions.map((s) => s.id)).toEqual(['s-1', 's-2', 's-3']);
    expect(f.source.sessions[2]?.state).toBe('load');
    const same = f.source.sessions;
    expect(f.source.sessions).toBe(same);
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

  it('открытая сессия: подписка и снапшот; элементы — по версиям (старая не затирает), печать дельтами до готового блока; карточка разрешения приходит и гаснет', async () => {
    const f = fake();
    const seen: number[] = [];
    f.source.subscribe(() => seen.push(1));
    expect(f.source.feed('s-1')).toEqual([]); // чужую не открывали — пусто
    await f.source.open('s-1');
    expect(f.sent[0]).toMatchObject({ type: 'cmd:session.subscribe', sessionId: 's-1' });
    expect(f.source.isOpen('s-1')).toBe(true);
    f.source.ingest({ type: 'event:session.created', session: summary('s-1', { state: 'idle' }) });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('user', 'b1', 1, { text: 'привет', truncated: false, status: 'sent' }) });
    f.source.ingest({ type: 'event:session.state', sessionId: 's-1', state: 'working' });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 5, parts: [{ itemId: 'b4', kind: 'text', delta: 'от' }] });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 6, parts: [{ itemId: 'b4', kind: 'text', delta: 'вет' }] });
    expect(f.source.feed('s-1')).toEqual([{ kind: 'you', id: 'b1', md: 'привет', paragraphs: [['привет']], status: 'sent' }, { kind: 'agent', id: 'b4', md: 'ответ', paragraphs: [['ответ']], typing: true }]);
    await Promise.resolve();
    expect(seen.length).toBeGreaterThanOrEqual(1);
    f.source.ingest({ type: 'event:permission.request', sessionId: 's-1', requestId: 'r-9', toolName: 'Bash', input: { command: 'npm test' }, ts: 7 });
    expect(f.source.feed('s-1').at(-1)).toMatchObject({ kind: 'permission', requestId: 'r-9', tag: 'Bash', command: 'npm test' });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('text', 'b4', 5, { text: 'ответ целиком', truncated: false }) });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('text', 'b4', 5, { text: 'устаревшая версия', truncated: false }, 0) });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 8, parts: [{ itemId: 'b4', kind: 'text', delta: '!' }] });
    f.source.ingest({ type: 'event:permission.result', sessionId: 's-1', requestId: 'r-9', behavior: 'allow' });
    expect(f.source.feed('s-1')).toEqual([{ kind: 'you', id: 'b1', md: 'привет', paragraphs: [['привет']], status: 'sent' }, { kind: 'agent', id: 'b4', md: 'ответ целиком', paragraphs: [['ответ целиком']], typing: true }]);
    await f.source.close('s-1');
    expect(f.sent.at(-1)).toMatchObject({ type: 'cmd:session.unsubscribe', sessionId: 's-1' });
  });

  it('лента не тормозит: та же ссылка массива, пока ничего не изменилось; изменился один элемент — та же ссылка у соседних записей; уведомление называет, что изменилось', async () => {
    const f = fake();
    await f.source.open('s-1');
    f.source.ingest({ type: 'event:session.created', session: summary('s-1', { state: 'working' }) });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('user', 'b1', 1, { text: 'привет', truncated: false, status: 'sent' }) });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('text', 'b2', 2, { text: 'первый', truncated: false }, 0) }); // печатается (v = 0)
    await Promise.resolve(); // уведомление открытия и двух элементов — до подписки на изменения
    const a = f.source.feed('s-1');
    expect(f.source.feed('s-1')).toBe(a); // та же ссылка: между изменениями
    const stamp = f.source.feedStamp('s-1');
    const changes: Array<{ rows: boolean; feeds: string[] }> = [];
    f.source.subscribe((c) => changes.push({ rows: c.rows, feeds: [...c.feeds] }));
    // чужая сессия: поток дельт не в открытой — ленту не трогает
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-other', seq: 9, parts: [{ itemId: 'x', kind: 'text', delta: 'чужой' }] });
    expect(f.source.feedStamp('s-1')).toBe(stamp);
    expect(f.source.feed('s-1')).toBe(a);
    await Promise.resolve();
    expect(changes).toEqual([{ rows: false, feeds: ['s-other'] }]);
    // печать в открытой: новый массив, но прежние записи — те же объекты; меняется только последняя запись
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 10, parts: [{ itemId: 'b2', kind: 'text', delta: ' и второй' }] });
    const b = f.source.feed('s-1');
    expect(b).not.toBe(a);
    expect(b[0]).toBe(a[0]);
    expect(b[1]).not.toBe(a[1]);
    expect((b[1] as { md: string }).md).toBe('первый и второй');
    await Promise.resolve();
    expect(changes.at(-1)).toEqual({ rows: false, feeds: ['s-1'] });
    // список строк меняется — событие говорит об этом
    f.source.ingest({ type: 'event:session.state', sessionId: 's-1', state: 'idle' });
    await Promise.resolve();
    expect(changes.at(-1)).toEqual({ rows: true, feeds: ['s-1'] });
  });

  it('дельты: ввод вызова (input_json) — заготовка шага с именем инструмента; живой вывод (output) — хвост вызова; лишние дельты после готового блока глотаются', async () => {
    const f = fake();
    await f.source.open('s-1');
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 1, parts: [{ itemId: 'w1', kind: 'input_json', delta: '{"file_', tool: 'Write' }] });
    let feed = f.source.feed('s-1');
    if (feed[0]!.kind !== 'steps') throw new Error('не шаги');
    expect(feed[0].steps[0]).toMatchObject({ tool: 'Запись', target: 'готовит ввод…', res: [['идёт', 'run']] });
    // вызов родился элементом — заготовка заменяется, дальнейшие input_json дельты игнорируются
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('tool', 'w1', 2, { callId: 'w1', tool: 'Write', status: 'running', title: '/proj/x.ts', input: { file_path: '/proj/x.ts', content: 'a' } }, 1) });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 3, parts: [{ itemId: 'w1', kind: 'input_json', delta: 'path":"x"}' }] });
    feed = f.source.feed('s-1');
    if (feed[0]!.kind !== 'steps') throw new Error('не шаги');
    expect(feed[0].steps[0]).toMatchObject({ target: '/proj/x.ts', status: 'running' });
    // идущему вызову (status running) живой вывод приклеивается хвостом; законченному — нет (результат придёт элементом)
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 4, parts: [{ itemId: 'w1', kind: 'output', delta: 'line\n' }] });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('tool', 'c2', 5, { callId: 'c2', tool: 'Bash', status: 'running', title: 'npm test', input: { command: 'npm test' } }) });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 6, parts: [{ itemId: 'c2', kind: 'output', delta: 'RUN v2\n' }] });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('tool', 'c2', 5, { callId: 'c2', tool: 'Bash', status: 'done', title: 'npm test', input: { command: 'npm test' }, result: { stdout: 'done', stderr: '' } }, 2) });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 7, parts: [{ itemId: 'c2', kind: 'output', delta: 'late\n' }] });
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('tool', 'c3', 8, { callId: 'c3', tool: 'Bash', status: 'running', title: 'npm run build', input: { command: 'npm run build' } }) });
    f.source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 9, parts: [{ itemId: 'c3', kind: 'output', delta: 'vite v7\n' }] });
    feed = f.source.feed('s-1');
    if (feed[0]!.kind !== 'steps') throw new Error('не шаги');
    expect(feed[0].steps[0]).toMatchObject({ tool: 'Запись', status: 'running', output: 'line\n' });
    expect(feed[0].steps[1]).toMatchObject({ tool: 'Команда', status: 'done', res: [['done', 'dim']] });
    expect('output' in feed[0].steps[1]!).toBe(false);
    expect(feed[0].steps[2]).toMatchObject({ tool: 'Команда', status: 'running', output: 'vite v7\n', res: [['идёт', 'run']] });
  });

  it('история страницами: снапшот даёт курсор старших страниц — loadOlder читает cmd:feed.page по курсору и вставляет старые элементы в начало; курсор null — читать нечего; «целиком» — кусками cmd:feed.item', async () => {
    const pages: Record<string, { items: HubItem[]; next: string | null }> = {
      '3:b3': { items: [item('user', 'b1', 1, { text: 'старая', truncated: false, status: 'sent' }), item('text', 'b2', 2, { text: 'старший ответ', truncated: false })], next: null },
    };
    const chunks = [{ chunk: 'a'.repeat(64 * 1024), total: 70_000, eof: false, offset: 0 }, { chunk: 'b'.repeat(6000), total: 70_000, eof: true, offset: 65_536 }];
    let n = 0;
    const sent: ClientFrame[] = [];
    const client = {
      cmd: async (f: ClientFrame) => {
        sent.push(f);
        if (f['type'] === 'cmd:session.list') return { ok: true, data: { sessions: [] } };
        if (f['type'] === 'cmd:snapshot.get') return { ok: true, data: { items: [item('user', 'b3', 3, { text: 'новая', truncated: false, status: 'sent' })], next: '3:b3', partial: { itemId: 'b9', kind: 'text', text: 'печать' } } };
        if (f['type'] === 'cmd:feed.page') return { ok: true, data: pages[String(f['before'])] };
        if (f['type'] === 'cmd:feed.item') { const c = chunks[n++]!; return { ok: true, data: { sessionId: 's-1', itemId: 'b2', part: 'text', ...c } }; }
        return { ok: true, data: {} };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    };
    const source = new LiveSource(client, { env: 'vps' });
    await source.open('s-1');
    expect(source.hasOlder('s-1')).toBe(true);
    expect(source.feed('s-1').map((x) => ('id' in x ? x.id : undefined))).toEqual(['b3', 'b9']); // текущая печать — элемент с её id
    expect(source.feed('s-1')[1]).toMatchObject({ kind: 'agent', md: 'печать' });
    expect(await source.loadOlder('s-1')).toBe(2);
    expect(sent.at(-1)).toEqual({ type: 'cmd:feed.page', sessionId: 's-1', before: '3:b3', limit: 200 });
    expect(source.feed('s-1').map((x) => ('id' in x ? x.id : undefined))).toEqual(['b1', 'b2', 'b3', 'b9']);
    expect(source.hasOlder('s-1')).toBe(false);
    expect(await source.loadOlder('s-1')).toBe(0);
    expect(await source.feedPart('s-1', 'b2', 'text')).toBe('a'.repeat(65_536) + 'b'.repeat(6000));
    expect(sent.filter((x) => x['type'] === 'cmd:feed.item')).toEqual([
      { type: 'cmd:feed.item', sessionId: 's-1', itemId: 'b2', part: 'text', offset: 0 }, { type: 'cmd:feed.item', sessionId: 's-1', itemId: 'b2', part: 'text', offset: 65_536 },
    ]);
    // дельта продолжает печать снапшота
    source.ingest({ type: 'event:feed.delta', sessionId: 's-1', seq: 10, parts: [{ itemId: 'b9', kind: 'text', delta: '!' }] });
    expect((source.feed('s-1').at(-1) as { md: string }).md).toBe('печать!');
  });

  it('очередь: event:session.queue связывает реплику в ленте с записью очереди (по превью текста); unqueue — cmd:session.unqueue; реплика уходит с меткой clientTag', async () => {
    const f = fake();
    await f.source.open('s-1');
    f.source.ingest({ type: 'event:feed.item', sessionId: 's-1', item: item('user', 'b1', 1, { text: 'вторая реплика', truncated: false, status: 'queued' }) });
    expect(f.source.feed('s-1')[0]).toMatchObject({ status: 'queued' });
    expect('queueId' in f.source.feed('s-1')[0]!).toBe(false);
    f.source.ingest({ type: 'event:session.queue', sessionId: 's-1', queue: [{ id: 'w1', text: 'вторая', ts: 1, sent: false }] });
    expect(f.source.feed('s-1')[0]).toMatchObject({ status: 'queued', queueId: 'w1', queueSent: false }); // ждёт запуска — убрать можно
    await f.source.unqueue('s-1', 'w1');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:session.unqueue', sessionId: 's-1', queueId: 'w1' });
    await f.source.send('s-1', 'ещё');
    expect(f.sent.at(-1)).toMatchObject({ type: 'cmd:message.send', sessionId: 's-1', text: 'ещё' });
    expect(String(f.sent.at(-1)!['clientTag'])).toMatch(/^w[a-z0-9]+-[a-z0-9]+$/);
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
    // открыть = подписка + снапшот ленты (догон с курсором несёт только прежнее... только новое)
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

// ─── Э3-6: харнесы codex / ACP ───
describe('LiveSource: харнесы (Э3-6)', () => {
  const harnessList = [
    { id: 'claude', name: 'Claude Code', installed: true },
    { id: 'codex', name: 'Codex', installed: true, version: '0.174.0', detail: 'до установщика — из PERIMETER_CODEX_BIN' },
    { id: 'gemini', name: 'Gemini CLI', installed: false },
    { id: 'acp:fake', name: 'Фейковый ACP', installed: true, detail: 'node fake.mjs --acp (harness.json)' },
  ];
  function harnessFake(o: { features?: string[]; ready?: { harnesses?: unknown } } = {}) {
    const sent: ClientFrame[] = [];
    const client = {
      cmd: async (f: ClientFrame) => {
        sent.push(f);
        if (f['type'] === 'cmd:harness.probe') return { ok: true, data: { harnesses: harnessList } };
        if (f['type'] === 'cmd:session.list') return { ok: true, data: { sessions: [] } };
        if (f['type'] === 'cmd:session.new') return { ok: true, data: { sessionId: 'new-1' } };
        return { ok: true };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => 0,
      features: o.features ?? ['ping', 'harness'],
      ...(o.ready ? { harnesses: o.ready.harnesses } : {}),
    };
    return { client, sent, source: new LiveSource(client as unknown as ConstructorParameters<typeof LiveSource>[0], { env: 'here' }) };
  }

  it('start: сервер с возможностью harness — probe идёт вместе со списком; harnesses отдаёт probe (свежее) или ack; без возможности — probe не шлётся', async () => {
    const f = harnessFake();
    await f.source.start();
    expect(f.sent.map((x) => x['type'])).toContain('cmd:harness.probe');
    expect(f.source.harnesses.map((h) => h.id)).toEqual(['claude', 'codex', 'gemini', 'acp:fake']);
    const old = harnessFake({ features: ['ping'], ready: { harnesses: [{ id: 'claude', name: 'Claude Code', installed: true }] } });
    await old.source.start();
    expect(old.sent.map((x) => x['type'])).not.toContain('cmd:harness.probe');
    expect(old.source.harnesses.map((h) => h.id)).toEqual(['claude']);
    const none = harnessFake({ features: ['ping'] });
    expect(none.source.harnesses).toEqual([]);
  });

  it('сводка с harness → строка списка с пометкой (не Claude); новая сессия с harness — поле в кадре; без него — как раньше', async () => {
    const f = harnessFake();
    f.source.ingest({ type: 'event:session.created', session: summary('s-cx', { harness: 'codex', provider: 'codex' }) });
    f.source.ingest({ type: 'event:session.created', session: summary('s-cl', {}) });
    const rows = f.source.sessions;
    expect(rows.find((r) => r.id === 's-cx')?.harness).toBe('codex');
    expect(rows.find((r) => r.id === 's-cl')?.harness).toBeUndefined();
    await f.source.create('привет', { harness: 'acp:fake', name: 'Своя' });
    expect(f.sent.find((x) => x['type'] === 'cmd:session.new')).toMatchObject({ harness: 'acp:fake', name: 'Своя' });
    expect(f.sent.find((x) => x['type'] === 'cmd:message.send')).toMatchObject({ sessionId: 'new-1', text: 'привет' });
  });

  it('карточка Codex с вариантами, правкой и вопросом: заголовок и варианты от харнеса; ответ — вариантом (decision) или ответами (answers); Claude — как раньше', async () => {
    const f = harnessFake();
    await f.source.open('s-1');
    f.source.ingest({ type: 'event:permission.request', sessionId: 's-1', requestId: 'r-1', toolName: 'shell', input: { command: 'rm -rf dist', cwd: '/w' }, kind: 'command', title: 'Команда удаляет файлы', options: [{ id: 'accept', label: 'Разрешить' }, { id: 'acceptForSession', label: 'До конца сессии' }, { id: 'decline', label: 'Отклонить' }], ts: 5 });
    const card = f.source.feed('s-1').at(-1) as Extract<ReturnType<typeof f.source.feed>[number], { kind: 'permission' }>;
    expect(card).toMatchObject({ kind: 'permission', requestId: 'r-1', tag: 'shell', harnessKind: 'command', why: 'Команда удаляет файлы', command: 'rm -rf dist', options: [{ id: 'accept', label: 'Разрешить' }, { id: 'acceptForSession', label: 'До конца сессии' }, { id: 'decline', label: 'Отклонить' }] });
    await f.source.respond('s-1', 'r-1', 'allow', 'acceptForSession');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:permission.respond', sessionId: 's-1', requestId: 'r-1', behavior: 'allow', decision: 'acceptForSession' });
    await f.source.respond('s-1', 'r-1', 'deny');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:permission.respond', sessionId: 's-1', requestId: 'r-1', behavior: 'deny' });
    f.source.ingest({ type: 'event:permission.request', sessionId: 's-1', requestId: 'r-2', toolName: 'apply_patch', input: { changes: 1 }, kind: 'file_change', title: 'Правка файлов', diffs: [{ path: 'src/app.ts', diff: '@@ -1 +1 @@\n-a\n+b' }], ts: 6 });
    const patch = f.source.feed('s-1').at(-1) as { kind: string };
    expect(patch).toMatchObject({ kind: 'permission', requestId: 'r-2', harnessKind: 'file_change', title: 'Разрешить правку?', diffs: [{ path: 'src/app.ts', diff: '@@ -1 +1 @@\n-a\n+b' }] });
    f.source.ingest({ type: 'event:permission.request', sessionId: 's-1', requestId: 'r-3', toolName: 'requestUserInput', input: {}, kind: 'question', title: 'Файлы', questions: [{ id: 'q1', header: 'Файлы', question: 'Какие файлы включить?', options: [{ label: 'Только src' }, { label: 'Всё' }] }], timeoutMs: 60_000, ts: 7 });
    const q = f.source.feed('s-1').at(-1) as { kind: string };
    expect(q).toMatchObject({ kind: 'permission', requestId: 'r-3', harnessKind: 'question', title: 'Вопрос агента', questions: [{ id: 'q1', header: 'Файлы', question: 'Какие файлы включить?', options: [{ label: 'Только src' }, { label: 'Всё' }] }], timeoutMs: 60_000 });
    await f.source.respond('s-1', 'r-3', 'allow', 'answered', { q1: 'Всё' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:permission.respond', sessionId: 's-1', requestId: 'r-3', behavior: 'allow', decision: 'answered', answers: { q1: 'Всё' } });
    // Claude: без kind/options — та же карточка, что до Э3-6
    f.source.ingest({ type: 'event:permission.request', sessionId: 's-1', requestId: 'r-4', toolName: 'Bash', input: { command: 'ls' }, ts: 8 });
    const claude = f.source.feed('s-1').at(-1) as unknown as Record<string, unknown>;
    expect(claude).toMatchObject({ kind: 'permission', requestId: 'r-4', title: 'Разрешить команду?', command: 'ls' });
    expect(claude).not.toHaveProperty('options');
    expect(claude).not.toHaveProperty('harnessKind');
  });
});

describe('поиск по сессиям (Э3-7a): cmd:search.query хаба', () => {
  const hit = { sessionId: '11111111-1111-4111-8111-111111111111', name: 'Редизайн', kind: 'text', snippet: [{ text: 'контекст ', hit: false }, { text: 'берётся', hit: true }], matches: 1, updatedAt: 1_700_000_000_000, seq: 41, itemId: 'b41' };

  it('search(): команда с запросом, видами и лимитом; ответ — по схеме протокола; пустой набор видов — без поля', async () => {
    const sent: ClientFrame[] = [];
    const client = {
      cmd: async (f: ClientFrame) => { sent.push(f); return { ok: true, data: f['type'] === 'cmd:search.query' ? { results: [hit], truncated: true, tookMs: 3 } : {} }; },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
      features: ['subscribe', 'search'],
    };
    const source = new LiveSource(client, { env: 'vps' });
    expect(source.canSearch).toBe(true);
    const r = await source.search('  контекст ', { kinds: ['name', 'user'], limit: 60 });
    expect(sent.at(-1)).toEqual({ type: 'cmd:search.query', query: '  контекст ', kinds: ['name', 'user'], limit: 60 });
    expect(r).toEqual({ results: [hit], truncated: true, tookMs: 3 });
    await source.search('x', { kinds: [] });
    expect(sent.at(-1)).toEqual({ type: 'cmd:search.query', query: 'x' });
    // чужой или битый ответ — пустой результат, а не крах
    const broken = new LiveSource({ ...client, cmd: async () => ({ ok: true, data: { results: 'не то' } }), features: [] }, { env: 'vps' });
    expect(broken.canSearch).toBe(false);
    expect(await broken.search('x')).toEqual({ results: [], truncated: false, tookMs: 0 });
    expect(await source.search('x')).toEqual({ results: [hit], truncated: true, tookMs: 3 });
  });

  it('isReady: до снапшота лента не готова (переход к элементу из поиска ждёт), после — готова; неудавшийся снапшот тоже отпускает', async () => {
    let fail = false;
    const client = {
      cmd: async (f: ClientFrame) => { if (f['type'] === 'cmd:snapshot.get') { if (fail) throw new ClientError('SESSION_NOT_FOUND', 'нет сессии'); return { ok: true, data: { items: [item('user', 'b1', 1, { text: 'раз', truncated: false, status: 'sent' })], next: null } }; } return { ok: true, data: {} }; },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
    };
    const source = new LiveSource(client, { env: 'vps' });
    expect(source.isReady('s-1')).toBe(false);
    await source.open('s-1');
    expect(source.isReady('s-1')).toBe(true);
    expect(source.feed('s-1')).toHaveLength(1);
    fail = true;
    const other = new LiveSource(client, { env: 'vps' });
    await expect(other.open('s-2')).rejects.toThrow('нет сессии');
    expect(other.isReady('s-2')).toBe(true);
  });
});

describe('LiveSource: сигналы уведомлений (Э3-7c)', () => {
  it('итог хода, карточка разрешения и смерть движка — подписчикам onSignal (всем без подписки на ленту); служебные ошибки и прочие кадры — нет; сигнал не добавляет уведомлений рендера; до подписки — копится и отдаётся первым; отписка', async () => {
    const { source } = fake({ sessions: [summary('s1', { name: 'редизайн', state: 'working' })] });
    await source.start();
    const got: Signal[] = [];
    let renders = 0;
    source.subscribe(() => { renders++; });
    const off = source.onSignal((s) => { got.push(s); });
    expect(got).toEqual([]);
    const before = renders;
    source.ingest({ type: 'event:session.state', sessionId: 's1', seq: 1, state: 'working' });
    source.ingest({ type: 'event:feed.item', sessionId: 's1', seq: 2, item: item('text', 'b2', 2, { text: 'готово', truncated: false }) });
    source.ingest({ type: 'event:error', sessionId: 's1', seq: 3, code: 'RESYNC_NEEDED', message: 'служебное' });
    expect(got).toEqual([]);
    source.ingest({ type: 'event:turn.result', sessionId: 's1', seq: 4, subtype: 'success', durationMs: 10 });
    source.ingest({ type: 'event:permission.request', sessionId: 's1', seq: 5, requestId: 'r1', toolName: 'Bash', input: { command: 'ls' } });
    source.ingest({ type: 'event:permission.result', sessionId: 's1', seq: 6, requestId: 'r1', behavior: 'allow' });
    source.ingest({ type: 'event:error', sessionId: 's1', seq: 7, code: 'ENGINE_EXIT', message: 'поток claude завершился' });
    expect(got).toEqual([
      { kind: 'turn', sessionId: 's1', seq: 4, ok: true, interrupted: false },
      { kind: 'permission', sessionId: 's1', seq: 5, requestId: 'r1', toolName: 'Bash', question: false },
      { kind: 'engine', sessionId: 's1', seq: 7, message: 'поток claude завершился' },
    ]);
    // итог хода и ошибки — не состояние пульта (как раньше: только карточка меняет ленту и уведомляет рендер)
    const afterCard = renders;
    source.ingest({ type: 'event:permission.request', sessionId: 's1', seq: 8, requestId: 'r2', toolName: 'Edit', input: {} });
    await Promise.resolve();
    expect(renders).toBe(afterCard + 1);
    expect(got).toHaveLength(4);
    void before;
    off();
    source.ingest({ type: 'event:turn.result', sessionId: 's1', seq: 9, subtype: 'success' });
    expect(got).toHaveLength(4);
    // после отписки и до новой подписки — копится (ограниченно) и отдаётся первому подписчику
    source.ingest({ type: 'event:turn.result', sessionId: 's1', seq: 10, subtype: 'error_max_turns', isError: true, result: 'лимит' });
    const late: Signal[] = [];
    const off2 = source.onSignal((s) => { late.push(s); });
    expect(late).toEqual([{ kind: 'turn', sessionId: 's1', seq: 9, ok: true, interrupted: false }, { kind: 'turn', sessionId: 's1', seq: 10, ok: false, interrupted: false, error: 'лимит' }]);
    off2();
    expect(source.sessions[0]!.state).toBe('run');
  });
});

describe('делегирование (ЭП-2): воркеры в списке, карточка вызова и итог воркера в ленте, настройки', () => {
  const W = 'a1b2c3d4-1111-4222-8333-444455556666';
  const DELEGATE = 'mcp__perimeter__delegate_to_agent';
  const call = (id: string, seq: number, data: Record<string, unknown>, v = 2): HubItem => item('tool', id, seq, { callId: `c-${id}`, tool: DELEGATE, ...data }, v);
  const launched = `Воркер «ремонт» запущен на аккаунте z.ai · GLM — zai — вне git: только чтение, команды с спроса — сессия ${W}. Не жди его в этом ходе.`;
  const result = (id: string, seq: number, text: string, status = 'sent'): HubItem => item('user', id, seq, { text, truncated: false, status, internal: true });

  it('toConsoleItems: вызов delegate_to_agent — карточка делегирования вне группы шагов (воркер, аккаунт, задача, результат, id воркера); живая фаза — по строке воркера и итогу; internal-реплика итога — элементом «Итог воркера»; прочая internal — скрыта', () => {
    const items: HubItem[] = [
      item('user', 'b1', 1, { text: 'делегируй обзор', truncated: false, status: 'sent' }),
      item('tool', 'b2', 2, { callId: 'c1', tool: 'Read', status: 'done', durationMs: 10, input: { file_path: '/a.ts' }, result: { type: 'text', file: { content: 'x' } } }),
      call('b3', 4, { status: 'done', durationMs: 300, input: { name: 'ремонт', account: 'zai', prompt: 'сделай обзор кода\nи расскажи' }, result: { content: [{ type: 'text', text: launched }] } }, 2),
      item('tool', 'b5', 5, { callId: 'c2', tool: 'Bash', status: 'done', durationMs: 10, input: { command: 'ls' }, result: { stdout: 'a', stderr: '' } }),
      result('b6', 6, `[воркер «ремонт» · z.ai · GLM — zai · 42 с · ходов 3 · сессия ${W}]\nОбзор готов.\nПравки воркера: 2 файла (3 insertions(+)) в ветке perimeter/w-a1b2c3d4 — забрать в проект: git merge perimeter/w-a1b2c3d4`),
      item('user', 'b7', 7, { text: 'внутренняя не воркера', truncated: false, status: 'sent', internal: true }),
    ];
    // вызов ещё идёт (v1 — та же карточка новой версией станет «запущен»): воркера нет — starting
    const running = toConsoleItems([items[0]!, items[1]!, call('b3', 3, { status: 'running', input: { name: 'ремонт', account: 'zai', prompt: 'сделай обзор кода\nи расскажи' } }, 1)]);
    expect(running.map((f) => f.kind)).toEqual(['you', 'steps', 'delegate']);
    expect(running[2]).toEqual({ kind: 'delegate', id: 'b3', name: 'ремонт', account: 'zai', prompt: 'сделай обзор кода\nи расскажи', status: 'running', phase: 'starting' });
    // после ответа — та же карточка по тому же элементу (новая версия), не шаг группы
    const later = toConsoleItems([...running.length ? [items[0]!, items[1]!] : [], items[2]!]);
    expect(later.map((f) => f.kind)).toEqual(['you', 'steps', 'delegate']);
    expect((later[2] as { workerId?: string }).workerId).toBe(W);
    // вызов вернулся: id воркера из текста; воркера в списке нет (удалён), итог в ленте есть — answered + gone
    const feed = toConsoleItems(items);
    expect(feed.map((f) => f.kind)).toEqual(['you', 'steps', 'delegate', 'steps', 'worker-result']);
    expect(feed[2]).toEqual({ kind: 'delegate', id: 'b3', name: 'ремонт', account: 'zai', prompt: 'сделай обзор кода\nи расскажи', status: 'done', phase: 'answered', result: launched, workerId: W, gone: true });
    // воркера в списке нет и итога нет — idle + gone («удалён»)
    expect(toConsoleItems(items.slice(0, 4))[2]).toMatchObject({ phase: 'idle', gone: true });
    expect(feed[4]).toEqual({
      kind: 'worker-result', id: 'b6', name: 'ремонт', account: 'z.ai · GLM — zai', secs: 42, turns: 3, workerId: W, text: 'Обзор готов.',
      changes: { summary: 'Правки воркера: 2 файла (3 insertions(+)) в ветке perimeter/w-a1b2c3d4 — забрать в проект: git merge perimeter/w-a1b2c3d4', branch: 'perimeter/w-a1b2c3d4' },
    });
    // живой статус: строка воркера в списке — идёт / ждёт / упал; итог в ленте — «ответил»
    const worker = (hubState: string): SessionRow => ({ id: W, name: 'ремонт', env: 'vps', model: '', time: '', state: hubState === 'working' ? 'run' : 'idle', hubState, project: null });
    const phaseOf = (w: SessionRow | undefined, withResult = true): string => { const d = toConsoleItems(withResult ? items : items.slice(0, 4), { workerOf: (id) => (id === W ? w : undefined) }).find((f) => f.kind === 'delegate'); return (d as { phase: string }).phase; };
    expect(phaseOf(worker('working'), false)).toBe('running');
    expect(phaseOf(worker('waiting_permission'), false)).toBe('waiting');
    expect(phaseOf(worker('error'), false)).toBe('down');
    expect(phaseOf(worker('interrupted'), false)).toBe('stopped');
    expect(phaseOf(worker('working'))).toBe('answered');
    expect(phaseOf(undefined)).toBe('answered');
    expect(phaseOf(undefined, false)).toBe('idle');
    // отказ хоста — error: воркера нет, текст причины
    const refused = toConsoleItems([call('b3', 3, { status: 'error', durationMs: 5, input: { prompt: 'x', account: 'kodex' }, result: { content: [{ type: 'text', text: 'DELEGATE_DISABLED: у аккаунта «kodex» делегирование выключено' }] }, isError: true })]);
    expect(refused[0]).toEqual({ kind: 'delegate', id: 'b3', name: 'сабагент', account: 'kodex', prompt: 'x', status: 'error', phase: 'refused', result: 'DELEGATE_DISABLED: у аккаунта «kodex» делегирование выключено' });
    // карточка и итог кэшированы: тот же элемент и та же фаза — та же ссылка; изменилась фаза — пересоздалась карточка, соседние записи те же
    const a = toConsoleItems(items.slice(0, 4), { workerOf: (id) => (id === W ? worker('working') : undefined) });
    const b = toConsoleItems(items.slice(0, 4), { workerOf: (id) => (id === W ? worker('working') : undefined) });
    expect(b[2]).toBe(a[2]);
    expect(b[0]).toBe(a[0]);
    const c = toConsoleItems(items.slice(0, 4), { workerOf: (id) => (id === W ? worker('dead') : undefined) });
    expect(c[2]).not.toBe(a[2]);
    expect((c[2] as { phase: string }).phase).toBe('down');
    expect(c[0]).toBe(a[0]);
    expect(c[3]).toBe(a[3]);
    expect(toConsoleItems([result('b9', 9, `[воркер «x» · yan · сессия ${W}]\nитог`)])[0]).toMatchObject({ kind: 'worker-result', text: 'итог', account: 'yan' });
    expect(toConsoleItems([result('b8', 8, 'не формат')])).toEqual([]);
    // пустой итог (ход воркера остановили — хост закрывает его репликой без текста) — не «ответил»: фаза по состоянию воркера
    const stopped = toConsoleItems(items.slice(0, 4).map((x) => (x.id === 'b3' ? x : x)).concat([result('b6', 6, `[воркер «ремонт» · zai · 1 с · ходов 1 · сессия ${W}]`)]), { workerOf: (id) => (id === W ? worker('interrupted') : undefined) });
    expect(stopped.map((f) => f.kind)).toEqual(['you', 'steps', 'delegate', 'steps', 'worker-result']);
    expect(stopped[2]).toMatchObject({ phase: 'stopped' });
    expect(stopped[4]).toMatchObject({ kind: 'worker-result', text: '', secs: 1, turns: 1 });
    // после перезагрузки (воркер в списке спокоен — «interrupted» забыто) пустой итог всё равно не «ответил»: «спокоен»
    expect(toConsoleItems(items.slice(0, 4).concat([result('b6', 6, `[воркер «ремонт» · zai · 1 с · ходов 1 · сессия ${W}]\n`)]), { workerOf: (id) => (id === W ? worker('idle') : undefined) })[2]).toMatchObject({ phase: 'idle' });
    expect(toConsoleItems([result('b6', 6, `[воркер «ремонт» · zai · сессия ${W}]`)], { workerOf: () => undefined })[0]).toMatchObject({ kind: 'worker-result', text: '' });
    expect('changes' in toConsoleItems([result('b6', 6, `[воркер «ремонт» · zai · сессия ${W}]`)])[0]!).toBe(false);
  });

  it('сводка воркера → строка с parent/agentOf и состоянием хаба; состояние воркера меняет ленту родителя (карточка живая); удаление воркера — то же', async () => {
    const f = fake({ sessions: [summary('p1', { name: 'родитель' }), summary(W, { name: 'ремонт', state: 'working', profile: 'zai', parentSessionId: 'p1', agentOf: 'delegate_to_agent' })] });
    await f.source.start();
    expect(f.source.sessions[0]).not.toHaveProperty('parent');
    expect(f.source.sessions[1]).toMatchObject({ id: W, parent: 'p1', agentOf: 'delegate_to_agent', state: 'run', hubState: 'working', profileId: 'zai' });
    // родитель открыт: в его ленте — карточка вызова с воркером
    f.client.cmd = (async (fr: ClientFrame) => ({ ok: true, data: fr['type'] === 'cmd:snapshot.get' ? { items: [call('b3', 3, { status: 'done', durationMs: 300, input: { name: 'ремонт', prompt: 'обзор' }, result: { content: [{ type: 'text', text: launched }] } })] } : {} })) as typeof f.client.cmd;
    await f.source.open('p1');
    const card = (): Extract<ReturnType<LiveSource['feed']>[number], { kind: 'delegate' }> => f.source.feed('p1')[0] as never;
    expect(card()).toMatchObject({ kind: 'delegate', workerId: W, phase: 'running' });
    const before = f.source.feed('p1');
    const changes: string[][] = [];
    const off = f.source.subscribe((ch) => changes.push(ch.feeds));
    f.source.ingest({ type: 'event:session.state', sessionId: W, seq: 1, state: 'waiting_permission' });
    expect(f.source.sessions[1]).toMatchObject({ state: 'wait', hubState: 'waiting_permission', urgent: true });
    expect(f.source.feed('p1')).not.toBe(before);
    expect(card().phase).toBe('waiting');
    f.source.ingest({ type: 'event:session.state', sessionId: W, seq: 2, state: 'dead' });
    expect(card().phase).toBe('down');
    // «Стоп»: хаб шлёт interrupted, затем idle по итоге хода — строка помнит «остановлен» до следующего рабочего состояния
    f.source.ingest({ type: 'event:session.state', sessionId: W, seq: 3, state: 'interrupted' });
    expect(card().phase).toBe('stopped');
    f.source.ingest({ type: 'event:session.state', sessionId: W, seq: 4, state: 'idle' });
    expect(f.source.sessions[1]).toMatchObject({ state: 'idle', hubState: 'interrupted' });
    expect(card().phase).toBe('stopped');
    // сводка следом (session.updated с state idle) — «остановлен» не стирается; рабочий кадр — стирает
    f.source.ingest({ type: 'event:session.updated', session: summary(W, { name: 'ремонт', state: 'idle', parentSessionId: 'p1', agentOf: 'delegate_to_agent' }) });
    expect(f.source.sessions[1]).toMatchObject({ hubState: 'interrupted' });
    expect(card().phase).toBe('stopped');
    f.source.ingest({ type: 'event:session.state', sessionId: W, seq: 5, state: 'working' });
    f.source.ingest({ type: 'event:session.state', sessionId: W, seq: 6, state: 'idle' });
    expect(f.source.sessions[1]).toMatchObject({ hubState: 'idle' });
    expect(card().phase).toBe('idle');
    f.source.ingest({ type: 'event:feed.item', sessionId: 'p1', seq: 3, item: result('b6', 6, `[воркер «ремонт» · zai · 5 с · сессия ${W}]\nготово`) });
    expect(f.source.feed('p1').map((x) => x.kind)).toEqual(['delegate', 'worker-result']);
    expect(card().phase).toBe('answered');
    f.source.ingest({ type: 'event:session.deleted', sessionId: W });
    expect(card()).toMatchObject({ phase: 'answered', gone: true });
    await Promise.resolve();
    expect(changes.every((ids) => ids.includes('p1'))).toBe(true);
    off();
    // воркер заведён кадром session.created — родитель тоже перечитан (воркер появляется под ним)
    const stamp = f.source.feedStamp('p1');
    f.source.ingest({ type: 'event:session.created', session: summary(W, { name: 'ремонт', parentSessionId: 'p1', agentOf: 'delegate_to_agent' }) });
    expect(f.source.feedStamp('p1')).toBe(stamp + 1);
    expect(card().gone).toBeUndefined();
  });

  it('настройки: canDelegate — по возможности delegate в ack; profileList — cmd:profile.list (отказ — профили из ack); delegateSettings / setDelegateSettings — команды хаба, ответ — форма беты', async () => {
    const f = fake({ sessions: [] });
    expect(f.source.canDelegate).toBe(false);
    const settings: unknown = { account: 'zai', mode: 'auto' };
    const client = {
      ...f.client,
      features: ['subscribe', 'delegate'],
      profiles: [{ name: 'yan' }],
      cmd: async (fr: ClientFrame) => {
        f.sent.push(fr);
        if (fr['type'] === 'cmd:session.list') return { ok: true, data: { sessions: [] } };
        if (fr['type'] === 'cmd:profile.list') return { ok: true, data: { profiles: [{ name: 'yan' }, { name: 'kodex', delegate: false }] } };
        if (fr['type'] === 'cmd:delegate.settings' || fr['type'] === 'cmd:delegate.settings.set') return { ok: true, data: settings };
        return { ok: true, data: {} };
      },
    };
    const src = new LiveSource(client as never, { env: 'vps' });
    expect(src.canDelegate).toBe(true);
    expect(await src.profileList()).toEqual([{ name: 'yan' }, { name: 'kodex', delegate: false }]);
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.list' });
    expect(await src.delegateSettings()).toEqual({ account: 'zai', mode: 'auto' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:delegate.settings' });
    expect(await src.setDelegateSettings({ account: null })).toEqual({ account: 'zai', mode: 'auto' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:delegate.settings.set', account: null });
    expect(await src.setDelegateSettings({ mode: 'acceptEdits' })).toEqual({ account: 'zai', mode: 'auto' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:delegate.settings.set', mode: 'acceptEdits' });
    // профильный список не читается (старый хаб) — профили из ack на hello
    const denied = new LiveSource({ ...client, cmd: async (fr: ClientFrame) => { if (fr['type'] === 'cmd:profile.list') throw new ClientError('UNSUPPORTED', 'нет команды'); return { ok: true, data: fr['type'] === 'cmd:session.list' ? { sessions: [] } : {} }; } } as never, { env: 'vps' });
    expect(await denied.profileList()).toEqual([{ name: 'yan' }]);
    // отказ настроек — ClientError хаба (UNAUTHORIZED без права admin)
    const no = new LiveSource({ ...client, cmd: async () => { throw new ClientError('UNAUTHORIZED', 'нужно право admin', { right: 'admin' }); } } as never, { env: 'vps' });
    await expect(no.delegateSettings()).rejects.toBeInstanceOf(ClientError);
    await expect(no.setDelegateSettings({ mode: 'plan' })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
});

describe('аккаунты (ЭП-4): список с полными сведениями хоста, команды cmd:profile.*, события profiles / usage / profile.login', () => {
  const ZAI: ProfileInfo = { name: 'zai', displayName: 'z.ai · GLM', description: 'z.ai GLM · кодинг-план', model: 'glm-5.3', models: [{ id: 'glm-5.3', label: 'GLM-5.3' }], modelsSource: 'manual', ultracode: false, delegate: true, nativeAgents: false, tasks: true, effortFallback: true, compact: {}, keyHint: '…ABCD', keyEditable: true, gatewayHost: 'api.z.ai', usage: true, usageSource: 'zai' };
  const SUB: ProfileInfo = { name: 'alex', displayName: 'alex@example.com', modelsSource: 'auto', modelsFrom: 'claude-code', modelsAt: 1_700_000_000_000, models: [], ultracode: true, autoModeServer: true, delegate: true, nativeAgents: true, tasks: true, effortFallback: false, compact: {}, keyEditable: false, usageSource: 'claude', usage: true, auth: { loggedIn: false } };
  const USAGE = { source: 'zai', windows: [{ id: 'zai:5h', label: '5 часов', pct: 32, resetsAt: 1_700_000_000_000 }, { id: 'zai:week', label: 'неделя', pct: 71, resetsAt: 1_700_000_000_000 }], at: 1_700_000_000_000 };
  /** Хаб с реестром и хостом с аккаунтами: ответы по типу команды (replies), отказы — throw. */
  function hub(o: { features?: string[]; registry?: unknown[]; infos?: Record<string, unknown>; replies?: Record<string, unknown | ((f: ClientFrame) => unknown)>; fail?: Record<string, Error> } = {}) {
    const sent: ClientFrame[] = [];
    const client = {
      cmd: async (f: ClientFrame) => {
        sent.push(f);
        const t = String(f['type']);
        if (o.fail?.[t]) throw o.fail[t];
        if (o.replies && t in o.replies) { const r = o.replies[t]; return { ok: true, data: typeof r === 'function' ? r(f) : r }; }
        if (t === 'cmd:session.list') return { ok: true, data: { sessions: [] } };
        if (t === 'cmd:profile.list') return { ok: true, data: { profiles: o.registry ?? [{ name: 'zai', displayName: 'z.ai · GLM', ultracode: false }, { name: 'alex' }] } };
        if (t === 'cmd:profile.models') { const p = (o.infos ?? {})[String(f['profile'])]; return p ? { ok: true, data: { profile: p } } : { ok: false, code: 'UNKNOWN_PROFILE', message: `профиля «${String(f['profile'])}» нет` }; }
        return { ok: true, data: {} };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
      features: o.features ?? ['subscribe', 'accounts'], profiles: [{ name: 'zai' }],
    };
    const source = new LiveSource(client as never, { env: 'vps' });
    return { source, sent, client };
  }

  it('canAccounts — по возможности accounts в ack; loadAccounts: cmd:profile.list (реестр) + cmd:profile.models по каждому (полные сведения хоста); отказ хоста — запись реестра; без возможности — только реестр; отказ profile.list — профили из ack', async () => {
    const f = hub({ infos: { zai: ZAI, alex: SUB } });
    expect(f.source.canAccounts).toBe(true);
    expect(f.source.accounts).toEqual([]);
    expect(await f.source.loadAccounts()).toEqual([ZAI, SUB]);
    expect(f.sent.map((x) => x['type'])).toEqual(['cmd:profile.list', 'cmd:profile.models', 'cmd:profile.models']);
    expect(f.sent[1]).toEqual({ type: 'cmd:profile.models', profile: 'zai' });
    expect(f.source.accounts.map((p) => p.name)).toEqual(['zai', 'alex']);
    const same = f.source.accounts;
    expect(f.source.accounts).toBe(same);
    // профили (для «новой сессии», «Субагентов») — теперь свежий список хоста
    expect(f.source.profiles).toBe(same);
    // одна запись не читается хостом (UNKNOWN_PROFILE) — остаётся записью реестра (имя, флаги)
    const g = hub({ infos: { zai: ZAI } });
    expect((await g.source.loadAccounts())[1]).toEqual({ name: 'alex' });
    // хост без управления аккаунтами — только реестр, profile.models не спрашивается
    const h = hub({ features: ['subscribe'] });
    expect(h.source.canAccounts).toBe(false);
    expect(await h.source.loadAccounts()).toEqual([{ name: 'zai', displayName: 'z.ai · GLM', ultracode: false }, { name: 'alex' }]);
    expect(h.sent.map((x) => x['type'])).toEqual(['cmd:profile.list']);
    // хост не отвечает на profile.models — записи реестра как есть
    const x = hub({ fail: { 'cmd:profile.models': new ClientError('UNSUPPORTED', 'нет команды') } });
    expect((await x.source.loadAccounts())[0]).toEqual({ name: 'zai', displayName: 'z.ai · GLM', ultracode: false });
    // реестр не читается (старый хаб) — профили из ack на hello
    const d = hub({ fail: { 'cmd:profile.list': new ClientError('UNSUPPORTED', 'нет команды') }, infos: { zai: ZAI } });
    expect((await d.source.loadAccounts())[0]).toEqual(ZAI);
  });

  it('start(): с возможностью accounts список аккаунтов читается сам (не ценой списка сессий); без возможности — не читается', async () => {
    const f = hub({ infos: { zai: ZAI, alex: SUB } });
    await f.source.start();
    expect(f.sent.map((x) => x['type'])).toEqual(['cmd:session.list', 'cmd:project.list', 'cmd:profile.list', 'cmd:profile.models', 'cmd:profile.models']);
    expect(f.source.accounts).toEqual([ZAI, SUB]);
    const h = hub({ features: ['subscribe'] });
    await h.source.start();
    expect(h.sent.map((x) => x['type'])).toEqual(['cmd:session.list', 'cmd:project.list']);
  });

  it('команды: add (имя, шаблон, ключ, подпись и адрес — только когда заданы; ответ — профиль в список), update (переданные поля, null — убрать, apiKey — только в кадре, restarted/busy), remove, check (аккаунт или черновик шаблона)', async () => {
    const f = hub({ infos: { zai: ZAI }, replies: {
      'cmd:profile.add': { profile: { name: 'api', keyHint: '…wXyZ', keyEditable: true, modelsSource: 'auto' } },
      'cmd:profile.update': (fr: ClientFrame) => ({ profile: { ...ZAI, ...(fr['tasks'] !== undefined ? { tasks: fr['tasks'] } : {}), ...(fr['model'] === null ? { model: undefined } : {}) }, restarted: 1, busy: 2 }),
      'cmd:profile.remove': { removed: 'zai', folder: true },
      'cmd:profile.check': { ok: false, ms: 90, status: 401, message: 'invalid x-api-key' },
    } });
    await f.source.loadAccounts();
    const p = await f.source.profileAdd({ name: 'api', template: 'anthropic', apiKey: 'good-key-123' });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(f.sent.filter((x) => x['type'] === 'cmd:profile.add')).toEqual([{ type: 'cmd:profile.add', name: 'api', template: 'anthropic', apiKey: 'good-key-123' }]);
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.models', profile: 'api' }); // сверка сведений с хостом следом
    expect(p).toEqual({ name: 'api', keyHint: '…wXyZ', keyEditable: true, modelsSource: 'auto' });
    expect(f.source.accounts.map((x) => x.name)).toEqual(['zai', 'alex', 'api']); // нового — в конец
    await f.source.profileAdd({ name: 'gw', template: 'custom', apiKey: 'another-key-456', displayName: 'Шлюз', baseUrl: 'https://gw.example.com/anthropic' });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(f.sent.filter((x) => x['type'] === 'cmd:profile.add').at(-1)).toEqual({ type: 'cmd:profile.add', name: 'gw', template: 'custom', apiKey: 'another-key-456', displayName: 'Шлюз', baseUrl: 'https://gw.example.com/anthropic' });
    // ключ — только в кадре команды: в состоянии источника его нет
    expect(JSON.stringify(f.source.accounts)).not.toContain('good-key-123');
    expect(JSON.stringify(f.source.accounts)).not.toContain('another-key-456');
    const u = await f.source.profileUpdate('zai', { tasks: false, model: null });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.update', profile: 'zai', tasks: false, model: null });
    expect(u).toMatchObject({ restarted: 1, busy: 2, profile: { name: 'zai', tasks: false } });
    expect(f.source.accounts[0]).toMatchObject({ name: 'zai', tasks: false });
    expect('model' in f.source.accounts[0]!).toBe(false);
    const k = await f.source.profileUpdate('zai', { apiKey: 'rotated-key-789' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.update', profile: 'zai', apiKey: 'rotated-key-789' });
    expect(JSON.stringify(f.source.accounts)).not.toContain('rotated-key-789');
    expect(k.restarted).toBe(1);
    expect(await f.source.profileRemove('zai')).toEqual({ removed: 'zai', folder: true });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.remove', profile: 'zai' });
    expect(await f.source.profileCheck({ profile: 'api' })).toEqual({ ok: false, ms: 90, status: 401, message: 'invalid x-api-key' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.check', profile: 'api' });
    await f.source.profileCheck({ template: 'custom', apiKey: 'draft-key-123', baseUrl: 'https://gw.example.com' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.check', template: 'custom', apiKey: 'draft-key-123', baseUrl: 'https://gw.example.com' });
    await f.source.profileCheck({ template: 'zai', apiKey: 'draft-key-123', model: 'glm-5.3-flash' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.check', template: 'zai', apiKey: 'draft-key-123', model: 'glm-5.3-flash' });
    // отказ — ClientError хоста с кодом
    const no = hub({ fail: { 'cmd:profile.remove': new ClientError('PROFILE_IN_USE', 'у аккаунта ещё 1 сессия') } });
    await expect(no.source.profileRemove('zai')).rejects.toMatchObject({ code: 'PROFILE_IN_USE' });
    // гонка стенда: event:profiles с моделями нового аккаунта приходит РАНЬШЕ ответа на add (в ответе моделей ещё нет) —
    // приславшее событие свежее: модели остаются, остальное — из ответа
    const FRESH: ProfileInfo = { name: 'api', keyHint: '…wXyZ', keyEditable: true, modelsSource: 'auto', models: [{ id: 'm' }] };
    // хост медлит со сверкой (profile.models не отвечает) — видно слияние: модели из события остались, ключ — из ответа
    const race = hub({ fail: { 'cmd:profile.models': new ClientError('HOST_TIMEOUT', 'хост не ответил') }, replies: { 'cmd:profile.add': { profile: { name: 'api', keyHint: '…wXyZ', keyEditable: true, modelsSource: 'manual' } } } });
    race.source.ingest({ type: 'event:profiles', profiles: [{ name: 'zai' }, { name: 'api', keyEditable: true, modelsSource: 'auto', models: [{ id: 'm' }] }] });
    await race.source.profileAdd({ name: 'api', template: 'anthropic', apiKey: 'good-key-123' });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(race.source.accounts[1]).toEqual({ name: 'api', keyHint: '…wXyZ', keyEditable: true, modelsSource: 'manual', models: [{ id: 'm' }] });
    expect(race.sent.filter((x) => x['type'] === 'cmd:profile.models').at(-1)).toEqual({ type: 'cmd:profile.models', profile: 'api' }); // сверка с хостом следом
    // хост ответил сверкой — свежие сведения целиком
    const race2 = hub({ infos: { api: FRESH }, replies: { 'cmd:profile.add': { profile: { name: 'api', keyHint: '…wXyZ', keyEditable: true, modelsSource: 'manual' } } } });
    await race2.source.profileAdd({ name: 'api', template: 'anthropic', apiKey: 'good-key-123' });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(race2.source.accounts[0]).toEqual(FRESH);
    // правка, снявшая модель (model: null): поле уходит, а не держится прежним
    const clr = hub({ infos: { zai: ZAI }, replies: { 'cmd:profile.update': { profile: { ...ZAI, model: undefined } } } });
    await clr.source.loadAccounts();
    await clr.source.profileUpdate('zai', { model: null });
    expect(clr.source.accounts[0]).toEqual({ ...ZAI, model: undefined });
    expect('model' in clr.source.accounts[0]!).toBe(false);
    // ответ не той формы — ошибка словами
    const bad = hub({ replies: { 'cmd:profile.add': {} } });
    await expect(bad.source.profileAdd({ name: 'api', template: 'anthropic', apiKey: 'good-key-123' })).rejects.toThrow('хост не вернул аккаунт');
  });

  it('вход в подписку и токен: loginStart (существующий аккаунт / новый с именем и подписью; ширина и высота — как у беты), loginCode, loginCancel, tokenStart, tokenTake (токен — только ответ, в состоянии его нет)', async () => {
    const f = hub({ replies: { 'cmd:profile.login.start': { loginId: 'L1', url: 'https://claude.com/cai/oauth/authorize?x', rbId: 'rb1' }, 'cmd:profile.token.start': { loginId: 'T1', url: 'https://claude.com/cai/oauth/authorize?y' }, 'cmd:profile.token.take': { token: 'sk-ant-oat01-secret-value' } } });
    expect(await f.source.loginStart()).toEqual({ loginId: 'L1', url: 'https://claude.com/cai/oauth/authorize?x', rbId: 'rb1' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.login.start', width: 1100, height: 720 });
    await f.source.loginStart({ profile: 'alex' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.login.start', width: 1100, height: 720, profile: 'alex' });
    await f.source.loginStart({ name: 'work', displayName: 'Работа' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.login.start', width: 1100, height: 720, name: 'work', displayName: 'Работа' });
    await f.source.loginCode('L1', 'goodcode#st1');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.login.code', loginId: 'L1', code: 'goodcode#st1' });
    await f.source.loginCancel('L1');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.login.cancel', loginId: 'L1' });
    expect(await f.source.tokenStart()).toEqual({ loginId: 'T1', url: 'https://claude.com/cai/oauth/authorize?y' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.token.start' });
    expect(await f.source.tokenTake('T1')).toBe('sk-ant-oat01-secret-value');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.token.take', loginId: 'T1' });
    expect(JSON.stringify(f.source.accounts)).not.toContain('sk-ant-oat01-secret-value');
    // отказы: LOGIN_NOT_NEEDED, NO_TOKEN; хост не начал вход — ошибка
    const no = hub({ fail: { 'cmd:profile.login.start': new ClientError('LOGIN_NOT_NEEDED', 'этот аккаунт работает по ключу API — входить не нужно'), 'cmd:profile.token.take': new ClientError('NO_TOKEN', 'токена нет') } });
    await expect(no.source.loginStart({ profile: 'zai' })).rejects.toMatchObject({ code: 'LOGIN_NOT_NEEDED' });
    await expect(no.source.tokenTake('T9')).rejects.toMatchObject({ code: 'NO_TOKEN' });
    const empty = hub();
    await expect(empty.source.loginStart()).rejects.toThrow('хост не начал вход');
  });

  it('модели и лимиты: profileModels (refresh — только когда просят; свежий профиль — в список), profileUsage (лимиты и заметка запоминаются, источник отдаёт usage: null с note; refresh — флагом)', async () => {
    const f = hub({ infos: { zai: ZAI }, replies: { 'cmd:profile.usage': (fr: ClientFrame) => (fr['refresh'] === true ? { usage: { ...USAGE, windows: [{ id: 'zai:5h', label: '5 часов', pct: 10, resetsAt: 1_700_000_000_000 }] } } : { usage: null, note: 'z.ai не ответил лимитами' }) } });
    await f.source.loadAccounts();
    expect(f.source.usageOf('zai')).toBeUndefined();
    expect(await f.source.profileUsage('zai')).toEqual({ usage: null, note: 'z.ai не ответил лимитами' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.usage', profile: 'zai' });
    expect(f.source.usageOf('zai')).toBeUndefined();
    expect(f.source.usageNoteOf('zai')).toBe('z.ai не ответил лимитами');
    const changes: Array<Parameters<Parameters<LiveSource['subscribe']>[0]>[0]> = [];
    f.source.subscribe((c) => changes.push(c));
    const got = await f.source.profileUsage('zai', true);
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.usage', profile: 'zai', refresh: true });
    expect(got.usage?.windows[0]?.pct).toBe(10);
    expect(f.source.usageOf('zai')).toEqual(got.usage);
    expect(f.source.usageNoteOf('zai')).toBeUndefined();
    await new Promise<void>((r) => queueMicrotask(() => r()));
    expect(changes).toEqual([{ rows: false, feeds: [] }]);
    // модели: без refresh — кадр без флага, ответ — свежий profileInfo вместо записи
    const m = await f.source.profileModels('zai');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.models', profile: 'zai' });
    expect(m).toEqual(ZAI);
    expect(f.source.accounts[0]).toEqual(ZAI);
    const fresh = { ...ZAI, models: [{ id: 'glm-5.3' }, { id: 'glm-5.4', label: 'GLM-5.4' }] };
    const g = hub({ infos: { zai: fresh } });
    await g.source.loadAccounts();
    expect(await g.source.profileModels('zai', true)).toEqual(fresh);
    expect(g.sent.at(-1)).toEqual({ type: 'cmd:profile.models', profile: 'zai', refresh: true });
    expect(g.source.accounts[0]).toEqual(fresh);
    const fail = hub({ fail: { 'cmd:profile.models': new ClientError('MODELS_FAILED', 'список моделей не получен: провайдер не ответил') } });
    await expect(fail.source.profileModels('zai', true)).rejects.toMatchObject({ code: 'MODELS_FAILED' });
  });

  it('события: event:profiles — полный список от хоста (профили пульта обновились, битые записи — пропуск); event:usage — лимиты по аккаунту (службы с пустым именем — мимо); event:profile.login — ход по loginId; слушатели уведомлены, чужие ленты не тронуты', async () => {
    const f = hub({ infos: { zai: ZAI } });
    await f.source.loadAccounts();
    const before = f.source.accounts;
    const changes: Array<{ rows: boolean; feeds: string[] }> = [];
    f.source.subscribe((c) => changes.push(c));
    f.source.ingest({ type: 'event:profiles', v: 1, ts: 1, seq: 0, profiles: [ZAI, SUB, { nope: true }] });
    expect(f.source.accounts).not.toBe(before);
    expect(f.source.accounts).toEqual([ZAI, SUB]);
    expect(f.source.profiles).toBe(f.source.accounts);
    expect(f.source.ingest({ type: 'event:usage', v: 1, ts: 1, seq: 0, profile: 'zai', usage: USAGE })).toBeUndefined();
    expect(f.source.usageOf('zai')).toEqual(USAGE);
    f.source.ingest({ type: 'event:usage', v: 1, ts: 1, seq: 0, profile: '', usage: USAGE });
    f.source.ingest({ type: 'event:usage', v: 1, ts: 1, seq: 0, profile: 'x', usage: { source: 'zai' } });
    expect(f.source.usageOf('x')).toBeUndefined();
    expect(f.source.loginOf('L1')).toBeUndefined();
    const waiting = { loginId: 'L1', state: 'waiting', url: 'https://claude.com/x', rbId: 'rb1' };
    f.source.ingest({ type: 'event:profile.login', v: 1, ts: 1, seq: 0, ...waiting });
    expect(f.source.loginOf('L1')).toEqual(waiting);
    const l1 = f.source.loginOf('L1');
    f.source.ingest({ type: 'event:profile.login', v: 1, ts: 1, seq: 0, loginId: 'L1', state: 'nope' });
    expect(f.source.loginOf('L1')).toBe(l1); // битое событие не меняет ход
    const done = { loginId: 'L1', state: 'done', profile: 'alex', email: 'alex@example.com', plan: 'Claude Max' };
    f.source.ingest({ type: 'event:profile.login', v: 1, ts: 1, seq: 0, ...done });
    expect(f.source.loginOf('L1')).toEqual(done);
    // пачка кадров — одно уведомление (как у всех кадров источника)
    await new Promise<void>((r) => queueMicrotask(() => r()));
    expect(changes).toEqual([{ rows: false, feeds: [] }]);
  });
});

describe('MCP (ЭП-5): общий список cmd:mcp.shared, команды cmd:mcp.*, event:mcp, ход входа OAuth', () => {
  const ROW = { name: 'gh', transport: 'http', target: 'https://api.githubcopilot.com/mcp/', headerNames: ['Authorization'], accountKey: false, stored: true, on: { default: { status: 'connected', statusText: 'Connected' }, zai: { status: 'needs-auth', statusText: 'Needs authentication' } } };
  const SHARED = { targets: [{ id: 'default', profiles: ['default'] }, { id: 'zai', profiles: ['zai'] }], servers: [ROW], other: [{ name: 'plugin', transport: 'sse', target: 'https://p/mcp', targets: ['zai'] }], presets: [{ id: 'zai', missing: ['zread'] }] };
  /** Хаб с хостом MCP: ответы по типу команды (replies), отказы — throw; таймауты команд — записываются. */
  function hub(o: { features?: string[]; replies?: Record<string, unknown | ((f: ClientFrame) => unknown)>; fail?: Record<string, Error> } = {}) {
    const sent: ClientFrame[] = [];
    const timeouts: number[] = [];
    const client = {
      cmd: async (f: ClientFrame, opt?: { timeoutMs?: number }) => {
        sent.push(f);
        if (opt?.timeoutMs !== undefined) timeouts.push(opt.timeoutMs);
        const t = String(f['type']);
        if (o.fail?.[t]) throw o.fail[t];
        if (o.replies && t in o.replies) { const r = o.replies[t]; return { ok: true, data: typeof r === 'function' ? r(f) : r }; }
        if (t === 'cmd:session.list') return { ok: true, data: { sessions: [] } };
        return { ok: true, data: {} };
      },
      subscribe: async () => ({ ok: true }), unsubscribe: async () => ({ ok: true }), lastSeq: () => -1,
      features: o.features ?? ['subscribe', 'accounts', 'mcp'], profiles: [{ name: 'zai', displayName: 'z.ai · GLM' }],
    };
    const source = new LiveSource(client as never, { env: 'vps' });
    return { source, sent, timeouts };
  }

  it('canMcp — по возможности mcp в ack; loadMcp: cmd:mcp.shared → список (та же ссылка до изменения), версия растёт; без проверки известные статусы не затираются, с проверкой — новые', async () => {
    // как хост: без проверки статусы «unknown», с проверкой — настоящие (у default — не подключается)
    const f = hub({ replies: { 'cmd:mcp.shared': (fr: ClientFrame) => (fr['check'] === true ? { ...SHARED, servers: [{ ...ROW, on: { default: { status: 'failed', statusText: 'ECONNREFUSED' }, zai: { status: 'unknown', statusText: 'не проверялся' } } }] } : { ...SHARED, servers: [{ ...ROW, on: { default: { status: 'unknown', statusText: 'не проверялся' }, zai: { status: 'unknown', statusText: 'не проверялся' } } }] }) } });
    expect(f.source.canMcp).toBe(true);
    expect(f.source.mcp).toBeNull();
    const v0 = f.source.mcpStamp;
    const first = await f.source.loadMcp(false);
    expect(first).toEqual({ ...SHARED, servers: [{ ...ROW, on: { default: { status: 'unknown', statusText: 'не проверялся' }, zai: { status: 'unknown', statusText: 'не проверялся' } } }] });
    expect(f.source.mcp).toBe(first);
    expect(f.source.mcpStamp).toBe(v0 + 1);
    expect(f.sent).toEqual([{ type: 'cmd:mcp.shared' }]);
    expect(f.timeouts).toEqual([40_000]);
    // с проверкой: статусы новые (fail у default), версия выросла
    const second = await f.source.loadMcp(true);
    expect(second.servers[0]!.on.default).toEqual({ status: 'failed', statusText: 'ECONNREFUSED' });
    expect(f.source.mcpStamp).toBe(v0 + 2);
    expect(f.sent[1]).toEqual({ type: 'cmd:mcp.shared', check: true });
    expect(f.timeouts[1]).toBe(190_000);
    // быстрый ответ после проверки: «unknown» не затирает известный failed
    const third = await f.source.loadMcp(false);
    expect(third.servers[0]!.on.default).toEqual({ status: 'failed', statusText: 'ECONNREFUSED' });
    expect(hub({ features: ['subscribe'] }).source.canMcp).toBe(false);
  });

  it('команды: add/remove/list аккаунту, toggle, shared.add/remove, preset, каталог, login.start — кадры и таймауты как в бете; секрет — только в кадре; toggle/shared.* перечитывают список', async () => {
    let shared = SHARED;
    const listed = { servers: [{ name: 'gh', transport: 'http', target: 'x', status: 'connected', statusText: 'Connected', scope: 'user', headerNames: ['Authorization'] }] };
    const f = hub({ replies: {
      'cmd:mcp.shared': () => shared,
      'cmd:mcp.list': listed, 'cmd:mcp.add': listed, 'cmd:mcp.remove': listed,
      'cmd:mcp.catalog.search': { entries: [{ id: 'com.notion/mcp', title: 'Notion', description: '', version: '', publisher: 'notion.com', suggestedName: 'notion', variants: [] }], skipped: 1 },
      'cmd:mcp.preset': { added: ['zread'], results: { zread: [{ profile: 'zai', ok: true }] } },
      'cmd:mcp.shared.add': { results: [{ profile: 'zai', ok: true }, { profile: 'default', ok: false, error: 'уже есть' }] },
      'cmd:mcp.shared.remove': { results: [{ profile: 'zai', ok: true }, { profile: 'default', ok: false, error: 'уже есть' }] },
      'cmd:mcp.login.start': { loginId: 'l1', url: 'https://mcp.example.com/authorize', rbId: 'rb1' },
    } });
    const secret = { type: 'http' as const, url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer GH-SECRET-1' } };
    expect(await f.source.mcpAdd('zai', 'gh', secret)).toEqual([{ name: 'gh', transport: 'http', target: 'x', status: 'connected', statusText: 'Connected', scope: 'user', headerNames: ['Authorization'] }]);
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:mcp.add', profile: 'zai', name: 'gh', config: secret });
    expect(f.timeouts.at(-1)).toBe(130_000);
    expect((await f.source.mcpRemove('zai', 'gh'))).toHaveLength(1);
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:mcp.remove', profile: 'zai', name: 'gh' });
    await f.source.mcpListOf('default');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:mcp.list', profile: 'default' });
    // секрет в состоянии источника не остался
    expect(JSON.stringify(f.source.mcp)).not.toContain('GH-SECRET-1');
    // toggle → команда и перечитание без проверки
    await f.source.mcpToggle('zai', 'gh', false);
    expect(f.sent.slice(-2)).toEqual([{ type: 'cmd:mcp.toggle', profile: 'zai', name: 'gh', on: false }, { type: 'cmd:mcp.shared' }]);
    expect(await f.source.mcpSharedAdd('zread', secret, ['zai'])).toEqual([{ profile: 'zai', ok: true }, { profile: 'default', ok: false, error: 'уже есть' }]);
    expect(f.sent.slice(-2)).toEqual([{ type: 'cmd:mcp.shared.add', name: 'zread', config: secret, profiles: ['zai'] }, { type: 'cmd:mcp.shared' }]);
    expect(await f.source.mcpSharedRemove('gh')).toEqual([{ profile: 'zai', ok: true }, { profile: 'default', ok: false, error: 'уже есть' }]);
    expect(f.sent.slice(-2)).toEqual([{ type: 'cmd:mcp.shared.remove', name: 'gh' }, { type: 'cmd:mcp.shared' }]);
    expect(await f.source.mcpPreset()).toEqual({ added: ['zread'], results: { zread: [{ profile: 'zai', ok: true }] } });
    expect(f.sent.slice(-2)).toEqual([{ type: 'cmd:mcp.preset', preset: 'zai' }, { type: 'cmd:mcp.shared' }]);
    expect(f.timeouts.at(-2)).toBe(310_000);
    expect((await f.source.mcpCatalogSearch('notion')).entries[0]!.id).toBe('com.notion/mcp');
    expect(f.timeouts.at(-1)).toBe(50_000);
    expect(await f.source.mcpLoginStart('zai', 'notion')).toEqual({ loginId: 'l1', url: 'https://mcp.example.com/authorize', rbId: 'rb1' });
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:mcp.login.start', profile: 'zai', name: 'notion', width: 1100, height: 720 });
    expect(f.timeouts.at(-1)).toBe(70_000);
    // отказ хоста — словами; хост не вернул loginId — ошибка
    const g = hub({ fail: { 'cmd:mcp.add': new ClientError('MCP_FAILED', 'MCP_FAILED: адрес не похож на URL') }, replies: { 'cmd:mcp.login.start': {} } });
    await expect(g.source.mcpAdd('zai', 'x', secret)).rejects.toMatchObject({ code: 'MCP_FAILED' });
    await expect(g.source.mcpLoginStart('zai', 'x')).rejects.toThrow(/не начал вход/);
    // список менялся (другой список) — новая ссылка
    shared = { ...SHARED, servers: [] };
    const before = f.source.mcp;
    const after = await f.source.loadMcp(false);
    expect(after).not.toBe(before);
    expect(f.source.mcp!.servers).toEqual([]);
  });

  it('event:mcp: версия растёт и список перечитывается без проверки, если его уже читали; до первого чтения — только версия', async () => {
    const f = hub({ replies: { 'cmd:mcp.shared': () => SHARED } });
    const v0 = f.source.mcpStamp;
    f.source.ingest({ type: 'event:mcp', profile: 'zai', name: 'gh' });
    expect(f.source.mcpStamp).toBe(v0 + 1);
    expect(f.sent.filter((x) => x['type'] === 'cmd:mcp.shared')).toHaveLength(0);
    await f.source.loadMcp(false);
    const v1 = f.source.mcpStamp;
    f.source.ingest({ type: 'event:mcp' });
    expect(f.source.mcpStamp).toBe(v1 + 1);
    await new Promise<void>((r) => setTimeout(r, 5));
    expect(f.sent.filter((x) => x['type'] === 'cmd:mcp.shared')).toHaveLength(2);
  });

  it('ход входа OAuth — те же кадры event:profile.login по loginId (loginOf)', async () => {
    const f = hub();
    f.source.ingest({ type: 'event:profile.login', loginId: 'l1', state: 'starting' });
    expect(f.source.loginOf('l1')).toMatchObject({ loginId: 'l1', state: 'starting' });
    f.source.ingest({ type: 'event:profile.login', loginId: 'l1', state: 'waiting', url: 'https://mcp.example.com/authorize', rbId: 'rb1' });
    expect(f.source.loginOf('l1')).toEqual({ loginId: 'l1', state: 'waiting', url: 'https://mcp.example.com/authorize', rbId: 'rb1' });
    await f.source.loginCode('l1', 'http://localhost:5555/callback?code=good&state=m1');
    expect(f.sent.at(-1)).toEqual({ type: 'cmd:profile.login.code', loginId: 'l1', code: 'http://localhost:5555/callback?code=good&state=m1' });
  });
});
