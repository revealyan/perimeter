// Стенд «харнесы в пульте» (этап 3, Э3-6): хост движков in-process с реестром харнесов (Codex — поддельный app-server,
// Gemini — не установлен, свой агент acp:fake — поддельный ACP), хаб с devOrigins, dev-сервер пульта и Chromium без окна.
// Сценарий: «Новая сессия» → пикер харнеса (Claude · Codex · Gemini CLI — не установлен · свой агент) → выбрать Codex →
// реплика → сессия codex: паспорт, размышления, текст, шаги (shell, apply_patch), итог, пометка Codex в шапке и сайдбаре →
// реплика «разреш» → карточка с вариантами Codex (снимок) → «До конца сессии» → ход доиграл, запись о решении → телефон:
// «Новая сессия» с выбором харнеса (снимок).
// Снимки — ~/.cache/tmp/perimeter-stand/harness, смотреть глазами.
//   npx tsx apps/web/scripts/harness-shot.mts      код выхода 0 — всё сошлось
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { Cdp, chromiumLauncher, findChromium } from '../../../packages/engine-host/src/panels/rbrowser.js';
import { startHub, type HubWithHost } from '../../../packages/hub/src/index.js';
import { AcpAgentFile, AcpRuntimes, CodexRuntimes, HarnessRegistry, startEngineHost, type EngineHost } from '../../../packages/engine-host/src/index.js';
import { TestClient, until } from '../../../packages/engine-host/src/testkit.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const OUT = join(homedir(), '.cache/tmp/perimeter-stand/harness');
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
  /** Печать в сфокусированное поле: keyDown с текстом на символ; '\\r' — Enter. */
  async type(text: string): Promise<void> {
    for (const ch of text) {
      if (ch === '\r') {
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' }, this.sessionId);
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 }, this.sessionId);
        continue;
      }
      const code = /[a-z0-9]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : undefined;
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) }, this.sessionId);
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) }, this.sessionId);
    }
  }
  text(sel: string): Promise<string> { return this.ev((q: string) => (document.querySelector(q) as HTMLElement | null)?.textContent ?? '', sel); }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const portOpen = (port: number): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host: '127.0.0.1' }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// ─── временные данные: CODEX_HOME, FAKE_ACP_HOME и harness.json — в своей папке ───
const dir = mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-harness-shot-'));
const codexHome = join(dir, 'codex');
const acpHome = join(dir, 'acp');
const fakeCodex = join(repo, 'packages/engine-host/scripts/fake-codex-app-server.mjs');
const fakeAcp = join(repo, 'packages/engine-host/scripts/fake-acp-agent.mjs');
writeFileSync(join(dir, 'harness.json'), JSON.stringify({ version: 1, agents: [{ id: 'fake', name: 'Фейковый агент', command: ['node', fakeAcp, '--acp'], env: { FAKE_ACP_NAME: 'fake-agent' } }] }));
const token = randomBytes(8).toString('hex');

const agents = () => agentsFile.load();
const agentsFile = new AcpAgentFile(join(dir, 'harness.json'));
const harnesses = new HarnessRegistry({ env: { PERIMETER_CODEX_BIN: `node "${fakeCodex}"` }, sdkVersion: () => undefined, agents });
const codex = new CodexRuntimes({ codexHome: () => codexHome, bin: [process.execPath, fakeCodex], env: { FAKE_CODEX_TICK_MS: '40', FAKE_CODEX_LONG_MS: '30000' }, idleMs: 0, onStderr: () => undefined });
const acp = new AcpRuntimes({ bin: [process.execPath, fakeAcp], agents, env: () => ({ FAKE_ACP_HOME: acpHome, FAKE_ACP_TICK_MS: '40', FAKE_ACP_LONG_MS: '30000' }), idleMs: 0, onStderr: () => undefined });
const { host, url } = await startEngineHost({
  port: 0, token,
  driver: { factory: () => { throw new Error('стенд харнесов: фабрика Claude не нужна'); }, harnesses, runtimes: { get: (h, p) => codex.get(h, p) ?? acp.get(h, p), stop: async () => { await codex.stop(); await acp.stop(); } } },
});
let hub: HubWithHost | null = null;
let vite: ChildProcess | null = null;
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, info = '') => { results.push([name, ok, info]); };
let pageDebug: ((why: string) => Promise<void>) | null = null;

try {
  const hubPort = await freePort();
  vite = spawn(process.execPath, [join(repo, 'apps/web/scripts/stand.mjs')], { cwd: repo, stdio: 'ignore', detached: true });
  await until('dev-сервер пульта на 5174', () => portOpen(5174), 60000);
  hub = await startHub({ port: hubPort, feedsDir: join(dir, 'feeds'), version: 't', engine: { url, token }, devOrigins: true });
  // хост отвечает на probe версиями: ждём рукопожатия канала
  const c = await TestClient.open(`ws://127.0.0.1:${hubPort}`);
  await c.hello();
  const probe = await c.cmd({ type: 'cmd:harness.probe' });
  const list = (dataOf(probe)['harnesses'] as Array<{ id: string; installed: boolean }>) ?? [];
  check('probe через хаб: claude, codex (установлен), gemini (не установлен), acp:fake', list.map((h) => [h.id, h.installed]).join(',') === 'claude,true,codex,true,gemini,false,acp:fake,true', JSON.stringify(list.map((h) => [h.id, h.installed])));

  const chromium = findChromium();
  if (!chromium) throw new Error('не нашёл Chromium (PERIMETER_CHROMIUM — путь вручную)');
  const browser = await chromiumLauncher(chromium, { display: 'headless' })();
  let cdp: Cdp | null = null;
  let targetId = '';
  try {
    cdp = await Cdp.connect(browser.wsUrl);
    const t = (await cdp.send('Target.createTarget', { url: 'about:blank' })) as { targetId: string };
    targetId = t.targetId;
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
      const info = await p.ev(() => ({ url: location.href, text: (document.body.innerText ?? '').slice(-900), picker: document.querySelector('[data-pick="harness"]')?.outerHTML ?? null, perm: document.querySelector('.perm')?.outerHTML.slice(0, 900) ?? null })).catch((e: unknown) => ({ err: String(e) }));
      await p.shot('harness-fail').catch(() => '');
      console.log(`DBG ${why}: ${JSON.stringify(info)}\nDBG console: ${errors.join(' | ').slice(0, 800)}`);
    };
    const live = encodeURIComponent(`ws://127.0.0.1:${hubPort}`);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}&view=new` }, p.sessionId);
    // 1. новая сессия: пикер харнеса
    await p.wait(() => document.querySelector('[data-pick="harness"]') !== null, 'пикер харнеса на «новой сессии»', 30000);
    const pickText = await p.text('[data-pick="harness"]');
    check('«Новая сессия»: пикер харнеса рядом с моделью, по умолчанию Claude', /Claude/.test(pickText), pickText);
    await p.click('[data-pick="harness"]');
    await p.wait(() => document.querySelector('[aria-label="Харнес новой сессии"]') !== null, 'меню харнесов', 10000);
    const menu = await p.ev(() => [...document.querySelectorAll('[aria-label="Харнес новой сессии"] .mi')].map((e) => [e.querySelector('b')?.textContent, e.querySelector('.r')?.textContent, e.classList.contains('hot')])) as Array<[string, string, boolean]>;
    check('меню: Claude · Codex · Gemini CLI (не установлен) · Фейковый агент; Gemini выбрать нельзя', menu.length === 4 && menu[0]?.[0] === 'Claude Code' && menu[1]?.[0] === 'Codex' && /не установлен/.test(menu[2]?.[0] ?? '') && menu[3]?.[0] === 'Фейковый агент', JSON.stringify(menu));
    await sleep(400);
    const shot1 = await p.shot('harness-1-выбор-харнеса');
    await p.click('[aria-label="Харнес новой сессии"] .mi', 'Codex');
    await p.wait(() => document.querySelector('[data-pick="harness"][data-harness="codex"]') !== null, 'выбран Codex', 10000);
    await p.click('.ctext');
    await p.type('Сделай обзор и патч\r');
    await p.wait(() => /Codex/.test(document.querySelector('.mhead [data-live="harness"]')?.textContent ?? ''), 'сессия codex открыта: пометка Codex в шапке', 30000);
    const sid = await p.ev(() => new URLSearchParams(location.search).get('id') ?? '') as string;
    // ws-клиент стенда — подписчик сессии (элементы ленты — для проверок решений и шагов)
    await c.cmd({ type: 'cmd:session.subscribe', sessionId: sid });
    // ход доиграл — по словам хаба (итог хода в Normal-режиме ленты — служебная запись, может быть скрыта)
    await until('ход codex доиграл (сессия idle)', async () => ((await c.cmd({ type: 'cmd:session.list' }))['data'] as { sessions: Array<{ id: string; state: string }> }).sessions.some((x) => x.id === sid && x.state === 'idle'), 60000);
    await p.wait(() => [...document.querySelectorAll('.srow.on .evm')].some((e) => (e.getAttribute('data-harness') ?? '') === 'codex'), 'строка сессии в сайдбаре с пометкой Codex', 15000);
    await p.wait(() => document.querySelector('.steps') !== null, 'карточка шагов в ленте', 15000);
    const rowText = await p.ev(() => document.querySelector('.srow.on .evm')?.textContent ?? '') as string;
    const feedText = await p.text('.feed');
    check('сессия codex: размышления, текст, шаги shell и apply_patch; шапка и сайдбар с пометкой Codex', /Codex/.test(rowText) && /Размышление/.test(feedText) && /shell/.test(feedText) && /apply_patch/.test(feedText), `${rowText} · ${feedText.replace(/\s+/g, ' ').slice(0, 200)}`);
    await sleep(500);
    const shot2 = await p.shot('harness-2-сессия-codex-лента');

    // 2. карточка с вариантами Codex
    await p.click('.ctext');
    await p.type('Нужно разрешение на удаление dist\r');
    await p.wait(() => document.querySelector('.perm[data-harness="command"]') !== null, 'карточка команды Codex', 30000);
    const buttons = await p.ev(() => [...document.querySelectorAll('.perm .pa .btn')].map((e) => e.textContent)) as string[];
    check('карточка Codex: варианты сервера — «Разрешить · До конца сессии · Отклонить», заголовок от Codex', buttons.join('|') === 'Разрешить|До конца сессии|Отклонить' && /Команда удаляет файлы/.test(await p.text('.perm .why')), `${buttons.join('|')} · ${await p.text('.perm .why')}`);
    await sleep(400);
    const shot3 = await p.shot('harness-3-карточка-codex');
    await p.click('.perm .pa .btn', 'До конца сессии');
    await p.wait(() => document.querySelector('.perm') === null, 'карточка снята', 15000);
    await until('ход с карточкой доиграл (сессия idle)', async () => ((await c.cmd({ type: 'cmd:session.list' }))['data'] as { sessions: Array<{ id: string; state: string }> }).sessions.some((x) => x.id === sid && x.state === 'idle'), 60000);
    const decision = c.items('permission').find((i) => (i['data'] as { behavior?: string }).behavior === 'allow');
    check('«До конца сессии»: Codex получил acceptForSession (ход доиграл, shell выполнен), запись о решении в ленте', decision !== undefined && c.items('tool').some((i) => (i['data'] as { tool: string; status: string }).tool === 'shell' && (i['data'] as { status: string }).status === 'done'), decision ? JSON.stringify(decision['data']) : 'записи о решении нет');
    await sleep(500);
    const shot4 = await p.shot('harness-4-после-решения');

    // 3. телефон: «Новая сессия» с выбором харнеса
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }, p.sessionId);
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:5174/?live=${live}` }, p.sessionId);
    // телефон: вкладка «Сессии» → кнопка «Новая» → черновик новой сессии с выбором харнеса
    await p.wait(() => [...document.querySelectorAll('.phead .btn, .btn.primary')].some((e) => (e.textContent ?? '').includes('Новая')), 'телефон: список сессий с кнопкой «Новая»', 30000);
    await p.click('.btn.primary', 'Новая');
    await p.wait(() => document.querySelector('select[aria-label="Харнес новой сессии"]') !== null, 'телефон: выбор харнеса в новой сессии', 30000);
    const opts = await p.ev(() => [...document.querySelectorAll('select[aria-label="Харнес новой сессии"] option')].map((o) => [o.textContent, (o as HTMLOptionElement).disabled])) as Array<[string, boolean]>;
    check('телефон: <select> харнеса — Claude, Codex, Gemini (disabled), свой агент', opts.length === 4 && opts[2]?.[1] === true, JSON.stringify(opts));
    await sleep(600);
    const shot5 = await p.shot('harness-5-телефон-новая-сессия');
    await cdp.send('Emulation.clearDeviceMetricsOverride', {}, p.sessionId);
    check('ошибок в консоли страницы нет', errors.length === 0, errors.join(' | ').slice(0, 300));
    console.log(`снимки: ${[shot1, shot2, shot3, shot4, shot5].join(', ')}`);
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
