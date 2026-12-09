// H2.2: первая сессия Gemini через ACP — всё аддитивно (PROTOCOL_VERSION не тронут): режимы агента в паспорте,
// новый кадр контекста session.usage, причина остановки хода в turn.result. Старый клиент переживает новые поля
// (неизвестные ключи zod отбрасывает), новое значение harness — только в новых полях. Новый файл: frames.harness.spec.ts
// и frames.spec.ts не правятся.
import { describe, expect, it } from 'vitest';
import { EventSchema, KNOWN_EVENT_TYPES, PROTOCOL_VERSION, KNOWN_CMD_TYPES, parseFrame, eventSessionUsage } from './frames.js';

const ts = 1794200000000;
const sid = '4265f11d-e860-47ad-9b54-306e22e68390';
const init = { v: PROTOCOL_VERSION, ts, seq: 1, sessionId: sid, type: 'event:session.init', tools: [], mcpServers: [], model: 'gemini-2.5-pro', permissionMode: 'default', harness: 'gemini', claudeSessionId: '3f1c9f6a-1b2e-4c3d-9e8a-7b6c5d4e3f21' };
const modes = [{ id: 'default', name: 'Default' }, { id: 'auto_edit', name: 'Auto Edit' }, { id: 'yolo', name: 'Yolo' }, { id: 'plan', name: 'Plan' }];

describe('event:session.init с режимами ACP', () => {
  it('modes — [{id, name}] из availableModes: с именем и без; без поля — как раньше у Claude', () => {
    const r = EventSchema.parse({ ...init, modes });
    expect(r.type === 'event:session.init' && r.modes).toEqual(modes);
    const bare = EventSchema.safeParse({ ...init, modes: [{ id: 'plan' }] });
    expect(bare.success && bare.data.type === 'event:session.init' && bare.data.modes).toEqual([{ id: 'plan' }]);
    const none = EventSchema.parse(init);
    expect(none.type === 'event:session.init' && none.modes).toBeUndefined();
    // Gemini-сессия: harness есть, provider не пишется
    expect(none).not.toHaveProperty('provider');
  });

  it('невалидные режимы отбрасывают кадр: без id, пустой id, имя не строкой', () => {
    expect(EventSchema.safeParse({ ...init, modes: [{ name: 'Default' }] }).success).toBe(false);
    expect(EventSchema.safeParse({ ...init, modes: [{ id: '' }] }).success).toBe(false);
    expect(EventSchema.safeParse({ ...init, modes: [{ id: 'yolo', name: 7 }] }).success).toBe(false);
    expect(EventSchema.safeParse({ ...init, modes: 'yolo' }).success).toBe(false);
  });
});

describe('event:session.usage — контекст по данным харнеса', () => {
  it('used, size, costUsd — все необязательные, неотрицательные; size — положительный; без полей — валиден', () => {
    const r = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage', used: 1200, size: 1_048_576, costUsd: 0.0021 });
    expect(r).toEqual({ ...eventSessionUsage.parse({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage', used: 1200, size: 1_048_576, costUsd: 0.0021 }) });
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage' }).success).toBe(true);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage', used: -1 }).success).toBe(false);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage', size: 0 }).success).toBe(false);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage', costUsd: -0.5 }).success).toBe(false);
    // клиент распознаёт тип (не «неизвестный тип от сервера новее»)
    expect(KNOWN_EVENT_TYPES).toContain('event:session.usage');
    const p = parseFrame({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage', used: 5 });
    expect(p.ok && 'frame' in p && 'type' in p.frame && p.frame.type === 'event:session.usage').toBe(true);
  });

  it('незнакомые поля кадра не роняют разбор (старый клиент с новым supervisor)', () => {
    const r = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.usage', used: 5, futureField: { a: 1 } });
    expect(r).not.toHaveProperty('futureField');
  });
});

describe('event:turn.result с причиной остановки', () => {
  it('stopReason — строка: у упавшего хода ACP есть, у успешного и остановленного нет; пустая — не проходит', () => {
    const base = { v: PROTOCOL_VERSION, ts, seq: 3, sessionId: sid, type: 'event:turn.result', subtype: 'failed', isError: true, result: 'ход остановлен: агент упёрся в лимит запросов за ход (max_turn_requests)' };
    const r = EventSchema.parse({ ...base, stopReason: 'max_turn_requests' });
    expect(r.type === 'event:turn.result' && r.stopReason).toBe('max_turn_requests');
    for (const stopReason of ['max_tokens', 'refusal', 'cancelled', 'что-то-новое']) {
      expect(EventSchema.safeParse({ ...base, stopReason }).success, stopReason).toBe(true);
    }
    expect(EventSchema.safeParse({ ...base, stopReason: '' }).success).toBe(false);
    const ok = EventSchema.parse({ ...base, subtype: 'success', isError: undefined });
    expect(ok).not.toHaveProperty('stopReason');
  });
});

describe('Gemini-сессия в сводке и командах', () => {
  it('sessionSummary с harness gemini и claudeSessionId проходит; с provider gemini — нет: enum старого клиента строгий', () => {
    const session = { id: sid, name: 'gemini: обзор папки', state: 'idle' as const, harness: 'gemini', claudeSessionId: '3f1c9f6a-1b2e-4c3d-9e8a-7b6c5d4e3f21' };
    const ok = EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:session.created', session });
    expect(ok.success).toBe(true);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:session.created', session: { ...session, provider: 'gemini' } }).success).toBe(false);
    // новые команды стори не добавляет: команда с harness gemini — известная
    expect(KNOWN_CMD_TYPES).toContain('cmd:session.new');
    const c = parseFrame({ v: PROTOCOL_VERSION, ts, id: 'n', type: 'cmd:session.new', harness: 'gemini' });
    expect(c.ok && 'frame' in c && 'type' in c.frame && c.frame.type === 'cmd:session.new' && c.frame.harness).toBe('gemini');
  });
});
