// Проектор ленты (спецификация §5): сворачивает поток событий сессии (кадры v1, как их даёт движок) в
// неизменяемые элементы с версиями — одна модель для всех харнесов. Окно не пересобирает ленту: пришёл upsert
// новее — заменился один элемент.
//
// Детерминизм (инвариант 9): одна история журнала — те же id и версии. id элемента назначается при рождении
// блока: печать рождает элемент своей первой дельтой (id = b<seq дельты>), блок без печати — своим событием.
// Дельт в журнале нет, поэтому запись журнала несёт iv (id и версия) и при перезагрузке проектор берёт id
// из подсказки — так после рестарта хаба элементы те же.
import {
  FEED_PREVIEW_MAX_BYTES, FEED_TEXT_MAX,
  type Event, type FeedItem, type FeedItemOf, type FeedPartial, type DeltaPart, type DeltaKind,
} from '@perimeter/protocol';
import { editOf } from './hunks.js';

export interface ItemRef { id: string; v: number }

/** Что событие сделало с лентой и кому оно нужно на проводе (§4.2). */
export interface Effect {
  /** элемент рождён или изменён: upsert подписчикам, id и версия — в журнал */
  item?: FeedItem;
  /** сигнал: нужно всем клиентам сессии, даже неподписанным */
  signal: boolean;
  /** только подписчикам (api.retry, сжатие контекста) */
  subscribers?: boolean;
  /** полные полезные нагрузки — для cmd:feed.item (в журнале их нет): текст блока, ввод и результат инструмента */
  full?: { text?: string; input?: unknown; result?: unknown };
}

const NONE: Effect = { signal: false };
const SIGNAL: Effect = { signal: true };

const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8');
const clip = (s: string): { text: string; truncated?: true } => (s.length > FEED_TEXT_MAX ? { text: s.slice(0, FEED_TEXT_MAX), truncated: true } : { text: s });

/** Превью JSON на проводе: длинные строки обрезаны, тяжёлое — пометка (целиком — cmd:feed.item). */
function preview(v: unknown, depth = 0): unknown {
  if (depth > 16) return v;
  if (typeof v === 'string') return v.length > FEED_TEXT_MAX ? v.slice(0, FEED_TEXT_MAX) : v;
  if (Array.isArray(v)) return v.map((x) => preview(x, depth + 1));
  if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, preview(x, depth + 1)]));
  return v;
}
/** Превью для провода: длинные строки обрезаны, тяжелее лимита — пометка (целиком — cmd:feed.item). */
export function clipPreview(v: unknown): { value: unknown; cut: boolean } {
  return previewOrOmit(v);
}

function previewOrOmit(v: unknown): { value: unknown; cut: boolean } {
  const p = preview(v);
  return bytes(p) <= FEED_PREVIEW_MAX_BYTES ? { value: p, cut: false } : { value: { omitted: true, bytes: bytes(v) }, cut: true };
}

type ToolKind = NonNullable<FeedItemOf<'tool'>['data']['kind']>;

/** Категория вызова — та же, что у карточки разрешения (§5.1). */
export function toolKind(name: string): ToolKind | undefined {
  if (name.startsWith('mcp__')) return 'mcp';
  if (/^(AskUserQuestion|ask_user_question|question)$/i.test(name)) return 'question';
  if (/^(Task|Agent|delegate|spawn_agent|subagent)$/i.test(name)) return 'delegate';
  // shell — Codex (commandExecution), run_shell_command — Gemini; прочие имена чужих агентов попадут общим «tool»
  if (/^(Bash|BashOutput|KillShell|PowerShell|Shell|shell|execute_command|run_shell_command|shell_command|terminal|local_shell)$/i.test(name)) return 'command';
  if (/^(Edit|MultiEdit|Write|NotebookEdit|apply_patch|str_replace_based_edit_tool|create_file|edit_file|write_file|replace_in_file|replace)$/i.test(name)) return 'file_change';
  if (/^(WebFetch|WebSearch|web_fetch|web_search|fetch|search)$/i.test(name)) return 'network';
  return undefined;
}

/** Человекочитаемое: команда или путь файла; нет — имя инструмента. */
export function cardTitle(name: string, input: unknown): string {
  const i = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  // правка Codex apply_patch: путь — в первом изменении (changes[].path)
  const change = Array.isArray(i['changes']) ? (i['changes'][0] as Record<string, unknown> | undefined) : undefined;
  const raw = typeof i['command'] === 'string' ? i['command']
    : typeof i['file_path'] === 'string' ? i['file_path']
    : typeof i['path'] === 'string' ? i['path']
    : typeof change?.['path'] === 'string' ? change['path'] : undefined;
  if (raw === undefined || raw === '') return name.slice(0, 400);
  const first = (raw.split('\n')[0] ?? raw).trim();
  return first.length > 120 ? `${first.slice(0, 120)}…` : first;
}
const titleOf = (name: string, input: unknown): string | undefined => {
  const i = typeof input === 'object' && input !== null ? (input as Record<string, unknown>) : {};
  const change = Array.isArray(i['changes']) ? (i['changes'][0] as Record<string, unknown> | undefined) : undefined;
  return typeof i['command'] === 'string' || typeof i['file_path'] === 'string' || typeof i['path'] === 'string' || typeof change?.['path'] === 'string' ? cardTitle(name, input) : undefined;
};

/**
 * Печать: блок, который пишется прямо сейчас. В потоке v1 у дельты нет id блока, а готовые блоки приходят
 * после конца сообщения — поэтому печати стоят в очереди по виду, и дописанный блок берёт первую свою.
 */
/** Печать бывает только текста, размышления и ввода вызова; живой вывод команды — дельты готового элемента. */
type PrintKind = Exclude<DeltaKind, 'output'>;
interface Printing { kind: PrintKind; itemId: string; text: string; truncated: boolean; tool?: string }
interface Call { itemId: string; ts: number }

/** Кадры, которые нужны всем и так (состояние, очередь, карточки, итог хода, ошибки, общие). */
export function isSignal(e: Pick<Event, 'type'>): boolean {
  switch (e.type) {
    case 'event:message.assistant':
    case 'event:message.user':
    case 'event:stream.delta':
    case 'event:subagent.start':
    case 'event:subagent.message':
    case 'event:subagent.stop':
    case 'event:api.retry':
    case 'event:context.compact':
      return false;
    case 'event:term.output':
    case 'event:term.exit':
    case 'event:rb.frame':
    case 'event:rb.state':
    case 'event:rb.exit':
      return false; // панели: вне потока ленты
    default:
      return true;
  }
}

export class Projector {
  private readonly items = new Map<string, FeedItem>();
  /** id по порядку рождения */
  private readonly order: string[] = [];
  private readonly printings = new Map<PrintKind, Printing[]>();
  private current: Printing | null = null;
  private readonly calls = new Map<string, Call>();
  private readonly subagents = new Map<string, string>();
  private readonly requestTools = new Map<string, string>();
  private compact: string | null = null;

  /** Элементы ленты по порядку рождения. */
  list(): FeedItem[] {
    return this.order.flatMap((id) => { const it = this.items.get(id); return it ? [it] : []; });
  }
  get(id: string): FeedItem | undefined { return this.items.get(id); }

  /** Текущая печать: блок, который ещё не стал элементом. */
  partial(): FeedPartial | null {
    const p = this.current;
    return p ? { itemId: p.itemId, kind: p.kind, text: p.text, truncated: p.truncated } : null;
  }

  /**
   * Дельта печати. Первая дельта нового вида (после другой печати) рождает элемент: его id поедет в parts,
   * дописанный блок придёт с тем же id. tool — имя инструмента в первом input_json вызова.
   */
  delta(seq: number, kind: PrintKind, text: string, tool?: string): DeltaPart {
    if (!this.current || this.current.kind !== kind) {
      this.current = { kind, itemId: `b${seq}`, text: '', truncated: false };
      const q = this.printings.get(kind) ?? [];
      q.push(this.current);
      this.printings.set(kind, q);
    }
    const p = this.current;
    if (tool && !p.tool) p.tool = tool;
    if (!p.truncated) {
      p.text += text;
      if (p.text.length > FEED_TEXT_MAX) { p.text = p.text.slice(0, FEED_TEXT_MAX); p.truncated = true; }
    }
    return { itemId: p.itemId, kind, delta: text, ...(tool ? { tool } : {}) };
  }

  /** Реплика человека — элемент и запись журнала с одним id. */
  user(ref: ItemRef, seq: number, ts: number, text: string, o: { images?: number; internal?: boolean; status?: 'queued' | 'sent' | 'dropped' } = {}): Effect {
    return this.put({ id: ref.id, v: ref.v, seq, ts, kind: 'user', data: { ...clip(text), ...(o.images !== undefined ? { images: o.images } : {}), status: o.status ?? 'queued', ...(o.internal ? { internal: true } : {}) } }, {});
  }

  /** Реплика взята агентом или снята из очереди — новая версия того же элемента. */
  userStatus(ref: ItemRef, seq: number, status: 'sent' | 'dropped'): Effect {
    const cur = this.items.get(ref.id);
    if (!cur || cur.kind !== 'user') return NONE;
    return this.put({ ...cur, v: ref.v, seq, data: { ...cur.data, status } }, {});
  }

  /** Событие потока (уже с seq): что родилось или изменилось и кому кадр нужен. hint — id и версия из журнала. */
  apply(e: Event, hint?: ItemRef): Effect {
    switch (e.type) {
      case 'event:message.assistant': return this.block(e, hint);
      case 'event:message.user': return this.toolResult(e, hint);
      case 'event:turn.result':
        this.printings.clear();
        this.current = null;
        return this.put({ id: hint?.id ?? `b${e.seq}`, v: hint?.v ?? 1, seq: e.seq, ts: e.ts, kind: 'turn', data: {
          ...(e.subtype !== 'success' ? { subtype: e.subtype } : {}),
          interrupted: e.interrupted === true, isError: e.isError === true,
          ...(e.totalCostUsd !== undefined ? { costUsd: e.totalCostUsd } : {}),
          // токены хода (вход · кэш · выход): сумма по сессии в окне — из итогов, и после подгрузки истории из журнала
          ...(e.usage !== undefined ? { usage: e.usage } : {}),
          ...(e.numTurns !== undefined ? { numTurns: e.numTurns } : {}),
          ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
          ...(e.isError && e.result ? { error: clip(e.result).text } : {}),
        } }, { signal: true });
      case 'event:permission.request':
        this.requestTools.set(e.requestId, e.toolName);
        return SIGNAL;
      case 'event:permission.result': {
        const toolName = this.requestTools.get(e.requestId);
        this.requestTools.delete(e.requestId);
        // reason — строкой (clip даёт {text, truncated?}: до Э3-6 в элемент попадал объект, и элемент не проходил схему)
        return this.put({ id: hint?.id ?? `b${e.seq}`, v: hint?.v ?? 1, seq: e.seq, ts: e.ts, kind: 'permission', data: { behavior: e.behavior, ...(toolName ? { toolName } : {}), ...(e.reason ? { reason: clip(e.reason).text } : {}) } }, { signal: true });
      }
      case 'event:subagent.start':
        this.subagents.set(e.parentToolUseId, hint?.id ?? `b${e.seq}`);
        return this.put({ id: hint?.id ?? `b${e.seq}`, v: 1, seq: e.seq, ts: e.ts, kind: 'subagent', data: { phase: 'start', parent: e.parentToolUseId, ...(e.agentType ? { agentType: e.agentType } : {}) } }, {});
      case 'event:subagent.stop': {
        const id = this.subagents.get(e.parentToolUseId);
        const cur = id ? this.items.get(id) : undefined;
        if (!id || !cur || cur.kind !== 'subagent') return NONE;
        this.subagents.delete(e.parentToolUseId);
        return this.put({ ...cur, v: hint?.v ?? cur.v + 1, seq: e.seq, ts: e.ts, data: { ...cur.data, phase: 'stop' } }, {});
      }
      case 'event:error':
        return this.put({ id: hint?.id ?? `b${e.seq}`, v: 1, seq: e.seq, ts: e.ts, kind: 'error', data: { code: e.code, text: clip(e.message).text } }, { signal: true });
      case 'event:session.init':
        return this.put({ id: hint?.id ?? `b${e.seq}`, v: 1, seq: e.seq, ts: e.ts, kind: 'notice', data: { text: clip(`сессия готова · ${e.model} · инструментов ${e.tools.length}`).text } }, { signal: true });
      case 'event:context.compact': {
        if (e.phase === 'start') { this.compact = null; return { signal: false, subscribers: true }; }
        if (e.phase === 'summary') {
          const id = this.compact;
          const cur = id ? this.items.get(id) : undefined;
          if (!id || !cur || cur.kind !== 'compact' || e.summary === undefined) return { signal: false, subscribers: true };
          return this.put({ ...cur, v: hint?.v ?? cur.v + 1, seq: e.seq, ts: e.ts, data: { ...cur.data, summary: clip(e.summary!).text } }, { subscribers: true });
        }
        const id = hint?.id ?? `b${e.seq}`;
        this.compact = id;
        return this.put({ id, v: 1, seq: e.seq, ts: e.ts, kind: 'compact', data: {
          phase: e.phase, ...(e.trigger ? { trigger: e.trigger } : {}), ...(e.preTokens !== undefined ? { preTokens: e.preTokens } : {}),
          ...(e.postTokens !== undefined ? { postTokens: e.postTokens } : {}), ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
          ...(e.error ? { error: clip(e.error).text } : {}), truncated: false,
        } }, { subscribers: true });
      }
      case 'event:api.retry':
        return { signal: false, subscribers: true };
      default:
        return isSignal(e) ? SIGNAL : NONE;
    }
  }

  private put(item: FeedItem, o: { signal?: boolean; subscribers?: boolean; full?: Effect['full'] }): Effect {
    if (!this.items.has(item.id)) this.order.push(item.id);
    this.items.set(item.id, item);
    return { item, signal: o.signal === true, ...(o.subscribers ? { subscribers: true } : {}), ...(o.full ? { full: o.full } : {}) };
  }

  /** Первая ожидающая печать своего вида — ей принадлежит id; взяли — текущая печать снимается, если это она. */
  private takePrinting(kind: PrintKind): Printing | undefined {
    const q = this.printings.get(kind);
    const p = q?.shift();
    if (p === this.current) this.current = null;
    return p;
  }

  private block(e: Extract<Event, { type: 'event:message.assistant' }>, hint?: ItemRef): Effect {
    const b = e.block;
    if (b.type === 'text' || b.type === 'thinking') {
      const kind: PrintKind = b.type === 'text' ? 'text' : 'thinking';
      const open = this.takePrinting(kind);
      const id = hint?.id ?? open?.itemId ?? `b${e.seq}`;
      if (b.type === 'text' && b.text === '') return NONE;
      const whole = b.type === 'text' ? b.text : b.thinking;
      const data = clip(whole);
      return this.put({ id, v: hint?.v ?? 1, seq: e.seq, ts: e.ts, kind: b.type, data }, { full: data.truncated ? { text: whole } : undefined });
    }
    const open = this.takePrinting('input_json');
    const id = hint?.id ?? open?.itemId ?? `b${e.seq}`;
    this.calls.set(b.id, { itemId: id, ts: e.ts });
    const input = previewOrOmit(b.input);
    const edit = editOf(b.name, b.input);
    const kind = toolKind(b.name);
    const title = titleOf(b.name, b.input);
    return this.put({ id, v: hint?.v ?? 1, seq: e.seq, ts: e.ts, kind: 'tool', data: {
      callId: b.id, tool: b.name, ...(kind ? { kind } : {}),
      ...(title !== undefined ? { title } : {}),
      status: 'running', input: input.value,
      ...(edit ? { edit } : {}),
      ...(input.cut || edit?.truncated ? { full: [...(input.cut ? ['input' as const] : []), ...(edit?.truncated ? ['diff' as const] : [])] } : {}),
    } }, { full: { input: b.input } });
  }


  /** Результат инструмента приклеивает вторую версию вызова: статус, превью результата, сколько шёл. */
  private toolResult(e: Extract<Event, { type: 'event:message.user' }>, hint?: ItemRef): Effect {
    if (!e.toolUseId) return NONE;
    const call = this.calls.get(e.toolUseId);
    const cur = call ? this.items.get(call.itemId) : undefined;
    if (!call || !cur || cur.kind !== 'tool') return NONE;
    this.calls.delete(e.toolUseId);
    const result = previewOrOmit(e.result);
    const before = cur.data.full ?? [];
    const full = [...new Set([...before, ...(result.cut ? ['result' as const] : [])])];
    return this.put({ ...cur, v: hint?.v ?? cur.v + 1, seq: e.seq, ts: e.ts, data: {
      ...cur.data, status: e.isError ? 'error' : 'done', result: result.value,
      durationMs: Math.max(0, e.ts - call.ts), ...(full.length ? { full } : {}),
    } }, { full: { result: e.result } });
  }
}
