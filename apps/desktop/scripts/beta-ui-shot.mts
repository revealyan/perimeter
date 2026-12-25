// Стенд «новый интерфейс как продукт» (0.3.43, владелец 24.12) в настоящем Electron: Electron 45 под Xvfb
// (xvfb-run -a, --remote-debugging-port), изолированный HOME (без подключений и профилей владельца), окно — dev
// (vite :5173 из apps/desktop; поднят заранее или скриптом), пульт — сборка apps/web/dist в <webview> (app://perimeter).
// Бета — демо-сервер (packages/supervisor/scripts/demo-server.ts: настоящий WssServer + SessionManager, движок сценарный,
// без Claude Code и токенов), свой HOME. «Этот компьютер» — бета: с «новым интерфейсом» окно переключает транспорт на «порт»
// и запускает хаб-адаптер (main/beta-hub.mjs, настоящий hub-main.ts в режиме PERIMETER_UPSTREAM); для стенда хаб локальной
// среды направлен на демо-сервер (PERIMETER_BETA_UPSTREAM в окружении Electron — стендовый обход) — так пульт в webview
// показывает демо-сессии беты через настоящий адаптер в настоящем Electron. Стендовый VPS «Полигон (стенд)» — бета «без
// портов» на 127.0.0.1:1 (недоступен): под общим «новым» остаётся в старом со строкой в сайдбаре. Сценарий:
//   1. старый интерфейс: сайдбар беты, «Сессий нет»; «Настройки → Общие» — переключатель «Интерфейс: старый | новый»
//      (старый, подпись про «Стекло» и «без портов»); настройки «этого компьютера» — «бета | Perimeter v2» (два
//      варианта), транспорт «без портов» → снимки;
//   2. «Общие» → «новый»: **рабочий стол меняется сразу** — настройки закрыты, в рабочей области пульт (заглушка
//      «Пульт запускается…» с уведомлением под шапкой, пока хаб поднимается); транспорт → «порт» (прежний запомнан),
//      supervisor перезапущен с ним (8791 слушает), хаб «запущен · ws://127.0.0.1:8793» на демо-сервере; ключ 'new';
//      подсказка — **тостом внутри пульта** (один раз, perimeter:beta-ui-hint), уведомления старого окна нет;
//      стендовый VPS «без портов» — ui old + uiBlocked, хаба нет; hello уровня 2 → ack, 6 сессий демо;
//   3. пульт: шапка — тонкая строка («Этот компьютер ▾» + «…»), без адреса и состояния хаба, когда всё хорошо;
//      меню «…»: «Настройки приложения…», «Старый интерфейс», «Перезагрузить пульт», «Настройки этого компьютера…»
//      (последние — страница сервера с transport «порт» и выключенным «без портов»); список демо-сессий → сессия
//      «деплой на VPS» с карточкой разрешения → «Разрешить» → колонка «Изменения»/«Приложение» → терминал (echo) →
//      поиск → проекты → аккаунты → снимки; **30 сессий** (ws-клиент к демо-серверу, cmd:session.new) → список
//      скроллится: колесо по списку → первый видимый изменился → снимок;
//   4. «Настройки» пульта → «Общие»: первым блок «Приложение → Интерфейс: старый | новый» (через мост) → «старый» →
//      рабочий стол сменился обратно на старый **без старой страницы настроек** (хаб остановлен, транспорт вернулся,
//      клиент live, ключ 'old'); снова «Общие» → «новый» → пульт сразу, без второго тоста → снимки;
//   5. селектор сред в шапке → стендовый VPS «без портов»: старый интерфейс со строками «Этот компьютер: бета · новый
//      UI · открыть пульт →» и «без портов — старый интерфейс · настройки сервера →»; кнопка — на страницу сервера с
//      пометкой (хаб пережил смену среды) → «открыть пульт →» — снова пульт → снимки;
//   6. светлая тема пульта («Внешний вид → Тема: Светлая») и узкое окно (960×720 — минимум окна; пульт сам прячет сайдбар, кнопка в углу раскрывает) → снимки;
//   7. миграция: ключ старым видом ({"local":"new"}) → перезагрузка → общий 'new', ключ переписан, пульт сразу;
//      пустая карта → «old»; хаб от прошлой страницы после перезагрузки со «старым» окно гасит само (сверка видов).
// Всё останавливается по PID/группе (демо-сервер, vite — если поднял, Electron; окно закрывается само — хаб и supervisor
// тоже), прод 8790 не трогается. Код выхода 1 — что-то не сошлось.
// Запуск (из корня репозитория): npx tsx apps/desktop/scripts/beta-ui-shot.mts [порт cdp=9336] [папка] [--keep]

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection, createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { Cdp } from '../../../packages/supervisor/src/panels/rbrowser.js';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const cdpPort = Number(args.find((a) => /^\d+$/.test(a)) ?? 9336);
/** Папка стенда: своя (аргумент — сохраняется со снимками в <папка>/shots) или временная в TMPDIR (удаляется в конце). */
const own = args.find((a) => a.startsWith('/'));
const dir = own ?? mkdtempSync(join(process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir(), 'pm-beta-ui-shot-'));
mkdirSync(dir, { recursive: true });
/** Снимки: рядом с другими стендами (смотреть глазами); со своей папкой — в <папка>/shots. */
const OUT = own ? join(dir, 'shots') : join(homedir(), '.cache/tmp/perimeter-stand/beta-ui');
mkdirSync(OUT, { recursive: true });

let failed = false;
const check = (name: string, ok: boolean, detail = ''): void => {
  if (!ok) failed = true;
  console.log(`${ok ? '  ok  ' : 'FAIL  '}${name}${detail ? ` — ${detail}` : ''}`);
};
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const until = async <T,>(what: string, test: () => Promise<T | false | null | undefined> | T | false | null | undefined, ms = 30_000): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await test();
    if (v) return v as T;
    if (Date.now() > end) throw new Error(`не дождался: ${what}`);
    await sleep(200);
  }
};
const portOpenOn = (port: number, host: string): Promise<boolean> => new Promise((resolve) => { const s = createConnection({ port, host }); s.once('connect', () => { s.end(); resolve(true); }); s.once('error', () => resolve(false)); s.setTimeout(1000, () => { s.destroy(); resolve(false); }); });
const portOpen = (port: number): Promise<boolean> => portOpenOn(port, '127.0.0.1');
/** Слушает ли кто-то порт на loopback: IPv4 или IPv6 (vite из apps/desktop слушает только [::1]). */
const portOpenAny = async (port: number): Promise<boolean> => (await portOpenOn(port, '127.0.0.1')) || portOpenOn(port, '::1');
const freePort = (): Promise<number> => new Promise((resolve) => { const srv = createServer(); srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as { port: number }; srv.close(() => resolve(port)); }); });
/** Слушает ли кто-то порт на 127.0.0.1 по ss (наш — с именем процесса). */
const listenerOf = (p: number): string => {
  try { return execFileSync('ss', ['-ltnp'], { encoding: 'utf8' }).split('\n').find((l) => l.includes(`127.0.0.1:${p} `))?.replace(/\s+/g, ' ').trim() ?? ''; } catch { return ''; }
};

type Target = { id?: string; type: string; url: string; webSocketDebuggerUrl: string; title?: string };
const targets = async (): Promise<Target[]> => (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()) as Target[];
const evalIn = async (c: Cdp, js: string): Promise<unknown> => {
  const r = await c.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true });
  if (r['exceptionDetails']) throw new Error(`оценка не удалась: ${JSON.stringify(r['exceptionDetails']).slice(0, 400)} — ${js.slice(0, 120)}`);
  return (r['result'] as { value?: unknown })?.value;
};

// ─── процессы стенда ───
const procs: Array<{ name: string; proc: ChildProcess | null; pgid?: boolean }> = [];
const spawnLog = (name: string, cmd: string, argv: string[], o: { cwd?: string; env?: NodeJS.ProcessEnv; detached?: boolean } = {}): ChildProcess => {
  const log = openSync(join(dir, `${name}.log`), 'w');
  const proc = spawn(cmd, argv, { cwd: o.cwd ?? repo, env: { ...process.env, ...(o.env ?? {}) }, stdio: ['ignore', log, log], detached: o.detached ?? false });
  const entry: { name: string; proc: ChildProcess | null; pgid?: boolean } = { name, proc, pgid: o.detached };
  procs.push(entry);
  proc.once('exit', () => { entry.proc = null; });
  return proc;
};
/** Убить процесс и его потомков (демо-сервер поднимает спящих детей снарядов; xvfb-run — Xvfb и electron). */
const killTree = (pid: number, signal: NodeJS.Signals): void => {
  const kids = (p: number): number[] => { try { return execFileSync('pgrep', ['-P', String(p)]).toString().trim().split('\n').filter(Boolean).map(Number); } catch { return []; } };
  for (const k of kids(pid)) killTree(k, signal);
  try { process.kill(pid, signal); } catch { /* уже вышел */ }
};
const stopAll = (): void => {
  for (const { name, proc, pgid } of procs.reverse()) {
    if (!proc || proc.exitCode !== null) continue;
    try {
      if (pgid && proc.pid) process.kill(-proc.pid, 'SIGTERM'); else proc.kill('SIGTERM');
      console.log(`   остановлен ${name} (pid ${proc.pid})`);
    } catch { /* уже вышел */ }
  }
};

/** Пульт в webview — своя цель CDP: evaluate, клики по центру элемента, печать, колесо, снимок. */
class Guest {
  private constructor(readonly cdp: Cdp) {}
  static async open(): Promise<Guest> {
    const t = await until('цель webview (пульт)', async () => (await targets().catch(() => [])).find((x) => x.type === 'webview' && x.url.startsWith('app://')), 60_000);
    return new Guest(await Cdp.connect(t.webSocketDebuggerUrl));
  }
  async ev(js: string): Promise<any> {
    const r = (await this.cdp.send('Runtime.evaluate', { expression: js, awaitPromise: true, returnByValue: true })) as { result?: { value?: unknown }; exceptionDetails?: { exception?: { description?: string }; text?: string } };
    if (r.exceptionDetails) throw new Error(`пульт бросил: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text} — ${js.slice(0, 120)}`);
    return r.result?.value;
  }
  async wait(js: string, what: string, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await this.ev(js))) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(100); }
  }
  /** true — условие выполнено (за ms), false — нет; без исключения. */
  async gone(js: string, ms: number): Promise<boolean> {
    const end = Date.now() + ms;
    while (!(await this.ev(js))) { if (Date.now() > end) return false; await sleep(100); }
    return true;
  }
  async shot(name: string): Promise<void> {
    const r = (await this.cdp.send('Page.captureScreenshot', { format: 'png' })) as { data: string };
    writeFileSync(join(OUT, name), Buffer.from(r.data, 'base64'));
    console.log('   guest shot', name);
  }
  /** Точка центра первого элемента (селектор + подстрока текста). */
  async point(sel: string, text?: string): Promise<{ x: number; y: number } | null> {
    return this.ev(`(() => { const els = [...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => ${text === undefined ? 'true' : `(e.textContent ?? '').includes(${JSON.stringify(text)})`}); const el = els[0]; if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`) as Promise<{ x: number; y: number } | null>;
  }
  /** Клик по центру первого элемента (селектор + подстрока текста) — настоящей мышью: пульт слушает pointer-события. */
  async click(sel: string, text?: string): Promise<void> {
    const pt = await this.point(sel, text);
    if (!pt) throw new Error(`в пульте нет элемента ${sel}${text ? ` с текстом «${text}»` : ''}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
  }
  /** Колесо над первым элементом (селектор + подстрока текста). */
  async wheel(sel: string, deltaY: number, text?: string): Promise<void> {
    const pt = await this.point(sel, text);
    if (!pt) throw new Error(`в пульте нет элемента ${sel}${text ? ` с текстом «${text}»` : ''}`);
    await this.cdp.send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: pt.x, y: pt.y, deltaX: 0, deltaY });
  }
  async type(sel: string, text: string): Promise<void> {
    const ok = await this.ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.focus(); return document.activeElement === el; })()`);
    if (!ok) throw new Error(`не смог сфокусировать ${sel}`);
    await this.cdp.send('Input.insertText', { text });
    await sleep(300);
  }
  /** Печать в сфокусированный терминал (keyDown с текстом на символ); '\\r' — Enter. */
  async typeKeys(text: string): Promise<void> {
    for (const ch of text) {
      if (ch === '\r') {
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
        continue;
      }
      const code = /[a-z0-9]/i.test(ch) ? ch.toUpperCase().charCodeAt(0) : undefined;
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) });
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, ...(code !== undefined ? { windowsVirtualKeyCode: code, nativeVirtualKeyCode: code } : {}) });
    }
  }
  /** Клавиша (Escape, Enter) в пульт. */
  async key(name: 'Escape' | 'Enter' | 'ArrowDown' | 'ArrowUp'): Promise<void> {
    const code = name === 'Escape' ? 27 : name === 'Enter' ? 13 : name === 'ArrowDown' ? 40 : 38;
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: name, code: name, windowsVirtualKeyCode: code });
    await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code: name, windowsVirtualKeyCode: code });
  }
  text(sel: string): Promise<string> { return this.ev(`(document.querySelector(${JSON.stringify(sel)})?.textContent ?? '')`); }
  screen(): Promise<string> { return this.ev(`[...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\\n')`); }
  close(): void { this.cdp.close(); }
}

/** Клиент на настоящем сокете: к хабу-адаптеру (уровень 2: hello → ack, список сессий беты) или к демо-серверу (уровень 1: заводить сессии). */
class Client {
  private n = 0;
  private pending = new Map<string, { res: (f: Record<string, unknown>) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }>();
  private constructor(readonly ws: WebSocket) {
    ws.on('message', (d) => {
      const f = JSON.parse(String(d)) as Record<string, unknown>;
      const p = typeof f['id'] === 'string' ? this.pending.get(f['id']) : undefined;
      if (!p) return;
      clearTimeout(p.timer);
      this.pending.delete(f['id'] as string);
      p.res(f);
    });
  }
  static open(url: string): Promise<Client> { return new Promise((res, rej) => { const ws = new WebSocket(url); ws.once('open', () => res(new Client(ws))); ws.once('error', rej); }); }
  cmd(frame: object): Promise<Record<string, unknown>> {
    const id = `w${++this.n}`;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { if (this.pending.delete(id)) rej(new Error(`нет ответа на ${JSON.stringify(frame).slice(0, 120)}`)); }, 15_000);
      this.pending.set(id, { res, rej, timer });
      this.ws.send(JSON.stringify({ v: 1, ts: Date.now(), id, ...frame }));
    });
  }
  close(): void { this.ws.close(); }
}
const dataOf = (f: Record<string, unknown>): Record<string, unknown> => (f['data'] as Record<string, unknown>) ?? {};

// стендовый VPS (бета «без портов», 127.0.0.1:1 — недоступен): под общим «новым» остаётся в старом — строка в сайдбаре
const STAND_VPS = 'Полигон (стенд)';
/** Подсказка первого включения — тостом в пульте (GeneralSettings.BETA_UI_FIRST). */
const FIRST_TOAST = 'Новый интерфейс включён — это пульт. Вернуть прежний: Настройки → Общие → Интерфейс';
/** Сессий поверх демо-шести для шага «список скроллится». */
const MANY = 30;
const localState = join(repo, '.local-state.json'); // dev: реестр локальной среды — сюда; убираем в конце

const startedAt = Date.now();
let cdp: Cdp | null = null;
let demo: ChildProcess | null = null;
let demoPid = 0;
let viteStarted = false;
let demoPort = 0;

try {
  // сборка пульта (свежая) — окно отдаёт apps/web/dist схемой app://perimeter
  execFileSync('npx', ['vite', 'build'], { cwd: join(repo, 'apps/web'), stdio: 'ignore' });

  // демо-сервер беты: свой HOME, свой порт, без чужих сессий; корень панелей — репозиторий
  mkdirSync(join(dir, 'home-demo'), { recursive: true });
  demoPort = await freePort();
  demo = spawn(process.execPath, [join(repo, 'node_modules/tsx/dist/cli.mjs'), join(repo, 'packages/supervisor/scripts/demo-server.ts')], {
    cwd: repo, stdio: 'ignore', detached: true,
    env: { ...process.env, HOME: join(dir, 'home-demo'), PERIMETER_PORT: String(demoPort), PERIMETER_DEV_ORIGINS: '1', DEMO_FOREIGN: '0', DEMO_ROOT: repo },
  });
  demoPid = demo.pid ?? 0;
  await until('демо-сервер беты слушает порт', () => portOpen(demoPort), 60_000);
  check(`демо-сервер беты на 127.0.0.1:${demoPort} (сценарный движок, без Claude Code)`, await portOpen(demoPort));

  // vite окна: поднят заранее (:5173) или скриптом — именно из apps/desktop (там свой vite 8)
  if (!(await portOpenAny(5173))) {
    // группа процессов: npx → node vite; останавливаем группу (иначе ребёнок vite остаётся на :5173)
    spawnLog('vite', 'npx', ['vite', 'dev', '--config', 'renderer/vite.config.ts'], { cwd: join(repo, 'apps/desktop'), detached: true });
    await until('vite окна на 5173', () => portOpenAny(5173), 60_000);
    viteStarted = true;
  }
  // Electron под Xvfb: изолированный HOME, CDP; PERIMETER_BETA_UPSTREAM — хаб «этого компьютера» направляем на демо-сервер
  const home = join(dir, 'home');
  // повторный запуск в ту же папку: профиль окна — пустой (localStorage прошлого прогона не должен ничего включать)
  rmSync(home, { recursive: true, force: true });
  mkdirSync(home, { recursive: true });
  const electron = join(repo, 'node_modules', 'electron', 'dist', 'electron');
  if (!existsSync(electron)) throw new Error(`нет ${electron}`);
  spawnLog('electron', 'xvfb-run', ['-a', '-s', '-screen 0 1600x1000x24', electron, 'apps/desktop', `--remote-debugging-port=${cdpPort}`], { env: { HOME: home, PERIMETER_DEV_URL: 'http://localhost:5173', PERIMETER_BETA_UPSTREAM: `ws://127.0.0.1:${demoPort}` }, detached: true });
  const mainTarget = await until('Electron открыл CDP (главная страница)', async () => (await targets().catch(() => [])).find((t) => t.type === 'page' && !t.url.startsWith('app://')), 60_000);
  cdp = await Cdp.connect(mainTarget.webSocketDebuggerUrl);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await sleep(2500);
  const str = async (js: string): Promise<string> => String(await evalIn(cdp!, js) ?? '');
  const shot = async (name: string): Promise<void> => {
    const r = await cdp!.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, name), Buffer.from(String(r['data']), 'base64'));
    console.log('shot', name);
  };
  /**
   * Узкое окно: Electron не отдаёт Browser.setWindowBounds (его CDP — уровень страницы), поэтому макет окна сжимаем
   * эмуляцией размеров страницы (Emulation.setDeviceMetricsOverride) — webview пульта сжимается вместе с макетом и
   * снимок выходит в новых размерах; null — вернуть настоящие.
   */
  const setWindowSize = async (size: { width: number; height: number } | null): Promise<void> => {
    if (size === null) { await cdp!.send('Emulation.clearDeviceMetricsOverride'); return; }
    await cdp!.send('Emulation.setDeviceMetricsOverride', { ...size, deviceScaleFactor: 1, mobile: false });
  };
  const windowSize = async (): Promise<{ w: number; h: number }> => ({ w: Number(await str('window.innerWidth')), h: Number(await str('window.innerHeight')) });
  const hubStatus = async (): Promise<string> => str(`window.perimeterIPC.betaHubStatus('local').then((v) => v.status)`);
  const betaStatus = async (): Promise<string> => str(`window.perimeterIPC.localSupervisor()`);
  const ls = async (k: string): Promise<string> => str(`localStorage.getItem(${JSON.stringify(k)}) ?? 'null'`);
  const vpsId = async (): Promise<string> => str(`window.__connections.list.find((c) => c.kind === 'vps')?.id ?? ''`);
  const vpsHub = async (): Promise<string> => str(`window.__connections.list.find((c) => c.kind === 'vps')?.id ? window.perimeterIPC.betaHubStatus(window.__connections.list.find((c) => c.kind === 'vps').id).then((v) => v.status) : ''`);
  const openTab = async (tab: string): Promise<void> => {
    await evalIn(cdp!, `window.dispatchEvent(new CustomEvent('perimeter:command', { detail: ${JSON.stringify(`settings:${tab}`)} })); 'ok'`);
    await sleep(600);
  };
  const openGeneral = (): Promise<void> => openTab('general');
  const openLocalSettings = async (): Promise<void> => {
    await openTab('servers');
    // выбранная запись — «Этот компьютер» (в списке первым — стендовый VPS)
    await evalIn(cdp!, `(() => { const s = document.querySelector('.spage-env'); if (!s) return ''; const opts = [...s.options].map((o) => o.value); if (!opts.includes('local')) return ''; s.value = 'local'; s.dispatchEvent(new Event('change', { bubbles: true })); return 'ok'; })()`);
    await until('страница «этого компьютера» (переключатель продукта)', async () => (await str(`document.querySelector('.conn-product')?.getAttribute('data-local-product') ?? ''`)) !== '', 10_000);
  };
  /** «Настройки → Общие»: клик по варианту переключателя «Интерфейс» словами (старый | новый). */
  const pickUi = async (label: 'старый' | 'новый'): Promise<void> => {
    const ok = await str(`(() => { const b = [...document.querySelectorAll('[role="radiogroup"][aria-label="Интерфейс"] [role="radio"]')].find((x) => x.textContent === ${JSON.stringify(label)}); if (!b) return ''; b.click(); return 'ok'; })()`);
    if (ok !== 'ok') throw new Error(`в «Общих» нет варианта «${label}»`);
  };
  const generalUi = async (): Promise<string> => str(`document.querySelector('[role="radiogroup"][aria-label="Интерфейс"]')?.closest('[data-beta-ui]')?.getAttribute('data-beta-ui') ?? ''`);
  /** Подсказка «первый раз» уведомлением старого окна (так было до 0.3.43): сколько записей с ключом — теперь 0. */
  const hintNotes = async (): Promise<number> => Number(await str(`JSON.parse(localStorage.getItem('perimeter:notifications') ?? '[]').filter((n) => n.key === 'beta-ui-hint').length`));
  /** Старый интерфейс в рабочей области: сайдбар старого окна, без webview. */
  const oldDesktop = async (): Promise<boolean> => (await str(`!!document.querySelector('.sidebar')`)) === 'true' && (await str(`!!document.querySelector('webview')`)) === 'false';
  /** Пульт в рабочей области: webview в DOM (заглушка «запускается» — раньше него), настройки закрыты. */
  const consoleShown = async (): Promise<boolean> => (await str(`!!document.querySelector('.v2-work webview.v2-webview')`)) === 'true' && (await str(`!!document.querySelector('.spage')`)) === 'false';
  /** Рабочая область — пульт: webview готов, в пульте — сессии демо. */
  const consoleUp = async (needle = 'деплой'): Promise<Guest> => {
    await until('webview в DOM', async () => (await str(`!!document.querySelector('webview.v2-webview')`)) === 'true', 30_000);
    const g = await Guest.open();
    try {
      await g.wait(`document.body && document.body.innerText.includes(${JSON.stringify(needle)})`, `пульт подключился к хабу-адаптеру и показывает демо-сессии («${needle}»)`, 60_000);
      await until('webview готов (dom-ready)', async () => (await str(`!!document.querySelector('webview.v2-webview.is-ready')`)) === 'true', 30_000);
      return g;
    } catch (e) { g.close(); throw e; }
  };
  /** «Общие» старого окна → «новый»: настройки закрыть, пульт — сразу (onUiPicked → showConsole). */
  const toNew = async (): Promise<{ wsUrl: string; hubPort: number }> => {
    await openGeneral();
    await pickUi('новый');
    await until('хаб «запущен · ws://…»', async () => (await hubStatus()).startsWith('запущен · ws://'), 90_000);
  // следить за хабом до конца прогона: каждое изменение статуса — в лог стенда (если хаб упадёт среди шагов — видно когда)
  let hubSeen = await hubStatus();
  const hubWatch = setInterval(() => { void hubStatus().then((s) => { if (s !== hubSeen) { hubSeen = s; console.log(`   [хаб] ${new Date().toISOString().slice(11, 19)} статус: ${s}`); } }).catch(() => undefined); }, 400);
  hubWatch.unref?.();
    await until('пульт в рабочей области (webview в DOM, настройки закрыты)', consoleShown, 30_000);
    return (await evalIn(cdp!, `window.perimeterIPC.betaHubStatus('local')`)) as { wsUrl: string; hubPort: number };
  };
  const offlineRows = (): Promise<string> => str(`[...document.querySelectorAll('.env-offline')].map((e) => e.textContent).join(' | ')`);

  // ─── 1. старый интерфейс ───
  console.log('\n1. «Этот компьютер» — бета, старый интерфейс: сайдбар, «Общие» с переключателем, настройки');
  await evalIn(cdp!, `localStorage.setItem('perimeter:local-enabled','on'); localStorage.setItem('perimeter:local-product','beta'); localStorage.setItem('perimeter:local-transport','stdio'); localStorage.setItem('perimeter:notify','off'); localStorage.setItem('perimeter:env','local'); localStorage.removeItem('perimeter:local-transport-saved'); localStorage.removeItem('perimeter:beta-ui'); localStorage.removeItem('perimeter:beta-ui-hint'); localStorage.removeItem('perimeter:notifications'); 'ok'`);
  await str(`window.perimeterIPC.connections().then((l) => { if (!l.some((c) => c.name === ${JSON.stringify(STAND_VPS)})) return window.perimeterIPC.addConnection({ name: ${JSON.stringify(STAND_VPS)}, host: '127.0.0.1', port: 1, user: 'root', product: 'beta', transport: 'stdio' }).then(() => 'added'); return 'exists'; })`);
  await cdp.send('Page.reload');
  await sleep(800);
  await until('supervisor беты «запущен» (stdio)', async () => (await betaStatus()) === 'запущен', 60_000);
  check('локальный supervisor беты запущен (stdio, без порта)', (await betaStatus()) === 'запущен' && !(await portOpen(8791)), await betaStatus());
  await until('клиент беты подключился (старый интерфейс: сессии среды в сайдбаре)', async () => (await str(`window.__perimeterEnvs.get('local').status`)) === 'live', 30_000);
  await until('стендовый VPS «без портов» в списке', async () => (await vpsId()) !== '', 15_000);
  const oldList = await str(`JSON.stringify(window.__connections.list.map((c) => c.id + ':' + (c.ui ?? '-') + ':' + (c.uiBlocked ? 'blocked' : '') + ':' + (c.status ?? '')))`);
  check('записи: local (бета, old) и стендовый VPS (old, без пометки — общий «старый»)', oldList.includes('"local:old::') && /"c-[a-z0-9]+:old::/.test(oldList), oldList);
  check('ключ интерфейса пуст (по умолчанию старый), хаба-адаптера нет (никто порт 8793 не слушает)', (await ls('perimeter:beta-ui')) === 'null' && !(await portOpen(8793)) && (await hubStatus()) === 'не запущен');
  await sleep(1500);
  await shot('beta-ui-01-old.png');
  await openGeneral();
  await until('«Общие»: переключатель «Интерфейс»', async () => (await generalUi()) !== '', 10_000);
  const generalText = await str(`document.querySelector('.spage')?.textContent || ''`);
  check('«Общие»: radiogroup «Интерфейс» — старый | новый, выбран старый, подпись про «Стекло» и «без портов»', (await generalUi()) === 'old' && (await str(`[...document.querySelectorAll('[role="radiogroup"][aria-label="Интерфейс"] [role="radio"]')].map((b) => b.textContent).join('|')`)) === 'старый|новый' && generalText.includes('пульт «Стекло» поверх каждого сервера и «этого компьютера»; серверы с транспортом «без портов» остаются в старом'), generalText.replace(/\s+/g, ' ').slice(0, 300));
  check('«Общие»: пикера интерфейса нет ни на странице сервера, ни у «этого компьютера» — выбор один, здесь', (await str(`document.querySelector('[role="radiogroup"][aria-label="Интерфейс"]') !== null`)) === 'true');
  await sleep(600);
  await shot('beta-ui-02-general-old.png');
  await openLocalSettings();
  const settingsText = await str(`document.querySelector('.spage')?.textContent || ''`);
  check('настройки «этого компьютера»: выбор «бета | Perimeter v2» (два варианта), выбрана бета, транспорт «без портов»; подсказка про общий переключатель', settingsText.includes('Запускать supervisor на этом компьютере') && (await str(`[...document.querySelectorAll('.conn-product [role="radio"]')].map((b) => b.textContent).join('|')`)) === 'бета|Perimeter v2' && settingsText.includes('общий переключатель в «Настройки → Общие»') && settingsText.includes('кадры по строкам процесса'), settingsText.replace(/\s+/g, ' ').slice(0, 300));
  check('на странице серверов нет пикера «Интерфейс»', (await str(`[...document.querySelectorAll('[role="radiogroup"]')].some((g) => g.getAttribute('aria-label') === 'Интерфейс')`)) === 'false');
  await shot('beta-ui-03-settings-old.png');

  // ─── 2. «Общие» → «новый»: рабочий стол сразу ───
  console.log('\n2. «Общие» → «новый»: рабочий стол сразу — настройки закрыты, пульт в рабочей области (заглушка «запускается»), тост внутри пульта');
  await openGeneral();
  await until('«Общие»: переключатель «Интерфейс»', async () => (await generalUi()) === 'old', 10_000);
  await pickUi('новый');
  // настройки закрылись в тот же кадр; пульт показывает заглушку с уведомлением под шапкой, пока хаб поднимается
  await sleep(300);
  check('сразу после «новый»: настройки закрыты (нет .spage), сайдбар старого окна скрыт, в рабочей области — пульт (заглушка)', (await str(`!!document.querySelector('.spage')`)) === 'false' && (await str(`!!document.querySelector('.sidebar')`)) === 'false' && (await str(`!!document.querySelector('.work.v2-work')`)) === 'true', await str(`document.querySelector('.work')?.className ?? ''`));
  // что показывало окно, пока хаб поднимался: заглушка + уведомление под шапкой (собираем все варианты, снимок — при первом)
  const notices = new Set<string>();
  const titles = new Set<string>();
  let shotStarting = false;
  let hubAlreadyUp = false;
  {
    const end = Date.now() + 90_000;
    for (;;) {
      // сначала смотрим окно, потом хаб: иначе при быстром старте хаба заглшку не застать (первая проверка условия уже true)
      const n = await str(`document.querySelector('.v2notice')?.textContent ?? ''`);
      const h = await str(`document.querySelector('.v2-local h2')?.textContent ?? ''`);
      const up = (await hubStatus()).startsWith('запущен · ws://');
      if (n) { notices.add(n.replace(/\s+/g, ' ').trim()); titles.add(h); if (!shotStarting) { shotStarting = true; await shot('beta-ui-04-starting.png'); } }
      if (up) { hubAlreadyUp = notices.size === 0; break; }
      if (Date.now() > end) throw new Error('не дождался: хаб «запущен · ws://…»');
      await sleep(120);
    }
  }
  check('пока хаб поднимался: заглушка с уведомлением над пультом — «Пульт запускается — откроется здесь сам» (или «не запущен» с «Запустить», если статус ещё не пришёл), затем само исчезло', ([...notices].some((n) => /запускается|не запущен/.test(n)) || hubAlreadyUp) && (await str(`!!document.querySelector('.v2notice')`)) === 'false', [...notices].join(' / ') || (hubAlreadyUp ? '(хаб поднялся раньше первого опроса — заглушку не застали)' : '(уведомления не было)'));
  check('заглушка до хаба — словами («Пульт запускается…» / «Пульт не запущен»), без адреса и слова «хаб-адаптер»', ([...titles].length > 0 && [...titles].every((t) => /^Пульт (запускается|не запущен)/.test(t))) || hubAlreadyUp, [...titles].join(' / ') || '(не застали)');
  const hubView = (await evalIn(cdp!, `window.perimeterIPC.betaHubStatus('local')`)) as { status: string; wsUrl: string; hubPort: number; upstream: string };
  check('betaHubStatus: «запущен · ws://…», бета — демо-сервер (PERIMETER_BETA_UPSTREAM)', hubView.status.startsWith('запущен · ws://') && hubView.upstream === `ws://127.0.0.1:${demoPort}`, JSON.stringify(hubView));
  check(`порт хаба ${hubView.hubPort} слушает (процесс hub-main)`, (await listenerOf(hubView.hubPort)).includes('node') || (await portOpen(hubView.hubPort!)), await listenerOf(hubView.hubPort!));
  check('ключ интерфейса — "new" (один на всё)', (await ls('perimeter:beta-ui')) === 'new');
  check('транспорт локальной беты → «порт» (прежний «без портов» запомнан), supervisor перезапущен с ним', (await ls('perimeter:local-transport')) === 'tcp' && (await ls('perimeter:local-transport-saved')) === 'stdio');
  await until('supervisor беты «запущен» на порту 8791', async () => (await betaStatus()) === 'запущен' && (await portOpen(8791)), 60_000);
  check('локальный supervisor слушает 127.0.0.1:8791', await portOpen(8791));
  await until('пульт в рабочей области: webview в DOM, настройки закрыты', consoleShown, 30_000);
  check('рабочий стол сменился: пульт в webview в рабочей области, настройки закрыты (не «Общие» с выбранным «новый»)', await consoleShown() && (await generalUi()) === '');
  check('подсказка — не уведомлением старого окна: в журнале уведомлений записей с ключом нет', (await hintNotes()) === 0);
  // стендовый VPS «без портов»: остался в старом с пометкой, хаба у него нет
  await until('стендовый VPS «без портов»: ui old + uiBlocked', async () => (await str(`(() => { const c = window.__connections.list.find((x) => x.kind === 'vps'); return c ? String(c.ui) + '/' + String(c.uiBlocked) : ''; })()`)) === 'old/true', 10_000);
  check('стендовый VPS «без портов»: запись ui old + uiBlocked, хаб для него не запускался', (await vpsHub()) === 'не запущен', await vpsHub());
  // hello уровня 2 к хабу-адаптеру → ack proto 2; список — демо-сессии беты
  const c = await Client.open(hubView.wsUrl);
  const hello = await c.cmd({ type: 'cmd:hello', lastSeq: {}, proto: 2, client: { name: 'beta-ui-shot', version: '0' } });
  const feats = (dataOf(hello)['features'] as string[]) ?? [];
  check('hello уровня 2 → ack proto 2; возможности: хаб + бета (panels, rb, accounts), без session.transfer', hello['ok'] === true && dataOf(hello)['proto'] === 2 && ['subscribe', 'search', 'panels', 'rb', 'accounts'].every((f) => feats.includes(f)) && !feats.includes('session.transfer'), feats.join(','));
  await sleep(800);
  const list = await c.cmd({ type: 'cmd:session.list' });
  const sessions = (dataOf(list)['sessions'] as Array<{ id: string; name: string; state: string }>) ?? [];
  check('список сессий — демо-сервера беты: 6, «деплой на VPS» ждёт разрешения', sessions.length === 6 && sessions.some((s) => /деплой/.test(s.name) && s.state === 'waiting_permission'), sessions.map((s) => `${s.name}[${s.state}]`).join(' | '));
  c.close();
  const newList = await str(`JSON.stringify(window.__connections.list.map((c) => c.id + ':' + (c.ui ?? '-') + ':' + (c.hub ? c.hub.status : '-')))`);
  check('запись local: ui new, вид хаба в записи', newList.includes('"local:new:запущен · ws://'), newList);
  check('клиент беты к «этому компьютеру» не подключается', (await str(`window.__perimeterEnvs.get('local').status`)) !== 'live', await str(`window.__perimeterEnvs.get('local').status`));
  check('когда всё хорошо: шапка без адреса и состояния хаба (нет .v2bar-status), без уведомления под шапкой', (await str(`!!document.querySelector('.v2bar-status')`)) === 'false' && (await str(`!!document.querySelector('.v2notice')`)) === 'false');
  // тост подсказки — внутри пульта, один раз: его забирает первый ответ моста (perimeter:ui.get) после handshake
  await until('webview в DOM', async () => (await str(`!!document.querySelector('webview.v2-webview')`)) === 'true', 30_000);
  let g = await Guest.open();
  try {
    await g.wait(`document.querySelector('.toast') !== null`, 'тост подсказки внутри пульта (perimeter:ui.get → toast)', 30_000);
    const toast = (await g.text('.toast')).trim();
    check('подсказка — тостом внутри пульта: «Новый интерфейс включён — это пульт. Вернуть прежний: Настройки → Общие → Интерфейс»', toast === FIRST_TOAST && (await ls('perimeter:beta-ui-hint')) === 'on', toast);
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await shot('beta-ui-05-console-toast.png');
    await g.gone(`document.querySelector('.toast') === null`, 9000).then((v) => check('тост гаснет сам (6 с)', v));
    // ─── 3. пульт в webview на хабе-адаптере ───
    console.log('\n3. пульт без шапки окна (25.12): среда — селектором в сайдбаре пульта, демо-сессии беты, карточка, терминал, поиск, проекты, аккаунты, 30 сессий и прокрутка');
    const src = await str(`document.querySelector('webview')?.getAttribute('src') || ''`);
    // envs — список сред пульту: «этот компьютер» (бета с «новым», local) и стендовый VPS «без портов» (ui old + blocked)
    // у записи «этого компьютера» продукта нет (бета по умолчанию) — поле не пишем
    const envsJson = encodeURIComponent(JSON.stringify([{ id: 'local', name: 'Этот компьютер', ui: 'new', local: true }, { id: await vpsId(), name: STAND_VPS, ui: 'old', blocked: true, product: 'beta' }]));
    check('адрес пульта: live — хаб-адаптер, server — имя записи, bridge=local&conn=local, envs=<json> (локальная + VPS «без портов» серым)', src === `app://perimeter/index.html?live=${encodeURIComponent(hubView.wsUrl)}&server=${encodeURIComponent('Этот компьютер')}&bridge=local&conn=local&env=${encodeURIComponent('Этот компьютер')}&envs=${envsJson}`, src);
    check('раздел хранения persist:v2-local', (await str(`document.querySelector('webview')?.getAttribute('partition') || ''`)) === 'persist:v2-local');
    check('сайдбар беты в окне скрыт (пульт со своим сайдбаром занимает рабочую область)', (await str(`!!document.querySelector('.sidebar')`)) === 'false');
    // шапки окна нет: ни селектора сред, ни меню «…»; webview занимает всю высоту рабочей области
    const work = JSON.parse(await str(`(() => { const w = document.querySelector('.v2-work'); const v = document.querySelector('webview'); const r = w?.getBoundingClientRect(); const vr = v?.getBoundingClientRect(); return JSON.stringify({ header: !!document.querySelector('.v2-work > header, .v2bar, .v2menu'), sel: !!document.querySelector('.v2-work select'), env: w?.getAttribute('data-env'), wh: r?.height, vh: vr?.height, wy: r?.top, vy: vr?.top }); })()`)) as { header: boolean; sel: boolean; env: string; wh: number; vh: number; wy: number; vy: number };
    check('шапки окна нет: ни <header>, ни селектора, ни меню «…»; webview от верха до низа рабочей области', !work.header && !work.sel && work.env === 'local' && Math.abs(work.vh - work.wh) < 2 && Math.abs(work.vy - work.wy) < 2, JSON.stringify(work));
    await g.wait(`document.querySelectorAll('.side .srow').length >= 5`, 'сайдбар пульта: сессии беты', 20_000);
    const rows = (await g.ev(`[...document.querySelectorAll('.side .srow')].map((e) => (e.textContent ?? '').slice(0, 40))`)) as string[];
    check('пульт: список демо-сессий беты через адаптер', rows.length >= 5 && rows.some((r) => /деплой/.test(r)), rows.join(' | ').slice(0, 200));
    // среда — вверху сайдбара пульта: «Этот компьютер ▾» на месте ветки/сервера, кнопка скрытия — справа от неё
    const env = JSON.parse(await g.ev(`(() => { const b = document.querySelector('.senv [data-live="env-pick"], [data-live="env-pick"] .senv-btn') ?? document.querySelector('.senv-btn'); const r = b?.getBoundingClientRect(); const stg = document.querySelector('.stg')?.getBoundingClientRect(); return JSON.stringify({ name: document.querySelector('.senv-btn .pick-nm')?.textContent ?? '', env: document.querySelector('[data-live="env-pick"]')?.getAttribute('data-env') ?? '', icon: document.querySelector('.senv-btn .ic')?.className ?? '', y: r?.top, x: r?.left, stgX: stg?.left, stgY: stg?.top, navY: document.querySelector('.snav')?.getBoundingClientRect().top, expanded: b?.getAttribute('aria-expanded') }); })()`)) as { name: string; env: string; icon: string; y: number; x: number; stgX: number; stgY: number; navY: number; expanded: string };
    check('среда — вверху сайдбара пульта: «Этот компьютер ▾» с иконкой ноутбука (data-env local), строка в полосе кнопки скрытия, разделы — ниже', env.name === 'Этот компьютер' && env.env === 'local' && /ic-laptop/.test(env.icon) && env.y < 45 && env.x < 20 && env.stgX > env.x + 100 && Math.abs(env.stgY - env.y) < 20 && env.navY > env.y + 20, JSON.stringify(env));
    await sleep(700);
    await shot('beta-ui-06-console-list.png');
    // меню среды: «Этот компьютер» (выбран) и «Полигон (стенд)» — серым «без портов — старый интерфейс», не выбирается; Esc закрывает
    await g.click('.senv-btn');
    await g.wait(`document.querySelector('[role="menu"][aria-label="Среда приложения"]') !== null`, 'меню среды открыто', 5_000);
    const envItems = JSON.parse(await g.ev(`(() => { const m = document.querySelector('[role="menu"][aria-label="Среда приложения"]'); return JSON.stringify({ items: [...m.querySelectorAll('[role="menuitem"]')].map((e) => ({ text: e.querySelector('b')?.firstChild?.textContent ?? '', dis: e.disabled || e.getAttribute('aria-disabled') === 'true', right: e.querySelector('.r')?.textContent ?? '', hint: e.querySelector('.menu-hint')?.textContent ?? '', hot: e.classList.contains('hot'), icon: e.querySelector('.ic')?.className ?? '', tip: e.getAttribute('title') ?? '' })), open: document.querySelector('.senv-btn')?.getAttribute('aria-expanded'), focused: document.activeElement?.getAttribute('role') }); })()`)) as { items: Array<{ text: string; dis: boolean; right: string; hint: string; hot: boolean; icon: string; tip: string }>; open: string; focused: string };
    check('меню среды: «Этот компьютер» (выбран, ноутбук) и «Полигон (стенд)» — disabled, серым, справа «без портов — старый интерфейс», подсказка про транспорт «порт»; меню открылось с фокусом на пункте', envItems.items.length === 2 && envItems.items[0]!.text === 'Этот компьютер' && envItems.items[0]!.hot && !envItems.items[0]!.dis && /ic-laptop/.test(envItems.items[0]!.icon) && envItems.items[1]!.text === STAND_VPS && envItems.items[1]!.dis && envItems.items[1]!.hint === 'без портов — старый интерфейс' && /ic-server/.test(envItems.items[1]!.icon) && /порт/.test(envItems.items[1]!.tip) && envItems.open === 'true' && envItems.focused === 'menuitem', JSON.stringify(envItems));
    await sleep(400);
    await shot('beta-ui-07-menu.png');
    // клик по серому — ничего: окно на пульте, тоста нет
    await g.click('[role="menu"][aria-label="Среда приложения"] .mi.dis');
    await sleep(400);
    check('серый «Полигон (стенд)» не выбирается: меню открыто, окно на пульте', (await g.ev(`document.querySelector('[role="menu"][aria-label="Среда приложения"]') !== null && document.querySelector('.toast') === null`)) === true && (await consoleShown()));
    await g.key('Escape');
    await g.wait(`document.querySelector('[role="menu"][aria-label="Среда приложения"]') === null`, 'Esc закрыл меню среды', 5_000);
    check('Esc закрывает меню среды и возвращает фокус кнопке', (await g.ev(`document.activeElement === document.querySelector('.senv-btn')`)) === true);
    // «Настройки этого компьютера…» — теперь из пульта: Настройки → Общие → Приложение → Среда → «Настроить…» → страница сервера окна
    await g.click('.spill');
    await g.wait(`document.querySelector('[data-live="env-settings"]') !== null`, '«Общие» пульта: блок «Приложение» со строкой «Среда»', 20_000);
    const appRows0 = (await g.ev(`(() => { const page = document.querySelector('[data-live="general"]'); return { heads: [...page.querySelectorAll('h2.sec')].map((h) => h.textContent).slice(0, 2), titles: [...page.querySelectorAll('.set b')].map((b) => b.textContent).slice(0, 5), env: page.querySelector('[data-live="env-settings"]')?.closest('.set')?.querySelector('.st')?.textContent ?? '' }; })()`)) as { heads: string[]; titles: string[]; env: string };
    check('«Общие» пульта: блок «Приложение» — Интерфейс, Тема и палитра, Среда («Этот компьютер»), Настройки приложения…, Перезагрузить пульт', appRows0.heads[0] === 'Приложение' && appRows0.titles.join('|') === 'Интерфейс|Тема и палитра|Среда|Настройки приложения…|Перезагрузить пульт' && appRows0.env === 'Этот компьютер', JSON.stringify(appRows0));
    await g.click('[data-live="env-settings"]');
    g.close();
    await until('страница сервера «этого компьютера»', async () => (await str(`!!document.querySelector('.spage') && !!document.querySelector('.conn-product')`)) === 'true' && (await str(`document.querySelector('.conn-product')?.getAttribute('data-local-product') ?? ''`)) !== '', 10_000);
    const newSettings = await str(`document.querySelector('.spage')?.textContent || ''`);
    check('«Среда → Настроить…» → страница сервера окна: «бета | Perimeter v2» (два), data-beta-ui new, подсказка про пульт', (await str(`[...document.querySelectorAll('.conn-product [role="radio"]')].map((b) => b.textContent).join('|')`)) === 'бета|Perimeter v2' && (await str(`document.querySelector('.conn-product')?.getAttribute('data-beta-ui')`)) === 'new' && newSettings.includes('новый пульт в рабочей области'));
    check('транспорт «порт», «без портов» выключен с подсказкой', (await str(`document.querySelector('.conn-transport:not(.conn-product) [role="radio"][aria-checked="true"]')?.textContent`)) === 'порт' && (await str(`document.querySelector('.conn-transport:not(.conn-product) [role="radio"][aria-checked="false"][disabled]')?.textContent`)) === 'без портов', await str(`[...document.querySelectorAll('.conn-transport:not(.conn-product) [role="radio"]')].map((b) => b.textContent + (b.disabled ? '(выкл)' : '')).join('|')`));
    check('подсказка: адаптеру нужен порт (ws://127.0.0.1:8791), на старом интерфейсе транспорт вернётся', newSettings.includes('адаптер подключается к supervisor’у по ws://127.0.0.1:8791') && newSettings.includes('транспорт вернётся прежним'), newSettings.replace(/\s+/g, ' ').slice(300, 700));
    await shot('beta-ui-08-this-computer.png');
    // Escape в настройках окна — снова пульт: страница настроек подменяла рабочую область, webview пересоздан (новая цель CDP);
    // хаб при этом не перезапускался — тот же адрес
    await evalIn(cdp!, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
    await until('настройки закрыты — снова пульт', async () => (await consoleShown()) && (await str(`!!document.querySelector('.spage')`)) === 'false', 10_000);
    g = await consoleUp();
    check('Escape в настройках окна — снова пульт на том же хабе (адрес не менялся, перезапуска не было)', (await hubStatus()).startsWith('запущен · ws://') && (await str(`document.querySelector('webview')?.getAttribute('src') || ''`)).includes(encodeURIComponent(hubView.wsUrl)) && (await g.ev(`document.querySelectorAll('.side .srow').length`)) >= 5, await hubStatus());
    // данные хаба — в папке профиля окна
    const hubData = join(home, '.config', 'Perimeter', 'beta-hub', 'local');
    check('данные хаба: <userData>/beta-hub/local (feeds)', existsSync(join(hubData, 'feeds')), hubData);

    // сессия «деплой на VPS»: карточка разрешения → «Разрешить»
    await g.click('.side .srow', 'деплой');
    await g.wait(`document.querySelector('.perm') !== null`, 'карточка разрешения сессии «деплой на VPS»', 30_000);
    const permText = (await g.text('.perm')).slice(0, 160);
    check('карточка разрешения из беты: инструмент и команда, кнопки', /Разрешить|Отклонить|разреш/.test(permText) && /rm -rf|Bash|npm|deploy/.test(permText), permText.replace(/\s+/g, ' ').slice(0, 120));
    await g.wait(`document.querySelector('[data-live="diff"]') !== null`, 'колонка: «Изменения» на данных беты', 30_000);
    const column = (await g.ev(`({ cards: [...document.querySelectorAll('[data-live="cards"] > section')].map((e) => e.getAttribute('aria-label')), diff: (document.querySelector('[data-live="diff"]')?.textContent ?? '').slice(0, 100) })`)) as { cards: string[]; diff: string };
    check('колонка из беты: «Изменения» (git.status) и «Приложение» (net.ports)', column.cards.includes('Изменения') && column.cards.includes('Приложение'), `${column.cards.join(',')} · git: ${column.diff.replace(/\s+/g, ' ').slice(0, 60)}`);
    await sleep(500);
    await shot('beta-ui-09-card.png');
    await g.click('.perm button', 'Разрешить');
    await g.wait(`document.querySelector('.perm') === null`, 'карточка разрешения ушла после «Разрешить»', 15_000);
    check('«Разрешить» → карточка ушла (ответ ушёл бете)', true);

    // лента открывается внизу и держится (25.12): 8 реплик с пульта — демо-агент отвечает, лента растёт вниз; колесо вверх —
    // прилипание отпущено, кнопка «вниз»; клик — снова к последней записи
    console.log('\n   длинная лента: открытия внизу, прилипание, кнопка «вниз»');
    const feedPos = (): Promise<{ top: number; max: number; stuck: string; count: string; down: boolean }> => g.ev(`(() => { const f = document.querySelector('.feed'); return { top: Math.round(f.scrollTop), max: Math.round(f.scrollHeight - f.clientHeight), stuck: document.querySelector('.feedwrap')?.getAttribute('data-stuck') ?? '', count: f.getAttribute('data-feed-count') ?? '', down: document.querySelector('.feed-down') !== null }; })()`) as Promise<{ top: number; max: number; stuck: string; count: string; down: boolean }>;
    const feedOpened = await feedPos();
    check(`сессия открыта внизу: scrollTop = конец (${feedOpened.top}/${feedOpened.max}), прилипание держится`, feedOpened.stuck === '1' && feedOpened.top === feedOpened.max, JSON.stringify(feedOpened));
    for (let i = 1; i <= 8; i++) {
      await g.type('.ctext', `вопрос ${i}: проверь сборку и напиши отчёт`);
      await g.click('button.send[aria-label="Отправить"]');
      await sleep(900);
    }
    await g.wait(`Number(document.querySelector('.feed')?.getAttribute('data-feed-count') ?? '0') >= ${Number(feedOpened.count) + 8}`, 'реплики в ленте', 20_000);
    await sleep(1200);
    const feedGrown = await feedPos();
    check(`8 реплик — лента выросла (${feedOpened.count} → ${feedGrown.count}) и всё ещё внизу (последнее сообщение над композером)`, Number(feedGrown.count) >= Number(feedOpened.count) + 8 && feedGrown.stuck === '1' && feedGrown.top === feedGrown.max && !feedGrown.down, JSON.stringify(feedGrown));
    await g.wheel('.feed', -600);
    await sleep(500);
    const up = await feedPos();
    check('колесо вверх — прилипание отпущено (data-stuck 0), кнопка «вниз» появилась', up.stuck === '0' && up.down && up.top < up.max, JSON.stringify(up));
    await g.type('.ctext', 'вопрос 9: проверь сборку и напиши отчёт');
    await g.click('button.send[aria-label="Отправить"]');
    await sleep(1200);
    const kept = await feedPos();
    check('новая запись при прокрученной вверх ленте не дёргает прокрутку (top тот же)', kept.top === up.top && kept.stuck === '0' && kept.down, JSON.stringify(kept));
    await sleep(400);
    await shot('beta-ui-09a-feed-up.png');
    await g.click('.feed-down');
    await sleep(400);
    const back = await feedPos();
    check('кнопка «вниз» — снова к последней записи, прилипание вернулось', back.stuck === '1' && back.top === back.max && !back.down, JSON.stringify(back));
    // смена сессии — снова вниз: уехали вверх, открыли другую и вернулись
    await g.wheel('.feed', -900);
    await sleep(300);
    await g.click('.side .srow', 'редизайн');
    await g.wait(`document.querySelector('.mhead .ttl')?.textContent?.includes('редизайн')`, 'другая сессия', 10_000);
    await g.click('.side .srow', 'деплой');
    await g.wait(`document.querySelector('.mhead .ttl')?.textContent?.includes('деплой')`, 'вернулись', 10_000);
    await sleep(500);
    const again = await feedPos();
    check('вернулись в сессию, где уехали вверх, — открыта внизу', again.stuck === '1' && again.top === again.max, JSON.stringify(again));
    await sleep(400);
    await shot('beta-ui-09b-feed-bottom.png');

    // терминал: term.open → бета (демо-сервер), ввод с пульта → вывод обратно
    await g.click('button.cadd');
    await g.wait(`document.querySelector('[aria-label="Добавить карточку"]') !== null`, 'палитра карточек');
    await g.click('[aria-label="Добавить карточку"] .pi', 'Терминал');
    await g.wait(`document.querySelector('[data-live="term"][data-phase="live"]') !== null && document.querySelector('.term-live .xterm-rows') !== null`, 'карточка «Терминал»: снаряд поднялся на машине беты', 30_000);
    await g.click('button.cadd');
    await g.wait(`document.querySelector('[aria-label="Добавить карточку"]') === null`, 'палитра закрыта');
    await g.wait(`[...document.querySelectorAll('.term-live .xterm-rows > div')].some((r) => (r.textContent ?? '').trim() !== '')`, 'приглашение снаряда', 15_000);
    await sleep(500);
    await g.click('.term-live');
    await g.typeKeys('echo beta-adapter\r');
    await g.wait(`/beta-adapter/.test([...document.querySelectorAll('.term-live .xterm-rows > div')].map((r) => r.textContent ?? '').join('\\n').replace(/echo beta-adapter/, ''))`, 'вывод echo в терминале', 15_000);
    check('терминал: ввод с пульта ушёл бете через адаптер, вывод пришёл назад', true);
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await sleep(400);
    await shot('beta-ui-10-terminal.png');

    // поиск по ленте (журнал хаба-адаптера), проекты и аккаунты беты
    await g.click('.snav .sni', 'Поиск');
    await g.wait(`document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'idle' || document.querySelector('[aria-label="Поиск"]') !== null`, 'экран поиска', 20_000);
    await g.type('[aria-label="Поиск"]', 'деплой');
    await g.wait(`document.querySelectorAll('[data-live="hit"]').length >= 1 && document.querySelector('[data-live="live-search"]')?.getAttribute('data-state') === 'results'`, 'находки по «деплой»', 20_000);
    const hits = (await g.ev(`document.querySelectorAll('[data-live="hit"]').length`)) as number;
    check('поиск хаба находит демо-сессии беты', hits >= 1, `${hits} находок`);
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await sleep(400);
    await shot('beta-ui-11-search.png');
    await g.click('.spill');
    await g.wait(`[...document.querySelectorAll('.snav .sni')].some((e) => /Проекты/.test(e.textContent ?? ''))`, 'настройки пульта', 10_000);
    await g.click('.snav .sni', 'Проекты');
    await g.wait(`document.querySelectorAll('[data-project]').length >= 2`, 'проекты беты: perimeter, конвейер', 20_000);
    const projects = (await g.ev(`[...document.querySelectorAll('[data-project]')].map((e) => e.getAttribute('data-project') ?? (e.textContent ?? '').slice(0, 30))`)) as string[];
    check('проекты — беты (cmd:project.list)', projects.length >= 2, projects.join(','));
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await sleep(400);
    await shot('beta-ui-12-projects.png');
    await g.click('.snav .sni', 'Аккаунты и модели');
    await g.wait(`document.querySelectorAll('[data-live="account"]').length >= 2`, 'аккаунты беты', 20_000);
    const accounts = (await g.ev(`[...document.querySelectorAll('[data-live="account"]')].map((e) => e.getAttribute('data-account'))`)) as string[];
    check('аккаунты — беты (профили из hello)', accounts.includes('yan') && accounts.includes('zai'), accounts.join(','));
    await sleep(600);
    await shot('beta-ui-13-accounts.png');

    // 30 сессий поверх демо-шести (ws-клиент к демо-серверу: cmd:session.new в проекте perimeter) → список скроллится
    console.log(`\n   ${MANY} сессий к демо-серверу → колесо по списку`);
    await g.click('.spill'); // из настроек — обратно в сессию
    await g.wait(`document.querySelector('.plist') !== null && document.querySelector('.spill.on') === null`, 'список сессий', 10_000);
    const beta = await Client.open(`ws://127.0.0.1:${demoPort}`);
    await beta.cmd({ type: 'cmd:hello', lastSeq: {} });
    const plist = (dataOf(await beta.cmd({ type: 'cmd:project.list' }))['projects'] as Array<{ id: string; name: string }>) ?? [];
    const perimeter = plist.find((p) => p.name === 'perimeter');
    check('демо-сервер: проект perimeter найден (cmd:project.list)', perimeter !== undefined, plist.map((p) => p.name).join(','));
    const before = (await g.ev(`document.querySelectorAll('.plist .srow').length`)) as number;
    for (let i = 1; i <= MANY; i++) await beta.cmd({ type: 'cmd:session.new', name: `массовая ${String(i).padStart(2, '0')}`, profile: 'yan', ...(perimeter ? { projectId: perimeter.id } : {}) });
    beta.close();
    await g.wait(`document.querySelectorAll('.plist .srow').length >= ${before + MANY}`, `пульт получил ${MANY} новых сессий (event:session.created через адаптер)`, 30_000);
    const after = (await g.ev(`document.querySelectorAll('.plist .srow').length`)) as number;
    check(`список вырос: ${before} → ${after} строк (было 6 демо + ${MANY})`, after >= before + MANY, `${before} → ${after}`);
    const geom = (await g.ev(`(() => { const el = document.querySelector('.plist'); const r = el.getBoundingClientRect(); return { scrollH: el.scrollHeight, clientH: el.clientHeight, scrollable: el.scrollHeight > el.clientHeight + 4, x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, overflowY: getComputedStyle(el).overflowY }; })()`)) as { scrollH: number; clientH: number; scrollable: boolean; x: number; y: number; top: number; overflowY: string };
    check('список скроллится: .plist с overflow-y auto и содержимое выше окна', geom.scrollable && /auto|scroll/.test(geom.overflowY), `scrollHeight ${geom.scrollH} > clientHeight ${geom.clientH}, overflow-y ${geom.overflowY}`);
    const firstVisible = (): Promise<string> => g.ev(`(() => { const el = document.querySelector('.plist'); const top = el.getBoundingClientRect().top; const r = [...el.querySelectorAll('.srow')].find((e) => e.getBoundingClientRect().bottom > top + 1); return (r?.querySelector('.nm')?.textContent ?? '') + '@' + Math.round(el.scrollTop); })()`) as Promise<string>;
    const first0 = await firstVisible();
    check('«Настройки» закреплена внизу (вне .plist), список — над ней', (await g.ev(`(() => { const b = document.querySelector('.spill').getBoundingClientRect(); const l = document.querySelector('.plist').getBoundingClientRect(); return b.top >= l.bottom - 1; })()`)) === true);
    await sleep(500);
    await shot('beta-ui-14-many-top.png');
    await g.wheel('.plist', 480);
    await g.wait(`document.querySelector('.plist').scrollTop > 100`, 'колесо по списку прокрутило его', 10_000);
    await sleep(400);
    const first1 = await firstVisible();
    check(`колесо по списку → первый видимый изменился («${first0.split('@')[0]}» → «${first1.split('@')[0]}»)`, first0.split('@')[0] !== first1.split('@')[0] && Number(first1.split('@')[1]) > Number(first0.split('@')[1]), `${first0} → ${first1}`);
    await g.ev(`(async () => { await document.fonts.ready; })()`);
    await shot('beta-ui-15-many-scrolled.png');
    // до конца списка — последняя строка видна целиком
    await g.ev(`document.querySelector('.plist').scrollTop = document.querySelector('.plist').scrollHeight; 'ok'`);
    await sleep(400);
    const bottom = (await g.ev(`(() => { const el = document.querySelector('.plist'); const rows = [...el.querySelectorAll('.srow')]; const last = rows[rows.length - 1]; const e = el.getBoundingClientRect(); const r = last.getBoundingClientRect(); return { name: last.querySelector('.nm')?.textContent ?? '', whole: r.bottom <= e.bottom + 1 && r.top >= e.top - 1, scrollTop: el.scrollTop, max: el.scrollHeight - el.clientHeight }; })()`)) as { name: string; whole: boolean; scrollTop: number; max: number };
    check(`в конце списка последняя строка («${bottom.name}») видна целиком, прокрутка до упора`, bottom.whole && bottom.scrollTop > 0 && Math.abs(bottom.scrollTop - bottom.max) < 2, JSON.stringify(bottom));
    await shot('beta-ui-16-many-bottom.png');

    // родитель с тремя воркерами (владелец 24.12: «тж, хочу значит че…» и 12 воркеров под ним): свёрнуто → счётчик →
    // разворачивание шевроном → строка воркера с бейджем «субагент · аккаунт» → шапка воркера «субагент родителя … →»
    console.log('\n   родитель «тж, хочу значит че…» с тремя воркерами: свёрнуто → счётчик → разворачивание → шапка воркера');
    const PARENT_NAME = 'тж, хочу значит че…';
    const beta2 = await Client.open(`ws://127.0.0.1:${demoPort}`);
    await beta2.cmd({ type: 'cmd:hello', lastSeq: {} });
    const parentId = dataOf(await beta2.cmd({ type: 'cmd:session.new', name: PARENT_NAME, profile: 'yan', ...(perimeter ? { projectId: perimeter.id } : {}) })).sessionId as string;
    check('демо-сервер: cmd:session.new завёл родителя (ws-клиент)', typeof parentId === 'string' && parentId.length > 0, parentId);
    const workers: string[] = [];
    for (const [name, profile] of [['обзор ленты', 'zai'], ['правки стилей', 'yan'], ['сборка', 'zai']] as const) {
      workers.push(dataOf(await beta2.cmd({ type: 'cmd:session.new', name, profile, parentSessionId: parentId, agentOf: 'delegate_to_agent', ...(perimeter ? { projectId: perimeter.id } : {}) })).sessionId as string);
    }
    check('демо-сервер: три воркера с parentSessionId и agentOf (как delegate.ts их заводит)', workers.length === 3 && workers.every((w) => typeof w === 'string' && w !== parentId), workers.join(','));
    await sleep(900); // движки воркеров поднялись
    await beta2.cmd({ type: 'cmd:message.send', sessionId: workers[0]!, text: 'долго: сделай обзор ленты' });
    beta2.close();
    const parentRow = (): Promise<{ kids: string | null; open: string | null; name: string | null; badge: string | null; working: boolean; fold: boolean; label: string | null; rows: number; badges: string[]; names: string[]; stored: string | null }> =>
      g.ev(`(() => { const p = document.querySelector('.srow.parent'); const rows = [...document.querySelectorAll('.srow.sub[data-live="worker"]')]; return { kids: p?.getAttribute('data-kids') ?? null, open: p?.getAttribute('data-kids-open') ?? null, name: p?.querySelector('.nm')?.textContent ?? null, badge: p?.querySelector('.badge.kids')?.textContent ?? null, working: p?.querySelector('.badge.kids-working') !== null, fold: p?.querySelector('.fold[role="button"]') !== null, label: p?.querySelector('.fold')?.getAttribute('aria-label') ?? null, rows: rows.length, badges: rows.map((r) => r.querySelector('.badge.subagent')?.textContent ?? ''), names: rows.map((r) => r.querySelector('.nm')?.textContent ?? ''), stored: localStorage.getItem('perimeter:parents-open') }; })()`) as Promise<{ kids: string | null; open: string | null; name: string | null; badge: string | null; working: boolean; fold: boolean; label: string | null; rows: number; badges: string[]; names: string[]; stored: string | null }>;
    await g.wait(`document.querySelector('.srow.parent')?.getAttribute('data-kids') === '3'`, 'родитель с тремя воркерами в списке пульта', 30_000);
    await sleep(600);
    const folded = await parentRow();
    check('свёрнуто по умолчанию (открыта другая сессия): строка родителя с шевроном (role=button, «Развернуть воркеров (3)»), счётчик «+3», «⟳ N» (один в ходу); строк воркеров нет; выбора в localStorage нет', folded.kids === '3' && folded.open === 'false' && folded.name === PARENT_NAME && folded.badge === '+3' && folded.working && folded.fold && folded.label === 'Развернуть воркеров (3)' && folded.rows === 0 && folded.stored === null, JSON.stringify(folded));
    await g.ev(`document.querySelector('.srow.parent').scrollIntoView({ block: 'center' }); 'ok'`);
    await sleep(500);
    await shot('beta-ui-17-parent-collapsed.png');
    await g.shot('beta-ui-18-parent-collapsed-console.png');
    await g.click('.srow.parent .fold');
    await g.wait(`document.querySelector('.srow.parent')?.getAttribute('data-kids-open') === 'true'`, 'развёрнуто шевроном', 5_000);
    await sleep(300);
    const opened = await parentRow();
    check('шеврон → развёрнуто: три строки воркеров («обзор ленты», «правки стилей», «сборка») с компактными бейджами «◆ <аккаунт>», счётчика и пометки нет, шеврон «Свернуть воркеров (3)», выбор записан в localStorage по id родителя', opened.open === 'true' && opened.rows === 3 && opened.names.join('|') === 'обзор ленты|правки стилей|сборка' && opened.badges.every((b) => /^◆ /.test(b)) && opened.badge === null && !opened.working && opened.label === 'Свернуть воркеров (3)' && opened.stored === JSON.stringify({ [parentId]: true }), JSON.stringify(opened));
    await sleep(500);
    await shot('beta-ui-19-parent-open.png');
    await g.shot('beta-ui-20-parent-open-console.png');
    // строка воркера → его сессия: шапка «субагент родителя <имя> →», клик — в родителя
    await g.click('.srow.sub[data-live="worker"]', 'обзор ленты');
    await g.wait(`document.querySelector('.mhead [data-live="worker-of"]') !== null`, 'шапка воркера с «субагент родителя»', 10_000);
    const head = (await g.text('.mhead [data-live="worker-of"]')).replace(/\s+/g, ' ').trim();
    check(`шапка воркера: «${head}» — кнопка в ленту родителя`, head === `субагент родителя ${PARENT_NAME}`, head);
    await sleep(800);
    await shot('beta-ui-21-worker-header.png');
    await g.click('.mhead [data-live="worker-of"]');
    await g.wait(`document.querySelector('.mhead .ttl')?.textContent === ${JSON.stringify(PARENT_NAME)}`, 'клик по шапке — лента родителя', 10_000);
    check('клик по «субагент родителя …» — открылась лента родителя (родитель активен, гнездо развёрнуто — выбор человека)', (await parentRow()).open === 'true');
    // снова свернуть (активный родитель, но выбор человека — false); новый воркер при свёрнутом — счётчик растёт
    await g.click('.srow.parent .fold');
    await g.wait(`document.querySelector('.srow.parent')?.getAttribute('data-kids-open') === 'false'`, 'свёрнуто снова', 5_000);
    const closed = await parentRow();
    check('повторный шеврон — свёрнуто и у активного родителя, выбор записан ({ [id]: false })', closed.rows === 0 && closed.badge === '+3' && closed.stored === JSON.stringify({ [parentId]: false }), JSON.stringify(closed));
    const beta3 = await Client.open(`ws://127.0.0.1:${demoPort}`);
    await beta3.cmd({ type: 'cmd:hello', lastSeq: {} });
    dataOf(await beta3.cmd({ type: 'cmd:session.new', name: 'четвёртый', profile: 'yan', parentSessionId: parentId, agentOf: 'delegate_to_agent', ...(perimeter ? { projectId: perimeter.id } : {}) }));
    beta3.close();
    await g.wait(`document.querySelector('.srow.parent .badge.kids')?.textContent === '+4'`, 'новый воркер при свёрнутом родителе — счётчик «+4»', 30_000);
    const grown = await parentRow();
    check('новый воркер при свёрнутом родителе: счётчик вырос до «+4», строка помечена «⟳ N», строк воркеров по-прежнему нет', grown.kids === '4' && grown.badge === '+4' && grown.working && grown.rows === 0, JSON.stringify(grown));
    await sleep(500);
    await shot('beta-ui-22-parent-grown.png');
    // умолчание без выбора человека (второй родитель — запись о нём в localStorage нет): двое детей и родитель активен →
    // развёрнуто; первый родитель при этом свёрнут — его свернул человек, а активен теперь другой
    const PARENT2 = 'второй родитель';
    const beta4 = await Client.open(`ws://127.0.0.1:${demoPort}`);
    await beta4.cmd({ type: 'cmd:hello', lastSeq: {} });
    const parent2 = dataOf(await beta4.cmd({ type: 'cmd:session.new', name: PARENT2, profile: 'yan', ...(perimeter ? { projectId: perimeter.id } : {}) })).sessionId as string;
    for (const name of ['первый', 'второй']) dataOf(await beta4.cmd({ type: 'cmd:session.new', name: `${name} воркер`, profile: 'zai', parentSessionId: parent2, agentOf: 'delegate_to_agent', ...(perimeter ? { projectId: perimeter.id } : {}) }));
    beta4.close();
    const rowByName = (name: string): Promise<{ kids: string | null; open: string | null; badge: string | null; rows: number }> =>
      g.ev(`(() => { const p = [...document.querySelectorAll('.srow.parent')].find((r) => r.querySelector('.nm')?.textContent === ${JSON.stringify(name)}); if (!p) return { kids: null, open: null, badge: null, rows: -1 }; let m = p.nextElementSibling; let sub = 0; while (m && m.classList.contains('srow') && m.classList.contains('sub')) { sub++; m = m.nextElementSibling; } return { kids: p.getAttribute('data-kids'), open: p.getAttribute('data-kids-open'), badge: p.querySelector('.badge.kids')?.textContent ?? null, rows: sub }; })()`) as Promise<{ kids: string | null; open: string | null; badge: string | null; rows: number }>;
    await g.wait(`[...document.querySelectorAll('.srow.parent')].some((r) => r.querySelector('.nm')?.textContent === ${JSON.stringify(PARENT2)} && r.getAttribute('data-kids') === '2')`, 'второй родитель с двумя воркерами в списке', 30_000);
    await g.click('.plist .srow.parent', PARENT2);
    await g.wait(`document.querySelector('.mhead .ttl')?.textContent === ${JSON.stringify(PARENT2)}`, 'открыт второй родитель', 10_000);
    await sleep(400);
    const second = await rowByName(PARENT2);
    const first = await rowByName(PARENT_NAME);
    check('умолчание: активный родитель с двумя детьми (выбора нет) — развёрнуто, обе строки воркеров видимы', second.open === 'true' && second.rows === 2 && second.badge === null, JSON.stringify(second));
    check('первый родитель — по-прежнему свёрнут (выбор человека), счётчик «+4»', first.open === 'false' && first.rows === 0 && first.badge === '+4', JSON.stringify(first));
    await g.ev(`[...document.querySelectorAll('.srow.parent')].find((r) => r.querySelector('.nm')?.textContent === ${JSON.stringify(PARENT2)}).scrollIntoView({ block: 'center' }); 'ok'`);
    await sleep(500);
    await shot('beta-ui-23-two-parents.png');
  } finally { g.close(); }

  // ─── 4. «Настройки» пульта → Интерфейс: старый → рабочий стол сменился обратно ───
  console.log('\n4. «Настройки» пульта → «Общие» → Приложение → Интерфейс: старый → старый интерфейс без страницы настроек; снова «новый» → пульт сразу');
  const g4 = await consoleUp();
  try {
    await g4.click('.spill');
    await g4.wait(`document.querySelector('[data-live="app-ui"]') !== null`, '«Общие» пульта: блок «Приложение» с «Интерфейс» через мост', 20_000);
    const appRows = (await g4.ev(`(() => { const page = document.querySelector('[data-live="general"]'); const sets = [...page.querySelectorAll('.set')]; const seg = page.querySelector('[data-live="app-ui"] [role="radiogroup"][aria-label="Интерфейс"]'); return { first: sets[0]?.getAttribute('data-live') ?? '', n: sets.length, ui: page.querySelector('[data-live="app-ui"]')?.getAttribute('data-ui'), options: [...(seg?.querySelectorAll('[role="radio"]') ?? [])].map((b) => b.textContent + (b.getAttribute('aria-checked') === 'true' ? '*' : '')), heads: [...page.querySelectorAll('h2.sec')].map((h) => h.textContent), titles: sets.slice(0, 5).map((s) => s.querySelector('b')?.textContent), open: !!page.querySelector('[data-live="app-ui"] ~ .set button') }; })()`)) as { first: string; ui: string; options: string[]; heads: string[]; titles: string[] };
    check('«Общие» пульта: первым блок «Приложение», первая строка «Интерфейс: старый | новый» (выбран новый), затем «Тема и палитра», «Среда», «Настройки приложения…», «Перезагрузить пульт»', appRows.first === 'app-ui' && appRows.ui === 'new' && appRows.options.join('|') === 'старый|новый*' && appRows.heads[0] === 'Приложение' && appRows.titles.join('|') === 'Интерфейс|Тема и палитра|Среда|Настройки приложения…|Перезагрузить пульт', JSON.stringify(appRows));
    check('подсказка строки «Интерфейс»: новый — этот пульт; старый — прежний вид; переключатель — и в настройках приложения', (await g4.text('[data-live="app-ui"] small')).includes('новый — этот пульт в окне приложения; старый — прежний вид'));
    await sleep(500);
    await g4.shot('beta-ui-24-pult-general.png');
    // «старый» через мост: perimeter:ui.set → connections.setBetaUi('old') → рабочий стол сменился, webview ушёл
    await g4.click('[data-live="app-ui"] [role="radio"]', 'старый');
    await until('хаб «остановлен»', async () => (await hubStatus()) === 'остановлен', 15_000);
    check('«старый» через мост: хаб-адаптер остановлен, порт свободен', (await hubStatus()) === 'остановлен' && !(await portOpen(hubView.hubPort!)), `${hubView.hubPort}: ${await listenerOf(hubView.hubPort!)}`);
    check('ключ интерфейса — "old"', (await ls('perimeter:beta-ui')) === 'old');
    check('транспорт вернулся: «без портов», запомненный убран', (await ls('perimeter:local-transport')) === 'stdio' && (await ls('perimeter:local-transport-saved')) === 'null');
    await until('supervisor беты «запущен» (снова stdio) и порт 8791 свободен', async () => (await betaStatus()) === 'запущен' && !(await portOpen(8791)), 60_000);
    await until('старый интерфейс в рабочей области: сайдбар беты, webview нет', oldDesktop, 15_000);
    check('рабочий стол сменился обратно на старый: сайдбар беты, webview нет, строк «без портов» нет (VPS — обычная «нет связи»)', (await oldDesktop()) && (await str(`!!document.querySelector('.env-stdio-old')`)) === 'false' && (await offlineRows()).includes('нет связи'), await offlineRows());
    check('без старой страницы: настройки окна не открывались (нет .spage), вид — старый', (await str(`!!document.querySelector('.spage')`)) === 'false' && (await str(`!!document.querySelector('.work.v2-work')`)) === 'false');
    await until('клиент беты снова live', async () => (await str(`window.__perimeterEnvs.get('local').status`)) === 'live', 30_000);
    check('клиент беты подключился (старый интерфейс: сессии среды в сайдбаре)', (await str(`window.__perimeterEnvs.get('local').status`)) === 'live');
    await sleep(800);
    await shot('beta-ui-25-old-back.png');
  } finally { g4.close(); }
  // снова «новый» — из «Общих» старого окна: пульт сразу, без второго тоста
  const hub2 = await toNew();
  check('снова «запущен» (порт тот же — освободился)', hub2.wsUrl === hubView.wsUrl, `${hubView.wsUrl} → ${hub2.wsUrl}`);
  check('второй раз — подсказки не queued: ключ hint по-прежнему on, уведомления нет', (await ls('perimeter:beta-ui-hint')) === 'on' && (await hintNotes()) === 0);
  const g4b = await consoleUp();
  try {
    await sleep(1200);
    check('пульт снова открыт на хабе-адаптере с демо-сессиями, без второго тоста', (await g4b.ev(`document.querySelector('.toast') === null`)) === true && (await g4b.ev(`document.querySelectorAll('.side .srow').length`)) >= 5);
    await sleep(1000);
    await shot('beta-ui-26-new-again.png');
  } finally { g4b.close(); }

  // ─── 5. среда «без портов» в меню пульта — серым; окно с ней как активной — старый интерфейс со строками ───
  console.log('\n5. VPS «без портов»: в меню среды пульта — серым (не выбрать); окно с ним как активной средой — старый интерфейс, строки «бета · новый UI · открыть пульт →» и «без портов»');
  const vps = await vpsId();
  const g5a = await consoleUp();
  try {
    await g5a.click('.senv-btn');
    await g5a.wait(`document.querySelector('[role="menu"][aria-label="Среда приложения"]') !== null`, 'меню среды открыто', 5_000);
    const item = (await g5a.ev(`(() => { const e = [...document.querySelectorAll('[role="menu"][aria-label="Среда приложения"] [role="menuitem"]')].find((x) => (x.textContent ?? '').includes(${JSON.stringify(STAND_VPS)})); if (!e) return null; return { dis: e.disabled, aria: e.getAttribute('aria-disabled'), cls: e.className, hint: e.querySelector('.menu-hint')?.textContent ?? '', tip: e.getAttribute('title') ?? '', op: getComputedStyle(e).opacity }; })()`)) as null | { dis: boolean; aria: string; cls: string; hint: string; tip: string; op: string };
    check('в меню среды пульта стендовый VPS — серым (disabled, opacity < 1), «без портов — старый интерфейс», подсказка про транспорт «порт»', item !== null && item.dis && item.aria === 'true' && /\bdis\b/.test(item.cls) && item.hint === 'без портов — старый интерфейс' && /порт/.test(item.tip) && Number(item.op) < 1, JSON.stringify(item));
    // мост env.switch (25.12): пульт просит окно сменить среду на несуществующую — окно отказывает словами, среда та же
    const bad = (await g5a.ev(`window.__pult.switchEnv('no-such-env')`)) as { ok: boolean; message?: string; env?: string };
    check('мост env.switch: несуществующая среда → отказ словами («среды «no-such-env» нет в списке окна»), окно на пульте', bad?.ok === false && /нет в списке окна/.test(bad.message ?? '') && (await consoleShown()), JSON.stringify(bad));
    // текущая — окно отвечает ok с env, ничего не меняется (V2Console key тот же — webview не пересоздан)
    const same = (await g5a.ev(`window.__pult.switchEnv('local')`)) as { ok: boolean; env?: string };
    check('мост env.switch: текущая среда → ok { env: local }, пульт не перезагружался', same?.ok === true && same.env === 'local' && (await consoleShown()), JSON.stringify(same));
    const envsNow = (await g5a.ev(`JSON.stringify(window.__pult.appEnvs())`)) as string;
    check('список сред пришёл событием моста после handshake (та же пара: local + VPS «без портов»)', envsNow === JSON.stringify([{ id: 'local', name: 'Этот компьютер', ui: 'new', local: true }, { id: vps, name: STAND_VPS, ui: 'old', blocked: true, product: 'beta' }]), envsNow);
    await g5a.key('Escape');
    await g5a.wait(`document.querySelector('[role="menu"][aria-label="Среда приложения"]') === null`, 'меню закрыто', 5_000);
  } finally { g5a.close(); }
  // окно с VPS как активной средой (выбор из старого сайдбара или сохранённый): под общим «новым» VPS «без портов» — старый интерфейс
  await evalIn(cdp!, `localStorage.setItem('perimeter:env', ${JSON.stringify(vps)}); 'ok'`);
  await cdp.send('Page.reload');
  await until('старый интерфейс со строкой «без портов — старый интерфейс»', async () => (await offlineRows()).includes('без портов — старый интерфейс'), 20_000);
  const row = await offlineRows();
  check('сайдбар старого интерфейса: «Этот компьютер: бета · новый UI · открыть пульт →» и ««Полигон (стенд)»: без портов — старый интерфейс · настройки сервера →»', row.includes('бета · новый UI') && row.includes('открыть пульт →') && row.includes('без портов — старый интерфейс') && row.includes('настройки сервера →'), row);
  check('строке «без портов» — подсказка «переключите транспорт на «порт» в настройках сервера»', (await str(`document.querySelector('.env-stdio-old .env-off')?.getAttribute('data-tip') ?? ''`)).includes('переключите транспорт на «порт» в настройках сервера'));
  check('хаб «этого компьютера» пережил смену среды (запущен), для VPS «без портов» так и не запускался', (await hubStatus()).startsWith('запущен · ws://') && (await vpsHub()) === 'не запущен', `${await hubStatus()} / ${await vpsHub()}`);
  check('записи: local ui new с видом хаба, VPS ui old + blocked', (await str(`window.__connections.get('local')?.ui`)) === 'new' && (await str(`(() => { const c = window.__connections.list.find((x) => x.kind === 'vps'); return String(c.ui) + '/' + String(c.uiBlocked); })()`)) === 'old/true');
  await sleep(1200);
  await shot('beta-ui-27-sidebar.png');
  // кнопка — на страницу сервера с пометкой
  await evalIn(cdp!, `document.querySelector('.env-stdio-old .link-btn').click(); 'ok'`);
  await until('страница сервера с пометкой «без портов»', async () => (await str(`document.querySelector('.sv-detail [data-beta-ui-blocked="stdio"]')?.textContent ?? ''`)) !== '', 10_000);
  const blockedNote = await str(`document.querySelector('.sv-detail [data-beta-ui-blocked="stdio"]')?.textContent ?? ''`); // не строка сайдбара — у неё тот же атрибут
  const stdioTransport = await str(`document.querySelector('.sv-detail .conn-transport [role="radio"][aria-checked="true"]')?.textContent ?? ''`);
  check('кнопка ведёт в настройки сервера: пометка «остаётся в старом … переключите транспорт на «порт»», транспорт — «без портов»', blockedNote.includes('остаётся в старом') && blockedNote.includes('Переключите транспорт на «порт»') && stdioTransport === 'без портов', `${blockedNote.slice(0, 120)} · транспорт: «${stdioTransport}»`);
  check('на странице «без портов» под общим «новым» оба транспорта доступны (нет disabled)', (await str(`document.querySelector('.sv-detail .conn-transport [role="radio"][disabled]') !== null`)) === 'false');
  await sleep(600);
  await shot('beta-ui-28-server-stdio.png');
  await evalIn(cdp!, `window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 'ok'`);
  await sleep(800);
  await until('сайдбар снова виден', async () => (await str(`!!document.querySelector('.env-offline .link-btn')`)) === 'true', 10_000);
  // «открыть пульт →» у «этого компьютера» — снова пульт (среда сменилась, хаб не перезапускался)
  await evalIn(cdp!, `(() => { const b = [...document.querySelectorAll('.env-offline')].find((e) => (e.textContent ?? '').includes('бета · новый UI'))?.querySelector('.link-btn'); if (!b) return ''; b.click(); return 'ok'; })()`);
  await until('пульт снова в рабочей области', consoleShown, 15_000);
  const g5 = await consoleUp();
  try {
    check('«открыть пульт →» — снова пульт на том же хабе (адрес тот же), среда в сайдбаре — «Этот компьютер»', (await hubStatus()).startsWith('запущен · ws://') && (await g5.ev(`document.querySelector('[data-live="env-pick"]')?.getAttribute('data-env')`)) === 'local');
    await g5.ev(`(() => { const f = document.querySelector('.senv-btn'); f.click(); return 'ok'; })()`);
    await g5.wait(`document.querySelector('[role="menu"][aria-label="Среда приложения"]') !== null`, 'меню среды', 5_000);
    await g5.ev(`(() => { const items = [...document.querySelectorAll('[role="menu"][aria-label="Среда приложения"] [role="menuitem"]')]; const cur = items.find((e) => e.classList.contains('hot')); cur.click(); return 'ok'; })()`); // текущая — ничего не меняется
    await sleep(300);
    check('выбор текущей среды — без действий: окно на пульте, тоста нет', (await consoleShown()) && (await g5.ev(`document.querySelector('.toast') === null`)));
  } finally { g5.close(); }

  // ─── 6. светлая тема пульта и узкое окно ───
  console.log('\n6. светлая тема пульта («Внешний вид → Тема: Светлая») и узкое окно (960×720 — минимум окна)');
  const g6 = await consoleUp();
  try {
    // светлая тема: «Внешний вид → Тема: Светлая» — на этом устройстве (perimeter:prefs → data-theme)
    await g6.click('.spill');
    await g6.wait(`document.querySelector('.spill.on') !== null`, 'настройки пульта', 10_000);
    await g6.click('.snav .sni', 'Внешний вид');
    await g6.wait(`document.querySelector('[role="radiogroup"][aria-label="Тема"]') !== null`, 'раздел «Внешний вид» с «Темой»', 10_000);
    const theme0 = (await g6.ev(`document.documentElement.dataset.theme`)) as string;
    await g6.click('[role="radiogroup"][aria-label="Тема"] [role="radio"]', 'Светлая');
    await g6.wait(`document.documentElement.dataset.theme === 'light'`, 'тема сменилась на светлую', 5_000);
    check(`«Внешний вид → Тема: Светлая» → data-theme: ${theme0} → light, сохранено в perimeter:prefs`, (await g6.ev(`document.documentElement.dataset.theme === 'light' && JSON.parse(localStorage.getItem('perimeter:prefs') ?? '{}').theme === 'light'`)) === true);
    await sleep(600);
    await g6.shot('beta-ui-29-light-settings.png');
    await g6.click('.spill');
    await g6.wait(`document.querySelector('.spill.on') === null && document.querySelectorAll('.plist .srow').length > 0`, 'список в светлой теме', 10_000);
    await sleep(500);
    await g6.shot('beta-ui-30-light-list.png');
    await g6.click('.plist .srow');
    await g6.wait(`document.querySelector('.mhead') !== null`, 'сессия в светлой теме', 10_000);
    await sleep(700);
    await g6.shot('beta-ui-31-light-session.png');
    // узкое окно (при 960 пульт сам прячет сайдбар — переключатель в углу): макет в новых размерах, снимки
    const size0 = await windowSize();
    await setWindowSize({ width: 960, height: 720 });
    await sleep(1200);
    const size1 = await windowSize();
    check(`окно сужено: ${size0.w}×${size0.h} → ${size1.w}×${size1.h}`, size1.w === 960 && size1.h === 720 && size1.w < size0.w, `${size0.w}×${size0.h} → ${size1.w}×${size1.h}`);
    const narrow = JSON.parse(await str(`(() => { const w = document.querySelector('.v2-work'); const v = document.querySelector('webview'); return JSON.stringify({ work: w?.getBoundingClientRect().width, header: !!document.querySelector('.v2-work > header'), web: v?.getBoundingClientRect().width, wh: w?.getBoundingClientRect().height, vh: v?.getBoundingClientRect().height }); })()`)) as { work: number; header: boolean; web: number; wh: number; vh: number };
    check('в узком окне шапки по-прежнему нет: пульт занимает всю рабочую область (ширина и высота)', !narrow.header && Math.abs(narrow.web - narrow.work) < 4 && Math.abs(narrow.vh - narrow.wh) < 2, JSON.stringify(narrow));
    await sleep(600);
    await shot('beta-ui-32-narrow.png');
    const inner = (await g6.ev(`({ w: window.innerWidth, h: window.innerHeight, head: !!document.querySelector('.mhead'), rail: !!document.querySelector('.railbtn[aria-label="Показать сайдбар"]'), side: document.querySelector('.side')?.getBoundingClientRect().width ?? 0, feed: !!document.querySelector('.feed'), cards: !!document.querySelector('[data-live="cards"]') })`)) as { w: number; h: number; head: boolean; rail: boolean; side: number; feed: boolean; cards: boolean };
    check(`пульт в узком окне: ${inner.w}×${inner.h}, шапка сессии, лента и колонка на месте, сайдбар скрыт (кнопка «Показать сайдбар» в углу)`, inner.w >= 940 && inner.w <= 970 && inner.head && inner.rail && inner.side < 150 && inner.feed && inner.cards, JSON.stringify(inner));
    await g6.shot('beta-ui-33-narrow-console.png');
    // сайдбар по кнопке — раскрывается и в узком окне (список на месте), «Настройки» — внизу его
    await g6.click('.railbtn[aria-label="Показать сайдбар"]');
    await g6.wait(`(document.querySelector('.side')?.getBoundingClientRect().width ?? 0) > 150`, 'сайдбар раскрылся в узком окне', 5_000);
    const sideN = (await g6.ev(`({ w: document.querySelector('.side').getBoundingClientRect().width, rows: document.querySelectorAll('.plist .srow').length, spill: !!document.querySelector('.spill') })`)) as { w: number; rows: number; spill: boolean };
    const envN = (await g6.ev(`(() => { const b = document.querySelector('.senv-btn'); const r = b?.getBoundingClientRect(); return { name: document.querySelector('.senv-btn .pick-nm')?.textContent ?? '', w: r?.width ?? 0, inSide: !!b && !!b.closest('.side') }; })()`)) as { name: string; w: number; inSide: boolean };
    check(`сайдбар в узком окне по кнопке: ${sideN.w} px, строк ${sideN.rows}, «Настройки» на месте, среда «Этот компьютер ▾» вверху целиком`, sideN.w > 150 && sideN.rows >= 30 && sideN.spill && envN.name === 'Этот компьютер' && envN.inSide && envN.w > 100, JSON.stringify({ ...sideN, ...envN }));
    // настройки в узком окне (960×720): страница прокручивается (владелец 25.12: «настройки не прокручиваются»), разделы сайдбара — на месте
    await g6.click('.spill');
    await g6.wait(`document.querySelector('[data-live="general"]') !== null`, '«Общие» в узком окне', 10_000);
    const pg = (await g6.ev(`(() => { const p = document.querySelector('.page'); const sn = document.querySelector('.snav-sections'); return { sh: p.scrollHeight, ch: p.clientHeight, oy: getComputedStyle(p).overflowY, notif: p.textContent.includes('Уведомлять о конце хода'), sectionsOy: sn ? getComputedStyle(sn).overflowY : '', sectionsSh: sn?.scrollHeight ?? 0, sectionsCh: sn?.clientHeight ?? 0 }; })()`)) as { sh: number; ch: number; oy: string; notif: boolean; sectionsOy: string; sectionsSh: number; sectionsCh: number };
    check(`настройки в узком окне прокручиваются: страница ${pg.sh} > ${pg.ch} px, overflow-y ${pg.oy}; «Уведомления» — в странице`, pg.sh > pg.ch + 100 && /auto|scroll/.test(pg.oy) && pg.notif, JSON.stringify(pg));
    await g6.wheel('.page', 6000);
    await g6.wait(`document.querySelector('.page').scrollTop > 100`, 'колесо прокрутило страницу настроек', 5_000);
    const pgEnd = (await g6.ev(`(() => { const p = document.querySelector('.page'); const last = [...p.querySelectorAll('.set')].pop(); const r = last?.getBoundingClientRect(); const e = p.getBoundingClientRect(); return { top: Math.round(p.scrollTop), max: Math.round(p.scrollHeight - p.clientHeight), lastWhole: r ? r.bottom <= e.bottom + 1 : false }; })()`)) as { top: number; max: number; lastWhole: boolean };
    check(`в конце страницы настроек последняя строка видна целиком (${pgEnd.top}/${pgEnd.max})`, pgEnd.top === pgEnd.max && pgEnd.lastWhole, JSON.stringify(pgEnd));
    await sleep(400);
    await g6.shot('beta-ui-34a-narrow-settings-bottom.png');
    await g6.ev(`document.querySelector('.page').scrollTop = 0; 'ok'`);
    await sleep(300);
    await g6.shot('beta-ui-34b-narrow-settings-top.png');
    await g6.click('.spill');
    await g6.wait(`document.querySelector('.spill.on') === null`, 'список снова', 10_000);
    await sleep(500);
    await g6.shot('beta-ui-34-narrow-side.png');
    await g6.click('.stg');
    await g6.wait(`(document.querySelector('.side')?.getBoundingClientRect().width ?? 0) < 150`, 'сайдбар скрыт снова', 5_000);
    // обратно в тёмную (следующие шаги — в привычном виде)
    await setWindowSize(null);
    await sleep(800);
    check('размеры страницы возвращены (настоящее окно)', (await windowSize()).w === size0.w, `${(await windowSize()).w} (было ${size0.w})`);
    await g6.click('.spill');
    await g6.click('.snav .sni', 'Внешний вид');
    await g6.click('[role="radiogroup"][aria-label="Тема"] [role="radio"]', 'Тёмная');
    await g6.wait(`document.documentElement.dataset.theme === 'dark'`, 'тема вернулась', 5_000);
    await g6.click('.spill');
  } finally { g6.close(); }

  // ─── 7. миграция со старого вида ключа (карта по средам) ───
  console.log('\n7. миграция: ключ старым видом {"local":"new"} → общий «новый»; пустая карта → «old»; чужой хаб погашен');
  await evalIn(cdp!, `localStorage.setItem('perimeter:beta-ui', JSON.stringify({ local: 'new', 'c-x': 'old' })); 'ok'`);
  await cdp.send('Page.reload');
  await sleep(1200);
  await until('ключ переписан новым видом: "new"', async () => (await ls('perimeter:beta-ui')) === 'new', 15_000);
  check('старый вид ключа (карта по средам, хоть у одной «новый») → общий "new", ключ переписан', (await ls('perimeter:beta-ui')) === 'new');
  await until('хаб «запущен» после перезагрузки (ui new из мигрировавшего ключа)', async () => (await hubStatus()).startsWith('запущен · ws://'), 30_000);
  check('запись local: ui new после миграции', (await str(`window.__connections.get('local')?.ui`)) === 'new');
  await until('пульт сразу в рабочей области после перезагрузки', consoleShown, 30_000);
  check('после перезагрузки с «новым» — пульт сразу (настройки закрыты)', await consoleShown() && (await str(`!!document.querySelector('.spage')`)) === 'false');
  await sleep(1500);
  await shot('beta-ui-35-after-reload.png');
  await evalIn(cdp!, `localStorage.setItem('perimeter:beta-ui', '{}'); 'ok'`);
  await cdp.send('Page.reload');
  await sleep(1200);
  await until('пустая карта → "old"', async () => (await ls('perimeter:beta-ui')) === 'old', 15_000);
  check('пустая карта → общий "old" (перезаписан)', (await ls('perimeter:beta-ui')) === 'old');
  // хаб от прошлой страницы жив в main (окно перезагрузили, а не переключали): окно при загрузке сверяет виды хабов с
  // интерфейсом сред и гасит чужой — само, без ручного стопа
  await until('хаб «остановлен» сам после перезагрузки (сверка видов хабов с интерфейсом сред)', async () => (await hubStatus()) === 'остановлен', 15_000);
  check('хаб после перезагрузки с «старым» погашен окном сам', (await hubStatus()) === 'остановлен');
  check('после перезагрузки окно его снова не подняло (общий «старый»)', !(await portOpen(8793)));
  check('старый интерфейс после перезагрузки (сайдбар, без webview)', await oldDesktop());
  await openGeneral();
  check('«Общие» после миграции на «старый»: выбран старый', (await generalUi()) === 'old');
} catch (e) {
  check('прогон', false, String((e as Error).message).slice(0, 300));
  if (cdp) {
    try {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(OUT, 'beta-ui-fail.png'), Buffer.from(String(r['data']), 'base64'));
    } catch { /* уже */ }
    // что было с окном в момент отказа: хаб, supervisor, записи (без секретов — только статусы и виды)
    for (const [name, js] of [['хаб', `window.perimeterIPC.betaHubStatus('local').then((v) => JSON.stringify(v))`], ['supervisor', `window.perimeterIPC.localSupervisor()`], ['записи', `JSON.stringify(window.__connections.list.map((c) => ({ id: c.id, ui: c.ui, status: c.status, hub: c.hub?.status ?? null })))`], ['рабочая область', `document.querySelector('.work')?.className + ' · ' + (document.querySelector('.v2notice')?.textContent ?? '') + ' · ' + (document.querySelector('.v2-local h2')?.textContent ?? '')`]] as const) {
      try { console.log(`   ${name}: ${String(await evalIn(cdp, js))?.slice(0, 300)}`); } catch { /* окно уже не отвечает */ }
    }
  }
  try { const tail = readFileSync(join(dir, 'electron.log'), 'utf8').split('\n').filter((l) => !/dbus|Failed to connect to the bus/.test(l)).slice(-12).join('\n'); if (tail) console.log(`   electron.log (хвост):\n${tail}`); } catch { /* нет */ }
} finally {
  try { cdp?.close(); } catch { /* уже */ }
  stopAll();
  // показать и убить (сирот стенда не оставляем): демо-сервер — дерево (крепко держит снаряды), Electron — группа
  await sleep(1500);
  if (demoPid) { try { killTree(demoPid, 'SIGTERM'); } catch { /* уже */ } }
  await sleep(1500);
  if (demoPid) { try { process.kill(demoPid, 0); killTree(demoPid, 'SIGKILL'); } catch { /* уже вышел */ } }
  const leftover = (() => { try { return execFileSync('pgrep', ['-af', `[x]vfb-run -a .*electron apps/desktop|[e]lectron apps/desktop --remote-debugging-port|[X]vfb :[0-9]+|[h]ub-main.ts|[d]emo-server.ts|[s]upervisor/src/main.ts`]).toString().trim().split('\n').filter(Boolean); } catch { return []; } })();
  for (const l of leftover) {
    const pid = Number(l.split(/\s+/)[0]);
    // только процессы этого стенда: Electron — с нашим CDP-портом; демо — с папкой стенда; хаб/supervisor — дети окна
    if (!l.includes(`--remote-debugging-port=${cdpPort}`) && !l.includes(dir) && !/hub-main\.ts|supervisor\/src\/main\.ts/.test(l)) continue;
    try { process.kill(pid, 'SIGTERM'); console.log(`   остановлен сирот ${pid}: ${l.slice(0, 100)}`); } catch { /* уже */ }
  }
  rmSync(localState, { force: true }); // dev-окно пишет реестр локальной среды в репозиторий
  // временные папки стенда в TMPDIR: демо-сервер (perimeter-demo-*), xvfb-run, tsx — созданные после старта стенда
  const tmp = process.env['TMPDIR'] && process.env['TMPDIR'] !== '' ? process.env['TMPDIR'] : tmpdir();
  for (const d of (await import('node:fs')).readdirSync(tmp)) {
    if (!/^(perimeter-demo-|xvfb-run\.|tsx-)/.test(d)) continue;
    const full = join(tmp, d);
    try { if ((await import('node:fs')).statSync(full).mtimeMs >= startedAt) rmSync(full, { recursive: true, force: true }); } catch { /* уже нет */ }
  }
  const ports = [demoPort, ...(viteStarted ? [5173] : []), 8791, 8793, cdpPort];
  const busy = (await Promise.all(ports.map(async (p) => ((await portOpen(p)) ? p : 0)))).filter(Boolean);
  check('всё остановлено: демо-сервер, хаб, supervisor, Electron (и vite, если поднял) — порты свободны', busy.length === 0, busy.length ? `заняты: ${busy.join(',')}` : ports.join(','));
  if (!keep && !own) rmSync(dir, { recursive: true, force: true });
}

console.log(failed ? '\nесть не сошедшееся' : '\nвсё сошлось');
console.log(`снимки: ${OUT}`);
process.exit(failed ? 1 : 0);
