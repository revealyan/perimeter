// Спаривание устройства с самого сервера — загрузка доступа (срез 2 «Доступ», спецификация §3.2). Первое устройство
// не может спарить само себя: снаружи входят только по ключу, а ключ вносит доверенное соединение. Доверенное — это
// ssh: скрипт соединяется с хабом по петле (без Origin и метки прокси — как туннель), заводит талон, печатает в
// терминал ссылку и QR, ждёт устройство, показывает код сверки и по подтверждению вносит ключ в реестр.
//   node pair.mjs [имя устройства] [--yes] [--rights read,write,perm]   спарить (по умолчанию)
//   node pair.mjs link [имя устройства]                                 только ссылка и код, без ожидания
//   node pair.mjs devices                                               список устройств
//   node pair.mjs revoke <отпечаток|начало отпечатка|имя>               отозвать
//   PERIMETER_HUB_URL — где хаб (по умолчанию ws://127.0.0.1:8792); --json — машина читает строки «ключ=значение»
import { realpathSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import { WebSocket } from 'ws';
import { DEVICE_DEFAULT_RIGHTS, deviceRightSchema, qrGrid, type DeviceInfo, type DevicePairData, type DeviceRight } from '@perimeter/protocol';

type Frame = Record<string, unknown>;
/** Аргументы командной строки: флаги без значения, флаги со значением, позиционные (команда и её аргументы). */
export function parseArgs(argv: string[]): { flags: Set<string>; values: Map<string, string>; positional: string[] } {
  const withValue = new Set(['rights']);
  const flags = new Set<string>();
  const values = new Map<string, string>();
  const positional: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith('--')) { positional.push(a); continue; }
    const name = a.slice(2);
    if (withValue.has(name)) { i++; if (argv[i] === undefined) throw new Error(`USAGE: у --${name} должно быть значение`); values.set(name, argv[i]!); }
    else flags.add(name);
  }
  return { flags, values, positional };
}
const { flags, values, positional } = parseArgs(process.argv.slice(2));
const flag = (name: string): boolean => flags.has(name);
const value = (name: string): string | undefined => values.get(name);
const json = flag('json');
const COMMAND = ['link', 'devices', 'revoke'].includes(positional[0] ?? '') ? positional[0]! : 'pair';
if (COMMAND !== 'pair') positional.shift();
const out = (line: string): void => console.log(line);
const kv = (key: string, value: unknown): void => out(`${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`);

/**
 * QR в терминале: знак на модуль, два модуля в высоту на строку (верхняя и нижняя половинки блока), тихая зона в два
 * модуля — ссылка спаривания занимает около 53 колонок и помещается в окно ssh. Пустые строки по краям — рамка.
 */
export function qrAscii(text: string, quiet = 2): string {
  const g = qrGrid(text);
  const dark = (r: number, c: number): boolean => r >= 0 && r < g.size && c >= 0 && c < g.size && g.dark(r, c);
  const rows: string[] = [];
  const top = -quiet;
  const bottom = g.size + quiet - 1;
  const width = g.size + quiet * 2;
  for (let r = top; r <= bottom; r += 2) {
    let line = '';
    for (let c = 0; c < width; c++) {
      const up = dark(r, c - quiet);
      const down = r + 1 <= bottom && dark(r + 1, c - quiet);
      line += up && down ? '█' : up ? '▀' : down ? '▄' : ' ';
    }
    rows.push(line.replace(/\s+$/, ''));
  }
  return rows.join('\n');
}

/** Права из аргумента: слово через запятую; admin не выдаётся (шага подтверждения нет). */
export function parseRights(s: string | undefined): DeviceRight[] | string {
  if (s === undefined) return [...DEVICE_DEFAULT_RIGHTS];
  const rights: DeviceRight[] = [];
  for (const part of s.split(',').map((x) => x.trim()).filter(Boolean)) {
    if (part === 'admin') return 'право admin спариванием не выдаётся';
    const r = deviceRightSchema.safeParse(part);
    if (!r.success) return `не знаю право «${part}» (есть read, write, perm)`;
    if (!rights.includes(r.data)) rights.push(r.data);
  }
  return rights.length > 0 ? rights : 'список прав пуст';
}

/** Как назвать устройство по умолчанию: не «Устройство ab12», если владелец не назвал. */
export const defaultPairName = 'Этот браузер';

class Link {
  private readonly ws: WebSocket;
  private n = 0;
  private readonly waiters = new Map<string, { resolve: (f: Frame) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  constructor(readonly url: string) { this.ws = new WebSocket(url, { handshakeTimeout: 5000 }); }
  async open(): Promise<void> {
    this.ws.on('message', (d: WebSocket.RawData) => {
      let f: Frame;
      try { f = JSON.parse(d.toString()) as Frame; } catch { return; }
      const w = typeof f['id'] === 'string' ? this.waiters.get(f['id']) : undefined;
      if (w) { this.waiters.delete(f['id'] as string); clearTimeout(w.timer); w.resolve(f); }
      for (const fn of this.listeners) fn(f);
    });
    await new Promise<void>((resolve, reject) => { this.ws.once('open', () => resolve()); this.ws.once('error', (e) => reject(new Error(`хаб не отвечает на ${this.url}: ${e.message}`))); });
  }
  private readonly listeners = new Set<(f: Frame) => void>();
  on(fn: (f: Frame) => void): () => void { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; }
  cmd(frame: Frame, ms = 10_000): Promise<Frame> {
    const id = `p${++this.n}`;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiters.delete(id); reject(new Error(`хаб не ответил на ${String(frame['type'])}`)); }, ms);
      this.waiters.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  close(): void { try { this.ws.close(); } catch { /* уже */ } }
}

/** Требуемое от ответа: отказ — исключение с кодом и словами сервера. */
function ok<T extends Record<string, unknown>>(f: Frame): T {
  if (f['ok'] !== true) throw new Error(`${String(f['code'] ?? 'ERROR')}: ${String(f['message'] ?? '')}`);
  return (f['data'] ?? {}) as T;
}

async function main(): Promise<number> {
  const url = process.env['PERIMETER_HUB_URL'] ?? 'ws://127.0.0.1:8792';
  const link = new Link(url);
  await link.open();
  try {
    const ack = ok<{ proto?: number; features?: string[] }>(await link.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} }));
    if (!ack.features?.includes('device.auth')) throw new Error('NO_DEVICE_AUTH: у этого хаба нет реестра устройств (устройства — срез 2 «Доступ»)');
    if (COMMAND === 'devices') {
      const { devices } = ok<{ devices: DeviceInfo[] }>(await link.cmd({ type: 'cmd:device.list' }));
      if (json) { kv('devices.count', devices.length); for (const d of devices) kv('device', d); return 0; }
      if (devices.length === 0) out('Устройств нет.');
      for (const d of devices) out(`${d.current ? '→ ' : '  '} ${d.name}${d.platform ? ` · ${d.platform}` : ''}  ${d.rights.join(', ')}  ${d.id.slice(0, 12)}…`);
      return 0;
    }
    if (COMMAND === 'revoke') {
      const want = (positional[0] ?? '').trim();
      if (!want) throw new Error('USAGE: revoke <отпечаток|начало отпечатка|имя>');
      const { devices } = ok<{ devices: DeviceInfo[] }>(await link.cmd({ type: 'cmd:device.list' }));
      const hits = devices.filter((d) => d.id === want || d.id.startsWith(want.toLowerCase()) || d.name === want);
      if (hits.length !== 1) throw new Error(hits.length === 0 ? `NOT_FOUND: устройства «${want}» нет` : `AMBIGUOUS: подходит несколько: ${hits.map((d) => d.name).join(', ')} — уточните отпечатком`);
      ok(await link.cmd({ type: 'cmd:device.revoke', deviceId: hits[0]!.id }));
      if (json) kv('revoked', hits[0]!.id); else out(`Устройство «${hits[0]!.name}» отозвано — соединения закрыты сразу.`);
      return 0;
    }
    // pair | link
    const name = (positional[0] ?? '').trim() || defaultPairName;
    const rights = parseRights(value('rights'));
    if (typeof rights === 'string') throw new Error(`USAGE: ${rights}`);
    const ticket = ok<DevicePairData>(await link.cmd({ type: 'cmd:device.pair.start', name }));
    if (json) { kv('pair.pairId', ticket.pairId); kv('pair.url', ticket.url); kv('pair.code', ticket.code); kv('pair.expiresAt', ticket.expiresAt); }
    const origin = ticket.url.split('/pair#')[0] ?? ''; // публичный адрес пульта — база ссылки
    if (!json) {
      out('');
      out(qrAscii(ticket.url));
      out('');
      out('Ссылка для QR (действует до истечения талона, 5 минут):');
      out(`  ${ticket.url}`);
      out(`Код сверки: ${ticket.code}`);
    }
    if (COMMAND === 'link') return 0;
    if (!json) { out(''); out('Откройте камерой телефона → на телефоне нажмите «Получить код».'); out('Жду устройство…'); }
    const joined = await new Promise<{ name: string; platform?: string }>((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(new Error(`EXPIRED: талон истёк в ${new Date(ticket.expiresAt).toLocaleTimeString()}`)); }, Math.max(0, ticket.expiresAt - Date.now()) + 500);
      const off = link.on((f) => {
        if (f['type'] !== 'event:device.pair') return;
        const pair = f['pair'] as { pairId: string; phase: string; device?: { name: string; platform?: string } };
        if (pair.pairId !== ticket.pairId) return;
        if (pair.phase === 'joined' && pair.device) { clearTimeout(timer); off(); resolve(pair.device); }
        if (pair.phase === 'cancelled') { clearTimeout(timer); off(); reject(new Error('CANCELLED: спаривание отменено в пульте')); }
      });
    });
    if (json) { kv('pair.joined', joined.name); if (joined.platform) kv('pair.platform', joined.platform); }
    if (!json) {
      out('');
      out(`Присоединилось: ${joined.name}${joined.platform ? ` · ${joined.platform}` : ''}`);
      out(`На его экране код: сверьте с ${ticket.code} и подтвердите.`);
    }
    let yes = flag('yes');
    if (!yes) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      // stdin закрылся без ответа (не терминал, ssh-команда без ввода) — это «нет»; ответ на тике позже закрытия:
      // строка «y» и конец ввода в одном кадре дают сначала close, а потом вызов вопроса
      const answer = await new Promise<string>((resolve) => {
        rl.question(`Подтвердить «${joined.name}»? [y/N] `, (a) => { rl.close(); resolve(a.trim().toLowerCase()); });
        rl.once('close', () => setImmediate(() => resolve('')));
      });
      yes = answer === 'y' || answer === 'д' || answer === 'да';
    }
    if (!yes) {
      ok(await link.cmd({ type: 'cmd:device.pair.cancel', pairId: ticket.pairId }));
      if (json) kv('pair.done', 'cancelled'); else out('Отменено — устройство в реестр не внесено.');
      return 3;
    }
    const { device } = ok<{ device: DeviceInfo }>(await link.cmd({ type: 'cmd:device.pair.confirm', pairId: ticket.pairId, rights }));
    if (json) { kv('pair.device', device.id); kv('pair.rights', device.rights.join(',')); kv('pair.done', 'ok'); kv('pair.origin', origin); return 0; }
    out('');
    out(`Устройство «${device.name}» спарено: ${device.rights.join(', ')}.`);
    if (origin) out(`Откройте на нём ${origin} — или попросите ссылку в пульте.`);
    return 0;
  } finally {
    link.close();
  }
}

// запущен сам (а не импортирован тестом): сравниваем настоящие пути — в установке скрипт лежит за symlink current
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then(
    (code) => process.exit(code),
    (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    // без домена ссылку не собрать: сказать, что делать, а не только код
    const hint = msg.startsWith('UNSUPPORTED') ? ' Поставьте ещё раз с доменом (данные останутся): sh install.sh --domain <имя>' : msg.startsWith('NO_DEVICE_AUTH') ? ' Это хаб без реестра устройств — устаревшая сборка.' : '';
    if (json) kv('error', msg + hint); else out(`ОШИБКА: ${msg}${hint}`);
    process.exit(1);
  },
  );
}
