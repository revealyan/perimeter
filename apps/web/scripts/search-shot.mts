// Стенд «поиск по сессиям» (этап 3, Э3-7a): настоящий хаб (журналы ленты и индекс search.ts) и хост с подставным
// движком, dev-сервер пульта и Chromium без окна. Сессии заводит клиент уровня 2 (cmd:session.new + cmd:message.send),
// движок печатает заданные тексты — журналы пишутся самим хабом. Сценарий: экран «Поиск» пуст → запрос «контекст» →
// группы с подсветкой → «порт»: имя, реплики, ответы (120 строк — «Показать ещё»), шаги → фильтр по виду → секрет в
// сниппете замаскирован → ё ищется как е → клик по старой находке: сессия открыта, история подгружена, элемент
// подсвечен → ничего не нашлось → телефон → перезапуск хаба (индекс перестроен из журналов) → хаб остановлен
// («нет связи»). Снимки — ~/.cache/tmp/perimeter-stand/search, смотреть глазами.
//   npx tsx apps/web/scripts/search-shot.mts      код выхода 0 — всё сошлось
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { fakeQuery, initMsg, newIo, resultMsg, sleep, textMsg, userText, type FakeIo } from '../../../packages/engine-host/src/testkit.js';
import type { SdkMsg } from '../../../packages/engine/src/index.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/search');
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
  /** Ввод по клавише — как печатает человек (дебаунс поиска успевает). */
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLInputElement | null; if (!el) return false; el.focus(); el.select(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 300));
    const value = await this.ev((q: string) => (document.querySelector(q) as HTMLInputElement | null)?.value ?? null, sel);
    if (value !== text) throw new Error(`текст не лёг в ${sel}: ${JSON.stringify(value)}`);
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 200)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });

/** Клиент уровня 2 на настоящем сокете — заводит сессии и шлёт реплики (движок отвечает заданным). */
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
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  async hello(): Promise<void> { await this.cmd({ type: 'cmd:hello', proto: 2, lastSeq: {} }); }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

/* ─── подставной движок: по первой реплике — свой сценарий ─── */
interface Script { name: string; text: string; thinking?: string; lines?: string[]; tool?: { command: string; stdout: string }; final?: string }
const SECRET = 'sk-ant-api03-AbCdEf0123456789AbCdEf';
const scripts: Script[] = [
  { name: 'Редизайн клиента', text: 'как берётся контекст в статусе?', thinking: 'Контекст в статусе — думаю, из usage, а не из RightRail', final: 'Контекст в статусе берётся из message.usage, а не из RightRail. Поправил status.ts — тест зелёный.', tool: { command: 'grep -rn usage packages/web/src', stdout: 'status.ts: usedPercentage' } },
  { name: 'Порт 8790 и прокси', text: 'проверь порт 8790 и прокси', lines: Array.from({ length: 120 }, (_, i) => `строка ${i + 1}: порт 8790 слушает perimeter, прокси отвечает`), tool: { command: 'ss -ltnp | grep 8790', stdout: 'LISTEN 127.0.0.1:8790 perimeter · порт открыт' } },
  { name: 'Ёжики и секреты', text: 'посади ёжики и не потеряй ключ', final: `Ежики посажены. Ключ от API лежит в env: OPENAI_KEY=${SECRET} — не коммитить.` },
];
const byText = new Map(scripts.map((s) => [s.text, s]));
const toolUse = (id: string, name: string, input: unknown): SdkMsg => ({ type: 'assistant', message: { id, content: [{ type: 'tool_use', id, name, input }] } }) as unknown as SdkMsg;
const toolResult = (toolUseId: string, stdout: string): SdkMsg => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: toolUseId, content: stdout }] }, tool_use_result: { stdout, stderr: '', code: 0 } }) as unknown as SdkMsg;
const think = (id: string, thinking: string): SdkMsg => ({ type: 'assistant', message: { id, content: [{ type: 'thinking', thinking }] } }) as unknown as SdkMsg;

/** Сценарий: на каждую реплику — init (первый раз), тексты и шаги сценария, итог. */
async function* speaker(io: FakeIo): AsyncGenerator<SdkMsg> {
  let n = 0;
  let inited = false;
  for (;;) {
    while (io.received.length <= n) { if (io.closed) return; await sleep(5); }
    const script = byText.get(userText(io.received[n]!)) ?? scripts[0]!;
    n++;
    if (!inited) { inited = true; yield initMsg(); }
    if (script.thinking) { yield think(`m${n}-t`, script.thinking); await sleep(30); }
    const texts = script.lines ?? (script.final ? [script.final] : []);
    for (const [i, l] of texts.entries()) { yield textMsg(`m${n}-${i}`, l); await sleep(15); }
    if (script.tool) { yield toolUse(`t${n}`, 'Bash', { command: script.tool.command }); await sleep(30); yield toolResult(`t${n}`, script.tool.stdout); await sleep(30); }
    yield resultMsg('готово');
    io.turns++;
  }
}

// ─── временные данные: журналы, папка сессий ───
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-search-shot-'));
const cwd = join(dir, 'proj');
mkdirSync(cwd, { recursive: true });
const feedsDir = join(dir, 'feeds');

const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), speaker) } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
const upHub = async (port: number): Promise<HubWithHost> => startHub({ port, feedsDir, version: 't', engine: { url, token }, devOrigins: true });

try {
  const hubPort = await freePort();
  hub = await upHub(hubPort);
  // сессии — клиентом уровня 2: хаб пишет журналы, движок печатает заданное
  const c = await Client.open(`ws://127.0.0.1:${hubPort}`);
  await c.hello();
  const made: string[] = [];
  for (const s of scripts) {
    const r = await c.cmd({ type: 'cmd:session.new', cwd, name: s.name });
    const sessionId = String(dataOf(r)['sessionId'] ?? '');
    if (!sessionId) throw new Error(`сессия «${s.name}» не завелась: ${JSON.stringify(r)}`);
    made.push(sessionId);
    await c.cmd({ type: 'cmd:message.send', sessionId, text: s.text, clientTag: `shot-${s.name}` });
  }
  // дождаться итогов всех трёх ходов (каждая сессия — event:turn.result)
  await until('три хода дошли до итога', () => made.every((id) => c.frames.some((f) => f['sessionId'] === id && f['type'] === 'event:turn.result')), 60_000);
  c.close();

  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  let cdp: Cdp | null = null;
  let targetId = '';
  let phoneTargetId = '';
  try {
    cdp = await Cdp.connect(browser.wsUrl);
    const attach = async (w: number, h: number, mobile: boolean): Promise<{ p: Page; id: string }> => {
      const t = (await cdp!.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
      const s = (await cdp!.send('Target.attachToTarget', { targetId: t.targetId, flatten: true })) as { sessionId: string };
      await cdp!.send('Page.enable', {}, s.sessionId);
      await cdp!.send('Runtime.enable', {}, s.sessionId);
      if (mobile) {
        await cdp!.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } }, s.sessionId);
        await cdp!.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, s.sessionId);
        await cdp!.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', acceptLanguage: 'ru-RU,ru;q=0.9', platform: 'iPhone' }, s.sessionId);
      } else {
        await cdp!.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 1, mobile: false }, s.sessionId);
      }
      await cdp!.send('Emulation.setFocusEmulationEnabled', { enabled: true }, s.sessionId);
      return { p: new Page(cdp!, s.sessionId), id: t.targetId };
    };
    const errors: string[] = [];
    const watch = (p: Page): void => {
      const sid = p.sessionId;
      cdp!.on((e) => {
        if (e.sessionId !== sid) return;
        const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
        if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
        if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
      });
    };
    const { p, id } = await attach(1440, 900, false);
    targetId = id;
    watch(p);
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    const state = (p: Page): Promise<string> => p.ev(() => document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') ?? '');
    const groups = (p: Page): Promise<Array<[string, number]>> => p.ev(() => [...document.querySelectorAll('[data-group]')].map((g) => [g.getAttribute('data-group') ?? '', g.querySelectorAll('[data-live="hit"]').length]));
    const hits = (p: Page, sel = '[data-live="hit"]'): Promise<number> => p.ev((s: string) => document.querySelectorAll(s).length, sel);

    // 1. экран «Поиск» живого режима: пустой ввод, подсказка про свои сессии, сервер с возможностью поиска
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=search` }, p.sessionId);
    await p.wait(() => document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'idle', 'экран поиска в живом режиме (idle)', 30_000);
    await p.ev(async () => { await document.fonts.ready; });
    await sleep(600);
    const idle = await p.ev(() => ({ hint: document.querySelector('[data-live="live-search"]')?.textContent ?? '', marks: document.querySelectorAll('[data-live="hit"]').length, filters: [...document.querySelectorAll('.sfilt .frow')].map((b) => b.textContent ?? '') }));
    check('живой поиск: пустой ввод — подсказка про свои сессии сервера, без подставных документов; фильтр «Где искать» — четыре вида', /своим сессиям сервера/.test(idle.hint) && !/Задач|Баз[ае] знаний/.test(idle.hint) && idle.marks === 0 && idle.filters.join(',').includes('Шаги') && idle.filters.length === 4, JSON.stringify(idle).slice(0, 160));
    await p.shot('search-1-пусто');

    // 2. «контекст»: реплика и ответы сессии «Редизайн клиента», подсветка — mark от сервера
    await p.type('[aria-label="Поиск"]', 'контекст');
    await p.wait(() => document.querySelectorAll('[data-live="hit"]').length >= 3 && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results', 'находки по «контекст»', 20_000);
    const ctx = await p.ev(() => ({
      groups: [...document.querySelectorAll('[data-group]')].map((g) => [g.getAttribute('data-group'), g.querySelectorAll('[data-live="hit"]').length]),
      marks: [...document.querySelectorAll('[data-live="hit"] mark')].map((m) => m.textContent),
      meta: [...document.querySelectorAll('[data-live="hit"] .meta')].map((m) => m.textContent),
      took: document.querySelector('.srch .dim')?.textContent ?? '',
    }));
    check('«контекст»: группы Реплики и Ответы (размышление и ответ), совпадения подсвечены на сервере, подпись — имя сессии · время, «N результатов · M мс»', JSON.stringify(ctx.groups) === JSON.stringify([['user', 1], ['text', 2]]) && ctx.marks.length === 3 && ctx.marks.every((m: string) => m === 'контекст' || m === 'Контекст') && ctx.meta.every((m: string) => (m ?? '').startsWith('Редизайн клиента')) && /3 результата · \d+ мс/.test(ctx.took), JSON.stringify(ctx).slice(0, 220));
    await sleep(400);
    await p.shot('search-2-контекст');

    // 3. «порт»: имя сессии, реплика, 120 ответов (страница 30: квота вида держит шаг на странице — «Показать ещё»); «ещё» — до потолка 100
    await p.type('[aria-label="Поиск"]', 'порт');
    await p.wait(() => document.querySelector('[data-live="search-more"]') !== null, '«Показать ещё» по «порт»', 20_000);
    const port = await p.ev(() => ({ groups: [...document.querySelectorAll('[data-group]')].map((g) => [g.getAttribute('data-group'), g.querySelectorAll('[data-live="hit"]').length]), name: document.querySelector('[data-group="name"] [data-live="hit"] .t')?.textContent ?? '', step: document.querySelector('[data-group="step"] [data-live="hit"] .sn')?.textContent ?? '', took: document.querySelector('.srch .dim')?.textContent ?? '' }));
    check('«порт»: Сессии (имя с подсветкой), Реплики, Ответы (27 из 120 — truncated), Шаги (команда и результат — на странице, а не вытеснены ответами); «Показать ещё»', JSON.stringify(port.groups) === JSON.stringify([['name', 1], ['user', 1], ['text', 27], ['step', 1]]) && port.name === 'Порт 8790 и прокси' && /ss -ltnp \| grep 8790/.test(port.step) && /порт открыт/.test(port.step) && /30 результатов · \d+ мс/.test(port.took), JSON.stringify(port).slice(0, 260));
    await sleep(300);
    await p.shot('search-3-порт');
    // «ещё» ×3: лимит 60 → 90 → 100 (потолок протокола): 97 ответов + имя + реплика + шаг, кнопки больше нет — «уточните запрос»
    for (const n of [57, 87, 97]) {
      await p.click('[data-live="search-more"]');
      await p.wait((k: number) => document.querySelectorAll('[data-group="text"] [data-live="hit"]').length === k && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results', `«ещё»: ${n} ответов`, 20_000, n);
    }
    check('«Показать ещё» ×3: 60 → 90 → 100 (потолок) — 97 ответов + имя + реплика + шаг; дальше — «Показаны первые 100 — уточните запрос»', (await p.ev(() => document.querySelector('[data-live="search-more"]')) === null) && /Показаны первых 100|Показаны первые 100/.test(await p.text('.smore')), (await p.text('.smore')).slice(0, 60));
    await p.shot('search-4-ещё');

    // 4. фильтр по виду: только шаги
    await p.click('.sfilt .frow[data-kind="name"]');
    await p.click('.sfilt .frow[data-kind="user"]');
    await p.click('.sfilt .frow[data-kind="text"]');
    await p.wait(() => document.querySelectorAll('[data-group]').length === 1 && document.querySelector('[data-group]')?.getAttribute('data-group') === 'step', 'фильтр: только шаги', 20_000);
    const only = await p.ev(() => ({ hits: document.querySelectorAll('[data-live="hit"]').length, pressed: [...document.querySelectorAll('.sfilt .frow')].map((b: Element) => `${b.getAttribute('data-kind')}=${b.getAttribute('aria-pressed')}`) }));
    check('фильтр «Где искать»: сняты три вида — остались только шаги (одна находка, с подсветкой в команде и результате)', only.hits === 1 && only.pressed.join(' ') === 'name=false user=false text=false step=true', JSON.stringify(only));
    await sleep(300);
    await p.shot('search-5-только-шаги');
    await p.click('.sfilt .frow[data-kind="step"]');
    await p.wait(() => document.querySelectorAll('.sfilt .frow[aria-pressed="true"]').length === 4, 'снят последний вид — снова все', 10_000);

    // 5. секрет в сниппете замаскирован на сервере
    await p.type('[aria-label="Поиск"]', 'ключ');
    await p.wait(() => document.querySelectorAll('[data-live="hit"]').length >= 1 && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results', 'находки по «ключ»', 20_000);
    const secret = await p.ev((s: string) => ({ leaked: document.documentElement.outerHTML.includes(s), snip: document.querySelector('[data-group="text"] [data-live="hit"] .sn')?.textContent ?? '', marks: [...document.querySelectorAll('[data-group="text"] [data-live="hit"] mark')].map((m) => m.textContent) }), SECRET);
    check('секрет в сниппете замаскирован: ключа нет ни в сниппете, ни в DOM страницы; на его месте sk-***', secret.leaked === false && /OPENAI_KEY=sk-\*\*\*/.test(secret.snip) && secret.marks.some((m: string) => (m ?? '').toLowerCase() === 'ключ'), JSON.stringify(secret).slice(0, 200));
    await sleep(300);
    await p.shot('search-6-маска');

    // 6. ё ищется как е: имя «Ёжики и секреты» и ответ «Ежики посажены»
    await p.type('[aria-label="Поиск"]', 'ежики');
    await p.wait(() => document.querySelectorAll('[data-group="name"] [data-live="hit"]').length === 1 && document.querySelectorAll('[data-group="text"] [data-live="hit"]').length >= 1, '«ежики» находит и «Ёжики»', 20_000);
    check('ё → е: запрос «ежики» находит имя «Ёжики и секреты» и ответ «Ежики посажены»', (await p.text('[data-group="name"] [data-live="hit"] .t')) === 'Ёжики и секреты');
    await sleep(300);
    await p.shot('search-7-ё');

    // 7. переход к месту: находка «строка 12» старше хвоста снапшота — сессия откроется, история подгрузится, элемент подсвечен
    await p.type('[aria-label="Поиск"]', 'строка 12');
    await p.wait(() => document.querySelector('[data-group="text"] [data-live="hit"]') !== null && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results', 'находки «строка 12»', 20_000);
    const firstHit = await p.ev(() => ({ t: (document.querySelector('[data-group="text"] [data-live="hit"] .sn')?.textContent ?? '').slice(0, 40), item: document.querySelector('[data-group="text"] [data-live="hit"]')?.getAttribute('data-item') ?? '' }));
    await p.click('[data-group="text"] [data-live="hit"]');
    await p.wait((item: string) => document.querySelector(`[data-feed-id="${item}"]`)?.classList.contains('jump-flash') === true, 'сессия открыта и элемент подсвечен (история подгружена)', 30_000, firstHit.item);
    const jumped = await p.ev((item: string) => { const el = document.querySelector(`[data-feed-id="${item}"]`); const feed = document.querySelector('.feed'); return { text: (el?.textContent ?? '').slice(0, 30), count: document.querySelector('.feed')?.getAttribute('data-feed-count'), older: document.querySelector('[aria-label="Загрузить раньше"]') !== null, view: location.search.includes('view=session'), inView: feed !== null && el !== null && el.getBoundingClientRect().top >= feed.getBoundingClientRect().top - 2 }; }, firstHit.item);
    check('клик по старой находке: сессия «Порт 8790 и прокси» открыта, страницы истории подгружены (в ленте больше хвоста), элемент в кадре с подсветкой', jumped.view && /строка 12/.test(jumped.text) && Number(jumped.count) > 50 && jumped.inView, JSON.stringify(jumped));
    await p.shot('search-8-переход-к-элементу');
    await sleep(2600);

    // 8. ничего не нашлось — словами
    await p.click('.sni', 'Поиск');
    await p.wait(() => document.querySelector('[data-live="live-search"]') !== null, 'снова экран поиска', 10_000);
    await p.type('[aria-label="Поиск"]', 'ничего такого');
    await p.wait(() => document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'empty', 'пустой результат', 20_000);
    check('пустой результат — словами: «Ничего не нашлось»', /Ничего не нашлось/.test(await p.text('.sres')));
    await sleep(300);
    await p.shot('search-9-ничего');

    // 9. телефон: «Ещё → Поиск» по адресу, виды чипами, находки, клик — сессия открыта и элемент подсвечен
    const phone = await attach(390, 844, true);
    phoneTargetId = phone.id;
    watch(phone.p);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&ptab=m&pscreen=search` }, phone.p.sessionId);
    await phone.p.wait(() => document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'idle', 'телефон: экран поиска', 30_000);
    await phone.p.ev(async () => { await document.fonts.ready; });
    await sleep(500);
    await phone.p.type('[aria-label="Поиск"]', 'порт');
    await phone.p.wait(() => document.querySelectorAll('[data-group="step"] [data-live="hit"]').length === 1 && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results', 'телефон: находки по «порт»', 20_000);
    const ph = await phone.p.ev(() => ({ chips: [...document.querySelectorAll('.pchip')].map((c) => `${c.textContent}=${c.getAttribute('aria-pressed')}`), marks: document.querySelectorAll('[data-live="hit"] mark').length, step: document.querySelector('[data-group="step"] [data-live="hit"] .sn')?.textContent ?? '', more: document.querySelector('[data-live="search-more"]') !== null }));
    check('телефон: поиск по ?pscreen=search — виды чипами (все выбраны), те же группы с подсветкой, «Показать ещё»', ph.chips.join(' ') === 'Сессии=true Реплики=true Ответы=true Шаги=true' && ph.marks >= 30 && /порт открыт/.test(ph.step) && ph.more, JSON.stringify(ph).slice(0, 200));
    await sleep(300);
    await phone.p.shot('search-10-телефон');
    const phoneItem = await phone.p.ev(() => document.querySelector('[data-group="step"] [data-live="hit"]')?.getAttribute('data-item') ?? '') as string;
    await phone.p.click('[data-group="step"] [data-live="hit"]');
    try {
      await phone.p.wait((item: string) => document.querySelector(`[data-feed-id="${item}"]`)?.classList.contains('jump-flash') === true, 'телефон: сессия открыта, шаг подсвечен', 30_000, phoneItem);
    } catch (e) {
      await phone.p.shot('zz-телефон-переход-не-вышло');
      console.log('DBG телефон:', JSON.stringify(await phone.p.ev((item: string) => ({ item, feed: document.querySelectorAll('[data-feed-id]').length, has: document.querySelector(`[data-feed-id="${item}"]`) !== null, head: document.querySelector('.phead')?.textContent ?? '', search: location.search, jump: document.querySelector('.jump-flash') !== null }), phoneItem)));
      throw e;
    }
    check('телефон: клик по шагу — сессия открыта на вкладке «Лента», шаг в кадре с подсветкой', await phone.p.ev(() => location.search.includes('ptab=') || document.querySelector('.pfeed') !== null) && (await phone.p.text('.phead')).includes('Порт 8790'));
    await phone.p.shot('search-11-телефон-переход');
    check('ошибок в консоли страниц нет', errors.length === 0, errors.join(' | ').slice(0, 300));

    // 10. перезапуск хаба: индекс перестроен из журналов — пульт переподключился и находит прежнее
    await p.click('.sni', 'Поиск');
    await p.wait(() => document.querySelector('[data-live="live-search"]') !== null, 'экран поиска перед рестартом', 10_000);
    const old = hub;
    hub = null;
    await old!.server.close();
    await until('хаб закрыт', async () => !(await portOpen(hubPort)), 10_000);
    hub = await upHub(hubPort);
    await until('хаб снова слушает', async () => portOpen(hubPort), 10_000);
    await p.type('[aria-label="Поиск"]', 'контекст');
    await p.wait(() => document.querySelectorAll('[data-live="hit"]').length === 3 && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results', 'после рестарта хаба находки на месте', 45_000);
    check('перезапуск хаба: индекс перестроен из журналов, пульт переподключился — те же три находки', true);
    await p.shot('search-12-после-рестарта');

    // 11. хаб остановлен — «нет связи» словами, а не пустой список
    const last = hub;
    hub = null;
    await last!.server.close();
    await p.wait(() => document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'offline', 'нет связи', 30_000);
    check('хаба нет: состояние offline, «Нет связи с сервером» вместо пустого результата', /Нет связи с сервером/.test(await p.text('.sres')));
    await sleep(400);
    await p.shot('search-13-нет-связи');

    await cdp.send('Target.closeTarget', { targetId: phoneTargetId });
    await cdp.send('Target.closeTarget', { targetId });
    cdp.close();
  } finally {
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, 'SIGKILL'); } catch { /* уже вышел */ }
  }
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  await host.close();
  await sleep(300);
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
