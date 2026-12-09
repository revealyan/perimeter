// Маппинг сообщений Agent SDK → события харнеса (стори H0.2): таблица «каждый вид SdkMsg → события».
// Переехало из engine.ts как есть: кадры движок собирает из этих событий, поэтому события — ровно прежние.
import { describe, expect, it } from 'vitest';
import type { HarnessEvent } from '../types.js';
import { mapSdkMsg, newMapState, type ClaudeMapState } from './mapping.js';
import type { SdkMsg } from '../../session/types.js';

const LEAD = 'This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion of the conversation.';

/** Прогнать сообщения по одному через общий маппинг — как адаптер кормит их движку. */
function run(msgs: SdkMsg[], state: ClaudeMapState = newMapState()): HarnessEvent[] {
  return msgs.flatMap((m) => mapSdkMsg(m, state));
}

describe('mapSdkMsg: система', () => {
  it('system/init → init: паспорт окружения, родной id сессии, необязательные списки только когда есть', () => {
    expect(run([
      { type: 'system', subtype: 'init', session_id: 'sess-1', tools: ['Bash'], mcp_servers: [{ name: 'serena', status: 'connected' }], model: 'opus', permissionMode: 'auto', slash_commands: ['compact'], agents: ['Explore'], skills: ['rolik'] },
      { type: 'system', subtype: 'init' },
    ])).toEqual([
      { type: 'init', tools: ['Bash'], mcpServers: [{ name: 'serena', status: 'connected' }], model: 'opus', permissionMode: 'auto', nativeId: 'sess-1', slashCommands: ['compact'], agents: ['Explore'], skills: ['rolik'] },
      { type: 'init', tools: [], mcpServers: [], model: '', permissionMode: 'default' },
    ]);
  });

  it('system/api_retry → retry: целые неотрицательные числа, статус без ответа — null, категория — строка', () => {
    expect(run([{ type: 'system', subtype: 'api_retry', attempt: 3, max_retries: 10, retry_delay_ms: 8200, error_status: 429, error: 'rate_limit' } as SdkMsg]))
      .toEqual([{ type: 'retry', attempt: 3, maxRetries: 10, delayMs: 8200, status: 429, error: 'rate_limit' }]);
    expect(run([{ type: 'system', subtype: 'api_retry', attempt: -1, max_retries: 1.6, retry_delay_ms: 'x', error_status: null, error: 5 } as SdkMsg]))
      .toEqual([{ type: 'retry', attempt: 0, maxRetries: 2, delayMs: 0, status: null, error: 'unknown' }]);
  });

  it('system/status: compacting → start один раз; failed с ошибкой; конец без итога — failed; статус без сжатия — ничего', () => {
    const s = newMapState();
    expect(run([{ type: 'system', subtype: 'status', status: 'compacting' } as SdkMsg], s)).toEqual([{ type: 'compact', phase: 'start' }]);
    expect(run([{ type: 'system', subtype: 'status', status: 'compacting' } as SdkMsg], s)).toEqual([]); // повтор — не «сжимаю» второй раз
    expect(run([{ type: 'system', subtype: 'status', status: null, compact_result: 'failed', compact_error: 'x'.repeat(2500) } as SdkMsg], s))
      .toEqual([{ type: 'compact', phase: 'failed', error: 'x'.repeat(2000) }]);
    run([{ type: 'system', subtype: 'status', status: 'compacting' } as SdkMsg], s);
    expect(run([{ type: 'system', subtype: 'status', status: null } as SdkMsg], s)).toEqual([{ type: 'compact', phase: 'failed' }]); // прервали посреди
    expect(run([{ type: 'system', subtype: 'status', status: null } as SdkMsg], s)).toEqual([]); // смена режима — не наше
    expect(run([{ type: 'system', subtype: 'status', status: null, compact_result: 'success' } as SdkMsg])).toEqual([]);
  });

  it('system/compact_boundary → done с цифрами и ручным/авто триггером; после него ждём изложение', () => {
    const s = newMapState();
    expect(run([{ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 965149, post_tokens: 17826, duration_ms: 115852 } } as SdkMsg], s))
      .toEqual([{ type: 'compact', phase: 'done', trigger: 'manual', preTokens: 965149, postTokens: 17826, durationMs: 115852 }]);
    expect(s.awaitSummary).toBe(true);
    expect(run([{ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'other', pre_tokens: -1 } } as SdkMsg])).toEqual([{ type: 'compact', phase: 'done' }]);
    expect(run([{ type: 'system', subtype: 'compact_boundary' } as SdkMsg])).toEqual([{ type: 'compact', phase: 'done' }]);
  });

  it('прочие system-подтипы и rate_limit_event: thinking_tokens — ничего, лимиты — сырой rate_limit_info', () => {
    expect(run([{ type: 'system', subtype: 'status', status: null, other: 1 } as SdkMsg])).toEqual([]);
    expect(run([{ type: 'system', subtype: 'thinking_tokens', count: 5 } as SdkMsg])).toEqual([]);
    expect(run([{ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: [] } } as SdkMsg])).toEqual([{ type: 'limits', windows: { unifiedWindows: [] } }]);
    expect(run([{ type: 'rate_limit_event' } as SdkMsg])).toEqual([{ type: 'limits', windows: undefined }]);
  });

  it('незнакомый тип сообщения — ничего: как старый движок, молча (иначе каждая новинка CLI кладёт в ленту MAP_FAILED)', () => {
    expect(run([{ type: 'tool_progress', tool_use_id: 't1', elapsed_seconds: 5 } as unknown as SdkMsg])).toEqual([]);
    expect(run([{ type: 'auth_status', authenticated: true } as unknown as SdkMsg])).toEqual([]);
  });
});

describe('mapSdkMsg: сообщения ассистента', () => {
  it('assistant → по событию на блок: thinking (текст из дельт, подпись — отдельным событием), text, tool_use', () => {
    const s = newMapState();
    s.streamThinking = 'из дельт';
    expect(run([{ type: 'assistant', message: { id: 'm1', content: [
      { type: 'thinking', thinking: '', signature: 'SIG' },
      { type: 'thinking', thinking: 'полный', signature: 'SIG2' },
      { type: 'text', text: 'привет' },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
      { type: 'image', source: {} },
      'мусор',
    ] } } as SdkMsg], s)).toEqual([
      { type: 'thinking', signature: 'SIG', text: 'из дельт' },
      { type: 'assistant', messageId: 'm1', block: { type: 'thinking', thinking: 'из дельт' } },
      { type: 'thinking', signature: 'SIG2', text: 'полный' },
      { type: 'assistant', messageId: 'm1', block: { type: 'thinking', thinking: 'полный' } },
      { type: 'assistant', messageId: 'm1', block: { type: 'text', text: 'привет' } },
      { type: 'assistant', messageId: 'm1', block: { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } } },
    ]);
    expect(s.streamThinking).toBe('');
    // текст в блоке есть — журнал thinking получает его, а не запас дельт; без подписи журнал не пишем
    expect(run([{ type: 'assistant', message: { id: 'm2', content: [{ type: 'thinking', thinking: 'целиком', signature: 'S' }, { type: 'thinking', thinking: 'без подписи' }] } } as SdkMsg]))
      .toEqual([
        { type: 'thinking', signature: 'S', text: 'целиком' },
        { type: 'assistant', messageId: 'm2', block: { type: 'thinking', thinking: 'целиком' } },
        { type: 'assistant', messageId: 'm2', block: { type: 'thinking', thinking: 'без подписи' } },
      ]);
  });

  it('ветка субагента (parent_tool_use_id): start один раз на ветку, message для text/thinking; tool_use субагента — только start', () => {
    const s = newMapState();
    expect(run([
      { type: 'assistant', message: { id: 's1', content: [{ type: 'text', text: 'ищу' }] }, parent_tool_use_id: 'task1' },
      { type: 'assistant', message: { id: 's2', content: [{ type: 'thinking', thinking: 'нашёл' }, { type: 'text', text: 'готово' }] }, parent_tool_use_id: 'task1' },
    ] as SdkMsg[], s)).toEqual([
      { type: 'subagent', phase: 'start', parentToolUseId: 'task1' },
      { type: 'subagent', phase: 'message', parentToolUseId: 'task1', kind: 'text' },
      { type: 'subagent', phase: 'message', parentToolUseId: 'task1', kind: 'thinking' },
      { type: 'subagent', phase: 'message', parentToolUseId: 'task1', kind: 'text' },
    ]);
    expect([...s.openSubagents]).toEqual(['task1']);
    expect(run([{ type: 'assistant', message: { id: 's3', content: [{ type: 'tool_use', id: 'x', name: 'Grep', input: {} }] }, parent_tool_use_id: 'task9' } as SdkMsg], s))
      .toEqual([{ type: 'subagent', phase: 'start', parentToolUseId: 'task9' }]);
    // содержимое сообщения — не массив: пусто
    expect(run([{ type: 'assistant', message: { id: 's4', content: 'oops' } } as unknown as SdkMsg])).toEqual([]);
  });
});

describe('mapSdkMsg: сообщения пользователя', () => {
  const toolResult = (extra: Record<string, unknown> = {}) => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: false, content: 'сырой' }] }, ...extra } as SdkMsg);

  it('tool_result → tool.result: структурированный результат важнее сырого content (snake_case и camelCase)', () => {
    expect(run([toolResult({ tool_use_result: { exitCode: 0 } })])).toEqual([{ type: 'tool.result', toolUseId: 't1', isError: undefined, result: { exitCode: 0 } }]);
    expect(run([toolResult({ toolUseResult: { exitCode: 1 } })])).toEqual([{ type: 'tool.result', toolUseId: 't1', isError: undefined, result: { exitCode: 1 } }]);
    expect(run([toolResult()])).toEqual([{ type: 'tool.result', toolUseId: 't1', isError: undefined, result: 'сырой' }]);
    expect(run([{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true }] } } as SdkMsg]))
      .toEqual([{ type: 'tool.result', toolUseId: 't1', isError: true }]);
  });

  it('tool_result родителя закрывает ветку субагента; внутри ветки наружу идёт только закрытие, если id совпал', () => {
    const s = newMapState();
    run([{ type: 'assistant', message: { id: 's', content: [{ type: 'text', text: '…' }] }, parent_tool_use_id: 'task1' } as SdkMsg], s);
    run([{ type: 'assistant', message: { id: 's', content: [{ type: 'text', text: '…' }] }, parent_tool_use_id: 'task2' } as SdkMsg], s);
    // ответ субагента внутри ветки — не про родителя: ничего, обе ветки открыты
    expect(run([{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'sub', content: 'ok' }] }, parent_tool_use_id: 'task1' } as SdkMsg], s)).toEqual([]);
    expect([...s.openSubagents]).toEqual(['task1', 'task2']);
    // результат инструмента родителя в основной ленте: ветка закрывается, результат едет в ленту
    expect(run([{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'task1', content: 'ok' }] }, toolUseResult: { status: 'completed' } } as SdkMsg], s))
      .toEqual([
        { type: 'subagent', phase: 'stop', parentToolUseId: 'task1' },
        { type: 'tool.result', toolUseId: 'task1', isError: undefined, result: { status: 'completed' } },
      ]);
    // тот же результат, но пришедший из ветки: только закрытие, без tool.result
    expect(run([{ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'task2', content: 'ok' }] }, parent_tool_use_id: 'task2' } as SdkMsg], s))
      .toEqual([{ type: 'subagent', phase: 'stop', parentToolUseId: 'task2' }]);
    expect([...s.openSubagents]).toEqual([]);
  });

  it('изложение после compact_boundary: чистое от вступления и system-reminder; обычная реплика (эхо) не транслируется', () => {
    const s = newMapState();
    s.awaitSummary = true;
    expect(run([{ type: 'user', message: { role: 'user', content: `${LEAD}\n\n<system-reminder>\nслужебное\n</system-reminder>\nSummary:\n1. План: доделать` }, parent_tool_use_id: null } as SdkMsg], s))
      .toEqual([{ type: 'compact', phase: 'summary', summary: '1. План: доделать' }]);
    expect(s.awaitSummary).toBe(false);
    s.awaitSummary = true;
    expect(run([{ type: 'user', message: { role: 'user', content: 'обычная реплика' }, parent_tool_use_id: null } as SdkMsg], s)).toEqual([]);
    expect(s.awaitSummary).toBe(true); // не изложение — ждём дальше
    expect(run([{ type: 'user', message: { content: 'без tool_result' } } as SdkMsg])).toEqual([]);
    expect(run([{ type: 'user', message: { content: [{ type: 'text', text: 'x' }] } } as SdkMsg])).toEqual([]);
  });
});

describe('mapSdkMsg: поток', () => {
  it('дельты: text и input_json как есть, thinking копится в состоянии; начало thinking обнуляет запас; инструмент открывается именем', () => {
    const s = newMapState();
    expect(run([
      { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'ду' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'маю' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: '{"a":' } } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'при' } } },
      { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 't', name: 'Write' } } },
      { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 't' } } },
      { type: 'stream_event', event: { type: 'content_block_delta' } },
      { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta' } } },
      { type: 'stream_event', event: { type: 'message_stop' } },
    ] as SdkMsg[], s)).toEqual([
      { type: 'delta', kind: 'thinking', delta: 'ду' },
      { type: 'delta', kind: 'thinking', delta: 'маю' },
      { type: 'delta', kind: 'tool_input', delta: '{"a":' },
      { type: 'delta', kind: 'text', delta: 'при' },
      { type: 'delta', kind: 'tool_input', delta: '', tool: 'Write' },
    ]);
    expect(s.streamThinking).toBe('думаю');
    expect(run([{ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } } as SdkMsg], s)).toEqual([]);
    expect(s.streamThinking).toBe('');
  });

  it('партиалы субагента (parent_tool_use_id) — мимо: иначе текст субагента печатается «призраком» основной ленты', () => {
    expect(run([{ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'призрак' } }, parent_tool_use_id: 'task1' } as SdkMsg])).toEqual([]);
  });
});

describe('mapSdkMsg: итог хода', () => {
  it('result → turn.end: метрики (camelCase настоящего SDK и snake_case старого), модельная трата, отказы; ход закрывает ветки субагентов и сжатие', () => {
    const s = newMapState();
    s.openSubagents.add('a'); s.openSubagents.add('b'); s.compacting = true; s.awaitSummary = true;
    expect(run([{
      type: 'result', subtype: 'success', result: 'готово', total_cost_usd: 0.02, num_turns: 3, duration_ms: 900, permission_denials: [{}, {}],
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 7, cache_creation_input_tokens: 2 },
      modelUsage: { opus: { inputTokens: 10, outputTokens: 5, costUSD: 0.02 }, sonnet: { input_tokens: 1, output_tokens: 1 } },
    } as SdkMsg], s)).toEqual([
      { type: 'subagent', phase: 'stop', parentToolUseId: 'a' },
      { type: 'subagent', phase: 'stop', parentToolUseId: 'b' },
      { type: 'compact', phase: 'failed' },
      {
        type: 'turn.end', status: 'completed', subtype: 'success', result: 'готово', costUsd: 0.02, numTurns: 3, durationMs: 900, permissionDenials: 2,
        usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 7, cacheCreationTokens: 2 },
        modelUsage: { opus: { inputTokens: 10, outputTokens: 5, costUsd: 0.02 }, sonnet: { inputTokens: 1, outputTokens: 1 } },
      },
    ]);
    expect([...s.openSubagents]).toEqual([]);
    expect(s.compacting).toBe(false);
    expect(s.awaitSummary).toBe(false);
  });

  it('ошибка хода: status failed; минимум полей; пустой usage; отказы числом', () => {
    expect(run([{ type: 'result', subtype: 'error_during_execution', is_error: true, result: '[Request interrupted by user]', duration_ms: 100 } as SdkMsg]))
      .toEqual([{ type: 'turn.end', status: 'failed', subtype: 'error_during_execution', result: '[Request interrupted by user]', durationMs: 100 }]);
    expect(run([{ type: 'result', subtype: 'success', usage: {}, permission_denials: 0, api_error_status: null, model_usage: { m: {} } } as SdkMsg]))
      .toEqual([{ type: 'turn.end', status: 'completed', subtype: 'success', apiErrorStatus: null, usage: { inputTokens: 0, outputTokens: 0 }, modelUsage: { m: { inputTokens: 0, outputTokens: 0 } }, permissionDenials: 0 }]);
  });
});
