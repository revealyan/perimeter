// Клиент ACP против поддельного (scripts/fake-acp-agent.mjs) — как harness/codex/client.spec.ts против
// fake-codex-app-server.mjs: рукопожатие и шлюз до него, auth_required, запросы агента → обработчик и «не поддерживаю» на
// чужие методы, отмена запроса, сценарии по слову, смерть процесса. Что реально ушло на провод — по журналу поддельного
// (fake-journal.jsonl в FAKE_ACP_HOME).
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { RpcError, type RpcExit } from '../rpc.js';
import { ACP_CLIENT_CAPABILITIES, ACP_UNSUPPORTED_CLIENT_METHODS, AcpClient, isAuthRequired, type AcpClientOptions } from './client.js';

const FAKE = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'fake-acp-agent.mjs');
const BIN = [process.execPath, FAKE];
const ARGS = ['--acp'];
const dirs: string[] = [];
const clients: AcpClient[] = [];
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
const rpcCode = (e: unknown) => (e instanceof RpcError ? e.rpcCode : undefined);
const exec = (args: string[], env: NodeJS.ProcessEnv = {}) => new Promise<{ stdout: string; stderr: string; code: number }>((resolve) => {
  execFile(process.execPath, [FAKE, ...args], { env: { ...process.env, ...env }, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ stdout, stderr, code: err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : -1) : 0 }));
});

type Params = Record<string, unknown>;
type Note = { method: string; params: Params };
type J = { ts: number; dir: 'in' | 'out'; kind: 'request' | 'notification' | 'response'; id?: number | string; method?: string; params?: unknown; result?: unknown; error?: { code: number; message: string }; jsonrpc?: string };
/** Журнал поддельного; последняя строка без \n — ещё пишется, не читаем. */
function journal(home: string): J[] {
  const file = join(home, 'fake-journal.jsonl');
  if (!existsSync(file)) return [];
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  if (!text.endsWith('\n')) lines.pop();
  return lines.filter(Boolean).map((l) => JSON.parse(l) as J);
}
/** Ждать, пока поддельный запишет в журнал строку с методом и направлением. */
const waitJournaled = (home: string, dir: J['dir'], method: string, pred: (e: J) => boolean = () => true) => waitFor(() => journal(home).some((e) => e.dir === dir && e.method === method && pred(e)));

/** Поддельный агент в своей папке FAKE_ACP_HOME; notes — всё, что он прислал уведомлением. */
function fake(env: Record<string, string> = {}, opts: Partial<AcpClientOptions> = {}) {
  const home = mkdtempSync(join(tmpdir(), 'cc-acp-'));
  dirs.push(home);
  const notes: Note[] = [];
  const errs: string[] = [];
  const client = new AcpClient({
    bin: BIN, args: ARGS,
    env: { FAKE_ACP_HOME: home, FAKE_ACP_TICK_MS: '5', FAKE_ACP_LONG_MS: '400', ...env },
    onNotification: (method, params) => notes.push({ method, params: (params ?? {}) as Params }),
    onStderr: (line) => errs.push(line),
    ...opts,
  });
  clients.push(client);
  const has = (method: string, pred: (p: Params) => boolean = () => true) => notes.filter((n) => n.method === method && pred(n.params));
  const wait = (method: string, pred?: (p: Params) => boolean) => waitFor(() => has(method, pred).length > 0);
  /** Уведомления session/update сессии по виду обновления. */
  const updates = (sessionId: string, sessionUpdate: string) =>
    notes.filter((n) => n.method === 'session/update' && n.params['sessionId'] === sessionId && (n.params['update'] as Params)['sessionUpdate'] === sessionUpdate).map((n) => n.params['update'] as Params);
  return { home, client, notes, errs, has, wait, updates };
}
type Fake = ReturnType<typeof fake>;

/** Промпт по слову до конца: session/new + session/prompt → ответ и все уведомления сессии. */
async function runWord(f: Fake, word: string) {
  const s = await f.client.newSession({ cwd: f.home });
  const result = await f.client.prompt(s.sessionId, [{ type: 'text', text: word }]);
  return { sessionId: s.sessionId, result };
}
/** Долгий промпт, не дожидаясь конца; resolves когда пошли обновления инструмента. */
async function startLong(f: Fake) {
  const s = await f.client.newSession({ cwd: f.home });
  const p = f.client.prompt(s.sessionId, [{ type: 'text', text: 'долго' }]);
  await f.wait('session/update', (pr) => pr['sessionId'] === s.sessionId && (pr['update'] as Params)['sessionUpdate'] === 'tool_call_update');
  return { sessionId: s.sessionId, done: p };
}

describe('запуск', () => {
  it('--version поддельного → gemini-cli 0.72.0; без --acp и без FAKE_ACP_HOME — код 2', async () => {
    expect((await exec(['--version'])).stdout).toBe('gemini-cli 0.72.0\n');
    const noFlag = await exec(['app'], { FAKE_ACP_HOME: '/tmp' });
    expect(noFlag.code).toBe(2);
    expect(noFlag.stderr).toMatch(/ожидаю --acp/);
    const noHome = await exec(ARGS);
    expect(noHome.code).toBe(2);
    expect(noHome.stderr).toMatch(/нужен FAKE_ACP_HOME/);
  });
});

describe('рукопожатие', () => {
  it('initialize {protocolVersion, clientInfo, clientCapabilities: {}} с заголовком jsonrpc → ответ разобран, незнакомые ключи проходят; дважды — одно рукопожатие', async () => {
    const f = fake();
    expect(f.client.ready).toBe(false);
    expect(ACP_CLIENT_CAPABILITIES).toEqual({});
    const r = await f.client.connect();
    await f.client.connect();
    expect(f.client.ready).toBe(true);
    expect(r).toMatchObject({
      protocolVersion: 1,
      agentInfo: { name: 'fake-acp-agent', version: '0.72.0' },
      authMethods: [],
      agentCapabilities: {
        loadSession: true,
        promptCapabilities: { image: true, audio: false, embeddedContext: true },
        mcpCapabilities: { http: true, sse: true },
        sessionCapabilities: { list: false, resume: false, close: false, delete: false, systemPrompt: false, additionalDirectories: false },
      },
    });
    expect(r['_meta']).toEqual({ fake: true }); // незнакомый ключ — прошёл как есть, не отброшен и не уронил разбор
    await waitJournaled(f.home, 'in', 'initialize');
    const inits = journal(f.home).filter((e) => e.dir === 'in' && e.method === 'initialize');
    expect(inits).toHaveLength(1);
    expect(inits[0]).toMatchObject({ kind: 'request', jsonrpc: '2.0', params: { protocolVersion: 1, clientInfo: { name: 'perimeter', version: expect.any(String) }, clientCapabilities: {} } });
    // клиент объявляет ровно то, что поддерживает: ни fs, ни terminal, ни elicitation
    expect(Object.keys((inits[0]!.params as Params)['clientCapabilities'] as Params)).toEqual([]);
    // после рукопожатия запросы работают, и заголовок jsonrpc уходит и в них
    expect((await f.client.newSession({ cwd: f.home })).sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(journal(f.home).find((e) => e.dir === 'in' && e.method === 'session/new')!.jsonrpc).toBe('2.0');
  });

  it('FAKE_ACP_NAME — имя агента в agentInfo (на стенде — gemini-cli)', async () => {
    const f = fake({ FAKE_ACP_NAME: 'gemini-cli' });
    expect((await f.client.connect()).agentInfo).toEqual({ name: 'gemini-cli', version: '0.72.0' });
  });

  it('до рукопожатия любой запрос — not_ready (уведомление тоже); поддельному мимо клиента — ошибка not initialized', async () => {
    const f = fake();
    expect(code(await f.client.request('session/new', { cwd: f.home }).catch((e: unknown) => e))).toBe('not_ready');
    expect(() => f.client.notify('$/cancel_request', { requestId: 1 })).toThrow(/не инициализирован/);
    const e = await f.client.rpc.request('session/new', { cwd: f.home }).catch((x: unknown) => x);
    expect(code(e)).toBe('rpc');
    expect(rpcCode(e)).toBe(-32600);
    expect((e as RpcError).message).toMatch(/not initialized/);
    expect(f.client.ready).toBe(false);
  });

  it('ответ initialize без protocolVersion — connect отвергается «не разобран», ready false, дальше — not_ready', async () => {
    const f = fake({ FAKE_ACP_INIT_BROKEN: '1' });
    const e = await f.client.connect().catch((x: unknown) => x);
    expect(code(e)).toBe('rpc');
    expect((e as RpcError).message).toMatch(/initialize: ответ агента не разобран \(protocolVersion: .*(number|число|Required)/);
    expect(f.client.ready).toBe(false);
    expect(code(await f.client.request('session/new', { cwd: f.home }).catch((x: unknown) => x))).toBe('not_ready');
  });

  it('не запустился — connect даёт dead с текстом запуска', async () => {
    const c = new AcpClient({ bin: ['/нет/такого/агента'], args: [] });
    clients.push(c);
    const e = await c.connect().catch((x: unknown) => x);
    expect(code(e)).toBe('dead');
    expect((e as RpcError).message).toMatch(/initialize: процесс мёртв \(не запустился: .*ENOENT/);
    expect(c.dead).toBe(true);
  });
});

describe('сессии и промпт', () => {
  it('session/new → sessionId с режимами и моделями; session/load находит её, чужая — ошибка; set_mode шлёт current_mode_update', async () => {
    const f = fake();
    await f.client.connect();
    const s = await f.client.newSession({ cwd: f.home, mcpServers: [{ name: 'serena' }] });
    expect(s.modes).toMatchObject({ currentModeId: 'default' });
    expect((s.modes as Params)['availableModes'] as Params[]).toMatchObject([{ id: 'default' }, { id: 'auto_edit' }, { id: 'yolo' }, { id: 'plan' }]);
    expect(s.models).toMatchObject({ currentModelId: 'gemini-2.5-pro' });
    expect(((s.models as Params)['availableModels'] as Params[]).map((m) => m['id'])).toEqual(['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite']);
    const loaded = await f.client.loadSession({ sessionId: s.sessionId, cwd: f.home });
    expect(loaded['modes']).toMatchObject({ currentModeId: 'default' });
    expect(loaded['sessionId']).toBeUndefined(); // история — не от агента
    expect(await f.client.request('session/set_mode', { sessionId: s.sessionId, modeId: 'yolo' })).toEqual({});
    await f.wait('session/update', (p) => p['sessionId'] === s.sessionId && (p['update'] as Params)['sessionUpdate'] === 'current_mode_update' && (p['update'] as Params)['currentModeId'] === 'yolo');
    expect(await f.client.request('unstable_setSessionModel', { sessionId: s.sessionId, modelId: 'gemini-2.5-flash' })).toEqual({});
    expect(journal(f.home).filter((e) => e.dir === 'in' && e.method === 'unstable_setSessionModel')).toMatchObject([{ params: { sessionId: s.sessionId, modelId: 'gemini-2.5-flash' } }]);
    expect(journal(f.home).find((e) => e.dir === 'in' && e.method === 'session/new')!.params).toMatchObject({ cwd: f.home, mcpServers: [{ name: 'serena' }] });
    const e = await f.client.loadSession({ sessionId: 'нет-такой', cwd: f.home }).catch((x: unknown) => x);
    expect(code(e)).toBe('rpc');
    expect((e as RpcError).message).toMatch(/session not found/);
    expect(await f.client.cancel(s.sessionId)).toEqual({}); // без хода — тихо
  });

  it('обзор: размышления, текст, run_shell_command и write_file с дифом, current_mode_update, usage_update, stopReason end_turn', async () => {
    const f = fake();
    await f.client.connect();
    const { sessionId, result } = await runWord(f, 'Сделай обзор клиента');
    expect(result).toEqual({ stopReason: 'end_turn' });
    const kinds = f.notes.filter((n) => n.params['sessionId'] === sessionId).map((n) => (n.params['update'] as Params | undefined)?.['sessionUpdate'] ?? n.method);
    expect(kinds[0]).toBe('agent_thought_chunk');
    expect(kinds.indexOf('current_mode_update')).toBeGreaterThan(0);
    expect(kinds.at(-1)).toBe('usage_update');
    const thoughts = f.updates(sessionId, 'agent_thought_chunk');
    expect(thoughts.length).toBeGreaterThan(1);
    expect(thoughts.map((u) => (u['content'] as Params)['text']).join('')).toMatch(/посмотрю состав папки/i);
    const text = f.updates(sessionId, 'agent_message_chunk').map((u) => (u['content'] as Params)['text']).join('');
    expect(text).toContain('В папке README.md и package.json');
    const calls = f.updates(sessionId, 'tool_call');
    expect(calls.map((c) => c['title'])).toEqual(['Shell: ls -la', 'write_file src/app.ts']);
    expect(calls[0]).toMatchObject({ toolCallId: expect.stringMatching(/^tc_\d+$/), kind: 'execute', status: 'in_progress', rawInput: { command: 'ls -la' } });
    expect(calls[1]).toMatchObject({ kind: 'edit', status: 'in_progress', rawInput: { file_path: 'src/app.ts' }, content: { type: 'diff', path: 'src/app.ts', oldText: expect.stringContaining('${name}`'), newText: expect.stringContaining('${name}!`') } });
    const dones = f.updates(sessionId, 'tool_call_update');
    expect(dones.map((d) => d['toolCallId'])).toEqual([calls[0]!['toolCallId'], calls[1]!['toolCallId']]);
    expect(dones[0]).toMatchObject({ status: 'completed', rawOutput: { output: expect.stringContaining('README.md'), exitCode: 0 }, isError: false });
    expect(f.updates(sessionId, 'usage_update')[0]).toMatchObject({ used: 1200, size: 1_048_576, cost: { amount: expect.any(Number), currency: 'USD' } });
    expect(f.updates(sessionId, 'current_mode_update')[0]).toMatchObject({ currentModeId: 'default' });
  });

  it('сценарии по слову: план, лимит, сжат, дочерн, ошибк, диф', async () => {
    const f = fake();
    await f.client.connect();
    const plan = await runWord(f, 'Составь план');
    expect(plan.result).toEqual({ stopReason: 'end_turn' });
    const plans = f.updates(plan.sessionId, 'plan').map((u) => u['entries'] as Params[]);
    expect(plans.length).toBeGreaterThan(2);
    expect(plans[0]!.map((s) => s['status'])).toEqual(['in_progress', 'pending', 'pending', 'pending']);
    expect(plans.at(-1)!.every((s) => s['status'] === 'completed')).toBe(true);

    const limit = await runWord(f, 'Покажи лимит');
    expect(f.updates(limit.sessionId, 'usage_update')[0]).toMatchObject({ used: 990_000, size: 1_048_576, cost: { amount: 0.0842, currency: 'USD' } });

    const comp = await runWord(f, 'Контекст почти полон, сжать его');
    expect(f.updates(comp.sessionId, 'compaction_update').map((u) => u['status'])).toEqual(['in_progress', 'completed']);
    expect(f.updates(comp.sessionId, 'compaction_summary_chunk').map((u) => (u['content'] as Params)['text']).join('')).toBe('Цель: обзор клиента; текущий шаг: сборка.');
    expect(f.updates(comp.sessionId, 'usage_update')[0]).toMatchObject({ used: 12_000, cost: null });

    const child = await runWord(f, 'Запусти дочернего агента');
    const subs = f.updates(child.sessionId, 'subagent_update');
    expect(subs.map((s) => s['state'])).toEqual(['running', 'completed']);
    expect(subs[0]).toMatchObject({ sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/), title: 'codebase_investigator', cwd: f.home });
    expect(subs[1]!['sessionId']).toBe(subs[0]!['sessionId']);

    const err = await runWord(f, 'Покажи ошибку');
    expect(err.result).toEqual({ stopReason: 'max_turn_requests' });

    const diff = await runWord(f, 'Покажи диф правки greet'); // без обработчика разрешения — отказ
    const edit = f.updates(diff.sessionId, 'tool_call')[0]!;
    expect(edit['content']).toMatchObject({ type: 'diff', path: 'src/app.ts' });
    expect(f.updates(diff.sessionId, 'tool_call_update')[0]).toMatchObject({ toolCallId: edit['toolCallId'], status: 'failed', isError: true });
    expect(diff.result).toEqual({ stopReason: 'end_turn' });
    expect(f.updates(diff.sessionId, 'agent_message_chunk').map((u) => (u['content'] as Params)['text']).join('')).toContain('Правка отклонена');
  });

  it('«долго»: вывод растёт, session/cancel → stopReason cancelled и вывод стихает; промпт среди промпта — ошибка', async () => {
    const f = fake();
    await f.client.connect();
    const { sessionId, done } = await startLong(f);
    await f.wait('session/update', (p) => p['sessionId'] === sessionId && (p['update'] as Params)['sessionUpdate'] === 'tool_call_update' && ((p['update'] as Params)['content'] as Params | undefined)?.['content'] !== undefined);
    const e = await f.client.prompt(sessionId, [{ type: 'text', text: 'ещё' }]).catch((x: unknown) => x);
    expect(code(e)).toBe('rpc');
    expect(rpcCode(e)).toBe(-32600);
    expect(await f.client.cancel(sessionId)).toEqual({});
    expect(await done).toEqual({ stopReason: 'cancelled' });
    const n = f.notes.length;
    await sleep(80);
    expect(f.notes.length).toBe(n); // после конца промпта — ни одного уведомления
    expect(journal(f.home).filter((e) => e.dir === 'in' && e.method === 'session/prompt')).toHaveLength(2); // второй пришёл, но агент его не взял
    expect(await f.client.prompt(sessionId, [{ type: 'text', text: 'Покажи план' }])).toEqual({ stopReason: 'end_turn' }); // сессия жива
  });

  it('$/cancel_request от клиента на идущий session/prompt — то же, что session/cancel: промпт отвечает cancelled', async () => {
    const f = fake();
    await f.client.connect();
    const { sessionId, done } = await startLong(f);
    await waitJournaled(f.home, 'in', 'session/prompt');
    const promptId = journal(f.home).find((e) => e.dir === 'in' && e.method === 'session/prompt')!.id!;
    f.client.notify('$/cancel_request', { requestId: promptId });
    expect(await done).toEqual({ stopReason: 'cancelled' });
    expect(journal(f.home).find((e) => e.dir === 'in' && e.method === '$/cancel_request')!.params).toEqual({ requestId: promptId });
    f.client.notify('$/cancel_request', { requestId: 'нет-такого' }); // нечего отменять — агент молчит
    expect(await f.client.prompt(sessionId, [{ type: 'text', text: 'Покажи план' }])).toEqual({ stopReason: 'end_turn' });
  });

  it('сессии переживают рестарт процесса: session/load в новом процессе находит сессию с её режимом и моделью', async () => {
    const f = fake();
    await f.client.connect();
    const { sessionId } = await runWord(f, 'Обзор');
    await f.client.request('session/set_mode', { sessionId, modeId: 'plan' });
    await f.client.request('unstable_setSessionModel', { sessionId, modelId: 'gemini-2.5-flash-lite' });
    await f.client.close();
    expect(f.client.dead).toBe(true);
    const again = new AcpClient({ bin: BIN, args: ARGS, env: { FAKE_ACP_HOME: f.home, FAKE_ACP_TICK_MS: '5' } });
    clients.push(again);
    await again.connect();
    const loaded = await again.loadSession({ sessionId, cwd: f.home });
    expect(loaded['modes']).toMatchObject({ currentModeId: 'plan' });
    expect(loaded['models']).toMatchObject({ currentModelId: 'gemini-2.5-flash-lite' });
    expect(((loaded['modes'] as Params)['availableModes'] as Params[]).map((m) => m['id'])).toEqual(['default', 'auto_edit', 'yolo', 'plan']);
    expect(JSON.parse(readFileSync(join(f.home, 'fake-sessions.json'), 'utf8')).sessions[sessionId]).toMatchObject({ id: sessionId, cwd: f.home, prompts: 1, modeId: 'plan', modelId: 'gemini-2.5-flash-lite' });
  });

  it('подписка на уведомление по методу и отписка', async () => {
    const f = fake();
    await f.client.connect();
    const seen: string[] = [];
    const off = f.client.onNotification('session/update', (p) => { if ((p['update'] as Params)['sessionUpdate'] === 'plan') seen.push(p['sessionId'] as string); });
    const a = await runWord(f, 'План');
    expect(seen.length).toBeGreaterThan(1); // план приходит несколькими обновлениями
    expect(new Set(seen)).toEqual(new Set([a.sessionId]));
    off();
    const b = await runWord(f, 'План ещё раз');
    expect(new Set(seen)).toEqual(new Set([a.sessionId])); // после отписки — ни одного
    expect(b.sessionId).not.toBe(a.sessionId);
  });
});

describe('запросы агента → клиенту', () => {
  const OPTIONS = [{ optionId: 'allow_once', name: 'Разрешить' }, { optionId: 'allow_always', name: 'Всегда разрешать' }, { optionId: 'reject_once', name: 'Отклонить' }, { optionId: 'reject_always', name: 'Всегда отклонять' }];

  it('«разреш»: session/request_permission доходит обработчику с вариантами, ответ уходит и попадает в журнал, инструмент выполнен', async () => {
    const f = fake();
    await f.client.connect();
    const got: Array<{ params: Params; method: string; signal: AbortSignal }> = [];
    const off = f.client.onRequest('session/request_permission', (params, ctx) => { got.push({ params: params as Params, method: ctx.method, signal: ctx.signal }); return { outcome: { selected: { optionId: 'allow_always' } } }; });
    const { sessionId, result } = await runWord(f, 'Нужно разрешение на удаление dist');
    off();
    expect(result).toEqual({ stopReason: 'end_turn' });
    expect(got).toHaveLength(1);
    expect(got[0]!.method).toBe('session/request_permission');
    expect(got[0]!.signal.aborted).toBe(false);
    const call = f.updates(sessionId, 'tool_call')[0]!;
    expect(got[0]!.params).toMatchObject({ sessionId, toolCall: { toolCallId: call['toolCallId'], title: 'Shell: rm -rf dist', kind: 'execute', status: 'pending', rawInput: { command: 'rm -rf dist' } } });
    expect(got[0]!.params['options']).toEqual(OPTIONS);
    expect(f.updates(sessionId, 'tool_call_update')[0]).toMatchObject({ status: 'completed', rawOutput: { output: 'removed 2 files', exitCode: 0 }, isError: false });
    expect(f.updates(sessionId, 'agent_message_chunk').map((u) => (u['content'] as Params)['text']).join('')).toContain('Готово: dist удалён');
    expect(journal(f.home).find((e) => e.dir === 'out' && e.kind === 'request' && e.method === 'session/request_permission')).toMatchObject({ params: { sessionId, options: OPTIONS } });
    expect(journal(f.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'session/request_permission', result: { outcome: { selected: { optionId: 'allow_always' } } } });
    // отказ — инструмент не выполнен
    const reject = fake();
    await reject.client.connect();
    reject.client.onRequest('session/request_permission', () => ({ outcome: { selected: { optionId: 'reject_once' } } }));
    const r = await runWord(reject, 'разреш');
    expect(reject.updates(r.sessionId, 'tool_call_update')[0]).toMatchObject({ status: 'failed', isError: true });
  });

  it('без обработчика агенту отвечает ядро: -32601 на запрос разрешения — инструмент отклонён, ход завершён', async () => {
    const f = fake();
    await f.client.connect();
    const { sessionId, result } = await runWord(f, 'разреш');
    expect(result).toEqual({ stopReason: 'end_turn' });
    expect(f.updates(sessionId, 'tool_call_update')[0]).toMatchObject({ status: 'failed' });
    expect(journal(f.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'session/request_permission', error: { code: -32601, message: 'Method not found: session/request_permission' } });
  });

  it('чужие методы (fs, terminal, elicitation) — «не поддерживаю»: агент получает -32601 на каждый, ход завершён, соединение живо', async () => {
    const f = fake();
    await f.client.connect();
    const { sessionId, result } = await runWord(f, 'Позови чужие методы клиента');
    expect(result).toEqual({ stopReason: 'end_turn' });
    const called = journal(f.home).filter((e) => e.dir === 'out' && e.kind === 'request' && e.method !== 'session/request_permission').map((e) => e.method!);
    expect(called).toEqual(['fs/read_text_file', 'fs/read_text_file', 'fs/write_text_file', 'terminal/create', 'elicitation/create']); // первый — отменённый следом
    for (const m of called) expect(ACP_UNSUPPORTED_CLIENT_METHODS).toContain(m);
    const replies = journal(f.home).filter((e) => e.dir === 'in' && e.kind === 'response' && e.method !== 'session/request_permission');
    expect(replies.map((e) => [e.method, e.error?.code])).toEqual(called.map((m) => [m, -32601])); // каждый — Method not found, ничего не повисло
    const text = f.updates(sessionId, 'agent_message_chunk').map((u) => (u['content'] as Params)['text']).join('');
    expect(text).toContain('Клиент ответил: сразу-отменённый: отменён; fs/read_text_file: -32601; fs/write_text_file: -32601; terminal/create: -32601; elicitation/create: -32601.');
    expect(await f.client.prompt(sessionId, [{ type: 'text', text: 'Покажи план' }])).toEqual({ stopReason: 'end_turn' });
    expect(f.client.dead).toBe(false);
  });

  it('«вопрос»: ask_user приходит request_permission с rawInput.questions (FAKE_ACP_ASK=permission) или elicitation/create', async () => {
    const f = fake();
    await f.client.connect();
    const got: Params[] = [];
    f.client.onRequest('session/request_permission', (params) => { got.push(params as Params); return { outcome: { selected: { optionId: 'allow_once' } } }; });
    const q = await runWord(f, 'Есть вопрос про файлы');
    expect(got[0]!['toolCall']).toMatchObject({ title: 'ask_user', kind: 'other', rawInput: { questions: [{ question: 'Какие файлы включить в обзор?', options: ['Только src', 'Весь проект'] }] } });
    expect(f.updates(q.sessionId, 'tool_call')[0]).toMatchObject({ title: 'ask_user' });
    expect(f.updates(q.sessionId, 'agent_message_chunk').map((u) => (u['content'] as Params)['text']).join('')).toContain('Ответ учтён: allow_once');
    expect(journal(f.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'session/request_permission', result: { outcome: { selected: { optionId: 'allow_once' } } } });

    const g = fake({ FAKE_ACP_ASK: 'elicitation' });
    await g.client.connect();
    const gotE: Params[] = [];
    g.client.onRequest('elicitation/create', (params) => { gotE.push(params as Params); return { action: { type: 'accept', content: { answer: 'Весь проект' } } }; });
    const q2 = await runWord(g, 'вопрос по elicitation');
    expect(gotE[0]).toMatchObject({ message: 'Какие файлы включить в обзор?', requestedSchema: expect.any(Object) });
    expect(journal(g.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'elicitation/create', result: { action: { type: 'accept', content: { answer: 'Весь проект' } } } });
    expect(g.updates(q2.sessionId, 'agent_message_chunk').map((u) => (u['content'] as Params)['text']).join('')).toContain('Ответ учтён: Весь проект');
    // elicitation Perimeter не объявлял: без обработчика — тот же «не поддерживаю», агент идёт дальше
    const h = fake({ FAKE_ACP_ASK: 'elicitation' });
    await h.client.connect();
    const q3 = await runWord(h, 'вопрос без обработчика');
    expect(q3.result).toEqual({ stopReason: 'end_turn' });
    expect(journal(h.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'elicitation/create', error: { code: -32601 } });
    expect(h.updates(q3.sessionId, 'agent_message_chunk').map((u) => (u['content'] as Params)['text']).join('')).toContain('нет ответа');
  });
});

describe('отмена запроса', () => {
  it('session/cancel среди ожидания разрешения: агент шлёт $/cancel_request, обработчику гасится signal, промпт — cancelled', async () => {
    const f = fake();
    await f.client.connect();
    // обработчик отвечает только по команде теста: ответ всегда «поздний», после отмены
    let signal: AbortSignal | undefined;
    let got: Params | undefined;
    let release: (v: unknown) => void = () => undefined;
    f.client.onRequest('session/request_permission', (params, ctx) => { signal = ctx.signal; got = params as Params; return new Promise((r) => { release = r; }); });
    const cancels: Params[] = [];
    f.client.onNotification('$/cancel_request', (p) => cancels.push(p));
    const s = await f.client.newSession({ cwd: f.home });
    const done = f.client.prompt(s.sessionId, [{ type: 'text', text: 'отмена среди ожидания' }]);
    await waitFor(() => signal !== undefined);
    const call = f.updates(s.sessionId, 'tool_call')[0]!;
    expect(got).toMatchObject({ sessionId: s.sessionId, toolCall: { toolCallId: call['toolCallId'], status: 'pending' } }); // спрашивают ровно про этот вызов
    expect(f.updates(s.sessionId, 'tool_call_update')).toEqual([]); // инструмент ждёт решения
    expect(signal!.aborted).toBe(false);
    await waitJournaled(f.home, 'out', 'session/request_permission');
    expect(await f.client.cancel(s.sessionId)).toEqual({});
    expect(await done).toEqual({ stopReason: 'cancelled' });
    expect(signal!.aborted).toBe(true);
    expect(String((signal as AbortSignal | undefined)?.reason)).toMatch(/агент отменил запрос/);
    const sent = journal(f.home).filter((e) => e.dir === 'out' && e.method === '$/cancel_request');
    expect(sent).toHaveLength(1);
    expect(cancels).toEqual([{ requestId: (sent[0]!.params as Params)['requestId'] }]);
    expect(typeof cancels[0]!['requestId']).toBe('number');
    expect(journal(f.home).find((e) => e.dir === 'out' && e.kind === 'request' && e.method === 'session/request_permission')!.id).toBe(cancels[0]!['requestId']); // отозван ровно тот запрос
    expect(f.updates(s.sessionId, 'tool_call_update')).toEqual([]); // результата инструмента нет — ход остановлен
    expect(f.updates(s.sessionId, 'agent_message_chunk')).toEqual([]); // и агент замолчал
    expect(f.updates(s.sessionId, 'agent_thought_chunk').length).toBeGreaterThan(0);
    release({ outcome: { selected: { optionId: 'allow_once' } } }); // поздний ответ обработчика агенту ушёл, тот его лишь записал
    await waitJournaled(f.home, 'in', 'session/request_permission');
    expect(journal(f.home).find((e) => e.dir === 'in' && e.kind === 'response')).toMatchObject({ method: 'session/request_permission', result: { outcome: { selected: { optionId: 'allow_once' } } } });
    expect(f.updates(s.sessionId, 'tool_call_update')).toEqual([]);
    expect(await f.client.prompt(s.sessionId, [{ type: 'text', text: 'Покажи план' }])).toEqual({ stopReason: 'end_turn' }); // сессия жива
  });

  it('чужой $/cancel_request и запрос, отменённый следом: чужой игнорируется, свой гасится', async () => {
    const f = fake();
    await f.client.connect();
    // обработчик отвечает с задержкой — сигнал проверяем перед ответом (в момент вызова отмена могла ещё не дойти)
    const seen: Array<{ method: string; aborted: boolean }> = [];
    f.client.onRequest('fs/read_text_file', async (params, ctx) => {
      await sleep(60);
      seen.push({ method: ctx.method, aborted: ctx.signal.aborted });
      return { content: 'x' };
    });
    const cancels: unknown[] = [];
    f.client.onNotification('$/cancel_request', (p) => cancels.push(p['requestId']));
    const { sessionId, result } = await runWord(f, 'чужие методы');
    expect(result).toEqual({ stopReason: 'end_turn' });
    expect(cancels[0]).toBe('нет-такого-запроса'); // агент отменил то, чего у нас не было, — молча
    expect(cancels).toHaveLength(2);
    expect(seen.map((x) => x.method)).toEqual(['fs/read_text_file', 'fs/read_text_file']);
    expect(seen[0]!.aborted).toBe(true); // запрос, отменённый следом: обработчик гасится
    expect(seen[1]!.aborted).toBe(false); // обычный запрос чужой отменой не тронут
    const replies = journal(f.home).filter((e) => e.dir === 'in' && e.kind === 'response' && e.method === 'fs/read_text_file');
    expect(replies.map((e) => e.result)).toEqual([{ content: 'x' }, { content: 'x' }]); // ответ на отменённый запрос ушёл, агент его лишь записал
    expect(await f.client.prompt(sessionId, [{ type: 'text', text: 'Покажи план' }])).toEqual({ stopReason: 'end_turn' });
  });
});

describe('вход', () => {
  it('FAKE_ACP_AUTH=1: authMethods в initialize, session/new и session/load — auth_required, authenticate ключом открывает; ключ в журнале затёрт', async () => {
    const f = fake({ FAKE_ACP_AUTH: '1' });
    const init = await f.client.connect();
    expect(init.authMethods?.map((m) => m['id'])).toEqual(['gemini-api-key', 'oauth-personal']);
    expect(init.authMethods?.[0]).toMatchObject({ id: 'gemini-api-key', name: 'Gemini API key' });
    const e = await f.client.newSession({ cwd: f.home }).catch((x: unknown) => x);
    expect(code(e)).toBe('rpc');
    expect(rpcCode(e)).toBe(-32000);
    expect((e as RpcError).message).toMatch(/session\/new: auth_required \(-32000\)/);
    expect(isAuthRequired(e)).toBe(true);
    expect(isAuthRequired(new RpcError('rpc', 'x', -32601))).toBe(false);
    expect(code(await f.client.loadSession({ sessionId: 'x', cwd: f.home }).catch((x: unknown) => x))).toBe('rpc');
    const bad = await f.client.authenticate('нет-такого', { 'api-key': 'whatever-1234' }).catch((x: unknown) => x);
    expect((bad as RpcError).message).toMatch(/unknown auth method/);
    const badKey = await f.client.authenticate('gemini-api-key', { 'api-key': 'bad-key-1234' }).catch((x: unknown) => x);
    expect((badKey as RpcError).message).toMatch(/Invalid API key/);
    expect(isAuthRequired(await f.client.newSession({ cwd: f.home }).catch((x: unknown) => x))).toBe(true); // после ошибки входа не случилось
    await f.client.authenticate('gemini-api-key', { 'api-key': 'fake-secret-key-1234' });
    expect(await f.client.loadSession({ sessionId: 'нет-такой', cwd: f.home }).catch((x: unknown) => x)).toBeInstanceOf(RpcError);
    expect(((await f.client.newSession({ cwd: f.home })).sessionId)).toMatch(/^[0-9a-f-]{36}$/);
    const text = JSON.stringify(journal(f.home));
    expect(text).not.toContain('fake-secret-key-1234');
    expect(text).not.toContain('bad-key-1234');
    expect(text).toContain('…1234');
    expect(journal(f.home).find((e) => e.dir === 'in' && e.method === 'authenticate' && (e.params as Params)['methodId'] === 'gemini-api-key')).toMatchObject({ params: { methodId: 'gemini-api-key', _meta: { 'api-key': '…1234' } } });
  });

  it('без FAKE_ACP_AUTH вход не нужен: authMethods пуст, authenticate принимается', async () => {
    const f = fake();
    expect((await f.client.connect()).authMethods).toEqual([]);
    expect(await f.client.authenticate('oauth-personal')).toEqual({});
    expect(journal(f.home).find((e) => e.dir === 'in' && e.method === 'authenticate')!.params).toEqual({ methodId: 'oauth-personal' });
    expect(((await f.client.newSession({ cwd: f.home })).sessionId)).toBeTruthy();
  });
});

describe('смерть, таймаут, stderr', () => {
  it('смерть процесса среди хода: ожидающий промпт — dead, дальше запросы — dead, exited и onExit с сигналом', async () => {
    const home = mkdtempSync(join(tmpdir(), 'cc-acp-'));
    dirs.push(home);
    const exits: RpcExit[] = [];
    const c = new AcpClient({ bin: BIN, args: ARGS, env: { FAKE_ACP_HOME: home, FAKE_ACP_TICK_MS: '5', FAKE_ACP_LONG_MS: '5000' }, onExit: (e) => exits.push(e) });
    clients.push(c);
    await c.connect();
    const s = await c.newSession({ cwd: home });
    const p = c.prompt(s.sessionId, [{ type: 'text', text: 'долго' }]).catch((x: unknown) => x);
    await waitFor(() => journal(home).some((e) => e.dir === 'out' && e.method === 'session/update'));
    process.kill(c.pid!, 'SIGKILL');
    const e = await p;
    expect(code(e)).toBe('dead');
    expect((e as RpcError).message).toMatch(`session/prompt: процесс мёртв (${KILLED_WHY})`);
    expect(await c.rpc.exited).toMatchObject({ ...KILLED, reason: 'exit' });
    expect(exits).toHaveLength(1);
    expect(c.dead).toBe(true);
    expect(c.ready).toBe(true); // рукопожатие было — но процессу конец
    expect(code(await c.request('session/list').catch((x: unknown) => x))).toBe('dead');
    c.notify('$/cancel_request', { requestId: 1 }); // мёртвому — молча
  });

  it('таймаут запроса — RpcError timeout; stderr процесса — строками в onStderr и в хвосте', async () => {
    const f = fake({ FAKE_ACP_HANG: 'session/load' });
    await f.client.connect();
    const e = await f.client.request('session/load', { sessionId: 'x', cwd: f.home }, 100).catch((x: unknown) => x);
    expect(code(e)).toBe('timeout');
    expect((e as RpcError).message).toMatch(/session\/load: нет ответа за 0 с/);
    expect(f.errs[0]).toMatch(/^fake-acp-agent 0\.72\.0: FAKE_ACP_HOME=/);
    expect(f.client.stderrTail(1)).toEqual(f.errs.slice(-1));
    expect(await f.client.prompt((await f.client.newSession({ cwd: f.home })).sessionId, [{ type: 'text', text: 'план' }])).toEqual({ stopReason: 'end_turn' }); // после таймаута соединение живо
  });
});
