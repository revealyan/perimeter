// Транспорт хаба (срез 1, шаг 2): WebSocket-сервер на 127.0.0.1 — Origin, вызов ключа устройства, лимит кадра,
// backpressure и пульс. Логика протокола — в hub.ts; здесь только сокеты. Спецификация — §3.2, §3.3, §10.
import type { AddressInfo } from 'node:net';
import { randomBytes } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import {
  AUTH_NONCE_TTL_MS, CLIENT_BUFFER_HARD_BYTES, CLIENT_HARD_GRACE_MS, CLOSE_CODES, MAX_FRAME_BYTES, PING_SERVER_MS, PONG_TIMEOUT_MS,
} from '@perimeter/protocol';
import { Hub, isBulky, type Challenge, type HubConn, type HubOptions } from './hub.js';

export interface HubServerOptions extends HubOptions {
  port: number;
  /** по умолчанию 127.0.0.1 — наружу смотрит обратный прокси (инвариант 6) */
  host?: string;
  /** стенд/разработка: пускать страницы с vite-сервера этой машины */
  devOrigins?: boolean;
  /** публичный адрес пульта (https://домен): страницы с него за обратным прокси входят по ключу устройства */
  publicOrigin?: string;
  /** потолок тяжёлого кадра (BULKY_COMMANDS: cmd:message.send с картинками, импорт сессии одним куском); тяжелее сокет закрывается транспортом */
  maxPayloadBytes?: number;
  pingMs?: number;
  pongTimeoutMs?: number;
  /** через сколько мс закрывать клиента, чей буфер дольше grace держится выше жёсткого порога */
  hardGraceMs?: number;
  /** готовый хаб (startHub в hostlink.ts): иначе создаётся здесь */
  hub?: Hub;
  log?: (line: string) => void;
}

export type OriginKind = 'local' | 'dev' | 'external' | 'refused';

/**
 * Откуда соединение (§3.3). Без метки обратного прокси — локальный (ssh-туннель, ретранслятор «без портов»,
 * тесты): доверие от транспорта, Origin нет/null/file://app://. Страница с localhost — только в режиме стенда.
 * С меткой обратного прокси — внешнее: входит только страница со своего публичного адреса (publicOrigin) и
 * только по ключу устройства (проверяет хаб); чужой или без адреса — 1008 до первой команды.
 */
export function originKind(origin: string | undefined, via: string | undefined, devOrigins: boolean, publicOrigin?: string): OriginKind {
  if (via !== undefined) return publicOrigin !== undefined && publicOrigin !== '' && origin === publicOrigin ? 'external' : 'refused';
  if (origin === undefined || origin === '' || origin === 'null' || origin === 'file://') return 'local';
  if (/^app:\/\/[a-z0-9.-]+$/i.test(origin)) return 'local';
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origin)) return devOrigins ? 'dev' : 'refused';
  return 'refused';
}

export interface HubServer {
  url: string;
  port: number;
  hub: Hub;
  close(): Promise<void>;
}

/** Соединение сокета с хабом. */
export class Conn implements HubConn {
  readonly id: string;
  level: 1 | 2 = 1;
  /** когда клиент последний раз подал знак жизни (pong или кадр) */
  seenAt: number;
  /** когда сервер последний раз пинговал */
  pingAt: number;
  /** с какого момента буфер выше жёсткого порога; null — не переполнен */
  slowSince: number | null = null;
  /** подряд битых кадров */
  bad = 0;
  /** вызов ключа устройства внешнему соединению (§3.2); локальному не нужен */
  challenge: Challenge | null = null;
  /** внешнее соединение обязано пройти рукопожатие до этого момента, иначе закрывается (4401) */
  authDeadline: number | null = null;

  constructor(readonly ws: WebSocket, readonly kind: OriginKind, seq: number, now: number) {
    this.id = `c${seq}`;
    this.seenAt = now;
    this.pingAt = now;
  }

  /** Закрыть соединение кодом: отказ в рукопожатии, отзыв устройства. */
  cut(code: number, reason: string): void {
    try { this.ws.close(code, reason); } catch { /* уже уходит */ }
  }

  send(frame: Record<string, unknown>): void {
    if (this.ws.readyState !== WebSocket.OPEN) return;
    try { this.ws.send(JSON.stringify(frame)); } catch { /* сокет уходит — close всё уберёт */ }
  }

  bufferedBytes(): number { return this.ws.bufferedAmount; }
}

/** Что тику нужно от сокета — чтобы пороги проверялись на фейке, без мегабайт по настоящему сокету. */
export interface Wire {
  ping(): void;
  terminate(): void;
  close(code: number, reason: string): void;
  readonly bufferedAmount: number;
}

const byteLength = (d: WebSocket.RawData): number => (typeof d === 'string' ? Buffer.byteLength(d) : Array.isArray(d) ? d.reduce((n, b) => n + b.length, 0) : d.byteLength);

/** Сколько подряд битых кадров прощаем, прежде чем закрыть 4404. */
export const BAD_FRAMES_MAX = 20;

/**
 * Один тик транспорта по соединению (§10.2, §10.3): клиент молчит дольше pongTimeout — канал мёртв, рвём;
 * пора — пингуем; буфер отправки выше жёсткого порога дольше grace — клиент не вычитывает, закрываем 4403.
 */
export function tickConn(wire: Wire, c: Conn, t: number, pingMs: number, pongTimeoutMs: number, graceMs: number, hardBytes: number): void {
  if (t - c.seenAt >= pongTimeoutMs) { wire.terminate(); return; }
  // внешнее соединение не прошло рукопожатие за срок вызова — висеть ему незачем
  if (c.authDeadline !== null && c.challenge?.done !== true && t >= c.authDeadline) { wire.close(CLOSE_CODES.UNAUTHORIZED, 'no handshake'); return; }
  if (t - c.pingAt >= pingMs) { c.pingAt = t; wire.ping(); }
  if (wire.bufferedAmount <= hardBytes) { c.slowSince = null; return; }
  if (c.slowSince === null) c.slowSince = t;
  else if (t - c.slowSince >= graceMs) wire.close(CLOSE_CODES.SLOW_CONSUMER, 'slow consumer');
}

export async function startHubServer(o: HubServerOptions): Promise<HubServer> {
  const log = o.log ?? (() => {});
  const hub = o.hub ?? new Hub(o);
  const conns = new Map<WebSocket, Conn>();
  const now = o.now ?? Date.now;
  const pingMs = o.pingMs ?? PING_SERVER_MS;
  const pongTimeoutMs = o.pongTimeoutMs ?? PONG_TIMEOUT_MS;
  const graceMs = o.hardGraceMs ?? CLIENT_HARD_GRACE_MS;
  const wss = new WebSocketServer({ host: o.host ?? '127.0.0.1', port: o.port, maxPayload: o.maxPayloadBytes ?? 16 * 1024 * 1024 });
  const publicOrigin = o.publicOrigin;
  let seq = 0;

  await new Promise<void>((resolve, reject) => {
    wss.once('listening', () => resolve());
    wss.once('error', reject);
  });

  wss.on('connection', (ws, req) => {
    const via = req.headers['x-perimeter-via'];
    const kind = originKind(req.headers.origin, Array.isArray(via) ? via.join(',') : via, o.devOrigins === true, publicOrigin);
    if (kind === 'refused') {
      log(`[hub] соединение с чужим Origin закрыто (1008): ${JSON.stringify(req.headers.origin ?? null)}${via !== undefined ? ` (за прокси; ${publicOrigin ? `входит только ${publicOrigin} — по ключу устройства` : 'домен не задан — вход снаружи закрыт'})` : ''}`);
      ws.close(1008, 'origin not allowed');
      return;
    }
    const conn = new Conn(ws, kind, ++seq, now());
    conns.set(ws, conn);
    hub.add(conn);
    if (kind === 'external') {
      // вызов ключа устройства — первый кадр сокета (§3.2): nonce на соединение, один раз и на срок
      const nonce = randomBytes(32).toString('base64url');
      conn.challenge = { value: nonce, expiresAt: now() + AUTH_NONCE_TTL_MS, used: false };
      conn.authDeadline = now() + AUTH_NONCE_TTL_MS + 5000;
      conn.send({ v: 1, ts: now(), seq: 0, type: 'event:auth.challenge', nonce, ttlMs: AUTH_NONCE_TTL_MS });
    }
    ws.on('pong', () => { conn.seenAt = now(); });
    ws.on('message', (data, isBinary) => {
      conn.seenAt = now();
      let raw: unknown;
      try { raw = JSON.parse(isBinary ? '' : data.toString('utf8')); } catch { raw = undefined; }
      const r = raw as Record<string, unknown> | null | undefined;
      if (typeof r !== 'object' || r === null) {
        if (++conn.bad >= BAD_FRAMES_MAX) { log(`[hub] поток битых кадров — соединение закрыто (${CLOSE_CODES.PROTOCOL_ERROR})`); ws.close(CLOSE_CODES.PROTOCOL_ERROR, 'protocol error'); }
        return;
      }
      conn.bad = 0;
      // кадр ленты — не тяжелее 256 КБ; кадр с картинками или импорт сессии одним куском — до maxPayload (транспорт сам режет выше)
      const size = byteLength(data);
      if (size > MAX_FRAME_BYTES && !isBulky(r['type'])) {
        if (typeof r['id'] === 'string') conn.send({ v: 1, ts: now(), id: r['id'], ok: false, code: 'FRAME_TOO_LARGE', message: `кадр больше ${MAX_FRAME_BYTES} байт`, data: { max: MAX_FRAME_BYTES, bytes: size } });
        return;
      }
      void hub.command(conn, raw);
    });
    ws.on('close', () => { conns.delete(ws); hub.remove(conn); });
    ws.on('error', () => { /* close придёт следом */ });
  });

  // тик реже секунды — только когда пороги короче (стенд, тесты)
  const every = Math.max(10, Math.min(1000, pingMs, pongTimeoutMs, graceMs));
  const timer = setInterval(() => {
    const t = now();
    for (const [ws, c] of conns) {
      if (c.slowSince !== null && t - c.slowSince >= graceMs && ws.bufferedAmount > CLIENT_BUFFER_HARD_BYTES) log(`[hub] клиент не вычитывает: буфер ${ws.bufferedAmount} байт дольше ${graceMs} мс — закрыт (${CLOSE_CODES.SLOW_CONSUMER})`);
      tickConn(ws, c, t, pingMs, pongTimeoutMs, graceMs, CLIENT_BUFFER_HARD_BYTES);
    }
  }, every);
  timer.unref();

  const port = (wss.address() as AddressInfo).port;
  return {
    url: `ws://${o.host ?? '127.0.0.1'}:${port}`,
    port,
    hub,
    async close() {
      clearInterval(timer);
      hub.closeAll();
      const sockets = [...conns.keys()];
      for (const ws of sockets) ws.close(CLOSE_CODES.SHUTDOWN, 'shutdown');
      // кто не закрылся сам — обрываем: остановка сервера не должна ждать чужого сокета
      const kill = setTimeout(() => { for (const ws of sockets) ws.terminate(); }, 1000);
      kill.unref();
      await new Promise<void>((resolve) => { wss.close(() => resolve()); });
      clearTimeout(kill);
    },
  };
}
