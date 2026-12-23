// Журнал → предметы ленты (H0.4): те же виды и данные, что у читателя транскрипта и живой ленты.
import { describe, expect, it } from 'vitest';
import { PROTOCOL_VERSION, type Event } from '@perimeter/protocol';
import { RingBuffer } from '../ringbuffer.js';
import { feedItems, feedItemsWithTail } from './items.js';
import type { FeedRecord } from './journal.js';

const sid = '4265f11d-e860-47ad-9b54-306e22e68390';
/** Тело кадра без конверта; распределительно по объединению (Omit на union взял бы только общие поля). */
type Distribute<T> = T extends unknown ? Omit<T, 'v' | 'ts' | 'seq' | 'sessionId'> : never;
type Body = Distribute<Event>;
const ev = (seq: number, e: Body): Event =>
  ({ v: PROTOCOL_VERSION, ts: 1_000 + seq, seq, sessionId: sid, ...e }) as Event;
const e = (seq: number, x: Body): FeedRecord => ({ t: 'e', seq, ts: 1_000 + seq, f: ev(seq, x) });
const u = (text: string, extra: { clientTag?: string; images?: string[] } = {}): FeedRecord => ({ t: 'u', ts: 1, text, ...extra });

describe('feedItems: журнал → предметы ленты', () => {
  it('ход целиком: реплика → текст и thinking → вызов с результатом; как в живой ленте и в transcript.get', () => {
    const items = feedItems([
      e(1, { type: 'event:session.state', state: 'working' }),
      u('сделай обзор'),
      e(2, { type: 'event:message.assistant', messageId: 'm1', block: { type: 'thinking', thinking: 'думаю' } }),
      e(3, { type: 'event:message.assistant', messageId: 'm1', block: { type: 'thinking', thinking: '' } }), // скрытое — не показываем
      e(4, { type: 'event:message.assistant', messageId: 'm1', block: { type: 'text', text: 'Смотрю проект.' } }),
      e(5, { type: 'event:message.assistant', messageId: 'm2', block: { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } } }),
      e(6, { type: 'event:message.user', toolUseId: 't1', result: { stdout: 'src', exitCode: 0 } }),
      e(7, { type: 'event:turn.result', subtype: 'success', totalCostUsd: 0.01 }),
      e(8, { type: 'event:session.state', state: 'idle' }),
      e(9, { type: 'event:permission.result', requestId: 'r', behavior: 'allow' }),
    ]);
    expect(items).toEqual([
      { kind: 'user', data: { text: 'сделай обзор' } },
      { kind: 'thinking', data: { text: 'думаю' } },
      { kind: 'text', data: { text: 'Смотрю проект.' } },
      { kind: 'tool-use', data: { id: 't1', name: 'Bash', input: { command: 'ls' }, result: { stdout: 'src', exitCode: 0 }, isError: false, done: true } },
    ]);
  });

  it('internal-реплика (итог воркера, сторожа релиза; 23.12): запись журнала — предметом user с internal и release; кадр события в хвосте ринга — мимо (без дубля)', () => {
    const items = feedItems([
      u('сделай обзор'),
      { t: 'u', ts: 2, text: '[воркер «обзор» · zai · 42 с]', internal: true },
      { t: 'u', ts: 3, text: '[сторож · релиз v0.3.37 · собран]\nv0.3.37 собран: windows ✓ mac ✓', internal: true, release: { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true } },
      e(4, { type: 'event:message.user', text: '[сторож · релиз v0.3.37 · собран]', internal: true, release: { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true } }),
      e(5, { type: 'event:turn.result', subtype: 'success' }),
    ]);
    expect(items).toEqual([
      { kind: 'user', data: { text: 'сделай обзор' } },
      { kind: 'user', data: { text: '[воркер «обзор» · zai · 42 с]', internal: true } },
      { kind: 'user', data: { text: '[сторож · релиз v0.3.37 · собран]\nv0.3.37 собран: windows ✓ mac ✓', internal: true, release: { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true } } },
    ]);
  });

  it('результат без карточки вызова — отдельным предметом; ошибка инструмента — isError; ветка субагента — мимо', () => {
    expect(feedItems([
      e(1, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'ветка' }, parentToolUseId: 'p' }),
      e(2, { type: 'event:message.user', toolUseId: 't9', toolName: 'Bash', result: 'ошибка', isError: true }),
    ])).toEqual([
      { kind: 'tool-result', data: { toolName: 'Bash', isError: true, result: 'ошибка', toolUseId: 't9' } },
    ]);
  });

  it('реплика с картинками; повтор отправки по той же метке (очередь пережила смерть процесса) — одна', () => {
    expect(feedItems([
      u('первая', { clientTag: 'q-1' }),
      u('первая', { clientTag: 'q-1' }),
      u('со скрином', { images: ['data:image/png;base64,AA'] }),
      { t: 'u', ts: 3, text: 'без метки' },
      { t: 'u', ts: 3, text: 'без метки' }, // без метки не схлопываем: совпадающий текст — вдруг действительно дважды
    ]).map((it) => it.data)).toEqual([
      { text: 'первая' }, { text: 'со скрином', images: ['data:image/png;base64,AA'] }, { text: 'без метки' }, { text: 'без метки' },
    ]);
  });

  it('сжатие: start — не предмет, done — строка с цифрами, summary — под ней, failed — с ошибкой', () => {
    expect(feedItems([
      e(1, { type: 'event:context.compact', phase: 'start', trigger: 'manual' }),
      e(2, { type: 'event:context.compact', phase: 'done', trigger: 'manual', preTokens: 100, postTokens: 20, durationMs: 5 }),
      e(3, { type: 'event:context.compact', phase: 'summary', summary: 'Ранее: …' }),
      e(4, { type: 'event:context.compact', phase: 'failed', error: 'API down' }),
    ])).toEqual([
      { kind: 'compact', data: { trigger: 'manual', preTokens: 100, postTokens: 20, durationMs: 5, summary: 'Ранее: …' } },
      { kind: 'compact', data: { failed: true, error: 'API down' } },
    ]);
  });

  it('журнал + хвост ринга после последнего seq журнала: стык без дублей и дыр, дельты и карточки хвоста — мимо', () => {
    const records = [e(1, { type: 'event:session.state', state: 'working' }), u('вопрос'), e(3, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'ответ' } })];
    const ring = new RingBuffer<Event>(10);
    ring.push(ev(3, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'ответ' } }));
    ring.push(ev(4, { type: 'event:stream.delta', kind: 'text', delta: 'мимо' }));
    ring.push(ev(5, { type: 'event:permission.request', requestId: 'r', toolName: 'Bash', input: {} }));
    ring.push(ev(6, { type: 'event:message.assistant', messageId: 'm2', block: { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } } }));
    expect(feedItemsWithTail(records, ring)).toEqual([
      { kind: 'user', data: { text: 'вопрос' } },
      { kind: 'text', data: { text: 'ответ' } },
      { kind: 'tool-use', data: { id: 't', name: 'Bash', input: { command: 'ls' }, result: undefined, isError: false, done: false } },
    ]);
    // ринга нет (рестарт) — лента из одного журнала
    expect(feedItemsWithTail(records, undefined).length).toBe(2);
  });
});
