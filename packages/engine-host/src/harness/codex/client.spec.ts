// Клиент codex app-server против поддельного (scripts/fake-codex-app-server.mjs) — как accounts.spec.ts против
// fake-claude.mjs: рукопожатие и шлюз до него, нити и ходы, сценарии по слову, смерть процесса, stderr. Что реально ушло
// на провод — по журналу поддельного (fake-journal.jsonl в CODEX_HOME).
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { RpcError } from '../rpc.js';
import { CodexClient, codexVersion, codexVersionNumber, resolveCodexBin, type CodexClientOptions } from './client.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'fake-codex-app-server.mjs');
const BIN = [process.execPath, FAKE];
const dirs: string[] = [];
const clients: CodexClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close().catch(() => undefined);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
/** Убитый снаружи SIGKILL процесс: на POSIX — сигнал, на Windows — код 1 (TerminateProcess; сигналов там нет). */
const KILLED = process.platform === 'win32' ? { code: 1, signal: null } : { code: null, signal: 'SIGKILL' };
const KILLED_WHY = process.platform === 'win32' ? 'код 1' : 'сигнал SIGKILL';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function waitFor(pred: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error('не дождались');
    await sleep(10);
  }
}
const code = (e: unknown) => (e instanceof RpcError ? e.code : String(e));

type Params = Record<string, unknown>;
type Note = { method: string; params: Params; id?: number | string };
type J = { ts: number; dir: 'in' | 'out'; kind: 'request' | 'notification' | 'response'; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: unknown };
/** Журнал поддельного; последняя строка без \n — ещё пишется, не читаем. */
function journal(home: string): J[] {
  const file = join(home, 'fake-journal.jsonl');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (!text.endsWith('\n')) lines.pop();
  return lines.filter(Boolean).map((l) => JSON.parse(l) as J);
}
/** Ждать, пока поддельный запишет в журнал входящее с методом. */
const waitJournaled = (home: string, dir: J['dir'], method: string) => waitFor(() => journal(home).some((e) => e.dir === dir && e.method === method));

/** Поддельный app-server в своей папке CODEX_HOME; notes — всё, что он прислал уведомлением. */
function fake(env: Record<string, string> = {}, opts: Partial<CodexClientOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'cc-codex-'));
  dirs.push(home);
  const notes: Note[] = [];
  const reqs: Note[] = []; // запросы сервера → клиенту: это не уведомления, их ловит только обработчик
  const errs: string[] = [];
  const client = new CodexClient({
    bin: BIN, codexHome: home,
    env: { FAKE_CODEX_TICK_MS: '5', FAKE_CODEX_RESOLVE_MS: '80', FAKE_CODEX_LONG_MS: '400', ...env },
    onNotification: (method, params) => notes.push({ method, params: (params ?? {}) as Params }),
    onStderr: (line) => errs.push(line),
    ...opts,
  });
  clients.push(client);
  // по умолчанию — записать и не ответить (ядро ответит null → у поддельного отказ); тест подменяет своим onRequest
  for (const m of ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput']) {
    client.onRequest(m, (params, req) => { reqs.push({ method: m, id: req.id, params: (params ?? {}) as Params }); });
  }
  const has = (method: string, pred: (p: Params) => boolean = () => true) => notes.filter((n) => n.method === method && pred(n.params));
  const asked = (method: string, pred: (p: Params) => boolean = () => true) => reqs.filter((n) => n.method === method && pred(n.params));
  const wait = (method: string, pred?: (p: Params) => boolean) => waitFor(() => has(method, pred).length > 0);
  return { home, client, notes, reqs, errs, has, asked, wait };
}
type Fake = ReturnType<typeof fake>;

async function openThread(f: Fake, cwd = f.home): Promise<string> {
  const r = await f.client.request<{ thread: Params }>('thread/start', { cwd });
  expect(r.thread['cwd']).toBe(cwd);
  await f.wait('thread/started', (p) => p['threadId'] === r.thread['id']);
  return r.thread['id'] as string;
}
type Turn = { id: string; status: string; items: Params[]; error: unknown };
const startTurn = (f: Fake, threadId: string, text: string) =>
  f.client.request<{ turn: Turn }>('turn/start', { threadId, input: [{ type: 'text', text }] });
/** Ход по слову до конца: нить + turn/start + turn/completed. */
async function runWord(f: Fake, word: string): Promise<{ threadId: string; turn: Turn; done: Params; notes: Note[] }> {
  const threadId = await openThread(f);
  const from = f.notes.length;
  const r = await startTurn(f, threadId, word);
  await f.wait('turn/completed', (p) => (p['turn'] as Params)['id'] === r.turn.id);
  const notes = f.notes.slice(from);
  const done = notes.filter((n) => n.method === 'turn/completed')[0]!.params['turn'] as Params;
  return { threadId, turn: r.turn, done, notes };
}
const items = (notes: Note[], event: 'item/started' | 'item/completed', type: string) =>
  notes.filter((n) => n.method === event && (n.params['item'] as Params)['type'] === type).map((n) => n.params['item'] as Params);

describe('бинарь и версия', () => {
  it('PERIMETER_CODEX_BIN — «node путь/к/скрипту» с кавычками; нет ни её, ни пакета — codex из PATH', () => {
    expect(resolveCodexBin({ PERIMETER_CODEX_BIN: 'node "C:/a b/fake.mjs" --x' })).toEqual(['node', 'C:/a b/fake.mjs', '--x']);
    expect(resolveCodexBin({ PERIMETER_CODEX_BIN: '  ' })).toEqual(['codex']);
    expect(resolveCodexBin({})).toEqual(['codex']);
  });

  it('--version поддельного → codex-cli 0.174.0; номер — отдельно; нет бинаря или упал — null', async () => {
    const v = (await codexVersion(BIN))!;
    expect(v).toBe('codex-cli 0.174.0');
    expect(codexVersionNumber(v)).toBe('0.174.0');
    expect(codexVersionNumber('мусор')).toBeNull();
    expect(await codexVersion(['/нет/такого/бинаря'])).toBeNull();
    const exit3 = join(mkdtempSync(join(tmpdir(), 'cc-codex-')), 'exit3.mjs'); // упал с кодом — без версии
    dirs.push(dirname(exit3));
    writeFileSync(exit3, 'process.exit(3)');
    expect(await codexVersion([process.execPath, exit3])).toBeNull();
  });

  it('клиент берёт бинарь из PERIMETER_CODEX_BIN', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-codex-'));
    dirs.push(home);
    const old = process.env['PERIMETER_CODEX_BIN'];
    process.env['PERIMETER_CODEX_BIN'] = `node "${FAKE}"`;
    try {
      const c = new CodexClient({ codexHome: home });
      clients.push(c);
      await c.connect();
      expect(c.ready).toBe(true);
    } finally {
      if (old === undefined) delete process.env['PERIMETER_CODEX_BIN']; else process.env['PERIMETER_CODEX_BIN'] = old;
    }
  });
});

describe('рукопожатие', () => {
  it('initialize {clientInfo perimeter, experimentalApi} → ответ → initialized; дважды — одно рукопожатие', async () => {
    const f = fake();
    expect(f.client.ready).toBe(false);
    await f.client.connect();
    await f.client.connect();
    expect(f.client.ready).toBe(true);
    await waitJournaled(f.home, 'in', 'initialized'); // клиент уже отправил, но поддельный под нагрузкой мог не успеть прочесть
    const first = journal(f.home).filter((e) => e.dir === 'in').slice(0, 2);
    expect(first[0]).toMatchObject({ kind: 'request', method: 'initialize', params: { clientInfo: { name: 'perimeter', version: expect.any(String) }, capabilities: { experimentalApi: true } } });
    expect(first[1]).toMatchObject({ kind: 'notification', method: 'initialized' });
    expect(journal(f.home).filter((e) => e.dir === 'in' && e.method === 'initialize')).toHaveLength(1);
    // после рукопожатия запросы работают
    expect((await f.client.request<Params[]>('model/list')).map((m) => m['id'])).toEqual(['gpt-5-codex', 'gpt-5-codex-max']);
    expect((await f.client.request<Params[]>('model/list', { includeHidden: true })).map((m) => m['id'])).toContain('gpt-5-codex-mini');
  });

  it('до рукопожатия любой запрос — not_ready (уведомление тоже); поддельному мимо клиента — ошибка not initialized', async () => {
    const f = fake();
    expect(code(await f.client.request('model/list').catch((e: unknown) => e))).toBe('not_ready');
    expect(() => f.client.notify('initialized')).toThrow(/не инициализирован/);
    const e = await f.client.rpc.request('model/list').catch((x: unknown) => x);
    expect(code(e)).toBe('rpc');
    expect((e as RpcError).rpcCode).toBe(-32000);
    expect((e as RpcError).message).toMatch(/not initialized/);
    expect(f.client.ready).toBe(false);
  });

  it('не запустился — connect даёт dead с текстом запуска', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-codex-'));
    dirs.push(home);
    const c = new CodexClient({ bin: ['/нет/такого/codex'], codexHome: home });
    clients.push(c);
    const e = await c.connect().catch((x: unknown) => x);
    expect(code(e)).toBe('dead');
    expect((e as RpcError).message).toMatch(/initialize: процесс мёртв \(не запустился: .*ENOENT/);
    expect(c.dead).toBe(true);
  });
});

describe('нити и ходы', () => {
  it('thread/start → нить с cwd и thread/started; обзорный ход: сводка размышлений, текст, команда, токены, turn/completed', async () => {
    const f = fake();
    await f.client.connect();
    const id = await openThread(f);
    const r = await startTurn(f, id, 'Сделай обзор клиента');
    expect(r.turn).toMatchObject({ status: 'inProgress', items: [], error: null });
    await f.wait('turn/completed', (p) => (p['turn'] as Params)['status'] === 'completed');
    const order = f.notes.map((n) => n.method);
    expect(order.indexOf('turn/started')).toBeLessThan(order.indexOf('item/started'));
    expect(order.lastIndexOf('item/completed')).toBeLessThan(order.lastIndexOf('turn/completed')); // элементы — до конца хода
    expect(f.has('item/reasoning/summaryTextDelta').length).toBeGreaterThan(0);
    expect(f.has('item/agentMessage/delta').length).toBeGreaterThan(0);
    const cmd = items(f.notes, 'item/completed', 'commandExecution')[0]!;
    expect(cmd).toMatchObject({ type: 'commandExecution', command: 'ls -la', cwd: f.home, status: 'completed', exitCode: 0, id: expect.stringMatching(/^item_\d+$/), startedAtMs: expect.any(Number), completedAtMs: expect.any(Number) });
    expect(cmd['aggregatedOutput']).toContain('README.md');
    expect(f.has('thread/tokenUsage/updated')[0]!.params['tokenUsage']).toMatchObject({ model_context_window: 272_000, last: expect.any(Object), total: expect.any(Object) });
    expect(((f.notes.filter((n) => n.method === 'turn/completed')[0]!.params['turn'] as Params)['items'] as Params[]).map((i) => i['type'])).toEqual(['reasoning', 'agentMessage', 'commandExecution', 'agentMessage']);
    const read = await f.client.request<{ thread: Params; turns: Params[] }>('thread/read', { threadId: id, includeTurns: true });
    expect(read.thread['id']).toBe(id);
    expect(read.turns).toHaveLength(1);
    expect(read.turns[0]).toMatchObject({ id: r.turn.id, status: 'completed' });
  });

  it('«разреш»: запрос сервера доходит обработчику, решение уходит и записывается в журнал, ход продолжается', async () => {
    const f = fake();
    await f.client.connect();
    const id = await openThread(f);
    const got: Params[] = [];
    const off = f.client.onRequest('item/commandExecution/requestApproval', (params) => { got.push(params as Params); return { decision: 'acceptForSession' }; });
    const r = await startTurn(f, id, 'Нужно разрешение на удаление dist');
    await f.wait('turn/completed', (p) => (p['turn'] as Params)['status'] === 'completed');
    off();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ threadId: id, turnId: r.turn.id, command: 'rm -rf dist', reason: expect.any(String) });
    expect(got[0]!['availableDecisions']).toEqual(['accept', 'acceptForSession', 'decline']);
    expect(f.has('thread/status/changed', (p) => ((p['status'] as Params)['activeFlags'] as string[] | undefined)?.includes('waitingOnApproval') === true)).toHaveLength(1);
    const cmd = items(f.notes, 'item/completed', 'commandExecution')[0]!;
    expect(cmd['id']).toBe(got[0]!['itemId']);
    expect(cmd['status']).toBe('completed');
    expect(journal(f.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'item/commandExecution/requestApproval', result: { decision: 'acceptForSession' } });
  });

  it('«вопрос»: item/tool/requestUserInput с вопросами, ответы уходят и попадают в журнал', async () => {
    const f = fake();
    await f.client.connect();
    const id = await openThread(f);
    const got: Params[] = [];
    f.client.onRequest('item/tool/requestUserInput', (params) => { got.push(params as Params); return { answers: { q1: 'Всё' } }; });
    await startTurn(f, id, 'Есть вопрос про файлы');
    await f.wait('turn/completed');
    expect(got[0]!['questions']).toMatchObject([{ question: expect.any(String), isOther: true, autoResolutionMs: 60_000, options: expect.any(Array) }]);
    expect(journal(f.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'item/tool/requestUserInput', result: { answers: { q1: 'Всё' } } });
    const last = items(f.notes, 'item/completed', 'agentMessage').at(-1)!;
    expect(last['text']).toContain('Всё');
  });

  it('«закрыл»: Codex сам шлёт serverRequest/resolved — карточку гасить; ход завершается без ответа клиента', async () => {
    const f = fake();
    await f.client.connect();
    const id = await openThread(f);
    await startTurn(f, id, 'А он взял и закрыл запрос');
    await f.wait('serverRequest/resolved');
    const resolved = f.has('serverRequest/resolved')[0]!.params;
    expect(resolved['threadId']).toBe(id);
    expect(f.asked('item/commandExecution/requestApproval').some((n) => n.id === resolved['requestId'])).toBe(true);
    await f.wait('turn/completed', (p) => (p['turn'] as Params)['status'] === 'completed');
    expect(items(f.notes, 'item/completed', 'commandExecution')[0]!['status']).toBe('declined');
  });

  it('«долго»: живой вывод, turn/steer с expectedTurnId принят, turn/interrupt → interrupted и вывод стихает', async () => {
    const f = fake();
    await f.client.connect();
    const id = await openThread(f);
    const r = await startTurn(f, id, 'Долго что-то делай');
    await f.wait('item/commandExecution/outputDelta');
    expect(await f.client.request('turn/steer', { threadId: id, input: [{ type: 'text', text: 'поторопись' }], expectedTurnId: r.turn.id })).toEqual({ turnId: r.turn.id });
    await f.wait('item/commandExecution/outputDelta', (p) => String(p['delta']).includes('поторопись'));
    expect(await f.client.request('turn/interrupt', { threadId: id, turnId: r.turn.id })).toEqual({});
    await f.wait('turn/completed', (p) => (p['turn'] as Params)['status'] === 'interrupted');
    const n = f.has('item/commandExecution/outputDelta').length;
    await sleep(60);
    expect(f.has('item/commandExecution/outputDelta').length).toBe(n); // после конца хода — ни одной дельты
    expect(journal(f.home).find((e) => e.dir === 'in' && e.method === 'turn/steer')).toMatchObject({ params: { expectedTurnId: r.turn.id } });
    // хода нет — steer отвергается: клиенту отсюда turn/start
    const e = await f.client.request('turn/steer', { threadId: id, input: [{ type: 'text', text: 'x' }] }).catch((x: unknown) => x);
    expect(code(e)).toBe('rpc');
    expect((e as RpcError).rpcCode).toBe(-32000);
    // ход среди хода — тоже ошибка (не очередь, а steer)
    const r2 = await startTurn(f, id, 'Долго');
    expect(code(await f.client.request('turn/start', { threadId: id, input: [] }).catch((x: unknown) => x))).toBe('rpc');
    await f.client.request('turn/interrupt', { threadId: id, turnId: r2.turn.id });
  });

  it('сценарии по слову: правк, сеть, ошибк, план, диф, сжат, дочерн', async () => {
    const f = fake();
    await f.client.connect();
    const patch = await runWord(f, 'Внеси правки в greet');
    expect(items(patch.notes, 'item/started', 'fileChange')[0]).toMatchObject({ status: 'inProgress', changes: [{ path: 'src/app.ts', kind: 'update', diff: expect.stringContaining('@@') }] });
    expect(f.asked('item/fileChange/requestApproval', (p) => p['threadId'] === patch.threadId)[0]!.params).toMatchObject({ itemId: items(patch.notes, 'item/started', 'fileChange')[0]!['id'], grantRoot: f.home });
    expect(items(patch.notes, 'item/completed', 'fileChange')[0]!['status']).toBe('declined'); // обработчик не ответил → отказ

    const net = await runWord(f, 'Нужна сеть');
    expect(f.asked('item/commandExecution/requestApproval', (p) => p['threadId'] === net.threadId)[0]!.params['networkApprovalContext']).toEqual({ host: 'api.example.com', protocol: 'https' });

    const err = await runWord(f, 'Покажи ошибку');
    expect(err.done).toMatchObject({ status: 'failed', error: { codexErrorInfo: 'UsageLimitExceeded', message: expect.any(String) } });
    expect(err.notes.filter((n) => n.method === 'error' && n.params['willRetry'] === false)).toHaveLength(1);

    const plan = await runWord(f, 'Составь план');
    const plans = plan.notes.filter((n) => n.method === 'turn/plan/updated').map((n) => n.params['plan'] as Params[]);
    expect(plans.length).toBeGreaterThan(2);
    expect(plans[0]!.map((s) => s['status'])).toEqual(['inProgress', 'pending', 'pending', 'pending']);
    expect(plans.at(-1)!.every((s) => s['status'] === 'completed')).toBe(true);
    expect(typeof plan.notes.filter((n) => n.method === 'turn/plan/updated')[0]!.params['explanation']).toBe('string');

    const diff = await runWord(f, 'Покажи диф');
    expect(diff.notes.filter((n) => n.method === 'turn/diff/updated')[0]!.params['diff']).toContain('@@ -10,7 +10,7 @@');

    const comp = await runWord(f, 'Контекст почти полон, сжать его'); // слово сценариев — «сжат»
    expect(items(comp.notes, 'item/completed', 'contextCompaction')).toHaveLength(1);

    const child = await runWord(f, 'Запусти дочернего агента');
    expect(items(child.notes, 'item/completed', 'collabAgentToolCall')[0]).toMatchObject({ senderThreadId: child.threadId, agentStatus: 'running', newThreadId: expect.any(String) });
    expect(items(child.notes, 'item/completed', 'subAgentActivity')[0]).toMatchObject({ status: 'completed', threadId: items(child.notes, 'item/completed', 'collabAgentToolCall')[0]!['newThreadId'] });
    const kids = await f.client.request<{ data: Params[] }>('thread/list', { parentThreadId: child.threadId });
    expect(kids.data).toHaveLength(1);
    expect(kids.data[0]).toMatchObject({ parentThreadId: child.threadId, canAcceptDirectInput: false, source: 'subAgent' });
    expect((await f.client.request<{ data: Params[] }>('thread/list', { sourceKinds: ['appServer'], cwd: f.home })).data).toHaveLength(7);
    expect((await f.client.request<{ data: Params[] }>('thread/list', { excludedThreadIds: [child.threadId], limit: 2 })).data).toHaveLength(2);
  });

  it('thread/compact/start → ход сжатия с элементом contextCompaction; unsubscribe; чужая нить — ошибка', async () => {
    const f = fake();
    await f.client.connect();
    const id = await openThread(f);
    expect(await f.client.request('thread/compact/start', { threadId: id })).toEqual({});
    await f.wait('turn/completed');
    expect(items(f.notes, 'item/completed', 'contextCompaction')).toHaveLength(1);
    expect(await f.client.request('thread/unsubscribe', { threadId: id })).toEqual({});
    const e = await f.client.request('thread/read', { threadId: 'нет-такой' }).catch((x: unknown) => x);
    expect((e as RpcError).message).toMatch(/thread not found/);
  });

  it('нити переживают рестарт процесса: thread/resume в новом процессе находит нить; fork — копия истории', async () => {
    const f = fake();
    await f.client.connect();
    const id = await openThread(f);
    await startTurn(f, id, 'Обзор');
    await f.wait('turn/completed');
    await f.client.close();
    expect(f.client.dead).toBe(true);
    const again = new CodexClient({ bin: BIN, codexHome: f.home, env: { FAKE_CODEX_TICK_MS: '5' } });
    clients.push(again);
    await again.connect();
    const r = await again.request<{ thread: Params }>('thread/resume', { threadId: id });
    expect(r.thread).toMatchObject({ id, cwd: f.home, model: 'gpt-5-codex' });
    const fork = await again.request<{ thread: Params }>('thread/fork', { threadId: id });
    expect(fork.thread['id']).not.toBe(id);
    expect(fork.thread).toMatchObject({ forkedFromId: id, sessionId: id });
    const read = await again.request<{ turns: Params[] }>('thread/read', { threadId: fork.thread['id'], includeTurns: true });
    expect(read.turns).toHaveLength(1);
    const list = await again.request<{ data: Params[] }>('thread/list', { searchTerm: 'Обзор' });
    expect(list.data.map((t) => t['id'])).toEqual([id, fork.thread['id']]);
    expect(existsSync(join(f.home, 'fake-threads.json'))).toBe(true);
  });

  it('подписка на уведомление по методу и отписка; аккаунт без входа — null; лимиты', async () => {
    const f = fake();
    await f.client.connect();
    const seen: string[] = [];
    const off = f.client.onNotification('turn/started', (p) => seen.push((p['turn'] as Params)['id'] as string));
    const id = await openThread(f);
    const r = await startTurn(f, id, 'Обзор');
    await f.wait('turn/completed');
    expect(seen).toEqual([r.turn.id]);
    off();
    const r2 = await startTurn(f, id, 'Ещё обзор');
    await f.wait('turn/completed', (p) => (p['turn'] as Params)['id'] === r2.turn.id);
    expect(seen).toEqual([r.turn.id]);
    expect(await f.client.request<{ account: unknown; requiresOpenaiAuth: boolean }>('account/read')).toEqual({ account: null, requiresOpenaiAuth: true, userId: null, workspaceRouting: null });
    expect(await f.client.request<Params>('account/rateLimits/read')).toMatchObject({ rateLimits: { limitId: 'codex', primary: { usedPercent: 12 }, secondary: { usedPercent: 40 } } });
    expect(await f.client.request('mcpServerStatus/list', { detail: 'toolsAndAuthOnly' })).toEqual({ servers: [] });
    expect(await f.client.request('config/batchWrite', { edits: [{ keyPath: 'mcp_servers.serena.command', value: 'uvx', mergeStrategy: 'replace' }] })).toEqual({});
    expect(JSON.parse(readFileSync(join(f.home, 'fake-config.json'), 'utf8'))).toEqual({ 'mcp_servers.serena.command': 'uvx' });
  });
});

describe('смерть, таймаут, stderr', () => {
  it('смерть процесса: ожидающий запрос — dead, дальше запросы — dead, exited и onExit с сигналом', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-codex-'));
    dirs.push(home);
    const exits: unknown[] = [];
    const c = new CodexClient({ bin: BIN, codexHome: home, env: { FAKE_CODEX_HANG: 'thread/read' }, onExit: (e) => exits.push(e) });
    clients.push(c);
    await c.connect();
    const p = c.request('thread/read', { threadId: 'x' }).catch((e: unknown) => e);
    await waitFor(() => journal(home).some((e) => e.dir === 'in' && e.method === 'thread/read'));
    process.kill(c.pid!, 'SIGKILL');
    const e = await p;
    expect(code(e)).toBe('dead');
    expect((e as RpcError).message).toMatch(`thread/read: процесс мёртв (${KILLED_WHY})`);
    expect(await c.rpc.exited).toMatchObject({ signal: KILLED.signal, reason: 'exit' });
    expect(exits).toHaveLength(1);
    expect(c.dead).toBe(true);
    expect(c.ready).toBe(true); // рукопожатие было — но процессу конец
    expect(code(await c.request('model/list').catch((x: unknown) => x))).toBe('dead');
    c.notify('initialized'); // мёртвому — молча
  });

  it('таймаут запроса — RpcError timeout; stderr процесса — строками в onStderr и в хвосте', async () => {
    const f = fake({ FAKE_CODEX_HANG: 'model/list' });
    await f.client.connect();
    const e = await f.client.request('model/list', undefined, 100).catch((x: unknown) => x);
    expect(code(e)).toBe('timeout');
    expect((e as RpcError).message).toMatch(/model\/list: нет ответа за 0 с/);
    expect(f.errs[0]).toMatch(/^fake-codex-app-server 0\.174\.0: CODEX_HOME=/);
    expect(f.client.stderrTail(1)).toEqual(f.errs.slice(-1));
    // после таймаута соединение живо, а API-ключ в журнал поддельного не попадает целиком
    expect(await f.client.request('account/rateLimits/read')).toMatchObject({ rateLimitResetCredits: { availableCount: 0 } });
    await f.client.request('account/login/start', { apiKey: 'sk-fake-secret-1234' });
    await f.wait('account/login/completed', (p) => p['success'] === true);
    expect(JSON.parse(readFileSync(join(f.home, 'auth.json'), 'utf8'))).toEqual({ type: 'apiKey', apiKey: 'sk-fake-secret-1234' });
    expect(JSON.stringify(journal(f.home))).not.toContain('sk-fake-secret-1234');
    expect(JSON.stringify(journal(f.home))).toContain('…1234');
    expect(await f.client.request<{ account: Params }>('account/read')).toMatchObject({ account: { type: 'apiKey' } });
  });
});
