// Буфер потока сессии, пока хаба нет (срез 1, шаг 3). Хост — источник событий и их счётчика: каждая запись
// получает номер n, хаб подтверждает по n, подтверждённое убирается. Чтобы после любого обрыва выходило
// «всё по одному разу», хост шлёт записи после курсора хаба, а курсор хаб берёт из своего журнала (запись `x`).
// Не влезло — старое приносится в жертву, на месте первого потерянного остаётся запись gap.
import { FEED_TEXT_MAX, type HostRecord } from '@perimeter/protocol';

export interface OutboxOptions {
  /** записей на сессию (по умолчанию 20 000) */
  maxRecords?: number;
  /** байт на сессию (по умолчанию 32 МиБ) */
  maxBytes?: number;
}

/** Запись без номера источника — его выдаёт буфер. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type HostRecordDraft = DistributiveOmit<HostRecord, 'n'>;
interface Item { n: number; bytes: number; r: HostRecord }

const DEFAULT_RECORDS = 20_000;
const DEFAULT_BYTES = 32 * 1024 * 1024;
const GAP_BYTES = 16;
type Delta = Extract<HostRecord, { k: 'd' }>;

export class SessionOutbox {
  private items: Item[] = [];
  private next = 1;
  private bytes = 0;
  private readonly maxRecords: number;
  private readonly maxBytes: number;

  constructor(o: OutboxOptions = {}) {
    this.maxRecords = o.maxRecords ?? DEFAULT_RECORDS;
    this.maxBytes = o.maxBytes ?? DEFAULT_BYTES;
  }

  /** последний выданный номер источника */
  get lastN(): number { return this.next - 1; }
  /** первый номер, ещё ждущий подтверждения; null — всё подтверждено */
  get oldestN(): number | null { return this.items[0]?.n ?? null; }
  get size(): number { return this.items.length; }

  /** Запись в поток: номер источника выдаётся здесь и едет с записью. */
  push(r: HostRecordDraft): number {
    const n = this.next++;
    const rec = { ...r, n } as HostRecord;
    const bytes = JSON.stringify(rec).length + 16;
    this.items.push({ n, bytes, r: rec });
    this.bytes += bytes;
    this.trim();
    return n;
  }

  /**
   * Хаб принял по n включительно. Печатающий хвост (последняя запись — печать) не снимается, даже если подтверждён:
   * пока блок не дописан, после обрыва хаб увидит печать с начала — запись одна, текст в ней целый.
   */
  ack(n: number): void {
    while (this.items.length && this.items[0]!.n <= n && !(this.items.length === 1 && this.items[0]!.r.k === 'd')) {
      this.bytes -= this.items[0]!.bytes;
      this.items.shift();
    }
  }

  /**
   * Что шлём после курсора хаба. Запись gap идёт первой, если между курсором и первой сохранённой записью что-то
   * потеряно. Её номер — первый потерянный после курсора: сам gap помнит первую выпавшую из буфера, но хаб мог
   * успеть принять её и ещё несколько (подтверждения не дошли до хоста) — тогда по его курсору дыра позже, а записи
   * до курсора не терялись. Ничего не потеряно — gap не шлём (поймано на windows-latest: хаб применял записи,
   * пока закрывался, — курсор ушёл за номер gap, дыру в журнале не отметило, блоки между молча пропали).
   */
  after(cursor: number): HostRecord[] {
    const rest = this.items.filter((i) => i.n > cursor).map((i) => i.r);
    const head = this.items[0];
    if (!head || head.r.k !== 'gap') return rest;
    const kept = rest.filter((r) => r.k !== 'gap');
    const firstKept = this.items[1];
    const firstLost = cursor < 0 ? head.n : cursor + 1;
    if (!firstKept || firstKept.n <= Math.max(1, firstLost)) return kept;
    return [{ ...head.r, n: Math.max(1, firstLost) }, ...kept];
  }

  /**
   * Хвост из дельт одной печати — одна запись с целым текстом: хаб вернётся посреди печати и увидит её с начала.
   * Номер — последний в хвосте: курсор хаба не может оказаться внутри (дельты в журнал не пишутся).
   */
  private compactTail(): void {
    const last = this.items[this.items.length - 1];
    if (!last || last.r.k !== 'd') return;
    let start = this.items.length - 1;
    while (start > 0) {
      const prev = this.items[start - 1]!.r;
      if (prev.k !== 'd' || prev.kind !== last.r.kind) break;
      start--;
    }
    const run = this.items.slice(start);
    if (run.length < 2) return;
    const text = run.map((i) => (i.r as Delta).text).join('');
    const tool = run.map((i) => (i.r as Delta).tool).find((t) => t !== undefined);
    // проектор держит первые FEED_TEXT_MAX символов печати — дольше не нужно
    const rec: HostRecord = { n: last.n, k: 'd', kind: last.r.kind, text: text.slice(0, FEED_TEXT_MAX + 1), ...(tool ? { tool } : {}) };
    const bytes = JSON.stringify(rec).length + 16;
    for (const i of run) this.bytes -= i.bytes;
    this.items.splice(start, run.length, { n: last.n, bytes, r: rec });
    this.bytes += bytes;
  }

  private trim(): void {
    this.compactTail();
    const over = (): boolean => this.bytes > this.maxBytes || this.items.length > this.maxRecords;
    if (!over()) return;
    let gapN: number | null = null;
    while (this.items.length > 0 && over()) {
      const head = this.items.shift()!;
      this.bytes -= head.bytes;
      if (gapN === null) gapN = head.n;
    }
    const n = gapN ?? this.next++;
    this.items.unshift({ n, bytes: GAP_BYTES, r: { n, k: 'gap' } });
    this.bytes += GAP_BYTES;
  }
}
