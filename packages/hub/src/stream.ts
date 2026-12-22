// Поток сессии хаба (срез 1, шаг 1): арбитр seq, журнал на диске, проектор ленты, подписки и живая доставка —
// без транспорта. Сюда движок (хост) кладёт кадры v1, отсюда клиенты уровня 2 получают элементы с версиями и
// батчи дельт, клиенты уровня 1 — прежний полный поток. Спецификация — docs/design/v2/protocol-v2.md §4–§8.
import {
  CLIENT_BUFFER_SOFT_BYTES, DeltaBatcher, EventSchema, FEED_CHUNK_MAX_CHARS, FEED_PAGE_BUDGET_BYTES, FEED_TEXT_MAX,
  SNAPSHOT_PAGE_BUDGET_BYTES, decodeFeedCursor, eventFeedDelta, eventFeedItem, eventPermissionRequestV2, fitFeedPage,
  resumeDecision, snapshotSchema,
  TRANSCRIPT_SOURCE,
  type DeltaBatchOut, type Event, type FeedChunkData, type FeedItem, type FeedPageData, type FeedPartial,
  type JournalRecord, type JournalState, type SessionSummaryV2, type Snapshot, type SubscribeAckData, type SubscribeMode,
} from '@perimeter/protocol';

type FeedPart = 'text' | 'input' | 'result' | 'output' | 'diff';
import { appendJournal, deleteJournal, healJournal, readJournal } from './journal.js';
import { Projector, cardTitle, clipPreview, toolKind, type Effect, type ItemRef } from './projector.js';

/** Клиент соединения: уровень 1 или 2; send не блокирует (уровень 2 при переполнении просто перестаёт получать дельты). */
export interface HubClient {
  readonly id: string;
  readonly level: 1 | 2;
  send(frame: Record<string, unknown>): void;
  /** сколько байт клиент ещё не вычитал; нет — считается, что ноль */
  bufferedBytes?(): number;
}

export interface StreamOptions {
  sessionId: string;
  /** папка журналов: <данные>/feeds */
  feedsDir: string;
  /** lastSeq из реестра сессий: после kill -9 реестр может уйти вперёд журнала — потерянный хвост даёт hole */
  registryLastSeq?: number;
  now?: () => number;
  /** seq ушёл вперёд — реестр может запомнить (хаб персистит с коалесценцией) */
  onSeq?: (seq: number) => void;
  /**
   * элемент ленты родился или изменился (после записи в журнал): поиск хаба (search.ts) держит индекс по элементам —
   * та же модель, что на проводе. Рестарт — журналы читает сам поиск, здесь только живое.
   */
  onItem?: (item: FeedItem) => void;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
/** Черновик кадра от движка: без конверта — seq, ts и sessionId навешивает поток. */
export type Draft = DistributiveOmit<Event, 'v' | 'ts' | 'sessionId' | 'seq'>;
export type EmitResult = { ok: true; seq: number } | { ok: false; error: string };

type PrintKind = 'text' | 'thinking' | 'input_json';
interface Full { text?: string; input?: unknown; result?: unknown }
interface JournalRef { seq: number; iv?: ItemRef }

/** дельта длиннее режется на части: часть батча не тяжелее 32 КБ (схема) */
const DELTA_PIECE_CHARS = 16 * 1024;
/** полная полезная нагрузка инструмента тяжелее не хранится: превью остаётся, cmd:feed.item ответит превью */
const FULL_MAX_BYTES = 2 * 1024 * 1024;
const RING_MAX = 2000;
const PANEL_TYPES = ['event:term.', 'event:rb.'];
const bytes = (v: unknown): number => Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8');
const ENVELOPE = 1;

/** что из потока идёт в журнал: всё с seq, кроме дельт, терминала и браузера */
const journaled = (type: string): boolean => type !== 'event:stream.delta' && !PANEL_TYPES.some((p) => type.startsWith(p));

export class SessionStream {
  readonly sessionId: string;
  /** следующий свободный номер; lastSeq = next − 1 */
  private next: number;
  /** кадры висящих карточек — текущим фактом после подписки (с исходным seq) и перевыпуском уровню 1 */
  private readonly cards = new Map<string, Event>();
  /** источник последней журнальной записи (`<хост>:<n>`) и номера реплик — по ним хост движков возобновляет поток */
  private lastX: string | null = null;
  /** начало журнала: источник первой записи, дыра ли она, есть ли записи из транскрипта беты — по этому адаптер решает, покрывает ли журнал историю сессии */
  private firstX: string | null = null;
  private firstHole = false;
  private hasTranscript = false;
  private readonly sourceItems = new Map<number, string>();
  private readonly now: () => number;
  private readonly clients = new Map<string, HubClient>();
  private readonly subs = new Map<string, SubscribeMode>();
  /** кому дельты пропускались: следующий батч с gap */
  private readonly gapped = new Set<string>();
  private projector = new Projector();
  private readonly journal: JournalRef[] = [];
  private journalState: JournalState;
  private readonly pending = new Map<string, number>();
  private readonly fulls = new Map<string, Full>();
  private readonly ring: Event[] = [];
  private readonly batcher: DeltaBatcher;
  private lastDeltaSeq = -1;

  constructor(private readonly o: StreamOptions) {
    this.sessionId = o.sessionId;
    this.now = o.now ?? Date.now;
    this.batcher = new DeltaBatcher((b) => this.sendDelta(b));
    healJournal(o.feedsDir, o.sessionId);
    const loaded = readJournal(o.feedsDir, o.sessionId);
    this.journalState = loaded.state;
    let last = -1;
    for (const rec of loaded.records) {
      this.replay(rec);
      last = Math.max(last, rec.seq);
      this.journal.push(rec.iv ? { seq: rec.seq, iv: rec.iv } : { seq: rec.seq });
    }
    const registry = o.registryLastSeq ?? -1;
    if (registry > last) this.journalState = { ...this.journalState, hole: registry };
    this.next = Math.max(last, registry) + 1;
    this.noteFirst(loaded.records[0]);
    this.hasTranscript = loaded.records.some((r) => r.x === TRANSCRIPT_SOURCE);
  }

  /** Начало журнала: источник первой записи и дыра ли она (нагрузка после рестарта, первая запись после reset). */
  private noteFirst(rec: JournalRecord | undefined): void {
    this.firstX = rec?.x ?? null;
    this.firstHole = rec?.t === 'e' && rec.f.type === 'event:feed.hole';
  }

  /**
   * Чем начинается журнал: покрывает ли он историю сессии с самого начала — решает источник (адаптер беты: первая
   * запись `transcript` или `beta:0` — покрывает; дыра, пусто, `beta:<k>` с k > 0 — история до журнала недоступна).
   */
  head(): { empty: boolean; hole: boolean; x: string | null; transcript: boolean } { return { empty: this.journal.length === 0, hole: this.firstHole, x: this.firstX, transcript: this.hasTranscript }; }

  /**
   * Пересобрать журнал: проекция, ринг, карточки и файл — прочь, номера seq не переиспользуются (следующий — как был),
   * дыры нет. Возвращает прежние записи — звавший переиграет нужное (адаптер беты: история из транскрипта + свои
   * записи после дыры). Подписчики остаются: новые элементы придут им upsert'ами.
   */
  reset(): JournalRecord[] {
    const old = readJournal(this.o.feedsDir, this.sessionId).records;
    this.batcher.drop(this.sessionId); // несброшенные дельты — о прежних элементах
    deleteJournal(this.o.feedsDir, this.sessionId);
    this.projector = new Projector();
    this.journal.length = 0;
    this.journalState = { ok: true, firstSeq: null, hole: null };
    this.cards.clear();
    this.pending.clear();
    this.fulls.clear();
    this.ring.length = 0;
    this.lastX = null;
    this.firstX = null;
    this.firstHole = false;
    this.hasTranscript = false;
    this.sourceItems.clear();
    this.lastDeltaSeq = -1;
    return old;
  }

  /** Счётчик после рестарта: max(реестр, журнал) + 1 — номера не переиспользуются. */
  get lastSeq(): number { return this.next - 1; }
  get hole(): number | null { return this.journalState.hole; }
  pendingPermissions(): Array<{ requestId: string; seq: number }> { return [...this.pending].map(([requestId, seq]) => ({ requestId, seq })); }
  /** Кадры висящих карточек с их исходным seq — только этому клиенту, после ack подписки (§4.1, §4.3). */
  pendingCards(): Event[] { return [...this.cards.values()]; }
  /** самый старый seq в ринге; null — ринг пуст (рестарт или событий не было) */
  ringOldestSeq(): number | null { return this.ring.length ? this.ring[0]!.seq : null; }
  /** Последний номер источника этого воплощения хоста, что уже в журнале; нет — undefined (хост шлёт всё). */
  sourceCursor(hostId: string): number | undefined {
    if (this.lastX === null) return undefined;
    const at = this.lastX.lastIndexOf(':');
    return this.lastX.slice(0, at) === hostId ? Number(this.lastX.slice(at + 1)) : undefined;
  }
  /** Буфер хоста не влез: события до сюда потеряны — дыра в журнале, курсоры ниже получают снапшот. */
  markHole(x?: string): number {
    const seq = this.take();
    this.write({ t: 'e', seq, ts: this.now(), f: { type: 'event:feed.hole' }, ...(x ? { x } : {}) });
    this.journalState = { ...this.journalState, hole: seq };
    return seq;
  }
  partial(): FeedPartial | null { return this.projector.partial(); }

  /**
   * Перевыпуск висящих карточек новым seq — уровень 1 (§4.3): клиент v1 отбрасывает кадр со старым номером
   * как дубль догона. Кадр уходит всем подключённым (уровень 2 снимает дубль по requestId), в журнале — запись.
   */
  reissueCards(): number {
    let n = 0;
    for (const card of this.pendingCards()) {
      const { v: _v, ts: _ts, seq: _seq, ...draft } = card as Record<string, unknown>;
      if (this.emit(draft as Draft).ok) n++;
    }
    return n;
  }

  attach(c: HubClient): void { this.clients.set(c.id, c); }
  detach(c: HubClient): void { this.clients.delete(c.id); this.subs.delete(c.id); this.gapped.delete(c.id); }
  subscription(c: HubClient): SubscribeMode | undefined { return this.subs.get(c.id); }

  /** Хвост ринга уровню 1: кадры сессии после since (догон уровня 1 — как в 0.3.19). */
  sinceRing(since: number): Event[] { return this.ring.filter((e) => e.seq > since); }

  /* ───── от движка ───── */

  /** Кадр потока от движка. Схема проверяется до выдачи номера: отвергнутый кадр дыры не оставляет. */
  emit(draft: Draft, x?: string): EmitResult {
    const ts = this.now();
    const panel = PANEL_TYPES.some((p) => draft.type.startsWith(p));
    const full = panel ? draft : this.card(draft, ts);
    const candidate = panel ? { v: ENVELOPE, ts, seq: 0, ...full } : { v: ENVELOPE, ts, sessionId: this.sessionId, seq: this.next, ...full };
    // карточка — формой v2: добавки харнесов (kind, title, options…) не вырезаются; уровень 1 их отбросит сам
    const parsed = draft.type === 'event:permission.request' ? eventPermissionRequestV2.safeParse(candidate) : EventSchema.safeParse(candidate);
    if (parsed.success) return this.publish(parsed.data as unknown as Event, x);
    const error: Draft = { type: 'event:error', code: 'FRAME_SCHEMA', message: `кадр не прошёл схему: ${draft.type}: ${parsed.error.message.slice(0, 300)}` };
    const fixed = EventSchema.safeParse({ v: ENVELOPE, ts, sessionId: this.sessionId, seq: this.next, ...error });
    if (fixed.success) this.publish(fixed.data as Event);
    return { ok: false, error: parsed.error.message.slice(0, 300) };
  }

  /**
   * Карточка разрешения на проводе (§4.2): добавки харнесов (kind, title, askedAt) — что не дал адаптер,
   * выводится; ввод тяжелее превью — пометка: кадр обязан влезть в 256 КБ, целиком агент подаст в элементе.
   */
  private card(draft: Draft, ts: number): Draft {
    if (draft.type !== 'event:permission.request') return draft;
    const d = draft as Extract<Draft, { type: 'event:permission.request' }> & Record<string, unknown>;
    const input = clipPreview(d.input);
    return {
      ...d, input: input.value,
      kind: typeof d['kind'] === 'string' ? d['kind'] : (toolKind(d.toolName) ?? 'tool'),
      title: typeof d['title'] === 'string' ? d['title'] : cardTitle(d.toolName, d.input),
      askedAt: typeof d['askedAt'] === 'number' ? d['askedAt'] : ts,
    } as Draft;
  }

  /** Печать: дельта не пишется в журнал, но получает seq. Уровню 1 уходит кадром v1, уровню 2 — батчами. */
  delta(kind: PrintKind, text: string, tool?: string): void {
    const pieces = text === '' ? [''] : Array.from({ length: Math.ceil(text.length / DELTA_PIECE_CHARS) }, (_, i) => text.slice(i * DELTA_PIECE_CHARS, (i + 1) * DELTA_PIECE_CHARS));
    for (const [i, piece] of pieces.entries()) {
      const at = i * DELTA_PIECE_CHARS;
      const seq = this.take();
      const part = this.projector.delta(seq, kind, piece, at === 0 ? tool : undefined);
      const frame: Event = { v: ENVELOPE, ts: this.now(), sessionId: this.sessionId, seq, type: 'event:stream.delta', kind, delta: piece, ...(at === 0 && tool ? { tool } : {}) };
      this.ring.push(frame);
      this.trimRing();
      for (const c of this.clients.values()) if (c.level === 1) c.send(frame);
      this.lastDeltaSeq = seq;
      this.batcher.push(this.sessionId, part);
    }
  }

  /** Реплика человека: событие потока со своим seq, элемент user и запись журнала с тем же id. status — реплика, уже взятая агентом (история из транскрипта), иначе queued. */
  user(text: string, o: { images?: number; clientTag?: string; internal?: boolean; status?: 'sent' | 'dropped'; x?: string } = {}): { seq: number; itemId: string } {
    const seq = this.take();
    const ts = this.now();
    const itemId = `b${seq}`;
    const effect = this.projector.user({ id: itemId, v: 1 }, seq, ts, text, { images: o.images, internal: o.internal, ...(o.status ? { status: o.status } : {}) });
    if (text.length > FEED_TEXT_MAX) this.keepFull(itemId, { text });
    this.write({ t: 'u', seq, ts, text, ...(o.images !== undefined ? { images: o.images } : {}), ...(o.clientTag ? { clientTag: o.clientTag } : {}), ...(o.internal ? { internal: true } : {}), ...(o.status ? { status: o.status } : {}), iv: { id: itemId, v: 1 }, ...(o.x ? { x: o.x } : {}) });
    if (o.x) this.rememberSource(o.x, itemId);
    this.routeItem(ts, seq, effect);
    this.o.onItem?.(effect.item!);
    return { seq, itemId };
  }

  /** Реплика взята агентом или снята из очереди: новая версия элемента, в журнале — служебная запись. */
  userStatus(itemId: string, status: 'sent' | 'dropped', x?: string): Effect | null {
    const cur = this.projector.get(itemId);
    if (!cur || cur.kind !== 'user') return null;
    const seq = this.take();
    const ts = this.now();
    const ref: ItemRef = { id: itemId, v: cur.v + 1 };
    const effect = this.projector.userStatus(ref, seq, status);
    this.write({ t: 'e', seq, ts, f: { type: 'event:queue.status', itemId, status }, iv: ref, ...(x ? { x } : {}) });
    this.routeItem(ts, seq, effect);
    this.o.onItem?.(effect.item!);
    return effect;
  }

  /** Реплика по номеру источника (хост знает n, а не id элемента) взята агентом или снята. */
  userStatusBySource(ref: number, status: 'sent' | 'dropped', x?: string): Effect | null {
    const itemId = this.sourceItems.get(ref);
    return itemId === undefined ? null : this.userStatus(itemId, status, x);
  }

  /** Несброшенное — наружу (остановка хаба). */
  close(reason: 'shutdown' = 'shutdown'): void { this.batcher.flush(this.sessionId, reason); }

  remove(): void { this.batcher.drop(this.sessionId); deleteJournal(this.o.feedsDir, this.sessionId); }

  /* ───── к клиентам ───── */

  /** Подписка: решение «на уровне, догон или снапшот» принимает сервер; догон идёт сразу после ack. */
  subscribe(client: HubClient, o: { mode: SubscribeMode; since?: number }, onAck?: (ack: SubscribeAckData) => void): SubscribeAckData {
    this.attach(client);
    const lastSeq = this.lastSeq;
    const pending = o.since === undefined ? 0 : this.journal.filter((r) => r.seq > o.since! && r.seq <= lastSeq).length;
    const resume = resumeDecision({ since: o.since, lastSeq, journal: this.journalState, pending });
    this.subs.set(client.id, o.mode);
    if (o.mode !== 'live') this.gapped.delete(client.id);
    const ack: SubscribeAckData = { sessionId: this.sessionId, mode: o.mode, lastSeq, resume, partial: o.mode === 'live' ? this.projector.partial() : null };
    onAck?.(ack); // ack на проводе раньше догона (§4.1): догон идёт сразу после
    if (resume.kind === 'catchup') this.catchup(client, resume.fromSeq, resume.toSeq);
    return ack;
  }

  /** Обратно к сигналам; закрытие соединения — то же (detach). */
  unsubscribe(client: HubClient): void { this.subs.delete(client.id); this.gapped.delete(client.id); }

  /** Снапшот: всё с seq ≤ lastSeq учтено, живое идёт после. Сводку даёт хаб (реестр). */
  snapshot(session: SessionSummaryV2, limit?: number): Snapshot {
    const newestFirst = [...this.projector.list()].reverse();
    let take = limit ?? 50;
    for (;;) {
      const fitted = fitFeedPage(newestFirst, { limit: take, budgetBytes: SNAPSHOT_PAGE_BUDGET_BYTES });
      const oldest = fitted.items[0];
      const snap = {
        sessionId: this.sessionId, lastSeq: this.lastSeq, session,
        permissions: this.pendingPermissions().slice(0, 50),
        items: fitted.items, next: oldest && newestFirst.length > fitted.items.length ? fitted.next : null,
        partial: this.projector.partial(),
      };
      const parsed = snapshotSchema.safeParse(snap);
      if (parsed.success) return parsed.data;
      if (take <= 1) throw new Error(`снапшот не влезает в кадр даже из одного элемента: ${parsed.error.message.slice(0, 200)}`);
      take = Math.max(1, Math.floor(take / 2));
    }
  }

  /** Страница истории: только подписчику (страницы выдаются тем, кто строит ленту). */
  page(client: HubClient, o: { before?: string; limit?: number } = {}): FeedPageData | { error: 'NOT_SUBSCRIBED' | 'CURSOR_INVALID' } {
    if (!this.subs.has(client.id)) return { error: 'NOT_SUBSCRIBED' };
    let olderThan = Infinity;
    if (o.before !== undefined) {
      const cur = decodeFeedCursor(o.before);
      if (!cur) return { error: 'CURSOR_INVALID' };
      olderThan = cur.seq;
    }
    const newestFirst = this.projector.list().filter((it) => it.seq < olderThan).reverse();
    const fitted = fitFeedPage(newestFirst, { limit: o.limit, budgetBytes: FEED_PAGE_BUDGET_BYTES });
    const oldest = fitted.items[0];
    return { sessionId: this.sessionId, items: fitted.items, next: oldest && newestFirst.length > fitted.items.length ? fitted.next : null, lastSeq: this.lastSeq };
  }

  /** Часть элемента целиком, кусками: что обрезано до превью (поле full). */
  itemPart(itemId: string, part: FeedPart, offset = 0): FeedChunkData | null {
    const item = this.projector.get(itemId);
    if (!item) return null;
    const full = this.fulls.get(itemId);
    let text: string | undefined;
    const own = item.kind === 'text' || item.kind === 'thinking' || item.kind === 'notice' || item.kind === 'user' || item.kind === 'error' ? item.data.text : item.kind === 'compact' ? item.data.summary : undefined;
    if (part === 'text') text = full?.text ?? own;
    else if (part === 'input') text = full?.input !== undefined ? JSON.stringify(full.input) : item.kind === 'tool' && item.data.input !== undefined ? JSON.stringify(item.data.input) : undefined;
    else if (part === 'result') text = full?.result !== undefined ? JSON.stringify(full.result) : item.kind === 'tool' && item.data.result !== undefined ? JSON.stringify(item.data.result) : undefined;
    else if (part === 'output') text = item.kind === 'tool' ? item.data.output : undefined;
    else text = item.kind === 'tool' && item.data.edit ? JSON.stringify(item.data.edit) : undefined;
    if (text === undefined) return null;
    const chunk = text.slice(offset, offset + FEED_CHUNK_MAX_CHARS);
    return { sessionId: this.sessionId, itemId, part, offset, total: text.length, chunk, eof: offset + chunk.length >= text.length };
  }

  /* ───── внутри ───── */

  private take(): number {
    const seq = this.next++;
    this.o.onSeq?.(seq);
    return seq;
  }

  private publish(frame: Event, x?: string): EmitResult {
    if (PANEL_TYPES.some((p) => frame.type.startsWith(p))) {
      for (const c of this.clients.values()) c.send(frame);
      return { ok: true, seq: 0 };
    }
    this.batcher.flush(this.sessionId, 'before-event');
    if (frame.seq !== this.next) throw new Error(`seq вне очереди: кадр ${frame.seq}, ожидается ${this.next}`);
    this.next = frame.seq + 1;
    this.o.onSeq?.(frame.seq);
    this.ring.push(frame);
    this.trimRing();
    const effect = this.projector.apply(frame);
    const ref = effect.item ? { id: effect.item.id, v: effect.item.v } : undefined;
    if (journaled(frame.type)) this.write({ t: 'e', seq: frame.seq, ts: frame.ts, f: frame, ...(ref ? { iv: ref } : {}), ...(x ? { x } : {}) });
    if (effect.item) {
      if (effect.full) this.keepFull(effect.item.id, effect.full);
      this.shrink(effect);
      this.o.onItem?.(effect.item);
    }
    if (frame.type === 'event:permission.request') { this.pending.set(frame.requestId, frame.seq); this.cards.set(frame.requestId, frame); }
    if (frame.type === 'event:permission.result') { this.pending.delete(frame.requestId); this.cards.delete(frame.requestId); }
    this.route(frame, effect);
    return { ok: true, seq: frame.seq };
  }

  /** Элемент тяжелее лимита кадра (все поля на пределе сразу): сначала жертвуем выводом, затем правкой. */
  private shrink(effect: Effect): void {
    const item = effect.item!;
    if (eventFeedItem.safeParse({ v: ENVELOPE, ts: item.ts, sessionId: this.sessionId, seq: item.seq, type: 'event:feed.item', item }).success) return;
    const tool = item.kind === 'tool' ? item.data : undefined;
    if (tool?.output !== undefined) { delete tool.output; tool.full = [...new Set([...(tool.full ?? []), 'output' as const])]; }
    if (tool?.edit !== undefined && !eventFeedItem.safeParse({ v: ENVELOPE, ts: item.ts, sessionId: this.sessionId, seq: item.seq, type: 'event:feed.item', item }).success) { delete tool.edit; tool.full = [...new Set([...(tool.full ?? []), 'diff' as const])]; }
  }

  private keepFull(id: string, add: Full): void {
    const cur = this.fulls.get(id) ?? {};
    const next: Full = { ...cur };
    if (add.text !== undefined && bytes(add.text) <= FULL_MAX_BYTES) next.text = add.text;
    if (add.input !== undefined && bytes(add.input) <= FULL_MAX_BYTES) next.input = add.input;
    if (add.result !== undefined && bytes(add.result) <= FULL_MAX_BYTES) next.result = add.result;
    if (next.text === cur.text && next.input === cur.input && next.result === cur.result) return;
    this.fulls.set(id, next);
  }

  private rememberSource(x: string, itemId?: string): void {
    this.lastX = x;
    const at = x.lastIndexOf(':');
    const n = Number(x.slice(at + 1));
    if (itemId !== undefined && Number.isSafeInteger(n)) this.sourceItems.set(n, itemId);
  }

  private write(rec: JournalRecord): void {
    appendJournal(this.o.feedsDir, this.sessionId, rec);
    if (rec.x) this.lastX = rec.x;
    // журнал мог отсутствовать на момент старта — теперь он есть и начинается с этой записи
    if (this.journalState.firstSeq === null) this.journalState = { ...this.journalState, firstSeq: rec.seq, ok: true };
    if (this.journal.length === 0) this.noteFirst(rec);
    if (rec.x === TRANSCRIPT_SOURCE) this.hasTranscript = true;
    this.journal.push(rec.iv ? { seq: rec.seq, iv: rec.iv } : { seq: rec.seq });
  }

  /** Журнал на диске → проекция: те же id и версии, что до рестарта (инвариант 9). */
  private replay(rec: JournalRecord): void {
    if (rec.x) this.lastX = rec.x;
    if (rec.t === 'e') {
      const f = rec.f as { type: string } & Record<string, unknown>;
      if (f.type === 'event:feed.hole') { this.journalState = { ...this.journalState, hole: rec.seq }; return; }
      if (f.type === 'event:queue.status') { this.projector.userStatus(rec.iv ?? { id: `b${rec.seq}`, v: 1 }, rec.seq, f['status'] as 'sent' | 'dropped'); return; }
      if (f.type === 'event:permission.request') { this.pending.set(String(f['requestId']), rec.seq); this.cards.set(String(f['requestId']), f as unknown as Event); }
      if (f.type === 'event:permission.result') { this.pending.delete(String(f['requestId'])); this.cards.delete(String(f['requestId'])); }
      this.projector.apply(f as unknown as Event, rec.iv);
      return;
    }
    const status = rec.status === 'sent' || rec.status === 'dropped' ? rec.status : 'queued';
    const itemId = rec.iv?.id ?? `b${rec.seq}`;
    if (rec.x) this.rememberSource(rec.x, itemId);
    this.projector.user({ id: itemId, v: rec.iv?.v ?? 1 }, rec.seq, rec.ts, rec.text, { images: rec.images, internal: rec.internal, status });
  }

  /** Догон из журнала: каждый изменившийся элемент один раз, с итоговой версией; дельт в окне догона нет. */
  private catchup(client: HubClient, fromSeq: number, toSeq: number): void {
    const ts = this.now();
    const base = { v: ENVELOPE, ts, sessionId: this.sessionId, seq: toSeq };
    client.send({ ...base, type: 'event:feed.sync', phase: 'start', fromSeq, toSeq });
    const seen = new Set<string>();
    for (const ref of this.journal) {
      if (ref.seq <= fromSeq || ref.seq > toSeq || !ref.iv || seen.has(ref.iv.id)) continue;
      seen.add(ref.iv.id);
      const item = this.projector.get(ref.iv.id);
      if (item) client.send({ ...base, type: 'event:feed.item', item });
    }
    client.send({ ...base, type: 'event:feed.sync', phase: 'end', toSeq });
  }

  /** Кому что: уровень 1 — весь поток; уровень 2 — сигналы всем, лента — подписчикам, дельты — только live. */
  private route(frame: Event, effect: Effect): void {
    for (const c of this.clients.values()) {
      if (c.level === 1) { c.send(frame); continue; }
      const sub = this.subs.get(c.id);
      if (sub && effect.item) c.send({ v: ENVELOPE, ts: frame.ts, sessionId: this.sessionId, seq: frame.seq, type: 'event:feed.item', item: effect.item });
      if (effect.signal || (sub && effect.subscribers)) c.send(frame);
    }
  }

  private routeItem(ts: number, seq: number, effect: Effect): void {
    if (!effect.item) return;
    this.shrink(effect);
    for (const c of this.clients.values()) {
      if (c.level === 2 && this.subs.has(c.id)) c.send({ v: ENVELOPE, ts, sessionId: this.sessionId, seq, type: 'event:feed.item', item: effect.item });
    }
  }

  /** Батч дельт: только live; у кого буфер переполнен — пропуск с gap, элемент потом придёт целиком. */
  private sendDelta(batch: DeltaBatchOut): void {
    const frame = { v: ENVELOPE, ts: this.now(), sessionId: this.sessionId, seq: this.lastDeltaSeq, type: 'event:feed.delta', parts: batch.parts };
    if (!eventFeedDelta.safeParse(frame).success) return;
    for (const c of this.clients.values()) {
      if (c.level !== 2 || this.subs.get(c.id) !== 'live') continue;
      if ((c.bufferedBytes?.() ?? 0) > CLIENT_BUFFER_SOFT_BYTES) { this.gapped.add(c.id); continue; }
      c.send(this.gapped.delete(c.id) ? { ...frame, gap: true } : frame);
    }
  }

  private trimRing(): void { if (this.ring.length > RING_MAX) this.ring.splice(0, this.ring.length - RING_MAX); }
}
