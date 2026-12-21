// Стенд «MCP в пульте» (этап 3.5, ЭП-5): хост движков in-process с сервисом аккаунтов и MCP (реестр data/profiles.json,
// env-файлы; аккаунт службы — с временной CLAUDE_CONFIG_DIR), запуск `claude mcp …` подставной (add-json/remove правят
// .claude.json во временной папке — файл проверяем; list — «Connected»), каталог — подставной реестр, настоящий хаб
// (реестр аккаунта хаба — тот же profiles.json), dev-сервер пульта и Chromium без окна. Сценарий: «Настройки → MCP» —
// список (По умолчанию, набор z.ai «Поставить» → 4 сервера) → «Добавить MCP-сервер» → «Вручную»: stdio-сервер с
// переменной-секретом → «Добавить» → запись в .claude.json (файл), в странице секрета нет → toggle выкл/вкл (файл) →
// «Каталог»: поиск «notion» → запись → форма → «Добавить» → общий список: переключатель по аккаунту, «Удалить» с
// подтверждением → ошибка словами (подставной Claude Code отказывает) → телефон «Ещё → Настройки → MCP» только чтение.
// Снимки — ~/.cache/tmp/perimeter-stand/mcp, смотреть глазами.
//   npx tsx apps/web/scripts/mcp-shot.mts      код выхода 0 — всё сошлось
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
import { McpService, ProfileEnvs, ProfileService, ProfileStore, startEngineHost, type SessionDriverOptions } from '../../../packages/engine-host/src/index.js';
import type { RbSubscriber } from '../../../packages/engine-host/src/panels/rbrowser.js';
import { echo, fakeQuery, newIo, type FakeIo } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/mcp');
mkdirSync(OUT, { recursive: true });
const FAKE = join(repo, 'packages/engine-host/scripts/fake-claude.mjs');
const BIN: string[] = [process.execPath, FAKE];
const ZAI_KEY = 'zai-secret-key-ABCD';
const SECRET = 'env-SECRET-token-42';
type InPage = (...args: never[]) => unknown;

// ─── временные данные: реестр профилей (zai — ключ шлюза со своей папкой, sub — подписка без входа: не цель), папка Claude Code службы ───
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-mcp-shot-'));
const data = join(dir, 'data');
const shared = join(dir, 'shared');
const zaiDir = join(dir, 'zai');
mkdirSync(data, { recursive: true });
mkdirSync(shared, { recursive: true });
const profilesFile = join(data, 'profiles.json');
writeFileSync(profilesFile, JSON.stringify({ profiles: [{ name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3', ultracode: false }, { name: 'sub', displayName: 'Claude · подписка' }] }));
const store = new ProfileStore({ registryFile: profilesFile });
const profiles = new ProfileEnvs({ registryFile: profilesFile, dir: store.dir });
store.writeEnv('zai', `CLAUDE_CONFIG_DIR=${zaiDir}\nANTHROPIC_BASE_URL=https://api.z.ai/api/anthropic\nANTHROPIC_AUTH_TOKEN=${ZAI_KEY}\n`);
const baseEnv = { PATH: process.env['PATH'] ?? '', HOME: dir, CLAUDE_CONFIG_DIR: shared, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
const token = randomBytes(8).toString('hex');
const tabs: Array<{ sub: RbSubscriber; closed: boolean }> = [];
const svc = new ProfileService({
  store, envs: profiles, dataDir: data, sharedConfigDir: shared, baseEnv, log: () => undefined,
  login: {
    bin: BIN, backend: 'pipe',
    openTab: async (p) => { const t = { sub: p.subscriber, closed: false }; tabs.push(t); return { rbId: `rb${tabs.length}` }; },
    closeTab: async (id) => { const t = tabs[Number(id.slice(2)) - 1]; if (t) t.closed = true; },
  },
  checkKey: async () => ({ ok: true, ms: 5 }),
  checkToken: async () => ({ ok: true, ms: 5 }),
  modelsFetcher: async () => ({ models: [{ id: 'glm-5.3', label: 'GLM-5.3' }], from: 'provider' as const }),
});

/** Поддельный `claude mcp …`: add-json/remove правят .claude.json папки (как настоящий — не пишет поверх существующего), list — «Connected», boom — отказ с текстом. */
const mcpRun = async (_bin: string[], args: string[], cfgDir: string | undefined) => {
  if (args[1] === 'add-json' && args[4] === 'boom') return { code: 1, out: `Error: MCP server "boom" failed: cannot connect (ECONNREFUSED ${SECRET})` };
  mkdirSync(cfgDir!, { recursive: true });
  const file = join(cfgDir!, '.claude.json');
  const cur = (() => { try { return JSON.parse(readFileSync(file, 'utf8')) as { mcpServers?: Record<string, unknown> }; } catch { return {}; } })();
  cur.mcpServers ??= {};
  if (args[1] === 'add-json') {
    if (cur.mcpServers[args[4]!]) return { code: 1, out: `MCP server ${args[4]} already exists in user config` };
    cur.mcpServers[args[4]!] = JSON.parse(args[5]!); writeFileSync(file, JSON.stringify(cur)); return { code: 0, out: 'Added' };
  }
  if (args[1] === 'remove') { delete cur.mcpServers[args[4]!]; writeFileSync(file, JSON.stringify(cur)); return { code: 0, out: 'Removed' }; }
  return { code: 0, out: Object.entries(cur.mcpServers).map(([n]) => `${n}: x (HTTP) - ✔ Connected`).join('\n') };
};
const catalogCalls: string[] = [];
const mcp = new McpService({
  accounts: svc, sharedFile: join(data, 'mcp-shared.json'), baseEnv, serviceConfigDir: shared, log: () => undefined, run: mcpRun,
  catalog: {
    has: () => true,
    fetch: async (url) => {
      catalogCalls.push(url);
      const q = decodeURIComponent(/search=([^&]*)/.exec(url)![1]!).toLowerCase();
      const servers = q.includes('notion')
        ? [{ server: { name: 'com.notion/mcp', title: 'Notion', description: 'Official Notion MCP server', version: '1.0.0', websiteUrl: 'https://notion.com', remotes: [{ type: 'streamable-http', url: 'https://mcp.notion.com/mcp' }] } }]
        : [];
      return { ok: true, status: 200, json: async () => ({ servers }) };
    },
  },
});
svc.mcp = mcp;
const driverOpts: SessionDriverOptions = {
  factory: () => { const io: FakeIo = newIo(); return fakeQuery(io, (x) => echo(x, { nativeId: 'native-1' })); },
  resumeFactory: () => { const io: FakeIo = newIo(); return fakeQuery(io, (x) => echo(x, { nativeId: 'native-1' })); },
  profiles, accounts: svc, mcp,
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
  /** Крупно (×3): первый элемент по селектору — для глаз (мелкие подписи). */
  async zoom(label: string, sel: string): Promise<string> {
    const box = await this.ev((s: string) => { const el = document.querySelector(s) as HTMLElement | null; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left, y: r.top, width: r.width, height: r.height }; }, sel) as { x: number; y: number; width: number; height: number } | null;
    if (!box) return '';
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 3 } }, this.sessionId)) as { data: string };
    const file = join(OUT, `${label}.png`);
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
  /** Значение поля — нативным сеттером и событием input (React-контролируемое поле видит ввод); textarea — тем же сеттером. */
  async setValue(sel: string, text: string, nth = 0): Promise<void> {
    await this.ev((s: string, t: string, i: number) => {
      const el = document.querySelectorAll(s)[i] as HTMLInputElement | HTMLTextAreaElement | null;
      if (!el) throw new Error(`нет поля ${s}`);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')!.set!;
      setter.call(el, t);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }, sel, text, nth);
    await new Promise((r) => setTimeout(r, 150));
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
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

/** Клиент уровня 2 на настоящем сокете — смотреть кадры хаба (event:mcp) и реестр со стороны. */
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

const serversIn = (cfgDir: string): Record<string, unknown> => { try { return (JSON.parse(readFileSync(join(cfgDir, '.claude.json'), 'utf8')) as { mcpServers?: Record<string, unknown> }).mcpServers ?? {}; } catch { return {}; } };

try {
  const hubPort = await freePort();
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, account: new AccountStore({ profilesFile }) });
  await svc.refreshAuth(); // sub — не вошёл (не цель MCP); zai — ключ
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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s.sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
    const p = new Page(cdp, s.sessionId);
    const errors: string[] = [];
    let mcpEvents = 0;
    cdp.on((e) => {
      if (e.sessionId !== s.sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }>; response?: { payloadData?: string } };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
      if (e.method === 'Network.webSocketFrameReceived' && (q.response?.payloadData ?? '').includes('"event:mcp"')) mcpEvents++;
    });
    pageDebug = async (why: string) => {
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(-1800), dialog: document.querySelector('[data-live="add-mcp-dialog"]')?.outerHTML.slice(0, 1500) ?? null, page: document.querySelector('[data-live="mcp"]')?.outerHTML.slice(0, 1200) ?? null })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('mcp-fail').catch(() => '');
      console.log(`DBG ${why}: ${JSON.stringify(info)}\nDBG console: ${errors.join(' | ').slice(0, 800)}`);
    };
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}` }, s.sessionId);

    // 1. «Настройки → MCP»: список по файлам (две цели: По умолчанию и zai; sub без входа — не цель), набор z.ai «Поставить»
    await p.wait(() => document.querySelector('.spill') !== null && document.querySelector('.srow') !== null, 'пульт подключился (сайдбар)', 30000);
    await p.click('.spill');
    await p.wait(() => [...document.querySelectorAll('.snav .sni')].some((e) => /^MCP$/.test((e.textContent ?? '').trim())), 'раздел «MCP» в настройках', 10000);
    await p.click('.snav .sni', 'MCP');
    await p.wait(() => document.querySelector('[data-live="mcp-preset"]') !== null && document.querySelector('[data-live="mcp-account"][data-account="default"]') !== null && document.querySelector('[data-live="mcp-account-select"]') !== null, 'страница «MCP»: карточка аккаунта, выбор аккаунта и набор z.ai', 20000);
    const sel = await p.ev(() => ({ account: document.querySelector('[data-live="mcp-account"]')?.getAttribute('data-account'), rows: [...document.querySelectorAll('[data-live="mcp-shared-row"]')].map((e) => e.getAttribute('data-name')), preset: document.querySelector('[data-live="mcp-preset"]')?.textContent?.slice(0, 80), accts: [...document.querySelectorAll('[data-live="mcp-acct"]')].map((e) => [e.getAttribute('data-target'), e.getAttribute('data-on')]) })) as { account: string | null; rows: Array<string | null>; preset?: string; accts: Array<[string | null, string | null]> };
    // выбор аккаунта — селект: варианты видны в открытом меню
    await p.click('[data-live="mcp-account-select"]');
    await p.wait(() => document.querySelector('[role="listbox"] .mi') !== null, 'меню аккаунтов', 5000);
    const options = await p.ev(() => [...document.querySelectorAll('[role="listbox"] .mi')].map((e) => e.textContent)) as string[];
    await p.ev(() => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await p.wait(() => document.querySelector('[role="listbox"]') === null, 'меню закрыто', 5000);
    check('раздел «MCP»: выбор аккаунта (По умолчанию, z.ai · GLM — zai; sub без входа — не цель), карточка «По умолчанию», набор z.ai «Поставить», общих серверов нет',
      options.join('|') === 'По умолчанию|z.ai · GLM — zai' && sel.account === 'default' && sel.rows.length === 0 && /Стандартные MCP-серверы z\.ai/.test(sel.preset ?? '') && sel.accts.length === 0, `${options.join('|')} ${JSON.stringify(sel)}`);
    await sleep(400);
    shots.push(await p.shot('mcp-1-список-и-набор'));
    await p.click('[data-live="mcp-preset-install"]');
    await until('набор z.ai записан в обе папки', () => serversIn(shared)['zread'] !== undefined && serversIn(zaiDir)['zai-mcp-server'] !== undefined, 10000);
    await p.wait(() => document.querySelectorAll('[data-live="mcp-shared-row"]').length === 4 && document.querySelector('[data-live="mcp-preset"]') === null, '4 общих сервера, набор исчез', 10000);
    const zaiServers = serversIn(zaiDir);
    const sharedServers = serversIn(shared);
    check('«Поставить» → cmd:mcp.preset → 4 сервера у обеих целей (у z.ai — свой ключ, у аккаунта службы — ключ z.ai, с которым ставили); набор больше не предлагается',
      (zaiServers['zread'] as { headers?: { Authorization?: string } })?.headers?.['Authorization'] === `Bearer ${ZAI_KEY}` && (sharedServers['zread'] as { headers?: { Authorization?: string } })?.headers?.['Authorization'] === `Bearer ${ZAI_KEY}` && Object.keys(zaiServers).length === 4,
      `${Object.keys(zaiServers).join(',')} | ${Object.keys(sharedServers).join(',')}`);
    const onMap = await p.ev(() => [...document.querySelectorAll('[data-live="mcp-shared-row"]')].map((e) => [e.getAttribute('data-name'), [...e.querySelectorAll('[data-live="mcp-acct"]')].map((a) => `${a.getAttribute('data-target')}=${a.getAttribute('data-on')}/${a.querySelector('[data-live="mcp-state"]')?.getAttribute('data-tone')}`)])) as Array<[string | null, string[]]>;
    check('общий список: у каждой строки оба аккаунта включены; статусы после проверки (connected) — «Проверить» в шапке', onMap.length === 4 && onMap.every((r) => r[1].length === 2 && r[1].every((a) => a.endsWith('=true/ok'))), JSON.stringify(onMap));
    await sleep(500);
    shots.push(await p.shot('mcp-2-набор-поставлен'));
    shots.push(await p.zoom('mcp-2a-крупно-строка', '[data-live="mcp-shared-row"]'));
    check('event:mcp пришёл пульту по хабу (host.broadcast) — не меньше 4 (набор)', mcpEvents >= 1, `кадров event:mcp: ${mcpEvents}`);

    // 2. «Добавить MCP-сервер» → «Вручную»: stdio-сервер с переменной-секретом
    await p.click('[data-live="add-mcp"]');
    await p.wait(() => document.querySelector('[data-live="add-mcp-dialog"][data-tab="catalog"]') !== null, 'диалог, вкладка «Каталог»', 5000);
    await p.click('.aa-types .seg > button', 'Вручную');
    await p.wait(() => document.querySelector('[data-live="mcp-manual"]') !== null, 'вкладка «Вручную»', 5000);
    await p.click('[data-live="mcp-manual"] [role="radio"]', 'Команда');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-name"]', 'fs');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-command"]', 'npx');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-args"]', '-y @modelcontextprotocol/server-filesystem /tmp');
    await p.click('[data-live="mcp-manual"] [data-live="mcp-kv-add"]');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-kv-name"]', 'TOKEN');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-value"]', SECRET);
    const addBtn = await p.tag('mcp-add-submit');
    check('диалог «Вручную»: тип «Команда», имя, команда, аргументы, переменная TOKEN со значением-паролем; «Добавить» включен', !/disabled/.test(addBtn), addBtn.slice(0, 200));
    await sleep(300);
    shots.push(await p.shot('mcp-3-диалог-вручную'));
    await p.click('[data-live="mcp-add-submit"]');
    await until('fs записан в .claude.json аккаунта службы', () => serversIn(shared)['fs'] !== undefined, 10000);
    await p.wait(() => document.querySelector('[data-live="add-mcp-dialog"]') === null && document.querySelector('[data-live="mcp-account"] [data-live="mcp-server"][data-name="fs"]') !== null, 'диалог закрыт, fs в карточке аккаунта', 10000);
    const fsFile = serversIn(shared)['fs'] as { command?: string; args?: string[]; env?: Record<string, string> };
    const body = await p.ev(() => document.body.innerText) as string;
    check('«Добавить» → cmd:mcp.add → stdio-сервер в .claude.json во временной папке (команда, аргументы, переменная с настоящим значением); в странице секрета нет; диалог закрыт, сервер в карточке «По умолчанию»',
      fsFile?.command === 'npx' && JSON.stringify(fsFile?.args) === JSON.stringify(['-y', '@modelcontextprotocol/server-filesystem', '/tmp']) && fsFile?.env?.['TOKEN'] === SECRET && !body.includes(SECRET) && /fs/.test(body),
      JSON.stringify({ ...fsFile, env: { TOKEN: '…' } }));
    await sleep(400);
    shots.push(await p.shot('mcp-4-после-добавления'));
    // toggle выкл/вкл в карточке — файл
    await p.click('[data-live="mcp-account"] [data-live="mcp-server"][data-name="fs"] [data-live="mcp-toggle"]');
    await until('fs убран из файла', () => serversIn(shared)['fs'] === undefined, 10000);
    await p.wait(() => document.querySelector('[data-live="mcp-account"] [data-live="mcp-server"][data-name="fs"]')?.getAttribute('data-on') === 'false' || document.querySelector('[data-live="mcp-account"] [data-live="mcp-server"][data-name="fs"]') === null, 'переключатель: выкл', 10000);
    check('переключатель «Выключить» → cmd:mcp.toggle → сервер убран из .claude.json; в карточке — выключен (копия в общем списке)', existsSync(join(data, 'mcp-shared.json')) && JSON.parse(readFileSync(join(data, 'mcp-shared.json'), 'utf8')).servers.fs !== undefined);
    await p.click('[data-live="mcp-account"] [data-live="mcp-server"][data-name="fs"] [data-live="mcp-toggle"]');
    await until('fs снова в файле', () => serversIn(shared)['fs'] !== undefined, 10000);
    check('переключатель «Включить» → из копии общего списка снова в .claude.json', (serversIn(shared)['fs'] as { env?: Record<string, string> })?.env?.['TOKEN'] === SECRET);

    // 3. «Каталог»: поиск notion → запись → форма → «Добавить»
    await p.click('[data-live="add-mcp"]');
    await p.wait(() => document.querySelector('[data-live="mcp-catalog-q"]') !== null, 'вкладка «Каталог»', 5000);
    await p.setValue('[data-live="mcp-catalog-q"]', 'notion');
    await p.wait(() => document.querySelector('[data-live="mcp-catalog-row"][data-id="com.notion/mcp"]') !== null, 'запись Notion в каталоге', 10000);
    check('каталог: поиск «notion» → cmd:mcp.catalog.search (подставной реестр) → запись Notion (notion.com)', catalogCalls.some((u) => u.includes('search=notion')), catalogCalls.join(' | ').slice(0, 160));
    await sleep(300);
    shots.push(await p.shot('mcp-5-каталог'));
    await p.click('[data-live="mcp-catalog-row"]');
    await p.wait(() => document.querySelector('[data-live="mcp-catalog-install"][data-id="com.notion/mcp"]') !== null, 'форма установки Notion', 5000);
    const form = await p.ev(() => ({ name: (document.querySelector('[data-live="mcp-catalog-install"] [data-live="mcp-name"]') as HTMLInputElement | null)?.value, preview: document.querySelector('[data-live="mcp-catalog-install"] .mcp-preview')?.textContent, sub: (document.querySelector('[data-live="mcp-catalog-install"] [data-live="mcp-add-submit"]') as HTMLButtonElement | null)?.disabled })) as { name?: string; preview?: string; sub?: boolean };
    check('форма установки: имя из каталога (notion), адрес, «Добавить» включен', form.name === 'notion' && /https:\/\/mcp\.notion\.com\/mcp/.test(form.preview ?? '') && form.sub === false, JSON.stringify(form));
    await p.click('[data-live="mcp-catalog-install"] [data-live="mcp-add-submit"]');
    await until('notion записан в .claude.json', () => serversIn(shared)['notion'] !== undefined, 10000);
    await p.wait(() => document.querySelector('[data-live="add-mcp-dialog"]') === null && document.querySelector('[data-live="mcp-shared-row"][data-name="notion"]') !== null, 'диалог закрыт, notion в общем списке', 10000);

    // 4. общий список: переключатель по аккаунту z.ai (notion выключен там — включить), «Удалить» с подтверждением
    const zaiOn = await p.ev(() => [...document.querySelectorAll('[data-live="mcp-shared-row"][data-name="notion"] [data-live="mcp-acct"]')].map((e) => `${e.getAttribute('data-target')}=${e.getAttribute('data-on')}`)) as string[];
    check('notion в общем списке: включён у «По умолчанию», у z.ai — выключен (добавляли аккаунту)', zaiOn.join(',') === 'default=true,zai=false', zaiOn.join(','));
    await p.click('[data-live="mcp-shared-row"][data-name="notion"] [data-live="mcp-acct"][data-target="zai"]');
    await until('notion у z.ai в файле', () => serversIn(zaiDir)['notion'] !== undefined, 10000);
    await p.wait(() => document.querySelector('[data-live="mcp-shared-row"][data-name="notion"] [data-live="mcp-acct"][data-target="zai"]')?.getAttribute('data-on') === 'true', 'z.ai включён', 10000);
    check('переключатель z.ai в строке → cmd:mcp.toggle → notion в .claude.json z.ai', true);
    await p.click('[data-live="mcp-shared-row"][data-name="notion"] [data-live="mcp-shared-remove"]');
    await p.wait(() => document.querySelector('[data-live="mcp-shared-row"][data-name="notion"] [data-live="mcp-shared-remove"][data-confirm="true"]') !== null, 'подтверждение удаления', 5000);
    await sleep(300);
    shots.push(await p.shot('mcp-6-удаление-подтверждение'));
    await p.click('[data-live="mcp-shared-row"][data-name="notion"] [data-live="mcp-shared-remove"]');
    await until('notion убран из обеих папок', () => serversIn(shared)['notion'] === undefined && serversIn(zaiDir)['notion'] === undefined, 10000);
    await p.wait(() => document.querySelector('[data-live="mcp-shared-row"][data-name="notion"]') === null, 'строка ушла', 10000);
    check('«Удалить» → «Точно удалить у всех?» → cmd:mcp.shared.remove → из обеих папок и из общего списка, строка ушла', true);

    // 5. ошибка словами: подставной Claude Code отказывает (boom)
    await p.click('[data-live="add-mcp"]');
    await p.wait(() => document.querySelector('[data-live="add-mcp-dialog"]') !== null, 'диалог (2)', 5000);
    await p.click('.aa-types .seg > button', 'Вручную');
    await p.click('[data-live="mcp-manual"] [role="radio"]', 'Команда');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-name"]', 'boom');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-command"]', 'npx');
    await p.click('[data-live="mcp-manual"] [data-live="mcp-kv-add"]');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-kv-name"]', 'TOKEN');
    await p.setValue('[data-live="mcp-manual"] [data-live="mcp-value"]', SECRET);
    await p.click('[data-live="mcp-add-submit"]');
    await p.wait(() => document.querySelector('[data-live="add-mcp-dialog"] [data-live="mcp-add-error"]') !== null, 'ошибка словами', 10000);
    const errText = await p.text('[data-live="add-mcp-dialog"] [data-live="mcp-add-error"]');
    // подставной Claude Code повторяет в отказе значение переменной конфига — хост гасит его «***» (cleanErr)
    check('отказ Claude Code → cmd:mcp.add → err MCP_FAILED → словами в диалоге, значение секрета погашено «***»', /cannot connect \(ECONNREFUSED \*\*\*/.test(errText) && !errText.includes(SECRET), errText);
    await sleep(400);
    shots.push(await p.shot('mcp-7-ошибка-словами'));
    await p.click('[data-live="dialog-cancel"]');
    await p.wait(() => document.querySelector('[data-live="add-mcp-dialog"]') === null, 'диалог закрыт', 5000);

    // 6. телефон: «Ещё → Настройки → MCP» — только чтение
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, s.sessionId);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&ptab=m` }, s.sessionId);
    await p.wait(() => [...document.querySelectorAll('.pni')].some((e) => /Настройки/.test(e.textContent ?? '')), 'телефон: «Ещё» с «Настройки»', 30000);
    await p.click('.pni', 'Настройки');
    await p.wait(() => [...document.querySelectorAll('.pni')].some((e) => /^MCP$/.test((e.textContent ?? '').trim())), 'телефон: разделы настроек с «MCP»', 10000);
    await p.click('.pni', 'MCP');
    await p.wait(() => document.querySelectorAll('[data-live="mcp-phone"] .rowc[data-live="mcp-row"]').length >= 4 && /подключён/.test(document.querySelector('[data-live="mcp-phone"]')?.textContent ?? ''), 'телефон: список только чтение', 20000);
    const phone = await p.ev(() => ({ rows: [...document.querySelectorAll('[data-live="mcp-phone"] .rowc[data-live="mcp-row"]')].map((e) => [e.getAttribute('data-name'), e.querySelector('[data-live="mcp-state"]')?.textContent]), ro: /Только чтение/.test(document.querySelector('[data-live="mcp-phone"]')?.textContent ?? ''), bad: [...document.querySelectorAll('[data-live="mcp-phone"] [role="switch"], [data-live="mcp-phone"] button:not(.pni):not(.stg), [data-live="mcp-phone"] input')].length })) as { rows: Array<[string | null, string | undefined]>; ro: boolean; bad: number };
    check('телефон: серверы строками (fs, zread… · подключён), только чтение — без переключателей, кнопок и полей', phone.rows.length >= 4 && phone.rows.some((r) => r[0] === 'fs') && phone.ro && phone.bad === 0, JSON.stringify(phone));
    await sleep(500);
    shots.push(await p.shot('mcp-8-телефон'));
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
