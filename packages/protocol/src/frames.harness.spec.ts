// H0.3: способности харнесов с сервера — hello.harnesses и поле harness. Всё аддитивно: старый клиент переживает
// новые поля, новые значения едут только в новых полях (enum провайдера не трогаем).
import { describe, expect, it } from 'vitest';
import { EventSchema, PROTOCOL_VERSION, KNOWN_CMD_TYPES, CmdSchema, parseFrame, harnessInfoSchema } from './frames.js';

const ts = 1794200000000;
const sid = '4265f11d-e860-47ad-9b54-306e22e68390';
const session = { id: sid, name: 'сессия', state: 'idle' as const };

const claude = { id: 'claude', name: 'Claude Code', version: '2.1.337', installed: true, detail: 'Agent SDK 0.1.0', caps: { topology: 'process-per-session' as const, queue: 'cli' as const, permissions: 'cards' as const, cost: true } };
const codex = { id: 'codex', name: 'Codex', installed: false, caps: { queue: 'steer' as const } };

describe('harnesses в hello', () => {
  it('hello с harnesses и без разбирается; отсутствие поля — пусто у клиента (старый supervisor)', () => {
    const withH = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 5 }, sessions: [session], harnesses: [claude, codex] });
    expect(withH.type === 'event:hello' && withH.harnesses?.map((h) => [h.id, h.installed])).toEqual([['claude', true], ['codex', false]]);
    const noH = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 5 }, sessions: [session] });
    expect(noH.type === 'event:hello' && noH.harnesses).toBeUndefined();
  });

  it('неизвестные ключи способностей отбрасываются, отсутствующие — не выдумываются (клиент возьмёт из таблицы)', () => {
    const r = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 5 }, sessions: [], harnesses: [
      { ...claude, caps: { queue: 'cli', permissions: 'cards', teleport: true, modesV2: { deep: true } } },
    ] });
    const caps = r.type === 'event:hello' ? r.harnesses?.[0]?.caps : null;
    expect(caps).toEqual({ queue: 'cli', permissions: 'cards' });
    expect(caps).not.toHaveProperty('teleport');
    expect(caps).not.toHaveProperty('cost');
  });

  it('каждое поле способностей необязательное: даже пустые caps — валидны', () => {
    expect(harnessInfoSchema.safeParse({ id: 'gemini', name: 'Gemini CLI', installed: false, caps: {} }).success).toBe(true);
    expect(harnessInfoSchema.safeParse({ id: 'gemini', name: 'Gemini CLI', caps: {} }).success).toBe(false); // installed обязателен
    expect(harnessInfoSchema.safeParse({ id: '', name: 'x', installed: true, caps: {} }).success).toBe(false);
  });

  it('sessionSummary с harness проходит (gemini — новое значение только здесь), с provider gemini — отвергается: enum старого клиента строгий', () => {
    const ok = EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 5 }, sessions: [{ ...session, harness: 'gemini' }, { ...session, id: '716a6187-e2e9-46b0-a2bf-8c584856423b', harness: 'acp:opencode' }] });
    expect(ok.success).toBe(true);
    expect(ok.success && ok.data.type === 'event:hello' && ok.data.sessions.map((s) => s.harness)).toEqual(['gemini', 'acp:opencode']);
    const bad = EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 5 }, sessions: [{ ...session, provider: 'gemini' }] });
    expect(bad.success).toBe(false);
    // обе alongside: provider — как раньше, harness — новое
    const both = EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 5 }, sessions: [{ ...session, provider: 'codex', harness: 'codex' }] });
    expect(both.success).toBe(true);
  });

  it('event:session.init с harness и без; cmd:session.new с harness; cmd:harness.probe — известная команда с необязательным harness', () => {
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 1, sessionId: sid, type: 'event:session.init', tools: [], mcpServers: [], model: 'm', permissionMode: 'auto', harness: 'codex' }).success).toBe(true);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 1, sessionId: sid, type: 'event:session.init', tools: [], mcpServers: [], model: 'm', permissionMode: 'auto' }).success).toBe(true);
    expect(CmdSchema.safeParse({ v: PROTOCOL_VERSION, ts, id: 'n', type: 'cmd:session.new', harness: 'codex' }).success).toBe(true);
    expect(CmdSchema.safeParse({ v: PROTOCOL_VERSION, ts, id: 'n', type: 'cmd:session.new', harness: '' }).success).toBe(false);
    expect(KNOWN_CMD_TYPES).toContain('cmd:harness.probe');
    const probe = parseFrame({ v: PROTOCOL_VERSION, ts, id: 'p', type: 'cmd:harness.probe', harness: 'claude' });
    expect(probe.ok && 'frame' in probe && 'type' in probe.frame && probe.frame.type === 'cmd:harness.probe').toBe(true);
    expect(CmdSchema.safeParse({ v: PROTOCOL_VERSION, ts, id: 'p', type: 'cmd:harness.probe' }).success).toBe(true);
  });
});
