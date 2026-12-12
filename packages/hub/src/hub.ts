// Хаб (срез 1, шаг 2): рукопожатие уровней 1 и 2, маршрутизация команд, подписки, снапшот и страницы —
// без сокетов (транспорт — wss.ts). Сюда хост движков кладёт кадры потока, сюда клиенты шлют команды.
// Спецификация — docs/design/v2/protocol-v2.md §3–§4, §7, §9, §12.
import {
  ENVELOPE_VERSION, FEED_QUEUE_TEXT_MAX, HELLO_FEATURES, PROTOCOL_LEVEL, SERVER_FEATURES, SUBSCRIPTION_MAX,
  negotiateLevel, parseFrame, parseFrameV2,
  type CmdHello, type SessionSummaryV2, type SessionSummaryWithQueueV2, type SubscribeMode,
} from '@perimeter/protocol';
import { SessionStream, type Draft, type EmitResult, type HubClient } from './stream.js';
import type { Effect } from './projector.js';

/** Соединение клиента: уровень ставит рукопожатие. */
export interface HubConn extends HubClient { level: 1 | 2 }

export type ReplyData = { ok: true; data?: unknown } | { ok: false; code: string; message: string; data?: unknown };

/** Реестр сессий: сводки, очереди и lastSeq знает менеджер сессий (хост), не хаб. */
export interface SessionRegistry {
  summary(sessionId: string): SessionSummaryV2 | undefined;
  list(): SessionSummaryV2[];
  /** очередь сессии — в форме v1 (картинки base64) или v2 (числом): queueFor приводит к уровню соединения */
  queue(sessionId: string): ReadonlyArray<Record<string, unknown>> | undefined;
  /** lastSeq, переживший kill -9 (реестр мог уйти вперёд журнала); нет — undefined */
  lastSeq(sessionId: string): number | undefined;
  /** профили аккаунтов для cmd:profile.list и hello уровня 1 */
  profiles?(): unknown[];
}

/** Команды движка и реестра (реплика, карточка, стоп, имя, создание, панели) исполняет хост; клиент — для формы кадра. */
export type Dispatch = (frame: Record<string, unknown>, client: HubConn) => Promise<ReplyData> | ReplyData;

export interface HubOptions {
  feedsDir: string;
  version: string;
  registry: SessionRegistry;
  /** нет — команды движка получают err UNSUPPORTED */
  dispatch?: Dispatch;
  /** что сверх базового хаб объявляет в ack (panels, rb — когда их держит хост) */
  features?: readonly string[];
  /** seq сессии ушёл вперёд — реестр запоминает (с коалесценцией) */
  onSeq?: (sessionId: string, seq: number) => void;
  now?: () => number;
}

/** Что держит сам хаб: device.auth — срез 2; panels и rb объявляет хост, который их исполняет. */
const OWN_FEATURES: readonly string[] = SERVER_FEATURES.filter((f) => f !== 'device.auth' && f !== 'panels' && f !== 'rb');

/** Кадры с картинками: тяжелее кадра ленты, их потолок — maxPayload транспорта (как в v1). */
const BULKY_COMMANDS: readonly string[] = ['cmd:message.send'];

const ack = (ts: number, id: string, data?: unknown): Record<string, unknown> => ({ v: ENVELOPE_VERSION, ts, id, ok: true, ...(data !== undefined ? { data } : {}) });
const fail = (ts: number, id: string, code: string, message: string, data?: unknown): Record<string, unknown> => ({ v: ENVELOPE_VERSION, ts, id, ok: false, code, message, ...(data !== undefined ? { data } : {}) });

/** Кадр тяжелее лимита с этой командой — не ошибка: картинки с репликой едут в кадре (§10.1). */
export function isBulky(type: unknown): boolean { return BULKY_COMMANDS.includes(type as string); }

/**
 * Форма очереди зависит от уровня соединения (§12.1): уровню 2 — картинки числом и превью текста; уровню 1 —
 * как в v1, с base64 (у хоста v2 картинок в очереди нет — старое окно увидит реплику без счётчика картинок).
 */
export function queueFor(level: 1 | 2, queue: ReadonlyArray<Record<string, unknown>> | undefined): Record<string, unknown>[] | undefined {
  if (!queue) return undefined;
  if (level === 1) return queue.map((q) => { const { images, truncated: _t, ...rest } = q; return Array.isArray(images) ? { ...rest, images } : rest; });
  return queue.map((q) => {
    const text = String(q['text'] ?? '');
    const images = q['images'];
    const count = Array.isArray(images) ? images.length : typeof images === 'number' ? images : 0;
    return {
      id: q['id'], ts: q['ts'], sent: q['sent'],
      text: text.length > FEED_QUEUE_TEXT_MAX ? text.slice(0, FEED_QUEUE_TEXT_MAX) : text,
      ...(text.length > FEED_QUEUE_TEXT_MAX ? { truncated: true } : {}),
      ...(count > 0 ? { images: count } : {}),
    };
  });
}

export class Hub {
  private readonly streams = new Map<string, SessionStream>();
  private readonly conns = new Map<string, HubConn>();
  private readonly ready = new Set<string>();
  /** подписки соединения: id сессий в режимах live/watch */
  private readonly subs = new Map<string, Set<string>>();
  private readonly startedAt: number;
  private readonly now: () => number;

  constructor(private readonly o: HubOptions) {
    this.now = o.now ?? Date.now;
    this.startedAt = this.now();
  }

  features(): string[] { return [...new Set([...OWN_FEATURES, ...(this.o.features ?? [])])]; }
  /** Потоки, у которых были события (создаётся лениво — первым событием или подпиской). */
  sessions(): SessionStream[] { return [...this.streams.values()]; }
  connected(): number { return this.ready.size; }

  /** Соединение пришло (рукопожатие ещё впереди). */
  add(c: HubConn): void { this.conns.set(c.id, c); }

  /** Соединение ушло: отписывается от всего. */
  remove(c: HubConn): void {
    this.conns.delete(c.id);
    this.ready.delete(c.id);
    this.subs.delete(c.id);
    for (const s of this.streams.values()) s.detach(c);
  }

  stream(sessionId: string): SessionStream {
    let s = this.streams.get(sessionId);
    if (!s) {
      s = new SessionStream({
        sessionId, feedsDir: this.o.feedsDir, registryLastSeq: this.o.registry.lastSeq(sessionId), now: this.now,
        onSeq: (seq) => this.o.onSeq?.(sessionId, seq),
      });
      // каждый прошедший рукопожатие слушает каждую сессию: сигналы нужны всем (§4.2), лента — по подписке
      for (const c of this.conns.values()) if (this.ready.has(c.id)) s.attach(c);
      this.streams.set(sessionId, s);
    }
    return s;
  }

  /** Сессия удалена: поток и журнал — тоже. */
  drop(sessionId: string): void {
    const s = this.streams.get(sessionId);
    if (!s) return;
    s.remove();
    this.streams.delete(sessionId);
  }

  /* ───── от движка (хост) ───── */

  emit(sessionId: string, draft: Draft): EmitResult { return this.stream(sessionId).emit(draft); }
  delta(sessionId: string, kind: 'text' | 'thinking' | 'input_json', text: string, tool?: string): void { this.stream(sessionId).delta(kind, text, tool); }
  user(sessionId: string, text: string, o: { images?: number; clientTag?: string; internal?: boolean } = {}): { seq: number; itemId: string } { return this.stream(sessionId).user(text, o); }
  userStatus(sessionId: string, itemId: string, status: 'sent' | 'dropped'): Effect | null { return this.stream(sessionId).userStatus(itemId, status); }
  /** Несброшенные батчи — наружу (остановка хаба). */
  closeAll(): void { for (const s of this.streams.values()) s.close('shutdown'); }

  /**
   * Слова хоста о сессии изменились (запись m или список attach): сводка — в реестр-зеркало, клиентам — сигналы
   * (§4.2, §9.3): новая сессия — `session.created`, изменение сведений — `session.updated` (полная сводка), очередь —
   * своим кадром `session.queue`. Всем прошедшим рукопожатие, не только подписчикам. Уровню 1 — как в v1: создание и
   * очередь в его форме (кадр updated его схема не знает). Кто держит реестр-зеркало — HostLink (hostlink.ts).
   */
  sessionChanged(session: SessionSummaryWithQueueV2, prev: SessionSummaryWithQueueV2 | undefined): void {
    const ts = this.now();
    const queueChanged = JSON.stringify(prev?.queue ?? []) !== JSON.stringify(session.queue ?? []);
    for (const c of this.conns.values()) {
      if (!this.ready.has(c.id)) continue;
      const queue = queueFor(c.level, session.queue);
      const full = { ...session, ...(queue !== undefined ? { queue } : {}) };
      if (!prev) c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.created', session: full });
      else if (c.level === 2) c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.updated', session: full });
      if (queueChanged && (session.queue !== undefined || prev?.queue !== undefined)) {
        c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.queue', sessionId: session.id, queue: queue ?? [] });
      }
    }
  }

  /** Сессия удалена (запись x): реестр и журнал — дело звавшего; клиенты узнают `session.deleted`, поток закрывается. */
  sessionDeleted(sessionId: string): void {
    this.drop(sessionId);
    const ts = this.now();
    for (const c of this.conns.values()) {
      if (this.ready.has(c.id) && c.level === 2) c.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.deleted', sessionId });
    }
  }

  /** Общий кадр всем прошедшим рукопожатие (profiles, projects, usage). */
  broadcast(frame: Record<string, unknown>): void { for (const c of this.conns.values()) if (this.ready.has(c.id)) c.send(frame); }

  /* ───── от клиента ───── */

  /**
   * Кадр от клиента. Отвечает через send. Незнакомая команда и кадр без id — молча (как сервер v1);
   * команда до рукопожатия — тоже: клиент обязан начать с hello.
   */
  async command(client: HubConn, raw: unknown): Promise<void> {
    const parsed = parseFrameV2(raw, parseFrame);
    if (!parsed.ok) {
      if (typeof raw === 'object' && raw !== null && typeof (raw as Record<string, unknown>)['id'] === 'string') {
        client.send(fail(this.now(), (raw as Record<string, unknown>)['id'] as string, parsed.code, parsed.error.slice(0, 500)));
      }
      return;
    }
    if ('unknownType' in parsed) return;
    const f = parsed.frame as unknown as Record<string, unknown>;
    const type = f['type'];
    if (type === 'cmd:hello') { this.hello(client, parsed.frame as unknown as CmdHello); return; }
    if (typeof type !== 'string' || !type.startsWith('cmd:') || typeof f['id'] !== 'string') return;
    if (!this.ready.has(client.id)) return;
    const id = f['id'];
    try {
      await this.route(client, id, type, f);
    } catch (e) {
      client.send(fail(this.now(), id, 'INTERNAL', `команда не исполнилась: ${e instanceof Error ? e.message : String(e)}`.slice(0, 2000)));
    }
  }

  private async route(client: HubConn, id: string, type: string, f: Record<string, unknown>): Promise<void> {
    const ts = this.now();
    switch (type) {
      case 'cmd:ping':
        return this.ok(client, id);
      case 'cmd:session.list':
        return this.ok(client, id, { sessions: this.summaries(client.level) });
      case 'cmd:profile.list':
        if (client.level === 1) return this.no(client, id, type);
        return this.ok(client, id, { profiles: this.o.registry.profiles?.() ?? [] });
      case 'cmd:session.subscribe':
      case 'cmd:session.unsubscribe':
      case 'cmd:snapshot.get':
      case 'cmd:feed.page':
      case 'cmd:feed.item': {
        if (client.level === 1) return this.no(client, id, type);
        const sessionId = String(f['sessionId'] ?? '');
        const summary = this.o.registry.summary(sessionId);
        if (!summary) return this.fail(client, id, 'SESSION_NOT_FOUND', `нет сессии ${sessionId}`);
        if (type === 'cmd:session.subscribe') return this.subscribe(client, id, sessionId, summary, f);
        if (type === 'cmd:session.unsubscribe') {
          this.stream(sessionId).unsubscribe(client);
          this.subs.get(client.id)?.delete(sessionId);
          return this.ok(client, id);
        }
        const stream = this.stream(sessionId);
        const limit = typeof f['limit'] === 'number' ? f['limit'] : undefined;
        if (type === 'cmd:snapshot.get') return this.ok(client, id, stream.snapshot(summary, limit));
        if (type === 'cmd:feed.page') {
          if (!this.subs.get(client.id)?.has(sessionId)) return this.fail(client, id, 'NOT_SUBSCRIBED', 'страницы ленты — только подписчику: сначала cmd:session.subscribe');
          const page = stream.page(client, { before: typeof f['before'] === 'string' ? f['before'] : undefined, limit });
          return 'error' in page ? this.fail(client, id, page.error, page.error === 'NOT_SUBSCRIBED' ? 'страницы ленты — только подписчику' : 'курсор страницы не разбирается') : this.ok(client, id, page);
        }
        const chunk = stream.itemPart(String(f['itemId'] ?? ''), f['part'] as 'text', typeof f['offset'] === 'number' ? f['offset'] : 0);
        return chunk ? this.ok(client, id, chunk) : this.fail(client, id, 'NOT_FOUND', 'нет элемента или у него нет такой части');
      }
      default: {
        const run = this.o.dispatch;
        if (!run) return this.no(client, id, type);
        const r = await run(f, client);
        client.send(r.ok ? ack(ts, id, r.data) : fail(ts, id, r.code, r.message.slice(0, 2000), r.data));
      }
    }
  }

  /**
   * Рукопожатие (§3.1): уровень — минимум из proto клиента и сервера; event:hello (уровню 1 — со списками);
   * догон и перевыпуск карточек — уровню 1; ack последним. Синхронно: живой поток не вклинится.
   */
  private hello(client: HubConn, cmd: CmdHello): void {
    const level = negotiateLevel(cmd.proto, PROTOCOL_LEVEL) as 1 | 2;
    const ts = this.now();
    client.level = level;
    // повторный hello на том же сокете — новое рукопожатие: прежние подписки не действуют
    for (const s of this.streams.values()) s.detach(client);
    this.subs.delete(client.id);
    this.ready.add(client.id);
    for (const s of this.streams.values()) s.attach(client);
    const server = { version: this.o.version, uptimeMs: Math.max(0, ts - this.startedAt) };
    const sessions = this.summaries(level);
    const profiles = this.o.registry.profiles?.();
    client.send(level === 1
      ? { v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:hello', server, sessions, ...(profiles?.length ? { profiles } : {}) }
      : { v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:hello', server });
    if (level === 1) {
      this.catchUp(client, cmd.lastSeq ?? {});
      for (const s of this.streams.values()) s.reissueCards();
    }
    client.send(level === 2 ? ack(ts, cmd.id, { proto: level, features: this.features() }) : ack(ts, cmd.id, { features: [...HELLO_FEATURES] }));
  }

  /** Список сессий в форме уровня: уровню 1 — с очередью, как в v1 (окно 0.3.x читает очередь из списка). */
  private summaries(level: 1 | 2): SessionSummaryV2[] {
    const all = this.o.registry.list();
    if (level === 2) return all;
    return all.map((s) => { const q = this.o.registry.queue(s.id); return q ? { ...s, queue: q } : s; });
  }

  /** Догон уровня 1 по lastSeq клиента (как в 0.3.19): ринг; не покрыл — RESYNC_NEEDED из транскрипта. */
  private catchUp(client: HubConn, lastSeq: Record<string, number>): void {
    const ts = this.now();
    for (const [sid, last] of Object.entries(lastSeq)) {
      const s = this.streams.get(sid);
      if (!s) continue; // такой сессии сервер не знает — догонять нечего
      const current = s.lastSeq;
      const oldest = s.ringOldestSeq();
      // клиент впереди сервера (после kill -9 номера будут переиспользованы), ринг пуст или не покрывает курсор
      const lost = last > current || (oldest === null ? current > last : last < oldest - 1);
      if (lost) {
        client.send({ v: ENVELOPE_VERSION, ts, sessionId: sid, seq: 0, type: 'event:error', code: 'RESYNC_NEEDED', message: `события ${last + 1}..${current} недоступны из ринг-буфера — нужен ресинк из транскрипта` });
        continue;
      }
      for (const e of s.sinceRing(last)) client.send(e);
    }
  }

  private subscribe(client: HubConn, id: string, sessionId: string, summary: SessionSummaryV2, f: Record<string, unknown>): void {
    let set = this.subs.get(client.id);
    if (!set?.has(sessionId)) {
      if ((set?.size ?? 0) >= SUBSCRIPTION_MAX) return this.fail(client, id, 'LIMIT', `на соединение не больше ${SUBSCRIPTION_MAX} подписок`, { max: SUBSCRIPTION_MAX });
      (set ??= new Set()).add(sessionId);
      this.subs.set(client.id, set);
    }
    const mode: SubscribeMode = f['mode'] === 'watch' ? 'watch' : 'live';
    const since = typeof f['since'] === 'number' ? f['since'] : undefined;
    const stream = this.stream(sessionId);
    // ack на проводе раньше догона; текущие факты — после догона (§4.1)
    stream.subscribe(client, { mode, since }, (a) => this.ok(client, id, a));
    this.facts(client, stream, summary);
  }

  /** Текущие факты сессии — этому клиенту после ack подписки (§4.1): сводка, очередь, висящие карточки с исходным seq. */
  private facts(client: HubConn, stream: SessionStream, summary: SessionSummaryV2): void {
    const ts = this.now();
    const queue = queueFor(client.level, this.o.registry.queue(stream.sessionId));
    client.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.updated', session: { ...summary, ...(queue !== undefined ? { queue } : {}) } });
    if (queue !== undefined) client.send({ v: ENVELOPE_VERSION, ts, seq: 0, type: 'event:session.queue', sessionId: stream.sessionId, queue });
    for (const card of stream.pendingCards()) client.send(card);
  }

  private ok(client: HubConn, id: string, data?: unknown): void { client.send(ack(this.now(), id, data)); }
  private fail(client: HubConn, id: string, code: string, message: string, data?: unknown): void { client.send(fail(this.now(), id, code, message, data)); }
  /** Команду уровня 2 прислали на соединении уровня 1 — или хост не подключён. */
  private no(client: HubConn, id: string, type: string): void {
    this.fail(client, id, 'UNSUPPORTED', `сервер не исполняет ${type} на этом соединении`);
  }
}
