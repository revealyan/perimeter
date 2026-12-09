// Золотой эталон движка (стори H0.1): длинный сценарий SDK-сообщений, прогнанный через SessionManager,
// даёт ровно тот список кадров протокола, что записан в engine.golden.json — до того, как движок начнут
// разбирать (нейтральный движок, адаптеры Codex и ACP). Фикстура записана на нетронутом движке.
//
//   GOLDEN_UPDATE=1 npx vitest run packages/supervisor/src/session/engine.golden.spec.ts   — записать фикстуру
//   npx vitest run packages/supervisor/src/session/engine.golden.spec.ts                   — сравнить
//
// Перед сравнением sessionId и requestId заменяются порядковыми (requestId — randomUUID в движке), ts — константой.
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Event } from '@perimeter/protocol';
import { SessionManager } from './manager.js';
import type { EngineHooks } from './engine.js';
import type { PermissionResult, QueryLike, SdkMsg, SdkUserInput } from './types.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const GOLDEN = new URL('./engine.golden.json', import.meta.url);
const SUMMARY_LEAD = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.';

/** Всё, что движок когда-либо испускал сам (event:error — только аварии, в эталон не входит). */
const ENGINE_FRAME_TYPES = [
  'event:session.init', 'event:stream.delta', 'event:message.assistant', 'event:message.user',
  'event:permission.request', 'event:permission.result', 'event:turn.result',
  'event:subagent.start', 'event:subagent.message', 'event:subagent.stop',
  'event:api.retry', 'event:context.compact',
];

interface Fake {
  received: SdkUserInput[];
  /** ответы движка на canUseTool, увиденные «SDK» */
  resolved: PermissionResult[];
  interrupted: number;
}

/** Виды кадров на данный момент (для ожиданий в сценарии). */
const seen = (events: Event[]) => events.reduce((m, e) => m.set(e.type, (m.get(e.type) ?? 0) + 1), new Map<string, number>());

async function waitFor(cond: () => boolean, what: string, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`не дождались: ${what}`);
    await sleep(10);
  }
}

/**
 * Сценарий — на фабрике-моке, как managerWith в engine.spec.ts. Две серии:
 * (1) init → дельты текста и thinking → assistant с блоками text/thinking/tool_use → canUseTool (разрешить с
 * updatedPermissions) → результат инструмента → ветка субагента и её закрытие → api_retry → сжатие → изложение →
 * result с usage; (2) второй ход: canUseTool → отказ → interrupt() → result.
 */
async function goldenRun(): Promise<{ frames: unknown[]; thinking: Array<[string, string]>; fake: { received: unknown[]; resolved: PermissionResult[]; interrupted: number } }> {
  const fake: Fake = { received: [], resolved: [], interrupted: 0 };
  const events: Event[] = [];
  const thinking: Array<[string, string]> = [];
  const m = new SessionManager();
  m.thinkingSink = (sig, text) => thinking.push([sig, text]);
  m.subscribe((e) => events.push(e));
  const factory = (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks): QueryLike => {
    void (async () => { for await (const x of input) fake.received.push(x); })().catch(() => undefined);
    return {
      [Symbol.asyncIterator]: () => script(hooks, fake),
      interrupt: async () => { fake.interrupted++; },
    };
  };
  const id = m.create({ factory });
  await waitFor(() => seen(events).has('event:session.init'), 'session.init');

  // ── ход 1 ──
  m.send(id, 'Сделай обзор клиента');
  await waitFor(() => fake.received.length === 1, 'реплика 1 дошла до «SDK»');
  await waitFor(() => seen(events).get('event:permission.request') === 1, 'карточка 1');
  const req1 = events.find((e) => e.type === 'event:permission.request');
  if (req1?.type !== 'event:permission.request') throw new Error('нет карточки 1');
  // «всегда разрешать»: правило уходит в сессию как есть (контракт SDK updatedPermissions)
  m.respondPermission(id, req1.requestId, 'allow', undefined, [{ type: 'addRules', rules: [{ toolName: 'Bash' }], behavior: 'allow', destination: 'session' }]);
  await waitFor(() => seen(events).get('event:turn.result') === 1, 'итог хода 1');

  // ── ход 2: отказ и Esc ──
  m.send(id, 'Запушу ветку');
  await waitFor(() => fake.received.length === 2, 'реплика 2 дошла до «SDK»');
  await waitFor(() => seen(events).get('event:permission.request') === 2, 'карточка 2');
  const req2 = events.filter((e) => e.type === 'event:permission.request')[1];
  if (req2?.type !== 'event:permission.request') throw new Error('нет карточки 2');
  m.respondPermission(id, req2.requestId, 'deny');
  await waitFor(() => seen(events).get('event:permission.result') === 2, 'отказ ушёл');
  await m.interrupt(id);
  await waitFor(() => seen(events).get('event:turn.result') === 2, 'итог хода 2');
  await sleep(50);

  // эталон — до итога второго хода включительно: дальше в сценарии ничего нет
  let last = -1;
  events.forEach((e, i) => { if (e.type === 'event:turn.result') last = i; });
  const frames = events.slice(0, last + 1);
  await m.stop(id);
  // один маппер на всё: requestId карточки и её результата — один номер, разные карточки — разные
  const ord = ordinalMapper();
  return {
    frames: frames.map((e) => normalize(e, ord)), thinking,
    fake: { received: fake.received.map((x) => normalize(x, ordinalMapper())), resolved: fake.resolved, interrupted: fake.interrupted },
  };
}

async function* script(hooks: EngineHooks, fake: Fake): AsyncGenerator<SdkMsg> {
  yield {
    type: 'system', subtype: 'init', session_id: 'sess-golden-1', tools: ['Bash', 'Read', 'Edit', 'Task', 'AskUserQuestion'],
    mcp_servers: [{ name: 'serena', status: 'connected' }], model: 'claude-sonnet-5-5', permissionMode: 'default',
    slash_commands: ['compact', 'clear'], agents: ['Explore', 'Plan'], skills: ['rolik', 'shots'],
  } as SdkMsg;

  // ── серия 1 ──
  for (let i = 0; i < 300 && fake.received.length < 1; i++) await sleep(10);
  // дельты: thinking копится в движке (в итоговом блоке текста нет), tool_use открывается именем, вход пишется кусками
  yield { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'Смотрю ' } } } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'на код.' } } } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'toolu_g1', name: 'Read' } } } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"file_path":"a.ts"' } } } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '}' } } } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Читаю ' } } } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'файл.' } } } as SdkMsg;
  // итоговое сообщение: thinking пустым блоком (текст — из дельт), text, tool_use
  yield {
    type: 'assistant', message: { id: 'msg_g1', content: [
      { type: 'thinking', thinking: '', signature: 'SIG-G1' },
      { type: 'text', text: 'Читаю файл.' },
      { type: 'tool_use', id: 'toolu_g1', name: 'Read', input: { file_path: 'a.ts' } },
    ] },
  } as SdkMsg;
  // карточка разрешения: запрос → сообщение агента → ответ человека (allow + updatedPermissions)
  const decision = hooks.canUseTool('Bash', { command: 'npm test', description: 'Прогнать тесты' });
  yield { type: 'assistant', message: { id: 'msg_g2', content: [{ type: 'text', text: 'Запускаю тесты.' }] } } as SdkMsg;
  fake.resolved.push(await decision);
  // результат инструмента: структурированный toolUseResult (camelCase — как в транскрипте)
  yield {
    type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_g1', is_error: false, content: 'export const a = 1;' }] },
    toolUseResult: { type: 'text', file: { filePath: 'a.ts', numLines: 1, startLine: 1, totalLines: 1 }, numLines: 1, startLine: 1, totalLines: 1 },
  } as SdkMsg;
  // ветка субагента: text и thinking наружу как subagent.message; партиалы родителя не печатаются; tool_result родителя закрывает ветку
  yield { type: 'assistant', message: { id: 'msg_g3', content: [{ type: 'tool_use', id: 'toolu_task', name: 'Task', input: { description: 'найти вызовы', subagent_type: 'Explore', prompt: '…' } }] } } as SdkMsg;
  yield { type: 'assistant', message: { id: 'msg_s1', content: [{ type: 'text', text: 'субагент ищет' }] }, parent_tool_use_id: 'toolu_task' } as SdkMsg;
  yield { type: 'assistant', message: { id: 'msg_s2', content: [{ type: 'thinking', thinking: 'нашёл два' }] }, parent_tool_use_id: 'toolu_task' } as SdkMsg;
  yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'призрак' } }, parent_tool_use_id: 'toolu_task' } as SdkMsg;
  yield { type: 'assistant', message: { id: 'msg_s3', content: [{ type: 'tool_use', id: 'toolu_sub', name: 'Grep', input: { pattern: 'ctx' } }] }, parent_tool_use_id: 'toolu_task' } as SdkMsg;
  yield { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_task', content: 'готово' }] }, parent_tool_use_id: 'toolu_task' } as SdkMsg;
  // повтор запроса к API и автосжатие: status compacting → граница → изложение сообщением от имени пользователя
  yield { type: 'system', subtype: 'api_retry', attempt: 2, max_retries: 10, retry_delay_ms: 4200, error_status: 529, error: 'overloaded_error' } as SdkMsg;
  yield { type: 'system', subtype: 'status', status: 'compacting' } as SdkMsg;
  yield { type: 'system', subtype: 'status', status: null, compact_result: 'success' } as SdkMsg;
  yield { type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 190000, post_tokens: 24000, duration_ms: 8200 } } as SdkMsg;
  yield { type: 'user', message: { role: 'user', content: `${SUMMARY_LEAD}\n\n<system-reminder>\nслужебное\n</system-reminder>\nSummary:\n1. Сделано: обзор клиента\n2. Дальше: правки` }, parent_tool_use_id: null } as SdkMsg;
  yield { type: 'user', message: { role: 'user', content: 'обычная реплика' }, parent_tool_use_id: null } as SdkMsg;
  yield {
    type: 'result', subtype: 'success', result: 'готово', total_cost_usd: 0.0213, num_turns: 3, duration_ms: 4100, permission_denials: [],
    usage: { input_tokens: 1200, output_tokens: 340, cache_read_input_tokens: 17000, cache_creation_input_tokens: 2100 },
    modelUsage: { 'claude-sonnet-5-5': { inputTokens: 1200, outputTokens: 340, costUSD: 0.0213 } },
  } as SdkMsg;

  // ── серия 2: отказ и Esc ──
  for (let i = 0; i < 300 && fake.received.length < 2; i++) await sleep(10);
  const d2 = hooks.canUseTool('Bash', { command: 'git push --force', description: 'Запушить ветку' });
  yield { type: 'assistant', message: { id: 'msg_g4', content: [{ type: 'tool_use', id: 'toolu_g2', name: 'Bash', input: { command: 'git push --force', description: 'Запушить ветку' } }] } } as SdkMsg;
  fake.resolved.push(await d2);
  // человек нажал Esc: SDK закрывает ход как error_during_execution + is_error — для UI это «остановлено»
  for (let i = 0; i < 300 && fake.interrupted === 0; i++) await sleep(10);
  yield { type: 'result', subtype: 'error_during_execution', is_error: true, result: '[Request interrupted by user]', duration_ms: 120 } as SdkMsg;
  await sleep(3000); // держим «процесс» живым, как настоящий query() в стриминговом режиме
}

/**
 * sessionId и requestId — порядковыми: одинаковое значение → одинаковый номер (карточка и её результат
 * связаны, разные карточки — разные номера). ts — константа: граница миллисекунды падает между кадрами
 * случайно, «порядковый номер значения» сам был бы недетерминирован.
 */
function normalize(value: unknown, ord: (v: string | number) => number): unknown {
  if (Array.isArray(value)) return value.map((v) => normalize(v, ord));
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = k === 'ts' ? 0 : k === 'sessionId' || k === 'requestId' ? ord(v as string | number) : normalize(v, ord);
    }
    return out;
  }
  return value;
}

function ordinalMapper(): (v: string | number) => number {
  const ids = new Map<string | number, number>();
  return (v) => {
    if (!ids.has(v)) ids.set(v, ids.size);
    return ids.get(v)!;
  };
}

describe('engine.golden: эталон кадров движка', () => {
  it('сценарий SDK → те же кадры протокола, что в фикстуре (GOLDEN_UPDATE=1 — записать)', async () => {
    const got = await goldenRun();
    if (process.env['GOLDEN_UPDATE'] === '1') {
      writeFileSync(GOLDEN, `${JSON.stringify(got, null, 2)}\n`);
    }
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as unknown;
    expect(got).toEqual(golden);
  }, 15_000);

  it('в фикстуре есть все 12 видов кадров движка (кроме event:error)', () => {
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as { frames: Array<{ type: string; seq: number }> };
    const types = new Set(golden.frames.map((f) => f.type));
    for (const t of ENGINE_FRAME_TYPES) expect(types.has(t), t).toBe(true);
    expect(types.has('event:error')).toBe(false);
    // seq монотонный без дыр (инвариант 1)
    const seqs = golden.frames.map((f) => f.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i));
  });
});
