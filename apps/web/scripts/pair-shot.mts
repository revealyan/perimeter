// Доступ с телефона — стенд (срез 2 «Доступ»): настоящий обратный прокси Caddy с TLS (шаблон deploy/v2/Caddyfile),
// настоящая прод-сборка пульта, настоящий хаб и хост движков (движок — подставной), два Chromium без окна.
// Церемония целиком: пульт (локально, через туннель) → «Спарить по QR» → телефон открывает ссылку из QR (QR
// декодируется с экрана) → код сверки → «Подтвердить» → телефон в пульте → реплика → перезагрузка → отзыв →
// экран «Устройство отозвано»; чужой браузер без ключа — экран «не спарен»; битая ссылка — «устарела или отменена».
// Снимки — смотреть глазами.
//   npx tsx apps/web/scripts/pair-shot.mts        снимки: ~/.cache/tmp/perimeter-stand/pair
// Инструменты стенда: Caddy — официальный бинарь в кэше стенда (fetch-caddy.mts, две контрольные суммы), в систему
// не ставится. Прод-серверов стенд не касается: всё на 127.0.0.1, сертификат — локальный центр Caddy.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { get as httpsGet } from 'node:https';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import jsQR from 'jsqr';
import { Cdp, chromiumArgs, explainLaunchError, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { ENVELOPE_VERSION, parsePairLink } from '@perimeter/protocol';
import { startHub, DeviceRegistry, MemoryDeviceStore, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo } from '../../../packages/engine-host/src/testkit.js';
import { qrRaster } from '../src/lib/qr.js';
import { CADDY_BIN, caddyReady, fetchCaddy } from './fetch-caddy.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/pair');
mkdirSync(OUT, { recursive: true });
const HTTPS_PORT = 8443;
const ORIGIN = `https://localhost:${HTTPS_PORT}`;
const WEB = 'http://127.0.0.1:5174';
const PHONE_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1';
type InPage = (...args: never[]) => unknown;

/** Страница в Chromium: только то, что нужно сценарию. */
class Page {
  readonly errors: string[] = [];
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {
    cdp.on((e) => {
      if (e.sessionId !== sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') this.errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') this.errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });
  }
  async ev(fn: InPage, ...args: unknown[]): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async wait(fn: InPage, what: string, ms = 15000, ...args: unknown[]): Promise<void> {
    const end = Date.now() + ms;
    for (;;) {
      let ok = false;
      try { ok = (await this.ev(fn, ...args)) === true; } catch { ok = false; }
      if (ok) return;
      if (Date.now() > end) throw new Error(`не дождался: ${what}; на странице: ${JSON.stringify(await this.ev(() => ({ phase: document.querySelector('.paircard')?.getAttribute('data-phase') ?? null, gate: document.querySelector('.gate')?.getAttribute('data-access') ?? null, text: (document.body.innerText ?? '').slice(0, 160) })).catch(() => null))}`);
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  async shot(label: string): Promise<string> {
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.sessionId)) as { data: string };
    const file = join(OUT, `${label}.png`);
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  /** Клик по центру элемента (селектор + порядковый номер среди подходящих; текст — фильтр по содержимому). */
  async click(sel: string, text?: string, nth = 0): Promise<void> {
    const pt = await this.ev((s: string, t: string | null, i: number) => {
      const els = [...document.querySelectorAll(s)].filter((e) => t === null || (e.textContent ?? '').includes(t));
      const el = els[i] as HTMLElement | undefined;
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel, text ?? null, nth) as { x: number; y: number } | null;
    if (!pt) throw new Error(`нет элемента ${sel}${text ? ` с текстом «${text}»` : ''}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLTextAreaElement | HTMLInputElement | null; if (!el) return false; el.focus(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 250));
    const value = await this.ev((q: string) => (document.querySelector(q) as HTMLTextAreaElement | HTMLInputElement | null)?.value ?? null, sel);
    if (value !== text) throw new Error(`текст не лёг в ${sel}: ${JSON.stringify(value)}`);
  }
  /** Открыть адрес и дождаться именно нового документа (старый мог ещё стоять на месте). */
  async go(url: string): Promise<void> {
    await this.cdp.send('Page.navigate', { url }, this.sessionId);
    await this.wait((u: string) => location.href.split('#')[0] === u.split('#')[0] && document.readyState === 'complete' && !!document.getElementById('root')?.childElementCount, `страница ${url}`, 30000, url);
    await this.ev(async () => { await document.fonts.ready; });
  }
  text(sel: string): Promise<string> { return this.ev((s: string) => document.querySelector(s)?.textContent ?? '', sel); }
  count(sel: string): Promise<number> { return this.ev((s: string) => document.querySelectorAll(s).length, sel); }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 150)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Chromium без окна с дополнительными флагами; адрес CDP — из строки «DevTools listening on ws://…» в stderr. */
async function launchBrowser(profile: string, extra: string[]): Promise<{ wsUrl: string; kill: () => void }> {
  const exe = findChromium();
  if (!exe) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  const child: ChildProcess = spawn(exe, [...chromiumArgs(profile), ...extra], { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
  const kill = (): void => { if (child.pid === undefined) return; try { process.kill(-child.pid, 'SIGKILL'); } catch { /* уже вышел */ } };
  return new Promise((resolve, reject) => {
    let tail = '';
    const timer = setTimeout(() => { kill(); reject(new Error(`Chromium не ответил за 30 с: ${explainLaunchError(tail) ?? tail.slice(-300)}`)); }, 30_000);
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (d: string) => {
      tail = (tail + d).slice(-4000);
      const m = /DevTools listening on (ws:\/\/\S+)/.exec(tail);
      if (m) { clearTimeout(timer); resolve({ wsUrl: m[1]!, kill }); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Chromium вышел при запуске (${code}): ${explainLaunchError(tail) ?? tail.slice(-300)}`)); });
  });
}

async function openPage(cdp: Cdp, o: { width: number; height: number; mobile?: boolean; ua?: string }): Promise<Page> {
  const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
  const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
  await cdp.send('Page.enable', {}, sessionId);
  await cdp.send('Runtime.enable', {}, sessionId);
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: o.width, height: o.height, deviceScaleFactor: 1, mobile: o.mobile === true }, sessionId);
  await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
  if (o.ua) await cdp.send('Emulation.setUserAgentOverride', { userAgent: o.ua, acceptLanguage: 'ru-RU,ru;q=0.9' }, sessionId);
  return new Page(cdp, sessionId);
}

/** QR, нарисованный в диалоге пульта, — прочитать декодером: как камера телефона. */
function readQrFromPage(p: Page): Promise<string | null> {
  return p.ev(() => {
    const svg = document.querySelector('svg.qr');
    if (!svg) return null;
    const size = Number(svg.getAttribute('data-qr-size'));
    const quiet = Number(svg.getAttribute('data-qr-quiet'));
    const dark = [...svg.querySelectorAll('g rect')].map((r) => `${Number(r.getAttribute('x')) - quiet},${Number(r.getAttribute('y')) - quiet}`);
    return { size, dark };
  }).then((g: { size: number; dark: string[] } | null) => {
    if (!g) return null;
    const set = new Set(g.dark);
    const img = qrRaster({ size: g.size, dark: (r, c) => set.has(`${c},${r}`) }, { quiet: 4, scale: 4 });
    return jsQR(img.data, img.width, img.height)?.data ?? null;
  });
}

// ─── стенд ────────────────────────────────────────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'pm-pair-shot-'));
const caddyHome = join(dir, 'caddy-home');
mkdirSync(caddyHome, { recursive: true });
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`); };

let hub: HubWithHost | null = null;
let host: EngineHost | null = null;
let hostUrl = '';
let vite: ChildProcess | null = null;
let caddy: ChildProcess | null = null;
let caddyLog = '';
const browsers: Array<{ kill: () => void }> = [];
const killGroup = (p: ChildProcess | null): void => { if (p?.pid) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* уже */ } } };

try {
  const build = spawn('npm', ['run', 'build', '-w', '@perimeter/web'], { cwd: repo, stdio: ['ignore', 'ignore', 'pipe'] });
  let buildErr = '';
  build.stderr?.on('data', (d) => { buildErr += String(d); });
  const buildCode = await new Promise<number | null>((r) => build.once('exit', r));
  if (buildCode !== 0) throw new Error(`прод-сборка пульта не собралась: ${buildErr.slice(-400)}`);

  // хост движков и хаб: реестр устройств в памяти, публичный адрес — стендовый прокси
  const token = randomBytes(8).toString('hex');
  ({ host, url: hostUrl } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 6, stepMs: 200, ask: false })) } }));
  const devices = new DeviceRegistry(new MemoryDeviceStore());
  await devices.load();
  const hubLog: string[] = [];
  hub = await startHub({
    port: 0, feedsDir: dir, version: 't', engine: { url: hostUrl, token }, devices, publicOrigin: ORIGIN, devOrigins: true,
    log: (l) => { hubLog.push(l); console.log(`   ${l}`); },
  });
  const hubPort = Number(new URL(hub.server.url).port);
  // пульт — страница dev-сервера, соединяется с хабом напрямую (как туннель): локальное доверие
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);

  // обратный прокси: тот же шаблон, что в продукте, со стендовыми значениями; сертификат — локальный центр Caddy
  const caddyBin = caddyReady() ? CADDY_BIN : await fetchCaddy();
  caddy = spawn(caddyBin, ['run', '--config', join(repo, 'deploy/v2/Caddyfile'), '--adapter', 'caddyfile'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      HOME: caddyHome, XDG_DATA_HOME: join(caddyHome, 'data'), XDG_CONFIG_HOME: join(caddyHome, 'config'), XDG_CACHE_HOME: join(caddyHome, 'cache'),
      PERIMETER_DOMAIN: `localhost:${HTTPS_PORT}`, PERIMETER_WEB_ROOT: join(repo, 'apps/web/dist'), PERIMETER_HUB_ADDR: `127.0.0.1:${hubPort}`,
      // стенд без root: 80-й порт для редиректа не открыть (skip_install_trust — в самом шаблоне: локальный центр
      // сертификации в системное хранилище доверия не ставится; браузеру стенда проверку отключаем флагом)
      PERIMETER_CADDY_GLOBAL: 'auto_https disable_redirects',
    },
  });
  caddy.stderr?.setEncoding('utf8');
  caddy.stderr?.on('data', (d: string) => { caddyLog = (caddyLog + d).slice(-6000); });
  await until(`прокси на ${HTTPS_PORT}`, () => portOpen(HTTPS_PORT), 20000).catch((e: unknown) => { throw new Error(`${(e as Error).message}; журнал Caddy: ${caddyLog.split('\n').filter((l) => /error|warn/.test(l)).slice(-4).join(' | ').slice(0, 600) || caddyLog.slice(-300)}`); });

  // ─── прокси без браузера: статики и сокет через TLS, заголовки, чужой Origin, вход без ключа ───
  // Node не доверяет локальному центру Caddy — как и настоящий телефон: сертификат стенда проверкой не проходит,
  // поэтому здесь (и в браузере флагом) проверка отключена; в продукте сертификат настоящий, прокси тот же
  const httpsPage = (path: string): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> => new Promise((resolve, reject) => {
    httpsGet(`${ORIGIN}${path}`, { rejectUnauthorized: false, headers: { Origin: 'https://evil.example' } }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    }).on('error', (e: Error) => reject(new Error(`прокси не отдал страницу: ${e.message}`)));
  });
  const page = await httpsPage('/pair');
  check('прокси отдаёт пульт по TLS: неизвестный путь /pair → index.html', page.status === 200 && /<div id="root">/.test(page.body) && page.body.includes('/assets/index-'), `HTTP ${page.status}`);
  check('заголовки безопасности на месте, сервер себя не называет', String(page.headers['strict-transport-security']).includes('max-age=31536000') && page.headers['x-content-type-options'] === 'nosniff' && page.headers['server'] === undefined, JSON.stringify({ hsts: page.headers['strict-transport-security'], server: page.headers['server'] }));
  const asset = await httpsPage(`/assets/${(page.body.match(/assets\/(index-[A-Za-z0-9_-]+\.js)/) ?? [])[1] ?? ''}`);
  check('сборка пульта отдаётся с прокси (JS-бандл, сжатие)', asset.status === 200 && asset.body.length > 100000, `${asset.status}, ${(asset.body.length / 1024).toFixed(0)} КБ`);
  /** Соединение через прокси (или напрямую — другой адрес): первый кадр — hello без ключа; итог — код закрытия и кадры. */
  const wsOutcome = (address: string, o: { origin?: string; headers?: Record<string, string>; hello?: boolean; settleOnReply?: boolean } = {}): Promise<{ code: number | null; frames: string[] }> => new Promise((resolve) => {
    const ws = new WebSocket(address, { origin: o.origin, headers: o.headers, rejectUnauthorized: false, handshakeTimeout: 5000 });
    const frames: string[] = [];
    let done = false;
    const settle = (code: number | null): void => { if (!done) { done = true; resolve({ code, frames }); } };
    ws.on('message', (d) => {
      frames.push(d.toString());
      // ответ на hello пришёл — исход ясен (для союзного пути ждать закрытия незачем: его не будет)
      if (o.settleOnReply && (JSON.parse(frames.at(-1) ?? '{}') as { id?: string }).id === 'h') { settle(null); ws.close(); }
    });
    ws.on('open', () => {
      if (o.hello !== false) ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {} }));
    });
    ws.on('close', (code) => settle(code));
    ws.on('error', () => { /* close придёт следом */ });
  });
  const via = `wss://localhost:${HTTPS_PORT}/ws`;
  const evil = await wsOutcome(via, { origin: 'https://evil.example' });
  check('сокет через прокси с чужим Origin закрыт 1008 до первой команды', evil.code === 1008 && evil.frames.length === 0, `код ${evil.code}, кадров ${evil.frames.length}`);
  const noOrigin = await wsOutcome(via, { hello: false });
  check('сокет через прокси без Origin (клиент не из браузера) закрыт 1008', noOrigin.code === 1008 && noOrigin.frames.length === 0, `код ${noOrigin.code}`);
  const noKey = await wsOutcome(via, { origin: ORIGIN });
  const err = noKey.frames.map((f) => JSON.parse(f) as Record<string, unknown>).find((f) => f['ok'] === false);
  check('сокет со своим Origin через прокси: вызов первым кадром, hello без ключа — err UNAUTHORIZED и 4401', noKey.code === 4401 && JSON.parse(noKey.frames[0] ?? '{}').type === 'event:auth.challenge' && err?.['code'] === 'UNAUTHORIZED', `кадров ${noKey.frames.length}, код ${noKey.code}`);
  // метка — не пропуск наверх, а метка «внешний»: присланная напрямую хабу с петли она делает соединение внешним (ключ обязателен)
  const direct = `ws://127.0.0.1:${hubPort}`;
  const forged = await wsOutcome(direct, { headers: { Origin: ORIGIN, 'X-Perimeter-Via': 'self-written' } });
  check('метка прокси, присланная напрямую, не даёт доверия: соединение внешнее — вызов и 4401 без ключа', forged.code === 4401 && JSON.parse(forged.frames[0] ?? '{}').type === 'event:auth.challenge', `код ${forged.code}`);
  const local = await wsOutcome(direct, { headers: { Origin: WEB }, settleOnReply: true });
  const localAck = local.frames.map((f) => JSON.parse(f) as Record<string, unknown>).find((f) => f['ok'] === true);
  check('напрямую с петли без метки (туннель, стенд) — локальное доверие: hello отвечен', localAck?.['ok'] === true && (localAck?.['data'] as { device?: unknown } | undefined)?.device === undefined, `кадров ${local.frames.length}`);

  // сессия на хабе — чтобы телефону было что открыть (реплика с телефона пойдёт в неё)
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(direct, { headers: { Origin: WEB }, handshakeTimeout: 5000 });
    ws.on('open', () => ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: Date.now(), id: 'h', type: 'cmd:hello', proto: 2, lastSeq: {} })));
    ws.on('message', (d) => {
      const f = JSON.parse(d.toString()) as { id?: string; ok?: boolean };
      if (f.id === 'h') ws.send(JSON.stringify({ v: ENVELOPE_VERSION, ts: Date.now(), id: 'n', type: 'cmd:session.new', name: 'Стенд доступа' }));
      if (f.id === 'n') { ws.close(); f.ok ? resolve() : reject(new Error(`cmd:session.new не прошёл: ${d.toString().slice(0, 200)}`)); }
    });
    ws.on('error', (e: Error) => reject(new Error(`соединение стенда с хабом: ${e.message}`)));
  });

  // ─── браузеры: пульт и телефон (один профиль, разные адреса — разные ключи), чужой браузер (свой профиль) ───
  const main = await launchBrowser(join(dir, 'profile-main'), ['--ignore-certificate-errors', '--window-size=1440,900']);
  browsers.push(main);
  const other = await launchBrowser(join(dir, 'profile-other'), ['--ignore-certificate-errors', '--window-size=390,866']);
  browsers.push(other);
  const cdp = await Cdp.connect(main.wsUrl);
  const cdp2 = await Cdp.connect(other.wsUrl);
  const console_ = await openPage(cdp, { width: 1440, height: 900 });
  const phone = await openPage(cdp, { width: 390, height: 866, mobile: true, ua: PHONE_UA });
  const stranger = await openPage(cdp2, { width: 390, height: 866, mobile: true, ua: PHONE_UA });

  // пульт: живой режим по туннелю → Настройки → Доступ
  await console_.go(`${WEB}/?live=${encodeURIComponent(`ws://127.0.0.1:${hubPort}`)}&view=settings&section=access`);
  await console_.wait(() => !!document.querySelector('.access table.t'), 'страница «Доступ»');
  await console_.wait(() => document.querySelectorAll('.access table.t tbody tr').length >= 1 && !(document.querySelector('.access .dimcell')?.textContent ?? '').includes('Загружаю'), 'список устройств из хаба', 10000);
  const accessText = await console_.text('.access');
  check('«Доступ» на живых данных: адрес туннеля, вход по ключу «на месте», устройств нет', accessText.includes('127.0.0.1:5174') && accessText.includes('локальное соединение') && accessText.includes('на месте') && accessText.includes('Устройств ещё нет'), accessText.slice(0, 120));
  await console_.shot('01-доступ-пусто');

  // «Спарить по QR» → диалог; QR с экрана читается декодером и даёт ссылку спаривания
  await console_.click('.access .btn', 'Спарить по QR');
  await console_.wait(() => !!document.querySelector('svg.qr') && /^\d{6}$/.test(document.querySelector('.paircodebox')?.textContent ?? ''), 'диалог спаривания с QR и кодом');
  const code = (await console_.text('.paircodebox')).trim();
  let url: string | null = null;
  for (let i = 0; i < 20 && !url; i++) { url = await readQrFromPage(console_); if (!url) await sleep(100); }
  const link = url ? parsePairLink(url) : null;
  check('QR в диалоге читается декодером и даёт ссылку спаривания этого сервера', url !== null && link !== null && url!.startsWith(`${ORIGIN}/pair#p=`) && url!.includes('&s='), url ? `${url.slice(0, 60)}…` : 'QR не читается');
  check('в адресе до фрагмента секретов нет: только /pair', url !== null && !url.split('#')[0]!.includes(link?.secret ?? '§'));
  await console_.shot('02-диалог-спаривания');

  // телефон открывает ссылку: имя по умолчанию «Телефон · PWA», «Получить код» → тот же код, что в пульте
  await phone.go(url!);
  await phone.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'name', 'страница спаривания');
  const defName = await phone.ev(() => (document.querySelector('.pairfield input') as HTMLInputElement | null)?.value ?? null);
  check('телефон: страница спаривания, устройство по умолчанию опознано', defName === 'Телефон · PWA', `имя «${defName}»`);
  await phone.shot('03-телефон-имя');
  await phone.click('.paircard .btn', 'Получить код');
  await phone.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'code', 'код сверки на телефоне', 15000);
  check('телефон показывает тот же код сверки, что пульт', (await phone.text('.paircode')).trim() === code, `«${(await phone.text('.paircode')).trim()}» против «${code}»`);
  await console_.wait(() => document.querySelector('.pairhold')?.classList.contains('on') === true, 'пульт видит присоединившееся устройство');
  const joined = await console_.ev(() => document.querySelector('.pairhold')?.getAttribute('data-joined'));
  check('пульт увидел устройство до подтверждения (имя и платформа)', joined === 'Телефон · PWA' && (await console_.text('.pairhold')).includes('iOS · Safari'), await console_.text('.pairhold'));
  check('до подтверждения телефона в пульте нет (в реестре пусто)', devices.size === 0);
  await console_.shot('04-пульт-ждёт-подтверждения');
  await phone.shot('05-телефон-код');
  check('страница телефона: ошибок в консоли нет', phone.errors.length === 0, phone.errors.join(' | ').slice(0, 200));

  // «Подтвердить» → устройство в реестре, телефон входит сам. «Готово» на телефоне живёт полторы секунды —
  // смотрим за ним с этого момента, параллельно с проверками пульта
  let sawDone = false;
  let doneShot: string | null = null;
  const watchDone = (async (): Promise<void> => {
    for (let i = 0; i < 200 && !sawDone; i++) {
      sawDone = (await phone.ev(() => document.querySelector('.paircard')?.getAttribute('data-phase') ?? null).catch(() => false)) === 'done';
      if (sawDone) doneShot = await phone.shot('07-телефон-готово').catch(() => null);
      else await sleep(40);
    }
  })();
  await console_.click('.pairbox .btn', 'Подтвердить');
  await until('устройство в реестре', () => devices.size === 1);
  const rec = devices.list()[0]!;
  check('«Подтвердить»: устройство в реестре с правами чтения, записи и разрешения, без администратора', rec.rights.join() === 'read,write,perm' && rec.name === 'Телефон · PWA' && rec.platform === 'iOS · Safari', `${rec.name} · ${rec.rights.join()}`);
  await console_.wait(() => !document.querySelector('.pairbox') && (document.querySelector('.access table.t')?.textContent ?? '').includes('Телефон · PWA'), 'диалог закрылся, в списке — телефон');
  await console_.wait(() => (document.querySelector('.access table.t')?.textContent ?? '').includes('сейчас'), 'в списке «Доступа» — телефон с временем входа', 15000);
  check('в списке «Доступа» телефон с правами, платформой и временем входа', (await console_.text('.access table.t')).includes('Телефон · PWA') && (await console_.text('.access table.t')).includes('Разрешение, запись и чтение') && (await console_.text('.access table.t')).includes('iOS · Safari') && (await console_.text('.access table.t')).includes('сейчас'), (await console_.text('.access table.t')).slice(0, 160));
  check('тост о спаривании', (await console_.text('.toast')).includes('Устройство «Телефон · PWA» спарено'), await console_.text('.toast'));
  await console_.shot('06-пульт-спарено');
  await watchDone;
  check('телефон: страница «Готово» (снимок есть) и переход в пульт', sawDone && doneShot !== null);
  // главная страница — живой пульт по ключу: раскладка телефона, список сессий из хаба
  check('телефон вошёл по ключу и видит пульт (раскладка телефона), экрана входа нет', (await phone.count('.gate')) === 0 && (await phone.count('.phone')) === 1);
  const logReady = hubLog.length; // с этой точки телефон в пульте: отказов входа больше быть не должно
  await phone.wait(() => (document.body.textContent ?? '').includes('Стенд доступа'), 'сессия «Стенд доступа» в списке на телефоне', 15000);
  check('в реестре у устройства отмечен последний вход', typeof devices.list()[0]?.lastSeenAt === 'number', String(devices.list()[0]?.lastSeenAt));
  await sleep(600);
  await phone.shot('08-телефон-пульт');
  check('после подтверждения телефон входит без отказов: в журнале хаба с момента входа нет 4401', !hubLog.slice(logReady).some((l) => l.includes('4401')), hubLog.slice(logReady).filter((l) => l.includes('4401')).slice(0, 2).join(' | ').slice(0, 200));
  check('пока пульт не подтвердил, телефон стучал и получал отказ (ждёт подтверждения повторами)', hubLog.slice(0, logReady).some((l) => l.includes('4401')));

  // телефон пишет: реплика уходит хабу (право write), возвращается записью сервера
  await phone.click('.prow', 'Стенд доступа');
  await phone.wait(() => document.querySelectorAll('textarea').length > 0, 'композер на телефоне');
  await phone.type('textarea', 'привет с телефона');
  await phone.click('[aria-label="Отправить"]');
  await phone.wait(() => [...document.querySelectorAll('.pme')].some((e) => (e.textContent ?? '').includes('привет с телефона')), 'реплика с телефона в ленте', 15000);
  check('реплика с телефона дошла до хаба (право write) и вернулась в ленту', true);
  await sleep(1800);
  await phone.shot('09-телефон-лента');
  check('после реплики ошибок в консоли телефона нет', phone.errors.length === 0, phone.errors.join(' | ').slice(0, 200));

  // отзыв с пульта — телефон отрезан сразу, экран говорит почему
  await console_.click('.access table.t .lnk', 'Отозвать');
  await until('устройство отозвано', () => devices.size === 0);
  await phone.wait(() => document.querySelector('.gate')?.getAttribute('data-access') === 'revoked', 'экран «Устройство отозвано»', 15000);
  check('отзыв с пульта отрезал телефон сразу: экран «Устройство отозвано»', (await phone.text('.gate h2')).includes('Устройство отозвано'));
  await phone.shot('10-телефон-отозвано');
  // «Забыть ключ на этом устройстве»: ключ удаляется из браузера, экран — «не спарен» (входить нечем, ждёт нового QR)
  await phone.click('.gate .btn', 'Забыть ключ');
  await phone.wait(() => document.querySelector('.gate')?.getAttribute('data-access') === 'no-key', 'экран «не спарен» после «Забыть ключ»', 15000);
  check('«Забыть ключ на этом устройстве»: ключ удалён из браузера, экран — «не спарен»', (await phone.text('.gate h2')).includes('не спарен'));
  await phone.shot('10b-телефон-ключ-забыт');
  check('в журнале хаба — отзыв и закрытие соединения 4402', hubLog.some((l) => l.includes('устройство отозвано: «Телефон · PWA»')) && hubLog.some((l) => l.includes('4402')), hubLog.filter((l) => l.includes('отозван')).join(' | ').slice(0, 160));
  check('в списке «Доступа» устройств не осталось', (await console_.text('.access .dimcell')).includes('Устройств ещё нет'));
  await console_.shot('11-пульт-после-отзыва');

  // чужой браузер без ключа: экран входа; той же ссылкой больше не войти
  await stranger.go(`${ORIGIN}/`);
  await stranger.wait(() => document.querySelector('.gate')?.getAttribute('data-access') === 'no-key', 'экран «не спарен»', 20000);
  check('чужой браузер: экран «Этот браузер ещё не спарен» вместо пустого окна', (await stranger.text('.gate h2')).includes('не спарен'));
  await stranger.shot('12-чужой-не-спарен');
  await stranger.go(url!);
  await stranger.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'name', 'страница спаривания у чужого');
  await stranger.click('.paircard .btn', 'Получить код'); // ссылку проверяет сервер — при присоединении
  await stranger.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'failed', 'битая ссылка', 15000);
  check('использованная ссылка: «Ссылка устарела или отменена»', (await stranger.text('.paircard h1')).includes('устарела или отменена'));
  await stranger.shot('13-чужой-ссылка-устарела');

  // новый талон и отмена в пульте: опоздавшая ссылка не годится; домен-заглушка для QR — пульт, а не страница стенда
  await console_.click('.access .btn', 'Спарить по QR');
  await console_.wait(() => !!document.querySelector('svg.qr'), 'новый диалог');
  let url2: string | null = null;
  for (let i = 0; i < 20 && !url2; i++) { url2 = await readQrFromPage(console_); if (!url2) await sleep(100); }
  await console_.click('.pairbox .btn', 'Отмена');
  await console_.wait(() => !document.querySelector('.pairbox'), 'диалог закрыт по «Отмена»');
  check('«Отмена» закрывает диалог и гасит талон', hub.pairing.pending().length === 0);
  await stranger.go(url2!);
  await stranger.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'name', 'страница спаривания у чужого');
  await stranger.click('.paircard .btn', 'Получить код');
  await stranger.wait(() => document.querySelector('.paircard')?.getAttribute('data-phase') === 'failed', 'отменённая ссылка', 15000);
  check('ссылка отменённого талона: «устарела или отменена»', (await stranger.text('.paircard h1')).includes('устарела или отменена'));
  check('ошибок в консоли пульта нет', console_.errors.length === 0, console_.errors.join(' | ').slice(0, 300));
  check('ошибок в консоли чужого браузера нет', stranger.errors.length === 0, stranger.errors.join(' | ').slice(0, 300));
  check('Caddy не ругался в журнал', !/[" ]error[" ]|level":"error"/.test(caddyLog), caddyLog.split('\n').filter((l) => l.includes('error')).slice(0, 2).join(' | ').slice(0, 200));
  cdp.close();
  cdp2.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  await cleanup();
}
/** Всё, что поднято стендом, — вниз; наружный SIGTERM (timeout, Ctrl+C) проходит сюда же, ничего не остаётся сиротой. */
async function cleanup(): Promise<void> {
  for (const b of browsers) b.kill();
  if (caddy?.pid) { try { process.kill(caddy.pid, 'SIGTERM'); } catch { /* уже */ } }
  await sleep(300);
  killGroup(vite);
  await hub?.server.close().catch(() => undefined);
  await host?.close().catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
}
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(sig, () => { void cleanup().finally(() => process.exit(143)); });
for (const [name, ok, info] of results) if (!ok) console.log(`   ✗ ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);

