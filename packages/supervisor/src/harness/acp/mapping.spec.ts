// Таблица маппинга ACP (стори H2.2): каждое обновление session/update → события харнеса. Формы обновлений —
// research/acp-recon.md и поддельный scripts/fake-acp-agent.mjs. Кадры из событий собирает движок — сверяем связку
// «обновление → кадр» через SessionEngine (новый файл: harness/acp/client.spec.ts не правится).
import { describe, expect, it } from 'vitest';
import { EventSchema, PROTOCOL_VERSION, type Event } from '@perimeter/protocol';
import type { HarnessEvent, HarnessRuntime, HarnessSession } from '../types.js';
import { SessionEngine } from '../../session/engine.js';
import { acpInput, acpModes, acpSessionOptions, AcpStreamMapper, toolInputOf, toolNameOf, toolResultOf, turnEndOf } from './mapping.js';

type Params = Record<string, unknown>;
const chunk = (sessionUpdate: string, text: unknown, extra: Params = {}): Params => ({ sessionUpdate, content: { type: 'text', text }, ...extra });
/** Поддельный, обзор: tool_call → tool_call_update для run_shell_command и write_file (с дифом). */
const DIFF = { type: 'diff', path: 'src/app.ts', oldText: 'export function greet(name: string) {\n  return `Привет, ${name}`;\n}\n', newText: 'export function greet(name: string) {\n  return `Привет, ${name}!`;\n}\n' };
const SHELL_CALL = { sessionUpdate: 'tool_call', toolCallId: 'tc_1', title: 'Shell: ls -la', kind: 'execute', status: 'in_progress', locations: [], rawOutput: null, rawInput: { command: 'ls -la' }, content: null };
const SHELL_DONE = { sessionUpdate: 'tool_call_update', toolCallId: 'tc_1', status: 'completed', rawOutput: { output: 'total 24', exitCode: 0 }, isError: false };
const WRITE_CALL = { sessionUpdate: 'tool_call', toolCallId: 'tc_2', title: 'write_file src/app.ts', kind: 'edit', status: 'in_progress', locations: [], rawOutput: null, rawInput: { file_path: 'src/app.ts', content: DIFF.newText }, content: DIFF };
const WRITE_DONE = { sessionUpdate: 'tool_call_update', toolCallId: 'tc_2', status: 'completed', rawOutput: { written: true }, isError: false };
const all = (m: AcpStreamMapper, ...updates: Params[]) => updates.flatMap((u) => m.push(u));

describe('дельты и границы сообщений', () => {
  it('agent_message_chunk → дельта текста; agent_thought_chunk → дельта размышлений; пустое и не-строка — не событие', () => {
    const m = new AcpStreamMapper();
    expect(m.push(chunk('agent_message_chunk', 'Приве'))).toEqual([{ type: 'delta', kind: 'text', delta: 'Приве' }]);
    // размышление после текста — граница: текст закрывается блоком
    expect(m.push(chunk('agent_thought_chunk', 'Дума'))).toEqual([{ type: 'assistant', messageId: 'acp_1', block: { type: 'text', text: 'Приве' } }, { type: 'delta', kind: 'thinking', delta: 'Дума' }]);
    expect(m.push(chunk('agent_message_chunk', ''))).toEqual([{ type: 'assistant', messageId: 'acp_2', block: { type: 'thinking', thinking: 'Дума' } }]);
    expect(m.push(chunk('agent_message_chunk', 42))).toEqual([]);
    expect(m.push(chunk('agent_thought_chunk', undefined))).toEqual([]);
  });

  it('конец сообщения — итоговый блок assistant (для журнала): перед инструментом, планом, контекстом, незнакомым обновлением и в flush()', () => {
    const cases: Params[] = [
      SHELL_CALL,
      { sessionUpdate: 'plan', entries: [] },
      { sessionUpdate: 'usage_update', used: 1, size: 2, cost: null },
      { sessionUpdate: 'current_mode_update', currentModeId: 'yolo' },
    ];
    for (const u of cases) {
      const m = new AcpStreamMapper();
      m.push(chunk('agent_thought_chunk', 'Мыслю'));
      // размышление закрылось, когда начался текст
      expect(m.push(chunk('agent_message_chunk', 'Текст'))).toEqual([{ type: 'assistant', messageId: 'acp_1', block: { type: 'thinking', thinking: 'Мыслю' } }, { type: 'delta', kind: 'text', delta: 'Текст' }]);
      const out = m.push(u);
      expect(out[0], String(u['sessionUpdate'])).toEqual({ type: 'assistant', messageId: 'acp_2', block: { type: 'text', text: 'Текст' } });
      expect(m.flush(), 'после границы открыто ничего').toEqual([]);
    }
    const m = new AcpStreamMapper();
    m.push(chunk('agent_message_chunk', 'Часть 1. '));
    m.push(chunk('agent_message_chunk', 'Часть 2.'));
    expect(m.flush()).toEqual([{ type: 'assistant', messageId: 'acp_1', block: { type: 'text', text: 'Часть 1. Часть 2.' } }]);
    expect(m.flush()).toEqual([]); // уже закрыто
    // пустой (или из одних пробелов) текст и размышления блоком не становятся — как пустое thinking у Claude
    const e = new AcpStreamMapper();
    e.push(chunk('agent_message_chunk', '  '));
    e.push(chunk('agent_thought_chunk', ''));
    expect(e.flush()).toEqual([]);
    expect(e.push(chunk('agent_message_chunk', 'x'))).toEqual([{ type: 'delta', kind: 'text', delta: 'x' }]); // пустышки id не заняли
    expect(e.flush()).toEqual([{ type: 'assistant', messageId: 'acp_1', block: { type: 'text', text: 'x' } }]);
  });

  it('content не текста (картинка в чанке) — не дельта и не граница: открытое сообщение продолжается', () => {
    const m = new AcpStreamMapper();
    m.push(chunk('agent_message_chunk', 'До'));
    expect(m.push({ sessionUpdate: 'agent_message_chunk', content: { type: 'image', data: 'AA==', mimeType: 'image/png' } })).toEqual([]);
    expect(m.flush()).toEqual([{ type: 'assistant', messageId: 'acp_1', block: { type: 'text', text: 'До' } }]);
  });
});

describe('tool_call и tool_call_update', () => {
  it('tool_call → «выполняет…» и карточка вызова сразу (id, name, rawInput); tool_call_update completed → результат', () => {
    const m = new AcpStreamMapper();
    expect(m.push(SHELL_CALL)).toEqual([
      { type: 'delta', kind: 'tool_input', delta: '', tool: 'run_shell_command' },
      { type: 'assistant', messageId: 'tc_1', block: { type: 'tool_use', id: 'tc_1', name: 'run_shell_command', input: { command: 'ls -la' } } },
    ]);
    expect(m.push(SHELL_DONE)).toEqual([{ type: 'tool.result', toolUseId: 'tc_1', result: { output: 'total 24', exitCode: 0 } }]);
  });

  it('content.diff — сразу в карточку: вход {file_path, content, diff {path, oldText, newText}}', () => {
    expect(toolInputOf(WRITE_CALL)).toEqual({ file_path: 'src/app.ts', content: DIFF.newText, diff: { path: DIFF.path, oldText: DIFF.oldText, newText: DIFF.newText } });
    const m = new AcpStreamMapper();
    const out = m.push(WRITE_CALL);
    expect(out[0]).toEqual({ type: 'delta', kind: 'tool_input', delta: '', tool: 'write_file' });
    expect(out[1]).toMatchObject({ type: 'assistant', messageId: 'tc_2', block: { type: 'tool_use', name: 'write_file' } });
    expect((out[1] as { block: { input: Params } }).block.input['diff']).toEqual({ path: DIFF.path, oldText: DIFF.oldText, newText: DIFF.newText });
    // новый файл: oldText null (в схеме — None для новых файлов) — как есть; rawInput не объект — под именем input;
    // без rawInput — только диф; content другого вида — вход без изменений
    expect(toolInputOf({ rawInput: { file_path: 'n.ts' }, content: { type: 'diff', path: 'n.ts', oldText: null, newText: 'x' } })).toEqual({ file_path: 'n.ts', diff: { path: 'n.ts', oldText: null, newText: 'x' } });
    expect(toolInputOf({ rawInput: 'команда', content: { type: 'content', content: 'вывод' } })).toEqual({ input: 'команда' });
    expect(toolInputOf({ content: { type: 'diff', path: 'p', newText: 'b' } })).toEqual({ diff: { path: 'p', newText: 'b' } });
  });

  it('tool_call_update failed → результат с isError; в работе и в ожидании — ничего; без toolCallId — ничего', () => {
    expect(toolResultOf({ sessionUpdate: 'tool_call_update', toolCallId: 'tc_9', status: 'failed', rawOutput: { output: 'boom', exitCode: 1 }, isError: true }))
      .toEqual({ type: 'tool.result', toolUseId: 'tc_9', result: { output: 'boom', exitCode: 1 }, isError: true });
    expect(toolResultOf({ toolCallId: 'tc_9', status: 'in_progress', content: { type: 'content', content: 'строка' } })).toBeNull();
    expect(toolResultOf({ toolCallId: 'tc_9', status: 'pending' })).toBeNull();
    expect(toolResultOf({ status: 'completed' })).toBeNull();
    expect(toolResultOf({ toolCallId: 'tc_9', status: 'completed', rawOutput: null })).toEqual({ type: 'tool.result', toolUseId: 'tc_9' });
    const m = new AcpStreamMapper();
    expect(m.push({ sessionUpdate: 'tool_call_update', toolCallId: 'tc_9', status: 'in_progress' })).toEqual([]);
  });

  it('вызов без итога (ход оборвался): closeOpenTools — «прервано» формой Bash, не ошибка; с причиной — ошибкой; завершённые не трогает', () => {
    const m = new AcpStreamMapper();
    m.push(chunk('agent_message_chunk', 'Запускаю сборку.'));
    expect(m.push({ sessionUpdate: 'tool_call', toolCallId: 'tc_7', title: 'Shell: npm run build', kind: 'execute', status: 'in_progress', rawInput: { command: 'npm run build' }, content: null }).length).toBe(3); // блок текста, «выполняет…», карточка
    expect(m.openTools()).toEqual(['tc_7']);
    expect(m.closeOpenTools('ход остановлен: агент упёрся в лимит запросов за ход (max_turn_requests)')).toEqual([
      { type: 'tool.result', toolUseId: 'tc_7', result: { message: 'ход остановлен: агент упёрся в лимит запросов за ход (max_turn_requests)' }, isError: true },
    ]);
    expect(m.openTools()).toEqual([]);
    const k = new AcpStreamMapper();
    k.push(SHELL_CALL);
    k.push(WRITE_CALL);
    k.push(SHELL_DONE);
    expect(k.openTools()).toEqual(['tc_2']);
    expect(k.closeOpenTools()).toEqual([{ type: 'tool.result', toolUseId: 'tc_2', result: { stdout: '', stderr: '', interrupted: true } }]);
    expect(k.closeOpenTools()).toEqual([]);
    expect(new AcpStreamMapper().closeOpenTools()).toEqual([]);
  });

  it('агент прислал готовый вызов одним обновлением — карточка и результат вместе; без toolCallId — только граница', () => {
    const m = new AcpStreamMapper();
    expect(all(m, chunk('agent_message_chunk', 'Смотрю.'), { ...SHELL_CALL, status: 'completed', rawOutput: { output: 'ok' } })).toEqual([
      { type: 'delta', kind: 'text', delta: 'Смотрю.' },
      { type: 'assistant', messageId: 'acp_1', block: { type: 'text', text: 'Смотрю.' } },
      { type: 'delta', kind: 'tool_input', delta: '', tool: 'run_shell_command' },
      { type: 'assistant', messageId: 'tc_1', block: { type: 'tool_use', id: 'tc_1', name: 'run_shell_command', input: { command: 'ls -la' } } },
      { type: 'tool.result', toolUseId: 'tc_1', result: { output: 'ok' } },
    ]);
    expect(m.push({ sessionUpdate: 'tool_call', title: 'без id' })).toEqual([]);
  });

  it('имя инструмента: своё поле name → первое слово title, если идентификатор → kind именами Gemini → kind или title', () => {
    expect(toolNameOf({ name: 'my_tool', title: 'Что-то' })).toBe('my_tool');
    expect(toolNameOf(WRITE_CALL)).toBe('write_file');
    expect(toolNameOf({ toolCallId: 'x', title: 'ask_user', kind: 'other' })).toBe('ask_user');
    expect(toolNameOf(SHELL_CALL)).toBe('run_shell_command');
    expect(toolNameOf({ title: 'Shell', kind: 'edit' })).toBe('write_file');
    expect(toolNameOf({ title: 'Read File', kind: 'read' })).toBe('read_file');
    expect(toolNameOf({ title: 'Поиск', kind: 'search' })).toBe('grep_search');
    expect(toolNameOf({ title: 'Страница', kind: 'fetch' })).toBe('web_fetch');
    expect(toolNameOf({ title: 'Подзадача', kind: 'think' })).toBe('think');
    expect(toolNameOf({ title: 'Странное', kind: 'weird' })).toBe('weird');
    expect(toolNameOf({ title: 'Просто название' })).toBe('Просто название');
    expect(toolNameOf({})).toBe('tool');
  });
});

describe('план, контекст, итог', () => {
  it('plan → plan: entries {content, status} → steps; незнакомый статус — pending; без entries — ничего', () => {
    const m = new AcpStreamMapper();
    expect(m.push({ sessionUpdate: 'plan', entries: [
      { content: 'Найти компоненты', priority: 'medium', status: 'completed' },
      { content: 'Проверить снимок', priority: 'high', status: 'in_progress' },
      { content: 'Пересобрать', priority: 'medium', status: 'pending' },
      { content: 'Хвост', priority: 'low', status: 'someday' },
    ] })).toEqual([{ type: 'plan', steps: [
      { step: 'Найти компоненты', status: 'completed' }, { step: 'Проверить снимок', status: 'in_progress' }, { step: 'Пересобрать', status: 'pending' }, { step: 'Хвост', status: 'pending' },
    ] }]);
    expect(m.push({ sessionUpdate: 'plan' })).toEqual([]);
  });

  it('usage_update {used, size, cost} → usage {used, size, costUsd}; cost null — без стоимости; нечего прочитать — ничего', () => {
    const m = new AcpStreamMapper();
    expect(m.push({ sessionUpdate: 'usage_update', used: 1200, size: 1_048_576, cost: { amount: 0.0021, currency: 'USD' } })).toEqual([{ type: 'usage', used: 1200, size: 1_048_576, costUsd: 0.0021 }]);
    expect(m.push({ sessionUpdate: 'usage_update', used: 12_000, size: 1_048_576, cost: null })).toEqual([{ type: 'usage', used: 12_000, size: 1_048_576 }]);
    expect(m.push({ sessionUpdate: 'usage_update', used: 'много', cost: 'ноль' })).toEqual([]);
  });

  it('ответ session/prompt → turn.end: end_turn — ход завершён; cancelled — «остановлено»; иначе — ход с ошибкой и stopReason', () => {
    expect(turnEndOf('end_turn', { costUsd: 0.0021, durationMs: 840 })).toEqual({ type: 'turn.end', status: 'completed', costUsd: 0.0021, durationMs: 840 });
    expect(turnEndOf('cancelled', { durationMs: 300 })).toEqual({ type: 'turn.end', status: 'interrupted', durationMs: 300 });
    for (const reason of ['max_tokens', 'max_turn_requests', 'refusal']) {
      expect(turnEndOf(reason)).toMatchObject({ type: 'turn.end', status: 'failed', stopReason: reason, error: { code: reason }, result: expect.stringContaining(reason) });
    }
    const limited = turnEndOf('max_turn_requests');
    expect(limited.type === 'turn.end' && limited.result).toBe('ход остановлен: агент упёрся в лимит запросов за ход (max_turn_requests)');
    expect(turnEndOf('quota_exceeded', { durationMs: 5 })).toEqual({
      type: 'turn.end', status: 'failed', stopReason: 'quota_exceeded', error: { message: 'ход остановлен: quota_exceeded (quota_exceeded)', code: 'quota_exceeded' }, result: 'ход остановлен: quota_exceeded (quota_exceeded)', durationMs: 5,
    });
    // агент не назвал причину: ход с ошибкой без кода и stopReason
    expect(turnEndOf(undefined)).toEqual({ type: 'turn.end', status: 'failed', error: { message: 'ход остановлен: агент не назвал причину' }, result: 'ход остановлен: агент не назвал причину' });
  });
});

describe('сессия и ввод', () => {
  it('modes из session/new и session/load: availableModes [{id, name}] → [{id, name}], currentModeId → режим; models → модель', () => {
    const r = { sessionId: 's', modes: { availableModes: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'Yolo' }, { name: 'без id' }, 'мусор'], currentModeId: 'yolo' }, models: { availableModels: [{ id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro' }], currentModelId: 'gemini-2.5-pro' } };
    expect(acpSessionOptions(r)).toEqual({ modes: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'Yolo' }], modeId: 'yolo', model: 'gemini-2.5-pro' });
    expect(acpModes(undefined)).toBeUndefined();
    expect(acpModes({ availableModes: [] })).toBeUndefined();
    expect(acpModes([{ id: 'a', name: 'A' }])).toBeUndefined(); // не объект {availableModes} — не выдумываем
    expect(acpModes({ availableModes: [{ id: 'a' }] })).toEqual([{ id: 'a' }]);
    expect(acpSessionOptions({})).toEqual({});
    expect(acpSessionOptions('мусор')).toEqual({});
  });

  it('текст; картинки — data-URL → image {data, mimeType}, чистый base64 → png; пустая картинка отброшена; пусто — пустой текст', () => {
    expect(acpInput('привет')).toEqual([{ type: 'text', text: 'привет' }]);
    expect(acpInput('смотри', ['data:image/jpeg;base64,/9j/AA==', 'AAECAw=='])).toEqual([
      { type: 'text', text: 'смотри' },
      { type: 'image', data: '/9j/AA==', mimeType: 'image/jpeg' },
      { type: 'image', data: 'AAECAw==', mimeType: 'image/png' },
    ]);
    expect(acpInput('', ['data:image/png;base64,'])).toEqual([{ type: 'text', text: '' }]);
    expect(acpInput('')).toEqual([{ type: 'text', text: '' }]);
  });
});

describe('сквозь движок: обновления → кадры протокола', () => {
  /** Движок на рантайме-заглушке: сессия отдаёт события и закрывается. */
  function runtimeOf(events: HarnessEvent[]): HarnessRuntime {
    return {
      open: async () => ({ events: (async function* () { for (const ev of events) yield ev; })(), send: () => undefined, interrupt: async () => undefined, respondPermission: () => false, close: async () => undefined }),
      release: async () => undefined,
    };
  }
  function engineEvents(events: HarnessEvent[]): Promise<Event[]> {
    const out: Event[] = [];
    const engine = new SessionEngine({
      runtime: runtimeOf(events), spawn: { profile: 'gemini', cwd: '/w', harness: 'gemini', model: 'gemini-2.5-flash' },
      onEvent: (d) => {
        const parsed = EventSchema.safeParse({ v: PROTOCOL_VERSION, ts: 1, sessionId: '11111111-1111-4111-8111-111111111111', seq: out.length + 1, ...d, ...(d.type === 'event:session.init' ? { harness: 'gemini' } : {}) });
        expect(parsed.success, JSON.stringify(parsed.error?.message)).toBe(true);
        out.push(parsed.data as Event);
      },
    });
    return engine.start().then(() => out);
  }

  it('обзор: паспорт с режимами, размышления, текст, run_shell_command и write_file с дифом, контекст, итог со стоимостью — кадры проходят схему', async () => {
    const m = new AcpStreamMapper();
    const events: HarnessEvent[] = [
      { type: 'ready', nativeId: 'acp-1', model: 'gemini-2.5-pro', modes: [{ id: 'default', name: 'Default' }] },
      { type: 'init', nativeId: 'acp-1', model: 'gemini-2.5-pro', permissionMode: 'default', tools: [], mcpServers: [], modes: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'Yolo' }] },
      ...m.push(chunk('agent_thought_chunk', 'Посмотрю, что в папке.')),
      ...m.push(chunk('agent_message_chunk', 'Смотрю.')),
      ...m.push(SHELL_CALL), ...m.push(SHELL_DONE),
      ...m.push(WRITE_CALL), ...m.push(WRITE_DONE),
      ...m.push(chunk('agent_message_chunk', 'Готово.')),
      ...m.push({ sessionUpdate: 'usage_update', used: 1200, size: 1_048_576, cost: { amount: 0.0021, currency: 'USD' } }),
      ...m.flush(),
      turnEndOf('end_turn', { costUsd: 0.0021, durationMs: 900 }),
    ];
    const out = await engineEvents(events);
    expect(out.map((f) => f.type)).toEqual([
      'event:session.init',
      'event:stream.delta', 'event:message.assistant',                                   // размышления: дельты и блок
      'event:stream.delta', 'event:message.assistant',                                   // «Смотрю.» — блок на границе с инструментом
      'event:stream.delta', 'event:message.assistant', 'event:message.user',             // run_shell_command: карточка и результат
      'event:stream.delta', 'event:message.assistant', 'event:message.user',             // write_file с дифом: карточка и результат
      'event:stream.delta', 'event:message.assistant',                                   // «Готово.» — блок на границе с контекстом
      'event:session.usage', 'event:turn.result',
      // источник закрылся следом (у Claude так уходит процесс): без dead и без stop это ошибка
      'event:error',
    ]);
    expect(out[0]).toMatchObject({ type: 'event:session.init', harness: 'gemini', claudeSessionId: 'acp-1', model: 'gemini-2.5-pro', permissionMode: 'default', modes: [{ id: 'default', name: 'Default' }, { id: 'yolo', name: 'Yolo' }] });
    expect(out[7]).toMatchObject({ type: 'event:message.user', toolUseId: 'tc_1', result: { output: 'total 24', exitCode: 0 } });
    expect(out[9]).toMatchObject({ type: 'event:message.assistant', block: { type: 'tool_use', name: 'write_file', input: { diff: { path: 'src/app.ts' } } } });
    expect(out[13]).toEqual({ type: 'event:session.usage', used: 1200, size: 1_048_576, costUsd: 0.0021, v: PROTOCOL_VERSION, ts: 1, sessionId: '11111111-1111-4111-8111-111111111111', seq: 14 });
    expect(out[14]).toMatchObject({ type: 'event:turn.result', subtype: 'success', totalCostUsd: 0.0021, durationMs: 900 });
  });

  it('остановленный и упавший ходы: interrupted — тихий «остановлено»; failed — итог с ошибкой и stopReason', async () => {
    const stopped = await engineEvents([{ type: 'init', nativeId: 'a', model: 'm', tools: [], mcpServers: [] }, turnEndOf('cancelled', { durationMs: 10 })]);
    expect(stopped[1]).toMatchObject({ type: 'event:turn.result', subtype: 'interrupted', interrupted: true });
    expect(stopped[1]).not.toHaveProperty('isError');
    const failed = await engineEvents([{ type: 'init', nativeId: 'a', model: 'm', tools: [], mcpServers: [] }, turnEndOf('max_turn_requests')]);
    expect(failed[1]).toMatchObject({ type: 'event:turn.result', subtype: 'failed', isError: true, stopReason: 'max_turn_requests', result: expect.stringContaining('max_turn_requests') });
  });
});
