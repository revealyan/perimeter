// Живые данные в пульте — стенд (срез 2, шаг 3, часть 3): настоящий хаб и хост движков (движок — подставной
// сценарий с карточкой разрешения), dev-сервер пульта и настоящий Chromium без окна. Открывает `?live=<адрес хаба>`:
// новая сессия репликой → карточка разрешения → «Разрешить» → шаги и ответ агента в ленте. Снимки — смотреть глазами.
//   npx tsx apps/web/scripts/live-shot.mts      снимки: ~/.cache/tmp/perimeter-stand/live
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/supervisor/src/panels/rbrowser.js';
import { startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { echo, fakeQuery, newIo } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/live');
mkdirSync(OUT, { recursive: true });
type InPage = (...args: never[]) => unknown;

/** Страница в Chromium: только то, что нужно сценарию (в e2e.mts свой класс, но тот модуль — сценарий, не библиотека). */
class Page {
  constructor(private readonly cdp: Cdp, private readonly sessionId: string) {}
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
  /** Клик по центру элемента (селектор + порядковый номер среди подходящих). */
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
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev((q: string) => { const el = document.querySelector(q) as HTMLTextAreaElement | null; if (!el) return false; el.focus(); return document.activeElement === el; }, sel);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text }, this.sessionId);
    await new Promise((r) => setTimeout(r, 300));
    const value = await this.ev((q: string) => (document.querySelector(q) as HTMLTextAreaElement | null)?.value ?? null, sel);
    if (value !== text) throw new Error(`текст не лёг в ${sel}: ${JSON.stringify(value)}`);
  }
}

const until = async (what: string, test: () => Promise<boolean> | boolean, ms = 30000): Promise<void> => {
  const end = Date.now() + ms;
  while (!(await test())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await new Promise((r) => setTimeout(r, 200)); }
};
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); });

// ─── хаб, хост движков, dev-сервер пульта ─────────────────────────────────────────────────────────────────────
const dir = mkdtempSync(join(tmpdir(), 'pm-live-shot-'));
const token = randomBytes(8).toString('hex');
const { host, url } = await startEngineHost({ port: 0, token, driver: { factory: () => fakeQuery(newIo(), (io) => echo(io, { steps: 10, stepMs: 250, ask: true })) } });
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
try {
  // devOrigins: страница пульта со 127.0.0.1:5174 — стенд (в продукте её пустит обратный прокси с ключом устройства)
  hub = await startHub({ port: 0, feedsDir: dir, version: 't', engine: { url, token }, devOrigins: true });
  const hubPort = Number(new URL(hub.server.url).port);
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);

  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  try {
    const cdp = await Cdp.connect(browser.wsUrl);
    const { targetId } = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const { sessionId } = (await cdp.send('Target.attachToTarget', { targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    const p = new Page(cdp, sessionId);
    const errors: string[] = [];
    cdp.on((e) => {
      if (e.sessionId !== sessionId) return;
      const q = e.params as { exceptionDetails?: { exception?: { description?: string }; text?: string }; type?: string; args?: Array<{ value?: unknown; description?: string }> };
      if (e.method === 'Runtime.exceptionThrown') errors.push(q.exceptionDetails?.exception?.description ?? q.exceptionDetails?.text ?? 'исключение');
      if (e.method === 'Runtime.consoleAPICalled' && q.type === 'error') errors.push((q.args ?? []).map((a) => String(a.value ?? a.description ?? '')).join(' '));
    });
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${encodeURIComponent(`ws://127.0.0.1:${hubPort}`)}` }, sessionId);
    try {
      await p.wait(() => !!document.querySelector('.win') && document.getElementById('root')!.childElementCount > 0, 'пульт смонтирован', 60000);
    } catch (e) {
      const info = await p.ev(() => ({ root: document.getElementById('root')?.childElementCount ?? -1, title: document.title, text: (document.body.innerText ?? '').slice(0, 300) }));
      console.log('DBG страница', JSON.stringify(info), 'ошибки', JSON.stringify(errors).slice(0, 900));
      throw e;
    }
    await p.ev(async () => { await document.fonts.ready; });
    await p.wait(() => document.querySelectorAll('textarea').length > 0, 'поле ввода');
    await p.shot('live-1-пусто');

    // реплика с экрана «новая сессия»: хаб заводит сессию, окно в неё переходит
    await p.type('textarea.ctext', 'поправь файл и расскажи');
    await p.click('[aria-label="Отправить"]');
    try {
      await p.wait(() => document.querySelectorAll('.you').length === 1, 'реплика в ленте (запись сервера)');
    } catch (e) {
      await p.shot('live-dbg-после-отправки');
      const info = await p.ev(() => ({ you: document.querySelectorAll('.you').length, sessions: document.querySelectorAll('[class*="sess"]').length, toast: document.querySelector('[class*="toast"]')?.textContent ?? null, url: location.search, main: (document.querySelector('main')?.innerText ?? '').slice(0, 400) }));
      console.log('DBG', JSON.stringify(info), 'ошибки', JSON.stringify(errors).slice(0, 600));
      throw e;
    }
    check('реплика ушла хабу и вернулась в ленту записью сервера', true);
    await p.wait(() => document.querySelectorAll('.perm').length === 1, 'карточка разрешения от настоящего движка');
    check('карточка разрешения из хаба показана', true);
    await p.shot('live-2-карточка');
    await p.click('.perm button', 'Разрешить');
    await p.wait(() => document.querySelectorAll('.perm').length === 0, 'карточка снята сервером');
    await p.wait(() => document.querySelectorAll('.agent').length >= 1, 'ответ агента в ленте');
    await new Promise((r) => setTimeout(r, 1500));
    await p.shot('live-3-ответ');
    const sid = await p.ev(() => new URLSearchParams(location.search).get('id')) as string;
    const text = await p.ev(() => document.querySelector('.agent')?.textContent ?? '');
    check('«Разрешить» ушло хабу: карточку снял сервер, ход дошёл до ответа', /ответ \d+ на «поправь файл и расскажи»/.test(text), text.slice(0, 80));
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));
    // настройки в живом режиме: «Общие» — сервер и это устройство из хаба, без строк макета (запуск при входе, обновления…)
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${encodeURIComponent(`ws://127.0.0.1:${hubPort}`)}&view=settings&section=general` }, sessionId);
    await p.wait(() => document.querySelector('[data-live="general"]') !== null, '«Общие» в живом режиме');
    // страница перезагружена — сервер («в работе …») придёт с event:hello нового соединения: ждём его, а не первый кадр
    await p.wait(() => /в работе/.test(document.querySelector('[data-live="general"]')?.textContent ?? ''), 'строка сервера с временем в работе', 10_000);
    await p.ev(async () => { await document.fonts.ready; });
    const general = await p.ev(() => document.querySelector('[data-live="general"]')?.textContent ?? '');
    check('«Общие»: версия сервера, время в работе, адрес и устройство — без «Запускать при входе»', /в работе/.test(general) && /127\.0\.0\.1:5174/.test(general) && !/Запускать при входе|Обновления/.test(general), general.slice(0, 120));
    await p.shot('live-4-общие');

    // телефон (390×844, iOS): та же сессия списком — модель вместо «VPS»; «Ещё» — сервер и устройство; «Настройки → Общие»
    const phoneTarget = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    const phoneSession = (await cdp.send('Target.attachToTarget', { targetId: phoneTarget.targetId, flatten: true })) as { sessionId: string };
    await cdp.send('Page.enable', {}, phoneSession.sessionId);
    await cdp.send('Runtime.enable', {}, phoneSession.sessionId);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } }, phoneSession.sessionId);
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, phoneSession.sessionId);
    await cdp.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', acceptLanguage: 'ru-RU,ru;q=0.9', platform: 'iPhone' }, phoneSession.sessionId);
    await cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }, phoneSession.sessionId);
    const ph = new Page(cdp, phoneSession.sessionId);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${encodeURIComponent(`ws://127.0.0.1:${hubPort}`)}` }, phoneSession.sessionId);
    await ph.wait(() => !!document.querySelector('.phone .plist') && document.querySelector('.plist')?.textContent?.includes('поправь файл и расскажи') === true, 'сессия списком на телефоне');
    await ph.ev(async () => { await document.fonts.ready; });
    const row = await ph.ev(() => document.querySelector('.phone .prow')?.textContent ?? '');
    check('телефон, список: у строки сессии модель вместо «VPS»', /по умолчанию/.test(row) && !/VPS/.test(row), row.slice(0, 80));
    await ph.shot('live-5-телефон-сессии');
    await ph.click('.ptab', 'Ещё');
    await ph.wait(() => document.querySelector('.pcard') !== null, '«Ещё»');
    const more = await ph.ev(() => document.querySelector('.pcard')?.textContent ?? '');
    check('телефон, «Ещё»: сервер и «Сессии 1 сессия»', /Сессии1 сессия|Сессии\s*1 сессия/.test(more.replace(/\s+/g, ' ')), more.slice(0, 80));
    await ph.click('.pni', 'Настройки');
    await ph.wait(() => document.querySelector('.pnav')?.textContent?.includes('Общие') === true, 'разделы настроек');
    await ph.click('.pni', 'Общие');
    await ph.wait(() => document.querySelector('[data-live="general"]') !== null, '«Общие» на телефоне');
    await new Promise((r) => setTimeout(r, 500));
    await ph.shot('live-6-телефон-общие');
    // удалить сессию из шапки (живой режим): подтверждение — «ок», хаб удалил, строка ушла из сайдбара, экран — «новая сессия»
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${encodeURIComponent(`ws://127.0.0.1:${hubPort}`)}&view=session&id=${sid}` }, sessionId);
    await p.wait(() => document.querySelector('.mhead button[aria-label="Удалить сессию"]') !== null, `кнопка «Удалить сессию» в шапке (sid=${sid}; ${(await p.ev(() => `${location.search} | шапка: ${document.querySelector('.mhead')?.textContent ?? 'нет'}`)).slice(0, 160)})`, 20000);
    await p.ev(() => { (window as unknown as { confirm: (m: string) => boolean }).confirm = () => true; return true; });
    await p.click('.mhead button[aria-label="Удалить сессию"]');
    await p.wait(() => document.querySelector('.mhead button[aria-label="Удалить сессию"]') === null && document.querySelector('.side .srow:not([data-live="no-sessions"])') === null && document.querySelector('[data-live="server"]') !== null, 'сессия удалена: строки нет, экран «новая сессия»', 20000);
    check('«Удалить сессию» из шапки: хаб удалил, строка ушла из сайдбара, экран — «новая сессия»', true);
    await p.shot('live-7-после-удаления');
    await cdp.send('Target.closeTarget', { targetId });
    await cdp.send('Target.closeTarget', { targetId: phoneTarget.targetId });
    cdp.close();
  } finally {
    try { const b = browser as unknown as { pid?: number; kill?: () => void }; if (b.kill) b.kill(); else if (b.pid) process.kill(-b.pid, "SIGKILL"); } catch { /* уже вышел */ }
  }
} catch (e) {
  check('прогон', false, String((e as Error).message));
} finally {
  const vitePid = vite?.pid;
  if (vitePid) { try { process.kill(-vitePid, 'SIGTERM'); } catch { /* уже вышел */ } }
  await hub?.server.close().catch(() => undefined);
  await host.close();
  rmSync(dir, { recursive: true, force: true });
}
for (const [name, ok, info] of results) console.log(`${ok ? '✓' : '✗'} ${name}${info ? ` — ${info}` : ''}`);
console.log(`снимки: ${OUT}`);
process.exit(results.every((r) => r[1]) ? 0 : 1);
