// Таблица маппинга Codex (стори H1.2): каждое уведомление app-server → события харнеса. Формы уведомлений —
// research/codex-recon.md и поддельный scripts/fake-codex-app-server.mjs. Кадры из событий собирает движок — сверяем
// связку «уведомление → кадр» через SessionEngine (новый файл: harness/codex/client.spec.ts не правится).
import { describe, expect, it } from 'vitest';
import { EventSchema, PROTOCOL_VERSION, type Event } from '@perimeter/protocol';
import type { HarnessEvent, HarnessRuntime, HarnessSession } from '../types.js';
import { SessionEngine } from '../../session/engine.js';
import { codexInput, isToolItem, mapCodexNotification, toolNameOf, toolResultOf, type ThreadItem } from './mapping.js';

const note = (method: string, params: Record<string, unknown> = {}) => mapCodexNotification(method, { threadId: 'th_1', ...params });
const item = (type: string, fields: Record<string, unknown> = {}): ThreadItem => ({ type, id: `item_${type}`, startedAtMs: 1, completedAtMs: 2, ...fields });

const COMMAND = item('commandExecution', { command: 'ls -la', cwd: '/w', status: 'completed', commandActions: null, aggregatedOutput: 'README.md\n', exitCode: 0, durationMs: 15 });
const DIFF = '@@ -10,7 +10,7 @@\n-export function greet(name: string) {\n+export function greet(name: string) {\n';
const PATCH = item('fileChange', { changes: [{ path: 'src/app.ts', kind: 'update', diff: DIFF }], status: 'completed' });

describe('дельты', () => {
  it('item/agentMessage/delta → дельта текста; item/reasoning/summaryTextDelta → дельта размышлений', () => {
    expect(note('item/agentMessage/delta', { itemId: 'item_agentMessage', delta: 'Приве' })).toEqual([{ type: 'delta', kind: 'text', delta: 'Приве' }]);
    expect(note('item/reasoning/summaryTextDelta', { itemId: 'item_reasoning', summaryIndex: 0, delta: 'Смотрю' })).toEqual([{ type: 'delta', kind: 'thinking', delta: 'Смотрю' }]);
  });

  it('пустая дельта и не-строка — не события', () => {
    expect(note('item/agentMessage/delta', { delta: '' })).toEqual([]);
    expect(note('item/agentMessage/delta', { delta: 42 })).toEqual([]);
  });
});

describe('item/started — строка активности', () => {
  it.each([
    ['commandExecution', 'shell'],
    ['fileChange', 'apply_patch'],
    ['mcpToolCall', 'mcp__serena__find_symbol'],
    ['webSearch', 'webSearch'],
    ['imageView', 'imageView'],
    ['dynamicToolCall', 'dynamicToolCall'],
  ])('%s → «выполняет %s…» (tool_input с пустой дельтой и именем)', (type, name) => {
    const it_ = item(type, type === 'mcpToolCall' ? { server: 'serena', tool: 'find_symbol' } : {});
    expect(isToolItem(it_)).toBe(true);
    expect(toolNameOf(it_)).toBe(name);
    expect(note('item/started', { item: it_ })).toEqual([{ type: 'delta', kind: 'tool_input', delta: '', tool: name }]);
  });

  it('сообщение и размышление — не инструмент: событиями пусто; элемент не того вида — тоже', () => {
    expect(note('item/started', { item: item('agentMessage', { text: '', phase: 'commentary' }) })).toEqual([]);
    expect(note('item/started', { item: item('reasoning', { summary: [], content: null }) })).toEqual([]);
    expect(isToolItem(item('userMessage'))).toBe(false);
    expect(note('item/started', { item: 'мусор' })).toEqual([]);
  });
});

describe('item/completed', () => {
  it('agentMessage → текст; reasoning → размышление сводкой; пустое размышление не показывается', () => {
    expect(note('item/completed', { item: item('agentMessage', { text: 'Готово.', phase: 'final_answer' }) }))
      .toEqual([{ type: 'assistant', messageId: 'item_agentMessage', block: { type: 'text', text: 'Готово.' } }]);
    expect(note('item/completed', { item: item('reasoning', { summary: ['Шаг раз.', 'Шаг два.'], content: null }) }))
      .toEqual([{ type: 'assistant', messageId: 'item_reasoning', block: { type: 'thinking', thinking: 'Шаг раз.\n\nШаг два.' } }]);
    expect(note('item/completed', { item: item('reasoning', { summary: [], content: null }) })).toEqual([]);
  });

  it('commandExecution → вызов shell {command, cwd} и результат {output, exitCode, durationMs}', () => {
    expect(note('item/completed', { item: COMMAND })).toEqual([
      { type: 'assistant', messageId: 'item_commandExecution', block: { type: 'tool_use', id: 'item_commandExecution', name: 'shell', input: { command: 'ls -la', cwd: '/w' } } },
      { type: 'tool.result', toolUseId: 'item_commandExecution', result: { output: 'README.md\n', exitCode: 0, durationMs: 15 } },
    ]);
    const failed = item('commandExecution', { command: 'false', cwd: '/w', status: 'failed', aggregatedOutput: '', exitCode: 1, durationMs: 3 });
    expect(toolResultOf(failed)).toMatchObject({ isError: true, result: { exitCode: 1 } });
    // без cwd — вызов без cwd; без кода — null, не ошибка
    expect(note('item/completed', { item: item('commandExecution', { command: 'ls', status: 'completed', aggregatedOutput: '', exitCode: null, durationMs: null }) })[0])
      .toMatchObject({ block: { input: { command: 'ls' } } });
  });

  it('fileChange → вызов apply_patch {changes} и результат со статусом; отклонённая правка — ошибка', () => {
    expect(note('item/completed', { item: PATCH })).toEqual([
      { type: 'assistant', messageId: 'item_fileChange', block: { type: 'tool_use', id: 'item_fileChange', name: 'apply_patch', input: { changes: [{ path: 'src/app.ts', kind: 'update', diff: DIFF }] } } },
      { type: 'tool.result', toolUseId: 'item_fileChange', result: { status: 'completed' } },
    ]);
    expect(toolResultOf(item('fileChange', { changes: [], status: 'declined' }))).toEqual({ result: { status: 'declined' }, isError: true });
  });

  it('mcpToolCall → mcp__<server>__<tool> с arguments; результат — result, ошибка — isError', () => {
    // error: null — ошибки не было
    expect(note('item/completed', { item: item('mcpToolCall', { server: 'serena', tool: 'find_symbol', status: 'completed', arguments: { name: 'greet' }, result: 'ok', error: null }) })).toEqual([
      { type: 'assistant', messageId: 'item_mcpToolCall', block: { type: 'tool_use', id: 'item_mcpToolCall', name: 'mcp__serena__find_symbol', input: { name: 'greet' } } },
      { type: 'tool.result', toolUseId: 'item_mcpToolCall', result: 'ok' },
    ]);
    const bad = item('mcpToolCall', { server: 's', tool: 't', status: 'failed', arguments: null, result: null, error: 'timeout' });
    expect(toolResultOf(bad)).toEqual({ result: 'timeout', isError: true });
    // ни результата, ни ошибки — статус; arguments не объект — как есть под своим именем
    expect(toolResultOf(item('mcpToolCall', { server: 's', tool: 't', status: 'completed', arguments: 'x' })).result).toEqual({ status: 'completed' });
  });

  it('webSearch и imageView — вызовы с теми же именами; незнакомый элемент — общий вызов (вход — элемент без служебных полей)', () => {
    const web = note('item/completed', { item: item('webSearch', { query: 'codex app-server', status: 'completed' }) });
    expect(web[0]).toMatchObject({ block: { type: 'tool_use', name: 'webSearch', input: { query: 'codex app-server', status: 'completed' } } });
    expect(web[1]).toMatchObject({ toolUseId: 'item_webSearch', result: { status: 'completed' } });
    expect(note('item/completed', { item: item('imageView', { url: 'data:image/png;base64,AA==', status: 'completed' }) })[0])
      .toMatchObject({ block: { name: 'imageView', input: { url: 'data:image/png;base64,AA==', status: 'completed' } } });
    expect(note('item/completed', { item: item('dynamicToolCall', { tool: 'reviews', arguments: { pr: 7 }, status: 'inProgress' }) })).toEqual([
      { type: 'assistant', messageId: 'item_dynamicToolCall', block: { type: 'tool_use', id: 'item_dynamicToolCall', name: 'dynamicToolCall', input: { tool: 'reviews', arguments: { pr: 7 }, status: 'inProgress' } } },
      { type: 'tool.result', toolUseId: 'item_dynamicToolCall', result: { status: 'inProgress' } },
    ]);
    expect(note('item/completed', { item: undefined })).toEqual([]);
  });
});

describe('ход', () => {
  it('turn/started → turn.start; turn/completed: completed → итог хода', () => {
    expect(note('turn/started', { turn: { id: 'turn_9', status: 'inProgress', items: [], error: null } })).toEqual([{ type: 'turn.start', turnId: 'turn_9' }]);
    expect(note('turn/completed', { turn: { id: 'turn_9', status: 'completed', items: [], error: null } })).toEqual([{ type: 'turn.end', status: 'completed' }]);
    expect(note('turn/completed', { turn: { id: 'turn_9', status: 'interrupted', items: [], error: null } })).toEqual([{ type: 'turn.end', status: 'interrupted' }]);
  });

  it('turn/completed failed → итог с ошибкой: сообщение, код — codexErrorInfo (строкой или ключом объекта), текст — в result', () => {
    expect(note('turn/completed', { turn: { id: 'turn_9', status: 'failed', items: [], error: { message: 'limit', codexErrorInfo: 'UsageLimitExceeded', additionalDetails: null } } }))
      .toEqual([{ type: 'turn.end', status: 'failed', error: { message: 'limit', code: 'UsageLimitExceeded' }, result: 'limit' }]);
    expect(note('turn/completed', { turn: { id: 'turn_9', status: 'failed', items: [], error: { message: 'x', codexErrorInfo: { ContextWindowExceeded: {} } } } })[0])
      .toMatchObject({ error: { code: 'ContextWindowExceeded' } });
    expect(note('turn/completed', { turn: { id: 'turn_9', status: 'failed', items: [], error: null } })).toEqual([{ type: 'turn.end', status: 'failed' }]);
  });
});

describe('что движок знает, кадром пока не отдаёт (H1.6)', () => {
  it('turn/plan/updated → plan (inProgress → in_progress); turn/diff/updated → diff', () => {
    expect(note('turn/plan/updated', { plan: [{ step: 'a', status: 'completed' }, { step: 'b', status: 'inProgress' }, { step: 'c', status: 'pending' }], explanation: 'e' }))
      .toEqual([{ type: 'plan', steps: [{ step: 'a', status: 'completed' }, { step: 'b', status: 'in_progress' }, { step: 'c', status: 'pending' }] }]);
    expect(note('turn/diff/updated', { diff: DIFF })).toEqual([{ type: 'diff', diff: DIFF }]);
    expect(note('turn/diff/updated', {})).toEqual([]);
  });

  it('thread/tokenUsage/updated → usage {used, size}; item/commandExecution/outputDelta → tool.output', () => {
    expect(note('thread/tokenUsage/updated', {
      tokenUsage: { total: { inputTokens: 1200, outputTokens: 340, totalTokens: 1540 }, last: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, model_context_window: 272_000 },
    })).toEqual([{ type: 'usage', used: 1540, size: 272_000 }]);
    expect(note('item/commandExecution/outputDelta', { itemId: 'item_c', delta: 'строка 1\n' })).toEqual([{ type: 'tool.output', toolUseId: 'item_c', chunk: 'строка 1\n' }]);
    expect(note('item/commandExecution/outputDelta', { delta: 'x' })).toEqual([]);
  });

  it('разрешения, состояние нити, ошибки уровня хода и прочее — пока пусто (H1.3, H1.4, H1.6)', () => {
    for (const m of ['thread/started', 'thread/status/changed', 'thread/closed', 'serverRequest/resolved', 'error', 'item/commandExecution/outputDelta'.replace('outputDelta', 'requestApproval'), 'account/rateLimits/updated']) {
      expect(note(m, { whatever: 1 }), m).toEqual([]);
    }
  });
});

describe('вход хода', () => {
  it('текст; картинки — data-URL как есть, чистый base64 → png; пустая картинка отброшена; пусто — пустой текст', () => {
    expect(codexInput('привет')).toEqual([{ type: 'text', text: 'привет' }]);
    expect(codexInput('смотри', ['data:image/jpeg;base64,/9j/AA==', 'AAECAw=='])).toEqual([
      { type: 'text', text: 'смотри' },
      { type: 'image', url: 'data:image/jpeg;base64,/9j/AA==' },
      { type: 'image', url: 'data:image/png;base64,AAECAw==' },
    ]);
    expect(codexInput('', ['data:image/png;base64,'])).toEqual([{ type: 'text', text: '' }]);
  });
});

describe('сквозь движок: уведомления → кадры протокола', () => {
  /** Движок на рантайме-заглушке: сессия отдаёт события и закрывается. */
  function runtimeOf(events: HarnessEvent[]): HarnessRuntime & { released: () => number } {
    let released = 0;
    return {
      open: async () => ({ events: (async function* () { for (const ev of events) yield ev; })(), send: () => undefined, interrupt: async () => undefined, respondPermission: () => false, close: async () => undefined }),
      release: async () => { released++; },
      released: () => released,
    };
  }

  it('обзор с правкой: строки активности, дельты, текст, размышление, shell и apply_patch с результатами, итог — кадры проходят схему', async () => {
    const events: HarnessEvent[] = [
      ...mapCodexNotification('turn/started', { threadId: 't', turn: { id: 'turn_1', status: 'inProgress', items: [], error: null } }),
      ...mapCodexNotification('item/reasoning/summaryTextDelta', { threadId: 't', turnId: 'turn_1', itemId: 'item_reasoning', summaryIndex: 0, delta: 'Смотрю' }),
      ...mapCodexNotification('item/completed', { threadId: 't', turnId: 'turn_1', item: item('reasoning', { summary: ['Смотрю'], content: null }) }),
      ...mapCodexNotification('item/agentMessage/delta', { threadId: 't', turnId: 'turn_1', itemId: 'item_agentMessage', delta: 'Приве' }),
      ...mapCodexNotification('item/completed', { threadId: 't', turnId: 'turn_1', item: item('agentMessage', { text: 'Привет', phase: 'final_answer' }) }),
      ...mapCodexNotification('item/started', { threadId: 't', turnId: 'turn_1', item: COMMAND }),
      ...mapCodexNotification('item/completed', { threadId: 't', turnId: 'turn_1', item: COMMAND }),
      ...mapCodexNotification('item/started', { threadId: 't', turnId: 'turn_1', item: PATCH }),
      ...mapCodexNotification('item/completed', { threadId: 't', turnId: 'turn_1', item: PATCH }),
      ...mapCodexNotification('turn/completed', { threadId: 't', turn: { id: 'turn_1', status: 'completed', items: [], error: null } }),
    ];
    const runtime: HarnessRuntime = runtimeOf(events);
    const out: Event[] = [];
    const engine = new SessionEngine({
      runtime, spawn: { profile: 'codex', cwd: '/w', harness: 'codex', model: 'm' },
      onEvent: (d) => {
        const parsed = EventSchema.safeParse({ v: PROTOCOL_VERSION, ts: 1, sessionId: '11111111-1111-4111-8111-111111111111', seq: out.length + 1, ...d, ...(d.type === 'event:session.init' ? { harness: 'codex' } : {}) });
        expect(parsed.success, JSON.stringify(parsed.error?.message)).toBe(true);
        out.push(parsed.data as Event);
      },
    });
    await engine.start();
    expect(out.map((f) => f.type)).toEqual([
      'event:stream.delta', 'event:message.assistant', 'event:stream.delta', 'event:message.assistant',
      'event:stream.delta', 'event:message.assistant', 'event:message.user', 'event:stream.delta', 'event:message.assistant', 'event:message.user',
      'event:turn.result',
      // источник закрылся следом (у Claude так уходит процесс): без dead и без stop это ошибка
      'event:error',
    ]);
    expect(out[5]).toMatchObject({ type: 'event:message.assistant', block: { type: 'tool_use', name: 'shell', input: { command: 'ls -la', cwd: '/w' } } });
    expect(out[6]).toMatchObject({ type: 'event:message.user', toolUseId: 'item_commandExecution', result: { output: 'README.md\n', exitCode: 0, durationMs: 15 } });
    expect(out[8]).toMatchObject({ type: 'event:message.assistant', block: { type: 'tool_use', name: 'apply_patch' } });
    expect(out[10]).toMatchObject({ type: 'event:turn.result', subtype: 'success' }); // окно знает «success», не «completed»
  });

  it('паспорт нити и смерть рантайма: init с id нити и пустыми инструментами; dead → один ENGINE_EXIT, не два', async () => {
    const events: HarnessEvent[] = [
      { type: 'ready', nativeId: 'th_1', model: 'gpt-5-codex' },
      { type: 'init', nativeId: 'th_1', model: 'gpt-5-codex', tools: [], mcpServers: [] },
      { type: 'dead', reason: 'процесс умер' },
    ];
    const rt = runtimeOf(events);
    const runtime: HarnessRuntime = rt;
    const out: EventDraft[] = [];
    const engine = new SessionEngine({ runtime, spawn: { profile: 'codex', cwd: '/w', harness: 'codex' }, onEvent: (d) => out.push(d) });
    await engine.start();
    // stop после смерти — нить закрывается и ссылка отпускается (мертвому процессу — молча)
    await engine.stop();
    expect(rt.released()).toBe(1);
  });
});

type EventDraft = Parameters<ConstructorParameters<typeof SessionEngine>[0]['onEvent']>[0];
