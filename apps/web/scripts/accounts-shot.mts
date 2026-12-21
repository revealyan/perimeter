// Стенд «аккаунты в пульте» (этап 3.5, ЭП-4): хост движков in-process с сервисом аккаунтов (реестр data/profiles.json,
// env-файлы 0600, вход — поддельный Claude Code packages/engine-host/scripts/fake-claude.mjs, проверка ключа и модели —
// подставные, квота z.ai — фейк), настоящий хаб (реестр аккаунта хаба — тот же profiles.json), dev-сервер пульта и Chromium
// без окна. Сценарий: «Настройки → Аккаунты и модели» — список (По умолчанию, zai с квотой, sub «не вошёл») и карточка →
// флаг «список задач» → profiles.json → «Обновить модели» → «Обновить лимиты» → модель по умолчанию селектом →
// «Добавить аккаунт»: «Подписка Claude» — ссылка и код (снимок), «Отменить»; «Ключ API» (снимок) — неверный ключ словами
// (снимок), верный — «Добавить» → карточка (снимок); «Убрать» аккаунта с сессией — «есть сессии» (снимок); «Убрать»
// свободного — карточка ушла; «Войти» в подписку — код → «вошёл» (снимок); телефон «Ещё → Настройки → Аккаунты и модели»
// только чтение (снимок). Снимки — ~/.cache/tmp/perimeter-stand/accounts, смотреть глазами.
//   npx tsx apps/web/scripts/accounts-shot.mts      код выхода 0 — всё сошлось
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/engine-host/src/panels/rbrowser.js';
import { AccountStore, startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { ProfileEnvs, ProfileService, ProfileStore, startEngineHost, type SessionDriverOptions } from '../../../packages/engine-host/src/index.js';
import type { RbSubscriber } from '../../../packages/engine-host/src/panels/rbrowser.js';
import type { UsageInfo } from '@perimeter/protocol';
import { echo, fakeQuery, newIo, type FakeIo } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/accounts');
mkdirSync(OUT, { recursive: true });
const FAKE = join(repo, 'packages/engine-host/scripts/fake-claude.mjs');
const BIN: string[] = [process.execPath, FAKE];
const GOOD_KEY = 'good-key-123';
const ZAI_KEY = 'zai-secret-key-ABCD';
type InPage = (...args: never[]) => unknown;

// ─── временные данные: реестр профилей (zai — ключ шлюза, sub — подписка без входа), общая папка Claude Code ───
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-accounts-shot-'));
const data = join(dir, 'data');
const shared = join(dir, 'shared');
mkdirSync(data, { recursive: true });
mkdirSync(shared, { recursive: true });
const profilesFile = join(data, 'profiles.json');
const registry = (): { profiles: Array<Record<string, unknown>> } => JSON.parse(readFileSync(profilesFile, 'utf8')) as { profiles: Array<Record<string, unknown>> };
const record = (name: string): Record<string, unknown> | undefined => registry().profiles.find((p) => p['name'] === name);
writeFileSync(profilesFile, JSON.stringify({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', ultracode: false }, { name: 'sub', displayName: 'Claude · подписка' }] }));
const store = new ProfileStore({ registryFile: profilesFile });
const profiles = new ProfileEnvs({ registryFile: profilesFile, dir: store.dir });
store.writeEnv('zai', `ANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=${ZAI_KEY}\n`);
const baseEnv = { PATH: process.env['PATH'] ?? '', HOME: dir, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
const token = randomBytes(8).toString('hex');
const NOW = Date.now();
const tabs: Array<{ sub: RbSubscriber; closed: boolean }> = [];
const usage: UsageInfo = {
  source: 'zai', plan: 'GLM Coding Plan', at: NOW,
  windows: [{ id: 'zai:5h', label: '5 часов', pct: 32, resetsAt: NOW + 125 * 60_000, used: 34, limit: 100 }, { id: 'zai:week', label: 'неделя', pct: 92, resetsAt: NOW + 3 * 24 * 3600_000 }],
};
const svc = new ProfileService({
  store, envs: profiles, dataDir: data, sharedConfigDir: shared, baseEnv, log: () => undefined,
  login: {
    bin: BIN, backend: 'pipe',
    openTab: async (p) => { const t = { sub: p.subscriber, closed: false }; tabs.push(t); return { rbId: `rb${tabs.length}` }; },
    closeTab: async (id) => { const t = tabs[Number(id.slice(2)) - 1]; if (t) t.closed = true; },
  },
  checkKey: async (p) => (p.apiKey === GOOD_KEY ? { ok: true, ms: 120 } : { ok: false, ms: 90, status: 401, message: 'invalid x-api-key' }),
  checkToken: async (t) => ({ ok: t.startsWith('sk-ant-oat-good'), ms: 5 }),
  modelsFetcher: async (name) => ({ models: name === 'zai' ? [{ id: 'glm-5.3', label: 'GLM-5.3' }, { id: 'glm-5.3-flash', label: 'GLM-5.3 Flash', description: 'лёгкая' }] : [{ id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }], from: 'provider' as const }),
  usageFetcher: async (name) => (name === 'zai' ? usage : null),
});
const driverOpts: SessionDriverOptions = {
  factory: () => { const io: FakeIo = newIo(); return fakeQuery(io, (x) => echo(x, { nativeId: 'native-1' })); },
  resumeFactory: () => { const io: FakeIo = newIo(); return fakeQuery(io, (x) => echo(x, { nativeId: 'native-1' })); },
  profiles, accounts: svc,
};
const { host, url } = await startEngineHost({ port: 0, token, driver: driverOpts });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
let c: Client | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
let pageDebug: ((why: string) => Promise<void>) | null = null;
class Page {
  constructor(private readonly cdp: Cdp, readonly sessionId: string) {}
  async ev(fn: InPage, ...args: unknown[]): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: `(${fn.toString()})(${args.map((a) => JSON.stringify(a)).join(', ')})`, awaitPromise: true, returnByValue: true }, this.sessionId)) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`страница бросила: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
    return r.result?.value;
  }
  async wait(fn: InPage, what: string, ms = 15000, ...args: unknown[]): Promise<void> {
    const end = Date.now() + ms;
    while (!(await this.ev(fn, ...args))) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 100)); }
  }
  async shot(label: string): Promise<string> {
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png' }, this.sessionId)) as { data: string };
    const file = join(OUT, `${label}.png`);
    mkdirSync(OUT, { recursive: true });
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
  /** Клик по центру элемента (первый по селектору и тексту). */
  async click(sel: string, text?: string): Promise<void> {
    const pt = await this.ev((s: string, t: string | null) => {
      const els = [...document.querySelectorAll(s)].filter((e) => t === null || (e.textContent ?? '').includes(t));
      const el = els[0] as HTMLElement | undefined;
      if (!el) return null;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel, text ?? null) as { x: number; y: number } | null;
    if (!pt) throw new Error(`нет элемента ${sel}${text ? ` с текстом «${text}»` : ''}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 }, this.sessionId);
  }
  /** Значение поля — нативным сеттером и событием input (React-контролируемое поле видит ввод). */
  async setValue(sel: string, text: string): Promise<void> {
    await this.ev((s: string, t: string) => {
      const el = document.querySelector(s) as HTMLInputElement | null;
      if (!el) throw new Error(`нет поля ${s}`);
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setter.call(el, t);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, sel, text);
    await new Promise((r) => setTimeout(r, 150));
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
  /** Открывающий тег кнопки с меткой (data-live). */
  tag(marker: string): Promise<string> { return this.ev((m: string) => { const el = document.querySelector(`[data-live="${m}"]`); return el ? el.outerHTML.slice(0, el.outerHTML.indexOf('>') + 1) : ''; }, marker); }
}

const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(what: string, test: () => boolean | Promise<boolean>, ms = 30000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 100)); }
}

/** Клиент уровня 2 на настоящем сокете — завести сессию под аккаунтом (PROFILE_IN_USE) и смотреть реестр со стороны. */
class Client {
  readonly frames: Array<Record<string, unknown>> = [];
  private n = 0;
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      this.frames.push(f);
      const p = typeof f['id'] === 'string' ? this.pending.get(f['id']) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f['id'] as string);
      p.res(f);
    });
  }
  static open(url: string): Promise<Client> {
    return new Promise((res, rej) => { const ws = new WebSocket(url); ws.once('open', () => res(new Client(ws))); ws.once('error', rej); });
  }
  cmd(frame: object): Promise<Record<string, unknown>> {
    const id = `w${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  async hello(): Promise<void> { await this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} }); }
  close(): void { this.ws.close(); }
}

try {
  const hubPort = await freePort();
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, account: new AccountStore({ profilesFile }) });
  // вход аккаунтов-подписок («не вошёл · Войти») — как host-main после старта: событие event:profiles уйдёт подключённым
  await svc.refreshAuth();
  c = await Client.open(hub.server.url.replace(/^http/, 'ws'));
  await c.hello();

  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  let cdp: Cdp | null = null;
  let targetId = '';
  const shots: string[] = [];
  try {
    cdp = await Cdp.connect(browser.wsUrl);
    const tg = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    targetId = tg.targetId;
    const s = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, s.sessionId);
    await cdp.send('Runtime.enable', {}, s.sessionId);
    await cdp.send('Network.enable', {}, s.sessionId);
    const wsIn: string[] = [];
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s.sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
    const p = new Page(cdp, s.sessionId);
    const errors: string[] = [];
    cdp.on((e) => {
      if (e.sessionId !== s.sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
      if (e.method === 'Network.webSocketFrameReceived') { const d = (e.params as { response?: { payloadData?: string } }).response?.payloadData ?? ''; if (d.includes('"event:profiles"') || d.includes('"event:usage"') || d.includes('"event:profile.login"')) wsIn.push(d); }
    });
    pageDebug = async (why: string) => {
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(-1500), dialog: document.querySelector('[data-live="add-account-dialog"]')?.outerHTML.slice(0, 1500) ?? null, detail: document.querySelector('[data-live="account-detail"]')?.outerHTML.slice(0, 800) ?? null })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('accounts-fail').catch(() => '');
      console.log(`DBG ${why}: ${JSON.stringify(info)}\nDBG console: ${errors.join(' | ').slice(0, 800)}`);
    };
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}` }, s.sessionId);

    // 1. «Настройки → Аккаунты и модели»: список (По умолчанию, zai с квотой, sub «не вошёл»), карточка zai
    await p.wait(() => document.querySelector('.spill') !== null && document.querySelector('.srow') !== null, 'пульт подключился (сайдбар)', 30000);
    await p.click('.spill');
    await p.wait(() => [...document.querySelectorAll('.snav .sni')].some((e) => /Аккаунты и модели/.test(e.textContent ?? '')), 'раздел «Аккаунты и модели» в настройках', 10000);
    await p.click('.snav .sni', 'Аккаунты и модели');
    await p.wait(() => document.querySelector('[data-live="accounts"] [data-live="account"][data-account="zai"]') !== null && document.querySelectorAll('[data-live="account"][data-account="zai"] [data-live="usage-mini"] .usage-mini-w').length === 2, 'страница «Аккаунты и модели»: карточки и мини-шкалы квоты zai', 20000);
    const cards = await p.ev(() => [...document.querySelectorAll('[data-live="account-list"] [data-live="account"]')].map((e) => ({ name: e.getAttribute('data-account'), kind: e.getAttribute('data-kind'), sel: e.getAttribute('aria-selected'), sub: e.querySelector('.acc-sub')?.textContent, state: e.querySelector('[data-live="account-state"]')?.textContent, tone: e.querySelector('[data-live="account-state"]')?.getAttribute('data-tone') }))) as Array<{ name: string | null; kind: string | null; sel: string | null; sub?: string; state?: string; tone: string | null }>;
    check('список: «По умолчанию» (службы, 2 модели из рукопожатия — пока пусто), zai (z.ai · ключ …ABCD, состояние «ключ …ABCD»), sub (подписка · не вошёл); выбран первый аккаунт',
      cards.length === 3 && cards[0]?.name === 'default' && cards[0]?.sel === 'false' && cards[1]?.name === 'zai' && cards[1]?.sel === 'true' && /z\.ai · ключ …ABCD/.test(cards[1]?.sub ?? '') && /ключ …ABCD/.test(cards[1]?.state ?? '') && cards[1]?.tone === 'ok' && cards[2]?.name === 'sub' && /подписка · не вошёл/.test(cards[2]?.sub ?? '') && cards[2]?.tone === 'warn', JSON.stringify(cards));
    const detail0 = await p.ev(() => ({ account: document.querySelector('[data-live="account-detail"]')?.getAttribute('data-account'), src: document.querySelector('.acct-src')?.textContent, flags: [...document.querySelectorAll('[data-live="flag"]')].map((e) => [e.getAttribute('data-flag'), e.getAttribute('data-on')]), dis: [...document.querySelectorAll('[data-live="flag"]')].map((e) => e.getAttribute('aria-disabled')), head: document.querySelector('.acc-head')?.textContent?.slice(0, 120) })) as { account: string | null; src?: string; flags: Array<[string | null, string | null]>; dis: Array<string | null>; head?: string };
    check('карточка zai: хост отдал сведения (ключ …ABCD, шлюз z.ai), флаги запуска переключателями (tasks да, delegate да, nativeAgents нет, ultracode нет) — правятся', detail0.account === 'zai' && /z\.ai · GLM — zai/.test(detail0.head ?? '') && JSON.stringify(detail0.flags) === JSON.stringify([['tasks', 'true'], ['delegate', 'true'], ['nativeAgents', 'false'], ['ultracode', 'false']]) && detail0.dis.every((d) => d !== 'true'), JSON.stringify(detail0));
    await sleep(400);
    shots.push(await p.shot('accounts-1-список-и-карточка'));

    // 2. флаг «список задач» → cmd:profile.update → profiles.json
    await p.click('[data-live="flag"][data-flag="tasks"]');
    await until('profiles.json: zai tasks: false', () => record('zai')?.['tasks'] === false, 10000);
    await p.wait(() => document.querySelector('[data-live="flag"][data-flag="tasks"]')?.getAttribute('data-on') === 'false', 'переключатель «список задач» — выкл', 10000);
    check('флаг «список задач» → cmd:profile.update { tasks: false } → profiles.json и карточка', true);
    // «Обновить модели» → modelsFetcher → реестр (models, modelsAt) и карточка; «Обновить лимиты» → квота полосами
    await p.click('[data-live="refresh-models"]');
    await until('profiles.json: zai models 2 и modelsAt', () => { const r = record('zai'); return Array.isArray(r?.['models']) && (r['models'] as unknown[]).length === 2 && typeof r?.['modelsAt'] === 'number'; }, 10000);
    await p.wait(() => /модели от провайдера/.test(document.querySelector('.acct-src')?.textContent ?? '') && /2 модели/.test(document.querySelector('.acc-src-row')?.textContent ?? '') && document.querySelectorAll('[data-live="models"] .am').length === 2, 'карточка: модели от провайдера, 2 модели', 10000);
    await p.wait(() => { const b = document.querySelector('[data-live="usage-refresh"]') as HTMLButtonElement | null; return b !== null && !b.disabled; }, 'кнопка «Обновить лимиты» доступна', 10000);
    await p.click('[data-live="usage-refresh"]');
    await p.wait(() => document.querySelectorAll('[data-live="usage"] .usage-list li').length === 2, 'лимиты: два окна', 10000);
    const usageText = await p.text('[data-live="usage"]');
    check('«Обновить модели» → список у провайдера (2 модели, модели от провайдера); «Обновить лимиты» → квота z.ai: 5 часов 32%, неделя 92%', /5 часов/.test(usageText) && /32%/.test(usageText) && /неделя/.test(usageText) && /92%/.test(usageText), usageText.replace(/\s+/g, ' ').slice(0, 160));
    // модель по умолчанию — селектом (после «Лимиты» строка на миг занята — ждём, пока селект снова можно менять)
    await p.wait(() => { const b = document.querySelector('button.sel[aria-label="Модель по умолчанию"]') as HTMLButtonElement | null; return b !== null && !b.disabled; }, 'селект модели доступен', 10000);
    await p.click('button.sel[aria-label="Модель по умолчанию"]');
    await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню моделей', 5000);
    await p.click('[role="listbox"] .mi', 'GLM-5.3 Flash');
    await until('profiles.json: zai model glm-5.3-flash', () => record('zai')?.['model'] === 'glm-5.3-flash', 10000);
    check('модель по умолчанию → cmd:profile.update { model } → profiles.json', true);
    await sleep(400);
    shots.push(await p.shot('accounts-2-карточка-модели-лимиты'));

    // 3. подписка без входа: «Войти»
    await p.click('[data-live="account"][data-account="sub"]');
    await p.wait(() => document.querySelector('[data-live="account-detail"][data-account="sub"] [data-live="login"]') !== null, 'карточка sub с «Войти»', 10000);
    const subState = await p.text('[data-live="account-detail"] [data-live="account-state"]');
    check('подписка без входа: карточка «не вошёл», кнопка «Войти», источник — подписка Claude', /не вошёл/.test(subState) && /Claude · подписка — sub/.test(await p.text('.acc-head')), subState);
    await sleep(400);
    shots.push(await p.shot('accounts-3-подписка-не-вошёл'));

    // 4. «Добавить аккаунт» → «Подписка Claude»: вход на сервере до ссылки
    await p.click('[data-live="add-account"]');
    await p.wait(() => document.querySelector('[data-live="login-panel"][data-state="waiting"]') !== null, 'диалог: вход дошёл до ссылки (waiting)', 20000);
    const login1 = await p.ev(() => ({ open: document.querySelector('[data-live="open-login"]')?.outerHTML.slice(0, 200), copy: document.querySelector('[data-live="copy-login"]') !== null, status: document.querySelector('[data-live="login-status"]')?.textContent, code: document.querySelector('[data-live="login-code"]') !== null, cancel: document.querySelector('[data-live="login-cancel"]') !== null, tabs: [...document.querySelectorAll('.aa-types .seg > button')].map((e) => [e.textContent, e.getAttribute('aria-checked')]) })) as { open?: string; copy: boolean; status?: string; code: boolean; cancel: boolean; tabs: Array<[string | null, string | null]> };
    check('диалог «Добавить аккаунт», вкладка «Подписка Claude»: ссылка входа от сервера — «Открыть страницу входа» (включена) и «Скопировать ссылку», поле «Код входа», «Отменить»; ход — waiting', !/disabled/.test(login1.open ?? '') && login1.copy && login1.code && login1.cancel && /Ждём код/.test(login1.status ?? '') && login1.tabs.map((t) => t[1]).join(',') === 'true,false,false', JSON.stringify(login1));
    await sleep(400);
    shots.push(await p.shot('accounts-4-диалог-подписка-ссылка'));
    await p.click('[data-live="login-cancel"]');
    // dev-режим — StrictMode дважды выполняет эффект монтирования: первый вход отменяется сразу, второй — тот, что в диалоге;
    // отменён — его вкладка на сервере закрыта (последняя)
    await until('вход прерван на сервере (вкладка закрыта)', () => tabs.length >= 1 && tabs[tabs.length - 1]!.closed, 10000);
    await p.wait(() => document.querySelector('[data-live="login-panel"]')?.getAttribute('data-state') === 'cancelled', 'диалог: вход прерван', 10000);
    check('«Отменить» → cmd:profile.login.cancel → вход прерван (процесс и вкладка на сервере закрыты), слова «Вход прерван»', /Вход прерван/.test(await p.text('[data-live="login-status"]')));

    // 5. вкладка «Ключ API»: шаблоны, проверка (неверный ключ — словами), верный — «Добавить» → карточка
    await p.click('.aa-types .seg > button', 'Ключ API');
    await p.wait(() => document.querySelector('[data-live="key-form"][data-template="claude-token"]') !== null, 'вкладка «Ключ API» (токен подписки)', 5000);
    await p.click('.aa-chip', 'Anthropic');
    await p.wait(() => document.querySelector('[data-live="key-form"]')?.getAttribute('data-template') === 'anthropic' && (document.querySelector('[data-live="key-name"]') as HTMLInputElement)?.value === 'api', 'шаблон Anthropic, имя api', 5000);
    await sleep(300);
    shots.push(await p.shot('accounts-5-диалог-ключ'));
    await p.setValue('[data-live="dialog-key"]', 'bad-key-12345');
    await p.click('[data-live="check-key"]');
    await p.wait(() => document.querySelector('[data-live="check-fail"]') !== null, 'проверка: ключ не принят', 10000);
    const failText = await p.text('[data-live="check-fail"]');
    check('«Проверить» с неверным ключом → cmd:profile.check → ok:false 401 → словами «ключ не принят — …»', /ключ не принят/.test(failText) && /invalid x-api-key/.test(failText), failText.slice(0, 120));
    await sleep(300);
    shots.push(await p.shot('accounts-6-ошибка-ключ-словами'));
    await p.setValue('[data-live="dialog-key"]', GOOD_KEY);
    await p.click('[data-live="check-key"]');
    await p.wait(() => document.querySelector('[data-live="check-ok"]') !== null, 'проверка: ключ работает', 10000);
    await p.click('[data-live="add-key"]');
    await p.wait(() => document.querySelector('[data-live="add-account-dialog"]') === null && document.querySelector('[data-live="account"][data-account="api"]') !== null && document.querySelector('[data-live="account-detail"][data-account="api"]') !== null, 'аккаунт api добавлен: карточка и список', 15000);
    await sleep(300);
    console.log('DBG источник в странице:', JSON.stringify(await p.ev(() => (window as unknown as { __live?: { accounts: unknown[]; usageOf: (n: string) => unknown } }).__live?.accounts.map((a) => (a as { name: string; models?: unknown[]; modelsSource?: string }).name + ':' + ((a as { models?: unknown[] }).models?.length ?? '-') + ':' + (a as { modelsSource?: string }).modelsSource))));
    console.log('DBG пульт получил кадров аккаунтов:', wsIn.length, wsIn.slice(-3).map((d) => d.slice(0, 160)).join(' || '));
    const apiRec = record('api');
    const apiEnv = existsSync(join(data, 'profiles', 'api.env')) ? readFileSync(join(data, 'profiles', 'api.env'), 'utf8') : '';
    check('«Добавить» → cmd:profile.add → аккаунт api в реестре (ultracode да, модели придут) и env-файл с ключом; диалог закрыт, карточка api открыта', apiRec?.['name'] === 'api' && apiRec?.['ultracode'] === true && apiEnv.includes(GOOD_KEY) && !readFileSync(profilesFile, 'utf8').includes(GOOD_KEY), JSON.stringify(apiRec));
    await until('модели api у провайдера (modelsAt)', () => typeof record('api')?.['modelsAt'] === 'number', 10000);
    await p.wait(() => document.querySelectorAll('[data-live="account-detail"][data-account="api"] [data-live="models"] .am').length === 2, 'карточка api: 2 модели', 10000);
    await sleep(400);
    shots.push(await p.shot('accounts-7-после-добавления'));
    // занятое имя — сразу словами в форме (пульт знает реестр), кнопка «Добавить» выключена
    await p.click('[data-live="add-account"]');
    await p.wait(() => document.querySelector('[data-live="add-account-dialog"]') !== null, 'диалог (2)', 5000);
    await p.click('.aa-types .seg > button', 'Шлюз');
    await p.setValue('[data-live="dialog-key"]', GOOD_KEY);
    await p.setValue('[data-live="key-name"]', 'api');
    await p.wait(() => /такой аккаунт уже есть/.test(document.querySelector('[data-live="key-form"]')?.textContent ?? ''), 'занятое имя — словами', 5000);
    const tags = `${await p.tag('check-key')} | ${await p.tag('add-key')} | key=${await p.ev(() => (document.querySelector('[data-live="dialog-key"]') as HTMLInputElement | null)?.value.length)} name=${await p.ev(() => (document.querySelector('[data-live="key-name"]') as HTMLInputElement | null)?.value)} tpl=${await p.ev(() => document.querySelector('[data-live="key-form"]')?.getAttribute('data-template'))} check=${await p.ev(() => document.querySelector('[data-live="check-status"]')?.getAttribute('data-check'))}`;
    check('«Шлюз»: занятое имя — словами «такой аккаунт уже есть», «Добавить» выключен, «Проверить» — включён', !/disabled/.test(await p.tag('check-key')) && /disabled/.test(await p.tag('add-key')), tags.slice(0, 300));
    await p.click('[data-live="dialog-cancel"]');
    await p.wait(() => document.querySelector('[data-live="add-account-dialog"]') === null, 'диалог закрыт', 5000);

    // 6. «Убрать» аккаунт с сессией — PROFILE_IN_USE словами; свободный — убирается
    const made = await c.cmd({ type: 'cmd:session.new', cwd: dir, profile: 'zai', model: 'claude-fake', name: 'под zai' });
    check('сессия под аккаунтом zai заведена (cmd:session.new)', made['ok'] === true, JSON.stringify(made).slice(0, 100));
    await p.click('[data-live="account"][data-account="zai"]');
    await p.wait(() => document.querySelector('[data-live="account-detail"][data-account="zai"] [data-live="remove-account"]') !== null, 'карточка zai с «Убрать»', 10000);
    await p.click('[data-live="remove-account"]');
    await p.wait(() => document.querySelector('[data-live="remove-confirm"]') !== null, 'подтверждение удаления', 5000);
    await p.click('[data-live="remove-account-confirm"]');
    await p.wait(() => document.querySelector('[data-live="remove-error"]') !== null, 'отказ PROFILE_IN_USE словами', 10000);
    const inUse = await p.text('[data-live="remove-error"]');
    check('«Убрать» аккаунт с сессией → PROFILE_IN_USE → словами «у аккаунта ещё 1 сессия — удалите их или перенесите…»', /сесси/.test(inUse), inUse.slice(0, 140));
    await sleep(400);
    shots.push(await p.shot('accounts-8-убрать-есть-сессии'));
    await p.click('[data-live="remove-cancel"]');
    await p.click('[data-live="account"][data-account="api"]');
    await p.wait(() => document.querySelector('[data-live="account-detail"][data-account="api"] [data-live="remove-account"]') !== null, 'карточка api', 10000);
    await p.click('[data-live="remove-account"]');
    await p.click('[data-live="remove-account-confirm"]');
    await until('api убран из реестра', () => record('api') === undefined, 10000);
    await p.wait(() => document.querySelector('[data-live="account"][data-account="api"]') === null, 'карточка api ушла из списка', 10000);
    check('«Убрать» свободный аккаунт → cmd:profile.remove → записи и env нет, карточка ушла (event:profiles)', !existsSync(join(data, 'profiles', 'api.env')));

    // 7. «Войти» в подписку: код со страницы → done → «вошёл»
    await p.click('[data-live="account"][data-account="sub"]');
    await p.click('[data-live="account-detail"][data-account="sub"] [data-live="login"]');
    await p.wait(() => document.querySelector('[data-live="add-account-dialog"][aria-label="Вход: Claude · подписка — sub"] [data-live="login-panel"][data-state="waiting"]') !== null, 'диалог «Вход: Claude · подписка — sub» до ссылки', 20000);
    await p.setValue('[data-live="login-code"]', 'goodcode#st1');
    await p.click('[data-live="login-code-send"]');
    await p.wait(() => document.querySelector('[data-live="login-done"]') !== null, 'вход выполнен (done)', 20000);
    const doneText = await p.text('[data-live="login-done"]');
    check('код со страницы → cmd:profile.login.code → Claude Code на сервере вошёл → done: «Вошли: alex@example.com · Claude Max · аккаунт «sub»»', /Вошли: alex@example.com/.test(doneText) && /аккаунт «sub»/.test(doneText), doneText.slice(0, 140));
    await p.click('[data-live="login-close"]');
    await p.wait(() => document.querySelector('[data-live="add-account-dialog"]') === null && document.querySelector('[data-live="account-detail"][data-account="sub"] [data-live="account-state"][data-tone="ok"]') !== null, 'карточка sub: вошёл', 10000);
    check('«Готово»: карточка sub — состояние «вошёл» (alex@example.com), кнопки «Войти» больше нет', /alex@example.com/.test(await p.text('[data-live="account-detail"] [data-live="account-state"]')) && await p.ev(() => document.querySelector('[data-live="account-detail"] [data-live="login"]') === null));
    await sleep(400);
    shots.push(await p.shot('accounts-9-подписка-вошёл'));

    // 8. телефон: «Ещё → Настройки → Аккаунты и модели» — только чтение
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, s.sessionId);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&ptab=m` }, s.sessionId);
    await p.wait(() => [...document.querySelectorAll('.pni')].some((e) => /Настройки/.test(e.textContent ?? '')), 'телефон: «Ещё» с «Настройки»', 30000);
    await p.click('.pni', 'Настройки');
    await p.wait(() => [...document.querySelectorAll('.pni')].some((e) => /Аккаунты и модели/.test(e.textContent ?? '')), 'телефон: разделы настроек с «Аккаунты и модели»', 10000);
    await p.click('.pni', 'Аккаунты и модели');
    await p.wait(() => document.querySelectorAll('[data-live="accounts-phone"] .rowc[data-account]').length >= 3 && /92%/.test(document.querySelector('[data-live="accounts-phone"]')?.textContent ?? ''), 'телефон: список аккаунтов только чтение', 20000);
    const phone = await p.ev(() => ({ cards: [...document.querySelectorAll('[data-live="accounts-phone"] .rowc[data-account]')].map((e) => [e.getAttribute('data-account'), e.querySelector('[data-live="account-state"]')?.textContent]), ro: /Только чтение/.test(document.querySelector('[data-live="accounts-phone"]')?.textContent ?? ''), bad: [...document.querySelectorAll('[data-live="accounts-phone"] [role="switch"], [data-live="accounts-phone"] [data-live="add-account"], [data-live="accounts-phone"] [data-live="remove-account"], [data-live="accounts-phone"] input[type="password"], [data-live="accounts-phone"] button.sel')].length })) as { cards: Array<[string | null, string | undefined]>; ro: boolean; bad: number };
    check('телефон: «По умолчанию», zai (ключ …ABCD, квота 32% / 92%), sub (вошёл) — только чтение, без переключателей, кнопок и полей', phone.cards.length >= 3 && phone.cards[0]?.[0] === 'default' && /ключ …ABCD/.test(phone.cards[1]?.[1] ?? '') && /alex@example.com/.test(phone.cards[2]?.[1] ?? '') && phone.ro && phone.bad === 0, JSON.stringify(phone));
    await sleep(500);
    shots.push(await p.shot('accounts-10-телефон'));
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, s.sessionId);
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 400));
    console.log(`снимки: ${shots.join(', ')}`);
  } catch (e) {
    if (pageDebug) await pageDebug(String((e as Error).message)).catch(() => undefined);
    throw e;
  } finally {
    if (cdp) { try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* уже */ } cdp.close(); }
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }
  c?.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
  { const last = [...(c?.frames ?? [])].reverse().find((f) => f['type'] === 'event:profiles'); const api = Array.isArray(last?.['profiles']) ? (last['profiles'] as unknown[]).find((x) => (x as { name?: string }).name === 'api') : undefined; console.log('DBG запись api из event:profiles:', JSON.stringify(api)); }
  console.log('DBG кадры хаба уровню 2:', JSON.stringify((c?.frames ?? []).filter((f) => String(f['type']).startsWith('event:profiles') || String(f['type']).startsWith('event:usage') || String(f['type']).startsWith('event:profile.login')).map((f) => [f['type'], Array.isArray(f['profiles']) ? (f['profiles'] as unknown[]).map((x) => (x as { name: string; models?: unknown[] }).name + ':' + ((x as { models?: unknown[] }).models?.length ?? '-')) : f['state'] ?? f['profile']]).slice(-12)));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  await host.close();
  await sleep(500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
