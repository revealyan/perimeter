// Живой прогон серверного CLI pair — загрузка доступа с самого сервера (срез 2 «Доступ»): настоящий хаб и хост
// движков, pair — отдельным процессом (как в бандле), «телефон» — внешний клиент через метку прокси с настоящим
// WebCrypto. Церемония: ссылка и код из терминала → телефон присоединяется → подтверждение → телефон входит →
// отзыв из терминала отрезает телефон. Запуск: npx tsx packages/hub/scripts/e2e-pair.ts
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { deviceFingerprint, exportDeviceKey, generateDeviceKey, parsePairLink, signDeviceNonce } from '@perimeter/protocol';
import { DeviceRegistry, MemoryDeviceStore, startHub, type HubWithHost } from '../src/index.js';
import { startEngineHost, type EngineHost } from '../../engine-host/src/index.js';
import { echo, fakeQuery, newIo } from '../../engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const ORIGIN = 'https://perimeter.example';
const VIA = { Origin: ORIGIN, 'X-Perimeter-Via': 'caddy' };
type Frame = Record<string, unknown>;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`); };
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async (what: string, test: () => boolean, ms = 15_000): Promise<void> => {
  const end = Date.now() + ms;
  while (!test()) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(50); }
};

let hubUrl = '';
/** CLI pair — отдельным процессом (--json): строки stdout, пары «ключ=значение», код выхода. */
/** stdin — строка сразу или ответ, который печатается, когда в выводе появится ключ answerWhen (как человек после вопроса). */
function cli(args: string[], o: { stdin?: string; answer?: string; answerWhen?: string } = {}): { lines: string[]; kv: Map<string, string>; done: Promise<{ code: number | null; text: string }> } {
  const child = spawn('npx', ['tsx', 'packages/hub/scripts/pair.ts', '--json', ...args], { cwd: repo, env: { ...process.env, PERIMETER_HUB_URL: hubUrl }, stdio: ['pipe', 'pipe', 'pipe'] });
  const lines: string[] = [];
  const kv = new Map<string, string>();
  let text = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d: string) => {
    text += d;
    for (const l of d.split('\n')) {
      if (l === '' || l.includes('\n')) continue;
      lines.push(l);
      const i = l.indexOf('=');
      if (i > 0) { kv.set(l.slice(0, i), l.slice(i + 1)); if (l.startsWith(`${o.answerWhen}=`)) child.stdin.end(`${o.answer}\n`); }
    }
  });
  child.stderr.resume();
  if (o.stdin !== undefined) child.stdin.end(o.stdin);
  const done = new Promise<{ code: number | null; text: string }>((resolve) => child.once('exit', (code) => resolve({ code, text })));
  return { lines, kv, done };
}

/** Устройство телефона: пара ключей WebCrypto и то, что нужно для рукопожатия. */
async function device(name: string) {
  const pair = await generateDeviceKey();
  const pubkey = await exportDeviceKey(pair.publicKey);
  return { privateKey: pair.privateKey, pubkey, id: await deviceFingerprint(pubkey), name };
}

/** «Телефон»: внешнее соединение через метку прокси. */
class Phone {
  closeCode: number | null = null;
  ack: Frame | null = null;
  private readonly frames: Frame[] = [];
  private n = 0;
  private readonly waiters = new Map<string, (f: Frame) => void>();
  /** Слушатели — сразу при создании сокета: вызов может прийти в том же кадре, что и открытие. */
  private constructor(private readonly ws: WebSocket) {
    this.opened = new Promise<void>((resolve, reject) => { ws.once('open', () => resolve()); ws.once('error', reject); });
    ws.on('message', (d: WebSocket.RawData) => {
      const f = JSON.parse(d.toString()) as Frame;
      this.frames.push(f);
      const w = typeof f['id'] === 'string' ? this.waiters.get(f['id']) : undefined;
      if (w) w(f);
    });
    ws.on('close', (c) => { this.closeCode = c; });
    ws.on('error', () => undefined);
  }
  private readonly opened: Promise<void>;
  static async open(): Promise<Phone> {
    const p = new Phone(new WebSocket(hubUrl, { headers: VIA, handshakeTimeout: 3000 }));
    await p.opened;
    return p;
  }
  async challenge(): Promise<string> {
    for (let i = 0; i < 150 && this.frames.length === 0; i++) await sleep(20);
    const f = this.frames[0];
    if (f?.['type'] !== 'event:auth.challenge') throw new Error(`первый кадр не вызов: ${JSON.stringify(f)}; закрыт: ${this.closeCode}; кадров ${this.frames.length}; сокет ${this.ws.readyState}`);
    return String(f['nonce']);
  }
  cmd(frame: Frame): Promise<Frame> {
    const id = `t${++this.n}`;
    return new Promise((resolve) => { this.waiters.set(id, resolve); this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame })); });
  }
  async hello(d: Awaited<ReturnType<typeof device>>): Promise<Frame> {
    const nonce = await this.challenge();
    const sig = await signDeviceNonce(d.privateKey, nonce);
    const r = await this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {}, auth: { device: d.id, nonce, alg: 'ES256', sig } });
    this.ack = r;
    return r;
  }
  close(): void { try { this.ws.close(); } catch { /* уже */ } }
}

const dir = mkdtempSync(join(tmpdir(), 'pm-e2e-pair-'));
let hub: HubWithHost | null = null;
let host: EngineHost | null = null;
try {
  const token = randomBytes(8).toString('hex');
  const started = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 2, stepMs: 50, ask: false })) } });
  host = started.host;
  const devices = new DeviceRegistry(new MemoryDeviceStore());
  await devices.load();
  hub = await startHub({ port: 0, feedsDir: dir, version: 't', engine: { url: started.url, token }, devices, publicOrigin: ORIGIN });
  hubUrl = hub.server.url;

  let r = cli(['devices']);
  let ex = await r.done;
  check('devices: реестр пуст', ex.code === 0 && r.kv.get('devices.count') === '0', ex.text.slice(0, 120));

  r = cli(['link', 'Телефон из терминала']);
  ex = await r.done;
  check('link: ссылка для QR с доменом хаба, код сверки, один ждущий талон', ex.code === 0 && (r.kv.get('pair.url') ?? '').startsWith(`${ORIGIN}/pair#p=`) && /^\d{6}$/.test(r.kv.get('pair.code') ?? '') && hub.pairing.pending().length === 1, [...r.kv.entries()].map(([k, v]) => `${k}=${v.slice(0, 36)}`).join(' '));
  r = cli(['revoke', 'никого']);
  ex = await r.done;
  check('revoke неизвестного — NOT_FOUND, код 1', ex.code === 1 && ex.text.includes('NOT_FOUND'), ex.text.trim().slice(-80));
  r = cli(['--rights', 'admin']);
  ex = await r.done;
  check('право admin из терминала не выдаётся', ex.code === 1 && ex.text.includes('admin'), ex.text.trim().slice(-80));
  r = cli(['--rights', 'read,nothing']);
  ex = await r.done;
  check('незнакомое право — отказ до соединения с устройством', ex.code === 1 && ex.text.includes('nothing'), ex.text.trim().slice(-80));

  // церемония: pair --yes отдельным процессом; телефон — внешний клиент
  const phone = await device('Телефон · PWA');
  r = cli(['--yes']);
  await until('pair напечатал ссылку', () => r.kv.has('pair.url'));
  const url = r.kv.get('pair.url')!;
  const code = r.kv.get('pair.code')!;
  const link = parsePairLink(url)!;
  const early = await Phone.open();
  const earlyHello = await early.hello(phone);
  early.close();
  check('до спаривания телефон снаружи не входит', earlyHello['ok'] === false && earlyHello['code'] === 'UNAUTHORIZED');
  const p1 = await Phone.open();
  await p1.challenge();
  const joined = await p1.cmd({ type: 'cmd:device.pair.join', pairId: link.pairId, secret: link.secret, pubkey: phone.pubkey, name: phone.name, platform: 'iOS · Safari' });
  check('телефон присоединился по ссылке из терминала и получил тот же код', joined['ok'] === true && (joined['data'] as { code?: string }).code === code);
  ex = await r.done;
  check('pair --yes: подтвердил сам — устройство в реестре с правами по умолчанию', ex.code === 0 && r.kv.get('pair.joined') === 'Телефон · PWA' && r.kv.get('pair.platform') === 'iOS · Safari' && r.kv.get('pair.done') === 'ok' && r.kv.get('pair.device') === phone.id && r.kv.get('pair.rights') === 'read,write,perm' && r.kv.get('pair.origin') === ORIGIN && devices.size === 1 && devices.list()[0]!.platform === 'iOS · Safari' && devices.list()[0]!.name === 'Телефон · PWA', [...r.kv.entries()].map(([k, v]) => `${k}=${v.slice(0, 36)}`).join(' '));
  p1.close();
  const p2 = await Phone.open();
  const hello = await p2.hello(phone);
  check('телефон входит по ключу: ack называет устройство и права, последний вход отмечен', hello['ok'] === true && JSON.stringify((hello['data'] as { device?: { rights?: string[] } }).device?.rights) === JSON.stringify(['read', 'write', 'perm']) && typeof devices.list()[0]!.lastSeenAt === 'number', JSON.stringify(hello['data']));
  const noAdmin = await p2.cmd({ type: 'cmd:device.pair.start' });
  check('снаружи спаривать нельзя (нет admin)', noAdmin['ok'] === false && noAdmin['code'] === 'UNAUTHORIZED');

  // ограниченные права: только чтение — терминалом --rights read
  const reader = await device('Планшет');
  r = cli(['--rights', 'read', '--yes']);
  await until('ссылка для планшета', () => r.kv.has('pair.url'));
  const l2 = parsePairLink(r.kv.get('pair.url')!)!;
  const p3 = await Phone.open();
  await p3.challenge();
  await p3.cmd({ type: 'cmd:device.pair.join', pairId: l2.pairId, secret: l2.secret, pubkey: reader.pubkey, name: reader.name });
  ex = await r.done;
  check('права из терминала: планшет — только чтение', ex.code === 0 && r.kv.get('pair.rights') === 'read' && devices.get(reader.id)?.rights.join() === 'read');
  p3.close();

  r = cli(['devices']);
  ex = await r.done;
  check('devices: оба устройства в списке, с платформой', ex.code === 0 && r.kv.get('devices.count') === '2' && r.lines.some((l) => l.includes('Телефон · PWA') && l.includes('iOS · Safari')) && r.lines.some((l) => l.includes('Планшет')), r.lines.filter((l) => l.startsWith('device=')).length + ' строк');
  r = cli(['revoke', phone.id.slice(0, 12)]);
  ex = await r.done;
  check('revoke по началу отпечатка', ex.code === 0 && r.kv.get('revoked') === phone.id && devices.has(phone.id) === false);
  await until('телефон отрезан', () => p2.closeCode !== null, 5000);
  check('отозванное соединение телефона закрыто 4402', p2.closeCode === 4402, String(p2.closeCode));
  r = cli(['revoke', 'Планшет']);
  ex = await r.done;
  check('revoke по имени', ex.code === 0 && devices.size === 0);

  // без --yes и без ответа (stdin закрыт) — отмена: устройство в реестр не попадает
  const second = await device('Второй телефон');
  r = cli([], { stdin: '' });
  await until('вторая ссылка', () => r.kv.has('pair.url'));
  const l3 = parsePairLink(r.kv.get('pair.url')!)!;
  const p4 = await Phone.open();
  await p4.challenge();
  await p4.cmd({ type: 'cmd:device.pair.join', pairId: l3.pairId, secret: l3.secret, pubkey: second.pubkey, name: second.name });
  ex = await r.done;
  check('без подтверждения (stdin закрыт) — отмена, код 3, реестр пуст, талон погашен', ex.code === 3 && r.kv.get('pair.done') === 'cancelled' && devices.size === 0 && !hub.pairing.pending().some((t) => t.pairId === l3.pairId), `код ${ex.code}, ${r.kv.get('pair.done')}`);
  p4.close();

  // ответ «y» с клавиатуры (здесь — строкой в stdin): подтверждение вносит устройство
  r = cli([], { answer: 'y', answerWhen: 'pair.joined' });
  await until('ссылка для третьего', () => r.kv.has('pair.url'));
  const l4 = parsePairLink(r.kv.get('pair.url')!)!;
  const p5 = await Phone.open();
  await p5.challenge();
  await p5.cmd({ type: 'cmd:device.pair.join', pairId: l4.pairId, secret: l4.secret, pubkey: second.pubkey, name: second.name });
  ex = await r.done;
  check('ответ «y» — устройство спарено', ex.code === 0 && r.kv.get('pair.done') === 'ok' && devices.has(second.id), `код ${ex.code}; ${[...r.kv.entries()].map(([k, v]) => `${k}=${v.slice(0, 30)}`).join(' ')}; ${ex.text.slice(-120).replace(/\n/g, ' ⏎ ')}`);
  p5.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  await hub?.server.close().catch(() => undefined);
  await host?.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) if (!ok) console.log(`   ✗ ${name}${info ? ` — ${info}` : ''}`);
process.exit(results.every((x) => x[1]) ? 0 : 1);
