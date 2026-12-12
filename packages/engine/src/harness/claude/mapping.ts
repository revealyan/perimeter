// Маппинг сообщений Agent SDK → нейтральные события харнеса (стори H0.2): чистые функции, состояние стрима —
// явный объект ClaudeMapState (его держит адаптер). Переехали из session/engine.ts как есть: кадры те же.

import type { ContentBlock } from '@perimeter/protocol';
import { cleanCompactSummary, userContentText } from '../../compactSummary.js';
import type { SdkMsg, SystemInitMsg } from '../../session/types.js';
import type { HarnessEvent } from '../types.js';

/** Состояние стрима: всё, что маппинг копит между сообщениями. */
export interface ClaudeMapState {
  /** текст текущего thinking-блока из потоковых дельт — запас, если в итоговом сообщении текста нет */
  streamThinking: string;
  /** открытые ветки субагентов (parent_tool_use_id) */
  openSubagents: Set<string>;
  /** после compact_boundary ждём изложение (сообщение «This session is being continued…») */
  awaitSummary: boolean;
  /** идёт сжатие контекста (между status compacting и его итогом) */
  compacting: boolean;
}

export function newMapState(): ClaudeMapState {
  return { streamThinking: '', openSubagents: new Set<string>(), awaitSummary: false, compacting: false };
}

/** Сообщение SDK → события (может быть пусто: эхо реплики, чужие system-подтипы, партиалы субагента). */
export function mapSdkMsg(msg: SdkMsg, state: ClaudeMapState): HarnessEvent[] {
  switch (msg.type) {
    case 'system':
      if (msg.subtype === 'init') return mapInit(msg as unknown as SystemInitMsg);
      if (msg.subtype === 'api_retry') return mapRetry(msg as Record<string, unknown>);
      if (msg.subtype === 'status') return mapStatus(msg as Record<string, unknown>, state);
      if (msg.subtype === 'compact_boundary') return mapCompactBoundary(msg as Record<string, unknown>, state);
      return []; // thinking_tokens/… — пока не мапим
    case 'assistant':
      return mapAssistant(msg, state);
    case 'user':
      return mapUser(msg, state);
    case 'stream_event':
      return mapStreamEvent(msg, state);
    case 'result':
      return mapResult(msg, state);
    case 'rate_limit_event':
      // окна лимитов подписки из заголовков ответа API (rate_limit_info.unifiedWindows) — коллектор лимитов
      // supervisor'а (usage.ts) читает их сам; отдаём сырой объект как есть
      return [{ type: 'limits', windows: msg.rate_limit_info }];
    default:
      // тип, которого мы не знаем (новая версия CLI: tool_progress, auth_status…), — молча мимо, как старый движок:
      // без этой ветки switch возвращал undefined, адаптер падал и клал в ленту MAP_FAILED на каждое такое сообщение
      return [];
  }
}

function mapInit(msg: SystemInitMsg): HarnessEvent[] {
  return [{
    type: 'init',
    tools: msg.tools ?? [],
    mcpServers: msg.mcp_servers ?? [],
    model: msg.model ?? '',
    permissionMode: msg.permissionMode ?? 'default',
    ...(msg.session_id ? { nativeId: msg.session_id } : {}),
    ...(msg.slash_commands ? { slashCommands: msg.slash_commands } : {}),
    ...(msg.agents ? { agents: msg.agents } : {}),
    ...(msg.skills ? { skills: msg.skills } : {}),
  }];
}

/** Повтор запроса к API: без него сессия минутами висит в «работает» без объяснений (429 у шлюза и т. п.). */
function mapRetry(m: Record<string, unknown>): HarnessEvent[] {
  const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : 0);
  return [{
    type: 'retry',
    attempt: int(m['attempt']),
    maxRetries: int(m['max_retries']),
    delayMs: int(m['retry_delay_ms']),
    status: typeof m['error_status'] === 'number' ? Math.round(m['error_status']) : null,
    error: typeof m['error'] === 'string' ? m['error'] : 'unknown',
  }];
}

/**
 * Сжатие контекста: status compacting → «сжимаю»; status null + compact_result failed → «не вышло».
 * Успех и цифры — из compact_boundary (приходит следом). status null без сжатия (смена режима) — не наше.
 */
function mapStatus(m: Record<string, unknown>, state: ClaudeMapState): HarnessEvent[] {
  if (m['status'] === 'compacting') {
    if (state.compacting) return [];
    state.compacting = true;
    return [{ type: 'compact', phase: 'start' }];
  }
  const wasCompacting = state.compacting;
  state.compacting = false;
  if (m['compact_result'] === 'failed') {
    const err = typeof m['compact_error'] === 'string' ? m['compact_error'].slice(0, 2000) : undefined;
    return [{ type: 'compact', phase: 'failed', ...(err ? { error: err } : {}) }];
  }
  if (wasCompacting && m['compact_result'] === undefined) {
    // сжатие кончилось без итога (прервали) — строка не должна крутиться вечно
    return [{ type: 'compact', phase: 'failed' }];
  }
  return [];
}

function mapCompactBoundary(m: Record<string, unknown>, state: ClaudeMapState): HarnessEvent[] {
  state.compacting = false;
  const md = (typeof m['compact_metadata'] === 'object' && m['compact_metadata'] !== null ? m['compact_metadata'] : {}) as Record<string, unknown>;
  const int = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : undefined);
  const pre = int(md['pre_tokens']); const post = int(md['post_tokens']); const dur = int(md['duration_ms']);
  state.awaitSummary = true; // следом SDK присылает изложение сообщением от имени пользователя
  return [{
    type: 'compact',
    phase: 'done',
    ...(md['trigger'] === 'manual' || md['trigger'] === 'auto' ? { trigger: md['trigger'] } : {}),
    ...(pre !== undefined ? { preTokens: pre } : {}),
    ...(post !== undefined ? { postTokens: post } : {}),
    ...(dur !== undefined ? { durationMs: dur } : {}),
  }];
}

function mapAssistant(msg: Extract<SdkMsg, { type: 'assistant' }>, state: ClaudeMapState): HarnessEvent[] {
  const parent = msg.parent_tool_use_id ?? null;
  const blocks = Array.isArray(msg.message.content) ? msg.message.content : [];
  const out: HarnessEvent[] = [];
  for (const raw of blocks) {
    const block = normalizeBlock(raw);
    if (!block) continue;
    if (parent) {
      // ветка субагента (--forward-subagent-text): text/thinking наружу как subagent.message
      if (!state.openSubagents.has(parent)) {
        state.openSubagents.add(parent);
        out.push({ type: 'subagent', phase: 'start', parentToolUseId: parent });
      }
      if (block.type === 'text' || block.type === 'thinking') {
        out.push({ type: 'subagent', phase: 'message', parentToolUseId: parent, kind: block.type });
      }
      continue;
    }
    let b: ContentBlock = block;
    if (block.type === 'thinking') {
      const text = block.thinking || state.streamThinking;
      state.streamThinking = '';
      const sig = (raw as { signature?: unknown }).signature;
      if (text && typeof sig === 'string' && sig) out.push({ type: 'thinking', signature: sig, text });
      if (text !== block.thinking) b = { type: 'thinking', thinking: text };
    }
    out.push({ type: 'assistant', messageId: msg.message.id, block: b });
  }
  return out;
}

function mapUser(msg: Extract<SdkMsg, { type: 'user' }>, state: ClaudeMapState): HarnessEvent[] {
  const parent = msg.parent_tool_use_id ?? null;
  if (parent) {
    // ответ субагента наружу не отдаём в P0 — только закрытие ветки
    return closeSubagent(extractToolResult(msg.message?.content), state);
  }
  if (state.awaitSummary) {
    const text = userContentText(msg.message?.content);
    const summary = text !== null ? cleanCompactSummary(text) : null;
    if (summary !== null) {
      state.awaitSummary = false;
      return [{ type: 'compact', phase: 'summary', summary }];
    }
  }
  const tr = extractToolResult(msg.message?.content);
  if (tr) {
    const out = closeSubagent(tr, state);
    // поток SDK отдаёт структурированный результат как tool_use_result (snake_case);
    // toolUseResult — написание транскрипта; без обоих — сырой content блока tool_result
    const structured = msg.tool_use_result ?? msg.toolUseResult;
    const result = structured !== undefined ? structured : tr.content;
    out.push({ type: 'tool.result', toolUseId: tr.toolUseId, isError: tr.isError, ...(result !== undefined ? { result } : {}) });
    return out;
  }
  return []; // обычное user-сообщение (эхо) в P0 не транслируем
}

/** Результат инструмента родителя закрывает ветку субагента, открытую этим вызовом. */
function closeSubagent(tr: ToolResultInfo | null, state: ClaudeMapState): HarnessEvent[] {
  if (!tr || !state.openSubagents.has(tr.toolUseId)) return [];
  state.openSubagents.delete(tr.toolUseId);
  return [{ type: 'subagent', phase: 'stop', parentToolUseId: tr.toolUseId }];
}

function mapStreamEvent(msg: Extract<SdkMsg, { type: 'stream_event' }>, state: ClaudeMapState): HarnessEvent[] {
  // партиалы субагента: в протоколе у stream.delta нет родителя — иначе текст субагента
  // печатается «призраком» основной ленты
  if (msg.parent_tool_use_id) return [];
  const ev = msg.event;
  if (ev.type === 'content_block_start' && ev.content_block?.type === 'thinking') { state.streamThinking = ''; return []; }
  // начался вызов инструмента: имя — сразу, пока модель пишет его вход (длинный Write — минуты тишины в ленте)
  if (ev.type === 'content_block_start' && ev.content_block?.type === 'tool_use') {
    const name = (ev.content_block as { name?: unknown }).name;
    return typeof name === 'string' && name ? [{ type: 'delta', kind: 'tool_input', delta: '', tool: name }] : [];
  }
  if (ev.type !== 'content_block_delta' || !ev.delta) return [];
  const d = ev.delta;
  if (d.type === 'text_delta' && d.text !== undefined) return [{ type: 'delta', kind: 'text', delta: d.text }];
  if (d.type === 'thinking_delta' && d.thinking !== undefined) {
    state.streamThinking += d.thinking;
    return [{ type: 'delta', kind: 'thinking', delta: d.thinking }];
  }
  if (d.type === 'input_json_delta' && d.partial_json !== undefined) return [{ type: 'delta', kind: 'tool_input', delta: d.partial_json }];
  return [];
}

function mapResult(msg: Extract<SdkMsg, { type: 'result' }>, state: ClaudeMapState): HarnessEvent[] {
  const out: HarnessEvent[] = [];
  // закрываем оставшиеся ветки субагентов (ход закончился)
  for (const parent of state.openSubagents) out.push({ type: 'subagent', phase: 'stop', parentToolUseId: parent });
  state.openSubagents.clear();
  // ход кончился посреди сжатия (прервали) — закрыть строку «сжимаю»
  if (state.compacting) { state.compacting = false; out.push({ type: 'compact', phase: 'failed' }); }
  state.awaitSummary = false;
  const u = msg.usage ?? {};
  // настоящий SDK: modelUsage с camelCase-ключами; model_usage/snake_case — терпимость к старому формату
  const mu = msg.modelUsage ?? msg.model_usage;
  out.push({
    type: 'turn.end',
    status: msg.is_error === true ? 'failed' : 'completed',
    subtype: msg.subtype,
    ...(msg.result !== undefined ? { result: msg.result } : {}),
    ...(msg.api_error_status !== undefined ? { apiErrorStatus: msg.api_error_status } : {}),
    ...(msg.total_cost_usd !== undefined ? { costUsd: msg.total_cost_usd } : {}),
    ...(msg.usage ? { usage: {
      inputTokens: u['input_tokens'] ?? 0,
      outputTokens: u['output_tokens'] ?? 0,
      ...(u['cache_read_input_tokens'] !== undefined ? { cacheReadTokens: u['cache_read_input_tokens'] } : {}),
      ...(u['cache_creation_input_tokens'] !== undefined ? { cacheCreationTokens: u['cache_creation_input_tokens'] } : {}),
    } } : {}),
    ...(mu ? { modelUsage: Object.fromEntries(
      Object.entries(mu).map(([m, v]) => {
        const cost = v['costUSD'] ?? v['cost_usd'];
        return [m, {
          inputTokens: v['inputTokens'] ?? v['input_tokens'] ?? 0,
          outputTokens: v['outputTokens'] ?? v['output_tokens'] ?? 0,
          ...(cost !== undefined ? { costUsd: cost } : {}),
        }];
      }),
    ) } : {}),
    ...(msg.num_turns !== undefined ? { numTurns: msg.num_turns } : {}),
    ...(msg.duration_ms !== undefined ? { durationMs: msg.duration_ms } : {}),
    ...(msg.permission_denials !== undefined ? { permissionDenials: Array.isArray(msg.permission_denials) ? msg.permission_denials.length : msg.permission_denials } : {}),
  });
  return out;
}

// ─── нормализация блоков ───────────────────────────────────────────────────

function normalizeBlock(raw: unknown): ContentBlock | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const b = raw as Record<string, unknown>;
  if (b['type'] === 'text' && typeof b['text'] === 'string') return { type: 'text', text: b['text'] };
  if (b['type'] === 'thinking' && typeof b['thinking'] === 'string') return { type: 'thinking', thinking: b['thinking'] };
  if (b['type'] === 'tool_use' && typeof b['id'] === 'string' && typeof b['name'] === 'string') {
    return { type: 'tool_use', id: b['id'], name: b['name'], input: b['input'] };
  }
  return null;
}

interface ToolResultInfo { toolUseId: string; isError?: boolean; content?: unknown }

function extractToolResult(content: unknown): ToolResultInfo | null {
  if (!Array.isArray(content)) return null;
  for (const raw of content) {
    if (typeof raw !== 'object' || raw === null) continue;
    const b = raw as Record<string, unknown>;
    if (b['type'] === 'tool_result' && typeof b['tool_use_id'] === 'string') {
      return {
        toolUseId: b['tool_use_id'],
        isError: b['is_error'] === true ? true : undefined,
        ...(b['content'] !== undefined ? { content: b['content'] } : {}),
      };
    }
  }
  return null;
}
