// Ядро потока сессии хаба: инварианты 1, 9–13, 16–18 спецификации на транспорт-независимом ядре (клиенты —
// сборщики кадров). Транспорт, рукопожатие и хост движков — следующие шаги среза 1.
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { eventFeedDelta, eventFeedItem, eventFeedSync, feedPageDataSchema, snapshotSchema, type Event, type FeedItem } from '@perimeter/protocol';
import { SessionStream, fileEdit, type HubClient } from './index.js';

class Collector implements HubClient {
  readonly frames: Array<Record<string, unknown>> = [];
  buffer = 0;
  constructor(readonly id: string, readonly level: 1 | 2) {}
  send(frame: Record<string, unknown>): void { this.frames.push(frame); }
  bufferedBytes(): number { return this.buffer; }
  of(type: string): Array<Record<string, unknown>> { return this.frames.filter((f) => f['type'] === type); }
  feed(): Array<Record<string, unknown>> { return this.frames.filter((f) => String(f['type']).startsWith('event:feed.')); }
  items(): FeedItem[] { return this.of('event:feed.item').map((f) => f['item'] as FeedItem); }
}

const dirs: string[] = [];
const feedDir = (): string => { const d = mkdtempSync(join(tmpdir(), 'hub-')); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Новый поток: свой id сессии, или прежний (перезапуск хаба — тот же журнал). */
const open = (dir: string, o: { registryLastSeq?: number; sessionId?: string } = {}): { s: SessionStream; dir: string } => {
  const s = new SessionStream({ sessionId: o.sessionId ?? randomUUID(), feedsDir: dir, registryLastSeq: o.registryLastSeq });
  return { s, dir };
};

/** Обычный ход: реплика, размышление, ответ, вызов Edit с разрешением, итог. */
function turn(s: SessionStream, tag: string): void {
  s.user(`Собери ${tag}`);
  s.emit({ type: 'event:session.state', state: 'working' });
  s.delta('thinking', 'Думаю');
  s.emit({ type: 'event:message.assistant', messageId: `m-${tag}`, block: { type: 'thinking', thinking: 'Думаю' } });
  s.delta('text', 'Привет');
  s.delta('text', ', мир');
  s.emit({ type: 'event:message.assistant', messageId: `m-${tag}`, block: { type: 'text', text: 'Привет, мир' } });
  s.delta('input_json', '', 'Edit');
  s.delta('input_json', '{"file_path":"a.ts"}');
  s.emit({ type: 'event:message.assistant', messageId: `m-${tag}`, block: { type: 'tool_use', id: `t-${tag}`, name: 'Edit', input: { file_path: 'a.ts', old_string: 'a\nb\n', new_string: 'a\nc\n' } } });
  s.emit({ type: 'event:permission.request', requestId: `r-${tag}`, toolName: 'Edit', input: { file_path: 'a.ts' } });
  s.emit({ type: 'event:permission.result', requestId: `r-${tag}`, behavior: 'allow' });
  s.emit({ type: 'event:message.user', toolUseId: `t-${tag}`, toolName: 'Edit', result: { filePath: 'a.ts', structuredPatch: [] } });
  s.emit({ type: 'event:turn.result', subtype: 'success', numTurns: 1, durationMs: 1200, usage: { inputTokens: 4200, outputTokens: 980, cacheReadTokens: 17_400 } });
}

const journalSeqs = (s: SessionStream, dir: string): number[] => readFileSync(join(dir, `${s.sessionId}.jsonl`), 'utf8').trim().split('\n').map((l) => (JSON.parse(l) as { seq: number }).seq);

describe('поток сессии хаба', () => {
  it('seq монотонный без дыр; кадр не по схеме — ошибка FRAME_SCHEMA, а не дыра (инвариант 1)', () => {
    const { s, dir } = open(feedDir());
    const bad = s.emit({ type: 'event:session.state', state: 'нет-такого' as never });
    expect(bad.ok).toBe(false);
    turn(s, 'a');
    const seqs = journalSeqs(s, dir);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(new Set(seqs).size).toBe(seqs.length);
    // первый кадр — сама ошибка: она событие потока с номером 0, реплика — следом
    expect(seqs.slice(0, 2)).toEqual([0, 1]);
    expect(s.lastSeq).toBe(seqs[seqs.length - 1]!);
    s.close();
  });

  it('неподписанный уровня 2 не получает ни одного кадра ленты, сигналы — получает (инвариант 11)', () => {
    const { s } = open(feedDir());
    const watcher = new Collector('w', 2);
    s.attach(watcher);
    turn(s, 'a');
    expect(watcher.feed()).toHaveLength(0);
    expect(watcher.of('event:session.state')).toHaveLength(1);
    expect(watcher.of('event:permission.request')).toHaveLength(1);
    expect(watcher.of('event:turn.result')).toHaveLength(1);
    s.close();
  });

  it('live: печать и дописанный блок — один id, батч дельт до блока, вызов — две версии, хунки приложены (инвариант 16)', () => {
    const { s } = open(feedDir());
    const live = new Collector('l', 2);
    s.attach(live);
    s.subscribe(live, { mode: 'live' });
    turn(s, 'a');
    const batches = live.of('event:feed.delta');
    expect(batches.length).toBeGreaterThan(0);
    for (const b of batches) expect(eventFeedDelta.safeParse(b).success).toBe(true);
    // последний батч перед первым блоком — обе текстовые дельты в одном, seq — номер последней дельты
    const text = batches.find((b) => (b['parts'] as Array<{ kind: string }>).some((p) => p.kind === 'text'))!;
    expect(text['parts']).toHaveLength(2);
    const items = live.items();
    for (const f of live.of('event:feed.item')) expect(eventFeedItem.safeParse(f).success).toBe(true);
    expect(items.map((i) => i.kind)).toEqual(['user', 'thinking', 'text', 'tool', 'permission', 'tool', 'turn']);
    // токены хода — в элементе итога (сумма по сессии в окне считает по ним, и после подгрузки истории из журнала)
    expect(items.at(-1)!.data).toMatchObject({ numTurns: 1, durationMs: 1200, usage: { inputTokens: 4200, outputTokens: 980, cacheReadTokens: 17_400 } });
    const textItem = items[2]!;
    expect(textItem.data).toEqual({ text: 'Привет, мир' });
    expect((text['parts'] as Array<{ itemId: string }>)[0]!.itemId).toBe(textItem.id);
    // батч дельт текста пришёл раньше самого текста
    expect(live.frames.indexOf(text)).toBeLessThan(live.frames.findIndex((f) => f['type'] === 'event:feed.item' && (f['item'] as FeedItem).id === textItem.id));
    const [running, done] = items.filter((i) => i.kind === 'tool') as [FeedItem & { data: Record<string, unknown> }, FeedItem & { data: Record<string, unknown> }];
    expect(running.v).toBe(1);
    expect(running.data).toMatchObject({ callId: 't-a', tool: 'Edit', status: 'running', kind: 'file_change', title: 'a.ts' });
    expect(done.id).toBe(running.id);
    expect(done.v).toBe(2);
    expect(done.data).toMatchObject({ status: 'done' });
    expect(done.data['durationMs']).toBeGreaterThanOrEqual(0);
    expect((done.data['edit'] as { path: string; added: number; removed: number }).path).toBe('a.ts');
    expect(done.data['result']).toEqual({ filePath: 'a.ts', structuredPatch: [] });
    s.close();
  });

  it('watch: элементы без дельт (инвариант 17); отписка — обратно к сигналам', () => {
    const { s } = open(feedDir());
    const bg = new Collector('bg', 2);
    s.attach(bg);
    s.subscribe(bg, { mode: 'watch' });
    turn(s, 'a');
    expect(bg.of('event:feed.delta')).toHaveLength(0);
    expect(bg.items().length).toBe(7);
    s.unsubscribe(bg);
    turn(s, 'b');
    expect(bg.items().length).toBe(7);
    expect(bg.of('event:turn.result')).toHaveLength(2);
    s.close();
  });

  it('уровень 1 получает прежний полный поток: message.*, stream.delta, карточки, итог', () => {
    const { s } = open(feedDir());
    const old = new Collector('old', 1);
    s.attach(old);
    turn(s, 'a');
    expect(old.of('event:stream.delta').length).toBe(5);
    expect(old.of('event:message.assistant')).toHaveLength(3);
    expect(old.of('event:message.user')).toHaveLength(1);
    expect(old.feed()).toHaveLength(0);
    // и догон уровню 1 — по рингу (дельты в ринге тоже)
    expect(s.sinceRing(s.lastSeq - 3).length).toBe(3);
    s.close();
  });

  it('снапшот сессии без событий — lastSeq −1, пустой хвост: новорождённую открывают сразу после session.new', () => {
    const { s } = open(feedDir());
    const snap = s.snapshot({ id: s.sessionId, name: 'новая', state: 'creating' });
    expect(snap).toMatchObject({ sessionId: s.sessionId, lastSeq: -1, items: [], next: null, partial: null, permissions: [], session: { name: 'новая', state: 'creating' } });
    expect(snapshotSchema.safeParse(snap).success).toBe(true);
  });

  it('подписка: на уровне — live; после перерыва — догон элементами без дельт, строго по seq (инварианты 10, 13)', () => {
    const { s } = open(feedDir());
    const a = new Collector('a', 2);
    s.attach(a);
    // без состояния — снапшот; с курсором на уровне — live
    expect(s.subscribe(a, { mode: 'live' })).toMatchObject({ resume: { kind: 'snapshot', reason: 'no-cursor' }, lastSeq: -1 });
    s.emit({ type: 'event:session.state', state: 'initializing' });
    expect(s.subscribe(a, { mode: 'live', since: 0 })).toMatchObject({ resume: { kind: 'live', fromSeq: 0 }, lastSeq: 0 });
    turn(s, 'a');
    const cursor = s.lastSeq;
    s.detach(a);
    const b = new Collector('b', 2);
    s.attach(b);
    turn(s, 'b');
    // b подписывается с курсором: догон — окно (cursor, lastSeq], рамки и элементы, без дельт
    const ack = s.subscribe(b, { mode: 'live', since: cursor });
    expect(ack.resume).toMatchObject({ kind: 'catchup', fromSeq: cursor, toSeq: s.lastSeq });
    const frames = b.feed();
    expect(eventFeedSync.safeParse(frames[0]).success && (frames[0] as { phase: string }).phase).toBe('start');
    expect((frames[frames.length - 1] as { phase: string }).phase).toBe('end');
    expect(b.of('event:feed.delta')).toHaveLength(0);
    expect(b.items().map((i) => i.kind)).toEqual(['user', 'thinking', 'text', 'tool', 'permission', 'turn']);
    // живое после догона идёт дальше по seq без пропусков (у элемента и сигнала одного события номер один)
    const caughtIds = b.items().map((i) => i.id);
    const mark = b.frames.length;
    turn(s, 'c');
    const liveSeqs = b.frames.slice(mark).map((f) => f['seq'] as number);
    expect(liveSeqs).toEqual([...liveSeqs].sort((x, y) => x - y));
    expect(liveSeqs[0]).toBe(ack.lastSeq + 1);
    expect(liveSeqs.at(-1)).toBe(s.lastSeq);
    // тот же курсор у нового клиента — те же элементы, что были в окне, а выше — ещё не виденное им
    const c = new Collector('c', 2);
    s.attach(c);
    expect(s.subscribe(c, { mode: 'live', since: cursor }).resume).toMatchObject({ kind: 'catchup', fromSeq: cursor });
    expect(c.items().map((i) => i.id).slice(0, caughtIds.length)).toEqual(caughtIds);
    expect(c.items().length).toBeGreaterThan(caughtIds.length);
    s.close();
  });

  it('без курсора — снапшот: хвост элементами, последние версии; страницы по курсору без дыр и наложений (инвариант 18)', () => {
    const { s } = open(feedDir());
    const fresh = new Collector('n', 2);
    s.attach(fresh);
    expect(s.subscribe(fresh, { mode: 'live' }).resume).toEqual({ kind: 'snapshot', reason: 'no-cursor' });
    turn(s, 'a');
    for (let i = 0; i < 120; i++) s.emit({ type: 'event:message.assistant', messageId: `m${i}`, block: { type: 'text', text: `строка ${i} ${'x'.repeat(40)}` } });
    const snap = s.snapshot({ id: s.sessionId, name: 'с', state: 'idle' } as never, 50);
    expect(snapshotSchema.safeParse(snap).success).toBe(true);
    expect(snap.items.length).toBe(50);
    expect(snap.items.at(-1)!.kind).toBe('text');
    expect(snap.next).not.toBeNull();
    // прокрутка вверх: страницы собираются в ленту без потерь и повторов
    const all = new Map<string, FeedItem>();
    for (const it of snap.items) all.set(it.id, it);
    let next = snap.next;
    let pages = 1;
    while (next !== null) {
      const page = s.page(fresh, { before: next!, limit: 50 });
      expect('error' in page).toBe(false);
      const p = page as { items: FeedItem[]; next: string | null };
      expect(feedPageDataSchema.safeParse(p).success).toBe(true);
      for (const it of p.items) { expect(all.has(it.id)).toBe(false); all.set(it.id, it); }
      next = p.next;
      pages++;
    }
    expect(pages).toBe(3);
    expect(all.size).toBe(126);
    expect('error' in s.page(new Collector('x', 2), {})).toBe(true);
    s.close();
  });

  it('рестарт хаба: счётчик продолжает с max(реестр, журнал), проекция — те же id и версии, висящие карточки — на месте (инварианты 1, 2, 9)', () => {
    const dir = feedDir();
    const one = open(dir).s;
    const live = new Collector('l', 2);
    one.attach(live);
    one.subscribe(live, { mode: 'live' });
    turn(one, 'a');
    const u = one.user('Ещё реплика', { images: 2 });
    one.userStatus(u.itemId, 'sent');
    one.emit({ type: 'event:permission.request', requestId: 'hang', toolName: 'Bash', input: { command: 'ls' } });
    const seen = new Map<string, FeedItem>();
    for (const it of live.items()) if (!seen.has(it.id) || seen.get(it.id)!.v < it.v) seen.set(it.id, it);
    const before = [...seen.values()];
    const last = one.lastSeq;
    one.close();

    const two = open(dir, { registryLastSeq: last, sessionId: one.sessionId }).s;
    expect(two.lastSeq).toBe(last);
    expect(two.hole).toBeNull();
    expect(two.pendingPermissions()).toEqual([{ requestId: 'hang', seq: last }]);
    const again = new Collector('l2', 2);
    two.attach(again);
    two.subscribe(again, { mode: 'live' });
    // элемент из журнала виден в снапшоте тем же объектом
    const snap = two.snapshot({ id: two.sessionId, name: 'с', state: 'waiting_permission' } as never, 200);
    expect(snap.items).toEqual(before);
    expect(snap.items.find((i) => i.id === u.itemId)).toMatchObject({ v: 2, data: { status: 'sent', images: 2 } });
    // номера не переиспользуются
    const r = two.emit({ type: 'event:session.state', state: 'idle' });
    expect(r).toEqual({ ok: true, seq: last + 1 });
    two.close();
  });

  it('реестр ушёл вперёд журнала — hole: курсор ниже даёт снапшот, на уровне — live (инвариант 15)', () => {
    const dir = feedDir();
    const one = open(dir).s;
    turn(one, 'a');
    const last = one.lastSeq;
    one.close();
    const { s } = open(dir, { registryLastSeq: last + 5, sessionId: one.sessionId });
    expect(s.hole).toBe(last + 5);
    const low = new Collector('low', 2);
    s.attach(low);
    expect(s.subscribe(low, { mode: 'live', since: last - 2 }).resume).toEqual({ kind: 'snapshot', reason: 'hole' });
    const high = new Collector('high', 2);
    s.attach(high);
    expect(s.subscribe(high, { mode: 'live', since: last + 5 }).resume).toMatchObject({ kind: 'live' });
    s.close();
  });

  it('журнал с оборванной последней строкой читается до обрыва, следующая запись — с новой строки', () => {
    const dir = feedDir();
    const { s } = open(dir);
    turn(s, 'a');
    s.close();
    const path = join(dir, `${s.sessionId}.jsonl`);
    const whole = readFileSync(path, 'utf8').trim().split('\n').length;
    appendFileSync(path, '{"t":"e","seq":999,"ts":1,"f":{"type":"ev');
    const two = open(dir, { sessionId: s.sessionId }).s;
    expect(two.lastSeq).toBe(s.lastSeq);
    two.emit({ type: 'event:session.state', state: 'idle' });
    const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
    // обрывок отделён переводом строки и не читается как запись; новая запись — целая
    expect(lines).toHaveLength(whole + 2);
    expect(JSON.parse(lines[lines.length - 1]!)['seq']).toBe(s.lastSeq + 1);
    expect(lines.filter((l) => l.includes('"seq":999')).length).toBeGreaterThanOrEqual(0);
    two.close();
  });

  it('медленный клиент: дельты пропускаются, следующий батч — с gap; элементы и сигналы доходят (инвариант 12)', () => {
    const { s } = open(feedDir());
    const slow = new Collector('slow', 2);
    slow.buffer = 2 * 1024 * 1024;
    s.attach(slow);
    s.subscribe(slow, { mode: 'live' });
    s.delta('text', 'первая');
    s.emit({ type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'первая' } });
    expect(slow.of('event:feed.delta')).toHaveLength(0);
    expect(slow.items()).toHaveLength(1);
    slow.buffer = 0;
    s.delta('text', 'вторая');
    s.emit({ type: 'event:message.assistant', messageId: 'm', block: { type: 'text', text: 'вторая' } });
    expect(slow.of('event:feed.delta')).toHaveLength(1);
    expect(slow.of('event:feed.delta')[0]!['gap']).toBe(true);
    expect(slow.items()).toHaveLength(2);
    s.close();
  });

  it('снапшот в один тик с большим limit влезает в кадр; часть элемента целиком — кусками', () => {
    const { s } = open(feedDir());
    s.user('x'.repeat(70_000));
    const snap = s.snapshot({ id: s.sessionId, name: 'с', state: 'idle' } as never, 200);
    expect(snapshotSchema.safeParse(snap).success).toBe(true);
    const item = snap.items[0]!;
    expect(item.data).toMatchObject({ truncated: true });
    const first = s.itemPart(item.id, 'text', 0)!;
    expect(first.total).toBe(70_000);
    expect(first.chunk.length).toBe(65_536);
    const last = s.itemPart(item.id, 'text', 65_536)!;
    expect(last.eof).toBe(true);
    expect(last.chunk.length).toBe(70_000 - 65_536);
    s.close();
  });
});

describe('хунки правки', () => {
  it('Edit: изменения с тремя строками контекста, счётчики; Write: весь файл добавлен', () => {
    const e = fileEdit('src/a.ts', 'one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\nnine\nten\n', 'one\ntwo\nthree\nfour\nFIVE\nsix\nseven\neight\nnine\nTEN\n');
    expect(e.added).toBe(2);
    expect(e.removed).toBe(2);
    expect(e.truncated).toBeUndefined();
    // правки в четырех строках друг от друга — один хунок: 3 строки контекста, правка, 4 общих, правка
    expect(e.hunks).toHaveLength(1);
    expect(e.hunks[0]).toMatchObject({ oldStart: 2, oldLines: 9, newStart: 2, newLines: 9 });
    expect(e.hunks[0]!.lines.map((l) => l.t)).toEqual(['ctx', 'ctx', 'ctx', 'del', 'add', 'ctx', 'ctx', 'ctx', 'ctx', 'del', 'add']);
    expect(e.hunks[0]!.lines.at(-1)).toEqual({ t: 'add', text: 'TEN' });
    // далеко друг от друга — два хунка
    expect(fileEdit('c.ts', 'a\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\nn\no\np\n', 'A\nb\nc\nd\ne\nf\ng\nh\ni\nj\nk\nl\nm\nn\no\nP\n').hunks).toHaveLength(2);
    expect(fileEdit('n.ts', '', 'a\nb\n')).toMatchObject({ added: 2, removed: 0, hunks: [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 2 }] });
  });
  it('непосильный дифф — без хунков, с пометкой; не правка — undefined', () => {
    const big = fileEdit('b.ts', 'a\n'.repeat(3000), 'b\n'.repeat(3000));
    expect(big).toMatchObject({ truncated: true, hunks: [] });
    expect(fileEdit('b.ts', 'a\n'.repeat(3000), 'a\n'.repeat(3000))).toMatchObject({ added: 0, removed: 0, hunks: [] });
  });
});
