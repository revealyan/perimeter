// Стенд «делегирование в пульте» (этап 3.5, ЭП-2): настоящий хаб, хост с подставной фабрикой (генератор сообщений
// SDK) и git-репозиторием (воркер — в своём worktree), dev-сервер пульта и Chromium без окна. Родитель «вызывает»
// инструмент по-настоящему: его сценарий на реплику «делегируй …» отдаёт tool_use mcp__perimeter__delegate_to_agent
// и зовёт обработчик драйвера (delegateToolOf — тот же, что получила бы фабрика Claude Code в LaunchExtras.mcpServers)
// → воркер заведён (session.created с parentSessionId/agentOf), tool_result «запущен» в ленту; воркер (свой сценарий)
// отвечает → итог родителю внутренней репликой (со сводкой правок — файл, записанный в worktree).
// Сценарий: сайдбар — воркер вложенной строкой с бейджем аккаунта, карточка «идёт» с «Открыть ленту» и «Стоп» →
// итог: карточка «ответил», «Итог воркера» свёрнут (Normal) → разворот → Verbose → «Открыть ленту» (лента воркера,
// шапка «воркер · родитель») → воркер с вопросом разрешения — «Ждут тебя» с «сабагент · родитель», его карточка →
// долгий воркер — «Стоп» (cmd:interrupt) → «остановлен» → «Настройки → Субагенты» (чтение, выбор аккаунта и режима →
// delegate.json, чекбоксы профилей только чтением) → телефон (список и лента). Снимки — ~/.cache/tmp/perimeter-stand/delegate,
// смотреть глазами.
//   npx tsx apps/web/scripts/delegate-shot.mts      код выхода 0 — всё сошлось
import { spawn, type ChildProcess, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/engine-host/src/panels/rbrowser.js';
import { AccountStore, startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { DelegatePrefsStore, ProfileEnvs, startEngineHost, type SessionDriver, type SessionDriverOptions, type SessionSeed } from '../../../packages/engine-host/src/index.js';
import { fakeQuery, newIo, sleep, userText, type FakeIo } from '../../../packages/engine-host/src/testkit.js';
import type { SdkMsg } from '../../../packages/engine/src/session/types.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/delegate');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown;

/* ─── подставной движок: сообщения SDK, как их даёт настоящий Claude Code ─── */
const msg = (): string => `m-${randomBytes(4).toString('hex')}`;
const t = (text: string): SdkMsg => ({ type: 'assistant', message: { id: msg(), content: [{ type: 'text', text }] } }) as unknown as SdkMsg;
const call = (id: string, name: string, input: unknown): SdkMsg => ({ type: 'assistant', message: { id: msg(), content: [{ type: 'tool_use', id, name, input }] } }) as unknown as SdkMsg;
/** tool_result: content — как в SDK (у MCP — CallToolResult); tool_use_result — структурированный результат (его читает проектор). */
const done = (toolUseId: string, structured: unknown, content: unknown = [{ type: 'text', text: JSON.stringify(structured) }]): SdkMsg =>
  ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content }] }, tool_use_result: structured }) as unknown as SdkMsg;
const initMsg = (): SdkMsg => ({ type: 'system', subtype: 'init', tools: ['Bash', 'Read', 'Edit'], mcp_servers: [], model: 'claude-fake', permissionMode: 'default' }) as unknown as SdkMsg;
const result = (text: string, turns = 1): SdkMsg => ({ type: 'result', subtype: 'success', result: text, num_turns: turns, duration_ms: 1200, total_cost_usd: 0.04 } as unknown as SdkMsg);
const DELEGATE = 'mcp__perimeter__delegate_to_agent';

/** Пауза с уважением остановки: Esc (interrupted) или закрытие — сценарий заканчивает. */
class Stopped extends Error {}
async function pause(io: FakeIo, ms: number): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    if (io.closed || io.interrupted > 0) throw new Stopped();
    if (Date.now() >= end) return;
    await sleep(Math.min(20, end - Date.now()));
  }
}

interface Made { seed: SessionSeed; io: FakeIo; /** сколько раз сценарий остановили (Esc) */ stopped: number }
const made: Made[] = [];
let driver: SessionDriver | null = null;

/** Родитель: на «делегируй <задача>» — вызов инструмента делегирования (тот же обработчик, что у фабрики Claude Code), затем свой ответ. */
async function* parentScript(io: FakeIo, seed: SessionSeed): AsyncGenerator<SdkMsg> {
  let n = 0;
  let inited = false;
  for (;;) {
    while (io.received.length <= n) { if (io.closed) return; await sleep(5); }
    const text = userText(io.received[n]!);
    n++;
    if (!inited) { inited = true; yield initMsg(); }
    // итог воркера приходит родителю репликой internal (как в бете: в очередь хода) — настоящий Claude прочтёт его на следующем шаге; здесь — тихо
    if (/^\[воркер «/.test(text)) { yield result('итог воркера принят', 1); continue; }
    const m = /^делегируй\s+([\s\S]+)$/.exec(text);
    if (m) {
      const args = { name: /долг/.test(m[1]!) ? 'долгий' : /спроси/.test(m[1]!) ? 'правка' : 'обзор', account: 'zai', prompt: m[1]! };
      const c = call(`tu-${msg()}`, DELEGATE, args);
      const cId = (c as { message: { content: Array<{ id: string }> } }).message.content[0]!.id;
      yield c;
      await pause(io, 150);
      // обработчик инструмента напрямую — как его вызвал бы Claude Code (политику always_ask пропускаем: карточку на запуск проверяет ЭП-1)
      const res = await driver!.delegateToolOf(seed.id)!.handler(args, {});
      yield done(cId, res, res.content);
      yield t('Воркер запущен — продолжаю свою работу, итог придёт отдельной записью.');
      yield result('запустил воркера', 2);
      continue;
    }
    yield t(`Ответ на «${text}».`);
    yield result(text);
  }
}

/** Воркер: «спроси» — спрашивает разрешения через хук движка (карточка в его ленте); «долг» — работает минуту; иначе пишет файл в свою ветку и отвечает. */
async function* workerScript(io: FakeIo, seed: SessionSeed): AsyncGenerator<SdkMsg> {
  let n = 0;
  for (;;) {
    while (io.received.length <= n) { if (io.closed) return; await sleep(5); }
    const text = userText(io.received[n]!);
    n++;
    yield initMsg();
    try {
      if (/спроси/.test(text)) {
        const r = await io.hooks!.canUseTool('Edit', { file_path: join(seed.cwd ?? '', 'notes.txt'), old_string: 'до', new_string: 'после' });
        if (r.behavior !== 'allow') { yield result('отказ'); continue; }
      }
      if (/долг/.test(text)) { await pause(io, 60_000); }
      else {
        const ls = `tu-${msg()}`;
        yield call(ls, 'Bash', { command: 'ls -la', description: 'Смотрю папку' });
        await pause(io, 120);
        yield done(ls, { stdout: 'README.md\nsrc\n', stderr: '', interrupted: false }, [{ type: 'text', text: 'README.md\nsrc\n' }]);
        if (seed.cwd) writeFileSync(join(seed.cwd, 'from-worker.txt'), `${text}\n`);
        await pause(io, 2500);
      }
      yield t(`Обзор готов: ${text}. Два замечания, правка — в файле \`from-worker.txt\` в моей ветке.`);
      yield result('готово', 3);
    } catch (e) {
      if (!(e instanceof Stopped)) throw e;
      io.interrupted = Math.max(0, io.interrupted - 1);
      const m = made.find((x) => x.io === io);
      if (m) m.stopped++;
      yield { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'interrupted by user', num_turns: 1, duration_ms: 10 } as unknown as SdkMsg;
    }
  }
}

// ─── временные данные: папка без git, git-репозиторий (worktree воркеров), profiles.json, delegate.json ───
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-delegate-shot-'));
const plain = join(dir, 'plain');
const repoDir = join(dir, 'repo');
mkdirSync(plain, { recursive: true });
mkdirSync(repoDir, { recursive: true });
const gitIn = (...args: string[]): string => execFileSync('git', args, { cwd: repoDir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();
gitIn('init', '-q', '-b', 'main');
writeFileSync(join(repoDir, 'README.md'), '# demo\n');
gitIn('add', 'README.md');
gitIn('commit', '-q', '-m', 'init');
mkdirSync(join(repoDir, 'src'));
writeFileSync(join(repoDir, 'src', 'app.ts'), 'export const a = 1;\n');
const profilesFile = join(dir, 'data', 'profiles.json');
const prefsFile = join(dir, 'data', 'delegate.json');
mkdirSync(join(dir, 'data'), { recursive: true });
writeFileSync(profilesFile, JSON.stringify({ profiles: [{ name: 'yan' }, { name: 'zai', displayName: 'z.ai · GLM', model: 'glm-5.3[1m]' }, { name: 'kodex', displayName: 'Codex · рабочий', delegate: false }] }));
writeFileSync(prefsFile, JSON.stringify({ account: null, mode: null }));
const token = randomBytes(8).toString('hex');
const driverOpts: SessionDriverOptions = {
  factory: (seed) => {
    const io = newIo();
    const m: Made = { seed: { ...seed }, io, stopped: 0 };
    made.push(m);
    return fakeQuery(io, (x) => (seed.parentSessionId !== undefined ? workerScript(x, seed) : parentScript(x, seed)));
  },
  resumeFactory: (seed) => fakeQuery(newIo(), (x) => (seed.parentSessionId !== undefined ? workerScript(x, seed) : parentScript(x, seed))),
  profiles: new ProfileEnvs({ registryFile: profilesFile, dir: join(dir, 'data', 'profiles') }),
  delegate: { prefs: new DelegatePrefsStore(prefsFile), env: {}, version: '0.0.0-test' },
};
const { host, url, driver: drv } = await startEngineHost({ port: 0, token, driver: driverOpts });
driver = drv;
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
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
  /** Печать в сфокусированное поле и «Отправить» (Enter в композере — перенос строки); поле проверяется — до трёх попыток. */
  async send(text: string): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await this.click('textarea.ctext');
      await this.cdp.send('Input.insertText', { text }, this.sessionId);
      await new Promise((r) => setTimeout(r, 300));
      const ok = await this.ev((t: string) => (document.querySelector('textarea.ctext') as HTMLTextAreaElement | null)?.value === t && (document.querySelector('[aria-label="Отправить"]') as HTMLButtonElement | null)?.disabled === false, text);
      if (ok) break;
      await this.ev(() => { const el = document.querySelector('textarea.ctext') as HTMLTextAreaElement | null; if (el) { el.focus(); el.select(); } });
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 }, this.sessionId);
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, nativeVirtualKeyCode: 8 }, this.sessionId);
    }
    await this.click('[aria-label="Отправить"]');
    await this.wait(() => (document.querySelector('textarea.ctext') as HTMLTextAreaElement | null)?.value === '', 'реплика ушла (поле пусто)', 5000);
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
  /** Клик по элементу внутри строки настроек (`.set`), найденной по заголовку (`<b>`). */
  async clickRow(title: string, sel: string, text?: string): Promise<void> {
    const key = await this.ev((t: string, q: string) => { const rows = [...document.querySelectorAll('.set')]; const i = rows.findIndex((r) => r.querySelector('b')?.textContent === t && r.querySelector(q) !== null); if (i < 0) return null; rows[i]!.setAttribute('data-shot-row', t); return `${i}`; }, title, sel);
    if (key === null) throw new Error(`нет строки «${title}» с ${sel}`);
    await this.click(`.set[data-shot-row="${title}"] ${sel}`, text);
    await this.ev(() => { for (const r of document.querySelectorAll('[data-shot-row]')) r.removeAttribute('data-shot-row'); });
  }
}

const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};
const workers = (): Made[] => made.filter((m) => m.seed.parentSessionId !== undefined);

async function until(what: string, test: () => boolean | Promise<boolean>, ms = 30000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 100)); }
}

/** Клиент уровня 2 на настоящем сокете — смотреть на хаб со стороны. */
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
  // реестр аккаунта хаба — тот же profiles.json, что у хоста (как в установке): ack на hello несёт профили с displayName
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true, account: new AccountStore({ profilesFile }) });
  // клиент уровня 2: завести родителя в git-репозитории (воркеры получат worktree)
  const c = await Client.open(hub.server.url.replace(/^http/, 'ws'));
  await c.hello();
  const parent = await c.cmd({ type: 'cmd:session.new', name: 'Разбор ленты', cwd: repoDir, permissionMode: 'default' });
  const sid = String((dataOf(parent)['sessionId']) ?? '');
  check('родитель заведён в git-репозитории (cmd:session.new → sessionId)', sid !== '', JSON.stringify(parent).slice(0, 120));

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
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, s.sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
    const p = new Page(cdp, s.sessionId);
    const errors: string[] = [];
    cdp.on((e) => {
      if (e.sessionId !== s.sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });
    pageDebug = async (why: string) => {
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(-1200), card: document.querySelector('[data-live="delegate"]')?.outerHTML.slice(0, 1200) ?? null, sidebar: [...document.querySelectorAll('.plist .srow')].map((e) => e.className + ' | ' + (e.textContent ?? '')).join('\n') })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('delegate-fail').catch(() => '');
      console.log(`DBG ${why}: ${JSON.stringify(info)}\nDBG console: ${errors.join(' | ').slice(0, 800)}`);
    };
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=session&id=${sid}` }, s.sessionId);
    await p.wait(() => document.querySelectorAll('textarea').length > 0 && !!document.querySelector('.mhead'), 'пульт смонтирован, сессия родителя открыта', 60000);
    await p.wait(() => /на связи/.test(document.querySelector('[data-live="server"]')?.textContent ?? '') || document.querySelectorAll('.plist .srow').length > 0, 'хаб на связи, список получен', 30000);
    await p.ev(async () => { await document.fonts.ready; });

    // 1. реплика «делегируй …» → вызов инструмента (обработчик драйвера) → воркер заведён, карточка «идёт»
    await p.send('делегируй сделай обзор кода и запиши заметку');
    await sleep(1500);
    await until('воркер заведён (фабрика воркера)', () => workers().length === 1, 20000);
    await p.wait(() => document.querySelector('[data-live="delegate"]') !== null, 'карточка делегирования в ленте', 15000);
    await p.wait(() => document.querySelector('[data-live="delegate"][data-phase="running"]') !== null, 'карточка: воркер идёт', 15000);
    await p.wait(() => document.querySelector('.srow.sub[data-live="worker"]') !== null, 'сайдбар: вложенная строка воркера', 15000);
    const w1 = workers()[0]!.seed;
    check('воркер под аккаунтом zai, в своём worktree (ветка perimeter/w-…), родитель — сессия из пульта', w1.profile === 'zai' && w1.parentSessionId === sid && w1.editable === true && (w1.cwd ?? '').startsWith(join(repoDir, '.perimeter', 'wt') + '/') && /\/[0-9a-f]{8}$/.test(w1.cwd ?? ''), JSON.stringify({ profile: w1.profile, parent: w1.parentSessionId === sid, editable: w1.editable, wt: (w1.cwd ?? '').startsWith(join(repoDir, '.perimeter', 'wt') + '/'), cwd: w1.cwd, repoDir }));
    const side1 = await p.ev(() => ({ rows: [...document.querySelectorAll('.plist .srow')].map((e) => ({ cls: e.className, of: e.getAttribute('data-worker-of'), badge: e.querySelector('[data-live="worker-account"]')?.textContent ?? null, text: e.textContent })), n: document.querySelector('.proj .n')?.textContent ?? null }));
    check('сайдбар: воркер — вложенной строкой под родителем (data-worker-of), бейдж аккаунта «z.ai · GLM», счётчик группы без воркера (1)', side1.rows.length === 2 && side1.rows[1]?.cls.includes('sub') && side1.rows[1]?.of === sid && side1.rows[1]?.badge === 'z.ai · GLM' && side1.n === '1', JSON.stringify(side1));
    const card1 = await p.ev(() => ({ phase: document.querySelector('[data-live="delegate"]')?.getAttribute('data-phase'), text: document.querySelector('[data-live="delegate"] .dh')?.textContent, open: document.querySelector('[data-live="delegate-open"]')?.textContent ?? null, stop: document.querySelector('[data-live="delegate-stop"]')?.textContent ?? null, body: document.querySelector('[data-live="delegate-body"]') !== null }));
    check('карточка (Normal): «Воркер «обзор» · z.ai · GLM · задача · идёт», «Открыть ленту» и «Стоп», свёрнута', card1.phase === 'running' && /Воркер «обзор»/.test(card1.text ?? '') && /z\.ai · GLM/.test(card1.text ?? '') && /сделай обзор кода/.test(card1.text ?? '') && card1.open === 'Открыть ленту' && card1.stop === 'Стоп' && !card1.body, JSON.stringify(card1));
    await sleep(300);
    shots.push(await p.shot('delegate-1-воркер-идёт-сайдбар-и-карточка'));

    // 2. воркер ответил → карточка «ответил», «Итог воркера» свёрнут (Normal)
    await until('итог воркера — внутренней репликой родителю', async () => ((await c.cmd({ type: 'cmd:snapshot.get', sessionId: sid }))['data'] as { items?: Array<{ kind: string; data?: { internal?: boolean; text?: string } }> }).items?.some((i) => i.kind === 'user' && i.data?.internal === true) === true, 30000);
    await p.wait(() => document.querySelector('[data-live="worker-result"]') !== null, '«Итог воркера» в ленте', 15000);
    await p.wait(() => document.querySelector('[data-live="delegate"][data-phase="answered"]') !== null, 'карточка: ответил', 15000);
    const card2 = await p.ev(() => ({ phase: document.querySelector('[data-live="delegate"]')?.getAttribute('data-phase'), stop: document.querySelector('[data-live="delegate-stop"]') !== null, open: document.querySelector('[data-live="delegate-open"]')?.textContent ?? null, res: document.querySelector('[data-live="worker-result"] .lbl')?.textContent ?? null, body: document.querySelector('[data-live="worker-result-body"]') !== null, feed: document.querySelector('.feed')?.textContent ?? '' }));
    check('итог пришёл: карточка «ответил» без «Стоп»; «Итог воркера «обзор» · z.ai · GLM — zai · … · ходов 3» свёрнут; текста итога и правок не видно; внутренняя реплика — не реплика человека', card2.phase === 'answered' && !card2.stop && card2.open === 'Открыть ленту' && /Итог воркера «обзор» · z\.ai · GLM — zai · \d+ с · ходов 3/.test(card2.res ?? '') && !card2.body && !/Обзор готов/.test(card2.feed) && !/Правки воркера/.test(card2.feed) && (card2.feed.match(/class="you"/g) ?? []).length === 0 && (await p.ev(() => document.querySelectorAll('.you').length)) === 1, JSON.stringify({ ...card2, feed: card2.feed.slice(0, 200) }));
    await sleep(300);
    shots.push(await p.shot('delegate-2-итог-свёрнуто-Normal'));
    const replica = (await c.cmd({ type: 'cmd:snapshot.get', sessionId: sid }))['data'] as { items: Array<{ kind: string; data: { internal?: boolean; text?: string; status?: string } }> };
    const rep = replica.items.find((i) => i.kind === 'user' && i.data.internal === true)?.data;
    const repText = rep?.text ?? '';
    check('реплика в форме хоста: [воркер «обзор» · z.ai · GLM — zai · N с · ходов 3 · сессия <id>] + текст + сводка правок с веткой', rep !== undefined && /^\[воркер «обзор» · z\.ai · GLM — zai · \d+ с · ходов 3 · сессия [0-9a-f-]{36}\]\nОбзор готов/.test(repText) && /Правки воркера: 1 файл .* в ветке perimeter\/w-[0-9a-f]{8} — забрать в проект: git merge perimeter\/w-/.test(repText) && repText.includes(w1.id), repText.slice(0, 300));
    // разворот: карточка (задача и результат) и итог (текст и правки)
    await p.click('[data-live="delegate"] .dh');
    await p.wait(() => document.querySelector('[data-live="delegate-body"]') !== null, 'карточка развёрнута', 5000);
    await p.click('[data-live="worker-result"] .lbl');
    await p.wait(() => document.querySelector('[data-live="worker-result-body"]') !== null, 'итог развёрнут', 5000);
    const open2 = await p.ev(() => ({ prompt: document.querySelector('[data-live="delegate"] .dprompt')?.textContent, res: document.querySelector('[data-live="delegate"] .dres')?.textContent, body: document.querySelector('[data-live="worker-result-body"]')?.textContent, branch: document.querySelector('[data-live="worker-result-body"] .wch code.inl')?.textContent }));
    check('развёрнуто: задача и результат вызова текстом; итог — текстом, сводка правок с веткой кодом', open2.prompt === 'сделай обзор кода и запиши заметку' && /запущен на аккаунте z\.ai · GLM — zai в своей ветке perimeter\/w-/.test(open2.res ?? '') && /Обзор готов/.test(open2.body ?? '') && /^perimeter\/w-[0-9a-f]{8}$/.test(open2.branch ?? ''), JSON.stringify(open2));
    await sleep(300);
    shots.push(await p.shot('delegate-3-развёрнуто-по-клику'));
    // Verbose: всё раскрыто сразу
    await p.click('[data-live="feed-level"]');
    await p.wait(() => document.querySelector('[aria-label="Режим ленты"]') !== null, 'меню режима ленты', 5000);
    await p.click('[aria-label="Режим ленты"] .mi', 'Verbose');
    await p.wait(() => document.querySelector('.feed[data-feed-level="verbose"]') !== null, 'режим Verbose', 5000);
    const verbose = await p.ev(() => ({ bodies: document.querySelectorAll('[data-live="delegate-body"]').length, results: document.querySelectorAll('[data-live="worker-result-body"]').length }));
    check('Verbose: карточка и итог развёрнуты сразу', verbose.bodies >= 1 && verbose.results >= 1, JSON.stringify(verbose));
    await sleep(300);
    shots.push(await p.shot('delegate-4-Verbose'));
    await p.click('[data-live="feed-level"]');
    await p.wait(() => document.querySelector('[aria-label="Режим ленты"]') !== null, 'меню режима ленты', 5000);
    await p.click('[aria-label="Режим ленты"] .mi', 'Normal');
    await p.wait(() => document.querySelector('.feed[data-feed-level="normal"]') !== null, 'режим Normal', 5000);

    // 3. «Открыть ленту» — переход в сессию воркера, шапка «воркер · родитель»
    await p.click('[data-live="delegate-open"]');
    await p.wait((id: string) => new URLSearchParams(location.search).get('id') === id && document.querySelector('[data-live="worker-of"]') !== null, 'открыта лента воркера', 10000, w1.id);
    const head = await p.text('.mhead');
    const workerFeed = await p.text('.feed');
    check('лента воркера: шапка «воркер · родитель Разбор лента…», задача и ответ воркера, шаг Bash', /воркер · родитель Разбор ленты/.test(head) && /сделай обзор кода и запиши заметку/.test(workerFeed) && /Обзор готов/.test(workerFeed) && /Команда/.test(workerFeed), `${head.slice(0, 120)} · ${workerFeed.replace(/\s+/g, ' ').slice(0, 160)}`);
    await sleep(400);
    shots.push(await p.shot('delegate-5-лента-воркера-шапка'));
    await p.click('.mhead [data-live="worker-of"]');
    await p.wait((id: string) => new URLSearchParams(location.search).get('id') === id, 'вернулись в родителя по шапке воркера', 10000, sid);

    // 4. воркер с вопросом разрешения → «Ждут тебя»: «ремонт · ждёт · сабагент · Разбор ленты»
    await p.send('делегируй спроси разрешения на правку notes.txt');
    await until('второй воркер заведён', () => workers().length === 2, 20000);
    await until('воркер ждёт разрешения', async () => ((await c.cmd({ type: 'cmd:session.list' }))['data'] as { sessions: Array<{ id: string; state: string }> }).sessions.some((x) => x.id === workers()[1]!.seed.id && x.state === 'waiting_permission'), 20000);
    await p.wait(() => document.querySelector('.srow.need.worker [data-live="worker-of"]') !== null, 'сайдбар: воркер в «Ждут тебя» с пометкой', 15000);
    const w2 = workers()[1]!.seed;
    const urgent = await p.ev(() => ({ text: document.querySelector('.srow.need.worker')?.textContent ?? '', sub: [...document.querySelectorAll('.srow.sub[data-live="worker"]')].map((e) => e.textContent) }));
    check('«Ждут тебя»: воркер «правка» ждёт с пометкой «сабагент · Разбор ленты»; под родителем — только первый воркер', /правка/.test(urgent.text) && /ждёт/.test(urgent.text) && /сабагент · Разбор ленты/.test(urgent.text) && urgent.sub.length === 1 && /обзор/.test(urgent.sub[0] ?? ''), JSON.stringify(urgent));
    const card3 = await p.ev((id: string) => ({ phase: document.querySelector(`[data-live="delegate"][data-worker="${id}"]`)?.getAttribute('data-phase'), stop: document.querySelector(`[data-live="delegate"][data-worker="${id}"] [data-live="delegate-stop"]`)?.textContent ?? null }), w2.id);
    check('карточка второго вызова: «ждёт разрешения», «Стоп» на месте', card3.phase === 'waiting' && card3.stop === 'Стоп', JSON.stringify(card3));
    await sleep(300);
    shots.push(await p.shot('delegate-6-Ждут-тебя-воркер'));
    await p.click('.srow.need.worker');
    await p.wait((id: string) => new URLSearchParams(location.search).get('id') === id && document.querySelector('.perm') !== null, 'лента ждущего воркера с карточкой разрешения', 10000, w2.id);
    const perm = await p.text('.perm');
    check('лента воркера-«правка»: карточка Edit (вопрос через хук движка), шапка «воркер · родитель»', /Разрешить правку/.test(perm) && /notes\.txt/.test(perm) && /воркер · родитель/.test(await p.text('.mhead')), perm.replace(/\s+/g, ' ').slice(0, 160));
    await sleep(400);
    shots.push(await p.shot('delegate-7-лента-воркера-карточка-разрешения'));
    // ответ на карточку — кнопкой в ленте воркера (cmd:permission.respond по requestId)
    await p.click('.perm .pa .btn', 'Разрешить');
    await p.wait(() => document.querySelector('.perm') === null, 'карточка снята', 10000);
    await until('второй воркер ответил', async () => ((await c.cmd({ type: 'cmd:session.list' }))['data'] as { sessions: Array<{ id: string; state: string }> }).sessions.find((x) => x.id === w2.id)?.state === 'idle', 20000);
    // назад в родителя: второй итог пришёл, обе карточки «ответил»
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=session&id=${sid}` }, s.sessionId);
    await p.wait(() => document.querySelectorAll('[data-live="worker-result"]').length >= 2 && document.querySelectorAll('[data-live="delegate"][data-phase="answered"]').length >= 2, 'в родителе два итога, обе карточки «ответил»', 20000);
    check('в родителе: две карточки делегирования «ответил», два «Итог воркера», «Ждут тебя» опустел', (await p.ev(() => document.querySelectorAll('[data-live="delegate"][data-phase="answered"]').length)) === 2 && (await p.ev(() => document.querySelectorAll('[data-live="worker-result"]').length)) === 2 && (await p.ev(() => document.querySelector('.srow.need') === null)));

    // 5. долгий воркер → «Стоп» (cmd:interrupt воркеру) → «остановлен»
    await p.send('делегируй долгая задача на минуту');
    await until('третий воркер заведён', () => workers().length === 3, 20000);
    const w3 = workers()[2]!;
    await p.wait((id: string) => document.querySelector(`[data-live="delegate"][data-worker="${id}"][data-phase="running"] [data-live="delegate-stop"]`) !== null, 'карточка третьего вызова: идёт, «Стоп»', 15000, w3.seed.id);
    await p.click(`[data-live="delegate"][data-worker="${w3.seed.id}"] [data-live="delegate-stop"]`);
    // interrupt движку → сценарий воркера остановлен (как SDK после Esc: итог error_during_execution), хаб: interrupted → idle
    await until('движку воркера ушёл interrupt (сценарий остановлен)', () => w3.stopped === 1, 15000);
    await sleep(800);
    await sleep(600);
    console.log('DBG stop frames:', JSON.stringify(c.frames.filter((f) => f['sessionId'] === w3.seed.id || (f['session'] as { id?: string } | undefined)?.id === w3.seed.id).map((f) => [f['type'], f['state'] ?? (f['session'] as { state?: string } | undefined)?.state ?? f['interrupted'] ?? f['subtype'] ?? '']).slice(-10)), 'phase', JSON.stringify(await p.ev((id: string) => document.querySelector(`[data-live="delegate"][data-worker="${id}"]`)?.getAttribute('data-phase'), w3.seed.id)));
    await p.wait((id: string) => document.querySelector(`[data-live="delegate"][data-worker="${id}"]`)?.getAttribute('data-phase') === 'stopped', 'карточка: остановлен', 15000, w3.seed.id);
    check('«Стоп»: cmd:interrupt воркеру (движок получил interrupt, сценарий остановлен), карточка «остановлен», «Стоп» ушёл, «Открыть ленту» остался', w3.stopped === 1 && (await p.ev((id: string) => document.querySelector(`[data-live="delegate"][data-worker="${id}"] [data-live="delegate-stop"]`) === null && document.querySelector(`[data-live="delegate"][data-worker="${id}"] [data-live="delegate-open"]`) !== null, w3.seed.id)), `stopped=${w3.stopped}`);
    await sleep(300);
    shots.push(await p.shot('delegate-8-Стоп-остановлен'));
    // сайдбар: оба воркера под родителем (третий — спокойна после остановки), счётчик группы по-прежнему 1
    const side3 = await p.ev(() => ({ subs: [...document.querySelectorAll('.srow.sub[data-live="worker"]')].map((e) => e.textContent), n: document.querySelector('.proj .n')?.textContent ?? null }));
    check('сайдбар: три воркера под родителем, счётчик группы 1', side3.subs.length === 3 && side3.n === '1', JSON.stringify(side3));

    // 6. «Настройки → Субагенты»: чтение, выбор аккаунта и режима → delegate.json; чекбоксы профилей только чтением
    await p.click('.spill');
    await p.wait(() => [...document.querySelectorAll('.snav .sni')].some((e) => /Субагенты/.test(e.textContent ?? '')), 'раздел «Субагенты» в настройках', 10000);
    await p.click('.snav .sni', 'Субагенты');
    await p.wait(() => document.querySelectorAll('[data-live="agents"] [data-live="profile-delegate"]').length === 3 && /Как у родителя/.test(document.querySelector('[data-live="agents"]')?.textContent ?? ''), 'страница «Субагенты» с настройками и профилями', 15000);
    const agents1 = await p.ev(() => ({ sels: [...document.querySelectorAll('[data-live="agents"] .sel')].map((e) => e.textContent), rows: [...document.querySelectorAll('[data-live="agents"] .set')].filter((e) => e.querySelector('[data-live="profile-delegate"]') !== null).map((e) => ({ t: e.querySelector('b')?.textContent, sw: e.querySelector('[data-live="profile-delegate"]')?.getAttribute('data-on'), dis: e.querySelector('[data-live="profile-delegate"]')?.getAttribute('aria-disabled'), hint: e.querySelector('[data-live="profile-delegate"]')?.getAttribute('title') })), head: [...document.querySelectorAll('[data-live="agents"] .sec')].map((e) => e.textContent) })) as { sels: Array<string | undefined>; rows: Array<{ t: string | undefined; sw: string | null | undefined; dis: string | null | undefined; hint: string | null | undefined }>; head: Array<string | undefined> };
    check('«Субагенты»: аккаунт и режим «Как у родителя» (delegate.json), профили с чекбоксом «делегирование» только чтением (kodex — выкл) и подсказкой «правится perimeter-v2 account»', agents1.sels.length === 2 && agents1.sels.every((x) => /Как у родителя/.test(x ?? '')) && agents1.rows.length === 3 && agents1.rows.map((r) => r.sw).join(',') === 'true,true,false' && agents1.rows.every((r) => r.dis === 'true' && /perimeter-v2 account/.test(r.hint ?? '')) && agents1.head.some((h) => /perimeter-v2 account/.test(h ?? '')), JSON.stringify(agents1));
    await sleep(400);
    shots.push(await p.shot('delegate-9-настройки-субагенты'));
    await p.clickRow('Аккаунт воркера', '.sel');
    await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню аккаунтов', 5000);
    await p.click('[role="listbox"] .mi', 'z.ai · GLM — zai');
    await until('delegate.json: аккаунт zai', () => { try { return JSON.parse(readFileSync(prefsFile, 'utf8')).account === 'zai'; } catch { return false; } }, 10000);
    await p.clickRow('Аккаунт воркера', '.sel');
    await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню аккаунтов (2)', 5000);
    const accMenu = (await p.ev(() => [...document.querySelectorAll('[role="listbox"] .mi')].map((e) => [e.textContent, e.classList.contains('hot')]))) as Array<[string | undefined, boolean]>;
    // закрыть меню (Esc) и открыть меню режима
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, s.sessionId);
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27, nativeVirtualKeyCode: 27 }, s.sessionId);
    await sleep(200);
    await p.clickRow('Режим разрешений', '.sel');
    await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню режимов', 5000);
    const modeMenu = (await p.ev(() => [...document.querySelectorAll('[role="listbox"] .mi')].map((e) => e.textContent))) as Array<string | undefined>;
    await p.click('[role="listbox"] .mi', 'План');
    await until('delegate.json: режим plan', () => { try { const v = JSON.parse(readFileSync(prefsFile, 'utf8')); return v.account === 'zai' && v.mode === 'plan'; } catch { return false; } }, 10000);
    const agents2 = await p.ev(() => ({ sels: [...document.querySelectorAll('[data-live="agents"] .sel')].map((e) => e.textContent), subs: [...document.querySelectorAll('[data-live="agents"] .set small')].map((e) => e.textContent), err: document.querySelector('[data-live="delegate-settings-err"]')?.textContent ?? null }));
    check('выбор аккаунта «z.ai · GLM — zai» и режима «План» → cmd:delegate.settings.set → delegate.json { account: zai, mode: plan }; селекты и пояснения обновились', agents2.sels[0] === 'z.ai · GLM — zai' && agents2.sels[1] === 'План' && /под «z\.ai · GLM — zai»/.test(agents2.subs[0] ?? '') && /План — только читает/.test(agents2.subs[1] ?? '') && agents2.err === null && accMenu.some(([x, hot]) => x === 'z.ai · GLM — zai' && hot) && modeMenu.join('|') === 'Как у родителя|Спрашивать|Правки без спроса|План|Авто|Не спрашивать|Без ограничений', JSON.stringify({ ...agents2, accMenu, modeMenu }));
    await sleep(400);
    shots.push(await p.shot('delegate-10-настройки-выбрано'));
    const viaHub = (await c.cmd({ type: 'cmd:delegate.settings' }))['data'];
    check('хаб отвечает тем же: cmd:delegate.settings → { account: zai, mode: plan }', JSON.stringify(viaHub) === JSON.stringify({ account: 'zai', mode: 'plan' }), JSON.stringify(viaHub));
    // «как у родителя» обратно
    await p.clickRow('Аккаунт воркера', '.sel');
    await p.wait(() => document.querySelector('[role="listbox"]') !== null, 'меню аккаунтов (3)', 5000);
    await p.click('[role="listbox"] .mi', 'Как у родителя');
    await until('delegate.json: аккаунт как у родителя', () => { try { return JSON.parse(readFileSync(prefsFile, 'utf8')).account === null; } catch { return false; } }, 10000);
    check('обратно «Как у родителя» → delegate.json account: null', true);

    // 7. телефон: список (воркеры под родителем, бейдж) и лента родителя (карточки и итоги)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, s.sessionId);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}` }, s.sessionId);
    await p.wait(() => document.querySelector('.prow.sub[data-live="worker"]') !== null, 'телефон: воркеры под родителем', 30000);
    const phoneList = await p.ev(() => ({ subs: [...document.querySelectorAll('.prow.sub[data-live="worker"]')].map((e) => ({ badge: e.querySelector('[data-live="worker-account"]')?.textContent ?? null, text: e.textContent })), n: document.querySelector('.pproj .n')?.textContent ?? null })) as { subs: Array<{ badge: string | null; text: string | undefined }>; n: string | null };
    check('телефон, список: три воркера вложенными строками с бейджем «z.ai · GLM», счётчик группы 1', phoneList.subs.length === 3 && phoneList.subs.every((x) => x.badge === 'z.ai · GLM') && phoneList.n === '1', JSON.stringify(phoneList));
    await sleep(500);
    shots.push(await p.shot('delegate-11-телефон-список'));
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=session&id=${sid}&ptab=f` }, s.sessionId);
    await p.wait(() => document.querySelectorAll('[data-live="delegate"]').length >= 3 && document.querySelectorAll('[data-live="worker-result"]').length >= 2, 'телефон, лента родителя: карточки и итоги', 30000);
    const phoneFeed = await p.ev(() => ({ cards: [...document.querySelectorAll('[data-live="delegate"]')].map((e) => ({ phase: e.getAttribute('data-phase'), text: e.textContent?.slice(0, 80), open: e.querySelector('[data-live="delegate-open"]') !== null, stop: e.querySelector('[data-live="delegate-stop"]') !== null })), results: [...document.querySelectorAll('[data-live="worker-result"]')].map((e) => e.textContent?.slice(0, 60)) })) as { cards: Array<{ phase: string | null; text?: string; open: boolean; stop: boolean }>; results: Array<string | undefined> };
    // после перезагрузки страницы память «остановлен» (кадры interrupted → idle) потеряна: третий — «спокоен» с пустым итогом, не «ответил»
    check('телефон, лента: две карточки «ответил» и одна «спокоен» (остановленный — пустой итог не «ответил»), у всех «Открыть ленту» без «Стоп», итоги текстом', phoneFeed.cards.length === 3 && phoneFeed.cards.filter((x) => x.phase === 'answered').length === 2 && phoneFeed.cards.some((x) => x.phase === 'idle') && phoneFeed.cards.every((x) => x.open && !x.stop) && phoneFeed.results.length >= 2 && phoneFeed.results.every((x) => /Итог воркера/.test(x ?? '')), JSON.stringify(phoneFeed));
    await sleep(500);
    shots.push(await p.shot('delegate-12-телефон-лента'));
    // лента воркера на телефоне: шапка «обзор · воркер · родитель Разбор ленты · zai»
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=session&id=${w1.id}&ptab=f` }, s.sessionId);
    await p.wait(() => /воркер · родитель Разбор ленты/.test(document.querySelector('.phead')?.textContent ?? ''), 'телефон: шапка воркера с родителем', 30000);
    const phoneWorkerHead = await p.text('.phead');
    check('телефон, лента воркера: шапка «воркер · родитель Разбор ленты» (кнопка «назад» — в список)', /воркер · родитель Разбор ленты/.test(phoneWorkerHead) && /zai/.test(phoneWorkerHead), phoneWorkerHead.replace(/\s+/g, ' ').slice(0, 120));
    await sleep(400);
    shots.push(await p.shot('delegate-13-телефон-лента-воркера'));
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 400));
    console.log(`снимки: ${shots.join(', ')}`);
  } catch (e) {
    if (pageDebug) await pageDebug(String((e as Error).message)).catch(() => undefined);
    throw e;
  } finally {
    if (cdp) { try { await cdp.send('Target.closeTarget', { targetId }); } catch { /* уже */ } cdp.close(); }
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }
  c.close();
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  await host.close();
  await sleep(500);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
