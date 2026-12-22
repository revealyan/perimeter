// Инварианты протокола v2 (docs/design/v2/protocol-v2.md §13): парсинг, лимиты, совместимость с v1,
// выбор уровня в hello, снапшот и страницы, батч дельт, «догон или снапшот».
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as v1 from './frames.js';
import * as v2 from './frames.v2.js';
import * as device from './device.js';
import { createHash, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { KNOWN_CMD_TYPES } from './frames.js';
import {
  CATCHUP_MAX_EVENTS, CLIENT_HARD_GRACE_MS, CLOSE_CODES, DELTA_BATCH_MAX_BYTES, DELTA_WINDOW_MAX_MS, DELTA_WINDOW_MS,
  DEVICE_DEFAULT_RIGHTS, DEVICE_RIGHTS, ENVELOPE_VERSION, ERROR_CODES_V2, FEED_CHUNK_MAX_CHARS, FEED_EDIT_MAX_BYTES, FEED_ITEM_MAX_BYTES, FEED_KINDS,
  FEED_PAGE_BUDGET_BYTES, FEED_PAGE_DEFAULT, FEED_PAGE_MAX, FEED_PREVIEW_MAX_BYTES, FEED_QUEUE_MAX, FEED_QUEUE_TEXT_MAX,
  FEED_TEXT_MAX, MAX_FRAME_BYTES, MIN_PROTOCOL_LEVEL, PING_CLIENT_MS, PING_CLIENT_MISSES_MAX, PING_CLIENT_TIMEOUT_MS,
  PAIR_TTL_MS, PONG_TIMEOUT_MS, PROTOCOL_LEVEL, PROTOCOL_LEVELS, SERVER_FEATURES, SNAPSHOT_PAGE_BUDGET_BYTES, SUBSCRIPTION_MAX, V2_CMD_TYPES,
  V2_EVENT_TYPES, TRANSFER_CHUNK_MAX, TRANSFER_CHUNK_MAX_B64, TRANSFER_MAX_BYTES, TRANSFER_PATCH_MAX_CHARS, TRANSFER_TTL_MS,
  CmdV2Schema, DeltaBatcher, EventV2Schema, applyUpsert, cmdHelloSchema, decodeFeedCursor, deviceAuthSchema,
  editSchema, encodeFeedCursor, eventAuthChallenge, eventFeedDelta, eventFeedItem, eventSessionQueueV2,
  feedChunkDataSchema, feedCursorSchema, feedItemSchema, feedPageDataSchema, fitFeedPage, fitsFrame, frameBytes,
  cmdDevicePairConfirm, cmdDevicePairJoin, helloAck, journalRecordSchema, negotiateLevel, parseFrameV2, queuedMessageSchemaV2, rightFor,
  resumeDecision,
  sessionSummarySchemaV2, snapshotSchema, sortFeed, subscribeAckDataSchema,
  exportBeginDataSchema, exportReadDataSchema, importBeginDataSchema, importChunkDataSchema, importCommitDataSchema,
  SEARCH_LIMIT_MAX, SEARCH_QUERY_MAX, cmdSearchQuery, searchDataSchema, searchHitSchema,
  type FeedItem, type JournalState,
} from './frames.v2.js';

const ts = 1794300000000;
const sid = '4265f11d-e860-47ad-9b54-306e22e68390';
const sid2 = '11111111-2222-4333-8444-555555555555';
const fp = 'ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12cd34ef56ab12';
const nonce = 'f3a9c1e7b2d4086f5a1c3e9b7d2f4068';
const sig = 'MEUCIQDx7N1YlZbV0mFqL8KqP3rT5w9zA2sD4F6G8H0jK'.repeat(2); // base64, ≥ 32 символов

const env = (o: Record<string, unknown>) => ({ v: 1, ts, ...o });
const text = (id: string, seq: number, s = 'привет', extra: Record<string, unknown> = {}): FeedItem =>
  ({ id, v: 1, seq, ts, kind: 'text', data: { text: s }, ...extra }) as FeedItem;
const ack = (id: string, data?: unknown) => env({ id, ok: true, ...(data !== undefined ? { data } : {}) });
const parsed = <T = unknown>(r: ReturnType<typeof parseFrameV2>) => (r.ok && !('unknownType' in r) ? (r.frame as T) : undefined);

afterEach(() => { vi.useRealTimers(); });

// ─── образцы ───────────────────────────────────────────────────────────────

const auth = { device: fp, nonce, alg: 'ES256', sig };
/** Публичный ключ устройства на проводе — настоящий SPKI P-256, base64 (синхронно: нужен в образцах). */
const PUBKEY: string = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');

const toolItem = (extra: Record<string, unknown> = {}): FeedItem => ({
  id: 'toolu_01A', v: 2, seq: 41, ts, kind: 'tool',
  data: {
    callId: 'toolu_01A', tool: 'Edit', kind: 'file_change', title: 'packages/protocol/src/frames.ts', status: 'done',
    input: { file_path: 'packages/protocol/src/frames.ts', old_string: 'a', new_string: 'b' },
    result: { filePath: 'packages/protocol/src/frames.ts', structuredPatch: [] }, durationMs: 12,
    edit: {
      path: 'packages/protocol/src/frames.ts', added: 1, removed: 1,
      hunks: [{ oldStart: 10, oldLines: 2, newStart: 10, newLines: 2, lines: [{ t: 'ctx', text: 'x' }, { t: 'del', text: 'a' }, { t: 'add', text: 'b' }] }],
    },
    full: ['result'],
    ...extra,
  },
}) as FeedItem;

const itemsByKind: FeedItem[] = [
  { id: 'u_1', v: 2, seq: 10, ts, kind: 'user', data: { text: 'погнали', images: 1, status: 'sent' } } as FeedItem,
  text('m1_0', 12),
  { id: 'm1_1', v: 1, seq: 14, ts, kind: 'thinking', data: { text: 'думаю' } } as FeedItem,
  toolItem(),
  { id: 'i90', v: 1, seq: 90, ts, kind: 'turn', data: { subtype: 'success', costUsd: 0.02, numTurns: 3, durationMs: 4000 } } as FeedItem,
  { id: 'i30', v: 1, seq: 30, ts, kind: 'subagent', data: { phase: 'start', parent: 'toolu_02B', agentType: 'Explore' } } as FeedItem,
  { id: 'i70', v: 1, seq: 70, ts, kind: 'permission', data: { behavior: 'allow', toolName: 'Bash', from: 'device' } } as FeedItem,
  { id: 'i91', v: 1, seq: 91, ts, kind: 'error', data: { code: 'ENGINE_CRASH', text: 'процесс ушёл' } } as FeedItem,
  { id: 'i9', v: 1, seq: 9, ts, kind: 'notice', data: { text: 'сессия готова · glm-5.3 · инструментов 14' } } as FeedItem,
  { id: 'i80', v: 1, seq: 80, ts, kind: 'compact', data: { phase: 'done', trigger: 'auto', preTokens: 180000, postTokens: 42000, durationMs: 9000 } } as FeedItem,
];

const summary = { id: sid, name: 'сессия', state: 'working', profile: 'zai', projectId: 'p1', harness: 'claude', queue: [{ id: 'c1', text: 'в очереди', images: 2, ts, sent: false }] };

const cmdSamples: unknown[] = [
  env({ id: 'h', type: 'cmd:hello', proto: 2, lastSeq: { [sid]: 42 }, client: { name: 'web', version: '2.0.0-pre.1' }, auth }),
  env({ id: 'h1', type: 'cmd:hello', lastSeq: {} }),
  env({ id: 's1', sessionId: sid, type: 'cmd:session.subscribe', since: 120 }),
  env({ id: 's2', sessionId: sid, type: 'cmd:session.subscribe', mode: 'watch' }),
  env({ id: 's3', sessionId: sid, type: 'cmd:session.unsubscribe' }),
  env({ id: 'n1', sessionId: sid, type: 'cmd:snapshot.get', limit: 30 }),
  env({ id: 'p1', sessionId: sid, type: 'cmd:feed.page' }),
  env({ id: 'p2', sessionId: sid, type: 'cmd:feed.page', before: '41:toolu_01A', limit: 100 }),
  env({ id: 'f1', sessionId: sid, type: 'cmd:feed.item', itemId: 'toolu_01A', part: 'result', offset: 0 }),
  env({ id: 'l1', type: 'cmd:profile.list' }),
  // поиск по сессиям (Э3-7a)
  env({ id: 'q1', type: 'cmd:search.query', query: 'контекст в статусе' }),
  env({ id: 'q2', type: 'cmd:search.query', query: 'порт', kinds: ['name', 'user'], limit: 60 }),
  env({ id: 'd1', type: 'cmd:device.list' }),
  env({ id: 'd2', type: 'cmd:device.revoke', deviceId: fp }),
  env({ id: 'd3', type: 'cmd:device.pair.start', name: 'телефон' }),
  env({ id: 'd4', type: 'cmd:device.pair.confirm', pairId: 'pair_1' }),
  env({ id: 'd5', type: 'cmd:device.pair.join', pairId: 'pair_1', secret: 'k'.repeat(43), name: 'Телефон · PWA', platform: 'iOS · Safari', pubkey: PUBKEY }),
  env({ id: 'd6', type: 'cmd:device.pair.confirm', pairId: 'pair_1', rights: ['read'] }),
  env({ id: 'd7', type: 'cmd:device.pair.cancel', pairId: 'pair_1' }),
  // перенос сессий (Э2-6): экспорт кусками, чтение, отпускание; импорт кусками
  env({ id: 'x1', sessionId: sid, type: 'cmd:session.export.begin', to: 'VPS' }),
  env({ id: 'x2', type: 'cmd:session.export.read', handle: '7d0b3b0e-6a8f-4f3e-9c2d-1a2b3c4d5e6f', offset: 0 }),
  env({ id: 'x3', type: 'cmd:session.export.read', handle: '7d0b3b0e-6a8f-4f3e-9c2d-1a2b3c4d5e6f', offset: 131072, length: 4096 }),
  env({ id: 'x4', type: 'cmd:session.export.release', handle: '7d0b3b0e-6a8f-4f3e-9c2d-1a2b3c4d5e6f' }),
  env({ id: 'i1', type: 'cmd:session.import.begin', name: 'Разбор', claudeSessionId: 'claude-7', bytes: 2048, sha256: 'a'.repeat(64), projectId: 'p1', cwd: '/srv/proj', movedFrom: 'ноутбук' }),
  env({ id: 'i2', type: 'cmd:session.import.begin', name: 'Разбор', claudeSessionId: 'claude-7', bytes: 1, sha256: 'a'.repeat(64), project: 'demo', model: 'glm-5.4', profile: 'zai', effort: 'high', patch: '--- a\n+++ b\n', baseCommit: 'b'.repeat(40), untracked: ['new.txt'], movedFrom: 'ноутбук' }),
  env({ id: 'i3', type: 'cmd:session.import.chunk', handle: '7d0b3b0e-6a8f-4f3e-9c2d-1a2b3c4d5e6f', data: Buffer.alloc(TRANSFER_CHUNK_MAX, 1).toString('base64') }),
  env({ id: 'i4', type: 'cmd:session.import.commit', handle: '7d0b3b0e-6a8f-4f3e-9c2d-1a2b3c4d5e6f' }),
];

const eventSamples: unknown[] = [
  env({ seq: 0, type: 'event:auth.challenge', nonce, ttlMs: 60000, methods: ['device.sig'] }),
  env({ seq: 0, type: 'event:session.updated', session: summary }),
  env({ seq: 0, type: 'event:session.deleted', sessionId: sid }),
  env({ seq: 0, type: 'event:projects', projects: [{ id: 'p1', name: 'perimeter', path: '/home/yan/projects/perimeter' }] }),
  env({ seq: 0, type: 'event:device.pair', pair: { pairId: 'pair_1', phase: 'started', code: '042917', expiresAt: ts + PAIR_TTL_MS } }),
  env({ seq: 0, type: 'event:device.pair', pair: { pairId: 'pair_1', phase: 'joined', code: '042917', expiresAt: ts + PAIR_TTL_MS, device: { name: 'Телефон · PWA', platform: 'iOS · Safari' } } }),
  env({ sessionId: sid, seq: 91, type: 'event:feed.sync', phase: 'start', fromSeq: 120, toSeq: 900 }),
  env({ sessionId: sid, seq: 91, type: 'event:feed.sync', phase: 'end', toSeq: 900 }),
  env({ sessionId: sid, seq: 91, type: 'event:feed.sync', phase: 'abort', reason: 'overflow' }),
  env({ sessionId: sid, seq: 899, type: 'event:feed.delta', parts: [{ itemId: 'm5_0', kind: 'text', delta: 'при' }, { itemId: 'm5_0', kind: 'text', delta: 'вет' }] }),
  env({ sessionId: sid, seq: 899, type: 'event:feed.delta', gap: true, parts: [{ itemId: 'toolu_03C', kind: 'output', delta: 'ok\n' }, { itemId: 'toolu_03D', kind: 'input_json', delta: '{"', tool: 'Write' }] }),
  ...itemsByKind.map((item, i) => env({ sessionId: sid, seq: item.seq + 40 + i, type: 'event:feed.item', item })),
];

describe('v2: конверт и выбор уровня в hello', () => {
  it('конверт не меняется: v кадра остаётся 1, уровень v2 — поле proto, а не смена PROTOCOL_VERSION', () => {
    expect(ENVELOPE_VERSION).toBe(v1.PROTOCOL_VERSION);
    expect(PROTOCOL_LEVELS).toEqual([1, 2]);
    expect(MIN_PROTOCOL_LEVEL).toBe(1);
    expect(PROTOCOL_LEVEL).toBe(2);
  });

  it('negotiateLevel: минимум из клиента и сервера; без proto — 1; из будущего — уровень сервера; мусор — 1', () => {
    expect(negotiateLevel(2)).toBe(2);
    expect(negotiateLevel(1)).toBe(1);
    expect(negotiateLevel(undefined)).toBe(1);
    expect(negotiateLevel(7)).toBe(2);
    expect(negotiateLevel('2')).toBe(1);
    expect(negotiateLevel(0)).toBe(1);
    expect(negotiateLevel(-5)).toBe(1);
    expect(negotiateLevel(2.5)).toBe(1);
    expect(negotiateLevel(2, 1)).toBe(1); // сервер умеет только уровень 1
  });

  it('новой клиент → старому серверу: hello с proto проходит парсером v1, добавки вырезаются, рукопожатие не падает', () => {
    const r = v1.parseFrame(env({ id: 'h', type: 'cmd:hello', proto: 2, lastSeq: { [sid]: 42 }, client: { name: 'web', version: '2' }, auth }));
    expect(r.ok && !('unknownType' in r)).toBe(true);
    if (!r.ok || 'unknownType' in r) return;
    expect((r.frame as { proto?: unknown }).proto).toBeUndefined();
    expect((r.frame as { auth?: unknown }).auth).toBeUndefined();
    expect((r.frame as { lastSeq: unknown }).lastSeq).toEqual({ [sid]: 42 });
    // старый сервер отвечает пустым ack или только с ping — клиент остаётся на уровне 1
    expect(helloAck(undefined)).toEqual({ level: 1, features: [] });
    expect(helloAck({})).toEqual({ level: 1, features: [] });
    expect(helloAck({ features: ['ping'] })).toEqual({ level: 1, features: ['ping'] });
    expect(helloAck({ features: 'ping' })).toEqual({ level: 1, features: [] });
  });

  it('новой сервер объявляет уровень в ack; незнакомые возможности не роняют; ping остаётся для уровня 1', () => {
    expect(helloAck({ features: ['ping', 'subscribe', 'из-будущего'], proto: 2 })).toEqual({ level: 2, features: ['ping', 'subscribe', 'из-будущего'] });
    expect(helloAck({ proto: 2, features: 'oops' })).toEqual({ level: 1, features: [] }); // битый ack целиком — как старый сервер: безопасный путь
    // пул тёплых процессов хоста (ЭП-6) — добавка: нет поля — как раньше, есть — ушёл клиенту
    expect(helloAck({ proto: 2, features: ['ping'], pool: { warm: 1, target: 1 } })).toEqual({ level: 2, features: ['ping'], pool: { warm: 1, target: 1 } });
    expect('pool' in helloAck({ proto: 2, features: ['ping'] })).toBe(false);
    expect(helloAck({ proto: 2, features: ['ping'], pool: { warm: 1 } })).toEqual({ level: 1, features: [] }); // битый pool — битый ack
    // настройки сервера «сколько живут сессии» (22.12) — добавка с хоста: нет поля — как раньше, есть — ушёл клиенту; битые — битый ack
    const settings = { idleTimeoutMs: 0, warmIdleMs: 600_000, warmMinFreeMb: 300, warmHeavyMb: 0 };
    expect(helloAck({ proto: 2, features: ['ping', 'server.settings'], settings })).toEqual({ level: 2, features: ['ping', 'server.settings'], settings });
    expect('settings' in helloAck({ proto: 2, features: ['ping'] })).toBe(false);
    expect(helloAck({ proto: 2, features: ['ping'], settings: { idleTimeoutMs: -1 } })).toEqual({ level: 1, features: [] });
    expect(SERVER_FEATURES[0]).toBe('ping');
    expect(new Set(SERVER_FEATURES).size).toBe(SERVER_FEATURES.length);
  });

  it('кадр чужой версии — VERSION и у v2-парсера', () => {
    const r = parseFrameV2({ v: 2, ts, sessionId: sid, seq: 1, type: 'event:feed.item', item: itemsByKind[1] });
    expect(!r.ok && r.code === 'VERSION').toBe(true);
    expect(parseFrameV2('мусор').ok).toBe(false);
    expect(parseFrameV2({ v: 1, ts, seq: 1 }).ok).toBe(false);
  });
});

describe('v2: рукопожатие', () => {
  it('cmd:hello v2: proto, client и подпись устройства разбираются; lastSeq чистится как в v1', () => {
    const r = cmdHelloSchema.parse(env({ id: 'h', type: 'cmd:hello', proto: 2, lastSeq: { [sid]: -1, a: 1.5, c: 7, d: '9' }, auth }));
    expect(r.proto).toBe(2);
    expect(r.lastSeq).toEqual({ c: 7 });
    expect(r.auth?.device).toBe(fp);
    expect(r.auth?.alg).toBe('ES256');
    expect(cmdHelloSchema.parse(env({ id: 'h', type: 'cmd:hello', proto: 7 })).proto).toBe(7); // клиент из будущего не роняет
    const bare = cmdHelloSchema.parse(env({ id: 'h', type: 'cmd:hello' }));
    expect(bare.proto).toBeUndefined();
    expect(bare.client).toBeUndefined();
  });

  it('ключ устройства: отпечаток 64 hex, подпись ≥ 32 символов; кривой — SCHEMA, рукопожатие не проходит', () => {
    expect(deviceAuthSchema.safeParse(auth).success).toBe(true);
    expect(deviceAuthSchema.safeParse({ ...auth, device: 'телефон' }).success).toBe(false);
    expect(deviceAuthSchema.safeParse({ ...auth, device: fp.toUpperCase() }).success).toBe(false);
    expect(deviceAuthSchema.safeParse({ ...auth, sig: 'коротко' }).success).toBe(false);
    expect(deviceAuthSchema.safeParse({ ...auth, nonce: '' }).success).toBe(false);
    expect(deviceAuthSchema.safeParse({ ...auth, alg: 'RS256' }).success).toBe(false);
    const r = parseFrameV2(env({ id: 'h', type: 'cmd:hello', auth: { ...auth, sig: 'x' } }));
    expect(!r.ok && r.code === 'SCHEMA').toBe(true);
  });

  it('вызов рукопожатия: уровень 1 его игнорирует как незнакомый кадр (инвариант 5), уровень 2 разбирает', () => {
    const sample = eventSamples[0];
    const old = v1.parseFrame(sample);
    expect(old.ok && 'unknownType' in old && old.unknownType).toBe('event:auth.challenge');
    expect(parseFrameV2(sample).ok).toBe(true);
    expect(eventAuthChallenge.safeParse(env({ seq: 0, type: 'event:auth.challenge', nonce: 'короткий' })).success).toBe(false);
  });
});

describe('v2: парсинг каждого кадра', () => {
  it('все команды v2 проходят', () => {
    for (const s of cmdSamples) {
      const r = parseFrameV2(s);
      expect(r.ok && !('unknownType' in r), JSON.stringify(s)).toBe(true);
    }
    expect(cmdSamples.every((s) => CmdV2Schema.safeParse(s).success)).toBe(true);
  });

  it('все события v2 проходят — по одному на вид элемента', () => {
    for (const s of eventSamples) {
      const r = parseFrameV2(s);
      expect(r.ok && !('unknownType' in r), JSON.stringify(s)).toBe(true);
    }
    expect(eventSamples.every((s) => EventV2Schema.safeParse(s).success)).toBe(true);
    const kinds = new Set(itemsByKind.map((i) => i.kind));
    expect([...kinds].sort()).toEqual([...FEED_KINDS].sort());
  });

  it('mode подписки по умолчанию live; watch — явно', () => {
    expect(parsed(parseFrameV2(cmdSamples[2]))).toMatchObject({ type: 'cmd:session.subscribe', mode: 'live', since: 120 });
    expect(parsed(parseFrameV2(cmdSamples[3]))).toMatchObject({ type: 'cmd:session.subscribe', mode: 'watch' });
    expect(parsed(parseFrameV2(cmdSamples[3]))).not.toHaveProperty('since');
  });

  it('ack/err разбираются, данные ack — по своим схемам', () => {
    expect(parseFrameV2(ack('c1')).ok).toBe(true);
    const e = parseFrameV2(env({ id: 'c1', ok: false, code: 'NOT_SUBSCRIBED', message: 'сначала подпишитесь', data: { sessionId: sid } }));
    expect(parsed(e)).toMatchObject({ ok: false, code: 'NOT_SUBSCRIBED' });
    expect(ERROR_CODES_V2).toContain('NOT_SUBSCRIBED');
    expect(ERROR_CODES_V2).toContain('UNAUTHORIZED');
    expect(CLOSE_CODES.UNAUTHORIZED).toBe(4401);
  });

  it('списки типов совпадают с дискриминантами союзов (схема не разъехалась)', () => {
    const types = (u: unknown) => (u as { options: Array<{ shape: { type: { value: string } } }> }).options.map((o) => o.shape.type.value).sort();
    expect(types(CmdV2Schema)).toEqual([...V2_CMD_TYPES, 'cmd:hello'].sort());
    // карточка разрешения общая с уровнем 1, но разбирается парсером v2 — поэтому в союзе есть, в списке «только v2» нет
    expect(types(EventV2Schema)).toEqual([...V2_EVENT_TYPES, 'event:permission.request'].sort());
  });

  it('имена экспортов v2 не пересекаются с frames.ts — index.ts перепродаёт оба через export *', async () => {
    const a = new Set(Object.keys(v1));
    const clash = Object.keys(v2).filter((k) => a.has(k));
    expect(clash).toEqual([]);
  });

  it('seq в шапке upsert — seq изменения, не меньше seq рождения элемента', () => {
    const f = parsed<{ seq: number; item: FeedItem }>(parseFrameV2(eventSamples.find((s) => (s as { item?: FeedItem }).item?.id === 'toolu_01A')));
    expect(f?.item.seq).toBe(41);
    expect(f?.item.v).toBe(2);
    expect(f!.seq).toBeGreaterThanOrEqual(f!.item.seq);
    for (const s of eventSamples) {
      const item = (s as { item?: FeedItem; seq?: number }).item;
      if (item) expect((s as { seq: number }).seq).toBeGreaterThanOrEqual(item.seq);
    }
  });

  it('очередь в сводке — без base64: картинки числом; harness — строкой, не значением enum provider', () => {
    const f = parsed<{ session: { queue: unknown; harness: string } }>(parseFrameV2(eventSamples[1]));
    expect(f?.session.queue).toEqual([{ id: 'c1', text: 'в очереди', images: 2, ts, sent: false }]);
    expect(f?.session.harness).toBe('claude');
    const bad = parseFrameV2(env({ seq: 0, type: 'event:session.updated', session: { ...summary, queue: [{ id: 'c2', text: 'x', ts, sent: false, images: ['iVBOR…'] }] } }));
    expect(!bad.ok && bad.code === 'SCHEMA').toBe(true);
  });

  it('воркер делегирования (ЭП-1): parentSessionId и agentOf в сводке — формой v2 (created/updated) и запасной v1 (старое окно); родитель не uuid — SCHEMA', () => {
    const parentId = '22222222-2222-4222-8222-222222222222';
    const worker = { ...summary, name: 'ремонт', parentSessionId: parentId, agentOf: 'delegate_to_agent', queue: [] };
    const created = parsed<{ session: { parentSessionId: string; agentOf: string } }>(parseFrameV2(env({ seq: 0, type: 'event:session.created', session: worker })));
    expect(created?.session).toMatchObject({ parentSessionId: parentId, agentOf: 'delegate_to_agent' });
    const updated = parsed<{ session: { parentSessionId: string; agentOf: string } }>(parseFrameV2(env({ seq: 0, type: 'event:session.updated', session: worker })));
    expect(updated?.session).toMatchObject({ parentSessionId: parentId, agentOf: 'delegate_to_agent' });
    // уровень 1: та же сводка идёт по схеме v1 — поля в ней уже были (бета)
    const old = v1.parseFrame(env({ seq: 0, type: 'event:session.created', session: worker }));
    expect(old.ok).toBe(true);
    expect(old.ok && !('unknownType' in old) ? (old.frame as { session: { parentSessionId?: string } }).session.parentSessionId : undefined).toBe(parentId);
    const bad = parseFrameV2(env({ seq: 0, type: 'event:session.created', session: { ...worker, parentSessionId: 'не-uuid' } }));
    expect(!bad.ok && bad.code === 'SCHEMA').toBe(true);
  });

  it('приёмка: очередь — превью и не больше 50 реплик, кадр на пределе влезает; форма уровня 1 от старого сервера — запасным парсером', () => {
    const q = (i: number, len = 10, extra: Record<string, unknown> = {}) => ({ id: `q${i}`, text: 'т'.repeat(len), ts, sent: false, images: 1, ...extra });
    const frameOf = (queue: unknown[]) => env({ sessionId: sid, seq: 5, type: 'event:session.queue', queue });
    expect(eventSessionQueueV2.safeParse(frameOf(Array.from({ length: FEED_QUEUE_MAX }, (_, i) => q(i)))).success).toBe(true);
    expect(eventSessionQueueV2.safeParse(frameOf(Array.from({ length: FEED_QUEUE_MAX + 1 }, (_, i) => q(i)))).success).toBe(false);
    // текст длиннее превью — не проходит: сервер обязан обрезать и поставить truncated
    expect(queuedMessageSchemaV2.safeParse(q(1, FEED_QUEUE_TEXT_MAX + 1)).success).toBe(false);
    expect(queuedMessageSchemaV2.safeParse(q(1, FEED_QUEUE_TEXT_MAX, { truncated: true })).success).toBe(true);
    // худший кадр очереди: 50 реплик по 1536 трёхбайтных символа (CJK) — около 230 КБ, меньше кадра
    const full = frameOf(Array.from({ length: FEED_QUEUE_MAX }, (_, i) => q(i, FEED_QUEUE_TEXT_MAX, { sent: true, text: '漢'.repeat(FEED_QUEUE_TEXT_MAX) })));
    expect(frameBytes(full)).toBeGreaterThan(220 * 1024);
    expect(fitsFrame(full)).toBe(true);
    // составной парсер: форма v2 — здесь, форма уровня 1 (base64, текст целиком) от старого сервера — запасным
    const any = (raw: unknown) => parseFrameV2(raw, v1.parseFrame);
    const v2q = parsed<{ queue: Array<Record<string, unknown>> }>(any(full));
    expect(v2q).toMatchObject({ type: 'event:session.queue' });
    expect(v2q?.queue).toHaveLength(FEED_QUEUE_MAX);
    expect(v2q?.queue[0]).toMatchObject({ images: 1 });
    const oldForm = frameOf([{ id: 'q1', text: 'x'.repeat(FEED_QUEUE_TEXT_MAX + 1), images: ['iVBORw0K'], ts, sent: false }]);
    expect(parseFrameV2(oldForm).ok).toBe(false); // без запасного форма уровня 1 не проходит
    expect(parsed(any(oldForm))).toMatchObject({ type: 'event:session.queue', queue: [{ images: ['iVBORw0K'] }] });
    // создание сессии — то же: сводка с очередью формы v2 здесь, с base64 — уровнем 1
    expect(parsed(any(env({ seq: 0, type: 'event:session.created', session: summary })))).toMatchObject({ type: 'event:session.created', session: { queue: [{ images: 2 }] } });
    expect(parsed(any(env({ seq: 0, type: 'event:session.created', session: { ...summary, queue: [{ id: 'c1', text: 'x', images: ['iVBORw0K'], ts, sent: false }] } })))).toMatchObject({ type: 'event:session.created' });
    // сводка без очереди (список сессий, снапшот) — ключа queue нет; со сводкой с очередью — создание и изменение сведений
    expect(sessionSummarySchemaV2.safeParse(summary).success).toBe(true);
    expect(sessionSummarySchemaV2.parse(summary)).not.toHaveProperty('queue');
    expect(parsed(any(env({ seq: 0, type: 'event:session.updated', session: { ...summary, queue: Array.from({ length: FEED_QUEUE_MAX + 1 }, (_, i) => q(i)) } })))).toBeUndefined(); // 51 реплика в сводке — не проходит
  });

  it('приёмка: новый клиент ↔ старый сервер — карточка с вводом больше превью проходит формой уровня 1 (иначе окно её не показало бы)', () => {
    const any = (raw: unknown) => parseFrameV2(raw, v1.parseFrame);
    const fat = env({ sessionId: sid, seq: 3, type: 'event:permission.request', requestId: 'p9', toolName: 'Write', input: { file: 'x'.repeat(FEED_PREVIEW_MAX_BYTES + 1) } });
    expect(parseFrameV2(fat).ok).toBe(false); // форма v2 — превью не больше лимита, сервер уровня 2 обязан обрезать
    expect(parsed(any(fat))).toMatchObject({ type: 'event:permission.request', requestId: 'p9' });
  });

  it('карточка разрешения на уровне 2: варианты ответа и kind не вырезаются, ввод — превью не больше лимита', () => {
    const card = env({
      sessionId: sid, seq: 890, type: 'event:permission.request', requestId: 'p1', toolName: 'shell', askedAt: ts,
      input: { command: 'npm test' }, kind: 'command', title: 'npm test',
      options: [{ id: 'accept', label: 'Разрешить' }, { id: 'acceptForSession', label: 'До конца сессии' }, { id: 'decline', label: 'Отклонить' }],
    });
    const f = parsed<{ options?: Array<{ id: string }>; kind?: string; title?: string; askedAt?: number }>(parseFrameV2(card));
    expect(f?.options?.map((o) => o.id)).toEqual(['accept', 'acceptForSession', 'decline']);
    expect(f).toMatchObject({ kind: 'command', title: 'npm test', askedAt: ts });
    // уровень 1 разбирает тот же кадр общей схемой: с Э3-6 добавки карточки (kind, options, diffs) — и в ней тоже
    // (хост движков шлёт карточки codex / ACP по общему потоку; старое окно их не читает и не ломается)
    const old = v1.parseFrame(card);
    expect(old.ok && !('unknownType' in old) && (old.frame as { options?: Array<{ id: string }> }).options?.map((o) => o.id)).toEqual(['accept', 'acceptForSession', 'decline']);
    // агент подал на разрешение целый файл: сверх превью — SCHEMA, сервер обязан обрезать
    const fat = parseFrameV2({ ...card, input: { file: 'x'.repeat(FEED_PREVIEW_MAX_BYTES) } });
    expect(!fat.ok && fat.code === 'SCHEMA').toBe(true);
    // старая карточка без добавок тоже проходит (сервер харнеса Claude); без askedAt время берётся из ts кадра
    expect(parseFrameV2(env({ sessionId: sid, seq: 1, type: 'event:permission.request', requestId: 'p2', toolName: 'Bash', input: { command: 'ls' }, askedAt: ts })).ok).toBe(true);
    expect(parseFrameV2(env({ sessionId: sid, seq: 1, type: 'event:permission.request', requestId: 'p2', toolName: 'Bash', input: { command: 'ls' } })).ok).toBe(true);
  });
});

describe('v2: незнакомое поле и незнакомый тип', () => {
  it('незнакомые поля вырезаются, кадр принимается', () => {
    const r = parseFrameV2(env({ sessionId: sid, seq: 50, type: 'event:feed.item', item: { ...itemsByKind[1], из_будущего: 1 }, trace: 'x' }));
    const f = parsed(r);
    expect(f).not.toHaveProperty('trace');
    expect((f as { item: Record<string, unknown> }).item).not.toHaveProperty('из_будущего');
  });

  it('незнакомый тип не роняет приёмник — возвращается unknownType', () => {
    const r = parseFrameV2(env({ sessionId: sid, seq: 1, type: 'event:из-будущего' }));
    expect(r.ok && 'unknownType' in r && r.unknownType).toBe('event:из-будущего');
    const cmd = parseFrameV2(env({ id: 'x', type: 'cmd:из-будущего' }));
    expect(cmd.ok && 'unknownType' in cmd && cmd.unknownType).toBe('cmd:из-будущего');
  });

  it('старый клиент → новый сервер: парсер v1 игнорирует каждый кадр v2 (инвариант 5)', () => {
    const v2only = [...cmdSamples, ...eventSamples].filter((s) => (s as { type?: string }).type !== 'cmd:hello');
    expect(v2only).toHaveLength(cmdSamples.length + eventSamples.length - 2); // два образца hello уровень 1 знает
    for (const s of v2only) {
      const r = v1.parseFrame(s);
      expect(r.ok && 'unknownType' in r, JSON.stringify(s)).toBe(true);
    }
    // и наоборот: кадр v2 с незнакомым полем старому парсеру не мешает — он его вовсе не знает
    expect(v1.parseFrame(env({ sessionId: sid, seq: 5, type: 'event:feed.delta', parts: [] })).ok).toBe(true);
  });

  it('составной парсер: hello и кадры v2 — здесь, остальное — запасному (parseFrame v1)', () => {
    const any = (raw: unknown) => parseFrameV2(raw, v1.parseFrame);
    expect(parsed(any(env({ id: 'c', sessionId: sid, type: 'cmd:transcript.get' })))).toMatchObject({ type: 'cmd:transcript.get' });
    expect(parsed(any(env({ sessionId: sid, seq: 3, type: 'event:session.state', state: 'working' })))).toMatchObject({ type: 'event:session.state' });
    const hello = parsed(any(cmdSamples[0]));
    expect(hello).toMatchObject({ type: 'cmd:hello', proto: 2, auth: { device: fp } }); // proto не вырезан схемой v1
    const unknown = any(env({ seq: 1, type: 'event:совсем-новый' }));
    expect(unknown.ok && 'unknownType' in unknown && unknown.unknownType).toBe('event:совсем-новый');
    // битый кадр v1 остаётся битым
    expect(any(env({ sessionId: sid, type: 'event:session.state', state: 'idle' })).ok).toBe(false);
  });
});

describe('v2: лимиты', () => {
  it('константы сцеплены: элемент ≤ страница ≤ кадр; первый элемент страницы всегда влезает', () => {
    expect(FEED_ITEM_MAX_BYTES).toBeLessThan(FEED_PAGE_BUDGET_BYTES);
    expect(FEED_PAGE_BUDGET_BYTES).toBeLessThan(MAX_FRAME_BYTES);
    expect(2 * FEED_PREVIEW_MAX_BYTES + FEED_EDIT_MAX_BYTES + 3 * FEED_TEXT_MAX).toBeLessThan(FEED_ITEM_MAX_BYTES); // текст ≤ 3 байт на символ
    expect(FEED_PAGE_MAX).toBeGreaterThanOrEqual(FEED_PAGE_DEFAULT);
    expect(DELTA_BATCH_MAX_BYTES).toBeLessThan(FEED_PAGE_BUDGET_BYTES);
    expect(PONG_TIMEOUT_MS).toBeLessThanOrEqual(25_000);
    expect(PING_CLIENT_MS * PING_CLIENT_MISSES_MAX + PING_CLIENT_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
  });

  it('превью, хунки и тексты режутся полями: сверх лимита — SCHEMA', () => {
    const big = (n: number) => 'x'.repeat(n);
    expect(feedItemSchema.safeParse(toolItem({ input: { file: big(FEED_PREVIEW_MAX_BYTES) } })).success).toBe(false);
    expect(feedItemSchema.safeParse(toolItem({ result: { out: big(FEED_PREVIEW_MAX_BYTES) } })).success).toBe(false);
    expect(feedItemSchema.safeParse(text('t', 1, big(FEED_TEXT_MAX + 1))).success).toBe(false);
    const line = () => ({ t: 'add', text: big(FEED_TEXT_MAX) }); // строка на пределе — 16K символов
    const editOf = (n: number) => ({ path: 'a.ts', added: n, removed: 0, hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: n, lines: Array.from({ length: n }, line) }] });
    expect(editSchema.safeParse(editOf(2)).success).toBe(true); // 32K символов — в лимите хунок
    expect(editSchema.safeParse(editOf(3)).success).toBe(false); // 48K символов + обёртка — за лимитом
    expect(frameBytes(ack('c', feedChunkDataSchema.parse({ sessionId: sid, itemId: 'toolu_01A', part: 'result', offset: 0, total: 1, chunk: 'я'.repeat(FEED_CHUNK_MAX_CHARS), eof: false })))).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(feedChunkDataSchema.safeParse({ sessionId: sid, itemId: 'toolu_01A', part: 'result', offset: 0, total: 1, chunk: big(FEED_CHUNK_MAX_CHARS + 1), eof: false }).success).toBe(false);
  });

  it('элемент на пределе полевых лимитов проходит схему и влезает в лимит элемента — тяжелее по полям не собрать', () => {
    const x = (n: number) => 'x'.repeat(n);
    const atCap = () => x(FEED_PREVIEW_MAX_BYTES - 2); // голая строка-превью: с кавычками JSON ровно в лимите
    const edit = {
      path: 'a.ts', added: 3, removed: 0,
      hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 3, lines: [
        { t: 'add', text: x(FEED_TEXT_MAX) }, { t: 'add', text: x(FEED_TEXT_MAX) }, { t: 'add', text: x(FEED_EDIT_MAX_BYTES - 2 * FEED_TEXT_MAX - 400) },
      ] }],
    };
    const worst = toolItem({ input: atCap(), result: atCap(), output: 'я'.repeat(FEED_TEXT_MAX), edit });
    const r = eventFeedItem.safeParse(env({ sessionId: sid, seq: 99, type: 'event:feed.item', item: worst }));
    expect(r.success).toBe(true);
    expect(frameBytes(edit)).toBeGreaterThan(FEED_EDIT_MAX_BYTES - 1024);
    expect(frameBytes(worst)).toBeGreaterThan(2 * FEED_PREVIEW_MAX_BYTES + FEED_EDIT_MAX_BYTES - 2048);
    expect(frameBytes(worst)).toBeLessThanOrEqual(FEED_ITEM_MAX_BYTES);
    expect(fitsFrame(env({ sessionId: sid, seq: 99, type: 'event:feed.item', item: worst }))).toBe(true);
    // ровно на границе проходит, за границей — нет
    expect(feedItemSchema.safeParse(toolItem({ input: atCap() })).success).toBe(true);
    expect(feedItemSchema.safeParse(toolItem({ input: x(FEED_PREVIEW_MAX_BYTES - 1) })).success).toBe(false);
  });

  it('страница: не больше 200 элементов и limit ≤ 200; кадр с максимальной страницей — не больше 256 КБ', () => {
    const many = Array.from({ length: 300 }, (_, i) => text(`t${i}`, i + 1, 'строка '.repeat(20)));
    expect(feedPageDataSchema.safeParse({ sessionId: sid, items: many.slice(0, FEED_PAGE_MAX + 1), next: null, lastSeq: 300 }).success).toBe(false);
    expect(parseFrameV2(env({ id: 'p', sessionId: sid, type: 'cmd:feed.page', limit: FEED_PAGE_MAX + 1 })).ok).toBe(false);
    const page = fitFeedPage(many, { limit: FEED_PAGE_MAX });
    expect(page.items).toHaveLength(FEED_PAGE_MAX);
    expect(fitsFrame(ack('p', { sessionId: sid, ...page }))).toBe(true);
  });

  it('страница режется по байтам, а не только по числу: тяжёлые элементы — меньше, кадр в лимите, курсор продолжения', () => {
    const heavy = Array.from({ length: 120 }, (_, i) => text(`h${i}`, i + 1, 'я'.repeat(FEED_TEXT_MAX))).reverse(); // ~32 КБ каждая, новыми вперёд
    const page = fitFeedPage(heavy, { limit: FEED_PAGE_MAX });
    expect(page.items.length).toBeGreaterThan(1);
    expect(page.items.length).toBeLessThan(heavy.length);
    expect(page.bytes).toBeLessThanOrEqual(FEED_PAGE_BUDGET_BYTES);
    expect(fitsFrame(ack('p', { sessionId: sid, ...page }))).toBe(true);
    expect(page.items[0]!.seq).toBe(120 - page.items.length + 1); // самые новые, старые → новые
    expect(decodeFeedCursor(page.next!)).toEqual({ seq: page.items[0]!.seq, id: page.items[0]!.id });
  });

  it('страница не пустая, даже если первый элемент тяжелее бюджета; пустая лента — пустая страница без курсора', () => {
    const oversized = [{ ...toolItem(), data: { ...toolItem().data, note: 'z'.repeat(FEED_PAGE_BUDGET_BYTES) } } as unknown as FeedItem];
    const page = fitFeedPage(oversized, { limit: 10, budgetBytes: 1024 });
    expect(page.items).toHaveLength(1);
    expect(page.next).toBe(encodeFeedCursor(41, 'toolu_01A'));
    expect(fitFeedPage([]).next).toBeNull();
  });

  it('лимит кадра считается по JSON в UTF-8, до сжатия', () => {
    expect(fitsFrame({ s: 'a'.repeat(MAX_FRAME_BYTES - 10) })).toBe(true);
    expect(fitsFrame({ s: 'a'.repeat(MAX_FRAME_BYTES) })).toBe(false);
    expect(frameBytes('я')).toBe(4); // кавычки + 2 байта
  });
});

describe('v2: снапшот и страница истории', () => {
  const page = fitFeedPage(itemsByKind.slice().reverse());

  it('снапшот разбирается: состояние, висящие карточки, lastSeq, хвост, курсор, печать', () => {
    const { queue: _queue, ...bare } = summary;
    const snap = {
      sessionId: sid, lastSeq: 900,
      session: { ...bare, state: 'waiting_permission', needs: 'Bash' },
      // какие карточки висят; сами карточки — кадрами permission.request после ack подписки (§4.1)
      permissions: [{ requestId: 'p1', seq: 890 }, { requestId: 'p2', seq: 895 }],
      items: page.items, next: page.next,
      partial: { itemId: 'm7_0', kind: 'text', text: 'печатаю' },
    };
    expect(snapshotSchema.safeParse(snap).success).toBe(true);
    expect(snapshotSchema.safeParse({ ...snap, partial: null, permissions: [], items: [], next: null }).success).toBe(true);
    // новорождённая или перенесённая сессия без событий: lastSeq −1 — как в ack подписки (иначе открыть её сразу после session.new нельзя)
    expect(snapshotSchema.safeParse({ ...snap, lastSeq: -1, items: [], next: null, partial: null, permissions: [] }).success).toBe(true);
    expect(snapshotSchema.safeParse({ ...snap, lastSeq: -2, items: [], next: null }).success).toBe(false);
    expect(snapshotSchema.safeParse({ ...snap, permissions: [{ requestId: 'p1', toolName: 'Bash', input: {} }] }).success).toBe(false); // без seq карточки
    expect(snapshotSchema.safeParse({ ...snap, permissions: Array.from({ length: 51 }, (_, i) => ({ requestId: `p${i}`, seq: i })) }).success).toBe(false);
    expect(fitsFrame(ack('n1', snap))).toBe(true);
    // очередь в снапшоте не едет: в сводке снапшота ключа queue нет (она приходит кадром session.queue)
    const withQueue = snapshotSchema.parse({ ...snap, session: summary });
    expect(withQueue.session).not.toHaveProperty('queue');
  });

  it('приёмка: снапшот влезает в кадр по построению — и это держит схема, а не только fitFeedPage', () => {
    const x = (n: number) => 'x'.repeat(n);
    const atCap = () => x(FEED_PREVIEW_MAX_BYTES - 2);
    // элемент на пределе полевых лимитов (как в тесте лимитов): первый элемент страницы берётся всегда
    const worst = toolItem({
      input: atCap(), result: atCap(), output: 'я'.repeat(FEED_TEXT_MAX),
      edit: {
        path: 'a.ts', added: 3, removed: 0,
        hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 3, lines: [
          { t: 'add', text: x(FEED_TEXT_MAX) }, { t: 'add', text: x(FEED_TEXT_MAX) }, { t: 'add', text: x(FEED_EDIT_MAX_BYTES - 2 * FEED_TEXT_MAX - 400) },
        ] }],
      },
    });
    expect(frameBytes(worst)).toBeGreaterThan(140 * 1024); // все тяжёлые поля на пределе
    expect(frameBytes(worst)).toBeLessThanOrEqual(FEED_ITEM_MAX_BYTES);
    const { queue: _queue, ...bare } = summary;
    const base = { sessionId: sid, lastSeq: 900, session: bare, next: null };
    const cards = Array.from({ length: 50 }, (_, i) => ({ requestId: `p${i}`, seq: 800 + i }));
    const partial3 = { itemId: 'm7_0', kind: 'text', text: '漢'.repeat(FEED_TEXT_MAX) }; // 48 КБ
    // худший снапшот: элемент на пределе + печать + 50 карточек — в кадре (первый элемент берётся всегда)
    const heavy = fitFeedPage([worst], { budgetBytes: SNAPSHOT_PAGE_BUDGET_BYTES });
    const worstSnap = { ...base, items: heavy.items, permissions: cards, partial: partial3 };
    expect(worstSnap.items).toHaveLength(1);
    expect(fitsFrame(ack('n1', worstSnap))).toBe(true);
    expect(snapshotSchema.safeParse(worstSnap).success).toBe(true);
    // хвост из тяжёлых текстов с бюджетом снапшота + печать + карточки — влезает, элементов много
    const texts = Array.from({ length: 120 }, (_, i) => text(`h${i}`, i + 1, '漢'.repeat(FEED_TEXT_MAX))).reverse(); // по 48 КБ
    const fits = { ...base, items: fitFeedPage(texts, { budgetBytes: SNAPSHOT_PAGE_BUDGET_BYTES }).items, permissions: cards, partial: partial3 };
    expect(fits.items.length).toBeGreaterThan(1);
    expect(snapshotSchema.safeParse(fits).success).toBe(true);
    // с бюджетом страницы истории (200 КБ) тот же хвост влезает впритык (~250 КБ) — на длинную сводку места нет,
    // поэтому у снапшота свой бюджет; хвост тяжелее кадра (два элемента на пределе) схема отвергает
    const tight = { ...base, items: fitFeedPage(texts).items, permissions: cards, partial: partial3 };
    expect(frameBytes(ack('n1', tight))).toBeGreaterThan(MAX_FRAME_BYTES - 16 * 1024); // запас около 8 КБ
    expect(snapshotSchema.safeParse(tight).success).toBe(true);
    const over = { ...base, items: [worst, { ...worst, id: 'toolu_01B', data: { ...worst.data, callId: 'toolu_01B' } }], permissions: [], partial: null };
    expect(frameBytes(ack('n1', over))).toBeGreaterThan(MAX_FRAME_BYTES);
    expect(snapshotSchema.safeParse(over).success).toBe(false);
    // страница истории тяжелее кадра — тоже SCHEMA (два элемента на пределе)
    expect(feedPageDataSchema.safeParse({ sessionId: sid, items: [worst, { ...worst, id: 'toolu_01B', callId: 'toolu_01B' }], next: null, lastSeq: 1 }).success).toBe(false);
  });

  it('ack подписки: все три исхода разбираются', () => {
    const base = { sessionId: sid, mode: 'live', lastSeq: 900, partial: null };
    expect(subscribeAckDataSchema.safeParse({ ...base, resume: { kind: 'live', fromSeq: 900 } }).success).toBe(true);
    expect(subscribeAckDataSchema.safeParse({ ...base, resume: { kind: 'catchup', fromSeq: 120, toSeq: 900, events: 40 } }).success).toBe(true);
    for (const reason of ['no-cursor', 'ahead', 'hole', 'too-far', 'no-journal']) {
      expect(subscribeAckDataSchema.safeParse({ ...base, resume: { kind: 'snapshot', reason } }).success).toBe(true);
    }
    expect(subscribeAckDataSchema.safeParse({ ...base, resume: { kind: 'snapshot', reason: 'потому' } }).success).toBe(false);
    expect(subscribeAckDataSchema.safeParse({ ...base, resume: { kind: 'catchup', fromSeq: 1 } }).success).toBe(false);
  });

  it('upsert применяется только новее: дубль догона и опоздавший кадр поверх снапшота — stale', () => {
    const store = new Map<string, FeedItem>();
    expect(applyUpsert(store, { ...toolItem(), v: 2 })).toBe('created');
    expect(applyUpsert(store, { ...toolItem(), v: 1 })).toBe('stale'); // старая версия (результат ещё не приклеен)
    expect(applyUpsert(store, { ...toolItem(), v: 2 })).toBe('stale'); // дубль
    expect(store.get('toolu_01A')?.v).toBe(2);
    const v3 = { ...toolItem(), v: 3, data: { ...toolItem().data, durationMs: 15 } } as FeedItem;
    expect(applyUpsert(store, v3)).toBe('updated');
    expect(store.get('toolu_01A')).toEqual(v3);
  });

  it('открытие с кнопкой «раньше»: страницы по курсору без дыр и наложений, в конце — короткая страница', () => {
    const all = Array.from({ length: 125 }, (_, i) => text(`t${i}`, i + 1));
    const store = new Map<string, FeedItem>();
    let before: string | null | undefined = undefined;
    let pages = 0;
    const sizes: number[] = [];
    for (;;) {
      const cursor = before === undefined ? null : decodeFeedCursor(before)!;
      const newestFirst = all.slice().reverse().filter((it) => cursor === null || it.seq < cursor.seq);
      const p = fitFeedPage(newestFirst);
      for (const it of p.items) expect(applyUpsert(store, it)).toBe('created'); // ни одного повтора
      sizes.push(p.items.length);
      pages += 1;
      if (p.next === null || p.items.length < FEED_PAGE_DEFAULT) break;
      before = p.next;
      if (pages > 10) break;
    }
    expect(sizes).toEqual([50, 50, 25]);
    expect(store.size).toBe(125);
    expect(sortFeed([...store.values()]).map((i) => i.seq)).toEqual(all.map((i) => i.seq));
  });

  it('курсор: roundtrip, только seq:id, мусор — SCHEMA', () => {
    expect(decodeFeedCursor(encodeFeedCursor(41, 'toolu_01A'))).toEqual({ seq: 41, id: 'toolu_01A' });
    expect(decodeFeedCursor('41')).toBeNull();
    expect(feedCursorSchema.safeParse('41:toolu 01A').success).toBe(false);
    expect(feedCursorSchema.nullable().safeParse(null).success).toBe(true);
    expect(feedCursorSchema.safeParse(null).success).toBe(false);
    expect(parseFrameV2(env({ id: 'p', sessionId: sid, type: 'cmd:feed.page', before: 'середина' })).ok).toBe(false);
    const badId = parseFrameV2(env({ sessionId: sid, seq: 1, type: 'event:feed.item', item: { ...itemsByKind[1], id: 'с пробелом' } }));
    expect(!badId.ok && badId.code === 'SCHEMA').toBe(true);
  });
});

describe('v2: батч дельт', () => {
  const frameOf = (b: { sessionId: string; parts: unknown[]; reason: string }) => env({ sessionId: b.sessionId, seq: 899, type: 'event:feed.delta', parts: b.parts });

  it('окно 40 мс: дельты копятся и уходят одним батчем; окно живёт от первой дельты', () => {
    vi.useFakeTimers();
    const got: unknown[] = [];
    const b = new DeltaBatcher((x) => got.push(x));
    b.push(sid, { itemId: 'm1_0', kind: 'text', delta: 'при' });
    vi.advanceTimersByTime(DELTA_WINDOW_MS - 5);
    b.push(sid, { itemId: 'm1_0', kind: 'text', delta: 'вет' });
    expect(got).toHaveLength(0);
    vi.advanceTimersByTime(5);
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ sessionId: sid, reason: 'window', parts: [{ delta: 'при' }, { delta: 'вет' }] });
    expect(eventFeedDelta.safeParse(frameOf(got[0] as never)).success).toBe(true);
    expect(b.pendingBytes(sid)).toBe(0);
  });

  it('окно ограничено 30–50 мс, что бы ни попросили', () => {
    vi.useFakeTimers();
    for (const [asked, real] of [[10, 30], [500, DELTA_WINDOW_MAX_MS], [45, 45]] as const) {
      const got: unknown[] = [];
      const b = new DeltaBatcher((x) => got.push(x), { windowMs: asked });
      b.push(sid, { itemId: 'x', kind: 'text', delta: 'a' });
      vi.advanceTimersByTime(real - 1);
      expect(got, `окно ${asked}`).toHaveLength(0);
      vi.advanceTimersByTime(1);
      expect(got, `окно ${asked}`).toHaveLength(1);
    }
  });

  it('потолок по байтам: батч уходит сразу, не дожидаясь окна', () => {
    vi.useFakeTimers();
    const got: unknown[] = [];
    const b = new DeltaBatcher((x) => got.push(x));
    b.push(sid, { itemId: 'x', kind: 'text', delta: 'я'.repeat(DELTA_BATCH_MAX_BYTES / 2 - 10) });
    expect(got).toHaveLength(0);
    b.push(sid, { itemId: 'x', kind: 'text', delta: 'я'.repeat(DELTA_BATCH_MAX_BYTES / 2 - 10) }); // 2 байта на символ
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ reason: 'size' });
    vi.advanceTimersByTime(DELTA_WINDOW_MS);
    expect(got).toHaveLength(1); // таймер снят — пустого батча нет
  });

  it('сброс перед неделитовым событием: батч не встаёт после события, случившегося позже его дельт', () => {
    vi.useFakeTimers();
    const log: string[] = [];
    const b = new DeltaBatcher((x) => { log.push(`delta:${x.reason}:${x.parts.map((p) => p.delta).join('')}`); });
    b.push(sid, { itemId: 'm1_0', kind: 'text', delta: 'при' });
    b.flush(sid, 'block-end');
    log.push('event:message.assistant');
    b.push(sid, { itemId: 'm1_1', kind: 'text', delta: 'до' });
    b.flush(sid, 'turn-end');
    log.push('event:turn.result');
    expect(log).toEqual(['delta:block-end:при', 'event:message.assistant', 'delta:turn-end:до', 'event:turn.result']);
  });

  it('сессии независимы; конец хода и остановка сервера сбрасывают всё; выброшенное не уходит', () => {
    vi.useFakeTimers();
    const got: Array<{ sessionId: string; reason: string; parts: unknown[] }> = [];
    const b = new DeltaBatcher((x) => got.push({ ...x, parts: x.parts }));
    b.push(sid, { itemId: 'a', kind: 'text', delta: '1' });
    b.push(sid2, { itemId: 'b', kind: 'thinking', delta: '2' });
    vi.advanceTimersByTime(DELTA_WINDOW_MS);
    expect(got.map((g) => g.sessionId).sort()).toEqual([sid, sid2].sort());
    b.push(sid, { itemId: 'a', kind: 'text', delta: '3' });
    b.push(sid2, { itemId: 'b', kind: 'thinking', delta: '4' });
    b.drop(sid);
    b.flushAll('shutdown');
    expect(got.slice(2)).toEqual([{ sessionId: sid2, reason: 'shutdown', parts: [{ itemId: 'b', kind: 'thinking', delta: '4' }] }]);
    expect(b.pendingBytes(sid)).toBe(0);
  });

  it('пустой батч не отправляется; части одного батча — разных видов и блоков; потолок по байтам режет поток на батчи', () => {
    vi.useFakeTimers();
    let sent = 0;
    const b = new DeltaBatcher(() => { sent += 1; });
    b.flush(sid, 'block-end');
    vi.advanceTimersByTime(1000);
    expect(sent).toBe(0);
    const got: Array<{ parts: unknown[] }> = [];
    const c = new DeltaBatcher((x) => got.push(x), { maxBytes: 1024 });
    for (let i = 0; i < 1500; i++) c.push(sid, { itemId: `i${i % 3}`, kind: i % 2 ? 'output' : 'text', delta: 'x' });
    c.flushAll('shutdown');
    expect(got.reduce((n, g) => n + g.parts.length, 0)).toBe(1500); // ничего не потеряно
    expect(got.map((g) => g.parts.length)).toEqual([1024, 476]); // 1024 однобайтных дельты = потолок 1024 байт
    expect(got.every((g) => g.parts.length <= 2000)).toBe(true);
    for (const g of got) expect(eventFeedDelta.safeParse(frameOf({ ...g, sessionId: sid, reason: 'size' })).success).toBe(true);
  });
});

describe('v2: журнал на диске и «догон или снапшот»', () => {
  const journal = (o: Partial<JournalState> = {}): JournalState => ({ ok: true, firstSeq: 0, hole: null, ...o });

  it('решение подписки: таблица причин — в каком случае что', () => {
    const d = (o: Partial<Parameters<typeof resumeDecision>[0]>) => resumeDecision({ since: 100, lastSeq: 500, journal: journal(), pending: 40, ...o });
    expect(d({ since: undefined })).toEqual({ kind: 'snapshot', reason: 'no-cursor' });
    expect(d({ since: 501 })).toEqual({ kind: 'snapshot', reason: 'ahead' }); // сервер после kill -9 с отставшим реестром
    expect(d({ journal: journal({ ok: false }) })).toEqual({ kind: 'snapshot', reason: 'no-journal' });
    expect(d({ journal: journal({ firstSeq: null }) })).toEqual({ kind: 'snapshot', reason: 'no-journal' }); // сессия до журнала
    expect(d({ journal: journal({ firstSeq: null }), since: 500 })).toEqual({ kind: 'live', fromSeq: 500 }); // событий не было — нечего терять
    expect(d({ journal: journal({ firstSeq: null }), lastSeq: -1, pending: 0 })).toEqual({ kind: 'snapshot', reason: 'ahead' }); // у клиента курсор, а у сервера событий не было
    expect(d({ journal: journal({ hole: 300 }) })).toEqual({ kind: 'snapshot', reason: 'hole' });
    expect(d({ journal: journal({ hole: 300 }), since: 300 })).toEqual({ kind: 'catchup', fromSeq: 300, toSeq: 500, events: 40 }); // курсор выше потерянного хвоста — цел
    expect(d({ journal: journal({ firstSeq: 150 }) })).toEqual({ kind: 'snapshot', reason: 'too-far' }); // журнал начинается позже курсора
    expect(d({ journal: journal({ firstSeq: 101 }) })).toEqual({ kind: 'catchup', fromSeq: 100, toSeq: 500, events: 40 }); // впритык — цел
    expect(d({ pending: CATCHUP_MAX_EVENTS + 1 })).toEqual({ kind: 'snapshot', reason: 'too-far' }); // долгий перерыв — дешевле снапшот
    expect(d({ pending: CATCHUP_MAX_EVENTS })).toEqual({ kind: 'catchup', fromSeq: 100, toSeq: 500, events: CATCHUP_MAX_EVENTS });
    expect(d({ pending: 0 })).toEqual({ kind: 'live', fromSeq: 100 }); // дельты между — не считается догоном
    expect(d({ lastSeq: 100, pending: 0 })).toEqual({ kind: 'live', fromSeq: 100 });
  });

  it('потерянный хвост не выбирается поверх «клиент впереди»: порядок проверок — вперёд, журнал, дыра', () => {
    expect(resumeDecision({ since: 600, lastSeq: 500, journal: journal({ hole: 300 }), pending: 0 })).toEqual({ kind: 'snapshot', reason: 'ahead' });
    expect(resumeDecision({ since: 100, lastSeq: 500, journal: journal({ ok: false, hole: 300 }), pending: 10 })).toEqual({ kind: 'snapshot', reason: 'no-journal' });
  });

  it('запись журнала: событие с seq и реплика человека с seq; без seq или не того вида — не запись', () => {
    const e = journalRecordSchema.safeParse({ t: 'e', seq: 12, ts, f: { type: 'event:message.assistant', messageId: 'm1', block: { type: 'text', text: 'x' } } });
    expect(e.success).toBe(true);
    expect(journalRecordSchema.safeParse({ t: 'u', seq: 11, ts, text: 'погнали', clientTag: 'c1', status: 'queued' }).success).toBe(true);
    expect(journalRecordSchema.safeParse({ t: 'u', ts: 'погнали' }).success).toBe(false);
    expect(journalRecordSchema.safeParse({ t: 'e', ts, f: { type: 'event:stream.delta' } }).success).toBe(false); // seq обязателен
    expect(journalRecordSchema.safeParse({ t: 'x', seq: 1, ts }).success).toBe(false);
    expect(journalRecordSchema.safeParse('{not json').success).toBe(false);
  });

  it('дельты номеруются тем же счётчиком, но в журнал не идут: дыры между seq журнала — это дельты', () => {
    const records = [
      { t: 'e', seq: 10, ts, f: { type: 'event:message.assistant' } },
      { t: 'u', seq: 40, ts, text: 'дальше' },
      { t: 'e', seq: 41, ts, f: { type: 'event:message.assistant' } },
    ];
    for (const r of records) expect(journalRecordSchema.safeParse(r).success).toBe(true);
    const seqs = records.map((r) => r.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b)); // монотонно; 11–39 — дельты
  });
});

describe('v2: пульс и подписки — константы', () => {
  it('пульс не длиннее 25 с с каждой стороны; сторож клиента — как в 0.3.17', () => {
    expect(PING_CLIENT_MS).toBe(10_000);
    expect(PING_CLIENT_TIMEOUT_MS).toBe(10_000);
    expect(PING_CLIENT_MISSES_MAX).toBe(2);
    expect(PONG_TIMEOUT_MS).toBe(25_000);
    expect(v1.HELLO_FEATURES).toEqual(['ping', 'delegate-settings', 'server.settings']);
    expect(SUBSCRIPTION_MAX).toBeGreaterThan(0);
    expect(CLIENT_HARD_GRACE_MS).toBeGreaterThan(0);
  });
});

describe('event:hello на уровне 2 — без списков (3.5)', () => {
  const server = { version: '0.4.0', uptimeMs: 5 };
  const hello = (raw: unknown, fallback?: Parameters<typeof parseFrameV2>[1]) => {
    const r = parseFrameV2(raw, fallback);
    if (!r.ok || !('frame' in r)) throw new Error(`hello не разобрался: ${JSON.stringify(r)}`);
    return r.frame as Record<string, unknown>;
  };
  it('рукопожатие уровня 2: hello без sessions разбирается, поля списков отсутствуют', () => {
    const f = hello({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:hello', server });
    expect(f['server']).toEqual(server);
    expect('sessions' in f).toBe(false);
  });
  it('от старого сервера — со списками в форме v1 (очередь с base64 не теряется), запасной не нужен', () => {
    const fallback = vi.fn(() => ({ ok: true as const, unknownType: 'x', raw: 1 }));
    const session = { id: sid, name: 'сессия', state: 'idle', queue: [{ id: 'q1', text: 'привет', images: ['AAAA'], ts, sent: false }] };
    const f = hello({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:hello', server, sessions: [session], profiles: [] }, fallback);
    expect(f['sessions']).toEqual([session]);
    expect(fallback).not.toHaveBeenCalled();
  });
  it('битый hello — ошибка схемы, не unknownType', () => {
    const r = parseFrameV2({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:hello' });
    expect(r).toMatchObject({ ok: false, code: 'SCHEMA' });
  });
});

// ─── Устройства: права, реестр, спаривание (срез 2 «Доступ», §3.2–3.4) ──────

describe('v2: ключ устройства — WebCrypto, отпечаток, вызов-подпись (device.ts)', () => {
  it('пара ключей: приватный неисвлекаемый, отпечаток — sha-256 публичного ключа (SPKI), 64 hex, стабильный', async () => {
    const keys = await device.generateDeviceKey();
    expect(keys.privateKey.extractable).toBe(false);
    expect(keys.privateKey.usages).toEqual(['sign']);
    expect(keys.publicKey.usages).toEqual(['verify']);
    await expect(crypto.subtle.exportKey('pkcs8', keys.privateKey)).rejects.toThrow(); // ключ не покидает устройство
    const spki = await device.exportDeviceKey(keys.publicKey);
    expect(spki).toHaveLength(124); // 91 байт DER
    const fpA = await device.deviceFingerprint(spki);
    expect(fpA).toMatch(/^[a-f0-9]{64}$/);
    expect(await device.deviceFingerprint(spki)).toBe(fpA);
    expect(await device.deviceFingerprint(device.base64ToBytes(spki)!)).toBe(fpA);
    expect(createHash('sha256').update(Buffer.from(spki, 'base64')).digest('hex')).toBe(fpA); // то же, что node:crypto
    await expect(device.deviceFingerprint('не base64')).rejects.toThrow(); // не ключ — исключение: вызывающий решает, чем это станет
  });

  it('подпись вызова проверяется своим ключом и только им: чужой nonce, чужой ключ, битая подпись — false', async () => {
    const keys = await device.generateDeviceKey();
    const other = await device.generateDeviceKey();
    const spki = await device.exportDeviceKey(keys.publicKey);
    const sig = await device.signDeviceNonce(keys.privateKey, nonce);
    expect(device.base64ToBytes(sig)).toHaveLength(64); // r‖s — как отдаёт WebCrypto
    expect(await device.verifyDeviceNonce(spki, nonce, sig)).toBe(true);
    expect(await device.verifyDeviceNonce(spki, `${nonce}0`, sig)).toBe(false);
    expect(await device.verifyDeviceNonce(await device.exportDeviceKey(other.publicKey), nonce, sig)).toBe(false);
    const tampered = device.base64ToBytes(sig)!;
    tampered[10] = (tampered[10] ?? 0) ^ 1;
    expect(await device.verifyDeviceNonce(spki, nonce, device.bytesToBase64(tampered))).toBe(false);
    // что подписано — ровно perimeter-hello-v2:<nonce>: подпись над другим текстом (даже без двоеточия) не проходит
    const rawSign = async (text: string): Promise<string> => device.bytesToBase64(new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, new TextEncoder().encode(text))));
    expect(await device.verifyDeviceNonce(spki, nonce, await rawSign(`${v2.DEVICE_AUTH_MESSAGE}:${nonce}`))).toBe(true);
    expect(await device.verifyDeviceNonce(spki, nonce, await rawSign(`${v2.DEVICE_AUTH_MESSAGE} ${nonce}`))).toBe(false);
    expect(await device.verifyDeviceNonce(spki, nonce, await rawSign(nonce))).toBe(false);
    // мусор вместо base64 или ключа — false, не исключение
    expect(await device.verifyDeviceNonce(spki, nonce, '***')).toBe(false);
    expect(await device.verifyDeviceNonce(spki, nonce, 'AAAA')).toBe(false);
    expect(await device.verifyDeviceNonce('не ключ', nonce, sig)).toBe(false);
    // не P-256 — ключ не импортируется, отказ один
    const p384 = generateKeyPairSync('ec', { namedCurve: 'secp384r1' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    expect(await device.verifyDeviceNonce(p384, nonce, sig)).toBe(false);
  });

  it('DER-подпись (node:crypto) принимается тоже: derToRaw и сверка с WebCrypto', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    const spki = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
    const data = Buffer.from(`${v2.DEVICE_AUTH_MESSAGE}:${nonce}`);
    const der = nodeSign('sha256', data, privateKey); // DER
    expect(der[0]).toBe(0x30);
    expect(await device.verifyDeviceNonce(spki, nonce, der.toString('base64'))).toBe(true);
    expect(await device.verifyDeviceNonce(spki, 'другой вызов', der.toString('base64'))).toBe(false);
    // DER → r‖s даёт ту же подпись, что WebCrypto для того же ключа (детерминизм ECDSA у OpenSSL — нет: сверяем через verify)
    const raw = device.derToRaw(new Uint8Array(der))!;
    expect(raw).toHaveLength(64);
    const key = await device.importDeviceKey(spki);
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw as BufferSource, data)).toBe(true);
    // целые с ведущим нулём знака и короче 32 байт — добираются слева
    // r = 00 01 02 (ведущий ноль знака), s = 00 ff — оба короче 32 байт: добираются нулями слева
    const pad = device.derToRaw(new Uint8Array([0x30, 0x09, 0x02, 0x03, 0x00, 0x01, 0x02, 0x02, 0x02, 0x00, 0xff]));
    expect(pad && [...pad.slice(0, 32)]).toEqual([...new Uint8Array(30), 1, 2]);
    expect(pad?.[63]).toBe(0xff);
    expect(device.derToRaw(new Uint8Array([0x30, 0x08, 0x02, 0x03, 0x00, 0x01, 0x02, 0x02, 0x00, 0xff]))).toBeNull(); // длина SEQUENCE не сходится
    expect(device.derToRaw(new Uint8Array([0x31, 0x06, 0x02, 0x01, 0x01, 0x02, 0x01, 0x02]))).toBeNull(); // не SEQUENCE
    expect(device.derToRaw(new Uint8Array([0x30, 0x07, 0x02, 0x01, 0x01, 0x02, 0x02, 0x01]))).toBeNull(); // длина не сходится
    expect(device.derToRaw(new Uint8Array(8))).toBeNull();
  });
});

describe('v2: ссылка спаривания и код сверки', () => {
  it('секрет и pairId — во фрагменте; ссылка разбирается обратно; не ссылка — null', () => {
    const secret = device.newPairSecret();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(device.newPairSecret()).not.toBe(secret);
    expect(device.isValidPairSecret(secret)).toBe(true);
    expect(device.isValidPairSecret(`${secret}=`)).toBe(false);
    expect(device.isValidPairSecret('')).toBe(false);
    const url = device.pairLinkUrl('https://perimeter.example/', '6f1c2d3e-aaaa-4bbb-8ccc-1234567890ab', secret);
    expect(url).toBe(`https://perimeter.example/pair#p=6f1c2d3e-aaaa-4bbb-8ccc-1234567890ab&s=${secret}`);
    // адрес с путём и кириллический домен — каноническая форма (punycode, как в адресной строке), путь долой
    expect(device.pairLinkUrl('https://периметр.рф/пульт/', 'p', 's')).toMatch(/^https:\/\/xn--[a-z0-9.-]+\/pair#p=p&s=s$/);
    expect(device.pairLinkUrl('https://Perimeter.Example:443/', 'p', 's')).toBe('https://perimeter.example/pair#p=p&s=s');
    expect(url.split('?')[0]).toBe(url); // в адресе до фрагмента ничего секретного — в журналах прокси только /pair
    expect(device.parsePairLink(url)).toEqual({ pairId: '6f1c2d3e-aaaa-4bbb-8ccc-1234567890ab', secret });
    expect(device.parsePairLink(`#p=6f1c2d3e-aaaa-4bbb-8ccc-1234567890ab&s=${secret}`)).toEqual({ pairId: '6f1c2d3e-aaaa-4bbb-8ccc-1234567890ab', secret });
    expect(device.parsePairLink('https://perimeter.example/pair')).toBeNull();
    expect(device.parsePairLink('https://perimeter.example/pair#p=only')).toBeNull();
    expect(device.parsePairLink('https://perimeter.example/pair?s=' + secret)).toBeNull(); // секрет в запросе — не ссылка спаривания
  });

  it('кадры спаривания: join — до hello, с секретом и ключом; confirm — с правами; событие пульту; ack hello называет устройство', () => {
    expect(PAIR_TTL_MS).toBe(5 * 60_000);
    const joined = parsed(parseFrameV2(cmdSamples.find((s) => (s as { type: string }).type === 'cmd:device.pair.join')));
    expect(joined).toMatchObject({ type: 'cmd:device.pair.join', pairId: 'pair_1', secret: 'k'.repeat(43), pubkey: PUBKEY, name: 'Телефон · PWA', platform: 'iOS · Safari' });
    const bad = (extra: Record<string, unknown>) => cmdDevicePairJoin.safeParse(env({ id: 'j', type: 'cmd:device.pair.join', pairId: 'pair_1', secret: 'k'.repeat(43), pubkey: PUBKEY, ...extra })).success;
    expect(bad({ secret: 'коротко' })).toBe(false);
    expect(bad({ pubkey: 'не ключ' })).toBe(false);
    expect(bad({ name: '' })).toBe(false);
    expect(bad({ platform: 'x'.repeat(41) })).toBe(false);
    expect(cmdDevicePairConfirm.safeParse(env({ id: 'c', type: 'cmd:device.pair.confirm', pairId: 'pair_1' })).success).toBe(true);
    expect(cmdDevicePairConfirm.safeParse(env({ id: 'c', type: 'cmd:device.pair.confirm', pairId: 'pair_1', rights: ['read', 'admin'] })).success).toBe(true); // допустимость admin решает сервер
    expect(cmdDevicePairConfirm.safeParse(env({ id: 'c', type: 'cmd:device.pair.confirm', pairId: 'pair_1', rights: [] })).success).toBe(false);
    const ev = parsed<{ pair: { phase: string; device?: unknown } }>(parseFrameV2(eventSamples[5]));
    expect((parsed(parseFrameV2(eventSamples[4])) as { pair: { phase: string } }).pair.phase).toBe('started');
    expect(ev?.pair).toEqual({ pairId: 'pair_1', phase: 'joined', code: '042917', expiresAt: ts + PAIR_TTL_MS, device: { name: 'Телефон · PWA', platform: 'iOS · Safari' } });
    expect(parseFrameV2(env({ seq: 0, type: 'event:device.pair', pair: { pairId: 'p', phase: 'unknown' } })).ok).toBe(false);
    expect(parseFrameV2(env({ seq: 0, type: 'event:device.pair', pair: { pairId: 'p', phase: 'joined', code: '12345' } })).ok).toBe(false);
    expect(device.formatPairCode(42917)).toBe('042917');
    expect(device.formatPairCode(0)).toBe('000000');
    const ackData = helloAck({ proto: 2, features: ['device.auth'], device: { id: fp, name: 'Телефон · PWA', rights: ['read', 'write', 'perm'] } });
    expect(ackData).toEqual({ level: 2, features: ['device.auth'], device: { id: fp, name: 'Телефон · PWA', rights: ['read', 'write', 'perm'] } });
    expect(helloAck({ proto: 2, features: ['ping'] })).toEqual({ level: 2, features: ['ping'] }); // локальному полей устройства нет
    expect(helloAck({ proto: 2, device: { id: fp, name: 'x', rights: [] } })).toEqual({ level: 1, features: [] }); // битое устройство — весь ack битый, безопасный путь
    expect(v2.helloAckDataSchema.safeParse({ device: { id: fp, name: 'x', rights: ['root'] } }).success).toBe(false);
  });
});

describe('v2: права устройств на команды (§3.4)', () => {
  it('каждая известная команда классифицирована; незнакомая — admin; рукопожатие, пульс и join — без права', () => {
    const known = new Set<string>([...KNOWN_CMD_TYPES, ...V2_CMD_TYPES]);
    expect(known.size).toBe(KNOWN_CMD_TYPES.length + V2_CMD_TYPES.length); // пересечений нет: hello в списках «только v2» не стоит
    expect(known.size).toBeGreaterThan(90);
    const classified = new Set(Object.keys(v2.COMMAND_RIGHTS));
    for (const t of known) {
      const right = rightFor(t);
      expect(right === null || v2.COMMAND_RIGHTS[t] === right, t).toBe(true);
      expect(['read', 'write', 'perm', 'admin', null]).toContain(right);
    }
    // классифицировано всё, кроме трёх свободных; свободные — только они
    expect([...known].filter((t) => !(t in v2.COMMAND_RIGHTS)).sort()).toEqual(['cmd:device.pair.join', 'cmd:hello', 'cmd:ping']);
    // в таблице нет лишнего: каждая строка — известная команда
    for (const t of classified) expect(known.has(t), t).toBe(true);
    expect(rightFor('cmd:из-будущего')).toBe('admin'); // новая команда не станет дырой
  });

  it('что читает, что пишет, что требует разрешения и что — только администратору', () => {
    expect(rightFor('cmd:message.send')).toBe('write');
    expect(rightFor('cmd:permission.respond')).toBe('perm');
    expect(rightFor('cmd:session.subscribe')).toBe('read');
    expect(rightFor('cmd:fs.read')).toBe('read');
    expect(rightFor('cmd:device.list')).toBe('read');
    for (const t of ['cmd:keys.list', 'cmd:mcp.list', 'cmd:profile.add', 'cmd:migrate.export', 'cmd:term.open', 'cmd:rb.open', 'cmd:storage.set', 'cmd:session.export',
      'cmd:device.pair.start', 'cmd:device.pair.confirm', 'cmd:device.pair.cancel', 'cmd:device.revoke']) expect(rightFor(t), t).toBe('admin');
    expect(DEVICE_DEFAULT_RIGHTS).toEqual(['read', 'write', 'perm']);
    expect(DEVICE_DEFAULT_RIGHTS).not.toContain('admin');
    expect(DEVICE_RIGHTS).toEqual(['read', 'write', 'perm', 'admin']);
    expect(ERROR_CODES_V2).toContain('PAIR_NOT_FOUND');
    expect(v2.CLOSE_CODES.DEVICE_REVOKED).toBe(4402);
    expect(SERVER_FEATURES).toContain('device.auth');
  });
});

describe('v2: перенос сессий между серверами (Э2-6) — кадры кусками', () => {
  const handle = '7d0b3b0e-6a8f-4f3e-9c2d-1a2b3c4d5e6f';
  const meta = { id: sid, name: 'Разбор', state: 'dead', needs: null, claudeSessionId: 'claude-7', cwd: '/home/yan/proj', archived: true, movedTo: 'VPS', model: 'glm-5.4', projectId: 'p1' };

  it('шесть команд разбираются парсером уровня 2 (иначе хаб молча выбросил бы их как незнакомые), v1-парсер их не знает', () => {
    const types = ['cmd:session.export.begin', 'cmd:session.export.read', 'cmd:session.export.release', 'cmd:session.import.begin', 'cmd:session.import.chunk', 'cmd:session.import.commit'];
    for (const t of types) {
      const s = cmdSamples.find((x) => (x as { type: string }).type === t)!;
      const r = parseFrameV2(s);
      expect(r.ok && !('unknownType' in r), t).toBe(true);
      expect(parseFrameV2(s, v1.parseFrame)).toEqual(r); // без запасного: v2-команда не уходит в v1
      const old = v1.parseFrame(s);
      expect(old.ok && 'unknownType' in old, `${t} уровню 1 — незнакомый`).toBe(true);
      expect(rightFor(t)).toBe('admin'); // как экспорт/импорт одним кадром
    }
    expect(V2_CMD_TYPES).toEqual(expect.arrayContaining(types));
  });

  it('кусок: ≤ TRANSFER_CHUNK_MAX байт → base64 ≤ TRANSFER_CHUNK_MAX_B64; кадр с максимальным куском влезает в 256 КБ с запасом', () => {
    expect(TRANSFER_CHUNK_MAX).toBe(128 * 1024);
    expect(TRANSFER_CHUNK_MAX_B64).toBe(174_764);
    const chunk = Buffer.alloc(TRANSFER_CHUNK_MAX, 0xff).toString('base64');
    expect(chunk.length).toBe(TRANSFER_CHUNK_MAX_B64);
    const frame = env({ id: 'k', type: 'cmd:session.import.chunk', handle, data: chunk });
    expect(fitsFrame(frame)).toBe(true);
    expect(MAX_FRAME_BYTES - frameBytes(frame)).toBeGreaterThan(64 * 1024); // запас на конверт и поля
    expect(CmdV2Schema.safeParse(frame).success).toBe(true);
    // тяжелее — SCHEMA (не FRAME_TOO_LARGE: предел держит схема, а не транспорт); base64 считает четверками, поэтому
    // +2 байта — уже длиннее (хост сверх того режет сам кусок по байтам)
    const over = Buffer.alloc(TRANSFER_CHUNK_MAX + 2, 1).toString('base64');
    expect(over.length).toBeGreaterThan(TRANSFER_CHUNK_MAX_B64);
    expect(CmdV2Schema.safeParse(env({ id: 'k', type: 'cmd:session.import.chunk', handle, data: over })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ id: 'k', type: 'cmd:session.import.chunk', handle, data: 'не base64!!' })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ id: 'k', type: 'cmd:session.import.chunk', handle, data: '' })).success).toBe(false);
    // чтение: length по усмотрению клиента, но не больше куска
    expect(CmdV2Schema.safeParse(env({ id: 'r', type: 'cmd:session.export.read', handle, offset: 0, length: TRANSFER_CHUNK_MAX })).success).toBe(true);
    expect(CmdV2Schema.safeParse(env({ id: 'r', type: 'cmd:session.export.read', handle, offset: 0, length: TRANSFER_CHUNK_MAX + 1 })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ id: 'r', type: 'cmd:session.export.read', handle, offset: -1 })).success).toBe(false);
  });

  it('import.begin: размер 1..TRANSFER_MAX_BYTES, sha256 — 64 hex, movedFrom обязателен; патч — не больше TRANSFER_PATCH_MAX_CHARS', () => {
    const base = { id: 'b', type: 'cmd:session.import.begin', name: 'Разбор', claudeSessionId: 'claude-7', sha256: 'a'.repeat(64), movedFrom: 'ноутбук' };
    expect(TRANSFER_MAX_BYTES).toBe(1024 * 1024 * 1024);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: 1 })).success).toBe(true);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: TRANSFER_MAX_BYTES })).success).toBe(true);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: 0 })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: TRANSFER_MAX_BYTES + 1 })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: 1.5 })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: 10, sha256: 'abc' })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: 10, sha256: 'A'.repeat(64) })).success).toBe(false); // только строчные hex
    const { movedFrom: _m, ...noFrom } = base;
    expect(CmdV2Schema.safeParse(env({ ...noFrom, bytes: 10 })).success).toBe(false);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: 10, patch: 'x'.repeat(TRANSFER_PATCH_MAX_CHARS) })).success).toBe(true);
    expect(CmdV2Schema.safeParse(env({ ...base, bytes: 10, patch: 'x'.repeat(TRANSFER_PATCH_MAX_CHARS + 1) })).success).toBe(false);
    // кадр с патчем на пределе — тяжёлый: тяжелее 256 КБ, но в предел транспорта (16 МиБ) влезает
    const heavy = env({ ...base, bytes: 10, patch: 'x'.repeat(TRANSFER_PATCH_MAX_CHARS) });
    expect(fitsFrame(heavy)).toBe(false);
    expect(frameBytes(heavy)).toBeLessThan(16 * 1024 * 1024);
  });

  it('ответы разбираются по своим схемам: begin экспорта (handle, bytes, sha256, headCommit, meta, chunkMax), read (data, offset, eof), commit (session)', () => {
    const begin = { handle, bytes: 2048, sha256: 'a'.repeat(64), headCommit: null, untracked: [], meta, chunkMax: TRANSFER_CHUNK_MAX };
    expect(exportBeginDataSchema.safeParse(begin).success).toBe(true);
    expect(parsed(parseFrameV2(ack('x1', begin)))).toMatchObject({ ok: true, data: { handle, chunkMax: TRANSFER_CHUNK_MAX } });
    expect(exportBeginDataSchema.safeParse({ ...begin, headCommit: 'b'.repeat(40), patch: '--- a\n', patchOmitted: true }).success).toBe(true);
    expect(exportBeginDataSchema.safeParse({ ...begin, meta: { ...meta, cwd: undefined } }).success).toBe(false); // cwd и claudeSessionId — обязательны: цели нужны для resume
    expect(exportBeginDataSchema.safeParse({ ...begin, headCommit: undefined }).success).toBe(false); // «не git» — явный null
    const read = { data: 'AAE=', offset: 0, bytes: 3, eof: false };
    expect(exportReadDataSchema.safeParse(read).success).toBe(true);
    expect(exportReadDataSchema.safeParse({ data: 'не base64', offset: 0, bytes: 3, eof: false }).success).toBe(false);
    expect(importBeginDataSchema.safeParse({ handle, chunkMax: TRANSFER_CHUNK_MAX }).success).toBe(true);
    expect(importChunkDataSchema.safeParse({ received: 131072 }).success).toBe(true);
    expect(importChunkDataSchema.safeParse({ received: -1 }).success).toBe(false);
    const commit = { sessionId: sid, session: { ...summary, state: 'dead', movedFrom: 'ноутбук' } };
    expect(importCommitDataSchema.safeParse(commit).success).toBe(true);
    expect(importCommitDataSchema.safeParse({ sessionId: sid, session: { name: 'без id и состояния' } }).success).toBe(false);
  });

  it('код refusal переноса — в ERROR_CODES_V2; возможность session.transfer — в SERVER_FEATURES (объявляет хост); ручка живёт 60 минут', () => {
    for (const c of ['SESSION_BUSY', 'EMPTY_SESSION', 'NO_TRANSCRIPT', 'UNKNOWN_PROJECT', 'UNKNOWN_PROFILE', 'PATCH_BASE_MISMATCH', 'PATCH_FAILED', 'IMPORT_FAILED', 'HANDLE_UNKNOWN', 'HANDLE_EXPIRED', 'SIZE_MISMATCH', 'SHA256_MISMATCH']) expect(ERROR_CODES_V2, c).toContain(c);
    expect(SERVER_FEATURES).toContain('session.transfer');
    expect(TRANSFER_TTL_MS).toBe(60 * 60_000);
  });
});

describe('v2: поиск по сессиям (Э3-7a)', () => {
  it('cmd:search.query разбирается парсером уровня 2, уровень 1 его не знает; право — read; возможность search объявляет хаб сам', () => {
    const r = parseFrameV2({ v: 1, ts, id: 'q', type: 'cmd:search.query', query: 'Ёжики', kinds: ['name', 'text', 'step'], limit: 100 });
    expect(r.ok && !('unknownType' in r) ? r.frame : undefined).toMatchObject({ type: 'cmd:search.query', query: 'Ёжики', kinds: ['name', 'text', 'step'], limit: 100 });
    const old = v1.parseFrame({ v: 1, ts, id: 'q', type: 'cmd:search.query', query: 'x' });
    expect(old.ok && 'unknownType' in old).toBe(true);
    expect(rightFor('cmd:search.query')).toBe('read');
    // настройки сервера «сколько живут сессии» (22.12): читать — как sys.stats, править — admin (локальному соединению — все права)
    expect(rightFor('cmd:server.settings')).toBe('read');
    expect(rightFor('cmd:server.settings.set')).toBe('admin');
    expect(V2_CMD_TYPES).toContain('cmd:search.query');
    expect(SERVER_FEATURES).toContain('search');
    // пустой запрос — валиден (ответ пуст); длиннее SEARCH_QUERY_MAX, неизвестный вид, limit больше потолка — не проходит схема
    expect(cmdSearchQuery.safeParse({ v: 1, ts, id: 'q', type: 'cmd:search.query', query: '' }).success).toBe(true);
    expect(cmdSearchQuery.safeParse({ v: 1, ts, id: 'q', type: 'cmd:search.query', query: 'я'.repeat(SEARCH_QUERY_MAX + 1) }).success).toBe(false);
    expect(cmdSearchQuery.safeParse({ v: 1, ts, id: 'q', type: 'cmd:search.query', query: 'x', kinds: ['kb'] }).success).toBe(false);
    expect(cmdSearchQuery.safeParse({ v: 1, ts, id: 'q', type: 'cmd:search.query', query: 'x', limit: SEARCH_LIMIT_MAX + 1 }).success).toBe(false);
    expect(cmdSearchQuery.safeParse({ v: 1, ts, id: 'q', type: 'cmd:search.query', query: 'x', limit: 0 }).success).toBe(false);
  });

  it('ответ: находки с разметкой сниппета (текст / совпадение), truncated и tookMs; больше SEARCH_LIMIT_MAX находок или пустой запрос — не схема', () => {
    const hit = { sessionId: sid, name: 'Редизайн клиента', projectId: 'p1', kind: 'text', snippet: [{ text: '…контекст ', hit: false }, { text: 'берётся', hit: true }], matches: 2, updatedAt: ts, seq: 41, itemId: 'b41' };
    expect(searchDataSchema.safeParse({ results: [hit, { ...hit, kind: 'name', itemId: undefined, seq: undefined }], truncated: false, tookMs: 3 }).success).toBe(true);
    expect(searchHitSchema.safeParse({ ...hit, kind: 'notice' }).success).toBe(false);
    expect(searchHitSchema.safeParse({ ...hit, sessionId: 'не uuid' }).success).toBe(false);
    expect(searchHitSchema.safeParse({ ...hit, snippet: [{ text: 'x', hit: 'yes' }] }).success).toBe(false);
    expect(searchHitSchema.safeParse({ ...hit, snippet: [{ text: 'x' }] }).success).toBe(false);
    expect(searchDataSchema.safeParse({ results: new Array(SEARCH_LIMIT_MAX + 1).fill(hit), truncated: true, tookMs: 1 }).success).toBe(false);
    expect(searchDataSchema.safeParse({ results: [], truncated: false }).success).toBe(false); // tookMs обязателен
  });
});
