// Инварианты протокола (docs/p0-design.md §5: п.5 — схема и прямая совместимость)
import { describe, expect, it } from 'vitest';
import {
  CmdSchema, EventSchema, HELLO_FEATURES, HOOK_EVENTS_DEFAULT, HOOKS_FEATURE, HOOK_SECRET_RE, IDLE_CHOICES, KNOWN_CMD_TYPES, KNOWN_EVENT_TYPES, SERVER_SETTINGS_FEATURE, WATCH_FEATURE,
  PROTOCOL_VERSION, githubHookSchema, githubHookWithSecretSchema, helloAckSchema, helloFeatures, idleTimeoutLabel, isCmd, isEvent, makeAck, makeErr, parseFrame, sanitizeLastSeq, serverSettingsSchema,
} from './frames.js';

const ts = 1794200000000;
const sid = '4265f11d-e860-47ad-9b54-306e22e68390';

const cmdSamples = [
  { v: PROTOCOL_VERSION, ts, id: 'c1', type: 'cmd:hello', lastSeq: { [sid]: 42 } },
  { v: PROTOCOL_VERSION, ts, id: 'c1p', type: 'cmd:ping' },
  { v: PROTOCOL_VERSION, ts, id: 'c2', type: 'cmd:session.list' },
  { v: PROTOCOL_VERSION, ts, id: 'c3', type: 'cmd:session.new', name: 'прогон', model: 'glm-5.3[1m]' },
  { v: PROTOCOL_VERSION, ts, id: 'c4', type: 'cmd:session.open', sessionId: sid },
  { v: PROTOCOL_VERSION, ts, id: 'c5', sessionId: sid, type: 'cmd:message.send', text: 'погнали' },
  { v: PROTOCOL_VERSION, ts, id: 'c6', type: 'cmd:permission.respond', requestId: 'p1', behavior: 'allow' },
  { v: PROTOCOL_VERSION, ts, id: 'c7', sessionId: sid, type: 'cmd:interrupt' },
  { v: PROTOCOL_VERSION, ts, id: 'c10', sessionId: sid, type: 'cmd:session.fork' },
  { v: PROTOCOL_VERSION, ts, id: 'c8', type: 'cmd:transcript.get', afterUuid: 'u-1' },
  { v: PROTOCOL_VERSION, ts, id: 'c8i', sessionId: sid, type: 'cmd:transcript.image', toolUseId: 'toolu_1' },
  { v: PROTOCOL_VERSION, ts, id: 'c9', sessionId: sid, type: 'cmd:session.stop' },
  { v: PROTOCOL_VERSION, ts, id: 'c9w', sessionId: sid, type: 'cmd:session.wake' },
  { v: PROTOCOL_VERSION, ts, id: 'k1', type: 'cmd:keys.list' },
  { v: PROTOCOL_VERSION, ts, id: 'k2', type: 'cmd:keys.create' },
  { v: PROTOCOL_VERSION, ts, id: 'k3', type: 'cmd:keys.check' },
  { v: PROTOCOL_VERSION, ts, id: 'm1', type: 'cmd:migrate.inventory' },
  { v: PROTOCOL_VERSION, ts, id: 'm2', type: 'cmd:migrate.export', selection: { accounts: ['zai'], mcp: [], projects: ['p'], sessions: 'active', thinking: true, browser: false, gitIdentity: false, secrets: true } },
  { v: PROTOCOL_VERSION, ts, id: 'm3', type: 'cmd:migrate.read', pkg: '11111111-1111-4111-8111-111111111111', offset: 0, length: 1048576 },
  { v: PROTOCOL_VERSION, ts, id: 'm4', type: 'cmd:migrate.upload', offset: 0, data: 'AAAA' },
  { v: PROTOCOL_VERSION, ts, id: 'm5', type: 'cmd:migrate.preview', pkg: '11111111-1111-4111-8111-111111111111' },
  { v: PROTOCOL_VERSION, ts, id: 'm6', type: 'cmd:migrate.import', pkg: '11111111-1111-4111-8111-111111111111', chosen: ['acc:zai'] },
  { v: PROTOCOL_VERSION, ts, id: 'm7', type: 'cmd:migrate.drop', pkg: '11111111-1111-4111-8111-111111111111' },
  { v: PROTOCOL_VERSION, ts, id: 'e1', type: 'cmd:env.probe' },
  { v: PROTOCOL_VERSION, ts, id: 's1', type: 'cmd:sessions.search', query: 'каштан', foreign: true },
  { v: PROTOCOL_VERSION, ts, id: 's2', type: 'cmd:sessions.adopt', account: 'zai', claudeSessionId: '11111111-1111-4111-8111-111111111111' },
  { v: PROTOCOL_VERSION, ts, id: 'ss1', type: 'cmd:server.settings' },
  { v: PROTOCOL_VERSION, ts, id: 'ss2', type: 'cmd:server.settings.set', idleTimeoutMs: 15 * 60_000 },
  { v: PROTOCOL_VERSION, ts, id: 'w1', sessionId: sid, type: 'cmd:watch.release', tag: 'v0.3.37' },
  { v: PROTOCOL_VERSION, ts, id: 'w2', sessionId: sid, type: 'cmd:watch.release', tag: 'v0.3.37', sha: 'a'.repeat(40) },
  { v: PROTOCOL_VERSION, ts, id: 'w3', type: 'cmd:watch.release.stop', tag: 'v0.3.37' },
  { v: PROTOCOL_VERSION, ts, id: 'w4', type: 'cmd:watch.list' },
] as const;

const eventSamples = [
  { v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 5 }, sessions: [{ id: sid, name: 'сессия', state: 'idle' }] },
  { v: PROTOCOL_VERSION, ts, seq: 1, sessionId: sid, type: 'event:session.state', state: 'working' },
  { v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:session.created', session: { id: sid, name: 'сабагент · прогон', state: 'creating', profile: 'zai', parentSessionId: sid, agentOf: 'delegate_to_agent' } },
  { v: PROTOCOL_VERSION, ts, seq: 2, sessionId: sid, type: 'event:session.init', tools: ['Bash'], mcpServers: [{ name: 'serena', status: 'pending' }], model: 'glm-5.3[1m]', permissionMode: 'auto' },
  { v: PROTOCOL_VERSION, ts, seq: 3, sessionId: sid, type: 'event:message.assistant', messageId: 'msg_1', block: { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } } },
  { v: PROTOCOL_VERSION, ts, seq: 4, sessionId: sid, type: 'event:stream.delta', kind: 'text', delta: 'при' },
  { v: PROTOCOL_VERSION, ts, seq: 5, sessionId: sid, type: 'event:message.user', toolUseId: 't1', toolName: 'Bash', result: { stdout: 'a\nb', exitCode: 0 } },
  { v: PROTOCOL_VERSION, ts, seq: 6, sessionId: sid, type: 'event:permission.request', requestId: 'p1', toolName: 'Bash', input: { command: 'rm -rf /' } },
  { v: PROTOCOL_VERSION, ts, seq: 7, sessionId: sid, type: 'event:permission.result', requestId: 'p1', behavior: 'deny' },
  { v: PROTOCOL_VERSION, ts, seq: 8, sessionId: sid, type: 'event:turn.result', subtype: 'success', totalCostUsd: 0.02, numTurns: 3, modelUsage: { 'glm-5.3[1m]': { inputTokens: 100, outputTokens: 50 } } },
  { v: PROTOCOL_VERSION, ts, seq: 9, sessionId: sid, type: 'event:subagent.start', parentToolUseId: 't2', agentType: 'Explore' },
  { v: PROTOCOL_VERSION, ts, seq: 10, sessionId: sid, type: 'event:subagent.message', parentToolUseId: 't2', kind: 'text' },
  { v: PROTOCOL_VERSION, ts, seq: 11, sessionId: sid, type: 'event:subagent.stop', parentToolUseId: 't2' },
  { v: PROTOCOL_VERSION, ts, seq: 12, sessionId: sid, type: 'event:error', code: 'RESYNC_NEEDED', message: 'дыра глубже ринг-буфера' },
  { v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:watch', watch: { id: sid, tag: 'v0.3.37', sessionId: sid, state: 'running', runId: 1, createdAt: ts, updatedAt: ts } },
  { v: PROTOCOL_VERSION, ts, seq: 13, sessionId: sid, type: 'event:message.user', text: '[сторож · релиз v0.3.37 · собран]\nv0.3.37 собран: windows ✓ mac ✓', internal: true, release: { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true } },
] as const;

describe('протокол v1', () => {
  it('все образцы команд проходят валидацию', () => {
    for (const s of cmdSamples) {
      const r = parseFrame(s);
      expect(r.ok && !('unknownType' in r) && isCmd(r.frame!)).toBe(true);
    }
    expect(cmdSamples.every((s) => CmdSchema.safeParse(s).success)).toBe(true);
  });

  it('все образцы событий проходят валидацию', () => {
    for (const s of eventSamples) {
      const r = parseFrame(s);
      expect(r.ok && !('unknownType' in r) && isEvent(r.frame!)).toBe(true);
    }
    expect(eventSamples.every((s) => EventSchema.safeParse(s).success)).toBe(true);
  });

  it('ack/err парсятся как ответы', () => {
    expect(parseFrame(makeAck('c1', { ok: 1 })).ok).toBe(true);
    const e = parseFrame(makeErr('c2', 'SESSION_NOT_FOUND', 'нет такой сессии'));
    expect(e.ok).toBe(true);
  });

  it('неизвестный type не роняет парсер (прямая совместимость)', () => {
    const r = parseFrame({ v: PROTOCOL_VERSION, ts, seq: 99, type: 'event:из-будущего' });
    expect(r.ok && 'unknownType' in r && r.unknownType).toBe('event:из-будущего');
  });

  it('чужая версия протокола → VERSION', () => {
    const r = parseFrame({ v: 2, ts, type: 'cmd:session.list', id: 'x' });
    expect(!r.ok && r.code === 'VERSION').toBe(true);
  });

  it('сабагентские поля: summary принимает, кривой parentSessionId — нет', () => {
    // hello с дочерней сессией проходит
    const ok = EventSchema.parse({
      v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello',
      server: { version: '0.1.0', uptimeMs: 1 },
      sessions: [{ id: sid, name: 'воркер', state: 'idle', profile: 'zai', parentSessionId: sid, agentOf: 'delegate_to_agent' }],
    });
    expect(ok.type === 'event:hello' && ok.sessions[0]!.parentSessionId).toBe(sid);
    // не-uuid в parentSessionId роняет схему — сервер обязан валидировать перед отправкой
    const bad = EventSchema.safeParse({
      v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:session.created',
      session: { id: sid, name: 'воркер', state: 'idle', parentSessionId: 'не-uuid' },
    });
    expect(bad.success).toBe(false);
  });

  it('delegate у профиля: cmd:profile.update и profileInfo принимают', () => {
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'c20', type: 'cmd:profile.update', profile: 'yan', delegate: true }).ok).toBe(true);
  });

  it('настройки сервера «сколько живут сессии» (22.12): cmd:server.settings / .set — простой 0…24 ч любой миллисекундой, 0 — никогда; тёплые поля (v2) — добавкой; event:hello несёт settings; возможность объявлена', () => {
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'ss', type: 'cmd:server.settings' }).ok).toBe(true);
    const set = (idleTimeoutMs: unknown) => parseFrame({ v: PROTOCOL_VERSION, ts, id: 'ss', type: 'cmd:server.settings.set', idleTimeoutMs });
    expect(set(0).ok).toBe(true);                      // никогда
    expect(set(1).ok).toBe(true);                      // шаг — любая миллисекунда
    expect(set(24 * 60 * 60_000).ok).toBe(true);       // верхняя граница
    expect(set(24 * 60 * 60_000 + 1)).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(set(-1)).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(set(1500.5)).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(set('15 мин')).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'ss', type: 'cmd:server.settings.set' }).ok).toBe(true); // пустая правка — ничего не меняет
    // поля теплоты (хост v2): необязательные, в своих границах
    const warm = parseFrame({ v: PROTOCOL_VERSION, ts, id: 'ss', type: 'cmd:server.settings.set', warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 });
    expect(warm.ok && !('unknownType' in warm) && (warm.frame as { warmMinFreeMb?: number }).warmMinFreeMb).toBe(300);
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'ss', type: 'cmd:server.settings.set', warmHeavyMb: -5 })).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(serverSettingsSchema.safeParse({ idleTimeoutMs: 0, warmIdleMs: 10 * 60_000, warmMinFreeMb: 300, warmHeavyMb: 0 }).success).toBe(true);
    expect(serverSettingsSchema.safeParse({ idleTimeoutMs: 5 }).success).toBe(true);      // бета: только простой
    expect(serverSettingsSchema.safeParse({ idleTimeoutMs: 5, warmMinFreeMb: 'много' }).success).toBe(false);
    expect(serverSettingsSchema.safeParse({ warmIdleMs: 5 }).success).toBe(false);          // без простоя — не настройки
    // event:hello несёт настройки (необязательное поле — старый supervisor без него как раньше)
    const hello = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 1 }, sessions: [], settings: { idleTimeoutMs: 15 * 60_000 } });
    expect(hello.type === 'event:hello' && hello.settings).toEqual({ idleTimeoutMs: 900_000 });
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 1 }, sessions: [] }).success).toBe(true);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:hello', server: { version: '0.1.0', uptimeMs: 1 }, sessions: [], settings: { idleTimeoutMs: -1 } }).success).toBe(false);
    // возможность — в списке ack на hello; клиент шлёт команду только по ней
    expect(HELLO_FEATURES).toContain(SERVER_SETTINGS_FEATURE);
    expect(KNOWN_CMD_TYPES).toContain('cmd:server.settings');
    expect(KNOWN_CMD_TYPES).toContain('cmd:server.settings.set');
    // подписи селекта: никогда / секунды / минуты / часы; значения вне списка — своим текстом (селект не молчит)
    expect(idleTimeoutLabel(0)).toBe('никогда');
    expect(idleTimeoutLabel(2_000)).toBe('2 с');
    expect(idleTimeoutLabel(15 * 60_000)).toBe('15 мин');
    expect(idleTimeoutLabel(60 * 60_000)).toBe('1 ч');
    expect(idleTimeoutLabel(90 * 60_000)).toBe('1 ч 30 мин');
    expect(IDLE_CHOICES.map(([ms]) => ms)).toEqual([5, 15, 30, 60, 120, 240].map((m) => m * 60_000));
    for (const [ms, label] of IDLE_CHOICES) expect(idleTimeoutLabel(ms)).toBe(label);
  });

  it('настройки авто-режима у профиля: булево и модель принимаются, null — сброс, пустая модель — SCHEMA', () => {
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'c21', type: 'cmd:profile.update', profile: 'yan', autoModeServer: false, autoModeModel: 'glm-5.3-flash' }).ok).toBe(true);
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'c22', type: 'cmd:profile.update', profile: 'yan', autoModeModel: null }).ok).toBe(true);
    const bad = parseFrame({ v: PROTOCOL_VERSION, ts, id: 'c23', type: 'cmd:profile.update', profile: 'yan', autoModeModel: '' });
    expect(!bad.ok && bad.code === 'SCHEMA').toBe(true);
  });

  it('битой схеме — SCHEMA, не исключение', () => {
    // у события нет обязательного seq
    const r = parseFrame({ v: PROTOCOL_VERSION, ts, sessionId: sid, type: 'event:session.state', state: 'idle' });
    expect(!r.ok && r.code === 'SCHEMA').toBe(true);
    expect(parseFrame('мусор').ok).toBe(false);
  });

  it('hello: lastSeq — подсказка, битые записи выбрасываются, рукопожатие не падает (01.12, xxl «без проектов»)', () => {
    const r = parseFrame({ v: PROTOCOL_VERSION, ts, id: 'c1', type: 'cmd:hello', lastSeq: { [sid]: -1, a: 1.5, c: 7, d: '9', e: null } });
    expect(r.ok).toBe(true);
    if (!r.ok || 'unknownType' in r) return;
    const f = r.frame as Extract<typeof r.frame, { type: 'cmd:hello' }>;
    expect(f.lastSeq).toEqual({ c: 7 });
    const lastOf = (x: ReturnType<typeof parseFrame>) => (x.ok && !('unknownType' in x) ? (x.frame as { lastSeq?: unknown }).lastSeq : undefined);
    expect(lastOf(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'c2', type: 'cmd:hello' }))).toEqual({});
    expect(lastOf(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'c3', type: 'cmd:hello', lastSeq: 'oops' }))).toEqual({});
    expect(sanitizeLastSeq({ [sid]: 0, x: 3 })).toEqual({ [sid]: 0, x: 3 });
  });

  it('ack на hello: features — аддитивно (без смены версии); пустой, битый или без поля ack — старый сервер, возможностей нет (07.12)', () => {
    expect(HELLO_FEATURES).toEqual(['ping', 'delegate-settings', 'server.settings']); // возможности только прибавляются
    expect(helloAckSchema.parse({ features: ['ping'] })).toEqual({ features: ['ping'] });
    expect(helloFeatures({ features: ['ping'] })).toEqual(['ping']);
    expect(helloFeatures({ features: ['ping', 'из-будущего'] })).toEqual(['ping', 'из-будущего']); // незнакомые не роняют
    // supervisor ≤ 0.3.16: ack на hello пустой
    expect(helloFeatures(undefined)).toEqual([]);
    expect(helloFeatures({})).toEqual([]);
    expect(helloFeatures({ features: [] })).toEqual([]);
    // битый ack — как старый сервер: пульса не будет, соединение не рвётся
    expect(helloFeatures(null)).toEqual([]);
    expect(helloFeatures({ features: 'ping' })).toEqual([]);
    expect(helloFeatures({ features: [1] })).toEqual([]);
    // ответ как кадр проходит общий парсер
    expect(parseFrame(makeAck('c1', { features: ['ping'] })).ok).toBe(true);
  });

  it('сторожа релизов (23.12): cmd:watch.release { tag, sha? } — тег vX.Y.Z и sha 40 hex, иначе SCHEMA; stop/list; event:watch несёт watch (seq 0); internal-реплика — event:message.user с text/internal без toolUseId и release-пометкой; возможность объявлена', () => {
    const w = (fields: Record<string, unknown>) => parseFrame({ v: PROTOCOL_VERSION, ts, id: 'w', sessionId: sid, type: 'cmd:watch.release', ...fields });
    expect(w({ tag: 'v0.3.37' }).ok).toBe(true);
    expect(w({ tag: 'v2.0.0-pre.6', sha: 'a'.repeat(40) }).ok).toBe(true);
    expect(w({ tag: '0.3.37' })).toMatchObject({ ok: false, code: 'SCHEMA' });               // без «v» — не тег
    expect(w({ tag: 'v0.3.37; rm -rf /' })).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(w({ tag: 'v0.3.37', sha: 'abc' })).toMatchObject({ ok: false, code: 'SCHEMA' });  // короткий sha
    expect(w({})).toMatchObject({ ok: false, code: 'SCHEMA' });                               // без тега
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 's', type: 'cmd:watch.release.stop', tag: 'v0.3.37' }).ok).toBe(true);
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 's', type: 'cmd:watch.release.stop' }).ok).toBe(false);
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'l', type: 'cmd:watch.list' }).ok).toBe(true);
    // событие сторожа: состояние из списка; неизвестное — кадр не проходит
    const ev = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:watch', watch: { id: sid, tag: 'v0.3.37', sessionId: sid, state: 'rate-limited', createdAt: ts, updatedAt: ts, retryAt: ts + 1 } });
    expect(ev.type === 'event:watch' && ev.watch.state).toBe('rate-limited');
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 0, type: 'event:watch', watch: { id: sid, tag: 'v0.3.37', sessionId: sid, state: 'done', createdAt: ts, updatedAt: ts } }).success).toBe(false);
    // internal-реплика: text + internal, без toolUseId (не результат инструмента); release — тег/страница/исход
    const msg = EventSchema.parse({ v: PROTOCOL_VERSION, ts, seq: 5, sessionId: sid, type: 'event:message.user', text: '[сторож · релиз v0.3.37 · собран]', internal: true, release: { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true } });
    expect(msg.type === 'event:message.user' && msg.internal).toBe(true);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 5, sessionId: sid, type: 'event:message.user', internal: true, release: { tag: 'bad', url: 'https://x', ok: true } }).success).toBe(false);
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 5, sessionId: sid, type: 'event:message.user', internal: true, release: { tag: 'v0.3.37', url: 'не ссылка', ok: true } }).success).toBe(false);
    // прежний кадр (результат инструмента) — как раньше
    expect(EventSchema.safeParse({ v: PROTOCOL_VERSION, ts, seq: 5, sessionId: sid, type: 'event:message.user', toolUseId: 't1', result: { a: 1 } }).success).toBe(true);
    // возможность — своя строка в ack на hello супервизора беты (wss.ts), не в общем HELLO_FEATURES: хост v2 её не заявляет
    expect(WATCH_FEATURE).toBe('watch.release');
    expect(HELLO_FEATURES).not.toContain(WATCH_FEATURE);
    expect(KNOWN_CMD_TYPES).toContain('cmd:watch.release');
    expect(KNOWN_EVENT_TYPES).toContain('event:watch');
  });

  it('вебхук GitHub (23.12): cmd:hooks.subscribe { events?, url? } — события из списка, 1..10, иначе SCHEMA; get/unsubscribe/rotateSecret без полей; githubHookSchema — без секрета, с секретом — 16..128 знаков; возможность hooks своя', () => {
    const h = (fields: Record<string, unknown>) => parseFrame({ v: PROTOCOL_VERSION, ts, id: 'h', sessionId: sid, type: 'cmd:hooks.subscribe', ...fields });
    expect(h({}).ok).toBe(true);
    expect(h({ events: ['push', 'workflow_run'], url: 'https://perimeter.example/hooks/github' }).ok).toBe(true);
    expect(h({ events: [] })).toMatchObject({ ok: false, code: 'SCHEMA' });           // пустой список — не событие
    expect(h({ events: ['ping'] })).toMatchObject({ ok: false, code: 'SCHEMA' });      // ping — служебное, не выбирается
    expect(h({ events: Array(11).fill('push') })).toMatchObject({ ok: false, code: 'SCHEMA' });
    expect(h({ url: 'x'.repeat(601) })).toMatchObject({ ok: false, code: 'SCHEMA' });
    for (const t of ['cmd:hooks.get', 'cmd:hooks.unsubscribe', 'cmd:hooks.rotateSecret']) expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'x', type: t }).ok).toBe(true);
    expect(parseFrame({ v: PROTOCOL_VERSION, ts, id: 'x', type: 'cmd:hooks.get', extra: 1 }).ok).toBe(true); // лишние поля — как у остальных команд, не отвергаются
    // вид подписки: url, events, secretConfigured — обязательны; sessionId/pingedAt — по желанию; секрета в нём нет
    const base = { url: 'https://perimeter.example/hooks/github', events: ['push'], secretConfigured: true };
    expect(githubHookSchema.safeParse(base).success).toBe(true);
    expect(githubHookSchema.safeParse({ ...base, sessionId: sid, pingedAt: ts }).success).toBe(true);
    expect(githubHookSchema.safeParse({ url: '', events: [], secretConfigured: false }).success).toBe(true);   // публичный адрес выключен
    expect(githubHookSchema.safeParse({ url: base.url, events: ['nope'], secretConfigured: true }).success).toBe(false);
    expect(githubHookSchema.safeParse({ url: base.url, events: ['push'] }).success).toBe(false);
    expect(githubHookSchema.safeParse({ ...base, sessionId: 'not-uuid' }).success).toBe(false);
    expect(githubHookWithSecretSchema.safeParse({ ...base, secret: 'a'.repeat(16) }).success).toBe(true);
    expect(githubHookWithSecretSchema.safeParse({ ...base, secret: 'short' }).success).toBe(false);
    expect(HOOK_EVENTS_DEFAULT).toEqual(['workflow_run', 'push', 'release', 'issues', 'pull_request']);
    expect(HOOK_SECRET_RE.test('a'.repeat(32))).toBe(true);
    expect(HOOK_SECRET_RE.test('a'.repeat(31))).toBe(false);
    expect(HOOK_SECRET_RE.test('a'.repeat(65))).toBe(false);
    expect(HOOK_SECRET_RE.test('has spaces has spaces has spaces!')).toBe(false);
    expect(HOOKS_FEATURE).toBe('hooks');
    expect(HELLO_FEATURES).not.toContain(HOOKS_FEATURE);
    for (const t of ['cmd:hooks.subscribe', 'cmd:hooks.get', 'cmd:hooks.unsubscribe', 'cmd:hooks.rotateSecret']) expect(KNOWN_CMD_TYPES).toContain(t);
  });

  it('KNOWN-списки совпадают с дискриминантами союзов (схема не разъехалась)', () => {
    const cmdTypes = (CmdSchema as unknown as { options: Array<{ shape: { type: { value: string } } }> })
      .options.map((o) => o.shape.type.value).sort();
    const eventTypes = (EventSchema as unknown as { options: Array<{ shape: { type: { value: string } } }> })
      .options.map((o) => o.shape.type.value).sort();
    expect(cmdTypes).toEqual([...KNOWN_CMD_TYPES].sort());
    expect(eventTypes).toEqual([...KNOWN_EVENT_TYPES].sort());
  });
});
