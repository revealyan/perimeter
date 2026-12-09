// Маппинг уведомлений `codex app-server` → нейтральные события харнеса (стори H1.2): чистые функции. Имена методов
// и полей — research/codex-recon.md; обёртка уведомлений {threadId, turnId, itemId} и codexErrorInfo строкой —
// предположение поддельного, сверить на настоящем бинарнике (R1). Здесь минимум первой нити: паспорт нити, текст,
// сводки размышлений, вызовы shell / apply_patch / MCP / webSearch / imageView и итог хода. Разрешения (H1.3), очередь
// и остановка (H1.4), токены, сжатие, план, диф и живой вывод (H1.6), дети (H1.10) — в следующих сторях: их
// уведомления пока либо не маппятся, либо идут событием, которое движок знает, но кадром пока не отдаёт.

import type { ContentBlock } from '@perimeter/protocol';
import type { HarnessEvent } from '../types.js';

export type NoteParams = Record<string, unknown>;
/** Элемент нити (ThreadItem) — размеченное объединение по полю type; у каждого есть id (codex-recon.md §5). */
export type ThreadItem = NoteParams & { type: string };

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : undefined);
const obj = (v: unknown): NoteParams | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as NoteParams) : undefined);
const itemOf = (v: unknown): ThreadItem | undefined => {
  const o = obj(v);
  return o && typeof o['type'] === 'string' ? (o as ThreadItem) : undefined;
};

/** Служебные поля элемента: в общий вызов инструмента не идут. */
const ITEM_META = new Set(['type', 'id', 'startedAtMs', 'completedAtMs']);

/** Сообщение агента и размышления — не инструменты; всё остальное (и незнакомое) — вызов. */
export function isToolItem(item: ThreadItem): boolean {
  return item['type'] !== 'agentMessage' && item['type'] !== 'reasoning' && item['type'] !== 'userMessage';
}

/** Имя инструмента: команда — shell, правка — apply_patch, MCP — как у Claude (mcp__<server>__<tool>); webSearch, imageView и незнакомый элемент — именем типа. */
export function toolNameOf(item: ThreadItem): string {
  switch (item['type']) {
    case 'commandExecution': return 'shell';
    case 'fileChange': return 'apply_patch';
    case 'mcpToolCall': return `mcp__${str(item['server']) ?? ''}__${str(item['tool']) ?? ''}`;
    default: return item['type'];
  }
}

/** Вход вызова: у команды — command и cwd, у правки — изменения, у MCP — arguments; у остальных — элемент без служебных полей. */
export function toolInputOf(item: ThreadItem): unknown {
  switch (item['type']) {
    case 'commandExecution':
      return { command: str(item['command']) ?? '', ...(str(item['cwd']) !== undefined ? { cwd: item['cwd'] } : {}) };
    case 'fileChange':
      return { changes: Array.isArray(item['changes']) ? item['changes'] : [] };
    case 'mcpToolCall': {
      const args = item['arguments'];
      return args === undefined ? {} : (obj(args) ?? { arguments: args });
    }
    default:
      return Object.fromEntries(Object.entries(item).filter(([k]) => !ITEM_META.has(k)));
  }
}

/** Результат вызова: у команды — вывод, код и время; у правки и остальных — статус; у MCP — результат или ошибка. */
export function toolResultOf(item: ThreadItem): { result: unknown; isError?: true } {
  const status = str(item['status']);
  const failed = status === 'failed' || status === 'declined';
  switch (item['type']) {
    case 'commandExecution': {
      const exit = num(item['exitCode']);
      return {
        result: { output: str(item['aggregatedOutput']) ?? '', exitCode: exit ?? null, durationMs: num(item['durationMs']) ?? null },
        ...(failed || (exit !== undefined && exit !== 0) ? { isError: true as const } : {}),
      };
    }
    case 'mcpToolCall': {
      // error: null — ошибки не было (так Codex и пишет)
      const error = item['error'] !== undefined && item['error'] !== null ? item['error'] : undefined;
      return {
        result: error !== undefined ? error : item['result'] !== undefined && item['result'] !== null ? item['result'] : { status: status ?? null },
        ...(failed || error !== undefined ? { isError: true as const } : {}),
      };
    }
    default:
      return { result: { status: status ?? null }, ...(failed ? { isError: true as const } : {}) };
  }
}

/** Элемент → карточка вызова (event:message.assistant с tool_use); без id элемент не свяжешь с результатом. */
export function toolUseOf(item: ThreadItem): ContentBlock | null {
  const id = str(item['id']);
  return id ? { type: 'tool_use', id, name: toolNameOf(item), input: toolInputOf(item) } : null;
}

/**
 * Уведомление сервера → события. Пусто — уведомление пока не мапится (thread/*, запросы сервера, error).
 * Вызов инструмента рождается на item/completed — сразу с результатом: до этого окно видит только строку
 * активности «выполняет shell…» (item/started). Стори так и задаёт; прерванный посреди элемента ход карточки не даст.
 */
export function mapCodexNotification(method: string, params: unknown): HarnessEvent[] {
  const p = obj(params) ?? {};
  switch (method) {
    case 'item/agentMessage/delta': return textDelta(p['delta'], 'text');
    case 'item/reasoning/summaryTextDelta': return textDelta(p['delta'], 'thinking');
    case 'item/started': {
      const item = itemOf(p['item']);
      if (!item || !isToolItem(item)) return [];
      return [{ type: 'delta', kind: 'tool_input', delta: '', tool: toolNameOf(item) }];
    }
    case 'item/completed':
      return mapItemCompleted(itemOf(p['item']));
    case 'turn/started':
      return [{ type: 'turn.start', ...(turnIdOf(p) !== undefined ? { turnId: turnIdOf(p) } : {}) }];
    case 'turn/completed': {
      const turn = obj(p['turn']) ?? {};
      const status = str(turn['status']);
      const message = str(obj(turn['error'])?.['message']);
      const code = errorCodeOf(obj(turn['error'])?.['codexErrorInfo']);
      return [{
        type: 'turn.end',
        // completed → итог хода; interrupted → «остановлено»; failed → итог с ошибкой (движок ставит interrupted/isError)
        status: status === 'interrupted' || status === 'failed' ? status : 'completed',
        ...(message !== undefined ? { error: { message, ...(code !== undefined ? { code } : {}) }, result: message } : {}),
      }];
    }
    case 'turn/plan/updated':
      return [{ type: 'plan', steps: (Array.isArray(p['plan']) ? p['plan'] : []).map((s) => {
        const step = obj(s) ?? {};
        const st = step['status'];
        // Codex: pending | inProgress | completed
        return { step: str(step['step']) ?? '', status: st === 'inProgress' ? 'in_progress' : st === 'completed' ? 'completed' : 'pending' };
      }) }];
    case 'turn/diff/updated': {
      const diff = str(p['diff']);
      return diff !== undefined ? [{ type: 'diff', diff }] : [];
    }
    case 'thread/tokenUsage/updated': {
      const usage = obj(p['tokenUsage']);
      const used = num(obj(usage?.['total'])?.['totalTokens']);
      const size = num(usage?.['model_context_window']);
      return [{ type: 'usage', ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}) }];
    }
    case 'item/commandExecution/outputDelta': {
      const id = str(p['itemId']);
      const chunk = str(p['delta']);
      return id !== undefined && chunk !== undefined ? [{ type: 'tool.output', toolUseId: id, chunk }] : [];
    }
    default:
      return [];
  }
}

function textDelta(v: unknown, kind: 'text' | 'thinking'): HarnessEvent[] {
  const delta = str(v);
  return delta ? [{ type: 'delta', kind, delta }] : [];
}

/** id хода: уведомления несут turnId, а turn/started и turn/completed — весь turn. */
function turnIdOf(p: NoteParams): string | undefined {
  return str(p['turnId']) ?? str(obj(p['turn'])?.['id']);
}

/** Код ошибки хода: у поддельного codexErrorInfo — строка (UsageLimitExceeded), в настоящем может быть объект с одним ключом. */
function errorCodeOf(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  const o = obj(v);
  return o ? Object.keys(o)[0] : undefined;
}

function mapItemCompleted(item: ThreadItem | undefined): HarnessEvent[] {
  if (!item) return [];
  const id = str(item['id']) ?? '';
  switch (item['type']) {
    case 'agentMessage': {
      const text = str(item['text']);
      // дельты уже напечатали этот текст в ленте: итоговый блок его закрывает (и попадает в журнал ленты)
      return text ? [{ type: 'assistant', messageId: id, block: { type: 'text', text } }] : [];
    }
    case 'reasoning': {
      const text = (Array.isArray(item['summary']) ? item['summary'] : []).map((s) => str(s) ?? '').filter(Boolean).join('\n\n');
      // пустое (скрытое) — не показываем, как у Claude
      return text ? [{ type: 'assistant', messageId: id, block: { type: 'thinking', thinking: text } }] : [];
    }
    default: {
      const block = toolUseOf(item);
      if (!block) return [];
      const r = toolResultOf(item);
      return [
        { type: 'assistant', messageId: id, block },
        { type: 'tool.result', toolUseId: id, result: r.result, ...(r.isError ? { isError: true } : {}) },
      ];
    }
  }
}

export type CodexInputItem = { type: 'text'; text: string } | { type: 'image'; url: string };

/**
 * Реплика человека → input хода: текст и картинки элементами `image {url}` — data-URL как есть (принимает ли
 * настоящий бинарник — R1: нет — писать во временный файл и слать localImage {path}), чистый base64 — png.
 */
export function codexInput(text: string, images?: string[]): CodexInputItem[] {
  const out: CodexInputItem[] = [];
  if (text) out.push({ type: 'text', text });
  for (const img of images ?? []) {
    if (!img || img.replace(/^data:[^,]*,/, '').trim() === '') continue;
    out.push({ type: 'image', url: img.startsWith('data:') ? img : `data:image/png;base64,${img}` });
  }
  return out.length > 0 ? out : [{ type: 'text', text: '' }];
}
