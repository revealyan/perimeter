// Стенд «перенос сессий — пульт» (этап 2, Э2-7): два набора в одном процессе — источник A («Этот компьютер») и цель B
// («Полигон»), каждый — хост с подставным движком и настоящий хаб (ProjectStore у B с проектом «demo»); dev-сервер пульта,
// Chromium без окна. На A заведена остывшая сессия с синтетическим транскриптом (driver.restore + файл в temp
// CLAUDE_CONFIG_DIR, как packages/engine-host/scripts/e2e-transfer.ts). Страница: ?live=<A>&env=Этот компьютер&targets=[{id:'b',
// name:'Полигон', wsUrl:<B>}] — как её открывает окно приложения (V2Console: туннели целей). Сценарий: шапка с «…» →
// «Перенести…» → диалог (цель, проект demo на цели) → перенос → итог; проверки на B (session.list: movedFrom, projectId,
// файл транскрипта с переписанным cwd) и на A (архив «переехала → Полигон»); сессия, застрявшая в «запускается» → SESSION_BUSY
// словами от хоста; без targets пункт скрыт. Снимки — ~/.cache/tmp/perimeter-stand/transfer, смотреть глазами.
//   npx tsx apps/web/scripts/transfer-shot.mts      код выхода 0 — всё сошлось
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { transcriptPath } from '@perimeter/engine';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { ProjectStore, startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo, type FakeIo } from '../../../packages/engine-host/src/testkit.js';
import type { EngineHooks, QueryLike, SdkMsg, SdkUserInput } from '@perimeter/engine';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/transfer');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown;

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
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  }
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
  async select(sel: string, value: string): Promise<void> {
    const ok = await this.ev((q: string, v: string) => {
      const el = document.querySelector(q) as HTMLSelectElement | null;
      if (!el) return false;
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, v);
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return el.value === v;
    }, sel, value);
    if (!ok) throw new Error(`не выбралось ${value} в ${sel}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLTextAreaElement | HTMLInputElement | null; if (!el) return false; el.focus(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 300));
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 200)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });

/** Клиент уровня 2 на настоящем сокете — смотреть на хаб со стороны (сводки, проект мимо пульта). */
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
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame).slice(0, 120)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  async hello(): Promise<void> { await this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── временные данные: две среды (источник A, цель B) — каждая со своими данными хоста, папкой Claude Code и проектами ───
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-transfer-shot-'));
const side = (name: string) => { const h = join(dir, name); mkdirSync(h, { recursive: true }); return { data: join(h, 'data'), claude: join(h, '.claude'), feeds: join(h, 'feeds'), transfers: join(h, 'transfers'), proj: join(h, 'proj'), store: join(h, 'store'), projectsFile: join(h, 'projects.json') }; };
const A = side('a');
const B = side('b');

/** Синтетический транскрипт: записи с cwd источника; не-JSON строка — переживёт перенос как есть. ~ lines·pad байт. */
function transcript(cwd: string, claudeSessionId: string, lines: number, pad: number): string {
  const out: string[] = [];
  for (let i = 0; i < lines; i++) {
    out.push(JSON.stringify({ type: i % 2 ? 'assistant' : 'user', cwd, sessionId: claudeSessionId, timestamp: new Date(1_700_000_000_000 + i).toISOString(), message: { role: i % 2 ? 'assistant' : 'user', content: `реплика ${i} ${'я'.repeat(pad)}` } }));
    if (i === 1) out.push('не json — строка переживёт перенос как есть');
  }
  return `${out.join('\n')}\n`;
}
const claudeA = 'claude-shot-a';
const textA = transcript(A.proj, claudeA, 1500, 4000); // ~ 6 МБ — десятки кусков по 128 КБ ( успеть снять прогресс)
const fileA = transcriptPath(A.claude, A.proj, claudeA);
mkdirSync(dirname(fileA), { recursive: true });
writeFileSync(fileA, textA, { mode: 0o600 });

/** Подставной движок: на реплику — блоки текста с паузами и итог; сессия «stuck» — процесс не готовится никогда (initializationResult висит) — «запускается». */
const makeFactory = () => (seed: { id: string; name?: string }) => {
  const io: FakeIo = newIo();
  if (seed.name === 'stuck') {
    return (input: AsyncIterable<SdkUserInput>, hooks: EngineHooks): QueryLike => {
      io.hooks = hooks;
      void (async () => { for await (const x of input) io.received.push(x); })().catch(() => undefined);
      return {
        [Symbol.asyncIterator]: () => (async function* (): AsyncGenerator<SdkMsg> { for (;;) await sleep(1000); })(),
        interrupt: async () => undefined, close: async () => undefined, initializationResult: () => new Promise(() => undefined),
        setModel: async () => undefined, setPermissionMode: async () => undefined, applyFlagSettings: async () => undefined, getContextUsage: async () => ({ used_tokens: 1, context_window_size: 100 }),
      } as unknown as QueryLike;
    };
  }
  return fakeQuery(io, (x) => echo(x, { steps: 10, stepMs: 250, ask: false }));
};

const tokenA = randomBytes(8).toString('hex');
const tokenB = randomBytes(8).toString('hex');
const hostA = await startEngineHost({ port: 0, token: tokenA, driver: { factory: makeFactory(), transfersDir: A.transfers, claudeConfigDir: () => A.claude } });
const hostB = await startEngineHost({ port: 0, token: tokenB, driver: { factory: makeFactory(), transfersDir: B.transfers, claudeConfigDir: () => B.claude } });
let hubA: HubWithHost | null = null;
let hubB: HubWithHost | null = null;
let vite: ChildProcess | null = null;
/** страница и её Cdp — для снимка при ошибке прогона */
let page0: Page | null = null;
/** строка прогресса переноса кусками — с кадра стенда */
let progressText = '';
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = ''): void => { results.push([name, ok, info]); };

const sidA = randomUUID();
hostA.driver.restore([{ id: sidA, name: 'Разбор переноса', cwd: A.proj, claudeSessionId: claudeA, model: 'claude-fake', permissionMode: 'acceptEdits' }]);

try {
  const portA = await freePort();
  const portB = await freePort();
  hubA = await startHub({ port: portA, feedsDir: A.feeds, version: 't', engine: { url: hostA.url, token: tokenA }, devOrigins: true });
  const projectsB = new ProjectStore(B.projectsFile, { defaultRoot: B.store, log: (l) => console.log('  [projects B]', l) });
  // у цели — аккаунт с моделями (файл моделей установщика): модель источника среди них — диалог выберет её по умолчанию
  hubB = await startHub({ port: portB, feedsDir: B.feeds, version: 't', engine: { url: hostB.url, token: tokenB }, devOrigins: true, projects: projectsB, models: { models: [{ id: 'other-model', label: 'Другая' }, { id: 'claude-fake', label: 'Fake' }], defaultModel: 'other-model' } });
  const cb = await Client.open(`ws://127.0.0.1:${portB}`);
  await cb.hello();
  const made = await cb.cmd({ type: 'cmd:project.create', name: 'demo', source: 'empty', slug: 'demo' });
  const demoId = String((dataOf(made)['project'] as { id?: string } | undefined)?.id ?? '');
  const demoPath = String((dataOf(made)['project'] as { path?: string } | undefined)?.path ?? '');
  cb.close();
  check('цель B поднята, проект «demo» заведён (cmd:project.create); источник A — хост с остывшей сессией из реестра', made['ok'] === true && demoId !== '');
  // хаб узнаёт сессию от хоста (attach) — ждём списком
  const ca = await Client.open(`ws://127.0.0.1:${portA}`);
  await ca.hello();
  await until('сессия источника в списке хаба A', async () => ((dataOf(await ca.cmd({ type: 'cmd:session.list' }))['sessions'] as Array<{ id: string }>) ?? []).some((s) => s.id === sidA), 10_000);
  const listA0 = dataOf(await ca.cmd({ type: 'cmd:session.list' })).sessions as Array<{ id: string; state: string; archived?: boolean }>;
  ca.close();
  check('на A сессия остывшая (dead), не архивная', listA0.find((s) => s.id === sidA)?.state === 'dead' && listA0.find((s) => s.id === sidA)?.archived === undefined);

  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  let cdp: Cdp | null = null;
  let targetId = '';
  try {
    cdp = await Cdp.connect(browser.wsUrl);
    const attach = async (w: number, h: number): Promise<{ p: Page; id: string }> => {
      const t = (await cdp!.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      const s = (await cdp!.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as { sessionId: string };
      await cdp!.send('Page.enable', {}, s.sessionId);
      await cdp!.send('Runtime.enable', {}, s.sessionId);
      await cdp!.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, s.sessionId);
      await cdp!.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
      return { p: new Page(cdp!, s.sessionId), id: t.targetId };
    };
    const errors: string[] = [];
    const { p, id } = await attach(1440, 900);
    targetId = id;
    page0 = p;
    const sid = p.sessionId;
    cdp.on((e) => {
      if (e.sessionId !== sid) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });

    // 1. страница как её открывает окно приложения: live=A, env, targets=[B]; открыта сессия источника
    const targets = encodeURIComponent(JSON.stringify([{ id: 'b', name: 'Полигон', wsUrl: `ws://127.0.0.1:${portB}` }]));
    const url = `http://127.0.0.1:5174/?live=${encodeURIComponent(`ws://127.0.0.1:${portA}`)}&env=${encodeURIComponent('Этот компьютер')}&targets=${targets}&view=session&id=${sidA}`;
    await cdp.send('Page.navigate', { url }, p.sessionId);
    await p.wait(() => document.querySelector('.mhead .ttl')?.textContent === 'Разбор переноса' && document.querySelector('[data-live="session-menu"]') !== null, 'пульт на связи, сессия источника открыта (шапка с «…»)', 30_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(600);
    const head0 = await p.ev(() => ({
      menu: document.querySelector('[data-live="session-menu"]') !== null,
      del: document.querySelector('.mhead button[aria-label="Удалить сессию"]') !== null,
      trashMask: getComputedStyle(document.querySelector('.mhead button[aria-label="Удалить сессию"] .ic')!).maskImage.includes('%23000'),
      url: location.search,
      rows: [...document.querySelectorAll('.side .srow')].map((e) => e.textContent),
    }));
    check('шапка: «…» есть (цели от приложения, право, возможность), кнопка удаления — с маской корзины (stroke %23000)', head0.menu && head0.del && head0.trashMask, JSON.stringify({ ...head0, url: head0.url.slice(0, 60) }));
    check('адрес живого режима сохранил env и targets (liveUrlParams), в сайдбаре одна живая строка, без архива', head0.url.includes('env=') && head0.url.includes('targets=') && head0.rows.length === 1 && head0.rows[0]!.includes('Разбор переноса'), head0.rows.join('|'));
    await p.shot('transfer-1-шапка');

    // 2. «…» → «Перенести на другой сервер…» → диалог: цель одна («Полигон»), связывается, проекты цели, проект demo по умолчанию нет — выбираем
    await p.click('[data-live="session-menu"]');
    await p.wait(() => document.querySelector('.pop.menu') !== null && (document.querySelector('.pop.menu')?.textContent ?? '').includes('Перенести на другой сервер'), 'меню «…» с пунктом переноса');
    await p.shot('transfer-2-меню');
    await p.click('.pop.menu .mi', 'Перенести на другой сервер');
    await p.wait(() => document.querySelector('[data-live="transfer-dialog"]') !== null, 'диалог переноса');
    await p.wait(() => document.querySelector('[data-live="transfer-confirm"]') !== null, 'цель связалась: проекты прочитаны, подтверждение показано', 20_000);
    const dlg = await p.ev(() => ({
      where: document.querySelector('[data-live="transfer-dialog"] .fl')?.textContent ?? '',
      project: [...document.querySelectorAll('[aria-label="Проект на цели"] option')].map((o) => o.textContent),
      confirm: document.querySelector('[data-live="transfer-confirm"]')?.textContent ?? '',
      model: (document.querySelector('[aria-label="Модель на цели"]') as HTMLSelectElement | null)?.value ?? '',
      can: !(document.querySelector('[data-live="transfer-run"]') as HTMLButtonElement).disabled,
    }));
    check('диалог: «Куда: Полигон», проекты цели в списке (Без проекта, demo), модель источника выбрана из моделей цели, подтверждение словами (архив с пометкой «переехала → Полигон»), кнопка активна', dlg.where === 'Куда: Полигон' && dlg.project.join('|') === 'Без проекта|demo' && dlg.model === 'claude-fake' && /переехала → Полигон/.test(dlg.confirm) && /без проекта/.test(dlg.confirm) && dlg.can, JSON.stringify(dlg).slice(0, 300));
    await p.select('[aria-label="Проект на цели"]', demoId);
    const confirm2 = await p.text('[data-live="transfer-confirm"]');
    check('выбран проект demo: подтверждение — «в проект «demo»»', /в проект «demo»/.test(confirm2), confirm2.slice(0, 120));
    await sleep(400);
    await p.shot('transfer-3-диалог');

    // 3. перенос: ход (этап, байты, полоса) → итог
    await p.click('[data-live="transfer-run"]');
    let shotProgress = '';
    let shotPrepare = '';
    const t0 = Date.now();
    while (Date.now() - t0 < 15_000) {
      // ход: «Готовлю на источнике» (export.begin копирует файл) → чтение/запись кусками (байты) → commit
      const st = await p.ev(() => { const el = document.querySelector('[data-live="transfer-progress"]'); return el === null ? null : { phase: document.querySelector('[data-live="transfer-dialog"]')?.getAttribute('data-phase'), total: Number(el.getAttribute('data-total')), text: el.textContent ?? '' }; });
      if (st && st.phase === 'run' && st.total > 0 && shotProgress === '') { shotProgress = await p.shot('transfer-4-прогресс'); progressText = st.text; break; }
      if (st && st.phase === 'run' && shotPrepare === '') shotPrepare = await p.shot('transfer-4a-подготовка');
      if (await p.ev(() => document.querySelector('[data-live="transfer-result"]') !== null)) break;
      await sleep(10);
    }
    await p.wait(() => document.querySelector('[data-live="transfer-result"]') !== null, 'итог переноса', 60_000);
    const res = await p.ev(() => ({
      h2: document.querySelector('[data-live="transfer-dialog"] h2')?.textContent ?? '',
      result: document.querySelector('[data-live="transfer-result"]')?.textContent ?? '',
      warns: [...document.querySelectorAll('.twarn')].map((e) => e.textContent),
      phase: document.querySelector('[data-live="transfer-dialog"]')?.getAttribute('data-phase'),
    }));
    check('итог: «Сессия перенесена», текст — на «Полигон» в проект «demo», остывшая; предупреждений нет (правок и untracked не было)', res.phase === 'done' && res.h2 === 'Сессия перенесена' && /перенесена на «Полигон» в проект «demo»/.test(res.result) && /осталась в архиве с пометкой «переехала → Полигон»/.test(res.result) && res.warns.length === 0, JSON.stringify(res).slice(0, 300));
    check('ход переноса увиден и снят: подготовка на источнике и перенос кусками (этап с именами сред, байты)', shotPrepare !== '' && shotProgress !== '' && /КБ из|МБ из/.test(progressText), progressText);
    await sleep(400);
    await p.shot('transfer-5-итог');

    // 4. на цели: session.list — movedFrom, projectId, dead; файл транскрипта на месте с переписанным cwd
    const cb2 = await Client.open(`ws://127.0.0.1:${portB}`);
    await cb2.hello();
    const listB = dataOf(await cb2.cmd({ type: 'cmd:session.list' })).sessions as Array<{ id: string; name: string; state: string; movedFrom?: string; projectId?: string; model?: string; permissionMode?: string }>;
    cb2.close();
    const moved = listB.find((s) => s.name === 'Разбор переноса');
    const fileB = transcriptPath(B.claude, demoPath, claudeA);
    const recs = existsSync(fileB) ? readFileSync(fileB, 'utf8').split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l) as { cwd?: string }) : [];
    check('на B: сессия в session.list с movedFrom «Этот компьютер», projectId demo, остывшая (dead), модель и режим источника', moved !== undefined && moved.movedFrom === 'Этот компьютер' && moved.projectId === demoId && moved.state === 'dead' && moved.model === 'claude-fake' && moved.permissionMode === 'acceptEdits' && listB.length === 1, JSON.stringify(moved));
    check('на B: транскрипт <CLAUDE_CONFIG_DIR B>/projects/<слаг demo>/claude-shot-a.jsonl на месте, все записи с cwd проекта demo, ни одной с cwd источника, не-JSON строка цела', recs.length === 1500 && recs.every((x) => x.cwd === demoPath) && readFileSync(fileB, 'utf8').includes('не json — строка переживёт перенос как есть') && readFileSync(fileB, 'utf8').includes('реплика 1499'), fileB);

    // 5. на источнике: архивная с пометкой; «Готово» → экран «новая сессия», строка внизу в «Архиве»
    await p.click('[data-live="transfer-close"]');
    await p.wait(() => document.querySelector('[data-live="transfer-dialog"]') === null && document.querySelector('.empty h1')?.textContent === 'Новая сессия', 'диалог закрыт, экран — «новая сессия»', 10_000);
    await p.wait(() => document.querySelector('[data-live="archived-session"]') !== null && document.querySelector('[data-live="archive"]') !== null, 'сайдбар: «Архив» со строкой «→ Полигон»', 10_000);
    const arch = await p.ev(() => ({ cap: document.querySelector('[data-live="archive"]')?.textContent ?? '', row: document.querySelector('[data-live="archived-session"]')?.textContent ?? '', rows: [...document.querySelectorAll('.side .srow:not([data-live="archived-session"])')].length }));
    check('на A (пульт): после «Готово» — «новая сессия», внизу «Архив · 1»: строка «Разбор переноса → Полигон», живых строк нет', /Архив/.test(arch.cap) && /Разбор переноса/.test(arch.row) && /Полигон/.test(arch.row) && arch.rows === 0, JSON.stringify(arch));
    await sleep(500);
    await p.shot('transfer-6-список-с-архивом');
    const ca2 = await Client.open(`ws://127.0.0.1:${portA}`);
    await ca2.hello();
    const listA1 = dataOf(await ca2.cmd({ type: 'cmd:session.list' })).sessions as Array<{ id: string; archived?: boolean; movedTo?: string }>;
    check('на A (хаб): сессия архивная с пометкой movedTo «Полигон»', listA1.find((s) => s.id === sidA)?.archived === true && listA1.find((s) => s.id === sidA)?.movedTo === 'Полигон');

    // 6. сессия, застрявшая в «запускается» (процесс не готовится): пульт считает её спокойной («подгружается»), хост — занятой → SESSION_BUSY словами
    const stuck = await ca2.cmd({ type: 'cmd:session.new', name: 'stuck', cwd: A.proj, model: 'claude-fake' });
    const sidStuck = String(dataOf(stuck)['sessionId'] ?? '');
    await until('stuck — initializing', async () => ((dataOf(await ca2.cmd({ type: 'cmd:session.list' })).sessions as Array<{ id: string; state: string }>) ?? []).find((s) => s.id === sidStuck)?.state === 'initializing', 10_000);
    const liveParam = encodeURIComponent(`ws://127.0.0.1:${portA}`);
    const envParam = encodeURIComponent('Этот компьютер');
    await p.ev((live, env, tg, s) => { location.search = `?live=${live}&env=${env}&targets=${tg}&view=session&id=${s}`; }, liveParam, envParam, targets, sidStuck);
    await p.wait((s) => document.querySelector('.mhead .ttl')?.textContent === 'stuck' && document.querySelector('[data-live="session-menu"]') !== null, 'открыта сессия stuck', 15_000, sidStuck);
    await p.click('[data-live="session-menu"]');
    await p.wait(() => document.querySelector('.pop.menu') !== null, 'меню');
    await p.click('.pop.menu .mi', 'Перенести на другой сервер');
    await p.wait(() => document.querySelector('[data-live="transfer-confirm"]') !== null, 'диалог готов', 20_000);
    await p.select('[aria-label="Проект на цели"]', demoId);
    const canBusy = await p.ev(() => !(document.querySelector('[data-live="transfer-run"]') as HTMLButtonElement).disabled);
    await p.click('[data-live="transfer-run"]');
    await p.wait(() => document.querySelector('[data-live="transfer-error"]') !== null, 'ошибка SESSION_BUSY в диалоге', 30_000);
    const busy = await p.text('[data-live="transfer-error"]');
    check('работающая (запускающаяся) сессия: пульт дал нажать (строка «подгружается»), хост отказал SESSION_BUSY — в диалоге словами «дождитесь конца хода», без пометки архива', canBusy && /Сессия работает — дождитесь конца хода/.test(busy) && !/архиве/.test(busy), busy.slice(0, 160));
    await sleep(300);
    await p.shot('transfer-7-busy');
    await p.click('[data-live="transfer-dialog"] .btn.ghost', 'Закрыть');
    await p.wait(() => document.querySelector('[data-live="transfer-dialog"]') === null, 'диалог закрыт');
    const listA2 = dataOf(await ca2.cmd({ type: 'cmd:session.list' })).sessions as Array<{ id: string; archived?: boolean }>;
    check('SESSION_BUSY не тронул сессию: не архивная', listA2.find((s) => s.id === sidStuck)?.archived === undefined);
    ca2.close();

    // 7. без targets (телефон по ключу, стенд): пункта «…» нет; иконка удаления на месте
    await p.ev((live, s) => { location.search = `?live=${live}&view=session&id=${s}`; }, liveParam, sidStuck);
    await p.wait((s) => document.querySelector('.mhead .ttl')?.textContent === 'stuck', 'без targets: сессия открыта', 15_000, sidStuck);
    await sleep(500);
    const noTargets = await p.ev(() => ({ menu: document.querySelector('[data-live="session-menu"]') !== null, del: document.querySelector('.mhead button[aria-label="Удалить сессию"]') !== null, url: location.search }));
    check('без targets в адресе — пункта «…» нет (перенос не предлагается), удаление на месте', noTargets.menu === false && noTargets.del === true && !noTargets.url.includes('targets='), JSON.stringify(noTargets).slice(0, 120));
    await p.shot('transfer-8-без-целей');
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));
    await cdp.send('Target.closeTarget', { targetId });
    cdp.close();
  } catch (e) {
    // снимок страницы до того, как браузер уйдёт в finally — для разбора
    try { if (page0) console.log('снимок ошибки:', await page0.shot('transfer-x-ошибка')); } catch { /* уже ушёл */ }
    throw e;
  } finally {
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ }
  }
  await hubA?.server.close().catch(() => undefined);
  await hubB?.server.close().catch(() => undefined);
  await hostA.host.close();
  await hostB.host.close();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
