// Реестр устройств и спаривание (срез 2 «Доступ», спецификация §3.2): кто может входить снаружи — по ключу, а не по
// паролю. Устройство — пара ключей WebCrypto у клиента; здесь — его отпечаток, публичный ключ, имя, права.
// Файл один, JSON, права 0600, запись атомарная и с коалесценцией (как реестр сессий хоста). Спаривание — талон в
// памяти: секрет в ссылке для QR и код сверки живут PAIR_TTL_MS; подтверждает владелец в пульте.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  DEVICE_DEFAULT_RIGHTS, DEVICE_LIST_MAX, PAIR_TTL_MS,
  deviceInfoSchema, deviceFingerprint, formatPairCode, importDeviceKey, isValidPairSecret, newPairSecret, pairLinkUrl,
  type DeviceInfo, type DevicePairData, type DeviceRight, type EventDevicePair,
} from '@perimeter/protocol';

/** Устройство в реестре: то, что едет на проводе (DeviceInfo), плюс публичный ключ — им проверяется рукопожатие. */
export const deviceRecordSchema = deviceInfoSchema.extend({
  /** SPKI, base64 (protocol/device.ts): отпечаток id — sha-256 от него */
  pubkey: z.string().min(64).max(160),
});
export type DeviceRecord = z.infer<typeof deviceRecordSchema>;

/** Где живут устройства: файл или память (тесты). */
export interface DeviceStore {
  /** нет файла или битый — пусто (битый не перезаписывается до первого save) */
  load(): DeviceRecord[];
  /** сохранить; записи сливаются в окно коалесценции — flush() пишет немедленно */
  save(devices: DeviceRecord[]): void;
  flush(): void;
}

/** Реестр в памяти: тестам и пульту, которому файл не нужен. */
export class MemoryDeviceStore implements DeviceStore {
  devices: DeviceRecord[] = [];
  load(): DeviceRecord[] { return this.devices.map((d) => ({ ...d })); }
  save(devices: DeviceRecord[]): void { this.devices = devices.map((d) => ({ ...d })); }
  flush(): void {}
}

/** Реестр в файле `<данные>/devices.json`: `{ version: 1, devices: [...] }`. */
export class FileDeviceStore implements DeviceStore {
  private timer: NodeJS.Timeout | null = null;
  private pending: DeviceRecord[] | null = null;

  constructor(readonly file: string, private readonly coalesceMs = 200, private readonly log: (line: string) => void = () => {}) {}

  load(): DeviceRecord[] {
    if (!existsSync(this.file)) return [];
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (err) {
      this.log(`[devices] реестр устройств битый (${String((err as Error)?.message ?? err).slice(0, 120)}) — пусто, первым сохранением перезапишется`);
      return [];
    }
    if (typeof raw !== 'object' || raw === null || (raw as { version?: unknown })['version'] !== 1 || !Array.isArray((raw as { devices?: unknown })['devices'])) {
      this.log('[devices] реестр устройств не той формы — пусто, первым сохранением перезапишется');
      return [];
    }
    const out: DeviceRecord[] = [];
    for (const d of (raw as { devices: unknown[] })['devices']) {
      const r = deviceRecordSchema.safeParse(d);
      if (r.success) out.push(r.data);
      else this.log(`[devices] запись устройства не той формы — пропущена: ${r.error.message.slice(0, 120)}`);
    }
    return out;
  }

  save(devices: DeviceRecord[]): void {
    this.pending = devices.map((d) => ({ ...d }));
    if (this.coalesceMs <= 0) return this.flush();
    this.timer ??= setTimeout(() => { this.timer = null; this.flush(); }, this.coalesceMs);
    this.timer.unref?.();
  }

  /** Записать накопленное сейчас: временный файл + переименование, права файла сохраняются (новый — 0600). */
  flush(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    const devices = this.pending;
    if (devices === null) return;
    this.pending = null;
    const text = `${JSON.stringify({ version: 1, devices }, null, 1)}\n`;
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      let mode = 0o600;
      try { mode = statSync(this.file).mode & 0o777; } catch { /* нового файла — 0600 */ }
      const tmp = `${this.file}.${process.pid}.tmp`;
      writeFileSync(tmp, text, { encoding: 'utf8', mode });
      renameSync(tmp, this.file);
    } catch (err) {
      // реестр должен писаться, но не ронять хаб: отказ — в лог; снимок остаётся в памяти до следующего save
      this.log(`[devices] реестр устройств не записан (${String((err as Error)?.message ?? err).slice(0, 200)})`);
    }
  }
}

/** Что уходит пульту (cmd:device.list): без публичного ключа, с отметкой «это соединение». */
export type DeviceView = DeviceInfo;

/** lastSeenAt на диск — не чаще: живое соединение молчит часами, а писать реестр из-за каждого кадра незачем. */
export const DEVICE_SEEN_EVERY_MS = 5 * 60_000;

/**
 * Реестр устройств: кто может войти снаружи. Отзыв действует сразу и необратимо — запись удаляется, соединения
 * устройства закрывает хаб (4402), снова войти можно только новым спариванием.
 */
export class DeviceRegistry {
  private readonly devices = new Map<string, DeviceRecord>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: DeviceStore, private readonly now: () => number = Date.now, private readonly log: (line: string) => void = () => {}) {}

  /** Прочитать файл; чей отпечаток не сходится с ключом — не устройство (файл правили руками или он побился). */
  async load(): Promise<number> {
    this.devices.clear();
    let kept = 0;
    for (const d of this.store.load()) {
      let fp = '';
      try { fp = await deviceFingerprint(d.pubkey); } catch { /* не ключ — ниже отбросится */ }
      if (fp !== d.id) {
        this.log(`[devices] устройство «${d.name}» отброшено: отпечаток не сходится с ключом`);
        continue;
      }
      this.devices.set(d.id, d);
      kept++;
    }
    return kept;
  }

  list(): DeviceRecord[] { return [...this.devices.values()]; }
  get(id: string): DeviceRecord | undefined { return this.devices.get(id); }
  has(id: string): boolean { return this.devices.has(id); }
  get size(): number { return this.devices.size; }

  views(current?: string): DeviceView[] {
    return this.list().map(({ pubkey: _pubkey, ...info }) => (info.id === current ? { ...info, current: true } : info));
  }

  /** Новое спаренное устройство; лишних в реестре нет (DEVICE_LIST_MAX). */
  add(d: Omit<DeviceRecord, 'pairedAt'>): DeviceRecord | null {
    if (!this.devices.has(d.id) && this.devices.size >= DEVICE_LIST_MAX) return null; // перепарить своё — можно
    const rec: DeviceRecord = { ...d, pairedAt: this.now() };
    this.devices.set(rec.id, rec);
    this.persist();
    return rec;
  }

  /** Отозвать: устройство исчезает из реестра — соединения закроет хаб по onChange. */
  revoke(id: string): boolean {
    if (!this.devices.delete(id)) return false;
    this.persist();
    return true;
  }

  /** Устройство подало знак жизни: в памяти сразу, на диск — не чаще раза в DEVICE_SEEN_EVERY_MS. */
  touch(id: string): void {
    const rec = this.devices.get(id);
    if (!rec) return;
    const ts = this.now();
    if (rec.lastSeenAt !== undefined && ts - rec.lastSeenAt < DEVICE_SEEN_EVERY_MS) { rec.lastSeenAt = ts; return; }
    rec.lastSeenAt = ts;
    this.store.save(this.list());
  }

  /** Реестр изменился (спарено, отозвано): подписчик закрывает соединения отозванных. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  private persist(): void {
    this.store.save(this.list());
    for (const fn of this.listeners) fn();
  }
}

// ─── Спаривание ────────────────────────────────────────────────────────────

/** Талон спаривания: живёт PAIR_TTL_MS, секретом тайлится ссылка, кодом сверяется устройство. */
export interface PairTicket {
  pairId: string;
  secret: string;
  code: string;
  url: string;
  expiresAt: number;
  /** имя, которое дал пульт в pair.start; имя из join — первое */
  name?: string;
  /** устройство прислало ключ — ждёт подтверждения владельца */
  joined?: { pubkey: string; fingerprint: string; name: string; platform?: string };
}

/** Не больше стольких ждущих талонов: спаривание начинает пульт, забытые диалоги не должны копиться. */
export const PAIR_PENDING_MAX = 8;

export type PairJoinResult = { ok: true; code: string; expiresAt: number } | { ok: false; code: 'PAIR_NOT_FOUND' | 'PAIR_TAKEN' | 'UNAUTHORIZED'; message: string };
export type PairConfirmResult = { ok: true; device: DeviceView } | { ok: false; code: 'PAIR_NOT_FOUND' | 'PAIR_PENDING' | 'UNSUPPORTED' | 'LIMIT'; message: string };

export interface PairingOptions {
  /** публичный адрес пульта (https://домен): без него ссылку для QR не собрать — спаривание закрыто */
  publicOrigin?: string;
  ttlMs?: number;
  now?: () => number;
}

/** Спаривание по QR с кодом сверки — в памяти хаба: не подтверждённый до рестарта талон просто умирает. */
export class Pairing {
  private readonly tickets = new Map<string, PairTicket>();
  private readonly listeners = new Set<(e: EventDevicePair) => void>();
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(private readonly o: PairingOptions) {
    this.ttlMs = o.ttlMs ?? PAIR_TTL_MS;
    this.now = o.now ?? Date.now;
  }

  /** Событие пульту — каждое спаривание по фазам: заведено, устройство присоединилось, подтверждено, отменено. */
  listen(fn: (e: EventDevicePair) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }

  /** Спаривание доступно, только когда известен публичный адрес пульта. */
  get available(): boolean { return this.o.publicOrigin !== undefined && this.o.publicOrigin !== ''; }
  /** Ждущие талоны (не истёкшие) — для тестов и состояния пульта. */
  pending(): PairTicket[] {
    this.prune();
    return [...this.tickets.values()];
  }

  private emit(pair: EventDevicePair['pair']): void {
    const e: EventDevicePair = { v: 1, ts: this.now(), seq: 0, type: 'event:device.pair', pair };
    for (const fn of this.listeners) fn(e);
  }

  /** Завести талон: ссылка для QR (секрет во фрагменте) и код сверки. */
  start(name?: string): DevicePairData | { error: 'UNSUPPORTED' | 'LIMIT'; message: string } {
    if (!this.available) return { error: 'UNSUPPORTED', message: 'спаривание закрыто: серверу не задан публичный адрес пульта' };
    this.prune();
    if (this.tickets.size >= PAIR_PENDING_MAX) return { error: 'LIMIT', message: `ждущих спариваний не больше ${PAIR_PENDING_MAX} — отмените лишние или дождитесь, пока они истекут` };
    const pairId = randomUUID();
    const secret = newPairSecret();
    const expiresAt = this.now() + this.ttlMs;
    const ticket: PairTicket = { pairId, secret, code: formatPairCode(randomInt(0, 1_000_000)), url: pairLinkUrl(this.o.publicOrigin!, pairId, secret), expiresAt, ...(name ? { name } : {}) };
    this.tickets.set(pairId, ticket);
    this.emit({ pairId, phase: 'started', code: ticket.code, expiresAt });
    return { pairId, url: ticket.url, code: ticket.code, expiresAt };
  }

  /**
   * Устройство присоединилось: тайлит секретом ссылки и передаёт публичный ключ. Один раз на талон — ссылкой
   * воспользовались, второй уже не присоединится (владелец сверяет код с тем устройством, что пришло первым).
   */
  async join(pairId: string, secret: string, info: { pubkey: string; name?: string; platform?: string }): Promise<PairJoinResult> {
    const t = this.get(pairId);
    if (!t) return { ok: false, code: 'PAIR_NOT_FOUND', message: 'спаривание не найдено: ссылка устарела или отменена' };
    // сверка без утечки по времени: сравниваются не строки, а их sha-256 равной длины
    const same = (a: string, b: string): boolean => { const h = (x: string): Buffer => createHash('sha256').update(x).digest(); return h(a).equals(h(b)); };
    if (!isValidPairSecret(secret) || !same(secret, t.secret)) return { ok: false, code: 'UNAUTHORIZED', message: 'секрет ссылки не подходит' };
    if (t.joined) return { ok: false, code: 'PAIR_TAKEN', message: 'ссылкой спаривания уже воспользовалось устройство' };
    let fingerprint: string;
    try {
      await importDeviceKey(info.pubkey);
      fingerprint = await deviceFingerprint(info.pubkey);
    } catch {
      return { ok: false, code: 'UNAUTHORIZED', message: 'публичный ключ устройства — не ECDSA P-256' };
    }
    // пробельные имя и платформа — как нет: имя из пульта, иначе «Устройство» и хвост отпечатка
    const name = info.name?.trim() || t.name?.trim() || `Устройство ${fingerprint.slice(-4)}`;
    const platform = info.platform?.trim();
    const device = { name, ...(platform ? { platform } : {}) };
    t.joined = { pubkey: info.pubkey, fingerprint, ...device };
    this.emit({ pairId, phase: 'joined', code: t.code, expiresAt: t.expiresAt, device });
    return { ok: true, code: t.code, expiresAt: t.expiresAt };
  }

  /** Владелец сверил код и подтвердил: устройство — в реестр с правами (admin не выдаётся). */
  confirm(pairId: string, rights: readonly DeviceRight[] | undefined, registry: DeviceRegistry): PairConfirmResult {
    const t = this.get(pairId);
    if (!t) return { ok: false, code: 'PAIR_NOT_FOUND', message: 'спаривание не найдено: ссылка устарела или отменена' };
    if (!t.joined) return { ok: false, code: 'PAIR_PENDING', message: 'устройство ещё не открыло ссылку — показать код нечему' };
    const granted = rights === undefined ? [...DEVICE_DEFAULT_RIGHTS] : [...new Set(rights)];
    if (granted.includes('admin')) return { ok: false, code: 'UNSUPPORTED', message: 'право «Администратор» устройству не выдаётся: нужен шаг подтверждения (passkey или биометрия), его пока нет' };
    const rec = registry.add({ id: t.joined.fingerprint, name: t.joined.name, ...(t.joined.platform ? { platform: t.joined.platform } : {}), rights: granted, pubkey: t.joined.pubkey });
    if (!rec) return { ok: false, code: 'LIMIT', message: `устройств не больше ${DEVICE_LIST_MAX} — отзовите лишнее` };
    this.tickets.delete(pairId);
    this.emit({ pairId, phase: 'confirmed', device: { name: rec.name, ...(rec.platform ? { platform: rec.platform } : {}) } });
    const { pubkey: _pubkey, ...view } = rec;
    return { ok: true, device: view };
  }

  /** Владелец передумал; талона уже нет — тоже хорошо. */
  cancel(pairId: string): boolean {
    if (!this.tickets.delete(pairId)) return false;
    this.emit({ pairId, phase: 'cancelled' });
    return true;
  }

  private get(pairId: string): PairTicket | undefined {
    this.prune();
    return this.tickets.get(pairId);
  }

  /** Истёкшие талоны выбрасываются; опоздавший с join получит «не найдено». */
  private prune(): void {
    const t = this.now();
    for (const [id, ticket] of this.tickets) if (ticket.expiresAt <= t) this.tickets.delete(id);
  }
}

