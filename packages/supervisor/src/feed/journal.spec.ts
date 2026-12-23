// Журнал ленты (H0.4): что пишется, что вырезается, как читается и как стыкуется с рингом.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PROTOCOL_VERSION, type Event } from '@perimeter/protocol';
import { RingBuffer } from '../ringbuffer.js';
import { FeedJournal, FEED_RECORD_MAX_BYTES, journaled, lastSeqOf, prepareFrame, ringTail, type FeedRecord } from './journal.js';

const sid = '4265f11d-e860-47ad-9b54-306e22e68390';
/** Тело кадра без конверта (распределительно по объединению: Omit на union взял бы только общие поля). */
type Distribute<T> = T extends unknown ? Omit<T, 'v' | 'ts' | 'seq' | 'sessionId'> : never;
type Body = Distribute<Event>;
const ev = (seq: number, e: Body): Event =>
  ({ v: PROTOCOL_VERSION, ts: 1_700_000_000_000 + seq, seq, sessionId: sid, ...e }) as Event;

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'feed-')); dirs.push(d);
  return d;
};

describe('фильтр журнала', () => {
  it('в журнал идут кадры сессии, кроме дельт, терминала, браузера и висящих карточек', () => {
    expect(journaled(ev(1, { type: 'event:stream.delta', kind: 'text', delta: 'а' }))).toBe(false);
    expect(journaled(ev(1, { type: 'event:permission.request', requestId: 'r1', toolName: 'Bash', input: {} }))).toBe(false);
    expect(journaled({ v: PROTOCOL_VERSION, ts: 1, seq: 0, type: 'event:term.output', termId: 't', data: 'x' })).toBe(false);
    expect(journaled({ v: PROTOCOL_VERSION, ts: 1, seq: 0, type: 'event:rb.frame', rbId: 'r', data: '', width: 1, height: 1 })).toBe(false);
    for (const e of [
      ev(1, { type: 'event:session.state', state: 'working' }),
      ev(1, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'привет' } }),
      ev(1, { type: 'event:message.user', toolUseId: 't', result: { ok: true } }),
      ev(1, { type: 'event:permission.result', requestId: 'r1', behavior: 'allow' }),
      ev(1, { type: 'event:turn.result', subtype: 'success' }),
      ev(1, { type: 'event:context.compact', phase: 'done', preTokens: 10, postTokens: 2 }),
      ev(1, { type: 'event:error', code: 'X', message: 'упало' }),
    ]) expect(journaled(e), e.type).toBe(true);
    // internal-реплика (итог воркера, сторожа релиза; 23.12) живым клиентам кадром, а в журнале — записью 'u': кадр отсекаем, без дубля
    expect(journaled(ev(1, { type: 'event:message.user', text: '[сторож · релиз v0.3.37 · собран]', internal: true }))).toBe(false);
    expect(journaled(ev(1, { type: 'event:message.user', text: 'обычная', internal: false }))).toBe(true);
  });
});

describe('prepareFrame: картинки и вес', () => {
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(1000) } };

  it('картинки в результате инструмента и во вводе вызова вырезаются пометкой (как transcript.get)', () => {
    const r = prepareFrame(ev(3, { type: 'event:message.user', toolUseId: 't', result: { stdout: 'ok', image } }));
    expect(r.t === 'e' && r.f.type === 'event:message.user' && r.f.result).toEqual({ stdout: 'ok', image: { type: 'image', omitted: true, mediaType: 'image/png', bytes: 750 } });
    const c = prepareFrame(ev(2, { type: 'event:message.assistant', messageId: 'm', block: { type: 'tool_use', id: 't', name: 'Read', input: { file: image, path: '/x.png' } } }));
    expect(c.t === 'e' && c.f.type === 'event:message.assistant' && c.f.block.type === 'tool_use' && (c.f.block.input as { file: { omitted?: boolean } }).file.omitted).toBe(true);
    // прочие кадры — как есть, seq и ts сохранены
    const s = prepareFrame(ev(7, { type: 'event:session.state', state: 'idle' }));
    expect(s).toEqual({ t: 'e', seq: 7, ts: 1_700_000_000_007, f: expect.objectContaining({ type: 'event:session.state' }) });
  });

  it('запись больше лимита: длинные строки режутся с пометкой; не хватило — полезность целиком пометкой с размером', () => {
    const long = 'x'.repeat(40 * 1024);
    // 8 строк по 40 КБ = 320 КБ → каждая режется до порога, запись влезает
    const big: Record<string, string> = {};
    for (let i = 0; i < 8; i++) big[`s${i}`] = long;
    const cut = prepareFrame(ev(1, { type: 'event:message.user', toolUseId: 't', result: big }));
    const res = cut.t === 'e' && cut.f.type === 'event:message.user' ? cut.f.result as Record<string, string> : null;
    expect(Object.keys(res!)).toHaveLength(8);
    expect(res!.s0!.length).toBeLessThan(long.length);
    expect(res!.s0).toMatch(/журнал: обрезано, всего 40960 символов\]$/);
    expect(Buffer.byteLength(JSON.stringify(cut), 'utf8')).toBeLessThanOrEqual(FEED_RECORD_MAX_BYTES);
    // строка одна и меньше лимита записи — её не трогаем
    const small = prepareFrame(ev(1, { type: 'event:message.user', toolUseId: 't', result: { out: long } }));
    expect(small.t === 'e' && small.f.type === 'event:message.user' && (small.f.result as { out: string }).out).toBe(long);
    // 30 строк по 20 КБ: после обрезки строк всё ещё больше лимита → вся полезность пометкой
    const many: Record<string, string> = {};
    for (let i = 0; i < 30; i++) many[`k${i}`] = 'y'.repeat(20 * 1024);
    const whole = prepareFrame(ev(2, { type: 'event:message.user', toolUseId: 't', result: many }));
    const omittedRes = whole.t === 'e' && whole.f.type === 'event:message.user' ? whole.f.result as { omitted: boolean; bytes: number } : null;
    expect(omittedRes).toMatchObject({ omitted: true });
    // размер в пометке — исходного кадра, а не уже обрезанного
    expect(omittedRes!.bytes).toBeGreaterThan(FEED_RECORD_MAX_BYTES);
    expect(omittedRes!.bytes).toBe(Buffer.byteLength(JSON.stringify(ev(2, { type: 'event:message.user', toolUseId: 't', result: many })), 'utf8'));
    expect(JSON.stringify(whole).length).toBeLessThan(FEED_RECORD_MAX_BYTES);
  });
});

describe('FeedJournal', () => {
  it('запись → буфер → сброс → файл jsonl; чтение — файл плюс несброшенный буфер; нет файла — пусто', () => {
    const dir = tmp();
    const j = new FeedJournal(dir);
    expect(j.read(sid)).toEqual([]);
    expect(j.has(sid)).toBe(false);
    j.frame(sid, ev(1, { type: 'event:session.state', state: 'initializing' }));
    j.frame(sid, ev(2, { type: 'event:stream.delta', kind: 'text', delta: 'не пишется' }));
    j.user(sid, { text: 'сделай обзор', ts: 5, clientTag: 'q-1' });
    j.user(sid, { text: 'с картинкой', ts: 6, images: ['data:image/png;base64,AA'] });
    j.user(sid, { text: 'итог воркера', ts: 7, internal: true });
    expect(j.has(sid)).toBe(true);
    expect(j.read(sid).length).toBe(4);
    j.flush();
    const raw = readFileSync(join(dir, `${sid}.jsonl`), 'utf8');
    expect(raw.trim().split('\n')).toHaveLength(4);
    expect(j.read(sid).map((r) => r.t === 'e' ? [r.t, r.seq] : [r.t, r.text, r.clientTag, r.internal, r.images])).toEqual([
      ['e', 1], ['u', 'сделай обзор', 'q-1', undefined, undefined], ['u', 'с картинкой', undefined, undefined, ['data:image/png;base64,AA']], ['u', 'итог воркера', undefined, true, undefined],
    ]);
    // итог сторожа релиза — с release-пометкой (тег/страница/исход): переживает запись и чтение
    j.user(sid, { text: '[сторож · релиз v0.3.37 · собран]', ts: 8, internal: true, release: { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true } });
    j.flush();
    const last = j.read(sid).at(-1);
    expect(last).toEqual({ t: 'u', ts: 8, text: '[сторож · релиз v0.3.37 · собран]', internal: true, release: { tag: 'v0.3.37', url: 'https://github.com/revealyan/perimeter/releases/tag/v0.3.37', ok: true } });
    // после сброса буфер пуст: повторное чтение — то же, без дублей
    j.flush();
    expect(j.read(sid)).toHaveLength(5);
    // другая сессия — свой файл; опасное имя (путь) — не пишется вовсе
    j.user('не-uuid/../x', { text: 'мимо', ts: 1 });
    j.flush();
    expect(j.read('не-uuid/../x')).toEqual([]);
  });

  it('реплика с картинкой больше лимита — в журнале без картинки, с пометкой сколько их было; текст целый', () => {
    const j = new FeedJournal(tmp());
    const big = `data:image/png;base64,${'A'.repeat(300 * 1024)}`;
    j.user(sid, { text: 'вот скрин', ts: 1, images: [big, big] });
    const [r] = j.read(sid);
    expect(r).toEqual({ t: 'u', text: 'вот скрин', ts: 1, imagesDropped: 2 });
    j.flush();
    expect(new FeedJournal(j.dir).read(sid)[0]).toEqual(r);
  });

  it('чтение переживает рестарт: битые строки и записи не того вида — мимо, не роняя остальные', () => {
    const dir = tmp();
    writeFileSync(join(dir, `${sid}.jsonl`), [
      JSON.stringify({ t: 'e', seq: 1, ts: 1, f: ev(1, { type: 'event:session.state', state: 'idle' }) }),
      '{не json',
      JSON.stringify({ t: 'x', 'что-то': 'новое' }),
      JSON.stringify({ t: 'e', seq: 'нечисло', ts: 1, f: { type: 'event:x' } }),
      JSON.stringify({ t: 'u', text: 'реплика', ts: 2 }),
      '',
    ].join('\n'), 'utf8');
    const got = new FeedJournal(dir).read(sid);
    expect(got.map((r) => r.t === 'e' ? r.seq : r.text)).toEqual([1, 'реплика']);
  });

  it('remove удаляет файл и буфер; сброс не создаёт папку без записей', () => {
    const dir = join(tmp(), 'feeds');
    const j = new FeedJournal(dir);
    j.flush();
    j.user(sid, { text: 'x', ts: 1 });
    j.remove(sid);
    j.flush();
    expect(j.has(sid)).toBe(false);
    j.user(sid, { text: 'y', ts: 2 });
    j.flush();
    expect(j.has(sid)).toBe(true);
    j.remove(sid);
    expect(j.has(sid)).toBe(false);
    expect(j.read(sid)).toEqual([]);
  });

  it('упавший сброс не роняет поток: ошибка — в журнал один раз', () => {
    const file = join(tmp(), 'это-файл');
    writeFileSync(file, 'x', 'utf8');
    const j = new FeedJournal(file); // папка — на самом деле файл: mkdir упадёт
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    j.user(sid, { text: 'x', ts: 1 });
    expect(() => j.flush()).not.toThrow();
    j.user(sid, { text: 'y', ts: 2 });
    expect(() => j.flush()).not.toThrow();
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });
});

describe('стык журнал → ринг', () => {
  const rec = (seq: number, e: Body): FeedRecord => ({ t: 'e', seq, ts: seq, f: ev(seq, e) });

  it('хвост — кадры ринга после последнего seq журнала, прошедшие фильтр: ни дублей, ни дыр', () => {
    const records = [rec(1, { type: 'event:session.state', state: 'working' }), rec(3, { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'делаю' } })];
    const ring = new RingBuffer<Event>(10);
    const kinds: Body[] = [
      { type: 'event:session.state', state: 'working' },
      { type: 'event:stream.delta', kind: 'text', delta: 'д2' },
      { type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'делаю' } },
      { type: 'event:stream.delta', kind: 'text', delta: 'д4' },
      { type: 'event:message.assistant', messageId: 'm2', block: { type: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } } },
      { type: 'event:message.user', toolUseId: 't', result: 'ок' },
    ];
    kinds.forEach((k, i) => ring.push(ev(i + 1, k)));
    const tail = ringTail(records, ring);
    expect(tail.map((x) => x.seq)).toEqual([5, 6]);
    expect(lastSeqOf(records)).toBe(3);
  });

  it('журнал пуст — весь ринг; ринга нет или он пуст — пусто; ринг уже не вмещает (дыра) — только журнал', () => {
    const ring = new RingBuffer<Event>(3);
    for (const seq of [4, 5, 6]) ring.push(ev(seq, { type: 'event:session.state', state: 'idle' }));
    expect(ringTail([], ring).map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(ringTail([], undefined)).toEqual([]);
    expect(ringTail([], new RingBuffer<Event>())).toEqual([]);
    // журнал знает seq 1, ринг начинается с 4: кадры 2–3 потеряны — хвост не отдаём, чтобы не выдать дыру за целое
    expect(ringTail([rec(1, { type: 'event:session.state', state: 'idle' })], ring)).toEqual([]);
    // журнал знает seq 3 — ринг продолжает его без дыры
    expect(ringTail([rec(3, { type: 'event:session.state', state: 'idle' })], ring).map((e) => e.seq)).toEqual([4, 5, 6]);
  });
});
