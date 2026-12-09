// Адаптер Claude (стори H0.2): QueryLike + хуки движка → HarnessSession. Движок видит только события;
// проверяем шов целиком — карточки разрешений, interrupt, close, ввод, поток событий и control-методы.
import { describe, expect, it } from 'vitest';
import type { HarnessEvent, HarnessSession } from '../types.js';
import { wrapQuery } from './adapter.js';
import { toSdkPermission } from '../../session/sdk.js';
import { OUTPUT_TOKENS_VAR, outputTokensEnv } from '../../session/outputTokens.js';
import type { EngineHooks } from '../../session/engine.js';
import type { PermissionResult, QueryLike, SdkMsg, SdkUserInput } from '../../session/types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Script = (hooks: EngineHooks) => AsyncGenerator<SdkMsg>;

/** Фабрика-мок: помнит, что ей отправили и что у неё спросили; сценарий — генератор SDK-сообщений. */
function fake(script: Script, extra: Partial<QueryLike> = {}) {
  const calls: string[] = [];
  const inputs: SdkUserInput[] = [];
  let hooks: EngineHooks | null = null;
  let started = 0;
  const factory = (input: AsyncIterable<SdkUserInput>, h: EngineHooks): QueryLike => {
    hooks = h;
    void (async () => { for await (const x of input) inputs.push(x); })().catch(() => undefined);
    return {
      [Symbol.asyncIterator]: () => { started++; return script(h); },
      interrupt: async () => { calls.push('interrupt'); },
      close: async () => { calls.push('close'); },
      ...extra,
    };
  };
  return { factory, calls, inputs, hooks: () => hooks!, started: () => started };
}

/** Читать события сессии, пока не закроются; seen — что накопилось к моменту вопроса. */
function collect(session: HarnessSession) {
  const seen: HarnessEvent[] = [];
  // источник упал — помечаем «мертвым» событием с текстом ошибки: итератор событий должен бросить
  const done = (async () => { for await (const ev of session.events) seen.push(ev); })().catch((err: unknown) => { seen.push({ type: 'dead', reason: String(err) }); });
  return { seen: () => seen, done };
}

async function waitFor<T>(get: () => T | undefined | null, what: string, ms = 2000): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const v = get();
    if (v !== undefined && v !== null) return v;
    if (Date.now() - t0 > ms) throw new Error(`не дождались: ${what}`);
    await sleep(10);
  }
}

const init = (sid = 'sess-1'): SdkMsg => ({ type: 'system', subtype: 'init', session_id: sid, tools: ['Bash'], mcp_servers: [], model: 'm', permissionMode: 'default' }) as SdkMsg;

describe('wrapQuery: карточки разрешений', () => {
  it('canUseTool → permission.ask; respondPermission снимает промис и отвечает PermissionResult — как toSdkPermission (sdk.ts)', async () => {
    const decisions: Array<Promise<PermissionResult>> = [];
    const f = fake(async function* (hooks) {
      decisions.push(hooks.canUseTool('Bash', { command: 'git push' }));
      decisions.push(hooks.canUseTool('AskUserQuestion', { questions: [{ question: 'Где?', header: 'Диф', options: [{ label: 'В карточке' }] }] }));
      await sleep(400);
    });
    const s = wrapQuery(f.factory);
    const { seen } = collect(s);
    await waitFor(() => seen().filter((e) => e.type === 'permission.ask')[1], 'две карточки');
    const asks = seen().filter((e): e is Extract<HarnessEvent, { type: 'permission.ask' }> => e.type === 'permission.ask');
    expect(asks.map((a) => a.request)).toEqual([
      { kind: 'tool', toolName: 'Bash', input: { command: 'git push' } },
      { kind: 'tool', toolName: 'AskUserQuestion', input: { questions: [{ question: 'Где?', header: 'Диф', options: [{ label: 'В карточке' }] }] }, questions: [{ question: 'Где?', header: 'Диф', options: [{ label: 'В карточке' }] }] },
    ]);
    expect(asks[0]!.requestId).not.toBe(asks[1]!.requestId);

    // разрешение с правкой входа и правилом «дальше не спрашивать»: SDK получает то же, что даёт toSdkPermission
    const rules = [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }];
    expect(s.respondPermission(asks[0]!.requestId, { behavior: 'allow', updatedInput: { command: 'git push --force-with-lease' }, updatedPermissions: rules })).toBe(true);
    const allowed = (await decisions[0])!;
    expect(allowed).toEqual({ behavior: 'allow', updatedInput: { command: 'git push --force-with-lease' }, updatedPermissions: rules });
    expect(toSdkPermission(allowed)).toEqual({ behavior: 'allow', updatedInput: { command: 'git push --force-with-lease' }, updatedPermissions: rules });
    // отказ: SDK получает отказ с нашим текстом; правки входа с отказом не едут
    expect(s.respondPermission(asks[1]!.requestId, { behavior: 'deny', updatedInput: { answers: {} } })).toBe(true);
    const denied = (await decisions[1])!;
    expect(denied).toEqual({ behavior: 'deny', message: 'отклонено в UI' });
    expect(toSdkPermission(denied)).toEqual({ behavior: 'deny', message: 'отклонено в UI' });
    // второй раз и чужой id — нечего отвечать
    expect(s.respondPermission(asks[0]!.requestId, { behavior: 'allow' })).toBe(false);
    expect(s.respondPermission('нет-такой', { behavior: 'allow' })).toBe(false);
  });

  it('варианты (decision) Claude не умеет: «allow» — разрешить, остальное — отказ', async () => {
    const decisions: Array<Promise<PermissionResult>> = [];
    const f = fake(async function* (hooks) {
      decisions.push(hooks.canUseTool('Bash', { command: 'a' }));
      decisions.push(hooks.canUseTool('Bash', { command: 'b' }));
      await sleep(400);
    });
    const s = wrapQuery(f.factory);
    const { seen } = collect(s);
    const a = await waitFor(() => seen().find((e) => e.type === 'permission.ask'), 'карточка');
    const b = await waitFor(() => seen().filter((e) => e.type === 'permission.ask')[1], 'вторая карточка');
    s.respondPermission((a as { requestId: string }).requestId, { decision: 'allow' });
    s.respondPermission((b as { requestId: string }).requestId, { decision: 'decline', answers: { q: 'a' } });
    expect(await decisions[0]).toEqual({ behavior: 'allow' });
    expect(await decisions[1]).toEqual({ behavior: 'deny', message: 'отклонено в UI' });
  });

  it('cancel(message) — карточка погашена без ответа человека (таймаут, остановка): SDK получает отказ с этим текстом', async () => {
    let decision: Promise<PermissionResult> | undefined;
    const f = fake(async function* (hooks) { decision = hooks.canUseTool('Edit', { file_path: 'a.ts' }); await sleep(400); });
    const s = wrapQuery(f.factory);
    const { seen } = collect(s);
    const ask = await waitFor(() => seen().find((e): e is Extract<HarnessEvent, { type: 'permission.ask' }> => e.type === 'permission.ask'), 'карточка');
    ask.cancel('таймаут карточки в UI');
    expect(await decision).toEqual({ behavior: 'deny', message: 'таймаут карточки в UI' });
    expect(s.respondPermission(ask.requestId, { behavior: 'allow' })).toBe(false); // уже погашена
  });

  it('SDK отменил запрос (signal): событие permission.expire, промис снят отказом, ответить уже нельзя; отменённый до показа — отказ без события', async () => {
    const decisions: Array<Promise<PermissionResult>> = [];
    const ctl = new AbortController();
    const late = new AbortController();
    const f = fake(async function* (hooks) {
      decisions.push(hooks.canUseTool('Bash', { command: 'x' }, { signal: ctl.signal }));
      decisions.push(hooks.canUseTool('Bash', { command: 'already' }, { signal: AbortSignal.abort() }));
      decisions.push(hooks.canUseTool('Bash', { command: 'answered' }, { signal: late.signal }));
      await sleep(400);
    });
    const s = wrapQuery(f.factory);
    const { seen } = collect(s);
    const asks = () => seen().filter((e): e is Extract<HarnessEvent, { type: 'permission.ask' }> => e.type === 'permission.ask');
    await waitFor(() => asks()[1], 'две карточки (отменённая до показа карточки не даёт)');
    expect(seen().some((e) => e.type === 'permission.expire')).toBe(false);
    expect(await decisions[1]).toEqual({ behavior: 'deny', message: 'запрос отменён до показа' }); // карточки не было
    expect(asks().map((a) => a.request.input)).toEqual([{ command: 'x' }, { command: 'answered' }]);
    // ответили — слушатель снят: поздняя отмена SDK не гасит карточку вторым событием
    s.respondPermission(asks()[1]!.requestId, { behavior: 'allow' });
    late.abort();
    await sleep(20);
    // SDK отменил первую
    ctl.abort();
    const expire = await waitFor(() => seen().find((e): e is Extract<HarnessEvent, { type: 'permission.expire' }> => e.type === 'permission.expire'), 'permission.expire');
    expect(expire).toEqual({ type: 'permission.expire', requestId: asks()[0]!.requestId, reason: 'запрос отменён (interrupt)' });
    expect(await decisions[0]).toEqual({ behavior: 'deny', message: 'запрос отменён claude' });
    expect(s.respondPermission(asks()[0]!.requestId, { behavior: 'allow' })).toBe(false);
    expect(seen().filter((e) => e.type === 'permission.expire')).toHaveLength(1);
  });
});

describe('wrapQuery: сессия', () => {
  it('send — через toSdkUserInput в стриминговый вход SDK; clientTag в SDK не едет (взятие сверяется по транскрипту)', async () => {
    const f = fake(async function* () { await sleep(300); });
    const s = wrapQuery(f.factory);
    collect(s);
    s.send({ text: 'привет', images: ['data:image/png;base64,', 'data:image/png;base64,iVBORw0KGgo='] });
    s.send({ text: 'второй', clientTag: 'c-1' });
    await waitFor(() => f.inputs[1], 'реплики дошли');
    expect(f.inputs[0]!.message.content).toEqual([{ type: 'text', text: 'привет' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }]);
    expect(f.inputs[1]).toEqual({ type: 'user', message: { role: 'user', content: 'второй' }, parent_tool_use_id: null, session_id: '' });
  });

  it('interrupt → query.interrupt', async () => {
    const f = fake(async function* () { await sleep(300); });
    const s = wrapQuery(f.factory);
    await s.interrupt();
    expect(f.calls).toEqual(['interrupt']);
  });

  it('close: вход закрыт (send больше не проходит), query.close вызан; хвост потока после close движок дочитывает, как и раньше', async () => {
    const f = fake(async function* () { yield init(); await sleep(50); yield { type: 'assistant', message: { id: 'm', content: [{ type: 'text', text: 'хвост' }] } } as SdkMsg; });
    const s = wrapQuery(f.factory);
    const { seen, done } = collect(s);
    await waitFor(() => seen().length > 0, 'первое событие');
    await s.close();
    expect(f.calls).toEqual(['close']);
    await done;
    expect(seen().map((e) => e.type)).toEqual(['init', 'assistant']);
    expect(() => s.send({ text: 'после' })).toThrow('очередь ввода закрыта');
    await s.close(); // повторно — спокойно
  });

  it('события: SDK читается только с началом итерации, сообщения идут по порядку; ошибка маппинга одного — error MAP_FAILED, цикл жив; источник упал — итератор бросает', async () => {
    let hooks!: EngineHooks;
    const f = fake(async function* (h) {
      hooks = h;
      yield init('sess-9');
      yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'hi' } } } as SdkMsg;
      // форма, которую маппинг не переварит: assistant без message
      yield { type: 'assistant' } as unknown as SdkMsg;
      yield { type: 'result', subtype: 'success' } as SdkMsg;
      await sleep(100);
      throw new Error('процесс умер');
    });
    const s = wrapQuery(f.factory);
    expect(f.started()).toBe(0);
    const { seen, done } = collect(s);
    expect(f.started()).toBe(1);
    await done;
    const types = seen().map((e) => e.type);
    expect(types).toEqual(['init', 'delta', 'error', 'turn.end', 'dead']);
    const err = seen()[2] as Extract<HarnessEvent, { type: 'error' }>;
    expect(err.code).toBe('MAP_FAILED');
    expect(err.message).toMatch(/^сообщение SDK не разобрано: /);
    expect(seen()[4]).toMatchObject({ type: 'dead', reason: 'Error: процесс умер' });
    expect(hooks.canUseTool).toBeTypeOf('function');
  });

  it('initializationResult → ready; нет метода — события нет; отказ инициализации — тихо', async () => {
    const ok = fake(async function* () { await sleep(150); }, { initializationResult: () => sleep(5).then(() => ({ model: 'x' })) });
    const no = fake(async function* () { await sleep(150); });
    const bad = fake(async function* () { await sleep(150); }, { initializationResult: () => Promise.reject(new Error('нет ответа')) });
    const a = collect(wrapQuery(ok.factory)); const b = collect(wrapQuery(no.factory)); const c = collect(wrapQuery(bad.factory));
    await waitFor(() => a.seen()[0], 'ready');
    expect(a.seen()).toEqual([{ type: 'ready' }]);
    await sleep(200);
    expect(b.seen()).toEqual([]);
    expect(c.seen()).toEqual([]);
  });
});

describe('wrapQuery: control-методы Query', () => {
  it('setModel / setMode / applyFlags / context — только когда они есть у Query; флаги — с парой effortLevel+ultracode и лимитом ответа оверлеем env', async () => {
    const calls: Array<[string, unknown]> = [];
    const full = fake(async function* () { await sleep(300); }, {
      setModel: async (m: string) => { calls.push(['setModel', m]); },
      setPermissionMode: async (m: string) => { calls.push(['setPermissionMode', m]); },
      applyFlagSettings: async (s: Record<string, unknown>) => { calls.push(['applyFlagSettings', s]); },
      getContextUsage: async (d?: string) => { calls.push(['getContextUsage', d]); return { percentage: 17 }; },
    });
    const s = wrapQuery(full.factory);
    await s.setModel?.('opus');
    await s.setMode?.('plan');
    await s.applyFlags?.({ effortLevel: 'high', ultracode: false, outputTokens: 32000 });
    await s.applyFlags?.({ effortLevel: null, ultracode: true });
    expect(await s.context?.()).toEqual({ percentage: 17 });
    expect(calls).toEqual([
      ['setModel', 'opus'],
      ['setPermissionMode', 'plan'],
      ['applyFlagSettings', { effortLevel: 'high', ultracode: false, env: outputTokensEnv(32000) }],
      ['applyFlagSettings', { effortLevel: null, ultracode: true }],
      ['getContextUsage', 'summary'],
    ]);
    expect((calls[2]![1] as Record<string, unknown>)['env']).toEqual({ [OUTPUT_TOKENS_VAR]: '32000' });

    const bare = fake(async function* () { await sleep(300); });
    const t = wrapQuery(bare.factory);
    expect(t.setModel).toBeUndefined();
    expect(t.setMode).toBeUndefined();
    expect(t.applyFlags).toBeUndefined();
    expect(t.context).toBeUndefined();
  });
});
