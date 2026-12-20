// Маппинг уведомлений ACP → нейтральные события харнеса (стори H2.2). Имена методов и полей — research/acp-recon.md:
// агент шлёт `session/update {sessionId, update {sessionUpdate, …}}`. Здесь первая сессия: текст и размышления чанками,
// вызовы инструментов (tool_call → карточка сразу, content.diff — в неё; tool_call_update → результат), план, контекст и
// ответ session/prompt (stopReason). Разрешения (H2.4), режимы и модель (H2.3), очередь и возобновление (H2.5), сжатие и
// вопросы — в следующих сторях; их обновления пока только закрывают открытое сообщение.
//
// Чего в ACP нет и как выходим:
// - конца сообщения: чанки копятся, а итоговый блок assistant (он нужен журналу ленты — лента уже напечатала дельты)
//   рождается на первой границе — другое обновление или ответ session/prompt;
// - имени инструмента: в tool_call только toolCallId, title, kind, status, content, rawInput, rawOutput (схема ACP).
//   Имя — первым словом title, если оно похоже на идентификатор (поддельный пишет «write_file src/app.ts»), иначе по
//   kind именами Gemini (harness.md §10). Что шлёт в title настоящая Gemini — R2.

import type { HarnessEvent } from '@perimeter/engine';
import type { AcpPromptBlock } from './client.js';

export type AcpParams = Record<string, unknown>;

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const obj = (v: unknown): AcpParams | undefined => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as AcpParams) : undefined);

/** Имена инструментов Gemini по kind ACP (run_shell_command, read_file, write_file, grep_search, web_fetch); прочие kinds — своим именем. */
const KIND_NAMES: Record<string, string> = {
  execute: 'run_shell_command', edit: 'write_file', read: 'read_file', search: 'grep_search', fetch: 'web_fetch',
};
const IDENT = /^[a-z][a-z0-9_]*$/;

/** Имя инструмента вызова: своё поле name (в схеме нет — но агент может прислать) → первое слово title → kind. */
export function toolNameOf(u: AcpParams): string {
  const own = str(u['name']);
  if (own) return own;
  const first = (str(u['title']) ?? '').split(/[\s:]+/)[0] ?? '';
  if (IDENT.test(first)) return first;
  const kind = str(u['kind']);
  return (kind !== undefined && KIND_NAMES[kind]) || kind || str(u['title']) || 'tool';
}

/** Вход вызова: rawInput; content.diff ({path, oldText, newText}) — сразу в карточку, полем diff. */
export function toolInputOf(u: AcpParams): unknown {
  const raw = u['rawInput'];
  const base = obj(raw) ?? (raw !== undefined && raw !== null ? { input: raw } : {});
  const c = obj(u['content']);
  if (!c || c['type'] !== 'diff') return base;
  const diff = {
    ...(str(c['path']) !== undefined ? { path: c['path'] } : {}),
    ...(c['oldText'] === undefined ? {} : { oldText: c['oldText'] }),
    ...(c['newText'] === undefined ? {} : { newText: c['newText'] }),
  };
  return 'diff' in base ? base : { ...base, diff };
}

/** Результат вызова — только завершённого (completed | failed): rawOutput и isError; в работе и в ожидании — ничего. */
export function toolResultOf(u: AcpParams): Extract<HarnessEvent, { type: 'tool.result' }> | null {
  const id = str(u['toolCallId']);
  const status = str(u['status']);
  if (!id || (status !== 'completed' && status !== 'failed')) return null;
  const out = u['rawOutput'];
  return { type: 'tool.result', toolUseId: id, ...(out !== undefined && out !== null ? { result: out } : {}), ...(status === 'failed' ? { isError: true } : {}) };
}

/** План ACP: entries [{content, priority, status}] — статусы те же слова (pending | in_progress | completed). */
export function planOf(u: AcpParams): HarnessEvent | null {
  if (!Array.isArray(u['entries'])) return null;
  return {
    type: 'plan',
    steps: u['entries'].map((e) => {
      const o = obj(e) ?? {};
      const st = str(o['status']);
      return { step: str(o['content']) ?? '', status: st === 'in_progress' || st === 'completed' ? st : 'pending' };
    }),
  };
}

/** usage_update {used, size, cost {amount, currency} | null} → usage {used, size, costUsd}; cost — накопленный за сессию (схема ACP). */
export function usageOf(u: AcpParams): HarnessEvent | null {
  const used = num(u['used']);
  const size = num(u['size']);
  const amount = num(obj(u['cost'])?.['amount']);
  if (used === undefined && size === undefined && amount === undefined) return null;
  return { type: 'usage', ...(used !== undefined ? { used } : {}), ...(size !== undefined ? { size } : {}), ...(amount !== undefined ? { costUsd: amount } : {}) };
}

/** Тексты причин остановки (stopReason ACP); незнакомая причина — как есть. */
const STOP_TEXT: Record<string, string> = {
  max_tokens: 'агент упёрся в лимит токенов ответа',
  max_turn_requests: 'агент упёрся в лимит запросов за ход',
  refusal: 'агент отказался продолжать',
};

/**
 * Ответ session/prompt → turn.end: end_turn → ход завершён; cancelled → «остановлено»; иначе — ход с ошибкой,
 * код и stopReason — причина агента. costUsd — стоимость хода (рантайм считает из накопленной), durationMs — сколько шёл.
 */
export function turnEndOf(stopReason: string | undefined, extra: { costUsd?: number; durationMs?: number } = {}): HarnessEvent {
  const tail = { ...(extra.costUsd !== undefined ? { costUsd: extra.costUsd } : {}), ...(extra.durationMs !== undefined ? { durationMs: extra.durationMs } : {}) };
  if (stopReason === 'end_turn') return { type: 'turn.end', status: 'completed', ...tail };
  if (stopReason === 'cancelled') return { type: 'turn.end', status: 'interrupted', ...tail };
  const message = stopReason !== undefined
    ? `ход остановлен: ${STOP_TEXT[stopReason] ?? stopReason} (${stopReason})`
    : 'ход остановлен: агент не назвал причину';
  return { type: 'turn.end', status: 'failed', error: { message, ...(stopReason !== undefined ? { code: stopReason } : {}) }, result: message, ...(stopReason !== undefined ? { stopReason } : {}), ...tail };
}

/** Режимы из session/new и session/load: modes {availableModes [{id, name}], currentModeId} → event:session.init.modes. */
export function acpModes(modes: unknown): Array<{ id: string; name?: string }> | undefined {
  const list = obj(modes)?.['availableModes'];
  if (!Array.isArray(list)) return undefined;
  const out: Array<{ id: string; name?: string }> = [];
  for (const m of list) {
    const o = obj(m);
    const id = str(o?.['id']);
    if (!id) continue;
    const name = str(o?.['name']);
    out.push({ id, ...(name !== undefined ? { name } : {}) });
  }
  return out.length > 0 ? out : undefined;
}

/** Ответ session/new / session/load: {sessionId?, modes {availableModes, currentModeId}, models {availableModels, currentModelId}} (расширение Gemini — gemini-cli-recon.md §3). */
export function acpSessionOptions(r: unknown): { modes?: Array<{ id: string; name?: string }>; modeId?: string; model?: string } {
  const o = obj(r) ?? {};
  const modes = acpModes(o['modes']);
  const modeId = str(obj(o['modes'])?.['currentModeId']);
  const model = str(obj(o['models'])?.['currentModelId']);
  return { ...(modes !== undefined ? { modes } : {}), ...(modeId !== undefined ? { modeId } : {}), ...(model !== undefined ? { model } : {}) };
}

/**
 * Реплика человека → prompt ACP: текст и картинки блоками — text {text}, image {data, mimeType} (data-URL разбирается,
 * чистый base64 — png; принимает ли настоящая Gemini — R2: у агента это спрашивает promptCapabilities.image).
 */
export function acpInput(text: string, images?: string[]): AcpPromptBlock[] {
  const out: AcpPromptBlock[] = [];
  if (text) out.push({ type: 'text', text });
  for (const img of images ?? []) {
    if (!img || img.replace(/^data:[^,]*,/, '').trim() === '') continue;
    const m = /^data:([^;,]+)?;base64,(.*)$/s.exec(img);
    out.push(m ? { type: 'image', data: m[2]!, mimeType: m[1] || 'image/png' } : { type: 'image', data: img, mimeType: 'image/png' });
  }
  return out.length > 0 ? out : [{ type: 'text', text: '' }];
}

/** Текст чанка: content {type: 'text', text}; не текст и не строка — пусто. */
function chunkText(v: unknown): string {
  const c = obj(v);
  return c && (c['type'] === undefined || c['type'] === 'text') ? str(c['text']) ?? '' : '';
}

/**
 * Поток обновлений одной сессии → события. Помнит открытое сообщение (текст, размышления) и закрывает его итоговым
 * блоком assistant на границе; id блоков — счётчиком, у чанков ACP своего id нет. Помнит и вызовы без итога: когда ход
 * обрывается (cancel, лимит), агент не всегда присылает последний tool_call_update — карточку закрываем сами.
 */
export class AcpStreamMapper {
  private text = '';
  private thought = '';
  private n = 0;
  /** toolCallId вызовов, начатых и ещё не завершённых (completed | failed) */
  private readonly open = new Set<string>();

  /** Одно update из session/update. */
  push(u: AcpParams): HarnessEvent[] {
    switch (str(u['sessionUpdate'])) {
      case 'agent_message_chunk': {
        const t = chunkText(u['content']);
        const before = this.flushThought();
        this.text += t;
        return t ? [...before, { type: 'delta', kind: 'text', delta: t }] : before;
      }
      case 'agent_thought_chunk': {
        const t = chunkText(u['content']);
        const before = this.flushText();
        this.thought += t;
        return t ? [...before, { type: 'delta', kind: 'thinking', delta: t }] : before;
      }
      case 'tool_call': {
        const before = this.flush();
        const id = str(u['toolCallId']);
        if (!id) return before;
        const name = toolNameOf(u);
        // «выполняет…» в строке активности и карточка вызова сразу — не дожидаясь результата
        const out: HarnessEvent[] = [...before, { type: 'delta', kind: 'tool_input', delta: '', tool: name }];
        out.push({ type: 'assistant', messageId: id, block: { type: 'tool_use', id, name, input: toolInputOf(u) } });
        this.open.add(id);
        const done = toolResultOf(u); // агент может прислать готовый вызов одним обновлением
        if (done) { this.open.delete(id); out.push(done); }
        return out;
      }
      case 'tool_call_update': {
        const before = this.flush();
        const done = toolResultOf(u);
        if (done) this.open.delete(done.toolUseId);
        return done ? [...before, done] : before;
      }
      case 'plan': {
        const plan = planOf(u);
        return plan ? [...this.flush(), plan] : this.flush();
      }
      case 'usage_update': {
        const usage = usageOf(u);
        return usage ? [...this.flush(), usage] : this.flush();
      }
      default:
        // текущий режим, команды, сведения о сессии, сжатие, субагенты (H2.3–H2.9): пока — только граница
        return this.flush();
    }
  }

  /** Закрыть открытое сообщение (конец хода, смерть процесса): текст — блоком text, размышления — thinking; пустое не показывается. */
  flush(): HarnessEvent[] {
    return [...this.flushText(), ...this.flushThought()];
  }

  /** Вызовы в работе, у которых агент не прислал итога. */
  openTools(): string[] { return [...this.open]; }

  /**
   * Закрыть их, когда ход оборвался: отмена — «прервано» (результат в форме Bash: {stdout, stderr, interrupted}, не
   * ошибка), иная причина — ошибкой с её текстом. Пусто, когда открытых вызовов нет.
   */
  closeOpenTools(stopped?: string): HarnessEvent[] {
    const out: HarnessEvent[] = [];
    for (const toolUseId of this.openTools()) {
      this.open.delete(toolUseId);
      out.push(stopped !== undefined
        ? { type: 'tool.result', toolUseId, result: { message: stopped }, isError: true }
        : { type: 'tool.result', toolUseId, result: { stdout: '', stderr: '', interrupted: true } });
    }
    return out;
  }

  private flushText(): HarnessEvent[] {
    const text = this.text;
    this.text = '';
    if (!text.trim()) return []; // пустое или из одних пробелов — не показываем (как пустое thinking у Claude)
    return [{ type: 'assistant', messageId: `acp_${++this.n}`, block: { type: 'text', text } }];
  }

  private flushThought(): HarnessEvent[] {
    const text = this.thought;
    this.thought = '';
    if (!text.trim()) return [];
    return [{ type: 'assistant', messageId: `acp_${++this.n}`, block: { type: 'thinking', thinking: text } }];
  }
}
